// Each release attaches one single executable per platform, built by scripts/build_executable.ts from the node on
// PATH: Node 24 with the package inside it, laid out under the cache on the first run and imported from there, and
// running a program in node's place when a fence or the example's launcher spawns it. The release legs' smoke
// (scripts/smoke_executable.ts: the version, a session read, the one laid-out copy) runs here under the unit tier's
// scratch cache; a profile built for a version the example fetches proves the lay-out serves the fences, and the
// fetched launcher, script.mjs, run through the executable by its path proves the dispatch, which a .js-only rule
// once sent into the cli. The asset names are a contract with the release workflow, whose legs check the built file
// against them, and with the README, which lists them.
import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempDisposableSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { InlineCode, Nodes } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { findAll } from "tree-visit";
import { parse } from "yaml";
import { executableName, hostNodeRefusal, TRIPLES } from "../../../scripts/build_executable.ts";
import { PROGRAMS } from "../../../scripts/bundle_entries.ts";
import {
  LAYOUT_DIR,
  MANIFEST_ASSET,
  NOTICES_ASSET,
  PROGRAMS_DIR,
} from "../../../src/executable/layout.ts";
import { type Collected, runCollected } from "../../../src/sandbox/process/util.ts";
import { pathsUnder } from "../../../src/shared/fs.ts";
import { scaled } from "../../helpers/host/constants.ts";
import { PACKAGE_BUILD_MS } from "../../helpers/repo/build.ts";

// The build, then the example's profile built through the executable: two package builds' worth, far over either.
setDefaultTimeout(scaled(2 * PACKAGE_BUILD_MS));

const REPO_ROOT = resolve(import.meta.dir, "..", "..", "..");
const SCRIPT = join(REPO_ROOT, "scripts", "build_executable.ts");
const SMOKE = join(REPO_ROOT, "scripts", "smoke_executable.ts");
const WORKFLOW = join(REPO_ROOT, ".github", "workflows", "executables.yml");
const README = join(REPO_ROOT, "README.md");
const FIXTURE_HOME = join(REPO_ROOT, "tests", "fixtures", "sessions", "example", "home");
const SAY_HELLO = join(REPO_ROOT, "tests", "fixtures", "atif", "say-hello.atif.jsonl");
const SESSION = join(FIXTURE_HOME, ".example", "sessions", "say-hello.json");
// A version the shipped script does not report, so the example fetches it (tests/cli/profile/build.test.ts).
const FETCHED_VERSION = "2.0.0";
const FETCHED = `example@${FETCHED_VERSION}`;
// The model the say-hello trajectory names, whose profile `to` reads.
const MODEL = "example-model";
const LAID_OUT = [
  MANIFEST_ASSET,
  NOTICES_ASSET,
  ...PROGRAMS.map((name) => `${PROGRAMS_DIR}/${name}.js`),
].sort();

async function build(out: string): Promise<string> {
  const built = await runCollected([process.execPath, SCRIPT, out], {
    cwd: REPO_ROOT,
    env: process.env,
  });
  if (built.code !== 0) throw new Error(`build exited ${built.code}: ${built.stderr}`);

  return built.stdout.trim();
}

function run(file: string, args: readonly string[], cache: string): Promise<Collected> {
  return runCollected([file, ...args], {
    cwd: REPO_ROOT,
    env: { ...process.env, XDG_CACHE_HOME: cache },
  });
}

// What drifts silently: an asset name the script changes while the workflow's matrix and the README keep the old
// one, which this host's build and smoke pass under any name; the release leg's own check is the first to see it.
test("the script names one release asset per platform: the names the release workflow's matrix builds and the README lists", () => {
  const workflow = parse(readFileSync(WORKFLOW, "utf8")) as {
    jobs: { build: { strategy: { matrix: { include: { asset: string }[] } } } };
  };
  const readme = readFileSync(README, "utf8");
  const named = Object.keys(TRIPLES).map((key) => {
    const [platform = "", arch = ""] = key.split("/");

    return executableName(platform, arch);
  });

  expect(named.toSorted()).toEqual(
    workflow.jobs.build.strategy.matrix.include.map((leg) => leg.asset).toSorted(),
  );
  // Every asset a code span of the README names, so a dropped platform's stale name fails here too.
  const listed = findAll<Nodes, InlineCode>(fromMarkdown(readme), {
    getChildren: (node) => ("children" in node ? node.children : []),
    predicate: (node): node is InlineCode => node.type === "inlineCode",
  })
    .map((node) => node.value)
    .filter((value) => value.startsWith("verbatim-"));
  expect(named.toSorted()).toEqual(listed.toSorted());
});

