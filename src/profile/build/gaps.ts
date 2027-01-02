// The gap rows a build opens and settles, and the unstable rows its comparisons lift: each captured turn derived
// against its live request under its history, the suite members written through the plug-in and resumed live, a
// suite whose compaction went unmeasured, and a name slot's value spelled outside the declared sites.

import { Order } from "effect";
import { authored, rootTrajectory, UnwritableDocumentError } from "../../atif/document/model.ts";
import type { AtifTrajectory } from "../../atif/document/records.ts";
import {
  type DroppedWrite,
  type Harness as Plugin,
  reduceSession,
  type SlotProse,
  writeLessRefused,
} from "../../harnesses/contract/harness/harness.ts";
import type { Placement, SessionDocument, Turn } from "../../harnesses/contract/records/records.ts";
import { documentKeys } from "../../harnesses/contract/walk/paths.ts";
import { DIALECTS } from "../../request/dialects.ts";
import type { History } from "../../request/records.ts";
import type { PickedFence } from "../../sandbox/fence/select/records.ts";
import { sandboxPlacement } from "../../sandbox/process/home.ts";
import { messageOf } from "../../shared/error.ts";
import { isJsonObject } from "../../shared/json.ts";
import { alignRequest, type Checked, checkedRequest } from "../measure/compare.ts";
import {
  fillProfile,
  fillPrompt,
  type MarkingValues,
  markLive,
  rendererOf,
  rulesOf,
  type SlotRenderer,
  undeclaredSiteGap,
  undeclaredSites,
  type Varying,
} from "../measure/slots.ts";
import type { ProbeSuite } from "../probe/runner/records.ts";
import {
  type CapturedTurn,
  capturedTurn,
  liveTurns,
  type ProbeCapture,
  runTurn,
  sessionSnapshot,
  turnPaths,
} from "../probe/runner/run.ts";
import type { SuiteTrajectory } from "../probe/suite/records.ts";
import { SUITE_TRAJECTORIES } from "../probe/suite/trajectories.ts";
import { underModel } from "../probe/suite/util.ts";
import {
  type Gap,
  type LiveRequest,
  type MemberName,
  memberNameOf,
  type OpenGap,
  type Profile,
  type ProfileFields,
  type TurnValues,
  type UndeclaredSiteGap,
  type UnstableRow,
} from "../store/records.ts";
import {
  answered,
  type BuildInput,
  liveOf,
  openBuildSandbox,
  printedOf,
  readOf,
  valuesOf,
} from "./capture.ts";
import { type BuildFence, settledInOrder, underPermit } from "./pool.ts";
import { type LabelledTurn, type LeafLists, liftedRows, type PairedTurn } from "./variation.ts";

// The gap kinds the build names itself, beside the wire keys the comparison names.
export const COMPACTION_KIND = "compaction";

const SESSION_KIND = "session";

const WRITER_KIND = "writer";

const DERIVE_KIND = "derive";

const ATIF_FIELDS_KIND = "atif-fields";

// The compaction gap's note where the suite's shape gives no other.
const NO_COMPACT_STEP = "the suite has no compact step";

// The compaction gap's note under a route that compacts remotely, one for every suite whose compaction is passed over.
const REMOTE_COMPACTION =
  "the compact step is passed over under a provider that compacts remotely, which the recorder cannot answer";

// How the compaction row names the writer's suite as a whole, beside each probe suite's own name.
const WRITER_SUITE = "writer suite";

// The grammar's word for the trajectory records, the first key of every record path `documentKeys` spells.
const TRAJECTORIES_KEY = "trajectories";

// Where a walk of the document meets a field, the earlier first, a prefix before what extends it.
const BY_POSITION = Order.Array(Order.Number);

// What a turn that drew no call leaves.
const NO_TURN_GAPS: TurnGaps = { open: [], unstable: [] };

/** A plug-in member's live request, marked under its own call's values, and the session it continued: an entry of the profile's `members` maps. */
interface MemberRequest {
  readonly name: MemberName;
  readonly live: LiveRequest;
  readonly session: string;
  /** The slot values the member's call printed, which its request was marked with. */
  readonly values: TurnValues;
}

