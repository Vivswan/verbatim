// The release gate's profile cache is keyed by one script the job runs, and the key must move with both digests the
// build stores (`probeDigest` and `rulesDigest`, what `profile build` keeps a stored profile by): a key missing one
// restores a profile the build refuses as stale, and the entry never re-saves. The cases run the script over scratch
// copies of the sources, one edit each.
import { expect, setDefaultTimeout, test } from "bun:test";
import { cpSync, mkdtempDisposableSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { maxBy } from "es-toolkit";
import { parse } from "yaml";
import { rulesDigest } from "../../../src/harnesses/contract/harness/rules.ts";
import { printHarnessRef } from "../../../src/harnesses/contract/records/records.ts";
import { harness as example } from "../../../src/harnesses/example/harness/harness.ts";
import { probeDigest } from "../../../src/profile/build/build.ts";
import {
  cacheRoot,
  keyFileName,
  modelFileName,
  PROBE_MODEL,
  profilePath,
} from "../../../src/profile/store/records.ts";
import { type Collected, runCollected } from "../../../src/sandbox/process/util.ts";
import { CLI_CAP, scaled } from "../../helpers/host/constants.ts";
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

// The probe source's first line is a comment: the edit that moves neither digest, a comment being no part of the
// rules digest, so the key and the cached profile under it stand.
const COMMENT_EDIT = ["// The example's probe:", "// The example harness's probe:"] as const;

// "Say hello." is a user step's text: the edit that moves the probe digest, and the rules digest with it, the probe
// source being in the plug-in's import closure.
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

// A module codex's derive imports from outside the rule folders, and the edit to it: the notice's text.
const RESUMED_SOURCE = "src/harnesses/codex/resumed/updates.ts";
const RESUMED_EDIT = [
  "No selected-environment skills are currently available.",
  "No selected-environment skills are available right now.",
] as const;

// A module outside every derive's closure, the CLI's, and the edit to it: a word of its description.
const CLI_SOURCE = "src/cli/app/program.ts";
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

// How long the script's seven runs over the copies may take: a safety net far over the seconds they take, never a fact this test pins.
const COPY_RUNS_CAP = scaled(60_000);

/** One step of the e2e job as the yaml spells it. */
interface Step {
  readonly id?: string;
  readonly run?: string;
}

/** What the gate's yaml holds of the cache: the e2e job's steps. */
interface Workflow {
  readonly jobs: { readonly e2e?: { readonly steps?: Step[] } };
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

/** The derive digest of the example as the sources under `copy` stand. */
function copiedRules(copy: string): Promise<string> {
  return rulesDigest(example.name, join(copy, "src"));
}

/** A refusal as the script prints its own, exit 1 and the line under its name. */
function refused(message: string): Collected {
  return { code: 1, stdout: "", stderr: `profile_cache_key: ${message}\n` };
}

test(
  "the key is both digests with the runner, fence, harness, pin, model and route, the path the profile's file; a probe step moves the probe digest, a rule the rules digest, a probe comment neither; a provider keys by model@provider, an empty one as none",
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-profile-cache-key-"));
    const copies = {
      asIs: copiedSources(scratch.path, "as-is", []),
      commented: copiedSources(scratch.path, "commented", [[PROBE_SOURCE, ...COMMENT_EDIT]]),
      stepped: copiedSources(scratch.path, "stepped", [[PROBE_SOURCE, ...STEP_EDIT]]),
      ruled: copiedSources(scratch.path, "ruled", [[RULE_SOURCE, ...RULE_EDIT]]),
    };
    const pins = join(scratch.path, "pins.json");
    const cache = join(scratch.path, "cache");
    writeFileSync(pins, PLANTED);
    const env = { ...RUNNER, XDG_CACHE_HOME: cache };
    const harness = { name: example.name, version: "1.0.0" };
    const named = [
      "profile",
      RUNNER.RUNNER_OS,
      RUNNER.RUNNER_ARCH,
      FENCE,
      printHarnessRef(harness),
      modelFileName(MODEL),
    ].join("-");
    const path = profilePath(cacheRoot({ XDG_CACHE_HOME: cache }), { harness, model: MODEL });
    // The step edit at the value level, so the changed copy's key is known whole.
    const steppedDigest = probeDigest(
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

    const rules = await rulesDigest(example.name);
    const ruledRules = await copiedRules(copies.ruled);

    const [committed, copied, commented, stepped, ruled] = await Promise.all(
      [REPO_ROOT, copies.asIs, copies.commented, copies.stepped, copies.ruled].map((cwd) =>
        key(cwd, env, pins, example.name, MODEL, FENCE),
      ),
    );
    const [routed, unrouted] = await Promise.all([
      key(REPO_ROOT, env, pins, example.name, MODEL, FENCE, PROVIDER),
      key(REPO_ROOT, env, pins, example.name, MODEL, FENCE, ""),
    ]);

    expect(committed).toEqual({
      code: 0,
      stdout: `key=${named}-${probeDigest(example, MODEL)}-${rules}
path=${path}
`,
      stderr: "",
    });
    expect(copied).toEqual(committed);
    expect(await copiedRules(copies.commented)).toBe(rules);
    expect(commented).toEqual(committed);
    expect(steppedDigest).not.toBe(probeDigest(example, MODEL));
    expect(await copiedRules(copies.stepped)).not.toBe(rules);
    expect(stepped).toEqual({
      code: 0,
      stdout: `key=${named}-${steppedDigest}-${await copiedRules(copies.stepped)}
path=${path}
`,
      stderr: "",
    });
    expect(ruledRules).not.toBe(rules);
    expect(ruled).toEqual({
      code: 0,
      stdout: `key=${named}-${probeDigest(example, MODEL)}-${ruledRules}
path=${path}
`,
      stderr: "",
    });
    expect(routed).toEqual({
      code: 0,
      stdout: `key=${named}@${PROVIDER}-${probeDigest(example, MODEL, PROVIDER)}-${rules}
path=${profilePath(cacheRoot({ XDG_CACHE_HOME: cache }), { harness, model: MODEL, provider: PROVIDER })}
`,
      stderr: "",
    });
    expect(committed).toEqual(unrouted);
  },
  COPY_RUNS_CAP,
);

// The derive digest covers what a derive imports beyond the rule folders: codex's derive reaches resumed/updates.ts
// for the notice it composes, so an edit there changed derive output under a standing key before the closure digest.
test("a codex key moves with an edit to a module its derive imports from outside the rule folders, and stands under an edit outside every closure", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-profile-cache-key-"));
  const copies = {
    resumed: copiedSources(scratch.path, "resumed", [[RESUMED_SOURCE, ...RESUMED_EDIT]]),
    aside: copiedSources(scratch.path, "aside", [[CLI_SOURCE, ...CLI_EDIT]]),
  };
  const file = join(REPO_ROOT, PINS_PATH);
  const env = { ...RUNNER, XDG_CACHE_HOME: join(scratch.path, "cache") };

  const [committed, resumed, aside] = await Promise.all([
    key(REPO_ROOT, env, file, "codex", PROBE_MODEL, FENCE),
    key(copies.resumed, env, file, "codex", PROBE_MODEL, FENCE),
    key(copies.aside, env, file, "codex", PROBE_MODEL, FENCE),
  ]);

  expect(committed.code).toBe(0);
  expect(aside).toEqual(committed);
  expect(resumed.code).toBe(0);
  expect(resumed.stdout.split("\n")[1]).toBe(committed.stdout.split("\n")[1]);
  expect(resumed.stdout).not.toBe(committed.stdout);
});

test("every pinned cell's key stays under actions/cache's cap: the longest cell of each harness, run under the longest runner spelling", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-profile-cache-key-"));
  const file = join(REPO_ROOT, PINS_PATH);
  const env = { ...LONGEST_RUNNER, XDG_CACHE_HOME: join(scratch.path, "cache") };
  const longest = pinsOf(readFileSync(file, "utf8")).map((pin) => {
    const cells = cellsOf(pin, allMembers);
    // Both digests are fixed-length sha256 hex, so the key file name alone orders a harness's cells by key length.
    const cell = maxBy(cells, (entry) => keyFileName(keyOfCell(entry, pin.version)).length);
    if (cell === undefined) throw new Error(`${pin.plugin.name} pins no cell`);

    return cell;
  });

  const printed = await Promise.all(
    longest.map((cell) => {
      const args = [cell.harness, cell.model, FENCE];
      if (cell.provider !== undefined) args.push(cell.provider);

      return key(REPO_ROOT, env, file, ...args);
    }),
  );

  for (const [index, run] of printed.entries()) {
    const [line = ""] = run.stdout.split("\n");
    const cell = JSON.stringify(longest[index]);
    expect(run.code, cell).toBe(0);
    expect(line.startsWith("key="), cell).toBe(true);
    expect(line.length - "key=".length, cell).toBeLessThanOrEqual(KEY_CAP);
  }
});

