// The next-turn Chat Completions request as agy would send it. The profile arrives with its measured fields filled
// for this request, so its live request is the base: its wire body is parsed, and only what the trajectory and the
// placement decide is recomputed, each by one rule here. The rules are what the probes showed on agy 1.6.5; the
// tests' profile fixture holds the exemplar of each block they produce. A compaction is the `/compact` turn: the
// history behind the compaction body's opening message, that turn, the notice, and agy's summary instruction, both
// taken from the profile's compaction body.

import { resolve, sep } from "node:path";
import sortKeys from "sort-keys";
import {
  modelOf,
  rootTrajectory,
  stepIdAt,
  UnwritableDocumentError,
} from "../../../atif/document/model.ts";
import type { Action, Step, TrajectoryWithSteps } from "../../../atif/document/records.ts";
import { verbatimExtension } from "../../../atif/document/records.ts";
import { localDate } from "../../../profile/measure/slots.ts";
import {
  ISO_TIMESTAMP,
  spanNamer,
  type UnstableRule,
  UUID_PATTERN,
} from "../../../profile/measure/unstable.ts";
import type { Profile, SlotName, SlotSite, SlotValues } from "../../../profile/store/records.ts";
import { openaiChat } from "../../../request/openai-chat.ts";
import {
  callsOrigin,
  type Message,
  type Origin,
  originsOf,
  type Request,
  type SystemBlock,
  withOrigins,
} from "../../../request/records.ts";
import type { JsonObject } from "../../../shared/json.ts";
import { isJsonObject } from "../../../shared/json.ts";
import {
  claimedPath,
  type HomePath,
  type Placement,
  type SessionDocument,
  type Turn,
} from "../../contract/records.ts";
import { HARNESS_NAME, homeOf, INJECTED_SYSTEM_MESSAGE, UUID_SOURCE } from "../harness/records.ts";
import { unchangedSinceRead } from "../session/retained.ts";
import { answered, base64ToBlob, instantOf, ran, textOf, tokensOf } from "../session/util.ts";
import { conversationIdOf } from "../session/write.ts";
import { GENERATOR_METADATA } from "../store/schema.ts";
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
// gateway: kept at 27,050, dropped at 27,060); a written step's usage moves nothing.
const CONTEXT_BOUND = 27_050;

// The display of a model that is not the one the gateway serves now: agy prints the name only for the current one.
const OTHER_MODEL = "";
const TOOL_ERROR_PREFIX = "Encountered error in tool execution: ";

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

/**
 * A slot's text as agy prints it, wherever it refers to it. A path slot is resolved: agy prints its cwd and home
 * with no trailing separator, and one would leave a double slash in every path built on it. The git state has no
 * site: agy writes none into a request, and two tool descriptions spell the word `false` as prose.
 */
