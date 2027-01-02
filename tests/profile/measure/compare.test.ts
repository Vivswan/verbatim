// The comparison is the derived_exact decision and the `request --check` exit code: a difference inside an unstable
// span counted as a gap would turn derived off for noise, a difference outside one not counted would serve a wrong
// request as exact, a wall clock the harness stamps into a message counted though the two runs showed it vary
// would keep a harness inexact for ever, a provider spelling lost between the neutral form and the wire would
// pass as equal, a gap kind named wrongly would send the user to the wrong rule, and a leaf the launcher's own run
// decides counted as drift would fail every check of a session the launcher cannot speak for.
import { expect, setDefaultTimeout, test } from "bun:test";
import type { TrajectoryWithSteps } from "../../../src/atif/document/records.ts";
import type { Owned } from "../../../src/harnesses/contract/records/records.ts";
import {
  type Alignment,
  alignRequest,
  checkedRequest,
  compareRequests,
  printMap,
  type SetAside,
  withinReordered,
} from "../../../src/profile/measure/compare.ts";
import type { FilledPrompt } from "../../../src/profile/measure/slots.ts";
import { spanNamer } from "../../../src/profile/measure/unstable.ts";
import { agentStep, toolAction, userStep } from "../../../src/profile/probe/suite/util.ts";
import type { UnstableMessage } from "../../../src/profile/store/records.ts";
import { DIALECTS } from "../../../src/request/dialects.ts";
import type {
  Dialect,
  Message,
  NamedSpan,
  Origin,
  Part,
  Request,
  ResultOrders,
  SystemBlock,
  ToolResultPart,
} from "../../../src/request/records.ts";
import type { JsonObject, JsonValue } from "../../../src/shared/json.ts";
import { STORE_CAP } from "../../helpers/host/constants.ts";

setDefaultTimeout(STORE_CAP);

const ANTHROPIC = DIALECTS.anthropic;
// A derived request no derive named: the report's headers stay bare, which is what these cases pin.
const UNPLACED: Alignment = { system: [], messages: [], parts: [] };
const PROMPT: FilledPrompt = { text: "Session abc. Be brief.", unstable: [{ start: 8, end: 11 }] };
const DERIVED: Request = {
  harness: { name: "example", version: "1.0.0" },
  dialect: "anthropic",
  query: "",
  headers: {},
  model: "probe-model",
  system: [{ text: "Session abc. Be brief." }],
  tools: [{ type: "function", name: "read_file", parameters: { type: "object" } }],
  messages: [{ role: "user", parts: [{ type: "text", text: "Say hello." }] }],
  params: { max_tokens: 1024 },
};
// Three hand-written tools the list cases build their derived and live lists from.
const READ_TOOL = { type: "function", name: "read_file", parameters: { type: "object" } } as const;
const WRITE_TOOL = {
  type: "function",
  name: "write_file",
  parameters: { type: "object" },
} as const;
const LIST_TOOL = {
  type: "function",
  name: "list_files",
  parameters: { type: "object" },
} as const;

// The two probe runs differed in the seconds alone; the spans are what the build makes of them with a plug-in whose
// grammar owns the whole clock, built from the production classifier.
const CLOCK = /\d{2}:\d{2}:\d{2}/g;
const clockNaming = { unstableSpan: spanNamer([{ pattern: CLOCK, kind: "stamp" }]) };
const NONE = { unstableSpan: spanNamer([]) };
const NOTHING: SetAside = { unstable: { paths: [], namer: NONE }, owned: [], history: "resumed" };
const RUN_ONE = stamped("The current local time is 10:00:07. Say hello.");
// The leaf the build keeps once two runs stamped different seconds there: the user text, which the dialect renders
// as the message's content.
const STAMP = ["body.messages[0].content"];

// The live side as the recorder gives it: the body the harness sent, and the request the dialect parses from it.
// A harness that stamps the wall clock into the turn: the derived stamp is this run's, the live one the harness's.
function stamped(text: string): Request {
  return {
    ...DERIVED,
    messages: [{ role: "user", parts: [{ type: "text", text }] }],
  };
}

function body(request: Request, dialect: Dialect = ANTHROPIC): { request: Request; body: string } {
  const wire = dialect.render({ ...request, dialect: dialect.name });

  return { request: dialect.parse(wire, request.harness, request), body: JSON.stringify(wire) };
}

// The head is compared beside the body: a header the derived request lacks or spells otherwise, or another query,
// is a leaf of its own kind, placed behind no step; a header the two runs showed vary (a request id the grammar
// owns) is set aside as a body's varying leaf is, and a difference beside the owned token is not.
test("a header or the query that differs is a remainder of its own kind with no step, and a header inside an owned token is the harness's own", () => {
  const sent = {
    ...DERIVED,
    query: "beta=true",
    headers: { "anthropic-version": "2023-06-01", "anthropic-beta": "example-beta-2026-01-01" },
  };
  const derived = { ...sent, headers: { "anthropic-version": "2023-06-01" } };
  const queried = { ...sent, query: "" };

  expect(compareRequests(sent, body(sent), PROMPT, ANTHROPIC, NOTHING, UNPLACED).entries).toEqual(
    [],
  );
  const remainder = compareRequests(derived, body(sent), PROMPT, ANTHROPIC, NOTHING, UNPLACED);
  expect(remainder.entries).toEqual([
    {
      keys: ["headers", "anthropic-beta"],
      path: "headers.anthropic-beta",
      before: undefined,
      after: "example-beta-2026-01-01",
    },
  ]);
  expect(remainder.gaps).toEqual([
    { kind: "headers", note: "derived differs from live at headers.anthropic-beta" },
  ]);
  expect(remainder.report).toContain(
    "--- headers.anthropic-beta\tderived\n+++ headers.anthropic-beta\tlive\n",
  );
  expect(compareRequests(queried, body(sent), PROMPT, ANTHROPIC, NOTHING, UNPLACED).gaps).toEqual([
    { kind: "query", note: "derived differs from live at query" },
  ]);

  const minted = (id: string, prefix = "req="): Request => ({
    ...sent,
    headers: { ...sent.headers, "x-request-id": `${prefix}${id}` },
  });
  const owned: SetAside = {
    ...NOTHING,
    unstable: { paths: ["headers.x-request-id"], namer: clockNaming },
  };
  expect(
    compareRequests(
      minted("10:00:07"),
      body(minted("10:00:12")),
      PROMPT,
      ANTHROPIC,
      owned,
      UNPLACED,
    ).entries,
  ).toEqual([]);
  expect(
    compareRequests(
      minted("10:00:07"),
      body(minted("10:00:12", "Req=")),
      PROMPT,
      ANTHROPIC,
      owned,
      UNPLACED,
    ).gaps.map((gap) => gap.kind),
  ).toEqual(["headers"]);
  expect(
    compareRequests(
      minted("10:00:07"),
      body(minted("10:00:12")),
      PROMPT,
      ANTHROPIC,
      NOTHING,
      UNPLACED,
    ).gaps.map((gap) => gap.kind),
  ).toEqual(["headers"]);
});

test("equal requests leave nothing, and so does a live prompt that differs only inside the unstable span", () => {
  const varied = { ...DERIVED, system: [{ text: "Session 9f3e71. Be brief." }] };

  expect(compareRequests(DERIVED, body(DERIVED), PROMPT, ANTHROPIC, NOTHING, UNPLACED)).toEqual({
    entries: [],
    gaps: [],
    launcherOwned: [],
    lifted: [],
    report: "",
  });
  expect(compareRequests(DERIVED, body(varied), PROMPT, ANTHROPIC, NOTHING, UNPLACED).gaps).toEqual(
    [],
  );
});

test("the recorder's harness attribution is not on the wire and never a gap", () => {
  const attributed = { ...DERIVED, harness: { name: "example", version: "recorded" } };

  expect(
    compareRequests(DERIVED, body(attributed), PROMPT, ANTHROPIC, NOTHING, UNPLACED).entries,
  ).toEqual([]);
});

test("a prompt that differs outside the span is one system gap, reported as its changed line", () => {
  const changed = { ...DERIVED, system: [{ text: "Session abc. Be terse." }] };

  const remainder = compareRequests(DERIVED, body(changed), PROMPT, ANTHROPIC, NOTHING, UNPLACED);

  expect(remainder.gaps).toEqual([
    { kind: "system", note: "derived differs from live at body.system" },
  ]);
  expect(remainder.report).toContain("--- body.system\tderived\n+++ body.system\tlive\n");
  expect(remainder.report).toContain(
    "-Session abc. Be brief.\n\\ No newline at end of file\n+Session abc. Be terse.\n",
  );
});

// A plug-in whose launcher rewrites the entrypoint member of a JSON string leaf: the token's grammar on the one
// leaf, as the Claude Code plug-in declares it.
const ENTRYPOINT: Owned = {
  owner: "launcher",
  kind: "entrypoint",
  paths: ["body.metadata.user_id"],
  pattern: /"cc_entrypoint":"[^"]*"/g,
};
const LAUNCHER: SetAside = {
  ...NOTHING,
  owned: [{ owner: "home", kind: "tools", paths: ["body.tools"] }, ENTRYPOINT],
};

function withUserId(request: Request, member: Record<string, string>): Request {
  return {
    ...request,
    params: { ...request.params, extras: { metadata: { user_id: JSON.stringify(member) } } },
  };
}

