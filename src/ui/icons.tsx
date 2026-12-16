// The icons are Lucide's, some of them from Feather: their licences are in icons.LICENSE, beside this file.
import type { Child } from "hono/jsx";
import { FAMILY_APPS } from "../agent/apps-service.ts";

export function PlusIcon() {
	return (
		<svg
			class="size-4"
			xmlns="http://www.w3.org/2000/svg"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			stroke-width="2"
			stroke-linecap="round"
			aria-hidden="true"
		>
			<path d="M12 5v14M5 12h14" />
		</svg>
	);
}

export function PanelLeftIcon() {
	return (
		<svg
			class="size-4"
			xmlns="http://www.w3.org/2000/svg"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			stroke-width="2"
			stroke-linecap="round"
			stroke-linejoin="round"
			aria-hidden="true"
		>
			<rect width="18" height="18" x="3" y="3" rx="2" />
			<path d="M9 3v18" />
		</svg>
	);
}

export function SearchIcon() {
	return (
		<svg
			class="size-4"
			xmlns="http://www.w3.org/2000/svg"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			stroke-width="2"
			stroke-linecap="round"
			stroke-linejoin="round"
			aria-hidden="true"
		>
			<circle cx="11" cy="11" r="8" />
			<path d="m21 21-4.34-4.34" />
		</svg>
	);
}

export function ArrowUpIcon() {
	return (
		<svg
			class="size-4"
			xmlns="http://www.w3.org/2000/svg"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			stroke-width="2"
			stroke-linecap="round"
			stroke-linejoin="round"
			aria-hidden="true"
		>
			<path d="M12 19V5" />
			<path d="m5 12 7-7 7 7" />
		</svg>
	);
}

export function StopIcon() {
	return (
		<svg class="size-4" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
			<rect x="6" y="6" width="12" height="12" rx="2" />
		</svg>
	);
}

export function SunIcon() {
	return (
		<svg
			class="size-4"
			xmlns="http://www.w3.org/2000/svg"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			stroke-width="2"
			stroke-linecap="round"
			stroke-linejoin="round"
			aria-hidden="true"
		>
			<circle cx="12" cy="12" r="4" />
			<path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" />
		</svg>
	);
}

export function MoonIcon() {
	return (
		<svg
			class="size-4"
			xmlns="http://www.w3.org/2000/svg"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			stroke-width="2"
			stroke-linecap="round"
			stroke-linejoin="round"
			aria-hidden="true"
		>
			<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79Z" />
		</svg>
	);
}

export function SettingsIcon() {
	return (
		<svg
			class="size-4"
			xmlns="http://www.w3.org/2000/svg"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			stroke-width="2"
			stroke-linecap="round"
			stroke-linejoin="round"
			aria-hidden="true"
		>
			<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
			<circle cx="12" cy="12" r="3" />
		</svg>
	);
}

export function XIcon() {
	return (
		<svg
			class="size-4"
			xmlns="http://www.w3.org/2000/svg"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			stroke-width="2"
			stroke-linecap="round"
			stroke-linejoin="round"
			aria-hidden="true"
		>
			<path d="M18 6 6 18M6 6l12 12" />
		</svg>
	);
}

export function MonitorIcon() {
	return (
		<svg
			class="size-4"
			xmlns="http://www.w3.org/2000/svg"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			stroke-width="2"
			stroke-linecap="round"
			stroke-linejoin="round"
			aria-hidden="true"
		>
			<rect width="20" height="14" x="2" y="3" rx="2" />
			<path d="M8 21h8M12 17v4" />
		</svg>
	);
}

/** A Lucide outline icon, for the ones below: they share every attribute but their paths. */
function Lucide({ children }: { children: Child }) {
	return (
		<svg
			class="size-4"
			xmlns="http://www.w3.org/2000/svg"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			stroke-width="2"
			stroke-linecap="round"
			stroke-linejoin="round"
			aria-hidden="true"
		>
			{children}
		</svg>
	);
}

export function EllipsisIcon() {
	return (
		<Lucide>
			<circle cx="12" cy="12" r="1" />
			<circle cx="19" cy="12" r="1" />
			<circle cx="5" cy="12" r="1" />
		</Lucide>
	);
}

export function StarIcon() {
	return (
		<Lucide>
			<path d="M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.123 2.123 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.123 2.123 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.122 2.122 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.122 2.122 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.122 2.122 0 0 0 1.597-1.16z" />
		</Lucide>
	);
}

