// The end-to-end tier: each harness tests/e2e/gate/pins.json names, at the version it pins, against its real binary.
// prefetch builds the profile inside a fence, and a second build must agree with it (`profile check`);
// `to --drop-unsupported` then `from` round-trips each probe suite
// trajectory less the fields the store named (the suite is one set for every harness, so a store meets fields it
// has no home for; tests/harnesses/contract/suite-fields.test.ts pins which, per harness, each named in GAPS.md), and `to`
// then `from` a session the harness itself wrote; `request` runs derived, `--live`, and `--check` over the suite as
// the store carries it, the last comparing the first two, a live request carrying the session's own text; each
// other pinned harness's probe session, written by its real binary in a sandbox, is converted into this one (`from`
// it, `to --drop-unsupported`, `from` again, the reading held to the same law) and resumed by `request --live`, the
// cross member; every gap kind the profile reports must have a row under that harness in GAPS.md, and every path it
// settled must be a field that harness's `atif-fields` row says the store refuses. What ran, what differed, and the
// seconds each step took go to the job summary. A binary the tier cannot have is judged by the helper's one rule
// (`disposition`), the subject's and a source's alike. The reason goes to the summary, and to the log: a source's and
// a skip's on stderr, a failing subject's through bun's own failure output.
//
// Five variables shape a run, each read once below; what a run makes otherwise lives under the launcher's scratch
// HOME, which scripts/run_tests.ts removes however the run ends (tests/helpers/host/preload.ts refuses any other HOME):
//   CI                      "true" on a hosted runner, as GitHub sets it; an offline binary then fails, never skips
//   VERBATIM_E2E_HARNESS    the one pinned harness this run is the subject of (CI's job per harness); absent, every pin
//   VERBATIM_E2E_ISOLATE    the fence the build runs under; auto when absent, container on a hosted runner
//   VERBATIM_E2E_BINARIES   where a fetched binary lives, one folder per <name>@<pin>
//   VERBATIM_E2E_CACHE      the XDG_CACHE_HOME the profiles are built into

import { expect, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createCommand } from "commander";
import { sessionOf } from "../../../src/api/atif.ts";
import { modelOf } from "../../../src/atif/document/model.ts";
import type { AtifTrajectory } from "../../../src/atif/document/records.ts";
import { readAtifFile } from "../../../src/atif/v2/read.ts";
import { writeAtifFile } from "../../../src/atif/v2/write.ts";
import { isolateOption } from "../../../src/cli/app/util.ts";
import {
  type Binary,
  type Harness,
  printHarnessRef,
  type SessionDocument,
  withoutFields,
} from "../../../src/harnesses/contract/records.ts";
import { fetchForFence } from "../../../src/profile/build/build.ts";
import { checkProfile } from "../../../src/profile/build/check.ts";
import { renderDiff } from "../../../src/profile/measure/diff.ts";
import { type ProbeCapture, runProbe } from "../../../src/profile/probe/runner/run.ts";
import { cacheRoot, type Profile } from "../../../src/profile/store/records.ts";
import { readProfile } from "../../../src/profile/store/store.ts";
import type { ScriptedTurn } from "../../../src/recorder/records.ts";
import { openSandbox } from "../../../src/sandbox/process/run.ts";
import { type Collected, firstLine } from "../../../src/sandbox/process/util.ts";
import { messageOf } from "../../../src/shared/error.ts";
import type { JsonObject } from "../../../src/shared/json.ts";
import { verbatimWith } from "../../cli/app/run.ts";
import { droppedPaths } from "../../helpers/atif/dropped.ts";
import {
  conversionDefects,
  READ_BACK_LABELS,
  readBackDefects,
} from "../../helpers/atif/read_back.ts";
import { pathWith } from "../../helpers/host/env.ts";
import { type SuiteFile, suiteFiles } from "../../helpers/profile/example.ts";
import { gapKindVerdicts, settledFieldVerdicts } from "../../helpers/repo/gaps.ts";
import { ownFieldsOf, refusedBullets } from "../../helpers/repo/gaps_rows.ts";
import { pinsOf } from "../../helpers/repo/pins.ts";
import { failed, type Verdict, verdict } from "../../helpers/repo/verdict.ts";
import { disposition, resolveBinary, type Unfetched, unfetchedTest } from "../helpers/binary.ts";
import {
  incompleteSession,
  missingTexts,
  openingSuite,
  pinnedOutcome,
  sessionTexts,
} from "../helpers/cross.ts";
import {
  type Checked,
  profileCheckVerdict,
  publishOutput,
  publishSummary,
  renderSummary,
  type Step,
  type Timing,
} from "../helpers/report.ts";
import { neutralRequest } from "../helpers/request.ts";

