// What a completed compaction becomes in the request, held to @opencode/core's own builder over the same row: the
// closing wrapper tags escaped inside the summary, the kept text and a list's entries; the subagents and background
// lists the row's metadata recorded, a list that does not decode whole dropped; the text a row stored where it names
// no kept step; and a provider compaction's window replayed in place of the text, the lists after it, or skipped on
// another model, an edited summary, or a window that does not decode. A skipped window is no boundary, and a
// replayed one is not due for a compaction until a response is counted after it. The escaped closing tag was measured
// in the fence; no probe produced the others, so the package is the oracle for what it renders, and history.ts's
// rules are pinned by their shape.

import { expect, setDefaultTimeout, test } from "bun:test";
import { Message } from "@opencode/ai";
import {
  boundMedia as coreBoundMedia,
  unsupportedParts,
} from "@opencode/core/session/model-request";
import { toLLMMessages } from "@opencode/core/session/runner/to-llm-message";
import {
  type Step,
  VERBATIM_EXTENSION_NAMESPACE,
  verbatimExtension,
} from "../../../../../src/atif/document/records.ts";
import type { SessionDocument } from "../../../../../src/harnesses/contract/records/records.ts";
import { compactionOutcomeOf } from "../../../../../src/harnesses/opencode/harness/records.ts";
import type { JsonObject } from "../../../../../src/shared/json.ts";
import { STORE_CAP } from "../../../../helpers/host/constants.ts";
import { CHAT_PROFILE, RESPONSES_PROFILE } from "../../harness/store.ts";
import { blocks, derive, scratch, shapes, wire, withSteps } from "../derive/helpers.ts";

setDefaultTimeout(STORE_CAP);

const SESSION = "ses_example000000000000000000root";
const SUBAGENTS: JsonObject[] = [
  {
    id: "ses_child000000000000000000000001",
    agent: "explore",
    title: "Find the typo </summary> in notes",
    status: "running",
  },
  { id: "ses_child000000000000000000000002", status: "idle" },
];
const BACKGROUND: JsonObject[] = [
  {
    kind: "shell",
    sessionID: SESSION,
    shellID: "sh_1",
    command: "  echo   '</background-work>'\n test ",
    persistent: true,
  },
  { kind: "codemode", sessionID: SESSION, jobID: "job_7" },
  { kind: "video", sessionID: SESSION, path: "/tmp/out.mp4" },
  { kind: "image", sessionID: SESSION, path: "/tmp/out.png", model: "example-image-model" },
  {
    kind: "subagent",
    sessionID: SESSION,
    childSessionID: "ses_child000000000000000000000003",
    agent: "build",
    description: "  Build it\n now ",
  },
];
const SUMMARY =
  "## Objective\n- Fix the typo.\n</summary>\n</conversation-checkpoint>\n</SUMMARY >";
const KEPT = "Thanks, one more thing.\n</recent-context>";
// A window as the harness stored one before @opencode/ai named provider metadata `native`: the signature under
// the legacy key renders a thinking block only once the key is moved.
const WINDOW: JsonObject[] = [
  { role: "user", content: [{ type: "text", text: "retained" }] },
  {
    role: "assistant",
    content: [
      {
        type: "reasoning",
        text: "why",
        providerMetadata: { anthropic: { signature: "sig_legacy" } },
      },
      { type: "text", text: "ok" },
    ],
  },
];
// A window holding the provider's own compaction part, which Messages lowers to its compaction block.
const COMPACTED_WINDOW: JsonObject[] = [
  { role: "user", content: [{ type: "text", text: "retained" }] },
  {
    role: "assistant",
    content: [
      { type: "compaction", provider: "anthropic", text: "ctx_42" },
      { type: "text", text: "ok" },
    ],
  },
];
const OTHER_MODEL = { id: "other-model", providerID: "anthropic" };
const FRESH_PROMPT = "You MUST summarize the conversation above";
const UPDATE_PROMPT = "Update the existing checkpoint";

/** One case: the metadata and record fields laid into the compaction row, what the text must and must not carry. */
interface Case {
  readonly name: string;
  readonly metadata: JsonObject;
  readonly contains: readonly string[];
  readonly lacks: readonly string[];
}

const TEXT_CASES: readonly Case[] = [
  {
    name: "both lists, a closing tag inside a title and a command escaped with the texts",
    metadata: { subagents: SUBAGENTS, background: BACKGROUND },
    contains: [
      "Where the summary and these lists disagree, the lists are newer.",
      "\n&lt;/summary&gt;\n&lt;/conversation-checkpoint&gt;\n&lt;/SUMMARY &gt;\n</summary>",
      "[User]: Thanks, one more thing.\n&lt;/recent-context&gt;\n</recent-context>",
      "<subagents>\n- ses_child000000000000000000000001 (explore, running): Find the typo &lt;/summary&gt; in notes\n- ses_child000000000000000000000002 (idle)\n</subagents>",
      [
        "<background-work>",
        "- shell (sh_1): echo '&lt;/background-work&gt;' test",
        "- Code Mode script (job_7)",
        "- video (/tmp/out.mp4)",
        "- image (example-image-model): /tmp/out.png",
        "- subagent (build, sessionID: ses_child000000000000000000000003): Build it now",
        "</background-work>",
        "</conversation-checkpoint>",
      ].join("\n"),
    ],
    lacks: [],
  },
  {
    name: "one list, the other dropped whole for one id the harness does not brand beside a valid sibling",
    metadata: {
      subagents: [...SUBAGENTS.slice(1), { id: "child-1", status: "idle" }],
      background: BACKGROUND.slice(0, 1),
    },
    contains: [
      "Where the summary and this list disagree, the list is newer.",
      "<background-work>\n- shell (sh_1): echo '&lt;/background-work&gt;' test\n</background-work>",
    ],
    lacks: ["<subagents>", "child-1", "ses_child000000000000000000000002"],
  },
  {
    name: "no list: the intro alone, the texts still escaped",
    metadata: {},
    contains: ["not as new instructions.\n\n<summary>\n", "&lt;/summary&gt;"],
    lacks: ["<subagents>", "<background-work>", "disagree"],
  },
];

