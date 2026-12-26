// What ties an extension to another or to the app, read from the source with TypeScript, as in `names.ts`: the modules
// it imports, types included, and the names of another's tools and stored things that it writes, in its code or in a
// text for the model. And what ties the app to what an extension stores: the documents it reaches, whatever the way,
// and their names.
import { dirname, relative, resolve, sep } from "node:path";
import { type Identifier, type Node, SyntaxKind } from "typescript/unstable/ast";
import {
	isCallExpression,
	isExportDeclaration,
	isIdentifier,
	isImportDeclaration,
	isImportTypeNode,
	isLiteralTypeNode,
	isObjectLiteralExpression,
	isPropertyAssignment,
	isShorthandPropertyAssignment,
	isStringLiteral,
	isTemplateLiteralToken,
	isVariableDeclaration,
} from "typescript/unstable/ast/is";
import { API, type Checker, type Symbol as Named, type NodeHandle, SymbolFlags } from "typescript/unstable/sync";
import { HISTORY, namesIn, propertiesOf } from "./names.ts";

/**
 * What each module is tied to, sorted, without the modules that are tied to nothing. A module is its path in `src/`
 * without its ending, and without `extensions/`: `calendar/calendar-model`, `shared/text`, `agent/tools`.
 */
export type Ties = Record<string, string[]>;

const SHARED = "shared";
/** The parts of `src/` that are the app's: an extension has none of these names. */
const APP = new Set(["agent", "server", "ui", "config", "i18n"]);

/** The extension `module` belongs to, `SHARED`, or `undefined` for the app. */
function ownerOf(module: string): string | undefined {
	const [top = ""] = module.split("/");
	return APP.has(top) ? undefined : top;
}

/** Whether the string `node` is the path of a module: imported, exported again, loaded later, or in a type. */
function isModulePath({ parent }: Node): boolean {
	return (
		isImportDeclaration(parent) ||
		isExportDeclaration(parent) ||
		(isLiteralTypeNode(parent) && isImportTypeNode(parent.parent)) ||
		(isCallExpression(parent) && parent.expression.getText() === "import")
	);
}

/** What gives a tool its name: `defineTool({ name })`, or a constant named `…_TOOL`. */
function toolName(node: Node): Node | undefined {
	if (isVariableDeclaration(node)) {
		return node.name.getText().endsWith("_TOOL") ? node.initializer : undefined;
	}
	if (!(isCallExpression(node) && isIdentifier(node.expression) && node.expression.text === "defineTool")) {
		return undefined;
	}
	const [tool] = node.arguments;
	for (const property of tool !== undefined && isObjectLiteralExpression(tool) ? tool.properties : []) {
		if (isPropertyAssignment(property) && property.name.getText() === "name") {
			return property.initializer;
		}
		if (isShorthandPropertyAssignment(property) && property.name.getText() === "name") {
			return property.name;
		}
	}
	return undefined;
}

/** The kind of the document `node` declares, when it does: `const Notes = defineDoc({ kind: … })`, or a family. */
function kindDeclared(checker: Checker, node: Node): string | undefined {
	const made = isVariableDeclaration(node) ? node.initializer : undefined;
	if (made === undefined || !isCallExpression(made) || !/^defineDoc(Family)?$/.test(made.expression.getText())) {
		return undefined;
	}
	const [given] = made.arguments;
	const kind = given && isObjectLiteralExpression(given) ? propertiesOf(given).get("kind") : undefined;
	const type = kind && checker.getTypeAtLocation(kind);
	return type?.isStringLiteralType() ? type.value : undefined;
}

/** What tells the declaration `handle` points to from every other. */
const placeOf = ({ path, index }: NodeHandle): string => `${path}:${index}`;

/**
 * What says which of the documents `kinds` holds, by where each is declared, a name stands for: the constant itself,
 * imported under any name, exported again by another module, or given to another constant.
 */
function documentsNamed(checker: Checker, kinds: ReadonlyMap<string, string>) {
	return function kindOf(named: Named | undefined): string | undefined {
		const symbol = named !== undefined && named.flags & SymbolFlags.Alias ? checker.getAliasedSymbol(named) : named;
		const declared = symbol?.valueDeclaration;
		const kind = declared && kinds.get(placeOf(declared));
		if (kind !== undefined) {
			return kind;
		}
		const node = declared?.kind === SyntaxKind.VariableDeclaration ? declared.resolve() : undefined;
		const given = node && isVariableDeclaration(node) ? node.initializer : undefined;
		return given && isIdentifier(given) ? kindOf(checker.getSymbolAtLocation(given)) : undefined;
	};
}

