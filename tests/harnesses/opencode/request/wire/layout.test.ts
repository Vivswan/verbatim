// What layout.ts names each wire message by: the built message it renders, under the protocols' own shape rules.

import { expect, setDefaultTimeout, test } from "bun:test";
import { sha256Urn } from "../../../../../src/atif/document/blobs.ts";
import type { Step } from "../../../../../src/atif/document/records.ts";
import { PACKAGES } from "../../../../../src/harnesses/opencode/harness/provider.ts";
import { compactionOutcomeOf } from "../../../../../src/harnesses/opencode/harness/records.ts";
import {
  switchedBuilt,
  textBuilt,
} from "../../../../../src/harnesses/opencode/request/history/render.ts";
import {
  layoutOrigins,
  type Route,
} from "../../../../../src/harnesses/opencode/request/wire/layout.ts";
import { anthropic } from "../../../../../src/request/anthropic.ts";
import { DIALECTS } from "../../../../../src/request/dialects.ts";
import type { Message, Origin } from "../../../../../src/request/records.ts";
import type { JsonObject } from "../../../../../src/shared/json.ts";
import { STORE_CAP } from "../../../../helpers/host/constants.ts";
import { CHAT_PROFILE, RESPONSES_PROFILE } from "../../harness/store.ts";
import {
  blocks,
  CHAT_MODEL,
  chatMessages,
  derive,
  RESPONSES_MODEL,
  response,
  responsesInput,
  scratch,
  stored,
  USER_STEP,
  withSteps,
} from "../derive/helpers.ts";

setDefaultTimeout(STORE_CAP);

test("every message names what it renders: the checkpoint its compaction step, one result its call, two results their step, and every system block the prompt", async () => {
  using place = await scratch();
  const [root] = place.document.trajectory.trajectories;
  if (root === undefined) throw new Error("the fixture has no trajectory");

  const completed = root.steps.findLastIndex(
    (step, index) =>
      step.compaction !== undefined && compactionOutcomeOf(step, `steps[${index}]`) === "completed",
  );
  const reply = root.steps.findIndex((step, index) => index > completed && step.source === "agent");
  const turned = derive(place.document, { type: "user", text: "And now?" }, place);
  const before = derive(
    withSteps(place.document, root.steps.slice(0, 6)),
    { type: "user", text: "More." },
    place,
  );

  expect(turned.system?.map((block) => block.origin)).toEqual(
    (turned.system ?? []).map(() => ({ from: "prompt" })),
  );
  expect(turned.messages?.map((message) => message.origin)).toEqual([
    { from: "step", step: completed + 1 },
    { from: "step", step: reply + 1 },
    { from: "turn" },
  ]);
  expect(before.messages?.map((message) => message.origin)).toEqual([
    { from: "step", step: 1 },
    { from: "step", step: 2 },
    { from: "action", step: 2, action: "call_read_1" },
    { from: "step", step: 3 },
    { from: "step", step: 3 },
    { from: "step", step: 4 },
    { from: "step", step: 5 },
    { from: "step", step: 6 },
    { from: "turn" },
  ]);
});

// Each wire message is named by the built message it comes from, exactly, and the rules the derive ports from
// runner/to-llm-message.ts and session/model-request.ts hold on the shapes below.

test("a text repeated by the person, the model and the turn names each rendered message by its own step, and an encrypted reasoning item without a summary by its id", async () => {
  using place = await scratch();
  const same = { ...USER_STEP, content: [{ type: "text" as const, text: "Read it." }] };
  const reply = response(2, [
    { reasoning: "", native: { itemId: "rs_1", reasoningEncryptedContent: "enc" } },
    { text: "Read it.", native: { itemId: "msg_1" } },
  ]);
  const request = derive(
    stored(withSteps(place.document, [same, reply])),
    { type: "user", text: "Read it." },
    place,
    { model: "example-responses-model" },
    RESPONSES_PROFILE,
  );
  const origins = (request.messages ?? []).map((message) => message.origin);

  expect(origins).toEqual([
    { from: "injected", kind: "system-prompt" },
    { from: "step", step: 1 },
    { from: "step", step: 2 },
    { from: "step", step: 2 },
    { from: "turn" },
  ]);
  const input = DIALECTS["openai-responses"].render(request).input as JsonObject[];
  expect(input[2]).toEqual({
    type: "reasoning",
    id: "rs_1",
    summary: [],
    encrypted_content: "enc",
  });
});

