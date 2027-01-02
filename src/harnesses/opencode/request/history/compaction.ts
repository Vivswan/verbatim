// The compaction due at the turn or asked for, following 2.7.0's own rules (compaction.ts): the ceiling, the
// fit beside the summary prompt, the kept tail, and the turn's plan that chooses between the plain turn and
// the compaction's request.

import { buildPrompt, calculateCeiling, type Estimate } from "@opencode/core/session/compaction";
import { outputLimit, WINDOW_HEADROOM } from "@opencode/core/session/model-request";
import { estimate as estimateTokens } from "@opencode/core/util/token";
import { type FilledProfile, fillText } from "../../../../profile/measure/slots.ts";
import type { SlotValues } from "../../../../profile/store/records.ts";
import type { Origin, History as TurnHistory } from "../../../../request/records.ts";
import { fieldPath, type JsonObject } from "../../../../shared/json.ts";
import type { Turn } from "../../../contract/records/records.ts";
import { PIN } from "../../harness/provider.ts";
import { CONTEXT_LIMIT, refusal } from "../../harness/records.ts";
import type { AdmittedStep } from "../../session/admitted.ts";
import { slotSite } from "../derive/slots.ts";
import type { Cloned } from "../wire/wire.ts";
import {
  type Entry,
  entriesSince,
  estimateEntries,
  estimateFrame,
  type Frame,
  frameOf,
  type History,
  idleRowsOf,
  keptStart,
  keptText,
  LEGACY_HEADING,
  PARAGRAPH_BREAK,
  type PromptSize,
  preparedEntries,
  promptSize,
  type Rendered,
  type Sizing,
  type StepRows,
  stepPath,
  turnRow,
} from "./history.ts";
import { type Built, prepared, rowsBuilt, textBuilt, userBuilt } from "./render.ts";

// What the predicted date notice is rendered from: a block the harness puts in before the turn's prompt.
const NOTICE_ORIGIN: Origin = { from: "injected", kind: "instructions-updated" };

const RESERVE_MIN = 16_000;

const SUMMARY_OUTPUT_FLOOR = 32_000;

const NUDGE =
  "The previous response did not fill in the required summary template. Do not call tools. Return the summary as text using the exact section headings from the template.";

// The ceiling the harness compacts at, the package's own over the pinned limits under no configured buffer, which
// the pin never sets (compaction.ts calculateCeiling).
function ceilingOf(): number {
  return calculateCeiling(PIN.limit, undefined);
}

// The largest summary request that leaves the reply its room (compaction.ts summaryRoom), the reply sized as the
// compaction request asks: the output limit, within the room the ceiling leaves (model-request.ts outputLimit).
// The count it is fitted to stops at the summary's own room, so a small buffer never becomes the summary's output
// limit (compaction.ts prepare); at the probe's window the ceiling is that room already. A body carrying no output
// limit sizes the reply at the reserve (summaryRoom's default), so the room is the ceiling's: the openai plug-in's
// session hooks drop the limit from every request under its entry (plugin/provider/openai.ts omitOutputLimit),
// and the probe measured the kept tail cut there at a count the github-copilot entry keeps whole.
function summaryRoomOf(window: number, cap: number, limited: boolean): number {
  if (!limited) return Math.max(0, window - RESERVE_MIN);

  const measured = Math.min(cap, Math.max(0, window - RESERVE_MIN));
  const output = outputLimit(PIN.limit, { measured, estimated: 0 });

  return Math.max(0, window - Math.min(RESERVE_MIN, output));
}

/**
 * What a compaction request is built from: the rendered context, the rows behind it, the boundary's index, the
 * entries since it, the turn's own included when the turn itself is compacting, and whether the compaction body
 * carries an output limit.
 */
interface CompactionInput {
  readonly rendered: readonly Rendered[];
  readonly rows: StepRows;
  readonly from: number;
  readonly entries: readonly Entry[];
  readonly sizing: Sizing;
  readonly size: PromptSize;
  readonly frame: Frame;
  readonly limited: boolean;
}

/** A compaction request's messages, and the size the harness fits its output limit to (compaction.ts deliver, fitOutput). */
interface CompactionPlan {
  readonly messages: Built[];
  readonly sized: Estimate;
}

/**
 * The compaction request's history (compaction.ts deliver): the whole, while its size fits beside the prompt
 * and one nudge; else the part before the kept tail, while its estimate fits the ceiling; the harness sends
 * anything larger as text, which no probe measured. The media bound runs over the whole before the tail is cut
 * (prepare, withoutTail), and the tail starts at the kept step's own message. The whole is sized by the count that
 * decided to compact where that count stands for this request, else by its own estimate; a shorter history by its
 * own.
 *
 * @throws {Error} the history before the tail estimates past the ceiling
 */
