// The executable lays its programs out once and runs one in node's place by its path: a half-laid root read as
// complete would spawn a program that is not there, a launcher named .mjs (the example's fetched one) turned away
// would reach the cli's parser, and a command line read as a program would run nothing a user asked for.
import { expect, setDefaultTimeout, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempDisposableSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import {
  type Assets,
  LAYOUT_DIR,
  layOut,
  MANIFEST_ASSET,
  NOTICES_ASSET,
  programOf,
} from "../../src/executable/layout.ts";
import { EXECUTABLE_MODE } from "../../src/shared/fs.ts";
import { STORE_CAP } from "../helpers/host/constants.ts";

setDefaultTimeout(STORE_CAP);

const WORKER = "dist/git/worker.js";
const TEXTS: readonly [key: string, text: string][] = [
  [MANIFEST_ASSET, '{"type":"module"}\n'],
  [NOTICES_ASSET, "# Notices\n"],
  [WORKER, "console.log(1);\n"],
];
const ASSETS: Assets = new Map(TEXTS.map(([key, text]) => [key, new TextEncoder().encode(text)]));
const EXECUTABLE_BITS = 0o111;
const DIGEST = "0123abcd";

// Each asset's text as laid under `root`.
function laidTexts(root: string): readonly [key: string, text: string][] {
  return TEXTS.map(([key]) => [key, readFileSync(join(root, key), "utf8")]);
}

// An asset read that halts after its first entry, as a crash mid-lay-out leaves the loop.
function haltedAfterFirst(assets: Assets): Assets {
  const [first] = assets;
  const halted: Iterable<[string, Uint8Array]> = {
    *[Symbol.iterator]() {
      if (first !== undefined) yield first;
      throw new Error("the asset read halted");
    },
  };

  return halted as Assets;
}

test("layOut writes every asset under the root, the programs alone executable, and reads none once the root stands", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-layout-"));
  const root = join(scratch.path, "cache", LAYOUT_DIR, DIGEST);
  let reads = 0;
  const assets = (): Assets => {
    reads += 1;
    return ASSETS;
  };

  expect(layOut(root, assets)).toBe(root);
  expect(laidTexts(root)).toEqual(TEXTS);
  expect(statSync(join(root, WORKER)).mode & EXECUTABLE_BITS).toBe(EXECUTABLE_BITS);
  expect(statSync(join(root, MANIFEST_ASSET)).mode & EXECUTABLE_BITS).toBe(0);
  expect(statSync(join(root, NOTICES_ASSET)).mode & EXECUTABLE_BITS).toBe(0);
  expect(readdirSync(dirname(root))).toEqual([DIGEST]);
  expect(statSync(root).mode & EXECUTABLE_MODE).toBe(EXECUTABLE_MODE);

  expect(layOut(root, assets)).toBe(root);
  expect(reads).toBe(1);
});

test("a lay-out whose asset read halts midway leaves no root, and the next call lays the tree whole", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-layout-halted-"));
  const root = join(scratch.path, "cache", LAYOUT_DIR, DIGEST);
  let reads = 0;
  const assets = (): Assets => {
    reads += 1;
    return reads === 1 ? haltedAfterFirst(ASSETS) : ASSETS;
  };

  expect(() => layOut(root, assets)).toThrow("the asset read halted");
  expect(existsSync(root)).toBe(false);
  expect(readdirSync(dirname(root))).toEqual([]);
  expect(layOut(root, assets)).toBe(root);
  expect(reads).toBe(2);
  expect(laidTexts(root)).toEqual(TEXTS);
  expect(readdirSync(dirname(root))).toEqual([DIGEST]);
});

test("programOf names an absolute path to an existing .js, .mjs or .cjs file as a file URL and nothing else", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-program-"));
  const program = join(scratch.path, "script.js");
  const launcher = join(scratch.path, "script.mjs");
  const common = join(scratch.path, "script.cjs");
  const other = join(scratch.path, "notes.json");
  for (const file of [program, launcher, common, other]) writeFileSync(file, "");

  expect(programOf(program)).toBe(pathToFileURL(program).href);
  expect(programOf(launcher)).toBe(pathToFileURL(launcher).href);
  expect(programOf(common)).toBe(pathToFileURL(common).href);
  expect(programOf(undefined)).toBeUndefined();
  expect(programOf("from")).toBeUndefined();
  expect(programOf(relative(process.cwd(), program))).toBeUndefined();
  expect(programOf(join(scratch.path, "missing.js"))).toBeUndefined();
  expect(programOf(other)).toBeUndefined();
  expect(programOf(scratch.path)).toBeUndefined();
  mkdirSync(join(scratch.path, "dir.js"));
  expect(programOf(join(scratch.path, "dir.js"))).toBeUndefined();
});
