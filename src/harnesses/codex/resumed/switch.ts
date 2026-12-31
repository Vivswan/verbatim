// The model switch Codex announces on a thread resumed under another model than its turns ran under: the
// developer block of `model.rs`'s ModelSwitchInstructions, the asked model's base instructions under a fixed
// preamble, measured on 0.179.0 on sessions the writer wrote, under both routes. request/derive.ts places it
// after the tool catalog's updates and before the blocks, an item of its own behind a context reference and the
// head of the first context's developer item otherwise; a pre-turn compaction carries none, the turn after it
// announces. The settings the thread ran under come from the replay (replay.ts, `previous_turn_settings`).

import type { Profile } from "../../../profile/store/records.ts";
import type { JsonObject } from "../../../shared/json.ts";
import type { Turn } from "../../contract/records/records.ts";
import { type BaseInstructionsProvenance, MODEL_SWITCH_KIND } from "../harness/records.ts";
import type { OriginatedItem } from "../request/wire.ts";
import { trimTrailingWhiteSpace, trimWhiteSpace } from "../store/util.ts";
import { exemplarCompHash } from "./laid.ts";
import { isModelSwitchText, MODEL_SWITCH_MARKERS, type PreviousTurnSettings } from "./replay.ts";
import { type Block, retainsFragment } from "./updates.ts";

// The preamble Codex puts before the asked model's instructions (`model_switch_instructions.rs`).
const MODEL_SWITCH_PREAMBLE =
  "The user was previously using a different model. Please continue the conversation according to the following instructions:";

// What a stored world's refusal names as the reading that switched.
const SETTINGS_READING = "the previous turn's settings name";
const RETAINED_READING = "the stored world's retained switch names";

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

/** What the announcement is judged on: the model the section announces against, whether a stored world stands behind the turn, and the asked model's base instructions. */
interface Resumed {
  readonly announced: string | undefined;
  readonly stored: boolean;
  readonly instructions: string;
}

// A stored world under a switch, by the reading that saw it: what Codex re-sends of its other sections is
// unmeasured.
function storedWorldRefusal(reading: string, previous: string, model: string): Error {
  return new Error(
    `${reading} the model ${previous} and this turn ${model}; what Codex re-sends of a stored world under the switch is unmeasured, so use --live`,
  );
}

/**
 * The switch block for `model`, or none where the thread ran under it, names no model, or Codex announces nothing.
 * Measured on 0.179.0 on sessions the writer wrote:
 *   a user turn behind a context reference    -> an item of its own after the catalog's updates
 *   the first context, plain route, user turn -> the text heads the first developer item
 *   the first context, lite route             -> the base item reasserted, no announcement
 *   a pre-turn compaction                     -> none; the turn after it, a first context, announces
 *
 * @throws {Error} a stored world where the announced model is another than the asked one (storedWorldRefusal)
 */
function modelSwitchBlock(resumed: Resumed, model: string): Block | undefined {
  const { announced } = resumed;
  if (announced === undefined || announced === model) return undefined;
  if (resumed.stored) throw storedWorldRefusal(RETAINED_READING, announced, model);
  if (resumed.instructions === "") return undefined;
  const [open, close] = MODEL_SWITCH_MARKERS;

  return {
    kind: MODEL_SWITCH_KIND,
    text: `${open}\n${MODEL_SWITCH_PREAMBLE}\n\n${resumed.instructions}\n${close}`,
  };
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

// Before a turn Codex compacts under the previous model where the previous turn's settings name a compaction
// compatibility hash other than the asked model's, whatever the count, or where they name another model and the
// count has reached the limit, the switch going to a smaller window (`maybe_run_previous_model_inline_compact`,
// turn.rs; which window held the count no profile tells). Either runs under both announcement modes and is
// refused by name, no profile carrying the previous model's request.
function refuseCompactionUnderPrevious(
  settings: PreviousTurnSettings,
  model: string,
  compHash: string | undefined,
  turn: Turn,
): void {
  if (settings.compHash !== undefined && compHash !== undefined && settings.compHash !== compHash) {
    throw new Error(
      `the thread's last turn ran under the compaction compatibility hash ${settings.compHash} and the model ${model} carries ${compHash}; ` +
        `Codex compacts under the previous model ${settings.model} before the turn, a request no profile carries, so use --live`,
    );
  }
  if (turn.type === "compact" && settings.model !== model) {
    throw new Error(
      `the thread ran under the model ${settings.model} and this turn names ${model}, and the context Codex counts has reached the limit; ` +
        "whether the previous model's window held it decides which compaction Codex runs, and no profile carries that window, so use --live",
    );
  }
}

/** What the switch is judged on: the laid header's provenance, the model section's mode, the stored world and whether a context reference stands, the surviving history, the replay's settings, the prompt copy, and the asked base text. */
interface SwitchSources {
  readonly provenance: BaseInstructionsProvenance | undefined;
  readonly incremental: boolean;
  readonly stored: JsonObject | undefined;
  readonly reference: boolean;
  readonly history: readonly OriginatedItem[];
  readonly settings: PreviousTurnSettings | undefined;
  readonly prompt: string;
  readonly base: string;
}

/**
 * The switch block of the turn, or none (modelSwitchBlock). The settings the thread ran under are judged on every
 * turn, under either mode, since Codex restores the persisted ones and a `--model` naming another announces the
 * switch, or refuses where the announcement is unmeasured; an incremental window keeps its own base and announces
 * none of its own.
 *
 * @throws {Error} a compaction Codex runs under the previous model (refuseCompactionUnderPrevious), or a stored
 *   world under a switch, by the settings' reading or the announced one (storedWorldRefusal), each by name
 */
export function switchedBlock(
  profile: Profile,
  sources: SwitchSources,
  model: string,
  turn: Turn,
): Block | undefined {
  const { settings, base } = sources;
  // Codex compares the two hashes only where both stand (turn.rs L1772-1799), so the asked model's, which the
  // turn context exemplar alone carries, is read only where the restored previous settings carry one (a kept
  // turn context's, a fresh one's from the exemplar, a compaction's); an exemplar without a payload then refuses
  // here even where the write copies a kept context, since the derive has no other source for it.
  if (settings !== undefined) {
    const compHash = settings.compHash === undefined ? undefined : exemplarCompHash(profile);
    refuseCompactionUnderPrevious(settings, model, compHash, turn);
  }
  if (sources.stored !== undefined && settings !== undefined && settings.model !== model) {
    throw storedWorldRefusal(SETTINGS_READING, settings.model, model);
  }
  if (sources.incremental) return undefined;
  const announced = announcedAgainst(
    sources.stored,
    sources.reference,
    sources.history,
    settings?.model ?? provenanceModel(sources.provenance, sources.prompt, base),
  );

  return modelSwitchBlock(
    { announced, stored: sources.stored !== undefined, instructions: base },
    model,
  );
}
