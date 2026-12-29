// The next-turn Chat Completions request as agy would send it. The profile arrives with its measured fields filled
// for this request, so its live request is the base: its wire body is parsed, and only what the trajectory and the
// placement decide is recomputed, each by one rule here. The rules are what the probe showed on agy 1.6.4; the
// tests' profile fixture holds the exemplar of each block they produce. A compaction is the `/compact` turn: the
// history behind the compaction body's opening message, that turn, the notice, and agy's summary instruction, both
// taken from the profile's compaction body.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { parse as parseYaml } from "yaml";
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
import { messageOf } from "../../../shared/error.ts";
import type { JsonObject } from "../../../shared/json.ts";
import { isJsonObject } from "../../../shared/json.ts";
import type { HomePath, Placement, SessionDocument, Turn } from "../../contract/records.ts";
import { homeOf, INJECTED_SYSTEM_MESSAGE, UUID_SOURCE } from "../harness/records.ts";
import { answered, instantOf, textOf } from "../session/util.ts";
import { conversationIdOf } from "../session/write.ts";

// The conversation id agy spells twice in its system prompt, and the wall clock it stamps into the new turn's local
// time line and a resumed turn's restart notice, in ISO 8601 form with the machine's offset.
const UNSTABLE_RULES: readonly UnstableRule[] = [
  { pattern: UUID_PATTERN, kind: "conversation-id" },
  ISO_TIMESTAMP,
];
const SKILLS_DIR = join(".agents", "skills");
const SKILL_FILE = "SKILL.md";
const SKILLS_HEADER = "Available skills:\n";
const SKILLS_CLOSE = "</skills>\n";
const SKILL_LINE = /^- (?<name>.*?) \((?<path>.*?)\): (?<description>.*)$/;
const USER_RULES_SPAN = /<user_rules>\n[\s\S]*?<\/user_rules>\n/;
const USER_RULES_PREAMBLE =
  "The following are user-defined rules that you MUST ALWAYS FOLLOW WITHOUT ANY EXCEPTION. These rules take precedence over any other instructions.\n" +
  "Review them carefully and always take them into account when you generate responses and code:\n";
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
const TOOL_ERROR_PREFIX = "Encountered error in tool execution: ";

// The blocks agy puts in that no step holds, by the names GAPS.md gives them.
const RESUME_NOTICE_KIND = "resume-notice";
const COMPACTION_OPENING = "compaction-opening";
const COMPACTION_INSTRUCTION = "compaction-instruction";
const FRONTMATTER = /^---\r?\n(?<head>[\s\S]*?)\r?\n---/;
const LOCAL_DATE = /^(?<year>\d{4})-(?<month>\d{2})-(?<day>\d{2})$/;
const UUID_IN_TEXT = new RegExp(UUID_SOURCE, "gi");

/** The rule files agy reads from the workspace, in the order the derived prompt lists them. */
export const RULE_FILES: readonly string[] = ["GEMINI.md", "AGENTS.md"];

/** One skill as the prompt lists it: the frontmatter's name and description, and the SKILL.md path. */
export interface Skill {
  readonly name: string;
  readonly path: string;
  readonly description: string;
}

/** The conversation the prompt names: the probe's own ids as the profile's prompt spells them, and the one to write. */
interface ConversationName {
  readonly probeIds: readonly string[];
  readonly id: string;
}

/**
 * A slot's text as agy prints it, wherever it refers to it: a path slot resolved, since agy prints its cwd and
 * home with no trailing separator and one would leave a double slash in every path built on it; any other value
 * as it is.
 */
