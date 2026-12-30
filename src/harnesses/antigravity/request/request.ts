// The next-turn Chat Completions request as agy would send it. The profile arrives with its measured fields filled
// for this request, so its live request is the base: its wire body is parsed, and only what the trajectory and the
// placement decide is recomputed, each by one rule here. The rules are what the probes showed on agy 1.6.5; the
// tests' profile fixture holds the exemplar of each block they produce. A compaction is the `/compact` turn: the
// history behind the compaction body's opening message, that turn, the notice, and agy's summary instruction, both
// taken from the profile's compaction body.

import { Buffer } from "node:buffer";
import { resolve, sep } from "node:path";
import stableStringify from "json-stable-stringify";
import {
  modelOf,
  rootTrajectory,
  stepIdAt,
  UnwritableDocumentError,
} from "../../../atif/document/model.ts";
import type { Action, Step, TrajectoryWithSteps } from "../../../atif/document/records.ts";
import { verbatimExtension } from "../../../atif/document/records.ts";
import { parseTimestamp, textOf } from "../../../atif/document/util.ts";
import { localDate } from "../../../profile/measure/slots.ts";
import {
  ISO_TIMESTAMP,
  spanNamer,
  type UnstableRule,
  UUID_PATTERN,
} from "../../../profile/measure/unstable.ts";
import type { Profile, SlotName, SlotSites, SlotValues } from "../../../profile/store/records.ts";
import { openaiChat } from "../../../request/openai-chat.ts";
import {
  callsOrigin,
  type Extras,
  type Message,
  type Origin,
  originsOf,
  type Request,
  type SystemBlock,
  type ToolCallPart,
  withExtras,
  withOrigins,
} from "../../../request/records.ts";
import { splitExtras } from "../../../request/util.ts";
import type { JsonObject, JsonValue } from "../../../shared/json.ts";
import { isJsonObject } from "../../../shared/json.ts";
import { fieldPath } from "../../contract/paths.ts";
import {
  claimedPath,
  type HomePath,
  type Placement,
  RECORD_KEYS,
  type SessionDocument,
  type Turn,
} from "../../contract/records.ts";
import {
  EXEMPLAR,
  HARNESS_NAME,
  homeOf,
  INJECTED_SYSTEM_MESSAGE,
  modelDisplayOf,
  modelIdOf,
  PROBE_INPUT_TOKENS,
  STEP_STATUS,
  type StoredStep,
  type UserInput,
  UUID_SOURCE,
} from "../harness/records.ts";
import { RENDERING_IDENTITY, storedStepsOf, type WrittenPlace } from "../session/render.ts";
import {
  exemplarRecord,
  keptHeaderOf,
  resultRecordOf,
  writesResultStep,
} from "../session/retained.ts";
import { tokensOf } from "../session/util.ts";
import { conversationIdOf } from "../session/write.ts";
import {
  HOME_PATHS,
  placementSkills,
  rulesBlock,
  type Skill,
  skillRoots,
} from "./customizations.ts";

// The conversation id agy spells twice in its system prompt, and the wall clock it stamps into the new turn's local
// time line (ISO 8601 with the machine's offset) and a resumed turn's restart notice (UTC seconds).
const UNSTABLE_RULES: readonly UnstableRule[] = [
  { pattern: UUID_PATTERN, kind: "conversation-id" },
  ISO_TIMESTAMP,
];
const SKILLS_HEADER = "Available skills:\n";
const SKILLS_CLOSE = "</skills>\n";
const SKILL_LINE = /^- (?<name>.*?) \((?<path>.*?)\): (?<description>.*)$/;
const USER_RULES_SPAN = /<user_rules>\n[\s\S]*?<\/user_rules>\n/;
const SYSTEM_MESSAGE_PREAMBLE =
  "The following is a <SYSTEM_MESSAGE> not actually sent by the user. It is provided by the system as important information to pay attention to.\n\n";
const RESUME_NOTICE =
  "[Notice] All your subagents and background tasks have been stopped due to server restart. If you want a subagent to continue working, it needs to be revived by sending it a new message. If resuming work, please check on status and restart as needed.";
const CONTEXT_SUMMARY_HEAD =
  "<CONTEXT_SUMMARY>\nThe following is a summary of the conversation history that has been truncated to fit within the context window:\n\n";
const CONTEXT_SUMMARY_REQUESTS =
  "# User Requests\nThe following were the most recent user requests in chronological order:\n";
const CONTEXT_SUMMARY_TAIL =
  "# Conversation Logs\n" +
  "Start with the compact transcript; if a step has `truncated_fields`, read only that specific line in `transcript_full.jsonl`:\n" +
  "- `<appDataDir>/brain/<conversation-id>/.system_generated/logs/transcript.jsonl`\n" +
  "- `<appDataDir>/brain/<conversation-id>/.system_generated/logs/transcript_full.jsonl`\n" +
  "</CONTEXT_SUMMARY>";
const COMPACT_TURN = "/compact";

// agy's checkpoint captures the last ten user requests, measured on 1.6.5 with thirteen before a compaction.
const CAPTURED_REQUESTS = 10;

// Once the last reply agy itself recorded reported more input tokens than this, agy drops the first user message
// from a compaction request and compacts on its own before answering a plain turn (measured on 1.6.5 through its
// gateway under a name it does not recognize: kept at 27,050, dropped at 27,060); a written step's usage moves
// nothing. Under a name it recognizes the probe's 95,000-token reply drew no trim (gemini-3.1-pro-high,
// claude-sonnet-5-5), so there the bound lies above the measured count and is unmeasured past it.
const CONTEXT_BOUND = 27_050;

// The display of a model that is not the one the gateway serves now: agy prints the name only for the current one.
const OTHER_MODEL = "";

// What agy opens a failed call's replayed result with, the stored `short_error` after it (`unanswered-call`).
const TOOL_ERROR_PREFIX = "Encountered error in tool execution: ";

// agy's answer for a replayed call whose result step was canceled or still running, a text or none (1.6.5).
const CANCELED_RESULT = "Tool execution was canceled";

// What a compaction body opens with once agy trimmed the first user message before a tool-calling assistant message.
const TRIMMED_OPENING = "Continue";

