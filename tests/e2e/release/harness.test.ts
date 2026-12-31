// The end-to-end tier: each harness tests/e2e/release/pins.json names, at the version it pins, against its real binary.
// Under the probe name, prefetch builds the profile inside a fence, and a second build must agree with it (`profile
// check`); `to --drop-unsupported` then `from` round-trips each probe suite trajectory less the fields the store
// named (the suite is one set for every harness, so a store meets fields it has no home for; suite-fields.test.ts
// pins which, per harness, each named in GAPS.md), and `to` then `from` a session the harness itself wrote;
// `request` runs derived, `--live`, and `--check` over each member as given, every mode dropping on the way in what
// the store refuses and the check listing the paths `to` listed, the last comparing the first two, a live request
// carrying the session's own text; each other pinned harness's probe session, written by its real binary in a
// sandbox, is converted into this one (`from` it, `to --drop-unsupported`, `from` again, the reading held to the
// same law) and resumed by `request --live`, the cross member; every gap kind the profile reports must have a row
// under that harness in GAPS.md, and every path it settled must be a field that harness's `atif-fields` row says
// the store refuses. Each model string the pin lists beyond the probe name gets the listed-string run CONTRIBUTING's
// table names. What ran, what differed, and the seconds each step took go to the job summary, one headline per
// profile. A binary the tier cannot have is judged by the helper's one rule (`disposition`), the subject's and a
// source's alike. The reason goes to the summary, and to the log: a source's and a skip's on stderr, a failing
// subject's through bun's own failure output.
//
// Five variables shape a run, each read once below; what a run makes otherwise lives under the launcher's scratch
// HOME, which scripts/run_tests.ts removes however the run ends (tests/helpers/host/preload.ts refuses any other HOME):
//   CI                      "true" on a hosted runner, as GitHub sets it; an offline binary then fails, never skips
//   VERBATIM_E2E_HARNESS    the one pinned harness this run is the subject of (CI's job per harness); absent, every pin
//   VERBATIM_E2E_ISOLATE    the fence the build runs under; auto when absent, container on a hosted runner
//   VERBATIM_E2E_BINARIES   where a fetched binary lives, one folder per <name>@<pin>
//   VERBATIM_E2E_CACHE      the XDG_CACHE_HOME the profiles are built into

import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createCommand } from "commander";
import { difference } from "es-toolkit";
import { sessionOf } from "../../../src/api/atif.ts";
import type { AtifTrajectory } from "../../../src/atif/document/records.ts";
import { readAtifFile } from "../../../src/atif/v2/read.ts";
import { writeAtifFile } from "../../../src/atif/v2/write.ts";
import { EXIT_USAGE } from "../../../src/cli/app/records.ts";
import { isolateOption } from "../../../src/cli/app/util.ts";
import { withoutFields } from "../../../src/harnesses/contract/paths.ts";
import {
  type Binary,
  printHarnessRef,
  type SessionDocument,
} from "../../../src/harnesses/contract/records.ts";
import { fetchForFence } from "../../../src/profile/build/build.ts";
import { checkProfile } from "../../../src/profile/build/check.ts";
import { renderDiff } from "../../../src/profile/measure/diff.ts";
import { type ProbeCapture, runProbe } from "../../../src/profile/probe/runner/run.ts";
import { LONG } from "../../../src/profile/probe/suite/long.ts";
import { underModel } from "../../../src/profile/probe/suite/util.ts";
import {
  modelFileName,
  PROBE_MODEL,
  type Profile,
  type ProfileKey,
  printModel,
  printProfileKey,
} from "../../../src/profile/store/records.ts";
import type { ScriptedTurn } from "../../../src/recorder/records.ts";
import { pickFence } from "../../../src/sandbox/fence/select/pick.ts";
import { BINDINGS } from "../../../src/sandbox/fence/select/records.ts";
import { RUNTIME_PREFIX, runtimeParent } from "../../../src/sandbox/process/home.ts";
import { openSandbox } from "../../../src/sandbox/process/run.ts";
import { type Collected, firstLine } from "../../../src/sandbox/process/util.ts";
import { messageOf } from "../../../src/shared/error.ts";
import { isJsonObject, type JsonObject } from "../../../src/shared/json.ts";
import { verbatimWith } from "../../cli/app/run.ts";
import { droppedPaths } from "../../helpers/atif/dropped.ts";
import {
  conversionDefects,
  READ_BACK_LABELS,
  readBackDefects,
} from "../../helpers/atif/read_back.ts";
import { scaled } from "../../helpers/host/constants.ts";
import { pathWith } from "../../helpers/host/env.ts";
import { NORMALIZED_ORIGIN, rewrittenRepository } from "../../helpers/host/git.ts";
import { type SuiteFile, suiteFiles } from "../../helpers/profile/example.ts";
import { gapKindVerdicts, settledFieldVerdicts } from "../../helpers/repo/gaps.ts";
import { gapsPage, ownFieldsOf, refusedBullets } from "../../helpers/repo/gaps_rows.ts";
import { type Pin, pinsOf } from "../../helpers/repo/pins.ts";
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
  listedProfileVerdict,
  profileCheckVerdict,
  publishOutput,
  publishSummary,
  renderSummary,
  type Step,
  type Timing,
} from "../helpers/report.ts";
import {
  type Built,
  type Command,
  checkVerdict,
  neutralRequest,
  prefetchedProfile,
  type Run,
  refusal,
  undroppedSuite,
} from "../helpers/request.ts";

