// The next-turn Chat Completions request as agy would send it. The profile's live request is the base: its wire
// body is parsed, its slots filled by the profile's rules, and only what the trajectory and the placement decide
// is recomputed, each by one rule here. The rules are what the probe showed on agy 1.6.4; the tests' profile
// fixture holds the exemplar of each block they produce. A compaction is the `/compact` turn: the history, that
// turn, and agy's summary instruction, which the profile's compaction body carries.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parse as parseYaml } from "yaml";
import type { Action, Step, TrajectoryWithSteps } from "../../atif/records.ts";
import { verbatimExtension } from "../../atif/records.ts";
import type { JsonObject } from "../../json.ts";
import { isJsonObject } from "../../json.ts";
import type { Profile, SlotValues } from "../../profile/records.ts";
import { fillRequest, localDate } from "../../profile/slots.ts";
import { openaiChat } from "../../request/dialects/openai-chat.ts";
import type { Message, Request, SystemBlock } from "../../request/records.ts";
import type { Placement, SessionDocument, Turn } from "../records.ts";
import { INJECTED_SYSTEM_MESSAGE } from "./records.ts";
import { answered, instantOf, textOf } from "./session/util.ts";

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
const FRONTMATTER = /^---\r?\n(?<head>[\s\S]*?)\r?\n---/;
const LOCAL_DATE = /^(?<year>\d{4})-(?<month>\d{2})-(?<day>\d{2})$/;

/** The rule files agy reads from the workspace, in the order the derived prompt lists them. */
export const RULE_FILES: readonly string[] = ["GEMINI.md", "AGENTS.md"];

