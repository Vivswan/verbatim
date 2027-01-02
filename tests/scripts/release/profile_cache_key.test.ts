// The release gate's profile cache is keyed by one script the job runs, and the key must move with both digests the
// build stores (`probeDigest` and `rulesDigest`): a key missing one restores a profile the build refuses as stale,
// and the entry never re-saves. One case per input or workflow route, each its own script child, so a child that
// stalls on the runner names its step.
import { aroundAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { cpSync, mkdtempDisposableSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { maxBy } from "es-toolkit";
import { parse } from "yaml";
import { rulesDigest } from "../../../src/harnesses/contract/harness/rules.ts";
import { printHarnessRef } from "../../../src/harnesses/contract/records/records.ts";
import { harness as example } from "../../../src/harnesses/example/harness/harness.ts";
import { probeDigest } from "../../../src/profile/store/digest.ts";
import {
  cacheRoot,
  keyFileName,
  modelFileName,
  PROBE_MODEL,
  type ProfileKey,
  profilePath,
} from "../../../src/profile/store/records.ts";
import { type Collected, runCollected } from "../../../src/sandbox/process/util.ts";
import { CLI_CAP } from "../../helpers/host/constants.ts";
import {
  allMembers,
  cellsOf,
  keyOfCell,
  pinnedHarness,
  pinnedModels,
  pinsOf,
} from "../../helpers/repo/pins.ts";

// Every case runs the script as a bun child, which loads the registry and every plug-in.
setDefaultTimeout(CLI_CAP);

// The repository the committed script runs in and the copies are taken from.
const REPO_ROOT = resolve(import.meta.dir, "..", "..", "..");

// The script by its relative path, so a copy of the sources runs its own.
const SCRIPT = join("scripts", "profile_cache_key.ts");

// The committed pins file as the job's step names it.
const PINS_PATH = "tests/e2e/release/pins.json";

// The gate's workflow the step test reads the profile step from.
const WORKFLOW = join(REPO_ROOT, ".github", "workflows", "release-gate.yml");

// The id of the step that prints the key.
const PROFILE_STEP = "profile";

// What the sources the script reads are made of: the library, the scripts, and the helpers the pins reader lives in.
const SOURCES = ["src", "scripts", "tests/helpers", "package.json"];

// The example's probe source, which two copies edit.
const PROBE_SOURCE = "src/harnesses/example/launch/probe.ts";

// The probe source's first line, a comment: the edit that moves neither digest, so the key and the cached profile stand.
const COMMENT_EDIT = ["// The example's probe:", "// The example harness's probe:"] as const;

// A user step's text: the edit that moves the probe digest, and the rules digest with it, the source being in the closure.
const STEP_EDIT = ["Say hello.", "Say hi."] as const;

// The example's derive rule the fourth copy edits: the request it sends, a file of the rules closure.
const RULE_SOURCE = "src/harnesses/example/request/request.ts";

// A string the rule file throws: the one-token edit that must move the rules digest and nothing else.
const RULE_EDIT = [
  "the profile holds no compaction request to clone",
  "the profile holds no compaction request to copy",
] as const;

// A runner as its two variables spell one.
const RUNNER = { RUNNER_OS: "Linux", RUNNER_ARCH: "X64" };

// The longest spellings of the two runner variables GitHub documents, so the longest cell's key bounds every job's.
const LONGEST_RUNNER = { RUNNER_OS: "Windows", RUNNER_ARCH: "ARM64" };

// actions/cache refuses a key past this many characters.
const KEY_CAP = 512;

// The fence the gate builds in.
const FENCE = "container";

// A module codex's derive imports from outside the rule folders.
const RESUMED_SOURCE = "src/harnesses/codex/resumed/updates.ts";

// The edit to it: the notice's text.
const RESUMED_EDIT = [
  "No selected-environment skills are currently available.",
  "No selected-environment skills are available right now.",
] as const;

// A module outside every derive's closure, the CLI's.
const CLI_SOURCE = "src/cli/app/program.ts";

// The edit to it: a word of its description.
const CLI_EDIT = ["show it as a person reads it", "show it as a reader reads it"] as const;

// A string with a slash, a space and brackets, so the key's model part is the encoded file name, not the string.
const MODEL = "anthropic/claude-opus-5 [1m]";

// The provider identity the example declares, the one route beyond the launcher's own.
const PROVIDER = example.providers?.[0]?.id ?? "";

// A pins file of the example alone, that string in a family under its own route and in one under the provider.
const PLANTED = JSON.stringify({
  example: {
    version: "1.0.0",
    models: { claude: { members: [MODEL] }, routed: { provider: PROVIDER, members: [MODEL] } },
  },
});

// The example as the planted file pins it.
const EXAMPLE_REF = { name: example.name, version: "1.0.0" };

// The committed pins file by its path under the repository.
const PINS_FILE = join(REPO_ROOT, PINS_PATH);

// The committed pins, read once for the codex pin and the longest cells.
const PINS = pinsOf(readFileSync(PINS_FILE, "utf8"));

// The codex pin: the harness the closure cases and the step cases run under.
const CODEX = pinnedHarness(PINS, "codex", PINS_PATH);

// Codex as the committed file pins it.
const CODEX_REF = { name: CODEX.plugin.name, version: CODEX.version };

// The longest cell of each pinned harness: both digests are fixed-length sha256 hex, so the key file name orders the cells.
const LONGEST_CELLS = PINS.map((pin) => {
  const cell = maxBy(
    cellsOf(pin, allMembers),
    (entry) => keyFileName(keyOfCell(entry, pin.version)).length,
  );
  if (cell === undefined) throw new Error(`${pin.plugin.name} pins no cell`);

  return { name: JSON.stringify(cell), cell };
});

// A refusal's input and the line the script prints for it, given the planted pins file's path.
const REFUSALS = [
  {
    name: "an unset runner variable",
    env: { RUNNER_ARCH: "" },
    args: [example.name, PROBE_MODEL, FENCE],
    message: () => "RUNNER_ARCH is not set; the key names the runner by it",
  },
  {
    name: "an unpinned harness",
    env: {},
    args: ["codex", PROBE_MODEL, FENCE],
    message: (pins: string) => `${pins} does not pin codex`,
  },
  {
    name: "an unlisted string",
    env: {},
    args: [example.name, "claude-opus-5", FENCE],
    message: (pins: string) => `${pins} lists no "claude-opus-5" for example`,
  },
  {
    name: "an undeclared provider",
    env: {},
    args: [example.name, MODEL, FENCE, "nope"],
    message: () =>
      `example declares no provider nope to build a profile under; it declares ${PROVIDER}`,
  },
  {
    name: "a provider beside the probe name",
    env: {},
    args: [example.name, PROBE_MODEL, FENCE, PROVIDER],
    message: () => `the probe name's run is the launcher's own; no provider ${PROVIDER} beside it`,
  },
];

// The first string codex's pin lists: the step's run under its declared provider.
const LISTED = pinnedModels(CODEX)[0];
if (LISTED === undefined) throw new Error(`${PINS_PATH} lists no string for codex`);

// That run's key file name under the openai route, as a pattern.
const ROUTED = RegExp.escape(`${modelFileName(LISTED)}@openai`);

// The step's two routes: the probe name with the provider variable empty (the launcher's route), and the listed
// string under codex's declared `openai` route, so the step forwarding the provider word is held by the second,
// which an unforwarded word would fail.
const ROUTES = [
  {
    name: "own",
    model: PROBE_MODEL,
    provider: "",
    printed:
      /^key=profile-Linux-X64-container-codex@[^\n]*\npath=.*\/codex@[^\n]*\/probe-model\.json\n$/,
  },
  {
    name: "openai",
    model: LISTED,
    provider: CODEX.plugin.providers?.[0]?.id ?? "",
    printed: new RegExp(
      `^key=profile-Linux-X64-container-codex@[^\\n]*-${ROUTED}-[^\\n]+\\npath=.*\\/codex@[^\\n]*\\/${ROUTED}\\.json\\n$`,
    ),
  },
];

/** One step of the e2e job as the yaml spells it. */
interface Step {
  readonly id?: string;
  readonly run?: string;
}

/** What the gate's yaml holds of the cache: the e2e job's steps. */
interface Workflow {
  readonly jobs: { readonly e2e?: { readonly steps?: Step[] } };
}

/** One printed key's inputs beyond the file's runner and fence: the pinned harness, the model string, its provider route where one, both digests, and the cache root. */
interface Printed {
  readonly harness: ProfileKey["harness"];
  readonly model: string;
  readonly provider?: string;
  readonly probe: string;
  readonly rules: string;
  readonly cache: string;
}

function key(cwd: string, env: Record<string, string>, ...args: string[]): Promise<Collected> {
  return runCollected([process.execPath, SCRIPT, ...args], {
    cwd,
    env: { ...process.env, ...env },
  });
}

/** `file` with `from` replaced by `to`, which must change it, so an edit that misses its text fails here and not as an equal key. */
function edited(file: string, from: string, to: string): void {
  const before = readFileSync(file, "utf8");
  const after = before.replaceAll(from, to);
  expect(after).not.toBe(before);
  writeFileSync(file, after);
}

/** A copy of the sources under `root`/`name`, the installed packages linked in, its files edited as `edits` say (file, from, to), so an edit is this test's alone. */
function copiedSources(
  root: string,
  name: string,
  edits: readonly (readonly [string, string, string])[],
): string {
  const copy = join(root, name);
  for (const source of SOURCES) {
    cpSync(join(REPO_ROOT, source), join(copy, source), { recursive: true });
  }
  symlinkSync(join(REPO_ROOT, "node_modules"), join(copy, "node_modules"), "dir");
  for (const [file, from, to] of edits) edited(join(copy, file), from, to);

  return copy;
}

/** The derive digest of plug-in `name` as the sources under `copy` stand. */
function copiedRules(copy: string, name: string): Promise<string> {
  return rulesDigest(name, join(copy, "src"));
}

/** The two lines the script prints for `printed`: the key, its file name part spelled here apart from the store's keyFileName (the model's file name, then `@` and the provider's where the route is one), and the profile's path. */
function printedKey(printed: Printed): string {
  const route = printed.provider === undefined ? "" : `@${modelFileName(printed.provider)}`;
  const named = [
    "profile",
    RUNNER.RUNNER_OS,
    RUNNER.RUNNER_ARCH,
    FENCE,
    printHarnessRef(printed.harness),
    `${modelFileName(printed.model)}${route}`,
    printed.probe,
    printed.rules,
  ].join("-");
  const path = profilePath(cacheRoot({ XDG_CACHE_HOME: printed.cache }), {
    harness: printed.harness,
    model: printed.model,
    ...(printed.provider === undefined ? {} : { provider: printed.provider }),
  });

  return `key=${named}\npath=${path}\n`;
}

/** A refusal as the script prints its own, exit 1 and the line under its name. */
function refused(message: string): Collected {
  return { code: 1, stdout: "", stderr: `profile_cache_key: ${message}\n` };
}

// A block's cases read the state its hook set; bun runs them inside runSuite alone, so a hook that fails before it
// runs none of them (bun-types' test.d.ts, aroundAll).
describe("the example's key", () => {
  let cache: string;
  let pins: string;
  let env: Record<string, string>;
  let rules: string;
  let copies: { asIs: string; commented: string; stepped: string; ruled: string };

  aroundAll(async (runSuite) => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-profile-cache-key-"));
    cache = join(scratch.path, "cache");
    pins = join(scratch.path, "pins.json");
    writeFileSync(pins, PLANTED);
    env = { ...RUNNER, XDG_CACHE_HOME: cache };
    rules = await rulesDigest(example.name);
    copies = {
      asIs: copiedSources(scratch.path, "as-is", []),
      commented: copiedSources(scratch.path, "commented", [[PROBE_SOURCE, ...COMMENT_EDIT]]),
      stepped: copiedSources(scratch.path, "stepped", [[PROBE_SOURCE, ...STEP_EDIT]]),
      ruled: copiedSources(scratch.path, "ruled", [[RULE_SOURCE, ...RULE_EDIT]]),
    };
    await runSuite();
  });

  // What the unedited sources print under the launcher's route.
  function committed(): Collected {
    const probe = probeDigest(example, MODEL);
    const stdout = printedKey({ harness: EXAMPLE_REF, model: MODEL, probe, rules, cache });

    return { code: 0, stdout, stderr: "" };
  }

  test("the key is both digests with the runner, fence, harness, pin and model, the path the profile's file", async () => {
    expect(await key(REPO_ROOT, env, pins, example.name, MODEL, FENCE)).toEqual(committed());
  });

  test("a copy of the sources prints the committed key", async () => {
    expect(await key(copies.asIs, env, pins, example.name, MODEL, FENCE)).toEqual(committed());
  });

  test("a probe comment edit moves neither digest: the copy's rules digest and its key stand", async () => {
    expect(await copiedRules(copies.commented, example.name)).toBe(rules);
    expect(await key(copies.commented, env, pins, example.name, MODEL, FENCE)).toEqual(committed());
  });

  test("a probe step edit moves the probe digest, and the rules digest with it", async () => {
    // The step edit at the value level, so the changed copy's key is known whole.
    const probe = probeDigest(
      {
        ...example,
        probe: (model) =>
          example.probe(model).map((suite) => ({
            ...suite,
            steps: suite.steps.map((step) =>
              step.type === "user" ? { ...step, text: step.text.replaceAll(...STEP_EDIT) } : step,
            ),
          })),
      },
      MODEL,
    );
    const steppedRules = await copiedRules(copies.stepped, example.name);
    expect(probe).not.toBe(probeDigest(example, MODEL));
    expect(steppedRules).not.toBe(rules);

    expect(await key(copies.stepped, env, pins, example.name, MODEL, FENCE)).toEqual({
      code: 0,
      stdout: printedKey({ harness: EXAMPLE_REF, model: MODEL, probe, rules: steppedRules, cache }),
      stderr: "",
    });
  });

  test("a rule edit moves the rules digest and nothing else", async () => {
    const ruledRules = await copiedRules(copies.ruled, example.name);
    expect(ruledRules).not.toBe(rules);

    expect(await key(copies.ruled, env, pins, example.name, MODEL, FENCE)).toEqual({
      code: 0,
      stdout: printedKey({
        harness: EXAMPLE_REF,
        model: MODEL,
        probe: probeDigest(example, MODEL),
        rules: ruledRules,
        cache,
      }),
      stderr: "",
    });
  });

  test("a provider keys by model@provider under the provider's probe digest, the path under the provider", async () => {
    expect(await key(REPO_ROOT, env, pins, example.name, MODEL, FENCE, PROVIDER)).toEqual({
      code: 0,
      stdout: printedKey({
        harness: EXAMPLE_REF,
        model: MODEL,
        provider: PROVIDER,
        probe: probeDigest(example, MODEL, PROVIDER),
        rules,
        cache,
      }),
      stderr: "",
    });
  });

  test("an empty provider keys as none", async () => {
    expect(await key(REPO_ROOT, env, pins, example.name, MODEL, FENCE, "")).toEqual(committed());
  });
});

// The derive digest covers what a derive imports beyond the rule folders: codex's derive reaches resumed/updates.ts
// for the notice it composes, so an edit there changed derive output under a standing key before the closure digest.
describe("a codex key over the committed pins", () => {
  let cache: string;
  let env: Record<string, string>;
  let rules: string;
  let copies: { resumed: string; aside: string };

  aroundAll(async (runSuite) => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-profile-cache-key-"));
    cache = join(scratch.path, "cache");
    env = { ...RUNNER, XDG_CACHE_HOME: cache };
    rules = await rulesDigest(CODEX.plugin.name);
    copies = {
      resumed: copiedSources(scratch.path, "resumed", [[RESUMED_SOURCE, ...RESUMED_EDIT]]),
      aside: copiedSources(scratch.path, "aside", [[CLI_SOURCE, ...CLI_EDIT]]),
    };
    await runSuite();
  });

  // What the unedited sources print for the probe name under the launcher's route.
  function committed(): Collected {
    const probe = probeDigest(CODEX.plugin, PROBE_MODEL);
    const stdout = printedKey({ harness: CODEX_REF, model: PROBE_MODEL, probe, rules, cache });

    return { code: 0, stdout, stderr: "" };
  }

  test("the committed key carries this checkout's codex derive digest", async () => {
    expect(await key(REPO_ROOT, env, PINS_FILE, CODEX.plugin.name, PROBE_MODEL, FENCE)).toEqual(
      committed(),
    );
  });

  test("an edit outside every closure keeps the key", async () => {
    expect(await key(copies.aside, env, PINS_FILE, CODEX.plugin.name, PROBE_MODEL, FENCE)).toEqual(
      committed(),
    );
  });

  test("an edit to a module the derive imports from outside the rule folders moves the rules digest alone", async () => {
    const resumedRules = await copiedRules(copies.resumed, CODEX.plugin.name);
    expect(resumedRules).not.toBe(rules);

    expect(
      await key(copies.resumed, env, PINS_FILE, CODEX.plugin.name, PROBE_MODEL, FENCE),
    ).toEqual({
      code: 0,
      stdout: printedKey({
        harness: CODEX_REF,
        model: PROBE_MODEL,
        probe: probeDigest(CODEX.plugin, PROBE_MODEL),
        rules: resumedRules,
        cache,
      }),
      stderr: "",
    });
  });
});

