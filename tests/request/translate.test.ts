// The translation's rules, each pinned on a hand-written request: what a target has no place for goes by the
// caller's path and is listed, what it requires is refused and never invented, and the structure the target reads
// (merged turns, paired calls, respelled ids and names) is the one it sends. The sweeps over every fixture and
// ordered pair are in vocabulary.test.ts.
import { expect, test } from "bun:test";
import { DIALECTS, reparsed } from "../../src/request/dialects.ts";
import {
  type Message,
  originsOf,
  type Part,
  type Request,
  type SystemBlock,
  type ToolCallPart,
} from "../../src/request/records.ts";
import { translate } from "../../src/request/translate.ts";
import { compact } from "../../src/request/util.ts";
import type { JsonObject, JsonValue } from "../../src/shared/json.ts";
import { HARNESS, HEAD } from "./fixtures.ts";

test("a required field the request lacks refuses toward the shape, naming it, and no value is invented", () => {
  const chat = DIALECTS["openai-chat"].parse(
    { model: "m", messages: [{ role: "user", content: "hi" }] },
    HARNESS,
    HEAD,
  );
  const bare: Request = {
    harness: HARNESS,
    ...HEAD,
    dialect: "anthropic",
    model: "m",
    params: { max_tokens: 1 },
  };

  const instructed = DIALECTS["openai-responses"].parse(
    { model: "m", max_output_tokens: 1, instructions: "go" },
    HARNESS,
    HEAD,
  );

  expect(() => translate(chat, "anthropic")).toThrow(
    "the anthropic shape requires params.max_tokens, which the request does not name",
  );
  expect(() => translate(bare, "openai-chat")).toThrow(
    "the openai-chat shape requires a message, which the request does not carry",
  );
  expect(() => translate(instructed, "anthropic")).toThrow(
    "the anthropic shape requires messages, which the request does not carry",
  );
  expect(DIALECTS["openai-responses"].render(translate(bare, "openai-responses").request)).toEqual({
    model: "m",
    max_output_tokens: 1,
  });
  expect(DIALECTS["openai-chat"].render(translate(instructed, "openai-chat").request)).toEqual({
    model: "m",
    max_completion_tokens: 1,
    messages: [{ role: "system", content: "go" }],
  });
});

test("chat: a custom tool call the neutral form carries opaque goes, and its result with it, each listed", () => {
  const wire = {
    model: "m",
    messages: [
      {
        role: "assistant",
        content: null,
        tool_calls: [{ id: "x", type: "custom", custom: { name: "grep", input: "a" } }],
      },
      { role: "tool", tool_call_id: "x", content: "found" },
    ],
  };
  const parsed = DIALECTS["openai-chat"].parse(wire, HARNESS, HEAD);

  const { request, dropped } = translate(parsed, "openai-responses");

  expect(request.messages).toEqual([]);
  expect(dropped.map((entry) => entry.path)).toEqual([
    "messages[0].parts[0]",
    "messages[0]",
    "messages[1].parts[0]",
    "messages[1]",
  ]);
  expect(dropped[2]?.why).toBe(
    "the result of a call that is not among the calls sent, which this translation places nowhere",
  );
});

test("chat: adjacent assistant messages become one, with the merged message's origin by the one rule over its calls, and the two results answer it as one message", () => {
  const step = (message: Message, origin: Message["origin"]): Message => ({ ...message, origin });
  const parsed = DIALECTS["openai-responses"].parse(
    {
      model: "m",
      input: [
        { role: "user", content: "Open two files." },
        { type: "function_call", call_id: "c1", name: "read_file", arguments: '{"path":"a"}' },
        { type: "function_call", call_id: "c2", name: "read_file", arguments: '{"path":"b"}' },
        {
          type: "message",
          role: "assistant",
          content: [{ type: "output_text", text: "Reading." }],
        },
        { type: "function_call_output", call_id: "c1", output: "A" },
        { type: "function_call_output", call_id: "c2", output: "B" },
      ],
    },
    HARNESS,
    HEAD,
  );
  const [user, first, second, text, ...results] = parsed.messages as Message[];
  // The run opens on the action origin of c1, so a merge that kept the first origin would show it.
  const originated: Request = {
    ...parsed,
    messages: [
      step(user as Message, { from: "step", step: 1 }),
      step(first as Message, { from: "action", step: 2, action: "c1" }),
      step(second as Message, { from: "action", step: 2, action: "c2" }),
      step(text as Message, { from: "step", step: 2 }),
      ...results,
    ],
  };

  const { request } = translate(originated, "openai-chat");
  const body = DIALECTS["openai-chat"].render(request);

  expect(request.messages?.map((message) => message.role)).toEqual(["user", "assistant", "user"]);
  expect(request.messages?.[1]?.origin).toEqual({ from: "step", step: 2 });
  expect(request.messages?.[1]?.parts.map((part) => part.type)).toEqual([
    "tool_call",
    "tool_call",
    "text",
  ]);
  expect((body.messages as JsonObject[])[1]).toMatchObject({
    role: "assistant",
    content: "Reading.",
    tool_calls: [{ id: "c1" }, { id: "c2" }],
  });
});

test("reasoning across providers: an unsigned part goes whole toward anthropic, a budget goes whole toward the OpenAI pair, a safe integer is not listed", () => {
  const unsigned = DIALECTS["openai-responses"].parse(
    {
      model: "m",
      max_output_tokens: 10,
      input: [
        { type: "reasoning", summary: [{ type: "summary_text", text: "Looking." }] },
        { type: "function_call", call_id: "c", name: "n", arguments: '{"n":9007199254740991}' },
        { type: "function_call_output", call_id: "c", output: "ok" },
      ],
    },
    HARNESS,
    HEAD,
  );
  const budgeted = DIALECTS.anthropic.parse(
    {
      model: "m",
      max_tokens: 10,
      thinking: { type: "enabled", budget_tokens: 1024 },
      messages: [],
    },
    HARNESS,
    HEAD,
  );

  const toAnthropic = translate(unsigned, "anthropic");
  const toResponses = translate(budgeted, "openai-responses");

  expect(toAnthropic.dropped).toEqual([
    {
      path: "messages[0].parts[0]",
      why: "a reasoning part of the openai-responses provider, which the anthropic shape replays under its own signature alone",
    },
    {
      path: "messages[0]",
      why: "none of its parts would stand in the anthropic shape, so it goes whole",
    },
  ]);
  expect(toAnthropic.request.messages).toHaveLength(2);
  expect(toResponses.dropped).toEqual([
    {
      path: "params.reasoning",
      why: "a token budget, where the openai-responses shape takes an effort level; no conversion is invented, so it goes whole",
    },
  ]);
  expect(toResponses.request.params.reasoning).toBeUndefined();
});

test("chat: an image in a tool result goes and is listed, and a result left empty stands empty, its call still answered", () => {
  const parsed = DIALECTS["openai-responses"].parse(
    {
      model: "m",
      input: [
        { type: "function_call", call_id: "c", name: "shot", arguments: "{}" },
        {
          type: "function_call_output",
          call_id: "c",
          output: [
            { type: "input_text", text: "A frame." },
            { type: "input_image", image_url: "https://example.com/a.png" },
          ],
        },
        { type: "function_call", call_id: "d", name: "shot", arguments: "{}" },
        {
          type: "function_call_output",
          call_id: "d",
          output: [{ type: "input_image", image_url: "https://example.com/b.png" }],
        },
      ],
    },
    HARNESS,
    HEAD,
  );

  const { request, dropped } = translate(parsed, "openai-chat");

  const body = DIALECTS["openai-chat"].render(request);

  expect(dropped).toEqual([
    {
      path: "messages[1].parts[0].parts[1]",
      why: "an image in a tool result, which the openai-chat shape takes as text alone",
    },
    {
      path: "messages[3].parts[0].parts[0]",
      why: "an image in a tool result, which the openai-chat shape takes as text alone",
    },
  ]);
  expect((body.messages as JsonObject[]).slice(1)).toEqual([
    { role: "tool", tool_call_id: "c", content: "A frame." },
    expect.objectContaining({ role: "assistant" }),
    { role: "tool", tool_call_id: "d", content: "" },
  ]);
  expect(() => DIALECTS["openai-chat"].parse(body, HARNESS, HEAD)).not.toThrow();
});

test("roles: developer and system turns keep their role toward the OpenAI pair and are Anthropic's system turn after a user turn; chat's legacy function role is listed", () => {
  const chat = DIALECTS["openai-chat"].parse(
    {
      model: "m",
      max_completion_tokens: 8,
      messages: [
        { role: "user", content: "hi" },
        { role: "developer", content: "House rules." },
        { role: "assistant", content: "ok" },
        { role: "function", name: "lookup", content: "found" },
        { role: "system", content: "Also." },
      ],
    },
    HARNESS,
    HEAD,
  );

  const toResponses = translate(chat, "openai-responses");
  const toAnthropic = translate(chat, "anthropic");
  const input = DIALECTS["openai-responses"].render(toResponses.request).input as JsonObject[];
  const messages = DIALECTS.anthropic.render(toAnthropic.request).messages as JsonObject[];

  expect([input[1], input[4]]).toEqual([
    { role: "developer", content: "House rules." },
    { role: "system", content: "Also." },
  ]);
  expect(toResponses.dropped.map((entry) => entry.path)).toEqual([
    "messages[3].extras.role",
    "messages[3].extras.name",
  ]);
  expect(messages.map((message) => message.role)).toEqual([
    "user",
    "system",
    "assistant",
    "user",
    "system",
  ]);
  expect(messages[1]).toEqual({ role: "system", content: "House rules." });
  expect(toAnthropic.dropped.map((entry) => entry.path)).toEqual([
    "messages[3].extras.role",
    "messages[3].extras.name",
  ]);
});