test("the refusals name their cause: an unset runner variable, an unpinned harness, an unlisted string, an undeclared provider, a provider beside the probe name; a fence outside the tier's, auto or none, refuses with nothing on stdout", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-profile-cache-key-"));
  const pins = join(scratch.path, "pins.json");
  writeFileSync(pins, PLANTED);
  const env = { ...RUNNER, XDG_CACHE_HOME: join(scratch.path, "cache") };

  const [unset, unpinned, unlisted, undeclared, probeRouted, auto, none] = await Promise.all([
    key(REPO_ROOT, { ...env, RUNNER_ARCH: "" }, pins, example.name, PROBE_MODEL, FENCE),
    key(REPO_ROOT, env, pins, "codex", PROBE_MODEL, FENCE),
    key(REPO_ROOT, env, pins, example.name, "claude-opus-5", FENCE),
    key(REPO_ROOT, env, pins, example.name, MODEL, FENCE, "nope"),
    key(REPO_ROOT, env, pins, example.name, PROBE_MODEL, FENCE, PROVIDER),
    key(REPO_ROOT, env, pins, example.name, PROBE_MODEL, "auto"),
    key(REPO_ROOT, env, pins, example.name, PROBE_MODEL, "none"),
  ]);

  expect(unset).toEqual(refused("RUNNER_ARCH is not set; the key names the runner by it"));
  expect(unpinned).toEqual(refused(`${pins} does not pin codex`));
  expect(unlisted).toEqual(refused(`${pins} lists no "claude-opus-5" for example`));
  expect(undeclared).toEqual(
    refused(`example declares no provider nope to build a profile under; it declares ${PROVIDER}`),
  );
  expect(probeRouted).toEqual(
    refused(`the probe name's run is the launcher's own; no provider ${PROVIDER} beside it`),
  );
  for (const unfenced of [auto, none]) {
    expect(unfenced).toMatchObject({ code: 1, stdout: "" });
    expect(unfenced.stderr).not.toBe("");
  }
});