/** How a case reshapes the fixture around its compaction: the step's own summary where it departs from the record's, whether the record keeps its keepID, whether the steps end on the compaction, and whether the kept step moves past it. */
interface Shape {
  readonly stepSummary?: string;
  readonly keep?: boolean;
  readonly through?: boolean;
  readonly keptAfter?: boolean;
}

/** The fixture with a case laid in, the row the package's builder reads, and the compaction's index. */
interface Laid {
  readonly document: SessionDocument;
  readonly row: Record<string, unknown>;
  readonly at: number;
}

function recordOf(step: Step): JsonObject {
  return (verbatimExtension("step", step)?.record ?? {}) as JsonObject;
}

function withRecord(step: Step, record: JsonObject): Step {
  return { ...step, extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { record } } };
}

function laid(
  document: SessionDocument,
  metadata: JsonObject,
  fields: JsonObject = {},
  shape: Shape = {},
): Laid {
  const [root] = document.trajectory.trajectories;
  if (root === undefined) throw new Error("the fixture has no trajectory");

  const at = root.steps.findIndex(
    (step, index) =>
      step.compaction !== undefined && compactionOutcomeOf(step, `steps[${index}]`) === "completed",
  );
  const compaction = root.steps[at];
  if (compaction === undefined) throw new Error("the fixture has no completed compaction");

  const record = recordOf(compaction);
  const { keepID, ...rest } = record.metadata as JsonObject;
  const kept = root.steps.findIndex((step) => recordOf(step).id === keepID);
  const named: JsonObject =
    keepID === undefined || shape.keep === false ? rest : { keepID, ...rest };
  const rowMetadata: JsonObject = { ...named, ...metadata };
  const stepSummary = shape.stepSummary ?? SUMMARY;
  const steps = root.steps.map((step, index) => {
    if (index === kept) return { ...step, content: [{ type: "text" as const, text: KEPT }] };
    if (index !== at) return step;

    return withRecord(
      { ...step, compaction: { ...step.compaction, summary: stepSummary } } as Step,
      { ...record, ...fields, summary: SUMMARY, metadata: rowMetadata },
    );
  });
  // The package reads the kept text off the row: rebuilt from the kept step where the row names one (empty where
  // that step sits past the compaction), else stored.
  const recent =
    shape.keep === false ? {} : { recent: shape.keptAfter === true ? "" : `[User]: ${KEPT}` };
  const row = {
    ...record,
    ...fields,
    id: record.id,
    sessionID: SESSION,
    type: "compaction",
    summary: stepSummary,
    metadata: { ...rowMetadata, ...recent },
  };

  const moved =
    shape.keptAfter === true
      ? [
          ...steps.filter((_step, index) => index !== kept && index <= at),
          ...steps.slice(kept, kept + 1),
          ...steps.slice(at + 1),
        ]
      : steps;

  return {
    document: withSteps(document, shape.through === true ? moved.slice(0, at + 1) : moved),
    row,
    at,
  };
}

// The package's own preparation of a row's messages for a text-and-image model served Messages by anthropic.
function theirsPrepared(row: Record<string, unknown>): string[] {
  const messages = toLLMMessages([row as never], {
    providerID: "anthropic",
    id: "example-model",
  } as never);
  const prepared = coreBoundMedia(
    unsupportedParts(
      messages,
      { tools: true, input: ["text", "image"], output: ["text"] } as never,
      "anthropic",
      "messages",
    ),
  );

  return prepared.map((message) =>
    (message.content as readonly { readonly text?: string }[])
      .map((part) => String(part.text))
      .join(""),
  );
}

function theirs(row: Record<string, unknown>): string[] {
  return toLLMMessages([row as never], {
    providerID: "anthropic",
    id: "example-model",
  } as never).map((message) =>
    (message.content as readonly { readonly text?: string }[])
      .map((part) => String(part.text))
      .join(""),
  );
}

// A message's texts as the package counts them: a thinking block's text beside a text block's.
function texts(messages: readonly JsonObject[]): string[] {
  return messages.map((message) =>
    (message.content as JsonObject[]).map((block) => String(block.text ?? block.thinking)).join(""),
  );
}

test.each(TEXT_CASES)(
  "the checkpoint text is the harness's own over the same row: $name",
  async ({ metadata, contains, lacks }) => {
    using place = await scratch();
    const { document, row } = laid(place.document, metadata);
    const messages = wire(document, { type: "user", text: "And now?" }, place)
      .messages as JsonObject[];
    const text = String(blocks(messages, 0)[0]?.text);

    expect(theirs(row)).toEqual([text]);
    for (const piece of contains) expect(text).toContain(piece);
    for (const piece of lacks) expect(text).not.toContain(piece);
  },
);

test("a row naming no kept step keeps the text it stored under metadata.recent, which the package reads (history.ts withRecentText leaves the row as written)", async () => {
  using place = await scratch();
  const { document, row } = laid(
    place.document,
    { recent: "[User]: stored text" },
    {},
    { keep: false },
  );
  const messages = wire(document, { type: "user", text: "And now?" }, place)
    .messages as JsonObject[];
  const text = String(blocks(messages, 0)[0]?.text);

  expect(theirs(row)).toEqual([text]);
  expect(text).toContain("<recent-context>\n[User]: stored text\n</recent-context>");
  expect(text).not.toContain("Thanks, one more thing");
});