test("anthropic: the instruction turns that open the conversation become system blocks after the request's own, and a system turn anywhere but after a user turn goes, listed", () => {
  const responses = DIALECTS["openai-responses"].parse(
    {
      model: "m",
      max_output_tokens: 8,
      instructions: "Be brief.",
      input: [
        { role: "developer", content: "House rules." },
        {
          role: "system",
          content: [
            { type: "input_text", text: "More." },
            { type: "input_image", image_url: "https://example.com/a.png" },
          ],
        },
        { role: "user", content: "hi" },
        { role: "developer", content: "Mid." },
        { role: "user", content: "again" },
        { type: "message", role: "assistant", content: [{ type: "output_text", text: "ok" }] },
        { role: "system", content: "After the assistant." },
        { role: "user", content: "end" },
      ],
    },
    HARNESS,
    HEAD,
  );

  const { request, dropped } = translate(responses, "anthropic");
  const body = DIALECTS.anthropic.render(request);

  expect(body.system).toEqual([
    { type: "text", text: "Be brief." },
    { type: "text", text: "House rules." },
    { type: "text", text: "More." },
  ]);
  expect((body.messages as JsonObject[]).map((message) => message.role)).toEqual([
    "user",
    "user",
    "assistant",
    "user",
  ]);
  expect(dropped).toEqual([
    {
      path: "messages[1].parts[1]",
      why: "an instruction turn's image part, which this translation carries as text alone",
    },
    {
      path: "messages[3]",
      why: "an instruction turn out of the position this translation places one in: right after a user turn, ending the list or right before an assistant turn",
    },
    {
      path: "messages[6]",
      why: "an instruction turn out of the position this translation places one in: right after a user turn, ending the list or right before an assistant turn",
    },
  ]);
  expect(() => DIALECTS.anthropic.parse(body, HARNESS, HEAD)).not.toThrow();
});

test("chat: an image outside a user turn goes and is listed, since the chat shape takes images in user content alone", () => {
  const responses = DIALECTS["openai-responses"].parse(
    {
      model: "m",
      input: [
        { role: "user", content: "hi" },
        {
          role: "assistant",
          content: [
            { type: "input_text", text: "see" },
            { type: "input_image", image_url: "https://example.com/a.png" },
          ],
        },
        {
          role: "developer",
          content: [{ type: "input_image", image_url: "https://example.com/b.png" }],
        },
      ],
    },
    HARNESS,
    HEAD,
  );

  const { request, dropped } = translate(responses, "openai-chat");

  expect(dropped.map((entry) => [entry.path, entry.why])).toEqual([
    [
      "messages[1].parts[1]",
      "an image in an assistant turn, which the openai-chat shape takes in a user turn alone",
    ],
    [
      "messages[2].parts[0]",
      "an image in an instruction turn, which the openai-chat shape takes in a user turn alone",
    ],
    ["messages[2]", "none of its parts would stand in the openai-chat shape, so it goes whole"],
  ]);
  expect(() => DIALECTS["openai-chat"].render(request)).not.toThrow();
});

test("stop: the source's own null, empty string, or empty list is the absence toward every shape; a string is one sequence; a list of non-strings is listed; another dialect's stop key is listed whatever its value", () => {
  const chat = (stop: JsonValue) =>
    translate(
      DIALECTS["openai-chat"].parse(
        { model: "m", max_completion_tokens: 1, stop, messages: [{ role: "user", content: "hi" }] },
        HARNESS,
        HEAD,
      ),
      "anthropic",
    );
  const anthropic = (stop_sequences: JsonValue) =>
    translate(
      DIALECTS.anthropic.parse(
        { model: "m", max_tokens: 1, stop_sequences, messages: [{ role: "user", content: "hi" }] },
        HARNESS,
        HEAD,
      ),
      "openai-chat",
    );

  const responses = translate(
    DIALECTS["openai-chat"].parse(
      { model: "m", stop: null, messages: [{ role: "user", content: "hi" }] },
      HARNESS,
      HEAD,
    ),
    "openai-responses",
  );

  const foreign = translate(
    DIALECTS["openai-responses"].parse({ model: "m", input: "hi", stop: null }, HARNESS, HEAD),
    "openai-chat",
  );

  expect([chat(null).request.params.extras, chat(null).dropped]).toEqual([undefined, []]);
  expect([chat("").request.params.extras, chat("").dropped]).toEqual([undefined, []]);
  expect([responses.request.params.extras, responses.dropped]).toEqual([undefined, []]);
  expect(foreign.dropped.map((entry) => entry.path)).toEqual(["params.extras.stop"]);
  expect(chat([1]).dropped[0]?.why).toBe(
    "a value for which the anthropic shape takes a list of strings, and this is none of it",
  );
  expect(
    translate(
      DIALECTS["openai-chat"].parse(
        { model: "m", stop: [42], messages: [{ role: "user", content: "hi" }] },
        HARNESS,
        HEAD,
      ),
      "openai-responses",
    ).dropped[0]?.why,
  ).toBe("a key of the openai-chat shape, which no rule carries into the openai-responses shape");
  expect(chat("END").request.params.extras).toEqual({ stop_sequences: ["END"] });
  expect(chat([1]).dropped.map((entry) => entry.path)).toEqual(["params.extras.stop"]);
  expect([anthropic([]).request.params.extras, anthropic([]).dropped]).toEqual([undefined, []]);
});

test("a tool choice's stray keys are listed by the source's own spelling, and a word no OpenAI shape names, an inherited property name included, is listed whole", () => {
  const chat = DIALECTS["openai-chat"].parse(
    {
      model: "m",
      tool_choice: { type: "function", function: { name: "f", x_inner: 1 }, name: "discard" },
      tools: [{ type: "function", function: { name: "f", parameters: { type: "object" } } }],
      messages: [{ role: "user", content: "hi" }],
    },
    HARNESS,
    HEAD,
  );
  const bogus = (tool_choice: string) =>
    DIALECTS["openai-chat"].parse(
      {
        model: "m",
        tool_choice,
        tools: [{ type: "function", function: { name: "f", parameters: { type: "object" } } }],
        messages: [{ role: "user", content: "hi" }],
      },
      HARNESS,
      HEAD,
    );

  const strays = translate(chat, "openai-responses");

  expect(strays.request.params.extras).toEqual({ tool_choice: { type: "function", name: "f" } });
  expect(strays.dropped.map((entry) => entry.path)).toEqual([
    "params.extras.tool_choice.name",
    "params.extras.tool_choice.function.x_inner",
  ]);
  for (const word of ["bogus", "constructor"]) {
    expect(translate(bogus(word), "openai-responses").dropped).toEqual([
      {
        path: "params.extras.tool_choice",
        why: "a key of the openai-chat shape, which no rule carries into the openai-responses shape",
      },
    ]);
  }
  expect(translate(bogus("required"), "openai-responses").dropped).toEqual([]);
});

test("a retained arguments text lists every number the object form sends otherwise (an integer encoded otherwise, an unsafe one, an underflow, a truncated float, an overflow, a negative zero), not one past the safe range that encodes as written", () => {
  const parsed = DIALECTS["openai-responses"].parse(
    {
      model: "m",
      input: [
        {
          type: "function_call",
          call_id: "c",
          name: "n",
          arguments:
            '{"a":1000000000000000128,"b":9007199254740993,"c":1e310,"d":42,"e":1.50,"f":1e-400,"g":9007199254740993.0,"h":9007199254740992,"i":-0}',
        },
        { type: "function_call_output", call_id: "c", output: "ok" },
      ],
    },
    HARNESS,
    HEAD,
  );

  expect(translate(parsed, "openai-chat").dropped).toEqual([
    {
      path: "messages[0].parts[0].extras.arguments",
      why: [
        "the text the model wrote, which spells 1000000000000000128 as 1000000000000000100,",
        "9007199254740993 as 9007199254740992, 1e310 as null, 1e-400 as 0,",
        "9007199254740993.0 as 9007199254740992, -0 as 0 in the object form the openai-chat shape sends",
      ].join(" "),
    },
  ]);
});

test("a tool choice is held to the tools that stand: a named tool that went is listed, and any choice where no tool stands goes with the tools", () => {
  const named = DIALECTS.anthropic.parse(
    {
      model: "m",
      max_tokens: 1,
      tool_choice: { type: "tool", name: "web_search" },
      tools: [
        { type: "web_search_20250305", name: "web_search", max_uses: 1 },
        { name: "other", input_schema: { type: "object" } },
      ],
      messages: [{ role: "user", content: "hi" }],
    },
    HARNESS,
    HEAD,
  );
  const any = DIALECTS.anthropic.parse(
    {
      ...named.params.extras,
      model: "m",
      max_tokens: 1,
      tool_choice: { type: "any" },
      tools: [{ type: "web_search_20250305", name: "web_search" }],
      messages: [{ role: "user", content: "hi" }],
    },
    HARNESS,
    HEAD,
  );

  const chosen = translate(named, "openai-chat");
  const required = translate(any, "openai-chat");

  expect(chosen.request.params.extras).toBeUndefined();
  expect(chosen.dropped.map((entry) => [entry.path, entry.why])).toEqual([
    ["params.extras.tool_choice", 'a choice of the tool "web_search", which the drops left out'],
    [
      "tools[0]",
      "a record of the anthropic shape the neutral form has no kind for, which the openai-chat shape cannot carry",
    ],
  ]);
  expect(required.dropped.map((entry) => entry.path)).toEqual([
    "params.extras.tool_choice",
    "tools[0]",
  ]);
  expect(required.dropped[0]?.why).toBe("a setting that needs tools, where the request sends none");
});

test("stop sequences map to chat up to its limit of four, and beyond it go whole and listed", () => {
  const body = (stop_sequences: string[]) =>
    DIALECTS.anthropic.parse(
      { model: "m", max_tokens: 1, stop_sequences, messages: [{ role: "user", content: "hi" }] },
      HARNESS,
      HEAD,
    );

  expect(translate(body(["a", "b", "c", "d"]), "openai-chat").request.params.extras).toEqual({
    stop: ["a", "b", "c", "d"],
  });
  expect(translate(body(["a", "b", "c", "d", "e"]), "openai-chat").dropped).toEqual([
    {
      path: "params.extras.stop_sequences",
      why: "5 stop sequences, where the openai-chat shape takes 4 at most",
    },
  ]);
});

test("responses: an assistant message of several texts is one assistant message per text, each a string, in order", () => {
  const chat = DIALECTS["openai-chat"].parse(
    {
      model: "m",
      messages: [
        { role: "user", content: "hi" },
        {
          role: "assistant",
          content: [
            { type: "text", text: "a" },
            { type: "text", text: "b" },
          ],
        },
      ],
    },
    HARNESS,
    HEAD,
  );

  const body = DIALECTS["openai-responses"].render(translate(chat, "openai-responses").request);

  expect((body.input as JsonObject[]).slice(1)).toEqual([
    { role: "assistant", content: "a" },
    { role: "assistant", content: "b" },
  ]);
});

test.each([
  ["no parameters", { name: "ping" }],
  ["a schema not of type object", { name: "ping", parameters: { properties: {} } }],
])(
  "a chat function with %s refuses toward Anthropic, which requires its input_schema",
  (_what, fn) => {
    const chat = DIALECTS["openai-chat"].parse(
      {
        model: "m",
        max_completion_tokens: 64,
        tools: [{ type: "function", function: fn }],
        messages: [{ role: "user", content: "hi" }],
      },
      HARNESS,
      HEAD,
    );

    expect(() => translate(chat, "anthropic")).toThrow(
      "the anthropic shape requires tools[0].parameters as an object schema, its input_schema, which the request does not carry",
    );
  },
);

