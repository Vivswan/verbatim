// The rollout schema is the census of a line's fields; the three tables here classify every one of them by what
// the writer does with it, and a line kind or a property a later version adds fails here until it is classified.
import { expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { JsonObject } from "../../../../src/shared/json.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { nodeAt } from "../../census/schema-objects.ts";

setDefaultTimeout(STORE_CAP);

// The schema is the census of a line's fields, and the classification is total: every property path of every
// line kind `$defs.line.oneOf` lists (named by its discriminator; `line.<field>` for the envelope,
// `response_item.metadata.<field>` for an item's metadata) is named in exactly one of DERIVED_FIELDS,
// VERBATIM_FIELDS, and CONTENT_FIELDS, and every entry of the three is a path the schema has, so a line kind or a
// property a later version adds fails here until it is classified, and a stale entry fails too. The walk follows
// every schema composition (properties, items, $ref, oneOf, allOf, anyOf, if, then), so a restructured payload
// cannot shrink the census.
const SCHEMA_PATH = resolve(
  import.meta.dir,
  "../../../../src/harnesses/codex/store/rollout.schema.json",
);
// The key the schema is resolved under: its own `$ref`s are pointers into itself.
const ROLLOUT = "rollout";

// The persisted fields of 0.180.0's CodexHarnessMetadata past the five the tables name (31 less the one serde
// skips), typed in rollout.schema.json and carried as read on an item line and on a history metadata entry alike.
const ITEM_METADATA_FIELDS: readonly string[] = [
  "realtime_handoff",
  "realtime_session_input",
  "realtime_session_end_input",
  "image_replay_sources",
  "file_audio_transcripts",
  "inline_audio_transcripts",
  "omitted_tool_audio_transcripts",
  "guardian_sources",
  "guardian_review_ids",
  "guardian_mcp_handoff",
  "guardian_source_order_guidance",
  "guardian_retained_omissions",
  "additional_context_tool_output",
  "retain_across_windows",
  "retain_in_children",
  "fallback_token_limit_override",
  "tool_audio_budget_applied",
  "delivered_assistant_message",
  "delivered_assistant_message_incomplete",
  "harness_authored_configuration",
  "compaction_without_file_error_sources",
  "compaction_model_hash",
  "compaction_output",
  "inherited_user_message",
  "sender_user_messages",
];

// The keys of a structured item id (ResponseItemId's generated form): the id, and its allocation with the
// ModelFacingId fields serde flattens into it beside the optional prefix and suffix.
const ITEM_ID_KEYS: readonly string[] = [
  "id",
  "id_allocation",
  ...["prefix", "salt", "ordinal", "value", "suffix"].map((key) => `id_allocation.${key}`),
];

// The paths the schema spells below those fields (a transcript map's values, a review id's and a retained
// source's revision's structured form), carried as read with the field above them.
const ITEM_METADATA_LEAVES: readonly string[] = [
  "file_audio_transcripts.*",
  ...["guardian_review_ids", "retained_source.revision"].flatMap((field) =>
    ITEM_ID_KEYS.map((key) => `${field}.${key}`),
  ),
];

// The fields of an item, written the same on a response_item line and in a compaction's replacement history.
const ITEM_CONTENT_FIELDS: readonly string[] = [
  "type",
  "role",
  "status",
  "content",
  "content.type",
  "content.text",
  "content.image_url",
  "name",
  "arguments",
  "output",
  "output.type",
  "output.text",
  "output.image_url",
  "input",
  "summary",
  "summary.type",
  "summary.text",
  "encrypted_content",
  "tools",
  "action",
  "action.type",
  "action.command",
  "action.timeout_ms",
  "action.working_directory",
  "action.env",
  "action.env.*",
  "action.user",
  "action.query",
  "action.queries",
  "action.url",
  "action.pattern",
  "execution",
  "revised_prompt",
  "result",
  "reasoning",
  "reasoning.effort",
  "author",
  "recipient",
  "content.encrypted_content",
];

// Every other field of the census: written as read, from the trajectory, from the profile's exemplar, or from the placement.
const CONTENT_FIELDS: readonly string[] = [
  "session_meta",
  "turn_context",
  "world_state",
  "response_item",
  "event_msg",
  "token_usage_record",
  "compacted",
  "line.timestamp",
  "line.type",
  "line.payload",
  "line.metadata",
  "session_meta.timestamp",
  "session_meta.cwd",
  "session_meta.cli_version",
  "session_meta.base_instructions",
  "session_meta.base_instructions.text",
  "session_meta.base_instructions.provenance",
  "session_meta.base_instructions.provenance.type",
  "session_meta.base_instructions.provenance.model",
  "session_meta.runtime_workspace_roots",
  "session_meta.originator",
  "session_meta.source",
  "session_meta.source.custom",
  "session_meta.source.internal",
  "session_meta.source.subagent",
  "session_meta.source.subagent.thread_spawn",
  "session_meta.source.subagent.thread_spawn.parent_thread_id",
  "session_meta.source.subagent.thread_spawn.depth",
  "session_meta.source.subagent.other",
  "session_meta.thread_source",
  "session_meta.forked_from_id",
  "session_meta.forked_from_ordinal_exclusive",
  "session_meta.parent_thread_id",
  "session_meta.model_provider",
  "session_meta.account_scoped",
  "session_meta.multi_agent_version",
  "compacted.resume_metadata.multi_agent_version",
  "turn_context.cwd",
  "turn_context.approval_policy",
  "turn_context.approval_policy.granular",
  "turn_context.approval_policy.granular.sandbox_approval",
  "turn_context.approval_policy.granular.rules",
  "turn_context.approval_policy.granular.skill_approval",
  "turn_context.approval_policy.granular.request_permissions",
  "turn_context.approval_policy.granular.mcp_elicitations",
  "turn_context.approvals_reviewer",
  "turn_context.sandbox_policy",
  "turn_context.permission_profile",
  "turn_context.summary",
  "turn_context.disabled_plugin_ids",
  "turn_context.multi_agent_version",
  "turn_context.realtime_active",
  "world_state.full",
  "world_state.state",
  "response_item.metadata.client_authored",
  "compacted.replacement_history_metadata.retained_source",
  "compacted.replacement_history_metadata.retained_source.id.role",
  "compacted.replacement_history_metadata.retained_source.revision",
  "compacted.replacement_history_metadata.retained_source.complete",
  "response_item.metadata.retained_source",
  "response_item.metadata.retained_source.id.role",
  "response_item.metadata.retained_source.revision",
  "response_item.metadata.retained_source.complete",
  "event_msg.type",
  "event_msg.info",
  "event_msg.info.model_context_window",
  "event_msg.info.last_usage_includes_reasoning",
  "event_msg.info.last_token_usage",
  "event_msg.info.last_token_usage.input_tokens",
  "event_msg.info.last_token_usage.cached_input_tokens",
  "event_msg.info.last_token_usage.cache_write_input_tokens",
  "event_msg.info.last_token_usage.output_tokens",
  "event_msg.info.last_token_usage.reasoning_output_tokens",
  "event_msg.info.last_token_usage.total_tokens",
  "event_msg.rate_limits",
  "event_msg.turn_id",
  "event_msg.reason",
  "event_msg.message",
  "event_msg.num_turns",
  "token_usage_record.model",
  "token_usage_record.usage.input_tokens",
  "token_usage_record.usage.cached_input_tokens",
  "token_usage_record.usage.cache_write_input_tokens",
  "token_usage_record.usage.output_tokens",
  "token_usage_record.usage.reasoning_output_tokens",
  "compacted.message",
  ...ITEM_CONTENT_FIELDS.flatMap((field) => [
    `response_item.${field}`,
    `compacted.replacement_history.${field}`,
  ]),
  ...[...ITEM_METADATA_FIELDS, ...ITEM_METADATA_LEAVES].flatMap((field) => [
    `response_item.metadata.${field}`,
    `compacted.replacement_history_metadata.${field}`,
  ]),
];

// What the final pass leaves as read: the order-dependent fields, the identities, history_mode, and the response's usage with its total.
const VERBATIM_FIELDS: readonly string[] = [
  "response_item.metadata.user_input_order",
  "response_item.metadata.retained_source.id",
  "compacted.replacement_history_metadata.user_input_order",
  "compacted.replacement_history_metadata.retained_source.id",
  "compacted.replacement_history_metadata.retained_source.id.turn_id",
  "compacted.replacement_history_metadata.retained_source.id.message_id",
  "response_item.metadata.retained_source.id.turn_id",
  "response_item.metadata.retained_source.id.message_id",
  "response_item.id",
  "response_item.call_id",
  "compacted.replacement_history.id",
  "compacted.replacement_history.call_id",
  "token_usage_record.response_id",
  "compacted.compaction_response_id",
  "compacted.window_id",
  "session_meta.context_window",
  "session_meta.context_window.window_id",
  "session_meta.history_mode",
  "turn_context.turn_id",
  "turn_context.root_turn_id",
  "token_usage_record.usage",
  "token_usage_record.usage.total_tokens",
];

// The fields the writer derives, as `<kind>.<field>` by the line kind's discriminator (`line.<field>` for the
// envelope, `response_item.metadata.<field>` for an item's metadata): numbered or settled in the final pass over
// the sorted lines, built with the session_meta line or a compaction's history, or measured at serialization.
const DERIVED_FIELDS: readonly string[] = [
  "line.ordinal",
  "response_item.metadata.history_sequence",
  "response_item.metadata.sampled_through_sequence",
  "compacted.replacement_history_metadata.history_sequence",
  "compacted.replacement_history_metadata.sampled_through_sequence",
  "compacted.replacement_history",
  "compacted.replacement_history_metadata",
  "compacted.replacement_history_metadata.client_authored",
  "compacted.window_number",
  "compacted.first_window_id",
  "compacted.previous_window_id",
  "compacted.resume_metadata",
  "compacted.retained_context",
  "compacted.latest_token_usage_record",
  "compacted.latest_token_usage_record.thread_id",
  "compacted.latest_token_usage_record.turn_id",
  "compacted.latest_token_usage_record.session_id",
  "compacted.latest_token_usage_record.root_turn_id",
  "compacted.latest_token_usage_record.response_id",
  "compacted.latest_token_usage_record.model",
  "compacted.latest_token_usage_record.usage",
  "compacted.latest_token_usage_record.turn_token_usage",
  "compacted.latest_token_usage_record.thread_token_usage",
  "compacted.latest_token_usage_record.usage.input_tokens",
  "compacted.latest_token_usage_record.usage.cached_input_tokens",
  "compacted.latest_token_usage_record.usage.cache_write_input_tokens",
  "compacted.latest_token_usage_record.usage.output_tokens",
  "compacted.latest_token_usage_record.usage.reasoning_output_tokens",
  "compacted.latest_token_usage_record.usage.total_tokens",
  "compacted.latest_token_usage_record.turn_token_usage.input_tokens",
  "compacted.latest_token_usage_record.turn_token_usage.cached_input_tokens",
  "compacted.latest_token_usage_record.turn_token_usage.cache_write_input_tokens",
  "compacted.latest_token_usage_record.turn_token_usage.output_tokens",
  "compacted.latest_token_usage_record.turn_token_usage.reasoning_output_tokens",
  "compacted.latest_token_usage_record.turn_token_usage.total_tokens",
  "compacted.latest_token_usage_record.thread_token_usage.input_tokens",
  "compacted.latest_token_usage_record.thread_token_usage.cached_input_tokens",
  "compacted.latest_token_usage_record.thread_token_usage.cache_write_input_tokens",
  "compacted.latest_token_usage_record.thread_token_usage.output_tokens",
  "compacted.latest_token_usage_record.thread_token_usage.reasoning_output_tokens",
  "compacted.latest_token_usage_record.thread_token_usage.total_tokens",
  "event_msg.info.total_token_usage",
  "event_msg.info.total_token_usage.input_tokens",
  "event_msg.info.total_token_usage.cached_input_tokens",
  "event_msg.info.total_token_usage.cache_write_input_tokens",
  "event_msg.info.total_token_usage.output_tokens",
  "event_msg.info.total_token_usage.reasoning_output_tokens",
  "event_msg.info.total_token_usage.total_tokens",
  "token_usage_record.turn_id",
  "token_usage_record.root_turn_id",
  "token_usage_record.turn_token_usage",
  "token_usage_record.thread_token_usage",
  "token_usage_record.turn_token_usage.input_tokens",
  "token_usage_record.turn_token_usage.cached_input_tokens",
  "token_usage_record.turn_token_usage.cache_write_input_tokens",
  "token_usage_record.turn_token_usage.output_tokens",
  "token_usage_record.turn_token_usage.reasoning_output_tokens",
  "token_usage_record.thread_token_usage.input_tokens",
  "token_usage_record.thread_token_usage.cached_input_tokens",
  "token_usage_record.thread_token_usage.cache_write_input_tokens",
  "token_usage_record.thread_token_usage.output_tokens",
  "token_usage_record.thread_token_usage.reasoning_output_tokens",
  "token_usage_record.turn_token_usage.total_tokens",
  "token_usage_record.thread_token_usage.total_tokens",
  "token_usage_record.thread_id",
  "token_usage_record.session_id",
  "turn_context.model",
  "session_meta.id",
  "session_meta.session_id",
  "session_meta.history_base",
  "session_meta.history_base.thread_id",
  "session_meta.history_base.end_ordinal_exclusive",
  "session_meta.history_base.end_byte_offset",
];

interface SchemaNode {
  readonly const?: string;
  readonly properties?: Record<string, SchemaNode>;
  readonly additionalProperties?: SchemaNode | boolean;
  readonly items?: SchemaNode;
  readonly $ref?: string;
  readonly oneOf?: readonly SchemaNode[];
  readonly allOf?: readonly SchemaNode[];
  readonly anyOf?: readonly SchemaNode[];
  readonly if?: SchemaNode;
  readonly then?: SchemaNode;
}

type Defs = Record<string, SchemaNode>;

// The rollout schema: its definitions, the line kinds among them.
type Schema = { readonly $defs: Defs };

// The node a `$ref` names, through the census helper's checked lookup; a boolean schema declares no fields.
function resolveRef(node: SchemaNode, schema: Schema): SchemaNode {
  if (node.$ref === undefined) return node;

  const target = nodeAt({ [ROLLOUT]: schema as unknown as JsonObject }, `${ROLLOUT}${node.$ref}`);

  return typeof target === "boolean" ? {} : (target as SchemaNode);
}

function branchesOf(node: SchemaNode, schema: Schema): SchemaNode[] {
  const ref = node.$ref === undefined ? [] : [resolveRef(node, schema)];
  const nested = [...(node.oneOf ?? []), ...(node.allOf ?? []), ...(node.anyOf ?? [])];
  const conditional = [node.if, node.then].flatMap((branch) =>
    branch === undefined ? [] : [branch],
  );

  return [
    node,
    ...ref,
    ...nested,
    ...conditional,
    ...(node.items === undefined ? [] : [node.items]),
  ];
}

// The paths below a node's values: `<prefix>.<name>` for each property and `<prefix>.*` for a map's values, so a
// payload typed through a map is a census entry of its own; a list's elements carry the list's own prefix.
function valuePaths(prefix: string, node: SchemaNode): [string, SchemaNode][] {
  const own = Object.entries(node.properties ?? {}).map(([name, child]): [string, SchemaNode] => [
    `${prefix}.${name}`,
    child,
  ]);
  const map =
    typeof node.additionalProperties === "object"
      ? [[`${prefix}.*`, node.additionalProperties] as [string, SchemaNode]]
      : [];

  return [...own, ...map];
}

// Every `<prefix>.<field>` reachable from a node, through every composition, each field once; a definition
// reached again on the same path (a cycle) stops, one reached under another parent is walked again there.
function fieldNames(
  prefix: string,
  node: SchemaNode | undefined,
  schema: Schema,
  path: ReadonlySet<SchemaNode> = new Set(),
): string[] {
  if (node === undefined || path.has(node)) return [];

  const chain = new Set(path).add(node);
  const own = valuePaths(prefix, node).flatMap(([name, child]) => [
    name,
    ...fieldNames(name, child, schema, chain),
  ]);
  const deeper = branchesOf(node, schema)
    .filter((branch) => branch !== node)
    .flatMap((branch) => fieldNames(prefix, branch, schema, chain));

  return [...new Set([...own, ...deeper])];
}

/** The census: the envelope's keys, then each line kind as a path of its own with its payload and metadata below it. */
function censusOf(schema: Schema): string[] {
  const defs = schema.$defs;
  const envelope = Object.keys(defs.line?.properties ?? {}).map((name) => `line.${name}`);
  const kinds = (defs.line?.oneOf ?? []).map((member) => resolveRef(member, schema));

  return [
    ...envelope,
    ...kinds.flatMap((kind) => {
      const name = kind.properties?.type?.const;
      if (name === undefined) throw new Error("a line kind without a type discriminator");

      return [
        name,
        ...fieldNames(name, kind.properties?.payload, schema),
        ...fieldNames(`${name}.metadata`, kind.properties?.metadata, schema),
      ];
    }),
  ];
}

test("every property path of the rollout schema is classified once as derived, kept as read, or content, and no entry is stale", () => {
  const schema = JSON.parse(readFileSync(SCHEMA_PATH, "utf8")) as Schema;
  const names = censusOf(schema);
  const classified = [...DERIVED_FIELDS, ...VERBATIM_FIELDS, ...CONTENT_FIELDS];

  expect(classified.toSorted()).toEqual(names.toSorted());
  expect(names.length).toBeGreaterThan(100);
});

// A line kind added to the schema shows in the census even when its payload is a map: the kind is a path, and a
// map's values are one.
test("a new line kind with a map payload grows the census by the kind and its values", () => {
  const schema = JSON.parse(readFileSync(SCHEMA_PATH, "utf8")) as Schema;
  const before = censusOf(schema);
  const extended = {
    $defs: {
      ...schema.$defs,
      line: {
        ...schema.$defs.line,
        oneOf: [...(schema.$defs.line?.oneOf ?? []), { $ref: "#/$defs/newKindLine" }],
      },
      newKindLine: {
        properties: {
          type: { const: "new_kind" },
          payload: { additionalProperties: { properties: { ref: {}, state: {} } } },
        },
      },
    },
  };
  const after = censusOf(extended);

  expect(after.filter((name) => !before.includes(name))).toEqual([
    "new_kind",
    "new_kind.*",
    "new_kind.*.ref",
    "new_kind.*.state",
  ]);
});
