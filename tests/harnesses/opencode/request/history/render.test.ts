// The canonical messages render.ts builds, measured through the derive: replay of a cut response, item ids and phases,
// reasoning items, the joins each dialect makes, attachments, and equality with @opencode/core's own builders.

import { expect, setDefaultTimeout, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { updateInUnsafe } from "@thi.ng/paths";
import { omit } from "es-toolkit";
import { sha256Urn } from "../../../../../src/atif/document/blobs.ts";
import {
  type Action,
  type ContentPart,
  type Step,
  VERBATIM_EXTENSION_NAMESPACE,
  verbatimExtension,
} from "../../../../../src/atif/document/records.ts";
import type { SessionDocument } from "../../../../../src/harnesses/contract/records/records.ts";
import { CONFIG_PATH } from "../../../../../src/harnesses/opencode/harness/provider.ts";
import { unsupportedFields } from "../../../../../src/harnesses/opencode/walk/walk.ts";
import { anthropic } from "../../../../../src/request/anthropic.ts";
import { DIALECTS } from "../../../../../src/request/dialects.ts";
import { isJsonObject, type JsonObject } from "../../../../../src/shared/json.ts";
import { STORE_CAP, scaled } from "../../../../helpers/host/constants.ts";
import { CHAT_PROFILE, RESPONSES_PROFILE } from "../../harness/store.ts";
import {
  bigImages,
  blocks,
  CHAT_MODEL,
  chatMessages,
  derive,
  expectLaidOut,
  expectOracle,
  fixtureImage,
  type Item,
  iso,
  itemIds,
  type OracleCase,
  ROW_TIME,
  recorded,
  reducedInput,
  response,
  responsesInput,
  scratch,
  shapes,
  stored,
  USER_STEP,
  unfinished,
  wire,
  withSteps,
} from "../derive/helpers.ts";

setDefaultTimeout(STORE_CAP);

// The oracle runs @opencode/core's own builders over every case, far past bun's default cap on a loaded box.
const ORACLE_CAP = scaled(60_000);

test("a response with no finish word or with an error is replayed cut: a call that never ran goes with its result unless its error is the call's input, and after a non-abort error everything past the last local call that ran goes", async () => {
  using place = await scratch();
  const [root] = place.document.trajectory.trajectories;
  if (root === undefined) throw new Error("the fixture has no trajectory");

  const [first] = root.steps;
  if (first === undefined) throw new Error("the fixture is short");

  const failed = (error: { code: string; message: string }, start?: string) => ({
    action_id: "call-x",
    name: "read",
    arguments: { path: "draft.txt" },
    output: [{ type: "text" as const, text: "No such file" }],
    errored: true,
    error,
    ...(start === undefined ? {} : { start_time: start }),
  });
  const reply = (
    stop: string | undefined,
    action: ReturnType<typeof failed>,
    error?: { code: string; message: string },
  ): Step => ({
    source: "agent",
    content: [
      { type: "text", text: "Checking." },
      { type: "action", action_id: "call-x" },
      { type: "text", text: "After." },
    ],
    actions: [action],
    // A completed response carries a stop word and a completion time, each read from its own column, so the fixture
    // gives both together; without them the response is settled on resume, cut with the harness's own abort.
    ...(stop === undefined ? {} : { stop_reason: stop, end_time: "2026-01-02T10:00:02.000Z" }),
    ...(error === undefined ? {} : { error }),
  });
  const shape = (step: Step): string[] => {
    const messages = wire(
      withSteps(place.document, [first, step]),
      { type: "user", text: "x" },
      place,
    ).messages as JsonObject[];

    return shapes(messages);
  };

  const enoent = { code: "ENOENT", message: "No such file" };
  expect(shape(reply(undefined, failed(enoent)))).toEqual([
    "user:text",
    "assistant:text+text",
    "user:text",
  ]);
  expect(shape(reply("tools", failed(enoent)))).toEqual([
    "user:text",
    "assistant:text+tool_use+text",
    "user:tool_result",
    "user:text",
  ]);
  expect(shape(reply(undefined, failed(enoent, "2026-01-02T10:00:01.000Z")))).toEqual([
    "user:text",
    "assistant:text+tool_use+text",
    "user:tool_result",
    "user:text",
  ]);
  expect(shape(reply(undefined, failed({ code: "tool.input.invalid", message: "bad" })))).toEqual([
    "user:text",
    "assistant:text+tool_use+text",
    "user:tool_result",
    "user:text",
  ]);
  const cutOff = reply("tools", failed(enoent, "2026-01-02T10:00:01.000Z"), {
    code: "provider.overloaded",
    message: "busy",
  });
  expect(shape(cutOff)).toEqual([
    "user:text",
    "assistant:text+tool_use",
    "user:tool_result",
    "user:text",
  ]);
  const aborted = reply("tools", failed(enoent, "2026-01-02T10:00:01.000Z"), {
    code: "aborted",
    message: "stopped",
  });
  expect(shape(aborted)).toEqual([
    "user:text",
    "assistant:text+tool_use+text",
    "user:tool_result",
    "user:text",
  ]);
  // With no completion time the response is settled on resume, its error the abort whatever it held, so the
  // text after the call stays.
  const settledOverloaded = reply(undefined, failed(enoent, "2026-01-02T10:00:01.000Z"), {
    code: "provider.overloaded",
    message: "busy",
  });
  expect(shape(settledOverloaded)).toEqual([
    "user:text",
    "assistant:text+tool_use+text",
    "user:tool_result",
    "user:text",
  ]);
});

test("a failed call's result carries the text it produced inside the error JSON", async () => {
  using place = await scratch();
  const [root] = place.document.trajectory.trajectories;
  if (root === undefined) throw new Error("the fixture has no trajectory");

  const steps = updateInUnsafe(
    root.steps.slice(0, 2),
    [1, "actions"],
    (actions: readonly Action[]) =>
      actions.map((action) => ({
        ...action,
        errored: true,
        error: { code: "tool.execution", message: "exit 1" },
      })),
  ) as Step[];
  const document = withSteps(place.document, steps);
  const messages = wire(document, { type: "user", text: "x" }, place).messages as JsonObject[];
  const [result] = blocks(messages, 2);
  expect(result).toEqual({
    type: "tool_result",
    tool_use_id: "call_read_1",
    content: JSON.stringify({
      error: { type: "tool.execution", message: "exit 1" },
      content: [
        { type: "text", text: "Read file /home/example/project/notes.txt, lines 1-1\n1: teh note" },
      ],
    }),
    is_error: true,
  });
});

test(
  "an action without a result gets the compiler's placeholder result, an error naming the call; a pdf, an audio, " +
    "or a video attachment renders as the harness's error text, named by the file or its modality, and a text attachment is inlined under its name",
  async () => {
    using place = await scratch();
    const [root] = place.document.trajectory.trajectories;
    if (root === undefined) throw new Error("the fixture has no trajectory");

    // An unanswered call the store holds: read while it ran, its record a running state with its input and
    // metadata, so the walk admits it with no result and the compiler sends its placeholder for it.
    const pending = updateInUnsafe(
      root.steps.slice(0, 2),
      [1, "actions"],
      (actions: readonly Action[]) =>
        actions.map((action) => {
          const record = verbatimExtension("action", action)?.record as JsonObject;
          const created = Number((record.time as JsonObject).created);

          return {
            ...omit(action, ["output", "start_time", "end_time"]),
            extensions: recorded({
              ...record,
              state: { status: "running", input: action.arguments ?? {}, metadata: {} },
              time: { created },
            }),
          };
        }),
    ) as Step[];
    const document = withSteps(place.document, pending);
    const request = derive(document, { type: "user", text: "x" }, place);
    const messages = anthropic.render(request).messages as JsonObject[];
    expect(messages.map((message) => message.role)).toEqual(["user", "assistant", "user", "user"]);
    const [call] = (request.messages?.[1]?.parts ?? []).flatMap((part) =>
      part.type === "tool_call" ? [part.id] : [],
    );
    if (call === undefined) throw new Error("the fixture's response has no call");
    expect(blocks(messages, 2)).toEqual([
      { type: "tool_result", tool_use_id: call, content: "Tool result missing", is_error: true },
    ]);
    expect(request.messages?.[2]?.origin).toEqual({ from: "action", step: 2, action: call });
    expect(blocks(messages, 3).map((block) => block.type)).toEqual(["text"]);

    const [first] = root.steps;
    if (first === undefined) throw new Error("the fixture is short");

    const bytes = new TextEncoder().encode("%PDF-1.4\n%%EOF\n");
    const digest = sha256Urn(bytes);
    const attached = (parts: readonly ContentPart[]): SessionDocument =>
      withSteps(
        place.document,
        [{ ...first, content: [...(first.content ?? []), ...parts] }],
        new Map([...place.document.blobs, [digest, bytes]]),
      );
    const media = attached([
      { type: "document", source: { media_type: "application/pdf", digest, filename: "note.pdf" } },
      { type: "audio", source: { media_type: "audio/wav", digest } },
      { type: "video", source: { media_type: "video/mp4", digest, filename: "clip.mp4" } },
    ]);
    expect(
      blocks(wire(stored(media), { type: "user", text: "x" }, place).messages as JsonObject[], 0),
    ).toEqual([
      { type: "text", text: "Read notes.txt and fix the typo." },
      {
        type: "text",
        text: 'ERROR: Cannot read "note.pdf" (this model does not support pdf input). Inform the user.',
      },
      {
        type: "text",
        text: "ERROR: Cannot read audio (this model does not support audio input). Inform the user.",
      },
      {
        type: "text",
        text: 'ERROR: Cannot read "clip.mp4" (this model does not support video input). Inform the user.',
      },
    ]);

    // A text attachment is inlined under its name (to-llm-message.ts textAttachment).
    const plain = attached([
      { type: "document", source: { media_type: "text/plain", digest, filename: "note.txt" } },
    ]);
    expect(
      blocks(
        wire(stored(plain), { type: "user", text: "x" }, place).messages as JsonObject[],
        0,
      )[1],
    ).toEqual({
      type: "text",
      text: "\n\nAttached file: note.txt\n\n%PDF-1.4\n%%EOF\n",
    });
  },
);

// An audio or a video is judged by the entry's modalities, then by the API the entrypoint speaks (session/
// model-request.ts AUDIO_APIS, each refusal in its own words): the Messages API carries no audio, so a configured
// anthropic model listing it still refuses one by the API's word, while the openai entry's Responses API takes the
// same audio once its model lists the modality.
test("an audio is refused on the Messages API in the API's words whatever the entry lists, and taken on Responses where the configured model lists it", async () => {
  using place = await scratch();
  const bytes = new TextEncoder().encode("RIFF....WAVEfmt ");
  const digest = sha256Urn(bytes);
  const [root] = place.document.trajectory.trajectories;
  const first = root?.steps[0];
  if (root === undefined || first === undefined) throw new Error("the fixture is short");

  writeFileSync(
    join(place.userHome, CONFIG_PATH),
    JSON.stringify({
      providers: {
        anthropic: { models: { "example-model": { capabilities: { input: ["text", "audio"] } } } },
        openai: {
          models: { "example-responses-model": { capabilities: { input: ["text", "audio"] } } },
        },
      },
    }),
  );
  const media = withSteps(
    place.document,
    [
      {
        ...first,
        content: [
          ...(first.content ?? []),
          { type: "audio", source: { media_type: "audio/wav", digest } },
        ],
      },
    ],
    new Map([...place.document.blobs, [digest, bytes]]),
  );
  const refused =
    "ERROR: Cannot read audio (the messages API does not support audio input). Inform the user.";

  const messages = wire(stored(media), { type: "user", text: "x" }, place).messages as JsonObject[];
  expect(blocks(messages, 0).map((block) => block.text)).toContain(refused);

  const responses = DIALECTS["openai-responses"].render(
    derive(
      stored(media),
      { type: "user", text: "x" },
      place,
      { model: "example-responses-model" },
      RESPONSES_PROFILE,
    ),
  );
  expect(JSON.stringify(responses.input)).not.toContain(refused);
  expect(JSON.stringify(responses.input)).toContain("input_audio");
});

test("a Responses item id rides only on a part the producing model wrote, still as read, and never on the last part of a cut response; another model gets none", async () => {
  using place = await scratch();
  const first = response(2, [
    { text: "Reading.", native: { itemId: "msg_x1" } },
    { call: "call_a", path: "/p", native: { itemId: "fc_x1" } },
  ]);
  const last = response(3, [{ text: "Done.", native: { itemId: "msg_x2" } }]);
  const doc = (changed: readonly Step[]) => withSteps(place.document, changed);

  expect(itemIds(responsesInput(doc([USER_STEP, first, last]), place))).toEqual([
    "msg_x1",
    "fc_x1",
    "msg_x2",
  ]);
  // Another model string: nothing of the producing model's replays.
  expect(itemIds(responsesInput(doc([USER_STEP, first, last]), place, "gpt-6-astra"))).toEqual([]);
  // An edited text beside its native data is named by the walk (the store's text-native rule), so the derive,
  // which admits the document, meets it only less that data (the one drop) and replays no id for it; a changed
  // call loses its id; the rest keep theirs.
  const editedText = response(3, [
    { text: "Done.", native: { itemId: "msg_x2" }, edited: "Done!" },
  ]);
  const editedDoc = doc([USER_STEP, first, editedText]);
  expect(
    unsupportedFields(editedDoc.trajectory, editedDoc.blobs).map((field) => field.path),
  ).toEqual([`steps[2].content[0].extensions["${VERBATIM_EXTENSION_NAMESPACE}"].record.native`]);
  expect(itemIds(await reducedInput(editedDoc, place))).toEqual(["msg_x1", "fc_x1"]);
  const changedCall = response(2, [
    { text: "Reading.", native: { itemId: "msg_x1" } },
    { call: "call_a", path: "/p", native: { itemId: "fc_x1" }, edited: { path: "/q" } },
  ]);
  expect(itemIds(responsesInput(doc([USER_STEP, changedCall, last]), place))).toEqual([
    "msg_x1",
    "msg_x2",
  ]);
  // A response with no finish word is cut: its last part's id goes, the earlier ones stay.
  const cut = response(3, [{ text: "Done.", native: { itemId: "msg_x2" } }], {
    stop_reason: undefined,
  });
  expect(itemIds(responsesInput(doc([USER_STEP, first, cut]), place))).toEqual(["msg_x1", "fc_x1"]);
});

test("under Responses consecutive texts group into one message item by item id and phase, each group carrying its id and phase; under Chat they join into one string", async () => {
  using place = await scratch();
  const step = response(2, [
    { text: "A", native: { itemId: "msg_a", phase: "commentary" } },
    { text: "B", native: { itemId: "msg_a", phase: "commentary" } },
    { text: "C", native: { itemId: "msg_b", phase: "final_answer" } },
  ]);
  const document = withSteps(place.document, [USER_STEP, step]);
  const items = responsesInput(document, place).filter((item) => item.role === "assistant");
  expect(items).toEqual([
    {
      type: "message",
      id: "msg_a",
      role: "assistant",
      status: "completed",
      content: [
        { type: "output_text", text: "A" },
        { type: "output_text", text: "B" },
      ],
      phase: "commentary",
    },
    {
      type: "message",
      id: "msg_b",
      role: "assistant",
      status: "completed",
      content: [{ type: "output_text", text: "C" }],
      phase: "final_answer",
    },
  ]);

  const chat = chatMessages(document, place);
  expect(chat.filter((message) => message.role === "assistant")).toEqual([
    { role: "assistant", content: "ABC" },
  ]);
});

test("a text's phase replays as its item id does: from the producing model, on a text still as read that is no cut tail; null stays null and a word other than commentary and final_answer goes (open-responses.ts MessagePhase)", async () => {
  using place = await scratch();
  const phased = (native: JsonObject, more: Partial<Step> = {}, edited?: string) =>
    withSteps(place.document, [
      USER_STEP,
      response(2, [{ text: "A", native, ...(edited === undefined ? {} : { edited }) }], more),
    ]);
  const item = (document: SessionDocument, model?: string) =>
    responsesInput(document, place, model).find((entry) => entry.role === "assistant");
  const commentary = { itemId: "msg_1", phase: "commentary" };
  const plain = (text: string) => ({
    type: "message",
    role: "assistant",
    status: "completed",
    content: [{ type: "output_text", text }],
  });

  expect(item(phased(commentary))).toEqual({ ...plain("A"), id: "msg_1", phase: "commentary" });
  // Edited (named by the walk, derived less the named data), another model's, or the tail of a cut response: the
  // metadata goes whole, the phase with the id.
  expect(
    (await reducedInput(phased(commentary, {}, "A!"), place)).find(
      (entry) => entry.role === "assistant",
    ),
  ).toEqual(plain("A!"));
  expect(item(phased(commentary), "gpt-6-astra")).toEqual(plain("A"));
  expect(item(phased(commentary, { stop_reason: undefined }))).toEqual(plain("A"));
  expect(item(phased({ itemId: "msg_1", phase: null }))).toEqual({
    ...plain("A"),
    id: "msg_1",
    phase: null,
  });
  expect(item(phased({ itemId: "msg_1", phase: "analysis" }))).toEqual({
    ...plain("A"),
    id: "msg_1",
  });
});

test("under Responses a reasoning row the producing model wrote replays as a reasoning item with its summary and encrypted content before the text; another model's is dropped, and so is one a cut response ends on", async () => {
  using place = await scratch();
  const reasoning: Item = {
    reasoning: "thinking",
    native: { itemId: "rs_1", reasoningEncryptedContent: "enc" },
  };
  const answer: Item = { text: "Answer.", native: { itemId: "msg_r" } };
  const step = response(2, [reasoning, answer]);
  const kinds = (input: readonly JsonObject[]) =>
    input.map((item) => `${item.type}:${item.id ?? ""}`);

  const input = responsesInput(withSteps(place.document, [USER_STEP, step]), place);
  expect(kinds(input)).toEqual([
    "message:",
    "message:",
    "reasoning:rs_1",
    "message:msg_r",
    "message:",
  ]);
  expect(input[2]).toEqual({
    type: "reasoning",
    id: "rs_1",
    summary: [{ type: "summary_text", text: "thinking" }],
    encrypted_content: "enc",
  });

  const other = responsesInput(withSteps(place.document, [USER_STEP, step]), place, "gpt-6-astra");
  expect(kinds(other)).toEqual(["message:", "message:", "message:", "message:"]);
  // A `#default` selection names the producing model: the ids stay (the suffixed string once matched no row).
  const suffixed = responsesInput(
    withSteps(place.document, [USER_STEP, step]),
    place,
    "example-responses-model#default",
  );
  expect(kinds(suffixed)).toEqual(kinds(input));

  // A cut response ending on the reasoning drops it; the text before it is not the tail, so it keeps its id.
  const cut = response(2, [answer, reasoning], { stop_reason: undefined });
  expect(kinds(responsesInput(withSteps(place.document, [USER_STEP, cut]), place))).toEqual([
    "message:",
    "message:",
    "message:msg_r",
    "message:",
  ]);
});

test(
  "under Responses two reasoning rows of one item id merge into one item, the summaries in order under the later encrypted content; " +
    "a row with text and no native data renders nothing; an encrypted content of null stays null (open-responses.ts lowerReasoning)",
  async () => {
    using place = await scratch();
    const items = (step: Step) =>
      responsesInput(withSteps(place.document, [USER_STEP, step]), place).filter(
        (item) => item.type === "reasoning",
      );

    const merged = response(2, [
      { reasoning: "one", native: { itemId: "rs_1", reasoningEncryptedContent: "e1" } },
      { reasoning: "two", native: { itemId: "rs_1", reasoningEncryptedContent: "e2" } },
      { text: "Answer.", native: { itemId: "msg_r" } },
    ]);
    expect(items(merged)).toEqual([
      {
        type: "reasoning",
        id: "rs_1",
        summary: [
          { type: "summary_text", text: "one" },
          { type: "summary_text", text: "two" },
        ],
        encrypted_content: "e2",
      },
    ]);
    expect(items(response(2, [{ reasoning: "plain" }, { text: "Answer." }]))).toEqual([]);
    expect(
      items(
        response(2, [
          { reasoning: "think", native: { itemId: "rs_2", reasoningEncryptedContent: null } },
          { text: "Answer." },
        ]),
      ),
    ).toEqual([
      {
        type: "reasoning",
        id: "rs_2",
        summary: [{ type: "summary_text", text: "think" }],
        encrypted_content: null,
      },
    ]);
  },
);

test("a Responses item id needs a prefix and a suffix around an underscore, and a call that arrived as a custom tool call replays as a function call without its id (open-responses.ts itemID, openai-freeform.ts keepsItemID)", async () => {
  using place = await scratch();
  const step = response(2, [
    { text: "A", native: { itemId: "12345" } },
    { text: "B", native: { itemId: "msg_" } },
    { text: "C", native: { itemId: "_x" } },
    { text: "D", native: { itemId: "msg_ok" } },
    { call: "call_c", path: "/c", native: { itemId: "ctc_1", custom: true } },
  ]);
  const input = responsesInput(withSteps(place.document, [USER_STEP, step]), place);

  expect(itemIds(input)).toEqual(["msg_ok"]);
  expect(input.find((item) => item.type === "function_call")).toEqual({
    type: "function_call",
    call_id: "call_c",
    name: "read",
    arguments: JSON.stringify({ path: "/c" }),
    status: "completed",
  });
});

test("under Chat a person's text and the model's texts join with nothing between, a result's with a newline, and a text beside an image stays a list", async () => {
  using place = await scratch();
  const model = response(2, [
    { text: "c" },
    { text: "d" },
    { call: "call_j", path: "/j", output: ["r1", "r2"] },
  ]);
  const withImage: Step = {
    ...USER_STEP,
    content: [{ type: "text", text: "look" }, fixtureImage(place.document)],
  };
  const messages = chatMessages(withSteps(place.document, [USER_STEP, model, withImage]), place);

  expect(messages[1]).toEqual({ role: "user", content: "Read it." });
  expect(messages[2]).toMatchObject({ role: "assistant", content: "cd" });
  expect(messages[3]).toEqual({ role: "tool", tool_call_id: "call_j", content: "r1\nr2" });
  const listed = messages[4]?.content as JsonObject[];
  expect(listed.map((part) => part.type)).toEqual(["text", "image_url"]);
  expect(listed[0]).toEqual({ type: "text", text: "look" });
});

test("a person's activated skills render their text before the person's own, as the harness builds the user content (to-llm-message.ts userContent): two text blocks under Responses and Messages, one string under Chat", async () => {
  using place = await scratch();
  const at = ROW_TIME - 5_000;
  const skilled: Step = {
    source: "user",
    start_time: iso(at),
    content: [{ type: "text", text: "B" }],
    extensions: recorded({
      seq: 1,
      time_created: at,
      time_updated: at,
      time: { created: at },
      text: "B",
      skills: [{ id: "example-skill", name: "Example Skill", text: "A" }],
    }),
  };
  const document = withSteps(place.document, [skilled]);

  expect(responsesInput(document, place)[1]?.content).toEqual([
    { type: "input_text", text: "A" },
    { type: "input_text", text: "B" },
  ]);
  expect(chatMessages(document, place)[1]).toEqual({ role: "user", content: "AB" });
  const messages = wire(stored(document), { type: "user", text: "x" }, place).messages;
  expect(blocks(messages as JsonObject[], 0)).toEqual([
    { type: "text", text: "A" },
    { type: "text", text: "B" },
  ]);
});

test(
  "an empty text renders nothing: a person's beside an image leaves the image alone, " +
    "the model's beside a call leaves content null under Chat and no message item under Responses; a cut response of blanks renders no message, " +
    "and under Chat neither does a finished one (to-llm-message.ts, openai-chat.ts)",
  async () => {
    using place = await scratch();
    const emptyUser: Step = {
      ...USER_STEP,
      content: [{ type: "text", text: "" }, fixtureImage(place.document)],
    };
    const silentCall = response(2, [{ text: "" }, { call: "call_e", path: "/e" }]);
    const document = withSteps(place.document, [emptyUser, silentCall]);

    const partTypes = (message: JsonObject | undefined) =>
      ((message?.content ?? []) as JsonObject[]).map((part) => part.type);
    const input = responsesInput(document, place);
    expect(partTypes(input[1])).toEqual(["input_image"]);
    expect(input.map((item) => item.type)).toEqual([
      "message",
      "message",
      "function_call",
      "function_call_output",
      "message",
    ]);
    const chat = chatMessages(document, place);
    expect(partTypes(chat[1])).toEqual(["image_url"]);
    expect(chat[2]).toMatchObject({ role: "assistant", content: null });

    const blanks = (more: Partial<Step>) =>
      withSteps(place.document, [USER_STEP, response(2, [{ text: "  " }], more)]);
    const cut = blanks({ stop_reason: undefined });
    expect(responsesInput(cut, place).map((item) => item.type)).toEqual([
      "message",
      "message",
      "message",
    ]);
    expect(chatMessages(cut, place).map((message) => message.role)).toEqual([
      "system",
      "user",
      "user",
    ]);
    // A finished response of blanks is a message item under Responses, and no message under Chat.
    expect(responsesInput(blanks({}), place).map((item) => item.type)).toEqual([
      "message",
      "message",
      "message",
      "message",
    ]);
    expect(chatMessages(blanks({}), place).map((message) => message.role)).toEqual([
      "system",
      "user",
      "user",
    ]);
  },
);

test("under Responses an image input carries detail auto", async () => {
  using place = await scratch();
  const [root] = place.document.trajectory.trajectories;
  if (root === undefined) throw new Error("the fixture has no trajectory");

  const input = responsesInput(withSteps(place.document, root.steps.slice(0, 6)), place);
  const images = input.flatMap((item) =>
    Array.isArray(item.content)
      ? (item.content as JsonObject[]).filter((part) => part.type === "input_image")
      : [],
  );
  expect(images.length).toBeGreaterThan(0);
  for (const image of images) expect(image.detail).toBe("auto");
});

test(
  "a pdf attachment renders as a base64 document block, titled by its file name, under a model the bundled catalog gives pdf input (claude-opus-5, " +
    "whose compiled options the fixture's live body carries), and as the harness's error text under every other",
  async () => {
    using place = await scratch();
    const [root] = place.document.trajectory.trajectories;
    const [first] = root?.steps ?? [];
    if (first === undefined) throw new Error("the fixture is short");

    const bytes = new TextEncoder().encode(
      "%PDF-1.4\n1 0 obj\n<< >>\nendobj\ntrailer\n<< >>\n%%EOF\n",
    );
    const digest = sha256Urn(bytes);
    const attached = withSteps(
      place.document,
      [
        {
          ...first,
          content: [
            ...(first.content ?? []),
            {
              type: "document",
              source: { media_type: "application/pdf", digest, filename: "note.pdf" },
            },
          ],
        },
      ],
      new Map([...place.document.blobs, [digest, bytes]]),
    );
    const under = (model: string) =>
      blocks(
        wire(stored(attached), { type: "user", text: "x" }, place, { model })
          .messages as JsonObject[],
        0,
      );

    expect(under("claude-opus-5")).toEqual([
      { type: "text", text: "Read notes.txt and fix the typo." },
      {
        type: "document",
        source: {
          type: "base64",
          media_type: "application/pdf",
          data: Buffer.from(bytes).toString("base64"),
        },
        title: "note.pdf",
      },
    ]);
    const error =
      'ERROR: Cannot read "note.pdf" (this model does not support pdf input). Inform the user.';
    // The fixture's own model is outside the catalog, as every pinned claude id but claude-sonnet-5 is.
    expect(under("example-model")[1]).toEqual({ type: "text", text: error });
    const content = responsesInput(attached, place)[1]?.content as JsonObject[];
    expect(content[1]).toEqual({ type: "input_text", text: error });
  },
);

test("a reasoning row renders by its data alone, with or without the record the reader keeps beside it, as the writer writes the data", async () => {
  using place = await scratch();
  const data = {
    type: "reasoning",
    text: "think",
    native: { itemId: "rs_1", reasoningEncryptedContent: "enc" },
    time: { created: ROW_TIME, completed: ROW_TIME + 1 },
  };
  const recorded = response(2, [
    { reasoning: "think", native: { itemId: "rs_1", reasoningEncryptedContent: "enc" } },
    { text: "Answer." },
  ]);
  const bare: Step = {
    ...recorded,
    content: [{ type: "data", data }, ...(recorded.content ?? []).slice(1)],
  };
  const items = (step: Step) =>
    responsesInput(withSteps(place.document, [USER_STEP, step]), place).filter(
      (entry) => entry.type === "reasoning",
    );

  expect(items(bare)).toEqual(items(recorded));
  expect(items(bare)).toEqual([
    {
      type: "reasoning",
      id: "rs_1",
      summary: [{ type: "summary_text", text: "think" }],
      encrypted_content: "enc",
    },
  ]);
});

test("attachments go as the harness sends them: a mentioned inline image under its label, a repeated one once, an svg not at all; empty image bytes and a nameless pdf take the harness's own words", async () => {
  using place = await scratch();
  const [root] = place.document.trajectory.trajectories;
  const [first] = root?.steps ?? [];
  if (first === undefined) throw new Error("the fixture is short");
  const header = verbatimExtension("step", first)?.record;
  if (!isJsonObject(header)) throw new Error("the fixture's first step keeps no record");

  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
    "base64",
  );
  const svg = new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'/>");
  const digests = { png: sha256Urn(png), svg: sha256Urn(svg) };
  const blobs = new Map([
    ...place.document.blobs,
    [digests.png, new Uint8Array(png)],
    [digests.svg, svg],
  ]);
  const file = (digest: string, mime: string, name: string, mention?: string): JsonObject => ({
    data: digest,
    mime,
    source: { type: "inline" },
    name,
    ...(mention === undefined ? {} : { mention: { start: 0, end: mention.length, text: mention } }),
  });
  const image = (name: string, mime = "image/png", digest = digests.png): ContentPart => ({
    type: "image",
    source: { media_type: mime, digest, filename: name },
  });
  const labeled: Step = {
    ...first,
    content: [
      { type: "text", text: "look" },
      image("dot.png"),
      image("dot.png"),
      image("vector.svg", "image/svg+xml", digests.svg),
    ],
    extensions: {
      [VERBATIM_EXTENSION_NAMESPACE]: {
        record: {
          ...header,
          text: "look",
          files: [
            file(digests.png, "image/png", "dot.png", "@dot.png"),
            file(digests.png, "image/png", "dot.png", "@dot.png"),
            file(digests.svg, "image/svg+xml", "vector.svg"),
          ],
        },
      },
    },
  };
  const parts = (document: SessionDocument) =>
    blocks(wire(stored(document), { type: "user", text: "x" }, place).messages as JsonObject[], 0);

  expect(parts(withSteps(place.document, [labeled], blobs)).map((block) => block.type)).toEqual([
    "text",
    "text",
    "image",
  ]);
  expect(parts(withSteps(place.document, [labeled], blobs))[1]).toEqual({
    type: "text",
    text: "Attached file: dot.png",
  });

  const empty = new Uint8Array(0);
  const emptyDigest = sha256Urn(empty);
  const unreadable: Step = {
    ...first,
    content: [
      { type: "text", text: "look" },
      image("dot.png", "image/png", emptyDigest),
      {
        type: "document",
        source: { media_type: "application/pdf", digest: emptyDigest, filename: "" },
      },
    ],
  };
  const texts = parts(
    withSteps(
      place.document,
      [unreadable],
      new Map([...place.document.blobs, [emptyDigest, empty]]),
    ),
  ).map((block) => block.text);
  expect(texts).toEqual([
    "look",
    'ERROR: Cannot read "dot.png" (the image data is empty or not valid base64). Inform the user.',
    "ERROR: Cannot read pdf (this model does not support pdf input). Inform the user.",
  ]);
});

