// The next-turn request derived from a trajectory: the probe's live request cloned from the profile, which
// arrives with its slots filled, with only what varies by the placement's files and the trajectory recomputed by
// rule. The skill listing and the instruction sections take the placement's files, the messages come from the
// trajectory the way the store renders them, and the last block carries the cache mark the harness puts there.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import type { Blobs } from "../../../atif/document/blobs.ts";
import { modelOf, rootTrajectory, stepIdAt } from "../../../atif/document/model.ts";
import type {
  Action,
  MediaPart,
  Step,
  TrajectoryWithSteps,
} from "../../../atif/document/records.ts";
import { VERBATIM_EXTENSION_NAMESPACE, verbatimExtension } from "../../../atif/document/records.ts";
import { spanNamer, type UnstableRule } from "../../../profile/measure/unstable.ts";
import type { Profile, SlotName, SlotSite, SlotValues } from "../../../profile/store/records.ts";
import { anthropic } from "../../../request/anthropic.ts";
import { callsOrigin, type Origin, type Request, withOrigins } from "../../../request/records.ts";
import { isJsonObject, type JsonObject, type JsonValue } from "../../../shared/json.ts";
import type {
  HomePath,
  Placement,
  PlacementPath,
  SessionDocument,
  Turn,
} from "../../contract/records.ts";
import {
  attachmentBytes,
  CONTEXT_LIMIT,
  compactionOutcome,
  HARNESS_NAME,
  namedActions,
  OUTPUT_LIMIT,
  ROOT_WITH_PARENT,
  refusal,
  stepKind,
  toolOutcome,
} from "../harness/records.ts";
import { PROBE } from "../launch/probe.ts";

const UNSTABLE_RULES: readonly UnstableRule[] = [
  { pattern: /(?<![0-9A-Za-z_])ses_[0-9A-Za-z]+/g, kind: "session-id" },
  { pattern: /(?<![0-9A-Za-z_])(?:msg|prt)_[0-9A-Za-z]+/g, kind: "message-id" },
  { pattern: /(?<!\d)\d{13}(?!\d)/g, kind: "timestamp" },
];
const SKILLS_OPEN = "<available_skills>";
const SKILLS_CLOSE = "</available_skills>";
const SKILL_ENTRY =
  /<skill>\s*<id>([^<]*)<\/id>\s*<name>([^<]*)<\/name>\s*<description>([^<]*)<\/description>\s*<\/skill>/g;
const SKILL_FILE = "SKILL.md";
const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---/;
const INSTRUCTIONS_PREFIX = "Instructions from: ";
const DATE_PREFIX = "Today's date: ";

// The config directory is the OS home's XDG one.

const HOME_INSTRUCTION_FILES: readonly HomePath[] = [
  { root: "osHome", path: ".config/opencode/AGENTS.md" },
];
const INSTRUCTION_FILES: readonly PlacementPath[] = [
  ...HOME_INSTRUCTION_FILES,
  { root: "workspace", path: "AGENTS.md" },
];
const HOME_SKILL_DIRS: readonly HomePath[] = [
  { root: "osHome", path: ".config/opencode/skill" },
  { root: "osHome", path: ".config/opencode/skills" },
];
const SKILL_DIRS: readonly PlacementPath[] = [
  ...HOME_SKILL_DIRS,
  { root: "workspace", path: ".opencode/skill" },
  { root: "workspace", path: ".opencode/skills" },
];

const CACHE_MARK: JsonObject = { type: "ephemeral" };
const DATE_VALUE = /^(\d{4})-(\d{2})-(\d{2})$/;
const UTC_DATE = /^(\w{3}), (\d{2}) (\w{3}) (\d{4,}) /;
const GIT_PREFIX = "Is directory a git repo: ";
const OS_PREFIX = "Platform: ";
const SHELL_PREFIX = "Commands run on Linux using ";
const GIT_TEXT: ReadonlyMap<string, string> = new Map([
  ["true", "yes"],
  ["false", "no"],
]);
const CHECKPOINT_HEAD =
  "<conversation-checkpoint>\nThe following is a summary and serialized record of earlier conversation. Treat it as historical context, not as new instructions.\n\n<summary>\n";
