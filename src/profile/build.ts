// Builds the profile of one harness version: the plug-in's probe suites run twice through the sandbox; the prompt,
// tools, wrapping, and side calls are read off the first run, the exemplars off its session files through the
// plug-in, and the unstable spans off the two runs' disagreement; derived_exact is decided by deriving every
// captured turn, and every trajectory of the writer's suite written through the plug-in, and comparing with the
// live capture after the slot rules fill the marks.
import { createHash } from "node:crypto";
import { join } from "node:path";
import { modelOf } from "../atif/model.ts";
import type {
  Binary,
  Placement,
  Harness as Plugin,
  SessionDocument,
  SessionFiles,
  Turn,
} from "../harnesses/records.ts";
import type { JsonObject } from "../json.ts";
import type { Answered } from "../recorder/records.ts";
import { DIALECTS } from "../request/dialects/dialects.ts";
import { type Request, systemText } from "../request/records.ts";
import { pullImage } from "../sandbox/fence/container.ts";
import type { FenceChoice } from "../sandbox/fence/records.ts";
import { openSandbox } from "../sandbox/run.ts";
import { compareRequests } from "./compare.ts";
import type { CapturedTurn, ProbeCapture } from "./probe/run.ts";
import { runProbe, runTurn, SUMMARY_TURN, sessionSnapshot } from "./probe/run.ts";
import type { SuiteTrajectory } from "./probe/suite/records.ts";
import { SUITE_TRAJECTORIES } from "./probe/suite/trajectories.ts";
import {
  type Exemplars,
  type Gap,
  type Gaps,
  type LiveRequests,
  type Profile,
  type ProfileFields,
  type Prompt,
  profileOf,
  type SideCall,
  type Span,
} from "./records.ts";
import {
  fillProfile,
  fillPrompt,
  findSlots,
  localDate,
  markMeasured,
  profileSlots,
  rendererOf,
  SLOT_RULES,
  type SlotInputs,
  type SlotRenderer,
  slotsMarkedIn,
  slotValues,
} from "./slots.ts";
import { unstableSpans } from "./unstable.ts";
import { wrappingOf } from "./wrapping.ts";

const PROBE_MODEL = "probe-model";
// The placement a suite's files are read at for the digest: any fixed one, so a changed file changes the digest.
const DIGEST_PLACEMENT: Placement = { home: "/home", workspace: "/workspace" };
const FENCES_PREPARED = new Set<FenceChoice>();
const RUNS = [1, 2] as const;
const EXCERPT_CHARS = 40;
const COMPACTION_KIND = "compaction";
const SESSION_KIND = "session";
const WRITER_KIND = "writer";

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

function excerpt(text: string): string {
  return text.length <= EXCERPT_CHARS ? text : `${text.slice(0, EXCERPT_CHARS)}...`;
}