test.each(LONGEST_CELLS)(
  "the key of $name, the longest cell of its harness, stays under actions/cache's cap under the longest runner spelling",
  async ({ cell }) => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-profile-cache-key-"));
    const env = { ...LONGEST_RUNNER, XDG_CACHE_HOME: join(scratch.path, "cache") };
    const args = [cell.harness, cell.model, FENCE];
    if (cell.provider !== undefined) args.push(cell.provider);

    const run = await key(REPO_ROOT, env, PINS_FILE, ...args);
    const [line = ""] = run.stdout.split("\n");
    expect(run.code).toBe(0);
    expect(line.startsWith("key=")).toBe(true);
    expect(line.length - "key=".length).toBeLessThanOrEqual(KEY_CAP);
  },
);

test.each(REFUSALS)("the refusal names its cause: $name", async ({ env, args, message }) => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-profile-cache-key-"));
  const pins = join(scratch.path, "pins.json");
  writeFileSync(pins, PLANTED);
  const run = await key(
    REPO_ROOT,
    { ...RUNNER, XDG_CACHE_HOME: join(scratch.path, "cache"), ...env },
    pins,
    ...args,
  );

  expect(run).toEqual(refused(message(pins)));
});

test.each(["auto", "none"])(
  "the fence %s, outside the tier's, refuses with nothing on stdout",
  async (fence) => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-profile-cache-key-"));
    const pins = join(scratch.path, "pins.json");
    writeFileSync(pins, PLANTED);
    const run = await key(
      REPO_ROOT,
      { ...RUNNER, XDG_CACHE_HOME: join(scratch.path, "cache") },
      pins,
      example.name,
      PROBE_MODEL,
      fence,
    );

    expect(run).toMatchObject({ code: 1, stdout: "" });
    expect(run.stderr).not.toBe("");
  },
);