/** What one turn's comparison leaves: its open gaps, and one unstable row per declared message lifted off its live request. */
export interface TurnGaps {
  readonly open: readonly OpenGap[];
  readonly unstable: readonly UnstableRow[];
}

/** What one suite member leaves in the profile: its turns' open gaps and unstable rows, the paths dropped from it, settled, and a plug-in's own member's live request. */
interface MemberGaps extends TurnGaps {
  readonly settled: readonly Gap[];
  readonly requests: readonly MemberRequest[];
}

/** Whose member a trajectory is: the writer's suite's, run on its turn and a compaction (its turn alone under a route that compacts remotely), or the plug-in's own (`Harness.suite`), run on its turn alone. */
type MemberKind = "writer" | "own";

/** How a member's gaps and settled rows name it, by its kind: the writer's suite's as `writer <name>`, the plug-in's own as `member <name>`. */
export const MEMBER_LABELS: Readonly<Record<MemberKind, string>> = {
  writer: "writer",
  own: "member",
};

/** Why a suite's compaction goes unmeasured on the suite's shape alone, before any run: no compact step scripted, or a route that compacts remotely (`remote`) passing the step over; undefined where the route measures the step it scripts. */
export function unmeasuredCompaction(suite: ProbeSuite, remote: boolean): string | undefined {
  if (!suite.steps.some((step) => step.type === "compact")) return NO_COMPACT_STEP;
  if (remote) return REMOTE_COMPACTION;

  return undefined;
}

/**
 * A capture without a compact turn is the suite's shape speaking (unmeasuredCompaction), read as a suite without the
 * step where the shape says nothing; a compact turn without a model call is the run's own fact. Under a route that
 * compacts remotely the writer members' compact turns are passed over too, their user turns still run
 * (memberTurns), and the suite is named once.
 */
export function compactionGaps(
  captures: readonly ProbeCapture[],
  suites: readonly ProbeSuite[],
  remote: boolean,
): Gap[] {
  const gaps: Gap[] = [];
  for (const capture of captures) {
    const compaction = capture.turns.find((turn) => turn.turn.type === "compact");
    const suite = suites.find((candidate) => candidate.name === capture.suite);
    if (compaction === undefined) {
      const shape = suite === undefined ? undefined : unmeasuredCompaction(suite, remote);
      gaps.push({ kind: COMPACTION_KIND, note: `${capture.suite}: ${shape ?? NO_COMPACT_STEP}` });
    } else if (compaction.first === undefined) {
      gaps.push({
        kind: COMPACTION_KIND,
        note: `${capture.suite}: the compact step produced no model call`,
      });
    }
  }

  if (remote) gaps.push({ kind: COMPACTION_KIND, note: `${WRITER_SUITE}: ${REMOTE_COMPACTION}` });

  return gaps;
}

// The session the turn derives from: reduced through the store's one drop, as the CLI's request is (a store that
// drops a stepless document's model name, the slot the build fills asking for it); as given where the store cannot
// write the session at all (a store whose walk takes no session without a step, and the probe's first turn starts
// from one), the derive judging it by its own rules.
async function reducedForDerive(
  plugin: Plugin,
  document: SessionDocument,
  profile: Profile,
  placement: Placement,
): Promise<SessionDocument> {
  const target = {
    home: placement.home,
    userHome: placement.userHome,
    workspace: placement.workspace,
  };
  try {
    return (await reduceSession(plugin, document, profile, target, true)).document;
  } catch (error) {
    if (error instanceof UnwritableDocumentError) return document;
    throw error;
  }
}

