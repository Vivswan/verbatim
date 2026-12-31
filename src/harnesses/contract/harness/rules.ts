// The derive rules' identity: a digest of the repository sources a derive runs and the build judges a profile by,
// which every profile records as `rules_digest`, so an edited rule rebuilds a stored profile on first use or refuses
// it (store/digest.ts, staleDigests).
//
// The sources are the entries and what they import, transitively: the plug-in's harness.ts (the plug-in as it runs,
// its launch included, since the profile was measured under that launch) and every module under profile/build,
// profile/measure, profile/probe and profile/settings/measure. The build decides what a profile holds and whether it
// is exact, so a moved judgment rebuilds a stored profile as a moved rule does; the settings stage's reading of the
// binary is what the stored settings member follows, so a changed classifier, bisection or report moves the digest too.
//
// A .ts file's edges are the module specifiers its parse tree collects (an import, a re-export, an `import()` of a
// literal), a type-only form passed over. A relative specifier resolves as written (every one here carries its
// extension) and must name a file. A package (pinned by the lockfile) or a node builtin is not followed. Files under
// src/ alone are hashed.
//
// Of a file, what can change a request is hashed, so a landing that edits only comments keeps every cached profile:
//   a .ts or .json file  -> its parse tree, the node kinds and the tokens' text; a comment, a JSDoc block or a reflow
//                           of the space between tokens moves nothing, a line break the parser reads as a
//                           statement's end does
//   any other file       -> its bytes, where the space is the content
//
// A checkout parses through the installed typescript's own process. The bundle never loads this module:
// scripts/bundle_entries.ts stamps the digests in its place. The cases sit beside the probe digest's in
// tests/profile/store/digest.test.ts, the bundle's control in tests/scripts/build/build.test.ts.
import { createHash, type Hash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, extname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { SKIP, visit } from "tree-visit";
import {
  type ExportDeclaration,
  type ImportClause,
  type NamedExportBindings,
  type NamedImportBindings,
  type Node,
  type SourceFile,
  SyntaxKind,
} from "typescript/ast";
import {
  isCallExpression,
  isExportDeclaration,
  isImportDeclaration,
  isJSDocNodeKind,
  isNamedImportsOrExports,
  isStringLiteralLikeNode,
  isTokenKind,
  isTypeOnlyImportDeclaration,
} from "typescript/ast/is";
import { API } from "typescript/async";
import { isFileSync, pathsUnder, within } from "../../../shared/fs.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = dirname(dirname(dirname(HERE)));
// The modules every derive runs beside its plug-in's, and the ones that judge or read what it runs on: the build,
// the measurement that fills a profile's slots, the probe, and the settings stage.
const SHARED_FOLDERS = [
  "profile/build",
  "profile/measure",
  "profile/probe",
  "profile/settings/measure",
];
const MODULE_EXTENSION = ".ts";
// The files TypeScript's parser reads, hashed as their parse tree; any other file is hashed as its bytes.
const PARSED_EXTENSIONS = [MODULE_EXTENSION, ".json"];

/**
 * The entries under `src` plug-in `name`'s derive runs from, by path under src/: its harness.ts, then every module
 * under profile/build, profile/measure, profile/probe and profile/settings/measure.
 *
 * @throws {Error} the plug-in has no harness.ts under src/harnesses, or a shared folder is not there
 */
export function rulesEntries(src: string, name: string): string[] {
  const harness = `harnesses/${name}/harness/harness.ts`;
  if (!isFileSync(join(src, harness))) throw new Error(`${harness} is not under ${src}`);

  const shared = SHARED_FOLDERS.flatMap((folder) =>
    pathsUnder(
      join(src, folder),
      (entry) => entry.isFile() && entry.name.endsWith(MODULE_EXTENSION),
    ).map((file) => `${folder}/${file}`),
  );

  return [harness, ...shared];
}

// Whether an import's or re-export's `bindings` are a named list binding types alone, `{ type A, type B }`. bun's
// transpiler, which runs a checkout's modules, drops such a statement whole, where tsc's verbatim emit keeps a bare
// `import {}` or `export {} from`. An empty list is a side-effect import, kept.
function bindsTypesAlone(bindings: NamedImportBindings | NamedExportBindings | undefined): boolean {
  if (bindings === undefined || !isNamedImportsOrExports(bindings)) return false;

  return bindings.elements.length > 0 && bindings.elements.every((element) => element.isTypeOnly);
}

function importEdge(clause: ImportClause | undefined): boolean {
  if (clause === undefined) return true;
  if (isTypeOnlyImportDeclaration(clause)) return false;

  return clause.name !== undefined || !bindsTypesAlone(clause.namedBindings);
}

function exportEdge(declaration: ExportDeclaration): boolean {
  return !declaration.isTypeOnly && !bindsTypesAlone(declaration.exportClause);
}

// Whether the module `specifier` names is an edge, read off the node the parser collected the specifier from: the
// parser lists a type-only import or re-export, and the `import("x").T` type, beside the forms the transpiler keeps.
// A call it collected a literal from is an import call of some phase (`import()`, `import.defer()`), an edge whether
// the call runs or not, since a .ts file's `require` is not collected.
function isEdge(specifier: Node): boolean {
  const owner = specifier.parent;
  if (isImportDeclaration(owner)) return importEdge(owner.importClause);
  if (isExportDeclaration(owner)) return exportEdge(owner);

  return isCallExpression(owner);
}

// The files under `src` the module `file` imports, by path under src/: a relative specifier resolves as written and
// must name a file, a package or a builtin stays out, and a file outside src/ (the package manifest) is not followed.
async function importedFiles(api: API, src: string, file: string): Promise<string[]> {
  const absolute = join(src, file);
  await using retained = await api.createSourceFileFromFile(absolute);
  const imported: string[] = [];
  for (const specifier of retained.sourceFile.imports) {
    if (!isStringLiteralLikeNode(specifier) || !isEdge(specifier)) continue;
    if (!specifier.text.startsWith(".")) continue;

    const target = resolve(dirname(absolute), specifier.text);
    if (!isFileSync(target)) throw new Error(`${file} imports ${specifier.text}, which is no file`);
    if (!within(src, target)) continue;

    imported.push(relative(src, target).split(sep).join("/"));
  }

  return imported;
}

// The `entries` and every file they import, transitively, under `src`, sorted; each .ts file is parsed through `api`.
async function closureOf(api: API, src: string, entries: readonly string[]): Promise<string[]> {
  const files = [...entries];
  const seen = new Set<string>();
  for (const file of files) {
    if (seen.has(file)) continue;
    if (!isFileSync(join(src, file))) throw new Error(`${file} is no file under ${src}`);

    seen.add(file);
    if (file.endsWith(MODULE_EXTENSION)) files.push(...(await importedFiles(api, src, file)));
  }

  return [...seen].sort();
}

/**
 * The files under `src` the `entries` import, transitively, by path under src/, sorted: a relative specifier resolves
 * as written and must name a file, a package or a builtin stays out, a type-only import is no edge, and a file
 * outside src/ (the package manifest) is not followed.
 *
 * @throws {Error} an entry is no file, or a relative specifier names none, by the importing file and the specifier
 */
export async function rulesClosure(src: string, entries: readonly string[]): Promise<string[]> {
  const root = resolve(src);
  await using api = new API({ cwd: root });

  // Awaited here, since the parser's process closes as this function returns.
  return await closureOf(api, root, entries);
}

// `sourceFile`'s tree into `hash`, in preorder: a node's kind by name as it is entered, a token's text by its length
// and bytes, and a close mark as it is left, so the tree's shape is hashed and not the token list alone. A JSDoc
// block is a comment, skipped with the tag nodes inside it.
function hashTree(hash: Hash, sourceFile: SourceFile): void {
  visit<Node>(sourceFile, {
    // tree-visit types a node's children mutable, and the parser hands them read-only; the walk writes none.
    getChildren: (node) => [...node.getChildren(sourceFile)],
    onEnter: (node) => {
      if (isJSDocNodeKind(node.kind)) return SKIP;

      hash.update(`${SyntaxKind[node.kind]}\n`);
      if (!isTokenKind(node.kind)) return;

      const token = node.getText(sourceFile);
      hash.update(`${token.length}\n${token}\n`);
    },
    onLeave: () => {
      hash.update("/\n");
    },
  });
}

// sha256 over `files` under `src`, in the order given, each by its path under src/ and its reading, so an edited,
// added, renamed, or moved file moves it and where the tree sits on disk does not.
async function digestOf(api: API, src: string, files: readonly string[]): Promise<string> {
  const hash = createHash("sha256");
  for (const file of files) {
    hash.update(`${file}\n`);
    const path = join(src, file);
    if (PARSED_EXTENSIONS.includes(extname(file))) {
      await using retained = await api.createSourceFileFromFile(path);
      hashTree(hash, retained.sourceFile);
      continue;
    }

    const bytes = readFileSync(path);
    hash.update(`${bytes.length}\n`);
    hash.update(bytes);
  }

  return `sha256:${hash.digest("hex")}`;
}

/**
 * The digest of plug-in `name`'s derive rules as the sources under `src` stand, this checkout's by default: the
 * closure of its entries, each file as its parse tree or its bytes, hashed through the installed typescript's own
 * process; in the bundle, the build's stamp of the same.
 */
export async function rulesDigest(name: string, src: string = SRC): Promise<string> {
  const root = resolve(src);
  await using api = new API({ cwd: root });

  // Awaited here, since the parser's process closes as this function returns.
  return await digestOf(api, root, await closureOf(api, root, rulesEntries(root, name)));
}
