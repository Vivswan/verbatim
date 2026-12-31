// The build's settings stage: every candidate the published surface names and the pinned binary carries is laid in
// the user settings file and run, in batches first so the quiet ones cost a run per batch and not one each, one
// round per sampled value, and a batch that moved the request, drew the binary's report, or made it exit is split
// until the moving keys stand alone; those are then run at every sampled value, twice each, and classified where
// the two runs agree (a value the two runs disagree on is stored unstable at the leaves that differed, which the
// reader refuses by name; the batches run once). Once a scope knows
// one effect it rides in that scope's later batches as the canary: a file the binary dropped whole would read quiet
// without it, and reads as a failed batch with it. The project and local files are measured the same way against
// their own controls: a key reads the same there or the scope is left out of its entry, so a key in a file the
// reading did not hold in refuses by name.

import { chunk, isEqual } from "es-toolkit";
import pointer from "json-pointer";
import type { SettingsRejection } from "../../../harnesses/contract/harness/harness.ts";
import { messageOf } from "../../../shared/error.ts";
import { isJsonObject, type JsonObject, type JsonValue } from "../../../shared/json.ts";
import { applyOps } from "../read/apply.ts";
import {
  type EntryReading,
  OPEN_TOKEN,
  type Pointer,
  pointerOf,
  SCOPES,
  type Scope,
  type SettingEntry,
  type ValueCase,
  type WireOp,
} from "../read/records.ts";
import { caseOf, readingOf, stableLeaves } from "./classify.ts";
import type { Candidate } from "./schema.ts";

// The key name a probe lays an open map's unnamed entry under: one no harness documents.
const OPEN_KEY = "__VERBATIM_UNKNOWN__";

// The two places a run's difference has no wire path: the run's exit, and the binary's report on stderr.
const EXIT_LEAF = "exit";
const REPORT_LEAF = "stderr";

/** What one run under a laid settings object left: the request the harness sent (the wire's head and body) and what it wrote to stderr; or its exit before any request, with what it wrote, the binary's own words. */
export type ProbeReading =
  | { readonly kind: "request"; readonly request: JsonObject; readonly stderr: string }
  | { readonly kind: "exited"; readonly report: string };

/** One run of the harness with `settings` as the scope's settings file. */
export type SettingsProbe = (settings: JsonObject) => Promise<ProbeReading>;

/** One scope's instrument: the control request (the same turn with the scope's file holding nothing) and the probe laying a settings object in that scope's file. */
export interface ScopeProbe {
  readonly control: JsonObject;
  readonly probe: SettingsProbe;
}

/** What the stage runs on. */
export interface StageInput {
  /** Each scope's control and probe. */
  readonly scopes: Readonly<Record<Scope, ScopeProbe>>;

  /** The wire leaves the two control runs disagreed on, which no reading counts. */
  readonly unstable: readonly string[];

  readonly candidates: readonly Candidate[];

  /** The key and variable names the pinned binary's bytes carry; a candidate named otherwise is never run. */
  readonly carried: ReadonlySet<string>;

  /** The plug-in's reading of a run's stderr. */
  reports(stderr: string): readonly SettingsRejection[];

  /** How many candidates one batch lays together. */
  readonly batch: number;
}

/** A candidate at one of its sampled values. */
interface Laid {
  readonly candidate: Candidate;
  readonly value: JsonValue;
}

/** The first effect found, laid in every later batch beside the candidates. */
interface Canary extends Laid {
  readonly ops: readonly [WireOp, ...WireOp[]];
}

/** What one scope's runs read of the live candidates: the reading of each candidate that moved, and the candidates that stayed quiet with the values probed. */
interface ScopeReadings {
  readonly measured: ReadonlyMap<Candidate, EntryReading>;
  readonly quiet: ReadonlyMap<Candidate, readonly JsonValue[]>;
}

// The pointer a candidate's value is laid at: its own, the open token replaced by the sentinel key.
function laidPointer(candidate: Candidate): Pointer {
  const tokens = pointer.parse(candidate.pointer);

  return pointerOf(
    pointer.compile(tokens.map((token) => (token === OPEN_TOKEN ? OPEN_KEY : token))),
  );
}

/** The name the binary's bytes are searched for: the pointer's last token decoded; an open map's unnamed key, and an empty token, have none. */
export function candidateName(candidate: Candidate): string | undefined {
  const name = pointer.parse(candidate.pointer).at(-1);

  return name === OPEN_TOKEN || name === "" ? undefined : name;
}

// The settings object with each candidate's value at its pointer, an element wrapped in its list.
function laid(entries: readonly Laid[]): JsonObject {
  const settings: JsonObject = {};
  for (const { candidate, value } of entries) {
    // A copy of the value: a later write under the same pointer (a child candidate in the batch) would otherwise
    // edit the candidate's own sample.
    const laid = structuredClone(value);
    pointer.set(settings, laidPointer(candidate), candidate.unit === "element" ? [laid] : laid);
  }

  return settings;
}