// One derived request per captured turn, against the capture, in the placement the turn ran in under the turn's
// own tree (a copy as the turn began, the opening's for every turn of one process: a suite's model may edit a file
// between turns, and a later resumed turn's live request read it).
//
// The derive runs under the unstable leaves the draft keeps (the patterns `request --check` reads). A resumed turn
// is judged under the resumed history, a continuous one under the session as a hand would have written it
// (`authored`), each from the session as the store's drop leaves it (reducedForDerive).
//
// A throw from the reduce or the derive is this member's gap, never the build's failure; a fill that fails keeps
// its own.
async function turnGaps(
  input: BuildInput,
  draft: Profile,
  placement: Placement,
  turn: CapturedTurn,
  label: string,
  history: History,
): Promise<TurnGaps> {
  if (!answered(turn)) return NO_TURN_GAPS;
  // The requested string, as `request` fills: the wire's model may be the harness's rewriting of it.
  const values = valuesOf(turn, label);
  const render = rendererOf(input.plugin);
  fillProfile(draft, values, render, rulesOf(input.plugin));
  const before =
    history === "continuous"
      ? { ...turn.before, trajectory: authored(turn.before.trajectory) }
      : turn.before;
  let remainder: Checked;
  try {
    const document = await reducedForDerive(input.plugin, before, draft, placement);
    remainder = await checkedRequest(
      (resultOrders) =>
        input.plugin.deriveRequest(
          document,
          { own: draft, named: new Map() },
          turn.turn,
          { ...placement, tree: turn.tree, store: turn.home },
          readOf(turn, label),
          history,
          resultOrders,
        ),
      turn.first,
      fillPrompt(draft.prompt, values, render),
      DIALECTS[input.plugin.dialect(input.model, input.provider)],
      {
        unstable: { paths: draft.unstable_leaves, namer: input.plugin },
        owned: input.plugin.owned,
        history,
      },
      (derived) => alignRequest(derived, rootTrajectory(document.trajectory)),
    );
  } catch (error) {
    return {
      open: [{ kind: DERIVE_KIND, note: `${label}: ${messageOf(error)}`, history }],
      unstable: [],
    };
  }

  return {
    open: remainder.gaps.map((gap) => ({ ...gap, note: `${label}: ${gap.note}`, history })),
    unstable: liftedRows(remainder.lifted, label),
  };
}

// The gaps and rows of each labelled turn under `history`, in the turns' order (one derive at a time).
async function gapsOver(
  input: BuildInput,
  draft: Profile,
  turns: readonly LabelledTurn[],
  history: History,
): Promise<TurnGaps> {
  const open: OpenGap[] = [];
  const unstable: UnstableRow[] = [];
  for (const { capture, turn, label } of turns) {
    const gaps = await turnGaps(input, draft, capture, turn, label, history);
    open.push(...gaps.open);
    unstable.push(...gaps.unstable);
  }

  return { open, unstable };
}

/** Every paired turn's gaps and rows under the resumed history. */
export function probeGaps(
  input: BuildInput,
  draft: Profile,
  paired: readonly PairedTurn[],
): Promise<TurnGaps> {
  return gapsOver(input, draft, paired, "resumed");
}

/** Every turn of the continuous captures, judged under the continuous history, labelled by its suite and place. */
export function continuousGaps(
  input: BuildInput,
  draft: Profile,
  captures: readonly ProbeCapture[],
): Promise<TurnGaps> {
  const turns = captures.flatMap((capture) =>
    capture.turns.map((turn, index) => ({
      capture,
      turn,
      label: `${capture.suite} user turn ${index + 1} as one process`,
    })),
  );

  return gapsOver(input, draft, turns, "continuous");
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
    .sort((a, b) => BY_POSITION(a.positions, b.positions))
    .map((entry) => entry.path);
}

// A resumed capture of the writer suite that failed or drew no model call: the member is resumed by the real
// binary, so the row names the resumed history alone, and the continuous derive stands on its own run.
function resumedFailure(note: string): OpenGap {
  return { kind: SESSION_KIND, note, history: "resumed" };
}

// The turns a member is judged on: the writer's suite's on its turn and a compaction, a plug-in's own on its turn
// alone. Under a route that compacts remotely (`remote`) the writer's too: its compaction is passed over as the
// probe's compact step is (runProbe), the recorder answering neither, and compactionGaps names the suite for it.
function memberTurns(kind: MemberKind, entry: SuiteTrajectory, remote: boolean): readonly Turn[] {
  return kind === "writer" && !remote ? [entry.turn, { type: "compact" }] : [entry.turn];
}