export function StarOffIcon() {
	return (
		<Lucide>
			<path d="M8.34 8.34 2 9.27l5 4.87L5.82 21 12 17.77 18.18 21l-.59-3.43" />
			<path d="M18.42 12.76 22 9.27l-6.91-1L12 2l-1.44 2.91" />
			<path d="m2 2 20 20" />
		</Lucide>
	);
}

export function PencilIcon() {
	return (
		<Lucide>
			<path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z" />
			<path d="m15 5 4 4" />
		</Lucide>
	);
}

export function ArchiveIcon() {
	return (
		<Lucide>
			<rect width="20" height="5" x="2" y="3" rx="1" />
			<path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8" />
			<path d="M10 12h4" />
		</Lucide>
	);
}

export function ArchiveRestoreIcon() {
	return (
		<Lucide>
			<rect width="20" height="5" x="2" y="3" rx="1" />
			<path d="M4 8v11a2 2 0 0 0 2 2h2" />
			<path d="M20 8v11a2 2 0 0 1-2 2h-2" />
			<path d="m9 15 3-3 3 3" />
			<path d="M12 12v9" />
		</Lucide>
	);
}

export function TrashIcon() {
	return (
		<Lucide>
			<path d="M3 6h18" />
			<path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" />
			<path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" />
		</Lucide>
	);
}

export function CopyIcon() {
	return (
		<Lucide>
			<rect width="14" height="14" x="8" y="8" rx="2" ry="2" />
			<path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" />
		</Lucide>
	);
}

export function Volume2Icon() {
	return (
		<Lucide>
			<path d="M11 4.702a.705.705 0 0 0-1.203-.498L6.413 7.587A1.4 1.4 0 0 1 5.416 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.416a1.4 1.4 0 0 1 .997.413l3.383 3.384A.705.705 0 0 0 11 19.298z" />
			<path d="M16 9a5 5 0 0 1 0 6" />
			<path d="M19.364 18.364a9 9 0 0 0 0-12.728" />
		</Lucide>
	);
}

export function CheckIcon() {
	return (
		<Lucide>
			<path d="M20 6 9 17l-5-5" />
		</Lucide>
	);
}

export function ShareIcon() {
	return (
		<Lucide>
			<path d="M12 2v13" />
			<path d="m16 6-4-4-4 4" />
			<path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8" />
		</Lucide>
	);
}

export function ClockIcon() {
	return (
		<svg
			class="size-4"
			xmlns="http://www.w3.org/2000/svg"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			stroke-width="2"
			stroke-linecap="round"
			stroke-linejoin="round"
			aria-hidden="true"
		>
			<circle cx="12" cy="12" r="10" />
			<path d="M12 6v6l4 2" />
		</svg>
	);
}

export function ArrowDownIcon() {
	return (
		<Lucide>
			<path d="M12 5v14" />
			<path d="m19 12-7 7-7-7" />
		</Lucide>
	);
}

export function ArrowUpToLineIcon() {
	return (
		<Lucide>
			<path d="M5 3h14" />
			<path d="m18 13-6-6-6 6" />
			<path d="M12 7v14" />
		</Lucide>
	);
}

export function GitBranchIcon() {
	return (
		<Lucide>
			<line x1="6" x2="6" y1="3" y2="15" />
			<circle cx="18" cy="6" r="3" />
			<circle cx="6" cy="18" r="3" />
			<path d="M18 9a9 9 0 0 1-9 9" />
		</Lucide>
	);
}

export function LoaderIcon() {
	return (
		<Lucide>
			<path d="M21 12a9 9 0 1 1-6.219-8.56" />
		</Lucide>
	);
}

/** Work under way: the loader, turning. */
export function Spinner() {
	return (
		<span class="spinner">
			<LoaderIcon />
		</span>
	);
}

export function MicIcon() {
	return (
		<Lucide>
			<path d="M12 19v3" />
			<path d="M19 10v2a7 7 0 0 1-14 0v-2" />
			<rect x="9" y="2" width="6" height="13" rx="3" />
		</Lucide>
	);
}

export function PlayIcon() {
	return (
		<Lucide>
			<path d="M6 4l14 8-14 8z" />
		</Lucide>
	);
}

export function PauseIcon() {
	return (
		<Lucide>
			<rect x="6" y="4" width="4" height="16" rx="1" />
			<rect x="14" y="4" width="4" height="16" rx="1" />
		</Lucide>
	);
}

/** A person, Settings' You: Lucide's user. */
export function UserIcon() {
	return (
		<Lucide>
			<circle cx="12" cy="8" r="5" />
			<path d="M20 21a8 8 0 0 0-16 0" />
		</Lucide>
	);
}