// agy lists the scope items a user step's record mentions beside its text, in the item order; a slash command is
// listed by its name with the text agy shows the model for it (measured on 1.6.5 with one and two commands).
const MENTIONS_HEADER =
  "\nThe user has mentioned some items in the form @[ITEM]. Here is extra information about the items that were mentioned by the user, in the order that they appear:\n\n";
const SLASH_COMMAND_ITEM = "slash_command";

// What Go's encoding/json escapes beyond JSON's own set: the HTML characters, and the two line separators.
const GO_ESCAPED = /[<>&\u2028\u2029]/g;

// The blocks agy puts in that no step holds, by the names GAPS.md gives them.
const RESUME_NOTICE_KIND = "resume-notice";
const COMPACTION_OPENING = "compaction-opening";
const COMPACTION_INSTRUCTION = "compaction-instruction";
const LOCAL_DATE = /^(?<year>\d{4})-(?<month>\d{2})-(?<day>\d{2})$/;
const UUID_IN_TEXT = new RegExp(UUID_SOURCE, "gi");

/** The conversation the prompt names: the probe's own ids as the profile's prompt spells them, and the one to write. */
interface ConversationName {
  readonly probeIds: readonly string[];
  readonly id: string;
}

/** What agy puts beside a replayed call, as the profile's own replayed messages show it: on the first call of a message, and on the calls after it. */
interface CallExtras {
  readonly first: Extras;
  readonly rest: Extras;
}

/** The profile's live bodies, each parsed once: the turn's, and the compaction's where the probe made one. */
interface LiveBodies {
  readonly turn: Request;
  readonly compact: Request | undefined;
}

/** One model call agy recorded in `gen_metadata`: the rows it produced, its model's placeholder, configured name, and the gateway's answer, its usage. */
interface Generation {
  readonly lastRow: number;
  readonly placeholder: string | undefined;
  readonly name: string | undefined;
  readonly gateway: string | undefined;
  readonly inputTokens: number;
}

/** What the generator rows the writer keeps say, placed as the writer would write them: each model call agy made, in row order, its last row the last written position of a step it produced, and where each step sits. */
interface Generations {
  readonly calls: readonly Generation[];
  readonly places: readonly WrittenPlace[];
}

/** The task a command moved to the background became, as the result step's record keeps it. */
interface BackgroundTask {
  readonly id: string;
  readonly logUri: string;
  readonly canceled: boolean;
}

/** A user step's configuration pair as the writer wrote it, as placeholders: `user_config`'s and `last_user_config`'s. */
interface Snapshot {
  readonly model: string | undefined;
  readonly last: string | undefined;
}

/** A call agy sends, with the result record the written step keeps for it on a step kept as read; a rendered step keeps none. */
interface SentCall {
  readonly action: Action;
  readonly record: StoredStep | undefined;
}

/** A step as the writer writes it, from the writer's own retention decision: kept as read, or rendered anew from the ATIF. */
interface WrittenStep {
  /** The ATIF step itself. */
  readonly step: Step;

  /** The calls agy sends, in order: one per stored id on a kept step (the first under a repeated id), each call that ran on a rendered one. */
  readonly calls: readonly SentCall[];

  /** A canceled task among every record the written step keeps, its own and its calls', sent or not. */
  readonly canceled: BackgroundTask | undefined;

  /** The user input the written record carries, on a user step: its response text, its items, its configuration pair. */
  readonly input: UserInput | undefined;
}

/** What the history walk carries from step to step, and what its first message came from once one is there. */
interface History {
  /** The messages built so far, in order. */
  readonly messages: Message[];

  /** The user requests seen so far, which a checkpoint captures the last ten of. */
  readonly requests: string[];

  /** The name agy prints for the model the request is for, the one the gateway serves now. */
  readonly display: string;

  /** The configured name the generator rows give each placeholder they name. */
  readonly names: ReadonlyMap<string, string>;

  /** Where each step sits as the writer would write it, its retained records where it is kept as read. */
  readonly places: readonly WrittenPlace[];

  /** What the profile's own replayed calls carry beside the call, by position in the message. */
  readonly callExtras: CallExtras;

  /** The placeholder the writer gives a rendered user step, the profile's user-step exemplar's. */
  readonly exemplar: string | undefined;

  /** Each step as the writer writes it, in written order. */
  readonly written: WrittenStep[];

  /** Whether the last user step was taken under the current model, once one is there; `null` before the first. */
  lastUnderCurrent: boolean | null;

  /** What the first message came from, once one is there. */
  opening?: "user" | "summary" | "other";
}

/** The messages a history walk produced, what the first of them came from, whether the last user step was under the current model, and each step as written. */
interface HistoryWalk {
  /** The messages of the whole history, in order. */
  readonly messages: Message[];

  /** What the first message came from, once one is there. */
  readonly opening: History["opening"];

  /** Whether the last user step was taken under the current model; `null` without a user step. */
  readonly lastUnderCurrent: History["lastUnderCurrent"];

  /** Each step as the writer writes it, in written order. */
  readonly written: readonly WrittenStep[];
}

/** The two parts of a compaction request no trajectory changes: agy's summary instruction at the end, and the `Continue` it opens a trimmed history with, where the profile's body shows one. */
interface CompactionFrame {
  /** The `Continue` the body opens a trimmed history with; none where the probe's history was not trimmed. */
  readonly opening: Message | undefined;

  /** agy's summary instruction, the body's last message. */
  readonly instruction: Message;
}

/**
 * A slot's text as agy prints it, wherever it refers to it. A path slot is resolved: agy prints its cwd and home
 * with no trailing separator, and one would leave a double slash in every path built on it.
 */
