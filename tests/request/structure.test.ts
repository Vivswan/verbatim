// What each provider's shape requires of a message list structurally, beyond its vocabulary: the pairing of calls
// and results, the placement of parts by turn and of system turns by their neighbours, ids made once, declarations
// standing behind their calls, and content that is never empty. Each rule is a checker over a rendered body, written
// from the provider's page apart from the translation, and every translated body (the pair fixtures, every fixture
// toward every other dialect, and the sweep below) must satisfy its target's checkers; the sweep pins, per class, the
// drops a translation makes to get there.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { DIALECTS } from "../../src/request/dialects.ts";
import type { DialectName, Part, Request, ToolCallPart } from "../../src/request/records.ts";
import { translate } from "../../src/request/translate.ts";
import { isJsonObject, type JsonObject, type JsonValue } from "../../src/shared/json.ts";
import { STORE_CAP } from "../helpers/host/constants.ts";
import { fixtures, HARNESS, HEAD, NAMES, pairFixture, REFUSED } from "./fixtures.ts";

setDefaultTimeout(STORE_CAP);

type Checker = (body: JsonObject) => string[];

const list = (value: JsonValue | undefined): JsonObject[] =>
  Array.isArray(value) ? value.filter(isJsonObject) : [];

const blocks = (message: JsonObject): JsonObject[] =>
  typeof message.content === "string"
    ? [{ type: "text", text: message.content }]
    : list(message.content);

const ofType = (items: readonly JsonObject[], type: string): JsonObject[] =>
  items.filter((item) => item.type === type);

// Anthropic: https://platform.claude.com/docs/en/agents-and-tools/tool-use/handle-tool-calls (results immediately
// after their calls, results first in that message, one result per call) and
// https://platform.claude.com/docs/en/build-with-claude/mid-conversation-system-messages (a system turn right after
// a user turn, ending the list or right before an assistant turn, text content alone).
const ANTHROPIC: readonly Checker[] = [
  (body) =>
    list(body.messages).flatMap((message, at, messages) => {
      if (message.role !== "assistant") return [];

      const calls = ofType(blocks(message), "tool_use").map((block) => block.id);
      if (calls.length === 0) return [];

      const next = messages[at + 1];
      const results = next?.role === "user" ? ofType(blocks(next), "tool_result") : [];
      const answered = results.map((block) => block.tool_use_id);
      const out = calls
        .filter((id) => answered.filter((other) => other === id).length !== 1)
        .map(
          (id) =>
            `messages[${at}]: tool_use ${String(id)} is not answered once in the next user message`,
        );
      if (new Set(calls).size !== calls.length) out.push(`messages[${at}]: a tool_use id repeats`);

      return out;
    }),
  (body) =>
    list(body.messages).flatMap((message, at, messages) => {
      if (message.role !== "user") return [];

      const content = blocks(message);
      const results = ofType(content, "tool_result");
      const first = content.findIndex((block) => block.type !== "tool_result");
      const late = results.some(
        (_block, index) => first !== -1 && content.indexOf(results[index] as JsonObject) > first,
      );
      const before = messages[at - 1];
      const calls =
        before?.role === "assistant"
          ? ofType(blocks(before), "tool_use").map((block) => block.id)
          : [];
      const out = results
        .filter((block) => !calls.includes(block.tool_use_id))
        .map(
          (block) =>
            `messages[${at}]: tool_result ${String(block.tool_use_id)} answers no tool_use of the message before`,
        );
      if (late) out.push(`messages[${at}]: a tool_result comes after other content`);
      if (new Set(results.map((block) => block.tool_use_id)).size !== results.length) {
        out.push(`messages[${at}]: a tool_result answers a call twice`);
      }

      return out;
    }),
  (body) =>
    list(body.messages).flatMap((message, at, messages) => {
      if (message.role !== "system") return [];

      let back = at - 1;
      while (messages[back]?.role === "system") back -= 1;
      const before = messages[back];
      const after = messages.slice(at + 1).find((other) => other.role !== "system");
      const opens = before !== undefined && before.role === "user";
      const closes = after === undefined || after.role === "assistant";
      const out = opens && closes ? [] : [`messages[${at}]: a system turn out of place`];
      if (blocks(message).some((block) => block.type !== "text")) {
        out.push(`messages[${at}]: a system turn with content beyond text`);
      }

      return out;
    }),
  (body) =>
    list(body.messages).flatMap((message, at) =>
      Array.isArray(message.content) && message.content.length === 0
        ? [`messages[${at}]: an empty content list`]
        : [],
    ),
  (body) =>
    list(body.messages).flatMap((message, at) => {
      const content = blocks(message);
      const out: string[] = [];
      if (message.role !== "assistant" && ofType(content, "tool_use").length > 0) {
        out.push(`messages[${at}]: a tool_use outside an assistant message`);
      }
      if (message.role !== "user" && ofType(content, "tool_result").length > 0) {
        out.push(`messages[${at}]: a tool_result outside a user message`);
      }

      return out;
    }),
];