function compactionHistory(input: CompactionInput, prompt: string): CompactionPlan {
  const { rendered, rows, from, entries, size, frame, sizing, limited } = input;
  const window = CONTEXT_LIMIT;
  const cap = ceilingOf();
  const overhead = estimateTokens(prompt) + estimateTokens(NUDGE);
  const bounded = preparedEntries(rendered, sizing.takes);
  const estimated = estimateFrame(sizing, frame) + estimateEntries(bounded);
  const whole = size.matching ? size.measured + size.estimated : estimated;
  if (whole <= Math.max(cap, summaryRoomOf(window, cap, limited)) - overhead) {
    return {
      messages: bounded.map((entry) => entry.built),
      sized: size.matching ? size : { measured: 0, estimated },
    };
  }

  const previousKept = from >= 0 && keptText(rows, from) !== "";
  const keep = entries[keptStart(entries, previousKept)];
  // The tail is cut before the kept step's own message (compaction.ts withoutTail); a step that renders none, a
  // switch row's note standing for none, leaves the history uncut.
  const cut =
    keep === undefined
      ? -1
      : bounded.findIndex(
          (entry) => entry.step === keep.step && (entry.kind === "own" || entry.kind === "reply"),
        );
  const history = cut < 0 ? bounded : bounded.slice(0, cut);
  const shorter = estimateFrame(sizing, frame) + estimateEntries(history);
  if (shorter <= cap - overhead) {
    return {
      messages: history.map((entry) => entry.built),
      sized: { measured: 0, estimated: shorter },
    };
  }

  throw refusal(
    fieldPath("steps"),
    "the history before the kept tail estimates past the compaction's ceiling, so the harness sends it as text; that rendering is unmeasured",
  );
}

/**
 * The compaction request's messages: the history by the harness's fit, then the prompt, which asks for an update
 * over a checkpoint and counts in the size the output limit is fitted to.
 *
 * @throws {Error} nothing since the latest checkpoint has a text to summarize, so the harness makes no call
 */
function compactionMessages(
  input: CompactionInput,
  profiles: FilledProfile,
  slots: SlotValues,
): CompactionPlan {
  const { rows, from, entries } = input;
  if (entries.length === 0) {
    throw refusal(
      from >= 0 ? stepPath(from) : fieldPath("steps"),
      from >= 0
        ? "the history ends on this completed compaction; the harness makes no compaction call for it"
        : "the history holds nothing to summarize; the harness makes no compaction call for it",
    );
  }

  const prompt = compactionPrompt(
    profiles,
    from >= 0,
    (rows.steps[from]?.step.compaction?.summary ?? "").includes(LEGACY_HEADING),
    slots,
  );
  const { messages, sized } = compactionHistory(input, prompt);

  return {
    messages: [...messages, textBuilt(prompt, { from: "turn" })],
    sized: { ...sized, estimated: sized.estimated + estimateTokens(prompt) },
  };
}

/**
 * The compaction prompt: the profile's, or, once the history holds a checkpoint, the harness's update paragraphs
 * in place of the profile prompt's first paragraph, as the probe saw it sent over a written checkpoint; over a
 * checkpoint whose summary carries the earlier template's heading, the rewrite paragraph follows the opening
 * (compaction.ts buildPrompt), which no probe measured. The paragraph is cut in the marked prompt and the rest
 * filled, as every piece of the profile's own text is.
 */
function compactionPrompt(
  profiles: FilledProfile,
  overCheckpoint: boolean,
  legacy: boolean,
  slots: SlotValues,
): string {
  if (!overCheckpoint) return profiles.filled.wrapping.compaction_prompt;

  const marked = profiles.marked.wrapping.compaction_prompt;
  const tail = marked.indexOf(PARAGRAPH_BREAK);

  return `${updatePreamble(legacy)}${tail === -1 ? "" : fillText(marked.slice(tail), slots, slotSite)}`;
}

// The update prompt's own paragraphs, the package's (compaction.ts buildPrompt) less the tail it shares with the
// fresh prompt, which the profile's measured prompt carries from its second paragraph on.
function updatePreamble(legacy: boolean): string {
  const fresh = buildPrompt(false);
  const shared = fresh.slice(fresh.indexOf(PARAGRAPH_BREAK));
  const update = buildPrompt(true, legacy);

  return update.slice(0, update.length - shared.length);
}

/** What a turn's history is decided from: the rendered steps and the rows behind them, the turn, the live body of its kind and the compaction body's maker, the counted response's reading, and the profile as built beside its fill, with the slot values. */
interface TurnInput {
  readonly history: History;
  readonly rows: StepRows;
  readonly sizing: Sizing;
  readonly turn: Turn;
  readonly live: Cloned;
  readonly compact: () => Cloned;
  readonly matching: (from: number) => boolean;
  readonly profiles: FilledProfile;
  readonly slots: SlotValues;
  /** The date notice row the runner stores before a user turn's prompt, where the turn's day is not the epoch's (dateNotice). */
  readonly notice: JsonObject | undefined;
  readonly asked: TurnHistory;
}