// The sampled values of a candidate; none for one that could not be sampled.
function valuesOf(candidate: Candidate): readonly JsonValue[] {
  return candidate.sampling.kind === "sampled" ? candidate.sampling.values : [];
}

// One scope's runs: which candidates still read quiet and which moved something, and the scope's own canary once
// found (another scope's first effect may not hold here, and would fail every batch).
class ScopeStage {
  readonly input: StageInput;
  readonly scope: ScopeProbe;
  readonly quiet: Set<Candidate>;
  readonly active: Candidate[] = [];
  readonly measured = new Map<Candidate, EntryReading>();
  /** The rounds of group testing: one per sampled value of the candidate with the most. */
  readonly rounds: number;
  canary: Canary | undefined;

  constructor(input: StageInput, scope: ScopeProbe, live: readonly Candidate[]) {
    this.input = input;
    this.scope = scope;
    this.quiet = new Set(live);
    this.rounds = Math.max(0, ...live.map((candidate) => valuesOf(candidate).length));
  }

  // One run under the laid entries; a failure of the run itself (not the binary's exit, which is a reading) names
  // the keys laid, which the probe alone cannot.
  async run(entries: readonly Laid[]): Promise<ProbeReading> {
    try {
      return await this.scope.probe(laid(entries));
    } catch (error) {
      const keys = entries.map((entry) => entry.candidate.pointer).join(", ");

      throw new Error(`${messageOf(error)}, with ${keys} laid`, { cause: error });
    }
  }

  // Whether one run read as the control (plus the canary's effect) with nothing reported and no exit. The canary
  // stays out of a batch that lays its own candidate, whose value would otherwise be overwritten and read as the
  // canary's.
  async passes(entries: readonly Laid[]): Promise<boolean> {
    const { unstable, reports } = this.input;
    const canary = entries.some(
      (entry) => entry.candidate.pointer === this.canary?.candidate.pointer,
    )
      ? undefined
      : this.canary;
    const reading = await this.run(canary === undefined ? entries : [...entries, canary]);
    if (reading.kind === "exited" || reports(reading.stderr).length > 0) return false;

    const { control } = this.scope;
    const expected = canary === undefined ? control : applyOps(control, canary.ops, canary.value);

    return stableLeaves(expected, reading.request, unstable).length === 0;
  }

  // One batch at one round: quiet where the run passes; else split in two and read each half, down to one
  // candidate, which is then active.
  async bisect(batch: readonly Candidate[], round: number): Promise<void> {
    const entries = batch.map((candidate) => ({
      candidate,
      value: valuesOf(candidate)[round] as JsonValue,
    }));
    if (await this.passes(entries)) return;

    const [only] = batch;
    if (only !== undefined && batch.length === 1) {
      this.quiet.delete(only);
      this.active.push(only);
      return;
    }

    const half = Math.ceil(batch.length / 2);
    await this.bisect(batch.slice(0, half), round);
    await this.bisect(batch.slice(half), round);
  }

  // Every still-quiet candidate with a value at `round`, in batches.
  async round(round: number): Promise<void> {
    const due = [...this.quiet].filter((candidate) => valuesOf(candidate)[round] !== undefined);
    for (const batch of chunk(due, this.input.batch)) await this.bisect(batch, round);
  }

  // The case two runs of one value make: both exited, its rejected case in the first's words; one exited, unstable
  // at the exit; both answered, unstable at the leaves the two requests disagree on beyond the build's unstable
  // set, or at the report where one run drew the binary's and the other did not; else the first run's case.
  caseOfTwo(value: JsonValue, first: ProbeReading, second: ProbeReading): ValueCase {
    const { unstable, reports } = this.input;
    if (first.kind === "exited" && second.kind === "exited") {
      return { value, kind: "rejected", report: first.report };
    }
    if (first.kind === "exited" || second.kind === "exited") {
      return { value, kind: "unstable", leaves: [EXIT_LEAF] };
    }

    const [head, ...rest] = stableLeaves(first.request, second.request, unstable);
    if (head !== undefined) return { value, kind: "unstable", leaves: [head, ...rest] };
    const [report] = reports(first.stderr);
    if (!isEqual(report, reports(second.stderr)[0])) {
      return { value, kind: "unstable", leaves: [REPORT_LEAF] };
    }

    return caseOf(value, this.scope.control, first.request, unstable, report);
  }