const REPO_ROOT = resolve(import.meta.dir, "..", "..", "..");
const PINS_FILE = join(import.meta.dir, "pins.json");
const GAPS = readFileSync(join(REPO_ROOT, "GAPS.md"), "utf8");
const CI = process.env.CI === "true";
const SUBJECT = process.env.VERBATIM_E2E_HARNESS;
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
/**
 * The pairs the cross member pins as refusing, the subject then the source, each with the message `to` refuses
 * with, printed under its label; none today. A pinned pair that converts fails, as does a refusal of a pair not
 * pinned.
 */
const PINNED_REFUSALS: ReadonlyMap<string, string> = new Map();

/** A pinned harness and its plug-in. */
interface Pinned {
  readonly plugin: Harness;
  readonly pin: string;
}

/** A pinned harness with the binary it runs. */
interface Ready extends Pinned {
  readonly binary: Binary;
}

/** A pinned harness: ready with its binary, or why the tier could not have one. */
type Subject = Ready | (Pinned & Unfetched);

/** The commands the tier runs; `request` is one step per mode flag in the timing table. */
type Command = "prefetch" | "to" | "from" | "request";

/**
 * `verbatim <command> <flags>` in the harness's environment: its binary folder first on PATH, the private cache;
 * each call is timed under its step.
 */
type Cli = (command: Command, ...flags: string[]) => Promise<Collected>;

/** A suite member as the store carries it: its file, and the document read from it once. */
interface Member {
  readonly file: SuiteFile;
  readonly document: AtifTrajectory;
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
    subjects.push({ plugin, pin, ...resolution });
  }

  return subjects;
}

function stepOf(command: Command, flags: readonly string[]): Step {
  if (command !== "request") return command;
  if (flags.includes("--check")) return "request --check";
  if (flags.includes("--live")) return "request --live";

  return "request";
}

// A run of a step, timed under it however it ends.
async function timed<T>(step: Step, timings: Timing[], run: () => Promise<T>): Promise<T> {
  const started = performance.now();
  try {
    return await run();
  } finally {
    timings.push({ step, seconds: (performance.now() - started) / 1000 });
  }
}