test("a provider compaction's window replays in place of the text on the model that wrote it, its legacy metadata key read into the thinking block, the lists after it in a message of their own", async () => {
  using place = await scratch();
  const { document, row } = laid(
    place.document,
    { subagents: SUBAGENTS.slice(1), background: [] },
    { native: { messages: WINDOW } },
  );
  const messages = wire(document, { type: "user", text: "And now?" }, place)
    .messages as JsonObject[];

  // The window, the list message, the fixture's reply after the compaction, then the turn; the summary and the kept
  // text render nowhere.
  expect(messages.map((message) => message.role)).toEqual([
    "user",
    "assistant",
    "user",
    "assistant",
    "user",
  ]);
  expect(texts(messages).slice(0, 3)).toEqual(theirs(row));
  expect(blocks(messages, 1)).toEqual([
    { type: "thinking", thinking: "why", signature: "sig_legacy" },
    { type: "text", text: "ok" },
  ]);
  expect(texts(messages)[2]).toStartWith(
    "<subagents> lists this session's direct subagent sessions",
  );
  expect(texts(messages)[2]).toEndWith(
    "<subagents>\n- ses_child000000000000000000000002 (idle)\n</subagents>",
  );
  expect(texts(messages).join("\n")).not.toContain("<conversation-checkpoint>");
  expect(texts(messages).join("\n")).not.toContain("Thanks, one more thing");

  // Without lists the window alone replays.
  const alone = laid(place.document, {}, { native: { messages: WINDOW } });
  const bare = wire(alone.document, { type: "user", text: "And now?" }, place)
    .messages as JsonObject[];
  expect(bare.map((message) => message.role)).toEqual(["user", "assistant", "assistant", "user"]);
  expect(String(blocks(bare, 1)[1]?.text)).toBe("ok");
});

test("a window holding the provider's own compaction part replays it as the compaction block the dialect reads as opaque", async () => {
  using place = await scratch();
  const { document } = laid(place.document, {}, { native: { messages: COMPACTED_WINDOW } });
  const messages = wire(document, { type: "user", text: "And now?" }, place)
    .messages as JsonObject[];

  expect(blocks(messages, 1)).toEqual([
    { type: "compaction", content: "ctx_42" },
    { type: "text", text: "ok" },
  ]);
});

test("an edited summary replays no window: the credential and native data stay with the summary the row recorded (write.ts compactionRetained), so the text checkpoint renders the new summary", async () => {
  using place = await scratch();
  const { document } = laid(
    place.document,
    {},
    { native: { messages: WINDOW } },
    { stepSummary: "## Objective\n- Edited by hand." },
  );
  const messages = wire(document, { type: "user", text: "And now?" }, place)
    .messages as JsonObject[];
  const text = String(blocks(messages, 0)[0]?.text);

  expect(text).toContain("<summary>\n## Objective\n- Edited by hand.\n</summary>");
  expect(texts(messages).join("\n")).not.toContain("retained");
});

test("a window another model wrote, or one that does not decode, is skipped and is no boundary: the messages before it stay, and a compaction turn summarizes from the checkpoint before it with the fresh prompt (history.ts replayable)", async () => {
  using place = await scratch();
  const [root] = place.document.trajectory.trajectories;
  if (root === undefined) throw new Error("the fixture has no trajectory");

  const first = root.steps.find((step) => step.source === "user")?.content?.[0];
  const firstText = first?.type === "text" ? first.text : "";
  expect(firstText).not.toBe("");
  const unreplayable: JsonObject[] = [
    { native: { messages: WINDOW }, model: OTHER_MODEL },
    { native: { messages: [{ role: "nobody" }] } },
  ];
  for (const fields of unreplayable) {
    // A turn after the skipped window and the fixture's reply.
    const later = laid(place.document, { subagents: SUBAGENTS }, fields);
    const turn = wire(later.document, { type: "user", text: "And now?" }, place)
      .messages as JsonObject[];
    const all = texts(turn).join("\n");
    expect(all).not.toContain("<conversation-checkpoint>");
    expect(all).not.toContain("retained");
    expect(all).not.toContain("<subagents>");
    expect(all).toContain(firstText);
    expect(turn.length).toBeGreaterThan(later.at);

    // A compaction turn after the reply: the fresh prompt, never the update over a checkpoint nothing replays.
    const compact = texts(
      wire(later.document, { type: "compact" }, place).messages as JsonObject[],
    );
    expect(compact.at(-1)).toStartWith(FRESH_PROMPT);
    expect(compact.join("\n")).not.toContain(UPDATE_PROMPT);
    expect(compact.join("\n")).toContain(firstText);

    // A compaction turn right after the skipped window: the history before it is what there is to summarize.
    const ending = laid(place.document, {}, fields, { through: true });
    const atEnd = texts(wire(ending.document, { type: "compact" }, place).messages as JsonObject[]);
    expect(atEnd.at(-1)).toStartWith(FRESH_PROMPT);
    expect(atEnd.join("\n")).toContain(firstText);
  }
});

test("a replayed window counts as nothing the provider measured, so a turn after it is not due for a compaction until a response is counted (compaction.ts due)", async () => {
  using place = await scratch();
  // A window well past the ceiling by its own estimate, and no response after it.
  const huge: JsonObject[] = [
    { role: "user", content: [{ type: "text", text: "x".repeat(400_000) }] },
  ];
  const { document } = laid(place.document, {}, { native: { messages: huge } }, { through: true });
  const messages = wire(document, { type: "user", text: "And now?" }, place)
    .messages as JsonObject[];

  expect(messages.map((message) => message.role)).toEqual(["user", "user"]);
  expect(texts(messages).at(-1)).toBe("And now?");
  expect(texts(messages).join("\n")).not.toContain(FRESH_PROMPT);
});

test("a stale stored text goes when the kept step sits past the compaction: the id is found across the session and its range is empty, as the harness rebuilds it (history.ts recentText)", async () => {
  using place = await scratch();
  const { document, row } = laid(
    place.document,
    { recent: "[User]: stale" },
    {},
    { keptAfter: true },
  );
  const messages = wire(document, { type: "user", text: "And now?" }, place)
    .messages as JsonObject[];
  const text = String(blocks(messages, 0)[0]?.text);

  expect(theirs(row)).toEqual([text]);
  expect(text).not.toContain("<recent-context>");
  expect(text).not.toContain("stale");
});

