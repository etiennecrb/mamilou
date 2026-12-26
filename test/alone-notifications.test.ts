// The notifications on Pi Durable alone, without the app: a device turned on hears of a conversation, but not while its
// person reads it, and a test says what the assistant is called.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { notificationsExtension, notifier } from "../src/extensions/notifications/push.ts";
import { alone } from "./alone-fixture.ts";
import { ENDPOINT, KEYS, pushService } from "./push-service.ts";

test("on their own, the notifications reach a person's devices, in the language of each", async () => {
	const { harness, root, close } = await alone([notificationsExtension()]);
	const service = pushService();
	try {
		const needs = { contact: "sam@localhost", now: () => 1_000, assistantName: () => "Claudine" };
		const { of, notify, readers } = await notifier(harness, needs, context);
		const endpoint = `${ENDPOINT}phone`;
		assert.ok(await of("sam@localhost").add({ endpoint, ...KEYS }, "fr", "https://assistant.example"));

		assert.equal(await of("sam@localhost").test(endpoint), "sent");
		assert.equal(service.pushed[0]?.title, "Notifications activées");
		assert.equal(service.pushed[0]?.body, "Tu verras ici les réponses de Claudine quand tu es ailleurs.");

		const answered = () => ({ title: "Lyon", body: "Here it is", urgency: "normal" }) as const;
		await notify("alex@localhost", root.id, answered);
		readers.see("sam@localhost", "page", root.id, true);
		await notify("sam@localhost", root.id, answered);
		assert.equal(service.pushed.length, 1, "nobody else's news, nor what they are reading");
		readers.see("sam@localhost", "page", root.id, false);
		await notify("sam@localhost", root.id, answered);
		assert.equal(service.pushed[1]?.navigate, `https://assistant.example/c/${root.id}`);
	} finally {
		service.restore();
		await close();
	}
});