// Chat Completions: the API's own errors ("messages with role 'tool' must be a response to a preceding message
// with 'tool_calls'", "An assistant message with 'tool_calls' must be followed by tool messages responding to each
// 'tool_call_id'"); https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create
// (content arrays of at least one part, images in user content alone).
const CHAT: readonly Checker[] = [
  (body) =>
    list(body.messages).flatMap((message, at, messages) => {
      if (message.role !== "assistant") return [];

      const calls = list(message.tool_calls).map((call) => call.id);
      if (calls.length === 0) return [];

      const following: JsonObject[] = [];
      for (const other of messages.slice(at + 1)) {
        if (other.role !== "tool") break;
        following.push(other);
      }
      const answered = following.map((other) => other.tool_call_id);
      const out = calls
        .filter((id) => answered.filter((other) => other === id).length !== 1)
        .map(
          (id) =>
            `messages[${at}]: tool call ${String(id)} is not answered once by the tool messages after`,
        );
      if (new Set(calls).size !== calls.length) out.push(`messages[${at}]: a tool call id repeats`);

      return out;
    }),
  (body) =>
    list(body.messages).flatMap((message, at, messages) => {
      if (message.role !== "tool") return [];

      let back = at - 1;
      while (messages[back]?.role === "tool") back -= 1;
      const calls = list(messages[back]?.tool_calls).map((call) => call.id);

      return calls.includes(message.tool_call_id)
        ? []
        : [
            `messages[${at}]: a tool message answering no tool call of the assistant message before`,
          ];
    }),
  (body) =>
    list(body.messages).flatMap((message, at) => {
      const out: string[] = [];
      if (Array.isArray(message.content) && message.content.length === 0) {
        out.push(`messages[${at}]: an empty content list`);
      }
      if (message.role !== "user" && ofType(list(message.content), "image_url").length > 0) {
        out.push(`messages[${at}]: an image outside a user message`);
      }

      return out;
    }),
];

// Responses: https://developers.openai.com/api/reference/resources/responses/methods/create (a function_call_output
// answers a function_call of the same input, or of the response previous_response_id names).
const RESPONSES: readonly Checker[] = [
  (body) => {
    // A previous response may hold the call an output answers, never the output a call of this input needs.
    const continued = typeof body.previous_response_id === "string";
    const items = list(body.input);
    const out: string[] = [];
    const claimed = new Set<number>();
    for (const [at, item] of items.entries()) {
      if (item.type === "function_call_output" && !continued) {
        const before = items.slice(0, at);
        if (!ofType(before, "function_call").some((call) => call.call_id === item.call_id)) {
          out.push(`input[${at}]: function_call_output answers no function_call before it`);
        }
      }
      if (item.type !== "function_call") continue;

      const answer = items.findIndex(
        (other, index) =>
          index > at &&
          other.type === "function_call_output" &&
          other.call_id === item.call_id &&
          !claimed.has(index),
      );
      if (answer === -1) {
        out.push(
          `input[${at}]: function_call ${String(item.call_id)} has no output of its own after it`,
        );
        continue;
      }
      claimed.add(answer);
    }

    return out;
  },
];

const CHECKERS: { readonly [N in DialectName]: readonly Checker[] } = {
  anthropic: ANTHROPIC,
  "openai-responses": RESPONSES,
  "openai-chat": CHAT,
};