export function slotSite(name: SlotName, value: string): SlotSites {
  return [{ before: "", text: name === "cwd" || name === "home" ? resolve(value) : value }];
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

// agy prints the local wall-clock time with the machine's offset and no fraction.
function localTime(date: Date): string {
  const offset = -date.getTimezoneOffset();
  const sign = offset < 0 ? "-" : "+";
  const hours = pad(Math.floor(Math.abs(offset) / 60));
  const minutes = pad(Math.abs(offset) % 60);

  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}${sign}${hours}:${minutes}`
  );
}

function utcSeconds(date: Date): string {
  return `${date.toISOString().slice(0, 19)}Z`;
}

// agy prints the local time of a user step from the step's own creation time: a step written without one, as a
// document from elsewhere may give it, is replayed without the line (measured on 1.6.5). The mentions follow the
// time line, and stand alone without one; neither leaves no metadata block.
function userRequest(text: string, time: Date | undefined, mentions: readonly string[]): string {
  const request = `<USER_REQUEST>\n${text}\n</USER_REQUEST>`;
  if (time === undefined && mentions.length === 0) return request;

  const clock = time === undefined ? "" : `The current local time is: ${localTime(time)}.\n`;
  const listed = mentions.length === 0 ? "" : `${MENTIONS_HEADER}${mentions.join("")}`;

  return `${request}\n<ADDITIONAL_METADATA>\n${clock}${listed}</ADDITIONAL_METADATA>`;
}

// A scope item as agy lists it: a slash command alone is measured (`/name is a [Slash Command]:` and its
// model-facing text; its argument values, type, display name and definition path leave no trace); nothing for
// another kind, since a file mention printed its path in one probe and every other kind is unmeasured.
function slashCommandLine(item: JsonObject): string | undefined {
  const command = isJsonObject(item.slash_command) ? item.slash_command : undefined;
  const info = isJsonObject(command?.info) ? command.info : undefined;
  if (item.scope_item !== SLASH_COMMAND_ITEM || info === undefined) return undefined;

  const name = typeof info.name === "string" ? info.name : "";
  const text = typeof info.model_facing_text === "string" ? info.model_facing_text : "";

  return `/${name} is a [Slash Command]:\n${text}\n`;
}

// The record's scope items in order, each as agy lists it; one of an unmeasured kind refuses by its path on the
// document, the record's item under the step at `index`.
function mentionsOf(input: UserInput | undefined, index: number): string[] {
  const mentions: string[] = [];
  for (const [position, entry] of (input?.items ?? []).entries()) {
    if (!isJsonObject(entry.item)) continue;

    const line = slashCommandLine(entry.item);
    if (line === undefined) {
      const kind = JSON.stringify(entry.item.scope_item ?? "scope");
      throw new UnwritableDocumentError(
        `the user step's item is a ${kind} item, which agy renders at resume by a rule no probe has measured; a slash command alone renders`,
        {
          harness: HARNESS_NAME,
          path: fieldPath(
            "steps",
            index,
            ...RECORD_KEYS,
            "payload",
            "user_input",
            "items",
            position,
          ),
        },
      );
    }

    mentions.push(line);
  }

  return mentions;
}

function settingsChange(from: string, to: string): string {
  return (
    "\n<USER_SETTINGS_CHANGE>\n" +
    `The user changed setting \`Model Selection\` from ${from} to ${to}. No need to comment on this change if the user doesn't ask about it. If reporting what model you are, please use a human readable name instead of the exact string.\n` +
    "</USER_SETTINGS_CHANGE>"
  );
}

// The model calls agy itself made in the conversation, from the `gen_metadata` rows the writer keeps: the retained
// ones while the header is unchanged since read, none otherwise, as for a document from elsewhere, which agy treats
// as a conversation it never generated in. The name is the configured one agy prints (`model_display_name`);
// `response_model` is the gateway's own answer, the body's model as agy sent it (gemini-3.1-pro-high rewritten to
// gemini-3.1-pro-preview, a labeled id under its label, on 1.6.5). The steps are placed as the writer places them (the one operation,
// `storedStepsOf`), so a row's indices are written rows and each step's retention is the writer's, whether or not
// the header changed; the conversation read back after a write derives the same.
function keptGenerations(trajectory: TrajectoryWithSteps, profile: Profile): Generations {
  const stored = storedStepsOf(
    trajectory.steps,
    (kind) => exemplarRecord(profile, kind),
    RENDERING_IDENTITY,
    keptHeaderOf(trajectory.trajectory),
    trajectory.trajectory.agent.model?.name,
  );
  const calls = stored.generations.flatMap((generation) => {
    if (generation === undefined) return [];

    const { step_indices, chat_model } = generation;

    return [
      {
        lastRow: Math.max(-1, ...(step_indices ?? [])),
        placeholder: chat_model?.model,
        name: chat_model?.model_display_name,
        gateway: chat_model?.response_model,
        inputTokens: Number(chat_model?.usage?.input_tokens ?? 0),
      },
    ];
  });

  return { calls, places: stored.places };
}

// The gateway model each stored step ran on, by the placeholder agy keeps on the step (measured with two gateway
// models in one conversation).
function modelNamesOf(generations: readonly Generation[]): Map<string, string> {
  const names = new Map<string, string>();
  for (const { placeholder, name } of generations) {
    if (placeholder !== undefined && name !== undefined) names.set(placeholder, name);
  }

  return names;
}

// The body's model under the asked name: the gateway's answer in the rows naming it, since a session read under a
// label agy gives a model (`model-labels`) names a string the provider refuses, and the rows carry the id it served;
// with no such row the profile's own body model, which a build under the name spells the same. Either passes the
// launcher's map (a store from a run handed the label answers with it), so no label reaches a provider. A row whose
// steps are all gone names no answer, since agy's reading of it is unmeasured (`model-name`). Rows that answer
// apart name no one model.
function bodyModelOf(
  generations: readonly Generation[],
  display: string,
  profiled: string,
): string {
  const answers = new Set<string>();
  for (const { lastRow, name, gateway } of generations) {
    if (lastRow !== -1 && name === display && gateway) answers.add(modelIdOf(gateway));
  }
  if (answers.size > 1) {
    const listed = [...answers].map((answer) => JSON.stringify(answer)).join(", ");
    throw new Error(
      `the generator rows naming ${JSON.stringify(display)} answer ${answers.size} gateway models (${listed}), so the body names no one model`,
    );
  }

  return [...answers][0] ?? modelIdOf(profiled);
}