/** Signing out: Lucide's log-out. */
export function LogOutIcon() {
	return (
		<Lucide>
			<path d="m16 17 5-5-5-5" />
			<path d="M21 12H9" />
			<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
		</Lucide>
	);
}

export function BellIcon() {
	return (
		<Lucide>
			<path d="M10.268 21a2 2 0 0 0 3.464 0" />
			<path d="M3.262 15.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326" />
		</Lucide>
	);
}

export function BellOffIcon() {
	return (
		<Lucide>
			<path d="M10.268 21a2 2 0 0 0 3.464 0" />
			<path d="M17 17H4a1 1 0 0 1-.74-1.673C4.59 13.956 6 12.499 6 8a6 6 0 0 1 .258-1.742" />
			<path d="m2 2 20 20" />
			<path d="M8.668 3.01A6 6 0 0 1 18 8c0 2.687.77 4.653 1.707 6.05" />
		</Lucide>
	);
}

export function ChevronRightIcon() {
	return (
		<Lucide>
			<path d="m9 18 6-6-6-6" />
		</Lucide>
	);
}

export function ChevronLeftIcon() {
	return (
		<Lucide>
			<path d="m15 18-6-6 6-6" />
		</Lucide>
	);
}

export function PaperclipIcon() {
	return (
		<Lucide>
			<path d="m16 6-8.414 8.586a2 2 0 0 0 2.829 2.829l8.414-8.586a4 4 0 1 0-5.657-5.657l-8.379 8.551a6 6 0 1 0 8.485 8.485l8.379-8.551" />
		</Lucide>
	);
}

export function FileIcon() {
	return (
		<Lucide>
			<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" />
			<path d="M14 2v4a2 2 0 0 0 2 2h4" />
		</Lucide>
	);
}

export function EyeIcon() {
	return (
		<Lucide>
			<path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0" />
			<circle cx="12" cy="12" r="3" />
		</Lucide>
	);
}

export function DownloadIcon() {
	return (
		<Lucide>
			<path d="M12 15V3" />
			<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
			<path d="m7 10 5 5 5-5" />
		</Lucide>
	);
}

export function ArrowLeftIcon() {
	return (
		<Lucide>
			<path d="m12 19-7-7 7-7" />
			<path d="M19 12H5" />
		</Lucide>
	);
}

export function RotateCcwIcon() {
	return (
		<Lucide>
			<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
			<path d="M3 3v5h5" />
		</Lucide>
	);
}

export function CircleIcon() {
	return (
		<Lucide>
			<circle cx="12" cy="12" r="10" />
		</Lucide>
	);
}

export function CircleCheckIcon() {
	return (
		<Lucide>
			<circle cx="12" cy="12" r="10" />
			<path d="m9 12 2 2 4-4" />
		</Lucide>
	);
}

export function CircleDotIcon() {
	return (
		<Lucide>
			<circle cx="12" cy="12" r="10" />
			<circle cx="12" cy="12" r="1" />
		</Lucide>
	);
}

export function GlobeIcon() {
	return (
		<Lucide>
			<circle cx="12" cy="12" r="10" />
			<path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20" />
			<path d="M2 12h20" />
		</Lucide>
	);
}

/** Lucide's list: the header's button that opens the panel beside the page. */
export function ListIcon() {
	return (
		<Lucide>
			<path d="M3 12h.01" />
			<path d="M3 18h.01" />
			<path d="M3 6h.01" />
			<path d="M8 12h13" />
			<path d="M8 18h13" />
			<path d="M8 6h13" />
		</Lucide>
	);
}

/** Lucide's file-text: the documents, the family's and the projects', a page of text rather than a copy's two. */
export function ListChecksIcon() {
	return (
		<Lucide>
			<path d="m3 17 2 2 4-4" />
			<path d="m3 7 2 2 4-4" />
			<path d="M13 6h8" />
			<path d="M13 12h8" />
			<path d="M13 18h8" />
		</Lucide>
	);
}

export function MessageSquareIcon() {
	return (
		<Lucide>
			<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
		</Lucide>
	);
}

export function FileTextIcon() {
	return (
		<Lucide>
			<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" />
			<path d="M14 2v4a2 2 0 0 0 2 2h4" />
			<path d="M10 9H8" />
			<path d="M16 13H8" />
			<path d="M16 17H8" />
		</Lucide>
	);
}