test("a document block, a redacted reasoning block and a provider-run call's error, each the one part of its message, name the message that built them", async () => {
  using place = await scratch();
  const bytes = new TextEncoder().encode("%PDF-1.4\n%%EOF\n");
  const digest = sha256Urn(bytes);
  const [root] = place.document.trajectory.trajectories;
  const [first] = root?.steps ?? [];
  if (first === undefined) throw new Error("the fixture is short");

  // An empty text beside a pdf under a model the catalog gives pdf input: the document block alone.
  const pdfOnly: Step = {
    ...first,
    content: [
      { type: "text", text: "" },
      { type: "document", source: { media_type: "application/pdf", digest, filename: "note.pdf" } },
    ],
  };
  const withPdf = withSteps(
    place.document,
    [pdfOnly],
    new Map([...place.document.blobs, [digest, bytes]]),
  );
  const pdfRequest = derive(stored(withPdf), { type: "user", text: "x" }, place, {
    model: "claude-opus-5",
  });
  expect(pdfRequest.messages?.[0]?.origin).toEqual({ from: "step", step: 1 });
  expect(pdfRequest.messages?.[0]?.parts.map((part) => part.type)).toEqual(["opaque"]);

  // A redacted reasoning row alone, which Messages sends as a redacted_thinking block.
  const redacted = response(2, [{ reasoning: "", native: { redactedData: "abc" } }], {
    model: { name: "example-model", provider: "anthropic" },
  });
  const redactedRequest = derive(
    stored(withSteps(place.document, [USER_STEP, redacted])),
    { type: "user", text: "x" },
    place,
  );
  const [, thinking] = redactedRequest.messages ?? [];
  expect(thinking?.origin).toEqual({ from: "step", step: 2 });
  expect(thinking?.parts).toEqual([
    { type: "opaque", body: { type: "redacted_thinking", data: "abc" } },
  ]);

  // A provider-run call that failed: Responses carries its error as user content, named by the call.
  const broken = response(2, [
    { text: "Searching." },
    {
      call: "call_h",
      path: "/h",
      executed: true,
      error: { code: "hosted.failed", message: "down" },
    },
  ]);
  const errorRequest = derive(
    stored(withSteps(place.document, [USER_STEP, broken])),
    { type: "user", text: "x" },
    place,
    { model: "example-responses-model" },
    RESPONSES_PROFILE,
  );
  const origins = (errorRequest.messages ?? []).map((message) => message.origin);
  expect(origins).toEqual([
    { from: "injected", kind: "system-prompt" },
    { from: "step", step: 1 },
    { from: "step", step: 2 },
    { from: "action", step: 2, action: "call_h" },
    { from: "turn" },
  ]);
});

// The layout names a real result before a placeholder, follows the compiler's joins across parts, takes the empty
// texts the compiler emits, and counts parts as callsOrigin does; the ports hold core's rules for empty rows,
// stored errors, empty native data, the output limit and the media bound.