// Each call is timed under its own step, or under `step` when one is given (the cross member's calls all under it).
function timedCli(env: Readonly<Record<string, string>>, timings: Timing[], step?: Step): Cli {
  return (command, ...flags) =>
    timed(step ?? stepOf(command, flags), timings, () => verbatimWith(env, command, ...flags));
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

// The profile built once more, under the fence the first build ran in, and compared as `profile check` compares:
// two back-to-back builds at the pin must agree. Whether the harness still gives an earlier night's profile is not
// measured here. A rebuild that fails is the verdict's failure, its reason named.
async function rebuilt(subject: Ready, profile: Profile, timings: Timing[]): Promise<Checked> {
  try {
    const drift = await timed("profile check", timings, () =>
      checkProfile({
        plugin: subject.plugin,
        binary: subject.binary,
        stored: profile,
        fence: profile.fence,
        notice: () => {},
        env: process.env,
      }),
    );

    return { drift };
  } catch (error) {
    return { failure: messageOf(error) };
  }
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
      readBackDiffers(given, readAtifFile(back).document, READ_BACK_LABELS, own);
    const outcome = verdict(label, differs);
    verdicts.push(
      outcome.ok && dropped.length > 0 ? { ...outcome, detail: dropped.join("\n") } : outcome,
    );

    let reduced = path;
    if (dropped.length > 0) {
      reduced = join(work, entry.name, "carried.atif.jsonl");
      writeAtifFile(reduced, given);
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

/** What a `request` call printed: the neutral request the CLI prints with no `--as`, or the failure. */
type Printed =
  | { readonly request: JsonObject; readonly failure?: never }
  | { readonly request?: never; readonly failure: string };

// A printed request is the neutral shape; an exit 0 with anything else on stdout printed nothing a reader could use.
function printedRequest(outcome: Collected): Printed {
  const failure = refusal("request", outcome);
  if (failure !== undefined) return { failure };

  const request = neutralRequest(outcome.stdout);
  if (request !== undefined) return { request };

  return {
    failure: `verbatim request exited 0 without printing a neutral request:\n${outcome.stdout}`,
  };
}

// The derived request is made only from an exact profile, since the CLI refuses it otherwise, and needs no fence;
// the live one and the check run the binary either way, inside the profile's fence.
async function requestModes(
  cli: Cli,
  ref: string,
  profile: Profile,
  { file, document }: Member,
  turn: readonly string[],
): Promise<Verdict[]> {
  // A member whose model went with its drops (a store with no home for the agent's model) runs on the suite's.
  const model = modelOf(document) === undefined ? ["--model", MODEL] : [];
  // Every mode takes the member as the store writes it, so each drops what the writer refuses, as `to` did above.
  const flags = [ref, "--atif", file.path, ...turn, ...model, "--drop-unsupported"];
  const fenced = [...flags, "--isolate", profile.fence];
  const name = `${file.entry.name} ${turn[0]}`;
  const verdicts: Verdict[] = [];
  if (profile.derived_exact) {
    const derived = await cli("request", ...flags);
    verdicts.push(
      verdict(`request ${name} prints the derived request`, printedRequest(derived).failure),
    );
  }

  // A user turn's live request carries the session's own text, else the harness resumed an empty session; a
  // compaction's request is composed by the harness's own rule and is not held to it.
  const live = printedRequest(await cli("request", ...fenced, "--live"));
  const resumes = turn[0] === "--turn";
  verdicts.push(
    verdict(
      `request --live ${name} prints the live request${resumes ? " carrying the session's text" : ""}`,
      live.failure ?? (resumes ? carriesTexts(live.request, sessionTexts(document)) : undefined),
    ),
  );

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
    const member = { file, document: readAtifFile(file.path).document };
    for (const turn of [["--turn", file.entry.turn.text], ["--compact"]]) {
      verdicts.push(...(await requestModes(cli, ref, profile, member, turn)));
    }
  }

  return verdicts;
}

// The live request must carry the session's own text, else the harness started an empty session and said nothing.
function carriesTexts(request: JsonObject, texts: readonly string[]): string | undefined {
  const missing = missingTexts(request, texts);

  return missing.length === 0
    ? undefined
    : `the live request carries none of ${missing.map((text) => JSON.stringify(text)).join(", ")}`;
}

function crossLabel(source: string, what: string): string {
  return `cross from ${source}: ${what}`;
}

/** What the cross member runs with: the subject, its profile, reference, and own fields, and the cross-timed CLI. */
interface CrossRun {
  readonly subject: Ready;
  readonly profile: Profile;
  readonly cli: Cli;
  readonly ref: string;
  readonly own: ReadonlySet<string>;
  readonly timings: Timing[];
}

/**
 * What the conversion came to, with its verdict: contained, which alone goes on to the live resume; refused as its
 * pin says; or failed, a defect, an unpinned refusal, or a pinned pair that did otherwise than its pin.
 */
interface CrossConversion {
  readonly outcome: "contained" | "refused" | "failed";
  readonly verdict: Verdict;
}

// The conversion's verdict: a pinned pair must refuse with its pinned message, under the command's label on a line
// of its own; else the reading is held to the law, the dropped paths in the detail of a passing one.
async function crossConversion(
  run: CrossRun,
  name: string,
  given: SessionDocument,
  first: string,
  work: string,
): Promise<CrossConversion> {
  const { cli, ref } = run;
  const home = join(work, "home");
  const to = await cli("to", ref, "--atif", first, "--home", home, "--drop-unsupported");
  const pinned = PINNED_REFUSALS.get(`${run.subject.plugin.name} from ${name}`);
  if (pinned !== undefined) {
    const judged = pinnedOutcome(pinned, to);

    return {
      outcome: judged.outcome,
      verdict: verdict(crossLabel(name, "to refuses as pinned"), judged.failure),
    };
  }

  const refusedTo = refusal("to", to);
  if (refusedTo !== undefined) {
    return {
      outcome: "failed",
      verdict: verdict(crossLabel(name, "from(to(session)) is contained"), refusedTo),
    };
  }

  const dropped = droppedPaths(to.stderr);
  const label = crossLabel(
    name,
    `from(to(session)) is contained less the ${dropped.length} fields the store named`,
  );
  // The reading goes to a directory of its own: an ATIF file's blobs sit beside it, and two files in one place
  // would share them, hiding bytes the reading failed to carry.
  const second = join(work, "back", "session.atif.jsonl");
  mkdirSync(join(work, "back"), { recursive: true });
  const back = await cli("from", ref, "--home", home, "--out", second);
  const outcome = verdict(
    label,
    refusal("from", back) ??
      conversionDefects(given, dropped, sessionOf(readAtifFile(second)), run.own),
  );

  return {
    outcome: outcome.ok ? "contained" : "failed",
    verdict:
      outcome.ok && dropped.length > 0 ? { ...outcome, detail: dropped.join("\n") } : outcome,
  };
}

/** A source's session as its binary wrote it and `from` read it: the ATIF file and the document, or why neither. */
type CapturedSource =
  | { readonly first: string; readonly given: SessionDocument; readonly failure?: never }
  | { readonly first?: never; readonly given?: never; readonly failure: string };

// The source's session, written by its real binary through the probe runner from the one segment of its probe that
// scripts a tool call (the runner holds the call's result to the suite's expectation), read by `from`, and holding
// its call and its text. The runner's sandbox goes on `sandboxes`, since `from` reads from it.
async function capturedSource(
  run: CrossRun,
  source: Ready,
  work: string,
  sandboxes: AsyncDisposableStack,
): Promise<CapturedSource> {
  const { profile, cli, timings } = run;
  let capture: ProbeCapture;
  try {
    capture = await timed("cross", timings, () =>
      runProbe(openingSuite(source.plugin), {
        plugin: source.plugin,
        binary: source.binary,
        model: MODEL,
        fence: profile.fence,
        notice: () => {},
        sandboxes,
      }),
    );
  } catch (error) {
    return { failure: messageOf(error) };
  }

  const first = join(work, "first", "session.atif.jsonl");
  const name = source.plugin.name;
  const read = refusal("from", await cli("from", name, "--home", capture.home, "--out", first));
  if (read !== undefined) return { failure: read };

  const given = sessionOf(readAtifFile(first));
  const incomplete = incompleteSession(given.trajectory);

  return incomplete === undefined ? { first, given } : { failure: incomplete };
}

// One source's session converted into the subject: captured, converted (contained alone goes on), and resumed by
// the subject's binary under `request --live`, which writes the session anew from the source's ATIF as `to` did,
// the session's text in the request.
async function crossSession(run: CrossRun, source: Ready, work: string): Promise<Verdict[]> {
  const { profile, cli, ref } = run;
  const name = source.plugin.name;
  const written = crossLabel(
    name,
    "its binary writes a session with a call answered, which from reads",
  );
  mkdirSync(join(work, "first"), { recursive: true });
  await using sandboxes = new AsyncDisposableStack();
  const captured = await capturedSource(run, source, work, sandboxes);
  if (captured.failure !== undefined) return [verdict(written, captured.failure)];

  const conversion = await crossConversion(run, name, captured.given, captured.first, work);
  const verdicts = [verdict(written), conversion.verdict];
  if (conversion.outcome !== "contained") return verdicts;

  const live = await cli(
    "request",
    ref,
    "--atif",
    captured.first,
    "--turn",
    SESSION_TURN.text,
    "--model",
    MODEL,
    "--isolate",
    profile.fence,
    "--drop-unsupported",
    "--live",
  );
  const printed = printedRequest(live);
  verdicts.push(
    verdict(
      crossLabel(
        name,
        "request --live writes it anew from the source's ATIF and resumes it, the session's text in the request",
      ),
      printed.failure ?? carriesTexts(printed.request, sessionTexts(captured.given.trajectory)),
    ),
  );

  return verdicts;
}

// A source whose binary the tier could not have, judged by the helper's rule under the subject's pin: a failed
// verdict with the line, or a passing one naming the skip; the line goes to the log either way, since the summary
// alone sits in GitHub's UI.
function sourceVerdict(run: CrossRun, source: Pinned & Unfetched): Verdict {
  const judged = disposition(source, CI, run.subject.pin);
  const name = source.plugin.name;
  if ("failed" in judged) {
    process.stderr.write(`${run.ref}: ${crossLabel(name, judged.failed)}\n`);

    return verdict(crossLabel(name, "the source's binary"), judged.failed);
  }

  const label = crossLabel(name, `skipped, ${judged.skipped}`);
  process.stderr.write(`${run.ref}: ${label}\n`);

  return { label, ok: true };
}

// Each other pinned harness's session converted into the subject; a source whose binary the tier could not have is
// a verdict on that, never a skipped test, as a subject's is a test of its own.
async function crossSessions(
  run: CrossRun,
  sources: readonly Subject[],
  work: string,
): Promise<Verdict[]> {
  const verdicts: Verdict[] = [];
  await fetchForFence(run.profile.fence, () => {});
  for (const source of sources) {
    if ("cause" in source) {
      verdicts.push(sourceVerdict(run, source));
      continue;
    }

    verdicts.push(...(await crossSession(run, source, join(work, source.plugin.name))));
  }

  return verdicts;
}

const PINS = pinsOf(readFileSync(PINS_FILE, "utf8"));
const BINARIES = givenDir("VERBATIM_E2E_BINARIES") ?? join(SCRATCH, "binaries");
const CACHE = givenDir("VERBATIM_E2E_CACHE") ?? join(HOME, ".cache");
const SUBJECTS = await subjectsOf(PINS, BINARIES);
// The subjects this run proves: the one the variable names, else every pin; every other pin is a source of the
// cross member, its binary resolved all the same.
const RUNS =
  SUBJECT === undefined || SUBJECT === ""
    ? SUBJECTS
    : SUBJECTS.filter((subject) => subject.plugin.name === SUBJECT);
if (RUNS.length === 0) {
  throw new Error(
    `VERBATIM_E2E_HARNESS names ${SUBJECT}, which tests/e2e/gate/pins.json does not pin`,
  );
}

for (const subject of RUNS) {
  const title = `${subject.plugin.name}@${subject.pin}`;
  if ("cause" in subject) {
    unfetchedTest(title, title, disposition(subject, CI));
    continue;
  }

  test(
    `${title}: prefetch under a fence and a second build that agrees, the round trips, request in its three modes, each other pinned harness's session converted into it, and its rows in GAPS.md`,
    async () => {
      const timings: Timing[] = [];
      const env = { PATH: pathWith(join(BINARIES, title)), XDG_CACHE_HOME: CACHE };
      const cli = timedCli(env, timings);
      const cross = timedCli(env, timings, "cross");
      const work = join(SCRATCH, "work", title);
      const verdicts: Verdict[] = [];
      let profile: Profile | undefined;
      try {
        const build = await built(subject, cli, CACHE);
        const ref = printHarnessRef({ name: subject.plugin.name, version: subject.binary.version });
        verdicts.push(verdict(`prefetch ${ref} builds the profile inside a fence`, build.failure));
        profile = build.profile;
        if (profile !== undefined) {
          verdicts.push(profileCheckVerdict(ref, await rebuilt(subject, profile, timings)));
          const files = suiteFiles(join(work, "atif"));
          const own = ownFieldsOf(subject.plugin.name);
          const probe = await probeRoundTrips(cli, ref, own, files, join(work, "probe"));
          verdicts.push(...probe.verdicts);
          verdicts.push(
            await sessionRoundTrip(subject, profile, cli, ref, own, join(work, "session")),
          );
          verdicts.push(...(await requestRuns(cli, ref, profile, probe.carried)));
          verdicts.push(
            ...(await crossSessions(
              { subject, profile, cli: cross, ref, own, timings },
              SUBJECTS.filter((other) => other !== subject),
              join(work, "cross"),
            )),
          );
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
