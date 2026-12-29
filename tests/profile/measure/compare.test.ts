// The comparison is the derived_exact decision and the `request --check` exit code: a difference inside an unstable
// span counted as a gap would turn derived off for noise, a difference outside one not counted would serve a wrong
// request as exact, a wall clock the harness stamps into a message counted though the two runs showed it vary
// would keep a harness inexact for ever, a provider spelling lost between the neutral form and the wire would
// pass as equal, and a gap kind named wrongly would send the user to the wrong rule.
import { expect, test } from "bun:test";
import { variedParts } from "../../../src/profile/build/build.ts";
import { compareRequests } from "../../../src/profile/measure/compare.ts";
import type { FilledPrompt } from "../../../src/profile/measure/slots.ts";
import { spanNamer } from "../../../src/profile/measure/unstable.ts";
import { DIALECTS } from "../../../src/request/dialects.ts";
import type { Dialect, Request } from "../../../src/request/records.ts";
import type { JsonObject } from "../../../src/shared/json.ts";

const ANTHROPIC = DIALECTS.anthropic;
const PROMPT: FilledPrompt = { text: "Session abc. Be brief.", unstable: [{ start: 8, end: 11 }] };
const DERIVED: Request = {
  harness: { name: "example", version: "1.0.0" },
  model: "probe-model",
  system: [{ text: "Session abc. Be brief." }],
  tools: [{ type: "function", name: "read_file", parameters: { type: "object" } }],
  messages: [{ role: "user", parts: [{ type: "text", text: "Say hello." }] }],
  params: { max_tokens: 1024 },
};
// The two probe runs differed in the seconds alone; the spans are what the build makes of them with a plug-in whose
// grammar owns the whole clock, built from the production classifier.
const CLOCK = /\d{2}:\d{2}:\d{2}/g;
const clockNaming = { unstableSpan: spanNamer([{ pattern: CLOCK, kind: "stamp" }]) };
const RUN_ONE = stamped("The current local time is 10:00:07. Say hello.");
const RUN_TWO = stamped("The current local time is 10:00:12. Say hello.");
const STAMP = variedParts(
  clockNaming,
  { request: RUN_ONE, values: {} },
  { request: RUN_TWO, values: {} },
);

// The live side as the recorder gives it: the body the harness sent, and the request the dialect parses from it.
// A harness that stamps the wall clock into the turn: the derived stamp is this run's, the live one the harness's.
function stamped(text: string): Request {
  return {
    ...DERIVED,
    messages: [{ role: "user", parts: [{ type: "text", text }] }],
  };
}

function body(request: Request, dialect: Dialect = ANTHROPIC): { request: Request; body: string } {
  const wire = dialect.render(request);

  return { request: dialect.parse(wire, request.harness), body: JSON.stringify(wire) };
}

test("equal requests leave nothing, and so does a live prompt that differs only inside the unstable span", () => {
  const varied = { ...DERIVED, system: [{ text: "Session 9f3e71. Be brief." }] };

  expect(compareRequests(DERIVED, body(DERIVED), PROMPT, ANTHROPIC, [])).toEqual({
    entries: [],
    gaps: [],
    report: "",
  });
  expect(compareRequests(DERIVED, body(varied), PROMPT, ANTHROPIC, []).gaps).toEqual([]);
});

test("the recorder's harness attribution is not on the wire and never a gap", () => {
  const attributed = { ...DERIVED, harness: { name: "example", version: "recorded" } };

  expect(compareRequests(DERIVED, body(attributed), PROMPT, ANTHROPIC, []).entries).toEqual([]);
});

test("a prompt that differs outside the span is one system gap, reported as its changed line", () => {
  const changed = { ...DERIVED, system: [{ text: "Session abc. Be terse." }] };

  const remainder = compareRequests(DERIVED, body(changed), PROMPT, ANTHROPIC, []);

  expect(remainder.gaps).toEqual([{ kind: "system", note: "derived differs from live at system" }]);
  expect(remainder.report).toContain("--- system\tderived\n+++ system\tlive\n");
  expect(remainder.report).toContain(
    "-Session abc. Be brief.\n\\ No newline at end of file\n+Session abc. Be terse.\n",
  );
});

test("a provider spelling kept in an extra is on the wire and counts", () => {
  const spelled = {
    ...DERIVED,
    messages: [
      {
        role: "user" as const,
        parts: [
          {
            type: "text" as const,
            text: "Say hello.",
            extras: { type: "text" },
          },
        ],
      },
    ],
  };

  const remainder = compareRequests(DERIVED, body(spelled), PROMPT, ANTHROPIC, []);

  expect(remainder.gaps).toEqual([
    { kind: "messages", note: "derived differs from live at messages[0].content" },
  ]);
});

