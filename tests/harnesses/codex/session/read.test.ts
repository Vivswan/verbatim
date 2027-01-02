// What the Codex reader would lose silently: a harness-written block read as the person's words, a tool's
// output or failure detached from its call, a second response folded into the first step, an image's bytes
// left inline instead of in the blobs, a reasoning item dropped, usage left off the step, a context line missing
// from the extension, a rollout refused for its version alone, or a line out of shape read as if it fit instead of
// refused by name.
import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempDisposableSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { updateIn } from "@thi.ng/paths";
import { omit } from "es-toolkit";
import { jsonl } from "js-jsonl";
import type {
  MediaPart,
  Step,
  TextPart,
  TrajectoryWithSteps,
} from "../../../../src/atif/document/records.ts";
import { VERBATIM_EXTENSION_NAMESPACE } from "../../../../src/atif/document/records.ts";
import { hydrate } from "../../../../src/atif/v2/hydrate.ts";
import { harness } from "../../../../src/harnesses/codex/harness/harness.ts";
import {
  type ActionExtension,
  CODEX_VERSION,
  type CompactedLine,
  type CompactionExtension,
  type PartExtension,
  type RolloutLine,
  type StepExtension,
  type TrajectoryExtension,
  type TurnContextLine,
} from "../../../../src/harnesses/codex/harness/records.ts";
import { read } from "../../../../src/harnesses/codex/session/read.ts";
import { extensionOf } from "../../../../src/harnesses/codex/store/util.ts";
import { walk } from "../../../../src/harnesses/codex/walk/walk.ts";
import { versionNotice } from "../../../../src/harnesses/contract/harness/harness.ts";
import type { SessionDocument } from "../../../../src/harnesses/contract/records/records.ts";
import { messageOf } from "../../../../src/shared/error.ts";
import { documentRead } from "../../../helpers/atif/stream.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { planted } from "../../census/record-contract.ts";
import {
  type Line,
  REVERTED,
  readFixtureDocument,
  rolloutFileName,
  WORKSPACE,
  withHome,
  writeInto,
  writeRollout,
} from "../harness/fixtures.ts";

setDefaultTimeout(STORE_CAP);

const FIXTURES = resolve(import.meta.dir, "../../../fixtures/sessions/codex");
const META_LINE =
  `{"timestamp":"2026-03-04T09:00:00.000Z","ordinal":0,"type":"session_meta","payload":{"id":"00000000-0000-4000-8000-000000000009","timestamp":"2026-03-04T09:00:00.000Z",` +
  `"cwd":"/home/example/project","cli_version":"0.180.0","model_provider":"verbatim","history_mode":"paginated"}}`;
// The same header under a legacy history mode, whose lines Codex numbers none of.
const LEGACY_META_LINE = META_LINE.replace(
  '"history_mode":"paginated"',
  '"history_mode":"legacy"',
).replace('"ordinal":0,', "");
const USER_LINE =
  `{"timestamp":"2026-03-04T09:00:00.100Z","ordinal":1,"type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"Hi."}]},` +
  `"metadata":{"history_sequence":1,"sampled_through_sequence":0,"client_authored":false}}`;

// A rollout of one call whose output is a one-text list carrying a non-zero exit line: the shape a retained
// output keeps when the writer puts it back, which the flag must read from as it reads from a string.
const LIST_OUTPUT_META = {
  history_sequence: 0,
  sampled_through_sequence: 0,
  client_authored: false,
};
const LIST_OUTPUT_ROLLOUT = [
  {
    timestamp: "2026-03-04T09:00:00.000Z",
    ordinal: 0,
    type: "session_meta",
    payload: {
      id: "00000000-0000-4000-8000-000000000009",
      timestamp: "2026-03-04T09:00:00.000Z",
      cwd: "/home/example/project",
      cli_version: "0.180.0",
      model_provider: "verbatim",
      history_mode: "paginated",
    },
  },
  {
    timestamp: "2026-03-04T09:00:00.100Z",
    ordinal: 1,
    type: "turn_context",
    payload: {
      turn_id: "t1",
      root_turn_id: "t1",
      cwd: "/home/example/project",
      model: "example-model",
    },
  },
  {
    timestamp: "2026-03-04T09:00:00.200Z",
    ordinal: 2,
    type: "response_item",
    payload: {
      type: "message",
      id: "msg_u",
      role: "user",
      content: [{ type: "input_text", text: "Run it." }],
    },
    metadata: { ...LIST_OUTPUT_META, history_sequence: 1 },
  },
  {
    timestamp: "2026-03-04T09:00:01.000Z",
    ordinal: 3,
    type: "response_item",
    payload: {
      type: "function_call",
      id: "fc_1",
      call_id: "call_1",
      name: "exec_command",
      arguments: "{}",
    },
    metadata: { ...LIST_OUTPUT_META, history_sequence: 2, sampled_through_sequence: 1 },
  },
  {
    timestamp: "2026-03-04T09:00:01.500Z",
    ordinal: 4,
    type: "response_item",
    payload: {
      type: "function_call_output",
      id: "fco_1",
      call_id: "call_1",
      output: [{ type: "input_text", text: "Process exited with code 1\nno such file" }],
    },
    metadata: { ...LIST_OUTPUT_META, history_sequence: 3, sampled_through_sequence: 2 },
  },
].map((row) => JSON.stringify(row));

// The file takes the name Codex gives a rollout, from its own session_meta line, since the reader records the
// name and the walk refuses one naming another thread (GAPS `rollout-file`).
async function readLines(lines: readonly string[]): Promise<SessionDocument> {
  using dir = mkdtempDisposableSync(join(tmpdir(), "verbatim-codex-read-"));
  const path = join(dir.path, rolloutFileName(JSON.parse(lines[0] ?? "") as Line));
  writeFileSync(path, `${lines.join("\n")}\n`);

  return await read(path);
}

test("a header's base instructions provenance in either of Codex's two variants, custom or model with its name, reads", async () => {
  const custom = await readLines([metaWithProvenance({ type: "custom" })]);
  const model = await readLines([metaWithProvenance({ type: "model", model: "example-model" })]);

  expect([custom, model].map((document) => document.trajectory.trajectories.length)).toEqual([
    1, 1,
  ]);
});

test("a failed call's flag is read from a one-text list output as from a string, so a retained list output the writer keeps carries the flag back", async () => {
  const document = await readLines(LIST_OUTPUT_ROLLOUT);
  const action = document.trajectory.trajectories[0]?.steps.at(-1)?.actions?.[0];

  expect(action?.errored).toBe(true);
  expect(action?.output).toEqual([
    { type: "text", text: "Process exited with code 1\nno such file" },
  ]);
});

// JSON leaves U+2028 and U+2029 unescaped inside a string, and node's readline takes both for line endings; the
// rollout reader splits on the newline alone. The control is the same line with the two characters escaped.
test("a user text holding a Unicode line separator reads as one step with the character kept, as the escaped spelling does", async () => {
  const text = "one\u2028two\u2029three";
  const separated = USER_LINE.replace('"text":"Hi."', `"text":${JSON.stringify(text)}`);
  const escaped = separated.replace("\u2028", "\\u2028").replace("\u2029", "\\u2029");
  const textsOf = async (line: string) =>
    (await readLines([META_LINE, line])).trajectory.trajectories[0]?.steps.map((step) =>
      step.content?.map((part) => (part.type === "text" ? part.text : part.type)),
    );

  expect(await textsOf(escaped)).toEqual([[text]]);
  expect(await textsOf(separated)).toEqual([[text]]);
});

async function refusalOf(lines: readonly string[]): Promise<string> {
  try {
    await readLines(lines);
    return "accepted";
  } catch (error) {
    return messageOf(error);
  }
}

test("a text turn: the harness's blocks are system steps marked by kind, the person's text a user step", async () => {
  const { steps, trajectory } = await readFixture("text-turn.jsonl");

  expect(steps.map((step) => step.source)).toEqual(["system", "system", "user", "agent"]);
  // Codex stores no base developer item on its ordinary route (GAPS `seed`): the base text reaches the agent from
  // the header alone, never a step.
  expect(steps.flatMap((step) => kinds(step))).not.toContain("base_instructions");
  expect(kinds(steps[0])).toEqual(["skills_instructions", "permissions_instructions"]);
  expect(kinds(steps[1])).toEqual(["agents_md", "environment_context"]);
  expect(ext<StepExtension>(steps[1]).items[0]?.item.role).toBe("user");
  expect(kinds(steps[2])).toEqual([undefined]);
  expect(texts(steps[2])).toEqual(["Say hello."]);
  expect(texts(steps[3])).toEqual(["Hello from the model."]);
  // The record's zero cache and reasoning counts are ATIF's absence, so a step from elsewhere round-trips.
  expect(steps[3]?.metrics).toEqual({
    input_tokens: 120,
    output_tokens: 8,
    response_id: "resp_0001",
  });
  expect(trajectory.trajectory.agent).toEqual({
    name: "codex",
    version: "0.180.0",
    model: { name: "example-model", provider: "verbatim" },
    system_instructions: "You are an example coding agent.",
  });
  expect(trajectory.trajectory.start_time).toBe("2026-03-04T09:00:00.000Z");
  // The end is the file's to derive from the steps (hydrate, as `from` runs it), never the trailing event lines'
  // time: a declared end the steps do not reach would fail the rollup check on the way back in.
  expect(trajectory.trajectory.end_time).toBeUndefined();
});

test("every line that is no item or usage record rides on the trajectory's extension in file order, with the file's name", async () => {
  const { document, data } = await readFixture("text-turn.jsonl");

  expect(document.trajectory.sessions).toEqual([
    {
      type: "session",
      session_id: "00000000-0000-4000-8000-000000000001",
      session: {},
    },
  ]);
  expect(data.harness).toEqual({ name: "codex", version: "0.180.0" });
  expect(data.rollout.file).toBe("text-turn.jsonl");
  expect(data.rollout.meta.ordinal).toBe(0);
  expect(data.rollout.lines.map((line) => line.ordinal)).toEqual([1, 2, 3, 7, 10, 11]);
  expect(document.blobs.size).toBe(0);
});

