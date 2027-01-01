// One record of each kind from the probe's own rollouts, identity blanked, for the writer to clone. The key names
// the kind as the writer asks for it: the line type, with the item type under response_item and the role under a
// message, and the event type under event_msg. Identity is blanked by key name, so a kind this version adds a
// field to needs no rule here; the content the writer always supplies is emptied too, so the probe's words do not
// ride in the profile; a person's or the model's own message outranks a block the harness wrote.

import { type Command, type Edits, transform, type Visit } from "neotraverse/safe";
import type { Exemplars } from "../../../profile/store/records.ts";
import type { JsonObject, JsonValue } from "../../../shared/json.ts";
import { isJsonObject } from "../../../shared/json.ts";
import type { SessionFiles } from "../../contract/records/records.ts";
import type { RolloutLine } from "../harness/records.ts";
import {
  INSTALLED_SKILLS_EXEMPLAR,
  measureInstalledSkills,
  measureSystemMarker,
  SYSTEM_MARKER_EXEMPLAR,
} from "../request/customizations.ts";
import { readRollout } from "../store/rollout.ts";

const IDENTITY_KEY =
  /(^|_)id$|^timestamp$|_at$|_at_ms$|^create_time$|^revision$|^cwd$|^runtime_workspace_roots$|_ms$|^duration$/;
const CONTENT_KEYS: Readonly<Record<string, readonly string[]>> = {
  message: ["content"],
  function_call: ["arguments"],
  function_call_output: ["output"],
  custom_tool_call: ["input"],
  custom_tool_call_output: ["output"],
  reasoning: ["summary", "content", "encrypted_content"],
  local_shell_call: ["action", "encrypted_content"],
  web_search_call: ["action", "encrypted_content"],
  tool_search_call: ["arguments", "encrypted_content"],
  tool_search_output: ["tools"],
  image_generation_call: ["revised_prompt", "result", "encrypted_content"],
  compaction: ["encrypted_content"],
  context_compaction: ["encrypted_content"],
  agent_message: ["content"],
  compacted: ["message", "replacement_history", "replacement_history_metadata"],
};
const MESSAGE_KEY = /^response_item\.message\./;

// A value emptied: text and a number to their empty values, a list cleared, a record walked into, a null and a
// boolean kept.
function emptying(node: Visit, edit: Edits): Command | undefined {
  if (typeof node.value === "string") return edit.replace("");
  if (typeof node.value === "number") return edit.replace(0);

  return Array.isArray(node.value) ? edit.replace([]) : undefined;
}

// A content value emptied to the shape the schema reads: a null stays null (a reasoning item's `content` or
// `encrypted_content`, a search call's `arguments`), an object keeps its `type` word and empties the rest (a
// local shell or web search `action` stays an action of its type), a string, a number, a list empties.
function emptied(value: JsonValue): JsonValue {
  return transform(value, (node, edit) =>
    node.key === "type" ? edit.skip() : emptying(node, edit),
  );
}

// Identity is blanked under the key that names it, however deep; a record under such a key is walked into, its
// own keys deciding.
function blankIdentity(record: JsonObject): JsonObject {
  return transform(record, (node, edit) =>
    typeof node.key === "string" && IDENTITY_KEY.test(node.key) ? emptying(node, edit) : undefined,
  );
}

// The keys the writer fills from the trajectory, emptied by the kind of value they held.
function withoutContent(line: JsonObject): JsonObject {
  const payload = line.payload;
  if (!isJsonObject(payload)) return line;

  const kind = line.type === "compacted" ? "compacted" : String(payload.type);
  const keys = CONTENT_KEYS[kind] ?? [];
  const emptiedPayload = Object.fromEntries(
    Object.entries(payload).map(([key, value]) => [
      key,
      keys.includes(key) ? emptied(value) : value,
    ]),
  );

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
  return line.type === "response_item" && line.metadata?.retained_source !== undefined;
}

/**
 * One blanked line of each kind across the given rollouts, the installed set the run left under the home's system
 * root (`installed_skills`), which the derive installs again into a home that lacks the marker, and that marker
 * (`system_marker`), by which the derive tells a kept root from one Codex would replace; a home with no marker, one
 * the binary installed nothing into, carries none.
 *
 * @throws {Error} a file cannot be read, or a line of it is out of its shape
 */
export async function exemplars(files: SessionFiles, home: string): Promise<Exemplars> {
  const marker = measureSystemMarker(home);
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

  return {
    ...Object.fromEntries(
      [...chosen].map(([key, line]) => [
        key,
        withoutContent(blankIdentity(line as unknown as JsonObject)),
      ]),
    ),
    [INSTALLED_SKILLS_EXEMPLAR]: {
      type: INSTALLED_SKILLS_EXEMPLAR,
      payload: measureInstalledSkills(home),
    },
    ...(marker === undefined
      ? {}
      : { [SYSTEM_MARKER_EXEMPLAR]: { type: SYSTEM_MARKER_EXEMPLAR, payload: marker } }),
  };
}
