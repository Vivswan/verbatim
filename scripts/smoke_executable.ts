// Smokes a built single executable as a user runs it, in the caller's own shell and environment: the version, the
// example session read back as its file spells it, and a laid-out copy under the cache root the store's rule gives
// this platform. The one output line names that root, its copy count, and which of the variables the rule reads
// are set.
//
// The release legs run it with no cache variable set (.github/workflows/executables.yml), so the platform's own
// default is what it proves; the unit test runs it under a scratch XDG_CACHE_HOME. A cache that served an earlier
// build keeps that build's copy beside this one, so the count is reported, not pinned.
// Usage: EXECUTABLE=<file> bun scripts/smoke_executable.ts; a failed check is named on stderr with exit 1.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import manifest from "../package.json" with { type: "json" };
import { LAYOUT_DIR } from "../src/executable/layout.ts";
import { cacheRoot } from "../src/profile/store/records.ts";
import { type Collected, runCollected } from "../src/sandbox/process/util.ts";
import { REPO_ROOT } from "./bundle_entries.ts";

const FIXTURE_HOME = join(REPO_ROOT, "tests", "fixtures", "sessions", "example", "home");
const SESSION = join(FIXTURE_HOME, ".example", "sessions", "say-hello.json");
const ROOT_VARIABLES = ["XDG_CACHE_HOME", "HOME", "LOCALAPPDATA"];

function fail(line: string): never {
  process.stderr.write(`smoke_executable: ${line}\n`);
  process.exit(1);
}

/** `executable` run with `args` from the repository root, in this process's own environment. */
function run(executable: string, args: readonly string[]): Promise<Collected> {
  return runCollected([executable, ...args], { cwd: REPO_ROOT, env: process.env });
}

/** Fails naming `what` unless `ran` exited 0 writing `stdout` and nothing on stderr, quoting both of its streams. */
function expectRun(what: string, ran: Collected, stdout: string): void {
  if (ran.code === 0 && ran.stdout === stdout && ran.stderr === "") return;

  fail(
    `${what} exited ${ran.code}, stdout ${JSON.stringify(ran.stdout)}, stderr ${JSON.stringify(ran.stderr)}`,
  );
}

const executable = process.env.EXECUTABLE;
if (executable === undefined || executable === "") fail("EXECUTABLE names no file");

const version = await run(executable, ["--version"]);
expectRun("--version", version, `verbatim ${manifest.version}\n`);

// The session as the writer spells it, which the fixture holds and a read gives back.
const expected: string = JSON.parse(readFileSync(SESSION, "utf8")).atif;
const read = await run(executable, ["from", "example", "--home", FIXTURE_HOME]);
expectRun("from example", read, expected);

const root = cacheRoot(process.env);
const layouts = join(root, LAYOUT_DIR);
const copies = existsSync(layouts) ? readdirSync(layouts).length : 0;
if (copies === 0) fail(`nothing is laid out under ${layouts}`);
const variables = ROOT_VARIABLES.map(
  (name) => `${name} ${process.env[name] === undefined ? "unset" : "set"}`,
);
process.stdout.write(
  `cache root ${root}: ${copies} laid-out ${copies === 1 ? "copy" : "copies"}; ${variables.join(", ")}\n`,
);
