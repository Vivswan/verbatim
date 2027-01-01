// The three dialects against their hand-authored bodies, one case list over all of them: a key the neutral form
// forgets, a spelling render normalizes away, a usage detail read from the wrong level, or a malformed value passed
// through instead of refused shows here before the recorder's live-vs-derived diff does.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { getInUnsafe } from "@thi.ng/paths";
import { parse as losslessParse, stringify as losslessStringify } from "lossless-json";
import { findAll } from "tree-visit";
import { anthropic, parseCount } from "../../src/request/anthropic.ts";
import { DIALECTS, reparsed } from "../../src/request/dialects.ts";
import { openaiChat } from "../../src/request/openai-chat.ts";
import { openaiResponses } from "../../src/request/openai-responses.ts";
import type {
  Dialect,
  DialectName,
  Metrics,
  Part,
  Request,
  Role,
  ToolCallPart,
  WireSite,
} from "../../src/request/records.ts";
import {
  childrenOf,
  isJsonObject,
  type JsonObject,
  type JsonValue,
  losslessJson,
} from "../../src/shared/json.ts";
import { STORE_CAP } from "../helpers/host/constants.ts";
import {
  fixtures,
  fixtureText,
  HARNESS,
  HEAD,
  neutralFixture,
  neutralForm,
  withoutOrigins,
} from "./fixtures.ts";

setDefaultTimeout(STORE_CAP);

