// The model section of a resumed turn, and the compaction Codex runs under the previous model before some
// switches, decided here and composed in request/derive.ts. An ordinary window announces another model than its
// turns ran under in a `<model_switch>` developer item (`model.rs`, ModelSwitchInstructions): the asked model's
// base instructions under a fixed preamble. An incremental window sends a `<model_instructions>` item
// (ModelInstructions) where its stored pair moved: the asked model's name where the name changed, the replacement
// text where the instructions' hash did. request/derive.ts places either after the tool catalog's updates and
// before the blocks, an item of its own behind a context reference and the head of the first context's developer
// item otherwise; a pre-turn compaction carries none, the turn after it announces. The settings the thread ran
// under come from the replay (replay.ts, `previous_turn_settings`).

import { Schema } from "effect";
import type { JsonObject } from "../../../shared/json.ts";
import {
  type BaseInstructionsProvenance,
  MODEL_INSTRUCTIONS_KIND,
  MODEL_SWITCH_KIND,
} from "../harness/records.ts";
import type { CountedContext } from "../request/settings.ts";
import type { OriginatedItem } from "../request/wire.ts";
import { trimTrailingWhiteSpace, trimWhiteSpace } from "../store/util.ts";
import { isModelSwitchText, MODEL_SWITCH_MARKERS, type PreviousTurnSettings } from "./replay.ts";
import { type Block, fragmentHash, retainsFragment } from "./updates.ts";

// The preamble Codex puts before the asked model's instructions (`model_switch_instructions.rs`).
const MODEL_SWITCH_PREAMBLE =
  "The user was previously using a different model. Please continue the conversation according to the following instructions:";

// The incremental window's item (`model_instructions.rs`): its markers, and the notice before a replacement text
// or in place of an emptied one.
const MODEL_INSTRUCTIONS_MARKERS = ["<model_instructions>", "</model_instructions>"] as const;
const REPLACEMENT_NOTICE = "The following instructions replace the previous base instructions:";
const REMOVAL_NOTICE =
  "The previous base instructions no longer apply. No replacement base instructions are active.";

// The headings of the checklist-tool sections Codex's own prompts carry (`without_update_plan_instructions`,
// prompts/src/update_plan_instructions.rs), each omitted up to the next `#` or `##` heading; `## Planning` only
// where its body names the tool.
const CHECKLIST_HEADINGS: ReadonlySet<string> = new Set([
  "## Planning",
  "## `update_plan`",
  "## Plan tool",
  "## Plan Mode vs update_plan tool",
]);
const PLANNING_HEADING = "## Planning";
const PLANNING_TOOL_LINES = [
  "You have access to an `update_plan` tool",
  "When `update_plan` is available, follow this section",
];
const PROGRESS_VISIBILITY = "Progress visibility:";
const PROGRESS_VISIBILITY_TOOL = "If update_plan is available";
const CHECKLIST_ITEMS = ["- Use the plan tool ", "- If you create a checklist or task list,"];

/** The stored model section as a window wrote it (`ModelInstructionsSnapshot`): the plain string of an ordinary window, or the pair of an incremental one. */
const StoredModel = Schema.Union([
  Schema.String,
  Schema.Struct({ model: Schema.String, instructions: Schema.String }),
]);
const isStoredModel = Schema.is(StoredModel);
type StoredModel = typeof StoredModel.Type;

/**
 * What the model section is judged on: the laid header's provenance, the mode (incremental or ordinary), the stored
 * world and whether a context reference stands, the surviving history, the replay's settings, the thread's prompt
 * copy, the asked base text, the text an incremental window hashes, and the suppress switch.
 */
interface SwitchSources {
  readonly provenance: BaseInstructionsProvenance | undefined;
  readonly incremental: boolean;
  readonly stored: JsonObject | undefined;
  readonly reference: boolean;
  readonly history: readonly OriginatedItem[];
  readonly settings: PreviousTurnSettings | undefined;
  readonly prompt: string;
  readonly base: string;
  readonly incrementalInstructions: string;
  readonly suppress: boolean;
}

