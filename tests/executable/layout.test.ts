// The executable lays its programs out once and runs one in node's place by its path: a half-laid root read as
// complete would spawn a program that is not there, a launcher named .mjs (the example's fetched one) turned away
// would reach the cli's parser, and a command line read as a program would run nothing a user asked for.
import { expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdtempDisposableSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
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

const MANIFEST = '{"type":"module"}\n';
const WORKER = "dist/git/worker.js";
const ASSETS: Assets = new Map([
  [MANIFEST_ASSET, new TextEncoder().encode(MANIFEST)],
  [NOTICES_ASSET, new TextEncoder().encode("# Notices\n")],
  [WORKER, new TextEncoder().encode("console.log(1);\n")],
]);
const EXECUTABLE_BITS = 0o111;
const DIGEST = "0123abcd";

test("layOut writes every asset under the root, the programs alone executable, and reads none once the root stands", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-layout-"));
  const root = join(scratch.path, "cache", LAYOUT_DIR, DIGEST);
  let reads = 0;
  const assets = (): Assets => {
    reads += 1;
    return ASSETS;
  };

  expect(layOut(root, assets)).toBe(root);
  expect(readFileSync(join(root, MANIFEST_ASSET), "utf8")).toBe(MANIFEST);
  expect(readFileSync(join(root, NOTICES_ASSET), "utf8")).toBe("# Notices\n");
  expect(statSync(join(root, WORKER)).mode & EXECUTABLE_BITS).toBe(EXECUTABLE_BITS);
  expect(statSync(join(root, MANIFEST_ASSET)).mode & EXECUTABLE_BITS).toBe(0);
  expect(statSync(join(root, NOTICES_ASSET)).mode & EXECUTABLE_BITS).toBe(0);
  expect(existsSync(`${root}.${process.pid}`)).toBe(false);
  expect(statSync(root).mode & EXECUTABLE_MODE).toBe(EXECUTABLE_MODE);

  expect(layOut(root, assets)).toBe(root);
  expect(reads).toBe(1);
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
});