// The input tokens the last call agy made reported, which it measures its context by: the last generator row's,
// unless a checkpoint came after it, whose summary call leaves no generator row and keeps its usage on the
// checkpoint step, read back as agy's own count, the cache counts the file's input covers taken off again (measured:
// the turn after a compaction of a 95,000-token history was not trimmed). After is in the written order: the
// checkpoint's step past the step holding the generator's last written row (a copied step holds the row twice,
// and the last copy counts, as it does once written); a generation placed at no step (its steps gone) yields to
// any checkpoint, and counts where there is none.
function lastReportedInput(generations: Generations, written: readonly WrittenStep[]): number {
  const generation = generations.calls.at(-1);
  const generationAt =
    generation === undefined
      ? -1
      : generations.places.findIndex(
          (place) =>
            generation.lastRow >= place.first &&
            generation.lastRow < place.first + place.records.length,
        );
  const checkpointAt = written.findLastIndex(
    (entry) =>
      entry.step.compaction !== undefined && entry.step.metrics?.input_tokens !== undefined,
  );
  if (checkpointAt !== -1 && (generationAt === -1 || checkpointAt > generationAt)) {
    return tokensOf(written[checkpointAt]?.step.metrics).input_tokens ?? 0;
  }

  return generation?.inputTokens ?? 0;
}

// The placeholder a configuration snapshot names, as agy keeps it under `planner_config.plan_model`.
function placeholderOf(config: JsonObject | undefined): string | undefined {
  const planner = isJsonObject(config?.planner_config) ? config.planner_config : undefined;

  return typeof planner?.plan_model === "string" ? planner.plan_model : undefined;
}

// The placeholder the profile's user-step exemplar names, which the writer gives every rendered user step.
function exemplarPlaceholder(profile: Profile): string | undefined {
  const input = exemplarRecord(profile, EXEMPLAR.userInput)?.payload.user_input;

  return placeholderOf(input?.user_config);
}

// The pair the writer wrote a user step with, off its written record (render.ts decides it: a kept step's own, a
// rendered step the exemplar's, with no last on the first user step); a step that is no user step has none.
function snapshotOf(input: UserInput | undefined): Snapshot {
  return { model: placeholderOf(input?.user_config), last: placeholderOf(input?.last_user_config) };
}

// A command still running when its wait ran out, or when agy was stopped, is a background task: the result step
// keeps `task_details` and, stopped by a signal agy handles, the canceled status (measured on 1.6.5 with a
// two-minute sleep, agy killed and terminated mid-call). The task is the stored step's: an edited step is rendered
// anew without it, so only a record the written step keeps has one.
function taskOf(record: StoredStep | undefined): BackgroundTask | undefined {
  if (record === undefined) return undefined;
  const details = record.payload.task_details;
  if (typeof details?.id !== "string" || typeof details.log_uri !== "string") return undefined;

  return {
    id: details.id,
    logUri: details.log_uri,
    canceled: record.payload.status === STEP_STATUS.canceled,
  };
}

// The ids the store holds an unchanged step's calls under, by position, which is the reader's order; a changed step
// is written with the ids its actions carry, so each of them is its own.
function storedCallIds(records: readonly StoredStep[] | undefined): string[] {
  return (records?.[0]?.payload.planner_response?.tool_calls ?? []).map((call) => call.id);
}

// agy replays the first call stored under an id and its result alone (measured on 1.6.5 with two calls under
// one id), so an action the reader named by its ordinal is left out of an unchanged step; a changed step is
// written as its actions name their calls, each id its own.
function sentActions(step: Step, records: readonly StoredStep[] | undefined): Action[] {
  const stored = storedCallIds(records);
  const seen = new Set<string>();
  const sent: Action[] = [];
  for (const [index, action] of (step.actions ?? []).entries()) {
    const id = stored[index] || action.action_id;
    if (seen.has(id)) continue;

    seen.add(id);
    sent.push(action);
  }

  return sent;
}

// Each step as the writer writes it, from the writer's one placement of it (`place`: its retained records where
// kept as read, its written records): what the derive reads of a step comes from here and never from a raw record,
// so a record the writer discards, rewrites or renumbers is never sent. The steps stand in written order, so which
// of two records the written conversation holds later is their steps' order.
function writtenStep(step: Step, place: WrittenPlace | undefined): WrittenStep {
  const records = place?.retained;
  const calls = sentActions(step, records)
    .filter((action) => writesResultStep(action, records))
    .map((action) => ({ action, record: resultRecordOf(action, records) }));

  return {
    step,
    calls,
    canceled: (records ?? []).map((record) => taskOf(record)).find((task) => task?.canceled),
    input: step.source === "user" ? place?.records[0]?.payload.user_input : undefined,
  };
}

function systemMessage(text: string): string {
  return `${SYSTEM_MESSAGE_PREAMBLE}<SYSTEM_MESSAGE>\n${text}\n</SYSTEM_MESSAGE>`;
}

function resumeNotice(time: Date): string {
  return `[Message] timestamp=${utcSeconds(time)} sender=system priority=MESSAGE_PRIORITY_LOW content=${RESUME_NOTICE}`;
}

// The block that stands in for everything before a compaction: when it was made, the user requests before it,
// and the summary the model wrote.
function contextSummary(step: Step, requests: readonly string[], time: Date): string {
  const listed = requests
    .slice(-CAPTURED_REQUESTS)
    .map((text, index) => `${index + 1}. ${text}`)
    .join("\n");

  return (
    `${CONTEXT_SUMMARY_HEAD}This summary was generated at ${localTime(time)}.\n\n` +
    `${CONTEXT_SUMMARY_REQUESTS}${listed}\n\n` +
    `# Previous Session Summary:\n${step.compaction?.summary ?? ""}\n\n${CONTEXT_SUMMARY_TAIL}`
  );
}

function text(content: string, origin: Origin): Message {
  return { role: "user", parts: [{ type: "text", text: content }], origin };
}

function byName(a: Skill, b: Skill): number {
  if (a.name < b.name) return -1;
  if (a.name > b.name) return 1;

  return 0;
}

function skillLine(skill: Skill): string {
  return `- ${skill.name} (${skill.path}): ${skill.description}`;
}

/**
 * The prompt with its skills list rebuilt: the lines under a root the placement's discovery reads (`roots`) are
 * the probe placement's own and are replaced by `skills`; every other line is the binary's own and is kept; all
 * sorted by name. Every path is resolved as the roots are, so a kept line never carries the separator a filled
 * slot brought. Pure: the placement's roots and skills are read by the derive and handed in.
 */