test("a real result is named before any placeholder, so a later text equal to it keeps its own step; the compiler's joins across a call or a text are followed; empty summaries and empty outputs match", async () => {
  using place = await scratch();
  const read = response(2, [{ call: "call_r", path: "/x" }]);
  const echo = response(3, [{ text: "1: /x" }]);
  const origins = (request: ReturnType<typeof derive>) =>
    (request.messages ?? []).map((message) => message.origin);

  const same = derive(
    stored(withSteps(place.document, [USER_STEP, read, echo])),
    { type: "user", text: "More." },
    place,
    { model: "example-responses-model" },
    RESPONSES_PROFILE,
  );
  expect(origins(same)).toEqual([
    { from: "injected", kind: "system-prompt" },
    { from: "step", step: 1 },
    { from: "action", step: 2, action: "call_r" },
    { from: "action", step: 2, action: "call_r" },
    { from: "step", step: 3 },
    { from: "turn" },
  ]);

  // Chat joins a response's texts across its call; Responses merges a reasoning item across a text.
  const split = response(2, [{ text: "A" }, { call: "call_s", path: "/s" }, { text: "B" }]);
  const chat = chatMessages(withSteps(place.document, [USER_STEP, split]), place);
  expect(chat[2]).toMatchObject({ role: "assistant", content: "AB" });
  const merged = response(2, [
    { reasoning: "one", native: { itemId: "rs_1", reasoningEncryptedContent: "e1" } },
    { text: "Middle", native: { itemId: "msg_m" } },
    { reasoning: "two", native: { itemId: "rs_1", reasoningEncryptedContent: "e2" } },
  ]);
  const input = responsesInput(withSteps(place.document, [USER_STEP, merged]), place);
  expect(input.slice(2, 4).map((item) => item.type)).toEqual(["reasoning", "message"]);

  // An encrypted reasoning without an id, and a provider-run call whose output is one empty text.
  const empties = response(2, [
    { reasoning: "", native: { reasoningEncryptedContent: "enc" } },
    { call: "call_e", path: "/e", output: [""], executed: true },
    { text: "Done." },
  ]);
  const emptied = derive(
    stored(withSteps(place.document, [USER_STEP, empties])),
    { type: "user", text: "More." },
    place,
    { model: "example-responses-model" },
    RESPONSES_PROFILE,
  );
  expect(origins(emptied)).toEqual([
    { from: "injected", kind: "system-prompt" },
    { from: "step", step: 1 },
    { from: "step", step: 2 },
    { from: "action", step: 2, action: "call_e" },
    { from: "step", step: 2 },
    { from: "turn" },
  ]);
});

test("a reasoning row the protocol drops names nothing, so a turn repeating its text is the turn under every dialect; one call's result of several texts names the call, and a redacted reasoning beside a call names the step", async () => {
  using place = await scratch();
  const thinking = response(2, [{ reasoning: "More." }], {
    model: { name: "example-model", provider: "anthropic" },
  });
  const document = withSteps(place.document, [USER_STEP, thinking]);
  const last = (request: ReturnType<typeof derive>) => request.messages?.at(-1)?.origin;

  expect(last(derive(stored(document), { type: "user", text: "More." }, place))).toEqual({
    from: "turn",
  });
  const gpt = withSteps(place.document, [USER_STEP, { ...thinking, model: RESPONSES_MODEL }]);
  expect(
    last(
      derive(
        stored(gpt),
        { type: "user", text: "More." },
        place,
        { model: "example-responses-model" },
        RESPONSES_PROFILE,
      ),
    ),
  ).toEqual({ from: "turn" });
  const gemini = withSteps(place.document, [USER_STEP, { ...thinking, model: CHAT_MODEL }]);
  expect(
    last(
      derive(
        stored(gemini),
        { type: "user", text: "More." },
        place,
        { model: "gemini-4-neon" },
        CHAT_PROFILE,
      ),
    ),
  ).toEqual({ from: "turn" });

  const several = response(2, [
    { call: "call_t", path: "/t", output: ["abc", "def"], executed: true },
  ]);
  const request = derive(
    stored(withSteps(place.document, [USER_STEP, several])),
    { type: "user", text: "More." },
    place,
    { model: "example-responses-model" },
    RESPONSES_PROFILE,
  );
  expect(request.messages?.[2]?.origin).toEqual({ from: "action", step: 2, action: "call_t" });

  const redactedCall = response(
    2,
    [
      { reasoning: "", native: { redactedData: "abc" } },
      { call: "call_u", path: "/u" },
    ],
    { model: { name: "example-model", provider: "anthropic" } },
  );
  const messages = derive(
    stored(withSteps(place.document, [USER_STEP, redactedCall])),
    { type: "user", text: "More." },
    place,
  ).messages;
  expect(messages?.[1]?.parts.map((part) => part.type)).toEqual(["opaque", "tool_call"]);
  expect(messages?.[1]?.origin).toEqual({ from: "step", step: 2 });
});