// The floor is a minor, not the major alone: fs.mkdtempDisposableSync, which the executable's first lay-out runs,
// arrived in Node 24.4, and an executable built on an earlier 24 crashes at its first start. The gate holds the
// node on PATH to package.json's engines.node and names it in the refusal.
test.each([
  [
    "24.3.0",
    "the node on PATH is 24.3.0; the executable carries it, so it must be Node 24 within engines.node >=24.4",
  ],
  ["24.4.0", undefined],
  [
    "26.0.0",
    "the node on PATH is 26.0.0; the executable carries it, so it must be Node 24 within engines.node >=24.4",
  ],
])(
  "the host node gate holds %s to engines.node, the floor's major and no earlier than the floor",
  (version, refusal) => {
    expect(hostNodeRefusal(version)).toBe(refusal);
  },
);

test("the executable lays the package out once, passes the release legs' smoke, runs the example's fetched launcher, and writes a session under the profile built through it", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-executable-"));
  const file = await build(join(scratch.path, "out"));
  const cache = join(scratch.path, "cache");
  const layouts = join(cache, "verbatim", LAYOUT_DIR);
  // The session as the writer spells it, which the fixture holds and a read gives back.
  const expected: string = JSON.parse(readFileSync(SESSION, "utf8")).atif;

  const smoked = await runCollected([process.execPath, SMOKE], {
    cwd: REPO_ROOT,
    env: { ...process.env, XDG_CACHE_HOME: cache, EXECUTABLE: file },
  });
  // The host's own HOME and LOCALAPPDATA are reported as they stand; the scratch XDG_CACHE_HOME is the root.
  const present = (name: string) => `${name} ${process.env[name] === undefined ? "unset" : "set"}`;
  expect(smoked).toEqual({
    code: 0,
    stdout: `cache root ${join(cache, "verbatim")}: 1 laid-out copy; XDG_CACHE_HOME set, ${present("HOME")}, ${present("LOCALAPPDATA")}\n`,
    stderr: "",
  });
  const [laid, ...more] = readdirSync(layouts);
  if (laid === undefined) throw new Error(`nothing was laid out under ${layouts}`);
  expect(more).toEqual([]);
  expect(pathsUnder(join(layouts, laid), (entry) => entry.isFile())).toEqual(LAID_OUT);

  // A version other than the shipped script's is fetched: its launcher, script.mjs under the cache, runs through
  // the executable, first for the profile build and then by its path as a fence spawns it.
  const fetched = join(cache, "verbatim", "binaries", FETCHED);
  const built = await run(file, ["profile", "build", FETCHED, "--model", MODEL], cache);
  expect({ code: built.code, notice: built.stderr.split("\n")[0] }).toEqual({
    code: 0,
    notice: `verbatim: fetching ${FETCHED} into ${fetched}`,
  });
  const launcher = await run(file, [join(fetched, "script.mjs"), "--version"], cache);
  expect(launcher).toMatchObject({ code: 0, stdout: `${FETCHED_VERSION}\n` });

  const home = join(scratch.path, "example-home");
  const written = await run(file, ["to", FETCHED, "--atif", SAY_HELLO, "--home", home], cache);
  expect({ code: written.code, stderr: written.stderr }).toMatchObject({ code: 0 });

  const back = await run(file, ["from", "example", "--home", home], cache);
  expect({ code: back.code, stdout: back.stdout }).toEqual({ code: 0, stdout: expected });
  expect(readdirSync(layouts)).toEqual([laid]);
});
