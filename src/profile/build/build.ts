// Builds the profile of one harness version: the plug-in's probe suites run twice through the sandbox; the prompt,
// tools, wrapping, and side calls are read off the first run, the exemplars off its session files through the
// plug-in, and the unstable spans off the two runs' disagreement; derived_exact is decided by deriving every
// captured turn, and every trajectory of the writer's suite written through the plug-in, and comparing with the
// live capture after the slot rules fill the marks; a message text the two runs disagreed on (a wall clock stamped
// into the turn) is unstable where it sits, as a prompt span is, each span widened to the token the plug-in's
// grammar owns. A suite member the writer refuses by path is written less those paths, which settle in the profile
// once per member, so derived_exact is judged on what was written.
import { createHash } from "node:crypto";
import { join } from "node:path";
import { modelOf, rootTrajectory } from "../../atif/document/model.ts";
import type { AtifTrajectory } from "../../atif/document/records.ts";
import {
  type Binary,
  type DroppedWrite,
  documentKeys,
  type Placement,
  type Harness as Plugin,
  type SessionDocument,
  type Turn,
  writeLessRefused,
} from "../../harnesses/contract/records.ts";
import type { Answered } from "../../recorder/records.ts";
import { DIALECTS } from "../../request/dialects.ts";
import { type Request, systemText } from "../../request/records.ts";
import { pullImage } from "../../sandbox/fence/backends/container.ts";
import type { FenceChoice } from "../../sandbox/fence/select/records.ts";
import { openSandbox } from "../../sandbox/process/run.ts";
import { messageOf } from "../../shared/error.ts";
import { isJsonObject, type JsonObject } from "../../shared/json.ts";
import { alignRequest, compareRequests, type UnstablePart } from "../measure/compare.ts";
import {
  fillProfile,
  fillPrompt,
  findSlots,
  localDate,
  markBody,
  markMeasured,
  profileSlots,
  rendererOf,
  SLOT_RULES,
  type SlotInputs,
  type SlotRenderer,
  type SlotValues,
  slotMatches,
  slotsMarkedIn,
  slotValues,
} from "../measure/slots.ts";
import { mergedSpans, type SpanPair, variations } from "../measure/unstable.ts";
import { wrappingOf } from "../measure/wrapping.ts";
import type { CapturedTurn, ProbeCapture } from "../probe/runner/run.ts";
import { runProbe, runTurn, SUMMARY_TURN, sessionSnapshot } from "../probe/runner/run.ts";
import type { SuiteTrajectory } from "../probe/suite/records.ts";
import { SUITE_TRAJECTORIES } from "../probe/suite/trajectories.ts";
import {
  type Exemplars,
  type Gap,
  type Gaps,
  type NamedSpan,
  type Profile,
  type ProfileFields,
  type Prompt,
  profileOf,
  type SideCall,
  type Span,
} from "../store/records.ts";

// The model id every probe asks for.
const PROBE_MODEL = "probe-model";

// The placement a suite's files are read at for the digest: any fixed one, so a changed file changes the digest.
const DIGEST_PLACEMENT: Placement = { home: "/home", osHome: "/os-home", workspace: "/workspace" };

// The fences whose image this process has pulled.
const FENCES_PREPARED = new Set<FenceChoice>();

// The two runs a build takes, whose disagreement is the unstable spans.
const RUNS = [1, 2] as const;

// How much of a span's text a gap's note quotes.
const EXCERPT_CHARS = 40;

// The delimiter around a slot's name where a message's slot values are masked; no text spells it.
const MASK = "\u0000";

// The gap kinds the build names itself, beside the wire keys the comparison names.
const COMPACTION_KIND = "compaction";
const SESSION_KIND = "session";
const WRITER_KIND = "writer";
const DERIVE_KIND = "derive";
const ATIF_FIELDS_KIND = "atif-fields";

// The grammar's word for the trajectory records, the first key of every record path `documentKeys` spells.
const TRAJECTORIES_KEY = "trajectories";

