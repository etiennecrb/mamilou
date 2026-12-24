// The process: it opens the agent, serves the app, and closes both when it is told to stop.

import { serve } from "@hono/node-server";
import { openAgent } from "../agent/agent.ts";
import { devCliquet } from "../agent/dev-apps.ts";
import { NotRenamed } from "../agent/stored-names.ts";
import { config } from "../config.ts";
import { setAssistantName } from "../i18n.ts";
import { createApp } from "./app.tsx";

// Before anything says her name: the interface, the notices and the prompt read it from here.
if (config.assistantName !== undefined) {
	setAssistantName(config.assistantName);
}

/**
 * MODELS as the start line says it: each entry, its model, the roles it has and the thinking level of the
 * conversations it answers, as `main=anthropic/<model-id> (default, guard, thinking high) cheap=fireworks/<model-id>
 * (light, thinking max)`.
 */
function modelsLine(): string {
	const { models, ...roles } = config.models;
	return Object.entries(models)
		.map(([name, entry]) => {
			const has = Object.entries(roles)
				.filter(([, named]) => named === name)
				.map(([role]) => role);
			return `${name}=${entry.model} (${[...has, `thinking ${entry.thinking}`].join(", ")})`;
		})
		.join(" ");
}

// In development, with the faux model and no Cliquet of its own, the faux Cliquet is the deployment's (`dev-apps.ts`).
const faux = config.models.models[config.models.default]?.model.startsWith("faux/") === true;
const agent = await openAgent(
	undefined,
	undefined,
	undefined,
	config.cliquet ?? (faux ? devCliquet() : undefined),
).catch((error: unknown) => {
	// Said alone, without where in the code it was thrown: it tells the person who runs the app what to do.
	if (error instanceof NotRenamed) {
		console.error(error.message);
		process.exit(1);
	}
	throw error;
});
const app = createApp(agent);

// A storage error closes the Harness for good. Exit, so the process stops (and Fly restarts it) instead of staying
// up and failing every request.
void agent.closed.then((end) => {
	if (end.kind !== "failed") {
		return;
	}
	console.error("Pi Durable session failed, exiting", end.error);
	process.exit(1);
});

const server = serve({ fetch: app.fetch, port: config.port, hostname: config.host }, (info) => {
	const mcp = agent.mcpServers.length === 0 ? "off" : agent.mcpServers.join(" ");
	const shell = config.sandbox === undefined ? "off" : `${config.sandbox.kind} ${config.sandbox.name}`;
	const skills = agent.skills.length === 0 ? "none" : agent.skills.join(" ");
	const calendar = agent.calendar ? "on" : "off";
	console.log(
		`mamilou listening on http://${info.address}:${info.port} (models ${modelsLine()}, mcp ${mcp}, calendar ${calendar}, shell ${shell}, skills ${skills})`,
	);
});

/** How long closing may take before the process exits anyway: Fly kills the Machine 30 s after SIGTERM. */
const SHUTDOWN_TIMEOUT_MS = 20_000;

let stopping = false;
async function shutdown(signal: string) {
	// A second signal (Ctrl+C again) means "now": never close the Harness twice. Exiting without closing is safe,
	// because unfinished runs stay in the database and resume on the next start.
	if (stopping) {
		console.log(`${signal}: exiting without waiting`);
		process.exit(1);
	}
	stopping = true;
	console.log(`${signal}: shutting down`);
	setTimeout(() => {
		console.error(`shutdown took more than ${SHUTDOWN_TIMEOUT_MS / 1000} s, exiting anyway`);
		process.exit(1);
	}, SHUTDOWN_TIMEOUT_MS).unref();
	server.close();
	// Open SSE streams never end on their own; closing them also disposes the views they hold.
	if ("closeAllConnections" in server) {
		server.closeAllConnections();
	}
	await agent.close();
	process.exit(0);
}
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
