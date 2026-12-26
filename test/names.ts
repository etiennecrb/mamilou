// The names the code stores things under, read from its source with TypeScript: its extensions, and the documents, the
// messages and the tasks that must be named after one (`ARCHITECTURE.md`, under Durability). TypeScript follows a name
// to the constant that holds it, wherever that is. Its API is marked unstable: its version is pinned, as every one is.
import { join, relative, resolve, sep } from "node:path";
import type { Expression, Node, ObjectLiteralExpression } from "typescript/unstable/ast";
import {
	isCallExpression,
	isIdentifier,
	isObjectLiteralExpression,
	isPropertyAccessExpression,
	isPropertyAssignment,
	isShorthandPropertyAssignment,
} from "typescript/unstable/ast/is";
import { API, type Type } from "typescript/unstable/sync";

/** Each name of a sort, with the places in the source that give it. */
type Places = Map<string, string[]>;
export type Names = { extensions: Places; documents: Places; messages: Places; tasks: Places };

/** What declares a stored name to Pi Durable, and the property that holds the name, or none when it is given alone. */
const DECLARING: Readonly<Record<string, { sort: keyof Names; property?: string }>> = {
	defineExtension: { sort: "extensions", property: "name" },
	defineDoc: { sort: "documents", property: "kind" },
	defineDocFamily: { sort: "documents", property: "kind" },
	defineTask: { sort: "tasks", property: "name" },
	defineEntry: { sort: "messages" },
};

/** The modules that hold an older version's names, to convert what it stored: history, not what the app stores now. */
export const HISTORY = ["stored-names.ts", "stored-owners.ts"].map((name) => join("src", "agent", name));

/** The properties of a message as Pi Durable takes it (its `EntryDraft`). */
const OF_A_MESSAGE = new Set(["kind", "model", "data", "head", "edits"]);

/** Whether `object` is written where Pi Durable takes a message: `appendEntry(id, …)`, or an input's `entry`. */
function givenAsMessage({ parent }: ObjectLiteralExpression): boolean {
	return (
		(isPropertyAssignment(parent) && parent.name.getText() === "entry") ||
		(isCallExpression(parent) &&
			isPropertyAccessExpression(parent.expression) &&
			parent.expression.name.text === "appendEntry")
	);
}

/** What `object` gives each of its named properties. */
export function propertiesOf(object: ObjectLiteralExpression): Map<string, Expression> {
	const found = new Map<string, Expression>();
	for (const property of object.properties) {
		if (isPropertyAssignment(property)) {
			found.set(property.name.getText(), property.initializer);
		} else if (isShorthandPropertyAssignment(property) && isIdentifier(property.name)) {
			found.set(property.name.text, property.name);
		}
	}
	return found;
}

/**
 * The names the project at `root` gives in its `src/`, but for `HISTORY`. The app declares no message's kind to Pi
 * Durable, so a message is known by its place, or by its shape: an object with a `kind`, something else a message has, and nothing it has not.
 * Throws at a name it cannot read, but an extension's: a connector's is made from its server's, and stores nothing.
 */
export function namesIn(root: string): Names {
	const names: Names = { extensions: new Map(), documents: new Map(), messages: new Map(), tasks: new Map() };
	const source = resolve(root, "src") + sep;
	const config = resolve(root, "tsconfig.json");
	const api = new API({ cwd: root });
	try {
		const project = api.updateSnapshot({ openProjects: [config] }).getProject(config);
		if (project === undefined) {
			throw new Error(`no project at ${config}`);
		}
		const { checker, program } = project;
		const literalsOf = (type: Type | undefined): string[] | undefined => {
			if (type?.isStringLiteralType()) {
				return [type.value];
			}
			const each = type?.isUnionType() ? type.getTypes()?.map(literalsOf) : undefined;
			return each?.every((one) => one !== undefined) ? each.flat() : undefined;
		};
		const add = (sort: keyof Names, value: Expression | undefined, place: string): void => {
			const found = value === undefined ? undefined : literalsOf(checker.getTypeAtLocation(value));
			if (found === undefined && sort !== "extensions") {
				throw new Error(`a name of ${sort} cannot be read at ${place}`);
			}
			for (const name of found ?? []) {
				names[sort].set(name, [...(names[sort].get(name) ?? []), place]);
			}
		};
		const paths = program.getSourceFileNames().filter((name) => resolve(name).startsWith(source));
		for (const path of paths.filter((name) => !HISTORY.includes(relative(root, name)))) {
			const file = program.getSourceFile(path);
			const visit = (node: Node): void => {
				const place = () => {
					const line = file?.text.slice(0, node.getStart(file)).split("\n").length;
					return `${relative(root, path)}:${line}`;
				};
				if (isCallExpression(node) && isIdentifier(node.expression)) {
					const declared = DECLARING[node.expression.text];
					const [given] = node.arguments;
					if (declared !== undefined) {
						const { sort, property } = declared;
						const properties = given && isObjectLiteralExpression(given) ? propertiesOf(given) : undefined;
						add(sort, property === undefined ? given : properties?.get(property), place());
					}
				}
				if (isObjectLiteralExpression(node)) {
					const properties = propertiesOf(node);
					const kind = properties.get("kind");
					const shaped = node.properties.length > 1 && [...properties.keys()].every((name) => OF_A_MESSAGE.has(name));
					// A message written again under its own kind, `entry.kind`, names nothing.
					const copied = kind !== undefined && isPropertyAccessExpression(kind) && kind.name.text === "kind";
					if (kind !== undefined && !copied && (shaped || givenAsMessage(node))) {
						add("messages", kind, place());
					}
				}
				node.forEachChild(visit);
			};
			file?.forEachChild(visit);
		}
	} finally {
		api.close();
	}
	return names;
}