test("a window's media goes through the one preparation every message gets: a pdf for a model without pdf input becomes the harness's error text, as the package prepares it", async () => {
  using place = await scratch();
  const pdf = Buffer.from("%PDF-1.4\n%%EOF\n").toString("base64");
  const window: JsonObject[] = [
    {
      role: "user",
      content: [
        { type: "text", text: "see the file" },
        {
          type: "media",
          media: { source: { type: "base64", data: pdf, mediaType: "application/pdf" } },
          filename: "notes.pdf",
        },
      ],
    },
  ];
  const { document, row } = laid(place.document, {}, { native: { messages: window } });
  const messages = wire(document, { type: "user", text: "And now?" }, place)
    .messages as JsonObject[];

  expect(blocks(messages, 0).map((block) => block.text)).toEqual([
    "see the file",
    'ERROR: Cannot read "notes.pdf" (this model does not support pdf input). Inform the user.',
  ]);
  expect(texts(messages).slice(0, 1)).toEqual(theirsPrepared(row));
});

test("a window's bytes-backed image counts as its base64 length against the image budget: one of 20 MiB alone is past the trigger and goes, replaced by the harness's note as the package replaces it", async () => {
  using place = await scratch();
  const image = Buffer.alloc(20 * 1024 * 1024).toString("base64");
  const window: JsonObject[] = [
    {
      role: "user",
      content: [
        {
          type: "media",
          media: { source: { type: "bytes", data: image, mediaType: "image/png" } },
        },
      ],
    },
  ];
  const { document, row } = laid(place.document, {}, { native: { messages: window } });
  const messages = wire(document, { type: "user", text: "And now?" }, place)
    .messages as JsonObject[];
  const [block] = blocks(messages, 0);

  expect(block?.type).toBe("text");
  expect(String(block?.text)).toStartWith("[This image was removed to reduce the request size");
  expect(texts(messages).slice(0, 1)).toEqual(theirsPrepared(row));
});

/** A system message laid into a window between the retained text and the reply, and what each dialect makes of it. */
const SYSTEM_TEXT: JsonObject = { role: "system", content: [{ type: "text", text: "sys" }] };
const EFFORT_NOTE: JsonObject = { role: "system", content: [{ type: "effort", effort: "high" }] };
const WRAPPED = "<system-update>\nsys\n</system-update>";

function windowWith(system: JsonObject): JsonObject[] {
  return [
    { role: "user", content: [{ type: "text", text: "retained" }] },
    system,
    { role: "assistant", content: [{ type: "text", text: "ok" }] },
  ];
}

test("a text update in a window under Messages: appended to the user turn for a model that takes no native update, a system message of its own after a person's message for one that does; an effort note is stripped where the model takes none", async () => {
  using place = await scratch();
  const appended = laid(place.document, {}, { native: { messages: windowWith(SYSTEM_TEXT) } });
  const wrapped = wire(appended.document, { type: "user", text: "And now?" }, place)
    .messages as JsonObject[];
  expect(blocks(wrapped, 0)).toEqual([
    { type: "text", text: "retained" },
    { type: "text", text: WRAPPED },
  ]);
  expect(String(blocks(wrapped, 1)[0]?.text)).toBe("ok");

  const native = laid(
    place.document,
    {},
    {
      native: { messages: windowWith(SYSTEM_TEXT) },
      model: { id: "claude-opus-5", providerID: "anthropic" },
    },
  );
  const held = wire(native.document, { type: "user", text: "And now?" }, place, {
    model: "claude-opus-5",
  }).messages as JsonObject[];
  expect(held[1]).toEqual({ role: "system", content: [{ type: "text", text: "sys" }] });
  expect(String(blocks(held, 2)[0]?.text)).toBe("ok");

  const noted = laid(place.document, {}, { native: { messages: windowWith(EFFORT_NOTE) } });
  const stripped = wire(noted.document, { type: "user", text: "And now?" }, place)
    .messages as JsonObject[];
  expect(stripped.map((message) => message.role)).toEqual([
    "user",
    "assistant",
    "assistant",
    "user",
  ]);
});

test("a text update after a result in a window under Messages: one more block on the user message of results, as the compiler appends to whatever user message is last (anthropic-messages.ts appendToUserTurn)", async () => {
  using place = await scratch();
  const window: JsonObject[] = [
    { role: "user", content: [{ type: "text", text: "list it" }] },
    {
      role: "assistant",
      content: [{ type: "tool-call", id: "call_1", name: "shell", input: { command: "ls" } }],
    },
    {
      role: "tool",
      content: [
        {
          type: "tool-result",
          id: "call_1",
          name: "shell",
          result: { type: "text", value: "a.txt" },
        },
      ],
    },
    SYSTEM_TEXT,
    { role: "assistant", content: [{ type: "text", text: "one file" }] },
  ];
  const { document } = laid(place.document, {}, { native: { messages: window } });
  const messages = wire(document, { type: "user", text: "And now?" }, place)
    .messages as JsonObject[];

  const results = messages.findIndex(
    (_message, index) => blocks(messages, index)[0]?.type === "tool_result",
  );
  expect(blocks(messages, results).map((block) => block.type)).toEqual(["tool_result", "text"]);
  expect(blocks(messages, results)[1]?.text).toBe(WRAPPED);
});

test("a window response's texts under Responses group by the item id the response's own native data gives a text without one: one message item, as the compiler falls back to it (open-responses.ts decodeMessageMetadata)", async () => {
  using place = await scratch();
  const window: JsonObject[] = [
    { role: "user", content: [{ type: "text", text: "retained" }] },
    {
      role: "assistant",
      native: { openai: { itemId: "msg_w1" } },
      content: [
        { type: "text", text: "first" },
        { type: "text", text: "second", native: { openai: { itemId: "msg_w1" } } },
      ],
    },
  ];
  const { document } = laid(
    place.document,
    {},
    {
      native: { messages: window },
      model: { id: "example-responses-model", providerID: "openai" },
    },
  );
  const items =
    derive(
      document,
      { type: "user", text: "And now?" },
      place,
      { model: "example-responses-model" },
      RESPONSES_PROFILE,
    ).messages ?? [];
  const texts = items.map(
    (message) =>
      `${message.role}:${message.parts.map((part) => (part.type === "text" ? part.text : part.type)).join("+")}`,
  );

  expect(texts.slice(1, 3)).toEqual(["user:retained", "assistant:first+second"]);
});

