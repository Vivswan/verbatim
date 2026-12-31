// The file the writer lays, in Codex's reading (replay.ts): each planned line as a replay item, an item line bound
// to the item the builder renders for it (with its origin, for the request's map), a turn context under the model
// the writer settles it to, a compaction with its replacement history and the fields the writer settles (its place
// in the window chain, its window's id, its resume metadata), and the header with the first window it names. The
// writer's own rules are named beside each (write.ts), so a change there has one place to follow here.

import { v7 } from "uuid";
import { stepIdAt } from "../../../atif/document/model.ts";
import type { Step } from "../../../atif/document/records.ts";
import type { Profile } from "../../../profile/store/records.ts";
import type { Origin } from "../../../request/records.ts";
import { isJsonObject, type JsonObject, type JsonValue } from "../../../shared/json.ts";
import {
  type CompactionExtension,
  PAGINATED,
  PASSTHROUGH_KEY,
  type ResponseItemMetadata,
  type TrajectoryExtension,
} from "../harness/records.ts";
import { CONFIGURATION_UPDATE_TYPE, harnessAuthored } from "../request/wire.ts";
import { keptEntriesOf, retainingIds } from "../session/write.ts";
import {
  type BuiltItem,
  exemplarOf,
  exemplarPayload,
  type ItemBuilder,
  isBaseFragmentItem,
  type ReplacementHistory,
  retainedAcross,
} from "../store/items.ts";
import {
  type AdmittedStep,
  type AdmittedTrajectory,
  injectedKinds,
  isTurnContextLine,
  type Plan,
  type PlannedLine,
} from "../store/plan.ts";
import { callIdOf, extensionOf, kindOf, pairAnswersAction, pairKeyOf } from "../store/util.ts";
import {
  isRetainedDelivery,
  type PreviousTurnSettings,
  type Reconstruction,
  type ReplayedItem,
  type ReplayItem,
  type ResumeMetadata,
  reconstructRollout,
} from "./replay.ts";

/** The step id of each step of the trajectory, read once for the whole walk. */
type StepIds = ReadonlyMap<Step, number>;

/** A thread's session_meta as the writer lays it: the kept header's fields, or the exemplar's payload. */
export type LaidMeta = Readonly<Record<string, unknown>>;

/** What the replay's lines are built from: the plan, the trajectory as admitted with its built items, the kept record, the session_meta laid for the thread, the profile's exemplars, and the model the writer settles the turn contexts to. */
export interface Laid {
  readonly plan: Plan;
  readonly trajectory: AdmittedTrajectory;
  readonly builder: ItemBuilder;
  readonly kept: TrajectoryExtension | undefined;
  readonly meta: LaidMeta;
  readonly profile: Profile;
  readonly model: string | undefined;
}

/** What the replay's turn contexts and compactions are settled with: the model the last kept turn context carried, the plan's last turn context, and the profile whose compacted exemplar a fresh compaction takes its resume metadata from. */
interface Settling {
  readonly model: string | undefined;
  readonly readModel: string | undefined;
  readonly last: PlannedLine | undefined;
  readonly profile: Profile;
}

/** The replay's lines as they are laid: the items bound to their lines, each compaction's replacement, the settling, and the chain and turn model so far. */
interface Laying {
  readonly laid: Laid;
  readonly bound: ReadonlyMap<PlannedLine, ReplayedItem>;
  readonly replacements: ReadonlyMap<Step, readonly ReplayedItem[]>;
  readonly settling: Settling;
  windows: number;
  turnModel: string | undefined;
}

// What an item of a step renders: a call the action it is (its id as the reader named it, callIdOf), an output
// the action it answers where its pairing answers an ATIF action (a tool search output answers a carried call, so
// it is the step's as the call is), anything else the step whole.
function itemOrigin(item: JsonObject, stepId: number): Origin {
  const rule = kindOf(item.type);
  if (rule?.side === "output" && !pairAnswersAction(rule.pairs)) {
    return { from: "step", step: stepId };
  }

  const action = rule?.side === "output" ? pairKeyOf(item)?.id : callIdOf(item);

  return action === undefined
    ? { from: "step", step: stepId }
    : { from: "action", step: stepId, action };
}

function stepIdsOf(trajectory: AdmittedTrajectory): StepIds {
  return new Map(trajectory.steps.map((step, index) => [step, stepIdAt(trajectory, index)]));
}

function stepIdOf(ids: StepIds, step: Step): number {
  const id = ids.get(step);
  if (id === undefined) throw new Error("a step outside the trajectory was asked for its id");

  return id;
}

