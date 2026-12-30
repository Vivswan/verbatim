// The provider items a Responses result replays as, declared as @opencode/ai 2.7.0 declares them with effect's
// Schema: the protocol's HostedToolItem (dist/protocols/open-responses.js lines 64 to 100: web_search_call,
// file_search_call, code_interpreter_call, mcp_call) and the OpenAI adapter's own union (dist/protocols/
// openai-responses.js lines 62 to 100: the four persistent-reasoning items, the four video items, computer_call,
// web_search_preview_call, image_generation_call), with dist/protocols/shared.js's JsonObject and optionalNull.
// The package's exports map reaches neither schema, so they are declared here line for line.

import { Schema } from "effect";

/** The items persistent reasoning adds, filtered out of the input while it is off (openai-responses.js PERSISTENT_ITEMS); the derive never asks for it. */
export const PERSISTENT_ITEMS: ReadonlySet<string> = new Set([
  "reasoning_deadline",
  "current_time_reminder",
  "clock_call",
  "clock_call_output",
]);

const JsonObject = Schema.Record(Schema.String, Schema.Unknown);

const HOSTED_ITEM = Schema.Union([
  hostedItem("web_search_call", {
    status: Schema.optional(Schema.String),
    action: optionalNull(JsonObject),
  }),
  hostedItem("file_search_call", {
    status: Schema.optional(Schema.String),
    queries: Schema.optional(Schema.Array(Schema.String)),
    results: optionalNull(Schema.Array(JsonObject)),
  }),
  hostedItem("code_interpreter_call", {
    status: Schema.optional(Schema.String),
    code: optionalNull(Schema.String),
    container_id: optionalNull(Schema.String),
    outputs: optionalNull(Schema.Array(JsonObject)),
  }),
  hostedItem("mcp_call", {
    status: Schema.optional(Schema.String),
    server_label: Schema.optional(Schema.String),
    name: Schema.optional(Schema.String),
    arguments: Schema.optional(Schema.String),
    output: optionalNull(Schema.String),
    error: Schema.optional(Schema.Unknown),
  }),
  hostedItem("reasoning_deadline", { deadline: Schema.String }),
  hostedItem("current_time_reminder", { current_time: Schema.String }),
  hostedItem("clock_call", { call_id: Schema.String }),
  hostedItem("clock_call_output", { call_id: Schema.String }),
  videoReadItem("video_metadata_call"),
  videoReadItem("video_metadata_call_output"),
  videoReadItem("video_read_call"),
  videoReadItem("video_read_call_output"),
  hostedItem("computer_call", {
    status: Schema.optional(Schema.String),
    call_id: Schema.optional(Schema.String),
    action: optionalNull(JsonObject),
    pending_safety_checks: Schema.optional(Schema.Array(JsonObject)),
  }),
  hostedItem("web_search_preview_call", {
    status: Schema.optional(Schema.String),
    action: optionalNull(JsonObject),
  }),
  hostedItem("image_generation_call", {
    status: Schema.optional(Schema.String),
    result: optionalNull(Schema.String),
    output_format: Schema.optional(Schema.Literals(["png", "jpeg", "webp"])),
    revised_prompt: optionalNull(Schema.String),
  }),
]);

/** Whether a result's JSON is a provider item (open-responses.js Schema.is(HostedToolItem), openai-responses.js restoreHostedToolItem). */
export const isHostedItem: (value: unknown) => value is HostedItem = Schema.is(HOSTED_ITEM);

/** A provider item as the protocol or the adapter restores it from a result's JSON: its type and id at least. */
type HostedItem = typeof HOSTED_ITEM.Type;

function optionalNull<S extends Schema.Top>(schema: S) {
  return Schema.optional(Schema.NullOr(schema));
}

// A provider item's struct: its type tag, a string id, its own fields, any other key allowed.
function hostedItem<const Tag extends string, const Fields extends Schema.Struct.Fields>(
  type: Tag,
  fields: Fields,
) {
  return Schema.StructWithRest(
    Schema.Struct({ type: Schema.tag(type), id: Schema.String, ...fields }),
    [JsonObject],
  );
}

function videoReadItem<const Tag extends string>(type: Tag) {
  return hostedItem(type, { call_id: Schema.String });
}