export function withSkills(
  prompt: string,
  roots: readonly string[],
  skills: readonly Skill[],
): string {
  const header = prompt.indexOf(SKILLS_HEADER);
  if (header === -1) return prompt;

  const listStart = header + SKILLS_HEADER.length;
  const close = prompt.indexOf(SKILLS_CLOSE, listStart);
  if (close === -1) throw new Error("the system prompt's skills block has no closing tag");

  const own = roots.map((root) => `${resolve(root)}${sep}`);
  const lines = prompt.slice(listStart, close).split("\n");
  const listed: Skill[] = [];
  const rest: string[] = [];
  for (const line of lines) {
    const groups = SKILL_LINE.exec(line)?.groups;
    if (groups === undefined) {
      rest.push(line);
      continue;
    }

    const path = resolve(groups.path as string);
    if (!own.some((root) => path.startsWith(root))) {
      listed.push({
        name: groups.name as string,
        path,
        description: groups.description as string,
      });
    }
  }
  const sorted = [...listed, ...skills].sort(byName).map(skillLine);

  return `${prompt.slice(0, listStart)}${[...sorted, ...rest].join("\n")}${prompt.slice(close)}`;
}

// The placement's rules go into one block right after the skills, in place of the probe's; none means no block.
function withUserRules(prompt: string, placement: Placement): string {
  const block = rulesBlock(placement);
  const stripped = prompt.replace(USER_RULES_SPAN, "");
  if (block === undefined) return stripped;
  if (!stripped.includes(SKILLS_CLOSE)) {
    throw new Error("the system prompt has no skills block to put the user rules after");
  }

  return stripped.replace(SKILLS_CLOSE, () => `${SKILLS_CLOSE}${block}`);
}

// agy sends its system prompt as a content list of one text part; a block whose text is rewritten keeps that
// spelling, so the wire carries the new text where the live request carries its own.
function withText(block: SystemBlock, text: string): SystemBlock {
  const content = block.extras?.content;
  if (!Array.isArray(content) || content.length !== 1 || !isJsonObject(content[0])) {
    return { ...block, text };
  }

  return { ...block, text, extras: { ...block.extras, content: [{ ...content[0], text }] } };
}

// The prompt names the conversation agy runs, twice on 1.6.5 (its id line and its artifact directory); the probe's
// own id is every UUID the profile's unstable spans lie in, and the derive writes the id the session is written
// under in its place, so the span matches by rule and not by where it sits.
function probeConversationIds(profile: Profile): string[] {
  const ids = new Set<string>();
  for (const match of profile.prompt.text.matchAll(UUID_IN_TEXT)) {
    const start = match.index;
    const end = start + match[0].length;
    if (profile.prompt.unstable.some((span) => span.start >= start && span.end <= end)) {
      ids.add(match[0]);
    }
  }

  return [...ids];
}

function conversationNameOf(
  profile: Profile,
  id: string | undefined,
): ConversationName | undefined {
  if (id === undefined) return undefined;
  const probeIds = probeConversationIds(profile);

  return probeIds.length === 0 ? undefined : { probeIds, id };
}

function withConversation(text: string, conversation: ConversationName | undefined): string {
  if (conversation === undefined) return text;

  return conversation.probeIds.reduce(
    (out, probeId) => out.replaceAll(probeId, conversation.id),
    text,
  );
}

// Every block is the profile's prompt, its skills list and its rule files rewritten in place.
function systemBlocks(
  blocks: readonly SystemBlock[],
  placement: Placement,
  conversation: ConversationName | undefined,
): SystemBlock[] {
  // The roots are read under the tree and named under the workspace, as the prompt's own lines name them.
  const named = (path: string): string => claimedPath(placement, path);
  const skills = placementSkills(placement).map((skill) => ({ ...skill, path: named(skill.path) }));
  const roots = skillRoots(placement).map(named);

  return blocks.map((block) => ({
    ...withText(
      block,
      withConversation(
        withUserRules(withSkills(block.text, roots, skills), placement),
        conversation,
      ),
    ),
    origin: { from: "prompt" },
  }));
}

// agy prints the time to the second, so the Date is the whole seconds the text names (a leap second as the next),
// never a millisecond count a finer fraction could carry over the second.
function timeOf(field: string, iso: string): Date {
  const parsed = parseTimestamp(iso);
  if (parsed === undefined)
    throw new Error(`${field} ${JSON.stringify(iso)} is not an RFC 3339 date-time`);

  return new Date((parsed.seconds + (parsed.leap ? 1 : 0)) * 1000);
}

// agy replays a background task's call with the notice it gave the model when the task left the foreground, not
// the result the step stores (measured on 1.6.5: a running task with no result, a canceled one storing its
// termination text).
function taskOutput(task: BackgroundTask): string {
  return `Tool is running as a background task with task id: ${task.id}\nTask logs are available at: ${task.logUri}`;
}

// A canceled task queues a message agy delivers on the next turn from the brain folder, which the store does not
// hold, so neither the derive nor a live run of the written conversation sends it; the message comes whether or
// not the task's call replays, and from a result step standing alone as much as from a call's.
function refuseCanceled(written: WrittenStep): void {
  const task = written.canceled;
  if (task === undefined) return;

  throw new Error(
    `background task ${task.id} was canceled, and agy delivers its queued cancel message on the next turn from the brain folder's queue, which the store does not carry; neither the derive nor a live run of the written conversation sends it`,
  );
}

// Go's encoding/json writes a map's keys in byte order; the comparator hands that order to json-stable-stringify.
function byUtf8Bytes(a: { readonly key: string }, b: { readonly key: string }): number {
  return Buffer.compare(Buffer.from(a.key), Buffer.from(b.key));
}