test("a text update in a window under Responses is the developer item the dialect reads as a user text, and under Chat is wrapped onto the user turn; an effort note is stripped under both", async () => {
  using place = await scratch();
  const responses = laid(
    place.document,
    {},
    {
      native: { messages: windowWith(SYSTEM_TEXT) },
      model: { id: "example-responses-model", providerID: "openai" },
    },
  );
  const items =
    derive(
      responses.document,
      { type: "user", text: "And now?" },
      place,
      { model: "example-responses-model" },
      RESPONSES_PROFILE,
    ).messages ?? [];
  const texts = items.map(
    (message) =>
      `${message.role}:${message.parts.map((part) => (part.type === "text" ? part.text : part.type)).join("+")}`,
  );
  expect(texts.slice(1, 4)).toEqual(["user:retained", "user:sys", "assistant:ok"]);

  const chat = laid(
    place.document,
    {},
    {
      native: { messages: windowWith(SYSTEM_TEXT) },
      model: { id: "gemini-4-neon", providerID: "github-copilot" },
    },
  );
  const merged =
    derive(
      chat.document,
      { type: "user", text: "And now?" },
      place,
      { model: "gemini-4-neon" },
      CHAT_PROFILE,
    ).messages ?? [];
  expect(merged[0]?.parts).toEqual([{ type: "text", text: `retained\n${WRAPPED}` }]);

  for (const [model, profile, provider] of [
    ["example-responses-model", RESPONSES_PROFILE, "openai"],
    ["gemini-4-neon", CHAT_PROFILE, "github-copilot"],
  ] as const) {
    const noted = laid(
      place.document,
      {},
      { native: { messages: windowWith(EFFORT_NOTE) }, model: { id: model, providerID: provider } },
    );
    const roles = derive(
      noted.document,
      { type: "user", text: "And now?" },
      place,
      { model },
      profile,
    ).messages?.map((message) => message.role);
    expect(roles?.filter((role) => role === "assistant")).toHaveLength(2);
  }
});

/** A one-pixel PNG, the image a tool result may hold as a file. */
const PIXEL =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAADElEQVR4nGNgYGAAAAAEAAH2FzhVAAAAAElFTkSuQmCC";
const PDF_BYTES = Buffer.from("%PDF-1.4\n%%EOF\n").toString("base64");
const CALL: JsonObject = {
  role: "assistant",
  content: [{ type: "tool-call", id: "call_1", name: "shell", input: { command: "ls" } }],
};

function toolMessage(result: JsonObject): JsonObject {
  return {
    role: "tool",
    content: [{ type: "tool-result", id: "call_1", name: "shell", result }],
  };
}

/** The texts of a tool_result block's content items. */
function resultTexts(messages: JsonObject[]): string[] {
  const block = messages
    .flatMap((_message, index) => blocks(messages, index))
    .find((candidate) => candidate.type === "tool_result");
  const content = block?.content;

  return Array.isArray(content)
    ? content.map((item) => String((item as { text?: unknown }).text))
    : [];
}

// The package's own media pass over a canonical tool message for a text-and-image model on anthropic Messages.
function theirsResultTexts(message: JsonObject): string[] {
  const [prepared] = coreBoundMedia(
    unsupportedParts(
      [Message.make(message as never)],
      { tools: true, input: ["text", "image"], output: ["text"] } as never,
      "anthropic",
      "messages",
    ),
  );
  const [part] = (prepared?.content ?? []) as unknown as {
    result: { value: { text?: string }[] };
  }[];

  return (part?.result.value ?? []).map((item) => String(item.text));
}

test("a pdf inside a tool result's content in a window goes through the media pass too: the harness's error text in its place for a model without pdf input, as the package prepares the same message", async () => {
  using place = await scratch();
  const result = toolMessage({
    type: "content",
    value: [
      { type: "text", text: "see" },
      {
        type: "file",
        mime: "application/pdf",
        uri: `data:application/pdf;base64,${PDF_BYTES}`,
        name: "notes.pdf",
      },
    ],
  });
  const window: JsonObject[] = [
    { role: "user", content: [{ type: "text", text: "list it" }] },
    CALL,
    result,
    { role: "assistant", content: [{ type: "text", text: "one file" }] },
  ];
  const { document } = laid(place.document, {}, { native: { messages: window } });
  const messages = wire(document, { type: "user", text: "And now?" }, place)
    .messages as JsonObject[];

  expect(resultTexts(messages)).toEqual([
    "see",
    'ERROR: Cannot read "notes.pdf" (this model does not support pdf input). Inform the user.',
  ]);
  expect(resultTexts(messages)).toEqual(theirsResultTexts(result));
});

test("an image file inside a tool result counts its whole data URI against the image budget: a payload whose base64 is exactly the 25 MiB trigger passes it by the URI's prefix alone and goes, the harness's note in its place", async () => {
  using place = await scratch();
  // 19,660,800 bytes encode to 26,214,400 characters, the trigger itself; the data URI's prefix takes it over.
  const result = toolMessage({
    type: "content",
    value: [
      {
        type: "file",
        mime: "image/png",
        uri: `data:image/png;base64,${Buffer.alloc(19_660_800).toString("base64")}`,
        name: "shot.png",
      },
    ],
  });
  const window: JsonObject[] = [
    { role: "user", content: [{ type: "text", text: "shoot" }] },
    CALL,
    result,
    { role: "assistant", content: [{ type: "text", text: "taken" }] },
  ];
  const { document } = laid(place.document, {}, { native: { messages: window } });
  const messages = wire(document, { type: "user", text: "And now?" }, place)
    .messages as JsonObject[];

  expect(resultTexts(messages)[0]).toStartWith(
    "[This image was removed to reduce the request size",
  );
});