/** What a build runs with. */
export interface BuildInput {
  readonly plugin: Plugin;
  readonly binary: Binary;
  readonly fence: FenceChoice;
  readonly notice: (line: string) => void;
  readonly env: Readonly<Record<string, string | undefined>>;

  /** Where the probe's requests and session files are copied; absent keeps nothing. */
  readonly evidence?: string;
}

interface Run {
  readonly captures: readonly ProbeCapture[];
  readonly base: ProbeCapture;
}

/** A message text part the two runs disagreed on: the spans the comparison honors, and what the plug-in named. */
export interface VariedPart extends UnstablePart {
  readonly named: readonly NamedSpan[];
}

/** One run's live request with the slot values of the placement it ran in. */
export interface RunRequest {
  readonly request: Request;
  readonly values: SlotValues;
}

/** A text with its slot values masked, and the live span a span of the masked text stands for. */
interface MaskedText {
  readonly text: string;
  liveSpan(span: Span): Span;
}

interface MaskedPiece {
  readonly maskedStart: number;
  readonly maskedEnd: number;
  readonly liveStart: number;
  readonly liveEnd: number;
}

/** A captured turn of the first run, labelled, with the message parts the second run showed vary. */
interface PairedTurn {
  readonly capture: ProbeCapture;
  readonly turn: CapturedTurn;
  readonly label: string;
  readonly parts: readonly VariedPart[];
}

/** What one suite member leaves in the profile: its open gaps, and the paths dropped from it, settled. */
interface MemberGaps {
  readonly open: readonly Gap[];
  readonly settled: readonly Gap[];
}

function excerpt(text: string): string {
  return text.length <= EXCERPT_CHARS ? text : `${text.slice(0, EXCERPT_CHARS)}...`;
}

// A span with no width is a place the second run put text the first had not.
function spanNote(text: string, span: Span, where: string): string {
  if (span.start === span.end) return `an insertion at ${where}[${span.start}]`;

  return `${where}[${span.start}:${span.end}] ${JSON.stringify(excerpt(text.slice(span.start, span.end)))}`;
}

/**
 * What the plug-in makes of the places two runs' texts disagree: each widened to the token of the first text its
 * grammar owns and named by kind, the same token once, in text order.
 */
export function namedSpans(
  plugin: Pick<Plugin, "unstableSpan">,
  first: string,
  second: string,
  pairs: readonly SpanPair[],
): NamedSpan[] {
  const seen = new Map<string, NamedSpan>();
  for (const pair of pairs) {
    const named = plugin.unstableSpan({
      first: { text: first, span: pair.first },
      second: { text: second, span: pair.second },
    });
    seen.set(`${named.start}:${named.end}:${named.kind}`, named);
  }

  return [...seen.values()].sort((a, b) => a.start - b.start || a.end - b.end);
}

// One gap per named span, placed by `where`.
function spanGaps(text: string, named: readonly NamedSpan[], where: string): Gap[] {
  return named.map((span) => ({ kind: span.kind, note: spanNote(text, span, where) }));
}

// Each slot value becomes a stand-in of its name alone, the same in both runs whatever the value, so the diff never
// reads a placement as variation; a brace word the text itself spells stays as it is, since nothing is filled back.
// A span edge inside a stand-in (two runs printing different slots at one place) opens to the whole value.
function masked(text: string, values: SlotValues, render: SlotRenderer): MaskedText {
  const pieces: MaskedPiece[] = [];
  let out = "";
  let from = 0;
  for (const match of slotMatches(text, values, render)) {
    out += text.slice(from, match.start);
    const standIn = `${MASK}${match.name}${MASK}`;
    pieces.push({
      maskedStart: out.length,
      maskedEnd: out.length + standIn.length,
      liveStart: match.start,
      liveEnd: match.end,
    });
    out += standIn;
    from = match.end;
  }
  out += text.slice(from);

  const toLive = (offset: number, edge: "start" | "end"): number => {
    let shift = 0;
    for (const piece of pieces) {
      if (offset <= piece.maskedStart) break;
      if (offset < piece.maskedEnd) return edge === "start" ? piece.liveStart : piece.liveEnd;
      shift = piece.liveEnd - piece.maskedEnd;
    }

    return offset + shift;
  };

  return {
    text: out,
    liveSpan: (span) => ({ start: toLive(span.start, "start"), end: toLive(span.end, "end") }),
  };
}

