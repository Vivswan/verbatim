// The request Claude Code would send at the next turn, built the way the harness builds it: the probe's own live
// request cloned from the profile the profile module handed over filled, its conversation replaced by the one the
// steps compose, the file-quoting reminders regenerated from the placement, and the new turn added. A session this
// store wrote names the system blocks and tools of its last request, which stand in for the clone's. Every message
// names the step it renders, the turn, or the block the harness puts in; the reminders the derive regenerates name
// their kind, as the reader names the attachment rows they stand for.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { rootTrajectory } from "../../../atif/document/model.ts";
import type { TrajectoryWithSteps } from "../../../atif/document/records.ts";
import { verbatimExtension } from "../../../atif/document/records.ts";
import type { LiveRequests, Profile, SlotValues } from "../../../profile/store/records.ts";
import { anthropic } from "../../../request/anthropic.ts";
import {
  type Origin,
  type PartOrigin,
  type Request,
  withOrigins,
} from "../../../request/records.ts";
import { messageOf } from "../../../shared/error.ts";
import type { JsonObject } from "../../../shared/json.ts";
import { isJsonObject } from "../../../shared/json.ts";
import type { HomePath, Placement, SessionDocument, Turn } from "../../contract/records.ts";
import { type Block, configFileOf, type RowRecord } from "../harness/records.ts";
import { instructionsText, memoryPath, memoryText, type Values } from "./blocks.ts";
import { CONFIG_SKILLS_DIR, withSkillListing } from "./skills.ts";
import {
  type ComposedMessage,
  composeMessages,
  type RequestIndex,
  requestIndexOf,
  type WireMessage,
} from "./wire.ts";

const EPHEMERAL = { type: "ephemeral" };
const TEXT = "text";
const INSTRUCTIONS_OPENING = "<system-reminder>\nCodebase and user instructions are shown below.";
const MEMORY_OPENING = "<system-reminder>\nAuto-memory is shown below.";
const SYSTEM_ROLE = "system";

// The kinds of the blocks the derive puts in: the two reminders it regenerates, by the attachment kind the reader
// gives their rows, any other reminder cloned from the probe's opening, and the system turn.
const INSTRUCTIONS_KIND = "instructions";
const MEMORY_KIND = "memory";
const REMINDER_KIND = "reminder";
const SYSTEM_TURN_KIND = "system-turn";
const TURN: Origin = { from: "turn" };

// A session the harness itself opened carries its attachment rows; one verbatim wrote has none, and the harness
// opens it afresh, so the derive opens it the same way.
function harnessOpened(trajectory: TrajectoryWithSteps): boolean {
  return trajectory.steps.some((step) => {
    const record = verbatimExtension("step", step)?.record as RowRecord | undefined;

    return record?.entries[0]?.row.type === "attachment";
  });
}

function entrypointOf(trajectory: TrajectoryWithSteps, fallback: string): string {
  for (const step of trajectory.steps) {
    const record = verbatimExtension("step", step)?.record as RowRecord | undefined;
    const entrypoint = record?.entries[0]?.row.entrypoint;
    if (typeof entrypoint === "string") return entrypoint;
  }

  return fallback;
}

function entrypointOfBody(body: JsonObject): string | undefined {
  const [first] = Array.isArray(body.system) ? body.system : [];
  const text = isJsonObject(first) && typeof first.text === "string" ? first.text : "";

  return /cc_entrypoint=([^;]+);/.exec(text)?.[1];
}

function withCache(block: Block): Block {
  return { ...block, cache_control: EPHEMERAL };
}

function messagesOf(body: JsonObject): WireMessage[] {
  if (!Array.isArray(body.messages)) return [];

  return body.messages.filter(isJsonObject).map((message) => ({
    role: message.role as WireMessage["role"],
    content:
      typeof message.content === "string"
        ? [{ type: TEXT, text: message.content }]
        : ((message.content ?? []) as Block[]),
  }));
}

