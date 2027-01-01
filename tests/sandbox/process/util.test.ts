// The sandbox's own scripts are read from the tree this module runs in, and a spawn ends as its exit or its timeout says.
import { expect, setDefaultTimeout, test } from "bun:test";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempDisposableSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { EXAMPLE_SCRIPT } from "../../../src/harnesses/example/harness/records.ts";
import {
  driveLines,
  gitEnvironment,
  type LineDriven,
  runCollected,
  runCollectedSync,
  SANDBOX_SCRIPTS,
} from "../../../src/sandbox/process/util.ts";
import { isRunning } from "../../../src/shared/temp.ts";
import { CHILD_CAP, SANDBOX_CAP } from "../../helpers/host/constants.ts";
import { initRepository } from "../../helpers/host/git.ts";

setDefaultTimeout(CHILD_CAP);

// The checkout, whose src/sandbox/process/util.ts is copied into each scratch tree and whose node_modules it imports from.
const REPO_ROOT = resolve(import.meta.dir, "..", "..", "..");

// The resolver's path under either tree.
const UTIL = join("sandbox", "process", "util.ts");
// The modules util.ts imports from outside its folder, copied beside it so a scratch tree resolves them.
const SHARED = [join("shared", "fs.ts"), join("shared", "temp.ts")];

// Each tree a shipped script may be read from, with the extension its copy carries there.
const TREES: readonly [tree: string, extension: string][] = [
  ["dist", ".js"],
  ["src", ".ts"],
];

// The names the sandbox resolves by, laid as empty stubs in each tree.
const SCRIPTS = [...Object.values(SANDBOX_SCRIPTS), EXAMPLE_SCRIPT];

// The sync entry point behind an async adapter, so one rejection assertion holds a throw from either.
const COLLECTORS = [
  { name: "runCollected", collect: runCollected },
  {
    name: "runCollectedSync",
    collect: async (argv: readonly string[], options: Parameters<typeof runCollectedSync>[1]) =>
      runCollectedSync(argv, options),
  },
];

// A checkout that keeps a stale build holds both trees; the resolver reads the one it runs in, so what the
// tests and a developer's run spawn is the source, and what the dist/ bundle spawns is its own build.
test("a checkout holding both trees resolves a shipped script from the tree this module runs in", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-shipped-test-"));
  const root = realpathSync(scratch.path);
  const modules = [UTIL, ...SHARED].map(
    (name) => [name, readFileSync(join(REPO_ROOT, "src", name))] as const,
  );
  writeFileSync(join(root, "package.json"), "{}\n");
  symlinkSync(join(REPO_ROOT, "node_modules"), join(root, "node_modules"));
  for (const [tree, extension] of TREES) {
    for (const name of SCRIPTS) {
      mkdirSync(dirname(join(root, tree, name)), { recursive: true });
      writeFileSync(join(root, tree, `${name}${extension}`), "");
    }
    for (const [name, text] of modules) {
      mkdirSync(dirname(join(root, tree, name)), { recursive: true });
      writeFileSync(join(root, tree, name), text);
    }
  }

  for (const [tree, extension] of TREES) {
    const module = await import(pathToFileURL(join(root, tree, UTIL)).href);
    const expected = SCRIPTS.map((name) => join(root, tree, `${name}${extension}`));

    expect(SCRIPTS.map((name) => module.findShippedScript(name))).toEqual(expected);
  }
});

test.each(COLLECTORS)(
  "$name: a command the timeout ends reads as -1, even one that exits 0 on the signal; one that ends in time keeps its code and streams; one that cannot start throws",
  async ({ collect }) => {
    const options = { cwd: tmpdir(), env: process.env };
    // Builtins alone: the tier's PATH holds no sleep.
    const trapped = await collect(["sh", "-c", 'trap "exit 0" TERM; while :; do :; done'], {
      ...options,
      timeout: 200,
    });
    const quick = await collect(["sh", "-c", "echo out; echo err >&2; exit 3"], {
      ...options,
      timeout: 5000,
    });

    expect(trapped.code).toBe(-1);
    expect(quick).toEqual({ code: 3, stdout: "out\n", stderr: "err\n" });
    await expect(collect(["verbatim-no-such-command"], options)).rejects.toThrow("ENOENT");
  },
);