// Where the two runs' texts disagree once each run's slot values are masked, as spans of both live texts: the two
// sandboxes sit under different roots, and a path a message carries is a slot, not variation.
function textVariation(
  mine: string,
  theirs: string,
  first: SlotValues,
  second: SlotValues,
  render: SlotRenderer,
): SpanPair[] {
  const ours = masked(mine, first, render);
  const other = masked(theirs, second, render);
  if (ours.text === other.text) return [];

  return variations(ours.text, other.text).map((pair) => ({
    first: ours.liveSpan(pair.first),
    second: other.liveSpan(pair.second),
  }));
}

/**
 * The message text parts of `first` that `second`, the same turn of the other run, did not reproduce once each
 * run's slot values are marked, each with the spans of the first's live text the plug-in owns around what varied;
 * a part that is not text on both sides is left alone.
 */
export function variedParts(
  plugin: Pick<Plugin, "unstableSpan" | "slotSite">,
  first: RunRequest,
  second: RunRequest,
): VariedPart[] {
  const render = rendererOf(plugin);
  const varied: VariedPart[] = [];
  for (const [message, entry] of (first.request.messages ?? []).entries()) {
    for (const [part, piece] of entry.parts.entries()) {
      const other = second.request.messages?.[message]?.parts[part];
      if (piece.type !== "text" || other?.type !== "text" || piece.text === other.text) continue;

      const pairs = textVariation(piece.text, other.text, first.values, second.values, render);
      if (pairs.length === 0) continue;

      const named = namedSpans(plugin, piece.text, other.text, pairs);
      varied.push({ message, part, unstable: mergedSpans(named), named });
    }
  }

  return varied;
}

// One gap per named span of a turn's message texts, placed by message and part.
function messageGaps(request: Request, parts: readonly VariedPart[], label: string): Gap[] {
  return parts.flatMap((entry) => {
    const piece = request.messages?.[entry.message]?.parts[entry.part];
    const text = piece?.type === "text" ? piece.text : "";

    return spanGaps(text, entry.named, `${label}: messages[${entry.message}].parts[${entry.part}]`);
  });
}

function inputsOf(placement: Placement, model: string, env: BuildInput["env"]): SlotInputs {
  return { workspace: placement.workspace, home: placement.home, model, date: localDate(), env };
}

// A plug-in that declares one dialect while the harness speaks another is refused at the first capture that shows it.
function checkDialect(plugin: Plugin, capture: ProbeCapture): void {
  for (const turn of capture.turns) {
    const dialect = turn.first?.dialect;
    if (dialect !== undefined && dialect !== plugin.dialect) {
      throw new Error(
        `the recorder saw ${dialect} calls from ${plugin.name}, whose plug-in declares ${plugin.dialect}`,
      );
    }
  }
}

// The base suite is the plug-in's first: its prompt is the bare one, and what a later suite's placement files add
// is the plug-in's derive to recompute. The sandboxes stay open on the stack until the derive has run against them.
async function captureRun(
  input: BuildInput,
  run: number,
  sandboxes: AsyncDisposableStack,
): Promise<Run> {
  const captures: ProbeCapture[] = [];
  for (const suite of input.plugin.probe) {
    const capture = await runProbe(suite, {
      plugin: input.plugin,
      binary: input.binary,
      model: PROBE_MODEL,
      fence: input.fence,
      notice: input.notice,
      sandboxes,
      ...(input.evidence === undefined ? {} : { evidence: join(input.evidence, `run-${run}`) }),
    });
    checkDialect(input.plugin, capture);
    captures.push(capture);
  }

  const base = captures[0];
  if (base === undefined) throw new Error(`${input.plugin.name} declares no probe suite`);

  return { captures, base };
}