test(
  "the built messages equal the harness's own, as @opencode/core builds them over the written rows, and count as it counts them",
  async () => {
    using place = await scratch();
    const [root] = place.document.trajectory.trajectories;
    if (root === undefined) throw new Error("the fixture has no trajectory");
    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
      "base64",
    );
    const pngDigest = sha256Urn(png);
    const blobs = new Map([...place.document.blobs, [pngDigest, new Uint8Array(png)]]);
    const [firstStep] = root.steps;
    if (firstStep === undefined) throw new Error("the fixture is short");
    const header = verbatimExtension("step", firstStep)?.record;
    if (!isJsonObject(header)) throw new Error("the fixture's first step keeps no record");
    const mentioned: Step = {
      ...firstStep,
      content: [
        { type: "text", text: "look" },
        {
          type: "image",
          source: { media_type: "image/png", digest: pngDigest, filename: "dot.png" },
        },
        {
          type: "image",
          source: { media_type: "image/png", digest: pngDigest, filename: "dot.png" },
        },
      ],
      extensions: {
        [VERBATIM_EXTENSION_NAMESPACE]: {
          record: {
            ...header,
            text: "look",
            files: [
              {
                data: pngDigest,
                mime: "image/png",
                source: { type: "inline" },
                name: "dot.png",
                mention: { start: 0, end: 8, text: "@dot.png" },
              },
              {
                data: pngDigest,
                mime: "image/png",
                source: { type: "inline" },
                name: "dot.png",
                mention: { start: 0, end: 8, text: "@dot.png" },
              },
            ],
          },
        },
      },
    };
    const skilled: Step = {
      source: "user",
      start_time: iso(ROW_TIME - 5_000),
      content: [{ type: "text", text: "B" }],
      extensions: recorded({
        seq: 1,
        time_created: ROW_TIME - 5_000,
        time_updated: ROW_TIME - 5_000,
        time: { created: ROW_TIME - 5_000 },
        text: "B",
        skills: [{ id: "example-skill", name: "Example Skill", text: "A" }],
      }),
    };
    const item = {
      type: "web_search_call",
      id: "ws_1",
      status: "completed",
      action: { type: "search", query: "q" },
    };
    const cases: OracleCase[] = [
      {
        name: "the fixture before its compaction",
        document: withSteps(place.document, root.steps.slice(0, 6)),
        model: "example-model",
      },
      {
        name: "item ids, a cut response, a reasoning merge",
        document: withSteps(place.document, [
          USER_STEP,
          response(2, [
            { text: "Reading.", native: { itemId: "msg_x1", phase: "commentary" } },
            { call: "call_a", path: "/p", native: { itemId: "fc_x1" } },
          ]),
          response(3, [
            { reasoning: "one", native: { itemId: "rs_1", reasoningEncryptedContent: "e1" } },
            { reasoning: "two", native: { itemId: "rs_1", reasoningEncryptedContent: "e2" } },
            { text: "", native: { itemId: "msg_e" } },
            { text: "Done.", native: { itemId: "msg_x2" } },
          ]),
          response(4, [{ text: "  " }, { text: "Cut." }], { stop_reason: undefined }),
        ]),
        model: "example-responses-model",
      },
      {
        name: "a provider-run call, a hosted item, a failed call, an edited call",
        document: withSteps(place.document, [
          USER_STEP,
          response(2, [
            { text: "Searching." },
            {
              call: "call_w",
              path: "/w",
              output: [JSON.stringify(item)],
              executed: true,
              native: { itemId: "ws_1", $opencodeJsonResult: true },
            },
            {
              call: "call_e",
              path: "/e",
              executed: true,
              error: { code: "hosted.failed", message: "down" },
            },
            {
              call: "call_x",
              path: "/x",
              output: ["found"],
              executed: true,
              edited: { path: "/y" },
            },
            { call: "call_f", path: "/f", error: { code: "ENOENT", message: "No such file" } },
            { call: "call_m", path: "/m", output: ["r1", "r2"] },
          ]),
        ]),
        model: "example-responses-model",
      },
      {
        name: "skills and mentioned attachments",
        document: withSteps(place.document, [skilled, mentioned], blobs),
        model: "example-model",
      },
      {
        name: "images past the media bound",
        document: bigImages(place.document, firstStep, 4),
        model: "example-model",
      },
    ];

    for (const entry of cases) {
      await expectOracle(entry, place.workspace);
      expectLaidOut(entry, place);
    }
  },
  ORACLE_CAP,
);