/** Whether `text` names `name`. A name of one plain word, as `skill`, is also a word: it counts only when alone. */
function says(text: string, name: string): boolean {
	return /[_.]/.test(name)
		? text
				.split(name)
				.some((before, at, all) => at < all.length - 1 && !/[\w.]$/.test(before) && !/^[\w-]/.test(all[at + 1] ?? ""))
		: text === name;
}

/**
 * The ties of the project at `root`: what an extension imports or names of another's or of the app's, and what the
 * shared library does of either. The app may import and name everything but the documents, which only their extension
 * reads and writes: neither the constant of one, nor its name in a string. `HISTORY` alone names them, since it reads
 * the rows an older version stored, before any extension opens a document.
 */
export function tiesIn(root: string): Ties {
	const source = resolve(root, "src");
	const config = resolve(root, "tsconfig.json");
	const moduleAt = (path: string) =>
		relative(source, path)
			.split(sep)
			.join("/")
			.replace(/\.tsx?$/, "")
			.replace(/^extensions\//, "");
	const found = new Map<string, Set<string>>();
	const tie = (module: string, to: string) => found.set(module, (found.get(module) ?? new Set()).add(to));

	/** Each name an extension gives a tool or a stored thing, with the extension. */
	const names = new Map<string, string>();
	/** The kind of each document an extension declares, by where it does. */
	const kinds = new Map<string, string>();
	const { documents, messages, tasks } = namesIn(root);
	for (const [name, places] of [documents, messages, tasks].flatMap((sort) => [...sort])) {
		const [extension = ""] = name.split(".");
		names.set(name, extension);
		for (const place of places) {
			const module = moduleAt(resolve(root, place.replace(/:\d+$/, "")));
			if (ownerOf(module) !== extension) {
				tie(module, name);
			}
		}
	}

	const texts: { module: string; owner: string | undefined; text: string }[] = [];
	/** The names the app's modules write, whatever they stand for. */
	const written: { module: string; name: Identifier }[] = [];
	const api = new API({ cwd: root });
	try {
		const project = api.updateSnapshot({ openProjects: [config] }).getProject(config);
		if (project === undefined) {
			throw new Error(`no project at ${config}`);
		}
		const { checker, program } = project;
		for (const path of program.getSourceFileNames().filter((name) => resolve(name).startsWith(source + sep))) {
			if (HISTORY.includes(relative(root, path))) {
				continue;
			}
			const module = moduleAt(path);
			const owner = ownerOf(module);
			const visit = (node: Node): void => {
				if (owner === undefined && isIdentifier(node)) {
					written.push({ module, name: node });
				}
				if (isStringLiteral(node) && isModulePath(node)) {
					const to = node.text.startsWith(".") ? moduleAt(resolve(dirname(path), node.text)) : undefined;
					if (owner !== undefined && to !== undefined && ownerOf(to) !== owner && ownerOf(to) !== SHARED) {
						tie(module, to);
					}
					return;
				}
				if (isStringLiteral(node) || isTemplateLiteralToken(node)) {
					texts.push({ module, owner, text: node.text });
				}
				// `{ note_edit: … }` names a tool. A key of one word doesn't: every tool has an `execute`, a tool's name too.
				if (isPropertyAssignment(node) && isIdentifier(node.name) && node.name.text.includes("_")) {
					texts.push({ module, owner, text: node.name.text });
				}
				if (owner === undefined) {
					node.forEachChild(visit);
					return;
				}
				const kind = kindDeclared(checker, node);
				if (kind !== undefined && isVariableDeclaration(node)) {
					const declared = checker.getSymbolAtLocation(node.name)?.valueDeclaration;
					if (declared !== undefined) {
						kinds.set(placeOf(declared), kind);
					}
				}
				const named = toolName(node);
				const type = named && checker.getTypeAtLocation(named);
				// The extension that defines a tool owns it, wherever its name is written.
				if (type?.isStringLiteralType() && owner !== SHARED && (isCallExpression(node) || !names.has(type.value))) {
					names.set(type.value, owner);
				}
				node.forEachChild(visit);
			};
			program.getSourceFile(path)?.forEachChild(visit);
		}
		const kindOf = documentsNamed(checker, kinds);
		for (const [index, symbol] of checker.getSymbolAtLocation(written.map(({ name }) => name)).entries()) {
			const kind = kindOf(symbol);
			if (kind !== undefined) {
				tie(written[index]?.module ?? "", kind);
			}
		}
	} finally {
		api.close();
	}
	for (const { module, owner, text } of texts) {
		for (const [name, extension] of names) {
			const kept = owner === undefined ? documents.has(name) : extension !== owner;
			if (kept && says(text, name)) {
				tie(module, name);
			}
		}
	}
	return Object.fromEntries([...found.keys()].sort().map((module) => [module, [...(found.get(module) ?? [])].sort()]));
}
