// The rollout schema is the census of a line's fields; the three tables here classify every one of them by what
// the writer does with it, and a line kind or a property a later version adds fails here until it is classified.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { JsonObject } from "../../../../src/shared/json.ts";
import { nodeAt } from "../../census/schema-objects.ts";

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

// What fills a field: written as read with its line or item, given by the trajectory, taken from the profile's exemplar for a fresh line, or given by the placement.
type Filled = "kept" | "trajectory" | "exemplar" | "target";

// The fields of an item, filled the same on a response_item line and in a compaction's replacement history.
const ITEM_CONTENT_FIELDS: Readonly<Record<string, Filled>> = {
  type: "trajectory",
  role: "trajectory",
  status: "trajectory",
  content: "trajectory",
  "content.type": "trajectory",
  "content.text": "trajectory",
  "content.image_url": "trajectory",
  name: "trajectory",
  arguments: "trajectory",
  output: "trajectory",
  "output.type": "trajectory",
  "output.text": "trajectory",
  "output.image_url": "trajectory",
  input: "trajectory",
  summary: "trajectory",
  "summary.type": "trajectory",
  "summary.text": "trajectory",
  encrypted_content: "trajectory",
  tools: "kept",
  action: "trajectory",
  "action.type": "trajectory",
  "action.command": "trajectory",
  "action.timeout_ms": "trajectory",
  "action.working_directory": "trajectory",
  "action.env": "trajectory",
  "action.env.*": "trajectory",
  "action.user": "trajectory",
  "action.query": "trajectory",
  "action.queries": "trajectory",
  "action.url": "trajectory",
  "action.pattern": "trajectory",
  execution: "kept",
  revised_prompt: "kept",
  result: "kept",
  reasoning: "kept",
  "reasoning.effort": "kept",
  author: "kept",
  recipient: "kept",
  "content.encrypted_content": "kept",
};

// Every other field of the census, each with what fills it: `kept` for a field written as read with its line or
// item, `trajectory` for one the trajectory gives, `exemplar` for one a fresh line takes from the profile, `target`
// for one the placement gives. With DERIVED_FIELDS and VERBATIM_FIELDS this names every property path of
// rollout.schema.json; the census test below holds the three to the schema both ways.
const CONTENT_FIELDS: Readonly<Record<string, Filled>> = {
  session_meta: "trajectory",
  turn_context: "trajectory",
  world_state: "kept",
  response_item: "trajectory",
  event_msg: "trajectory",
  token_usage_record: "trajectory",
  compacted: "trajectory",
  "line.timestamp": "trajectory",
  "line.type": "kept",
  "line.payload": "kept",
  "line.metadata": "kept",
  "session_meta.timestamp": "trajectory",
  "session_meta.cwd": "target",
  "session_meta.cli_version": "exemplar",
  "session_meta.base_instructions": "trajectory",
  "session_meta.base_instructions.text": "trajectory",
  "session_meta.base_instructions.provenance": "kept",
  "session_meta.base_instructions.provenance.type": "kept",
  "session_meta.base_instructions.provenance.model": "kept",
  "session_meta.runtime_workspace_roots": "target",
  "session_meta.originator": "exemplar",
  "session_meta.source": "exemplar",
  "session_meta.source.custom": "exemplar",
  "session_meta.source.internal": "exemplar",
  "session_meta.source.subagent": "exemplar",
  "session_meta.source.subagent.thread_spawn": "exemplar",
  "session_meta.source.subagent.thread_spawn.parent_thread_id": "exemplar",
  "session_meta.source.subagent.thread_spawn.depth": "exemplar",
  "session_meta.source.subagent.other": "exemplar",
  "session_meta.thread_source": "exemplar",
  "session_meta.model_provider": "trajectory",
  "session_meta.account_scoped": "exemplar",
  "turn_context.cwd": "target",
  "turn_context.approval_policy": "exemplar",
  "turn_context.approval_policy.granular": "exemplar",
  "turn_context.approval_policy.granular.sandbox_approval": "exemplar",
  "turn_context.approval_policy.granular.rules": "exemplar",
  "turn_context.approval_policy.granular.skill_approval": "exemplar",
  "turn_context.approval_policy.granular.request_permissions": "exemplar",
  "turn_context.approval_policy.granular.mcp_elicitations": "exemplar",
  "turn_context.approvals_reviewer": "exemplar",
  "turn_context.sandbox_policy": "exemplar",
  "turn_context.permission_profile": "exemplar",
  "turn_context.summary": "exemplar",
  "turn_context.disabled_plugin_ids": "exemplar",
  "turn_context.multi_agent_version": "exemplar",
  "turn_context.realtime_active": "exemplar",
  "world_state.full": "kept",
  "world_state.state": "kept",
  "response_item.metadata.client_authored": "kept",
  "compacted.replacement_history_metadata.retained_source": "kept",
  "compacted.replacement_history_metadata.retained_source.id.role": "kept",
  "compacted.replacement_history_metadata.retained_source.revision": "kept",
  "compacted.replacement_history_metadata.retained_source.complete": "kept",
  "response_item.metadata.retained_source": "kept",
  "response_item.metadata.retained_source.id.role": "kept",
  "response_item.metadata.retained_source.revision": "kept",
  "response_item.metadata.retained_source.complete": "kept",
  "event_msg.type": "exemplar",
  "event_msg.info": "exemplar",
  "event_msg.info.model_context_window": "exemplar",
  "event_msg.info.last_usage_includes_reasoning": "exemplar",
  "event_msg.info.last_token_usage": "trajectory",
  "event_msg.info.last_token_usage.input_tokens": "trajectory",
  "event_msg.info.last_token_usage.cached_input_tokens": "trajectory",
  "event_msg.info.last_token_usage.cache_write_input_tokens": "trajectory",
  "event_msg.info.last_token_usage.output_tokens": "trajectory",
  "event_msg.info.last_token_usage.reasoning_output_tokens": "trajectory",
  "event_msg.info.last_token_usage.total_tokens": "trajectory",
  "event_msg.rate_limits": "exemplar",
  "event_msg.turn_id": "kept",
  "event_msg.reason": "kept",
  "event_msg.message": "kept",
  "event_msg.num_turns": "kept",
  "token_usage_record.model": "trajectory",
  "token_usage_record.usage.input_tokens": "trajectory",
  "token_usage_record.usage.cached_input_tokens": "trajectory",
  "token_usage_record.usage.cache_write_input_tokens": "trajectory",
  "token_usage_record.usage.output_tokens": "trajectory",
  "token_usage_record.usage.reasoning_output_tokens": "trajectory",
  "compacted.message": "trajectory",
  ...Object.fromEntries(
    Object.entries(ITEM_CONTENT_FIELDS).flatMap(([field, filled]) => [
      [`response_item.${field}`, filled],
      [`compacted.replacement_history.${field}`, filled],
    ]),
  ),
  ...Object.fromEntries(
    [...ITEM_METADATA_FIELDS, ...ITEM_METADATA_LEAVES].flatMap((field) => [
      [`response_item.metadata.${field}`, "kept"],
      [`compacted.replacement_history_metadata.${field}`, "kept"],
    ]),
  ),
};