/** Lucide's file-image: a picture. */
export function FileImageIcon() {
	return (
		<Lucide>
			<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" />
			<path d="M14 2v4a2 2 0 0 0 2 2h4" />
			<circle cx="10" cy="12" r="2" />
			<path d="m20 17-1.296-1.296a2.41 2.41 0 0 0-3.408 0L9 22" />
		</Lucide>
	);
}

/** Lucide's file-spreadsheet: a table, a spreadsheet's or a CSV's. */
export function FileSpreadsheetIcon() {
	return (
		<Lucide>
			<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" />
			<path d="M14 2v4a2 2 0 0 0 2 2h4" />
			<path d="M8 13h2" />
			<path d="M14 13h2" />
			<path d="M8 17h2" />
			<path d="M14 17h2" />
		</Lucide>
	);
}

/** Lucide's file-archive: an archive, a zip's. */
export function FileArchiveIcon() {
	return (
		<Lucide>
			<path d="M10 12v-1" />
			<path d="M10 18v-2" />
			<path d="M10 7V6" />
			<path d="M14 2v4a2 2 0 0 0 2 2h4" />
			<path d="M15.5 22H18a2 2 0 0 0 2-2V7l-5-5H6a2 2 0 0 0-2 2v16a2 2 0 0 0 .274 1.01" />
			<circle cx="10" cy="20" r="2" />
		</Lucide>
	);
}

/** Lucide's file-audio: a sound. */
export function FileAudioIcon() {
	return (
		<Lucide>
			<path d="M17.5 22h.5a2 2 0 0 0 2-2V7l-5-5H6a2 2 0 0 0-2 2v3" />
			<path d="M14 2v4a2 2 0 0 0 2 2h4" />
			<path d="M2 19a2 2 0 1 1 4 0v1a2 2 0 1 1-4 0v-4a6 6 0 0 1 12 0v4a2 2 0 1 1-4 0v-1a2 2 0 1 1 4 0" />
		</Lucide>
	);
}

/** Lucide's file-video: a film. */
export function FileVideoIcon() {
	return (
		<Lucide>
			<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" />
			<path d="M14 2v4a2 2 0 0 0 2 2h4" />
			<path d="m10 11 5 3-5 3v-6Z" />
		</Lucide>
	);
}

/** Lucide's file-code: code or data, JSON's, HTML's. */
export function FileCodeIcon() {
	return (
		<Lucide>
			<path d="M10 12.5 8 15l2 2.5" />
			<path d="m14 12.5 2 2.5-2 2.5" />
			<path d="M14 2v4a2 2 0 0 0 2 2h4" />
			<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7z" />
		</Lucide>
	);
}

/** Lucide's presentation: slides. */
export function PresentationIcon() {
	return (
		<Lucide>
			<path d="M2 3h20" />
			<path d="M21 3v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V3" />
			<path d="m7 21 5-5 5 5" />
		</Lucide>
	);
}

/** Lucide's history: a document's earlier versions. */
export function HistoryIcon() {
	return (
		<Lucide>
			<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
			<path d="M3 3v5h5" />
			<path d="M12 7v5l4 2" />
		</Lucide>
	);
}

/** Lucide's users: the family, whose documents the Documents page lists first. */
/** Lucide's message-square: a conversation, in the search's results. */
export function UsersIcon() {
	return (
		<Lucide>
			<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
			<circle cx="9" cy="7" r="4" />
			<path d="M22 21v-2a4 4 0 0 0-3-3.87" />
			<path d="M16 3.13a4 4 0 0 1 0 7.75" />
		</Lucide>
	);
}

export function NotebookIcon() {
	return (
		<Lucide>
			<path d="M2 6h4" />
			<path d="M2 10h4" />
			<path d="M2 14h4" />
			<path d="M2 18h4" />
			<rect width="16" height="20" x="4" y="2" rx="2" />
			<path d="M9.5 8h5" />
			<path d="M9.5 12H16" />
			<path d="M9.5 16H14" />
		</Lucide>
	);
}

export function FolderIcon() {
	return (
		<Lucide>
			<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z" />
		</Lucide>
	);
}

/** Lucide's folders: the Projects page, where every project is. */
export function FoldersIcon() {
	return (
		<Lucide>
			<path d="M20 5a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2V3a2 2 0 0 1 2-2h2.5a1.5 1.5 0 0 1 1.2.6l.6.8a1.5 1.5 0 0 0 1.2.6z" />
			<path d="M3 8.268a2 2 0 0 0-1 1.738V19a2 2 0 0 0 2 2h11a2 2 0 0 0 1.73-1" />
		</Lucide>
	);
}

