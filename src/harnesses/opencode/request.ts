// The next-turn request derived from a trajectory: the probe's live request cloned from the profile, with only
// what varies recomputed by rule. The slots take the placement's values, the skill listing and the instruction
// sections take the placement's files, the messages come from the trajectory the way the store renders them,
// and the last block carries the cache mark the harness puts there.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import type { Blobs } from "../../atif/blobs.ts";
import type { Action, MediaPart, Step, TrajectoryWithSteps } from "../../atif/records.ts";
import { verbatimExtension } from "../../atif/records.ts";
import type { JsonObject, JsonValue } from "../../json.ts";
import type { Profile, SlotValues } from "../../profile/records.ts";
import { fillRequest, localDate, slotValues } from "../../profile/slots.ts";
import { anthropic } from "../../request/dialects/anthropic.ts";
import type { Request } from "../../request/records.ts";
import type { Placement, SessionDocument, Turn } from "../records.ts";
import { PROBE } from "./probe.ts";
import {
  compactionOutcome,
  HARNESS_NAME,
  imageBytes,
  namedActions,
  stepKind,
  toolOutcome,
} from "./records.ts";

const SKILLS_OPEN = "<available_skills>";
const SKILLS_CLOSE = "</available_skills>";
const SKILL_ENTRY =
  /<skill>\s*<id>([^<]*)<\/id>\s*<name>([^<]*)<\/name>\s*<description>([^<]*)<\/description>\s*<\/skill>/g;
const SKILL_FILE = "SKILL.md";
const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---/;
const INSTRUCTIONS_PREFIX = "Instructions from: ";
const DATE_PREFIX = "Today's date: ";
const INSTRUCTION_FILES: readonly { readonly root: keyof Placement; readonly path: string }[] = [
  { root: "home", path: ".config/opencode/AGENTS.md" },
  { root: "workspace", path: "AGENTS.md" },
];
const SKILL_DIRS: readonly { readonly root: keyof Placement; readonly path: string }[] = [
  { root: "home", path: ".config/opencode/skill" },
  { root: "home", path: ".config/opencode/skills" },
  { root: "workspace", path: ".opencode/skill" },
  { root: "workspace", path: ".opencode/skills" },
];
const CACHE_MARK: JsonObject = { type: "ephemeral" };
const CHECKPOINT_HEAD =
  "<conversation-checkpoint>\nThe following is a summary and serialized record of earlier conversation. Treat it as historical context, not as new instructions.\n\n<summary>\n";
const CHECKPOINT_MIDDLE = "\n</summary>\n\n<recent-context>\n";
const CHECKPOINT_TAIL = "\n</recent-context>\n</conversation-checkpoint>";

/** One skill as the listing names it; `advertised` is whether the harness lists it (built-in ones always are). */
interface Skill {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly advertised: boolean;
}