export function slotSite(name: SlotName, value: string): SlotSite {
  return { before: "", text: name === "cwd" || name === "home" ? resolve(value) : value };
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

function userRequest(text: string, time: Date): string {
  return (
    `<USER_REQUEST>\n${text}\n</USER_REQUEST>\n` +
    `<ADDITIONAL_METADATA>\nThe current local time is: ${localTime(time)}.\n</ADDITIONAL_METADATA>`
  );
}

function settingsChange(model: string): string {
  return (
    "\n<USER_SETTINGS_CHANGE>\n" +
    `The user changed setting \`Model Selection\` from None to ${model}. No need to comment on this change if the user doesn't ask about it. If reporting what model you are, please use a human readable name instead of the exact string.\n` +
    "</USER_SETTINGS_CHANGE>"
  );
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
  const listed = requests.map((text, index) => `${index + 1}. ${text}`).join("\n");

  return (
    `${CONTEXT_SUMMARY_HEAD}This summary was generated at ${localTime(time)}.\n\n` +
    `${CONTEXT_SUMMARY_REQUESTS}${listed}\n\n` +
    `# Previous Session Summary:\n${step.compaction?.summary ?? ""}\n\n${CONTEXT_SUMMARY_TAIL}`
  );
}

function text(content: string, origin: Origin): Message {
  return { role: "user", parts: [{ type: "text", text: content }], origin };
}

// A skill's name and description are its SKILL.md frontmatter; a missing field falls back to the folder name.
function skillOf(dir: string, path: string): Skill {
  const head = FRONTMATTER.exec(readFileSync(path, "utf8"))?.groups?.head;
  let data: unknown;
  try {
    data = head === undefined ? undefined : parseYaml(head);
  } catch (error) {
    throw new Error(`${path}: frontmatter is not YAML: ${messageOf(error)}`);
  }
  const fields = isJsonObject(data) ? data : {};

  return {
    name: typeof fields.name === "string" ? fields.name : dir,
    path,
    description: typeof fields.description === "string" ? fields.description : "",
  };
}

function workspaceSkills(workspace: string): Skill[] {
  const root = join(workspace, SKILLS_DIR);
  if (!existsSync(root)) return [];

  const skills: Skill[] = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const path = join(root, entry.name, SKILL_FILE);
    if (entry.isDirectory() && existsSync(path)) skills.push(skillOf(entry.name, path));
  }

  return skills;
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
 * The prompt with its skills list rebuilt: the workspace's own lines replaced by `skills`, the built-in ones kept,
 * every skill sorted by name. Every path is normalized as `workspace` is, so a line is the workspace's own when it
 * lies under the workspace's skills directory, and a kept line never carries the separator a filled slot brought.
 * Pure: the placement's skills are read by the derive and handed in.
 */
export function withSkills(prompt: string, workspace: string, skills: readonly Skill[]): string {
  const header = prompt.indexOf(SKILLS_HEADER);
  if (header === -1) return prompt;

  const listStart = header + SKILLS_HEADER.length;
  const close = prompt.indexOf(SKILLS_CLOSE, listStart);
  if (close === -1) throw new Error("the system prompt's skills block has no closing tag");

  const own = `${join(workspace, SKILLS_DIR)}${sep}`;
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
    if (!path.startsWith(own)) {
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

// The rule files agy finds in the workspace go into one block right after the skills; none means no block.
function withUserRules(prompt: string, workspace: string): string {
  const rules = RULE_FILES.map((name) => join(workspace, name)).filter((path) => existsSync(path));
  const stripped = prompt.replace(USER_RULES_SPAN, "");
  if (rules.length === 0) return stripped;
  if (!stripped.includes(SKILLS_CLOSE)) {
    throw new Error("the system prompt has no skills block to put the user rules after");
  }

  const body = rules
    .map((path) => `<RULE[${path}]>\n${readFileSync(path, "utf8")}\n</RULE[${path}]>\n`)
    .join("");
  const block = `<user_rules>\n${USER_RULES_PREAMBLE}${body}</user_rules>\n`;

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

// The prompt names the conversation agy runs, twice on 1.6.4 (its id line and its artifact directory); the probe's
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
  workspace: string,
  conversation: ConversationName | undefined,
): SystemBlock[] {
  const skills = workspaceSkills(workspace);

  return blocks.map((block) => ({
    ...withText(
      block,
      withConversation(
        withUserRules(withSkills(block.text, workspace, skills), workspace),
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

function assistantMessages(step: Step, stepId: number): Message[] {
  const parts: Message["parts"][number][] = [];
  const reply = textOf(step.content);
  if (reply !== "") parts.push({ type: "text", text: reply });
  for (const action of step.actions ?? []) {
    parts.push({
      type: "tool_call",
      id: action.action_id,
      name: action.name,
      arguments: action.arguments ?? {},
    });
  }

  const calls = (step.actions ?? []).map((action) => action.action_id);

  return [
    { role: "assistant", parts, origin: callsOrigin(stepId, calls, reply === "" ? 0 : 1) },
    ...(step.actions ?? []).filter(answered).map((action) => toolResult(action, stepId)),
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
  settingsShown: boolean;
  opening?: "user" | "summary" | "other";
}

/** The messages a history walk produced, and what the first of them came from. */
interface HistoryWalk {
  readonly messages: Message[];
  readonly opening: History["opening"];
}

function stepTime(step: Step, now: Date): Date {
  return step.start_time === undefined ? now : timeOf("start_time", step.start_time);
}

// One step's messages, each naming the step: a compaction replaces everything before it with its summary, a user
// step is wrapped with its time and, the first time, the settings change, a model step is itself and its results,
// and an injected system message is wrapped as one.
function addStep(history: History, step: Step, stepId: number, model: string, now: Date): void {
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
    const change = history.settingsShown ? "" : settingsChange(model);
    added.push(text(`${userRequest(userText, stepTime(step, now))}${change}`, origin));
    history.requests.push(userText);
    history.settingsShown = true;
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

function historyMessages(trajectory: TrajectoryWithSteps, model: string, now: Date): HistoryWalk {
  const history: History = { messages: [], requests: [], settingsShown: false };
  for (const [index, step] of trajectory.steps.entries()) {
    addStep(history, step, stepIdAt(trajectory, index), model, now);
  }

  return { messages: history.messages, opening: history.opening };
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

// The compaction body's first message stands in for the first history message (`Continue` on 1.6.4), and its last
// is agy's summary instruction; both are blocks agy puts in.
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
    );
  }
  // agy has one home, which the home slot already filled; a placement with two is for a run it cannot make.
  homeOf(placement);
  const workspace = resolve(placement.workspace);
  const model = slots.model ?? modelOf(document.trajectory);
  if (model === undefined) {
    throw new Error("the trajectory names no model, so there is no model to ask for");
  }

  const now = turnTime(slots.date ?? localDate());
  const { steps } = trajectory;
  const firstUser = !steps.some((step: Step) => step.source === "user");
  const change = firstUser ? settingsChange(model) : "";
  const turnText = turn.type === "compact" ? COMPACT_TURN : turn.text;
  // The notice says the server restarted; a conversation agy starts on this turn gets none.
  const notice =
    steps.length === 0
      ? []
      : [text(systemMessage(resumeNotice(now)), { from: "injected", kind: RESUME_NOTICE_KIND })];
  const base = baseOf(profile, turn);
  const history = historyMessages(trajectory, model, now);
  const frame = turn.type === "compact" ? compactionFrame(base) : undefined;
  // Measured on a history that opens with a user turn; one that opens with a context summary keeps it.
  if (frame !== undefined && history.opening === "user") history.messages[0] = frame.opening;
  const messages = [
    ...history.messages,
    text(`${userRequest(turnText, now)}${change}`, { from: "turn" }),
    ...notice,
    ...(frame === undefined ? [] : [frame.instruction]),
  ];
  const conversation = conversationNameOf(profile, conversationIdOf(trajectory));
  const request = {
    ...base,
    system: systemBlocks(base.system ?? [], workspace, conversation),
    messages,
  };

  // The same gate every derivation passes: every block and message names what it renders, or the derive is wrong.
  return withOrigins(request, originsOf(request));
}

/** agy reads nothing under its home for a request: the rule files and the skills it prints are the workspace's. */
export function placementPaths(): readonly HomePath[] {
  return [];
}

/**
 * What varies where the two probe runs disagreed, by the token around the span: a UUID is the conversation id, an
 * ISO 8601 time is `timestamp`.
 *
 * @throws {Error} no rule's match holds the span on both sides, naming the slices
 */
export const unstableSpan = spanNamer(UNSTABLE_RULES);