function firstRequest(capture: ProbeCapture): Request {
  const request = capture.turns[0]?.first?.request;
  if (request === undefined) throw new Error(`${capture.suite}: the first turn drew no model call`);

  return request;
}

// The second run's prompt, marked alone, is what the first run's is diffed against for the unstable spans.
function secondPromptText(second: Run, input: BuildInput, render: SlotRenderer): string {
  const values = slotValues(inputsOf(second.base, PROBE_MODEL, input.env));

  return findSlots(systemText(firstRequest(second.base)), values, render).text;
}

/** The first compaction a run drew a call for, with the capture it ran in: a plug-in's base suite need not compact. */
interface CapturedCompaction {
  readonly capture: ProbeCapture;
  readonly call: Answered;
}

function firstCompaction(captures: readonly ProbeCapture[]): CapturedCompaction | undefined {
  for (const capture of captures) {
    const call = capture.turns.find(
      (turn) => turn.turn.type === "compact" && turn.first !== undefined,
    )?.first;
    if (call !== undefined) return { capture, call };
  }

  return undefined;
}

function parsedBody(call: Answered): JsonObject {
  return JSON.parse(call.body) as JsonObject;
}

// The live turn body the plug-ins clone from: the base suite's last user turn, as sent; the slot values are marked
// with the other measured fields.
function liveTurn(base: ProbeCapture): JsonObject {
  const lastUser = base.turns.findLast(
    (turn) => turn.turn.type === "user" && turn.first !== undefined,
  );
  if (lastUser?.first === undefined)
    throw new Error(`${base.suite}: no user turn drew a model call`);

  return parsedBody(lastUser.first);
}

// The live compaction body, marked with the slot values of the placement its own suite ran in: another sandbox
// than the base suite's, whose values would leave its paths unmarked.
function markedCompaction(
  compaction: CapturedCompaction | undefined,
  env: BuildInput["env"],
  render: SlotRenderer,
): JsonObject | null {
  if (compaction === undefined) return null;

  const values = slotValues(inputsOf(compaction.capture, PROBE_MODEL, env));

  return markBody(parsedBody(compaction.call), values, render, "request.compact");
}

function allCalls(captures: readonly ProbeCapture[]): Answered[] {
  return captures.flatMap((capture) => capture.turns.flatMap((turn) => [...turn.calls]));
}

function sideCallsOf(captures: readonly ProbeCapture[]): SideCall[] {
  const seen = new Map<string, SideCall>();
  for (const capture of captures) {
    for (const call of capture.sideCalls) {
      seen.set(`${call.method} ${call.path}`, { method: call.method, path: call.path });
    }
  }

  return [...seen.values()];
}

// One record of each kind across the run's suites, the first suite's record winning, as the plug-in reads them.
async function exemplarsOfRun(plugin: Plugin, run: Run): Promise<Exemplars> {
  const merged = new Map<string, Exemplars[string]>();
  for (const capture of run.captures) {
    const found = await plugin.session.exemplars(capture.files);
    for (const [kind, record] of Object.entries(found)) {
      if (!merged.has(kind)) merged.set(kind, record);
    }
  }

  return Object.fromEntries(merged);
}

function digestOf(plugin: Plugin): string {
  const hash = createHash("sha256");
  const probe = plugin.probe.map((suite) => ({
    name: suite.name,
    steps: suite.steps,
    files: suite.files(DIGEST_PLACEMENT),
  }));
  hash.update(JSON.stringify({ probe, suite: SUITE_TRAJECTORIES }));

  return `sha256:${hash.digest("hex")}`;
}

function compactionGaps(captures: readonly ProbeCapture[]): Gap[] {
  const gaps: Gap[] = [];
  for (const capture of captures) {
    const compaction = capture.turns.find((turn) => turn.turn.type === "compact");
    if (compaction === undefined) {
      gaps.push({ kind: COMPACTION_KIND, note: `${capture.suite}: the suite has no compact step` });
    } else if (compaction.first === undefined) {
      gaps.push({
        kind: COMPACTION_KIND,
        note: `${capture.suite}: the compact step produced no model call`,
      });
    }
  }

  return gaps;
}