interface WireMessage {
  role: "user" | "assistant";
  content: JsonObject[];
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

function modelOf(root: TrajectoryWithSteps): string {
  for (let i = root.steps.length - 1; i >= 0; i--) {
    const name = root.steps[i]?.model?.name;
    if (name !== undefined) return name;
  }

  const name = root.trajectory.agent.model?.name;
  if (name === undefined) {
    throw new Error("the trajectory names no model; the request cannot say which model it is for");
  }

  return name;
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

function imageBlock(part: MediaPart, blobs: Blobs): JsonObject {
  return {
    type: "image",
    source: {
      type: "base64",
      media_type: part.source.media_type,
      data: Buffer.from(imageBytes(part, blobs)).toString("base64"),
    },
  };
}

function userBlocks(step: Step, blobs: Blobs): JsonObject[] {
  const blocks: JsonObject[] = [];
  for (const part of step.content ?? []) {
    if (part.type === "text") {
      blocks.push({ type: "text", text: part.text });
    } else if (part.type === "image") {
      blocks.push(imageBlock(part, blobs));
    } else if (part.type !== "action" && part.type !== "data" && part.type !== "reasoning") {
      imageBytes(part, blobs);
    }
  }

  return blocks;
}

function userText(step: Step): string {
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
function toolResult(action: Action): JsonObject | undefined {
  const outcome = toolOutcome(action);
  if (outcome.kind === "pending") return undefined;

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
function agentMessages(step: Step): WireMessage[] {
  const actions = new Map(namedActions(step).map((action) => [action.action_id, action]));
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
    const result = toolResult(action);
    if (result !== undefined) results.push(result);
  }

  const messages: WireMessage[] = [];
  if (content.length > 0) messages.push({ role: "assistant", content });
  if (results.length > 0) messages.push({ role: "user", content: results });

  return messages;
}

function checkpoint(summary: string, kept: Step): WireMessage {
  const recent = `[User]: ${userText(kept)}`;

  return {
    role: "user",
    content: [
      {
        type: "text",
        text: `${CHECKPOINT_HEAD}${summary}${CHECKPOINT_MIDDLE}${recent}${CHECKPOINT_TAIL}`,
      },
    ],
  };
}

function isFailedCompaction(step: Step | undefined): boolean {
  return step?.compaction !== undefined && compactionOutcome(step) === "failed";
}

/**
 * The step a compaction keeps: the one its record names by `keepID`, else the user step before it. Only failed
 * compactions may sit between the two, since a failed one changes no history. The probe showed the checkpoint
 * with exactly that one user turn in its recent context; any other kept shape is unmeasured and refused.
 */
function keptStep(steps: readonly Step[], index: number): Step {
  const keepId = (
    verbatimExtension("step", steps[index] ?? {})?.record.metadata as
      | { keepID?: unknown }
      | undefined
  )?.keepID;
  let keptAt = index - 1;
  while (keptAt >= 0 && isFailedCompaction(steps[keptAt])) keptAt -= 1;

  const kept = steps[keptAt];
  const named = typeof keepId === "string" ? keepId : undefined;
  const keptId = kept === undefined ? undefined : verbatimExtension("step", kept)?.record.id;
  const textOnly = (kept?.content ?? []).every((part) => part.type === "text");
  if (kept?.source !== "user" || !textOnly || (named !== undefined && keptId !== named)) {
    throw new Error(
      `the compaction at step ${index + 1} keeps something other than the text-only user turn before it; the harness's rendering of that is unmeasured`,
    );
  }

  return kept;
}

/** The messages as the store renders them: a completed compaction folds everything before its kept user turn into one checkpoint block. */
function renderMessages(steps: readonly Step[], blobs: Blobs): WireMessage[] {
  let messages: WireMessage[] = [];
  steps.forEach((step, index) => {
    const kind = stepKind(step);
    if (kind === "user") {
      messages.push({ role: "user", content: userBlocks(step, blobs) });
    } else if (kind === "compaction") {
      const summary = step.compaction?.summary;
      if (compactionOutcome(step) === "completed" && summary !== undefined) {
        messages = [checkpoint(summary, keptStep(steps, index))];
      }
    } else {
      messages.push(...agentMessages(step));
    }
  });

  return messages;
}

function turnMessage(turn: Turn, profile: Profile): WireMessage {
  const text = turn.type === "user" ? turn.text : profile.wrapping.compaction_prompt;

  return { role: "user", content: [{ type: "text", text }] };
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
 * @param placement - the home and workspace the request claims; the instruction files and skills are read there
 * @param slots - slot values the caller fixes; the rest are filled by rule, the date with today's local date
 * @returns the request in the neutral shape, parsed from the Anthropic body the rules produce
 * @throws {Error} the profile holds no live request of the turn's kind, the trajectory names no model, or a media
 *   part names a blob the document does not carry
 */
export function deriveRequest(
  document: SessionDocument,
  profile: Profile,
  turn: Turn,
  placement: Placement,
  slots: SlotValues,
): Request {
  const { trajectory, blobs } = document;
  const root = trajectory.trajectories.find(
    (entry) => entry.trajectory.parent_trajectory_id === undefined,
  );
  if (root === undefined) {
    throw new Error("the trajectory has no root; nothing to continue");
  }

  const harness = { name: HARNESS_NAME, version: profile.harness.version };
  const model = slots.model ?? modelOf(root);
  const values: SlotValues = {
    ...slotValues({
      workspace: placement.workspace,
      home: placement.home,
      model,
      date: slots.date ?? localDate(),
      env: process.env,
    }),
    ...slots,
  };
  const body = liveRequest(profile, turn);
  const filled = fillRequest(anthropic.parse(body, harness), profile.prompt.slots, values);
  const system = (filled.system ?? []).map((block) => ({
    ...block,
    text: fillInjected(block.text, placement),
  }));
  const messages = markLast([...renderMessages(root.steps, blobs), turnMessage(turn, profile)]);
  const carried = anthropic.parse({ ...body, messages }, harness);

  return { ...filled, model, system, messages: carried.messages };
}