// A plug-in's own member's live request as the harness sent it on the member's turn, marked under that call's own
// values as the probe's turn body is, with the session the writer gave the member; none for a turn that drew no
// call. The writer's suite never passes through it, so its names are minted nowhere.
function memberRequest(
  input: BuildInput,
  name: MemberName,
  captured: CapturedTurn,
  session: string,
): MemberRequest | undefined {
  if (!answered(captured)) return undefined;

  const values = printedOf(captured, `${MEMBER_LABELS.own} ${name}`);
  const live = markLive(liveOf(captured, input, values), values, rendererOf(input.plugin), [
    "members",
    name,
  ]);

  return { name, live, session, values };
}

/** `values` with each member's own under `members`, by the member's name. */
export function withMemberValues(
  values: MarkingValues,
  requests: readonly MemberRequest[],
): MarkingValues {
  return {
    ...values,
    members: Object.fromEntries(requests.map((member) => [member.name, member.values])),
  };
}

/**
 * `fields` with each member's live request under `request.members` and its session under `sessions.members`, by
 * the member's name.
 */
export function withMembers<T extends ProfileFields>(
  fields: T,
  requests: readonly MemberRequest[],
): T {
  return {
    ...fields,
    request: {
      ...fields.request,
      members: {
        ...fields.request.members,
        ...Object.fromEntries(requests.map((member) => [member.name, member.live])),
      },
    },
    sessions: {
      ...fields.sessions,
      members: {
        ...fields.sessions.members,
        ...Object.fromEntries(requests.map((member) => [member.name, member.session])),
      },
    },
  };
}

// The paths the writer refused of a member, settled once as one row naming them in document order; none where it
// refused none.
function settledDropped(trajectory: AtifTrajectory, member: DroppedWrite, label: string): Gap[] {
  const dropped = inDocumentOrder(
    trajectory,
    member.dropped.map((field) => field.path),
  );
  if (dropped.length === 0) return [];

  return [{ kind: ATIF_FIELDS_KIND, note: `${label}: ${dropped.join(", ")}` }];
}