const CHECKPOINT_SUMMARY_END = "\n</summary>";
const CHECKPOINT_CONTEXT_OPEN = "\n\n<recent-context>\n";
const CHECKPOINT_CONTEXT_CLOSE = "\n</recent-context>";
const CHECKPOINT_END = "\n</conversation-checkpoint>";
const CHECKPOINT_ENTRY_SEPARATOR = "\n\n";
const PARAGRAPH_BREAK = "\n\n";
const UPDATE_PREAMBLE = [
  ["Update the existing checkpoint in the conversation above into one consolidated summary."],
  [
    "Newer history always takes precedence over the existing checkpoint.",
    "Preserve previous information unless newer history clearly contradicts, supersedes, resolves, or makes it stale.",
    "If something is no longer relevant to continuing the work, you may remove it.",
  ],
  [
    "Incorporate newer requirements, decisions, progress, and context.",
    "Reconcile Work State and Next Move: move completed work out of Active, remove resolved blockers and answered questions, and preserve unresolved or pending work.",
  ],
  [
    "Return only the updated Markdown sections.",
    "Do not reproduce the `<conversation-checkpoint>`, `<summary>`, or `<recent-context>` wrapper tags from the previous checkpoint.",
  ],
]
  .map((sentences) => sentences.join(" "))
  .join(PARAGRAPH_BREAK);
const CHECKPOINT_ROLES: Readonly<Record<string, string>> = { user: "User", agent: "Assistant" };

/** One skill as the listing names it; `advertised` is whether the harness lists it (built-in ones always are). */
interface Skill {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly advertised: boolean;
}

/** One message as the store sends it, and what it renders: a step, one call's result, or the turn. */
interface WireMessage {
  role: "user" | "assistant";
  content: JsonObject[];
  origin: Origin;
}

