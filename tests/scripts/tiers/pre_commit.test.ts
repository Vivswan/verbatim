// The hook judged from the commit's side: a scratch repository wired to the checkout's hooks folder, its three
// repository statics no-ops, so the verdict is the file-size step's. The unset case is the control, the same over-cap
// line landing once the step is off. Git relays a hook's output on its own stderr, so every reading is of that stream.
import { expect, setDefaultTimeout, test } from "bun:test";
import {
  mkdirSync,
  mkdtempDisposableSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { type Collected, runCollectedSync } from "../../../src/sandbox/process/util.ts";
import { CHILD_CAP, scaled } from "../../helpers/host/constants.ts";

setDefaultTimeout(CHILD_CAP);

// Three levels up from tests/scripts/tiers/.
const REPO_ROOT = resolve(import.meta.dir, "..", "..", "..");

// The checkout's own hooks folder, wired into each scratch repository through core.hooksPath.
const HOOKS = join(REPO_ROOT, ".githooks");

// The variable the hook reads; the launcher hands its own value through, and CI sets none.
const CLONE_VARIABLE = "REPO_PLATFORM_DIR";

// The value as given, relative to the repository root when relative, as the hook's working directory resolves it.
const GIVEN = process.env[CLONE_VARIABLE];

// The clone resolved against the repository root, since the scratch repository's root is elsewhere; empty is absent.
const CLONE = GIVEN ? resolve(REPO_ROOT, GIVEN) : undefined;

// A check file importing the package the real one does, with no node_modules above it: bun would fetch it unasked.
const UNINSTALLED_CHECK = 'import "@actions/core";\n';

// A commit runs every bun process of the hook; the cap sits far over what they take alone.
const COMMIT_CAP = scaled(30_000);

// Over the width cap by words, since a line of one token is unbreakable and exempt.
const OVER = `export const over = "${"over ".repeat(60).trim()}";`;

// The same export under the cap.
const UNDER = 'export const over = "over";';

// `bun dedupe --check` refuses a project without a lockfile, so the scratch carries one with no packages.
const EMPTY_LOCK =
  '{\n  "lockfileVersion": 1,\n  "workspaces": {\n    "": {\n      "name": "scratch",\n    },\n  },\n  "packages": {},\n}\n';

// Where the platform check writes when set: GitHub Actions' own for every step, and the action's for its check step.
const WRITE_VARIABLES = ["REPORT_PATH", "GITHUB_STEP_SUMMARY", "GITHUB_OUTPUT"] as const;

// What each sink file holds before the commit, and must hold after.
const PLANTED = "planted\n";

// Each write variable points at a sink twice: in the environment, and in a dotenv file bun loads by default.
const WAYS_IN = ["environment", "dotenv"] as const;

// Every sink as planted, by file name.
const PLANTED_SINKS = Object.fromEntries(
  WAYS_IN.flatMap((way) => WRITE_VARIABLES.map((variable) => [`${way}-${variable}`, PLANTED])),
);

/** Where the hook finds the clone: the launcher's, no variable, the empty string, a directory without the script, or a clone whose action is not installed. */
type Clone = "named" | "unset" | "empty-value" | "empty-directory" | "uninstalled";

interface Verdict {
  /** Whether the commit lands: the exit code zero and HEAD resolving after. */
  readonly landed: boolean;

  /** What the hook says on the way. */
  readonly says: readonly RegExp[];
}

const CASES: readonly [name: string, line: string, clone: Clone, verdict: Verdict][] = [
  [
    "a line over the width cap with the clone named: refused, the finding naming the line",
    OVER,
    "named",
    { landed: false, says: [/over\.ts:1: \d+ chars \(cap \d+\)/] },
  ],
  [
    "the line under the cap with the clone named: lands",
    UNDER,
    "named",
    { landed: true, says: [/File size check passed/] },
  ],
  [
    "the over-cap line with the variable unset: lands, the hook naming the skipped check and CI",
    OVER,
    "unset",
    { landed: true, says: [/file-size/, new RegExp(CLONE_VARIABLE), /\bCI\b/] },
  ],
  [
    "the over-cap line with the variable empty: lands with the notice, as unset",
    OVER,
    "empty-value",
    { landed: true, says: [/file-size/, new RegExp(CLONE_VARIABLE), /\bCI\b/] },
  ],
  [
    "the over-cap line with the variable naming a directory without the script: refused, never skipped quietly",
    OVER,
    "empty-directory",
    { landed: false, says: [/check-file-size\.ts/] },
  ],
  [
    "the line under the cap with a clone whose action is not installed: refused naming the package, never fetched",
    UNDER,
    "uninstalled",
    { landed: false, says: [/Cannot find module '@actions\/core'/] },
  ],
];

/** git in `repository`, with the checkout's hooks folder and an example identity given per command. */
function git(
  repository: string,
  env: Record<string, string | undefined>,
  ...args: string[]
): Collected {
  const config = [
    `core.hooksPath=${HOOKS}`,
    "user.name=example",
    "user.email=example-user@example.com",
    "init.defaultBranch=main",
  ].flatMap((pair) => ["-c", pair]);

  return runCollectedSync(["git", ...config, ...args], {
    cwd: repository,
    env,
    timeout: COMMIT_CAP,
  });
}

/** A planted sink file per write variable under `directory`, named by `way`; the variable to its file. */
function plantSinks(directory: string, way: (typeof WAYS_IN)[number]): Record<string, string> {
  const sinks: Record<string, string> = {};
  for (const variable of WRITE_VARIABLES) {
    const file = join(directory, `${way}-${variable}`);
    writeFileSync(file, PLANTED);
    sinks[variable] = file;
  }

  return sinks;
}

/** Each file under `directory` with its content, by name. */
function contents(directory: string): Record<string, string> {
  return Object.fromEntries(
    readdirSync(directory)
      .sort()
      .map((name) => [name, readFileSync(join(directory, name), "utf8")]),
  );
}

/** A scratch repository with `line` as its one source file staged, the three repository statics no-ops, and the dotenv sinks in its `.env`. */
function scratchRepository(
  scratch: string,
  line: string,
  dotenvSinks: Record<string, string>,
  env: Record<string, string | undefined>,
): string {
  const repository = join(scratch, "repository");
  mkdirSync(repository);
  writeFileSync(
    join(repository, "package.json"),
    JSON.stringify({
      name: "scratch",
      private: true,
      scripts: { lint: "true", typecheck: "true", knip: "true" },
    }),
  );
  writeFileSync(join(repository, "bun.lock"), EMPTY_LOCK);
  writeFileSync(join(repository, "over.ts"), `${line}\n`);
  const dotenv = Object.entries(dotenvSinks).map(([variable, file]) => `${variable}=${file}`);
  writeFileSync(join(repository, ".env"), `${dotenv.join("\n")}\n`);
  for (const args of [
    ["init", "-q"],
    ["add", "."],
  ]) {
    const ran = git(repository, env, ...args);
    if (ran.code !== 0) throw new Error(`git ${args.join(" ")} exited ${ran.code}: ${ran.stderr}`);
  }

  return repository;
}

function cloneOf(clone: Clone, scratch: string): string | undefined {
  switch (clone) {
    case "named":
      return CLONE;
    case "unset":
      return undefined;
    case "empty-value":
      return "";
    case "empty-directory": {
      const directory = join(scratch, "empty-directory");
      mkdirSync(directory);

      return directory;
    }
    case "uninstalled": {
      const uninstalled = join(scratch, "uninstalled");
      const check = join(uninstalled, "actions", "check-file-size", "check-file-size.ts");
      mkdirSync(dirname(check), { recursive: true });
      writeFileSync(check, UNINSTALLED_CHECK);

      return uninstalled;
    }
  }
}

for (const [name, line, clone, verdict] of CASES) {
  test.skipIf(clone === "named" && CLONE === undefined)(
    name,
    () => {
      using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-pre-commit-test-"));
      const sinks = join(scratch.path, "sinks");
      mkdirSync(sinks);
      // An undefined value drops the variable from the child's environment, so unset is unset here too.
      const env = {
        ...process.env,
        [CLONE_VARIABLE]: cloneOf(clone, scratch.path),
        ...plantSinks(sinks, "environment"),
      };
      const repository = scratchRepository(scratch.path, line, plantSinks(sinks, "dotenv"), env);

      const commit = git(repository, env, "commit", "-q", "-m", "scratch");
      const head = git(repository, env, "rev-parse", "--verify", "-q", "HEAD");

      expect(
        {
          landed: commit.code === 0,
          head: head.code === 0,
          says: verdict.says.map((pattern) => pattern.test(commit.stderr)),
          sinks: contents(sinks),
        },
        `${commit.stdout}\n${commit.stderr}`,
      ).toEqual({
        landed: verdict.landed,
        head: verdict.landed,
        says: verdict.says.map(() => true),
        sinks: PLANTED_SINKS,
      });
    },
    COMMIT_CAP,
  );
}
