// The derive rules' identity: a digest of the repository sources a derive runs, which every profile records as
// `rules_digest`, so an edited rule rebuilds a stored profile on first use or refuses it (build.ts, staleDigests).
//
// The sources are the entries and what they import, transitively, read with bun's import scanner: the plug-in's
// harness.ts (the plug-in as it runs, its launch included, since the profile was measured under that launch) and
// every module under profile/measure and profile/probe. A relative specifier resolves as written (every one here
// carries its extension) and must name a file. A package (pinned by the lockfile) or a node builtin is not followed.
// Files under src/ alone are hashed. On bun 1.5.0 the scanner lists `import`, `export ... from`, `export *` and a
// dynamic `import()` as edges, and no type-only form (measured).
//
// Of a file, what can change a request is hashed, so a landing that edits only comments keeps every cached profile:
//   a .ts or .json file  -> its parse tree, the node kinds and the tokens' text; a comment, a JSDoc block or a reflow
//                           of the space between tokens moves nothing, a line break the parser reads as a
//                           statement's end does
//   any other file       -> its bytes, where the space is the content
//
// A checkout computes a digest under bun, through the Bun global (which src/ may not import) and the installed
// typescript's own process. The bundle never loads this module: scripts/bundle_entries.ts stamps the digests in its
// place, so the shipped bundle carries neither, and under node a digest is refused by name. The cases sit beside the
// probe digest's in tests/profile/build/build.test.ts, the bundle's control in tests/scripts/build/build.test.ts.
import { createHash, type Hash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, extname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { SKIP, visit } from "tree-visit";
import { type Node, type SourceFile, SyntaxKind } from "typescript/ast";
import { isJSDocNodeKind, isTokenKind } from "typescript/ast/is";
import { API } from "typescript/async";
import { isFileSync, pathsUnder, within } from "../../../shared/fs.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = dirname(dirname(dirname(HERE)));
// The modules every derive runs beside its plug-in's: the measurement that fills a profile's slots, and the probe.
const SHARED_FOLDERS = ["profile/measure", "profile/probe"];
const MODULE_EXTENSION = ".ts";
// The files TypeScript's parser reads, hashed as their parse tree; any other file is hashed as its bytes.
const PARSED_EXTENSIONS = [MODULE_EXTENSION, ".json"];

/** What this module reads of bun: the transpiler's module scan, its imports. */
interface ImportScanner {
  scan(code: string): { readonly imports: readonly { readonly path: string }[] };
}

/** The Bun global as this module reads it. */
interface BunHost {
  Transpiler: new (options: { loader: "ts" }) => ImportScanner;
}

// The scanner, from the Bun global; the one read of it in src/, since a checkout computes digests under bun alone.
function scanner(): ImportScanner {
  const bun = (globalThis as { Bun?: BunHost }).Bun;
  if (bun === undefined) {
    throw new Error(
      "the derive digest is computed by bun's import scanner in a checkout; under node, run the built package, which carries the digests stamped at build time (scripts/bundle_entries.ts)",
    );
  }

  return new bun.Transpiler({ loader: "ts" });
}

/**
 * The entries under `src` plug-in `name`'s derive runs from, by path under src/: its harness.ts, then every module
 * under profile/measure and profile/probe.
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

// The files under `src` the module `file` imports, by path under src/: a relative specifier resolves as written and
// must name a file, a package or a builtin stays out, and a file outside src/ (the package manifest) is not followed.
// `scan` reads the module whole; bun's faster `scanImports` also matches dead or shadowed require calls.
function importedFiles(transpiler: ImportScanner, src: string, file: string): string[] {
  const absolute = join(src, file);
  const imported: string[] = [];
  for (const found of transpiler.scan(readFileSync(absolute, "utf8")).imports) {
    if (!found.path.startsWith(".")) continue;

    const target = resolve(dirname(absolute), found.path);
    if (!isFileSync(target)) throw new Error(`${file} imports ${found.path}, which is no file`);
    if (!within(src, target)) continue;

    imported.push(relative(src, target).split(sep).join("/"));
  }

  return imported;
}

/**
 * The files under `src` the `entries` import, transitively, by path under src/, sorted: a relative specifier resolves
 * as written and must name a file, a package or a builtin stays out, a type-only import is no edge, and a file
 * outside src/ (the package manifest) is not followed.
 *
 * @throws {Error} an entry is no file, or a relative specifier names none, by the importing file and the specifier
 */
export function rulesClosure(src: string, entries: readonly string[]): string[] {
  const root = resolve(src);
  const transpiler = scanner();
  const files = [...entries];
  const seen = new Set<string>();
  for (const file of files) {
    if (seen.has(file)) continue;
    if (!isFileSync(join(root, file))) throw new Error(`${file} is no file under ${root}`);

    seen.add(file);
    if (file.endsWith(MODULE_EXTENSION)) files.push(...importedFiles(transpiler, root, file));
  }

  return [...seen].sort();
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
// added, renamed, or moved file moves it and where the tree sits on disk does not. The parser is the installed
// typescript's own process, held for the whole walk.
async function digestOf(src: string, files: readonly string[]): Promise<string> {
  await using api = new API({ cwd: src });
  const hash = createHash("sha256");
  for (const file of files) {
    hash.update(`${file}\n`);
    const path = join(src, file);
    if (PARSED_EXTENSIONS.includes(extname(file))) {
      await using retained = await api.createSourceFile(file, readFileSync(path, "utf8"));
      hashTree(hash, retained.sourceFile);
      continue;
    }

    const bytes = readFileSync(path);
    hash.update(`${bytes.length}\n`);
    hash.update(bytes);
  }

  return `sha256:${hash.digest("hex")}`;
}

/** The digest of plug-in `name`'s derive rules as the sources under `src` stand, this checkout's by default: the closure of its entries, each file as its parse tree or its bytes, hashed; in the bundle, the build's stamp of the same. */
export async function rulesDigest(name: string, src: string = SRC): Promise<string> {
  const root = resolve(src);

  return digestOf(root, rulesClosure(root, rulesEntries(root, name)));
}