// Anthropic reads consecutive same-role messages as one turn, so its checkers see them combined; an empty content
// list stays its own message, so the checker that refuses one still sees it.
function combined(body: JsonObject): JsonObject {
  const messages: JsonObject[] = [];
  for (const message of list(body.messages)) {
    const last = messages.at(-1);
    const content = blocks(message);
    const apart = last === undefined || last.role !== message.role || message.role === "system";
    if (apart || content.length === 0 || list(last.content).length === 0) {
      messages.push({ ...message, content });
      continue;
    }
    messages[messages.length - 1] = {
      ...last,
      content: [...list(last.content), ...blocks(message)],
    };
  }

  return { ...body, messages };
}

function violations(body: JsonObject, dialect: DialectName): string[] {
  const seen = dialect === "anthropic" ? combined(body) : body;

  return CHECKERS[dialect].flatMap((check) => check(seen));
}

// Whether a translated request stands toward `to`, by the checkers alone: rendered, and read back by the target.
function structured(translated: Request, to: DialectName): string[] {
  const body = DIALECTS[to].render(translated);
  DIALECTS[to].parse(body, HARNESS, HEAD);

  return violations(body, to);
}

// The checkers seen failing: each class's checker trips on a hand-written body that breaks its rule.
test("the checkers trip on bodies that break each rule, and pass the minimal bodies", () => {
  const anthropic = (messages: JsonValue[]): JsonObject => ({
    model: "m",
    max_tokens: 1,
    messages,
  });
  const chat = (messages: JsonValue[]): JsonObject => ({ model: "m", messages });
  const call = { type: "tool_use", id: "c", name: "n", input: {} };
  const result = { type: "tool_result", tool_use_id: "c", content: "A" };

  expect(violations(anthropic([{ role: "user", content: "hi" }]), "anthropic")).toEqual([]);
  expect(violations(anthropic([{ role: "assistant", content: [call] }]), "anthropic")).toHaveLength(
    1,
  );
  expect(
    violations(
      anthropic([
        { role: "assistant", content: [call] },
        { role: "user", content: [result, result] },
      ]),
      "anthropic",
    ),
  ).toHaveLength(2);
  expect(violations(anthropic([{ role: "user", content: [result] }]), "anthropic")).toHaveLength(1);
  expect(
    violations(
      anthropic([
        { role: "assistant", content: [call, call] },
        { role: "user", content: [result] },
      ]),
      "anthropic",
    ),
  ).toHaveLength(1);
  expect(
    violations(
      anthropic([
        { role: "user", content: [call] },
        { role: "user", content: "u" },
      ]),
      "anthropic",
    ),
  ).toHaveLength(1);
  expect(
    violations(
      anthropic([
        { role: "user", content: "u" },
        { role: "assistant", content: [call, result] },
        { role: "user", content: "u" },
      ]),
      "anthropic",
    ),
  ).toHaveLength(2);
  expect(
    violations(
      {
        model: "m",
        previous_response_id: "resp_1",
        input: [{ type: "function_call", call_id: "c", name: "n", arguments: "{}" }],
      },
      "openai-responses",
    ),
  ).toHaveLength(1);
  expect(
    violations(
      anthropic([
        { role: "user", content: [] },
        { role: "user", content: "u" },
      ]),
      "anthropic",
    ),
  ).toHaveLength(1);
  expect(
    violations(
      anthropic([
        { role: "assistant", content: [call] },
        { role: "user", content: [{ type: "text", text: "t" }, result] },
      ]),
      "anthropic",
    ),
  ).toHaveLength(1);
  expect(violations(anthropic([{ role: "system", content: "s" }]), "anthropic")).toHaveLength(1);
  expect(
    violations(
      anthropic([
        { role: "user", content: "u" },
        { role: "system", content: "s" },
        { role: "user", content: "u" },
      ]),
      "anthropic",
    ),
  ).toHaveLength(1);
  expect(violations(anthropic([{ role: "user", content: [] }]), "anthropic")).toHaveLength(1);
  expect(
    violations(
      anthropic([
        { role: "user", content: "u" },
        { role: "system", content: "s" },
        { role: "system", content: "t" },
        { role: "assistant", content: "a" },
        { role: "user", content: "u" },
      ]),
      "anthropic",
    ),
  ).toEqual([]);
  expect(
    violations(
      {
        model: "m",
        input: [
          { type: "function_call_output", call_id: "c", output: "A" },
          { type: "function_call", call_id: "c", name: "n", arguments: "{}" },
        ],
      },
      "openai-responses",
    ),
  ).toHaveLength(2);
  expect(
    violations(
      {
        model: "m",
        input: [
          { type: "function_call", call_id: "c", name: "n", arguments: "{}" },
          { type: "function_call", call_id: "c", name: "n", arguments: "{}" },
          { type: "function_call_output", call_id: "c", output: "A" },
        ],
      },
      "openai-responses",
    ),
  ).toHaveLength(1);
  expect(
    violations(
      anthropic([
        { role: "user", content: "u" },
        {
          role: "system",
          content: [{ type: "image", source: { type: "url", url: "https://example.com/a.png" } }],
        },
        { role: "assistant", content: "a" },
        { role: "user", content: "u" },
      ]),
      "anthropic",
    ),
  ).toHaveLength(1);
  expect(violations(chat([{ role: "user", content: [] }]), "openai-chat")).toHaveLength(1);
  expect(
    violations(
      chat([
        {
          role: "assistant",
          tool_calls: [
            { id: "c", type: "function", function: { name: "n", arguments: "{}" } },
            { id: "c", type: "function", function: { name: "n", arguments: "{}" } },
          ],
        },
        { role: "tool", tool_call_id: "c", content: "A" },
      ]),
      "openai-chat",
    ),
  ).toHaveLength(1);
  expect(violations(chat([{ role: "user", content: "hi" }]), "openai-chat")).toEqual([]);
  expect(
    violations(
      chat([
        {
          role: "assistant",
          tool_calls: [{ id: "c", type: "function", function: { name: "n", arguments: "{}" } }],
        },
      ]),
      "openai-chat",
    ),
  ).toHaveLength(1);
  expect(
    violations(chat([{ role: "tool", tool_call_id: "c", content: "A" }]), "openai-chat"),
  ).toHaveLength(1);
  expect(
    violations(
      chat([
        {
          role: "assistant",
          content: [{ type: "image_url", image_url: { url: "https://example.com/a.png" } }],
        },
      ]),
      "openai-chat",
    ),
  ).toHaveLength(1);
  expect(
    violations(
      { model: "m", input: [{ type: "function_call_output", call_id: "c", output: "A" }] },
      "openai-responses",
    ),
  ).toHaveLength(1);
});

