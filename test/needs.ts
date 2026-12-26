// What an extension says it needs of the app, its exported type named `…Needs`, read from the source with TypeScript as
// in `ties.ts`: whether the compiler checks all of it where the app gives it.
import { relative, resolve, sep } from "node:path";
import { type Node, SyntaxKind } from "typescript/unstable/ast";
import {
	isAsExpression,
	isIdentifier,
	isInterfaceDeclaration,
	isMethodSignatureDeclaration,
	isPropertySignatureDeclaration,
	isTypeAliasDeclaration,
	isTypeReferenceNode,
} from "typescript/unstable/ast/is";
import { API } from "typescript/unstable/sync";

/** Names of types that make what they are given optional, or check nothing. */
const LOOSE = new Set(["Partial", "Function"]);
/** Types a cast to makes anything fit. */
const ANYTHING = new Set([SyntaxKind.AnyKeyword, SyntaxKind.NeverKeyword, SyntaxKind.UnknownKeyword]);

/** What is loose in the type `node`, a line each: a function's parameter may be left out, as any function's may. */
function looseIn(node: Node, faults: string[] = []): string[] {
	if (isPropertySignatureDeclaration(node) && node.postfixToken?.kind === SyntaxKind.QuestionToken) {
		faults.push(`${node.name.getText()} is optional: say \`| undefined\``);
	}
	if (isMethodSignatureDeclaration(node)) {
		faults.push(`${node.name.getText()} is a method: make it a property that holds a function`);
	}
	if (isTypeReferenceNode(node) && isIdentifier(node.typeName) && LOOSE.has(node.typeName.text)) {
		faults.push(`${node.getText()} is loose`);
	}
	if (node.kind === SyntaxKind.AnyKeyword) {
		faults.push(`${node.parent.getText()} is any`);
	}
	node.forEachChild((child) => {
		looseIn(child, faults);
	});
	return faults;
}

/**
 * What keeps the compiler from checking what the app gives its extensions, in the project at `root`, a line each: what is
 * optional, any or a method in what an extension says it needs, a second such type in one extension, and a cast in the
 * app to such a type, or to one that fits everywhere.
 */
export function looseNeeds(root: string): string[] {
	const extensions = resolve(root, "src", "extensions") + sep;
	const agent = resolve(root, "src", "agent") + sep;
	const config = resolve(root, "tsconfig.json");
	const faults: string[] = [];
	const said = new Map<string, string>();
	const api = new API({ cwd: root });
	try {
		const project = api.updateSnapshot({ openProjects: [config] }).getProject(config);
		if (project === undefined) {
			throw new Error(`no project at ${config}`);
		}
		for (const path of project.program.getSourceFileNames()) {
			const full = resolve(path);
			const at = relative(resolve(root, "src"), full).split(sep).join("/");
			const source = project.program.getSourceFile(path);
			if (full.startsWith(extensions)) {
				const [, extension = ""] = at.split("/");
				source?.forEachChild((node) => {
					if (
						!(isTypeAliasDeclaration(node) || isInterfaceDeclaration(node)) ||
						!node.name.text.endsWith("Needs") ||
						!node.modifiers?.some(({ kind }) => kind === SyntaxKind.ExportKeyword)
					) {
						return;
					}
					const other = said.get(extension);
					if (other !== undefined) {
						faults.push(`${at}: ${node.name.text} is a second one beside ${other}`);
					}
					said.set(extension, node.name.text);
					faults.push(...looseIn(node).map((fault) => `${at}: ${node.name.text}: ${fault}`));
				});
			} else if (full.startsWith(agent)) {
				const visit = (node: Node): void => {
					if (isAsExpression(node) && (ANYTHING.has(node.type.kind) || /Needs\b/.test(node.type.getText()))) {
						faults.push(`${at}: a cast to ${node.type.getText()}`);
					}
					node.forEachChild(visit);
				};
				source?.forEachChild(visit);
			}
		}
	} finally {
		api.close();
	}
	return faults.sort();
}