test("chat wrappers: a key inside a system content part, an outer strict beside the function wrapper, and a tool choice's stray child are each listed, while the wrapped strict maps and the absent one is spelled", () => {
  const chat = DIALECTS["openai-chat"].parse(
    {
      model: "m",
      tool_choice: { type: "function", function: { name: "go", x_extra: "data" } },
      messages: [
        {
          role: "system",
          content: [{ type: "text", text: "a", prompt_cache_breakpoint: { mode: "explicit" } }],
        },
        { role: "user", content: "hi" },
      ],
      tools: [
        {
          type: "function",
          function: { name: "go", parameters: { type: "object" }, strict: true },
        },
        {
          type: "function",
          function: { name: "stay", parameters: { type: "object" } },
          strict: true,
        },
      ],
    },
    HARNESS,
    HEAD,
  );

  const { request, dropped, mapped } = translate(chat, "openai-responses");

  expect(dropped.map((entry) => entry.path)).toEqual([
    "params.extras.tool_choice.function.x_extra",
    "system[0].extras.content[0].prompt_cache_breakpoint",
    "tools[1].extras.strict",
  ]);
  expect(mapped.map((entry) => entry.path)).toEqual(["tools[1].strict"]);
  expect(
    request.tools?.map((tool) => (tool.type === "function" ? tool.extras : undefined)),
  ).toEqual([{ strict: true }, { strict: false }]);
});

test("a request the drops leave without a message refuses toward the shapes that require one, and an unknown null key is listed", () => {
  const files = DIALECTS["openai-responses"].parse(
    {
      model: "m",
      max_output_tokens: 8,
      x_null: null,
      input: [{ role: "user", content: [{ type: "input_file", file_id: "file_1" }] }],
    },
    HARNESS,
    HEAD,
  );

  expect(() => translate(files, "openai-chat")).toThrow(
    "the openai-chat shape requires a message, and the drops left none",
  );
  expect(() => translate(files, "anthropic")).toThrow(
    "the anthropic shape requires a message, and the drops left none",
  );
  const stripped = DIALECTS["openai-responses"].parse(
    { model: "m", max_output_tokens: 8, x_null: null, input: [{ role: "user", content: "hi" }] },
    HARNESS,
    HEAD,
  );
  expect(translate(stripped, "openai-chat").dropped.map((entry) => entry.path)).toEqual([
    "params.extras.x_null",
  ]);
});

test("a retained arguments text is read only while it still encodes the object: an edited call lists nothing", () => {
  const parsed = DIALECTS["openai-responses"].parse(
    {
      model: "m",
      input: [
        { type: "function_call", call_id: "c", name: "n", arguments: '{"id":9007199254740993}' },
        { type: "function_call_output", call_id: "c", output: "ok" },
      ],
    },
    HARNESS,
    HEAD,
  );
  const stale: ToolCallPart = {
    type: "tool_call",
    id: "c",
    name: "n",
    arguments: { id: 1 },
    extras: { arguments: '{"id":9007199254740993}' },
  };
  const [, answer] = parsed.messages as Message[];
  const edited: Request = {
    ...parsed,
    messages: [{ role: "assistant", parts: [stale] }, answer as Message],
  };

  expect(translate(parsed, "openai-chat").dropped.map((entry) => entry.path)).toEqual([
    "messages[0].parts[0].extras.arguments",
  ]);
  expect(translate(edited, "openai-chat").dropped).toEqual([]);
});

test("anthropic: a mid-conversation instruction turn carries text alone, an image in it listed, and one left with nothing goes whole", () => {
  const responses = DIALECTS["openai-responses"].parse(
    {
      model: "m",
      max_output_tokens: 8,
      input: [
        { role: "user", content: "hi" },
        {
          role: "developer",
          content: [
            { type: "input_text", text: "Note." },
            { type: "input_image", image_url: "https://example.com/a.png" },
          ],
        },
        { type: "message", role: "assistant", content: [{ type: "output_text", text: "ok" }] },
        { role: "user", content: "again" },
        {
          role: "system",
          content: [{ type: "input_image", image_url: "https://example.com/b.png" }],
        },
      ],
    },
    HARNESS,
    HEAD,
  );

  const { request, dropped } = translate(responses, "anthropic");

  expect((DIALECTS.anthropic.render(request).messages as JsonObject[])[1]).toEqual({
    role: "system",
    content: "Note.",
  });
  expect(dropped.map((entry) => [entry.path, entry.why])).toEqual([
    [
      "messages[1].parts[1]",
      "an instruction turn's image part, which this translation carries as text alone",
    ],
    [
      "messages[4].parts[0]",
      "an instruction turn's image part, which this translation carries as text alone",
    ],
    ["messages[4]", "none of its parts would stand in the anthropic shape, so it goes whole"],
  ]);
});

test("a message with no parts goes and is listed toward every other shape, and a result with an empty content list stands as an empty result", () => {
  const anthropic = DIALECTS.anthropic.parse(
    {
      model: "m",
      max_tokens: 1,
      messages: [
        { role: "user", content: [] },
        { role: "assistant", content: [{ type: "tool_use", id: "c", name: "n", input: {} }] },
        { role: "user", content: [{ type: "tool_result", tool_use_id: "c", content: [] }] },
      ],
    },
    HARNESS,
    HEAD,
  );

  const { request, dropped } = translate(anthropic, "openai-chat");
  const body = DIALECTS["openai-chat"].render(request);

  expect(dropped).toEqual([
    {
      path: "messages[0]",
      why: "a message with no parts, which the openai-chat shape cannot spell",
    },
  ]);
  expect((body.messages as JsonObject[])[1]).toEqual({
    role: "tool",
    tool_call_id: "c",
    content: "",
  });
  expect(translate(anthropic, "openai-responses").dropped.map((entry) => entry.path)).toEqual([
    "messages[0]",
  ]);
});

test("a retained role that no longer speaks for the message's neutral role is not read: an edited assistant turn is no instruction", () => {
  const parsed = DIALECTS["openai-responses"].parse(
    {
      model: "m",
      max_output_tokens: 8,
      input: [
        { role: "developer", content: "House rules." },
        { role: "user", content: "hi" },
      ],
    },
    HARNESS,
    HEAD,
  );
  const [first, second] = parsed.messages as Message[];
  const edited: Request = {
    ...parsed,
    messages: [{ ...(first as Message), role: "assistant" }, second as Message],
  };

  const body = DIALECTS.anthropic.render(translate(edited, "anthropic").request);

  expect(body.system).toBeUndefined();
  expect((body.messages as JsonObject[]).map((message) => message.role)).toEqual([
    "assistant",
    "user",
  ]);
});

test("a leading instruction turn with an injected origin keeps it on the system block it becomes, so the origins of the translated request still read", () => {
  const parsed = DIALECTS["openai-responses"].parse(
    {
      model: "m",
      max_output_tokens: 8,
      input: [
        { role: "developer", content: "House rules." },
        { role: "user", content: "hi" },
      ],
    },
    HARNESS,
    HEAD,
  );
  const [first, second] = parsed.messages as Message[];
  const origin = { from: "injected", kind: "base" } as const;
  const given: Request = {
    ...parsed,
    messages: [
      { ...(first as Message), origin },
      { ...(second as Message), origin: { from: "turn" } },
    ],
  };

  const { request } = translate(given, "anthropic");

  expect(request.system).toEqual([{ text: "House rules.", origin }]);
  expect(() => originsOf(request)).not.toThrow();
});

test("a leading instruction turn with no parts, or with none that stands, goes whole and is listed like any message", () => {
  const body = (content: JsonValue) =>
    DIALECTS["openai-responses"].parse(
      {
        model: "m",
        max_output_tokens: 16,
        input: [
          { role: "developer", content },
          { role: "user", content: "hi" },
        ],
      },
      HARNESS,
      HEAD,
    );

  expect(translate(body([]), "anthropic").dropped).toEqual([
    { path: "messages[0]", why: "a message with no parts, which the anthropic shape cannot spell" },
  ]);
  expect(
    translate(
      body([{ type: "input_image", image_url: "https://example.com/a.png" }]),
      "anthropic",
    ).dropped.map((entry) => entry.path),
  ).toEqual(["messages[0].parts[0]", "messages[0]"]);
  expect(translate(body([]), "anthropic").request.system).toBeUndefined();
});

test("a result answers a call sent before it: a continuation's result without its call goes, listed, and an opaque item sharing a call's id does not take the call's result with it", () => {
  const continued = DIALECTS["openai-responses"].parse(
    {
      model: "m",
      max_output_tokens: 16,
      previous_response_id: "resp_1",
      input: [
        { type: "function_call_output", call_id: "c", output: "Milk" },
        { role: "user", content: "thanks" },
      ],
    },
    HARNESS,
    HEAD,
  );
  const referenced = DIALECTS["openai-responses"].parse(
    {
      model: "m",
      input: [
        { role: "user", content: "hi" },
        { type: "function_call", call_id: "c", name: "n", arguments: "{}" },
        { type: "item_reference", id: "c" },
        { type: "function_call_output", call_id: "c", output: "Milk" },
      ],
    },
    HARNESS,
    HEAD,
  );

  const anthropic = translate(continued, "anthropic");
  const chat = translate(referenced, "openai-chat");

  expect(anthropic.dropped.map((entry) => entry.path)).toEqual([
    "params.extras.previous_response_id",
    "messages[0].parts[0]",
    "messages[0]",
  ]);
  expect(anthropic.dropped[1]?.why).toBe(
    "the result of a call that is not among the calls sent, which this translation places nowhere",
  );
  expect(
    (DIALECTS.anthropic.render(anthropic.request).messages as JsonObject[]).map(
      (message) => message.role,
    ),
  ).toEqual(["user"]);
  expect(chat.dropped.map((entry) => entry.path)).toEqual(["messages[2].parts[0]", "messages[2]"]);
  expect((DIALECTS["openai-chat"].render(chat.request).messages as JsonObject[]).at(-1)).toEqual({
    role: "tool",
    tool_call_id: "c",
    content: "Milk",
  });
});