const PINS_FILE = join(import.meta.dir, "pins.json");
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
const HARNESS_TIMEOUT_MS = scaled(30 * 60 * 1000);
const SESSION_TURN = { type: "user", text: "Say hello." } as const;
// The header a harness's request carries its repository's origin in, as the digest its own rule makes of the
// rewritten origin (GAPS `project-id`): the one reading that shows the rewrite reached the fence, since a check
// derives at the sandbox's own placement and agrees with the live run whether or not the configuration was laid.
const ORIGIN_HEADERS: ReadonlyMap<string, { readonly name: string; readonly value: string }> =
  new Map([
    [
      "opencode",
      {
        name: "x-opencode-project",
        value: createHash("sha1").update(`git-remote:${NORMALIZED_ORIGIN}`).digest("hex"),
      },
    ],
  ]);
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

/** A pin with the binary it runs. */
interface Ready extends Pin {
  readonly binary: Binary;
}

/** A pin: ready with its binary, or why the tier could not have one. */
type Subject = Ready | (Pin & Unfetched);

/**
 * A suite member as given, with what `to --drop-unsupported` made of it: the paths it dropped, and the document
 * less them, the one the store carries, which the request checks read the session's texts from.
 */
interface Carried {
  readonly file: SuiteFile;
  readonly dropped: readonly string[];
  readonly reduced: AtifTrajectory;
}

/** The probe round trips' verdicts, and each member with what the store made of it, for the request checks. */
interface ProbeOutcome {
  readonly verdicts: Verdict[];
  readonly carried: Carried[];
}

function givenDir(variable: string): string | undefined {
  const value = process.env[variable];

  return value === undefined || value === "" ? undefined : resolve(value);
}

