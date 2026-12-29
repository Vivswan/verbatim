// The end-to-end tier: each harness tests/e2e/gate/pins.json names, at the version it pins, against its real binary.
// prefetch builds the profile inside a fence; `to --drop-unsupported` then `from` round-trips each probe suite
// trajectory less the fields the store named (the suite is one set for every harness, so a store meets fields it
// has no home for; tests/harnesses/contract/suite-fields.test.ts pins which, per harness, each named in GAPS.md), and `to`
// then `from` a session the harness itself wrote; `request` runs derived, `--live`, and `--check` over the suite as
// the store carries it, the last comparing the first two; every gap kind the profile reports must have a row under
// that harness in GAPS.md, and every path it settled must be a field that harness's `atif-fields` row says the store
// refuses. What ran, what differed, and the seconds each step took go to the job summary. A harness whose binary
// cannot be fetched is skipped locally and fails in CI, the reason in the test's name either way.
//
// Four variables shape a run, each read once below; what a run makes otherwise lives under the launcher's scratch
// HOME, which scripts/run_tests.ts removes however the run ends (tests/helpers/preload.ts refuses any other HOME):
//   CI                      "true" on a hosted runner, as GitHub sets it; an unfetched binary then fails, never skips
//   VERBATIM_E2E_ISOLATE    the fence the build runs under; auto when absent, container on a hosted runner
//   VERBATIM_E2E_BINARIES   where a fetched binary lives, one folder per <name>@<pin>
//   VERBATIM_E2E_CACHE      the XDG_CACHE_HOME the profiles are built into

import { expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createCommand } from "commander";
import { modelOf } from "../../../src/atif/document/model.ts";
import type { AtifTrajectory } from "../../../src/atif/document/records.ts";
import { readAtifFile } from "../../../src/atif/v2/read.ts";
import { writeAtifV2 } from "../../../src/atif/v2/write.ts";
import { isolateOption } from "../../../src/cli/app/util.ts";
import {
  type Binary,
  type Harness,
  printHarnessRef,
  withoutFields,
} from "../../../src/harnesses/contract/records.ts";
import { fetchForFence } from "../../../src/profile/build/build.ts";
import { renderDiff } from "../../../src/profile/measure/diff.ts";
import type { SuiteTrajectory } from "../../../src/profile/probe/suite/records.ts";
import { SUITE_TRAJECTORIES } from "../../../src/profile/probe/suite/trajectories.ts";
import { cacheRoot, type Profile } from "../../../src/profile/store/records.ts";
import { readProfile } from "../../../src/profile/store/store.ts";
import type { ScriptedTurn } from "../../../src/recorder/records.ts";
import { openSandbox } from "../../../src/sandbox/process/run.ts";
import { type Collected, firstLine } from "../../../src/sandbox/process/util.ts";
import { isJsonObject } from "../../../src/shared/json.ts";
import { verbatimWith } from "../../cli/app/run.ts";
import {
  atifFieldsBullets,
  FILLED_BULLET,
  OWN_BULLET,
  refusedBullets,
} from "../../harnesses/contract/gaps.ts";
import { droppedPaths } from "../../helpers/dropped.ts";
import { readBackDefects } from "../helpers/atif.ts";
import { pathWith, resolveBinary } from "../helpers/binary.ts";
import { gapKindVerdicts, settledFieldVerdicts } from "../helpers/gaps.ts";
import { pinsOf } from "../helpers/pins.ts";
import {
  failed,
  publishOutput,
  publishSummary,
  renderSummary,
  type Step,
  type Timing,
  type Verdict,
  verdict,
} from "../helpers/report.ts";

const REPO_ROOT = resolve(import.meta.dir, "..", "..", "..");
const PINS_FILE = join(import.meta.dir, "pins.json");
const GAPS = readFileSync(join(REPO_ROOT, "GAPS.md"), "utf8");
const CI = process.env.CI === "true";
// The fence the build runs under, read as the CLI's own --isolate reads it, so a wrong name is refused here, before
// any binary is found or fetched, where the CLI's own refusal would come after both.
const ISOLATE = createCommand()
  .exitOverride()
  .addOption(isolateOption("the build").env("VERBATIM_E2E_ISOLATE"))
  .parse([], { from: "user" })
  .opts().isolate;