test("a reasoning setting naming both units keeps the target's and lists the other by its path", () => {
  const parsed = DIALECTS["openai-responses"].parse(
    { model: "m", max_output_tokens: 64, input: "hi", reasoning: { effort: "high" } },
    HARNESS,
    HEAD,
  );
  const both: Request = {
    ...parsed,
    params: { ...parsed.params, reasoning: { effort: "high", budget_tokens: 2048 } },
  };

  const anthropic = translate(both, "anthropic");
  const chat = translate(both, "openai-chat");

  expect([anthropic.request.params.reasoning, anthropic.dropped]).toEqual([
    { budget_tokens: 2048 },
    [
      {
        path: "params.reasoning.effort",
        why: "an effort level, where the anthropic shape takes a token budget",
      },
    ],
  ]);
  expect([chat.request.params.reasoning, chat.dropped]).toEqual([
    { effort: "high" },
    [
      {
        path: "params.reasoning.budget_tokens",
        why: "a token budget, where the openai-chat shape takes an effort level",
      },
    ],
  ]);
});

test("parallel_tool_calls maps between the OpenAI pair, where both take it, its null the absence, and is listed toward Anthropic", () => {
  const chat = DIALECTS["openai-chat"].parse(
    {
      model: "m",
      max_completion_tokens: 8,
      parallel_tool_calls: false,
      tools: [{ type: "function", function: { name: "f", parameters: { type: "object" } } }],
      messages: [{ role: "user", content: "hi" }],
    },
    HARNESS,
    HEAD,
  );

  const nulled = DIALECTS["openai-responses"].parse(
    { model: "m", input: "hi", parallel_tool_calls: null },
    HARNESS,
    HEAD,
  );

  expect(translate(chat, "openai-responses").request.params.extras).toEqual({
    parallel_tool_calls: false,
  });
  expect(translate(chat, "anthropic").dropped.map((entry) => entry.path)).toEqual([
    "params.extras.parallel_tool_calls",
  ]);
  expect([
    translate(nulled, "openai-chat").request.params.extras,
    translate(nulled, "openai-chat").dropped,
  ]).toEqual([undefined, []]);
});

test("a call outside an assistant turn, or a result outside a user turn, goes toward Anthropic and chat, which take each in that turn alone, and the result of such a call goes with it", () => {
  const parsed = DIALECTS["openai-responses"].parse(
    { model: "m", max_output_tokens: 16, input: [{ role: "user", content: "hi" }] },
    HARNESS,
    HEAD,
  );
  const call: ToolCallPart = { type: "tool_call", id: "c", name: "n", arguments: {} };
  const result: Part = { type: "tool_result", call_id: "c", parts: [{ type: "text", text: "A" }] };
  const misplaced: Request = {
    ...parsed,
    messages: [
      { role: "user", parts: [{ type: "text", text: "hi" }, call] },
      { role: "assistant", parts: [result] },
      { role: "user", parts: [result] },
    ],
  };

  const chat = translate(misplaced, "openai-chat");
  const anthropic = translate(misplaced, "anthropic");

  expect(chat.dropped.map((entry) => [entry.path, entry.why])).toEqual([
    [
      "messages[0].parts[1]",
      "a call outside an assistant turn, which the openai-chat shape takes in an assistant turn alone",
    ],
    [
      "messages[1].parts[0]",
      "a result outside a user turn, which the openai-chat shape takes in a user turn alone",
    ],
    ["messages[1]", "none of its parts would stand in the openai-chat shape, so it goes whole"],
    [
      "messages[2].parts[0]",
      "the result of a call that is not among the calls sent, which this translation places nowhere",
    ],
    ["messages[2]", "none of its parts would stand in the openai-chat shape, so it goes whole"],
  ]);
  expect(() => DIALECTS["openai-chat"].render(chat.request)).not.toThrow();
  expect(anthropic.dropped.map((entry) => entry.path)).toEqual([
    "messages[0].parts[1]",
    "messages[1].parts[0]",
    "messages[1]",
    "messages[2].parts[0]",
    "messages[2]",
  ]);
  expect(translate(misplaced, "openai-responses").dropped).toEqual([]);
});

test("anthropic and chat: a call whose first result comes later than the next message has it moved to right after its turn, listed as mapped", () => {
  const parsed = DIALECTS["openai-responses"].parse(
    {
      model: "m",
      max_output_tokens: 16,
      input: [
        { role: "user", content: "hi" },
        { type: "function_call", call_id: "c", name: "n", arguments: "{}" },
        { role: "user", content: "meanwhile" },
        { type: "message", role: "assistant", content: [{ type: "output_text", text: "ok" }] },
        { type: "function_call_output", call_id: "c", output: "A" },
        { role: "user", content: "done" },
      ],
    },
    HARNESS,
    HEAD,
  );

  const { request, dropped, mapped } = translate(parsed, "anthropic");
  const body = DIALECTS.anthropic.render(request);

  expect(dropped).toEqual([]);
  expect(mapped).toEqual([
    {
      path: "messages[4].parts[0]",
      why: "a result moved to the message right after its call's turn, which the anthropic shape requires there",
    },
  ]);
  expect((body.messages as JsonObject[])[2]).toEqual({
    role: "user",
    content: [
      { type: "tool_result", tool_use_id: "c", content: "A" },
      { type: "text", text: "meanwhile" },
    ],
  });
  expect((body.messages as JsonObject[]).map((message) => message.role)).toEqual([
    "user",
    "assistant",
    "user",
    "assistant",
    "user",
  ]);
  expect(translate(parsed, "openai-chat").mapped.map((entry) => entry.path)).toEqual([
    "messages[4].parts[0]",
  ]);
});
test("a request that crossed a JSON boundary (the recorder's log) reads as edited, and read off its body again it lists the numbers its retained text spells otherwise", () => {
  const wire = {
    model: "m",
    input: [
      {
        type: "function_call",
        call_id: "c",
        name: "n",
        arguments: '{"x":-0,"n":9007199254740993}',
      },
      { type: "function_call_output", call_id: "c", output: "ok" },
    ],
  };
  const parsed = DIALECTS["openai-responses"].parse(wire, HARNESS, HEAD);
  const crossed: Request = JSON.parse(JSON.stringify(parsed));

  expect(translate(crossed, "openai-chat").dropped).toEqual([]);
  expect(translate(reparsed(crossed, JSON.stringify(wire)), "openai-chat").dropped).toEqual(
    translate(parsed, "openai-chat").dropped,
  );
  expect(translate(parsed, "openai-chat").dropped.map((entry) => entry.path)).toEqual([
    "messages[0].parts[0].extras.arguments",
  ]);
});
test("anthropic and chat pair each call of an assistant turn with one result right after it: an unanswered call goes, a second result goes, results come first, adjacent assistant messages are one turn, and paths stay the caller's", () => {
  const parsed = DIALECTS["openai-responses"].parse(
    { model: "m", max_output_tokens: 16, input: [{ role: "user", content: "hi" }] },
    HARNESS,
    HEAD,
  );
  const call = (id: string): ToolCallPart => ({ type: "tool_call", id, name: "n", arguments: {} });
  const result = (call_id: string, text: string): Part => ({
    type: "tool_result",
    call_id,
    parts: [{ type: "text", text }],
  });
  const opaque: Part = { type: "opaque", body: { type: "item_reference", id: "ref" } };
  const given: Request = {
    ...parsed,
    messages: [
      { role: "user", parts: [{ type: "text", text: "hi" }] },
      { role: "assistant", parts: [opaque, call("a"), call("b")] },
      { role: "assistant", parts: [{ type: "text", text: "Checking." }] },
      {
        role: "user",
        parts: [{ type: "text", text: "See below" }, result("a", "A"), result("a", "A again")],
      },
      { role: "assistant", parts: [{ type: "text", text: "ok" }] },
      { role: "user", parts: [result("a", "A later"), { type: "text", text: "more" }] },
      { role: "assistant", parts: [opaque, call("c")] },
    ],
  };

  const { request, dropped } = translate(given, "anthropic");
  const body = DIALECTS.anthropic.render(request);

  expect(dropped.map((entry) => entry.path)).toEqual([
    "messages[1].parts[0]",
    "messages[6].parts[0]",
    "messages[1].parts[2]",
    "messages[6].parts[1]",
    "messages[3].parts[2]",
    "messages[5].parts[0]",
    "messages[6]",
  ]);
  expect(dropped.map((entry) => entry.why).slice(2, 6)).toEqual([
    "a call without its result in the message right after its turn, which the anthropic shape requires there",
    "a call without its result in the message right after its turn, which the anthropic shape requires there",
    "a result answering no call before it, or a second one for a call, which this translation places nowhere",
    "a result answering no call before it, or a second one for a call, which this translation places nowhere",
  ]);
  expect((body.messages as JsonObject[])[2]).toEqual({
    role: "user",
    content: [
      { type: "tool_result", tool_use_id: "a", content: "A" },
      { type: "text", text: "See below" },
    ],
  });
  expect((body.messages as JsonObject[]).map((message) => message.role)).toEqual([
    "user",
    "assistant",
    "user",
    "assistant",
    "user",
  ]);
  expect(translate(given, "openai-chat").dropped.map((entry) => entry.path)).toEqual(
    dropped.map((entry) => entry.path),
  );
});

test("anthropic: consecutive user messages are one turn, so a result in the second answers the call before them, and the system turn before the call stands", () => {
  const parsed = DIALECTS["openai-responses"].parse(
    {
      model: "m",
      max_output_tokens: 64,
      input: [
        { role: "user", content: "hi" },
        { role: "developer", content: "rules" },
        { type: "function_call", call_id: "c", name: "n", arguments: "{}" },
        { role: "user", content: "meanwhile" },
        { type: "function_call_output", call_id: "c", output: "A" },
      ],
    },
    HARNESS,
    HEAD,
  );

  const { request, dropped, mapped } = translate(parsed, "anthropic");

  expect(request.messages?.map((message) => message.role)).toEqual([
    "user",
    "user",
    "assistant",
    "user",
  ]);
  expect([dropped, mapped]).toEqual([[], []]);
  expect(request.messages?.[3]?.parts.map((part) => part.type)).toEqual(["tool_result", "text"]);
});

test("a call of a tool whose definition the target cannot carry goes with the definition, and its result with it", () => {
  const anthropic = DIALECTS.anthropic.parse(
    {
      model: "m",
      max_tokens: 16,
      tools: [{ type: "bash_20250124", name: "bash" }],
      messages: [
        { role: "user", content: "ls" },
        {
          role: "assistant",
          content: [{ type: "tool_use", id: "c", name: "bash", input: { command: "ls" } }],
        },
        { role: "user", content: [{ type: "tool_result", tool_use_id: "c", content: "a b" }] },
      ],
    },
    HARNESS,
    HEAD,
  );

  const { request, dropped } = translate(anthropic, "openai-chat");

  expect(dropped.map((entry) => [entry.path, entry.why])).toEqual([
    [
      "tools[0]",
      "a record of the anthropic shape the neutral form has no kind for, which the openai-chat shape cannot carry",
    ],
    [
      "messages[1].parts[0]",
      'a call of the tool "bash", whose definition the openai-chat shape cannot carry',
    ],
    ["messages[1]", "none of its parts would stand in the openai-chat shape, so it goes whole"],
    [
      "messages[2].parts[0]",
      "the result of a call that is not among the calls sent, which this translation places nowhere",
    ],
    ["messages[2]", "none of its parts would stand in the openai-chat shape, so it goes whole"],
  ]);
  expect(request.tools).toBeUndefined();
  expect(request.messages).toHaveLength(1);
});