test("a step keeps each item whole with its envelope, and its usage record, so the writer can hold its parts against them", async () => {
  const { steps } = await readFixture("text-turn.jsonl");
  const answer = steps[3]?.content?.[0] as TextPart;

  expect(ext<PartExtension>(answer)).toEqual({ item: 0 });
  expect(ext<StepExtension>(steps[3])).toEqual({
    usage: {
      line: { timestamp: "2026-03-04T09:00:01.100Z", ordinal: 9 },
      payload: expect.objectContaining({ response_id: "resp_0001", model: "example-model" }),
    },
    items: [
      {
        line: {
          timestamp: "2026-03-04T09:00:01.000Z",
          ordinal: 8,
          metadata: {
            history_sequence: 4,
            sampled_through_sequence: 3,
            retained_source: {
              id: {
                message_id: "msg_asst_1",
                turn_id: "00000000-0000-4000-8000-0000000000b1",
                role: "assistant",
              },
              revision: "retained_0002",
              complete: true,
            },
            client_authored: false,
            user_input_order: 1,
          },
        },
        item: {
          type: "message",
          status: "completed",
          id: "msg_asst_1",
          role: "assistant",
          content: [{ type: "output_text", text: "Hello from the model.", annotations: [] }],
          internal_chat_message_metadata_passthrough: {
            turn_id: "00000000-0000-4000-8000-0000000000b1",
            content_item_kinds: ["unknown"],
          },
        },
      },
    ],
  });
  expect(steps[3]?.model).toEqual({ name: "example-model" });
});

test("tool calls: each response is one agent step, its outputs on its actions, a non-zero exit as errored", async () => {
  const { steps } = await readFixture("tool-calls.jsonl");

  expect(steps.map((step) => step.source)).toEqual([
    "system",
    "system",
    "user",
    "agent",
    "agent",
    "agent",
    "agent",
  ]);
  expect(steps[3]?.content?.map((part) => part.type)).toEqual(["text", "action"]);

  const [first] = steps[3]?.actions ?? [];
  expect(first?.name).toBe("exec_command");
  expect(first?.arguments).toEqual({ cmd: "cat notes.txt" });
  expect(first?.errored).toBeUndefined();
  expect(first?.output?.[0]).toMatchObject({
    type: "text",
    text: expect.stringContaining("example note line\n"),
  });
  expect(first?.start_time).toBe("2026-03-04T10:00:01.100Z");
  expect(first?.end_time).toBe("2026-03-04T10:00:01.400Z");
  expect(ext<ActionExtension>(first)?.output?.item.output).toMatch(/^Chunk ID/);
  expect(steps[3]?.metrics).toMatchObject({
    cache_read_tokens: 20,
    reasoning_tokens: 4,
    response_id: "resp_0001",
  });

  expect(steps[4]?.actions?.[0]?.errored).toBe(true);
  expect(steps[4]?.metrics?.response_id).toBe("resp_0002");
  expect(texts(steps[6])).toEqual(["Done reading and editing."]);
});

test("a multi-tool response keeps both actions; an image output becomes a blob by digest with its part kept", async () => {
  const { steps, document } = await readFixture("tool-calls.jsonl");
  const actions = steps[5]?.actions ?? [];
  const image = actions[1]?.output?.[0] as MediaPart;

  expect(actions.map((action) => action.action_id)).toEqual(["call_3", "call_4"]);
  expect(image).toMatchObject({
    type: "image",
    source: { digest: expect.stringMatching(/^urn:sha256:[0-9a-f]{64}$/), media_type: "image/png" },
  });
  expect(image.source.uri).toBeUndefined();
  expect(document.blobs.get(image.source.digest ?? "urn:sha256:")?.byteLength).toBe(
    image.source.size_bytes,
  );
  expect(ext<ActionExtension>(actions[1])).toMatchObject({
    item: 1,
    output: {
      line: { ordinal: 19 },
      item: {
        id: "fco_0004",
        call_id: "call_4",
        output: [{ type: "input_image", detail: "high" }],
      },
    },
  });
  expect(ext<StepExtension>(steps[5])?.items[1]?.item).toMatchObject({
    arguments: '{"path":"pixel.png"}',
  });
});

test("a reasoning item is a reasoning part with its signature; a custom tool call an action with its input", async () => {
  const { steps, document } = await readFixture("reasoning-and-custom-tool.jsonl");
  const [reasoning, call] = steps[3]?.content ?? [];

  expect(steps[2]?.content?.map((part) => part.type)).toEqual(["text", "image"]);
  expect(document.blobs.size).toBe(1);
  expect(reasoning).toEqual({
    type: "reasoning",
    reasoning: {
      text: "**Planning the patch**\n\nOne line changes.",
      summarized: true,
      signature: "ZXhhbXBsZS1zaWduYXR1cmU=",
    },
    extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { item: 0 } },
  });
  expect(ext<StepExtension>(steps[3])?.items[0]?.item).toMatchObject({
    summary: [
      { type: "summary_text", text: "**Planning the patch**" },
      { type: "summary_text", text: "One line changes." },
    ],
  });
  expect(call).toEqual({ type: "action", action_id: "call_1" });
  expect(steps[3]?.actions?.[0]).toMatchObject({
    name: "apply_patch",
    arguments: { input: expect.stringContaining("*** Begin Patch") },
    output: [{ type: "text", text: "Success. Updated the following files:\nM notes.txt\n" }],
  });
  expect(ext<StepExtension>(steps[3])?.items[1]?.item).toMatchObject({
    input: expect.stringContaining("*** Begin Patch"),
  });
  expect(texts(steps[4])).toEqual(["Patched."]);
});

test("a local shell call is an action named local_shell with the exec action as its arguments, answered by the function_call_output of its call id; the reasoning item's null content reads as a summary", async () => {
  const { steps } = await readFixture("local-shell.jsonl");
  const response = steps[3];
  const [reasoning, marker] = response?.content ?? [];
  const [action] = response?.actions ?? [];

  expect(steps.map((step) => step.source)).toEqual(["system", "system", "user", "agent", "agent"]);
  expect(reasoning).toEqual({
    type: "reasoning",
    reasoning: {
      text: "**Listing the files**",
      summarized: true,
      signature: "ZXhhbXBsZS1zaWduYXR1cmU=",
    },
    extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { item: 0 } },
  });
  expect(marker).toEqual({ type: "action", action_id: "call_1" });
  expect(action).toEqual({
    action_id: "call_1",
    name: "local_shell",
    arguments: {
      type: "exec",
      command: ["bash", "-lc", "ls"],
      timeout_ms: null,
      working_directory: null,
      env: null,
      user: null,
    },
    output: [{ type: "text", text: "notes.txt\n" }],
    start_time: "2026-03-04T17:00:01.100Z",
    end_time: "2026-03-04T17:00:01.300Z",
    extensions: {
      [VERBATIM_EXTENSION_NAMESPACE]: {
        item: 1,
        output: expect.objectContaining({
          item: expect.objectContaining({ type: "function_call_output", call_id: "call_1" }),
        }),
      },
    },
  });
  expect(response?.metrics?.response_id).toBe("resp_0001");
  expect(ext<StepExtension>(response).items.map((kept) => kept.item.type)).toEqual([
    "reasoning",
    "local_shell_call",
  ]);
  expect(texts(steps[4])).toEqual(["One file: notes.txt."]);
});

// The serializer writes a reasoning item's `encrypted_content` as null when the provider gave none (an Option
// with no skip on that variant alone), which reads as no signature.
test("a web search call is an action named web_search with its action as the arguments by variant, never an output or an end; the reasoning item's content array reads as the text and its null signature as none", async () => {
  const { steps } = await readFixture("web-search.jsonl");
  const response = steps[3];
  const [reasoning, first, second, third, answer] = response?.content ?? [];

  expect(steps.map((step) => step.source)).toEqual(["system", "system", "user", "agent"]);
  expect((reasoning as { reasoning: unknown }).reasoning).toEqual({
    text: "Searching, then opening the page.",
  });
  expect([first, second, third]).toEqual([
    { type: "action", action_id: "ws_0001" },
    { type: "action", action_id: "ws_0002" },
    { type: "action", action_id: "ws_0003" },
  ]);
  expect((answer as TextPart).text).toBe("The rollout is JSON Lines, one item per line.");
  expect(response?.actions).toEqual([
    {
      action_id: "ws_0001",
      name: "web_search",
      arguments: { type: "search", query: "codex rollout jsonl" },
      start_time: "2026-03-04T18:00:01.100Z",
      extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { item: 1 } },
    },
    {
      action_id: "ws_0002",
      name: "web_search",
      arguments: { type: "open_page", url: "https://example.com/rollout" },
      start_time: "2026-03-04T18:00:01.200Z",
      extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { item: 2 } },
    },
    {
      action_id: "ws_0003",
      name: "web_search",
      arguments: { type: "find_in_page", url: "https://example.com/rollout", pattern: "ordinal" },
      start_time: "2026-03-04T18:00:01.300Z",
      extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { item: 3 } },
    },
  ]);
  expect(response?.metrics?.response_id).toBe("resp_0001");
});