  // One active candidate at every sampled value, each value run alone twice (the probe's own rule: what two runs
  // of one state disagree on is the binary's own variation, no setting's effect) and classified from the runs
  // together; the first effect becomes the canary.
  async measure(candidate: Candidate): Promise<void> {
    const cases: ValueCase[] = [];
    for (const value of valuesOf(candidate)) {
      const first = await this.run([{ candidate, value }]);
      const second = await this.run([{ candidate, value }]);
      cases.push(this.caseOfTwo(value, first, second));
    }
    const [first, ...rest] = cases;
    if (first === undefined) return;

    // An element candidate's cases are one element each, so the items schema says whether the domain is finite.
    const items = candidate.schema.items;
    const unit = candidate.unit === "element" && isJsonObject(items) ? items : candidate.schema;
    this.measured.set(candidate, readingOf([first, ...rest], unit));
    const effect = cases.find((one) => one.kind === "effect");
    if (this.canary === undefined && effect !== undefined && effect.kind === "effect") {
      this.canary = { candidate, value: effect.value, ops: effect.ops };
    }
  }

  // The actives found so far that have no reading yet, each measured.
  async measureActives(): Promise<void> {
    for (const candidate of this.active) {
      if (!this.measured.has(candidate)) await this.measure(candidate);
    }
  }

  // The scope's readings: the rounds of batches with the actives measured after each, then what stayed quiet at
  // every one of its values.
  async readings(): Promise<ScopeReadings> {
    for (let round = 0; round < this.rounds; round += 1) {
      await this.round(round);
      await this.measureActives();
    }
    const quiet = new Map<Candidate, readonly JsonValue[]>();
    for (const candidate of this.quiet) quiet.set(candidate, valuesOf(candidate));

    return { measured: this.measured, quiet };
  }
}

// A candidate's reading in one scope: quiet over the values probed, or the measured reading; none where the scope
// never ran it.
function readingIn(candidate: Candidate, readings: ScopeReadings): EntryReading | undefined {
  const quiet = readings.quiet.get(candidate);
  if (quiet === undefined) return readings.measured.get(candidate);

  const [head, ...rest] = quiet;

  return head === undefined ? undefined : { kind: "quiet", probed: [head, ...rest] };
}

// A case as two scopes' readings are compared: the binary's report names the scope's own file, so a rejected or
// skipped case counts by its kind and value alone.
function comparable(one: ValueCase): ValueCase {
  return one.kind === "rejected" || one.kind === "skipped" ? { ...one, report: "" } : one;
}

// Whether two scopes read one candidate the same, the binary's report text aside.
function sameReading(a: EntryReading | undefined, b: EntryReading): boolean {
  if (a === undefined || a.kind !== b.kind) return false;
  if (a.kind === "by_value" && b.kind === "by_value") {
    return isEqual(a.cases.map(comparable), b.cases.map(comparable));
  }
  if (a.kind === "parametric" && b.kind === "parametric") {
    return (
      isEqual(a.ops, b.ops) &&
      isEqual(a.verified, b.verified) &&
      isEqual(a.except.map(comparable), b.except.map(comparable))
    );
  }

  return isEqual(a, b);
}

// One candidate's entry: its reading in the first scope, held in every scope that read the same.
function entryOf(
  candidate: Candidate,
  readings: Readonly<Record<Scope, ScopeReadings>>,
): SettingEntry | undefined {
  const reading = readingIn(candidate, readings[SCOPES[0]]);
  if (reading === undefined) return undefined;

  const held = SCOPES.filter((scope) =>
    sameReading(readingIn(candidate, readings[scope]), reading),
  );
  const [headScope, ...restScopes] = held;
  if (headScope === undefined) return undefined;

  return {
    kind: "measured",
    unit: candidate.unit,
    schema: candidate.schema,
    scopes: [headScope, ...restScopes],
    reading,
  };
}

/**
 * Every candidate's entry: unsampled and absent ones as such without a run; the rest run in the user scope in
 * batches at their first value, the movers found by bisection and measured alone (the first effect the scope's
 * later batches' canary), then the still-quiet ones batched again at each further value; then the same in each
 * other scope, and each entry lists the scopes its reading held in.
 */
export async function measureSettings(input: StageInput): Promise<Record<string, SettingEntry>> {
  const entries: [string, SettingEntry][] = [];
  const live: Candidate[] = [];
  for (const candidate of input.candidates) {
    if (candidate.sampling.kind === "unsampled") {
      entries.push([
        candidate.pointer,
        { kind: "unsampled", why: candidate.sampling.why, schema: candidate.schema },
      ]);
      continue;
    }

    const name = candidateName(candidate);
    if (name !== undefined && !input.carried.has(name)) {
      entries.push([candidate.pointer, { kind: "absent" }]);
      continue;
    }
    live.push(candidate);
  }

  const readings = new Map<Scope, ScopeReadings>();
  for (const scope of SCOPES) {
    readings.set(scope, await new ScopeStage(input, input.scopes[scope], live).readings());
  }
  const byScope = Object.fromEntries(readings) as Record<Scope, ScopeReadings>;

  for (const candidate of live) {
    const entry = entryOf(candidate, byScope);
    if (entry !== undefined) entries.push([candidate.pointer, entry]);
  }

  return Object.fromEntries(entries);
}