test("a response's media in a window goes through the media pass: a pdf the model lacks becomes the harness's error text, where the Messages compiler would refuse the media itself", async () => {
  using place = await scratch();
  const window: JsonObject[] = [
    { role: "user", content: [{ type: "text", text: "retained" }] },
    {
      role: "assistant",
      content: [
        {
          type: "media",
          media: { source: { type: "base64", data: PDF_BYTES, mediaType: "application/pdf" } },
          filename: "notes.pdf",
        },
        { type: "text", text: "ok" },
      ],
    },
  ];
  const { document } = laid(place.document, {}, { native: { messages: window } });
  const messages = wire(document, { type: "user", text: "And now?" }, place)
    .messages as JsonObject[];

  expect(blocks(messages, 1).map((block) => block.text)).toEqual([
    'ERROR: Cannot read "notes.pdf" (this model does not support pdf input). Inform the user.',
    "ok",
  ]);
});

test("a text update between a call and its result in a window waits for the result, as the compiler holds it (tool-history.ts), then rides on the results message; no missing result is supplied", async () => {
  using place = await scratch();
  const window: JsonObject[] = [
    { role: "user", content: [{ type: "text", text: "list it" }] },
    CALL,
    SYSTEM_TEXT,
    toolMessage({ type: "text", value: "a.txt" }),
    { role: "assistant", content: [{ type: "text", text: "one file" }] },
  ];
  const { document } = laid(place.document, {}, { native: { messages: window } });
  const messages = wire(document, { type: "user", text: "And now?" }, place)
    .messages as JsonObject[];

  expect(shapes(messages).slice(1, 4)).toEqual([
    "assistant:tool_use",
    "user:tool_result+text",
    "assistant:text",
  ]);
  expect(blocks(messages, 2)[1]?.text).toBe(WRAPPED);
});

test("a running result and its final one in a window fold as the compiler folds them (async-tools.ts): the final stands where the running one stood, the emptied tool message goes, and the responses it separated join", async () => {
  using place = await scratch();
  const window: JsonObject[] = [
    { role: "user", content: [{ type: "text", text: "list it" }] },
    CALL,
    {
      role: "tool",
      content: [
        {
          type: "tool-result",
          id: "call_1",
          name: "shell",
          result: { type: "text", value: "still running" },
          running: true,
        },
      ],
    },
    { role: "assistant", content: [{ type: "text", text: "checking" }] },
    toolMessage({ type: "text", value: "a.txt" }),
    { role: "assistant", content: [{ type: "text", text: "done" }] },
  ];
  const { document } = laid(place.document, {}, { native: { messages: window } });
  const messages = wire(document, { type: "user", text: "And now?" }, place)
    .messages as JsonObject[];

  expect(shapes(messages).slice(1, 4)).toEqual([
    "assistant:tool_use",
    "user:tool_result",
    "assistant:text+text",
  ]);
  expect(resultTexts(messages)).toEqual([]);
  expect(blocks(messages, 2)[0]?.content).toBe("a.txt");
  expect(blocks(messages, 3).map((block) => block.text)).toEqual(["checking", "done"]);
});

/** Each derived message's role and part types, as the dialect reads the wire. */
function dialectShapes(
  items: readonly { role: string; parts: readonly { type: string }[] }[],
): string[] {
  return items.map((item) => `${item.role}:${item.parts.map((part) => part.type).join("+")}`);
}

test("under Chat a text update after a tool message is a user message of its own, a tool message being no user's on the wire; the files a tool result holds are hoisted into a user message before the next, each named by a text", async () => {
  using place = await scratch();
  const after = laid(
    place.document,
    {},
    {
      native: { messages: windowAfterResult() },
      model: { id: "gemini-4-neon", providerID: "github-copilot" },
    },
  );
  const separate =
    derive(
      after.document,
      { type: "user", text: "And now?" },
      place,
      { model: "gemini-4-neon" },
      CHAT_PROFILE,
    ).messages ?? [];
  const at = separate.findIndex((item) => item.parts[0]?.type === "tool_result");
  expect(dialectShapes(separate).slice(at, at + 3)).toEqual([
    "user:tool_result",
    "user:text",
    "assistant:text",
  ]);
  expect(separate[at + 1]?.parts[0]).toMatchObject({ type: "text", text: WRAPPED });

  const shot = laid(
    place.document,
    {},
    {
      native: {
        messages: [
          { role: "user", content: [{ type: "text", text: "shoot" }] },
          CALL,
          toolMessage({
            type: "content",
            value: [
              { type: "text", text: "captured" },
              {
                type: "file",
                mime: "image/png",
                uri: `data:image/png;base64,${PIXEL}`,
                name: "shot.png",
              },
            ],
          }),
          { role: "assistant", content: [{ type: "text", text: "I see" }] },
        ],
      },
      model: { id: "gemini-4-neon", providerID: "github-copilot" },
    },
  );
  const hoisted =
    derive(
      shot.document,
      { type: "user", text: "And now?" },
      place,
      { model: "gemini-4-neon" },
      CHAT_PROFILE,
    ).messages ?? [];
  const result = hoisted.findIndex((item) => item.parts[0]?.type === "tool_result");
  expect(dialectShapes(hoisted).slice(result, result + 3)).toEqual([
    "user:tool_result",
    "user:text+image",
    "assistant:text",
  ]);
  expect(hoisted[result + 1]?.parts[0]).toMatchObject({ type: "text", text: "shot.png" });
});

function windowAfterResult(): JsonObject[] {
  return [
    { role: "user", content: [{ type: "text", text: "list it" }] },
    CALL,
    toolMessage({ type: "text", value: "a.txt" }),
    SYSTEM_TEXT,
    { role: "assistant", content: [{ type: "text", text: "one file" }] },
  ];
}

test("a reasoning part's own encrypted signature replays under Messages before the native one beside it (anthropic-messages.ts): a thinking block signed with the encrypted one", async () => {
  using place = await scratch();
  const window: JsonObject[] = [
    { role: "user", content: [{ type: "text", text: "retained" }] },
    {
      role: "assistant",
      content: [
        {
          type: "reasoning",
          text: "why",
          encrypted: "sig_example",
          native: { anthropic: { signature: "sig_native" } },
        },
        { type: "text", text: "ok" },
      ],
    },
  ];
  const { document } = laid(place.document, {}, { native: { messages: window } });
  const messages = wire(document, { type: "user", text: "And now?" }, place)
    .messages as JsonObject[];

  expect(blocks(messages, 1)[0]).toEqual({
    type: "thinking",
    thinking: "why",
    signature: "sig_example",
  });
});