test("a user message that repeats a piece of the prompt is compared as it is", () => {
  const prompt = { text: "Session abc.", unstable: [{ start: 8, end: 11 }] };
  const derived = {
    ...DERIVED,
    system: [{ text: "Session abc." }],
    messages: [{ role: "user" as const, parts: [{ type: "text" as const, text: "abc" }] }],
  };
  const live = {
    ...derived,
    system: [{ text: "Session xyz." }],
    messages: [{ role: "user" as const, parts: [{ type: "text" as const, text: "changed" }] }],
  };

  expect(
    compareRequests(derived, body(live), prompt, ANTHROPIC, []).gaps.map((gap) => gap.kind),
  ).toEqual(["messages"]);
});

test("an insertion the second run made at either edge of the prompt is honored", () => {
  const trailing = { text: "fixed", unstable: [{ start: 5, end: 5 }] };
  const leading = { text: "fixed", unstable: [{ start: 0, end: 0 }] };
  const derived = { ...DERIVED, system: [{ text: "fixed" }] };
  const after = body({ ...derived, system: [{ text: "fixed extra" }] });
  const before = body({ ...derived, system: [{ text: "extra fixed" }] });

  expect(compareRequests(derived, after, trailing, ANTHROPIC, []).gaps).toEqual([]);
  expect(compareRequests(derived, before, leading, ANTHROPIC, []).gaps).toEqual([]);
  expect(
    compareRequests(derived, before, trailing, ANTHROPIC, []).gaps.map((gap) => gap.kind),
  ).toEqual(["system"]);
});

test("block boundaries count where the wire has them: the same text split differently is a system gap", () => {
  const derived = { ...DERIVED, system: [{ text: "a" }, { text: "b\n\nc" }] };
  const split = { ...DERIVED, system: [{ text: "a\n\nb" }, { text: "c" }] };
  const prompt = { text: "a\n\nb\n\nc", unstable: [] };

  const remainder = compareRequests(derived, body(split), prompt, ANTHROPIC, []);

  expect(remainder.gaps.map((gap) => gap.kind)).toEqual(["system"]);
});

test("where the wire joins the blocks into one string, an unstable span inside one block still aligns", () => {
  const responses = DIALECTS["openai-responses"];
  const prompt = { text: "id abc", unstable: [{ start: 3, end: 6 }] };
  const derived = { ...DERIVED, system: [{ text: "head" }, { text: "id abc" }] };
  const live = { ...DERIVED, system: [{ text: "head" }, { text: "id xyz" }] };

  expect(compareRequests(derived, body(live, responses), prompt, responses, []).entries).toEqual(
    [],
  );
});

test("a block equal to the prompt before the prompt itself does not take the alignment from it", () => {
  const prompt = { text: "id abc", unstable: [{ start: 3, end: 6 }] };
  const derived = { ...DERIVED, system: [{ text: "id abc" }, { text: "id abc" }] };
  const promptVaries = { ...DERIVED, system: [{ text: "id abc" }, { text: "id xyz" }] };
  const bothDrift = { ...DERIVED, system: [{ text: "id xyz" }, { text: "id xyz" }] };

  expect(compareRequests(derived, body(promptVaries), prompt, ANTHROPIC, []).gaps).toEqual([]);
  expect(
    compareRequests(derived, body(bothDrift), prompt, ANTHROPIC, []).gaps.map((gap) => gap.kind),
  ).toEqual(["system"]);
});

test("where the wire joins the blocks into one string, the split does not count", () => {
  const responses = DIALECTS["openai-responses"];
  const derived = { ...DERIVED, system: [{ text: "a" }, { text: "b\n\nc" }] };
  const split = { ...DERIVED, system: [{ text: "a\n\nb" }, { text: "c" }] };
  const prompt = { text: "a\n\nb\n\nc", unstable: [] };

  expect(compareRequests(derived, body(split, responses), prompt, responses, []).entries).toEqual(
    [],
  );
});

test("an unstable span inside one block of several aligns that block alone", () => {
  const prompt = { text: "Fixed.\n\nSession abc.\n\nTail.", unstable: [{ start: 16, end: 19 }] };
  const derived = {
    ...DERIVED,
    system: [{ text: "Fixed." }, { text: "Session abc." }, { text: "Tail." }],
  };
  const varied = {
    ...DERIVED,
    system: [{ text: "Fixed." }, { text: "Session 9f3e71." }, { text: "Tail." }],
  };
  const moved = {
    ...DERIVED,
    system: [{ text: "Fixed.\n\nSession 9f3e71." }, { text: "Tail." }, { text: "" }],
  };

  expect(compareRequests(derived, body(varied), prompt, ANTHROPIC, []).gaps).toEqual([]);
  expect(
    compareRequests(derived, body(moved), prompt, ANTHROPIC, []).gaps.map((gap) => gap.kind),
  ).toEqual(["system"]);
});

