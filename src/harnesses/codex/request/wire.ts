// The built-in provider's wire shape, read off the profile's live body: the passthrough every message, call and
// output carries there (`internal_chat_message_metadata_passthrough`), a stored item's as stored less what Codex
// never replays, a fresh item's minted with the turn's id, its creation time, and each block's kind and provenance,
// and the effort update that closes the input where the model takes one; the launcher's own provider carries none
// of it.
import { isDeepStrictEqual } from "node:util";
import { omit } from "es-toolkit";
import { v7 } from "uuid";
import type { Origin } from "../../../request/records.ts";
import { isJsonObject, type JsonObject, type JsonValue } from "../../../shared/json.ts";
import type { Turn } from "../../contract/records/records.ts";
import { COMMAND_SESSIONS_KIND, type InjectedKind, PASSTHROUGH_KEY } from "../harness/records.ts";

export const MESSAGE_ID = "msg";

// The item that closes the input under the built-in provider for a model that takes effort updates.
export const CONFIGURATION_UPDATE_TYPE = "configuration_update";

/** One content element's classification and attribution in the passthrough, as Codex's producers set them. */
interface ContentAttribution {
  readonly kind: string;
  readonly provenance: JsonObject;
}

const HARNESS_PROVENANCE: JsonObject = { type: "harness", hook: false };

// What each block carries in the passthrough (`content_kind` and `content_metadata` of its fragment in the source:
// `base_instructions.rs`, `world_state/{mod,permissions,tools,agents_md,environment,command_sessions}.rs`,
// `user_instructions.rs`); the command sessions block's measured on a retained fragment under the built-in provider.
export const BLOCK_ATTRIBUTION: Readonly<
  Record<InjectedKind | typeof COMMAND_SESSIONS_KIND, ContentAttribution>
> = {
  base_instructions: { kind: "model.base_instructions", provenance: HARNESS_PROVENANCE },
  developer_instructions: {
    kind: "generic.developer_instructions",
    provenance: { type: "developer_instructions", from_additional_requirements: false },
  },
  skills_instructions: { kind: "host_skills.instructions", provenance: { type: "skills" } },
  selected_skills: { kind: "skills.instructions", provenance: { type: "skills" } },
  permissions_instructions: { kind: "permissions.instructions", provenance: HARNESS_PROVENANCE },
  tools: {
    kind: "tools.deferred_namespaces",
    provenance: { type: "tool", namespace: "tool_search" },
  },
  agents_md: { kind: "agents_md.instructions", provenance: { type: "agents_md" } },
  environment_context: {
    kind: "environments.environment_context",
    provenance: HARNESS_PROVENANCE,
  },
  [COMMAND_SESSIONS_KIND]: { kind: "exec.command_sessions", provenance: HARNESS_PROVENANCE },
  // The v2 runtime's two blocks (`MultiAgentRoleInstructions` in `prompts/src/multi_agent_instructions.rs`,
  // `context/multi_agent_mode_instructions.rs`), each under the v2 tool namespace (`with_namespace`,
  // `session/world_state.rs`); `multi_agent.usage_hint` is a forked child's introduction, never the root's.
  multi_agent_role: {
    kind: "multi_agent.role_instructions",
    provenance: { type: "tool", namespace: "collaboration" },
  },
  multi_agent_mode: {
    kind: "multi_agent.mode_instructions",
    provenance: { type: "tool", namespace: "collaboration" },
  },
};

// The person's text at the turn (`response_item_from_user_input` in `session/mod.rs`).
const USER_TEXT: ContentAttribution = { kind: "user.text", provenance: { type: "user" } };

// A message element Codex finds no classification or provenance for (`to_annotated_content`): a stored message
// without kinds, or an element past them.
const UNKNOWN_KIND = "unknown";

const UNKNOWN_PROVENANCE: JsonObject = { provenance: { type: "unknown" } };

/** An item of the request with what it was rendered from, at each part's index the origin a part of its message has of its own, and whether it is the base fragment a lite window persisted. */
export interface OriginatedItem {
  readonly item: JsonObject;
  readonly origin: Origin;
  readonly parts: readonly (Origin | undefined)[];
  readonly baseFragment: boolean;
}

/** How much of each element's classification a passthrough carries: none (the `content_item_kinds` switch off), the kinds (the plain route), or the kinds with their provenance (the Responses Lite route). */
export type ItemMetadata = "none" | "kinds" | "provenance";