const READ_FILE_SCHEMA = { type: "object" };
const COUNT_BODY: JsonObject = {
  model: "m",
  system: "s",
  messages: [{ role: "user", content: "Hello" }],
};
const SUITE_BODIES: { readonly [N in DialectName]: Omit<Suite, "dialect"> } = {
  anthropic: {
    empty: { model: "m", max_tokens: 1, messages: [] },
    usage: {
      input_tokens: 10,
      output_tokens: 5,
      cache_creation_input_tokens: 30,
      cache_read_input_tokens: 100,
      output_tokens_details: { thinking_tokens: 2 },
      cache_creation: null,
      server_tool_use: null,
      service_tier: null,
      inference_geo: null,
      speed: null,
    },
    metrics: {
      input_tokens: 140,
      output_tokens: 5,
      cache_read_tokens: 100,
      cache_write_tokens: 30,
      reasoning_tokens: 2,
    },
    sparseUsage: {
      input_tokens: 7,
      output_tokens: 3,
      cache_creation_input_tokens: null,
      cache_read_input_tokens: null,
    },
    malformedUsage: {
      input_tokens: 1,
      output_tokens: 1,
      output_tokens_details: { thinking_tokens: "2" },
    },
    refusals: [
      ["a message without content", { model: "m", max_tokens: 1, messages: [{ role: "user" }] }],
      [
        "a tool_use block without an input object",
        {
          model: "m",
          max_tokens: 1,
          messages: [{ role: "assistant", content: [{ type: "tool_use", id: "c", name: "n" }] }],
        },
      ],
      [
        "a text block without text",
        { model: "m", max_tokens: 1, messages: [{ role: "user", content: [{ type: "text" }] }] },
      ],
      ["a body without messages", { model: "m", max_tokens: 1 }],
      ["a null max_tokens, which is required", { model: "m", max_tokens: null, messages: [] }],
      ["a null model", { model: null, max_tokens: 1, messages: [] }],
      ["a null messages list", { model: "m", max_tokens: 1, messages: null }],
      [
        "an enabled thinking budget that is not a number",
        {
          model: "m",
          max_tokens: 1,
          messages: [],
          thinking: { type: "enabled", budget_tokens: "big" },
        },
      ],
    ],
  },
  "openai-responses": {
    empty: { model: "m", input: [] },
    usage: {
      input_tokens: 130,
      output_tokens: 25,
      total_tokens: 155,
      input_tokens_details: { cached_tokens: 100, cache_write_tokens: 30 },
      output_tokens_details: { reasoning_tokens: 20 },
    },
    metrics: {
      input_tokens: 130,
      output_tokens: 25,
      cache_read_tokens: 100,
      cache_write_tokens: 30,
      reasoning_tokens: 20,
    },
    sparseUsage: { input_tokens: 7, output_tokens: 3, total_tokens: 10 },
    malformedUsage: {
      input_tokens: 1,
      output_tokens: 1,
      input_tokens_details: { cached_tokens: "10" },
    },
    refusals: [
      ["a null model", { model: null, input: [] }],
      ["a null input, which is optional but not nullable", { model: "m", input: null }],
      [
        "an input_image whose supplied image_url is not text",
        {
          model: "m",
          input: [{ role: "user", content: [{ type: "input_image", image_url: 7 }] }],
        },
      ],
      [
        "a function_call_output without its call id",
        { model: "m", input: [{ type: "function_call_output", output: "x" }] },
      ],
      ["instructions that are not text", { model: "m", input: [], instructions: 7 }],
      ["a message item without content", { model: "m", input: [{ role: "user" }] }],
      [
        "a message item with null content",
        { model: "m", input: [{ role: "user", content: null }] },
      ],
      [
        "a function_call_output without output",
        { model: "m", input: [{ type: "function_call_output", call_id: "c" }] },
      ],
      [
        "a reasoning item without a summary",
        { model: "m", input: [{ type: "reasoning", id: "rs_1" }] },
      ],
    ],
  },
  "openai-chat": {
    empty: { model: "m", messages: [] },
    usage: {
      prompt_tokens: 130,
      completion_tokens: 25,
      total_tokens: 155,
      prompt_tokens_details: { cached_tokens: 100, cache_write_tokens: 30 },
      completion_tokens_details: { reasoning_tokens: 20 },
    },
    metrics: {
      input_tokens: 130,
      output_tokens: 25,
      cache_read_tokens: 100,
      cache_write_tokens: 30,
      reasoning_tokens: 20,
    },
    sparseUsage: { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 },
    malformedUsage: {
      prompt_tokens: 1,
      completion_tokens: 1,
      prompt_tokens_details: { cached_tokens: "10" },
    },
    refusals: [
      [
        "a tool call whose arguments are not JSON",
        {
          model: "m",
          messages: [
            {
              role: "assistant",
              tool_calls: [{ id: "c", type: "function", function: { name: "n", arguments: "{" } }],
            },
          ],
        },
      ],
      [
        "a tool message without its call id",
        { model: "m", messages: [{ role: "tool", content: "x" }] },
      ],
      [
        "a message whose role is not a string",
        { model: "m", messages: [{ role: 1, content: "x" }] },
      ],
      ["a reasoning effort that is not text", { model: "m", messages: [], reasoning_effort: 3 }],
      ["a body without messages", { model: "m" }],
      ["a user message without content", { model: "m", messages: [{ role: "user" }] }],
      ["a leading system message without content", { model: "m", messages: [{ role: "system" }] }],
      ["a null messages list", { model: "m", messages: null }],
      ["a null model", { model: null, messages: [] }],
      [
        "a function message without content",
        { model: "m", messages: [{ role: "function", name: "f" }] },
      ],
      [
        "a function message whose content is a list, which the role does not take",
        {
          model: "m",
          messages: [{ role: "function", name: "f", content: [{ type: "text", text: "x" }] }],
        },
      ],
      [
        "an assistant message carrying an image part, which assistant content does not take",
        {
          model: "m",
          messages: [
            {
              role: "assistant",
              content: [{ type: "image_url", image_url: { url: "https://example.com/a.png" } }],
            },
          ],
        },
      ],
      [
        "a user message with null content",
        { model: "m", messages: [{ role: "user", content: null }] },
      ],
    ],
  },
};
const SUITES = Object.values(DIALECTS).map(
  (dialect) => [dialect.name, { dialect, ...SUITE_BODIES[dialect.name] }] as const,
);
const EVERY_PART: readonly Part[] = [
  { type: "text", text: "hello-text" },
  { type: "tool_call", id: "call_1", name: "census_tool", arguments: {} },
  { type: "tool_result", call_id: "call_1", parts: [{ type: "text", text: "result-text" }] },
  { type: "image", source: { kind: "base64", media_type: "image/png", data: "iVBORw0KGgo=" } },
  { type: "reasoning", text: "thought-text" },
  { type: "opaque", body: { type: "x", marker: "opaque-marker" } },
];
const PART_MARKERS = [
  "hello-text",
  "census_tool",
  "result-text",
  "iVBORw0KGgo=",
  "thought-text",
  "opaque-marker",
];
const CHAT_UNPLACEABLE: readonly (readonly [role: Role, part: Part])[] = [
  ["assistant", { type: "tool_result", call_id: "c", parts: [] }],
  ["assistant", { type: "image", source: { kind: "url", url: "https://example.com/a.png" } }],
  ["user", { type: "tool_call", id: "c", name: "n", arguments: {} }],
  ["user", { type: "reasoning", text: "t" }],
  ["user", { type: "opaque", body: { type: "custom" }, slot: "tool_calls" }],
];
const IMAGE_BODIES: readonly (readonly [DialectName, (url: string) => JsonObject])[] = [
  [
    "openai-chat",
    (url) => ({
      model: "m",
      messages: [{ role: "user", content: [{ type: "image_url", image_url: { url } }] }],
    }),
  ],
  [
    "openai-responses",
    (url) => ({
      model: "m",
      input: [{ role: "user", content: [{ type: "input_image", image_url: url }] }],
    }),
  ],
];
const IMAGE_SPELLINGS = ["DATA:image/png;BASE64,YQ==", "data:image/png;name=a;base64,YQ%3D%3D"];

interface Suite {
  /** The dialect under test. */
  readonly dialect: Dialect;

  /** A body with an empty message list, for the tests that add one key to it. */
  readonly empty: JsonObject;

  /** The provider's usage object in its full shape. */
  readonly usage: JsonObject;

  /** The metrics the full usage maps to, both ways. */
  readonly metrics: Metrics;

  /** A usage without its detail objects, whose detail counts read as zero. */
  readonly sparseUsage: JsonObject;

  /** A usage whose detail count has the wrong type, which parse refuses. */
  readonly malformedUsage: JsonObject;

  /** Bodies parse refuses, each named by what is wrong with it. */
  readonly refusals: readonly (readonly [name: string, body: JsonObject])[];
}