test("a chat system message that keeps a content list with cache_control aligns inside the list", () => {
  const chat = DIALECTS["openai-chat"];
  const content = (text: string) => [{ type: "text", text, cache_control: { type: "ephemeral" } }];
  const derived = {
    ...DERIVED,
    system: [
      { text: "Session abc. Be brief.", extras: { content: content("Session abc. Be brief.") } },
    ],
  };
  const varied = {
    ...DERIVED,
    system: [
      {
        text: "Session 9f3e71. Be brief.",
        extras: { content: content("Session 9f3e71. Be brief.") },
      },
    ],
  };
  const bare = { ...DERIVED, system: [{ text: "Session 9f3e71. Be brief." }] };

  expect(compareRequests(derived, body(varied, chat), PROMPT, chat, []).entries).toEqual([]);
  expect(
    compareRequests(derived, body(bare, chat), PROMPT, chat, []).gaps.map((gap) => gap.kind),
  ).toEqual(["messages"]);
});

test("a span touching a block's edge does not open that edge: drift in the next block is a gap", () => {
  const prompt = { text: "optional\n\nFIXED", unstable: [{ start: 0, end: 10 }] };
  const derived = { ...DERIVED, system: [{ text: "optional" }, { text: "FIXED" }] };
  const live = { ...DERIVED, system: [{ text: "optional" }, { text: "CORRUPTED_PREFIX_FIXED" }] };

  expect(
    compareRequests(derived, body(live), prompt, ANTHROPIC, []).gaps.map((gap) => gap.kind),
  ).toEqual(["system"]);
});

test("only the system blocks are aligned: an empty prompt, an echoing user message, and an extra stay compared", () => {
  const empty = { text: "", unstable: [{ start: 0, end: 0 }] };
  const noSystem = {
    ...DERIVED,
    system: undefined,
    messages: [{ role: "user" as const, parts: [{ type: "text" as const, text: "" }] }],
  };
  const noSystemLive = {
    ...noSystem,
    messages: [{ role: "user" as const, parts: [{ type: "text" as const, text: "DIFFERENT" }] }],
  };
  const echo = {
    ...DERIVED,
    messages: [{ role: "user" as const, parts: [{ type: "text" as const, text: "Session abc." }] }],
  };
  const echoLive = {
    ...echo,
    messages: [
      { role: "user" as const, parts: [{ type: "text" as const, text: "Session WRONG." }] },
    ],
  };
  const textPrompt = { text: "Session text.", unstable: [{ start: 8, end: 12 }] };
  const spelled = {
    ...DERIVED,
    system: [{ text: "Session text.", extras: { cache_control: { type: "text" } } }],
  };
  const spelledLive = {
    ...DERIVED,
    system: [{ text: "Session text.", extras: { cache_control: { type: "BOGUS" } } }],
  };

  expect(
    compareRequests(noSystem, body(noSystemLive), empty, ANTHROPIC, []).gaps.map((gap) => gap.kind),
  ).toEqual(["messages"]);
  expect(
    compareRequests(echo, body(echoLive), PROMPT, ANTHROPIC, []).gaps.map((gap) => gap.kind),
  ).toEqual(["messages"]);
  expect(
    compareRequests(spelled, body(spelledLive), textPrompt, ANTHROPIC, []).gaps.map(
      (gap) => gap.kind,
    ),
  ).toEqual(["system"]);
});

test("a prompt with no text aligns nothing, so drift in a preface is reported", () => {
  const empty = { text: "", unstable: [{ start: 0, end: 0 }] };
  const derived = { ...DERIVED, system: [{ text: "Fixed preface." }] };
  const live = { ...DERIVED, system: [{ text: "CORRUPTED Fixed preface." }] };

  expect(
    compareRequests(derived, body(live), empty, ANTHROPIC, []).gaps.map((gap) => gap.kind),
  ).toEqual(["system"]);
});