const HOME = process.env.HOME ?? "";
const SCRATCH = join(HOME, "e2e");
const HARNESS_TIMEOUT_MS = 30 * 60 * 1000;
const MODEL = "probe-model";
const SESSION_TURN = { type: "user", text: "Say hello." } as const;
const GIVEN_AND_BACK = { labels: { before: "given", after: "read back" } } as const;
const READINGS = { labels: { before: "first reading", after: "second reading" } } as const;
const HELLO: ScriptedTurn = {
  text: "Hello.",
  tool_calls: [],
  stop: "end_turn",
  usage: {
    input_tokens: 12,
    output_tokens: 2,
    cache_read_tokens: 0,
    cache_write_tokens: 0,
    reasoning_tokens: 0,
  },
};

/** A pinned harness, its plug-in, and the binary it runs. */
interface Ready {
  readonly plugin: Harness;
  readonly pin: string;
  readonly binary: Binary;
}

/** A pinned harness whose binary could not be fetched, and why. */
interface Unfetched {
  readonly plugin: Harness;
  readonly pin: string;
  readonly reason: string;
}

type Subject = Ready | Unfetched;

/** The commands the tier runs; `request` is one step per mode flag in the timing table. */
type Command = "prefetch" | "to" | "from" | "request";

/**
 * `verbatim <command> <flags>` in the harness's environment: its binary folder first on PATH, the private cache;
 * each call is timed under its step.
 */
type Cli = (command: Command, ...flags: string[]) => Promise<Collected>;

/** One suite trajectory written as an ATIF file. */
interface SuiteFile {
  readonly entry: SuiteTrajectory;
  readonly path: string;
}

/** The probe round trips' verdicts, and each member as the store carries it, for the request checks. */
interface ProbeOutcome {
  readonly verdicts: Verdict[];
  readonly carried: SuiteFile[];
}

/** What prefetch came to: the profile it built, or why there is none. */
type Built =
  | { readonly profile: Profile; readonly failure?: never }
  | { readonly profile?: never; readonly failure: string };

function givenDir(variable: string): string | undefined {
  const value = process.env[variable];

  return value === undefined || value === "" ? undefined : resolve(value);
}

async function subjectsOf(
  pins: readonly (readonly [Harness, string])[],
  binaries: string,
): Promise<Subject[]> {
  const subjects: Subject[] = [];
  for (const [plugin, pin] of pins) {
    const resolution = await resolveBinary(plugin, pin, join(binaries, `${plugin.name}@${pin}`));
    subjects.push(
      "unavailable" in resolution
        ? { plugin, pin, reason: resolution.unavailable }
        : { plugin, pin, binary: resolution.binary },
    );
  }

  return subjects;
}

function stepOf(command: Command, flags: readonly string[]): Step {
  if (command !== "request") return command;
  if (flags.includes("--check")) return "request --check";
  if (flags.includes("--live")) return "request --live";

  return "request";
}

function timedCli(env: Readonly<Record<string, string>>, timings: Timing[]): Cli {
  return async (command, ...flags) => {
    const started = performance.now();
    const outcome = await verbatimWith(env, command, ...flags);
    timings.push({ step: stepOf(command, flags), seconds: (performance.now() - started) / 1000 });

    return outcome;
  };
}

/** The refusal a call's exit is, or nothing when it exited 0. */
function refusal(command: Command, outcome: Collected): string | undefined {
  if (outcome.code === 0) return undefined;

  return `verbatim ${command} exited ${outcome.code}:\n${outcome.stderr}`;
}

/** Runs the commands in order; the first refusal, or nothing when every one exited 0. */
async function firstRefusal(
  cli: Cli,
  commands: readonly (readonly [Command, ...string[]])[],
): Promise<string | undefined> {
  for (const command of commands) {
    const failure = refusal(command[0], await cli(...command));
    if (failure !== undefined) return failure;
  }

  return undefined;
}