// The object in a rendered body whose content is the given text, wherever the dialect put it.
function withContent(body: JsonObject, text: string): JsonObject | undefined {
  const lists = [body.messages, body.input].filter(Array.isArray);

  return lists.flat().find((entry) => isJsonObject(entry) && entry.content === text);
}

function singleMessage(dialect: DialectName, role: Role, parts: readonly Part[]): Request {
  return {
    harness: HARNESS,
    ...HEAD,
    dialect,
    model: "m",
    messages: [{ role, parts }],
    params: {},
  };
}

// The text with its whitespace out and every number as written: lossless-json reads and writes the digits
// themselves, so it is the control the platform's reader is held to.
function minified(text: string): string {
  return losslessStringify(losslessParse(text)) ?? "";
}

// Every leaf a body holds as a plain number; a literal kept as its text is no number and is not among them.
function plainNumbers(body: JsonObject): JsonValue[] {
  return findAll<JsonValue>(body, {
    getChildren: childrenOf,
    predicate: (node) => typeof node === "number",
  });
}

describe.each(SUITES)("%s", (name, suite) => {
  const { dialect } = suite;
  const wires = fixtures(name);
  const shared = wires.flatMap(([scenario, wire]) => {
    const expected = neutralFixture(scenario);

    return expected === undefined ? [] : [[scenario, wire, expected] as const];
  });

  test.each(wires)(
    "render(parse(%s)) reproduces the body, so no key the provider sent is dropped",
    (_scenario, wire) => {
      expect(dialect.render(dialect.parse(wire, HARNESS, HEAD))).toStrictEqual(wire);
    },
  );

  test.each(shared)(
    "%s parses to the neutral form pinned for all dialects",
    (_scenario, wire, expected) => {
      expect(neutralForm(dialect.parse(wire, HARNESS, HEAD))).toStrictEqual(expected);
    },
  );

  test("the caller's harness wins over a harness key on the wire, which stays an extra", () => {
    const onWire = { name: "wire-harness", version: "9" };
    const request = dialect.parse({ ...suite.empty, harness: onWire }, HARNESS, HEAD);

    expect(request.harness).toBe(HARNESS);
    expect(request.params.extras?.harness).toStrictEqual(onWire);
  });

  test("usage maps to the neutral metrics and back, cache and reasoning counts included", () => {
    expect(dialect.parseUsage(suite.usage)).toStrictEqual(suite.metrics);
    expect(dialect.renderUsage(suite.metrics)).toStrictEqual(suite.usage);
  });

  test("a usage without detail counts reads them as zero, never as a refusal", () => {
    const metrics = dialect.parseUsage(suite.sparseUsage);

    expect([
      metrics.cache_read_tokens,
      metrics.cache_write_tokens,
      metrics.reasoning_tokens,
    ]).toEqual([0, 0, 0]);
  });

  test("a detail count of the wrong type is refused instead of read as zero", () => {
    expect(() => dialect.parseUsage(suite.malformedUsage)).toThrow();
  });

  test("a tool a caller adds to a parsed empty tools list renders, and the empty list itself round-trips", () => {
    const parsed = dialect.parse({ ...suite.empty, tools: [] }, HARNESS, HEAD);
    const extended: Request = {
      ...parsed,
      tools: [{ type: "function", name: "read_file", parameters: READ_FILE_SCHEMA }],
    };

    expect(dialect.render(parsed).tools).toStrictEqual([]);
    expect(JSON.stringify(dialect.render(extended).tools)).toContain('"read_file"');
  });

  test.each(suite.refusals)(
    "parse refuses %s instead of passing it through to fail later",
    (_what, body) => {
      expect(() => dialect.parse(body, HARNESS, HEAD)).toThrow();
    },
  );

  // JSON.parse alone rounds 9223372036854775807 to 9223372036854776000 and 0.1234567890123456789 to
  // 0.12345678901234568 before a parser sees them, so a body carrying either rendered changed. The body is read
  // through reparsed, the boundary a logged body crosses, so a plain parse there shows here.
  test("a body's numbers spelled outside the safe range come back byte for byte, while 42 and 0.5 stay plain numbers", () => {
    const text = fixtureText(name, "number-literals");
    const logged: Request = { harness: HARNESS, ...HEAD, dialect: name, model: "m", params: {} };
    const body = dialect.render(reparsed(logged, text));
    const numbers = plainNumbers(body);

    expect(JSON.stringify(body)).toBe(minified(text));
    expect(numbers).toEqual(expect.arrayContaining([42, 0.5]));
    expect(numbers).not.toContain(9223372036854776000);
    expect(numbers).not.toContain(0.12345678901234568);
  });
});

test.each([
  ["anthropic", "max_tokens"],
  ["openai-responses", "max_output_tokens"],
  ["openai-chat", "temperature"],
] as const)(
  "%s: a %s spelled as a literal the double would round is refused by its text, the field keeping no spelling",
  (name, key) => {
    const body = { ...SUITE_BODIES[name].empty, [key]: losslessJson("0.1234567890123456789") };

    expect(() => DIALECTS[name].parse(body, HARNESS, HEAD)).toThrow(
      `${key} is 0.1234567890123456789`,
    );
  },
);