test("strict takes a boolean (null the absence, which chat's default then spells false toward Responses) and detail one of the four levels, original among them; any other value is listed by what the shape takes", () => {
  const chat = DIALECTS["openai-chat"].parse(
    {
      model: "m",
      tools: [
        {
          type: "function",
          function: { name: "a", parameters: { type: "object" }, strict: "true" },
        },
        { type: "function", function: { name: "b", parameters: { type: "object" }, strict: null } },
      ],
      messages: [
        {
          role: "user",
          content: [
            {
              type: "image_url",
              image_url: { url: "https://example.com/a.png", detail: { foo: "bar" } },
            },
            {
              type: "image_url",
              image_url: { url: "https://example.com/b.png", detail: "original" },
            },
          ],
        },
      ],
    },
    HARNESS,
    HEAD,
  );

  const { request, dropped, mapped } = translate(chat, "openai-responses");
  const back = translate(request, "openai-chat");

  expect(dropped.map((entry) => [entry.path, entry.why])).toEqual([
    [
      "tools[0].extras.function.strict",
      "a value for which the openai-responses shape takes a boolean, and this is none of it",
    ],
    [
      "messages[0].parts[0].extras.image_url.detail",
      "a value for which the openai-responses shape takes one of low, high, auto, original, and this is none of it",
    ],
  ]);
  expect(mapped.map((entry) => entry.path)).toEqual(["tools[0].strict", "tools[1].strict"]);
  expect(request.tools?.map((tool) => (tool.type === "function" ? tool.extras : null))).toEqual([
    { strict: false },
    { strict: false },
  ]);
  const extrasOf = (part: Part | undefined) => (part?.type === "image" ? part.extras : null);

  expect(request.messages?.[0]?.parts.map(extrasOf)).toEqual([undefined, { detail: "original" }]);
  expect([back.dropped, extrasOf(back.request.messages?.[0]?.parts[1])]).toEqual([
    [],
    { image_url: { detail: "original" } },
  ]);
});

test("chat: a result in an instruction turn goes, since the chat shape takes a result in a plain user turn alone, and its call, unanswered, with it", () => {
  const parsed = DIALECTS["openai-responses"].parse(
    { model: "m", input: [{ role: "user", content: "hi" }] },
    HARNESS,
    HEAD,
  );
  const given: Request = {
    ...parsed,
    messages: [
      { role: "assistant", parts: [{ type: "tool_call", id: "c", name: "n", arguments: {} }] },
      {
        role: "user",
        parts: [
          { type: "tool_result", call_id: "c", parts: [{ type: "text", text: "A" }] },
          { type: "text", text: "operating rules" },
        ],
        extras: { role: "developer" },
      },
    ],
  };

  const { dropped } = translate(given, "openai-chat");

  expect(dropped.map((entry) => [entry.path, entry.why])).toEqual([
    [
      "messages[1].parts[0]",
      "a result outside a user turn, which the openai-chat shape takes in a user turn alone",
    ],
    [
      "messages[0].parts[0]",
      "a call without its result in the message right after its turn, which the openai-chat shape requires there",
    ],
    ["messages[0]", "none of its parts would stand in the openai-chat shape, so it goes whole"],
  ]);
});

test("a call of a tool declared inside a namespace or a toolset goes with the declaration, by its qualifier, even where a function tool shares the member's or the namespace's name", () => {
  const responses = DIALECTS["openai-responses"].parse(
    {
      model: "m",
      tools: [
        {
          type: "namespace",
          name: "crm",
          tools: [{ type: "function", name: "lookup", parameters: { type: "object" } }],
        },
        { type: "function", name: "lookup", parameters: { type: "object" } },
        { type: "function", name: "crm", parameters: { type: "object" } },
      ],
      input: [
        { role: "user", content: "hi" },
        { type: "function_call", call_id: "c", namespace: "crm", name: "lookup", arguments: "{}" },
        { type: "function_call_output", call_id: "c", output: "A" },
        { type: "function_call", call_id: "d", name: "lookup", arguments: "{}" },
        { type: "function_call_output", call_id: "d", output: "B" },
      ],
    },
    HARNESS,
    HEAD,
  );
  const anthropic = DIALECTS.anthropic.parse(
    {
      model: "m",
      max_tokens: 16,
      tools: [{ type: "browser_toolset_20260801" }],
      messages: [
        { role: "user", content: "go" },
        {
          role: "assistant",
          content: [
            { type: "tool_use", id: "c", toolset_name: "browser", name: "read_page", input: {} },
          ],
        },
        { role: "user", content: [{ type: "tool_result", tool_use_id: "c", content: "page" }] },
      ],
    },
    HARNESS,
    HEAD,
  );

  const chat = translate(responses, "openai-chat");

  expect(chat.dropped.map((entry) => entry.path)).toEqual([
    "tools[0]",
    "messages[1].parts[0]",
    "messages[1]",
    "messages[2].parts[0]",
    "messages[2]",
  ]);
  expect(chat.dropped[1]?.why).toBe(
    'a call of the tool "crm", whose definition the openai-chat shape cannot carry',
  );
  expect(chat.request.messages).toHaveLength(3);
  expect(chat.request.tools?.map((tool) => (tool.type === "function" ? tool.name : ""))).toEqual([
    "lookup",
    "crm",
  ]);
  expect(
    translate(anthropic, "openai-responses").dropped.map((entry) => [entry.path, entry.why]),
  ).toEqual([
    [
      "tools[0]",
      "a record of the anthropic shape the neutral form has no kind for, which the openai-responses shape cannot carry",
    ],
    [
      "messages[1].parts[0]",
      'a call of the tool "browser", whose definition the openai-responses shape cannot carry',
    ],
    [
      "messages[1]",
      "none of its parts would stand in the openai-responses shape, so it goes whole",
    ],
    [
      "messages[2].parts[0]",
      "the result of a call that is not among the calls sent, which this translation places nowhere",
    ],
    [
      "messages[2]",
      "none of its parts would stand in the openai-responses shape, so it goes whole",
    ],
  ]);
});