test("an empty user row sends no message; a failed call carries its stored error whole; a reasoning row with empty native data is still replayed", async () => {
  using place = await scratch();
  const empty: Step = { ...USER_STEP, content: [{ type: "text", text: "" }] };
  const chat = chatMessages(
    withSteps(place.document, [empty, response(2, [{ text: "Hi." }])]),
    place,
  );
  expect(chat.map((message) => message.role)).toEqual(["system", "assistant", "user"]);

  const failed = response(2, [
    { call: "call_f", path: "/f", error: { code: "ENOENT", message: "gone" } },
  ]);
  const [action] = failed.actions ?? [];
  if (action === undefined) throw new Error("the response holds one call");
  const record = verbatimExtension("action", action)?.record as JsonObject;
  const state = record.state as JsonObject;
  const detailed: Step = {
    ...failed,
    actions: [
      {
        ...action,
        extensions: recorded({
          ...record,
          state: {
            ...state,
            error: { ...(state.error as JsonObject), status: 429, retryAfterMs: 5 },
          },
        }),
      },
    ],
  };
  const input = responsesInput(withSteps(place.document, [USER_STEP, detailed]), place);
  const output = input.find((item) => item.type === "function_call_output");
  expect(JSON.parse(String(output?.output))).toEqual({
    error: { type: "ENOENT", message: "gone", status: 429, retryAfterMs: 5 },
    content: [],
  });

  const bare = response(2, [{ reasoning: "summary", native: {} }, { text: "Answer." }]);
  const items = responsesInput(withSteps(place.document, [USER_STEP, bare]), place);
  expect(items[2]).toEqual({
    type: "reasoning",
    summary: [{ type: "summary_text", text: "summary" }],
  });
});

