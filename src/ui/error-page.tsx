// The pages that say a page is missing, refused or failed, in the app's look: the bare status text, or a server's code,
// would tell a person nothing.
import { t } from "../i18n.ts";
import { type BareFrame, BarePage } from "./bare-page.tsx";

/** Each status's title and detail. */
const COPY = {
	403: ["notInFamilyTitle", "notInFamilyDetail"],
	404: ["notFoundTitle", "notFoundDetail"],
	500: ["serverErrorTitle", "serverErrorDetail"],
} as const;

/**
 * What a full-page navigation gets when the page is missing (404) or failed (500): the app's look and a way back
 * home, instead of the bare status text. htmx's requests keep the plain answer, shown where they were made. And what
 * someone the sign-in names gets when they are not in the family (403), by their `address`, with no way home, since
 * home is refused too.
 */
export function ErrorPage({
	status,
	address = "",
	...frame
}: BareFrame & { status: 403 | 404 | 500; address?: string }) {
	const { language } = frame;
	const [title, detail] = COPY[status];
	return (
		<BarePage {...frame}>
			<p class="text-sm font-medium text-muted-foreground tabular-nums">{status}</p>
			<h1 class="font-display text-2xl font-semibold tracking-tight">{t(language, title)}</h1>
			<p class="text-muted-foreground">{t(language, detail, { address })}</p>
			{status === 403 ? null : (
				<a class="btn" href="/">
					{t(language, "backHome")}
				</a>
			)}
		</BarePage>
	);
}

/**
 * What the browser gets as it comes back from a connector's sign-in that did not complete: why, in `reason`, and the way
 * back to Settings, where it starts again.
 */
export function SignInFailedPage({ reason, ...frame }: BareFrame & { reason: string }) {
	const { language } = frame;
	return (
		<BarePage {...frame}>
			<h1 class="font-display text-2xl font-semibold tracking-tight">{t(language, "signInFailedTitle")}</h1>
			<p class="text-muted-foreground">{reason}</p>
			<a class="btn" href="/#settings">
				{t(language, "backHome")}
			</a>
		</BarePage>
	);
}
