// The words each dialect's body may carry, for the census of a rendered body: its key paths against the dialect's
// own table, with the JSON a provider does not read into left closed, and the extras keys of a parsed request by
// their paths, as the translation walks them.
import type { DialectName, Extras, Message, Part, Request } from "../../src/request/records.ts";
import {
  type FieldKey,
  fieldPath,
  isJsonObject,
  type JsonObject,
  type JsonValue,
} from "../../src/shared/json.ts";

// The key paths of a rendered body, each list spelled `[]`, the JSON a provider does not read into left closed: a
// tool's schema, a call's arguments object, the texts a provider parses itself.
const CLOSED = new Set([
  "tools[].parameters",
  "tools[].input_schema",
  "tools[].function.parameters",
  "messages[].content[].input",
  "input[].arguments",
  "messages[].tool_calls[].function.arguments",
]);

/**
 * Each dialect's vocabulary by object site, as the provider's current request reference spells it: Anthropic's Messages
 * API (platform.claude.com/docs/en/api/messages/create), the OpenAI Responses API
 * (developers.openai.com/api/reference/resources/responses/methods/create) and Chat Completions API
 * (developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create). A key outside a
 * dialect's table in a body that dialect rendered is another provider's word. The tables hold what the dialects' own
 * fixtures spell plus the keys the translation rules produce; a same-dialect render never consults them.
 */
const VOCABULARY: { readonly [N in DialectName]: ReadonlySet<string> } = {
  anthropic: new Set([
    "max_tokens",
    "messages",
    "messages[].content",
    "messages[].content[].cache_control",
    "messages[].content[].cache_control.ttl",
    "messages[].content[].cache_control.type",
    "messages[].content[].content",
    "messages[].content[].content[].text",
    "messages[].content[].content[].type",
    "messages[].content[].data",
    "messages[].content[].id",
    "messages[].content[].input",
    "messages[].content[].is_error",
    "messages[].content[].name",
    "messages[].content[].signature",
    "messages[].content[].source",
    "messages[].content[].source.data",
    "messages[].content[].source.media_type",
    "messages[].content[].source.type",
    "messages[].content[].source.url",
    "messages[].content[].text",
    "messages[].content[].thinking",
    "messages[].content[].tool_use_id",
    "messages[].content[].type",
    "messages[].role",
    "metadata",
    "metadata.user_id",
    "model",
    "service_tier",
    "stop_sequences",
    "stream",
    "system",
    "system[].cache_control",
    "system[].cache_control.type",
    "system[].text",
    "system[].type",
    "thinking",
    "thinking.budget_tokens",
    "thinking.type",
    "tool_choice",
    "tool_choice.disable_parallel_tool_use",
    "tool_choice.name",
    "tool_choice.type",
    "tools",
    "tools[].cache_control",
    "tools[].cache_control.type",
    "tools[].description",
    "tools[].input_schema",
    "tools[].max_uses",
    "tools[].name",
    "tools[].type",
  ]),
  "openai-responses": new Set([
    "include",
    "input",
    "input[].action",
    "input[].action.query",
    "input[].action.type",
    "input[].arguments",
    "input[].call_id",
    "input[].content",
    "input[].content[].annotations",
    "input[].content[].detail",
    "input[].content[].file_id",
    "input[].content[].image_url",
    "input[].content[].refusal",
    "input[].content[].text",
    "input[].content[].type",
    "input[].encrypted_content",
    "input[].id",
    "input[].input",
    "input[].name",
    "input[].output",
    "input[].output[].detail",
    "input[].output[].image_url",
    "input[].output[].text",
    "input[].output[].type",
    "input[].role",
    "input[].status",
    "input[].summary",
    "input[].summary[].text",
    "input[].summary[].type",
    "input[].type",
    "instructions",
    "max_output_tokens",
    "metadata",
    "metadata.trace",
    "model",
    "parallel_tool_calls",
    "prompt_cache_key",
    "reasoning",
    "reasoning.effort",
    "reasoning.summary",
    "store",
    "stream",
    "temperature",
    "text",
    "text.format",
    "text.format.type",
    "text.verbosity",
    "tool_choice",
    "tool_choice.name",
    "tool_choice.type",
    "tools",
    "tools[].description",
    "tools[].format",
    "tools[].format.definition",
    "tools[].format.syntax",
    "tools[].format.type",
    "tools[].name",
    "tools[].parameters",
    "tools[].strict",
    "tools[].type",
    "truncation",
  ]),
  "openai-chat": new Set([
    "max_completion_tokens",
    "max_tokens",
    "messages",
    "messages[].content",
    "messages[].content[].image_url",
    "messages[].content[].image_url.detail",
    "messages[].content[].image_url.url",
    "messages[].content[].input_audio",
    "messages[].content[].input_audio.data",
    "messages[].content[].input_audio.format",
    "messages[].content[].text",
    "messages[].content[].type",
    "messages[].name",
    "messages[].refusal",
    "messages[].role",
    "messages[].tool_call_id",
    "messages[].tool_calls",
    "messages[].tool_calls[].custom",
    "messages[].tool_calls[].custom.input",
    "messages[].tool_calls[].custom.name",
    "messages[].tool_calls[].function",
    "messages[].tool_calls[].function.arguments",
    "messages[].tool_calls[].function.name",
    "messages[].tool_calls[].id",
    "messages[].tool_calls[].type",
    "metadata",
    "metadata.trace",
    "model",
    "n",
    "parallel_tool_calls",
    "reasoning_effort",
    "response_format",
    "response_format.type",
    "stop",
    "store",
    "stream",
    "stream_options",
    "stream_options.include_usage",
    "temperature",
    "tool_choice",
    "tool_choice.function",
    "tool_choice.function.name",
    "tool_choice.type",
    "tools",
    "tools[].custom",
    "tools[].custom.description",
    "tools[].custom.name",
    "tools[].function",
    "tools[].function.description",
    "tools[].function.name",
    "tools[].function.parameters",
    "tools[].function.strict",
    "tools[].type",
    "top_p",
    "user",
  ]),
};

