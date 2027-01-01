// The owner's rule that the derive runs nothing outside the process: no git binary, no harness binary. Every spawn
// under src/ sits where a process is the point (a launch, the sandbox, the fence's own tools), and nowhere a derive
// reads from: the request, session, store, listings, and walk folders of a plug-in, the profile's measurement, the
// request renderers. A spawn that creeps into a reading passes typecheck and lint alike, so the census holds it:
// the imports as bun's own parser lists them (static, dynamic, or required, a comment or a string passed over),
// and the collector's entry points by name.
import { expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathsUnder } from "../../../src/shared/fs.ts";
import { CHILD_CAP } from "../../helpers/host/constants.ts";

setDefaultTimeout(CHILD_CAP);

const REPO_ROOT = resolve(import.meta.dir, "..", "..", "..");
const SRC = resolve(REPO_ROOT, "src");

// The modules a spawn comes from, with or without node's prefix; the collector's entry points, aliased or not, and
// bun's own spawns, read off the source with its comments stripped by the same transpiler.
const SPAWNING_MODULES = new Set(["node:child_process", "child_process", "execa"]);
const DIRECT_SPAWN =
  /\b(?:runCollectedSync|runCollected|driveLines)\b|\bBun\.(?:spawnSync|spawn)\b|\bBun\.\$/;
const transpiler = new Bun.Transpiler({ loader: "ts" });

// Whether a module's source spawns: an import of a spawning module in any form, a collector call, or bun's own.
function spawns(source: string): boolean {
  return (
    transpiler.scanImports(source).some((entry) => SPAWNING_MODULES.has(entry.path)) ||
    DIRECT_SPAWN.test(transpiler.transformSync(source))
  );
}

// The forms the census must see, and the ones it must pass over: the matcher is held to both before it reads the tree.
const SPAWNING_FORMS = [
  'import { execa } from "execa";',
  'import { spawn } from "node:child_process";',
  "import { execFileSync } from 'child_process';",
  'const { spawn } = await import("node:child_process");',
  "const { spawnSync } = await import(`node:child_process`);",
  'const child = require("child_process");',
  'import * as processes from "node:child_process";',
  'import { runCollectedSync as run } from "../../sandbox/process/util.ts";',
  "const result = runCollected(argv, options);",
  "driveLines(argv, options)",
  'const child = Bun.spawn(["git", "status"]);',
  "const done = Bun.spawnSync([program]);",
  "const out = await Bun.$`git status`.text();",
];
const SPAWNLESS_FORMS = [
  'import { readFileSync } from "node:fs";',
  "const collected = collectResults(rows);",
  'const name = "child_processes";',
  '// import { spawn } from "node:child_process";',
  "const text = 'import { spawn } from \"node:child_process\";';",
  'import { spawn } from "node:child_processes";',
  "// runCollected(argv, options) ran here once",
  "/* driveLines(argv, options) */",
  "const spawned = Bun.spawnless;",
];

// Where a process is the point: a plug-in's launch folder, the contract's launcher, the sandbox, and the fence.
const SPAWNING_FOLDERS = [
  /^harnesses\/[^/]+\/launch\//,
  /^harnesses\/contract\/harness\/launch\.ts$/,
  /^sandbox\//,
];

// The readings that still ask a binary, each with what it asks for; a reader for each is unbuilt.
const REMAINING: Readonly<Record<string, string>> = {
  "harnesses/opencode/discovery/discovery.ts":
    "opencode's discovery asks git for the readings its in-process reader replaces",
  "harnesses/opencode/request/derive.ts":
    "opencode's derive asks git for the work tree's top level",
  "harnesses/opencode/session/project.ts":
    "opencode's project id asks git for the repository's directories and remote, and hg for its root",
};

function spawnSites(): string[] {
  return pathsUnder(SRC, (entry) => entry.isFile() && entry.name.endsWith(".ts"))
    .filter((path) => spawns(readFileSync(join(SRC, path), "utf8")))
    .map((path) => path.split("\\").join("/"))
    .sort();
}

test("the census sees every spawning form and passes the spawnless ones", () => {
  expect(SPAWNING_FORMS.filter((form) => !spawns(form))).toEqual([]);
  expect(SPAWNLESS_FORMS.filter((form) => spawns(form))).toEqual([]);
});

test("every spawn under src/ sits where a process is the point, or is one of the named readings still asking a binary", () => {
  const sites = spawnSites();
  const unexpected = sites.filter(
    (site) => !SPAWNING_FOLDERS.some((folder) => folder.test(site)) && !(site in REMAINING),
  );
  expect(unexpected).toEqual([]);

  // A named reading that no longer spawns is a stale entry; one whose file is not here yet is a reading another
  // track lands beside this one, so the census stays green in either landing order.
  const stale = Object.keys(REMAINING).filter(
    (site) => !sites.includes(site) && existsSync(join(SRC, site)),
  );
  expect(stale).toEqual([]);
});