// Codex pairs a tool search with its output by a present call_id alone and leaves every provider-run search
// output (execution server, whatever its id) out of its orphan removal (`normalize.rs`), so such an output is
// one more item of the response, not its end; an output the harness ran with a call id no call carries is one the
// reader refuses, as it refuses a function output no call made.
test("a provider-run tool search output rides on the open response without closing it, whatever its call id; a harness-run one with a call id and no call is refused", async () => {
  const line = (ordinal: number, payload: string) =>
    `{"timestamp":"2026-03-04T09:00:0${ordinal}.000Z","ordinal":${ordinal},"type":"response_item","payload":${payload},"metadata":{"history_sequence":${ordinal},"sampled_through_sequence":1,"client_authored":false}}`;
  const search =
    '{"type":"tool_search_call","id":"tsc_1","call_id":null,"status":"completed","execution":"server","arguments":{"query":"image"}}';
  const served =
    '{"type":"tool_search_output","id":"tso_1","call_id":null,"status":"completed","execution":"server","tools":[]}';
  const answer =
    '{"type":"message","id":"msg_a","status":"completed","role":"assistant","content":[{"type":"output_text","text":"Found one."}]}';
  const hosted = await readLines([
    META_LINE,
    USER_LINE,
    line(2, search),
    line(3, served),
    line(4, answer),
  ]);
  const steps = hosted.trajectory.trajectories[0]?.steps ?? [];

  expect(steps.map((step) => step.source)).toEqual(["user", "agent"]);
  expect(ext<StepExtension>(steps[1]).items.map((kept) => kept.item.type)).toEqual([
    "tool_search_call",
    "tool_search_output",
    "message",
  ]);
  expect(texts(steps[1])).toEqual(["Found one."]);

  const stray = served.replace('"call_id":null', '"call_id":"call_9"');
  const hostedStray = await readLines([
    META_LINE,
    USER_LINE,
    line(2, search),
    line(3, stray),
    line(4, answer),
  ]);
  expect(
    ext<StepExtension>(hostedStray.trajectory.trajectories[0]?.steps[1]).items.map(
      (kept) => kept.item.type,
    ),
  ).toEqual(["tool_search_call", "tool_search_output", "message"]);

  // A provider-run output is a response item like any other of the model's: after a counted response it opens
  // the next, as the writer plans it.
  const usage =
    `{"timestamp":"2026-03-04T09:00:02.500Z","ordinal":3,"type":"token_usage_record","payload":{"thread_id":"00000000-0000-4000-8000-000000000009","turn_id":"t",` +
    `"session_id":"00000000-0000-4000-8000-000000000009","root_turn_id":"t","response_id":"resp_1","model":"m","usage":{"input_tokens":1,"cached_input_tokens":0,` +
    `"cache_write_input_tokens":0,"output_tokens":1,"reasoning_output_tokens":0,"total_tokens":2},"turn_token_usage":{"input_tokens":1,"cached_input_tokens":0,` +
    `"cache_write_input_tokens":0,"output_tokens":1,"reasoning_output_tokens":0,"total_tokens":2},"thread_token_usage":{"input_tokens":1,"cached_input_tokens":0,` +
    `"cache_write_input_tokens":0,"output_tokens":1,"reasoning_output_tokens":0,"total_tokens":2}}}`;
  const opened = await readLines([
    META_LINE,
    USER_LINE,
    line(2, search),
    usage,
    line(4, served),
    line(5, answer),
  ]);
  expect(
    opened.trajectory.trajectories[0]?.steps.map((step) =>
      ext<StepExtension>(step)?.items.map((kept) => kept.item.type),
    ),
  ).toEqual([["message"], ["tool_search_call"], ["tool_search_output", "message"]]);

  const client = stray.replace('"execution":"server"', '"execution":"client"');
  expect(await refusalOf([META_LINE, USER_LINE, line(2, search), line(3, client)])).toMatch(
    /tool search output for call "call_9".*no open response/,
  );
});

// Codex pairs an output with its call by the output's kind and the call id (`PairKey` in `normalize.rs`): a
// function output answers a function call or a local shell call under that call id, never a call whose own id
// happens to match, and a local shell call written with a null call_id is answered by nothing.
test("a function output pairs by call id, never by an item id: one naming a null-call_id local shell call's item id is an output no call made", async () => {
  const call =
    `{"timestamp":"2026-03-04T09:00:01.000Z","ordinal":2,"type":"response_item","payload":{"type":"local_shell_call","id":"call_1","call_id":null,"status":"completed",` +
    `"action":{"type":"exec","command":["ls"],"timeout_ms":null,"working_directory":null,"env":null,"user":null}},"metadata":{"history_sequence":2,` +
    `"sampled_through_sequence":1,"client_authored":false}}`;
  const output =
    '{"timestamp":"2026-03-04T09:00:02.000Z","ordinal":3,"type":"response_item","payload":{"type":"function_call_output","call_id":"call_1","output":"x"},"metadata":{"history_sequence":3,"sampled_through_sequence":1,"client_authored":false}}';

  expect(await refusalOf([META_LINE, USER_LINE, call, output])).toMatch(
    /\ban output for call "call_1".*no open response/,
  );
});

// The kinds Codex 0.180.0 persists that have no ATIF form ride on the record of the step they fall in, no part
// or action made of them: a configuration_update and an agent_message as bare steps of the harness's, a tool
// search pair and the model's image generation and compaction items on the response, the output closing it.
test("the carried kinds read with no part or action: two bare system steps, then a response the tool search output closes, then the response holding the rest", async () => {
  const { steps } = await readFixture("carried-items.jsonl");
  const kindsOf = (step: Step | undefined) =>
    ext<StepExtension>(step)?.items.map((kept) => kept.item.type);

  expect(steps.map((step) => step.source)).toEqual([
    "system",
    "system",
    "user",
    "system",
    "system",
    "agent",
    "agent",
  ]);
  expect(kindsOf(steps[3])).toEqual(["configuration_update"]);
  expect(kindsOf(steps[4])).toEqual(["agent_message"]);
  expect([steps[3]?.content, steps[4]?.content]).toEqual([undefined, undefined]);
  expect(kindsOf(steps[5])).toEqual(["tool_search_call", "tool_search_output"]);
  expect([steps[5]?.content, steps[5]?.actions]).toEqual([undefined, undefined]);
  expect(steps[5]?.metrics?.response_id).toBe("resp_0001");
  expect(kindsOf(steps[6])).toEqual([
    "image_generation_call",
    "compaction",
    "context_compaction",
    "message",
  ]);
  expect(texts(steps[6])).toEqual(["Drew the square."]);
  expect(steps[6]?.content?.map((part) => ext<PartExtension>(part))).toEqual([{ item: 3 }]);
  expect(steps[6]?.metrics?.response_id).toBe("resp_0002");
});

// Codex 0.180.0 records a local shell call and makes no tool call of it (measured: the turn ends without an
// output; the next request carries an aborted function output the rollout never holds), so the measured shape is
// an action with no output and no end; a call_id Codex wrote as null leaves the item's own id to name the action.
test("a local shell call without an output is an action with no end; under a null call_id its item id names the action, and with neither it is refused by path", async () => {
  const call = (ids: string) =>
    `{"timestamp":"2026-03-04T09:00:01.000Z","ordinal":2,"type":"response_item","payload":{"type":"local_shell_call",${ids}"status":"completed","action":{"type":"exec",` +
    `"command":["bash","-lc","ls"],"timeout_ms":null,"working_directory":null,"env":null,"user":null}},"metadata":{"history_sequence":2,"sampled_through_sequence":1,` +
    `"client_authored":false}}`;
  const actionsOf = async (ids: string) =>
    (await readLines([META_LINE, USER_LINE, call(ids)])).trajectory.trajectories[0]?.steps.at(-1)
      ?.actions;

  expect(await actionsOf('"id":"lsh_1","call_id":"call_1",')).toEqual([
    {
      action_id: "call_1",
      name: "local_shell",
      arguments: {
        type: "exec",
        command: ["bash", "-lc", "ls"],
        timeout_ms: null,
        working_directory: null,
        env: null,
        user: null,
      },
      start_time: "2026-03-04T09:00:01.000Z",
      extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { item: 0 } },
    },
  ]);
  expect((await actionsOf('"id":"lsh_1","call_id":null,'))?.map((a) => a.action_id)).toEqual([
    "lsh_1",
  ]);
  expect(await refusalOf([META_LINE, USER_LINE, call('"call_id":null,')])).toMatch(
    /(?<![\w.])local_shell_call\b.*nothing names its action/,
  );
});

// Codex's `WebSearchCall.id` is an `Option` it leaves out when none, and the schema reads the item without one;
// the item's id alone names the action, so one without it meets the refusal a local shell call with no id meets.
test("a web search call without an id is refused by name, as a local shell call with nothing naming its action is", async () => {
  const search =
    `{"timestamp":"2026-03-04T09:00:01.000Z","ordinal":2,"type":"response_item","payload":{"type":"web_search_call","status":"completed","action":{"type":"search",` +
    `"query":"codex"}},"metadata":{"history_sequence":2,"sampled_through_sequence":1,"client_authored":false}}`;

  expect(await refusalOf([META_LINE, USER_LINE, search])).toMatch(
    /(?<![\w.])web_search_call\b.*nothing names its action/,
  );
});

test("arguments the model wrote as something other than an object read as none, the text kept beside", async () => {
  const { steps } = await readFixture("raw-arguments.jsonl");
  const [action] = steps[3]?.actions ?? [];

  expect(action?.arguments).toBeUndefined();
  expect(ext<StepExtension>(steps[3])?.items[0]?.item).toMatchObject({ arguments: "not json" });
  // An output part keeps nothing of its own, so it carries no record: a namespace holds a record or nothing.
  expect(action?.output).toEqual([{ type: "text", text: "done" }]);
});

test("a second turn keeps both turn contexts and names the model of the last, the thread's current one", async () => {
  const { steps, data, trajectory } = await readFixture("second-turn.jsonl");

  // The model switch between the turns is a developer item of no block kind: a system step with a plain text.
  expect(steps.map((step) => step.source)).toEqual([
    "system",
    "system",
    "user",
    "agent",
    "system",
    "user",
    "agent",
  ]);
  expect(kinds(steps[4])).toEqual([undefined]);
  expect(texts(steps[4])[0]).toMatch(/^<model_switch>/);
  expect(data.rollout.lines.filter((line) => line.type === "turn_context")).toHaveLength(2);
  expect(trajectory.trajectory.agent.model?.name).toBe("example-model-2");
});

// The four forms the pinned `AskForApproval` serializes (protocol.rs at rust-v0.180.0, line 1167); a reader that
// took the string alone refused a thread run under fine-grained approvals whole.
const APPROVAL_POLICIES = [
  { name: "untrusted", policy: "untrusted" },
  { name: "on-request", policy: "on-request" },
  { name: "never", policy: "never" },
  {
    name: "the granular object",
    policy: {
      granular: {
        sandbox_approval: true,
        rules: false,
        skill_approval: false,
        request_permissions: true,
        mcp_elicitations: false,
      },
    },
  },
] as const;

// The thread's cwd, the one it resumes under, is the trajectory's one environment, which `request` claims, and `to`
// where it is given no directory (recordedCwd in src/api/session/to.ts): the header's where no settings event of
// the thread's own
// stands. No line records an os, and the stored world state's shell is the block Codex last sent, the resumed
// replay's to read, not the thread's, so the environment names neither.
test("the trajectory's one environment is the thread's cwd, session_meta's without a settings event, with no shell or os", async () => {
  const document = await readLines([META_LINE, USER_LINE]);

  expect(document.trajectory.trajectories[0]?.trajectory.environments).toEqual([
    { cwd: "/home/example/project" },
  ]);

  const { trajectory } = await readFixture("compaction.jsonl");
  expect(trajectory.trajectory.environments).toEqual([{ cwd: WORKSPACE }]);
});

