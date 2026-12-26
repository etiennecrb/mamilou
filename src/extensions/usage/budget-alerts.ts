// The owner hears when the month's spending passes 80% and 100% of the budget, once each: one push at a time, each
// marked once delivered, or with no device to deliver to, so a start pushes those a stopped process reached and did
// not push, or whose push service failed (`usage.ts`). Each names its month, since a start on the 1st may push the
// month before's, and opens that month's page: `/usage/YYYY-MM` is the live page while it is this month, and that
// month's figures once it is not, whenever the push is opened.

import { monthName } from "../../shared/language.ts";
import { texts } from "./texts.ts";
import type { Ledger } from "./usage.ts";
import type { BudgetAlert } from "./usage-model.ts";
import type { UsageNeeds } from "./usage-needs.ts";

type BudgetAlertsDeps = Pick<UsageNeeds, "notifyOwner"> & {
	costs: Pick<Ledger, "onBudgetAlert" | "pushed" | "markPushed" | "unpushedAlerts">;
};

/** Push each budget alert from now on, as the month's spending reaches it. */
export function budgetAlerts({ costs, notifyOwner }: BudgetAlertsDeps) {
	let alerting: Promise<void> = Promise.resolve();
	function push(alert: BudgetAlert): void {
		alerting = alerting
			.then(async () => {
				if (await costs.pushed(alert)) {
					return;
				}
				const told = await notifyOwner((language) => ({
					title: texts[language].budgetTitle,
					body: texts[language].budgetPassed(alert.level, monthName(alert.month, language)),
					path: `/usage/${alert.month}`,
					tag: `usage-${alert.month}-${alert.level}`,
				}));
				if (told) {
					await costs.markPushed(alert);
				}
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