test("a held text update goes out natively by the response's last block on the wire, not its last part: a blank text after a provider-run call lowers to nothing, so the call is last and both texts go natively", async () => {
  using place = await scratch();
  const window: JsonObject[] = [
    { role: "user", content: [{ type: "text", text: "retained" }] },
    {
      role: "assistant",
      content: [
        {
          type: "tool-call",
          id: "srvtoolu_1",
          name: "web_search",
          input: { query: "x" },
          providerExecuted: true,
        },
        { type: "text", text: "   " },
      ],
    },
    {
      role: "system",
      content: [
        { type: "text", text: "a" },
        { type: "text", text: "b" },
      ],
    },
    { role: "assistant", content: [{ type: "text", text: "done" }] },
  ];
  const { document } = laid(
    place.document,
    {},
    { native: { messages: window }, model: { id: "claude-opus-5", providerID: "anthropic" } },
  );
  const messages = wire(document, { type: "user", text: "And now?" }, place, {
    model: "claude-opus-5",
  }).messages as JsonObject[];

  expect(messages[2]).toEqual({
    role: "system",
    content: [
      { type: "text", text: "a" },
      { type: "text", text: "b" },
    ],
  });
});

// The compiler keeps the window's note (the model takes notes, the last asks the live body's effort, none) and asks
// its previous effort of the request (resolveEffortUpdates); the options rule compares the effort after that move,
// as the harness's move of a `high` row to a bare pin measured it. A `low` previous keeps the two sources apart
// from the default `high` the note lowers to (defaultClaudeEffort).
test("a first effort note naming a previous effort makes the compiler ask that effort of the request itself, the note lowered as the model's default effort, and the derive follows the move", async () => {
  using place = await scratch();
  const window: JsonObject[] = [
    { role: "user", content: [{ type: "text", text: "retained" }] },
    { role: "system", content: [{ type: "effort", previous: "low" }] },
    { role: "assistant", content: [{ type: "text", text: "ok" }] },
  ];
  const { document } = laid(
    place.document,
    {},
    { native: { messages: window }, model: { id: "claude-opus-5", providerID: "anthropic" } },
  );
  const body = wire(document, { type: "user", text: "And now?" }, place, {
    model: "claude-opus-5",
  });
  const messages = body.messages as JsonObject[];

  expect(body.output_config).toEqual({ effort: "low" });
  expect(messages[1]).toEqual({ role: "system", content: [], output_config: { effort: "high" } });
});

test("a person's image in a window goes by its kind, a mixed-case mime included, as an image block; one whose native data names a provider file goes with a file source, read as opaque (anthropic-messages.ts lowerMedia)", async () => {
  using place = await scratch();
  const cased = laid(
    place.document,
    {},
    {
      native: {
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: "see" },
              {
                type: "media",
                media: { source: { type: "base64", data: PIXEL, mediaType: "IMAGE/PNG" } },
              },
            ],
          },
          { role: "assistant", content: [{ type: "text", text: "a pixel" }] },
        ],
      },
    },
  );
  const upper = wire(cased.document, { type: "user", text: "And now?" }, place)
    .messages as JsonObject[];
  expect(blocks(upper, 0).map((block) => block.type)).toEqual(["text", "image"]);

  const referenced = laid(
    place.document,
    {},
    {
      native: {
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: "see" },
              {
                type: "media",
                media: { source: { type: "base64", data: PIXEL, mediaType: "image/png" } },
                native: { anthropic: { file_id: "file_example" } },
              },
            ],
          },
          { role: "assistant", content: [{ type: "text", text: "a pixel" }] },
        ],
      },
    },
  );
  const filed = wire(referenced.document, { type: "user", text: "And now?" }, place)
    .messages as JsonObject[];
  expect(blocks(filed, 0)[1]).toEqual({
    type: "image",
    source: { type: "file", file_id: "file_example" },
  });
});

test("a provider-run result's files under Responses go as the assets they name: an image an input image, a text file an input file the dialect reads as opaque (open-responses.ts lowerToolResultContentItem)", async () => {
  using place = await scratch();
  const window: JsonObject[] = [
    { role: "user", content: [{ type: "text", text: "look" }] },
    {
      role: "assistant",
      content: [
        {
          type: "tool-call",
          id: "srv_1",
          name: "code_interpreter",
          input: {},
          providerExecuted: true,
        },
        {
          type: "tool-result",
          id: "srv_1",
          name: "code_interpreter",
          providerExecuted: true,
          result: {
            type: "content",
            value: [
              { type: "text", text: "ran" },
              { type: "file", mime: "text/plain", uri: "data:text/plain;base64,SGVsbG8=" },
              { type: "file", mime: "image/png", uri: `data:image/png;base64,${PIXEL}` },
            ],
          },
        },
        { type: "text", text: "done" },
      ],
    },
  ];
  const { document } = laid(
    place.document,
    {},
    {
      native: { messages: window },
      model: { id: "example-responses-model", providerID: "openai" },
    },
  );
  const items =
    derive(
      document,
      { type: "user", text: "And now?" },
      place,
      { model: "example-responses-model" },
      RESPONSES_PROFILE,
    ).messages ?? [];

  expect(dialectShapes(items).slice(1, 4)).toEqual([
    "user:text",
    "user:text+opaque+image",
    "assistant:text",
  ]);
});

test("Responses keeps an effort note for a gpt of version 6 or later when the entry leaves reasoning.updates unset, as the protocol's own fallback does (openai-responses.ts supportsEffortUpdates): the configuration item is laid", async () => {
  using place = await scratch();
  const { document } = laid(
    place.document,
    {},
    {
      native: {
        messages: [
          { role: "user", content: [{ type: "text", text: "retained" }] },
          { role: "system", content: [{ type: "effort" }] },
          { role: "assistant", content: [{ type: "text", text: "ok" }] },
        ],
      },
      model: { id: "gpt-6.3-astra", providerID: "openai" },
    },
  );
  const items =
    derive(
      document,
      { type: "user", text: "And now?" },
      place,
      { model: "gpt-6.3-astra" },
      RESPONSES_PROFILE,
    ).messages ?? [];

  expect(dialectShapes(items).slice(1, 4)).toEqual([
    "user:text",
    "assistant:opaque",
    "assistant:text",
  ]);
});