// Codex resumes under the cwd of the newest `thread_settings_applied` event naming the thread itself that its
// decoder takes, the header's only without one (`resumed_thread_settings` in the history crate; the app server's
// resume: only a snapshot the thread owns restores its cwd), so a thread moved by a settings event reads back at
// the newest moved cwd; an event Codex skips leaves the one before it standing, and another thread's event, copied
// or referenced history, leaves the header's standing.
test("the environment's cwd is the thread's newest own settings event's that Codex decodes; one it skips, or another thread's, leaves the earlier standing", async () => {
  const [, recorded] = readFileSync(join(FIXTURES, "settings-record.jsonl"), "utf8").split("\n");
  if (recorded === undefined) throw new Error("the fixture keeps no settings event");
  const own = "00000000-0000-4000-8000-000000000009";
  const other = "00000000-0000-4000-8000-000000000020";
  const event = (thread: string, cwd: string, ordinal: number): string =>
    recorded
      .replace(other, thread)
      .replaceAll("/home/example/project", cwd)
      .replace('"ordinal":1', `"ordinal":${ordinal}`);
  const user = USER_LINE.replace('"ordinal":1', '"ordinal":3');
  const environmentsOf = async (...events: string[]) =>
    (await readLines([META_LINE, ...events, user])).trajectory.trajectories[0]?.trajectory
      .environments;

  expect(
    await environmentsOf(
      event(own, "/home/example/first", 1),
      event(own, "/home/example/elsewhere", 2),
    ),
  ).toEqual([{ cwd: "/home/example/elsewhere" }]);
  // Each later own event Codex's deserialize rejects (`ThreadSettingsSnapshot`: `model_provider_id` a string it
  // requires, `cwd` and each root an absolute path, the plugin ids strings, the requested reviewer one of its names)
  // leaves the decodable one before it standing.
  const later = event(own, "/home/example/skipped", 2);
  for (const skipped of [
    later.replace('"disabled_plugin_ids":[]', '"disabled_plugin_ids":[1]'),
    later.replace('"model_provider_id":"verbatim",', ""),
    later.replace('"model_provider_id":"verbatim"', '"model_provider_id":null'),
    later.replace('"model_provider_id":"verbatim"', '"model_provider_id":1'),
    later.replace('"cwd":"/home/example/skipped"', '"cwd":"relative/dir"'),
    later.replace('"cwd":"/home/example/skipped"', '"cwd":""'),
    later.replace('"requested_approvals_reviewer":"user"', '"requested_approvals_reviewer":1'),
    later.replace(
      '"runtime_workspace_roots":["/home/example/skipped"]',
      '"runtime_workspace_roots":["relative"]',
    ),
    later.replace(
      '"runtime_workspace_roots":["/home/example/skipped"]',
      '"runtime_workspace_roots":[1]',
    ),
  ]) {
    expect(skipped).not.toBe(later);
    expect(await environmentsOf(event(own, "/home/example/elsewhere", 1), skipped)).toEqual([
      { cwd: "/home/example/elsewhere" },
    ]);
  }
  expect(await environmentsOf(event(other, "/home/example/elsewhere", 1))).toEqual([
    { cwd: "/home/example/project" },
  ]);
  // The deserialize absolutizes the path it decodes, so the cwd reads back as Codex holds it.
  expect(await environmentsOf(event(own, "/home/example/tmp/../elsewhere/", 1))).toEqual([
    { cwd: "/home/example/elsewhere" },
  ]);
});

test.each(APPROVAL_POLICIES)(
  "a turn context whose approval policy is $name reads and rides on the trajectory as written",
  async ({ policy }) => {
    const context: TurnContextLine = {
      timestamp: "2026-03-04T09:00:00.050Z",
      ordinal: 1,
      type: "turn_context",
      payload: {
        turn_id: "t1",
        root_turn_id: "t1",
        cwd: "/home/example/project",
        model: "example-model",
        approval_policy: policy,
        sandbox_policy: { type: "read-only" },
        permission_profile: { type: "disabled" },
        summary: "none",
      },
    };
    const user = USER_LINE.replace('"ordinal":1', '"ordinal":2');
    const document = await readLines([META_LINE, JSON.stringify(context), user]);
    const data = document.trajectory.extensions[0]?.extension
      .data as unknown as TrajectoryExtension;

    expect(data.rollout.lines).toEqual([context]);
  },
);

test("a seeded session has no base instructions anywhere: the first developer item is the skills block, not the prompt", async () => {
  const { steps, trajectory } = await readFixture("seeded.jsonl");

  expect(steps.map((step) => step.source)).toEqual(["system", "system", "user", "agent"]);
  expect(kinds(steps[0])).toEqual(["skills_instructions", "permissions_instructions"]);
  expect(trajectory.trajectory.agent.system_instructions).toBeUndefined();
});

// Under a catalog model (the Responses Lite route) Codex persists the window's prefix: the tools declaration as
// an `additional_tools` line, the model's own base item as a developer message, then the developer blocks with
// the `<tools>` block third; the header carries the base text with the model's provenance.
test("a lite rollout: the tools declaration is a bare step of the harness's, the base item a marked base step, and the developer blocks carry the tools block by kind", async () => {
  const { steps, trajectory } = await readFixture("lite.jsonl");

  expect(steps.map((step) => step.source)).toEqual([
    "system",
    "system",
    "system",
    "system",
    "user",
    "agent",
  ]);
  expect(steps[0]?.content).toBeUndefined();
  expect(ext<StepExtension>(steps[0]).items.map((kept) => kept.item.type)).toEqual([
    "additional_tools",
  ]);
  expect(kinds(steps[1])).toEqual(["base_instructions"]);
  expect(texts(steps[1])).toEqual(["You are an example lite agent."]);
  expect(kinds(steps[2])).toEqual(["skills_instructions", "permissions_instructions", "tools"]);
  expect(kinds(steps[3])).toEqual(["agents_md", "environment_context"]);
  expect(trajectory.trajectory.agent).toEqual({
    name: "codex",
    version: "0.180.0",
    model: { name: "example-lite-model", provider: "verbatim" },
    system_instructions: "You are an example lite agent.",
  });
});

// Under the built-in `openai` provider Codex records the turn's reasoning effort as a `configuration_update` item
// after the user's message (`record_reasoning_effort_override`), an item with no content of its own.
test("an openai rollout: the configuration update is a bare step of the harness's after the user's step, and the header names the provider", async () => {
  const { steps, trajectory } = await readFixture("openai.jsonl");

  expect(steps.map((step) => step.source)).toEqual([
    "system",
    "system",
    "system",
    "system",
    "user",
    "system",
    "agent",
  ]);
  expect(steps[5]?.content).toBeUndefined();
  expect(ext<StepExtension>(steps[5]).items.map((kept) => kept.item)).toEqual([
    { type: "configuration_update", reasoning: { effort: "low" } },
  ]);
  expect(trajectory.trajectory.agent.model).toEqual({
    name: "example-lite-model",
    provider: "openai",
  });
});

test("two text responses in a row are two agent steps, each with its own usage record", async () => {
  const { steps } = await readFixture("two-answers.jsonl");

  expect(steps.map((step) => step.source)).toEqual(["system", "user", "agent", "agent"]);
  expect(texts(steps[2])).toEqual(["Thinking."]);
  expect(texts(steps[3])).toEqual(["The answer is four."]);
  expect(steps[2]?.metrics?.response_id).toBe("resp_0001");
  expect(steps[3]?.metrics?.response_id).toBe("resp_0002");
});

// A local compaction in any phase but post-turn records its summary reply as an assistant message with its usage
// record before the `compacted` line naming that response (GAPS `compaction-usage`; the post-turn case, its reply
// unrecorded, is write-one-pass.test.ts's): the reply is the agent step before the compaction step, its response id
// the compaction's, and the compaction step carries the line's message and replacement history whole.
test("a compaction is a system step with the summary, its replacement history kept whole, after the agent step of its summary reply", async () => {
  const { steps, data } = await readFixture("compaction.jsonl");
  const recorded = jsonl
    .parse<RolloutLine>(readFileSync(join(FIXTURES, "compaction.jsonl"), "utf8"))
    .find((line): line is CompactedLine => line.type === "compacted");
  if (recorded === undefined) throw new Error("the fixture keeps no compacted line");

  expect(steps.map((step) => step.source)).toEqual([
    "system",
    "system",
    "user",
    "agent",
    "agent",
    "system",
    "user",
    "agent",
  ]);
  expect(texts(steps[4])).toEqual(["The user asked a first question and got a first answer."]);
  expect(steps[4]?.metrics?.response_id).toBe("resp_0002");
  expect(ext<StepExtension>(steps[4])?.items[0]?.line.metadata).toMatchObject({
    compaction_output: true,
  });
  expect(steps[5]?.compaction?.summary).toBe(recorded.payload.message);
  expect(steps[5]?.content).toBeUndefined();
  expect(ext<CompactionExtension>(steps[5])).toMatchObject({
    compacted: {
      line: { timestamp: "2026-03-04T13:05:00.000Z", ordinal: 12 },
      payload: {
        window_number: 1,
        compaction_response_id: "resp_0002",
        message: recorded.payload.message,
      },
    },
  });
  expect(ext<CompactionExtension>(steps[5]).compacted.payload.replacement_history).toEqual(
    recorded.payload.replacement_history,
  );
  expect(data.rollout.lines.map((line) => line.ordinal)).toEqual([2, 3, 5, 11, 13, 14]);
});

test("assistant messages in one response are one step whose parts name their items, an empty one among them kept without a part; a lone empty message is a step without content", async () => {
  const { steps } = await readFixture("two-messages.jsonl");

  expect(steps.map((step) => step.source)).toEqual(["user", "agent", "agent"]);
  expect(steps[1]?.content?.map((part) => [part.type, ext<PartExtension>(part)?.item])).toEqual([
    ["text", 0],
    ["text", 2],
  ]);
  expect(ext<StepExtension>(steps[1])?.items.map((kept) => kept.item.id)).toEqual([
    "msg_asst_1",
    "msg_asst_e",
    "msg_asst_2",
  ]);
  expect(steps[1]?.metrics?.response_id).toBe("resp_0001");
  expect(steps[2]).toMatchObject({ source: "agent" });
  expect(steps[2]?.content).toBeUndefined();
  expect(steps[2]?.metrics).toBeUndefined();
  expect(ext<StepExtension>(steps[2])?.items.map((kept) => kept.item.id)).toEqual(["msg_asst_3"]);
});