test("chat: a reasoning part has no spelling and is left out of the assistant message, nothing else moves", () => {
  const request: Request = {
    harness: HARNESS,
    ...HEAD,
    dialect: "openai-chat",
    model: "example-model",
    messages: [
      {
        role: "assistant",
        parts: [
          { type: "reasoning", text: "Two and two.", signature: "sig-1" },
          { type: "text", text: "4" },
        ],
      },
    ],
    params: {},
  };

  expect(openaiChat.render(request)).toStrictEqual({
    model: "example-model",
    messages: [{ role: "assistant", content: "4" }],
  });
});

test("responses: a string input parses as one bare user message and renders back as the string, until edited", () => {
  const parsed = openaiResponses.parse({ model: "m", input: "Say hello." }, HARNESS, HEAD);
  const edited: Request = {
    ...parsed,
    messages: [{ role: "user", parts: [{ type: "text", text: "Say goodbye." }] }],
  };

  expect(parsed.messages).toStrictEqual([
    { role: "user", parts: [{ type: "text", text: "Say hello." }] },
  ]);
  expect(openaiResponses.render(parsed)).toStrictEqual({ model: "m", input: "Say hello." });
  expect(openaiResponses.render(edited)).toStrictEqual({
    model: "m",
    input: [{ role: "user", content: "Say goodbye." }],
  });
});

test("responses: several system blocks render as one instructions string, blocks joined by a blank line", () => {
  const rendered = openaiResponses.render({
    harness: HARNESS,
    ...HEAD,
    dialect: "openai-responses",
    model: "m",
    system: [{ text: "One." }, { text: "Two." }],
    tools: [],
    messages: [],
    params: {},
  });

  expect(rendered.instructions).toBe("One.\n\nTwo.");
});

test("a function tool renders in each dialect's own tool shape from one neutral tool", () => {
  const request: Request = {
    harness: HARNESS,
    ...HEAD,
    dialect: "anthropic",
    model: "m",
    system: [],
    tools: [
      {
        type: "function",
        name: "read_file",
        description: "Read a file",
        parameters: READ_FILE_SCHEMA,
      },
    ],
    messages: [],
    params: {},
  };

  expect(anthropic.render(request).tools).toStrictEqual([
    { name: "read_file", description: "Read a file", input_schema: READ_FILE_SCHEMA },
  ]);
  expect(openaiResponses.render({ ...request, dialect: "openai-responses" }).tools).toStrictEqual([
    {
      type: "function",
      name: "read_file",
      description: "Read a file",
      parameters: READ_FILE_SCHEMA,
    },
  ]);
  expect(openaiChat.render({ ...request, dialect: "openai-chat" }).tools).toStrictEqual([
    {
      type: "function",
      function: { name: "read_file", description: "Read a file", parameters: READ_FILE_SCHEMA },
    },
  ]);
});

// The custom tool call's input is the text the model wrote, which the probe runner and the derive read as the
// call's arguments text, and its output a tool result the runner reads by the call's id; both render back as the
// custom items (the fixture loop above), and a call a caller re-wrote renders with its new text as the input.
test("responses: a custom tool call parses as a call carrying its input as the arguments text and its output as a result, and an edited call renders as the custom item with the new input", () => {
  const wire = new Map(fixtures("openai-responses")).get("custom-tool-call") as JsonObject;
  const parsed = openaiResponses.parse(wire, HARNESS, HEAD);
  const [, call, result] = parsed.messages ?? [];
  const patched =
    "*** Begin Patch\n*** Update File: notes.txt\n@@\n-milk\n+milk, eggs\n*** End Patch";

  expect(call).toStrictEqual({
    role: "assistant",
    parts: [
      {
        type: "tool_call",
        id: "call_1",
        name: "apply_patch",
        arguments_text: patched,
        extras: { type: "custom_tool_call", id: "ctc_1", status: "completed" },
      },
    ],
  });
  expect(result).toStrictEqual({
    role: "user",
    parts: [
      {
        type: "tool_result",
        call_id: "call_1",
        parts: [{ type: "text", text: "Success. Updated the following files:\nM notes.txt" }],
        extras: { type: "custom_tool_call_output" },
      },
    ],
  });
  const rewritten: ToolCallPart = {
    type: "tool_call",
    id: "call_1",
    name: "apply_patch",
    arguments_text: "*** Begin Patch\n*** End Patch",
    extras: { type: "custom_tool_call", id: "ctc_1", status: "completed" },
  };
  const edited: Request = {
    ...parsed,
    messages: [...(parsed.messages ?? []).slice(0, 1), { role: "assistant", parts: [rewritten] }],
  };
  expect(openaiResponses.render(edited).input).toStrictEqual([
    { role: "user", content: "Edit notes.txt" },
    {
      type: "custom_tool_call",
      id: "ctc_1",
      status: "completed",
      call_id: "call_1",
      name: "apply_patch",
      input: "*** Begin Patch\n*** End Patch",
    },
  ]);
});