/** A block the derive puts in, by its kind. */
interface Opening {
  readonly block: Block;
  readonly kind: string;
}

// A reminder that quotes a file is regenerated for this placement; any other block is kept as cloned.
function regenerated(block: Block, values: Values): Opening | undefined {
  const text = typeof block.text === "string" ? block.text : "";
  if (text.startsWith(INSTRUCTIONS_OPENING)) {
    const own = instructionsText(values.placement);

    return own === undefined
      ? undefined
      : { block: { ...block, text: own }, kind: INSTRUCTIONS_KIND };
  }

  if (text.startsWith(MEMORY_OPENING)) {
    const own = memoryText(values.placement);

    return own === undefined ? undefined : { block: { ...block, text: own }, kind: MEMORY_KIND };
  }

  return { block, kind: REMINDER_KIND };
}

// The probe's first message opens with the harness's reminders and ends with the user's text.
function openingBlocks(exemplar: WireMessage | undefined, values: Values): Opening[] {
  const blocks: Opening[] = [];
  for (const block of (exemplar?.content ?? []).slice(0, -1)) {
    const kept = regenerated(block, values);
    if (kept !== undefined) blocks.push(kept);
  }

  return blocks;
}

// A trajectory from elsewhere starts a session here: its first user message gets the reminders the probe's first
// message opened with, each naming its kind, and the probe's system turn follows it with the skill listing
// recomputed for the placement.
function withFirstTurn(
  messages: readonly ComposedMessage[],
  exemplars: readonly WireMessage[],
  values: Values,
): ComposedMessage[] {
  const [first, ...rest] = messages;
  if (first === undefined || first.role !== "user") return [...messages];

  const [opening, systemTurn] = exemplars;
  const reminders = openingBlocks(opening, values);
  const opened: ComposedMessage = {
    ...first,
    content: [...reminders.map((entry) => entry.block), ...first.content],
    blockOrigins: [
      ...reminders.map((entry): Origin => ({ from: "injected", kind: entry.kind })),
      ...first.blockOrigins,
    ],
  };
  if (systemTurn?.role !== SYSTEM_ROLE) return [opened, ...rest];

  const content = systemTurn.content.map((block) =>
    typeof block.text === "string"
      ? { ...block, text: withSkillListing(block.text, values.placement) }
      : block,
  );
  const turn: ComposedMessage = {
    ...systemTurn,
    content,
    origin: { from: "injected", kind: SYSTEM_TURN_KIND },
    blockOrigins: content.map(() => undefined),
  };

  return [opened, turn, ...rest];
}

// A session this store wrote names the system blocks and tools of its last request; they stand in for the clone's,
// behind the billing header the clone keeps, with the cache breakpoints the harness puts on every prompt block.
function ownShape(index: RequestIndex, body: JsonObject): JsonObject {
  const last = index.requests.at(-1);
  const shape = last === undefined ? undefined : index.shapes.get(last.shapeHash);
  if (shape === undefined) return {};

  const [header] = Array.isArray(body.system) ? body.system : [];
  const system = [...(header === undefined ? [] : [header]), ...shape.shape.system.map(withCache)];

  return { system: system as unknown as JsonObject[], tools: shape.shape.tools };
}

function compactionPrompt(exemplars: LiveRequests): Block {
  const last = messagesOf(exemplars.compact ?? {}).at(-1);
  const block = last?.content.at(-1);
  if (last?.role !== "user" || block?.type !== TEXT) {
    throw new Error("the profile's compaction request does not end in the compaction prompt");
  }

  return block;
}