describe.each(NAMES)("%s fixtures", (name) => {
  test.each(NAMES.filter((to) => to !== name))("translated to %s satisfy its checkers", (to) => {
    for (const [file, wire] of fixtures(name)) {
      const parsed = DIALECTS[name].parse(wire, HARNESS, HEAD);
      if (REFUSED[`${name}->${to}`]?.[file] !== undefined) continue;

      const body = DIALECTS[to].render(translate(parsed, to).request);

      expect([file, violations(body, to)]).toEqual([file, []]);
    }
  });

  test.each(NAMES.filter((to) => to !== name))(
    "the pair fixture toward %s satisfies its checkers",
    (to) => {
      expect(violations(pairFixture(name, to).target, to)).toEqual([]);
    },
  );
});

const call = (id: string, extras?: Record<string, JsonValue>): ToolCallPart => ({
  type: "tool_call",
  id,
  name: "n",
  arguments: {},
  ...(extras === undefined ? {} : { extras }),
});
const result = (call_id: string, text = "A"): Part => ({
  type: "tool_result",
  call_id,
  parts: [{ type: "text", text }],
});
const text = (value: string): Part => ({ type: "text", text: value });
const user = (...parts: Part[]) => ({ role: "user" as const, parts });
const assistant = (...parts: Part[]) => ({ role: "assistant" as const, parts });
const instruction = (role: string, ...parts: Part[]) => ({
  role: "user" as const,
  parts,
  extras: { role },
});