// Go's Unmarshal reads an escaped lone surrogate as U+FFFD, in a key as in a value, and Marshal writes that rune
// raw, as the stringify writes the literal toWellFormed gives. Marshal's own spelling of an invalid UTF-8 byte,
// the six characters `\ufffd`, has no input here: a call's arguments travel as escaped JSON text, and a result
// text the wire's UTF-8 cannot carry is refused before the derive (session/unsupported.ts).
function toWellFormedJson(value: JsonObject): JsonObject;
function toWellFormedJson(value: JsonValue): JsonValue;
function toWellFormedJson(value: JsonValue): JsonValue {
  if (typeof value === "string") return value.toWellFormed();
  if (Array.isArray(value)) return value.map(toWellFormedJson);
  if (!isJsonObject(value)) return value;

  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key.toWellFormed(), toWellFormedJson(item)]),
  );
}

// A well-formed JSON object (`toWellFormedJson`) as agy's Go marshals it: keys in UTF-8 byte order at every level,
// compact, `&`, `<`, `>`, U+2028 and U+2029 as `\u` escapes (measured on 1.6.5 on a call's arguments against a
// store agy wrote and a hand-authored text, and on 1.6.5 and 1.6.6 on a tool message's body). The order and the
// escapes are Go's alone, so the comparator and the escape ride on json-stable-stringify. A JSON.rawJSON literal
// it would spell as the object `{"rawJSON":"..."}`; the values arrive through JSON.parse and the store alone, so
// none reaches it.
function goMarshaled(wellFormed: JsonObject): string {
  const text = stableStringify(wellFormed, { cmp: byUtf8Bytes }) ?? "{}";

  // @tanstack/router-core's escapeHtml makes the same five replacements on serialized text, as a router's helper
  // for embedding JSON in its own HTML, a contract that follows its rendering. This pass follows Go's encode.go,
  // which the fence measures.
  return text.replace(
    GO_ESCAPED,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

// A call agy was stopped in: its result step canceled, or still running, which the resume rewrites to canceled.
function stopped(record: StoredStep | undefined): boolean {
  const status = record?.payload.status;

  return status === STEP_STATUS.canceled || status === STEP_STATUS.running;
}

// agy replays a failed call's `short_error` alone (measured on 1.6.5: a record holding `full_error` or
// `model_error_message` alone replayed an empty text). The reader's message is the full text first, so a kept
// record is read for its own. A rendered step writes the action's message as both.
function shortErrorOf(action: Action, record: StoredStep | undefined): string {
  if (record !== undefined) return record.payload.error?.short_error ?? "";

  return action.error?.message ?? "";
}

// What a result's message says, each as agy replays it from the written step (`background-task`, `unanswered-call`).
function resultBody(action: Action, record: StoredStep | undefined): JsonObject {
  const task = taskOf(record);
  if (task !== undefined) return { output: taskOutput(task) };
  if (stopped(record)) return { error: CANCELED_RESULT };
  if (action.errored === true)
    return { error: `${TOOL_ERROR_PREFIX}${shortErrorOf(action, record)}` };

  return { output: textOf(action.output) };
}

// Each result is a user message of its own, the call's, its body spelled as agy's Go marshals it (`messages`); the
// body's texts are well-formed as they stand, since the writer refuses one the wire's UTF-8 cannot carry.
function toolResult(action: Action, stepId: number, record: StoredStep | undefined): Message {
  const body = resultBody(action, record);

  return {
    role: "user",
    parts: [
      {
        type: "tool_result",
        call_id: action.action_id,
        parts: [{ type: "text", text: goMarshaled(body) }],
      },
    ],
    origin: { from: "action", step: stepId, action: action.action_id },
  };
}

// The call as the wire spells it: the arguments as Go's decoder reads them, and agy's text beside them, which the
// chat dialect writes back as it is (`argumentsText`).
function toolCall(action: Action, extras: Extras): ToolCallPart {
  const arguments_ = toWellFormedJson(action.arguments ?? {});
  const call: ToolCallPart = {
    type: "tool_call",
    id: action.action_id,
    name: action.name,
    arguments: arguments_,
  };

  return withExtras(call, { ...extras, function: { arguments: goMarshaled(arguments_) } });
}

// agy sends a call only where the written step holds its result step (measured on 1.6.5: the call whose image
// result the writer dropped went without its tool call), which the writer's own predicate decides per step.
function assistantMessages(
  written: WrittenStep,
  stepId: number,
  callExtras: CallExtras,
): Message[] {
  const { step, calls } = written;
  const parts: Message["parts"][number][] = [];
  const reply = textOf(step.content);
  if (reply !== "") parts.push({ type: "text", text: reply });
  for (const [index, { action }] of calls.entries()) {
    parts.push(toolCall(action, index === 0 ? callExtras.first : callExtras.rest));
  }

  const ids = calls.map(({ action }) => action.action_id);
  // Every sent call has its result step, and agy answers each with a message (`unanswered-call`).
  const results = calls.map(({ action, record }) => toolResult(action, stepId, record));

  return [
    { role: "assistant", parts, origin: callsOrigin(stepId, ids, reply === "" ? 0 : 1) },
    ...results,
  ];
}

function isInjectedSystemMessage(step: Step): boolean {
  return (step.content ?? []).some(
    (part) => verbatimExtension("part", part)?.injected.kind === INJECTED_SYSTEM_MESSAGE,
  );
}

function stepTime(step: Step, now: Date): Date {
  return step.start_time === undefined ? now : timeOf("start_time", step.start_time);
}

function ownTime(step: Step): Date | undefined {
  return step.start_time === undefined ? undefined : timeOf("start_time", step.start_time);
}

// A placeholder is the current model's where a generator row names it by the current name, or, where no row names
// it (the rows go with a changed header), where it is the one the profile's exemplar carries, the current model's
// own; so a conversation whose rows are gone renders as one that kept them.
function underCurrent(history: History, placeholder: string): boolean {
  const name = history.names.get(placeholder);

  return name === undefined ? placeholder === history.exemplar : name === history.display;
}

// agy prints a model's name only while the gateway serves it: a step taken under another model shows an empty name.
function displayOf(history: History, placeholder: string): string {
  return underCurrent(history, placeholder) ? history.display : OTHER_MODEL;
}

// The settings-change block a user step carries, from the pair the writer writes (`messages` under settled): none
// while the last equals the own config, from None where it has no last, else the change (measured with two gateway
// models: `from None to .`, then `from  to model-b`); a step without a config (the exemplar names none) renders the
// block agy renders for one from elsewhere, the current model from None on the first user step and none after.
function settingsChangeOf(history: History, snapshot: Snapshot): string {
  const first = history.lastUnderCurrent === null;
  history.lastUnderCurrent = snapshot.model === undefined || underCurrent(history, snapshot.model);
  if (snapshot.model === undefined) return first ? settingsChange("None", history.display) : "";
  if (snapshot.last === snapshot.model) return "";
  const from = snapshot.last === undefined ? "None" : displayOf(history, snapshot.last);

  return settingsChange(from, displayOf(history, snapshot.model));
}

// One step's messages, each naming the step: a compaction replaces everything before it with its summary, a user
// step is wrapped with its time and its settings change where one is due, a model step is itself and its results,
// and an injected system message is wrapped as one.
function addStep(history: History, step: Step, stepId: number, now: Date, index: number): void {
  const origin: Origin = { from: "step", step: stepId };
  const written = writtenStep(step, history.places[index]);
  history.written.push(written);
  refuseCanceled(written);
  if (step.compaction !== undefined) {
    history.messages.length = 0;
    history.messages.push(
      text(contextSummary(step, history.requests, stepTime(step, now)), origin),
    );
    history.opening = "summary";
    return;
  }

  const added: Message[] = [];
  if (step.source === "user") {
    const userText = textOf(step.content);
    // agy prints the record's response text (measured on 1.6.5 against its items: the response stood), which the
    // writer spells from the ATIF text on a rendered step; a record without one is read for its text.
    const response = written.input?.user_response ?? userText;
    const change = settingsChangeOf(history, snapshotOf(written.input));
    const mentions = mentionsOf(written.input, index);
    added.push(text(`${userRequest(response, ownTime(step), mentions)}${change}`, origin));
    history.requests.push(userText);
  } else if (step.source === "agent") {
    added.push(...assistantMessages(written, stepId, history.callExtras));
  } else if (isInjectedSystemMessage(step)) {
    added.push(text(systemMessage(textOf(step.content)), origin));
  }
  if (history.messages.length === 0 && added.length > 0) {
    history.opening = step.source === "user" ? "user" : "other";
  }
  history.messages.push(...added);
}

function historyMessages(
  trajectory: TrajectoryWithSteps,
  generations: Generations,
  display: string,
  now: Date,
  callExtras: CallExtras,
  exemplar: string | undefined,
): HistoryWalk {
  const history: History = {
    messages: [],
    requests: [],
    display,
    names: modelNamesOf(generations.calls),
    places: generations.places,
    callExtras,
    exemplar,
    written: [],
    lastUnderCurrent: null,
  };
  for (const [index, step] of trajectory.steps.entries()) {
    addStep(history, step, stepIdAt(trajectory, index), now, index);
  }

  return {
    messages: history.messages,
    opening: history.opening,
    lastUnderCurrent: history.lastUnderCurrent,
    written: history.written,
  };
}

// Past the context bound agy drops the first user message, and puts the compaction body's opening (`Continue`)
// before a tool-calling assistant message left first; measured on 1.6.5 with one, two, three, and six turns. A
// history opening with a context summary is unmeasured past the bound and keeps its summary.
function trimmed(history: HistoryWalk, opening: Message): Message[] {
  const [first, ...rest] = history.messages;
  if (history.opening !== "user" || first === undefined) return history.messages;

  const next = rest[0];
  const toolCalls =
    next?.role === "assistant" && next.parts.some((part) => part.type === "tool_call");

  return toolCalls ? [opening, ...rest] : rest;
}

// The turn's instant: the date slot, else today, at midnight local; a derivation never reads the wall clock's time.
function turnTime(date: string): Date {
  const groups = LOCAL_DATE.exec(date)?.groups;
  if (groups === undefined) throw new Error(`date ${JSON.stringify(date)} is not YYYY-MM-DD`);

  const [year, month, day] = [groups.year, groups.month, groups.day].map(Number) as [
    number,
    number,
    number,
  ];
  const time = new Date(year, month - 1, day, 0, 0, 0, 0);
  if (time.getFullYear() !== year || time.getMonth() !== month - 1 || time.getDate() !== day) {
    throw new Error(`date ${JSON.stringify(date)} is not a calendar date`);
  }

  return time;
}

// The `Continue` a compaction body opens with where the probe's history was trimmed before a tool-calling assistant
// message; a body opening with the first user request, or no body, shows no trim.
function trimmedOpening(compact: Request | undefined): Message | undefined {
  const first = compact?.messages?.[0];
  const opening = first?.parts[0];

  return opening?.type === "text" && opening.text === TRIMMED_OPENING ? first : undefined;
}

// The compaction body's last message is agy's summary instruction; its `Continue` opening, where it has one, stands
// in for the first user message on the trimmed route.
function compactionFrame(compaction: Request): CompactionFrame {
  const instruction = compaction.messages?.at(-1);
  if (instruction === undefined)
    throw new Error("the profile's compaction request has no messages");
  const opening = trimmedOpening(compaction);

  return {
    opening:
      opening === undefined
        ? undefined
        : { ...opening, origin: { from: "injected", kind: COMPACTION_OPENING } },
    instruction: { ...instruction, origin: { from: "injected", kind: COMPACTION_INSTRUCTION } },
  };
}

// The new turn's settings change: the current model from None when no user step is there yet, an emptied other
// name to the current one when the last user step was taken under another (`from  to model-b`, measured), none
// when it was taken under the current one.
function turnSettingsChange(last: History["lastUnderCurrent"], display: string): string {
  if (last === null) return settingsChange("None", display);

  return last ? "" : settingsChange(OTHER_MODEL, display);
}

function liveBodies(profile: Profile): LiveBodies {
  const { turn, compact } = profile.request;

  return {
    turn: openaiChat.parse(turn, profile.harness),
    compact: compact === null ? undefined : openaiChat.parse(compact, profile.harness),
  };
}

// What a call carries beside its id and function; the probe's own arguments, kept under `function` as the wire
// spelled them, are that call's alone.
function besideFunction(call: ToolCallPart | undefined): Extras {
  if (call === undefined) return {};

  const [, beside] = splitExtras(call.extras, "function");

  return beside;
}

// agy puts beside a replayed call what the model's family needs there: under gemini-3.1-pro-high a thought-signature
// placeholder on the first call of each message and nothing on the calls after it, under the probe model and
// claude-sonnet-5-5 nothing (measured on 1.6.5, the probe's parallel pair among the calls). The profile's own
// replayed messages show both positions, so a rendered call carries what the matching position carries there.
function replayedCallExtras(bodies: LiveBodies): CallExtras {
  const calls: ToolCallPart[][] = [];
  for (const body of [bodies.turn, bodies.compact]) {
    for (const message of body?.messages ?? []) {
      const own = message.parts.flatMap((part) => (part.type === "tool_call" ? [part] : []));
      if (own.length > 0) calls.push(own);
    }
  }

  return {
    first: besideFunction(calls[0]?.[0]),
    rest: besideFunction(calls.find((message) => message.length > 1)?.[1]),
  };
}

// The bound the profile's model has: the measured one where the profile's compaction body shows the trim, none
// where it does not (no trim at the probe's count, the bound above it unmeasured).
function contextBoundOf(compact: Request | undefined): number | undefined {
  return trimmedOpening(compact) === undefined ? undefined : CONTEXT_BOUND;
}

// Whether the last reply agy recorded puts the history past the bound; past the measured count under a model whose
// bound is unmeasured, nothing is derived.
function pastBound(bodies: LiveBodies, reported: number, model: string): boolean {
  const bound = contextBoundOf(bodies.compact);
  if (bound !== undefined) return reported > bound;
  if (reported <= PROBE_INPUT_TOKENS) return false;

  throw new Error(
    `the last reply agy recorded reported ${reported} input tokens, past the ${PROBE_INPUT_TOKENS} the build measured under ${model}, whose context bound is unmeasured; use --live`,
  );
}

// The live body the turn clones from: the compaction body for a compaction, else the turn body.
function baseOf(bodies: LiveBodies, turn: Turn): Request {
  if (turn.type !== "compact") return bodies.turn;
  if (bodies.compact === undefined) {
    throw new Error(
      "the profile holds no compaction request; the probe build found none for this version",
    );
  }

  return bodies.compact;
}

/**
 * The request agy would send for `turn` on the document's trajectory, in the neutral shape.
 *
 * @throws {UnwritableDocumentError} the document holds more than one trajectory, or a kept user step's record
 *   holds a scope item that is no slash command, named by the item's path
 * @throws {Error} the placement's harness home is not its OS home, the trajectory names no model and the slots give
 *   none, the date slot is not a calendar date in YYYY-MM-DD, a step's time is not RFC 3339, the profile holds no
 *   compaction request for a compaction turn, the last reply reported more input tokens than the build measured
 *   under a model whose context bound is unmeasured, the generator rows naming the model answer with two gateway
 *   models, or a background task of the conversation was canceled, whose queued message the store does not carry
 */
export function deriveRequest(
  document: SessionDocument,
  profile: Profile,
  turn: Turn,
  placement: Placement,
  slots: SlotValues,
): Request {
  // A document with no trajectory is unwritable the way every plug-in says it; one with more is agy's own limit.
  const { trajectories } = document.trajectory;
  const trajectory = rootTrajectory(document.trajectory);
  if (trajectories.length > 1) {
    throw new UnwritableDocumentError(
      `antigravity derives one trajectory per conversation; the document has ${trajectories.length}`,
      { harness: HARNESS_NAME },
    );
  }
  // agy has one home, which the home slot already filled; a placement with two is for a run it cannot make.
  homeOf(placement);
  const model = slots.model ?? modelOf(document.trajectory);
  if (model === undefined) {
    throw new Error("the trajectory names no model, so there is no model to ask for");
  }

  const now = turnTime(slots.date ?? localDate());
  const { steps } = trajectory;
  const turnText = turn.type === "compact" ? COMPACT_TURN : turn.text;
  // The notice says the server restarted; a conversation agy starts on this turn gets none.
  const notice =
    steps.length === 0
      ? []
      : [text(systemMessage(resumeNotice(now)), { from: "injected", kind: RESUME_NOTICE_KIND })];
  const bodies = liveBodies(profile);
  const generations = keptGenerations(trajectory, profile);
  // agy prints a model by its label where it gives one (`model-labels`), so the blocks compare and print that name.
  const display = modelDisplayOf(model);
  const history = historyMessages(
    trajectory,
    generations,
    display,
    now,
    replayedCallExtras(bodies),
    exemplarPlaceholder(profile),
  );
  const change = turnSettingsChange(history.lastUnderCurrent, display);
  // agy compacts only a conversation it generated in: `/compact` on another goes as a plain turn (measured on a
  // written document). A plain turn past the bound is its own compaction first, the turn's text where `/compact`
  // would stand.
  const over =
    generations.calls.length > 0 &&
    pastBound(bodies, lastReportedInput(generations, history.written), model);
  const compacting = generations.calls.length > 0 && (turn.type === "compact" || over);
  const base = baseOf(bodies, compacting ? { type: "compact" } : turn);
  const frame = compacting ? compactionFrame(base) : undefined;
  const kept =
    frame?.opening !== undefined && over ? trimmed(history, frame.opening) : history.messages;
  const messages = [
    ...kept,
    text(`${userRequest(turnText, now, [])}${change}`, { from: "turn" }),
    ...notice,
    ...(frame === undefined ? [] : [frame.instruction]),
  ];
  const conversation = conversationNameOf(profile, conversationIdOf(trajectory));
  const request = {
    ...base,
    model: bodyModelOf(generations.calls, display, base.model),
    system: systemBlocks(base.system ?? [], placement, conversation),
    messages,
  };

  // The same gate every derivation passes: every block and message names what it renders, or the derive is wrong.
  return withOrigins(request, originsOf(request));
}

/** What agy reads under its home for a request: its rule files and folder and its skill roots; the workspace's own are read whole. */
export function placementPaths(): readonly HomePath[] {
  return HOME_PATHS;
}

/**
 * What varies where the two probe runs disagreed, by the token around the span: a UUID is the conversation id, an
 * ISO 8601 time is `timestamp`.
 *
 * Nothing comes back for a variation no rule holds on both sides.
 */
export const unstableSpan = spanNamer(UNSTABLE_RULES);
