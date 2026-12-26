import type { Child } from "hono/jsx";
import { toolLabelKey } from "../agent/built-in-connectors.ts";
import { humanizeToolName, type ToolLabels, toolId } from "../agent/tool-labels.ts";
import { appCallLabel } from "../extensions/cliquet-apps/apps-model.ts";
import { namedByArguments } from "../extensions/cliquet-apps/apps-service.ts";
import { t } from "../i18n.ts";
import type { Language } from "../shared/language.ts";
import {
	CalendarIcon,
	ClockIcon,
	FileCodeIcon,
	FileImageIcon,
	FileTextIcon,
	FolderIcon,
	GlobeIcon,
	LayoutGridIcon,
	ListIcon,
	MapIcon,
	MessageSquareIcon,
	NotebookIcon,
	PlugIcon,
} from "./icons.tsx";

/**
 * What the interface calls a tool: the app's own copy for the tools it ships with, the label the model wrote for a
 * tool it does not know, and the id as a last resort. A call of the family's apps is named from its `args` when they
 * are given: the app, then its tool (`namedByArguments`). A label that arrives after the page was rendered shows up
 * with the next snapshot, so a slow model never holds a page.
 */
export function toolLabel(language: Language, name: string, labels?: ToolLabels, args?: unknown): string {
	const key = toolLabelKey(name);
	if (key !== undefined) {
		return t(language, key);
	}
	const byArguments =
		args !== undefined && namedByArguments(name)
			? appCallLabel(toolId(name), args, (step) => t(language, step))
			: undefined;
	return byArguments ?? labels?.[name]?.[language] ?? humanizeToolName(name);
}

/** The kinds of tool a step line shows by an icon, each matched on the tool's name without its MCP server's prefix. */
const TOOL_KINDS: readonly [RegExp, string, () => Child][] = [
	[/^(web_|agent_run)/, "web", GlobeIcon],
	[/^(search_places|lookup_weather|compute_routes|resolve_|show_map)/, "map", MapIcon],
	[/^calendar_/, "calendar", CalendarIcon],
	[/^(note_|show_note)/, "note", NotebookIcon],
	[/^conversation_search$/, "conversation", MessageSquareIcon],
	[/^library_/, "library", FolderIcon],
	[/^(schedule_|current_time|nothing_to_report)/, "time", ClockIcon],
	[/^(find_images|show_images?|save_image)$/, "image", FileImageIcon],
	[/^(bash|read|write|edit|create_artifact)$/, "computer", FileCodeIcon],
	[/^(skill|read_pdf)$/, "read", FileTextIcon],
	[/^update_plan$/, "plan", ListIcon],
	[/^(list_apps|describe_app|execute|show_app|show|build_app|delete_app)$/, "apps", LayoutGridIcon],
];

/** What kind of tool `name` is, and its icon: a plug for one of no known kind. */
export function toolKind(name: string): { kind: string; icon: () => Child } {
	const bare = name.replace(/^mcp__.+?__/, "");
	const [, kind, icon] = TOOL_KINDS.find(([pattern]) => pattern.test(bare)) ?? [undefined, "other", PlugIcon];
	return { kind, icon };
}