/**
 * What the live body shows of the provider's shape, as the thread's settings leave it: whether items carry the
 * passthrough (the built-in provider), how much of each element's classification rides in it, and the effort
 * update that closes the input when the model takes effort updates and the `reasoning_effort_override` switch is
 * on, which also keeps the stored ones in the history.
 */
export interface WireShape {
  readonly attributed: boolean;
  readonly metadata: ItemMetadata;
  readonly effortUpdate: JsonObject | undefined;
}

/** What this turn mints under the provider's shape: the shape itself, and the turn's id and creation time every fresh item is stamped with under the built-in provider. */
export interface Minted {
  readonly shape: WireShape;
  readonly turnId: string;
  readonly createTime: number;
}

// The passthrough keys Codex never replays from a rollout: three it skips on reading one (`skip_deserializing` in
// `InternalChatMessageMetadataPassthrough`: a Code Mode cell's id and the host's record of executed calls, so a
// resumed thread cannot vouch for old calls) and the token count it never writes (`skip_serializing`).
const UNREPLAYED_KEYS = [
  "cell_id",
  "executed_tool_calls",
  "tool_calls_complete",
  "content_token_count",
] as const;

// The item kinds whose top-level `encrypted_content` Codex keeps for any provider (`clear_encrypted_content` is
// skipped for them, `client.rs`).
const ENCRYPTED_FOR_EVERY_PROVIDER = new Set(["reasoning", "compaction", "context_compaction"]);

// The provider's shape, read off the live body: items carry the passthrough under the built-in provider alone
// (`clear_internal_chat_message_metadata_passthrough` for any other, `client.rs`), their provenance on the lite
// route alone (`clear_content_item_metadata` on the plain one), and the effort update closes the input when the
// model takes effort updates (`reasoning_effort_override_enabled`); the turn's body decides the last, since a
// compaction request keeps the stored updates by the same gate and appends none.
export function wireShape(
  liveInput: readonly JsonValue[],
  turnInput: readonly JsonValue[],
): WireShape {
  const last = turnInput.at(-1);
  const effortUpdate =
    isJsonObject(last) && last.type === CONFIGURATION_UPDATE_TYPE ? last : undefined;

  const provenance = liveInput.some(
    (item) =>
      isJsonObject(item) &&
      isJsonObject(item[PASSTHROUGH_KEY]) &&
      item[PASSTHROUGH_KEY].content_item_metadata !== undefined,
  );

  return {
    attributed: liveInput.some((item) => isJsonObject(item) && PASSTHROUGH_KEY in item),
    metadata: provenance ? "provenance" : "kinds",
    effortUpdate,
  };
}

// A passthrough minted for a fresh message of this turn: the stamp, each element's kind, and its provenance where
// the route carries one (`set_annotated_content`, then `stamp_response_item_for_history`); with the kinds switched
// off neither rides (`clear_content_item_kinds`).
function mintedPassthrough(
  minted: Minted,
  stamped: boolean,
  elements: readonly ContentAttribution[],
): JsonObject {
  const { metadata } = minted.shape;

  return {
    ...(stamped ? { turn_id: minted.turnId, create_time: minted.createTime } : {}),
    ...(metadata === "none" ? {} : { content_item_kinds: elements.map((element) => element.kind) }),
    ...(metadata === "provenance"
      ? { content_item_metadata: elements.map((element) => ({ provenance: element.provenance })) }
      : {}),
  };
}

// Whether an id carries a kind prefix (`is_prefixed`): a non-empty part before an underscore and one after it.
function isPrefixed(id: string): boolean {
  const at = id.indexOf("_");

  return at > 0 && at < id.length - 1;
}

// A stored item's fields as Codex sends them to any provider: the `id_allocation` a rollout line carries beside the
// item is consumed into its id on reading (`ItemPayload`, `rollout_payload.rs`) and never sent; an id with no
// allocation and no kind prefix is a provider's opaque one, removed before sending
// (`prepare_response_items_for_request`).
function identified(item: JsonObject): JsonObject {
  // The hub's `incomplete_details` on an item stays in the rollout; Codex's typed items carry no such field
  // (`ResponseItem` in protocol/src/models.rs), so a resumed Codex never sends it.
  const bare = omit(item, ["id_allocation", "incomplete_details"]);
  const opaque =
    item.id_allocation === undefined && typeof item.id === "string" && !isPrefixed(item.id);

  return opaque ? omit(bare, ["id"]) : bare;
}