interface Skill {
  readonly name: string;
  readonly path: string;
  readonly description: string;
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

function text(content: string): Message {
  return { role: "user", parts: [{ type: "text", text: content }] };
}

// A skill's name and description are its SKILL.md frontmatter; a missing field falls back to the folder name.
function skillOf(dir: string, path: string): Skill {
  const head = FRONTMATTER.exec(readFileSync(path, "utf8"))?.groups?.head;
  let data: unknown;
  try {
    data = head === undefined ? undefined : parseYaml(head);
  } catch (error) {
    throw new Error(
      `${path}: frontmatter is not YAML: ${error instanceof Error ? error.message : error}`,
    );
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

// The skills list sits between its header and the block's close; the workspace's own lines are rebuilt from the
// placement, the built-in ones kept, and every skill sorted by name.
function withSkills(prompt: string, workspace: string, skills: readonly Skill[]): string {
  const header = prompt.indexOf(SKILLS_HEADER);
  if (header === -1) return prompt;

  const listStart = header + SKILLS_HEADER.length;
  const close = prompt.indexOf(SKILLS_CLOSE, listStart);
  if (close === -1) throw new Error("the system prompt's skills block has no closing tag");

  const own = `${join(workspace, SKILLS_DIR)}/`;
  const lines = prompt.slice(listStart, close).split("\n");
  const listed: Skill[] = [];
  const rest: string[] = [];
  for (const line of lines) {
    const groups = SKILL_LINE.exec(line)?.groups;
    if (groups === undefined) rest.push(line);
    else if (!(groups.path as string).startsWith(own)) listed.push(groups as unknown as Skill);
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

function systemBlocks(blocks: readonly SystemBlock[], workspace: string): SystemBlock[] {
  const skills = workspaceSkills(workspace);

  return blocks.map((block) => ({
    ...block,
    text: withUserRules(withSkills(block.text, workspace, skills), workspace),
  }));
}

function timeOf(field: string, iso: string): Date {
  const ms = instantOf(iso);
  if (ms === undefined)
    throw new Error(`${field} ${JSON.stringify(iso)} is not an RFC 3339 date-time`);

  return new Date(ms);
}

function toolResult(action: Action): Message {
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
  };
}

function assistantMessages(step: Step): Message[] {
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

  return [{ role: "assistant", parts }, ...(step.actions ?? []).filter(answered).map(toolResult)];
}

function isInjectedSystemMessage(step: Step): boolean {
  return (step.content ?? []).some(
    (part) => verbatimExtension("part", part)?.injected.kind === INJECTED_SYSTEM_MESSAGE,
  );
}

/** What the history walk carries from step to step. */
interface History {
  readonly messages: Message[];
  readonly requests: string[];
  settingsShown: boolean;
}

function stepTime(step: Step, now: Date): Date {
  return step.start_time === undefined ? now : timeOf("start_time", step.start_time);
}

// One step's messages: a compaction replaces everything before it with its summary, a user step is wrapped with
// its time and, the first time, the settings change, a model step is itself and its results, and an injected
// system message is wrapped as one.
function addStep(history: History, step: Step, model: string, now: Date): void {
  if (step.compaction !== undefined) {
    history.messages.length = 0;
    history.messages.push(text(contextSummary(step, history.requests, stepTime(step, now))));
  } else if (step.source === "user") {
    const userText = textOf(step.content);
    const change = history.settingsShown ? "" : settingsChange(model);
    history.messages.push(text(`${userRequest(userText, stepTime(step, now))}${change}`));
    history.requests.push(userText);
    history.settingsShown = true;
  } else if (step.source === "agent") {
    history.messages.push(...assistantMessages(step));
  } else if (isInjectedSystemMessage(step)) {
    history.messages.push(text(systemMessage(textOf(step.content))));
  }
}

function historyMessages(steps: readonly Step[], model: string, now: Date): Message[] {
  const history: History = { messages: [], requests: [], settingsShown: false };
  for (const step of steps) addStep(history, step, model, now);

  return history.messages;
}

// The gateway model id is the caller's slot value, else the trajectory's: its agent's model, or the first model a
// step names.
function modelOf(trajectory: TrajectoryWithSteps, slots: SlotValues): string {
  const named =
    slots.model ??
    trajectory.trajectory.agent.model?.name ??
    trajectory.steps.find((step) => step.model?.name !== undefined)?.model?.name;
  if (named === undefined)
    throw new Error("the trajectory names no model, so there is no model to ask for");

  return named;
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

// The compaction body's last message is agy's summary instruction, the one part of it a trajectory never changes.
function compactionInstruction(profile: Profile): Message {
  if (profile.request.compact === null) {
    throw new Error(
      "the profile holds no compaction request; the probe build found none for this version",
    );
  }

  const parsed = openaiChat.parse(profile.request.compact, profile.harness);
  const last = parsed.messages?.at(-1);
  if (last === undefined) throw new Error("the profile's compaction request has no messages");

  return last;
}

/**
 * The request agy would send for `turn` on the document's trajectory, in the neutral shape.
 *
 * @throws {Error} the trajectory names no model and the slots give none, the date slot is not a calendar date in
 *   YYYY-MM-DD, a step's time is not RFC 3339, or the profile holds no compaction request for a compaction turn
 */
export function deriveRequest(
  document: SessionDocument,
  profile: Profile,
  turn: Turn,
  placement: Placement,
  slots: SlotValues,
): Request {
  const { trajectories } = document.trajectory;
  const [trajectory, ...rest] = trajectories;
  if (trajectory === undefined || rest.length > 0) {
    throw new Error(
      `antigravity derives one trajectory per conversation; the document has ${trajectories.length}`,
    );
  }
  // agy's cwd never ends in a separator; a placement's workspace spelled with one would leave a double slash
  // in every path the slot fills and defeat the prefix that tells the probe's own skill lines apart.
  const workspace = resolve(placement.workspace);
  const model = modelOf(trajectory, slots);
  const date = slots.date ?? localDate();
  const now = turnTime(date);
  const { steps } = trajectory;
  const firstUser = !steps.some((step: Step) => step.source === "user");
  const change = firstUser ? settingsChange(model) : "";
  const turnText = turn.type === "compact" ? COMPACT_TURN : turn.text;
  const messages = [
    ...historyMessages(steps, model, now),
    text(`${userRequest(turnText, now)}${change}`),
    text(systemMessage(resumeNotice(now))),
  ];

  const wire = turn.type === "compact" ? profile.request.compact : profile.request.turn;
  const base = openaiChat.parse(wire ?? profile.request.turn, profile.harness);
  const values: SlotValues = {
    ...slots,
    cwd: workspace,
    home: placement.home,
    model,
    date,
  };
  const instruction = turn.type === "compact" ? [compactionInstruction(profile)] : [];
  const filled = fillRequest({ ...base, messages: instruction }, profile.prompt.slots, values);

  return {
    ...filled,
    system: systemBlocks(filled.system ?? [], workspace),
    messages: [...messages, ...(filled.messages ?? [])],
  };
}