// One suite member: its trajectory, naming the build's model, written through the plug-in, continued live by its
// turn (and, for the writer's suite under a route that compacts locally, a compaction), the recorder answering each
// as it answers a live request's (`liveTurns`), and derived from the trajectory as written for the turn and as the
// harness then holds it for the compaction, which is what `request` and `to` do. The paths the writer refused are
// dropped first and settled once per member, so the turns and the derive judge what was written; any other throw
// from the writer is this member's open gap, not the build's failure. A member whose field the writer refuses under
// this profile (a compaction where the profile holds no compacted record) is written less that field, the refusal
// its settled gap.
async function memberGaps(
  input: BuildInput,
  picked: PickedFence,
  draft: Profile,
  entry: SuiteTrajectory,
  kind: MemberKind,
  remote: boolean,
): Promise<MemberGaps> {
  await using sandbox = await openBuildSandbox(input, picked);
  const placement = sandboxPlacement(sandbox);
  // The written session names the provider too, so the harness resumes it under the provider's own table.
  const under = input.provider ?? input.plugin.ownProvider;
  const whole: SessionDocument = {
    trajectory: underModel(entry.trajectory, input.model, under),
    blobs: new Map(),
  };
  let member: DroppedWrite;
  try {
    // A suite member comes from no store, so it records no request strings and no profile stands beside the draft.
    member = await writeLessRefused(input.plugin, whole, draft, placement, async () => new Map());
  } catch (error) {
    const note = `${MEMBER_LABELS[kind]} ${entry.name}: ${messageOf(error)}`;

    return {
      open: [{ kind: WRITER_KIND, note, history: "both" }],
      unstable: [],
      settled: [],
      requests: [],
    };
  }

  const { written, document: given } = member;
  const settled = settledDropped(whole.trajectory, member, `${MEMBER_LABELS[kind]} ${entry.name}`);
  const turns = memberTurns(kind, entry, remote);
  const open: OpenGap[] = [];
  const unstable: UnstableRow[] = [];
  const requests: MemberRequest[] = [];

  for (const [index, turn] of turns.entries()) {
    const before =
      turn.type === "user"
        ? given
        : await sessionSnapshot(input.plugin, sandbox.home, written.sessionId, given);
    const paths = await turnPaths(input.plugin, sandbox, written.sessionId, String(index + 1));
    const label = `${MEMBER_LABELS[kind]} ${entry.name} ${turn.type} turn`;
    let outcome: Awaited<ReturnType<typeof runTurn>>;
    try {
      outcome = await runTurn(
        sandbox,
        turn,
        written.sessionId,
        liveTurns(input.plugin, input.model),
        label,
      );
    } catch (error) {
      open.push(resumedFailure(messageOf(error)));
      break;
    }

    const first = outcome.scriptedCalls[0];
    if (first === undefined) {
      open.push(resumedFailure(`${label}: the harness made no model call`));
      break;
    }

    // A plug-in's own member gives the draft its live request before the derive is asked (`Harness.suite`).
    const captured = capturedTurn(turn, before, paths, outcome);
    const request =
      kind === "own"
        ? memberRequest(
            input,
            memberNameOf(entry.name, `${input.plugin.name}'s suite`),
            captured,
            written.sessionId,
          )
        : undefined;
    if (request !== undefined) requests.push(request);
    const gaps = await turnGaps(
      input,
      withMembers(draft, requests),
      placement,
      captured,
      label,
      "resumed",
    );
    open.push(...gaps.open);
    unstable.push(...gaps.unstable);
  }

  return { open, unstable, settled, requests };
}

/**
 * The members run at once, as many as the permits admit, the writer's suite then the plug-in's own, and their gaps
 * and live requests come back in that order; under a route that compacts remotely (`remote`, the reading
 * compactionGaps took) the writer's members run their turn alone.
 */
export async function suiteGaps(
  input: BuildInput,
  draft: Profile,
  fenced: BuildFence,
  remote: boolean,
): Promise<MemberGaps> {
  const members = await settledInOrder([
    ...SUITE_TRAJECTORIES.map((entry) =>
      underPermit(fenced.pool, () =>
        memberGaps(input, fenced.picked, draft, entry, "writer", remote),
      ),
    ),
    ...Object.entries(input.plugin.suite ?? {}).map(([name, member]) =>
      underPermit(fenced.pool, () =>
        memberGaps(input, fenced.picked, draft, { name, ...member }, "own", remote),
      ),
    ),
  ]);

  return {
    open: members.flatMap((member) => member.open),
    unstable: members.flatMap((member) => member.unstable),
    settled: members.flatMap((member) => member.settled),
    requests: members.flatMap((member) => member.requests),
  };
}

/**
 * A name slot's value spelled outside the declared sites: a site the plug-in lacks, or a literal the value equals,
 * left as text and stored as a row; noticed with the text around it, since the derive serves that text to every
 * request. The text the two runs varied in (the prompt's spans, the leaves of both lists) and each body's session
 * are not read: a spelling there stands for one run alone. Nor is the prose the plug-in declares as the harness's own.
 */
export function undeclaredGaps(
  fields: ProfileFields,
  values: MarkingValues,
  render: SlotRenderer,
  prose: SlotProse | undefined,
  lists: LeafLists,
  notice: BuildInput["notice"],
): UndeclaredSiteGap[] {
  const varying: Varying = {
    prompt: fields.prompt.unstable,
    leaves: [...lists.unstable, ...lists.varied],
    sessions: fields.sessions,
  };

  return undeclaredSites(fields, values, render, varying, prose).map((site) => {
    const gap = undeclaredSiteGap(site);
    notice(`${gap.kind}: ${gap.note}: ${JSON.stringify(site.excerpt)}`);

    return gap;
  });
}