// A neutral request, stamped as a Responses one; the sweep restamps it per target, since the sweep's requests carry
// no dialect's spellings beyond a case's own and a stamp alone keeps a target from being its own source.
function request(messages: Request["messages"], rest: Partial<Request> = {}): Request {
  return {
    harness: HARNESS,
    dialect: "openai-responses",
    ...HEAD,
    model: "m",
    params: { max_tokens: 64 },
    messages,
    ...rest,
  };
}

interface Sweep {
  readonly name: string;
  readonly request: Request;
  /** The paths each target drops, in order; a target absent drops nothing. */
  readonly dropped: Partial<Record<DialectName, readonly string[]>>;
  /** The paths each target carries otherwise than given (a moved result, a respelled id), in order. */
  readonly mapped?: Partial<Record<DialectName, readonly string[]>>;
}

// One case per structural class, each translated to every other dialect: the drops and moves it takes to stand
// there, and that it then stands by the target's checkers.
const SWEEP: readonly Sweep[] = [
  {
    name: "a call answered later than the next message",
    request: request([
      user(text("hi")),
      assistant(call("c")),
      user(text("meanwhile")),
      assistant(text("ok")),
      user(result("c")),
      user(text("done")),
    ]),
    dropped: {},
    mapped: { anthropic: ["messages[4].parts[0]"], "openai-chat": ["messages[4].parts[0]"] },
  },
  {
    name: "results after text in the answering message",
    request: request([user(text("hi")), assistant(call("c")), user(text("see"), result("c"))]),
    dropped: {},
  },
  {
    name: "results spread over consecutive user messages",
    request: request([
      user(text("hi")),
      assistant(call("c"), call("d")),
      user(result("c")),
      user(result("d")),
    ]),
    dropped: {},
  },
  {
    name: "a result in a later user message after one carrying text",
    request: request([
      user(text("hi")),
      assistant(call("c"), call("d")),
      user(result("c"), text("note")),
      user(result("d")),
    ]),
    dropped: {},
    mapped: { "openai-chat": ["messages[3].parts[0]"] },
  },
  {
    name: "a second result for a call",
    request: request([
      user(text("hi")),
      assistant(call("c")),
      user(result("c"), result("c", "again")),
    ]),
    dropped: { anthropic: ["messages[2].parts[1]"], "openai-chat": ["messages[2].parts[1]"] },
  },
  {
    name: "a call id repeated in a turn",
    request: request([user(text("hi")), assistant(call("c"), call("c")), user(result("c"))]),
    dropped: {
      anthropic: ["messages[1].parts[1]"],
      "openai-chat": ["messages[1].parts[1]"],
      "openai-responses": ["messages[1].parts[1]"],
    },
  },
  {
    name: "a call no result answers",
    request: request([user(text("hi")), assistant(call("c")), user(text("more"))]),
    dropped: {
      anthropic: ["messages[1].parts[0]", "messages[1]"],
      "openai-chat": ["messages[1].parts[0]", "messages[1]"],
      "openai-responses": ["messages[1].parts[0]", "messages[1]"],
    },
  },
  {
    name: "a call in a user turn and a result in an assistant turn",
    request: request([user(text("hi"), call("c")), assistant(result("c")), user(text("more"))]),
    dropped: {
      anthropic: ["messages[0].parts[1]", "messages[1].parts[0]", "messages[1]"],
      "openai-chat": ["messages[0].parts[1]", "messages[1].parts[0]", "messages[1]"],
    },
  },
  {
    name: "a system turn right after an assistant turn",
    request: request([
      user(text("hi")),
      assistant(text("ok")),
      instruction("system", text("note")),
      user(text("more")),
    ]),
    dropped: { anthropic: ["messages[2]"] },
  },
  {
    name: "a system turn between a call and its result",
    request: request([
      user(text("hi")),
      assistant(call("c")),
      instruction("developer", text("note")),
      user(result("c")),
    ]),
    dropped: {},
    mapped: { anthropic: ["messages[3].parts[0]"], "openai-chat": ["messages[3].parts[0]"] },
  },
  {
    name: "an instruction turn made legal by the pairing's moves",
    request: request([
      user(text("hi")),
      assistant(call("c")),
      user(text("wait")),
      instruction("developer", text("keep")),
      user(result("c")),
      assistant(text("ok")),
      user(text("continue")),
    ]),
    dropped: {},
    mapped: { anthropic: ["messages[4].parts[0]"], "openai-chat": ["messages[4].parts[0]"] },
  },
  {
    name: "instruction turns opening the conversation",
    request: request([
      instruction("developer", text("rules")),
      instruction("system", text("more")),
      user(text("hi")),
    ]),
    dropped: {},
  },
  {
    name: "a call of a declaration the target cannot carry, by its qualifier",
    request: request(
      [user(text("hi")), assistant(call("c", { namespace: "crm" })), user(result("c"))],
      { tools: [{ type: "opaque", body: { type: "namespace", name: "crm", tools: [] } }] },
    ),
    dropped: {
      anthropic: [
        "tools[0]",
        "messages[1].parts[0]",
        "messages[1]",
        "messages[2].parts[0]",
        "messages[2]",
      ],
      "openai-chat": [
        "tools[0]",
        "messages[1].parts[0]",
        "messages[1]",
        "messages[2].parts[0]",
        "messages[2]",
      ],
      "openai-responses": ["tools[0]", "messages[1].parts[0].extras.namespace"],
    },
  },
  {
    name: "a removed opaque call sharing an earlier call's id",
    request: request([
      user(text("hi")),
      assistant(call("c")),
      user(result("c")),
      assistant({
        type: "opaque",
        body: { type: "custom_tool_call", call_id: "c", name: "x", input: "" },
      }),
      user(result("c", "B")),
    ]),
    dropped: {
      anthropic: ["messages[3].parts[0]", "messages[3]", "messages[4].parts[0]", "messages[4]"],
      "openai-chat": ["messages[3].parts[0]", "messages[3]", "messages[4].parts[0]", "messages[4]"],
      "openai-responses": ["messages[3].parts[0]", "messages[3]"],
    },
  },
  {
    name: "an empty message and an emptied result",
    request: request([
      user(),
      user(text("hi")),
      assistant(call("c")),
      user({
        type: "tool_result",
        call_id: "c",
        parts: [{ type: "image", source: { kind: "url", url: "https://example.com/a.png" } }],
      }),
    ]),
    dropped: {
      anthropic: ["messages[0]"],
      "openai-chat": ["messages[0]", "messages[3].parts[0].parts[0]"],
      "openai-responses": ["messages[0]"],
    },
  },
  {
    name: "an instruction turn carrying an image",
    request: request([
      user(text("hi")),
      instruction("developer", text("look"), {
        type: "image",
        source: { kind: "url", url: "https://example.com/a.png" },
      }),
      assistant(text("ok")),
      user(text("more")),
    ]),
    dropped: { anthropic: ["messages[1].parts[1]"], "openai-chat": ["messages[1].parts[1]"] },
  },
  {
    name: "an image in an assistant turn",
    request: request([
      user(text("hi")),
      assistant(text("see"), {
        type: "image",
        source: { kind: "url", url: "https://example.com/a.png" },
      }),
      user(text("more")),
    ]),
    dropped: {
      "openai-chat": ["messages[1].parts[1]"],
      "openai-responses": ["messages[1].parts[1]"],
    },
  },
  {
    name: "arguments whose object form holds a negative zero",
    request: request([
      user(text("hi")),
      assistant({ type: "tool_call", id: "c", name: "n", arguments: { n: -0 } }),
      user(result("c")),
    ]),
    dropped: {
      anthropic: ["messages[1].parts[0].arguments"],
      "openai-chat": ["messages[1].parts[0].arguments"],
      "openai-responses": ["messages[1].parts[0].arguments"],
    },
  },
  {
    name: "a text of whitespace alone",
    request: request([user(text("hi"), text("  ")), assistant(text("ok")), user(text("more"))]),
    dropped: { anthropic: ["messages[0].parts[1]"] },
  },
  {
    name: "a tool choice and parallel calls with no tool standing",
    request: request([user(text("hi"))], {
      tools: [{ type: "opaque", body: { type: "web_search_preview" } }],
      params: { max_tokens: 64, extras: { tool_choice: "auto", parallel_tool_calls: false } },
    }),
    dropped: {
      anthropic: ["params.extras.tool_choice", "params.extras.parallel_tool_calls", "tools[0]"],
      "openai-chat": ["params.extras.tool_choice", "params.extras.parallel_tool_calls", "tools[0]"],
      "openai-responses": [
        "params.extras.tool_choice",
        "params.extras.parallel_tool_calls",
        "tools[0]",
      ],
    },
  },
  {
    name: "a call id outside the target's letters or length",
    request: request([
      user(text("hi")),
      assistant(call("call:one"), call(`x${"y".repeat(70)}`)),
      user(result("call:one"), result(`x${"y".repeat(70)}`)),
    ]),
    dropped: {},
    mapped: {
      anthropic: ["messages[1].parts[0]"],
      "openai-responses": ["messages[1].parts[1]"],
    },
  },
  {
    name: "a call id reused by a later call, each answered by the result after it",
    request: request([
      user(text("hi")),
      assistant(call("c")),
      user(result("c", "A")),
      assistant(call("c")),
      user(result("c", "B")),
    ]),
    dropped: {},
  },
  {
    name: "a call and its result in one assistant message",
    request: request([user(text("hi")), assistant(call("c"), result("c")), user(text("more"))]),
    dropped: {
      anthropic: ["messages[1].parts[1]", "messages[1].parts[0]", "messages[1]"],
      "openai-chat": ["messages[1].parts[1]", "messages[1].parts[0]", "messages[1]"],
    },
  },
  {
    name: "a text of whitespace alone inside a tool result",
    request: request([
      user(text("hi")),
      assistant(call("c")),
      user({
        type: "tool_result",
        call_id: "c",
        parts: [
          { type: "text", text: " " },
          { type: "text", text: "ok" },
        ],
      }),
    ]),
    dropped: { anthropic: ["messages[2].parts[0].parts[0]"] },
  },
];