test("tool call arguments render as the provider's own text, and freshly once a caller changed them", () => {
  const wire = {
    model: "m",
    input: [
      { type: "function_call", call_id: "c", name: "n", arguments: '{"id": 9007199254740993}' },
    ],
  };
  const parsed = openaiResponses.parse(wire, HARNESS, HEAD);
  const [message] = parsed.messages ?? [];
  const [call] = message?.parts ?? [];
  if (call?.type !== "tool_call" || call.arguments === undefined) {
    throw new Error("expected a tool call part in the object form");
  }

  const changed: Request = {
    ...parsed,
    messages: [{ role: "assistant", parts: [{ ...call, arguments: { id: 1 } }] }],
  };

  expect(openaiResponses.render(parsed)).toStrictEqual(wire);
  expect(openaiResponses.render(changed).input).toStrictEqual([
    { type: "function_call", call_id: "c", name: "n", arguments: '{"id":1}' },
  ]);
});

test.each(["not json", "[1, 2]"])(
  "arguments the model wrote as %j, which encode no object, ride as that text: the Responses shape sends it as written, the other two refuse the call by its id",
  (text) => {
    const wire = {
      model: "m",
      input: [{ type: "function_call", call_id: "c", name: "n", arguments: text }],
    };
    const parsed = openaiResponses.parse(wire, HARNESS, HEAD);

    expect(parsed.messages?.[0]?.parts).toStrictEqual([
      { type: "tool_call", id: "c", name: "n", arguments_text: text },
    ]);
    expect(openaiResponses.render(parsed)).toStrictEqual(wire);
    expect(() => anthropic.render({ ...parsed, dialect: "anthropic" })).toThrow(
      'anthropic: call "c" carries arguments that are not a JSON object',
    );
    expect(() => openaiChat.render({ ...parsed, dialect: "openai-chat" })).toThrow(
      'chat: call "c" carries arguments that are not a JSON object',
    );
  },
);

test("an own __proto__ key on the wire survives as an extra instead of setting a prototype", () => {
  const wire = JSON.parse('{"model":"m","input":[],"__proto__":{"polluted":true}}');
  const request = openaiResponses.parse(wire, HARNESS, HEAD);

  expect(Object.hasOwn(request.params.extras ?? {}, "__proto__")).toBe(true);
  expect(Object.hasOwn(openaiResponses.render(request), "__proto__")).toBe(true);
});

test.each([
  ["anthropic", { temperature: undefined, extras: { temperature: 0.5, top_k: 5, top_p: 0.9 } }],
  ["openai-responses", { temperature: 0.5, extras: {} }],
  ["openai-chat", { temperature: 0.5, extras: { top_p: 0.9 } }],
] as const)(
  "%s: temperature is typed where the provider documents it and an extra where the Messages API (2026-10-21) removed it, top_k and top_p beside it",
  (name, expected) => {
    const wire = new Map(fixtures(name)).get("params");
    const { params } = DIALECTS[name].parse(wire, HARNESS, HEAD);
    const sampling = ["temperature", "top_k", "top_p"];

    expect(params.temperature).toBe(expected.temperature);
    expect(
      Object.fromEntries(
        Object.entries(params.extras ?? {}).filter(([key]) => sampling.includes(key)),
      ),
    ).toStrictEqual(expected.extras);
  },
);

test("anthropic: a temperature set on the neutral record renders nowhere, since the Messages API has no key for it", () => {
  const request: Request = {
    harness: HARNESS,
    ...HEAD,
    dialect: "anthropic",
    model: "m",
    messages: [],
    params: { max_tokens: 1, temperature: 0.5 },
  };

  expect(anthropic.render(request)).toStrictEqual({ model: "m", max_tokens: 1, messages: [] });
});

test("anthropic: a usage whose cache counts exceed its input count is refused with the counts named, never rendered negative", () => {
  const metrics = {
    input_tokens: 10,
    output_tokens: 1,
    cache_read_tokens: 7,
    cache_write_tokens: 5,
    reasoning_tokens: 0,
  };

  expect(() => anthropic.renderUsage(metrics)).toThrow(
    /input_tokens 10\b.*cache_read_tokens 7\b.*cache_write_tokens 5\b/,
  );
});

test("anthropic: a count_tokens body parses with no budget and renders back whole; the Messages parse refuses it", () => {
  const parsed = parseCount(COUNT_BODY, HARNESS, HEAD);

  expect(parsed.params).toStrictEqual({});
  expect(anthropic.render(parsed)).toStrictEqual(COUNT_BODY);
  expect(() => anthropic.parse(COUNT_BODY, HARNESS, HEAD)).toThrow(/max_tokens/);
});

test.each([
  [{ max_tokens: 1 }, "max_tokens"],
  [{ max_tokens: null }, "max_tokens"],
  [{ stop_sequences: ["x"] }, "stop_sequences"],
  [{ stream: true }, "stream"],
  [{ metadata: { user_id: "u" } }, "metadata"],
  [{ service_tier: "auto" }, "service_tier"],
  [{ container: "c" }, "container"],
  [{ diagnostics: { previous_message_id: "msg_example" } }, "diagnostics"],
  [{ inference_geo: "global" }, "inference_geo"],
  [{ max_tokens: 1, stream: true }, "max_tokens, stream"],
])(
  "anthropic: a count_tokens body carrying %j, which only a Messages body takes, is refused naming %s",
  (patch, named) => {
    expect(() => parseCount({ ...COUNT_BODY, ...patch }, HARNESS, HEAD)).toThrow(named);
  },
);

