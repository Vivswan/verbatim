// The release gate's profile cache is keyed by one script the job runs, and the key must carry the digest the build
// writes into the profile (`probeDigest`, what `profile build` keeps a stored profile by): a changed probe source
// misses and a changed comment hits, measured by running the script over three scratch copies of the sources, one as
// committed, one with a comment of the example's probe changed, one with a step of it changed; the printed path is
// the profile's own file, so the cache step saves what the build wrote. The job's step, run as a step runs (a POSIX
// shell, the step's output file), must write what the script prints for the committed pins file. The refusals are
// held on planted input: an unset runner variable, a harness the file does not pin, a string the pin does not list,
// a provider the plug-in does not declare, and a fence the tier does not build in (auto, none), refused with nothing
// on stdout. A route under a declared provider keys by the store's `model@provider` spelling and names the provider's
// file; an empty provider argument, the e2e job's under the launcher's route, keys as none.
import { expect, setDefaultTimeout, test } from "bun:test";
import { cpSync, mkdtempDisposableSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parse } from "yaml";
import { printHarnessRef } from "../../../src/harnesses/contract/records.ts";
import { harness as example } from "../../../src/harnesses/example/harness/harness.ts";
import { probeDigest } from "../../../src/profile/build/build.ts";
import {
  cacheRoot,
  modelFileName,
  PROBE_MODEL,
  profilePath,
} from "../../../src/profile/store/records.ts";
import { type Collected, runCollected } from "../../../src/sandbox/process/util.ts";
import { CLI_CAP, scaled } from "../../helpers/host/constants.ts";
import { pinnedHarness, pinnedModels, pinsOf } from "../../helpers/repo/pins.ts";

// Every case runs the script as a bun child, which loads the registry and every plug-in.
setDefaultTimeout(CLI_CAP);

const REPO_ROOT = resolve(import.meta.dir, "..", "..", "..");
const SCRIPT = join("scripts", "profile_cache_key.ts");
const PINS_PATH = "tests/e2e/release/pins.json";
const WORKFLOW = join(REPO_ROOT, ".github", "workflows", "release-gate.yml");
const PROFILE_STEP = "profile";
// What the sources the script reads are made of: the library, the scripts, and the helpers the pins reader lives in.
const SOURCES = ["src", "scripts", "tests/helpers", "package.json"];
// The example's probe source, and the two edits: its first line is a comment, and "Say hello." is a user step's text.
const PROBE_SOURCE = "src/harnesses/example/launch/probe.ts";
const COMMENT_EDIT = ["// The example's probe:", "// The example harness's probe:"] as const;
const STEP_EDIT = ["Say hello.", "Say hi."] as const;
const RUNNER = { RUNNER_OS: "Linux", RUNNER_ARCH: "X64" };
const FENCE = "container";
// A string with a slash, a space and brackets, so the key's model part is the encoded file name, not the string.
const MODEL = "anthropic/claude-opus-5 [1m]";
const PLANTED = JSON.stringify({ example: { version: "1.0.0", models: { claude: [MODEL] } } });
// The provider identity the example declares, the one route beyond the launcher's own.
const PROVIDER = example.providers?.[0]?.id ?? "";
// How long the script's four runs over the copies may take: a safety net far over the seconds they take, never a fact this test pins.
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

/** A copy of the sources under `root`/`name`, the installed packages linked in, its probe source edited as `edits` say, so an edit is this test's alone. */
function copiedSources(
  root: string,
  name: string,
  edits: readonly (readonly [string, string])[],
): string {
  const copy = join(root, name);
  for (const source of SOURCES) {
    cpSync(join(REPO_ROOT, source), join(copy, source), { recursive: true });
  }
  symlinkSync(join(REPO_ROOT, "node_modules"), join(copy, "node_modules"), "dir");
  for (const [from, to] of edits) edited(join(copy, PROBE_SOURCE), from, to);

  return copy;
}

/** A refusal as the script prints its own, exit 1 and the line under its name. */
function refused(message: string): Collected {
  return { code: 1, stdout: "", stderr: `profile_cache_key: ${message}\n` };
}

test(
  "the key is the build's digest with the runner, fence, harness, pin, model and route, the path the profile's file; a probe step changed moves the key, a comment changed does not; a declared provider keys by model@provider, an empty one as none",
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-profile-cache-key-"));
    const copies = {
      asIs: copiedSources(scratch.path, "as-is", []),
      commented: copiedSources(scratch.path, "commented", [COMMENT_EDIT]),
      stepped: copiedSources(scratch.path, "stepped", [STEP_EDIT]),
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

    const [committed, copied, commented, stepped] = await Promise.all(
      [REPO_ROOT, copies.asIs, copies.commented, copies.stepped].map((cwd) =>
        key(cwd, env, pins, example.name, MODEL, FENCE),
      ),
    );
    const [routed, unrouted] = await Promise.all([
      key(REPO_ROOT, env, pins, example.name, MODEL, FENCE, PROVIDER),
      key(REPO_ROOT, env, pins, example.name, MODEL, FENCE, ""),
    ]);

    expect(committed).toEqual({
      code: 0,
      stdout: `key=${named}-${probeDigest(example, MODEL)}
path=${path}
`,
      stderr: "",
    });
    expect(copied).toEqual(committed);
    expect(commented).toEqual(committed);
    expect(steppedDigest).not.toBe(probeDigest(example, MODEL));
    expect(stepped).toEqual({
      code: 0,
      stdout: `key=${named}-${steppedDigest}
path=${path}
`,
      stderr: "",
    });
    expect(routed).toEqual({
      code: 0,
      stdout: `key=${named}@${PROVIDER}-${probeDigest(example, MODEL)}
path=${profilePath(cacheRoot({ XDG_CACHE_HOME: cache }), { harness, model: MODEL, provider: PROVIDER })}
`,
      stderr: "",
    });
    expect(committed).toEqual(unrouted);
  },
  COPY_RUNS_CAP,
);

test("the refusals name their cause: an unset runner variable, a harness the file does not pin, a string the pin does not list, an undeclared provider; a fence the tier does not build in, auto or none, is refused with nothing on stdout", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-profile-cache-key-"));
  const pins = join(scratch.path, "pins.json");
  writeFileSync(pins, PLANTED);
  const env = { ...RUNNER, XDG_CACHE_HOME: join(scratch.path, "cache") };

  const [unset, unpinned, unlisted, undeclared, auto, none] = await Promise.all([
    key(REPO_ROOT, { ...env, RUNNER_ARCH: "" }, pins, example.name, PROBE_MODEL, FENCE),
    key(REPO_ROOT, env, pins, "codex", PROBE_MODEL, FENCE),
    key(REPO_ROOT, env, pins, example.name, "claude-opus-5", FENCE),
    key(REPO_ROOT, env, pins, example.name, MODEL, FENCE, "nope"),
    key(REPO_ROOT, env, pins, example.name, PROBE_MODEL, "auto"),
    key(REPO_ROOT, env, pins, example.name, PROBE_MODEL, "none"),
  ]);

  expect(unset).toEqual(refused("RUNNER_ARCH is not set; the key names the runner by it"));
  expect(unpinned).toEqual(refused(`${pins} does not pin codex`));
  expect(unlisted).toEqual(refused(`${pins} lists no "claude-opus-5" for example`));
  expect(undeclared).toEqual(
    refused(`example declares no provider nope to build a profile under; it declares ${PROVIDER}`),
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