// What a same-dialect render alone may carry: a provider key a dialect's own fixture plants to show an unknown key
// surviving its round trip (another provider's word, so no table lists it), and the sampling keys Anthropic's
// Messages API dropped at version 2026-10-21, which a legacy body still spells and a translation must not emit.
export const SAME_DIALECT_ONLY: { readonly [N in DialectName]: ReadonlySet<string> } = {
  anthropic: new Set(["temperature", "top_k", "top_p"]),
  "openai-responses": new Set(),
  "openai-chat": new Set([
    "messages[].content[].cache_control",
    "messages[].content[].cache_control.type",
  ]),
};

function keyPaths(value: JsonValue, at: string, out: Set<string>): void {
  if (Array.isArray(value)) {
    for (const item of value) keyPaths(item, `${at}[]`, out);
    return;
  }
  if (!isJsonObject(value)) return;

  for (const [key, item] of Object.entries(value)) {
    // A key the grammar quotes keeps its brackets, so a literal key never spells a nested path.
    const segment = fieldPath(key);
    const here = at === "" || segment.startsWith("[") ? `${at}${segment}` : `${at}.${segment}`;
    out.add(here);
    if (!CLOSED.has(here)) keyPaths(item, here, out);
  }
}

function pathsOf(body: JsonObject): string[] {
  const out = new Set<string>();
  keyPaths(body, "", out);

  return [...out].sort();
}

export function outside(
  body: JsonObject,
  name: DialectName,
  allowed: ReadonlySet<string> = new Set(),
): string[] {
  return pathsOf(body).filter((path) => !VOCABULARY[name].has(path) && !allowed.has(path));
}

// Every extras key of a parsed request by its keys, as the translation walks them.
function extrasOf(
  record: { readonly extras?: Extras } | undefined,
  at: readonly FieldKey[],
): FieldKey[][] {
  return Object.keys(record?.extras ?? {}).map((key) => [...at, "extras", key]);
}

function partExtraKeys(part: Part, here: readonly FieldKey[]): FieldKey[][] {
  if (part.type === "opaque") return [];

  const own = extrasOf(part, here);
  if (part.type !== "tool_result") return own;

  const inner = (part.parts ?? []).flatMap((item, at) =>
    item.type === "opaque" ? [] : extrasOf(item, [...here, "parts", at]),
  );

  return [...own, ...inner];
}

function messageExtraKeys(message: Message, at: number): FieldKey[][] {
  return [
    ...extrasOf(message, ["messages", at]),
    ...message.parts.flatMap((part, index) =>
      partExtraKeys(part, ["messages", at, "parts", index]),
    ),
  ];
}

export function extraKeysOf(request: Request): FieldKey[][] {
  return [
    ...extrasOf(request.params, ["params"]),
    ...extrasOf(request.params.reasoning, ["params", "reasoning"]),
    ...(request.system ?? []).flatMap((block, at) => extrasOf(block, ["system", at])),
    ...(request.tools ?? []).flatMap((tool, at) =>
      tool.type === "opaque" ? [] : extrasOf(tool, ["tools", at]),
    ),
    ...(request.messages ?? []).flatMap(messageExtraKeys),
  ];
}