test("responses: a kept reasoning summary renders verbatim while it reads as the part's text, and from the text once edited", () => {
  const item = {
    type: "reasoning",
    id: "rs_9",
    summary: [
      { type: "summary_text", text: "a" },
      { type: "summary_text", text: "b" },
    ],
  };
  const parsed = openaiResponses.parse({ model: "m", input: [item] }, HARNESS, HEAD);
  const [message] = parsed.messages ?? [];
  const [part] = message?.parts ?? [];
  if (part?.type !== "reasoning") throw new Error("expected a reasoning part");

  const edited: Request = {
    ...parsed,
    messages: [{ role: "assistant", parts: [{ ...part, text: "c" }] }],
  };

  expect(openaiResponses.render(parsed).input).toStrictEqual([item]);
  expect(openaiResponses.render(edited).input).toStrictEqual([
    { type: "reasoning", id: "rs_9", summary: [{ type: "summary_text", text: "c" }] },
  ]);
});

test.each(SUITES)(
  "%s: a caller's edit of a parsed message's role wins over the provider role kept in its extras",
  (name, suite) => {
    const wire = fixtures(name).find(([scenario]) => scenario === "edge-spellings")?.[1];
    if (wire === undefined) throw new Error("the edge-spellings fixture exists");

    const parsed = suite.dialect.parse(wire, HARNESS, HEAD);
    const messages = (parsed.messages ?? []).map((message) =>
      message.extras?.role === "system" ? { ...message, role: "assistant" as const } : message,
    );

    expect(withContent(suite.dialect.render(parsed), "Mid-list reminder.")?.role).toBe("system");
    expect(
      withContent(suite.dialect.render({ ...parsed, messages }), "Mid-list reminder.")?.role,
    ).toBe("assistant");
  },
);

test("responses: a text part a caller adds beside a parsed one takes its side's type, the parsed one keeps its own", () => {
  const wire = {
    model: "m",
    input: [
      { type: "message", role: "assistant", content: [{ type: "input_text", text: "kept" }] },
    ],
  };
  const parsed = openaiResponses.parse(wire, HARNESS, HEAD);
  const [message] = parsed.messages ?? [];
  if (message === undefined) throw new Error("expected a message");

  const extended: Request = {
    ...parsed,
    messages: [{ ...message, parts: [...message.parts, { type: "text", text: "added" }] }],
  };

  expect(openaiResponses.render(extended).input).toStrictEqual([
    {
      type: "message",
      role: "assistant",
      content: [
        { type: "input_text", text: "kept" },
        { type: "output_text", text: "added" },
      ],
    },
  ]);
});

test.each([
  ["anthropic", anthropic],
  ["openai-responses", openaiResponses],
] as const)(
  "%s: every part kind renders under either role, so no renderer drops a part",
  (_name, dialect) => {
    for (const role of ["user", "assistant"] as const) {
      const rendered = JSON.stringify(
        dialect.render(singleMessage(dialect.name, role, EVERY_PART)),
      );

      for (const marker of PART_MARKERS) expect(rendered).toContain(marker);
    }
  },
);

test.each(CHAT_UNPLACEABLE)(
  "chat: a %s message holding a part the role cannot place is refused by the part's name",
  (role, part) => {
    expect(() => openaiChat.render(singleMessage("openai-chat", role, [part]))).toThrow(
      new RegExp(`${part.type} part .* ${role} message`),
    );
  },
);

test.each(IMAGE_BODIES)(
  "%s: a data URL spelled otherwise than render spells one reads as inline base64, renders back as spelled, and as render's own once the source is edited",
  (name, body) => {
    for (const url of IMAGE_SPELLINGS) {
      const wire = body(url);
      const parsed = DIALECTS[name].parse(wire, HARNESS, HEAD);
      const [message] = parsed.messages ?? [];
      const [part] = message?.parts ?? [];
      if (message === undefined || part?.type !== "image")
        throw new Error("expected one image part");

      const source = { kind: "base64", media_type: "image/png", data: "Yg==" } as const;
      const edited: Request = {
        ...parsed,
        messages: [{ ...message, parts: [{ ...part, source }] }],
      };

      expect(part.source).toEqual({ kind: "base64", media_type: "image/png", data: "YQ==" });
      expect(DIALECTS[name].render(parsed)).toStrictEqual(wire);
      expect(DIALECTS[name].render(edited)).toStrictEqual(body("data:image/png;base64,Yg=="));
    }
  },
);

test("chat: a system message of several text parts is one block that renders back whole, and as text once edited", () => {
  const wire = {
    model: "m",
    messages: [
      {
        role: "system",
        content: [
          { type: "text", text: "a" },
          { type: "text", text: "b" },
        ],
      },
      { role: "user", content: "hi" },
    ],
  };
  const parsed = openaiChat.parse(wire, HARNESS, HEAD);
  const [block] = parsed.system ?? [];
  if (block === undefined) throw new Error("expected one system block");

  const edited: Request = { ...parsed, system: [{ ...block, text: "c" }] };

  expect(block.text).toBe("a\n\nb");
  expect(openaiChat.render(parsed)).toStrictEqual(wire);
  expect(openaiChat.render(edited).messages).toStrictEqual([
    { role: "system", content: "c" },
    { role: "user", content: "hi" },
  ]);
});