// The header with base instructions under the given provenance, the JSON built, never spliced.
function metaWithProvenance(provenance: unknown): string {
  const meta = JSON.parse(META_LINE) as { payload: Record<string, unknown> };

  return JSON.stringify({
    ...meta,
    payload: {
      ...meta.payload,
      base_instructions: { text: "You are an example coding agent.", provenance },
    },
  });
}

// A version spelled in a message, ended where no version continues, so a prerelease, a build or a list after it
// is not it.
function versionEnded(spelled: string): string {
  return `${RegExp.escape(spelled)}(?![\\w.+-])(?!, )`;
}

// A refusal naming its rule (the kind with the path or value it names), the version the rollout was written by
// when one is named, else none, and the version this plug-in is verified at.
function withVersions(rule: RegExp, writtenBy?: string): RegExp {
  const written =
    writtenBy === undefined ? "(?!.*written by)" : `.*written by ${versionEnded(writtenBy)}`;

  return new RegExp(`(?:${rule.source})${written}.*verified at ${versionEnded(CODEX_VERSION)}`);
}

const REFUSALS: readonly {
  readonly name: string;
  readonly lines: readonly string[];
  readonly why: string | RegExp;
}[] = [
  {
    name: "a first line that is not session_meta",
    lines: [USER_LINE],
    why: "not session_meta",
  },
  {
    name: "a second session_meta line",
    lines: [META_LINE, META_LINE],
    why: "second session_meta",
  },
  {
    name: "a session_meta whose cwd is empty, which names no directory to resume under",
    lines: [META_LINE.replace('"cwd":"/home/example/project"', '"cwd":""'), USER_LINE],
    why: /cwd/,
  },
  {
    name: "a session_meta without a version",
    lines: [META_LINE.replace(',"cli_version":"0.180.0"', "")],
    why: 'payload lacks "cli_version"',
  },
  {
    name: "a model provenance without its model name, which Codex's variant requires",
    lines: [metaWithProvenance({ type: "model" })],
    why: 'payload.base_instructions.provenance lacks "model"',
  },
  {
    name: "a model provenance naming its model as a number",
    lines: [metaWithProvenance({ type: "model", model: 45 })],
    why: "payload.base_instructions.provenance.model must be string",
  },
  {
    name: "a provenance of a type Codex does not write, the shape the binary refuses the file for",
    lines: [metaWithProvenance({ type: "default" })],
    why: /(?<![\w.])payload\.base_instructions\.provenance(?![\w[.]).*no shape for: "default"/,
  },
  {
    name: "a line type this plug-in has no shape for",
    lines: [META_LINE, '{"timestamp":"t","ordinal":1,"type":"window_closed","payload":{}}'],
    why: /the line\b.*no shape for: "window_closed"/,
  },
  // Codex numbers every line of a paginated rollout and none of a legacy one (`RolloutOrdinalState`, ordinal.rs);
  // a line off its header's rule is refused rather than given a place that could sort it away from the file order.
  {
    name: "a line without an ordinal under a paginated header",
    lines: [META_LINE, USER_LINE.replace('"ordinal":1,', "")],
    why: "no ordinal under a paginated header",
  },
  {
    name: "a line carrying an ordinal under a legacy header",
    lines: [LEGACY_META_LINE, USER_LINE],
    why: "ordinal 1 under a legacy header",
  },
  // The events the replay reads are held to their Rust structs' fields, so a line Codex's loader could not decode
  // is refused here rather than read as a count of zero or a turn of none (`ThreadRolledBackEvent.num_turns` a u32).
  {
    name: "a rollback event whose count is no u32",
    lines: [
      META_LINE,
      '{"timestamp":"t","ordinal":1,"type":"event_msg","payload":{"type":"thread_rolled_back","num_turns":"one"}}',
    ],
    why: "payload.num_turns must be integer",
  },
  {
    name: "a user message event without its message",
    lines: [
      META_LINE,
      '{"timestamp":"t","ordinal":1,"type":"event_msg","payload":{"type":"user_message"}}',
    ],
    why: 'payload lacks "message"',
  },
  {
    name: "a turn start event without its turn id",
    lines: [
      META_LINE,
      '{"timestamp":"t","ordinal":1,"type":"event_msg","payload":{"type":"task_started"}}',
    ],
    why: 'payload lacks "turn_id"',
  },
  {
    name: "a compaction whose kept history holds an item of an unknown kind",
    lines: [
      META_LINE,
      '{"timestamp":"t","ordinal":1,"type":"compacted","payload":{"message":"m","window_id":"w","window_number":1,"replacement_history":[{"type":"compaction_trigger"}]}}',
    ],
    why: /(?<![\w.])payload\.replacement_history\.0(?![\w[.]).*no shape for: "compaction_trigger"/,
  },
  {
    name: "an item type this plug-in has no shape for",
    lines: [
      META_LINE,
      USER_LINE.replace('"type":"message","role":"user"', '"type":"compaction_trigger"'),
    ],
    why: /(?<![\w.])payload(?![\w[.]).*no shape for: "compaction_trigger"/,
  },
  {
    name: "a message whose content is not a list",
    lines: [META_LINE, USER_LINE.replace('[{"type":"input_text","text":"Hi."}]', "null")],
    why: "payload.content must be array",
  },
  {
    name: "a text part without its text",
    lines: [META_LINE, USER_LINE.replace('"text":"Hi."', '"text":7')],
    why: "payload.content.0.text must be string",
  },
  {
    name: "a message whose role is none of the three",
    lines: [META_LINE, USER_LINE.replace('"role":"user"', '"role":"system"')],
    why: "payload.role must be equal to one of the allowed values",
  },
  {
    name: "a function call whose arguments are not text",
    lines: [
      META_LINE,
      '{"timestamp":"t","ordinal":1,"type":"response_item","payload":{"type":"function_call","call_id":"c","name":"n","arguments":{}},"metadata":{"history_sequence":1,"sampled_through_sequence":0,"client_authored":false}}',
    ],
    why: "payload.arguments must be string",
  },
  {
    name: "a reasoning item whose summary is not a list",
    lines: [
      META_LINE,
      '{"timestamp":"t","ordinal":1,"type":"response_item","payload":{"type":"reasoning","summary":"x"},"metadata":{"history_sequence":1,"sampled_through_sequence":0,"client_authored":false}}',
    ],
    why: "payload.summary must be array",
  },
  {
    name: "a usage record whose usage is not an object",
    lines: [
      META_LINE,
      `{"timestamp":"t","ordinal":1,"type":"token_usage_record","payload":{"thread_id":"00000000-0000-4000-8000-0000000000a1","turn_id":"00000000-0000-4000-8000-0000000000b1",` +
        `"session_id":"00000000-0000-4000-8000-0000000000a2","root_turn_id":"00000000-0000-4000-8000-0000000000b1","response_id":"r","model":"m","usage":null,` +
        `"turn_token_usage":{},"thread_token_usage":{}}}`,
    ],
    why: "payload.usage must be object",
  },
  {
    name: "a usage record without the thread's running total",
    lines: [
      META_LINE,
      `{"timestamp":"t","ordinal":1,"type":"token_usage_record","payload":{"thread_id":"00000000-0000-4000-8000-0000000000a1","turn_id":"00000000-0000-4000-8000-0000000000b1",` +
        `"session_id":"00000000-0000-4000-8000-0000000000a2","root_turn_id":"00000000-0000-4000-8000-0000000000b1","response_id":"r","model":"m","usage":{"input_tokens":1,` +
        `"cached_input_tokens":0,"cache_write_input_tokens":0,"output_tokens":1,"reasoning_output_tokens":0,"total_tokens":2},"turn_token_usage":{"input_tokens":1,` +
        `"cached_input_tokens":0,"cache_write_input_tokens":0,"output_tokens":1,"reasoning_output_tokens":0,"total_tokens":2}}}`,
    ],
    why: 'payload lacks "thread_token_usage"',
  },
  {
    name: "a session source carrying a key too many, named as the record it is and not as a word off the enum",
    lines: [
      META_LINE.replace(
        '"model_provider":"verbatim"',
        '"model_provider":"verbatim","source":{"custom":"example","extra":1}',
      ),
      USER_LINE,
    ],
    why: "payload.source must NOT have additional properties",
  },
  {
    name: "a compaction's latest usage record carrying a key too many, named as the record it is and not as a null",
    lines: [
      META_LINE,
      '{"timestamp":"t","ordinal":1,"type":"compacted","payload":{"message":"s","replacement_history":[],"compaction_response_id":"resp_c",' +
        '"window_id":"00000000-0000-4000-8000-0000000000c1","previous_window_id":"00000000-0000-4000-8000-0000000000c0","first_window_id":"00000000-0000-4000-8000-0000000000c0",' +
        '"window_number":1,"latest_token_usage_record":{"thread_id":"00000000-0000-4000-8000-0000000000a1","turn_id":"00000000-0000-4000-8000-0000000000b1",' +
        '"session_id":"00000000-0000-4000-8000-0000000000a2","root_turn_id":"00000000-0000-4000-8000-0000000000b1","response_id":"r","usage":{"input_tokens":1,"cached_input_tokens":0,' +
        '"cache_write_input_tokens":0,"output_tokens":1,"reasoning_output_tokens":0,"total_tokens":2},"turn_token_usage":{"input_tokens":1,"cached_input_tokens":0,' +
        '"cache_write_input_tokens":0,"output_tokens":1,"reasoning_output_tokens":0,"total_tokens":2},"thread_token_usage":{"input_tokens":1,"cached_input_tokens":0,' +
        '"cache_write_input_tokens":0,"output_tokens":1,"reasoning_output_tokens":0,"total_tokens":2},"extra":1}}}',
    ],
    why: "payload.latest_token_usage_record must NOT have additional properties",
  },
  {
    name: "a usage record without its thread id, which the pinned TokenUsageRecord requires",
    lines: [
      META_LINE,
      '{"timestamp":"t","ordinal":1,"type":"token_usage_record","payload":{"turn_id":"00000000-0000-4000-8000-0000000000b1","session_id":"00000000-0000-4000-8000-0000000000a2",' +
        '"root_turn_id":"00000000-0000-4000-8000-0000000000b1","response_id":"r","model":"m","usage":{"input_tokens":1,"cached_input_tokens":0,"cache_write_input_tokens":0,' +
        '"output_tokens":1,"reasoning_output_tokens":0,"total_tokens":2},"turn_token_usage":{"input_tokens":1,"cached_input_tokens":0,"cache_write_input_tokens":0,"output_tokens":1,' +
        '"reasoning_output_tokens":0,"total_tokens":2},"thread_token_usage":{"input_tokens":1,"cached_input_tokens":0,"cache_write_input_tokens":0,"output_tokens":1,' +
        '"reasoning_output_tokens":0,"total_tokens":2}}}',
    ],
    why: 'payload lacks "thread_id"',
  },
  {
    name: "another version's line out of shape, that version and the verified one named",
    lines: [
      META_LINE.replace('"cli_version":"0.180.0"', '"cli_version":"0.178.0"'),
      USER_LINE.replace('"type":"message","role":"user"', '"type":"compaction_trigger"'),
    ],
    why: withVersions(/(?<![\w.])payload(?![\w[.]).*no shape for: "compaction_trigger"/, "0.178.0"),
  },
  {
    name: "a turn context without a model",
    lines: [
      META_LINE,
      '{"timestamp":"t","ordinal":1,"type":"turn_context","payload":{"turn_id":"t","cwd":"/home/example/project"}}',
    ],
    why: 'payload lacks "model"',
  },
  {
    name: "a turn context whose model is not a text",
    lines: [
      META_LINE,
      '{"timestamp":"t","ordinal":1,"type":"turn_context","payload":{"turn_id":"t","cwd":"/home/example/project","model":5}}',
    ],
    why: "payload.model must be string",
  },
  {
    name: "an approval policy string the pinned enum does not write",
    lines: [
      META_LINE,
      '{"timestamp":"t","ordinal":1,"type":"turn_context","payload":{"turn_id":"t","cwd":"/home/example/project","model":"m","approval_policy":"always"}}',
    ],
    why: "payload.approval_policy must be equal to one of the allowed values",
  },
  {
    name: "a granular approval policy beside a second variant, which Codex's externally tagged enum refuses",
    lines: [
      META_LINE,
      '{"timestamp":"t","ordinal":1,"type":"turn_context","payload":{"turn_id":"t","cwd":"/home/example/project","model":"m","approval_policy":{"granular":{"sandbox_approval":true,"rules":true,"mcp_elicitations":true},"never":true}}}',
    ],
    why: "payload.approval_policy must NOT have additional properties",
  },
  {
    name: "a granular approval policy lacking a flag Codex's struct has no default for",
    lines: [
      META_LINE,
      '{"timestamp":"t","ordinal":1,"type":"turn_context","payload":{"turn_id":"t","cwd":"/home/example/project","model":"m","approval_policy":{"granular":{"sandbox_approval":true,"mcp_elicitations":true}}}}',
    ],
    why: 'payload.approval_policy.granular lacks "rules"',
  },
  {
    name: "an output whose call no response made",
    lines: [
      META_LINE,
      '{"timestamp":"t","ordinal":1,"type":"response_item","payload":{"type":"function_call_output","call_id":"call_9","output":"x"},"metadata":{"history_sequence":1,"sampled_through_sequence":0,"client_authored":false}}',
    ],
    why: 'an output for call "call_9"',
  },
  {
    name: "a line that is not JSON",
    lines: [META_LINE, "{not json"],
    why: "not JSON",
  },
];

function ext<T>(holder: { readonly extensions?: Record<string, unknown> } | undefined): T {
  return holder?.extensions?.[VERBATIM_EXTENSION_NAMESPACE] as T;
}

function texts(step: Step | undefined): string[] {
  return (step?.content ?? []).flatMap((part) => (part.type === "text" ? [part.text] : []));
}

function kinds(step: Step | undefined): (string | undefined)[] {
  return (step?.content ?? []).map((part) => ext<PartExtension>(part)?.injected?.kind);
}

async function readFixture(name: string) {
  const document = await read(join(FIXTURES, name));
  const [trajectory] = document.trajectory.trajectories;
  if (trajectory === undefined) throw new Error("no trajectory");

  const record = document.trajectory.extensions[0];

  return {
    document,
    trajectory,
    steps: trajectory.steps,
    data: record?.extension.data as unknown as TrajectoryExtension,
  };
}

test.each(REFUSALS)("refuses $name and names the verified version", async ({ lines, why }) => {
  const message = await refusalOf(lines);

  expect(message).toMatch(why);
  expect(message).toMatch(new RegExp(`verified at ${versionEnded(CODEX_VERSION)}`));
});

// The pinned serializer writes a response_item line without `metadata` when the harness has none (rollout_payload.rs
// at rust-v0.180.0: `metadata: Option<Cow<CodexHarnessMetadata>>` under `skip_serializing_if = "Option::is_none"`),
// so the reader reads such a line, its kept envelope carrying no metadata, and the writer writes it back without
// one; a reasoning item's content holds `text` elements beside `reasoning_text` ones, and the type says so.
test("an item line without metadata reads, keeps none, and is written back without one", async () => {
  const lines = [META_LINE, USER_LINE.replace(/,"metadata":\{[^}]*\}/, "")].map(
    (line) => JSON.parse(line) as Line,
  );
  await withHome(async (home) => {
    const document = await read(writeRollout(home, lines));
    const [step] = document.trajectory.trajectories[0]?.steps ?? [];
    const kept = (step?.extensions?.[VERBATIM_EXTENSION_NAMESPACE] as StepExtension | undefined)
      ?.items[0];

    expect(step?.source).toBe("user");
    expect(kept).toBeDefined();
    expect(kept?.line).not.toHaveProperty("metadata");

    // The two-line rollout names no model (its provider alone); the fresh turn the user step opens needs one.
    const named = planted(
      document,
      ["trajectories", 0, "trajectory", "agent", "model", "name"],
      "example-model",
    );
    const written = await writeInto(join(home, "out"), named);
    const item = written.lines.find((line) => line.type === "response_item");

    expect(item).toBeDefined();
    expect(item).not.toHaveProperty("metadata");
  });
});

// The pinned wire carries metadata on a response_item line alone (rollout_payload.rs, RolloutItemWire); a file
// with one on another line is no file this version writes.
test("metadata on a line other than a response item is no line this version writes", async () => {
  const lines = readFileSync(join(FIXTURES, "text-turn.jsonl"), "utf8")
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, unknown>);
  const planted = lines.map((line) =>
    line.type === "turn_context" ? { ...line, metadata: { planted: 1 } } : line,
  );
  using home = mkdtempDisposableSync(join(tmpdir(), "verbatim-codex-read-"));

  const path = join(home.path, "planted.jsonl");
  writeFileSync(path, `${planted.map((line) => JSON.stringify(line)).join("\n")}\n`);

  await expect(read(path)).rejects.toThrow(/metadata/);
});

// A version stamp is not a shape: a rollout another codex-cli wrote reads, its lines held to the one line shapes,
// and the version it was written by rides on the trajectory, where `from` names it against the verified one.
test("a rollout written by another version reads, carries that version, and is named once", async () => {
  const [head, ...rest] = readFileSync(join(FIXTURES, "text-turn.jsonl"), "utf8")
    .trim()
    .split("\n");
  const document = await readLines([
    (head ?? "").replace('"cli_version":"0.180.0"', '"cli_version":"0.178.0"'),
    ...rest,
  ]);
  const header = document.trajectory.trajectories[0]?.trajectory;
  const data = document.trajectory.extensions[0]?.extension.data as unknown as TrajectoryExtension;

  expect(header?.agent.version).toBe("0.178.0");
  expect(data.harness).toEqual({ name: "codex", version: "0.178.0" });
  expect(document.writtenBy).toEqual(["0.178.0"]);
  expect(versionNotice(harness, document.writtenBy)).toMatch(
    withVersions(/^codex session/, "0.178.0"),
  );
  expect(
    walk(document, {
      home: "/home/example/.codex",
      userHome: "/home/example",
      workspace: WORKSPACE,
      tree: WORKSPACE,
    }),
  ).toEqual([]);
});

// Codex numbers lines under a paginated history_mode alone and its decoder takes a line without an ordinal
// (`decode_rollout_line`, `Option<u64>`), so a legacy-mode rollout resumes with none; the reader places each such
// line after the one before it, which is where the writer puts it back.
test("a legacy-mode rollout with no ordinal on any line reads, each kept line placed after the one before it", async () => {
  const document = await readFixtureDocument("legacy.jsonl");
  const data = document.trajectory.extensions[0]?.extension.data as unknown as TrajectoryExtension;
  const steps = document.trajectory.trajectories[0]?.steps ?? [];
  const agent = steps.find((step) => step.source === "agent");
  const own = extensionOf<StepExtension>(agent as Step);

  expect(data.rollout.meta.payload.history_mode).toBe("legacy");
  expect(data.rollout.meta.ordinal).toBe(0);
  expect(data.rollout.lines.map((line) => [line.type, line.ordinal])).toEqual([
    ["event_msg", 1],
    ["turn_context", 2],
    ["event_msg", 6],
    ["event_msg", 7],
  ]);
  expect(steps.map((step) => step.source)).toEqual(["user", "agent"]);
  expect(own?.items.map((kept) => kept.line.ordinal)).toEqual([4]);
  expect(own?.usage?.line.ordinal).toBe(5);
  expect(
    walk(document, {
      home: "/home/example/.codex",
      userHome: "/home/example",
      workspace: WORKSPACE,
      tree: WORKSPACE,
    }),
  ).toEqual([]);
});

test("a header out of shape names its own version, and a second header its own", async () => {
  const noCwd = META_LINE.replace('"cwd":"/home/example/project",', "").replace(
    '"cli_version":"0.180.0"',
    '"cli_version":"0.178.0"',
  );
  const second = META_LINE.replace('"cli_version":"0.180.0"', '"cli_version":"0.177.0"').replace(
    '"ordinal":0',
    '"ordinal":1',
  );

  expect(await refusalOf([noCwd])).toMatch(withVersions(/payload lacks "cwd"/, "0.178.0"));
  expect(await refusalOf([META_LINE, second])).toMatch(
    withVersions(/second session_meta/, "0.177.0"),
  );
  expect(
    await refusalOf([META_LINE, second.replace('"cwd":"/home/example/project",', "")]),
  ).toMatch(withVersions(/payload lacks "cwd"/, "0.177.0"));
  expect(
    await refusalOf([
      META_LINE.replace('"type":"session_meta"', '"type":42').replace(
        '"cli_version":"0.180.0"',
        '"cli_version":"0.178.0"',
      ),
    ]),
  ).toMatch(withVersions(/not session_meta/, "0.178.0"));
  expect(await refusalOf([META_LINE, second.replace(',"cli_version":"0.177.0"', "")])).toMatch(
    withVersions(/payload lacks "cli_version"/),
  );
});

// Codex 0.180.0's `thread/revert` writes a new rollout, `rollout-<stamp>-<thread id>_<rollout id>.jsonl`, whose
// header's `history_base` names the retained prefix of the earlier rollout (rollout_lineage.rs at the tag): the
// thread's history is that prefix and the new file's own lines, the reverted tail unread. A reader that took the
// child alone would lose the first turn; one that took the base alone would keep the reverted one.
// The base a day before the child, as Codex lays a thread whose revert came the next day: a lookup reading the
// child's directory alone would miss it.
const PAIR_HOME_DAYS = {
  base: join("sessions", "2026", "03", "03"),
  child: join("sessions", "2026", "03", "04"),
} as const;

/**
 * The pair laid under a home as Codex lays it, each line of a file edited by `edit` when given, the child's
 * `end_byte_offset` following the base as laid (an edit of the base's header moves its bytes), so a case tests the
 * fault it names; the two paths.
 */
function layPair(
  home: string,
  edit: Partial<Record<"base" | "child", (line: Record<string, unknown>) => unknown>> = {},
  names: { readonly base?: string; readonly child?: string } = {},
): { readonly base: string; readonly child: string } {
  for (const day of Object.values(PAIR_HOME_DAYS)) mkdirSync(join(home, day), { recursive: true });
  const written = jsonl.parse<Record<string, unknown>>(
    readFileSync(join(REVERTED.dir, REVERTED.base), "utf8"),
  );
  const base = written.map(
    (line) => (edit.base === undefined ? line : edit.base(line)) as Record<string, unknown>,
  );
  // The retained prefix is the header and the lines the fixture numbers before the cut, whatever the header's own
  // ordinal and whatever the edit made of the lines (one strips the ordinals; the prefix is the same lines).
  const retained = base.filter((_, k) => k === 0 || (written[k]?.ordinal as number) < REVERTED.cut);
  const offset = Buffer.byteLength(`${jsonl.stringify(retained)}\n`);
  const child = updateIn(
    jsonl.parse<Record<string, unknown>>(readFileSync(join(REVERTED.dir, REVERTED.child), "utf8")),
    [0],
    (line) => editHistoryBase(line, { end_byte_offset: offset }),
  ).map((line) => (edit.child === undefined ? line : edit.child(line)) as Record<string, unknown>);
  const laid = {
    base: join(home, PAIR_HOME_DAYS.base, names.base ?? REVERTED.base),
    child: join(home, PAIR_HOME_DAYS.child, names.child ?? REVERTED.child),
  };
  writeFileSync(laid.base, `${jsonl.stringify(base)}\n`);
  writeFileSync(laid.child, `${jsonl.stringify(child)}\n`);

  return laid;
}

test("a reverted rollout reads as its base's retained prefix and its own lines, one trajectory, the reverted turn absent; the base alone reads with it", async () => {
  const child = await read(join(REVERTED.dir, REVERTED.child));
  const [trajectory] = child.trajectory.trajectories;
  const steps = trajectory?.steps ?? [];
  const data = child.trajectory.extensions[0]?.extension.data as unknown as TrajectoryExtension;

  expect(steps.map((step) => step.source)).toEqual([
    "system",
    "system",
    "user",
    "agent",
    "user",
    "agent",
  ]);
  expect(steps.flatMap(texts)).toEqual(
    expect.arrayContaining([
      "First question.",
      "First answer.",
      "Third question.",
      "Third answer.",
    ]),
  );
  expect(steps.flatMap(texts)).not.toContain("Second question.");
  expect(
    steps.flatMap((step) => ext<StepExtension>(step)?.items.map((kept) => kept.line.ordinal)),
  ).toEqual([1, 4, 6, 7, 11, 12]);
  expect(data.rollout.lines.map((line) => line.ordinal)).toEqual([2, 3, 5, 10]);
  expect(data.rollout.file).toBe(REVERTED.child);
  expect(data.rollout.meta.ordinal).toBe(REVERTED.cut);
  expect(data.rollout.meta.payload.history_base).toEqual({
    thread_id: REVERTED.thread,
    end_ordinal_exclusive: REVERTED.cut,
    end_byte_offset: REVERTED.offset,
  });
  expect(data.rollout.ancestors?.map((ancestor) => [ancestor.file, ancestor.meta.ordinal])).toEqual(
    [[REVERTED.base, 0]],
  );
  // The thread starts where its base did; the model is the last turn context's, the third turn's, not the
  // reverted second turn's.
  expect(trajectory?.trajectory.start_time).toBe("2026-03-04T12:00:00.000Z");
  expect(trajectory?.trajectory.agent.model).toEqual({
    name: "example-model",
    provider: "verbatim",
  });
  expect(trajectory?.session_id).toBe(REVERTED.thread);
  expect(child.writtenBy).toEqual(["0.180.0"]);

  const base = await read(join(REVERTED.dir, REVERTED.base));
  const baseSteps = base.trajectory.trajectories[0]?.steps ?? [];
  const baseData = base.trajectory.extensions[0]?.extension.data as unknown as TrajectoryExtension;

  expect(baseSteps.flatMap(texts)).toContain("Second question.");
  expect(baseSteps.flatMap(texts)).not.toContain("Third question.");
  expect(base.trajectory.trajectories[0]?.trajectory.agent.model?.name).toBe("example-model-2");
  expect(baseData.rollout.ancestors).toBeUndefined();
});

// Codex reads the base up to the offset and never past it (model_context.rs), so a tail no reader could parse,
// or a base shorter than the offset says, must not change what the child reads.
test("the base is read up to end_byte_offset alone: a tail that is no JSON leaves the child readable, a compressed base is refused by name", async () => {
  using home = mkdtempDisposableSync(join(tmpdir(), "verbatim-codex-lineage-"));
  const laid = layPair(home.path);
  const prefix = readFileSync(laid.base).subarray(0, REVERTED.offset);
  writeFileSync(laid.base, Buffer.concat([prefix, Buffer.from('{not json\n{"half":')]));
  const document = await read(laid.child);

  expect(document.trajectory.trajectories[0]?.steps.flatMap(texts)).toContain("Third question.");

  renameSync(laid.base, `${laid.base}.zst`);
  await expect(read(laid.child)).rejects.toThrow(".jsonl.zst");
});

// Codex reads a named thread from archived storage when the active sessions hold none of it
// (`thread_rollout_resolver.rs`): a home read of the active tree alone would give nothing for an archived thread,
// over which the launcher would seed a new one.
test("a reverted rollout held under archived_sessions alone reads by the thread id", async () => {
  using home = mkdtempDisposableSync(join(tmpdir(), "verbatim-codex-lineage-"));
  layPair(home.path);
  renameSync(join(home.path, "sessions"), join(home.path, "archived_sessions"));

  const byId = await documentRead(harness.session, home.path, REVERTED.thread);

  const read = byId.trajectory.trajectories[0]?.steps.flatMap(texts);
  expect(read).toContain("Third question.");
  expect(read).not.toContain("Second question.");
});

// Codex backfills each file of a lineage on its own, the newest last (`extract.rs` in the state crate), so the
// provider is the newest file's: a pair whose base held the only owned settings event resumed under the child
// header's provider (measured on 0.179.0, GAPS `model-provider`); a reader taking the base's gave the wrong one.
test("a reverted rollout's provider is the newest file's, the base's header not read for it", async () => {
  using home = mkdtempDisposableSync(join(tmpdir(), "verbatim-codex-lineage-"));
  const laid = layPair(home.path, {
    base: (line) =>
      line.type === "session_meta"
        ? { ...line, payload: { ...(line.payload as object), model_provider: "base-provider" } }
        : line,
  });

  const document = await read(laid.child);

  expect(document.trajectory.trajectories[0]?.trajectory.agent.model?.provider).toBe("verbatim");
});

test("a reverted rollout under a home reads through the home's sessions tree, the thread read by its id to the newest rollout", async () => {
  using home = mkdtempDisposableSync(join(tmpdir(), "verbatim-codex-lineage-"));
  const laid = layPair(home.path);
  const byPath = await read(laid.child);
  const byId = await documentRead(harness.session, home.path, REVERTED.thread);

  expect(byId.trajectory.trajectories[0]?.steps.flatMap(texts)).toEqual(
    byPath.trajectory.trajectories[0]?.steps.flatMap(texts),
  );
  expect(byId.trajectory.trajectories[0]?.steps.flatMap(texts)).toContain("Third question.");
});

// Each refusal names the file and what the base does not give: the retained prefix is the base's bytes before the
// offset, which must end a line whose ordinal is the last before the cut, in a paginated rollout of this thread.
const LINEAGE_REFUSALS: readonly {
  readonly name: string;
  readonly base?: (line: Record<string, unknown>) => unknown;
  readonly child?: (line: Record<string, unknown>) => unknown;
  readonly names?: { readonly base?: string; readonly child?: string };
  readonly why: string | RegExp;
}[] = [
  {
    name: "a base no file under the home carries the rollout id of",
    names: { base: REVERTED.base.replace("000011.jsonl", "000099.jsonl") },
    why: `no rollout ${REVERTED.thread}`,
  },
  {
    name: "an offset that ends inside a line",
    child: (line) =>
      line.type === "session_meta"
        ? editHistoryBase(line, { end_byte_offset: REVERTED.offset - 1 })
        : line,
    why: `end_byte_offset ${REVERTED.offset - 1}`,
  },
  {
    // The header continues at the cut (ordinal 8), so the base's retained lines are examined: nine lines end at
    // ordinal 8 where a cut at 8 names 7 as the last retained.
    name: "a cut whose ordinal and offset name different prefixes",
    child: (line) =>
      line.type === "session_meta"
        ? { ...editHistoryBase(line, { end_ordinal_exclusive: 8 }), ordinal: 8 }
        : line,
    why: /end_ordinal_exclusive 8\b.*\b7\b/,
  },
  {
    name: "a cut past the base's retained lines",
    child: (line) =>
      line.type === "session_meta"
        ? { ...editHistoryBase(line, { end_ordinal_exclusive: 10 }), ordinal: 10 }
        : { ...line, ordinal: (line.ordinal as number) + 1 },
    why: /end_ordinal_exclusive 10\b.*\b9\b/,
  },
  {
    // The base's own header numbered at the cut, its lines before it: the header is not retained either.
    name: "a base whose header is at the cut",
    base: (line) => (line.type === "session_meta" ? { ...line, ordinal: 9 } : line),
    why: /header ordinal 9\b.*end_ordinal_exclusive 9\b/,
  },
  {
    name: "a base that ends before the offset",
    child: (line) =>
      line.type === "session_meta" ? editHistoryBase(line, { end_byte_offset: 10_000_000 }) : line,
    why: /end_byte_offset 10000000\b/,
  },
  {
    name: "a child whose own lines do not continue past the cut",
    child: (line) => (line.type === "turn_context" ? { ...line, ordinal: 4 } : line),
    why: "ordinal 4",
  },
  {
    // A legacy base numbers no line (the reader refuses a numbered one under that header first), so its lines are
    // laid as Codex lays them, and the lineage check is the one that refuses it.
    name: "a base that is not paginated",
    base: (numbered) => {
      const line = omit(numbered, ["ordinal"]);

      return line.type === "session_meta"
        ? { ...line, payload: { ...(line.payload as object), history_mode: "legacy" } }
        : line;
    },
    why: "history_mode",
  },
  {
    name: "a base of another thread, a fork's",
    base: (line) =>
      line.type === "session_meta"
        ? {
            ...line,
            payload: {
              ...(line.payload as object),
              id: "00000000-0000-4000-8000-000000000098",
              session_id: "00000000-0000-4000-8000-000000000098",
            },
          }
        : line,
    why: "another thread",
  },
  {
    name: "a base naming the child as its own base, a cycle",
    base: (line) =>
      line.type === "session_meta"
        ? editHistoryBase(line, {
            thread_id: REVERTED.rollout,
            end_ordinal_exclusive: 1,
            end_byte_offset: 10,
          })
        : line,
    why: "cycle",
  },
];

function editHistoryBase(
  line: Record<string, unknown>,
  fields: Record<string, unknown>,
): Record<string, unknown> {
  const payload = line.payload as Record<string, unknown>;
  const base = (payload.history_base as Record<string, unknown> | undefined) ?? {};

  return { ...line, payload: { ...payload, history_base: { ...base, ...fields } } };
}

test.each(LINEAGE_REFUSALS)(
  "a lineage the base does not give is refused by name: $name",
  async ({ base, child, names, why }) => {
    using home = mkdtempDisposableSync(join(tmpdir(), "verbatim-codex-lineage-"));
    const laid = layPair(home.path, { base, child }, names);

    await expect(read(laid.child)).rejects.toThrow(why);
  },
);

// A rollout of one turn whose response is one assistant message carrying `item` beside its content, hand-written in
// the hub's shape (a Responses status on the last item, and `incomplete_details` beside an incomplete one), then
// the event lines given; the first turn_context and the user line as every fixture has them.
function endedRollout(
  item: Record<string, unknown>,
  events: readonly Record<string, unknown>[],
): string[] {
  const envelope = { history_sequence: 0, sampled_through_sequence: 0, client_authored: false };
  const rows = [
    JSON.parse(META_LINE),
    {
      timestamp: "2026-03-04T09:00:00.050Z",
      ordinal: 1,
      type: "event_msg",
      payload: { type: "task_started", turn_id: "t1", root_turn_id: "t1" },
    },
    {
      timestamp: "2026-03-04T09:00:00.100Z",
      ordinal: 2,
      type: "turn_context",
      payload: {
        turn_id: "t1",
        root_turn_id: "t1",
        cwd: "/home/example/project",
        model: "example-model",
      },
    },
    {
      timestamp: "2026-03-04T09:00:00.200Z",
      ordinal: 3,
      type: "response_item",
      payload: {
        type: "message",
        id: "msg_u",
        role: "user",
        content: [{ type: "input_text", text: "Hi." }],
      },
      metadata: { ...envelope, history_sequence: 1 },
    },
    {
      timestamp: "2026-03-04T09:00:01.000Z",
      ordinal: 4,
      type: "response_item",
      payload: {
        type: "message",
        id: "msg_a",
        role: "assistant",
        content: [{ type: "output_text", text: "Hello." }],
        ...item,
      },
      metadata: { ...envelope, history_sequence: 2, sampled_through_sequence: 1 },
    },
    ...events.map((payload, index) => ({
      timestamp: `2026-03-04T09:00:02.${String(index).padStart(3, "0")}Z`,
      ordinal: 5 + index,
      type: "event_msg",
      payload,
    })),
  ];

  return rows.map((row) => JSON.stringify(row));
}

// The hub's nine hand-written rollout endings: the last message item's status, completed, incomplete, incomplete
// with its reason, failed, cancelled, in_progress, paused, queued, and none (the Responses API itself gives an item
// in_progress, completed or incomplete alone). Each reads to its own stop reason, ATIF's word where one fits (GAPS
// `end-state`), and the status a caller sees is the file's derivation from it.
const ENDINGS: readonly (readonly [Record<string, unknown>, string | undefined, string])[] = [
  [{ status: "completed" }, "completed", "completed"],
  [{ status: "incomplete" }, "incomplete", "running"],
  [
    { status: "incomplete", incomplete_details: { reason: "max_output_tokens" } },
    "max_tokens",
    "failed",
  ],
  [{ status: "failed" }, "errored", "failed"],
  [{ status: "cancelled" }, "cancelled", "cancelled"],
  [{ status: "in_progress" }, "in_progress", "running"],
  [{ status: "paused" }, "paused", "running"],
  [{ status: "queued" }, "queued", "running"],
  [{}, undefined, "running"],
];

test("a rollout whose last message ends completed, incomplete, incomplete with max_output_tokens, failed, cancelled, in_progress, paused, queued, or with no status reads to its own stop reason, and the status derives from each", async () => {
  const read = await Promise.all(
    ENDINGS.map(async ([item]) => {
      const document = await readLines(endedRollout(item, []));
      const hydrated = hydrate(document.trajectory).trajectories[0];

      return [hydrated?.steps.at(-1)?.stop_reason, hydrated?.trajectory.status] as const;
    }),
  );

  expect(read).toEqual(ENDINGS.map(([, stop, status]) => [stop, status]));
  expect(new Set(read.map(([stop]) => stop)).size).toBe(ENDINGS.length);
});

test("a response whose last item is a call reads as tools, one whose last item is a message as completed, and the item's own status stays under the step's record", async () => {
  const { steps } = await readFixture("tool-calls.jsonl");
  const agent = steps.filter((step) => step.source === "agent");

  expect(agent.map((step) => step.stop_reason)).toEqual(["tools", "tools", "tools", "completed"]);
  expect(ext<StepExtension>(agent[0]).items.at(-1)?.item).toMatchObject({
    type: "function_call",
    status: "completed",
  });
});

test("the last turn's end event is the trajectory's status and error: task_complete completed, with an error failed or context_limit, turn_aborted cancelled, a turn still open none", async () => {
  const endOf = async (events: readonly Record<string, unknown>[]) => {
    const { trajectory } = (await readLines(endedRollout({ status: "completed" }, events)))
      .trajectory.trajectories[0] as TrajectoryWithSteps;

    return [trajectory.status, trajectory.error] as const;
  };
  const complete = { type: "task_complete", turn_id: "t1", last_agent_message: "Hello." };
  const started = { type: "task_started", turn_id: "t2", root_turn_id: "t2" };

  expect(await endOf([complete])).toEqual(["completed", undefined]);
  expect(
    await endOf([
      {
        ...complete,
        error: { message: "context exceeded", codex_error_info: "context_window_exceeded" },
      },
    ]),
  ).toEqual(["context_limit", { code: "context_window_exceeded", message: "context exceeded" }]);
  expect(
    await endOf([
      {
        ...complete,
        error: {
          message: "connection failed",
          codex_error_info: { http_connection_failed: { http_status_code: 502 } },
        },
      },
    ]),
  ).toEqual(["failed", { code: "http_connection_failed", message: "connection failed" }]);
  expect(await endOf([{ ...complete, error: { message: "it broke" } }])).toEqual([
    "failed",
    { message: "it broke" },
  ]);
  expect(await endOf([{ type: "turn_aborted", turn_id: "t1", reason: "interrupted" }])).toEqual([
    "cancelled",
    undefined,
  ]);
  expect(
    await endOf([
      {
        type: "turn_aborted",
        turn_id: "t1",
        reason: "replaced",
        error: { message: "steered", codex_error_info: "other" },
      },
    ]),
  ).toEqual(["cancelled", { code: "other", message: "steered" }]);
  expect(await endOf([complete, started])).toEqual([undefined, undefined]);
  expect(await endOf([])).toEqual([undefined, undefined]);
  // A fixture with no task_started line at all keeps the file's derivation.
  expect((await readFixture("compaction.jsonl")).trajectory.trajectory.status).toBeUndefined();
  expect((await readFixture("text-turn.jsonl")).trajectory.trajectory.status).toBe("completed");
});

// The Responses API and Codex both allow a function call without a status (models.rs at rust-v0.180.0 makes it
// optional); a response that ends in such a call still stopped to call tools.
test("a final function call with no status reads as tools, and an incomplete item's unmapped reason reads as incomplete", async () => {
  const lines = readFileSync(join(FIXTURES, "tool-calls.jsonl"), "utf8").trim().split("\n");
  const stripped = lines.map((line) => {
    const row = JSON.parse(line) as {
      payload?: { type?: string; call_id?: string; status?: string };
    };
    if (row.payload?.type !== "function_call" || row.payload.call_id !== "call_1") return line;

    const payload = omit(row.payload, ["status"]);

    return JSON.stringify({ ...row, payload });
  });
  const document = await readLines(stripped);
  const steps = document.trajectory.trajectories[0]?.steps ?? [];
  expect(steps.filter((step) => step.source === "agent").map((step) => step.stop_reason)).toEqual([
    "tools",
    "tools",
    "tools",
    "completed",
  ]);

  const unmapped = await readLines(
    endedRollout({ status: "incomplete", incomplete_details: { reason: "max_messages" } }, []),
  );
  expect(unmapped.trajectory.trajectories[0]?.steps.at(-1)?.stop_reason).toBe("incomplete");
});