// A stored reasoning item as serde writes `ResponseItem::Reasoning` to the wire (protocol/src/models.rs L1196-1209):
// `summary` always; `content` under `skip_serializing_if = "should_serialize_reasoning_content"`, whose body is
// `match content { Some(content) => !content.iter().any(|c| matches!(c, ReasoningItemContent::ReasoningText { .. })), None => false }`,
// so serde skips the field for a list holding no `reasoning_text` entry (an empty one included) and writes it for
// `None` (as null) and for a list holding one; `encrypted_content` always, null where the item has none.
function reasoningOnWire(item: JsonObject): JsonObject {
  if (item.type !== "reasoning") return item;

  const content = item.content ?? null;
  const skipped =
    Array.isArray(content) &&
    !content.some((entry) => isJsonObject(entry) && entry.type === "reasoning_text");

  return {
    ...(skipped ? omit(item, ["content"]) : { ...item, content }),
    encrypted_content: item.encrypted_content ?? null,
  };
}

/** A `DefaultOnError` list of strings as serde reads it (models.rs L1102-1105): one holding anything but strings reads as none. */
export function stringList(value: unknown): string[] | undefined {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string")
    ? value
    : undefined;
}

/** A `DefaultOnError` list of records as serde reads it: one holding anything but objects reads as none. */
export function recordList(value: unknown): JsonObject[] | undefined {
  return Array.isArray(value) && value.every((entry) => isJsonObject(entry))
    ? (value as JsonObject[])
    : undefined;
}

// A stored item as the launcher's own provider receives it: without the passthrough, without the top-level
// `encrypted_content` of anything but reasoning and compaction, and without a call's `encrypted_function_args`
// (`client.rs`, the non-OpenAI branch).
function sentToOwnProvider(item: JsonObject): JsonObject {
  const kept = ENCRYPTED_FOR_EVERY_PROVIDER.has(String(item.type)) ? [] : ["encrypted_content"];
  const args = item.type === "function_call" ? ["encrypted_function_args"] : [];

  return omit(identified(item), [PASSTHROUGH_KEY, ...kept, ...args]);
}

// A stored passthrough as the built-in provider receives it: less the keys Codex never replays, every item's
// provenance on the plain route (`clear_content_item_metadata`), and its kinds and provenance both with the kinds
// switched off (`clear_content_item_kinds`).
function replayedPassthrough(passthrough: JsonObject, shape: WireShape): JsonObject {
  return omit(passthrough, [
    ...UNREPLAYED_KEYS,
    ...(shape.metadata === "provenance" ? [] : ["content_item_metadata"]),
    ...(shape.metadata === "none" ? ["content_item_kinds"] : []),
  ]);
}

// A stored message's classification zipped with its elements (`to_annotated_content`, then `set_annotated_content`:
// an element past the stored kinds reads `unknown`, a stored kind past the elements goes, and the provenance stays
// only where one element's is not the default).
function zippedPassthrough(
  item: JsonObject,
  passthrough: JsonObject | undefined,
  shape: WireShape,
): JsonObject {
  const replayed = replayedPassthrough(passthrough ?? {}, shape);
  const content = Array.isArray(item.content) ? item.content : [];
  const storedKinds = stringList(passthrough?.content_item_kinds) ?? [];
  const storedMetadata = recordList(replayed.content_item_metadata) ?? [];
  const metadata = content.map((_element, at) => storedMetadata[at] ?? UNKNOWN_PROVENANCE);
  const attributed = metadata.some((entry) => !isDeepStrictEqual(entry, UNKNOWN_PROVENANCE));

  return {
    ...omit(replayed, ["content_item_metadata"]),
    content_item_kinds: content.map((_element, at) => storedKinds[at] ?? UNKNOWN_KIND),
    ...(shape.metadata === "provenance" && attributed ? { content_item_metadata: metadata } : {}),
  };
}