test("a file URI names its path through node's own conversion, so a host or an encoded separator names none; an empty mention does not make an attachment a repeat; an image whose bytes are a wave file is refused by the sniffed type", async () => {
  using place = await scratch();
  const [root] = place.document.trajectory.trajectories;
  const [firstStep] = root?.steps ?? [];
  if (firstStep === undefined) throw new Error("the fixture is short");
  const header = verbatimExtension("step", firstStep)?.record;
  if (!isJsonObject(header)) throw new Error("the fixture's first step keeps no record");
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
    "base64",
  );
  const wave = new Uint8Array(64);
  wave.set([0x52, 0x49, 0x46, 0x46, 0x24, 0, 0, 0, 0x57, 0x41, 0x56, 0x45, 0x66, 0x6d, 0x74, 0x20]);
  const digests = { png: sha256Urn(png), wave: sha256Urn(wave) };
  const blobs = new Map([
    ...place.document.blobs,
    [digests.png, new Uint8Array(png)],
    [digests.wave, wave],
  ]);
  const image = (name: string, digest = digests.png): ContentPart => ({
    type: "image",
    source: { media_type: "image/png", digest, filename: name },
  });
  const file = (uri: string | undefined, name: string, mention?: string): JsonObject => ({
    data: digests.png,
    mime: "image/png",
    source: uri === undefined ? { type: "inline" } : { type: "uri", uri },
    name,
    ...(mention === undefined ? {} : { mention: { start: 0, end: mention.length, text: mention } }),
  });
  const userWith = (content: ContentPart[], files: JsonObject[]): SessionDocument =>
    withSteps(
      place.document,
      [
        {
          ...firstStep,
          content: [{ type: "text", text: "look" }, ...content],
          extensions: {
            [VERBATIM_EXTENSION_NAMESPACE]: { record: { ...header, text: "look", files } },
          },
        },
      ],
      blobs,
    );
  const texts = (document: SessionDocument) =>
    blocks(
      wire(stored(document), { type: "user", text: "x" }, place).messages as JsonObject[],
      0,
    ).map((block) => (block.type === "text" ? String(block.text) : block.type));

  expect(
    texts(
      userWith(
        [image("remote.png"), image("sep.png"), image("space.png")],
        [
          file("file://example.com/not-local.png", "remote.png"),
          file("file:///a%2Fb.png", "sep.png"),
          file("file:///a%20b.png", "space.png"),
        ],
      ),
    ),
  ).toEqual(["look", "image", "image", "Attached file: /a b.png", "image"]);
  expect(
    texts(
      userWith(
        [image("dot.png"), image("dot.png")],
        [file(undefined, "dot.png", ""), file(undefined, "dot.png", "")],
      ),
    ),
  ).toEqual(["look", "image", "image"]);
  expect(
    texts(
      userWith(
        [image("clip.png", digests.wave)],
        [{ ...file(undefined, "clip.png"), data: digests.wave }],
      ),
    ),
  ).toEqual([
    "look",
    expect.stringMatching(/^ERROR: Cannot read "clip.png" \(unsupported image format: audio\//),
  ]);
});

test(
  "a call still streaming when its record was read sends the text received so far decoded as JSON, " +
    "or as the text where it is none (to-llm-message.ts toolInput), with the compiler's missing result beside a completed call's own under every dialect, " +
    "each named by its call",
  async () => {
    using place = await scratch();
    const streaming = (input: string, more: Partial<Step> = {}): Step => {
      const step = response(
        2,
        [
          { call: "call_done", path: "/d" },
          { call: "call_wait", path: "/w" },
        ],
        more,
      );

      return {
        ...step,
        actions: (step.actions ?? []).map((action) => {
          if (action.action_id !== "call_wait") return action;
          const record = verbatimExtension("action", action)?.record as JsonObject;
          const rest = omit(action, ["output", "arguments", "start_time", "end_time"]);
          const created = Number((record.time as JsonObject).created);

          return {
            ...rest,
            extensions: recorded({
              ...record,
              state: { status: "streaming", input },
              time: { created },
            }),
          };
        }),
      };
    };
    const originsOf = (request: ReturnType<typeof derive>) =>
      (request.messages ?? []).map((message) => message.origin);

    const claude = { model: { name: "example-model", provider: "anthropic" } };
    const whole = derive(
      stored(withSteps(place.document, [USER_STEP, streaming('{"path":"/w"}', claude)])),
      { type: "user", text: "More." },
      place,
    );
    const messages = anthropic.render(whole).messages as JsonObject[];
    expect(shapes(messages)).toEqual([
      "user:text",
      "assistant:tool_use+tool_use",
      "user:tool_result+tool_result",
      "user:text",
    ]);
    expect(blocks(messages, 1)[1]).toMatchObject({
      type: "tool_use",
      id: "call_wait",
      input: { path: "/w" },
    });
    expect(blocks(messages, 2)[1]).toEqual({
      type: "tool_result",
      tool_use_id: "call_wait",
      content: "Tool result missing",
      is_error: true,
    });
    expect(originsOf(whole)).toEqual([
      { from: "step", step: 1 },
      { from: "step", step: 2 },
      { from: "step", step: 2 },
      { from: "turn" },
    ]);

    const partial = derive(
      stored(withSteps(place.document, [USER_STEP, streaming('{"path":"/w')])),
      { type: "user", text: "More." },
      place,
      { model: "example-responses-model" },
      RESPONSES_PROFILE,
    );
    const input = DIALECTS["openai-responses"].render(partial).input as JsonObject[];
    expect(input.map((item) => item.type)).toEqual([
      "message",
      "message",
      "function_call",
      "function_call",
      "function_call_output",
      "function_call_output",
      "message",
    ]);
    expect(input[3]).toMatchObject({
      call_id: "call_wait",
      arguments: JSON.stringify('{"path":"/w'),
    });
    expect(input[5]).toMatchObject({ call_id: "call_wait" });
    expect(originsOf(partial)).toEqual([
      { from: "injected", kind: "system-prompt" },
      { from: "step", step: 1 },
      { from: "action", step: 2, action: "call_done" },
      { from: "action", step: 2, action: "call_wait" },
      { from: "action", step: 2, action: "call_done" },
      { from: "action", step: 2, action: "call_wait" },
      { from: "turn" },
    ]);

    // Chat carries a call's arguments as JSON text, and the neutral request takes an object there alone, so a streamed
    // text that is no JSON is refused by the dialect's own words.
    const underChat = (step: Step) =>
      derive(
        stored(withSteps(place.document, [USER_STEP, step])),
        { type: "user", text: "More." },
        place,
        { model: "gemini-4-neon" },
        CHAT_PROFILE,
      );
    expect(() => underChat(streaming("{", { model: CHAT_MODEL }))).toThrow(
      /call "call_wait".*not a JSON object/,
    );
    const chat = underChat(streaming('{"path":"/w"}', { model: CHAT_MODEL }));
    const chatMessages = DIALECTS["openai-chat"].render(chat).messages as JsonObject[];
    expect(chatMessages.map((message) => message.role)).toEqual([
      "system",
      "user",
      "assistant",
      "tool",
      "tool",
      "user",
    ]);
    const calls = chatMessages[2]?.tool_calls as JsonObject[];
    expect(calls[1]).toMatchObject({ function: { arguments: JSON.stringify({ path: "/w" }) } });
    expect(originsOf(chat).slice(2, 4)).toEqual([
      { from: "action", step: 2, action: "call_done" },
      { from: "action", step: 2, action: "call_wait" },
    ]);
  },
);

test(
  "the built messages equal the harness's own over every class the layout and the ports cover: pending calls finished and cut, reasoning rows under Messages, blank texts under Chat, attachments by source and kind, a server tool",
  async () => {
    using place = await scratch();
    const [root] = place.document.trajectory.trajectories;
    const [firstStep] = root?.steps ?? [];
    if (firstStep === undefined) throw new Error("the fixture is short");
    const header = verbatimExtension("step", firstStep)?.record;
    if (!isJsonObject(header)) throw new Error("the fixture's first step keeps no record");
    const pending = (more: Partial<Step>) =>
      unfinished(
        response(
          2,
          [
            { call: "call_done", path: "/d" },
            { call: "call_wait", path: "/w" },
            { call: "call_run", path: "/r" },
          ],
          more,
        ),
        {
          call_wait: { state: { status: "streaming", input: '{"path":"/w"}' }, ran: false },
          call_run: {
            state: { status: "running", input: { path: "/r" }, metadata: {} },
            ran: true,
          },
        },
      );
    const png = new Uint8Array(
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
        "base64",
      ),
    );
    const pdf = new TextEncoder().encode("%PDF-1.4\n%%EOF\n");
    const note = new TextEncoder().encode("a note\n");
    const wave = new Uint8Array(64);
    wave.set([
      0x52, 0x49, 0x46, 0x46, 0x24, 0, 0, 0, 0x57, 0x41, 0x56, 0x45, 0x66, 0x6d, 0x74, 0x20,
    ]);
    const digests = {
      png: sha256Urn(png),
      pdf: sha256Urn(pdf),
      note: sha256Urn(note),
      wave: sha256Urn(wave),
    };
    const blobs = new Map([
      ...place.document.blobs,
      [digests.png, png],
      [digests.pdf, pdf],
      [digests.note, note],
      [digests.wave, wave],
    ]);
    const attached: Step = {
      ...firstStep,
      content: [
        { type: "text", text: "look" },
        { type: "image", source: { media_type: "image/png", digest: digests.png } },
        {
          type: "document",
          source: { media_type: "application/pdf", digest: digests.pdf, filename: "note.pdf" },
        },
        {
          type: "document",
          source: { media_type: "text/plain", digest: digests.note, filename: "note.txt" },
        },
        { type: "audio", source: { media_type: "audio/wav", digest: digests.wave } },
      ],
      extensions: {
        [VERBATIM_EXTENSION_NAMESPACE]: {
          record: {
            ...header,
            text: "look",
            files: [
              {
                data: digests.png,
                mime: "image/png",
                source: { type: "uri", uri: "file:///a.png" },
              },
              {
                data: digests.pdf,
                mime: "application/pdf",
                source: { type: "inline" },
                name: "note.pdf",
              },
              {
                data: digests.note,
                mime: "text/plain",
                source: { type: "inline" },
                name: "note.txt",
                description: "a note",
              },
              { data: digests.wave, mime: "audio/wav", source: { type: "inline" } },
            ],
          },
        },
      },
    };
    const claude = { model: { name: "example-model", provider: "anthropic" } };
    const item = {
      type: "web_search_call",
      id: "ws_1",
      status: "completed",
      action: { type: "search", query: "q" },
    };
    const cases: OracleCase[] = [
      {
        name: "pending calls beside a completed one, finished",
        document: withSteps(place.document, [USER_STEP, pending({})]),
        model: "example-responses-model",
      },
      {
        name: "pending calls beside a completed one, cut",
        document: withSteps(place.document, [USER_STEP, pending({ stop_reason: undefined })]),
        model: "example-responses-model",
      },
      {
        name: "pending calls beside a completed one, in a response with no completion, settled on resume",
        document: withSteps(place.document, [USER_STEP, pending({ end_time: undefined })]),
        model: "gpt-6.3-astra",
      },
      {
        name: "a streaming call that ran, settled on resume: its input the empty object the settlement writes",
        document: withSteps(place.document, [
          USER_STEP,
          unfinished(response(2, [{ call: "call_wait", path: "/w" }], { end_time: undefined }), {
            call_wait: { state: { status: "streaming", input: '{"path":"/w"}' }, ran: true },
          }),
        ]),
        model: "gpt-6.3-astra",
      },
      {
        name: "reasoning rows under Messages: signed, bare, redacted, interleaved",
        document: withSteps(place.document, [
          USER_STEP,
          response(
            2,
            [
              { reasoning: "a", native: { signature: "s1" } },
              { reasoning: "bare" },
              { reasoning: "", native: { redactedData: "r" } },
              { text: "T" },
              { reasoning: "b", native: { signature: "s2" } },
              { call: "call_x", path: "/x" },
            ],
            claude,
          ),
        ]),
        model: "example-model",
      },
      {
        name: "blank texts and an empty row under Chat",
        document: withSteps(place.document, [
          { ...USER_STEP, content: [{ type: "text", text: " " }] },
          response(2, [{ text: " " }], { model: CHAT_MODEL }),
          {
            ...USER_STEP,
            start_time: iso(ROW_TIME - 9_000),
            content: [{ type: "text", text: "" }],
          },
          response(4, [{ text: "" }, { text: "x" }, { call: "call_c", path: "/c" }], {
            model: CHAT_MODEL,
          }),
        ]),
        model: "gemini-4-neon",
      },
      {
        name: "attachments by source and kind under a pdf-taking model",
        document: withSteps(place.document, [attached], blobs),
        model: "claude-opus-5",
      },
      {
        name: "three results merged under Messages",
        document: withSteps(place.document, [
          USER_STEP,
          response(
            2,
            [
              { call: "call_0", path: "/0" },
              { call: "call_1", path: "/1" },
              { call: "call_2", path: "/2" },
            ],
            claude,
          ),
        ]),
        model: "example-model",
      },
      {
        name: "reasoning rows by the signature rule under a model that needs none",
        document: withSteps(place.document, [
          USER_STEP,
          response(
            2,
            [
              { reasoning: "hidden", native: { signature: "  ", redactedData: "r" } },
              { reasoning: "visible", native: { signature: "" } },
              { reasoning: "bare" },
              { text: "T" },
            ],
            { model: { name: "kimi-k2", provider: "anthropic" } },
          ),
        ]),
        model: "kimi-k2",
      },
      {
        name: "hosted results: repeated, rejected, unkeyed, persistent, the adapter's own",
        document: withSteps(place.document, [
          USER_STEP,
          response(2, [
            { text: "Searching." },
            ...["call_a", "call_b"].map((call) => ({
              call,
              path: "/h",
              output: [JSON.stringify(item)],
              executed: true,
              native: { itemId: "ws_1", $opencodeJsonResult: true },
            })),
            {
              call: "call_c",
              path: "/h",
              output: [JSON.stringify({ ...item, status: 5 })],
              executed: true,
              native: { itemId: "ws_1", $opencodeJsonResult: true },
            },
            {
              call: "call_e",
              path: "/h",
              output: [JSON.stringify({ type: "clock_call", id: "cc_1", call_id: "x" })],
              executed: true,
              native: { itemId: "cc_1", $opencodeJsonResult: true },
            },
            {
              call: "call_f",
              path: "/h",
              output: [JSON.stringify({ type: "image_generation_call", id: "ig_1", result: null })],
              executed: true,
              native: { itemId: "ig_1", $opencodeJsonResult: true },
            },
            { text: "Done." },
          ]),
        ]),
        model: "example-responses-model",
      },
      {
        name: "a kept tail starting at a step that renders no message",
        document: withSteps(place.document, [
          USER_STEP,
          response(2, [{ text: "Hi." }], { metrics: { input_tokens: 96_000, output_tokens: 10 } }),
          { ...USER_STEP, start_time: iso(ROW_TIME - 97), content: [{ type: "text", text: "" }] },
          response(4, [{ text: "Later." }]),
        ]),
        model: "example-responses-model",
      },
      {
        name: "a server tool and a custom call under Messages",
        document: withSteps(place.document, [
          USER_STEP,
          response(
            2,
            [
              { text: "Searching." },
              { call: "srvtoolu_1", path: "/s", name: "web_search", executed: true },
              { text: "Found." },
              { call: "call:123", path: "/c" },
            ],
            claude,
          ),
        ]),
        model: "example-model",
      },
    ];

    for (const entry of cases) {
      await expectOracle(entry, place.workspace);
      expectLaidOut(entry, place);
    }
  },
  ORACLE_CAP,
);