function unique(gaps: readonly Gap[]): Gap[] {
  const seen = new Map<string, Gap>();
  for (const gap of gaps) seen.set(`${gap.kind}\n${gap.note}`, gap);

  return [...seen.values()];
}

// One derived request per captured turn, against the capture, in the placement the turn ran in, with the message
// texts the other run showed vary honored. A throw from the derive is the plug-in refusing a turn its rules cannot
// derive: this member's gap, as a writer's refusal is, not the build's failure; the profile is filled before the
// derive is asked, so a fill that fails keeps its own failure.
function turnGaps(
  input: BuildInput,
  draft: Profile,
  placement: Placement,
  turn: CapturedTurn,
  label: string,
  parts: readonly UnstablePart[],
): Gap[] {
  if (turn.first === undefined) return [];
  const values = slotValues(inputsOf(placement, turn.first.request.model, input.env));
  const render = rendererOf(input.plugin);
  const filled = fillProfile(draft, values, render);
  let derived: Request;
  try {
    derived = input.plugin.deriveRequest(turn.before, filled, turn.turn, placement, values);
  } catch (error) {
    return [{ kind: DERIVE_KIND, note: `${label}: ${messageOf(error)}` }];
  }

  const remainder = compareRequests(
    derived,
    turn.first,
    fillPrompt(draft.prompt, values, render),
    DIALECTS[input.plugin.dialect],
    parts,
    alignRequest(derived, rootTrajectory(turn.before.trajectory)),
  );

  return remainder.gaps.map((gap) => ({ ...gap, note: `${label}: ${gap.note}` }));
}

// The same turn of the same suite in the other run, with its placement's slot values, when it drew a call.
function otherRequest(
  other: Run,
  suite: string,
  index: number,
  env: BuildInput["env"],
): RunRequest | undefined {
  const capture = other.captures.find((candidate) => candidate.suite === suite);
  const request = capture?.turns[index]?.first?.request;
  if (capture === undefined || request === undefined) return undefined;

  return { request, values: slotValues(inputsOf(capture, request.model, env)) };
}

// Every captured turn of the first run paired with the second run's same turn.
function pairedTurns(input: BuildInput, first: Run, second: Run): PairedTurn[] {
  return first.captures.flatMap((capture) =>
    capture.turns.map((turn, index) => {
      const other = otherRequest(second, capture.suite, index, input.env);
      const request = turn.first?.request;
      const parts =
        request === undefined || other === undefined
          ? []
          : variedParts(
              input.plugin,
              { request, values: slotValues(inputsOf(capture, request.model, input.env)) },
              other,
            );

      return {
        capture,
        turn,
        label: `${capture.suite} ${turn.turn.type} turn ${index + 1}`,
        parts,
      };
    }),
  );
}

function probeGaps(input: BuildInput, draft: Profile, paired: readonly PairedTurn[]): Gap[] {
  return paired.flatMap(({ capture, turn, label, parts }) =>
    turnGaps(input, draft, capture, turn, label, parts),
  );
}

function messageVariation(paired: readonly PairedTurn[]): Gap[] {
  return paired.flatMap(({ turn, label, parts }) =>
    turn.first === undefined ? [] : messageGaps(turn.first.request, parts, label),
  );
}

// Where a walk of the document meets a field: at each key its index in the list or its place among the holder's
// own keys, the root trajectory record (at `root`) before every other; a path the document does not hold is
// refused by name.
function positionsOf(document: AtifTrajectory, root: number, path: string): number[] {
  const keys = documentKeys(document, path);
  const positions: number[] = [];
  let holder: unknown = document;
  for (const key of keys) {
    if (Array.isArray(holder) && typeof key === "number" && key < holder.length) {
      positions.push(key);
    } else if (isJsonObject(holder) && typeof key === "string" && Object.hasOwn(holder, key)) {
      positions.push(Object.keys(holder).indexOf(key));
    } else {
      throw new Error(`the document holds nothing at ${path}`);
    }
    holder = (holder as Record<string | number, unknown>)[key];
  }

  if (keys[0] === TRAJECTORIES_KEY && keys[1] === root) positions[1] = -1;

  return positions;
}

