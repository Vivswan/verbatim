// The sandbox's own scripts are read from the tree this module runs in, and a spawn ends as its exit or its timeout says.
import { expect, test } from "bun:test";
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
  gitEnvironment,
  runCollected,
  runCollectedSync,
  SANDBOX_SCRIPTS,
} from "../../../src/sandbox/process/util.ts";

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
test("a git reading under gitEnvironment ignores an invalid global configuration in the home; the control under the bare home fails on it", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-util-git-"));
  const home = join(scratch.path, "home");
  const repository = join(scratch.path, "repository");
  mkdirSync(home);
  writeFileSync(join(home, ".gitconfig"), "[core\n");
  execFileSync("git", ["init", "-q", repository], { env: gitEnvironment(process.env.PATH, home) });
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