// The turn's text is a message of its own; the compaction prompt joins a waiting user message as its last block,
// else opens one.
function withTurn(
  messages: readonly ComposedMessage[],
  turn: Turn,
  exemplars: LiveRequests,
): ComposedMessage[] {
  if (turn.type === "user") {
    const content = [withCache({ type: TEXT, text: turn.text })];

    return [...messages, { role: "user", content, origin: TURN, blockOrigins: [undefined] }];
  }

  const prompt = compactionPrompt(exemplars);
  const last = messages.at(-1);
  if (last?.role === "user") {
    const joined: ComposedMessage = {
      ...last,
      content: [...last.content, prompt],
      blockOrigins: [...last.blockOrigins, TURN],
    };

    return [...messages.slice(0, -1), joined];
  }

  return [
    ...messages,
    { role: "user", content: [prompt], origin: TURN, blockOrigins: [undefined] },
  ];
}

// The origins the composed messages name, in the shape the parsed request takes them back in: every system block
// is the profile's prompt (its header included), each message its own, each block with one of its own by index.
function composedOrigins(
  messages: readonly ComposedMessage[],
  system: number,
): Parameters<typeof withOrigins>[1] {
  return {
    system: Array.from({ length: system }, () => ({ from: "prompt" }) as const),
    messages: messages.map((message) => message.origin),
    parts: messages.flatMap((message, at) =>
      message.blockOrigins.flatMap((origin, part): PartOrigin[] =>
        origin === undefined ? [] : [{ message: at, part, origin }],
      ),
    ),
  };
}

function deviceId(placement: Placement): string {
  const { root, path } = configFileOf(placement);
  const file = join(placement[root], path);
  if (!existsSync(file)) return "";

  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new Error(`${file} is not JSON: ${messageOf(error)}`);
  }

  return isJsonObject(parsed) && typeof parsed.userID === "string" ? parsed.userID : "";
}

function metadataOf(values: Values, sessionId: string): JsonObject {
  return {
    user_id: JSON.stringify({
      device_id: deviceId(values.placement),
      account_uuid: "",
      session_id: sessionId,
      cc_entrypoint: values.entrypoint,
    }),
  };
}

/** What the harness reads under the homes for a request: the config directory's skills and memory file for the workspace, and the config file where the layout keeps it. */
export function placementPaths(placement: Placement): readonly HomePath[] {
  return [
    { root: "home", path: CONFIG_SKILLS_DIR },
    { root: "home", path: memoryPath(placement.workspace) },
    configFileOf(placement),
  ];
}

/**
 * The request the harness would send next for `document`, at `turn`, placed in `placement`. `profile` arrives with
 * its slots filled by the profile module; `slots` holds the values the caller fixed, of which the model names the
 * one the request asks for; an image's bytes come from the document's blobs.
 *
 * @throws {Error} the document has no main trajectory, the profile's compaction request ends in no prompt, or an
 *   image names a blob the document lacks
 */
export function deriveRequest(
  document: SessionDocument,
  profile: Profile,
  turn: Turn,
  placement: Placement,
  slots: SlotValues,
): Request {
  const main = rootTrajectory(document.trajectory);
  const index = requestIndexOf(main);
  const exemplars = profile.request;
  const body =
    turn.type === "compact" && exemplars.compact !== null ? exemplars.compact : exemplars.turn;
  const model = slots.model ?? main.trajectory.agent.model?.name ?? String(body.model ?? "");
  const values: Values = {
    placement,
    model,
    entrypoint: entrypointOf(main, entrypointOfBody(body) ?? ""),
  };
  const composed = composeMessages(main, document.blobs).messages;
  const opened = harnessOpened(main)
    ? composed
    : withFirstTurn(composed, messagesOf(exemplars.turn), values);
  const messages = withTurn(opened, turn, exemplars);
  const wire: JsonObject = {
    ...body,
    ...ownShape(index, body),
    model,
    metadata: metadataOf(values, main.trajectory_id),
    messages: messages.map(({ role, content }) => ({ role, content })) as unknown as JsonObject[],
  };
  const parsed = anthropic.parse(wire, profile.harness);

  return withOrigins(parsed, composedOrigins(messages, parsed.system?.length ?? 0));
}