// The earlier first, a prefix before what extends it.
function comparePositions(a: readonly number[], b: readonly number[]): number {
  for (const [depth, value] of a.entries()) {
    const other = b[depth];
    if (other === undefined) return 1;
    if (value !== other) return value - other;
  }

  return a.length === b.length ? 0 : -1;
}

/**
 * The paths in document order, each field once, spelled bare where it is the root's: as a walk of `document` meets
 * them, the root trajectory record first and an ancestor before what it holds.
 *
 * @throws {Error} a path the document does not hold
 */
export function inDocumentOrder(document: AtifTrajectory, paths: readonly string[]): string[] {
  const root = document.trajectories.indexOf(rootTrajectory(document));
  const once = new Map<string, { readonly path: string; readonly positions: number[] }>();
  for (const path of paths) {
    const positions = positionsOf(document, root, path);
    const at = JSON.stringify(positions);
    const bare = !path.startsWith(`${TRAJECTORIES_KEY}[`);
    if (!once.has(at) || bare) once.set(at, { path, positions });
  }

  return [...once.values()]
    .sort((a, b) => comparePositions(a.positions, b.positions))
    .map((entry) => entry.path);
}

// The writer's suite: each trajectory written through the plug-in, continued live by its next turn and a
// compaction, and derived from the trajectory as written for the turn and as the harness then holds it for the
// compaction, which is what `request` and `to` do. The paths the writer refused are dropped first and settled once
// per member, so the turns and the derive judge what was written; any other throw from the writer is this member's
// open gap, not the build's failure.
async function writerGaps(
  input: BuildInput,
  draft: Profile,
  entry: SuiteTrajectory,
): Promise<MemberGaps> {
  const model = modelOf(entry.trajectory) ?? PROBE_MODEL;
  await using sandbox = await openSandbox({
    harness: input.plugin,
    homeLayout: "default",
    binary: input.binary,
    model,
    files: () => [],
    env: {},
    fence: input.fence,
    notice: input.notice,
  });
  const placement: Placement = {
    home: sandbox.home,
    osHome: sandbox.osHome,
    workspace: sandbox.workspace,
  };
  const whole: SessionDocument = { trajectory: entry.trajectory, blobs: new Map() };
  let member: DroppedWrite;
  try {
    member = await writeLessRefused(input.plugin, whole, draft, placement);
  } catch (error) {
    const note = `writer ${entry.name}: ${messageOf(error)}`;

    return { open: [{ kind: WRITER_KIND, note }], settled: [] };
  }

  const { written, document: given } = member;
  const dropped = inDocumentOrder(
    whole.trajectory,
    member.dropped.map((field) => field.path),
  );
  const settled: Gap[] =
    dropped.length === 0
      ? []
      : [{ kind: ATIF_FIELDS_KIND, note: `writer ${entry.name}: ${dropped.join(", ")}` }];
  const open: Gap[] = [];

  for (const turn of [entry.turn, { type: "compact" } as const satisfies Turn]) {
    const before =
      turn.type === "user"
        ? given
        : await sessionSnapshot(input.plugin, sandbox.home, written.sessionId, given);
    const label = `writer ${entry.name} ${turn.type} turn`;
    let outcome: Awaited<ReturnType<typeof runTurn>>;
    try {
      outcome = await runTurn(sandbox, turn, written.sessionId, [SUMMARY_TURN], label);
    } catch (error) {
      open.push({ kind: SESSION_KIND, note: messageOf(error) });
      break;
    }

    const first = outcome.calls[0];
    if (first === undefined) {
      open.push({ kind: SESSION_KIND, note: `${label}: the harness made no model call` });
      break;
    }

    open.push(
      ...turnGaps(
        input,
        draft,
        placement,
        { turn, before, first, calls: outcome.calls },
        label,
        [],
      ),
    );
  }

  return { open, settled };
}