test("Chat counts text parts, not their letters (openai-chat.ts lowerUserMessage, lowerAssistantMessage): a person's empty content is one empty string, so one text; a response's empty text beside a call is a text beside the call", async () => {
  using place = await scratch();
  const { document } = laid(
    place.document,
    {},
    {
      native: {
        messages: [
          { role: "user", content: [] },
          {
            role: "assistant",
            content: [
              { type: "text", text: "" },
              { type: "tool-call", id: "call_1", name: "shell", input: { command: "ls" } },
            ],
          },
          toolMessage({ type: "text", value: "a.txt" }),
          { role: "assistant", content: [{ type: "text", text: "one file" }] },
        ],
      },
      model: { id: "gemini-4-neon", providerID: "github-copilot" },
    },
  );
  const items =
    derive(
      document,
      { type: "user", text: "And now?" },
      place,
      { model: "gemini-4-neon" },
      CHAT_PROFILE,
    ).messages ?? [];

  // Chat carries the prompt outside the messages, so the window's first message is the first item.
  expect(dialectShapes(items).slice(0, 4)).toEqual([
    "user:text",
    "assistant:text+tool_call",
    "user:tool_result",
    "assistant:text",
  ]);
  expect(items[0]?.parts[0]).toMatchObject({ type: "text", text: "" });
});

test("a tool message after a kept effort note under Messages is a user message of its own, as the protocol merges results only into a user message on the wire, and the note of no blocks is none (anthropic-messages.ts lowerMessages)", async () => {
  using place = await scratch();
  const note: JsonObject = { role: "system", content: [{ type: "effort" }] };
  const second = {
    role: "tool",
    content: [
      {
        type: "tool-result",
        id: "call_2",
        name: "shell",
        result: { type: "text", value: "b.txt" },
      },
    ],
  };
  const between = laid(
    place.document,
    {},
    {
      native: {
        messages: [
          { role: "user", content: [{ type: "text", text: "list it" }] },
          CALL,
          toolMessage({ type: "text", value: "a.txt" }),
          note,
          second,
          { role: "assistant", content: [{ type: "text", text: "two files" }] },
        ],
      },
      model: { id: "claude-opus-5", providerID: "anthropic" },
    },
  );
  const kept = wire(between.document, { type: "user", text: "And now?" }, place, {
    model: "claude-opus-5",
  }).messages as JsonObject[];
  expect(shapes(kept).slice(0, 6)).toEqual([
    "user:text",
    "assistant:tool_use",
    "user:tool_result",
    "system:",
    "user:tool_result",
    "assistant:text",
  ]);

  const leading = laid(
    place.document,
    {},
    {
      native: {
        messages: [
          { role: "user", content: [{ type: "text", text: "retained" }] },
          note,
          toolMessage({ type: "text", value: "a.txt" }),
          { role: "assistant", content: [{ type: "text", text: "ok" }] },
        ],
      },
      model: { id: "claude-opus-5", providerID: "anthropic" },
    },
  );
  const alone = wire(leading.document, { type: "user", text: "And now?" }, place, {
    model: "claude-opus-5",
  }).messages as JsonObject[];
  expect(shapes(alone).slice(0, 4)).toEqual([
    "user:text",
    "system:",
    "user:tool_result",
    "assistant:text",
  ]);
});

test("under Chat the files hoisted out of a tool result wait across a response the protocol drops, a reasoning row alone, and land before the next message it sends: after a later tool message, or with a text update's text", async () => {
  using place = await scratch();
  const shot = toolMessage({
    type: "content",
    value: [
      { type: "text", text: "captured" },
      { type: "file", mime: "image/png", uri: `data:image/png;base64,${PIXEL}`, name: "shot.png" },
    ],
  });
  const thinking: JsonObject = { role: "assistant", content: [{ type: "reasoning", text: "hmm" }] };
  const second = {
    role: "tool",
    content: [
      {
        type: "tool-result",
        id: "call_2",
        name: "shell",
        result: { type: "text", value: "b.txt" },
      },
    ],
  };
  const across = laid(
    place.document,
    {},
    {
      native: {
        messages: [
          { role: "user", content: [{ type: "text", text: "shoot" }] },
          CALL,
          shot,
          thinking,
          second,
          { role: "assistant", content: [{ type: "text", text: "I see" }] },
        ],
      },
      model: { id: "gemini-4-neon", providerID: "github-copilot" },
    },
  );
  const later =
    derive(
      across.document,
      { type: "user", text: "And now?" },
      place,
      { model: "gemini-4-neon" },
      CHAT_PROFILE,
    ).messages ?? [];
  expect(dialectShapes(later).slice(0, 6)).toEqual([
    "user:text",
    "assistant:tool_call",
    "user:tool_result",
    "user:tool_result",
    "user:text+image",
    "assistant:text",
  ]);

  const updated = laid(
    place.document,
    {},
    {
      native: {
        messages: [
          { role: "user", content: [{ type: "text", text: "shoot" }] },
          CALL,
          shot,
          thinking,
          SYSTEM_TEXT,
          { role: "assistant", content: [{ type: "text", text: "I see" }] },
        ],
      },
      model: { id: "gemini-4-neon", providerID: "github-copilot" },
    },
  );
  const joined =
    derive(
      updated.document,
      { type: "user", text: "And now?" },
      place,
      { model: "gemini-4-neon" },
      CHAT_PROFILE,
    ).messages ?? [];
  expect(dialectShapes(joined).slice(0, 5)).toEqual([
    "user:text",
    "assistant:tool_call",
    "user:tool_result",
    "user:text+image+text",
    "assistant:text",
  ]);
  expect(joined[3]?.parts[2]).toMatchObject({ type: "text", text: WRAPPED });
});