export function slotSite(name: SlotName, value: string): readonly SlotSite[] {
  if (name === "git") return [];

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
// document from elsewhere may give it, is replayed without the line (measured on 1.6.5).
function userRequest(text: string, time: Date | undefined): string {
  const request = `<USER_REQUEST>\n${text}\n</USER_REQUEST>`;
  if (time === undefined) return request;

  return `${request}\n<ADDITIONAL_METADATA>\nThe current local time is: ${localTime(time)}.\n</ADDITIONAL_METADATA>`;
}

function settingsChange(from: string, to: string): string {
  return (
    "\n<USER_SETTINGS_CHANGE>\n" +
    `The user changed setting \`Model Selection\` from ${from} to ${to}. No need to comment on this change if the user doesn't ask about it. If reporting what model you are, please use a human readable name instead of the exact string.\n` +
    "</USER_SETTINGS_CHANGE>"
  );
}

/** One model call agy recorded in `gen_metadata`: the rows it produced, its model's placeholder and name, its usage. */
interface Generation {
  readonly lastRow: number;
  readonly placeholder: string | undefined;
  readonly name: string | undefined;
  readonly inputTokens: number;
}

// The model calls agy itself made in the conversation, from the trajectory's retained `gen_metadata` rows; a
// document from elsewhere has none, and agy treats it as a conversation it never generated in.
function generationsOf(trajectory: TrajectoryWithSteps): Generation[] {
  const record = verbatimExtension("trajectory", trajectory.trajectory)?.record;
  const tables = isJsonObject(record) && isJsonObject(record.tables) ? record.tables : undefined;
  const rows = Array.isArray(tables?.gen_metadata) ? tables.gen_metadata : [];
  const generations: Generation[] = [];
  for (const row of rows) {
    if (!isJsonObject(row) || typeof row.data !== "string") continue;

    const { step_indices, chat_model } = GENERATOR_METADATA.decode(base64ToBlob(row.data));
    generations.push({
      lastRow: Math.max(-1, ...(step_indices ?? [])),
      placeholder: chat_model?.model,
      name: chat_model?.response_model,
      inputTokens: Number(chat_model?.usage?.input_tokens ?? 0),
    });
  }

  return generations;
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

// The stored row of a step read from the store; none for a step from elsewhere.
function storedRow(step: Step): number | undefined {
  const record = verbatimExtension("step", step)?.record;
  const columns = isJsonObject(record) && isJsonObject(record.columns) ? record.columns : undefined;

  return typeof columns?.idx === "number" ? columns.idx : undefined;
}

// The input tokens the last call agy made reported, which it measures its context by: the last generator row's,
// unless a checkpoint came after it, whose summary call leaves no generator row and keeps its usage on the
// checkpoint step, read back as agy's own count, the cache counts the file's input covers taken off again (measured:
// the turn after a compaction of a 95,000-token history was not trimmed).
function lastReportedInput(generations: readonly Generation[], steps: readonly Step[]): number {
  const generation = generations.at(-1);
  const checkpoint = steps.findLast(
    (step) => step.compaction !== undefined && step.metrics?.input_tokens !== undefined,
  );
  const checkpointRow = checkpoint === undefined ? undefined : storedRow(checkpoint);
  if (checkpointRow !== undefined && checkpointRow > (generation?.lastRow ?? -1)) {
    return tokensOf(checkpoint?.metrics).input_tokens ?? 0;
  }

  return generation?.inputTokens ?? 0;
}

// The gateway model a stored user step was taken under, from the placeholder its configuration snapshot names;
// none for a step from elsewhere, whose written snapshot is the exemplar's.
function stepModelName(step: Step, names: ReadonlyMap<string, string>): string | undefined {
  const record = verbatimExtension("step", step)?.record;
  const payload = isJsonObject(record) && isJsonObject(record.payload) ? record.payload : undefined;
  const input = isJsonObject(payload?.user_input) ? payload.user_input : undefined;
  const config = isJsonObject(input?.user_config) ? input.user_config : undefined;
  const planner = isJsonObject(config?.planner_config) ? config.planner_config : undefined;

  return typeof planner?.plan_model === "string" ? names.get(planner.plan_model) : undefined;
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

function timeOf(field: string, iso: string): Date {
  const ms = instantOf(iso);
  if (ms === undefined)
    throw new Error(`${field} ${JSON.stringify(iso)} is not an RFC 3339 date-time`);

  return new Date(ms);
}

// Each result is a user message of its own, the call's.
function toolResult(action: Action, stepId: number): Message {
  const body: JsonObject =
    action.errored === true
      ? { error: `${TOOL_ERROR_PREFIX}${action.error?.message ?? ""}` }
      : { output: textOf(action.output) };

  return {
    role: "user",
    parts: [
      {
        type: "tool_result",
        call_id: action.action_id,
        parts: [{ type: "text", text: JSON.stringify(body) }],
      },
    ],
    origin: { from: "action", step: stepId, action: action.action_id },
  };
}

// agy spells a call's arguments with the top-level keys sorted (measured on 1.6.5 with a three-key `edit_file` call
// verbatim wrote: `new`, `old`, `path`); each value keeps its own spelling.
function sortedArguments(arguments_: JsonObject): JsonObject {
  return sortKeys(arguments_);
}

// agy sends a call only where the store holds its result step (measured on 1.6.5: the call whose image result the
// writer dropped went without its tool call); a kept action with a bare result record has one.
function resulted(action: Action): boolean {
  return ran(action) || verbatimExtension("action", action)?.record !== undefined;
}

// The ids the store holds an unchanged step's calls under, by position, which is the reader's order; a changed step
// is written with the ids its actions carry, so each of them is its own.
function storedCallIds(step: Step): string[] {
  if (unchangedSinceRead(step) === undefined) return [];
  const record = verbatimExtension("step", step)?.record;
  const payload = isJsonObject(record) && isJsonObject(record.payload) ? record.payload : undefined;
  const response = isJsonObject(payload?.planner_response) ? payload.planner_response : undefined;
  const calls = Array.isArray(response?.tool_calls) ? response.tool_calls : [];

  return calls.map((call) => (isJsonObject(call) && typeof call.id === "string" ? call.id : ""));
}

// agy replays the first call stored under an id and its result alone (measured on 1.6.5 with two calls under
// one id), so an action the reader named by its ordinal is left out of an unchanged step; a changed step is
// written as its actions name their calls, each id its own.
function sentActions(step: Step): Action[] {
  const stored = storedCallIds(step);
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

function assistantMessages(step: Step, stepId: number): Message[] {
  const parts: Message["parts"][number][] = [];
  const reply = textOf(step.content);
  if (reply !== "") parts.push({ type: "text", text: reply });
  const actions = sentActions(step).filter(resulted);
  for (const action of actions) {
    parts.push({
      type: "tool_call",
      id: action.action_id,
      name: action.name,
      arguments: sortedArguments(action.arguments ?? {}),
    });
  }

  const calls = actions.map((action) => action.action_id);

  return [
    { role: "assistant", parts, origin: callsOrigin(stepId, calls, reply === "" ? 0 : 1) },
    ...actions.filter(answered).map((action) => toolResult(action, stepId)),
  ];
}

function isInjectedSystemMessage(step: Step): boolean {
  return (step.content ?? []).some(
    (part) => verbatimExtension("part", part)?.injected.kind === INJECTED_SYSTEM_MESSAGE,
  );
}

/** What the history walk carries from step to step, and what its first message came from once one is there. */
interface History {
  readonly messages: Message[];
  readonly requests: string[];
  readonly model: string;
  readonly names: ReadonlyMap<string, string>;
  /** The gateway model the last user step was taken under, once one is known; `null` before the first. */
  modelName: string | undefined | null;
  opening?: "user" | "summary" | "other";
}

/** The messages a history walk produced, what the first of them came from, and the last user step's model. */
interface HistoryWalk {
  readonly messages: Message[];
  readonly opening: History["opening"];
  readonly modelName: History["modelName"];
}

function stepTime(step: Step, now: Date): Date {
  return step.start_time === undefined ? now : timeOf("start_time", step.start_time);
}

function ownTime(step: Step): Date | undefined {
  return step.start_time === undefined ? undefined : timeOf("start_time", step.start_time);
}

// agy prints a model's name only while the gateway serves it: a step taken under another model shows an empty name.
function displayOf(name: string | undefined, model: string): string {
  return name === model ? model : OTHER_MODEL;
}

// The settings-change block a user step carries: the first names the model it was taken under, a later one only
// when its model differs from the step before (measured with two gateway models: `from None to .`, then
// `from  to model-b` under the second); a step from elsewhere carries the first block alone, naming the current model.
function settingsChangeOf(history: History, step: Step): string {
  const name = stepModelName(step, history.names);
  const previous = history.modelName;
  history.modelName = name;
  if (previous === null) {
    return settingsChange(
      "None",
      name === undefined ? history.model : displayOf(name, history.model),
    );
  }
  if (name === undefined || name === previous) return "";

  return settingsChange(displayOf(previous, history.model), displayOf(name, history.model));
}

// One step's messages, each naming the step: a compaction replaces everything before it with its summary, a user
// step is wrapped with its time and its settings change where one is due, a model step is itself and its results,
// and an injected system message is wrapped as one.
function addStep(history: History, step: Step, stepId: number, now: Date): void {
  const origin: Origin = { from: "step", step: stepId };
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
    const change = settingsChangeOf(history, step);
    added.push(text(`${userRequest(userText, ownTime(step))}${change}`, origin));
    history.requests.push(userText);
  } else if (step.source === "agent") {
    added.push(...assistantMessages(step, stepId));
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
  generations: readonly Generation[],
  model: string,
  now: Date,
): HistoryWalk {
  const history: History = {
    messages: [],
    requests: [],
    model,
    names: modelNamesOf(generations),
    modelName: null,
  };
  for (const [index, step] of trajectory.steps.entries()) {
    addStep(history, step, stepIdAt(trajectory, index), now);
  }

  return { messages: history.messages, opening: history.opening, modelName: history.modelName };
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

/** The two parts of a compaction request no trajectory changes: what agy opens the history with, and its summary instruction at the end. */
interface CompactionFrame {
  readonly opening: Message;
  readonly instruction: Message;
}

// The compaction body's first message is the `Continue` agy puts before a tool-calling assistant message once the
// first user message is trimmed, and its last is agy's summary instruction; both are blocks agy puts in.
function compactionFrame(compaction: Request): CompactionFrame {
  const opening = compaction.messages?.[0];
  const instruction = compaction.messages?.at(-1);
  if (opening === undefined || instruction === undefined) {
    throw new Error("the profile's compaction request has no messages");
  }

  return {
    opening: { ...opening, origin: { from: "injected", kind: COMPACTION_OPENING } },
    instruction: { ...instruction, origin: { from: "injected", kind: COMPACTION_INSTRUCTION } },
  };
}

// The new turn's settings change: the current model from None when no user step was taken under one yet, an
// emptied other name to the current one when the last step's model is another (`from  to model-b`, measured),
// none when it is the current one or unknown.
function turnSettingsChange(last: History["modelName"], model: string): string {
  if (last === null) return settingsChange("None", model);
  if (last === undefined || last === model) return "";

  return settingsChange(OTHER_MODEL, model);
}

// The live body the turn clones from: the compaction body for a compaction, else the turn body.
function baseOf(profile: Profile, turn: Turn): Request {
  if (turn.type !== "compact") return openaiChat.parse(profile.request.turn, profile.harness);
  if (profile.request.compact === null) {
    throw new Error(
      "the profile holds no compaction request; the probe build found none for this version",
    );
  }

  return openaiChat.parse(profile.request.compact, profile.harness);
}

/**
 * The request agy would send for `turn` on the document's trajectory, in the neutral shape.
 *
 * @throws {Error} the placement's harness home is not its OS home, the trajectory names no model and the slots give
 *   none, the date slot is not a calendar date in YYYY-MM-DD, a step's time is not RFC 3339, or the profile holds
 *   no compaction request for a compaction turn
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
  const generations = generationsOf(trajectory);
  const history = historyMessages(trajectory, generations, model, now);
  const change = turnSettingsChange(history.modelName, model);
  // agy compacts only a conversation it generated in: `/compact` on another goes as a plain turn (measured on a
  // written document). A plain turn past the bound is its own compaction first, the turn's text where `/compact`
  // would stand.
  const over = lastReportedInput(generations, steps) > CONTEXT_BOUND;
  const compacting = generations.length > 0 && (turn.type === "compact" || over);
  const base = baseOf(profile, compacting ? { type: "compact" } : turn);
  const frame = compacting ? compactionFrame(base) : undefined;
  const kept = frame !== undefined && over ? trimmed(history, frame.opening) : history.messages;
  const messages = [
    ...kept,
    text(`${userRequest(turnText, now)}${change}`, { from: "turn" }),
    ...notice,
    ...(frame === undefined ? [] : [frame.instruction]),
  ];
  const conversation = conversationNameOf(profile, conversationIdOf(trajectory));
  const request = {
    ...base,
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