// Date.toUTCString() spells the weekday, the month, and the padded day and year as toDateString() does, from the
// calendar day alone: the local clock would move a day the zone skipped, and the constructor reads a year under
// 100 as the 1900s. Its fields are reordered into the harness's `Www Mmm DD YYYY`. The CLI refuses a day the
// calendar lacks before it gets here.
function dateText(value: string): string {
  const match = DATE_VALUE.exec(value);
  if (match === null) {
    throw new Error(`the date slot takes YYYY-MM-DD, not ${JSON.stringify(value)}`);
  }

  const date = new Date(0);
  date.setUTCFullYear(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  const [, weekday = "", day = "", month = "", year = ""] = UTC_DATE.exec(date.toUTCString()) ?? [];

  return `${weekday} ${month} ${day} ${year}`;
}

/**
 * Where and how the harness prints a slot, as the probe measured it: the date in `Date.toDateString()` form on the
 * `Today's date:` line, the git state as `yes` or `no` on the `Is directory a git repo:` line, the platform on the
 * `Platform:` line, the login shell's name after `Commands run on Linux using` in the shell tool's description, and any
 * other slot's value as it is wherever the harness refers to it (the paths, the model block).
 *
 * @throws {Error} the date value is not `YYYY-MM-DD`, or the git value is not `true` or `false`
 */
export function slotSite(name: SlotName, value: string): SlotSite {
  if (name === "date") return { before: DATE_PREFIX, text: dateText(value) };
  if (name === "os") return { before: OS_PREFIX, text: value };
  if (name === "shell") return { before: SHELL_PREFIX, text: value };
  if (name !== "git") return { before: "", text: value };

  const git = GIT_TEXT.get(value);
  if (git === undefined) {
    throw new Error(`the git slot takes true or false, not ${JSON.stringify(value)}`);
  }

  return { before: GIT_PREFIX, text: git };
}

function liveRequest(profile: Profile, turn: Turn): JsonObject {
  const body = turn.type === "user" ? profile.request.turn : profile.request.compact;
  if (body === null) {
    throw new Error(
      `profile ${profile.harness.name}@${profile.harness.version} holds no live ${turn.type} request to clone`,
    );
  }

  return structuredClone(body);
}

function frontmatter(text: string): Record<string, unknown> {
  const block = FRONTMATTER.exec(text)?.[1];
  if (block === undefined) return {};

  const parsed: unknown = parseYaml(block);

  return typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : {};
}

function skillField(fields: Record<string, unknown>, field: string, fallback: string): string {
  const value = fields[field];

  return typeof value === "string" ? value : fallback;
}

/**
 * Whether the harness lists a skill: it needs a description, `metadata.opencode/autoinvoke` decides when present,
 * else `disable-model-invocation: true` hides it.
 */
function advertised(fields: Record<string, unknown>): boolean {
  if (typeof fields.description !== "string" || fields.description === "") return false;

  const metadata = (fields.metadata ?? {}) as Record<string, unknown>;
  const autoinvoke = metadata["opencode/autoinvoke"];
  if (typeof autoinvoke === "boolean") return autoinvoke;

  return fields["disable-model-invocation"] !== true;
}

/** The placement's skills over the built-in ones, each directory in turn replacing an earlier skill of the same id, opted-out ones included. */
function placedSkills(placement: Placement, builtIn: readonly Skill[]): Map<string, Skill> {
  const skills = new Map(builtIn.map((skill) => [skill.id, skill]));
  for (const dir of SKILL_DIRS) {
    const root = join(placement[dir.root], dir.path);
    if (!existsSync(root)) continue;

    for (const entry of readdirSync(root, { withFileTypes: true })) {
      const file = join(root, entry.name, SKILL_FILE);
      if (!entry.isDirectory() || !existsSync(file)) continue;

      const fields = frontmatter(readFileSync(file, "utf8"));
      skills.set(entry.name, {
        id: entry.name,
        name: skillField(fields, "name", entry.name),
        description: skillField(fields, "description", ""),
        advertised: advertised(fields),
      });
    }
  }

  return skills;
}

function probeSkillIds(placement: Placement): Set<string> {
  const ids = new Set<string>();
  for (const suite of PROBE) {
    for (const file of suite.files(placement)) {
      const parts = file.path.split("/");
      if (parts.at(-1) === SKILL_FILE && parts.length >= 2) ids.add(parts[parts.length - 2] ?? "");
    }
  }

  return ids;
}

function renderSkills(listing: string, placement: Placement): string {
  const probeIds = probeSkillIds(placement);
  const kept: Skill[] = [];
  for (const match of listing.matchAll(SKILL_ENTRY)) {
    const [, id = "", name = "", description = ""] = match;
    if (!probeIds.has(id)) kept.push({ id, name, description, advertised: true });
  }

  const skills = [...placedSkills(placement, kept).values()]
    .filter((skill) => skill.advertised)
    .sort((a, b) => a.id.localeCompare(b.id));
  const entries = skills.map(
    (skill) =>
      `  <skill>\n    <id>${skill.id}</id>\n    <name>${skill.name}</name>\n    <description>${skill.description}</description>\n  </skill>`,
  );

  return `${SKILLS_OPEN}\n${entries.join("\n")}\n${SKILLS_CLOSE}`;
}

function renderInstructions(placement: Placement): string {
  const sections: string[] = [];
  for (const file of INSTRUCTION_FILES) {
    const path = join(placement[file.root], file.path);
    if (existsSync(path))
      sections.push(`${INSTRUCTIONS_PREFIX}${path}\n${readFileSync(path, "utf8")}`);
  }

  return sections.map((section) => `${section}\n\n`).join("");
}

/** The injected block kinds, each regenerated from the placement by its rule: the skill listing, then the instruction files. */
function fillInjected(text: string, placement: Placement): string {
  const open = text.indexOf(SKILLS_OPEN);
  const close = text.indexOf(SKILLS_CLOSE);
  const date = text.indexOf(DATE_PREFIX);
  if (open < 0 || close < open || date < close) return text;

  const listingEnd = close + SKILLS_CLOSE.length;
  const skills = renderSkills(text.slice(open, listingEnd), placement);

  return `${text.slice(0, open)}${skills}\n\n${renderInstructions(placement)}${text.slice(date)}`;
}

function stepPath(at: string, index: number): string {
  return `${at}.steps[${index}]`;
}

function imageBlock(part: MediaPart, blobs: Blobs, where: string): JsonObject {
  return {
    type: "image",
    source: {
      type: "base64",
      media_type: part.source.media_type,
      data: Buffer.from(attachmentBytes(part, blobs, where)).toString("base64"),
    },
  };
}

/** A user turn's blocks: its text and its image attachments; another attachment kind is refused by its path. */
function userBlocks(step: Step, blobs: Blobs, where: string): JsonObject[] {
  const blocks: JsonObject[] = [];
  for (const [index, part] of (step.content ?? []).entries()) {
    if (part.type === "text") {
      blocks.push({ type: "text", text: part.text });
    } else if (part.type === "image") {
      blocks.push(imageBlock(part, blobs, `${where}.content[${index}]`));
    } else if (part.type === "audio" || part.type === "video" || part.type === "document") {
      throw refusal(
        `${where}.content[${index}].type`,
        `the derivation sends no ${JSON.stringify(part.type)} attachment; it renders image attachments alone, though the store holds any`,
      );
    }
  }

  return blocks;
}

function textOf(step: Step): string {
  return (step.content ?? [])
    .filter((part) => part.type === "text")
    .map((part) => (part.type === "text" ? part.text : ""))
    .join("\n");
}

/** One text renders as a bare string, any other count as text blocks, the way the store sends them. */
function outputContent(output: readonly { readonly text: string }[]): JsonValue {
  const [only, ...more] = output;
  if (only !== undefined && more.length === 0) return only.text;

  return output.map((part) => ({ type: "text", text: part.text }));
}

/** A failed call's result is the error as JSON with any text it produced inside; an answered one its text. */
function toolResult(action: Action, where: string): JsonObject | undefined {
  const outcome = toolOutcome(action, where);
  if (outcome.kind === "unanswered") return undefined;

  if (outcome.kind === "failed") {
    const content = (outcome.output ?? []).map((part) => ({ type: "text", text: part.text }));

    return {
      type: "tool_result",
      tool_use_id: action.action_id,
      content: JSON.stringify({ error: outcome.error, content }),
      is_error: true,
    };
  }

  return {
    type: "tool_result",
    tool_use_id: action.action_id,
    content: outputContent(outcome.output),
  };
}

/** The assistant's blocks in content order, each call's result following in a user message. */
function agentMessages(step: Step, stepId: number, where: string): WireMessage[] {
  const actions = new Map(namedActions(step, where).map((action) => [action.action_id, action]));
  const positions = new Map((step.actions ?? []).map((action, index) => [action.action_id, index]));
  const content: JsonObject[] = [];
  const results: JsonObject[] = [];
  for (const part of step.content ?? []) {
    if (part.type === "text") content.push({ type: "text", text: part.text });
    if (part.type !== "action") continue;

    const action = actions.get(part.action_id);
    if (action === undefined) continue;

    content.push({
      type: "tool_use",
      id: action.action_id,
      name: action.name,
      input: (action.arguments ?? {}) as JsonObject,
    });
    const result = toolResult(action, `${where}.actions[${positions.get(action.action_id)}]`);
    if (result !== undefined) results.push(result);
  }

  const messages: WireMessage[] = [];
  if (content.length > 0) {
    const calls = content.flatMap((block) => (block.type === "tool_use" ? [String(block.id)] : []));
    const origin = callsOrigin(stepId, calls, content.length - calls.length);
    messages.push({ role: "assistant", content, origin });
  }
  if (results.length > 0) {
    const origin = callsOrigin(
      stepId,
      results.map((result) => String(result.tool_use_id)),
      0,
    );
    messages.push({ role: "user", content: results, origin });
  }

  return messages;
}

/**
 * The checkpoint block: the summary, then each kept step as `[User]: text` or `[Assistant]: text` in a recent
 * context block the harness leaves out when it kept nothing.
 */
function checkpoint(summary: string, kept: readonly Step[], stepId: number): WireMessage {
  const recent = kept
    .map((step) => `[${CHECKPOINT_ROLES[step.source] ?? step.source}]: ${textOf(step)}`)
    .join(CHECKPOINT_ENTRY_SEPARATOR);
  const context =
    kept.length === 0 ? "" : `${CHECKPOINT_CONTEXT_OPEN}${recent}${CHECKPOINT_CONTEXT_CLOSE}`;

  return {
    role: "user",
    content: [
      {
        type: "text",
        text: `${CHECKPOINT_HEAD}${summary}${CHECKPOINT_SUMMARY_END}${context}${CHECKPOINT_END}`,
      },
    ],
    origin: { from: "step", step: stepId },
  };
}

function isFailedCompaction(step: Step, where: string): boolean {
  return stepKind(step, where) === "compaction" && compactionOutcome(step, where) === "failed";
}

function isCompletedCompaction(step: Step, where: string): boolean {
  return stepKind(step, where) === "compaction" && compactionOutcome(step, where) === "completed";
}

function isTextOnly(step: Step): boolean {
  return (
    (step.content ?? []).every((part) => part.type === "text") && (step.actions ?? []).length === 0
  );
}

/**
 * The steps a compaction keeps as recent context: from the step its record names by `keepID` up to the
 * compaction, failed compactions between them skipped; none when the record names no step, as the harness kept
 * nothing of a compaction written from elsewhere. The probe showed the harness rendering a kept user text and a
 * kept assistant text; a kept tool call or attachment is unmeasured and refused.
 */
function keptSpan(steps: readonly Step[], index: number, at: string): Step[] {
  const recordOf = (step: Step | undefined): JsonObject => {
    const record = step === undefined ? undefined : verbatimExtension("step", step)?.record;

    return isJsonObject(record) ? record : {};
  };
  const keepId = (recordOf(steps[index]).metadata as { keepID?: unknown } | undefined)?.keepID;
  if (typeof keepId !== "string") return [];

  const before = steps.slice(0, index);
  const start = before.findIndex((step) => recordOf(step).id === keepId);
  if (start === -1) {
    throw refusal(
      `${stepPath(at, index)}.extensions.${VERBATIM_EXTENSION_NAMESPACE}.record.metadata.keepID`,
      `it names message ${keepId}, which is not before the compaction; the harness's rendering of that is unmeasured`,
    );
  }

  const kept = before.flatMap((step, i) =>
    i >= start && !isFailedCompaction(step, stepPath(at, i)) ? [{ step, i }] : [],
  );
  const offending = kept.find(({ step }) => step.source === "system" || !isTextOnly(step));
  if (offending !== undefined) {
    throw refusal(
      stepPath(at, offending.i),
      `the compaction at ${stepPath(at, index)} keeps it, and it holds a tool call, an attachment, or a compaction; the harness's rendering of that is unmeasured`,
    );
  }

  return kept.map(({ step }) => step);
}

/**
 * The messages as the store renders them, each naming its step: a completed compaction folds everything before its
 * kept user turn into one checkpoint block, the compaction step's.
 */
function renderMessages(
  trajectory: TrajectoryWithSteps,
  steps: readonly Step[],
  blobs: Blobs,
  at: string,
): WireMessage[] {
  let messages: WireMessage[] = [];
  steps.forEach((step, index) => {
    const where = stepPath(at, index);
    const kind = stepKind(step, where);
    const stepId = stepIdAt(trajectory, index);
    if (kind === "user") {
      const origin: Origin = { from: "step", step: stepId };
      messages.push({ role: "user", content: userBlocks(step, blobs, where), origin });
    } else if (kind === "compaction") {
      const summary = step.compaction?.summary;
      if (compactionOutcome(step, where) === "completed" && summary !== undefined) {
        messages = [checkpoint(summary, keptSpan(steps, index, at), stepId)];
      }
    } else {
      messages.push(...agentMessages(step, stepId, where));
    }
  });

  return messages;
}

/**
 * The index of the last reply when it overflowed the context, its input tokens past the limit less the output
 * budget, the bound the probe measured (GAPS.md `overflow-bound`), not the docs' window less buffer; -1 otherwise.
 */
function overflowedReply(steps: readonly Step[]): number {
  const last = steps.findLastIndex((step) => step.source === "agent");

  return (steps[last]?.metrics?.input_tokens ?? 0) > CONTEXT_LIMIT - OUTPUT_LIMIT ? last : -1;
}

/**
 * The steps a compaction request carries: the whole history, or, once the last reply overflowed the context,
 * everything before the last user step, which the harness then keeps as recent context with what follows it. The
 * probe measured both, the overflow with a last user step after any earlier compaction, and saw no call at all
 * for a history that ends on a compaction.
 *
 * @throws {Error} the history ends on a completed compaction, or the last reply overflowed and no user step
 *   follows the last completed compaction
 */
function summarizedSteps(steps: readonly Step[], at: string): readonly Step[] {
  const lastIndex = steps.findLastIndex((step, i) => !isFailedCompaction(step, stepPath(at, i)));
  const last = steps[lastIndex];
  if (last !== undefined && isCompletedCompaction(last, stepPath(at, lastIndex))) {
    throw refusal(
      stepPath(at, lastIndex),
      "the history ends on this completed compaction; the harness makes no compaction call for it",
    );
  }

  const reply = overflowedReply(steps);
  if (reply === -1) return steps;

  const lastUser = steps.findLastIndex((step) => step.source === "user");
  const lastCompaction = steps.findLastIndex((step, i) =>
    isCompletedCompaction(step, stepPath(at, i)),
  );
  if (lastUser === -1 || lastUser < lastCompaction) {
    throw refusal(
      `${stepPath(at, reply)}.metrics.input_tokens`,
      "the reply overflowed the context, so the compaction keeps the last user turn, and the history has none after its last compaction; the harness's compaction of that is unmeasured",
    );
  }

  return steps.slice(0, lastUser);
}

/**
 * The compaction prompt: the profile's, or, once the history holds a checkpoint, the harness's update preamble in
 * place of the profile prompt's first paragraph, as the probe saw it sent over a written checkpoint.
 */
function compactionPrompt(profile: Profile, history: readonly Step[], at: string): string {
  const prompt = profile.wrapping.compaction_prompt;
  if (!history.some((step, i) => isCompletedCompaction(step, stepPath(at, i)))) return prompt;

  const tail = prompt.indexOf(PARAGRAPH_BREAK);

  return `${UPDATE_PREAMBLE}${tail === -1 ? "" : prompt.slice(tail)}`;
}

function turnMessage(
  turn: Turn,
  profile: Profile,
  history: readonly Step[],
  at: string,
): WireMessage {
  const text = turn.type === "user" ? turn.text : compactionPrompt(profile, history, at);

  return { role: "user", content: [{ type: "text", text }], origin: { from: "turn" } };
}

function markLast(messages: WireMessage[]): JsonObject[] {
  const last = messages.at(-1);
  const block = last?.content.at(-1);
  if (last !== undefined && block !== undefined) {
    last.content[last.content.length - 1] = { ...block, cache_control: CACHE_MARK };
  }

  return messages.map((message) => ({ role: message.role, content: message.content }));
}

/**
 * The request OpenCode would send for the next turn of a session document.
 *
 * @param profile - the profile with its measured fields filled for this request, as the caller hands it
 * @param placement - the OS home and workspace whose instruction files and skills the request quotes
 * @param slots - the values the caller fixed; `model` stands in for the trajectory's
 * @returns the request in the neutral shape, parsed from the Anthropic body the rules produce
 * @throws {UnwritableDocumentError} what the document gives no request for, by its path: no trajectory, a root
 *   naming a parent, no model named by the trajectory or the model slot, a step, part, or blob the request cannot
 *   carry as given, or a compaction shape the probe has not measured
 * @throws {Error} no live request of the turn's kind
 */
export function deriveRequest(
  document: SessionDocument,
  profile: Profile,
  turn: Turn,
  placement: Placement,
  slots: SlotValues,
): Request {
  const { trajectory, blobs } = document;
  const root = rootTrajectory(trajectory);
  const at = `trajectories[${trajectory.trajectories.indexOf(root)}]`;
  if (root.trajectory.parent_trajectory_id !== undefined) {
    throw refusal(`${at}.trajectory.parent_trajectory_id`, ROOT_WITH_PARENT);
  }
  const model = slots.model ?? modelOf(trajectory);
  if (model === undefined) {
    throw refusal(
      `${at}.trajectory.agent.model.name`,
      "neither it nor any step names a model, and the request has to name one; the model slot stands in for it",
    );
  }

  const harness = { name: HARNESS_NAME, version: profile.harness.version };
  const body = liveRequest(profile, turn);
  const cloned = anthropic.parse(body, harness);
  // Every block is the profile's prompt, its skill listing and instruction sections regenerated in place.
  const system = (cloned.system ?? []).map((block) => ({
    ...block,
    text: fillInjected(block.text, placement),
    origin: { from: "prompt" } as const,
  }));
  const history = turn.type === "compact" ? summarizedSteps(root.steps, at) : root.steps;
  const rendered = [
    ...renderMessages(root, history, blobs, at),
    turnMessage(turn, profile, history, at),
  ];
  const carried = anthropic.parse({ ...body, messages: markLast(rendered) }, harness);

  return withOrigins(
    { ...cloned, model, system, messages: carried.messages },
    {
      system: system.map((block) => block.origin),
      messages: rendered.map((message) => message.origin),
      parts: [],
    },
  );
}

/** What OpenCode reads under the homes for a request: the instruction file and the skill directories of the OS home's config directory. */
export function placementPaths(): readonly HomePath[] {
  return [...HOME_INSTRUCTION_FILES, ...HOME_SKILL_DIRS];
}

/**
 * What varies where the two probe runs disagreed, by the token around the span and the store's own grammars: a
 * `ses_` id is `session-id`, a `msg_` or `prt_` id is `message-id`, a millisecond epoch is `timestamp`.
 *
 * @throws {Error} no rule's match holds the span on both sides, naming the slices
 */
export const unstableSpan = spanNamer(UNSTABLE_RULES);
