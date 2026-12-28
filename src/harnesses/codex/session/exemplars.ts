// One record of each kind from the probe's own rollouts, identity blanked, for the writer to clone. The key names
// the kind as the writer asks for it: the line type, with the item type under response_item and the role under a
// message, and the event type under event_msg. Identity is blanked by key name, so a kind this version adds a
// field to needs no rule here; the content the writer always supplies is emptied too, so the probe's words do not
// ride in the profile; a person's or the model's own message outranks a block the harness wrote.

import type { SessionFiles } from "../../../harnesses/records.ts";
import type { JsonObject, JsonValue } from "../../../json.ts";
import { isJsonObject } from "../../../json.ts";
import type { Exemplars } from "../../../profile/records.ts";
import type { RolloutLine } from "../records.ts";
import { readRollout } from "./rollout.ts";

const IDENTITY_KEY =
  /(^|_)id$|^timestamp$|_at$|_at_ms$|^create_time$|^revision$|^cwd$|^runtime_workspace_roots$|_ms$|^duration$/;
const CONTENT_KEYS: Readonly<Record<string, readonly string[]>> = {
  message: ["content"],
  function_call: ["arguments"],
  function_call_output: ["output"],
  custom_tool_call: ["input"],
  custom_tool_call_output: ["output"],
  reasoning: ["summary", "content", "encrypted_content"],
  compacted: ["message", "replacement_history", "replacement_history_metadata"],
};
const MESSAGE_KEY = /^response_item\.message\./;

function emptied(value: JsonValue): JsonValue {
  return typeof value === "string" ? "" : [];
}

function blank(value: JsonValue): JsonValue {
  if (typeof value === "string") return "";
  if (typeof value === "number") return 0;
  if (isJsonObject(value)) return blankIdentity(value);
  if (Array.isArray(value)) return [];

  return value;
}

function blankIdentity(record: JsonObject): JsonObject {
  const out: Record<string, JsonValue> = {};
  for (const [key, value] of Object.entries(record)) {
    if (IDENTITY_KEY.test(key)) {
      out[key] = blank(value);
    } else if (isJsonObject(value)) {
      out[key] = blankIdentity(value);
    } else if (Array.isArray(value)) {
      out[key] = value.map((entry) => (isJsonObject(entry) ? blankIdentity(entry) : entry));
    } else {
      out[key] = value;
    }
  }

  return out;
}

// The keys the writer fills from the trajectory, emptied by the kind of value they held.
function withoutContent(line: JsonObject): JsonObject {
  const payload = line.payload;
  if (!isJsonObject(payload)) return line;

  const kind = line.type === "compacted" ? "compacted" : String(payload.type);
  const emptiedPayload: Record<string, JsonValue> = { ...payload };
  for (const key of CONTENT_KEYS[kind] ?? []) {
    if (emptiedPayload[key] !== undefined)
      emptiedPayload[key] = emptied(emptiedPayload[key] as JsonValue);
  }

  return { ...line, payload: emptiedPayload };
}

function keyOf(line: RolloutLine): string {
  if (line.type === "response_item") {
    const item = line.payload;

    return item.type === "message"
      ? `response_item.message.${item.role}`
      : `response_item.${item.type}`;
  }

  if (line.type === "event_msg") return `event_msg.${line.payload.type}`;

  return line.type;
}

function authored(line: RolloutLine): boolean {
  return line.type === "response_item" && line.metadata.retained_source !== undefined;
}

/**
 * One blanked line of each kind across the given rollouts.
 *
 * @throws {Error} a file cannot be read, or is not a rollout this version writes
 */
export async function exemplars(files: SessionFiles): Promise<Exemplars> {
  const chosen = new Map<string, RolloutLine>();
  for (const path of files.paths) {
    const rollout = await readRollout(path);
    for (const line of [rollout.meta, ...rollout.lines]) {
      const key = keyOf(line);
      const current = chosen.get(key);
      const outranked =
        current !== undefined && MESSAGE_KEY.test(key) && !authored(current) && authored(line);
      if (current === undefined || outranked) chosen.set(key, line);
    }
  }

  return Object.fromEntries(
    [...chosen].map(([key, line]) => [
      key,
      withoutContent(blankIdentity(line as unknown as JsonObject)),
    ]),
  );
}