/** The suite's trajectories as ATIF files under `dir`. */
function suiteFiles(dir: string): SuiteFile[] {
  mkdirSync(dir, { recursive: true });

  return SUITE_TRAJECTORIES.map((entry) => {
    const path = join(dir, `${entry.name}.atif.jsonl`);
    writeFileSync(path, writeAtifV2(entry.trajectory));

    return { entry, path };
  });
}

// The profile prefetch builds from the subject's binary inside the fence ISOLATE names, rebuilt even where the cache
// holds one, since the build is what this tier proves. A build that ran with no fence is refused: the harness could
// reach the network.
async function built(subject: Ready, cli: Cli, cache: string): Promise<Built> {
  const harness = { name: subject.plugin.name, version: subject.binary.version };
  const outcome = await cli(
    "prefetch",
    printHarnessRef(harness),
    "--rebuild",
    "--isolate",
    ISOLATE,
  );
  const failure = refusal("prefetch", outcome);
  if (failure !== undefined) return { failure };

  const profile = await readProfile(cacheRoot({ XDG_CACHE_HOME: cache }), harness);
  if (profile.fence === "none") {
    return {
      failure: `the build ran with no fence, so the harness could reach the network:\n${outcome.stderr}`,
    };
  }

  return { profile };
}

// A reading must contain the given document once the store's identity is set aside on both: a field dropped or
// changed on the way, or one added under no key the harness's GAPS row names as its own, is the difference the
// summary shows.
function readBackDiffers(
  given: AtifTrajectory,
  back: AtifTrajectory,
  labels: Parameters<typeof renderDiff>[1],
  own: ReadonlySet<string>,
): string | undefined {
  const entries = readBackDefects(given, back, own);

  return entries.length === 0 ? undefined : renderDiff(entries, labels);
}

/**
 * The fields the harness's GAPS `atif-fields` row names as the store's own on read back, each scoped to its
 * record as `record.field`, so an addition passes at that record alone.
 */
function ownFieldsOf(harness: string): ReadonlySet<string> {
  const bullets = atifFieldsBullets(harness);
  const own = bullets.get(OWN_BULLET);
  if (own === undefined) {
    throw new Error(`GAPS.md ${harness} atif-fields row has no bullet opening "${OWN_BULLET}"`);
  }

  // A field the store fills where the document names none is an addition on read back too.
  const names = [...own, ...(bullets.get(FILLED_BULLET) ?? [])];

  const bare = names.filter((name) => !name.includes("."));
  if (bare.length > 0) {
    throw new Error(`GAPS.md ${harness} own fields are not scoped to a record: ${bare.join(", ")}`);
  }

  return new Set(names);
}

// Each member through `to --drop-unsupported` and `from`: the reading must equal the member less the paths the
// store named, which a passing verdict lists; the request checks then derive from that reduced member, written as
// a file, since the live turn runs on what the store carries.
async function probeRoundTrips(
  cli: Cli,
  ref: string,
  own: ReadonlySet<string>,
  files: readonly SuiteFile[],
  work: string,
): Promise<ProbeOutcome> {
  const verdicts: Verdict[] = [];
  const carried: SuiteFile[] = [];
  for (const { entry, path } of files) {
    const home = join(work, entry.name, "home");
    const back = join(work, entry.name, "back.atif.jsonl");
    mkdirSync(join(work, entry.name), { recursive: true });

    const to = await cli("to", ref, "--atif", path, "--home", home, "--drop-unsupported");
    const refusedTo = refusal("to", to);
    if (refusedTo !== undefined) {
      verdicts.push(verdict(`from(to(${entry.name})) reads back equal`, refusedTo));
      carried.push({ entry, path });
      continue;
    }

    const dropped = droppedPaths(to.stderr);
    const given = withoutFields(readAtifFile(path).document, dropped);
    const less = dropped.length === 0 ? "" : `, less the ${dropped.length} fields the store named`;
    const label = `from(to(${entry.name})) reads back equal${less}`;
    const from = await cli("from", ref, "--home", home, "--out", back);
    const differs =
      refusal("from", from) ??
      readBackDiffers(given, readAtifFile(back).document, GIVEN_AND_BACK, own);
    const outcome = verdict(label, differs);
    verdicts.push(
      outcome.ok && dropped.length > 0 ? { ...outcome, detail: dropped.join("\n") } : outcome,
    );

    let reduced = path;
    if (dropped.length > 0) {
      reduced = join(work, entry.name, "carried.atif.jsonl");
      writeFileSync(reduced, writeAtifV2(given));
    }
    carried.push({ entry, path: reduced });
  }

  return { verdicts, carried };
}