// A derive's mapping back to the trajectory, which `request --as wire` must never show: the provider's bytes are
// the contract, and a key of verbatim's own in them would make every live comparison differ at it.
const ORIGINATED: Request = {
  harness: HARNESS,
  ...HEAD,
  dialect: "anthropic",
  model: "m",
  system: [{ text: "Be brief.", origin: { from: "prompt" } }],
  messages: [
    {
      role: "user",
      origin: { from: "step", step: 1 },
      parts: [
        { type: "text", text: "<reminder/>", origin: { from: "injected", kind: "reminder" } },
        { type: "text", text: "Open notes.txt" },
      ],
    },
    {
      role: "assistant",
      origin: { from: "step", step: 2 },
      parts: [{ type: "tool_call", id: "call_1", name: "read_file", arguments: { path: "n" } }],
    },
    {
      role: "user",
      origin: { from: "action", step: 2, action: "call_1" },
      parts: [{ type: "tool_result", call_id: "call_1", parts: [{ type: "text", text: "Milk" }] }],
    },
    { role: "user", origin: { from: "turn" }, parts: [{ type: "text", text: "Next." }] },
  ],
  params: { max_tokens: 1 },
};

test.each(Object.values(DIALECTS))(
  "$name: an origin on a message, a system block, or a part is not on the wire, and parse gives none back",
  (dialect) => {
    const originated = { ...ORIGINATED, dialect: dialect.name };
    const wire = dialect.render(originated);

    expect(wire).toStrictEqual(dialect.render(withoutOrigins(originated)));
    expect(JSON.stringify(wire)).not.toContain("origin");
    expect(JSON.stringify(dialect.parse(wire, HARNESS, HEAD))).not.toContain("origin");
  },
);

// An assistant whose text sits beside a call: chat renders the text as a bare content string and the call under
// tool_calls, responses as two items.
const MIXED: Request = {
  ...ORIGINATED,
  messages: [
    {
      role: "assistant",
      origin: { from: "step", step: 2 },
      parts: [
        { type: "text", text: "Reading.", origin: { from: "part", step: 2, part: 0 } },
        { type: "tool_call", id: "call_1", name: "read_file", arguments: { path: "n" } },
      ],
    },
    {
      role: "user",
      origin: { from: "step", step: 2 },
      parts: [
        { type: "tool_result", call_id: "call_1", parts: [{ type: "text", text: "Milk" }] },
        { type: "tool_result", call_id: "call_2", parts: [{ type: "text", text: "Eggs" }] },
      ],
    },
  ],
};
// A message of one text part the wire spells as a list, since the part keeps a provider key, and one of an image:
// a content list whole is the message's, never part 0's.
const LISTED: Request = {
  ...ORIGINATED,
  messages: [
    {
      role: "user",
      origin: { from: "step", step: 1 },
      parts: [{ type: "text", text: "Open notes.txt", extras: { type: "text" } }],
    },
    {
      role: "user",
      origin: { from: "step", step: 2 },
      parts: [{ type: "image", source: { kind: "url", url: "https://example.com/a.png" } }],
    },
  ],
};
// The one user text a Responses body spells as a bare `input` string, which the extras keep.
const BARE_INPUT: Request = {
  ...ORIGINATED,
  system: undefined,
  messages: [{ role: "user", origin: { from: "turn" }, parts: [{ type: "text", text: "hello" }] }],
  params: { extras: { input: "hello" } },
};