// The origin of each block of a stored step's message item at its own index, by the one rule the writer reads
// the blocks by, whatever the step's source: a block the harness put in names its kind, as a fresh block does;
// an ordinary block names nothing and takes its message's place.
function storedPartOrigins(step: AdmittedStep): (Origin | undefined)[] {
  const rendered = (step.content ?? []).map(
    (part) => part.type === "text" || part.type === "image",
  );

  return injectedKinds(step)
    .filter((_kind, index) => rendered[index])
    .map((kind): Origin | undefined =>
      kind === undefined ? undefined : { from: "injected", kind },
    );
}

// A step's built items, each with the step it renders; the message item of a step the harness wrote carries the
// kind of each block, as a fresh item does. The passthrough rides beside the item for the replay, with the kept
// line's metadata, and stays on the item for the wire shape to settle (wire.ts, `sentItem`).
function replayedItems(
  ids: StepIds,
  step: AdmittedStep,
  items: readonly BuiltItem[],
): ReplayedItem[] {
  const stepId = stepIdOf(ids, step);
  const blocks = storedPartOrigins(step);
  const message = items.findIndex(({ item }) => item.type === "message");

  return items.map(({ item, line }, index) => ({
    item: {
      item,
      origin: itemOrigin(item, stepId),
      parts: index === message ? blocks : [],
      baseFragment: isBaseFragmentItem(item),
    },
    metadata: line?.metadata,
    passthrough: passthroughOf(item),
    sent: isSent(item, line?.metadata),
  }));
}

// A stored effort update goes to the provider only where the harness authored it (`harness_authored_configuration`
// in its line's metadata); every other item goes.
function isSent(item: JsonObject, metadata: unknown): boolean {
  return item.type !== CONFIGURATION_UPDATE_TYPE || harnessAuthored(metadata);
}

function passthroughOf(item: JsonObject): JsonObject | undefined {
  const passthrough = item[PASSTHROUGH_KEY];

  return isJsonObject(passthrough) ? passthrough : undefined;
}

// A step's items, then the outputs of its calls. A base step's go like any other's: Codex replays a stored base
// item beside the prefix it rebuilds (measured on 0.179.0 under the probe name, the text twice in the request).
function stepItems(ids: StepIds, step: AdmittedStep, builder: ItemBuilder): ReplayedItem[] {
  const built = builder.items(step);

  return replayedItems(ids, step, [...built.items, ...built.outputs]);
}

// The replacement history's items with the steps and blocks they render: the retained steps' items in order, then
// the summary, the compaction's own; a kept history stands item for item with the rebuilt one, so the places hold.
function historyOf(
  ids: StepIds,
  compaction: AdmittedStep,
  since: readonly AdmittedStep[],
  builder: ItemBuilder,
): ReplayedItem[] {
  const summary: Origin = { from: "step", step: stepIdOf(ids, compaction) };
  const retained = retainedAcross(since).flatMap((step) =>
    replayedItems(ids, step, builder.items(step).items),
  );
  const history = builder.history(compaction, since);
  if (history.items.length !== retained.length + 1) {
    throw new Error(
      `the replacement history holds ${history.items.length} items for ${retained.length} retained and one summary`,
    );
  }

  const metadata = historyMetadata(compaction, history);

  return history.items.map((item, index) => ({
    item: {
      item,
      origin: retained[index]?.item.origin ?? summary,
      parts: retained[index]?.item.parts ?? [],
      baseFragment: isBaseFragmentItem(item),
    },
    metadata: metadata[index],
    passthrough: passthroughOf(item),
    sent: isSent(item, metadata[index]),
  }));
}

// The metadata each replacement entry carries as the writer lays it (write.ts, settledEntry): a kept list's
// entries as read; a rebuilt list's the kept entry of the item each retains by id; none for a fresh compaction.
function historyMetadata(
  compaction: Step,
  history: ReplacementHistory,
): (ResponseItemMetadata | undefined)[] {
  const kept = extensionOf<CompactionExtension>(compaction)?.compacted?.payload;
  if (kept === undefined) return history.items.map(() => undefined);
  if (!history.rebuilt) {
    const entries = kept.replacement_history_metadata ?? [];

    return history.items.map((_item, index) => entries[index]);
  }

  const byId = keptEntriesOf(kept);

  return retainingIds(history.items).map((id) => (id === undefined ? undefined : byId.get(id)));
}

// Each compaction step's replacement history: the steps since the compaction before it, as the writer's history
// builder reads them.
function replacementsOf(
  trajectory: AdmittedTrajectory,
  builder: ItemBuilder,
  ids: StepIds,
): Map<Step, ReplayedItem[]> {
  const replacements = new Map<Step, ReplayedItem[]>();
  let since: AdmittedStep[] = [];
  for (const step of trajectory.steps) {
    if (step.compaction !== undefined) {
      replacements.set(step, historyOf(ids, step, since, builder));
      since = [...retainedAcross(since), step];
      continue;
    }

    since.push(step);
  }

  return replacements;
}