// A session the harness wrote is read, written back through `to`, and read again: the two readings must be equal
// once the store's identity is set aside, since the second has nothing else the first did not carry. Each home holds
// one session, so no id is named: a store that mints its own would hide it behind an id the test chose.
async function sessionRoundTrip(
  subject: Ready,
  profile: Profile,
  cli: Cli,
  ref: string,
  own: ReadonlySet<string>,
  work: string,
): Promise<Verdict> {
  const label = "from(to(from(session))) equals from(session) on a session the harness wrote";
  mkdirSync(work, { recursive: true });
  await fetchForFence(profile.fence, () => {});
  await using sandbox = await openSandbox({
    harness: subject.plugin,
    homeLayout: "default",
    binary: subject.binary,
    model: MODEL,
    files: () => [],
    env: {},
    fence: profile.fence,
    notice: () => {},
  });
  const run = await sandbox.run({
    turn: SESSION_TURN,
    sessionId: subject.plugin.session.mint(),
    turns: [HELLO],
  });
  if (run.exitCode !== 0) {
    return verdict(label, `the harness's turn exited ${run.exitCode}: ${firstLine(run.stderr)}`);
  }

  const first = join(work, "first.atif.jsonl");
  const second = join(work, "second.atif.jsonl");
  const home = join(work, "home");
  const failure = await firstRefusal(cli, [
    ["from", ref, "--home", sandbox.home, "--out", first],
    ["to", ref, "--atif", first, "--home", home],
    ["from", ref, "--home", home, "--out", second],
  ]);
  if (failure !== undefined) return verdict(label, failure);

  return verdict(
    label,
    readBackDiffers(readAtifFile(first).document, readAtifFile(second).document, READINGS, own),
  );
}

// `--check` prints the wire remainder between the derived request and the live one and exits 1 on any. An exact
// profile allows none; an inexact one shows its remainder in the summary, and GAPS.md must have rows for its kinds.
function checkVerdict(label: string, check: Collected, exact: boolean): Verdict {
  if (check.code === 0) return verdict(label);
  if (check.code !== 1 || check.stdout === "") return verdict(label, refusal("request", check));
  if (exact)
    return verdict(label, `the profile is exact, yet derived and live differ:\n${check.stdout}`);

  return {
    label: `${label}: a remainder, the profile being inexact`,
    ok: true,
    detail: check.stdout,
  };
}

// A printed request is one JSON object on stdout, the neutral shape the CLI prints with no `--as`; an exit 0 with
// anything else on stdout printed nothing a reader could use.
function printedRequest(outcome: Collected): string | undefined {
  const failure = refusal("request", outcome);
  if (failure !== undefined) return failure;
  if (isRequestText(outcome.stdout)) return undefined;

  return `verbatim request exited 0 without printing a request:\n${outcome.stdout}`;
}

function isRequestText(text: string): boolean {
  try {
    return isJsonObject(JSON.parse(text));
  } catch {
    return false;
  }
}

// The derived request is made only from an exact profile, since the CLI refuses it otherwise, and needs no fence;
// the live one and the check run the binary either way, inside the profile's fence.
async function requestModes(
  cli: Cli,
  ref: string,
  profile: Profile,
  file: SuiteFile,
  turn: readonly string[],
  model: readonly string[],
): Promise<Verdict[]> {
  const flags = [ref, "--atif", file.path, ...turn, ...model];
  const fenced = [...flags, "--isolate", profile.fence];
  const name = `${file.entry.name} ${turn[0]}`;
  const verdicts: Verdict[] = [];
  if (profile.derived_exact) {
    const derived = await cli("request", ...flags);
    verdicts.push(verdict(`request ${name} prints the derived request`, printedRequest(derived)));
  }

  const live = await cli("request", ...fenced, "--live");
  verdicts.push(verdict(`request --live ${name} prints the live request`, printedRequest(live)));

  const check = await cli("request", ...fenced, "--check");
  verdicts.push(checkVerdict(`request --check ${name}`, check, profile.derived_exact));

  return verdicts;
}