// The order-dependent fields and the identities the final pass leaves as read, each with why.
const VERBATIM_FIELDS: Readonly<Record<string, string>> = {
  "response_item.metadata.user_input_order":
    "Codex's order of accepted user inputs and delivered assistant messages; the lines do not derive it",
  "response_item.metadata.retained_source.id": "the retained record's identity, kept whole",
  "compacted.replacement_history_metadata.user_input_order":
    "Codex's order of accepted user inputs and delivered assistant messages; the lines do not derive it",
  "compacted.replacement_history_metadata.retained_source.id":
    "the retained record's identity, kept whole",
  "compacted.replacement_history_metadata.retained_source.id.turn_id":
    "the retained record's own turn, an identity",
  "compacted.replacement_history_metadata.retained_source.id.message_id":
    "the retained record's own message, an identity",
  "response_item.metadata.retained_source.id.turn_id":
    "the retained record's own turn, an identity",
  "response_item.metadata.retained_source.id.message_id":
    "the retained record's own message, an identity",
  "response_item.id":
    "the item's own identity: kept through an edit of its content, fresh for a fresh item",
  "response_item.call_id": "the call's identity, which is the action's id",
  "compacted.replacement_history.id": "the retained item's own identity, as its line has it",
  "compacted.replacement_history.call_id": "the retained call's identity, as its line has it",
  "token_usage_record.response_id":
    "the response's own identity, kept unless the step names another",
  "compacted.compaction_response_id": "the compaction response's own identity",
  "compacted.window_id": "the window's own identity; the chain fields around it are derived",
  "session_meta.context_window": "the thread's first window, an identity the chain starts from",
  "session_meta.context_window.window_id": "the first window's own identity, which the chain names",
  "session_meta.history_mode": "the name of a mode, not a place in the history",
  "turn_context.turn_id":
    "the turn's own identity; usage records are pointed at it, it is not pointed",
  "turn_context.root_turn_id": "the turn's own identity",
  "token_usage_record.usage": "the response's own counts as Codex reported them",
  "token_usage_record.usage.total_tokens":
    "the sum of the response's own counts, written with them",
};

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
  const classified = [
    ...DERIVED_FIELDS,
    ...Object.keys(VERBATIM_FIELDS),
    ...Object.keys(CONTENT_FIELDS),
  ];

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
