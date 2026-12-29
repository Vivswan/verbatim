// The end-to-end tier: each harness tests/e2e/pins.json names, at the version it pins, against its real binary.
// prefetch builds the profile inside a fence; `to --drop-unsupported` then `from` round-trips each probe suite
// trajectory less the fields the store named (the suite is one set for every harness, so a store meets fields it
// has no home for; tests/harnesses/suite-fields.test.ts pins which, per harness, each named in GAPS.md), and `to`
// then `from` a session the harness itself wrote; `request --check` compares the derived request with the live one
// over the suite as the store carries it; and every gap kind the profile reports must have a row under that harness
// in GAPS.md. What ran and what differed goes to the job summary. A harness whose binary cannot be fetched is
// skipped, the reason in the test's name.
//
// Three variables shape a run, each read once below; what a run makes otherwise lives under the launcher's scratch
// HOME, which scripts/run_tests.ts removes however the run ends (tests/shared/preload.ts refuses any other HOME):
//   VERBATIM_E2E_ISOLATE    the fence the build runs under; auto when absent, container on a hosted runner
//   VERBATIM_E2E_BINARIES   where a fetched binary lives, one folder per <name>@<pin>
//   VERBATIM_E2E_CACHE      the XDG_CACHE_HOME the profiles are built into
import { expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { modelOf } from "../../src/atif/model.ts";
import { readAtifFile } from "../../src/atif/read.ts";
import type { AtifTrajectory } from "../../src/atif/records.ts";
import { writeAtifV2 } from "../../src/atif/write.ts";
import { fenceChoice } from "../../src/cli/util.ts";
import {
  type Binary,
  type Harness,
  printHarnessRef,
  withoutFields,
} from "../../src/harnesses/records.ts";
import { fetchForFence } from "../../src/profile/build.ts";
import { renderDiff } from "../../src/profile/diff.ts";
import type { SuiteTrajectory } from "../../src/profile/probe/suite/records.ts";
import { SUITE_TRAJECTORIES } from "../../src/profile/probe/suite/trajectories.ts";
import { cacheRoot, type Profile } from "../../src/profile/records.ts";
import { readProfile } from "../../src/profile/store.ts";
import type { ScriptedTurn } from "../../src/recorder/records.ts";
import { openSandbox } from "../../src/sandbox/run.ts";
import { firstLine } from "../../src/sandbox/util.ts";
import { type Outcome, verbatimWith } from "../cli/run.ts";
import { atifFieldsBullets } from "../harnesses/gaps.ts";
import { droppedPaths } from "../shared/dropped.ts";
import { readBackDefects } from "./shared/atif.ts";
import { pathWith, resolveBinary } from "./shared/binary.ts";
import { gapKindVerdicts } from "./shared/gaps.ts";
import { pinsOf } from "./shared/pins.ts";
import {
  failed,
  publishOutput,
  publishSummary,
  renderSummary,
  type Verdict,
  verdict,
} from "./shared/report.ts";

const REPO_ROOT = resolve(import.meta.dir, "..", "..");
const PINS_FILE = join(import.meta.dir, "pins.json");
const GAPS = readFileSync(join(REPO_ROOT, "GAPS.md"), "utf8");
const ISOLATE = fenceChoice(process.env.VERBATIM_E2E_ISOLATE);
const HOME = process.env.HOME ?? "";
const SCRATCH = join(HOME, "e2e");
const HARNESS_TIMEOUT_MS = 30 * 60 * 1000;
const MODEL = "probe-model";
const SESSION_TURN = { type: "user", text: "Say hello." } as const;
const GIVEN_AND_BACK = { labels: { before: "given", after: "read back" } } as const;
const OWN_BULLET = "the store's own on read back:";
const FILLED_BULLET = "the store's own where the document names none:";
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
interface Skipped {
  readonly plugin: Harness;
  readonly pin: string;
  readonly reason: string;
}

type Subject = Ready | Skipped;

/** `verbatim <args>` in the harness's environment: its binary folder first on PATH, the private cache. */
type Cli = (...args: string[]) => Promise<Outcome>;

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

function refused(command: readonly string[], outcome: Outcome): string {
  return `verbatim ${command[0]} exited ${outcome.code}:\n${outcome.stderr}`;
}

/** Runs the commands in order; the first refusal, or nothing when every one exited 0. */
async function firstRefusal(
  cli: Cli,
  commands: readonly (readonly string[])[],
): Promise<string | undefined> {
  for (const command of commands) {
    const outcome = await cli(...command);
    if (outcome.code !== 0) return refused(command, outcome);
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
  if (outcome.code !== 0) return { failure: refused(["prefetch"], outcome) };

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
    if (to.code !== 0) {
      verdicts.push(verdict(`from(to(${entry.name})) reads back equal`, refused(["to"], to)));
      carried.push({ entry, path });
      continue;
    }

    const dropped = droppedPaths(to.stderr);
    const given = withoutFields(readAtifFile(path).document, dropped);
    const less = dropped.length === 0 ? "" : `, less the ${dropped.length} fields the store named`;
    const label = `from(to(${entry.name})) reads back equal${less}`;
    const from = await cli("from", ref, "--home", home, "--out", back);
    const differs =
      from.code === 0
        ? readBackDiffers(given, readAtifFile(back).document, GIVEN_AND_BACK, own)
        : refused(["from"], from);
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
function checkVerdict(label: string, check: Outcome, exact: boolean): Verdict {
  if (check.code === 0) return verdict(label);
  if (check.code !== 1 || check.stdout === "") return verdict(label, refused(["request"], check));
  if (exact)
    return verdict(label, `the profile is exact, yet derived and live differ:\n${check.stdout}`);

  return {
    label: `${label}: a remainder, the profile being inexact`,
    ok: true,
    detail: check.stdout,
  };
}

async function requestChecks(
  cli: Cli,
  ref: string,
  profile: Profile,
  files: readonly SuiteFile[],
): Promise<Verdict[]> {
  const verdicts: Verdict[] = [];
  for (const { entry, path } of files) {
    // A member whose model went with its drops (a store with no home for the agent's model) runs on the suite's.
    const model = modelOf(readAtifFile(path).document) === undefined ? ["--model", MODEL] : [];
    for (const turn of [["--turn", entry.turn.text], ["--compact"]]) {
      const check = await cli(
        "request",
        ref,
        "--atif",
        path,
        ...turn,
        ...model,
        "--check",
        "--isolate",
        profile.fence,
      );
      verdicts.push(
        checkVerdict(`request --check ${entry.name} ${turn[0]}`, check, profile.derived_exact),
      );
    }
  }

  return verdicts;
}

const PINS = pinsOf(readFileSync(PINS_FILE, "utf8"));
const BINARIES = givenDir("VERBATIM_E2E_BINARIES") ?? join(SCRATCH, "binaries");
const CACHE = givenDir("VERBATIM_E2E_CACHE") ?? join(HOME, ".cache");
const SUBJECTS = await subjectsOf(PINS, BINARIES);

for (const subject of SUBJECTS) {
  const title = `${subject.plugin.name}@${subject.pin}`;
  if ("reason" in subject) {
    const skipped = `${title}: skipped, the binary could not be fetched: ${subject.reason}`;
    process.stderr.write(`${skipped}\n`);
    publishSummary(
      `## ${title}\n\n- skipped: the binary could not be fetched: ${subject.reason}\n`,
    );
    test.skip(skipped, () => {});
    continue;
  }

  test(
    `${title}: prefetch under a fence, the round trips, request --check, and its rows in GAPS.md`,
    async () => {
      const cli: Cli = (...args) =>
        verbatimWith({ PATH: pathWith(join(BINARIES, title)), XDG_CACHE_HOME: CACHE }, ...args);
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
          verdicts.push(...(await requestChecks(cli, ref, profile, probe.carried)));
          verdicts.push(...gapKindVerdicts(profile, GAPS));
        }
      } finally {
        publishSummary(renderSummary(title, profile, verdicts));
      }

      expect(failed(verdicts).map((entry) => entry.label)).toEqual([]);
      publishOutput(subject.plugin.name, subject.binary.version);
    },
    HARNESS_TIMEOUT_MS,
  );
}