async function requestRuns(
  cli: Cli,
  ref: string,
  profile: Profile,
  files: readonly SuiteFile[],
): Promise<Verdict[]> {
  const verdicts: Verdict[] = [];
  for (const file of files) {
    // A member whose model went with its drops (a store with no home for the agent's model) runs on the suite's.
    const model = modelOf(readAtifFile(file.path).document) === undefined ? ["--model", MODEL] : [];
    for (const turn of [["--turn", file.entry.turn.text], ["--compact"]]) {
      verdicts.push(...(await requestModes(cli, ref, profile, file, turn, model)));
    }
  }

  return verdicts;
}

// A binary the tier cannot fetch fails the harness in CI, where a skip would let the gate go green on nothing; locally
// it is skipped, the reason in the test's name either way. The failing test publishes its own summary line when it
// runs, so a name filter that leaves it out leaves the summary alone; a skip never runs, so its line is published here.
function unfetchedTest(title: string, reason: string): void {
  const failure = `the binary could not be fetched: ${reason}`;
  if (CI) {
    test(`${title}: ${failure}`, () => {
      publishSummary(`## ${title}\n\n- FAILED: ${failure}\n`);
      throw new Error(failure);
    });

    return;
  }

  process.stderr.write(`${title}: skipped, ${failure}\n`);
  publishSummary(`## ${title}\n\n- skipped: ${failure}\n`);
  test.skip(`${title}: skipped, ${failure}`, () => {});
}

const PINS = pinsOf(readFileSync(PINS_FILE, "utf8"));
const BINARIES = givenDir("VERBATIM_E2E_BINARIES") ?? join(SCRATCH, "binaries");
const CACHE = givenDir("VERBATIM_E2E_CACHE") ?? join(HOME, ".cache");
const SUBJECTS = await subjectsOf(PINS, BINARIES);

for (const subject of SUBJECTS) {
  const title = `${subject.plugin.name}@${subject.pin}`;
  if ("reason" in subject) {
    unfetchedTest(title, subject.reason);
    continue;
  }

  test(
    `${title}: prefetch under a fence, the round trips, request in its three modes, and its rows in GAPS.md`,
    async () => {
      const timings: Timing[] = [];
      const cli = timedCli(
        { PATH: pathWith(join(BINARIES, title)), XDG_CACHE_HOME: CACHE },
        timings,
      );
      const work = join(SCRATCH, "work", title);
      const verdicts: Verdict[] = [];
      let profile: Profile | undefined;
      try {
        const build = await built(subject, cli, CACHE);
        const ref = `${subject.plugin.name}@${subject.binary.version}`;
        verdicts.push(verdict(`prefetch ${ref} builds the profile inside a fence`, build.failure));
        profile = build.profile;
        if (profile !== undefined) {
          const files = suiteFiles(join(work, "atif"));
          const own = ownFieldsOf(subject.plugin.name);
          const probe = await probeRoundTrips(cli, ref, own, files, join(work, "probe"));
          verdicts.push(...probe.verdicts);
          verdicts.push(
            await sessionRoundTrip(subject, profile, cli, ref, own, join(work, "session")),
          );
          verdicts.push(...(await requestRuns(cli, ref, profile, probe.carried)));
          verdicts.push(...gapKindVerdicts(profile, GAPS));
          verdicts.push(...settledFieldVerdicts(profile, refusedBullets(subject.plugin.name)));
        }
      } finally {
        publishSummary(renderSummary(title, profile, verdicts, timings));
      }

      expect(failed(verdicts).map((entry) => entry.label)).toEqual([]);
      publishOutput(subject.plugin.name, subject.binary.version);
    },
    HARNESS_TIMEOUT_MS,
  );
}