test("two blocks with one text are told apart by their offsets", () => {
  const prompt = { text: "fixed\n\nfixed", unstable: [{ start: 7, end: 12 }] };
  const derived = { ...DERIVED, system: [{ text: "fixed" }, { text: "fixed" }] };
  const secondVaries = { ...DERIVED, system: [{ text: "fixed" }, { text: "different" }] };
  const firstVaries = { ...DERIVED, system: [{ text: "different" }, { text: "fixed" }] };

  expect(compareRequests(derived, body(secondVaries), prompt, ANTHROPIC, []).gaps).toEqual([]);
  expect(
    compareRequests(derived, body(firstVaries), prompt, ANTHROPIC, []).gaps.map((gap) => gap.kind),
  ).toEqual(["system"]);
});

test("a prompt the derive put text before or after, in its own block or the same one, is found by its offset", () => {
  const ownBlock = {
    ...DERIVED,
    system: [{ text: "Preface." }, { text: "Session abc. Be brief." }],
  };
  const ownBlockLive = {
    ...DERIVED,
    system: [{ text: "Preface." }, { text: "Session 9f3e71. Be brief." }],
  };
  const sameBlock = { ...DERIVED, system: [{ text: "Preface. Session abc. Be brief. Coda." }] };
  const sameBlockLive = {
    ...DERIVED,
    system: [{ text: "Preface. Session 9f3e71. Be brief. Coda." }],
  };
  const prefaceDrift = {
    ...DERIVED,
    system: [{ text: "PREFACE. Session 9f3e71. Be brief. Coda." }],
  };

  expect(compareRequests(ownBlock, body(ownBlockLive), PROMPT, ANTHROPIC, []).gaps).toEqual([]);
  expect(compareRequests(sameBlock, body(sameBlockLive), PROMPT, ANTHROPIC, []).gaps).toEqual([]);
  expect(
    compareRequests(sameBlock, body(prefaceDrift), PROMPT, ANTHROPIC, []).gaps.map(
      (gap) => gap.kind,
    ),
  ).toEqual(["system"]);
});

test("a chat content list of several items is recognized by the dialect's join and aligned item by item", () => {
  const chat = DIALECTS["openai-chat"];
  const prompt = { text: "Fixed.\n\nSession abc.", unstable: [{ start: 16, end: 19 }] };
  const list = (second: string): JsonObject[] => [
    { type: "text", text: "Fixed." },
    { type: "text", text: second, cache_control: { type: "ephemeral" } },
  ];
  const derived = {
    ...DERIVED,
    system: [{ text: "Fixed.\n\nSession abc.", extras: { content: list("Session abc.") } }],
  };
  const live = {
    ...DERIVED,
    system: [{ text: "Fixed.\n\nSession 9f3e71.", extras: { content: list("Session 9f3e71.") } }],
  };

  expect(compareRequests(derived, body(live, chat), prompt, chat, []).entries).toEqual([]);
});

test.each([
  ["anthropic with no max_tokens", "anthropic", { ...DERIVED, params: {} }, "max_tokens"],
  ["anthropic with no messages", "anthropic", { ...DERIVED, messages: undefined }, "messages"],
  [
    "chat with neither system nor messages",
    "openai-chat",
    { ...DERIVED, system: undefined, messages: undefined },
    "messages",
  ],
] as const)(
  "a derived request the dialect refuses, %s, is a remainder on the named key, never a throw",
  (_name, name, derived, key) => {
    const dialect = DIALECTS[name];

    const remainder = compareRequests(derived, body(DERIVED, dialect), PROMPT, dialect, []);

    expect(remainder.entries.map((entry) => entry.path)).toEqual([key]);
    expect(remainder.gaps).toEqual([
      {
        kind: key,
        note: expect.stringMatching(/^the dialect refused the derived request: request body: /),
      },
    ]);
    expect(remainder.report).toMatch(/^request body: /);
  },
);

test.each([
  [
    "chat with an image in an assistant message",
    "openai-chat",
    {
      ...DERIVED,
      messages: [
        {
          role: "assistant" as const,
          parts: [
            {
              type: "image" as const,
              source: { kind: "url" as const, url: "https://example.com/a.png" },
            },
          ],
        },
      ],
    },
  ],
  [
    "responses with another provider's opaque part",
    "openai-responses",
    {
      ...DERIVED,
      messages: [
        {
          role: "user" as const,
          parts: [
            {
              type: "opaque" as const,
              body: { type: "server_tool_use", id: "x" },
              slot: "content",
            },
          ],
        },
      ],
    },
  ],
] as const)(
  "a derived request the dialect cannot render, %s, is a remainder on the body with nothing on the derived side",
  (_name, name, derived) => {
    const dialect = DIALECTS[name];
    const live = body(DERIVED, dialect);

    const remainder = compareRequests(derived, live, PROMPT, dialect, []);

    expect(remainder.entries).toEqual([
      { keys: [], path: "body", before: undefined, after: JSON.parse(live.body) },
    ]);
    expect(remainder.gaps.map((gap) => gap.kind)).toEqual(["body"]);
    expect(remainder.report).toMatch(/^(chat|responses): a \w+ part has no place in /);
  },
);