test("a call the store read as running is answered on resume by the harness's aborted error naming the tool, a subagent's naming its child session (runner/llm.ts settleStaleToolCalls)", async () => {
  using place = await scratch();
  const claude = { name: "example-model", provider: "anthropic" };
  const running = (name: string, metadata: JsonObject, edited?: JsonObject): Step =>
    unfinished(
      response(
        2,
        [{ call: "call_run", path: "/r", name, ...(edited === undefined ? {} : { edited }) }],
        { stop_reason: undefined, end_time: undefined, model: claude },
      ),
      { call_run: { state: { status: "running", input: { path: "/r" }, metadata }, ran: true } },
    );
  const resultOf = (step: Step): JsonObject | undefined => {
    const request = derive(
      stored(withSteps(place.document, [USER_STEP, step])),
      { type: "user", text: "More." },
      place,
    );

    return blocks(anthropic.render(request).messages as JsonObject[], 2)[0];
  };

  expect(resultOf(running("read", {}))).toEqual({
    type: "tool_result",
    tool_use_id: "call_run",
    content:
      '{"error":{"type":"aborted","message":"Tool execution interrupted: read"},"content":[]}',
    is_error: true,
  });
  expect(resultOf(running("subagent", { sessionID: "ses_child" }))).toMatchObject({
    content:
      '{"error":{"type":"aborted","message":"Tool execution interrupted: subagent (sessionID: ses_child)"},"content":[]}',
  });
  // An edited call is written with empty metadata, so the harness names no child for it.
  expect(
    resultOf(running("subagent", { sessionID: "ses_child" }, { path: "/other" })),
  ).toMatchObject({
    content:
      '{"error":{"type":"aborted","message":"Tool execution interrupted: subagent"},"content":[]}',
  });
});