// A kept turn context's model as the writer lays it (write.ts, placeContext and settleModel): one carrying the
// model the thread was read with takes the trajectory's, and the file's last turn context takes it whatever it carried.
function settledTurnModel(
  stored: string,
  readModel: string | undefined,
  last: boolean,
  model: string | undefined,
): string {
  if (model === undefined) return stored;

  return last || stored === readModel ? model : stored;
}

function stringOr(value: JsonValue | undefined): string | undefined {
  return typeof value === "string" ? value : undefined;
}

// A kept compaction's resume metadata as read: none where the line carries none.
function keptResume(kept: JsonValue | undefined): ResumeMetadata | undefined {
  if (!isJsonObject(kept)) return undefined;

  return {
    lastStartedTurnId: stringOr(kept.last_started_turn_id),
    attributionTurnId: isJsonObject(kept.turn_attribution)
      ? stringOr(kept.turn_attribution.turn_id)
      : undefined,
    previousTurnSettings: isJsonObject(kept.previous_turn_settings)
      ? settingsOf(stringOr(kept.previous_turn_settings.model), kept.previous_turn_settings)
      : undefined,
  };
}

// The settings a `previous_turn_settings` object names under `model`: the model and the compaction compatibility
// hash beside it (`PreviousTurnSettings` in codex_history); none where the model is none.
function settingsOf(
  model: string | undefined,
  settings: JsonObject,
): PreviousTurnSettings | undefined {
  return model === undefined ? undefined : { model, compHash: stringOr(settings.comp_hash) };
}

/** The compaction compatibility hash the asked model's turn contexts carry: the profile's turn context exemplar's (`comp_hash`, write.ts copies the exemplar's payload). */
export function exemplarCompHash(profile: Profile): string | undefined {
  const payload = exemplarOf(profile, "turn_context").payload;

  return isJsonObject(payload) ? stringOr(payload.comp_hash) : undefined;
}

// A fresh compaction's resume metadata as the writer settles the compacted exemplar's (write.ts, settleResume):
// the turn context after it as the running turn, the attribution naming it too where the exemplar carries one,
// and the model of the turn context before it, else the trajectory's, where it carries settings.
function freshResume(
  profile: Profile,
  next: string | undefined,
  previous: string | undefined,
): ResumeMetadata {
  const payload = exemplarOf(profile, "compacted").payload;
  const exemplar = isJsonObject(payload) ? payload.resume_metadata : undefined;
  const shape = isJsonObject(exemplar) ? exemplar : {};

  return {
    lastStartedTurnId: next,
    attributionTurnId: isJsonObject(shape.turn_attribution) ? next : undefined,
    // The writer settles the model alone; the hash stays the exemplar's (write.ts resumeMetadata).
    previousTurnSettings: isJsonObject(shape.previous_turn_settings)
      ? settingsOf(previous, shape.previous_turn_settings)
      : undefined,
  };
}

// The turn id a planned turn context is written under: a kept one's own; a fresh one's is minted at the write
// (write.ts, placeTurnContext), so it equals no kept event's, which is all the replay compares it for.
function plannedTurnId(line: PlannedLine): string | undefined {
  if (line.kind === "context" && line.line.type === "turn_context")
    return line.line.payload.turn_id;

  return `fresh:${line.order}`;
}

// The plan's item lines bound to the items the builder renders for them: a step's item lines come in the
// builder's order (its items, then its outputs), since the planner lays them so and a kept step keeps its file
// order or is placed whole.
function itemsByLine(laid: Laid, ids: StepIds): Map<PlannedLine, ReplayedItem> {
  const bound = new Map<PlannedLine, ReplayedItem>();
  for (const [position, lines] of laid.plan.byStep.entries()) {
    const step = laid.trajectory.steps[position] as AdmittedStep;
    if (step.compaction !== undefined) continue;

    const own = lines.filter((line) => line.kind === "item");
    const built = stepItems(ids, step, laid.builder);
    if (own.length !== built.length) {
      throw new Error(
        `step ${position} plans ${own.length} item lines and builds ${built.length} items`,
      );
    }
    for (const [index, line] of own.entries()) bound.set(line, built[index] as ReplayedItem);
  }

  return bound;
}

// A kept context line in Codex's reading: an event, a turn context under its settled model, a world line, or a
// usage record.
function contextReplayItem(
  line: Extract<PlannedLine, { kind: "context" }>,
  settling: Settling,
): ReplayItem {
  const entry = line.line;
  if (entry.type === "event_msg") {
    return {
      kind: "event",
      type: entry.payload.type,
      payload: entry.payload as unknown as JsonObject,
    };
  }
  if (entry.type === "turn_context") {
    const { turn_id: turnId, model, comp_hash: compHash } = entry.payload;

    return {
      kind: "turn_context",
      turnId,
      model: settledTurnModel(model, settling.readModel, line === settling.last, settling.model),
      compHash: stringOr(compHash ?? undefined),
    };
  }
  if (entry.type === "world_state") return { kind: "world_state", line: entry };

  return { kind: "token_usage" };
}