async function subjectsOf(pins: readonly Pin[], binaries: string): Promise<Subject[]> {
  const subjects: Subject[] = [];
  for (const pin of pins) {
    const folder = join(binaries, printHarnessRef({ name: pin.plugin.name, version: pin.version }));
    const resolution = await resolveBinary(pin.plugin, pin.version, folder);
    subjects.push({ ...pin, ...resolution });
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

// `verbatim` in the harness's environment (its binary folder first on PATH, the private cache), each call timed under
// its own step, or under `step` when one is given (the cross member's calls all under it).
function timedCli(env: Readonly<Record<string, string>>, timings: Timing[], step?: Step): Run {
  return (command, ...flags) =>
    timed(step ?? stepOf(command, flags), timings, () => verbatimWith(env, command, ...flags));
}

/** Runs the commands in order; the first refusal, or nothing when every one exited 0. */
async function firstRefusal(
  cli: Run,
  commands: readonly (readonly [Command, ...string[]])[],
): Promise<string | undefined> {
  for (const command of commands) {
    const failure = refusal(command[0], await cli(...command));
    if (failure !== undefined) return failure;
  }

  return undefined;
}

// The profile prefetch builds from the subject's binary under one model string inside the fence ISOLATE names,
// rebuilt even where the cache holds one, since the build is what this tier proves.
function built(key: ProfileKey, cli: Run, cache: string): Promise<Built> {
  return prefetchedProfile(cli, key, cache, ISOLATE, true);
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
// store named, which a passing verdict lists and the request checks hold `request`'s own drop to.
async function probeRoundTrips(
  cli: Run,
  ref: string,
  own: ReadonlySet<string>,
  files: readonly SuiteFile[],
  work: string,
): Promise<ProbeOutcome> {
  const verdicts: Verdict[] = [];
  const carried: Carried[] = [];
  for (const file of files) {
    const { entry, path } = file;
    const home = join(work, entry.name, "home");
    const back = join(work, entry.name, "back.atif.jsonl");
    mkdirSync(join(work, entry.name), { recursive: true });

    // What `to` dropped is read before its exit is judged: a write that failed after the drop lists the paths first,
    // and the request checks then hold the request's own drop to what `to` reported either way.
    const to = await cli("to", ref, "--atif", path, "--home", home, "--drop-unsupported");
    const dropped = droppedPaths(to.stderr);
    const reduced = withoutFields((await readAtifFile(path)).document, dropped);
    carried.push({ file, dropped, reduced });
    const refusedTo = refusal("to", to);
    if (refusedTo !== undefined) {
      verdicts.push(verdict(`from(to(${entry.name})) reads back equal`, refusedTo));
      continue;
    }

    const less = dropped.length === 0 ? "" : `, less the ${dropped.length} fields the store named`;
    const label = `from(to(${entry.name})) reads back equal${less}`;
    const from = await cli("from", ref, "--home", home, "--out", back);
    const differs =
      refusal("from", from) ??
      readBackDiffers(reduced, (await readAtifFile(back)).document, READ_BACK_LABELS, own);
    const outcome = verdict(label, differs);
    verdicts.push(
      outcome.ok && dropped.length > 0 ? { ...outcome, detail: dropped.join("\n") } : outcome,
    );
  }

  return { verdicts, carried };
}

// A session the harness wrote is read, written back through `to`, and read again: the two readings must be equal
// once the store's identity is set aside, since the second has nothing else the first did not carry. Each home holds
// one session, so no id is named: a store that mints its own would hide it behind an id the test chose.
async function sessionRoundTrip(
  subject: Ready,
  profile: Profile,
  cli: Run,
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
    model: PROBE_MODEL,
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
    readBackDiffers(
      (await readAtifFile(first)).document,
      (await readAtifFile(second)).document,
      READINGS,
      own,
    ),
  );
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

// The arguments every `request` mode shares: the document, the turn, and the drop on the way in of what the store
// refuses, as `to` did.
function requestArgs(ref: string, atif: string, turn: readonly string[]): string[] {
  return [ref, "--atif", atif, ...turn, "--drop-unsupported"];
}

// `request --check` on a document for a turn, inside the fence.
function requestCheck(
  cli: Run,
  ref: string,
  atif: string,
  turn: readonly string[],
  fence: Profile["fence"],
): Promise<Collected> {
  return cli("request", ...requestArgs(ref, atif, turn), "--isolate", fence, "--check");
}

// The two GAPS.md checks on a profile: every kind it reports has a row under its harness, and every path it settled
// is a field that harness's `atif-fields` row says the store refuses.
function gapsVerdicts(profile: Profile): Verdict[] {
  return [
    ...gapKindVerdicts(profile, gapsPage(profile.harness.name)),
    ...settledFieldVerdicts(profile, refusedBullets(profile.harness.name)),
  ];
}

// The derived request is made only from an exact profile, since the CLI refuses it otherwise, and needs no fence;
// the live one and the check run the binary either way, inside the profile's fence. Every mode takes the member as
// given and drops on the way in what the store refuses, as `to` did above; the model is read from the member before
// the drop, so a store with no home for it still runs on the member's own.
async function requestModes(
  cli: Run,
  ref: string,
  profile: Profile,
  { file, dropped, reduced }: Carried,
  turn: readonly string[],
): Promise<Verdict[]> {
  const flags = requestArgs(ref, file.path, turn);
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
      live.failure ?? (resumes ? carriesTexts(live.request, sessionTexts(reduced)) : undefined),
    ),
  );

  const check = await requestCheck(cli, ref, file.path, turn, profile.fence);
  verdicts.push(checkVerdict(name, dropped, check, profile.derived_exact));

  return verdicts;
}

// A suite `to` dropped nothing of gets the one line saying so, since no member then exercises the drop on the way in.
async function requestRuns(
  cli: Run,
  ref: string,
  profile: Profile,
  members: readonly Carried[],
): Promise<Verdict[]> {
  const verdicts: Verdict[] = [];
  for (const member of members) {
    for (const turn of [["--turn", member.file.entry.turn.text], ["--compact"]]) {
      verdicts.push(...(await requestModes(cli, ref, profile, member, turn)));
    }
  }
  verdicts.push(...undroppedSuite(members.map((member) => member.dropped)));

  return verdicts;
}

// The placement rows, on one member's user turn: a workspace inside a repository, which every mode refuses before
// a profile is acquired or a fence picked; `request --check` with an OS home whose git configuration rewrites the
// repository names, exact under the profile's own exactness; and, for a harness whose request carries the origin's
// digest, `request --live` with that placement, the header pinned to the rewritten origin's digest. A fence binding
// into an image of its own has no git there (`node:24-slim` ships none), so the two fenced rows are one line saying
// so under it, never a measurement of a repository the live run cannot see.
async function placementRuns(
  cli: Run,
  ref: string,
  profile: Profile,
  member: Carried,
  work: string,
): Promise<Verdict[]> {
  const osHome = join(work, "os-home");
  const repository = join(work, "repository");
  const inside = join(repository, "packages", "inside");
  mkdirSync(inside, { recursive: true });
  writeFileSync(join(inside, "notes.txt"), "the note\n");
  rewrittenRepository(osHome, repository, { commit: true });
  const turn = ["--turn", member.file.entry.turn.text];
  const name = `${member.file.entry.name} ${turn[0]}`;
  const flags = requestArgs(ref, member.file.path, turn);
  const placed = `${name} with the OS home's insteadOf rewrite and the workspace a repository`;

  const refused = await cli("request", ...flags, "--workspace", inside);
  const named = `the workspace ${realpathSync(inside)} is inside the repository at ${realpathSync(repository)}`;
  const verdicts = [
    verdict(
      `request ${name} with a workspace inside a repository refuses by name`,
      refused.code === EXIT_USAGE && refused.stderr.includes(named)
        ? undefined
        : `exit ${refused.code}:\n${refused.stderr}`,
    ),
  ];
  if (BINDINGS[profile.fence] === "image") {
    verdicts.push(
      verdict(
        `request --check and --live ${placed}: not measured, the ${profile.fence} fence's image carries no git, so the live run sees no repository`,
      ),
    );

    return verdicts;
  }

  const fenced = [
    ...flags,
    "--os-home",
    osHome,
    "--workspace",
    repository,
    "--isolate",
    profile.fence,
  ];
  const check = await cli("request", ...fenced, "--check");
  verdicts.push(checkVerdict(placed, member.dropped, check, profile.derived_exact));
  const header = ORIGIN_HEADERS.get(profile.harness.name);
  if (header === undefined) return verdicts;

  const live = printedRequest(await cli("request", ...fenced, "--live"));
  const headers = live.request?.headers;
  const sent = isJsonObject(headers) ? headers[header.name] : undefined;
  verdicts.push(
    verdict(
      `request --live ${placed} carries ${header.name} as the rewritten origin's digest`,
      live.failure ??
        (sent === header.value
          ? undefined
          : `${header.name} is ${JSON.stringify(sent)}, not ${header.value}: the rewrite did not reach the fence`),
    ),
  );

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
  readonly cli: Run;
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
    refusal("from", back) ?? conversionDefects(given, dropped, await sessionOf(second), run.own),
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
    capture = await timed("cross", timings, async () =>
      runProbe(openingSuite(source.plugin, PROBE_MODEL), {
        plugin: source.plugin,
        binary: source.binary,
        model: PROBE_MODEL,
        fence: await pickFence(profile.fence, () => {}),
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

  const given = await sessionOf(first);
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
    PROBE_MODEL,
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
function sourceVerdict(run: CrossRun, source: Pin & Unfetched): Verdict {
  const judged = disposition(source, CI, run.subject.version);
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

// The long member written under the string, so the model is read from the trajectory as the build reads it, and
// `request --check` on its user turn, held to the paths `to` dropped of the member as given under the probe name
// (the same member through the same store) and judged by the profile's own exactness, which the verdict before it
// already requires.
async function listedCheck(
  cli: Run,
  ref: string,
  profile: Profile,
  member: Carried,
  work: string,
): Promise<Verdict> {
  const model = printModel(profile.model);
  mkdirSync(work, { recursive: true });
  const path = join(work, `${member.file.entry.name}.atif.jsonl`);
  await writeAtifFile(path, underModel(member.file.entry.trajectory, profile.model));
  const turn = ["--turn", member.file.entry.turn.text];
  const check = await requestCheck(cli, ref, path, turn, profile.fence);

  return checkVerdict(
    `${member.file.entry.name} --turn under ${model}`,
    member.dropped,
    check,
    profile.derived_exact,
  );
}

// The member the listed strings' checks run on, the long one, as the probe round trips carried it.
function checkedMember(carried: readonly Carried[]): Carried {
  const member = carried.find((entry) => entry.file.entry.name === LONG.name);
  if (member === undefined) throw new Error(`the suite has no member named ${LONG.name}`);

  return member;
}

/** What a listed string's run came to: its verdicts, and the profile where the build produced one. */
interface ListedRun {
  readonly verdicts: Verdict[];
  readonly profile: Profile | undefined;
}

// One model string the pin lists beyond the probe name: the fenced build, the profile's exact verdict, the one check,
// and the two GAPS.md checks on that profile, each labelled under the string since the probe name's share the words.
// A build that fails ends the string at its verdict.
async function listedModelRun(
  subject: Ready,
  model: string,
  cli: Run,
  cache: string,
  member: Carried,
  work: string,
): Promise<ListedRun> {
  const key = { harness: { name: subject.plugin.name, version: subject.binary.version }, model };
  const build = await built(key, cli, cache);
  const verdicts = [
    verdict(`prefetch ${printProfileKey(key)} builds the profile inside a fence`, build.failure),
  ];
  const profile = build.profile;
  if (profile === undefined) return { verdicts, profile };

  const under = (entry: Verdict): Verdict => ({
    ...entry,
    label: `under ${printModel(model)}: ${entry.label}`,
  });
  verdicts.push(listedProfileVerdict(profile));
  verdicts.push(await listedCheck(cli, printHarnessRef(key.harness), profile, member, work));
  verdicts.push(...gapsVerdicts(profile).map(under));

  return { verdicts, profile };
}

// What a run may leave on the host: an entry of the host's temp directory, the one every `verbatim` call here
// inherits (a sandbox root, or a scratch directory the real binary made under the caller's temp), and a runtime
// directory of the sandbox's prefix under the runtime parent, which other processes share, so only that prefix
// counts there; a runtime parent that is the temp directory itself, or none, is in the first list already. Under the
// container fence the sandbox's temp and runtime directories are bind mounts of the host's,
// so scratch under them sits on the host until the sandbox goes and scratch outside them stays in the container: a
// root or a runtime directory left behind is all that shows; a fence sharing the host's filesystem shows the binary's
// scratch too.
function hostEntries(): string[] {
  const temp = tmpdir();
  const runtime = runtimeParent();
  const entries = readdirSync(temp).map((entry) => join(temp, entry));
  if (runtime !== undefined && runtime !== temp) {
    entries.push(
      ...readdirSync(runtime)
        .filter((entry) => entry.startsWith(RUNTIME_PREFIX))
        .map((entry) => join(runtime, entry)),
    );
  }

  return entries.sort();
}

function hostAdded(before: readonly string[]): string | undefined {
  const added = difference(hostEntries(), before);

  return added.length === 0 ? undefined : `the host gained ${added.join(", ")}`;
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
    `VERBATIM_E2E_HARNESS names ${SUBJECT}, which tests/e2e/release/pins.json does not pin`,
  );
}

for (const subject of RUNS) {
  const title = printHarnessRef({ name: subject.plugin.name, version: subject.version });
  if ("cause" in subject) {
    unfetchedTest(title, title, disposition(subject, CI));
    continue;
  }

  test(
    `${title}: prefetch under a fence and a second build that agrees, the round trips, request in its three modes on each member, the cross member, its rows in GAPS.md, an exact build with one check under each listed model, the host left as it was`,
    async () => {
      const timings: Timing[] = [];
      const env = { PATH: pathWith(join(BINARIES, title)), XDG_CACHE_HOME: CACHE };
      const cli = timedCli(env, timings);
      const cross = timedCli(env, timings, "cross");
      const work = join(SCRATCH, "work", title);
      const verdicts: Verdict[] = [];
      const profiles: Profile[] = [];
      const host = hostEntries();
      try {
        const harness = { name: subject.plugin.name, version: subject.binary.version };
        const build = await built({ harness, model: PROBE_MODEL }, cli, CACHE);
        const ref = printHarnessRef(harness);
        verdicts.push(verdict(`prefetch ${ref} builds the profile inside a fence`, build.failure));
        const profile = build.profile;
        if (profile !== undefined) {
          profiles.push(profile);
          verdicts.push(profileCheckVerdict(ref, await rebuilt(subject, profile, timings)));
          const files = await suiteFiles(join(work, "atif"));
          const own = ownFieldsOf(subject.plugin.name);
          const probe = await probeRoundTrips(cli, ref, own, files, join(work, "probe"));
          verdicts.push(...probe.verdicts);
          verdicts.push(
            await sessionRoundTrip(subject, profile, cli, ref, own, join(work, "session")),
          );
          verdicts.push(...(await requestRuns(cli, ref, profile, probe.carried)));
          verdicts.push(
            ...(await placementRuns(
              cli,
              ref,
              profile,
              checkedMember(probe.carried),
              join(work, "placement"),
            )),
          );
          verdicts.push(
            ...(await crossSessions(
              { subject, profile, cli: cross, ref, own, timings },
              SUBJECTS.filter((other) => other !== subject),
              join(work, "cross"),
            )),
          );
          verdicts.push(...gapsVerdicts(profile));
          if (subject.models.length > 0) {
            const member = checkedMember(probe.carried);
            for (const model of subject.models) {
              const listed = await listedModelRun(
                subject,
                model,
                cli,
                CACHE,
                member,
                join(work, "models", modelFileName(model)),
              );
              verdicts.push(...listed.verdicts);
              if (listed.profile !== undefined) profiles.push(listed.profile);
            }
          }
        }
        verdicts.push(
          verdict(
            "the host's temp and runtime directories hold no entry the build and the turns added",
            hostAdded(host),
          ),
        );
      } finally {
        publishSummary(renderSummary(title, profiles, verdicts, timings));
      }

      expect(failed(verdicts).map((entry) => entry.label)).toEqual([]);
      publishOutput(subject.plugin.name, subject.binary.version);
    },
    HARNESS_TIMEOUT_MS,
  );
}