test(
  "the wire messages are named by the protocols' own shape rules: a call id of any spelling, a provider-run call's server blocks under Messages, " +
    "reasoning items interleaved by id, a dropped reasoning row claiming no later item, " +
    "and under Chat a person's blank text sent where a response of blanks goes",
  async () => {
    using place = await scratch();
    const originsOf = (request: ReturnType<typeof derive>) =>
      (request.messages ?? []).map((message) => message.origin);
    const underResponses = (step: Step) =>
      derive(
        stored(withSteps(place.document, [USER_STEP, step])),
        { type: "user", text: "More." },
        place,
        { model: "example-responses-model" },
        RESPONSES_PROFILE,
      );

    const colon = underResponses(response(2, [{ call: "call:123", path: "/c" }]));
    expect(originsOf(colon)).toEqual([
      { from: "injected", kind: "system-prompt" },
      { from: "step", step: 1 },
      { from: "action", step: 2, action: "call:123" },
      { from: "action", step: 2, action: "call:123" },
      { from: "turn" },
    ]);

    // Messages round-trips a provider-run result under three tool names alone (anthropic-messages.ts
    // serverToolResultType); under any other the compiler fails with its own message.
    const server = (name: string) =>
      response(
        2,
        [
          { text: "Searching." },
          { call: "srvtoolu_1", path: "/s", name, executed: true },
          { text: "Found." },
        ],
        { model: { name: "example-model", provider: "anthropic" } },
      );
    const served = derive(
      stored(withSteps(place.document, [USER_STEP, server("web_search")])),
      { type: "user", text: "More." },
      place,
    );
    expect(served.messages?.[1]?.parts.map((part) => part.type)).toEqual([
      "text",
      "opaque",
      "opaque",
      "text",
    ]);
    expect(served.messages?.[1]?.origin).toEqual({ from: "step", step: 2 });
    expect(() =>
      derive(
        stored(withSteps(place.document, [USER_STEP, server("read")])),
        { type: "user", text: "More." },
        place,
      ),
    ).toThrow(/^Anthropic Messages does not know how to round-trip server tool result for read$/);

    const woven = underResponses(
      response(2, [
        { reasoning: "a1", native: { itemId: "rs_a", reasoningEncryptedContent: "ea" } },
        { reasoning: "b", native: { itemId: "rs_b", reasoningEncryptedContent: "eb" } },
        { reasoning: "a2", native: { itemId: "rs_a", reasoningEncryptedContent: "ea2" } },
        { text: "Done.", native: { itemId: "msg_d" } },
      ]),
    );
    const items = DIALECTS["openai-responses"].render(woven).input as JsonObject[];
    expect(items.slice(2, 5).map((item) => `${item.type}:${item.id}`)).toEqual([
      "reasoning:rs_a",
      "reasoning:rs_b",
      "message:msg_d",
    ]);
    expect(originsOf(woven).slice(2, 5)).toEqual([
      { from: "step", step: 2 },
      { from: "step", step: 2 },
      { from: "step", step: 2 },
    ]);

    const kept = underResponses(
      response(2, [
        { reasoning: "x" },
        { reasoning: "y", native: { itemId: "rs_y", reasoningEncryptedContent: "ey" } },
        { text: "T" },
      ]),
    );
    const keptItems = DIALECTS["openai-responses"].render(kept).input as JsonObject[];
    expect(keptItems.slice(2, 4).map((item) => item.type)).toEqual(["reasoning", "message"]);
    expect(originsOf(kept)).toHaveLength(5);

    const blank: Step = { ...USER_STEP, content: [{ type: "text", text: " " }] };
    const chat = chatMessages(
      withSteps(place.document, [blank, response(2, [{ text: " " }], { model: CHAT_MODEL })]),
      place,
    );
    expect(
      chat.slice(1).map((message) => `${message.role}:${JSON.stringify(message.content)}`),
    ).toEqual(['user:" "', 'user:"More."']);
  },
);

test("under Messages a user message of several tool results names its step, whatever their count, and one result names its call (anthropic-messages.ts lowerMessages, callsOrigin)", async () => {
  using place = await scratch();
  const claude = { model: { name: "example-model", provider: "anthropic" } };
  for (const count of [1, 2, 3, 4]) {
    const calls = Array.from({ length: count }, (_, index) => ({
      call: `call_${index}`,
      path: `/p${index}`,
    }));
    const request = derive(
      stored(withSteps(place.document, [USER_STEP, response(2, calls, claude)])),
      { type: "user", text: "More." },
      place,
    );
    expect(request.messages?.[2]?.parts, `${count} results`).toHaveLength(count);
    expect(request.messages?.[2]?.origin, `${count} results`).toEqual(
      count === 1 ? { from: "action", step: 2, action: "call_0" } : { from: "step", step: 2 },
    );
  }
});