test.each(ROUTES)(
  "release-gate.yml's profile step, run as a step runs under the $name route, writes to the step's output file what the script prints for the committed pins file",
  async ({ model, provider, printed }) => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-profile-cache-key-"));
    const steps = (parse(readFileSync(WORKFLOW, "utf8")) as Workflow).jobs.e2e?.steps ?? [];
    const step = steps.find((entry) => entry.id === PROFILE_STEP);
    const cache = join(scratch.path, "cache");
    const output = join(scratch.path, "output");
    writeFileSync(output, "");

    const [run, expected] = await Promise.all([
      runCollected(["sh", "-e", "-c", step?.run ?? "exit 99"], {
        cwd: REPO_ROOT,
        env: {
          ...process.env,
          ...RUNNER,
          HARNESS: "codex",
          VERBATIM_E2E_MODEL: model,
          VERBATIM_E2E_FENCE: FENCE,
          VERBATIM_E2E_PROVIDER: provider,
          VERBATIM_E2E_CACHE: cache,
          GITHUB_OUTPUT: output,
        },
      }),
      key(
        REPO_ROOT,
        { ...RUNNER, XDG_CACHE_HOME: cache },
        PINS_FILE,
        "codex",
        model,
        FENCE,
        provider,
      ),
    ]);

    expect(run).toEqual({ code: 0, stdout: "", stderr: "" });
    expect(expected.code).toBe(0);
    expect(readFileSync(output, "utf8")).toBe(expected.stdout);
    expect(expected.stdout).toMatch(printed);
  },
);