// Every path kind a wire diff can name, per dialect, and the neutral site it leads to: the system (one block, or
// chat's leading system message), a message key such as the role (the message alone), an indexed content part, a
// bare content string (the one content part, beside calls or not), a call under chat's tool_calls, a tool
// message's result by its content or its call id, the second of two results, and a bare string input.
const SITES: readonly [
  name: string,
  dialect: DialectName,
  request: Request,
  keys: (string | number)[],
  site: WireSite | undefined,
][] = [
  [
    "anthropic: the one system block",
    "anthropic",
    ORIGINATED,
    ["system"],
    { kind: "system", block: 0 },
  ],
  [
    "anthropic: the one system block with extras renders as a list, so the bare key is the whole",
    "anthropic",
    {
      ...ORIGINATED,
      system: [{ text: "Be brief.", extras: { cache_control: { type: "ephemeral" } } }],
    },
    ["system"],
    { kind: "system", block: undefined },
  ],
  [
    "anthropic: a message key",
    "anthropic",
    ORIGINATED,
    ["messages", 1, "role"],
    { kind: "message", message: 1 },
  ],
  [
    "anthropic: an indexed content part",
    "anthropic",
    ORIGINATED,
    ["messages", 0, "content", 1, "text"],
    { kind: "message", message: 0, part: 1 },
  ],
  [
    "anthropic: a bare content string",
    "anthropic",
    ORIGINATED,
    ["messages", 3, "content"],
    { kind: "message", message: 3, part: 0 },
  ],
  [
    "chat: the leading system message",
    "openai-chat",
    ORIGINATED,
    ["messages", 0, "content"],
    { kind: "system", block: 0 },
  ],
  [
    "chat: an indexed content part",
    "openai-chat",
    ORIGINATED,
    ["messages", 1, "content", 1, "text"],
    { kind: "message", message: 0, part: 1 },
  ],
  [
    "chat: a message key",
    "openai-chat",
    ORIGINATED,
    ["messages", 2, "role"],
    { kind: "message", message: 1 },
  ],
  [
    "chat: a call under tool_calls",
    "openai-chat",
    ORIGINATED,
    ["messages", 2, "tool_calls", 0, "function", "arguments"],
    { kind: "message", message: 1, part: 0 },
  ],
  [
    "chat: a tool message's content",
    "openai-chat",
    ORIGINATED,
    ["messages", 3, "content"],
    { kind: "message", message: 2, part: 0 },
  ],
  [
    "chat: a tool message's call id",
    "openai-chat",
    ORIGINATED,
    ["messages", 3, "tool_call_id"],
    { kind: "message", message: 2, part: 0 },
  ],
  [
    "chat: a bare content string beside calls is the text part",
    "openai-chat",
    MIXED,
    ["messages", 1, "content"],
    { kind: "message", message: 0, part: 0 },
  ],
  [
    "chat: the second of two results is its own tool message",
    "openai-chat",
    MIXED,
    ["messages", 3, "content"],
    { kind: "message", message: 1, part: 1 },
  ],
  [
    "chat: a content list of one listed text part, whole, is the message's",
    "openai-chat",
    LISTED,
    ["messages", 1, "content"],
    { kind: "message", message: 0 },
  ],
  [
    "chat: a content list of one image, whole, is the message's",
    "openai-chat",
    LISTED,
    ["messages", 2, "content"],
    { kind: "message", message: 1 },
  ],
  [
    "anthropic: a content list of one listed text part, whole, is the message's",
    "anthropic",
    LISTED,
    ["messages", 0, "content"],
    { kind: "message", message: 0 },
  ],
  [
    "responses: the instructions",
    "openai-responses",
    ORIGINATED,
    ["instructions"],
    { kind: "system", block: 0 },
  ],
  [
    "responses: an indexed content part",
    "openai-responses",
    ORIGINATED,
    ["input", 0, "content", 1, "text"],
    { kind: "message", message: 0, part: 1 },
  ],
  [
    "responses: a message item's key",
    "openai-responses",
    ORIGINATED,
    ["input", 0, "role"],
    { kind: "message", message: 0 },
  ],
  [
    "responses: a call item's key",
    "openai-responses",
    ORIGINATED,
    ["input", 1, "arguments"],
    { kind: "message", message: 1, part: 0 },
  ],
  [
    "responses: an output item's key",
    "openai-responses",
    ORIGINATED,
    ["input", 2, "output"],
    { kind: "message", message: 2, part: 0 },
  ],
  [
    "responses: a bare content string",
    "openai-responses",
    ORIGINATED,
    ["input", 3, "content"],
    { kind: "message", message: 3, part: 0 },
  ],
  [
    "responses: a bare string input",
    "openai-responses",
    BARE_INPUT,
    ["input"],
    { kind: "message", message: 0, part: 0 },
  ],
  [
    "responses: a content list of one listed text part, whole, is the message's",
    "openai-responses",
    LISTED,
    ["input", 0, "content"],
    { kind: "message", message: 0 },
  ],
  [
    "responses: a content list of one image, whole, is the message's",
    "openai-responses",
    LISTED,
    ["input", 1, "content"],
    { kind: "message", message: 1 },
  ],
];

// Paths no diff of the derived body can produce, so the existence check does not apply: a key outside the system
// and the messages, and an index past a list.
const ABSENT: readonly [name: string, dialect: DialectName, keys: (string | number)[]][] = [
  ["responses: a key outside the input", "openai-responses", ["model"]],
  ["anthropic: a system block past the list", "anthropic", ["system", 4]],
  ["anthropic: a part past the message's parts", "anthropic", ["messages", 0, "content", 5]],
  ["chat: a part past the message's parts", "openai-chat", ["messages", 1, "content", 5]],
  [
    "chat: a call past the message's calls",
    "openai-chat",
    ["messages", 2, "tool_calls", 5, "function", "arguments"],
  ],
  ["responses: a part past the item's parts", "openai-responses", ["input", 0, "content", 5]],
  ["chat: a message past the list", "openai-chat", ["messages", 9, "content"]],
  ["responses: an item past the list", "openai-responses", ["input", 9, "content"]],
];

// The value a path reaches in a body: a list by index, an object by key, never a character of a string.
function reached(body: unknown, keys: readonly (string | number)[]): unknown {
  const parent = keys.length === 0 ? undefined : getInUnsafe(body, keys.slice(0, -1));
  if (typeof parent === "string") return undefined;

  return getInUnsafe(body, keys);
}

test.each(SITES)("%s", (_name, name, given, keys, site) => {
  const dialect = DIALECTS[name];
  const request = { ...given, dialect: name };

  // The path is one the rendered body holds, so the table names paths a diff of that body can produce.
  expect(reached(dialect.render(request), keys)).toBeDefined();
  expect(dialect.sites(request)(keys)).toEqual(site);
});

test.each(ABSENT)("%s is nowhere", (_name, name, keys) => {
  expect(DIALECTS[name].sites(ORIGINATED)(keys)).toBeUndefined();
});