// The step runs twice, as the e2e job runs it: under the probe name with the provider variable empty (the launcher's
// route), and under a codex string with its declared `openai` route, so the step forwarding the provider word is held
// here and not by the empty case alone, which an unforwarded word would pass.
test("release-gate.yml's profile step, run as a step runs, writes to the step's output file what the script prints for the committed pins file, under the launcher's route and under a declared provider", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-profile-cache-key-"));
  const steps = (parse(readFileSync(WORKFLOW, "utf8")) as Workflow).jobs.e2e?.steps ?? [];
  const step = steps.find((entry) => entry.id === PROFILE_STEP);
  const cache = join(scratch.path, "cache");
  const pins = join(REPO_ROOT, PINS_PATH);
  const codex = pinnedHarness(pinsOf(readFileSync(pins, "utf8")), "codex", PINS_PATH);
  const listed = pinnedModels(codex)[0] ?? "";
  const routes = [
    { name: "own", model: PROBE_MODEL, provider: "" },
    { name: "openai", model: listed, provider: codex.plugin.providers?.[0]?.id ?? "" },
  ];
  for (const route of routes) {
    const output = join(scratch.path, `${route.name}-output`);
    writeFileSync(output, "");

    const [run, printed] = await Promise.all([
      runCollected(["sh", "-e", "-c", step?.run ?? "exit 99"], {
        cwd: REPO_ROOT,
        env: {
          ...process.env,
          ...RUNNER,
          HARNESS: "codex",
          VERBATIM_E2E_MODEL: route.model,
          VERBATIM_E2E_FENCE: FENCE,
          VERBATIM_E2E_PROVIDER: route.provider,
          VERBATIM_E2E_CACHE: cache,
          GITHUB_OUTPUT: output,
        },
      }),
      key(
        REPO_ROOT,
        { ...RUNNER, XDG_CACHE_HOME: cache },
        pins,
        "codex",
        route.model,
        FENCE,
        route.provider,
      ),
    ]);

    expect(run, route.name).toEqual({ code: 0, stdout: "", stderr: "" });
    expect(printed.code, route.name).toBe(0);
    expect(readFileSync(output, "utf8"), route.name).toBe(printed.stdout);
  }

  expect(listed).not.toBe("");
  const [own, openai] = await Promise.all(
    routes.map((route) =>
      key(
        REPO_ROOT,
        { ...RUNNER, XDG_CACHE_HOME: cache },
        pins,
        "codex",
        route.model,
        FENCE,
        route.provider,
      ),
    ),
  );
  expect(own?.stdout).toMatch(
    /^key=profile-Linux-X64-container-codex@[^\n]*\npath=.*\/codex@[^\n]*\/probe-model\.json\n$/,
  );
  const routed = `${modelFileName(listed)}@openai`;
  expect(openai?.stdout).toMatch(
    new RegExp(
      `^key=profile-Linux-X64-container-codex@[^\\n]*-${RegExp.escape(routed)}-[^\\n]+\\npath=.*\\/codex@[^\\n]*\\/${RegExp.escape(routed)}\\.json\\n$`,
    ),
  );
});