test("a refusal that names no key of the live body is the body's, with both wires in the entry", () => {
  const refusing: Dialect = {
    ...ANTHROPIC,
    parse: () => {
      throw new Error("request body: expected an object");
    },
  };
  const live = body(DERIVED);

  const remainder = compareRequests(DERIVED, live, PROMPT, refusing, []);

  expect(remainder.entries).toEqual([
    { keys: [], path: "body", before: ANTHROPIC.render(DERIVED), after: JSON.parse(live.body) },
  ]);
  expect(remainder.gaps).toEqual([
    {
      kind: "body",
      note: "the dialect refused the derived request: request body: expected an object",
    },
  ]);
});

test("differences elsewhere are one gap per top-level wire key, with the leaf paths in the note", () => {
  const other: Request = {
    ...DERIVED,
    model: "other-model",
    tools: [
      { type: "function", name: "read_file", description: "Read.", parameters: { type: "object" } },
    ],
    messages: [{ role: "user", parts: [{ type: "text", text: "Say hello!" }] }],
    params: { max_tokens: 2048, stream: true },
  };

  const remainder = compareRequests(DERIVED, body(other), PROMPT, ANTHROPIC, []);

  expect(remainder.gaps).toEqual([
    { kind: "max_tokens", note: "derived differs from live at max_tokens" },
    { kind: "messages", note: "derived differs from live at messages[0].content" },
    { kind: "model", note: "derived differs from live at model" },
    { kind: "stream", note: "derived differs from live at stream" },
    { kind: "tools", note: "derived differs from live at tools[0].description" },
  ]);
});

test("the two runs' seconds alone varied, and the span the build keeps is the whole clock", () => {
  expect(STAMP).toEqual([
    {
      message: 0,
      part: 0,
      unstable: [{ start: 26, end: 34 }],
      named: [{ start: 26, end: 34, kind: "stamp" }],
    },
  ]);
});

test.each([
  {
    case: "a derive stamping another second aligns inside the span and leaves nothing",
    derived: stamped("The current local time is 10:00:00. Say hello."),
    parts: STAMP,
    gaps: [],
  },
  {
    case: "a derive stamping another minute aligns too, since the span is the whole clock the plug-in owns",
    derived: stamped("The current local time is 11:30:00. Say hello."),
    parts: STAMP,
    gaps: [],
  },
  {
    case: "the same stamp with no span known is a messages gap: the control",
    derived: stamped("The current local time is 10:00:00. Say hello."),
    parts: [],
    gaps: [{ kind: "messages", note: "derived differs from live at messages[0].content" }],
  },
  {
    case: "drift outside the span is a messages gap, the span notwithstanding",
    derived: stamped("The current local time is 10:00:00. Say hi."),
    parts: STAMP,
    gaps: [{ kind: "messages", note: "derived differs from live at messages[0].content" }],
  },
])("$case", ({ derived, parts, gaps }) => {
  expect(compareRequests(derived, body(RUN_ONE), PROMPT, ANTHROPIC, parts).gaps).toEqual(gaps);
});

test("a span on a tool result part aligns nothing: only a text part takes the live text", () => {
  const result = {
    type: "tool_result" as const,
    call_id: "call_1",
    parts: [{ type: "text" as const, text: "ok at 10:00:07" }],
  };
  const withResult = (text: string): Request => ({
    ...DERIVED,
    messages: [
      {
        role: "user",
        parts: [{ type: "text", text: "The current local time is 10:00:07. Say hello." }, result],
      },
      { role: "user", parts: [{ type: "text", text }, result] },
    ],
  });
  const derived = withResult("Again at 10:00:07.");
  const live = withResult("Again at 10:00:12.");
  const onText = [{ message: 1, part: 0, unstable: [{ start: 15, end: 17 }] }];
  const onResult = [{ message: 1, part: 1, unstable: [{ start: 15, end: 17 }] }];

  expect(compareRequests(derived, body(live), PROMPT, ANTHROPIC, onText).gaps).toEqual([]);
  expect(compareRequests(derived, body(live), PROMPT, ANTHROPIC, onResult).gaps).toEqual([
    { kind: "messages", note: "derived differs from live at messages[1].content[0].text" },
  ]);
});