// Where a checklist-tool section opened at `index` ends (the next `#` or `##` heading, else the text's end), or
// none where the line opens no such section; `## Planning` opens one only where its body names the tool.
function checklistSectionEnd(lines: readonly string[], index: number): number | undefined {
  const line = trimTrailingWhiteSpace(lines[index] as string);
  if (!CHECKLIST_HEADINGS.has(line)) return undefined;
  let end = index + 1;
  while (end < lines.length && !/^##? /.test(lines[end] as string)) end += 1;
  const body = lines.slice(index, end);
  const checklist =
    line !== PLANNING_HEADING ||
    body.some((text) => PLANNING_TOOL_LINES.some((prefix) => text.startsWith(prefix)));

  return checklist ? end : undefined;
}

// Where the two-line progress-visibility note opened at `index` ends, the blank line after it included, or none.
function progressNoteEnd(lines: readonly string[], index: number): number | undefined {
  if (trimTrailingWhiteSpace(lines[index] as string) !== PROGRESS_VISIBILITY) return undefined;
  if (lines[index + 1]?.startsWith(PROGRESS_VISIBILITY_TOOL) !== true) return undefined;

  const blank = lines[index + 2];

  return blank !== undefined && trimWhiteSpace(blank) === "" ? index + 3 : index + 2;
}

// Where a checklist list item opened at `index` ends, its indented continuations included, or none.
function checklistItemEnd(lines: readonly string[], index: number): number | undefined {
  const line = trimTrailingWhiteSpace(lines[index] as string);
  if (!CHECKLIST_ITEMS.some((prefix) => line.startsWith(prefix))) return undefined;
  let end = index + 1;
  while (end < lines.length && /^[ \t]/.test(lines[end] as string)) end += 1;

  return end;
}

/**
 * Codex's own prompt text without its checklist-tool guidance, as `without_update_plan_instructions` renders it
 * under the default configuration (the `update_plan` tool off, no model catalog): the checklist sections, the
 * two-line progress-visibility note with the blank line after it, and the two list items with their indented
 * continuations. The request copies a model-provenance header in this form (`get_prompt_base_instructions`,
 * session/mod.rs; derive.ts), and Codex renders the current model's instructions in it
 * (`render_current_instructions`, world_state.rs), so the live base item carries it already.
 */
export function withoutUpdatePlanInstructions(instructions: string): string {
  const lines = instructions.split(/(?<=\n)/);
  const rendered: string[] = [];
  let index = 0;
  while (index < lines.length) {
    const skipped =
      checklistSectionEnd(lines, index) ??
      progressNoteEnd(lines, index) ??
      checklistItemEnd(lines, index);
    if (skipped === undefined) rendered.push(lines[index] as string);
    index = skipped ?? index + 1;
  }

  return rendered.join("");
}

// With no settings restored, Codex takes the header's provenance model for the previous one where the thread's
// prompt copy differs from the asked model's rendered instructions (`world_state.rs`), each already without the
// checklist-tool guidance: a header Codex wrote under a model's own text, resumed on a thread whose text moved.
//
// The written header's provenance is the laid header's (the kept one's, or the exemplar's shape around a text the
// kept header lacks; write.ts laidHeader).
function provenanceModel(
  provenance: BaseInstructionsProvenance | undefined,
  prompt: string,
  asked: string,
): string | undefined {
  if (provenance?.type !== "model") return undefined;

  return prompt === asked ? undefined : provenance.model;
}

// The model an ordinary window's section announces against (`render_history_diff`, world_state/mod.rs;
// `render_diff`, model.rs): behind a context reference the stored world's plain string, but only beside a retained
// `<model_switch>` developer text in the surviving history; without a reference the full render reads no stored
// section; else the settings Codex restored, else the header's provenance model.
function announcedAgainst(
  stored: JsonObject | undefined,
  reference: boolean,
  history: readonly OriginatedItem[],
  fallback: string | undefined,
): string | undefined {
  const snapshot = reference ? stored?.model : undefined;

  return typeof snapshot === "string" && retainsFragment(history, "developer", isModelSwitchText)
    ? snapshot
    : fallback;
}

/**
 * The ordinary window's block for `model`, or none where the thread ran under it, names no model, or the asked
 * base text is empty (`model.rs`). Measured on 0.179.0 on sessions the writer wrote:
 *   a user turn behind a context reference    -> an item of its own after the catalog's updates
 *   the first context, plain route, user turn -> the text heads the first developer item
 *   the first context, lite route             -> the base item reasserted, no announcement
 *   a pre-turn compaction                     -> none; the turn after it, a first context, announces
 */
function modelSwitchBlock(
  announced: string | undefined,
  model: string,
  instructions: string,
): Block | undefined {
  if (announced === undefined || announced === model || instructions === "") return undefined;
  const [open, close] = MODEL_SWITCH_MARKERS;

  return {
    kind: MODEL_SWITCH_KIND,
    text: `${open}\n${MODEL_SWITCH_PREAMBLE}\n\n${instructions}\n${close}`,
  };
}

// The model section as a stored world keeps it: a string, a pair, or neither (no section, or another shape).
function storedModelOf(stored: JsonObject): StoredModel | undefined {
  const section = stored.model;

  return isStoredModel(section) ? section : undefined;
}

/**
 * The incremental window's item for `model` behind a context reference (`render_diff`, model.rs): against the
 * stored pair the name and the hash each move on their own, against a plain stored string the text moves with the
 * name; none where neither moved. Measured on 0.180.0 on a kept lite rollout resumed under another model, and
 * under its own with the stored hash moved.
 *   the name moved             -> "The current model is <model>." (left out under the suppress switch)
 *   the hash moved, text kept  -> the replacement notice, then the text
 *   the hash moved, text empty -> the removal notice
 *
 * @throws {Error} a stored world keeping no model section Codex can compare while the text is not empty, so it
 *   reasserts the base instructions in a prefix item, unmeasured
 */
function modelInstructionsBlock(
  stored: JsonObject,
  model: string,
  instructions: string,
  suppress: boolean,
): Block | undefined {
  const previous = storedModelOf(stored);
  if (previous === undefined) {
    // No section Codex can compare: it reasserts a non-empty text in a prefix item, nothing for an empty one.
    if (instructions === "") return undefined;

    throw new Error(
      "the stored world keeps no model section Codex can compare, so it reasserts the base instructions in a prefix item of the incremental window, which no fenced run measured; use --live",
    );
  }

  const modelChanged = (typeof previous === "string" ? previous : previous.model) !== model;
  const instructionsChanged =
    typeof previous === "string"
      ? modelChanged
      : previous.instructions !== fragmentHash(instructions);
  const announced = modelChanged && !suppress;
  if (!announced && !instructionsChanged) return undefined;

  const [open, close] = MODEL_INSTRUCTIONS_MARKERS;
  let body = "\n";
  if (announced) body += `The current model is ${model}.\n`;
  if (instructionsChanged) {
    body +=
      instructions === "" ? `${REMOVAL_NOTICE}\n` : `${REPLACEMENT_NOTICE}\n\n${instructions}\n`;
  }

  return { kind: MODEL_INSTRUCTIONS_KIND, text: `${open}${body}${close}` };
}

/**
 * The model section's block of the turn, or none: an ordinary window's switch announcement (modelSwitchBlock), an
 * incremental window's instructions update behind a context reference (modelInstructionsBlock); a window opened
 * anew reasserts its base item instead (request/derive.ts, the prefix) and sends nothing of this kind. A kept
 * rollout's stored world announces as a written session does: every other section diffs against its own snapshot
 * (`render_history_diff`, world_state/mod.rs), measured on 0.180.0 on a kept plain rollout resumed under another
 * model.
 *
 * @throws {Error} an incremental window whose stored world keeps no model section while the text is not empty
 *   (modelInstructionsBlock)
 */
export function switchedBlock(sources: SwitchSources, model: string): Block | undefined {
  const { settings, base, stored } = sources;
  if (sources.incremental) {
    // No stored world behind the reference is refused where the blocks are compared (request/derive.ts).
    return sources.reference && stored !== undefined
      ? modelInstructionsBlock(stored, model, sources.incrementalInstructions, sources.suppress)
      : undefined;
  }

  const announced = announcedAgainst(
    stored,
    sources.reference,
    sources.history,
    settings?.model ?? provenanceModel(sources.provenance, sources.prompt, base),
  );

  return modelSwitchBlock(announced, model, base);
}

/**
 * The compaction Codex runs under the previous model before the turn, or decides on that model's window: the
 * model, the reading that decided it as a refusal names it, and under `window` the asked model's usable window
 * the previous model's is held against.
 */
export type PreviousCompaction =
  | { readonly model: string; readonly reason: "hash"; readonly reading: string }
  | {
      readonly model: string;
      readonly reason: "window";
      readonly reading: string;
      readonly against: bigint;
    };

/**
 * Whether Codex compacts under the previous model before the turn (`maybe_run_previous_model_inline_compact`,
 * turn.rs), or decides it on that model's usable window, which its profile names (request/derive.ts). Measured on
 * 0.180.0 in the fence: a gpt-5.5 thread resumed under gpt-6.3-astra and a gpt-6.2-sol thread past the limit
 * resumed under gpt-6.3-astra each sent the previous model's compaction.
 *   no settings restored                                      -> none
 *   both compaction compatibility hashes known and different  -> the previous model's, whatever the count (`hash`)
 *   the same model                                            -> none
 *   the count past the asked model's limit or usable window   -> the previous model's where its usable window is the
 *                                                                larger, which Codex resolves from its catalog
 *                                                                (turn_context.rs), else the asked model's own (`window`);
 *                                                                none where the asked model names no window, Codex
 *                                                                returning before it compares
 *   else                                                      -> none; a compaction due is the asked model's own
 */
export function previousCompaction(
  settings: PreviousTurnSettings | undefined,
  model: string,
  compHash: string | undefined,
  context: CountedContext,
): PreviousCompaction | undefined {
  if (settings === undefined) return undefined;

  const previous = settings.model;
  if (settings.compHash !== undefined && compHash !== undefined && settings.compHash !== compHash) {
    return {
      model: previous,
      reason: "hash",
      reading:
        `the thread's last turn ran under the compaction compatibility hash ${settings.compHash} and the model ${model} carries ${compHash}; ` +
        `Codex compacts under the previous model ${previous} before the turn`,
    };
  }
  if (previous === model) return undefined;

  const { count, limit, window } = context;
  const reached =
    (limit !== undefined && count > limit) || (window !== undefined && count >= window);
  if (!reached || window === undefined) return undefined;

  return {
    model: previous,
    reason: "window",
    reading:
      `the thread ran under the model ${previous} and this turn names ${model}, with the context Codex counts past the limit; ` +
      `whether Codex compacts under ${previous} first its context window decides`,
    against: window,
  };
}