/** Lucide's folder-plus: add a conversation to a project. */
export function FolderPlusIcon() {
	return (
		<Lucide>
			<path d="M12 10v6" />
			<path d="M9 13h6" />
			<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z" />
		</Lucide>
	);
}

/** Lucide's folder-minus: take a conversation out of its project. */
export function FolderMinusIcon() {
	return (
		<Lucide>
			<path d="M9 13h6" />
			<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z" />
		</Lucide>
	);
}

/** Lucide's chevron-down: a combobox's list to open. */
export function ChevronDownIcon() {
	return (
		<Lucide>
			<path d="m6 9 6 6 6-6" />
		</Lucide>
	);
}

/** Lucide's file-plus: add a file to the documents. */
export function FilePlusIcon() {
	return (
		<Lucide>
			<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" />
			<path d="M14 2v4a2 2 0 0 0 2 2h4" />
			<path d="M9 15h6" />
			<path d="M12 18v-6" />
		</Lucide>
	);
}

/** Lucide's map: the Google Maps connector. */
export function MapIcon() {
	return (
		<Lucide>
			<path d="M14.106 5.553a2 2 0 0 0 1.788 0l3.659-1.83A1 1 0 0 1 21 4.619v12.764a1 1 0 0 1-.553.894l-4.553 2.277a2 2 0 0 1-1.788 0l-4.212-2.106a2 2 0 0 0-1.788 0l-3.659 1.83A1 1 0 0 1 3 19.381V6.618a1 1 0 0 1 .553-.894l4.553-2.277a2 2 0 0 1 1.788 0z" />
			<path d="M15 5.764v15" />
			<path d="M9 3.236v15" />
		</Lucide>
	);
}

/** Lucide's map pin: where an event is. */
export function MapPinIcon() {
	return (
		<Lucide>
			<path d="M20 10c0 4.993-5.539 10.193-7.399 11.799a1 1 0 0 1-1.202 0C9.539 20.193 4 14.993 4 10a8 8 0 0 1 16 0" />
			<circle cx="12" cy="10" r="3" />
		</Lucide>
	);
}

/** Lucide's calendar: the family calendar's connector. */
export function CalendarIcon() {
	return (
		<Lucide>
			<path d="M8 2v4" />
			<path d="M16 2v4" />
			<rect width="18" height="18" x="3" y="4" rx="2" />
			<path d="M3 10h18" />
		</Lucide>
	);
}

/** Lucide's plug: a connector the owner added to the catalog. */
export function PlugIcon() {
	return (
		<Lucide>
			<path d="M12 22v-5" />
			<path d="M9 8V2" />
			<path d="M15 8V2" />
			<path d="M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z" />
		</Lucide>
	);
}

/**
 * A connector's icon, by its id (`connectors.ts`): a plug for one the owner added, a grid for the family's apps, the
 * globe for the web.
 */
export function ConnectorIcon({ id, builtIn = true }: { id: string; builtIn?: boolean }) {
	if (!builtIn) {
		return <PlugIcon />;
	}
	if (id === FAMILY_APPS) {
		return <LayoutGridIcon />;
	}
	if (id === "maps") {
		return <MapIcon />;
	}
	if (id === "calendar") {
		return <CalendarIcon />;
	}
	return <GlobeIcon />;
}

/** The family's apps: Lucide's layout-grid. */
export function LayoutGridIcon() {
	return (
		<Lucide>
			<rect width="7" height="7" x="3" y="3" rx="1" />
			<rect width="7" height="7" x="14" y="3" rx="1" />
			<rect width="7" height="7" x="14" y="14" rx="1" />
			<rect width="7" height="7" x="3" y="14" rx="1" />
		</Lucide>
	);
}

/** A page that opens elsewhere: Lucide's external-link. */
export function ExternalLinkIcon() {
	return (
		<Lucide>
			<path d="M15 3h6v6" />
			<path d="M10 14 21 3" />
			<path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
		</Lucide>
	);
}

/** Hidden from Mamilou: Lucide's eye-off. */
export function EyeOffIcon() {
	return (
		<Lucide>
			<path d="M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49" />
			<path d="M14.084 14.158a3 3 0 0 1-4.242-4.242" />
			<path d="M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143" />
			<path d="m2 2 20 20" />
		</Lucide>
	);
}

/** What something costs: a coin with a dollar sign. */
export function CircleDollarSignIcon() {
	return (
		<Lucide>
			<circle cx="12" cy="12" r="10" />
			<path d="M16 8h-6a2 2 0 1 0 0 4h4a2 2 0 1 1 0 4H8" />
			<path d="M12 18V6" />
		</Lucide>
	);
}