test("anthropic: a second call under an id already made in its turn goes, so one result answers one call", () => {
  const chat = DIALECTS["openai-chat"].parse(
    {
      model: "m",
      max_tokens: 128,
      messages: [
        { role: "user", content: "hi" },
        {
          role: "assistant",
          tool_calls: [
            { id: "c", type: "function", function: { name: "a", arguments: "{}" } },
            { id: "c", type: "function", function: { name: "b", arguments: "{}" } },
          ],
        },
        { role: "tool", tool_call_id: "c", content: "A" },
      ],
    },
    HARNESS,
    HEAD,
  );

  const { request, dropped } = translate(chat, "anthropic");
  const body = DIALECTS.anthropic.render(request);

  expect(dropped).toEqual([
    {
      path: "messages[1].parts[1]",
      why: "a call repeating the id of one before it in its turn, which the anthropic shape pairs with one result",
    },
  ]);
  expect(JSON.stringify(body).match(/tool_use"/g)).toHaveLength(1);
});

test("a content list kept on a chat system block that no longer spells its edited text is stale, so its keys are not listed", () => {
  const chat = DIALECTS["openai-chat"].parse(
    {
      model: "m",
      messages: [
        {
          role: "system",
          content: [{ type: "text", text: "old", prompt_cache_breakpoint: { mode: "explicit" } }],
        },
        { role: "user", content: "hi" },
      ],
    },
    HARNESS,
    HEAD,
  );
  const [block] = chat.system ?? [];
  const edited: Request = { ...chat, system: [{ ...(block as SystemBlock), text: "new" }] };

  expect(translate(chat, "openai-responses").dropped.map((entry) => entry.path)).toEqual([
    "system[0].extras.content[0].prompt_cache_breakpoint",
  ]);
  expect(translate(edited, "openai-responses").dropped).toEqual([]);
  expect(
    DIALECTS["openai-responses"].render(translate(edited, "openai-responses").request).instructions,
  ).toBe("new");
});

test("a call that goes is no longer sent, whatever earlier call shared its id, so the later result goes with it", () => {
  const responses = DIALECTS["openai-responses"].parse(
    {
      model: "m",
      tools: [
        {
          type: "namespace",
          name: "crm",
          tools: [{ type: "function", name: "lookup", parameters: { type: "object" } }],
        },
        { type: "function", name: "lookup", parameters: { type: "object" } },
      ],
      input: [
        { role: "user", content: "hi" },
        { type: "function_call", call_id: "c", name: "lookup", arguments: "{}" },
        { type: "function_call_output", call_id: "c", output: "A" },
        { type: "function_call", call_id: "c", namespace: "crm", name: "lookup", arguments: "{}" },
        { type: "function_call_output", call_id: "c", output: "B" },
      ],
    },
    HARNESS,
    HEAD,
  );

  const { request, dropped } = translate(responses, "openai-chat");

  expect(dropped.map((entry) => entry.path)).toEqual([
    "tools[0]",
    "messages[3].parts[0]",
    "messages[3]",
    "messages[4].parts[0]",
    "messages[4]",
  ]);
  expect(request.messages).toHaveLength(3);
});

test("a system block of another dialect keeps the chat spellings' names as foreign keys: an Anthropic block's content or role extra is listed, where chat's stale content goes in silence", () => {
  const anthropic = DIALECTS.anthropic.parse(
    {
      model: "m",
      max_tokens: 32,
      system: [{ type: "text", text: "hi", content: { x: 1 }, role: "developer" }],
      messages: [{ role: "user", content: "go" }],
    },
    HARNESS,
    HEAD,
  );

  expect(translate(anthropic, "openai-chat").dropped.map((entry) => entry.path)).toEqual([
    "system[0].extras.content",
    "system[0].extras.role",
  ]);
});

test("a chat custom tool's call goes with its declaration, by the name the declaration keeps under custom", () => {
  const chat = DIALECTS["openai-chat"].parse(
    {
      model: "m",
      tools: [{ type: "custom", custom: { name: "lookup" } }],
      messages: [
        { role: "user", content: "hi" },
        {
          role: "assistant",
          tool_calls: [
            { id: "c", type: "function", function: { name: "lookup", arguments: "{}" } },
          ],
        },
        { role: "tool", tool_call_id: "c", content: "found" },
        { role: "user", content: "thanks" },
      ],
    },
    HARNESS,
    HEAD,
  );

  const { request, dropped } = translate(chat, "openai-responses");

  expect(dropped.map((entry) => entry.path)).toEqual([
    "tools[0]",
    "messages[1].parts[0]",
    "messages[1]",
    "messages[2].parts[0]",
    "messages[2]",
  ]);
  expect(request.messages?.map((message) => message.role)).toEqual(["user", "user"]);
});

test("a tool name respelled for chat (64 characters) is respelled in a named tool choice too, listed as mapped at the tool", () => {
  const name = "x".repeat(65);
  const anthropic = DIALECTS.anthropic.parse(
    {
      model: "m",
      max_tokens: 8,
      tool_choice: { type: "tool", name },
      tools: [{ name, input_schema: { type: "object" } }],
      messages: [{ role: "user", content: "hi" }],
    },
    HARNESS,
    HEAD,
  );

  const { request, dropped, mapped } = translate(anthropic, "openai-chat");
  const body = DIALECTS["openai-chat"].render(request);

  expect(dropped).toEqual([]);
  expect(mapped.map((entry) => entry.path)).toEqual(["tools[0]"]);
  expect((body.tools as JsonObject[])[0]?.function).toMatchObject({ name: "x".repeat(64) });
  expect(body.tool_choice).toEqual({ type: "function", function: { name: "x".repeat(64) } });
});

test("a call id respelled for Responses (64 characters) is cut at a character boundary, the call and its result together, listed once at the call that stands", () => {
  const id = `${"a".repeat(63)}\u{1F3B5}zz`;
  const chat = DIALECTS["openai-chat"].parse(
    {
      model: "m",
      messages: [
        { role: "user", content: "hi" },
        {
          role: "assistant",
          tool_calls: [{ id, type: "function", function: { name: "n", arguments: "{}" } }],
        },
        { role: "tool", tool_call_id: id, content: "A" },
        { role: "user", content: "more" },
      ],
    },
    HARNESS,
    HEAD,
  );
  const unanswered = DIALECTS["openai-chat"].parse(
    {
      model: "m",
      messages: [
        { role: "user", content: "hi" },
        {
          role: "assistant",
          tool_calls: [{ id, type: "function", function: { name: "n", arguments: "{}" } }],
        },
        { role: "user", content: "more" },
      ],
    },
    HARNESS,
    HEAD,
  );

  const { request, mapped } = translate(chat, "openai-responses");
  const body = DIALECTS["openai-responses"].render(request);
  const cut = `${"a".repeat(63)}\u{1F3B5}`;

  expect(mapped.map((entry) => entry.path)).toEqual(["messages[1].parts[0]"]);
  expect((body.input as JsonObject[]).slice(1, 3).map((item) => item.call_id)).toEqual([cut, cut]);
  expect(translate(unanswered, "openai-responses").mapped).toEqual([]);
});

test("a deeply nested arguments object, numerically unchanged, renders and lists nothing", () => {
  const text = `{"v":${"[".repeat(4000)}1${"]".repeat(4000)}}`;
  const parsed = DIALECTS["openai-responses"].parse(
    {
      model: "m",
      input: [
        { type: "function_call", call_id: "c", name: "n", arguments: text },
        { type: "function_call_output", call_id: "c", output: "ok" },
      ],
    },
    HARNESS,
    HEAD,
  );

  const { dropped } = translate(parsed, "openai-chat");

  expect(dropped).toEqual([]);
  expect(() =>
    DIALECTS["openai-chat"].render(translate(parsed, "openai-chat").request),
  ).not.toThrow();
});

test("a user message the pairing inserts carries the moved result's origin, two merged call-only messages emptied by the pairing are each listed, and the system turn their going leaves before a user turn goes too", () => {
  const parsed = DIALECTS["openai-responses"].parse(
    {
      model: "m",
      max_output_tokens: 16,
      input: [
        { role: "user", content: "hi" },
        { type: "function_call", call_id: "c", name: "n", arguments: "{}" },
        { role: "developer", content: "note" },
        { type: "function_call_output", call_id: "c", output: "A" },
        { type: "function_call", call_id: "d", name: "n", arguments: "{}" },
        { type: "function_call", call_id: "e", name: "n", arguments: "{}" },
        { role: "user", content: "end" },
      ],
    },
    HARNESS,
    HEAD,
  );
  const originated: Request = {
    ...parsed,
    messages: (parsed.messages ?? []).map((message, step) => ({
      ...message,
      origin: { from: "step", step },
    })),
  };

  const { request, dropped } = translate(originated, "anthropic");

  expect(() => originsOf(request)).not.toThrow();
  expect(request.messages?.[2]).toMatchObject({
    role: "user",
    origin: { from: "action", step: 3, action: "c" },
  });
  expect(dropped.map((entry) => entry.path)).toEqual([
    "messages[4].parts[0]",
    "messages[5].parts[0]",
    "messages[4]",
    "messages[5]",
    "messages[2]",
  ]);
});

test("call ids are respelled over the calls that stand: an unanswered call whose id would collide goes first, and the surviving pair respells without a refusal", () => {
  const parsed = DIALECTS["openai-responses"].parse(
    {
      model: "m",
      max_output_tokens: 16,
      input: [
        { role: "user", content: "hi" },
        { type: "function_call", call_id: "a:b", name: "n", arguments: "{}" },
        { type: "function_call", call_id: "a.b", name: "n", arguments: "{}" },
        { type: "function_call_output", call_id: "a.b", output: "B" },
        { role: "user", content: "more" },
      ],
    },
    HARNESS,
    HEAD,
  );

  const { request, dropped, mapped } = translate(parsed, "anthropic");
  const body = DIALECTS.anthropic.render(request);

  expect(dropped.map((entry) => entry.path)).toEqual(["messages[1].parts[0]"]);
  expect(mapped.map((entry) => entry.path)).toEqual(["messages[2].parts[0]"]);
  expect(JSON.stringify(body)).toContain('"id":"a_b"');
  expect(JSON.stringify(body)).toContain('"tool_use_id":"a_b"');
});

test("tool names are respelled by the target's grammar over the declared tools and every call's name: chat's letters and 64, Anthropic's 128; two names the respelling no longer tells apart refuse", () => {
  const dotted = DIALECTS["openai-responses"].parse(
    {
      model: "m",
      max_output_tokens: 16,
      tools: [{ type: "function", name: "lookup.user", parameters: { type: "object" } }],
      tool_choice: { type: "function", name: "lookup.user" },
      input: [
        { role: "user", content: "hi" },
        { type: "function_call", call_id: "c", name: "lookup.user", arguments: "{}" },
        { type: "function_call_output", call_id: "c", output: "A" },
        { role: "user", content: "more" },
      ],
    },
    HARNESS,
    HEAD,
  );
  const long = "x".repeat(129);
  const lengthy = DIALECTS["openai-responses"].parse(
    {
      model: "m",
      max_output_tokens: 16,
      tools: [{ type: "function", name: long, parameters: { type: "object" } }],
      input: "hi",
    },
    HARNESS,
    HEAD,
  );
  const prefix = "x".repeat(64);
  const colliding = DIALECTS.anthropic.parse(
    {
      model: "m",
      max_tokens: 16,
      tools: [{ name: `${prefix}y`, input_schema: { type: "object" } }],
      messages: [
        { role: "user", content: "hi" },
        {
          role: "assistant",
          content: [
            { type: "tool_use", id: "a", name: `${prefix}y`, input: {} },
            { type: "tool_use", id: "b", name: prefix, input: {} },
          ],
        },
        {
          role: "user",
          content: [
            { type: "tool_result", tool_use_id: "a", content: "A" },
            { type: "tool_result", tool_use_id: "b", content: "B" },
          ],
        },
      ],
    },
    HARNESS,
    HEAD,
  );

  const chat = DIALECTS["openai-chat"].render(translate(dotted, "openai-chat").request);
  const anthropic = DIALECTS.anthropic.render(translate(lengthy, "anthropic").request);

  expect((chat.tools as JsonObject[])[0]?.function).toMatchObject({ name: "lookup_user" });
  expect(chat.tool_choice).toEqual({ type: "function", function: { name: "lookup_user" } });
  expect(JSON.stringify(chat)).not.toContain("lookup.user");
  expect((anthropic.tools as JsonObject[])[0]?.name).toBe("x".repeat(128));
  expect(() => translate(colliding, "openai-chat")).toThrow(
    `the openai-chat shape cannot tell the tool names "${prefix}y" and "${prefix}" apart, both "${prefix}" in its letters`,
  );
});

test.each([
  [
    "anthropic",
    'the anthropic shape cannot carry the call id "", which has no spelling in its letters',
  ],
  [
    "openai-responses",
    'the openai-responses shape cannot carry the call id "", which has no spelling in its letters',
  ],
] as const)(
  "an empty call id refuses toward %s, whose reference gives a call id a character at least",
  (to, refusal) => {
    const chat = DIALECTS["openai-chat"].parse(
      {
        model: "m",
        max_completion_tokens: 64,
        messages: [
          { role: "user", content: "hi" },
          {
            role: "assistant",
            tool_calls: [{ id: "", type: "function", function: { name: "n", arguments: "{}" } }],
          },
          { role: "tool", tool_call_id: "", content: "A" },
          { role: "user", content: "more" },
        ],
      },
      HARNESS,
      HEAD,
    );

    expect(() => translate(chat, to)).toThrow(refusal);
  },
);

test("a wide arguments object is walked and a deep retained arguments text is compared and scanned, neither overflowing, the deep one still listing the number its text spells otherwise", () => {
  const wide = DIALECTS.anthropic.parse(
    {
      model: "m",
      max_tokens: 16,
      messages: [
        { role: "user", content: "hi" },
        {
          role: "assistant",
          content: [
            { type: "tool_use", id: "c", name: "n", input: { values: Array(150_000).fill(1) } },
          ],
        },
        { role: "user", content: [{ type: "tool_result", tool_use_id: "c", content: "ok" }] },
      ],
    },
    HARNESS,
    HEAD,
  );
  const deep = DIALECTS["openai-responses"].parse(
    {
      model: "m",
      input: [
        {
          type: "function_call",
          call_id: "c",
          name: "n",
          arguments: `{"n":9007199254740993,"list":${"[".repeat(4000)}1${"]".repeat(4000)}}`,
        },
        { type: "function_call_output", call_id: "c", output: "ok" },
      ],
    },
    HARNESS,
    HEAD,
  );

  expect(translate(wide, "openai-chat").dropped).toEqual([]);
  expect(translate(deep, "openai-chat").dropped.map((entry) => entry.path)).toEqual([
    "messages[0].parts[0].extras.arguments",
  ]);
});

test("chat: results gathered into one answering message give it the origin the one rule makes of their calls", () => {
  const parsed = DIALECTS["openai-responses"].parse(
    {
      model: "m",
      input: [
        { role: "user", content: "hi" },
        { type: "function_call", call_id: "c", name: "n", arguments: "{}" },
        { type: "function_call", call_id: "d", name: "n", arguments: "{}" },
        { type: "function_call_output", call_id: "c", output: "C" },
        { type: "function_call_output", call_id: "d", output: "D" },
      ],
    },
    HARNESS,
    HEAD,
  );
  const origins: Message["origin"][] = [
    { from: "step", step: 1 },
    { from: "action", step: 2, action: "c" },
    { from: "action", step: 2, action: "d" },
    { from: "action", step: 2, action: "c" },
    { from: "action", step: 2, action: "d" },
  ];
  const originated: Request = {
    ...parsed,
    messages: (parsed.messages ?? []).map((message, at) => ({ ...message, origin: origins[at] })),
  };

  const { request } = translate(originated, "openai-chat");

  expect(request.messages?.map((message) => message.origin)).toEqual([
    { from: "step", step: 1 },
    { from: "step", step: 2 },
    { from: "step", step: 2 },
  ]);
});

test("responses: a tool name outside its letters or over 128 characters is respelled, by the reference's grammar", () => {
  const dotted = "lookup.user";
  const long = "x".repeat(129);
  const anthropic = DIALECTS.anthropic.parse(
    {
      model: "m",
      max_tokens: 8,
      tools: [
        { name: dotted, input_schema: { type: "object" } },
        { name: long, input_schema: { type: "object" } },
      ],
      messages: [{ role: "user", content: "hi" }],
    },
    HARNESS,
    HEAD,
  );

  const { request, mapped } = translate(anthropic, "openai-responses");
  const body = DIALECTS["openai-responses"].render(request);

  expect(mapped.map((entry) => entry.path)).toEqual(["tools[0]", "tools[1]"]);
  expect((body.tools as JsonObject[]).map((tool) => tool.name)).toEqual([
    "lookup_user",
    "x".repeat(128),
  ]);
});

test("tool names are respelled over the calls that stand: a dropped call's name raises no collision and no empty-name refusal", () => {
  const responses = DIALECTS["openai-responses"].parse(
    {
      model: "m",
      max_output_tokens: 16,
      tools: [{ type: "function", name: "a_b", parameters: { type: "object" } }],
      input: [
        { role: "user", content: "hi" },
        { type: "function_call", call_id: "c1", name: "a.b", arguments: "{}" },
        { type: "function_call", call_id: "c2", name: "a_b", arguments: "{}" },
        { type: "function_call", call_id: "c3", name: "", arguments: "{}" },
        { type: "function_call_output", call_id: "c2", output: "B" },
        { role: "user", content: "more" },
      ],
    },
    HARNESS,
    HEAD,
  );

  const { dropped, mapped } = translate(responses, "openai-chat");

  expect(dropped.map((entry) => entry.path)).toEqual([
    "messages[1].parts[0]",
    "messages[3].parts[0]",
  ]);
  expect(mapped).toEqual([]);
});

test("a call whose arguments are text and no JSON object goes toward Anthropic and chat, its result with it, so the stamped request renders", () => {
  const responses = DIALECTS["openai-responses"].parse(
    {
      model: "m",
      max_output_tokens: 16,
      store: false,
      input: [
        { role: "user", content: "hi" },
        { type: "function_call", call_id: "c", name: "n", arguments: "not json" },
        { type: "function_call_output", call_id: "c", output: "ok" },
        { role: "user", content: "more" },
      ],
    },
    HARNESS,
    HEAD,
  );

  for (const to of ["anthropic", "openai-chat"] as const) {
    const { request, dropped } = translate(responses, to);

    expect(dropped.map((entry) => entry.path)).toEqual([
      "params.extras.store",
      "messages[1].parts[0]",
      "messages[1]",
      "messages[2].parts[0]",
      "messages[2]",
    ]);
    expect(dropped[1]?.why).toBe(
      `a call whose arguments are text and no JSON object, which the ${to} shape takes as an object alone`,
    );
    expect(() => DIALECTS[to].render(request)).not.toThrow();
  }
});

test("an answering message emptied of its own parts (a dropped second result, or results moved to an earlier turn) goes like any emptied message, and the turn's results carry their own origin", () => {
  const steps = (parsed: Request): Request => ({
    ...parsed,
    messages: (parsed.messages ?? []).map((message, at) => ({
      ...message,
      origin: { from: "step", step: at + 1 },
    })),
  });
  const duplicated = steps(
    DIALECTS["openai-responses"].parse(
      {
        model: "m",
        input: [
          { role: "user", content: "hi" },
          { type: "function_call", call_id: "c0", name: "n", arguments: "{}" },
          { type: "function_call_output", call_id: "c0", output: "R0" },
          { type: "function_call", call_id: "c1", name: "n", arguments: "{}" },
          { type: "function_call_output", call_id: "c0", output: "R0 again" },
          { type: "function_call_output", call_id: "c1", output: "R1" },
        ],
      },
      HARNESS,
      HEAD,
    ),
  );
  const moved = steps(
    DIALECTS["openai-responses"].parse(
      {
        model: "m",
        input: [
          { role: "user", content: "hi" },
          { type: "function_call", call_id: "c0", name: "n", arguments: "{}" },
          { role: "user", content: "wait" },
          { type: "function_call", call_id: "c1", name: "n", arguments: "{}" },
          { type: "function_call_output", call_id: "c0", output: "R0" },
          { type: "function_call_output", call_id: "c1", output: "R1" },
        ],
      },
      HARNESS,
      HEAD,
    ),
  );

  const first = translate(duplicated, "openai-chat");
  const second = translate(moved, "openai-chat");

  expect(first.dropped.map((entry) => entry.path)).toEqual(["messages[4].parts[0]", "messages[4]"]);
  expect(first.request.messages?.at(-1)).toMatchObject({
    origin: { from: "action", step: 6, action: "c1" },
  });
  expect(second.mapped.map((entry) => entry.path)).toEqual(["messages[4].parts[0]"]);
  // A message of one call carries the call's action origin by the one rule, whatever step origin the hand gave it.
  expect(second.request.messages?.map((message) => message.origin)).toEqual([
    { from: "step", step: 1 },
    { from: "action", step: 2, action: "c0" },
    { from: "step", step: 3 },
    { from: "action", step: 4, action: "c1" },
    { from: "action", step: 6, action: "c1" },
  ]);
});

test("a call of a tool no declaration names, respelled for the target, is listed as mapped at the call", () => {
  const responses = DIALECTS["openai-responses"].parse(
    {
      model: "m",
      input: [
        { role: "user", content: "hi" },
        { type: "function_call", call_id: "c", name: "ns.lookup", arguments: "{}" },
        { type: "function_call_output", call_id: "c", output: "ok" },
        { role: "user", content: "more" },
      ],
    },
    HARNESS,
    HEAD,
  );

  const { request, mapped } = translate(responses, "openai-chat");
  const body = DIALECTS["openai-chat"].render(request);

  expect(mapped.map((entry) => entry.path)).toEqual(["messages[1].parts[0]"]);
  expect(JSON.stringify(body)).toContain('"name":"ns_lookup"');
});

test("a leading instruction turn with no parts is listed whole alone, its keys not beside it, as an emptied message is", () => {
  const responses = DIALECTS["openai-responses"].parse(
    {
      model: "m",
      max_output_tokens: 16,
      input: [
        { type: "message", id: "msg_1", role: "developer", content: [] },
        { role: "user", content: "hi" },
      ],
    },
    HARNESS,
    HEAD,
  );

  expect(translate(responses, "anthropic").dropped.map((entry) => entry.path)).toEqual([
    "messages[0]",
  ]);
});

test("an edited deep argument is honored: the retained text no longer encodes the object, so the object form is sent", () => {
  const text = `{"list":${"[".repeat(2000)}1${"]".repeat(2000)},"v":1e310}`;
  const parsed = DIALECTS["openai-responses"].parse(
    {
      model: "m",
      input: [
        { type: "function_call", call_id: "c", name: "n", arguments: text },
        { type: "function_call_output", call_id: "c", output: "ok" },
      ],
    },
    HARNESS,
    HEAD,
  );
  const [call, answer] = parsed.messages as Message[];
  const [part] = (call as Message).parts as ToolCallPart[];
  const given = part as ToolCallPart;
  const edited: Request = {
    ...parsed,
    messages: [
      {
        role: "assistant",
        parts: [
          {
            type: "tool_call",
            id: given.id,
            name: given.name,
            arguments: { ...(given.arguments as JsonObject), v: null },
            extras: given.extras,
          },
        ],
      },
      answer as Message,
    ],
  };

  const body = DIALECTS["openai-responses"].render(edited);
  const sent = (body.input as JsonObject[])[0]?.arguments;

  expect(sent).toContain('"v":null');
  expect(sent).not.toContain("1e310");
});

test.each(['{"id":1,"id":2}', '{"id":1,"id":1}', '{"id":[],"id":{}}'])(
  "a retained arguments text that repeats a key is listed whatever the two values, since the object form keeps the last alone (a scanner skipping equal repeats would not tell [] from {}): %s",
  (text) => {
    const parsed = DIALECTS["openai-responses"].parse(
      {
        model: "m",
        input: [
          { type: "function_call", call_id: "c", name: "n", arguments: text },
          { type: "function_call_output", call_id: "c", output: "ok" },
        ],
      },
      HARNESS,
      HEAD,
    );

    expect(translate(parsed, "openai-chat").dropped).toEqual([
      {
        path: "messages[0].parts[0].extras.arguments",
        why: 'the text the model wrote, which repeats the key "id" (the last kept) in the object form the openai-chat shape sends',
      },
    ]);
  },
);

test("a merged user turn emptied by one member's dropped result and another's moved result lists the dropped member alone", () => {
  const parsed = DIALECTS["openai-responses"].parse(
    {
      model: "m",
      max_output_tokens: 16,
      input: [
        { role: "user", content: "hi" },
        { type: "function_call", call_id: "b", name: "n", arguments: "{}" },
        { role: "user", content: "wait" },
        { type: "message", role: "assistant", content: [{ type: "output_text", text: "ok" }] },
        { type: "function_call_output", call_id: "b", output: "correct" },
        { type: "function_call_output", call_id: "b", output: "duplicate" },
        { type: "message", role: "assistant", content: [{ type: "output_text", text: "then" }] },
        { role: "user", content: "end" },
      ],
    },
    HARNESS,
    HEAD,
  );

  const { dropped, mapped } = translate(parsed, "anthropic");

  expect(dropped.map((entry) => entry.path)).toEqual(["messages[5].parts[0]", "messages[5]"]);
  expect(mapped.map((entry) => entry.path)).toEqual(["messages[4].parts[0]"]);
});

test("a wide user message merged into a run toward Anthropic does not overflow the engine", () => {
  const parsed = DIALECTS["openai-responses"].parse(
    {
      model: "m",
      max_output_tokens: 16,
      input: [
        { role: "user", content: "hi" },
        {
          role: "user",
          content: Array.from({ length: 150_000 }, () => ({ type: "input_text", text: "x" })),
        },
      ],
    },
    HARNESS,
    HEAD,
  );

  const { request, dropped } = translate(parsed, "anthropic");

  expect(dropped).toEqual([]);
  expect(request.messages).toHaveLength(1);
  expect(request.messages?.[0]?.parts).toHaveLength(150_001);
  expect(request.messages?.[0]?.parts[0]).toEqual({ type: "text", text: "hi" });
});

test("anthropic: an answering turn merged from consecutive user messages carries the origin of its first standing part, not an emptied member's", () => {
  const parsed = DIALECTS["openai-responses"].parse(
    {
      model: "m",
      max_output_tokens: 16,
      input: [
        { role: "user", content: "hi" },
        { type: "function_call", call_id: "a", name: "n", arguments: "{}" },
        { type: "function_call_output", call_id: "a", output: "A" },
        { type: "function_call", call_id: "b", name: "n", arguments: "{}" },
        { type: "function_call_output", call_id: "a", output: "A again" },
        { type: "function_call_output", call_id: "b", output: "B" },
      ],
    },
    HARNESS,
    HEAD,
  );
  const originated: Request = {
    ...parsed,
    messages: (parsed.messages ?? []).map((message, at) => ({
      ...message,
      origin: { from: "step", step: at + 1 },
    })),
  };

  const { request } = translate(originated, "anthropic");

  expect(request.messages?.at(-1)?.origin).toEqual({ from: "action", step: 6, action: "b" });
});

test.each<[Message["origin"]]>([[{ from: "action", step: 2, action: "b" }], [undefined]])(
  "a merged assistant run whose first call goes keeps the surviving call under its own origin (%p), never the emptied member's step",
  (own: Message["origin"]) => {
    const parsed = DIALECTS["openai-responses"].parse(
      {
        model: "m",
        max_output_tokens: 16,
        input: [
          { role: "user", content: "hi" },
          { type: "function_call", call_id: "a", name: "n", arguments: "{}" },
          { type: "function_call", call_id: "b", name: "n", arguments: "{}" },
          { type: "function_call_output", call_id: "b", output: "B" },
        ],
      },
      HARNESS,
      HEAD,
    );
    const origins: Message["origin"][] = [
      { from: "step", step: 0 },
      { from: "action", step: 1, action: "a" },
      own,
      own,
    ];
    const originated: Request = {
      ...parsed,
      messages: (parsed.messages ?? []).map((message, at) =>
        compact({ ...message, origin: origins[at] }),
      ),
    };

    for (const to of ["anthropic", "openai-chat"] as const) {
      const { request, dropped } = translate(originated, to);

      expect(dropped.map((entry) => entry.path)).toEqual(["messages[1].parts[0]"]);
      expect(request.messages?.[1]?.origin).toEqual(own);
    }
  },
);

test.each<[Message["origin"]]>([[{ from: "step", step: 6 }], [undefined]])(
  "an answering turn merged from its own messages keeps the origin of its first own standing part, not a moved result's (%p) or the emptied member's",
  (output) => {
    const parsed = DIALECTS["openai-responses"].parse(
      {
        model: "m",
        max_output_tokens: 16,
        input: [
          { role: "user", content: "hi" },
          { type: "function_call", call_id: "c", name: "n", arguments: "{}" },
          { role: "user", content: "wait" },
          { role: "user", content: "hold" },
          { role: "assistant", content: "ok" },
          { type: "function_call_output", call_id: "c", output: "C" },
          { role: "user", content: "done" },
        ],
      },
      HARNESS,
      HEAD,
    );
    const origins: Message["origin"][] = [
      { from: "step", step: 1 },
      { from: "action", step: 2, action: "c" },
      { from: "step", step: 3 },
      { from: "step", step: 4 },
      { from: "step", step: 5 },
      output,
      { from: "step", step: 7 },
    ];
    const originated: Request = {
      ...parsed,
      messages: (parsed.messages ?? []).map((message, at) =>
        compact({ ...message, origin: origins[at] }),
      ),
    };

    for (const to of ["anthropic", "openai-chat"] as const) {
      const { request, mapped } = translate(originated, to);

      expect(mapped.map((entry) => entry.path)).toEqual(["messages[5].parts[0]"]);
      expect(request.messages?.[2]?.origin).toEqual({ from: "step", step: 3 });
    }
  },
);

test("an answering message merged from a user text and the result after it takes the text's origin, the earliest of its own parts, the result hoisted before it or moved in", () => {
  const parsed = DIALECTS["openai-responses"].parse(
    {
      model: "m",
      max_output_tokens: 16,
      input: [
        { role: "user", content: "hi" },
        { type: "function_call", call_id: "c", name: "n", arguments: "{}" },
        { role: "user", content: "wait" },
        { type: "function_call_output", call_id: "c", output: "C" },
      ],
    },
    HARNESS,
    HEAD,
  );
  const originated: Request = {
    ...parsed,
    messages: (parsed.messages ?? []).map((message, at) => ({
      ...message,
      origin: { from: "step", step: at + 1 },
    })),
  };

  for (const to of ["anthropic", "openai-chat"] as const) {
    const { request } = translate(originated, to);

    expect(request.messages?.[2]?.origin).toEqual({ from: "step", step: 3 });
  }
});

test("a translation of a translated request keeps the origins' action ids, which the first translation respelled on the parts", () => {
  const parsed = DIALECTS["openai-responses"].parse(
    {
      model: "m",
      max_output_tokens: 16,
      input: [
        { role: "user", content: "hi" },
        { type: "function_call", call_id: "a:b", name: "n", arguments: "{}" },
        { type: "function_call_output", call_id: "a:b", output: "ok" },
      ],
    },
    HARNESS,
    HEAD,
  );
  const origins: Message["origin"][] = [
    { from: "step", step: 1 },
    { from: "action", step: 2, action: "a:b" },
    { from: "action", step: 2, action: "a:b" },
  ];
  const originated: Request = {
    ...parsed,
    messages: (parsed.messages ?? []).map((message, at) => ({ ...message, origin: origins[at] })),
  };

  const once = translate(originated, "anthropic");
  const twice = translate(once.request, "openai-chat");

  expect(once.mapped.map((entry) => entry.path)).toEqual(["messages[1].parts[0]"]);
  for (const { request } of [once, twice]) {
    expect(request.messages?.slice(1).map((message) => message.origin)).toEqual([
      origins[1],
      origins[2],
    ]);
  }
});

test("a message left with one call by the drops takes that call's action origin, as the one rule gives a message of one call", () => {
  const parsed = DIALECTS["openai-chat"].parse(
    {
      model: "m",
      max_completion_tokens: 16,
      messages: [
        { role: "user", content: "hi" },
        {
          role: "assistant",
          content: null,
          tool_calls: [
            { id: "a", type: "function", function: { name: "n", arguments: "{}" } },
            { id: "b", type: "function", function: { name: "n", arguments: "{}" } },
          ],
        },
        { role: "tool", tool_call_id: "b", content: "B" },
      ],
    },
    HARNESS,
    HEAD,
  );
  const origins: Message["origin"][] = [
    { from: "step", step: 1 },
    { from: "step", step: 2 },
    { from: "action", step: 3, action: "b" },
  ];
  const originated: Request = {
    ...parsed,
    messages: (parsed.messages ?? []).map((message, at) => ({ ...message, origin: origins[at] })),
  };

  for (const to of ["anthropic", "openai-responses"] as const) {
    const { request, dropped } = translate(originated, to);

    expect(dropped.map((entry) => entry.path)).toEqual(["messages[1].parts[0]"]);
    expect(request.messages?.[1]?.origin).toEqual({ from: "action", step: 2, action: "b" });
  }
});

test("strict: a chat function tool with none is spelled strict false toward Responses and listed as mapped; one given is carried, and a Responses tool with none stays without one toward chat", () => {
  const tool = (strict?: boolean) =>
    DIALECTS["openai-chat"].parse(
      {
        model: "m",
        messages: [{ role: "user", content: "hi" }],
        tools: [
          {
            type: "function",
            function: compact({ name: "f", parameters: { type: "object" }, strict }),
          },
        ],
      },
      HARNESS,
      HEAD,
    );
  const responses = DIALECTS["openai-responses"].parse(
    {
      model: "m",
      input: "hi",
      tools: [{ type: "function", name: "f", parameters: { type: "object" } }],
    },
    HARNESS,
    HEAD,
  );

  const spelled = translate(tool(), "openai-responses");
  const given = translate(tool(true), "openai-responses");
  const back = translate(responses, "openai-chat");

  expect(DIALECTS["openai-responses"].render(spelled.request).tools).toEqual([
    { type: "function", name: "f", parameters: { type: "object" }, strict: false },
  ]);
  expect(spelled.mapped).toEqual([
    {
      path: "tools[0].strict",
      why: "a function tool with no strict, which chat reads as false and the openai-responses shape as strict where the schema allows, so false is spelled",
    },
  ]);
  expect(spelled.dropped).toEqual([]);
  expect(
    (DIALECTS["openai-responses"].render(given.request).tools as JsonObject[])[0]?.strict,
  ).toBe(true);
  expect(given.mapped).toEqual([]);
  expect(DIALECTS["openai-chat"].render(back.request).tools).toEqual([
    { type: "function", function: { name: "f", parameters: { type: "object" } } },
  ]);
  expect([back.dropped, back.mapped]).toEqual([[], []]);
});

test("a wide retained arguments text still encoding its object is compared without overflowing", () => {
  const text = JSON.stringify({ xs: Array.from({ length: 150_000 }, () => 0) });
  const parsed = DIALECTS["openai-responses"].parse(
    {
      model: "m",
      input: [
        { type: "function_call", call_id: "c", name: "n", arguments: text },
        { type: "function_call_output", call_id: "c", output: "ok" },
      ],
    },
    HARNESS,
    HEAD,
  );

  expect(translate(parsed, "openai-chat").dropped).toEqual([]);
  expect(() => DIALECTS["openai-responses"].render(parsed)).not.toThrow();
});