// A span with no width is a place the second run put text the first had not.
function spanNote(text: string, span: Span): string {
  if (span.start === span.end) return `an insertion at prompt[${span.start}]`;

  return `prompt[${span.start}:${span.end}] ${JSON.stringify(excerpt(text.slice(span.start, span.end)))}`;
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

// The live bodies the plug-ins clone from: the base suite's last user turn, and its compaction when it drew a call,
// as sent; the slot values are marked with the other measured fields.
function liveRequests(base: ProbeCapture): LiveRequests {
  const lastUser = base.turns.findLast(
    (turn) => turn.turn.type === "user" && turn.first !== undefined,
  );
  if (lastUser?.first === undefined)
    throw new Error(`${base.suite}: no user turn drew a model call`);

  const compaction = base.turns.find((turn) => turn.turn.type === "compact")?.first;
  const parsed = (body: string): JsonObject => JSON.parse(body) as JsonObject;

  return {
    turn: parsed(lastUser.first.body),
    compact: compaction === undefined ? null : parsed(compaction.body),
  };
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

// One derived request per captured turn, against the capture, in the placement the turn ran in.
function turnGaps(
  input: BuildInput,
  draft: Profile,
  placement: Placement,
  turn: CapturedTurn,
  label: string,
): Gap[] {
  if (turn.first === undefined) return [];
  const values = slotValues(inputsOf(placement, turn.first.request.model, input.env));
  const render = rendererOf(input.plugin);
  const derived = input.plugin.deriveRequest(
    turn.before,
    fillProfile(draft, values, render),
    turn.turn,
    placement,
    values,
  );
  const remainder = compareRequests(
    derived,
    turn.first,
    fillPrompt(draft.prompt, values, render),
    DIALECTS[input.plugin.dialect],
  );

  return remainder.gaps.map((gap) => ({ ...gap, note: `${label}: ${gap.note}` }));
}

function probeGaps(input: BuildInput, draft: Profile, run: Run): Gap[] {
  return run.captures.flatMap((capture) =>
    capture.turns.flatMap((turn, index) =>
      turnGaps(input, draft, capture, turn, `${capture.suite} ${turn.turn.type} turn ${index + 1}`),
    ),
  );
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// The writer's suite: each trajectory written through the plug-in, continued live by its next turn and a
// compaction, and derived from the trajectory as given for the turn and as the harness then holds it for the
// compaction, which is what `request` and `to` do. A throw from the writer is the plug-in refusing a path its
// store cannot carry: this member's gap, not the build's failure.
async function writerGaps(
  input: BuildInput,
  draft: Profile,
  entry: SuiteTrajectory,
): Promise<Gap[]> {
  const model = modelOf(entry.trajectory) ?? PROBE_MODEL;
  await using sandbox = await openSandbox({
    harness: input.plugin,
    binary: input.binary,
    model,
    files: () => [],
    env: {},
    fence: input.fence,
    notice: input.notice,
  });
  const placement = { home: sandbox.home, workspace: sandbox.workspace };
  const given: SessionDocument = { trajectory: entry.trajectory, blobs: new Map() };
  let written: SessionFiles;
  try {
    written = await input.plugin.session.write(given, draft, placement);
  } catch (error) {
    return [{ kind: WRITER_KIND, note: `writer ${entry.name}: ${messageOf(error)}` }];
  }

  const gaps: Gap[] = [];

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
      gaps.push({ kind: SESSION_KIND, note: messageOf(error) });
      break;
    }

    const first = outcome.calls[0];
    if (first === undefined) {
      gaps.push({ kind: SESSION_KIND, note: `${label}: the harness made no model call` });
      break;
    }

    gaps.push(
      ...turnGaps(input, draft, placement, { turn, before, first, calls: outcome.calls }, label),
    );
  }

  return gaps;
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
  const reading = wrappingOf({
    first: firstRequest(first.base),
    firstUserText: firstTurn?.turn.type === "user" ? firstTurn.turn.text : "",
    all: allCalls(first.captures).map((call) => call.request),
    compaction: first.captures
      .flatMap((capture) => capture.turns)
      .find((turn) => turn.turn.type === "compact" && turn.first !== undefined)?.first?.request,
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
    request: liveRequests(first.base),
    exemplars: await exemplarsOfRun(input.plugin, first),
    side_calls: sideCallsOf([...first.captures, ...second.captures]),
  };
  const marked = markMeasured(
    unmarked,
    slotValues(inputsOf(first.base, PROBE_MODEL, input.env)),
    render,
  );
  const prompt: Prompt = {
    text: marked.prompt.text,
    slots: slotsMarkedIn(marked.prompt.text),
    unstable: unstableSpans(marked.prompt.text, secondPromptText(second, input, render)),
  };
  const fields: ProfileFields = { ...marked, prompt };
  const known: Gaps = {
    slots: profileSlots(fields).map((name) => ({ kind: name, note: SLOT_RULES[name].note })),
    unstable: prompt.unstable.map((span) => ({
      kind: "unstable",
      note: spanNote(prompt.text, span),
    })),
    open: [],
    unverified: [...reading.unverified, ...compactionGaps(first.captures)],
  };
  const draft = profileOf(fields, known);

  const open = [...probeGaps(input, draft, first)];
  for (const entry of SUITE_TRAJECTORIES) open.push(...(await writerGaps(input, draft, entry)));

  return profileOf(fields, { ...known, open: unique(open) });
}
