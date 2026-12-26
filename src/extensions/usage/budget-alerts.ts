// The owner hears when the month's spending passes 80% and 100% of the budget, once each: one push at a time, each
// marked once delivered, or with no device to deliver to, so a start pushes those a stopped process reached and did
// not push, or whose push service failed (`usage.ts`). Each names its month, since a start on the 1st may push the
// month before's, and opens that month's page: `/usage/YYYY-MM` is the live page while it is this month, and that
// month's figures once it is not, whenever the push is opened.

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Harness } from "@earendil-works/pi-durable";
import { t } from "../../i18n.ts";
import { monthName } from "../../shared/language.ts";
import { type notifier, Push } from "../notifications/push.ts";
import type { Ledger } from "./usage.ts";
import type { BudgetAlert } from "./usage-model.ts";

const context = BACKGROUND_CONTEXT;

type BudgetAlertsDeps = {
	harness: Harness;
	/** The owner's address, whose devices take the alerts. */
	owner: string;
	costs: Pick<Ledger, "onBudgetAlert" | "pushed" | "markPushed" | "unpushedAlerts">;
	notifications: Pick<Awaited<ReturnType<typeof notifier>>, "deliver">;
};

/** Push each budget alert from now on, as the month's spending reaches it. */
export function budgetAlerts({ harness, owner, costs, notifications }: BudgetAlertsDeps) {
	let alerting: Promise<void> = Promise.resolve();
	function push(alert: BudgetAlert): void {
		alerting = alerting
			.then(async () => {
				if (await costs.pushed(alert)) {
					return;
				}
				const devices = (await harness.snapshot(Push, context))?.devices ?? [];
				const sent = await notifications.deliver(
					devices.filter((device) => device.person === owner),
					(language) => ({
						title: t(language, "pushBudgetTitle"),
						body: t(language, alert.level === 100 ? "pushBudget100" : "pushBudget80", {
							month: monthName(alert.month, language),
						}),
						urgency: "normal",
						path: `/usage/${alert.month}`,
						tag: `usage-${alert.month}-${alert.level}`,
					}),
				);
				if (sent.includes("failed") && !sent.includes("sent")) {
					return;
				}
				await costs.markPushed(alert);
			})
			.catch((error) => console.error(`pushing the budget alert at ${alert.level}% of ${alert.month} failed`, error));
	}
	costs.onBudgetAlert((level, month) => push({ level, month }));
	return {
		/** Push the alerts a stopped process reached without pushing them. */
		async catchUp(): Promise<void> {
			for (const alert of await costs.unpushedAlerts()) {
				push(alert);
			}
		},
		/** Settles once the pushes asked for so far have. */
		settled: (): Promise<void> => alerting,
	};
}