test(
  "under Messages a reasoning row follows the protocol's signature rule: a blank signature beside redacted data renders nothing, " +
    "an empty signature with a summary a thinking block signed empty, " +
    "a bare summary one under a model that needs no signature (anthropic-messages.ts lowerMessages, requireThinkingSignature)",
  async () => {
    using place = await scratch();
    const claude = { model: { name: "example-model", provider: "anthropic" } };
    const kimi = { model: { name: "kimi-k2", provider: "anthropic" } };
    const under = (step: Step, model?: string) =>
      derive(
        stored(withSteps(place.document, [USER_STEP, step])),
        { type: "user", text: "More." },
        place,
        model === undefined ? {} : { model },
      );
    const kinds = (request: ReturnType<typeof derive>) =>
      request.messages?.[1]?.parts.map((part) => part.type);

    const blank = response(
      2,
      [{ reasoning: "hidden", native: { signature: "  ", redactedData: "r" } }, { text: "T" }],
      claude,
    );
    expect(kinds(under(blank))).toEqual(["text"]);

    const emptied = under(
      response(2, [{ reasoning: "visible", native: { signature: "" } }, { text: "T" }], claude),
    );
    expect(kinds(emptied)).toEqual(["reasoning", "text"]);
    expect(blocks(anthropic.render(emptied).messages as JsonObject[], 1)[0]).toEqual({
      type: "thinking",
      thinking: "visible",
      signature: "",
    });

    const bare = (more: Partial<Step>) => response(2, [{ reasoning: "bare" }, { text: "T" }], more);
    expect(kinds(under(bare(claude)))).toEqual(["text"]);
    expect(kinds(under(bare(kimi), "kimi-k2"))).toEqual(["reasoning", "text"]);
  },
);

// The Responses effort-note fallback is OpenAI's own entrypoint's (openai-responses.ts supportsEffortUpdates: a gpt
// of version 6 or later); a compatible host's protocol takes a note on the entry's word alone (open-responses.ts),
// so under it the compiler strips the note, and a layout predicting it kept would throw the shape check. The split
// applies wherever the entry leaves the capability unset, a listed row without `supportsEffortUpdates` included; no
// profile fixture derives under a compatible Responses entry, so the routes are built by hand here.
test("a gpt effort note is predicted kept under OpenAI's own Responses entrypoint and stripped under a compatible host's, the entry's word winning over both", () => {
  const gpt = { id: "gpt-6.3-astra", providerID: "example-provider" };
  const row = { type: "model-switched", model: gpt, previous: { ...gpt, variant: "high" } };
  const note = switchedBuilt(row, gpt.id, gpt.providerID, { from: "step", step: 1 });
  if (note === undefined) throw new Error("the row makes no note");
  const history = [note, textBuilt("More.", { from: "turn" })];
  const route = (entrypoint: string, effortUpdates: boolean | undefined): Route => ({
    dialect: "openai-responses",
    key: "openai",
    prompt: false,
    model: {
      id: gpt.id,
      provider: gpt.providerID,
      baseURL: "",
      requireSignature: undefined,
      systemUpdates: undefined,
      effortUpdates,
      entrypoint,
      effort: undefined,
      notesOff: false,
    },
  });
  const turn: Message = { role: "user", parts: [{ type: "text", text: "More." }] };
  const item: Message = {
    role: "assistant",
    parts: [{ type: "opaque", body: { type: "configuration_update" } }],
  };
  const kept: Origin[] = [{ from: "step", step: 1 }, { from: "turn" }];

  expect(layoutOrigins(route(PACKAGES.responses, undefined), history, [item, turn])).toEqual(kept);
  expect(layoutOrigins(route(PACKAGES.compatibleResponses, undefined), history, [turn])).toEqual([
    { from: "turn" },
  ]);
  expect(layoutOrigins(route(PACKAGES.compatibleResponses, true), history, [item, turn])).toEqual(
    kept,
  );
  expect(layoutOrigins(route(PACKAGES.responses, false), history, [turn])).toEqual([
    { from: "turn" },
  ]);
});