// An external fact nothing else enforces: git reads GIT_CONFIG_GLOBAL and GIT_CONFIG_SYSTEM as its two configuration
// files and GIT_CONFIG_NOSYSTEM as the switch, so under gitEnvironment an invalid global file in the home cannot fail
// a reading, where under a bare home it fails every command (a review found the slot's and a reminder's readings apart).
//
// The two readings run git directly, so no runner of the tests' own sits between the environment and the verdict.
test("a git reading under gitEnvironment ignores an invalid global configuration in the home; the control under the bare home fails on it", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-util-git-"));
  const home = join(scratch.path, "home");
  const repository = join(scratch.path, "repository");
  mkdirSync(home);
  initRepository(repository, home);
  writeFileSync(join(home, ".gitconfig"), "[core\n");
  // The control's git prints its refusal on stderr, which is the reading, not noise for the run's log.
  const read = (env: Record<string, string>): string =>
    execFileSync("git", ["rev-parse", "--is-inside-work-tree"], {
      cwd: repository,
      env,
      stdio: ["ignore", "pipe", "ignore"],
    })
      .toString()
      .trim();

  expect(read(gitEnvironment(process.env.PATH, home))).toBe("true");
  expect(() => read({ PATH: process.env.PATH ?? "", HOME: home })).toThrow();
});

const POLL = { timeout: 5_000, interval: 50 };

// A child that names its pid, answers each line of its input with `ok <line>`, and on the input's end exits with
// `code`, or never where `code` is undefined: it ignores the end and runs on, and where `trapsTerm` it exits 0 on
// SIGTERM, as a harness with its own handler would.
function echoing(code: number | undefined, trapsTerm = false): string[] {
  const onEnd =
    code === undefined
      ? "setInterval(() => {}, 1000);"
      : `process.stdin.on("end", () => process.exit(${code}));`;
  const onTerm = trapsTerm ? 'process.on("SIGTERM", () => process.exit(0));' : "";

  return [
    process.execPath,
    "-e",
    `process.stdout.write(process.pid + "\\n"); process.stdin.setEncoding("utf8"); process.stdin.on("data", (chunk) => { for (const line of chunk.split("\\n")) if (line !== "") process.stdout.write("ok " + line + "\\n"); }); ${onEnd} ${onTerm}`,
  ];
}

// The child is ended on every path: a close waits for its own exit within the bound and ends it where it ignores
// the end of its input, rejecting whatever it then exits with; an exit other than 0 is named; a line asked after
// the close is refused up front; an answer that throws ends it; a kill ends it at once and never rejects, a second
// time too.
test(
  "driveLines answers a line, ends the child on close within the bound or at once on kill, refuses a line after the close, and ends the child when the answer throws",
  async () => {
    const options = { cwd: tmpdir(), env: { PATH: process.env.PATH } };
    const bounded = { ...options, closeWithin: 300 };
    const pidOf = async (child: LineDriven): Promise<number> =>
      Number(await child.ask("", (line) => /^\d+$/.test(line)));

    const clean = driveLines(echoing(0), options);
    const cleanPid = await pidOf(clean);
    expect(await clean.ask("hello", (line) => line.startsWith("ok "))).toBe("ok hello");
    await clean.close();
    expect(isRunning(cleanPid)).toBe(false);
    await expect(clean.ask("again", () => true)).rejects.toThrow(
      "a line asked after its input ended",
    );

    const deaf = driveLines(echoing(undefined), bounded);
    const deafPid = await pidOf(deaf);
    await expect(deaf.close()).rejects.toThrow(
      /did not exit on its input's end within 300 ms and was ended: exit SIGTERM/,
    );
    await expect.poll(() => !isRunning(deafPid), POLL).toBe(true);

    // A child that exits 0 on the signal was still ended: no exit code makes that close clean.
    const trapping = driveLines(echoing(undefined, true), bounded);
    const trappingPid = await pidOf(trapping);
    await expect(trapping.close()).rejects.toThrow(
      /did not exit on its input's end within 300 ms and was ended: exit 0/,
    );
    await expect.poll(() => !isRunning(trappingPid), POLL).toBe(true);

    const failing = driveLines(echoing(3), options);
    const failingPid = await pidOf(failing);
    await expect(failing.close()).rejects.toThrow(/ended otherwise than 0: exit 3/);
    expect(isRunning(failingPid)).toBe(false);

    const thrown = driveLines(echoing(0), options);
    const thrownPid = await pidOf(thrown);
    await expect(
      thrown.ask("hello", () => {
        throw new Error("no answer taken");
      }),
    ).rejects.toThrow("no answer taken");
    await expect.poll(() => !isRunning(thrownPid), POLL).toBe(true);

    const killed = driveLines(echoing(undefined), options);
    const killedPid = await pidOf(killed);
    await killed.kill();
    await killed.kill();
    expect(isRunning(killedPid)).toBe(false);
  },
  SANDBOX_CAP,
);