/**
 * The continuous history's refusal of a compaction, by name: the process it is measured on was fed plain turns before
 * any compaction, so a compaction turn, a trajectory holding a compaction, or a user turn due past the ceiling (`due`)
 * runs under the resumed history or live.
 */
export function refuseContinuousCompaction(
  asked: TurnHistory,
  turn: Turn,
  steps: readonly AdmittedStep[],
  due = false,
): void {
  if (asked !== "continuous") return;
  if (turn.type === "user" && !due && steps.every((entry) => entry.kind !== "compaction")) return;

  throw new Error(
    "the continuous history is measured on one process fed plain turns before any compaction, so a compaction at the turn, or a trajectory holding one, runs under --history resumed, or run with --live",
  );
}

/** What a turn sends: the live body it clones, its messages within the media bound, and the output limit fitted to the prompt. */
interface TurnPlan {
  readonly chosen: Cloned;
  readonly history: Built[];
  readonly maxTokens: number | undefined;
}

// The live body a turn clones and the messages it sends, the media bound (boundMedia) over each: a user turn under
// the ceiling sends the history and the turn, its output limit fitted to the prompt with the window's headroom
// (session/model-request.ts outputLimit, WINDOW_HEADROOM); one whose prompt reached the ceiling opens with the
// harness's own compaction (runner/llm.ts runStep), as a compaction turn does, the limit fitted to the request it
// sends with the summary's floor (compaction.ts fitOutput).
export function turnHistory(input: TurnInput): TurnPlan {
  const { history, rows, sizing, turn, live, profiles, slots } = input;
  const { loaded, rendered, boundary } = history;
  const from = boundary?.index ?? -1;
  const row = turn.type === "user" ? turnRow(turn.text) : undefined;
  const turnBuilt = row === undefined ? undefined : userBuilt(row, { from: "turn" }, sizing.replay);
  const notice = idleRowsOf(input.notice === undefined ? [] : [input.notice], undefined);
  const noted = rowsBuilt(notice, sizing.replay.model, sizing.replay.pinned, {
    fixed: NOTICE_ORIGIN,
  });
  const own = rows.steps.length;
  const context: readonly Rendered[] = [
    ...rendered,
    ...noted.map((built) => ({ step: own, built, kind: "note" }) as const),
    ...(turnBuilt === undefined ? [] : [{ step: own, built: turnBuilt, kind: "own" } as const]),
  ];
  const stored = [...loaded, ...notice, ...(row === undefined ? [] : [row])];
  const size = promptSize(sizing, stored, frameOf(live), input.matching(from));
  // A replayed window counts as nothing the provider measured, so a compaction waits for a response counted after
  // it (compaction.ts due).
  const countable = boundary?.native !== true || size.measured > 0;
  const due = countable && size.measured + size.estimated >= ceilingOf();
  refuseContinuousCompaction(input.asked, turn, rows.steps, due);
  if (turn.type === "user" && !due) {
    return {
      chosen: live,
      history: prepared(
        context.map((entry) => entry.built),
        sizing.takes,
      ),
      maxTokens:
        live.request.params.max_tokens === undefined
          ? undefined
          : outputLimit(PIN.limit, size, WINDOW_HEADROOM),
    };
  }

  // The compaction request is sized by the compaction body's own prompt and tools (compaction.ts prepare), its
  // fit by whether that body carries an output limit (summaryRoomOf).
  const chosen = turn.type === "user" ? input.compact() : live;
  const entries = entriesSince(rows, from, row);
  const plan = compactionMessages(
    {
      rendered: context,
      rows,
      from,
      entries,
      sizing,
      size,
      frame: frameOf(chosen),
      limited: chosen.request.params.max_tokens !== undefined,
    },
    profiles,
    slots,
  );

  return {
    chosen,
    history: plan.messages,
    maxTokens: fitOutput(chosen.request.params.max_tokens, plan.sized),
  };
}

// A compaction's output limit (compaction.ts fitOutput, which the package does not export): the prepared limit the
// live body asks, lowered to the room the request it sends leaves by the package's own outputLimit over the pinned
// limits, with the same margin a user turn gets, or up to the summary's floor of the room without the margin.
function fitOutput(current: number | undefined, size: Estimate): number | undefined {
  if (current === undefined) return undefined;
  const total = { measured: size.measured + size.estimated, estimated: 0 };
  const floor = Math.min(SUMMARY_OUTPUT_FLOOR, outputLimit(PIN.limit, total));

  return Math.min(current, Math.max(outputLimit(PIN.limit, size), floor));
}