// A stored item as the provider receives it: to the launcher's own provider as above; to the built-in one with its
// passthrough replayed, a message's zipped with its elements while the kinds are on. A passthrough left with no
// field goes whole (`clear_content_item_metadata` and `clear_content_item_kinds` leave none where the default
// record remains), as does one whose every field Codex skips on reading.
export function sentItem(written: JsonObject, shape: WireShape): JsonObject {
  const stored = reasoningOnWire(written);
  if (!shape.attributed) return sentToOwnProvider(stored);

  const item = identified(stored);
  const passthrough = isJsonObject(item[PASSTHROUGH_KEY]) ? item[PASSTHROUGH_KEY] : undefined;
  if (item.type === "message" && shape.metadata !== "none") {
    return { ...item, [PASSTHROUGH_KEY]: zippedPassthrough(item, passthrough, shape) };
  }
  if (passthrough === undefined) return item;

  const replayed = replayedPassthrough(passthrough, shape);

  return Object.keys(replayed).length === 0
    ? omit(item, [PASSTHROUGH_KEY])
    : { ...item, [PASSTHROUGH_KEY]: replayed };
}

// A fresh message as the provider receives it: the exemplar's or the live item's keys without their passthrough,
// then the minted one under the built-in provider, stamped where Codex records the item before sending it; one
// minted with no field at all (unstamped, the kinds switched off) goes whole, as a cleared default record does.
export function freshItem(
  item: JsonObject,
  minted: Minted,
  stamped: boolean,
  elements: readonly ContentAttribution[],
): JsonObject {
  const bare = omit(item, [PASSTHROUGH_KEY]);
  if (!minted.shape.attributed) return bare;

  const passthrough = mintedPassthrough(minted, stamped, elements);

  return Object.keys(passthrough).length === 0 ? bare : { ...bare, [PASSTHROUGH_KEY]: passthrough };
}

// The live turn item stands, text swapped for this turn's and its passthrough minted for it; the compaction prompt
// is the live item as it is, its text config.toml's where the home sets one (`compact_prompt`, measured). The live
// turn item is the one before the effort update where the body closes on one.
function turnItem(
  turn: Turn,
  liveInput: readonly JsonValue[],
  minted: Minted,
  compactPrompt: string | undefined,
): JsonObject {
  const closing = liveInput.at(-1);
  const last =
    isJsonObject(closing) && closing.type === CONFIGURATION_UPDATE_TYPE
      ? liveInput.at(-2)
      : closing;
  if (!isJsonObject(last)) throw new Error("the live request has no turn item last in input");

  if (turn.type === "compact") {
    return compactPrompt === undefined
      ? last
      : { ...last, content: [{ type: "input_text", text: compactPrompt }] };
  }

  const item = freshItem(
    { ...last, content: [{ type: "input_text", text: turn.text }] },
    minted,
    true,
    [USER_TEXT],
  );

  return last.id === undefined ? item : { ...item, id: `${MESSAGE_ID}_${v7()}` };
}

// Of adjacent effort updates the latest alone is sent (`dedup_by` in `build_responses_request_base`).
export function latestAdjacentUpdates(items: readonly OriginatedItem[]): OriginatedItem[] {
  return items.filter(
    (entry, index) =>
      entry.item.type !== CONFIGURATION_UPDATE_TYPE ||
      items[index + 1]?.item.type !== CONFIGURATION_UPDATE_TYPE,
  );
}

// The effort update closes a turn's input where the live turn body closes on one; a compaction request appends
// none (`record_reasoning_effort_override` runs after the pre-sampling compaction).
function closingItems(turn: Turn, shape: WireShape): OriginatedItem[] {
  if (shape.effortUpdate === undefined || turn.type === "compact") return [];

  return [
    {
      item: structuredClone(shape.effortUpdate),
      origin: { from: "injected", kind: CONFIGURATION_UPDATE_TYPE },
      parts: [],
      baseFragment: false,
    },
  ];
}

// Whether a stored effort update is one Codex recorded, by the flag on its line's metadata; any other is no API
// message of the thread's (`is_api_message`) and goes unsent.
export function harnessAuthored(metadata: unknown): boolean {
  return isJsonObject(metadata) && metadata.harness_authored_configuration === true;
}

// The turn's own entries: its message, then the effort update where the live body closes on one.
export function turnEntries(
  turn: Turn,
  liveInput: JsonValue[],
  minted: Minted,
  compactPrompt: string | undefined,
): OriginatedItem[] {
  return [
    {
      item: turnItem(turn, liveInput, minted, compactPrompt),
      origin: { from: "turn" },
      parts: [],
      baseFragment: false,
    },
    ...closingItems(turn, minted.shape),
  ];
}