for (const { name, request: stamped, dropped, mapped } of SWEEP) {
  describe(name, () => {
    for (const to of NAMES) {
      test(`toward ${to} drops and maps as pinned, then stands`, () => {
        const given: Request = {
          ...stamped,
          dialect: to === "openai-responses" ? "openai-chat" : "openai-responses",
        };
        const translated = translate(given, to);

        expect(translated.dropped.map((entry) => entry.path)).toEqual([...(dropped[to] ?? [])]);
        expect(translated.mapped.map((entry) => entry.path)).toEqual([...(mapped?.[to] ?? [])]);
        expect(structured(translated.request, to)).toEqual([]);
      });
    }
  });
}

test("the renaming refuses two ids the target's letters no longer tell apart", () => {
  const given = request([
    user(text("hi")),
    assistant(call("a:b"), call("a.b")),
    user(result("a:b"), result("a.b")),
  ]);

  expect(() => translate(given, "anthropic")).toThrow(
    'the anthropic shape cannot tell the call ids "a:b" and "a.b" apart, both "a_b" in its letters',
  );
});

test("anthropic refuses a conversation ending with an assistant turn, naming the message whose part stands", () => {
  const given = request([user(text("hi")), assistant(text("ok"))]);

  expect(() => translate(given, "anthropic")).toThrow(
    "the anthropic shape refuses a conversation ending with an assistant turn, which messages[1] is",
  );
  expect(translate(given, "openai-chat").dropped).toEqual([]);

  // The unanswered call's message goes, so the run it merged into is the text's message.
  const emptied = DIALECTS["openai-responses"].parse(
    {
      model: "m",
      max_output_tokens: 16,
      input: [
        { role: "user", content: "hi" },
        { type: "function_call", call_id: "c", name: "n", arguments: "{}" },
        { role: "assistant", content: "ok" },
      ],
    },
    HARNESS,
    HEAD,
  );

  expect(() => translate(emptied, "anthropic")).toThrow(
    "the anthropic shape refuses a conversation ending with an assistant turn, which messages[2] is",
  );
});