// A compaction in Codex's reading: its replacement history, its place in the window chain (write.ts
// settleWindows), its window's id (a fresh one minted) and its resume metadata, settled from the turn context after
// it and the model of the one before it.
function compactedReplayItem(
  step: Step,
  replacement: readonly ReplayedItem[],
  windows: number,
  next: PlannedLine | undefined,
  turnModel: string | undefined,
  settling: Settling,
): ReplayItem {
  const payload = extensionOf<CompactionExtension>(step)?.compacted?.payload as
    | JsonObject
    | undefined;
  const nextTurnId = next === undefined ? undefined : plannedTurnId(next);

  return {
    kind: "compacted",
    replacement,
    windowNumber: windows,
    windowId: payload === undefined ? v7() : payload.window_id,
    resume:
      payload === undefined
        ? freshResume(settling.profile, nextTurnId, turnModel)
        : keptResume(payload.resume_metadata),
  };
}

// A header in Codex's reading: Codex prepends the resumed file's header to a lineage's lines (model_context.rs;
// read.ts reads it so), so every header names the kept record's window, its own or none; a fresh header is
// minted one (write.ts freshMeta).
function headerReplayItem(kept: TrajectoryExtension | undefined): ReplayItem {
  if (kept === undefined) return { kind: "session_meta", windowId: v7() };

  const window = kept.rollout.meta.payload.context_window;

  return { kind: "session_meta", windowId: isJsonObject(window) ? window.window_id : undefined };
}

// One planned line in Codex's reading: a header with the first window it names (a fresh file's minted, write.ts
// freshMeta), a kept context line, a fresh turn context under the trajectory's model, an item bound to the item
// built for it, a usage record, or a compaction.
function replayLine(line: PlannedLine, index: number, laying: Laying): ReplayItem {
  const { laid, settling } = laying;
  if (line.kind === "session_meta") return headerReplayItem(laid.kept);
  if (line.kind === "context") {
    const item = contextReplayItem(line, settling);
    if (item.kind === "turn_context") laying.turnModel = item.model;

    return item;
  }
  if (line.kind === "turn_context") {
    laying.turnModel = laid.model;

    return {
      kind: "turn_context",
      turnId: plannedTurnId(line),
      model: laid.model,
      compHash: exemplarCompHash(laid.profile),
    };
  }
  if (line.kind === "item") {
    const entry = laying.bound.get(line);
    if (entry === undefined) throw new Error("a planned item line has no item built for it");

    return isRetainedDelivery(entry)
      ? { kind: "retained_context" }
      : { kind: "response_item", entry };
  }
  if (line.kind === "usage") return { kind: "token_usage" };

  const step = laid.trajectory.steps[line.step] as Step;
  const next = laid.plan.lines.slice(index + 1).find(isTurnContextLine);
  laying.windows += 1;

  return compactedReplayItem(
    step,
    laying.replacements.get(step) ?? [],
    laying.windows,
    next,
    laying.turnModel,
    settling,
  );
}

// The plan's lines in Codex's reading (replay.ts), in file order.
function replayItemsOf(laid: Laid): ReplayItem[] {
  const turnContexts = laid.plan.lines.filter(isTurnContextLine);
  const ids = stepIdsOf(laid.trajectory);
  const laying: Laying = {
    laid,
    bound: itemsByLine(laid, ids),
    replacements: replacementsOf(laid.trajectory, laid.builder, ids),
    settling: {
      model: laid.model,
      readModel: turnContexts
        .flatMap((line) =>
          line.kind === "context" && line.line.type === "turn_context"
            ? [line.line.payload.model]
            : [],
        )
        .at(-1),
      last: turnContexts.at(-1),
      profile: laid.profile,
    },
    windows: 0,
    turnModel: laid.model,
  };

  return laid.plan.lines.map((line, index) => replayLine(line, index, laying));
}

/**
 * The session_meta the writer lays for the thread, read once for its identity, its source and the replay mode:
 * the kept rollout's header, a fresh thread's the exemplar's payload (write.ts freshMeta), refused as the writer
 * refuses an exemplar without one.
 */
export function laidMetaOf(kept: TrajectoryExtension | undefined, profile: Profile): LaidMeta {
  return kept === undefined
    ? exemplarPayload(profile, "session_meta")
    : { ...kept.rollout.meta.payload };
}

/** Codex's reading of the file the write lays, under the mode its header names: a kept header's own, legacy where it names none (`ThreadHistoryMode`'s default), the exemplar's for a fresh header. */
export function replayOf(laid: Laid): Reconstruction {
  return reconstructRollout(replayItemsOf(laid), laid.meta.history_mode === PAGINATED);
}