test("a leaf the launcher owns, differing inside its token alone, is set aside by class and named at the report's end; a difference past the token, under a home class, or at an undeclared leaf stays drift", () => {
  const stored = withUserId(DERIVED, { session_id: "s1", cc_entrypoint: "cli" });
  const headless = withUserId(DERIVED, { session_id: "s1", cc_entrypoint: "sdk-cli" });
  const anotherSession = withUserId(DERIVED, { session_id: "s2", cc_entrypoint: "sdk-cli" });
  const anotherTool = {
    ...headless,
    tools: [{ type: "function" as const, name: "write_file", parameters: { type: "object" } }],
  };
  const owned = compareRequests(stored, body(headless), PROMPT, ANTHROPIC, LAUNCHER, UNPLACED);

  expect(owned).toEqual({
    entries: [],
    gaps: [],
    launcherOwned: [{ kind: "entrypoint", path: "body.metadata.user_id" }],
    lifted: [],
    report: "launcher-owned: entrypoint at body.metadata.user_id\n",
  });
  expect(compareRequests(stored, body(stored), PROMPT, ANTHROPIC, LAUNCHER, UNPLACED)).toEqual({
    entries: [],
    gaps: [],
    launcherOwned: [],
    lifted: [],
    report: "",
  });

  const past = compareRequests(stored, body(anotherSession), PROMPT, ANTHROPIC, LAUNCHER, UNPLACED);
  expect(past.gaps).toEqual([
    { kind: "metadata", note: "derived differs from live at body.metadata.user_id" },
  ]);
  expect(past.launcherOwned).toEqual([]);
  expect(past.report).not.toContain("launcher-owned");

  const beside = compareRequests(stored, body(anotherTool), PROMPT, ANTHROPIC, LAUNCHER, UNPLACED);
  expect(beside.gaps.map((gap) => gap.kind)).toEqual(["tools"]);
  expect(beside.launcherOwned).toEqual([{ kind: "entrypoint", path: "body.metadata.user_id" }]);
  expect(beside.report.endsWith("launcher-owned: entrypoint at body.metadata.user_id\n")).toBe(
    true,
  );

  expect(
    compareRequests(stored, body(headless), PROMPT, ANTHROPIC, NOTHING, UNPLACED).gaps.map(
      (gap) => gap.kind,
    ),
  ).toEqual(["metadata"]);

  // The declaration active, its token on a leaf it does not declare: the path, not the token, gates the set-aside.
  const elsewhere = compareRequests(
    stamped('Say hello. "cc_entrypoint":"cli"'),
    body(stamped('Say hello. "cc_entrypoint":"sdk-cli"')),
    PROMPT,
    ANTHROPIC,
    LAUNCHER,
    UNPLACED,
  );
  expect(elsewhere.gaps.map((gap) => gap.kind)).toEqual(["messages"]);
  expect(elsewhere.launcherOwned).toEqual([]);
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

  const remainder = compareRequests(DERIVED, body(spelled), PROMPT, ANTHROPIC, NOTHING, UNPLACED);

  expect(remainder.gaps).toEqual([
    { kind: "messages", note: "derived differs from live at body.messages[0].content" },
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
    compareRequests(derived, body(live), prompt, ANTHROPIC, NOTHING, UNPLACED).gaps.map(
      (gap) => gap.kind,
    ),
  ).toEqual(["messages"]);
});

test("an insertion the second run made at either edge of the prompt is honored", () => {
  const trailing = { text: "fixed", unstable: [{ start: 5, end: 5 }] };
  const leading = { text: "fixed", unstable: [{ start: 0, end: 0 }] };
  const derived = { ...DERIVED, system: [{ text: "fixed" }] };
  const after = body({ ...derived, system: [{ text: "fixed extra" }] });
  const before = body({ ...derived, system: [{ text: "extra fixed" }] });

  expect(compareRequests(derived, after, trailing, ANTHROPIC, NOTHING, UNPLACED).gaps).toEqual([]);
  expect(compareRequests(derived, before, leading, ANTHROPIC, NOTHING, UNPLACED).gaps).toEqual([]);
  expect(
    compareRequests(derived, before, trailing, ANTHROPIC, NOTHING, UNPLACED).gaps.map(
      (gap) => gap.kind,
    ),
  ).toEqual(["system"]);
});

test("block boundaries count where the wire has them: the same text split differently is a system gap", () => {
  const derived = { ...DERIVED, system: [{ text: "a" }, { text: "b\n\nc" }] };
  const split = { ...DERIVED, system: [{ text: "a\n\nb" }, { text: "c" }] };
  const prompt = { text: "a\n\nb\n\nc", unstable: [] };

  const remainder = compareRequests(derived, body(split), prompt, ANTHROPIC, NOTHING, UNPLACED);

  expect(remainder.gaps.map((gap) => gap.kind)).toEqual(["system"]);
});

test("where the wire joins the blocks into one string, an unstable span inside one block still aligns", () => {
  const responses = DIALECTS["openai-responses"];
  const prompt = { text: "id abc", unstable: [{ start: 3, end: 6 }] };
  const spoken = { ...DERIVED, dialect: responses.name };
  const derived = { ...spoken, system: [{ text: "head" }, { text: "id abc" }] };
  const live = { ...spoken, system: [{ text: "head" }, { text: "id xyz" }] };

  expect(
    compareRequests(derived, body(live, responses), prompt, responses, NOTHING, UNPLACED).entries,
  ).toEqual([]);
});

test("a block equal to the prompt before the prompt itself does not take the alignment from it", () => {
  const prompt = { text: "id abc", unstable: [{ start: 3, end: 6 }] };
  const derived = { ...DERIVED, system: [{ text: "id abc" }, { text: "id abc" }] };
  const promptVaries = { ...DERIVED, system: [{ text: "id abc" }, { text: "id xyz" }] };
  const bothDrift = { ...DERIVED, system: [{ text: "id xyz" }, { text: "id xyz" }] };

  expect(
    compareRequests(derived, body(promptVaries), prompt, ANTHROPIC, NOTHING, UNPLACED).gaps,
  ).toEqual([]);
  expect(
    compareRequests(derived, body(bothDrift), prompt, ANTHROPIC, NOTHING, UNPLACED).gaps.map(
      (gap) => gap.kind,
    ),
  ).toEqual(["system"]);
});

test("where the wire joins the blocks into one string, the split does not count", () => {
  const responses = DIALECTS["openai-responses"];
  const derived = { ...DERIVED, system: [{ text: "a" }, { text: "b\n\nc" }] };
  const split = { ...DERIVED, system: [{ text: "a\n\nb" }, { text: "c" }] };
  const prompt = { text: "a\n\nb\n\nc", unstable: [] };

  expect(
    compareRequests(
      { ...derived, dialect: responses.name },
      body(split, responses),
      prompt,
      responses,
      NOTHING,
      UNPLACED,
    ).entries,
  ).toEqual([]);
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

  expect(compareRequests(derived, body(varied), prompt, ANTHROPIC, NOTHING, UNPLACED).gaps).toEqual(
    [],
  );
  expect(
    compareRequests(derived, body(moved), prompt, ANTHROPIC, NOTHING, UNPLACED).gaps.map(
      (gap) => gap.kind,
    ),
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

  expect(
    compareRequests(
      { ...derived, dialect: chat.name },
      body(varied, chat),
      PROMPT,
      chat,
      NOTHING,
      UNPLACED,
    ).entries,
  ).toEqual([]);
  expect(
    compareRequests(
      { ...derived, dialect: chat.name },
      body(bare, chat),
      PROMPT,
      chat,
      NOTHING,
      UNPLACED,
    ).gaps.map((gap) => gap.kind),
  ).toEqual(["messages"]);
});

test("a span touching a block's edge does not open that edge: drift in the next block is a gap", () => {
  const prompt = { text: "optional\n\nFIXED", unstable: [{ start: 0, end: 10 }] };
  const derived = { ...DERIVED, system: [{ text: "optional" }, { text: "FIXED" }] };
  const live = { ...DERIVED, system: [{ text: "optional" }, { text: "CORRUPTED_PREFIX_FIXED" }] };

  expect(
    compareRequests(derived, body(live), prompt, ANTHROPIC, NOTHING, UNPLACED).gaps.map(
      (gap) => gap.kind,
    ),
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
    compareRequests(noSystem, body(noSystemLive), empty, ANTHROPIC, NOTHING, UNPLACED).gaps.map(
      (gap) => gap.kind,
    ),
  ).toEqual(["messages"]);
  expect(
    compareRequests(echo, body(echoLive), PROMPT, ANTHROPIC, NOTHING, UNPLACED).gaps.map(
      (gap) => gap.kind,
    ),
  ).toEqual(["messages"]);
  expect(
    compareRequests(spelled, body(spelledLive), textPrompt, ANTHROPIC, NOTHING, UNPLACED).gaps.map(
      (gap) => gap.kind,
    ),
  ).toEqual(["system"]);
});

test("a prompt with no text aligns nothing, so drift in a preface is reported", () => {
  const empty = { text: "", unstable: [{ start: 0, end: 0 }] };
  const derived = { ...DERIVED, system: [{ text: "Fixed preface." }] };
  const live = { ...DERIVED, system: [{ text: "CORRUPTED Fixed preface." }] };

  expect(
    compareRequests(derived, body(live), empty, ANTHROPIC, NOTHING, UNPLACED).gaps.map(
      (gap) => gap.kind,
    ),
  ).toEqual(["system"]);
});

test("two blocks with one text are told apart by their offsets", () => {
  const prompt = { text: "fixed\n\nfixed", unstable: [{ start: 7, end: 12 }] };
  const derived = { ...DERIVED, system: [{ text: "fixed" }, { text: "fixed" }] };
  const secondVaries = { ...DERIVED, system: [{ text: "fixed" }, { text: "different" }] };
  const firstVaries = { ...DERIVED, system: [{ text: "different" }, { text: "fixed" }] };

  expect(
    compareRequests(derived, body(secondVaries), prompt, ANTHROPIC, NOTHING, UNPLACED).gaps,
  ).toEqual([]);
  expect(
    compareRequests(derived, body(firstVaries), prompt, ANTHROPIC, NOTHING, UNPLACED).gaps.map(
      (gap) => gap.kind,
    ),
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

  expect(
    compareRequests(ownBlock, body(ownBlockLive), PROMPT, ANTHROPIC, NOTHING, UNPLACED).gaps,
  ).toEqual([]);
  expect(
    compareRequests(sameBlock, body(sameBlockLive), PROMPT, ANTHROPIC, NOTHING, UNPLACED).gaps,
  ).toEqual([]);
  expect(
    compareRequests(sameBlock, body(prefaceDrift), PROMPT, ANTHROPIC, NOTHING, UNPLACED).gaps.map(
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

  expect(
    compareRequests(
      { ...derived, dialect: chat.name },
      body(live, chat),
      prompt,
      chat,
      NOTHING,
      UNPLACED,
    ).entries,
  ).toEqual([]);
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

    const remainder = compareRequests(
      { ...derived, dialect: name },
      body(DERIVED, dialect),
      PROMPT,
      dialect,
      NOTHING,
      UNPLACED,
    );

    expect(remainder.entries.map((entry) => entry.path)).toEqual([`body.${key}`]);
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

    const remainder = compareRequests(
      { ...derived, dialect: name },
      live,
      PROMPT,
      dialect,
      NOTHING,
      UNPLACED,
    );

    expect(remainder.entries).toEqual([
      { keys: ["body"], path: "body", before: undefined, after: JSON.parse(live.body) },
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

  const remainder = compareRequests(DERIVED, live, PROMPT, refusing, NOTHING, UNPLACED);

  expect(remainder.entries).toEqual([
    {
      keys: ["body"],
      path: "body",
      before: ANTHROPIC.render(DERIVED),
      after: JSON.parse(live.body),
    },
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

  const remainder = compareRequests(DERIVED, body(other), PROMPT, ANTHROPIC, NOTHING, UNPLACED);

  expect(remainder.gaps).toEqual([
    { kind: "max_tokens", note: "derived differs from live at body.max_tokens" },
    { kind: "messages", note: "derived differs from live at body.messages[0].content" },
    { kind: "model", note: "derived differs from live at body.model" },
    { kind: "stream", note: "derived differs from live at body.stream" },
    { kind: "tools", note: "derived differs from live at body.tools[0].description" },
  ]);
});

// A list the live side made longer is read item by item: the tool it alone holds is one leaf at its own index,
// headed as the live side's, where the whole list printed as text showed both lists around it; a key the live side
// alone holds inside a tool both hold stays a leaf of that tool, headed bare.
test("a tool only the live list holds is its own leaf headed as live only, and a live-only key inside a shared tool keeps its bare heading", () => {
  const live: Request = {
    ...DERIVED,
    tools: [{ ...READ_TOOL, description: "Read." }, WRITE_TOOL],
  };

  const remainder = compareRequests(DERIVED, body(live), PROMPT, ANTHROPIC, NOTHING, UNPLACED);

  expect(remainder.entries.map((entry) => [entry.path, entry.before === undefined])).toEqual([
    ["body.tools[0].description", true],
    ["body.tools[1]", true],
  ]);
  expect(remainder.gaps).toEqual([
    {
      kind: "tools",
      note: "derived differs from live at body.tools[0].description, body.tools[1]",
    },
  ]);
  expect(remainder.report.split("\n").filter((line) => line.startsWith("--- "))).toEqual([
    "--- body.tools[0].description\tderived",
    "--- body.tools[1] (live only)\tderived",
  ]);
});

// A changed tool the live list shifted by inserting one before it: the two header lines name each side's own path,
// and the gap note names the live path beside the derived one, so a reader finds the changed leaf on both bodies.
test("a changed item shifted by an insertion heads the derived path on one line and the live path on the other, the note naming both", () => {
  const derived: Request = {
    ...DERIVED,
    tools: [READ_TOOL, { ...WRITE_TOOL, description: "Write." }],
  };
  const live: Request = {
    ...DERIVED,
    tools: [LIST_TOOL, READ_TOOL, { ...WRITE_TOOL, description: "Write a file." }],
  };

  const remainder = compareRequests(derived, body(live), PROMPT, ANTHROPIC, NOTHING, UNPLACED);

  expect(
    remainder.report
      .split("\n")
      .filter((line) => line.startsWith("--- ") || line.startsWith("+++ ")),
  ).toEqual([
    "--- body.tools[0] (live only)\tderived",
    "+++ body.tools[0] (live only)\tlive",
    "--- body.tools[1].description\tderived",
    "+++ body.tools[2].description\tlive",
  ]);
  expect(remainder.gaps).toEqual([
    {
      kind: "tools",
      note: "derived differs from live at body.tools[0], body.tools[1].description (live body.tools[2].description)",
    },
  ]);
});

test.each([
  {
    case: "a derive stamping another second in a known leaf aligns and leaves nothing",
    derived: stamped("The current local time is 10:00:00. Say hello."),
    leaves: STAMP,
    gaps: [],
  },
  {
    case: "a derive stamping another minute aligns too, since the grammar owns the whole clock",
    derived: stamped("The current local time is 11:30:00. Say hello."),
    leaves: STAMP,
    gaps: [],
  },
  {
    case: "the same stamp with no leaf known is a messages gap: the control",
    derived: stamped("The current local time is 10:00:00. Say hello."),
    leaves: [],
    gaps: [{ kind: "messages", note: "derived differs from live at body.messages[0].content" }],
  },
  {
    case: "drift outside the clock is a messages gap, the leaf notwithstanding",
    derived: stamped("The current local time is 10:00:00. Say hi."),
    leaves: STAMP,
    gaps: [{ kind: "messages", note: "derived differs from live at body.messages[0].content" }],
  },
  {
    case: "a word where the live has a clock is a gap in a known leaf: the grammar must own both sides",
    derived: stamped("The current local time is noon. Say hello."),
    leaves: STAMP,
    gaps: [{ kind: "messages", note: "derived differs from live at body.messages[0].content" }],
  },
  {
    case: "a difference beside an equal clock shows, the leaf known",
    derived: stamped("The current local time is 10:00:07. Say goodbye."),
    leaves: STAMP,
    gaps: [{ kind: "messages", note: "derived differs from live at body.messages[0].content" }],
  },
  {
    case: "a clock and a word apart: the clock is set aside and the word still shows",
    derived: stamped("The current local time is 00:00:00. Say goodbye."),
    leaves: STAMP,
    gaps: [{ kind: "messages", note: "derived differs from live at body.messages[0].content" }],
  },
])("$case", ({ derived, leaves, gaps }) => {
  expect(
    compareRequests(
      derived,
      body(RUN_ONE),
      PROMPT,
      ANTHROPIC,
      { unstable: { paths: leaves, namer: clockNaming }, owned: [], history: "resumed" },
      UNPLACED,
    ).gaps,
  ).toEqual(gaps);
});

test("a grammar that owns nothing sets nothing aside, the leaf known: the control for the namer's part", () => {
  const derived = stamped("The current local time is 00:00:00. Say hello.");

  expect(
    compareRequests(
      derived,
      body(RUN_ONE),
      PROMPT,
      ANTHROPIC,
      { unstable: { paths: STAMP, namer: NONE }, owned: [], history: "resumed" },
      UNPLACED,
    ).gaps,
  ).toEqual([{ kind: "messages", note: "derived differs from live at body.messages[0].content" }]);
});

test("a leaf aligns at its own path alone: a pattern on the result's text leaves the message text's difference standing", () => {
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
  const onText = ["body.messages[*].content[0].text"];
  const onResult = ["body.messages[1].content[1].content[0].text"];

  expect(
    compareRequests(
      derived,
      body(live),
      PROMPT,
      ANTHROPIC,
      { unstable: { paths: onText, namer: clockNaming }, owned: [], history: "resumed" },
      UNPLACED,
    ).gaps,
  ).toEqual([]);
  expect(
    compareRequests(
      derived,
      body(live),
      PROMPT,
      ANTHROPIC,
      { unstable: { paths: onResult, namer: clockNaming }, owned: [], history: "resumed" },
      UNPLACED,
    ).gaps,
  ).toEqual([
    { kind: "messages", note: "derived differs from live at body.messages[1].content[0].text" },
  ]);
});

// A trajectory of three steps, the middle one calling a tool, as the suite builds them; the fourth is a compaction
// whose summary restarts the history.
const TRAJECTORY: TrajectoryWithSteps = {
  type: "trajectory",
  trajectory_id: "t",
  trajectory: { agent: { name: "a" } },
  steps: [
    userStep("Open notes.txt"),
    agentStep("Reading.", [toolAction("call_1", "read_file", { path: "notes.txt" }, "Milk")]),
    agentStep("It says Milk."),
  ],
};
const COMPACTED: TrajectoryWithSteps = {
  ...TRAJECTORY,
  steps: [
    ...TRAJECTORY.steps,
    { source: "system", compaction: { summary: "They read notes.txt." } },
    userStep("And now?"),
  ],
};
const CALL: Message = {
  role: "assistant",
  parts: [
    { type: "text", text: "Reading." },
    { type: "tool_call", id: "call_1", name: "read_file", arguments: { path: "notes.txt" } },
  ],
};
const RESULT: Message = {
  role: "user",
  parts: [{ type: "tool_result", call_id: "call_1", parts: [{ type: "text", text: "Milk" }] }],
};
// What the harness sent, read off the wire: no message names an origin.
const LIVE: Request = {
  ...DERIVED,
  messages: [
    { role: "user", parts: [{ type: "text", text: "Open notes.txt" }] },
    CALL,
    RESULT,
    { role: "assistant", parts: [{ type: "text", text: "It says Milk." }] },
    { role: "user", parts: [{ type: "text", text: "Next." }] },
  ],
};

test("a request read off the wire is placed by the action ids and the order: every step named, the turn's text nowhere, no part with a place of its own", () => {
  expect(alignRequest(LIVE, TRAJECTORY)).toEqual({
    system: [undefined],
    messages: [
      { from: "step", step: 1 },
      { from: "step", step: 2 },
      { from: "action", step: 2, action: "call_1" },
      { from: "step", step: 3 },
      undefined,
    ],
    parts: [[undefined], [undefined, undefined], [undefined], [undefined], [undefined]],
  });
});

test("a derived request is placed by the origins it names, which also move the order on for what names none", () => {
  const derived: Request = {
    ...LIVE,
    system: [{ text: "Session abc. Be brief.", origin: { from: "prompt" } }],
    messages: [
      {
        role: "user",
        parts: [{ type: "text", text: "Open notes.txt" }],
        origin: { from: "step", step: 1 },
      },
      { ...CALL, origin: { from: "step", step: 2 } },
      { ...RESULT, origin: { from: "action", step: 2, action: "call_1" } },
      { role: "assistant", parts: [{ type: "text", text: "It says Milk." }] },
      { role: "user", parts: [{ type: "text", text: "Next." }], origin: { from: "turn" } },
    ],
  };

  expect(alignRequest(derived, TRAJECTORY)).toMatchObject({
    system: [{ from: "prompt" }],
    messages: [
      { from: "step", step: 1 },
      { from: "step", step: 2 },
      { from: "action", step: 2, action: "call_1" },
      { from: "step", step: 3 },
      { from: "turn" },
    ],
  });
});

test("a compaction that names the steps it replaced keeps the others before it: a message with the user's role takes a harness step that comes next, the retained user step its own, the summary the compaction's", () => {
  const ranged: TrajectoryWithSteps = {
    ...TRAJECTORY,
    steps: [
      { source: "system", content: [{ type: "text", text: "<environment_context/>" }] },
      userStep("First question."),
      agentStep("First answer."),
      {
        source: "system",
        compaction: { summary: "They asked once.", step_id_start: 3, step_id_end: 3 },
      },
      userStep("Second question."),
      agentStep("Second answer."),
    ],
  };
  const live: Request = {
    ...DERIVED,
    messages: [
      { role: "user", parts: [{ type: "text", text: "<environment_context/>" }] },
      { role: "user", parts: [{ type: "text", text: "First question." }] },
      { role: "user", parts: [{ type: "text", text: "They asked once." }] },
      { role: "user", parts: [{ type: "text", text: "Second question." }] },
      { role: "assistant", parts: [{ type: "text", text: "Second answer." }] },
    ],
  };

  expect(alignRequest(live, ranged).messages).toEqual([
    { from: "step", step: 1 },
    { from: "step", step: 2 },
    { from: "step", step: 4 },
    { from: "step", step: 5 },
    { from: "step", step: 6 },
  ]);
});

test("every compaction's range is passed over, so two retained summaries take their own compaction steps", () => {
  const twice: TrajectoryWithSteps = {
    ...TRAJECTORY,
    steps: [
      userStep("First."),
      agentStep("One."),
      {
        source: "system",
        compaction: { summary: "They said first.", step_id_start: 1, step_id_end: 2 },
      },
      userStep("Second."),
      agentStep("Two."),
      {
        source: "system",
        compaction: { summary: "They said second.", step_id_start: 4, step_id_end: 5 },
      },
    ],
  };
  const live: Request = {
    ...DERIVED,
    messages: [
      { role: "user", parts: [{ type: "text", text: "They said first." }] },
      { role: "user", parts: [{ type: "text", text: "They said second." }] },
      { role: "user", parts: [{ type: "text", text: "Next." }] },
    ],
  };

  expect(alignRequest(live, twice).messages).toEqual([
    { from: "step", step: 3 },
    { from: "step", step: 6 },
    undefined,
  ]);
});

test("a compaction's boundary decides what it replaced: an append keeps the steps before it, a truncate drops its range summary or not, and a range not before the compaction is refused", () => {
  const steps = [userStep("First."), agentStep("One."), userStep("Second."), agentStep("Two.")];
  const live = (texts: readonly string[]): Request => ({
    ...DERIVED,
    messages: texts.map((text) => ({ role: "user", parts: [{ type: "text", text }] })),
  });
  const appended: TrajectoryWithSteps = {
    ...TRAJECTORY,
    steps: [
      ...steps,
      { source: "system", compaction: { summary: "All so far.", boundary: "append" } },
    ],
  };
  const truncated: TrajectoryWithSteps = {
    ...TRAJECTORY,
    steps: [
      ...steps.slice(0, 2),
      { source: "system", compaction: { boundary: "truncate", step_id_start: 1, step_id_end: 2 } },
      ...steps.slice(2),
    ],
  };
  const inverted: TrajectoryWithSteps = {
    ...TRAJECTORY,
    steps: [
      ...steps,
      { source: "system", compaction: { summary: "x", step_id_start: 4, step_id_end: 2 } },
    ],
  };
  const beyond: TrajectoryWithSteps = {
    ...TRAJECTORY,
    steps: [
      ...steps,
      { source: "system", compaction: { summary: "x", step_id_start: 1, step_id_end: 5 } },
    ],
  };

  const appendedHalf: TrajectoryWithSteps = {
    ...TRAJECTORY,
    steps: [
      ...steps,
      { source: "system", compaction: { summary: "x", boundary: "append", step_id_start: 1 } },
    ],
  };

  expect(alignRequest(live(["First.", "Second.", "All so far."]), appended).messages).toEqual([
    { from: "step", step: 1 },
    { from: "step", step: 3 },
    { from: "step", step: 5 },
  ]);
  expect(() => alignRequest(live(["x"]), appendedHalf)).toThrow("names steps 1 to none");
  expect(alignRequest(live(["Second."]), truncated).messages).toEqual([{ from: "step", step: 4 }]);
  expect(() => alignRequest(live(["x"]), inverted)).toThrow("names steps 4 to 2");
  expect(() => alignRequest(live(["x"]), beyond)).toThrow("names steps 1 to 5");
});

test("a compaction's range is judged whatever its summary: a range-less one at the first step replaces nothing, a summary-less replace drops its range, a range named by one end alone is refused", () => {
  const live = (texts: readonly string[]): Request => ({
    ...DERIVED,
    messages: texts.map((text) => ({ role: "user", parts: [{ type: "text", text }] })),
  });
  const opening: TrajectoryWithSteps = {
    ...TRAJECTORY,
    steps: [
      { source: "system", compaction: { summary: "Earlier." } },
      userStep("Now?"),
      agentStep("Yes."),
    ],
  };
  const summaryless: TrajectoryWithSteps = {
    ...TRAJECTORY,
    steps: [
      userStep("First."),
      { source: "system", compaction: { boundary: "replace", step_id_start: 1, step_id_end: 1 } },
      userStep("Second."),
    ],
  };
  const halved: TrajectoryWithSteps = {
    ...TRAJECTORY,
    steps: [
      userStep("First."),
      { source: "system", compaction: { summary: "x", step_id_start: 1 } },
    ],
  };

  expect(alignRequest(live(["Earlier.", "Now?"]), opening).messages).toEqual([
    { from: "step", step: 1 },
    { from: "step", step: 2 },
  ]);
  expect(alignRequest(live(["Second."]), summaryless).messages).toEqual([
    { from: "step", step: 3 },
  ]);
  expect(() => alignRequest(live(["x"]), halved)).toThrow("names steps 1 to none");
});

test("after a compaction that names no range the history restarts at its summary, so the first user text is the compaction's and the steps before it stay unnamed", () => {
  const live: Request = {
    ...DERIVED,
    messages: [
      { role: "user", parts: [{ type: "text", text: "They read notes.txt." }] },
      { role: "user", parts: [{ type: "text", text: "And now?" }] },
      { role: "user", parts: [{ type: "text", text: "Next." }] },
    ],
  };

  expect(alignRequest(live, COMPACTED).messages).toEqual([
    { from: "step", step: 4 },
    { from: "step", step: 5 },
    undefined,
  ]);
});

test("the report heads each leaf with its place: a message's step, a part's own origin, the prompt behind a system block", () => {
  const derived: Request = {
    ...DERIVED,
    system: [{ text: "Session abc. Be brief.", origin: { from: "prompt" } }],
    messages: [
      {
        role: "user",
        origin: { from: "step", step: 1 },
        parts: [
          { type: "text", text: "<reminder/>", origin: { from: "injected", kind: "reminder" } },
          { type: "text", text: "Open notes.txt" },
        ],
      },
      { ...RESULT, origin: { from: "action", step: 2, action: "call_1" } },
    ],
  };
  const live: Request = {
    ...derived,
    system: [{ text: "Session abc. Be terse." }],
    messages: [
      {
        role: "user",
        parts: [
          { type: "text", text: "<other/>" },
          { type: "text", text: "Open notes.md" },
        ],
      },
      {
        role: "user",
        parts: [
          { type: "tool_result", call_id: "call_1", parts: [{ type: "text", text: "Eggs" }] },
        ],
      },
    ],
  };

  const { report } = compareRequests(
    derived,
    body(live),
    PROMPT,
    ANTHROPIC,
    NOTHING,
    alignRequest(derived, TRAJECTORY),
  );

  expect(report).toContain(
    "--- body.system (the profile's prompt)\tderived\n+++ body.system (the profile's prompt)\tlive\n",
  );
  expect(report).toContain("--- body.messages[0].content[0].text (injected reminder)\tderived\n");
  expect(report).toContain("--- body.messages[0].content[1].text (step 1)\tderived\n");
  expect(report).toContain(
    "--- body.messages[1].content[0].content (step 2, action call_1)\tderived\n",
  );
});

// A message only the live list holds sits at an index the derived list fills with another message, so its heading
// names no step though a derived message stands at that index; the derived message it shifted keeps its own step
// on a key only the live side gave it, named by the live side's components.
test("an inserted live message at an occupied derived index has no step, and a live-only key in the shifted message after it keeps that message's step", () => {
  const opening: Message = { role: "user", parts: [{ type: "text", text: "Open notes.txt" }] };
  const derived: Request = { ...DERIVED, messages: [opening, CALL, RESULT] };
  const notice: Message = { role: "user", parts: [{ type: "text", text: "<notice/>" }] };
  const errored: Message = {
    role: "user",
    parts: [
      {
        type: "tool_result",
        call_id: "call_1",
        is_error: true,
        parts: [{ type: "text", text: "Milk" }],
      },
    ],
  };
  const live: Request = { ...DERIVED, messages: [opening, notice, CALL, errored] };

  const remainder = compareRequests(
    derived,
    body(live),
    PROMPT,
    ANTHROPIC,
    NOTHING,
    alignRequest(derived, TRAJECTORY),
  );

  expect(remainder.report.split("\n").filter((line) => line.startsWith("--- "))).toEqual([
    "--- body.messages[1] (live only)\tderived",
    "--- body.messages[3].content[0].is_error (step 2, action call_1)\tderived",
  ]);
  expect(remainder.gaps).toEqual([
    {
      kind: "messages",
      note: "derived differs from live at body.messages[1], body.messages[3].content[0].is_error",
    },
  ]);
});

test("a message the provider gave a harness role (chat's system, responses' developer) takes a system step, never the user's", () => {
  const withHarnessStep: TrajectoryWithSteps = {
    ...TRAJECTORY,
    steps: [
      { source: "system", content: [{ type: "text", text: "You are an example coding agent." }] },
      ...TRAJECTORY.steps,
    ],
  };
  const live: Request = {
    ...DERIVED,
    messages: [
      {
        role: "user",
        parts: [{ type: "text", text: "You are an example coding agent." }],
        extras: { role: "developer" },
      },
      { role: "user", parts: [{ type: "text", text: "Open notes.txt" }] },
    ],
  };

  expect(alignRequest(live, withHarnessStep).messages).toEqual([
    { from: "step", step: 1 },
    { from: "step", step: 2 },
  ]);
});

test("a call preserved from before a compaction never lets a later message take a step before it: the cursor only moves on", () => {
  const live: Request = {
    ...DERIVED,
    messages: [
      { role: "user", parts: [{ type: "text", text: "They read notes.txt." }] },
      RESULT,
      { role: "user", parts: [{ type: "text", text: "And now?" }] },
    ],
  };

  expect(alignRequest(live, COMPACTED).messages).toEqual([
    { from: "step", step: 4 },
    { from: "action", step: 2, action: "call_1" },
    { from: "step", step: 5 },
  ]);
});

test("a live request takes the origins of the derived reference messages it pairs with, its parts' own places included; a reference holding none of them leaves every message without a step", () => {
  const reference: Request = {
    ...LIVE,
    system: [{ text: "Session abc. Be brief.", origin: { from: "prompt" } }],
    messages: (LIVE.messages ?? []).map((message, index) => ({
      ...message,
      origin: index === 4 ? { from: "turn" } : { from: "step", step: 9 },
      parts:
        index === 4
          ? message.parts.map((part) => ({ ...part, origin: { from: "injected", kind: "prompt" } }))
          : message.parts,
    })),
  };

  expect(alignRequest(LIVE, TRAJECTORY, reference)).toEqual({
    system: [{ from: "prompt" }],
    messages: [
      { from: "step", step: 9 },
      { from: "step", step: 9 },
      { from: "step", step: 9 },
      { from: "step", step: 9 },
      { from: "turn" },
    ],
    parts: [
      [undefined],
      [undefined, undefined],
      [undefined],
      [undefined],
      [{ from: "injected", kind: "prompt" }],
    ],
  });
  expect(alignRequest(LIVE, TRAJECTORY, { ...reference, messages: [] }).messages.at(-1)).toBe(
    undefined,
  );
});

test("a live message takes the reference's origin only where the two are the same message: swapped custom calls keep the live order, and swapped roles keep their own placement, so the map shows the disagreement", () => {
  const custom = (id: string, origin?: Origin): Message => ({
    role: "assistant",
    parts: [
      { type: "opaque", body: { type: "custom_tool_call", call_id: id, name: "x", input: "" } },
    ],
    ...(origin === undefined ? {} : { origin }),
  });
  const twoCalls: TrajectoryWithSteps = {
    ...TRAJECTORY,
    steps: [
      userStep("Both."),
      agentStep("Doing both.", [
        toolAction("a", "x", { input: "" }, "done"),
        toolAction("b", "x", { input: "" }, "done"),
      ]),
    ],
  };
  const callsReference: Request = {
    ...DERIVED,
    messages: [
      { role: "user", parts: [{ type: "text", text: "Both." }], origin: { from: "step", step: 1 } },
      custom("a", { from: "action", step: 2, action: "a" }),
      custom("b", { from: "action", step: 2, action: "b" }),
    ],
  };
  const callsLive: Request = {
    ...DERIVED,
    messages: [
      { role: "user", parts: [{ type: "text", text: "Both." }] },
      custom("b"),
      custom("a"),
    ],
  };

  expect(alignRequest(callsLive, twoCalls, callsReference).messages).toEqual([
    { from: "step", step: 1 },
    { from: "action", step: 2, action: "b" },
    { from: "action", step: 2, action: "a" },
  ]);

  const rolesReference: Request = {
    ...DERIVED,
    messages: [
      {
        role: "user",
        parts: [{ type: "text", text: "Open notes.txt" }],
        origin: { from: "step", step: 1 },
      },
      {
        role: "assistant",
        parts: [{ type: "text", text: "Reading." }],
        origin: { from: "step", step: 2 },
      },
      { role: "user", parts: [{ type: "text", text: "Next." }], origin: { from: "turn" } },
    ],
  };
  const rolesLive: Request = {
    ...DERIVED,
    messages: [
      { role: "user", parts: [{ type: "text", text: "Be brief." }], extras: { role: "developer" } },
      { role: "user", parts: [{ type: "text", text: "Open notes.txt" }] },
      { role: "user", parts: [{ type: "text", text: "Next." }] },
    ],
  };

  expect(alignRequest(rolesLive, TRAJECTORY, rolesReference).messages).toEqual([
    undefined,
    { from: "step", step: 1 },
    { from: "turn" },
  ]);
});

test("an output item whose call no step has ends the model's run and takes nothing, whatever its role: the model's next message opens a new run", () => {
  const live: Request = {
    ...DERIVED,
    messages: [
      { role: "user", parts: [{ type: "text", text: "Open notes.txt" }] },
      { role: "assistant", parts: [{ type: "text", text: "Reading." }] },
      {
        role: "assistant",
        parts: [
          {
            type: "opaque",
            body: { type: "custom_tool_call_output", call_id: "unknown", output: "" },
          },
        ],
      },
      { role: "assistant", parts: [{ type: "text", text: "It says Milk." }] },
    ],
  };

  expect(alignRequest(live, TRAJECTORY).messages).toEqual([
    { from: "step", step: 1 },
    { from: "step", step: 2 },
    undefined,
    { from: "step", step: 3 },
  ]);
});

test("printMap prints a row per system block, per message, and per part with a place of its own, the places two spaces past the longest path", () => {
  const alignment: Alignment = {
    system: [{ from: "prompt" }],
    messages: [...Array(11).keys()].map((index) => ({ from: "step", step: index + 1 })),
    parts: [...Array(10).fill([]), [undefined, { from: "injected", kind: "reminder" }]],
  };

  const lines = printMap(alignment).split("\n");

  expect(lines[0]).toBe("system[0]              the profile's prompt");
  expect(lines[10]).toBe("messages[9]            step 10");
  expect(lines[11]).toBe("messages[10]           step 11");
  expect(lines[12]).toBe("messages[10].parts[1]  injected reminder");
  expect(lines.at(-1)).toBe("");
});

test("a reference origin taken moves the walk as placing the message live would: the model's run opens on it, so a later message that disagrees keeps its live placement", () => {
  const twoAgentSteps: TrajectoryWithSteps = {
    ...TRAJECTORY,
    steps: [
      agentStep("Reading.", [toolAction("a", "read_file", { path: "notes.txt" }, "Milk")]),
      agentStep("Done."),
    ],
  };
  const live: Request = {
    ...DERIVED,
    messages: [
      { role: "assistant", parts: [{ type: "text", text: "Reading." }] },
      { role: "assistant", parts: [{ type: "text", text: "Done." }] },
    ],
  };
  const reference: Request = {
    ...DERIVED,
    messages: [
      {
        role: "assistant",
        parts: [{ type: "text", text: "Reading." }],
        origin: { from: "step", step: 1 },
      },
      {
        role: "assistant",
        parts: [
          { type: "tool_call", id: "a", name: "read_file", arguments: { path: "notes.txt" } },
        ],
        origin: { from: "action", step: 1, action: "a" },
      },
    ],
  };
  const placed: Origin[] = [
    { from: "step", step: 1 },
    { from: "step", step: 1 },
  ];

  expect(alignRequest(live, twoAgentSteps).messages).toEqual(placed);
  expect(alignRequest(live, twoAgentSteps, reference).messages).toEqual(placed);
});

test("a live block the reference lacks pairs with nothing and shifts nothing: a reminder prepended, a block in the middle, a block missing, and a text that changed each leave the rest as the derived map has it", () => {
  const prompt: SystemBlock = { text: "Session abc. Be brief.", origin: { from: "prompt" } };
  const open: Message = { role: "user", parts: [{ type: "text", text: "Open notes.txt" }] };
  const next: Message = { role: "user", parts: [{ type: "text", text: "Next." }] };
  const reference: Request = {
    ...DERIVED,
    system: [prompt],
    messages: [
      { ...open, origin: { from: "step", step: 1 } },
      { ...CALL, origin: { from: "step", step: 2 } },
      { ...RESULT, origin: { from: "action", step: 2, action: "call_1" } },
      { ...next, origin: { from: "turn" } },
    ],
  };
  const derivedMap = alignRequest(reference, TRAJECTORY).messages;
  const reminder: Message = { role: "user", parts: [{ type: "text", text: "<reminder/>" }] };
  const mapOf = (messages: Message[], system: SystemBlock[] = [{ text: prompt.text }]) =>
    alignRequest({ ...DERIVED, system, messages }, TRAJECTORY, reference);

  expect(derivedMap).toEqual([
    { from: "step", step: 1 },
    { from: "step", step: 2 },
    { from: "action", step: 2, action: "call_1" },
    { from: "turn" },
  ]);
  expect(mapOf([reminder, open, CALL, RESULT, next]).messages).toEqual([undefined, ...derivedMap]);
  expect(mapOf([open, CALL, reminder, RESULT, next]).messages).toEqual([
    derivedMap[0],
    derivedMap[1],
    undefined,
    derivedMap[2],
    derivedMap[3],
  ]);
  expect(mapOf([open, RESULT, next]).messages).toEqual([
    derivedMap[0],
    derivedMap[2],
    derivedMap[3],
  ]);
  expect(
    mapOf([{ role: "user", parts: [{ type: "text", text: "Open notes.md" }] }, CALL, RESULT, next])
      .messages,
  ).toEqual(derivedMap);
  expect(
    mapOf([open, CALL, RESULT, next], [{ text: "<extra/>" }, { text: "Session xyz. Be brief." }])
      .system,
  ).toEqual([undefined, { from: "prompt" }]);
  // A reminder and an edited text together: the closer text keeps the step, the reminder has none.
  expect(
    mapOf([
      reminder,
      { role: "user", parts: [{ type: "text", text: "Open notes.md" }] },
      CALL,
      RESULT,
      next,
    ]).messages,
  ).toEqual([undefined, ...derivedMap]);
  // A block with nothing in common with the prompt is no pair for it.
  expect(mapOf([open, CALL, RESULT, next], [{ text: "0000" }]).system).toEqual([undefined]);
});

test("a message the reference holds nothing for ends the model's run as a placed one would: an output with an unknown call, and a reminder inside the run", () => {
  const open: Message = { role: "user", parts: [{ type: "text", text: "Open notes.txt" }] };
  const reading: Message = { role: "assistant", parts: [{ type: "text", text: "Reading." }] };
  const done: Message = { role: "assistant", parts: [{ type: "text", text: "It says Milk." }] };
  const output: Message = {
    role: "assistant",
    parts: [
      { type: "opaque", body: { type: "custom_tool_call_output", call_id: "unknown", output: "" } },
    ],
  };
  const reminder: Message = { role: "user", parts: [{ type: "text", text: "<reminder/>" }] };
  const placed = (named: Message, origin: Origin): Message => ({ ...named, origin });

  // The output's unknown call is no claim on the reference's call, so it is extra, and being only results it ends
  // the run; the text after it stands against the call and takes the walk's next agent step.
  const opened: Message[] = [
    placed(open, { from: "step", step: 1 }),
    placed(reading, { from: "step", step: 2 }),
  ];
  const callReference: Request = {
    ...DERIVED,
    messages: [
      ...opened,
      placed(
        {
          role: "assistant",
          parts: [{ type: "tool_call", id: "x", name: "read_file", arguments: { path: "x" } }],
        },
        { from: "action", step: 2, action: "x" },
      ),
    ],
  };
  expect(
    alignRequest({ ...DERIVED, messages: [open, reading, output, done] }, TRAJECTORY, callReference)
      .messages,
  ).toEqual([
    { from: "step", step: 1 },
    { from: "step", step: 2 },
    undefined,
    { from: "step", step: 3 },
  ]);

  // A reminder inside the run ends it: a text after it that disagrees with the reference's call takes the walk's
  // next agent step, not the run's.
  const laterCall: Request = {
    ...DERIVED,
    messages: [
      ...opened,
      placed(
        {
          role: "assistant",
          parts: [{ type: "tool_call", id: "y", name: "read_file", arguments: { path: "y" } }],
        },
        { from: "action", step: 3, action: "y" },
      ),
    ],
  };
  expect(
    alignRequest(
      {
        ...DERIVED,
        messages: [
          open,
          reading,
          reminder,
          { ...done, parts: [{ type: "text", text: "Changed." }] },
        ],
      },
      TRAJECTORY,
      laterCall,
    ).messages,
  ).toEqual([
    { from: "step", step: 1 },
    { from: "step", step: 2 },
    undefined,
    { from: "step", step: 3 },
  ]);

  // A reminder inside the run ends it; the text after it pairs with its own reference message.
  const textReference: Request = {
    ...DERIVED,
    messages: [
      placed(open, { from: "step", step: 1 }),
      placed(reading, { from: "step", step: 2 }),
      placed(done, { from: "step", step: 3 }),
    ],
  };
  expect(
    alignRequest(
      { ...DERIVED, messages: [open, reading, reminder, done] },
      TRAJECTORY,
      textReference,
    ).messages,
  ).toEqual([
    { from: "step", step: 1 },
    { from: "step", step: 2 },
    undefined,
    { from: "step", step: 3 },
  ]);
});

test("disagreement is settled within the gap between two anchors: a developer block before the first anchor cannot stand in for a call after it, and takes no system step either", () => {
  const custom = (id: string, origin?: Origin): Message => ({
    role: "assistant",
    parts: [
      { type: "opaque", body: { type: "custom_tool_call", call_id: id, name: "x", input: "" } },
    ],
    ...(origin === undefined ? {} : { origin }),
  });
  const both: Message = { role: "user", parts: [{ type: "text", text: "Both." }] };
  const developer: Message = {
    role: "user",
    parts: [{ type: "text", text: "Be brief." }],
    extras: { role: "developer" },
  };
  const steps = [
    userStep("Both."),
    agentStep("Doing both.", [
      toolAction("a", "x", { input: "" }, "done"),
      toolAction("b", "x", { input: "" }, "done"),
    ]),
  ];
  const plain: TrajectoryWithSteps = { ...TRAJECTORY, steps };
  const led: TrajectoryWithSteps = {
    ...TRAJECTORY,
    steps: [{ source: "system", content: [{ type: "text", text: "Be brief." }] }, ...steps],
  };
  const referenceAt = (first: number): Request => ({
    ...DERIVED,
    messages: [
      { ...both, origin: { from: "step", step: first } },
      custom("a", { from: "action", step: first + 1, action: "a" }),
    ],
  });
  const live: Request = { ...DERIVED, messages: [developer, both, custom("b")] };

  expect(alignRequest(live, plain, referenceAt(1)).messages).toEqual([
    undefined,
    { from: "step", step: 1 },
    { from: "action", step: 2, action: "b" },
  ]);
  expect(alignRequest(live, led, referenceAt(2)).messages).toEqual([
    undefined,
    { from: "step", step: 2 },
    { from: "action", step: 3, action: "b" },
  ]);

  // Within the gap, a call the trajectory holds claims the standing reference before an empty item does, which
  // claims nothing and is extra.
  const empty: Message = { role: "assistant", parts: [] };
  expect(
    alignRequest({ ...DERIVED, messages: [both, empty, custom("b")] }, plain, referenceAt(1))
      .messages,
  ).toEqual([{ from: "step", step: 1 }, undefined, { from: "action", step: 2, action: "b" }]);

  // A held call outranks any text, the reference's own text word for word included, and a call the trajectory
  // lacks beside that text.
  const doing: Message = { role: "assistant", parts: [{ type: "text", text: "Doing both." }] };
  const textAndCall: Request = {
    ...DERIVED,
    messages: [
      { ...both, origin: { from: "step", step: 1 } },
      {
        role: "assistant",
        parts: [
          ...doing.parts,
          { type: "tool_call", id: "a", name: "x", arguments: { input: "" } },
        ],
        origin: { from: "step", step: 2 },
      },
    ],
  };
  const expected: (Origin | undefined)[] = [
    { from: "step", step: 1 },
    undefined,
    { from: "action", step: 2, action: "b" },
  ];
  const unknownCall: Message = {
    role: "assistant",
    parts: [
      ...doing.parts,
      { type: "tool_call", id: "unknown", name: "x", arguments: { input: "" } },
    ],
  };
  expect(
    alignRequest({ ...DERIVED, messages: [both, doing, custom("b")] }, plain, textAndCall).messages,
  ).toEqual(expected);
  expect(
    alignRequest({ ...DERIVED, messages: [both, unknownCall, custom("b")] }, plain, textAndCall)
      .messages,
  ).toEqual(expected);
  // A held call before the anchor and a different reference call after it sit in different gaps: nothing stands
  // against the live call, which has no step.
  expect(
    alignRequest({ ...DERIVED, messages: [custom("b"), both] }, plain, referenceAt(1)).messages,
  ).toEqual([undefined, { from: "step", step: 1 }]);
});

test("a text pairs within its gap only, a call id pairs wherever it sits: a reminder never takes the origin of a reference message dropped or rewritten in another gap, and an empty item never takes a rewritten text's step", () => {
  const open: Message = { role: "user", parts: [{ type: "text", text: "Open notes.txt" }] };
  const next: Message = { role: "user", parts: [{ type: "text", text: "Next." }] };
  const reminder: Message = { role: "user", parts: [{ type: "text", text: "<reminder/>" }] };
  const placed = (named: Message, origin: Origin): Message => ({ ...named, origin });
  const reference: Request = {
    ...DERIVED,
    messages: [
      placed(open, { from: "step", step: 1 }),
      placed(CALL, { from: "step", step: 2 }),
      placed(RESULT, { from: "action", step: 2, action: "call_1" }),
      placed(next, { from: "turn" }),
    ],
  };
  const mapOf = (messages: Message[], named: Request = reference) =>
    alignRequest({ ...DERIVED, messages }, TRAJECTORY, named).messages;
  const head: Origin[] = [
    { from: "step", step: 1 },
    { from: "step", step: 2 },
    { from: "action", step: 2, action: "call_1" },
  ];

  // The turn dropped from the live request: the reminder before the first anchor does not take its origin.
  expect(mapOf([reminder, open, CALL, RESULT])).toEqual([undefined, ...head]);
  // The turn rewritten: it pairs within its gap by side and calls; the reminder still takes nothing.
  const wrapped: Message = { role: "user", parts: [{ type: "text", text: "<ctx>Next.</ctx>" }] };
  expect(mapOf([reminder, open, CALL, RESULT, wrapped])).toEqual([
    undefined,
    ...head,
    { from: "turn" },
  ]);
  // A reference call and a second user step after the anchors: the reminder takes neither; the live text stands
  // against the call in its gap and takes the walk's next agent step.
  const later: Request = {
    ...DERIVED,
    messages: [
      ...(reference.messages ?? []).slice(0, 3),
      placed(
        {
          role: "assistant",
          parts: [{ type: "tool_call", id: "x", name: "read_file", arguments: { path: "x" } }],
        },
        { from: "action", step: 3, action: "x" },
      ),
      placed(
        { role: "user", parts: [{ type: "text", text: "Second." }] },
        { from: "step", step: 4 },
      ),
    ],
  };
  const talk: Message = { role: "assistant", parts: [{ type: "text", text: "It says Milk." }] };
  expect(mapOf([reminder, open, CALL, RESULT, talk], later)).toEqual([
    undefined,
    ...head,
    { from: "step", step: 3 },
  ]);
  // An empty item ahead of a rewritten text carries no signal: the text keeps its step.
  const rewritten: Request = {
    ...DERIVED,
    messages: [placed(open, { from: "step", step: 1 }), placed(talk, { from: "step", step: 2 })],
  };
  const empty: Message = { role: "assistant", parts: [] };
  const other: Message = { role: "assistant", parts: [{ type: "text", text: "Rewritten." }] };
  expect(mapOf([open, empty, other], rewritten)).toEqual([
    { from: "step", step: 1 },
    undefined,
    { from: "step", step: 2 },
  ]);
});

test("a message is told by its signature: a wrapped text is closer than an unrelated one, identity ties break by text, a call and its output never pair, and an empty item is no reasoning item", () => {
  const open: Message = { role: "user", parts: [{ type: "text", text: "Open notes.txt" }] };
  const next: Message = { role: "user", parts: [{ type: "text", text: "Next." }] };
  const reminder: Message = { role: "user", parts: [{ type: "text", text: "<reminder/>" }] };
  const placed = (named: Message, origin: Origin): Message => ({ ...named, origin });
  const mapOf = (messages: Message[], named: Request) =>
    alignRequest({ ...DERIVED, messages }, TRAJECTORY, named).messages;
  const step = (at: number): Origin => ({ from: "step", step: at });

  // A reminder and a wrapped turn in one gap against the turn: the wrapped text is the closer.
  const turned: Request = {
    ...DERIVED,
    messages: [
      placed(open, step(1)),
      placed(CALL, step(2)),
      placed(RESULT, { from: "action", step: 2, action: "call_1" }),
      placed(next, { from: "turn" }),
    ],
  };
  const wrapped: Message = { role: "user", parts: [{ type: "text", text: "<ctx>Next.</ctx>" }] };
  expect(mapOf([open, CALL, RESULT, reminder, wrapped], turned)).toEqual([
    step(1),
    step(2),
    { from: "action", step: 2, action: "call_1" },
    undefined,
    { from: "turn" },
  ]);

  // Two live messages with one call id against one reference message: the closer text is that message.
  const calling = (text: string): Message => ({
    role: "assistant",
    parts: [
      { type: "text", text },
      { type: "tool_call", id: "a", name: "read_file", arguments: { path: "notes.txt" } },
    ],
  });
  const read: Request = {
    ...DERIVED,
    messages: [placed(open, step(1)), placed(calling("Read notes"), step(2))],
  };
  expect(mapOf([calling("Retry"), open, calling("Read notes.")], read)).toEqual([
    undefined,
    step(1),
    step(2),
  ]);

  // A call and its output carry one call id and no text, and are told apart by their kinds: the live output
  // pairs with the reference's output wherever each sits, never with the call.
  const call: Message = {
    role: "assistant",
    parts: [
      { type: "opaque", body: { type: "custom_tool_call", call_id: "a", name: "x", input: "" } },
    ],
  };
  const output: Message = {
    role: "assistant",
    parts: [
      { type: "opaque", body: { type: "custom_tool_call_output", call_id: "a", output: "" } },
    ],
  };
  const mid: Message = { role: "assistant", parts: [{ type: "text", text: "Mid." }] };
  const called: Request = {
    ...DERIVED,
    messages: [
      placed(open, step(1)),
      placed(call, step(2)),
      placed(mid, step(3)),
      placed(output, { from: "action", step: 2, action: "a" }),
    ],
  };
  expect(mapOf([output, open, mid], called)).toEqual([
    { from: "action", step: 2, action: "a" },
    step(1),
    step(3),
  ]);

  // An empty item and a reasoning item differ in kind: the empty one anchors nothing and is extra.
  const reasoning: Message = {
    role: "assistant",
    parts: [{ type: "reasoning", text: "Thinking." }],
  };
  const thought: Request = {
    ...DERIVED,
    messages: [placed(open, step(1)), placed(reasoning, step(2))],
  };
  expect(mapOf([open, { role: "assistant", parts: [] }, reasoning], thought)).toEqual([
    step(1),
    undefined,
    step(2),
  ]);
});

test("a call and its output never pair anywhere, a scattered match is no match, and an edited reasoning text keeps its step", () => {
  const open: Message = { role: "user", parts: [{ type: "text", text: "Open notes.txt" }] };
  const placed = (named: Message, origin: Origin): Message => ({ ...named, origin });
  const step = (at: number): Origin => ({ from: "step", step: at });
  const mapOf = (messages: Message[], named: Request) =>
    alignRequest({ ...DERIVED, messages }, TRAJECTORY, named).messages;

  // A call the trajectory lacks against its output in one gap: the kinds differ, so the output inherits nothing.
  const call: Message = {
    role: "assistant",
    parts: [
      { type: "opaque", body: { type: "custom_tool_call", call_id: "a", name: "x", input: "" } },
    ],
  };
  const output: Message = {
    role: "assistant",
    parts: [
      { type: "opaque", body: { type: "custom_tool_call_output", call_id: "a", output: "" } },
    ],
  };
  expect(
    mapOf([open, output], { ...DERIVED, messages: [placed(open, step(1)), placed(call, step(2))] }),
  ).toEqual([step(1), undefined]);

  // Scattered characters and a substring inside a word are no match: the wrapped text holds the turn's tokens
  // whole, the others only its letters.
  const user = (text: string): Message => ({ role: "user", parts: [{ type: "text", text }] });
  const run = user("run");
  const wrapped = user("<ctx>run</ctx>");
  for (const other of [user("remember to use notes"), user("trunk")]) {
    expect(
      mapOf([open, other, wrapped], {
        ...DERIVED,
        messages: [placed(open, step(1)), placed(run, { from: "turn" })],
      }),
    ).toEqual([step(1), undefined, { from: "turn" }]);
  }

  // One measure for a wrapper and a partial overlap: the wrapper holds every token of the turn, the overlap one
  // of two; on messages and on system blocks alike.
  const twoWords: Request = {
    ...DERIVED,
    system: [{ text: "run now", origin: { from: "prompt" } }],
    messages: [placed(open, step(1)), placed(user("run now"), { from: "turn" })],
  };
  const wrapper = "<context_wrapper>run now</context_wrapper>";
  expect(mapOf([open, user("stop now"), user(wrapper)], twoWords)).toEqual([
    step(1),
    undefined,
    { from: "turn" },
  ]);
  expect(
    alignRequest(
      { ...DERIVED, system: [{ text: "stop now" }, { text: wrapper }], messages: [open] },
      TRAJECTORY,
      twoWords,
    ).system,
  ).toEqual([undefined, { from: "prompt" }]);

  // A token is a word in any script or one punctuation character: a wrapped word pairs with its prompt whatever
  // the script, and a text's own punctuation never merges with a wrapper's, so "a." and "run?" lose to the wrapper.
  expect(
    alignRequest(
      { ...DERIVED, system: [{ text: "<ctx>\u6d4b\u8bd5</ctx>" }], messages: [open] },
      TRAJECTORY,
      { ...DERIVED, system: [{ text: "\u6d4b\u8bd5", origin: { from: "prompt" } }], messages: [] },
    ).system,
  ).toEqual([{ from: "prompt" }]);
  const dotted: Request = {
    ...DERIVED,
    messages: [placed(open, step(1)), placed(user("Next."), { from: "turn" })],
  };
  for (const other of [user("a."), user("run?")]) {
    expect(mapOf([open, other, user("<ctx>Next.</ctx>")], dotted)).toEqual([
      step(1),
      undefined,
      { from: "turn" },
    ]);
  }

  // Punctuation bounds containment and carries no share: dots alone have no word to pair by, the wrapped turn has
  // its word; and an orphan mark before a word is its own token, so the word still pairs.
  const dots: Request = {
    ...DERIVED,
    messages: [placed(open, step(1)), placed(user("Next..."), { from: "turn" })],
  };
  expect(mapOf([open, user("..."), user("<ctx>Next...</ctx>")], dots)).toEqual([
    step(1),
    undefined,
    { from: "turn" },
  ]);
  expect(
    alignRequest({ ...DERIVED, system: [{ text: "\uFE0Fhello" }], messages: [open] }, TRAJECTORY, {
      ...DERIVED,
      system: [{ text: "hello", origin: { from: "prompt" } }],
      messages: [],
    }).system,
  ).toEqual([{ from: "prompt" }]);

  // A wrapper of the whole text outranks a text that merely shares its words, whatever the length ratio says.
  const wrapping: [reference: string, sharer: string][] = [
    ["test...", "<test>ok</test>"],
    ["run now", "now?"],
    ["set a reminder please", "<reminder/>"],
  ];
  for (const [text, sharer] of wrapping) {
    const whole: Request = {
      ...DERIVED,
      messages: [placed(open, step(1)), placed(user(text), { from: "turn" })],
    };
    expect(mapOf([open, user(sharer), user(`<ctx>${text}</ctx>`)], whole)).toEqual([
      step(1),
      undefined,
      { from: "turn" },
    ]);
  }

  // Containment is directional and by tokens: a wrapper of the reference outranks a fragment of it, whatever the
  // ratio says, and whitespace around the reference changes nothing.
  const directional: [reference: string, fragment: string, wrapper: string][] = [
    ["run now", "now", "<ctx>run now</ctx>"],
    ["run the tests now", "run the tests", "<ctx>run the tests now</ctx>"],
    ["    run\n    now\n", "   now   ", "[run now]"],
  ];
  for (const [text, fragment, wrapper] of directional) {
    const whole: Request = {
      ...DERIVED,
      messages: [placed(open, step(1)), placed(user(text), { from: "turn" })],
    };
    expect(mapOf([open, user(fragment), user(wrapper)], whole)).toEqual([
      step(1),
      undefined,
      { from: "turn" },
    ]);
  }

  // A wordless text matches by equality alone: punctuation that the reference holds, or that holds it, pairs
  // with nothing, on a system block and on a message alike.
  expect(
    alignRequest(
      {
        ...DERIVED,
        system: [{ text: "---" }, { text: "Session --- Be brief. (live)" }],
        messages: [open],
      },
      TRAJECTORY,
      {
        ...DERIVED,
        system: [{ text: "Session --- Be brief.", origin: { from: "prompt" } }],
        messages: [],
      },
    ).system,
  ).toEqual([undefined, { from: "prompt" }]);
  expect(
    mapOf([open, user("?"), user("<ctx>Why?</ctx>")], {
      ...DERIVED,
      messages: [placed(open, step(1)), placed(user("Why?"), { from: "turn" })],
    }),
  ).toEqual([step(1), undefined, { from: "turn" }]);

  // A result whose call the trajectory holds stands by that call and is pinned to it, never paired with the call.
  const held: TrajectoryWithSteps = {
    ...TRAJECTORY,
    steps: [
      userStep("Open notes.txt"),
      agentStep("Reading.", [toolAction("a", "read_file", { path: "x" }, "Milk")]),
    ],
  };
  expect(
    alignRequest({ ...DERIVED, messages: [open, output] }, held, {
      ...DERIVED,
      messages: [placed(open, step(1)), placed(call, step(2))],
    }).messages,
  ).toEqual([step(1), { from: "action", step: 2, action: "a" }]);

  // A reasoning text is the signal of a reasoning item: edited, it still pairs within its gap.
  const thinking = (text: string): Message => ({
    role: "assistant",
    parts: [{ type: "reasoning", text }],
  });
  expect(
    mapOf([open, thinking("Thinking carefully.")], {
      ...DERIVED,
      messages: [placed(open, step(1)), placed(thinking("Thinking."), step(2))],
    }),
  ).toEqual([step(1), step(2)]);
});

// At a leaf a stamped rule declares, the derive's stamps settle the difference: inside the stamp it is the
// harness's own, outside it stands, and a part carrying no stamp there stands whatever the grammar would own, the
// measured list included, since a quoted copy of the harness's line is content. The same leaf under a grammar rule
// alone is the grammar's (the control).
test("at a leaf a stamped rule declares, the derived part's stamps settle the difference and the grammar is never asked", () => {
  const stampedRule = {
    unstableSpan: spanNamer([
      { pattern: CLOCK, kind: "stamp", leaves: STAMP, token: /\d{2}:\d{2}:\d{2}/ },
    ]),
  };
  const byStamps: SetAside = {
    unstable: { paths: STAMP, namer: stampedRule },
    owned: [],
    history: "resumed",
  };
  const part = (text: string, stamps?: readonly NamedSpan[]): Request => ({
    ...DERIVED,
    messages: [
      {
        role: "user",
        parts: [stamps === undefined ? { type: "text", text } : { type: "text", text, stamps }],
      },
    ],
  });
  const stampedLine = part("The current local time is 10:00:07. Say hello.", [
    { start: 26, end: 34, kind: "stamp" },
  ]);
  const quotedLine = part("The current local time is 10:00:07. Say hello.");
  const later = body(part("The current local time is 10:00:12. Say hello."));
  const paths = (remainder: { entries: readonly { path: string }[] }): string[] =>
    remainder.entries.map((entry) => entry.path);

  expect(paths(compareRequests(stampedLine, later, PROMPT, ANTHROPIC, byStamps, UNPLACED))).toEqual(
    [],
  );
  expect(
    paths(
      compareRequests(
        stampedLine,
        body(part("The current local time is 10:00:12. Say hi.")),
        PROMPT,
        ANTHROPIC,
        byStamps,
        UNPLACED,
      ),
    ),
  ).toEqual(["body.messages[0].content"]);
  expect(paths(compareRequests(quotedLine, later, PROMPT, ANTHROPIC, byStamps, UNPLACED))).toEqual([
    "body.messages[0].content",
  ]);
  expect(
    paths(
      compareRequests(
        quotedLine,
        later,
        PROMPT,
        ANTHROPIC,
        { unstable: { paths: STAMP, namer: clockNaming }, owned: [], history: "resumed" },
        UNPLACED,
      ),
    ),
  ).toEqual([]);
});

// `same` is directional (each side masked by its own run's placements), so one element may match two of the
// other side's while a sibling matches one: a greedy walk that pairs the first match strands the sibling, and the
// assignment pairs them all.
test("a message's blocks in another order are judged by an assignment, not a greedy walk: an element matching two of the other side's leaves the sibling the one it alone matches", () => {
  const body = (texts: readonly string[]): JsonObject => ({
    body: { messages: [{ role: "user", content: [...texts] }] },
  });
  const keys = ["body", "messages", 0, "content", 0];
  const same = (mine: unknown, theirs: unknown): boolean =>
    mine === theirs || (mine === "both" && theirs === "second");
  const mine = body(["both", "second"]);
  const theirs = body(["second", "both"]);

  expect(withinReordered(keys, mine, theirs, same)).toBe(true);
  expect(withinReordered(keys, mine, body(["both", "both"]), same)).toBe(false);
  expect(withinReordered(keys, body(["second", "second"]), mine, same)).toBe(false);
  // A head's leaf is in no list of blocks, whatever stands at its path.
  expect(withinReordered(["headers", "x-example"], mine, theirs, same)).toBe(false);
});

// Two parallel results of one turn land as they finish (GAPS `result-order`), so a live batch holding them in the
// other order is no drift: the check hands the live order back to the derive, which composes the batch again with
// its own fold, and the second comparison decides. A batch the second comparison no longer differs under is named;
// anything else is the real gap: a changed text beside the swap, a flag or a block only the live result carries
// (the block has no derived site and is read by its live path), a text or an image carried by the other result,
// results exchanged across two messages, a user message's texts, a system message's blocks, the texts inside one
// chat tool message, an unswapped batch whose list merged two blocks, a changed separator before a folded piece.
test("a live batch of tool results in another order is derived again in it: equal names the reorder; a changed text, a live-only flag or block, a moved text or image, another list's order, a merged block or a changed separator differ", async () => {
  const result = (id: string, ...lines: string[]): ToolResultPart => ({
    type: "tool_result",
    call_id: id,
    parts: lines.map((text) => ({ type: "text", text })),
  });
  const calls = (...ids: string[]): Message => ({
    role: "assistant",
    parts: ids.map((id) => ({
      type: "tool_call",
      id,
      name: "read_file",
      arguments: { path: `${id}.txt` },
    })),
  });
  // The calls in id order whatever the results' order: the live side swaps results alone.
  const oneTurn = (results: readonly Part[], before: readonly Message[] = []): Request => ({
    ...DERIVED,
    messages: [
      { role: "user", parts: [{ type: "text", text: "Read both." }] },
      ...before,
      calls(
        ...results
          .flatMap((part) => (part.type === "tool_result" ? [part.call_id] : []))
          .toSorted(),
      ),
      { role: "user", parts: results },
    ],
  });
  // A derive that honours the order as the composer does: the results of the one batch message permuted by id, any
  // other block of the message after them as the composer places its own text.
  const deriveOf =
    (derived: Request) =>
    (orders: ResultOrders): Request => ({
      ...derived,
      messages: (derived.messages ?? []).map((message) => {
        const ids = message.parts.flatMap((part) =>
          part.type === "tool_result" ? [part.call_id] : [],
        );
        const order = orders.find(
          (entry) => entry.length === ids.length && ids.every((id) => entry.includes(id)),
        );
        if (order === undefined || ids.length < 2) return message;

        return {
          ...message,
          parts: [
            ...order.flatMap((id) =>
              message.parts.filter((part) => part.type === "tool_result" && part.call_id === id),
            ),
            ...message.parts.filter((part) => part.type !== "tool_result"),
          ],
        };
      }),
    });
  const check = (derived: Request, live: Request, dialect: Dialect = ANTHROPIC) =>
    checkedRequest(
      deriveOf(derived),
      body(live, dialect),
      dialect === ANTHROPIC ? PROMPT : { text: "Session abc. Be brief.", unstable: [] },
      dialect,
      NOTHING,
      () => UNPLACED,
    );
  const milk = result("call_a", "Milk");
  const eggs = result("call_b", "Eggs");
  const reorderedBatch = {
    entries: [],
    gaps: [],
    launcherOwned: [],
    lifted: [],
    reordered: ["body.messages[2].content"],
    report: "reordered within one batch, the result-order reorder: body.messages[2].content\n",
  };

  const swapped = await check(oneTurn([milk, eggs]), oneTurn([eggs, milk]));
  expect(swapped).toEqual(reorderedBatch);
  const unswapped = await check(oneTurn([milk, eggs]), oneTurn([milk, eggs]));
  expect(unswapped).toEqual({
    entries: [],
    gaps: [],
    launcherOwned: [],
    lifted: [],
    report: "",
    reordered: [],
  });
  // A file read beside a tool search with the harness's own text after the two results, its loaded-tool text or a
  // memory file it attaches as text: the swap is read from the results alone and the text compares as itself, so a
  // text the live run spelled otherwise is the real gap.
  const file = result("call_a", "1\tHello.");
  const search = result("call_b", "One tool found.");
  const loaded: Part = { type: "text", text: "Tool loaded." };
  const memory: Part = { type: "text", text: "# Project\n\nPlain ASCII in every file.\n" };
  const trailing = await Promise.all(
    [loaded, memory].map((text) =>
      check(oneTurn([file, search, text]), oneTurn([search, file, text])),
    ),
  );
  expect(trailing).toEqual([reorderedBatch, reorderedBatch]);
  const removed: Part = {
    type: "text",
    text: "[Tool references removed - tools no longer available]",
  };
  const mixedText = await check(oneTurn([file, search, loaded]), oneTurn([search, file, removed]));
  expect(mixedText.reordered).toEqual([]);
  expect(mixedText.gaps).toEqual([
    { kind: "messages", note: "derived differs from live at body.messages[2].content[2].text" },
  ]);

  const notice: Message = {
    role: "user",
    parts: [{ type: "text", text: "A notice the live run added." }],
  };
  const shifted = await check(oneTurn([milk, eggs]), oneTurn([eggs, milk], [notice]));
  expect(shifted.reordered).toEqual(["body.messages[2].content"]);
  expect(shifted.gaps).toEqual([
    { kind: "messages", note: "derived differs from live at body.messages[1]" },
  ]);
  // A key or an item only the live result carries keeps the batch a real gap whatever its live index: the flag is
  // read at its derived site under the shifted batch, the block (no derived site) by its live path.
  const shiftedFlag = await check(
    oneTurn([milk, eggs]),
    oneTurn([eggs, { ...milk, is_error: true }], [notice]),
  );
  expect(shiftedFlag.reordered).toEqual([]);
  expect(shiftedFlag.gaps).toEqual([
    {
      kind: "messages",
      note: "derived differs from live at body.messages[1], body.messages[3].content[1].is_error",
    },
  ]);
  const liveBlock = await check(
    oneTurn([milk, result("call_b", "Eggs", "More")]),
    oneTurn([result("call_b", "Eggs", "More", "Reminder."), milk]),
  );
  expect(liveBlock.reordered).toEqual([]);
  expect(liveBlock.gaps).toEqual([
    {
      kind: "messages",
      note: "derived differs from live at body.messages[2].content[0].content[2]",
    },
  ]);

  const changed = await check(
    oneTurn([milk, eggs]),
    oneTurn([eggs, result("call_a", "Milk, two pints")]),
  );
  // The second comparison reports the real difference alone, the swap composed away.
  expect(changed.reordered).toEqual([]);
  expect(changed.gaps).toEqual([
    { kind: "messages", note: "derived differs from live at body.messages[2].content[1].content" },
  ]);

  const gamma = result("call_c", "Final");
  const movedText = await check(
    oneTurn([result("call_a", "Alpha"), result("call_b", "Beta\n\nOther"), gamma]),
    oneTurn([result("call_b", "Beta"), result("call_a", "Alpha\n\nOther"), gamma]),
  );
  expect(movedText.reordered).toEqual([]);
  expect(movedText.entries.length).toBeGreaterThan(0);
  const withImage = (id: string, ...lines: string[]): Part => ({
    type: "tool_result",
    call_id: id,
    parts: [
      ...lines.map((text) => ({ type: "text" as const, text })),
      { type: "image", source: { kind: "base64", media_type: "image/png", data: "cG5n" } },
    ],
  });
  const movedImage = await check(
    oneTurn([
      result("call_a", "Alpha"),
      result("call_b", "Beta", "More"),
      withImage("call_c", "Gamma", "More"),
    ]),
    oneTurn([
      result("call_a", "Alpha"),
      result("call_c", "Gamma", "More"),
      withImage("call_b", "Beta", "More"),
    ]),
  );
  expect(movedImage.reordered).toEqual([]);
  expect(movedImage.entries.length).toBeGreaterThan(0);
  const merged = await check(
    oneTurn([milk, result("call_b", "Eggs", "More")]),
    oneTurn([milk, result("call_b", "Eggs\n\nMore")]),
  );
  expect(merged.reordered).toEqual([]);
  expect(merged.entries.length).toBeGreaterThan(0);
  const separator = await check(
    oneTurn([milk, result("call_b", "Eggs\n\nReminder.")]),
    oneTurn([result("call_b", "Eggs\n\n\nReminder."), milk]),
  );
  expect(separator.reordered).toEqual([]);
  expect(separator.entries.length).toBeGreaterThan(0);

  const twoTurns = (first: Part, second: Part): Request => ({
    ...DERIVED,
    messages: [
      { role: "user", parts: [{ type: "text", text: "Read both, one at a time." }] },
      calls("call_a"),
      { role: "user", parts: [first] },
      calls("call_b"),
      { role: "user", parts: [second] },
    ],
  });
  const across = await check(twoTurns(milk, eggs), twoTurns(eggs, milk));
  expect(across.reordered).toEqual([]);
  expect(across.gaps.map((gap) => gap.kind)).toEqual(["messages"]);

  const texted = (first: string, second: string): Request => ({
    ...DERIVED,
    messages: [
      {
        role: "user",
        parts: [
          { type: "text", text: first },
          { type: "text", text: second },
        ],
      },
    ],
  });
  const swappedTexts = await check(
    texted("Use XML.", "Use JSON."),
    texted("Use JSON.", "Use XML."),
  );
  expect(swappedTexts.reordered).toEqual([]);
  expect(swappedTexts.gaps.map((gap) => gap.kind)).toEqual(["messages"]);
  const chat = DIALECTS["openai-chat"];
  const systemOf = (first: string, second: string): Request => ({
    ...DERIVED,
    dialect: "openai-chat",
    system: [{ text: first }, { text: second }],
  });
  const swappedSystem = await check(
    systemOf("Use XML.", "Use JSON."),
    systemOf("Use JSON.", "Use XML."),
    chat,
  );
  expect(swappedSystem.reordered).toEqual([]);
  expect(swappedSystem.entries.length).toBeGreaterThan(0);
  const toolMessage = (...lines: string[]): Request => ({
    ...DERIVED,
    dialect: "openai-chat",
    messages: [
      { role: "user", parts: [{ type: "text", text: "Read it." }] },
      calls("call_a"),
      { role: "user", parts: [result("call_a", ...lines)] },
    ],
  });
  const swappedInside = await check(toolMessage("Milk", "Eggs"), toolMessage("Eggs", "Milk"), chat);
  expect(swappedInside.reordered).toEqual([]);
  expect(swappedInside.entries.length).toBeGreaterThan(0);
});

// A message the harness adds on its own timing (a skills listing announced again once a rescan lands before the
// request goes out) is the harness's variation, never the derive's drift: the plug-in declares it by kind, role,
// text and history, and a comparison under that history lifts it off the live side where the live body holds it
// beyond the derived one's own (the opening's listing, which the derive renders), in the two shapes a harness
// sends it, its own message after the turn with the turn's cache mark moved onto it, or joined to the text of the
// system message after the turn at a blank-line seam.
test("a live-only declared message lifts with its mark given back, a declared piece at a seam is cut out, each named under unstable; another role or text, a derived-only one, a bad cut, no seam, no rule, a resume, or a dropped opening is drift", () => {
  const listing =
    "The following skills are available for use with the Skill tool:\n\n- greet: Say hello in style";
  const another =
    "The following skills are available for use with the Skill tool:\n\n- other: Another skill";
  const budget = "<total_tokens>15000000 tokens left</total_tokens>";
  const mark = { cache_control: { type: "ephemeral" } };
  const rule: UnstableMessage = {
    kind: "skill-listing",
    role: "system",
    pattern:
      /The following skills are available for use with the Skill tool:\n\n- [^\n]*(?:\n- [^\n]*)*/g,
    history: "continuous",
  };
  const announced: SetAside = {
    unstable: { paths: [], namer: { unstableSpan: spanNamer([], [rule]) } },
    owned: [],
    history: "continuous",
  };
  // The opening's listing as the derive renders it and as the harness sends it.
  const opening: Message = {
    role: "user",
    parts: [{ type: "text", text: listing }],
    extras: { role: "system" },
  };
  const openingWire: JsonObject = { role: "system", content: listing };
  const asSystem = (text: string, extras: JsonObject = mark): Message => ({
    role: "user",
    parts: [{ type: "text", text, extras }],
    extras: { role: "system" },
  });
  const liveOf = (wire: JsonObject): { request: Request; body: string } => ({
    request: ANTHROPIC.parse(wire, DERIVED.harness, DERIVED),
    body: JSON.stringify(wire),
  });
  const kinds = (derived: Request, live: JsonObject, setAside: SetAside = announced): string[] =>
    compareRequests(derived, liveOf(live), PROMPT, ANTHROPIC, setAside, UNPLACED).gaps.map(
      (gap) => gap.kind,
    );

  // The derived turn ends on the user's text, its one block carrying the turn's mark; the harness sent that text
  // bare, the listing as its own system message after it, the mark on the listing's block.
  const marked: Request = {
    ...DERIVED,
    messages: [
      opening,
      { role: "user", parts: [{ type: "text", text: "Say hello.", extras: mark }] },
    ],
  };
  const wire = ANTHROPIC.render(marked) as JsonObject;
  const own = (
    text: string,
    role = "system",
    content: JsonObject = { type: "text", text, ...mark },
  ) => ({
    ...wire,
    messages: [openingWire, { role: "user", content: "Say hello." }, { role, content: [content] }],
  });
  expect(
    compareRequests(marked, liveOf(own(listing)), PROMPT, ANTHROPIC, announced, UNPLACED),
  ).toEqual({
    entries: [],
    gaps: [],
    launcherOwned: [],
    lifted: [
      {
        kind: "skill-listing",
        path: "body.messages[2]",
        text: listing,
        span: { start: 0, end: listing.length },
      },
    ],
    report: "unstable: skill-listing at body.messages[2]\n",
  });
  // A listing sent without the mark moving: the user's block list stands, nothing to give back.
  const unmoved = {
    ...wire,
    messages: [
      ...(wire.messages as JsonObject[]),
      { role: "system", content: [{ type: "text", text: listing }] },
    ],
  };
  expect(kinds(marked, unmoved)).toEqual([]);
  // The user's text drifted beside the lifted listing: the drift stands at its own leaf, the listing lifted still,
  // each header naming its own side's leaf (the derived block's text, the live string content the mark opened).
  const drifted = compareRequests(
    marked,
    liveOf({
      ...wire,
      messages: [
        openingWire,
        { role: "user", content: "Say hi." },
        { role: "system", content: [{ type: "text", text: listing, ...mark }] },
      ],
    }),
    PROMPT,
    ANTHROPIC,
    announced,
    UNPLACED,
  );
  expect(drifted.entries.map((entry) => entry.path)).toEqual(["body.messages[1].content[0].text"]);
  expect(drifted.lifted.map((piece) => piece.path)).toEqual(["body.messages[2]"]);
  expect(drifted.report).toContain(
    "--- body.messages[1].content[0].text\tderived\n+++ body.messages[1].content\tlive\n",
  );
  expect(drifted.gaps).toEqual([
    {
      kind: "messages",
      note: "derived differs from live at body.messages[1].content[0].text (live body.messages[1].content)",
    },
  ]);
  // A key the derive alone put on the user's block: both headers name the derived path, the lifted listing beside.
  const keyed: Request = {
    ...DERIVED,
    messages: [
      opening,
      {
        role: "user",
        parts: [{ type: "text", text: "Say hello.", extras: { ...mark, extra: 1 } }],
      },
    ],
  };
  const derivedOnly = compareRequests(
    keyed,
    liveOf(own(listing)),
    PROMPT,
    ANTHROPIC,
    announced,
    UNPLACED,
  );
  expect(derivedOnly.lifted.map((piece) => piece.path)).toEqual(["body.messages[2]"]);
  expect(derivedOnly.gaps).toEqual([
    { kind: "messages", note: "derived differs from live at body.messages[1].content[0].extra" },
  ]);
  expect(derivedOnly.report).toContain(
    "--- body.messages[1].content[0].extra\tderived\n+++ body.messages[1].content[0].extra\tlive\n",
  );
  // The controls: no declaration, another role, another text, the listing the derive alone sent, and the resumed
  // history, under which a resume reads the harness's rows.
  expect(kinds(marked, own(listing), NOTHING)).toEqual(["messages"]);
  expect(kinds(marked, own(listing, "user"))).toEqual(["messages"]);
  expect(kinds(marked, own("Today's date is 2026-01-02."))).toEqual(["messages"]);
  const announcing: Request = {
    ...DERIVED,
    messages: [
      opening,
      { role: "user", parts: [{ type: "text", text: "Say hello." }] },
      asSystem(listing),
    ],
  };
  expect(
    kinds(announcing, {
      ...wire,
      messages: [openingWire, { role: "user", content: "Say hello." }],
    }),
  ).toEqual(["messages"]);
  expect(kinds(marked, own(listing), { ...announced, history: "resumed" })).toEqual(["messages"]);
  // The derive answered where the harness announced: the listing lifts whatever the lists' lengths, its mark going
  // back to the user's text where the derive marked its assistant, and both the mark and the assistant show.
  const answered: Request = {
    ...DERIVED,
    messages: [
      opening,
      { role: "user", parts: [{ type: "text", text: "Say hello." }] },
      { role: "assistant", parts: [{ type: "text", text: "Hello.", extras: mark }] },
    ],
  };
  const unanswered = compareRequests(
    answered,
    liveOf(own(listing)),
    PROMPT,
    ANTHROPIC,
    announced,
    UNPLACED,
  );
  expect(unanswered.lifted.map((piece) => piece.path)).toEqual(["body.messages[2]"]);
  expect(unanswered.entries.map((entry) => entry.path)).toEqual([
    "body.messages[1].content",
    "body.messages[2]",
  ]);
  // A listing first in the list, before the opening's: carrying marks no message before it can take, it stays a
  // difference; bare, it lifts.
  const heard: Request = {
    ...DERIVED,
    messages: [opening, { role: "user", parts: [{ type: "text", text: "Say hello." }] }],
  };
  const first = (content: JsonValue): JsonObject => ({
    ...wire,
    messages: [{ role: "system", content }, openingWire, { role: "user", content: "Say hello." }],
  });
  expect(kinds(heard, first([{ type: "text", text: another, ...mark }]))).toEqual(["messages"]);
  const lifted = compareRequests(
    heard,
    liveOf(first(another)),
    PROMPT,
    ANTHROPIC,
    announced,
    UNPLACED,
  );
  expect(lifted.gaps).toEqual([]);
  expect(lifted.lifted.map((piece) => piece.path)).toEqual(["body.messages[0]"]);
  // The opening's own listing is the derive's to render: a derive that dropped it from the opening's pieces carries
  // none, so the live one is the gap it is, never lifted.
  const pieces = `While bypass permissions mode is active: act.\n\n${budget}\n\nToday's date is 2026-01-02.`;
  const unheard: Request = {
    ...DERIVED,
    messages: [{ role: "user", parts: [{ type: "text", text: "Say hello." }] }, asSystem(pieces)],
  };
  const dropped = compareRequests(
    unheard,
    liveOf({
      ...(ANTHROPIC.render(unheard) as JsonObject),
      messages: [
        { role: "user", content: "Say hello." },
        { role: "system", content: [{ type: "text", text: `${listing}\n\n${pieces}`, ...mark }] },
      ],
    }),
    PROMPT,
    ANTHROPIC,
    announced,
    UNPLACED,
  );
  expect(dropped.lifted).toEqual([]);
  expect(dropped.gaps.map((gap) => gap.kind)).toEqual(["messages"]);
  // A user's text quoting the listing is no opening listing the derive carries: the derived count reads the rule's
  // role alone, so the dropped opening still shows.
  const quoting: Request = {
    ...unheard,
    messages: [
      { role: "user", parts: [{ type: "text", text: `Here is the list:\n\n${listing}` }] },
      asSystem(pieces),
    ],
  };
  const quoted = compareRequests(
    quoting,
    liveOf({
      ...(ANTHROPIC.render(quoting) as JsonObject),
      messages: [
        { role: "user", content: `Here is the list:\n\n${listing}` },
        { role: "system", content: [{ type: "text", text: `${listing}\n\n${pieces}`, ...mark }] },
      ],
    }),
    PROMPT,
    ANTHROPIC,
    announced,
    UNPLACED,
  );
  expect(quoted.lifted).toEqual([]);
  expect(quoted.gaps.map((gap) => gap.kind)).toEqual(["messages"]);
  // Two rules of one kind share the kind's budget: the opening's listing under the first rule lets a message the
  // second rule matches lift.
  const changed = "Skills changed:\n- other: Another skill";
  const twoRules: SetAside = {
    ...announced,
    unstable: {
      paths: [],
      namer: {
        unstableSpan: spanNamer([], [rule, { ...rule, pattern: /Skills changed:\n- [^\n]*/g }]),
      },
    },
  };
  const shared = compareRequests(
    marked,
    liveOf(own(changed)),
    PROMPT,
    ANTHROPIC,
    twoRules,
    UNPLACED,
  );
  expect(shared.gaps).toEqual([]);
  expect(shared.lifted.map((piece) => piece.path)).toEqual(["body.messages[2]"]);

  // The system message after the turn carries the budget; the listing joins its one text at the seam, after or
  // before, the mark staying on that block.
  const budgeted: Request = {
    ...DERIVED,
    messages: [
      opening,
      { role: "user", parts: [{ type: "text", text: "Say hello." }] },
      asSystem(budget),
    ],
  };
  const joined = (text: string, role = "system"): JsonObject => ({
    ...(ANTHROPIC.render(budgeted) as JsonObject),
    messages: [
      openingWire,
      { role: "user", content: "Say hello." },
      { role, content: [{ type: "text", text, ...mark }] },
    ],
  });
  const after = `${budget}\n\n${listing}`;
  expect(
    compareRequests(budgeted, liveOf(joined(after)), PROMPT, ANTHROPIC, announced, UNPLACED),
  ).toEqual({
    entries: [],
    gaps: [],
    launcherOwned: [],
    lifted: [
      {
        kind: "skill-listing",
        path: "body.messages[2].content[0].text",
        text: after,
        span: { start: budget.length + 2, end: after.length },
      },
    ],
    report: "unstable: skill-listing at body.messages[2].content[0].text\n",
  });
  const before = `${listing}\n\n${budget}`;
  expect(
    compareRequests(budgeted, liveOf(joined(before)), PROMPT, ANTHROPIC, announced, UNPLACED)
      .lifted,
  ).toEqual([
    {
      kind: "skill-listing",
      path: "body.messages[2].content[0].text",
      text: before,
      span: { start: 0, end: listing.length },
    },
  ]);
  // The controls: a cut that leaves another text, no seam, another role, and no declaration.
  expect(kinds(budgeted, joined(`${budget}x\n\n${listing}`))).toEqual(["messages"]);
  expect(kinds(budgeted, joined(`${budget}${listing}`))).toEqual(["messages"]);
  expect(kinds(budgeted, joined(after, "user"))).toEqual(["messages"]);
  expect(kinds(budgeted, joined(after), NOTHING)).toEqual(["messages"]);
  // A piece joined beside a clock the grammar owns at a measured leaf lifts, the clock set aside as any; at a leaf no
  // build measured the clock is drift and the piece rides with it.
  const clocked = (paths: string[]): SetAside => ({
    unstable: {
      paths,
      namer: { unstableSpan: spanNamer([{ pattern: CLOCK, kind: "stamp" }], [rule]) },
    },
    owned: [],
    history: "continuous",
  });
  const timed: Request = {
    ...DERIVED,
    messages: [
      opening,
      { role: "user", parts: [{ type: "text", text: "Say hello." }] },
      asSystem("At 10:00:07."),
    ],
  };
  const timedLive = (text: string): JsonObject => ({
    ...(ANTHROPIC.render(timed) as JsonObject),
    messages: [
      openingWire,
      { role: "user", content: "Say hello." },
      { role: "system", content: [{ type: "text", text, ...mark }] },
    ],
  });
  const beside = compareRequests(
    timed,
    liveOf(timedLive(`At 10:00:12.\n\n${listing}`)),
    PROMPT,
    ANTHROPIC,
    clocked(["body.messages[*].content[*].text"]),
    UNPLACED,
  );
  expect(beside.gaps).toEqual([]);
  expect(beside.lifted.map((piece) => piece.span)).toEqual([
    { start: "At 10:00:12.".length + 2, end: "At 10:00:12.".length + 2 + listing.length },
  ]);
  expect(kinds(timed, timedLive(`At 10:00:12.\n\n${listing}`), clocked([]))).toEqual(["messages"]);
});