/**
 * What a fenced run needs fetched before the fence besides the binary: the container image when the fence is the
 * container, which the fence never pulls itself, once per process; `auto` pulls nothing, a runtime without the
 * image being one reason among others for it to move on.
 */
export async function fetchForFence(
  fence: FenceChoice,
  notice: (line: string) => void,
): Promise<void> {
  if (fence !== "container" || FENCES_PREPARED.has(fence)) return;

  await pullImage(notice);
  FENCES_PREPARED.add(fence);
}

/**
 * Build the profile of the plug-in's binary.
 *
 * @throws {Error} a probe suite failed, the plug-in's dialect is not the one the recorder saw, or the binary
 *   could not be run; every temp directory is removed either way
 */
export async function buildProfile(input: BuildInput): Promise<Profile> {
  await fetchForFence(input.fence, input.notice);
  const render = rendererOf(input.plugin);
  await using sandboxes = new AsyncDisposableStack();
  const runs: Run[] = [];
  for (const run of RUNS) runs.push(await captureRun(input, run, sandboxes));
  const [first, second] = runs;
  if (first === undefined || second === undefined) throw new Error("two probe runs are needed");

  const firstTurn = first.base.turns[0];
  const compaction = firstCompaction(first.captures);
  const reading = wrappingOf({
    first: firstRequest(first.base),
    firstUserText: firstTurn?.turn.type === "user" ? firstTurn.turn.text : "",
    all: allCalls(first.captures).map((call) => call.request),
    compaction: compaction?.call.request,
  });
  const unmarked: ProfileFields = {
    harness: { name: input.plugin.name, version: input.binary.version },
    binary: input.binary.path,
    os: first.base.os,
    built_at: new Date().toISOString(),
    probe_digest: digestOf(input.plugin),
    fence: first.base.fence,
    prompt: { text: systemText(firstRequest(first.base)), slots: [], unstable: [] },
    tools: firstRequest(first.base).tools ?? [],
    wrapping: reading.wrapping,
    request: { turn: liveTurn(first.base), compact: null },
    exemplars: await exemplarsOfRun(input.plugin, first),
    side_calls: sideCallsOf([...first.captures, ...second.captures]),
  };
  const marked = markMeasured(
    unmarked,
    slotValues(inputsOf(first.base, PROBE_MODEL, input.env)),
    render,
  );
  const secondText = secondPromptText(second, input, render);
  const promptNamed = namedSpans(
    input.plugin,
    marked.prompt.text,
    secondText,
    variations(marked.prompt.text, secondText),
  );
  const prompt: Prompt = {
    text: marked.prompt.text,
    slots: slotsMarkedIn(marked.prompt.text),
    unstable: mergedSpans(promptNamed),
  };
  const fields: ProfileFields = {
    ...marked,
    prompt,
    request: { ...marked.request, compact: markedCompaction(compaction, input.env, render) },
  };
  const paired = pairedTurns(input, first, second);
  const known: Gaps = {
    slots: profileSlots(fields).map((name) => ({ kind: name, note: SLOT_RULES[name].note })),
    unstable: [...spanGaps(prompt.text, promptNamed, "prompt"), ...messageVariation(paired)],
    open: [],
    unverified: [...reading.unverified, ...compactionGaps(first.captures)],
    settled: [],
  };
  const draft = profileOf(fields, known);

  const open = [...probeGaps(input, draft, paired)];
  const settled: Gap[] = [];
  for (const entry of SUITE_TRAJECTORIES) {
    const member = await writerGaps(input, draft, entry);
    open.push(...member.open);
    settled.push(...member.settled);
  }

  return profileOf(fields, { ...known, open: unique(open), settled: unique(settled) });
}
