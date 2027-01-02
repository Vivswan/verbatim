// Where each kind of row lands in ATIF: a mapping that slipped (a tool result on the wrong action, a thinking block
// read as text, an image without its bytes, a sidechain detached from the call that spawned it) would still produce
// a valid document.
import { expect, setDefaultTimeout, test } from "bun:test";
import { copyFileSync, cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import type { ContentPart, Step } from "../../../../src/atif/document/records.ts";
import {
  VERBATIM_EXTENSION_NAMESPACE,
  verbatimExtension,
} from "../../../../src/atif/document/records.ts";
import { readBack } from "../../../../src/atif/v2/write.ts";
import { harness } from "../../../../src/harnesses/claude-code/harness/harness.ts";
import type { StoreRow } from "../../../../src/harnesses/claude-code/harness/records.ts";
import { composeMessages } from "../../../../src/harnesses/claude-code/request/wire.ts";
import { lay, locate } from "../../../../src/harnesses/claude-code/session/locate.ts";
import { readSession } from "../../../../src/harnesses/claude-code/session/read.ts";
import {
  blockOfPart,
  injectedKindOf,
  partsOfContent,
} from "../../../../src/harnesses/claude-code/store/parts.ts";
import {
  recordOf,
  recordOfAction,
  recordOfTrajectory,
} from "../../../../src/harnesses/claude-code/store/retained.ts";
import { unsupportedFields } from "../../../../src/harnesses/claude-code/walk/walk.ts";
import { documentRead } from "../../../helpers/atif/stream.ts";
import { atifText } from "../../../helpers/atif/text.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { metaPathOf } from "../../../helpers/sessions/claude_code.ts";
import { withoutNamespace } from "../../census/record-contract.ts";
import {
  AGENT_ID,
  admittedMain,
  FORKED_SESSION,
  FORKED_SKILL_AGENT_ID,
  FULL_SESSION,
  fullHomeWith,
  OWN_ROWS_SESSION,
  oneBlockSession,
  SESSION_ID,
  SEVERAL_BLOCK_SESSION,
  TEAMMATE_AGENT_ID,
  UNLINKED_HOME,
  UNLINKED_SESSION,
  UNLINKED_SESSION_ID,
  UNLINKED_SIDECHAINS,
  WORKSPACE,
  withScratch,
} from "../harness/fixtures.ts";
import {
  callsSession,
  cutShortRows,
  expectWrittenByteEqual,
  sessionPath,
  uuidAt,
} from "../harness/hand-built.ts";

setDefaultTimeout(STORE_CAP);

const HELLO_DIGEST = "urn:sha256:2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824";

const { trajectory: document, blobs } = await readSession(FULL_SESSION);
const [main, sidechain] = document.trajectories;
const steps = main?.steps ?? [];

function step(index: number): Step {
  const found = steps[index - 1];
  if (found === undefined) throw new Error(`no step ${index}`);

  return found;
}

test("the document is valid ATIF v2 with one session, the main trajectory, and the sidechain", () => {
  expect(() => atifText(document)).not.toThrow();
  expect(document.sessions.map((session) => session.session_id)).toEqual([SESSION_ID]);
  expect(document.trajectories.map((trajectory) => trajectory.trajectory_id)).toEqual([
    SESSION_ID,
    AGENT_ID,
  ]);
});

test("the trajectory header carries the harness, the model, the prompt and tools of the last shape, and the environment", () => {
  expect(main?.trajectory.agent).toMatchObject({
    name: "claude-code",
    version: "2.1.358",
    model: { name: "example-model" },
  });
  expect(main?.trajectory.agent.system_instructions).toStartWith(
    "You are a Claude agent, built on Anthropic's Claude Agent SDK.\n\n\nYou are an agent",
  );
  expect(main?.trajectory.agent.tools?.map((tool) => tool.name)).toEqual(["Read", "Bash", "Agent"]);
  expect(main?.trajectory.environments).toEqual([
    { cwd: WORKSPACE, os: "linux", os_version: "Linux 6.6.0-example", shell: "bash" },
  ]);
  expect(
    verbatimExtension("trajectory", main?.trajectory ?? { agent: { name: "" } })?.harness,
  ).toEqual({ name: "claude-code", version: "2.1.358" });
});

test("a user text row is a user step with its text as one bare part", () => {
  expect(step(1)).toMatchObject({
    source: "user",
    start_time: "2026-03-04T09:00:00.000Z",
    content: [{ type: "text", text: "Read notes.txt and summarize it." }],
  });
  expect(step(1).content?.[0]?.extensions).toBeUndefined();
});

test("each attachment row is a system step whose parts name the injected kind; an unrendered one has no parts", () => {
  const kinds = [2, 3, 4, 5].map((index) =>
    injectedKindOf((step(index).content ?? [])[0] as ContentPart),
  );
  expect(kinds).toEqual(["environment", "model", "instructions", "date"]);
  expect(step(2).content?.[0]).toMatchObject({
    type: "text",
    text: expect.stringContaining("# Environment"),
  });
  expect(step(6)).toEqual({
    source: "system",
    start_time: "2026-03-04T09:00:00.000Z",
    extensions: expect.anything(),
  });
});

test("an attachment's record keeps its fragments' form alone: a bare string empty, blocks as their types", () => {
  const rendered = (index: number) => {
    const record = verbatimExtension("step", step(index))?.record as
      | { entries: { row: { rendered: unknown } }[] }
      | undefined;

    return record?.entries[0]?.row.rendered;
  };
  expect(rendered(4)).toEqual([{ content: [{ type: "text" }] }]);
  expect(rendered(5)).toEqual([{ content: "" }]);
  expect(step(4).content?.[0]).toMatchObject({
    type: "text",
    text: expect.stringContaining("Contents of "),
  });
});

test("the rows of one response fold into one agent step, in block order, with the call's result on its action", () => {
  const agent = step(7);
  expect(agent.source).toBe("agent");
  expect(agent.content?.map((part) => part.type)).toEqual(["text", "action"]);
  expect(agent.actions).toEqual([
    expect.objectContaining({
      action_id: "toolu_001",
      name: "Read",
      arguments: { file_path: `${WORKSPACE}/notes.txt` },
      output: [{ type: "text", text: "1\tprobe notes\n2\t" }],
      end_time: "2026-03-04T09:00:02.000Z",
    }),
  ]);
  expect(agent).toMatchObject({
    model: { name: "example-model" },
    stop_reason: "tools",
    end_time: "2026-03-04T09:00:02.000Z",
  });
  expect(agent.metrics).toEqual({ input_tokens: 120, output_tokens: 8, response_id: "msg_001" });
});

test("a thinking block is a reasoning part with its signature, and usage counts are inclusive", () => {
  const agent = step(8);
  expect(agent.content?.[0]).toMatchObject({
    type: "reasoning",
    reasoning: { text: "The file has one line.", signature: "c2lnbmF0dXJl" },
  });
  expect(agent.metrics).toEqual({
    input_tokens: 160,
    output_tokens: 12,
    cache_read_tokens: 100,
    cache_write_tokens: 20,
    reasoning_tokens: 6,
    response_id: "msg_002",
  });
});

test("an image in a tool result is an image part by digest and size, its bytes a blob of the document", () => {
  const [image] = step(11).actions?.[0]?.output ?? [];
  expect(image).toEqual({
    type: "image",
    source: { media_type: "image/png", digest: HELLO_DIGEST, size_bytes: 5 },
  });
  expect([...blobs.keys()]).toEqual([HELLO_DIGEST]);
  expect(Buffer.from(blobs.get(HELLO_DIGEST) ?? []).toString("utf8")).toBe("hello");
});

test("an is_error result marks its action errored", () => {
  expect(step(12).actions?.[0]).toMatchObject({
    name: "Bash",
    errored: true,
    output: [{ type: "text", text: expect.stringContaining("cannot access") }],
  });
  expect(step(7).actions?.[0]?.errored).toBeUndefined();
});

test("a compaction boundary and its summary row are one system step with the compaction and its summary", () => {
  expect(step(15)).toMatchObject({
    source: "system",
    compaction: {
      trigger: "manual",
      tokens_before: 500,
      tokens_after: 120,
      summary: expect.stringContaining("The notes say: probe notes"),
    },
  });
  expect(step(15).content).toBeUndefined();
  expect(step(16)).toMatchObject({
    source: "system",
    content: [{ type: "text", text: expect.stringContaining("local-command-caveat") }],
  });
  expect(injectedKindOf((step(16).content ?? [])[0] as ContentPart)).toBe("meta");
  expect(steps).toHaveLength(18);
});

test("a sidechain is a sibling trajectory under the call that spawned it, with its agent id and meta", () => {
  expect(sidechain?.trajectory).toMatchObject({
    parent_trajectory_id: SESSION_ID,
    parent_reason: "subagent",
    parent_action_id: "toolu_004",
    parent_step_id: 13,
  });
  expect(sidechain?.steps.map((item) => item.source)).toEqual([
    "user",
    "system",
    "agent",
    "agent",
    "agent",
  ]);
  expect(sidechain?.steps[3]?.actions?.map((action) => action.action_id)).toEqual([
    "toolu_201",
    "toolu_202",
  ]);
  const record = verbatimExtension(
    "trajectory",
    sidechain?.trajectory ?? { agent: { name: "" } },
  ) as unknown as { record?: { file: string; meta?: { toolUseId: string } } } | undefined;
  expect(record?.record).toMatchObject({
    file: `${SESSION_ID}/subagents/agent-${AGENT_ID}.jsonl`,
    meta: { toolUseId: "toolu_004" },
  });
});

// A sidechain whose transcript holds no rows is a trajectory with no steps; one declaring first_step_id would be
// refused by the reader's own rule once read back as given, where the writer leaves the field off a file.
test("a sidechain with no rows is a trajectory with no steps and no first step id, and the document reads back as given", async () => {
  await withScratch(async (home) => {
    const read = await readSession(await fullHomeWith(home, "sidechain", []));
    const empty = read.trajectory.trajectories[1];

    expect(empty?.steps).toEqual([]);
    expect(empty?.trajectory.first_step_id).toBeUndefined();
    expect(readBack(read.trajectory).document.trajectories[1]?.steps).toEqual([]);
  });
});

test("side rows ride on the step that followed them, and the trailing ones on the trajectory", () => {
  const record = verbatimExtension("step", step(7))?.record as {
    entries: { before: { type: string }[] }[];
  };
  expect(record.entries[0]?.before.map((row) => row.type)).toEqual([
    "api-request-route",
    "api-request-shape",
    "api-request-blob",
    "api-request-blob",
    "api-request",
  ]);
  const trailing = verbatimExtension(
    "trajectory",
    main?.trajectory ?? { agent: { name: "" } },
  ) as unknown as { record: { after: { type: string }[] } };
  expect(trailing.record.after.map((row) => row.type)).toEqual([
    "cost-state",
    "atis-latch",
    "mode",
  ]);
});

test("an image source's other keys survive the trip through the part and back", () => {
  const block = {
    type: "image",
    source: { type: "base64", media_type: "image/png", data: "aGVsbG8=", note: "kept" },
    cache_control: { type: "ephemeral" },
  };
  const [read] = partsOfContent([block]);
  if (read === undefined || read.blob === undefined) throw new Error("the image did not read");

  const blobs = new Map([read.blob]);
  expect(blockOfPart(read.part, [], blobs)).toEqual(block);
});

// Node's decoder takes a missing pad, a line break, and the URL-safe alphabet, so a hand-edited source would read as
// some blob and write back as another text than the row's. rfc4648's strict parse refuses each, the fault named.
test.each([
  ["a missing pad", "aGVsbG8", "Invalid padding"],
  ["a line break inside", "aGVs\nbG8=", "Invalid padding"],
  ["the URL-safe alphabet", "aGVsbG8_", "Invalid character _"],
])(
  "an image source spelled with %s refuses, where the platform's decoder reads bytes",
  (_name, data, fault) => {
    const block = { type: "image", source: { type: "base64", media_type: "image/png", data } };

    expect(() => partsOfContent([block])).toThrow(fault);
  },
);

test("a document block reads as a document part by digest and writes back with its bytes; audio has no block", () => {
  const block = {
    type: "document",
    source: { type: "base64", media_type: "application/pdf", data: "aGVsbG8=" },
  };
  const [read] = partsOfContent([block]);
  if (read === undefined || read.blob === undefined) throw new Error("the document did not read");

  expect(read.part).toMatchObject({
    type: "document",
    source: { media_type: "application/pdf", digest: HELLO_DIGEST },
  });
  expect(blockOfPart(read.part, [], new Map([read.blob]))).toEqual(block);
  expect(() =>
    blockOfPart(
      { type: "audio", source: { media_type: "audio/wav", digest: HELLO_DIGEST } },
      [],
      new Map(),
    ),
  ).toThrow(/a audio part was refused by the walk/);
});

// The harness writes assistant rows of several blocks (GAPS several-block-row) and result rows holding a text
// block after the result (GAPS several-block-result-row), each by a write path no probe drives, where the measured
// path writes one block per row; the hand-authored home gives a four-block response row (two thinkings, two calls),
// a two-result row answering it, a result row with a text after its result, a two-block response row (a thinking,
// a text), and a five-block response row with a three-result row on its sidechain. The control is the same session
// in the one-block form.
test("a row of several blocks, a response's or a result's, reads as the one-block rows read: the parts and results in the row's order, the row retained once with its blocks' identities, the blocks after a result the turn after it", async () => {
  await withScratch(async (home) => {
    const control = await readSession(await oneBlockSession(home));
    const several = await readSession(SEVERAL_BLOCK_SESSION);
    expect(withoutNamespace(several.trajectory)).toEqual(withoutNamespace(control.trajectory));

    const [main, sidechain] = several.trajectory.trajectories;
    const kinds = (trajectory: typeof main) =>
      trajectory?.steps.map((step) => [step.source, step.content?.map((part) => part.type)]);
    expect(kinds(main)).toEqual([
      ["user", ["text"]],
      ["agent", ["reasoning", "reasoning", "action", "action"]],
      ["agent", ["action"]],
      ["user", ["text"]],
      ["agent", ["reasoning", "text"]],
    ]);
    expect(kinds(sidechain)?.[1]).toEqual([
      "agent",
      ["reasoning", "reasoning", "action", "action", "action"],
    ]);
    expect(main?.steps[1]?.actions?.map((action) => [action.action_id, action.output])).toEqual([
      ["toolu_401", [{ type: "text", text: "1 notes.txt" }]],
      ["toolu_402", [{ type: "text", text: "12 notes.txt" }]],
    ]);
    // The text after the one-call response's result reads as the user's, by the row's own marks, with no row of
    // its own: the result holds the row, which the turn names as its tail.
    expect(main?.steps[3]).toEqual({
      source: "user",
      start_time: "2026-03-04T09:10:04.000Z",
      content: [
        {
          type: "text",
          text: "One tool call remains in this turn.",
          extensions: expect.anything(),
        },
      ],
      extensions: {
        [VERBATIM_EXTENSION_NAMESPACE]: { tail: { row: "00000000-0000-4000-8000-000000000406" } },
      },
    });

    const retained = (step: Step | undefined) => {
      const record = verbatimExtension("step", step ?? {})?.record as
        | { entries: { row: { message: { content: unknown } } }[] }
        | undefined;

      return record?.entries.map((entry) => entry.row.message.content);
    };
    const identities = [
      { type: "thinking" },
      { type: "thinking" },
      { type: "tool_use", id: "toolu_401" },
      { type: "tool_use", id: "toolu_402" },
    ];
    expect(retained(main?.steps[1])).toEqual([identities]);
    expect(retained(control.trajectory.trajectories[0]?.steps[1])).toEqual(
      identities.map((identity) => [identity]),
    );

    // A result row is kept once, on its first result, its results less their content and its other blocks as
    // identities; the control keeps one row per result.
    const retainedResults = (step: Step | undefined) =>
      step?.actions?.map((action) => {
        const record = verbatimExtension("action", action)?.record as
          | { entries: { row: { uuid: string; message: { content: unknown } } }[] }
          | undefined;

        return record?.entries.map((entry) => [entry.row.uuid, entry.row.message.content]);
      });
    const results = [
      { tool_use_id: "toolu_401", type: "tool_result" },
      { tool_use_id: "toolu_402", type: "tool_result", cache_control: { type: "ephemeral" } },
    ];
    expect(retainedResults(main?.steps[1])).toEqual([
      [["00000000-0000-4000-8000-000000000403", results]],
      undefined,
    ]);
    expect(retainedResults(control.trajectory.trajectories[0]?.steps[1])).toEqual([
      [["00000000-0000-4000-8000-000000000403", [results[0]]]],
      [["00000000-0000-4000-8000-000000000403-1", [results[1]]]],
    ]);
    expect(retainedResults(main?.steps[2])).toEqual([
      [
        [
          "00000000-0000-4000-8000-000000000406",
          [{ tool_use_id: "toolu_403", type: "tool_result" }, { type: "text" }],
        ],
      ],
    ]);
    expect(retainedResults(sidechain?.steps[1])?.map((records) => records?.length)).toEqual([
      1,
      undefined,
      undefined,
    ]);
    expect(unsupportedFields(several.trajectory, WORKSPACE, several.blobs)).toEqual([]);
  });
});

// The harness writes an assistant row of its own when a request fails (`isApiErrorMessage`, model `<synthetic>`)
// or a turn is interrupted (the model alone), text no model wrote; such a row standing last would otherwise name
// `<synthetic>` as the trajectory's model. The control is the same session's real responses, read as ever.
test("an assistant row the harness wrote itself, flagged or by the synthetic model, is a system step marked synthetic, its row retained whole, and the trajectory's model is the last real response's", async () => {
  const { trajectory } = await readSession(OWN_ROWS_SESSION);
  const [main] = trajectory.trajectories;
  const steps = main?.steps ?? [];
  expect(steps.map((step) => step.source)).toEqual([
    "user",
    "agent",
    "user",
    "system",
    "user",
    "system",
    "system",
    "system",
    "agent",
    "user",
    "system",
  ]);
  expect(main?.trajectory.agent.model).toEqual({ name: "example-model", provider: "anthropic" });

  const own = (index: number) => {
    const step = steps[index] as Step;

    return {
      kind: injectedKindOf((step.content ?? [])[0] as ContentPart),
      text: step.content?.map((part) => (part.type === "text" ? part.text : part.type)),
      keys: Object.keys(step).sort(),
      row: recordOf(step)?.entries.map((entry) => [
        entry.row.type,
        entry.row.isApiErrorMessage,
        entry.row.message,
      ]),
    };
  };
  expect(own(3)).toEqual({
    kind: "synthetic",
    text: [
      'API Error: 500 {"type":"error","error":{"type":"api_error","message":"Internal server error"}}',
    ],
    keys: ["content", "extensions", "source", "start_time"],
    row: [
      [
        "assistant",
        true,
        expect.objectContaining({ model: "<synthetic>", content: [{ type: "text" }] }),
      ],
    ],
  });
  expect(own(10)).toEqual({
    kind: "synthetic",
    text: ["[Request interrupted by user]"],
    keys: ["content", "extensions", "source", "start_time"],
    row: [["assistant", undefined, expect.objectContaining({ model: "<synthetic>" })]],
  });
  // The real responses read as ever, the control.
  expect(steps[1]).toMatchObject({
    source: "agent",
    model: { name: "example-model" },
    metrics: { input_tokens: 30, output_tokens: 3, response_id: "msg_501" },
  });
  expect(steps[8]?.metrics?.response_id).toBe("msg_509");
});

test("an attachment row's nested isMeta changes nothing of the step: a rendered queued command reads its fragment, not its prompt, marked by the attachment's kind; an unrendered one has no parts; the flag rides under the record", async () => {
  const { trajectory } = await readSession(OWN_ROWS_SESSION);
  const steps = trajectory.trajectories[0]?.steps ?? [];
  const attachmentOf = (index: number) =>
    recordOf(steps[index] as Step)?.entries[0]?.row.attachment;
  expect(steps[5]).toEqual({
    source: "system",
    start_time: "2026-03-05T09:00:04.000Z",
    content: [
      {
        type: "text",
        text: "[MESSAGE FROM NON-USER SOURCE - NOT USER INPUT]\nAlso note the time, as rendered.",
        extensions: {
          [VERBATIM_EXTENSION_NAMESPACE]: { injected: { kind: "queued_command" } },
        },
      },
    ],
    extensions: expect.anything(),
  });
  expect(attachmentOf(5)).toEqual({
    type: "queued_command",
    prompt: "Also note the time.",
    isMeta: true,
  });
  for (const index of [6, 7]) {
    expect(steps[index]).toEqual({
      source: "system",
      start_time: "2026-03-05T09:00:04.000Z",
      extensions: expect.anything(),
    });
  }
  expect([attachmentOf(6), attachmentOf(7)]).toEqual([
    { type: "queued_command", prompt: "And keep it short.", isMeta: false },
    { type: "queued_command", prompt: "The notes changed on disk.", isMeta: true },
  ]);
});

test("a text part's own text and kind win over the keys its block carried", () => {
  const part = {
    type: "text" as const,
    text: "edited",
    extensions: {
      [VERBATIM_EXTENSION_NAMESPACE]: {
        extras: { type: "text", text: "old", cache_control: { type: "ephemeral" } },
      },
    },
  };
  expect(blockOfPart(part, [], new Map())).toEqual({
    type: "text",
    text: "edited",
    cache_control: { type: "ephemeral" },
  });
});

// A dropped session file may carry any name: its place is the projects folder of the cwd its first chain row
// records and its session id, and the folder of subagents beside it travels with it, so the document read from the
// laid home is the fixture's own.
test("lay puts a raw session file under the projects folder of its first chain row's cwd, named by its session id, with the sibling folder of subagents, and read gives the full fixture back; a file with no chain row is refused", async () => {
  await withScratch(async (dir) => {
    const drop = join(dir, "drop");
    mkdirSync(drop);
    const dropped = join(drop, "renamed.jsonl");
    copyFileSync(FULL_SESSION, dropped);
    cpSync(join(dirname(FULL_SESSION), SESSION_ID), join(drop, SESSION_ID), { recursive: true });
    const home = join(dir, "home");

    await lay(dropped, home);

    expect(locate(home)).toBe(
      join(home, "projects", "-home-example-project", `${SESSION_ID}.jsonl`),
    );
    expect(await documentRead(harness.session, home, SESSION_ID)).toEqual(
      await readSession(FULL_SESSION),
    );

    const sideOnly = join(drop, "side-only.jsonl");
    writeFileSync(sideOnly, '{"type":"api-request-shape","shapeHash":"x","shape":{}}\n');
    await expect(lay(sideOnly, join(dir, "other"))).rejects.toThrow("chain row");
  });
});

// The forked home holds the harness's own fork shapes (GAPS forked-chain): a parallel call whose result rows each
// hang from their own call's row, and a denied call run again, the denial's branch (a reply, a prompt, its date
// attachment, a side row, a notice) left in the file. The reader takes the chain the harness resumes: both results of the parallel call,
// the rerun's result, and the denial's branch carried on the rerun's record in file order; the request the chain
// composes carries no row of the branch.
test("the forked home reads as the last row's chain, the parallel call's first result pulled onto it, and the denied branch carried on the rerun's record", async () => {
  const { trajectory: forked, blobs: forkedBlobs } = await readSession(FORKED_SESSION);
  const [session] = forked.trajectories;
  const own = session?.steps ?? [];
  expect(own.map((step) => step.source)).toEqual(["user", "agent", "agent", "agent"]);
  expect(
    own.map((step) =>
      step.actions?.map((action) => [action.action_id, action.errored, action.output]),
    ),
  ).toEqual([
    undefined,
    [
      ["toolu_701", undefined, [{ type: "text", text: "build\nnotes.txt" }]],
      [
        "toolu_702",
        undefined,
        [{ type: "text", text: "1\tkeep the build folder until the release\n" }],
      ],
    ],
    [["toolu_703", undefined, [{ type: "text", text: "removed build" }]]],
    undefined,
  ]);
  expect(own.map((step) => step.end_time)).toEqual([
    undefined,
    "2026-03-04T09:00:02.000Z",
    "2026-03-04T09:01:14.000Z",
    "2026-03-04T09:01:15.000Z",
  ]);
  const rows = readFileSync(FORKED_SESSION, "utf8")
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line) as StoreRow);
  const rerun = own[2]?.actions?.[0];
  expect(
    (rerun === undefined ? undefined : recordOfAction(rerun))?.entries.map(
      ({ line, before, row }) => [line, before, row.uuid],
    ),
  ).toEqual([[14, rows.slice(7, 13), "00000000-0000-4000-8000-000000000713"]]);
  expect(session === undefined ? undefined : recordOfTrajectory(session.trajectory)?.after).toEqual(
    rows.slice(15),
  );
  expect(unsupportedFields(forked, WORKSPACE, forkedBlobs)).toEqual([]);
  if (session === undefined) throw new Error("no session trajectory");

  const { messages } = composeMessages(
    admittedMain({ trajectory: forked, blobs: forkedBlobs }),
    "system-turns",
    "all",
  );
  expect(
    messages.map((message) => [
      message.role,
      message.content.map((block) =>
        block.type === "tool_result" ? `result ${String(block.tool_use_id)}` : block.type,
      ),
    ]),
  ).toEqual([
    ["user", ["text"]],
    ["assistant", ["text", "tool_use", "tool_use"]],
    ["user", ["result toolu_701", "result toolu_702"]],
    ["assistant", ["tool_use"]],
    ["user", ["result toolu_703"]],
    ["assistant", ["text"]],
  ]);
  expect(JSON.stringify(messages)).not.toMatch(/Understood|Go ahead|permission this time/);
});

// An in-process teammate's and a forked skill's meta files name no call, as the harness writes them at 2.1.353
// (GAPS `unlinked-sidechain`); a reader refusing such a file, or deriving a link from the Skill call's result row,
// would break on the harness's own sessions.
test("a sidechain whose meta names no call is a sibling trajectory with its parent and no action link, the meta retained as read", async () => {
  const read = await readSession(UNLINKED_SESSION);
  const [session, ...sidechains] = read.trajectory.trajectories;
  expect(read.trajectory.trajectories.map((item) => item.trajectory_id)).toEqual([
    UNLINKED_SESSION_ID,
    TEAMMATE_AGENT_ID,
    FORKED_SKILL_AGENT_ID,
  ]);
  expect(session?.steps.flatMap((item) => item.actions ?? []).map((action) => action.name)).toEqual(
    ["Agent", "Skill"],
  );
  for (const [index, sidechain] of sidechains.entries()) {
    const file = UNLINKED_SIDECHAINS[index] ?? "";
    expect(sidechain.trajectory, file).toMatchObject({
      parent_trajectory_id: UNLINKED_SESSION_ID,
      parent_reason: "subagent",
    });
    expect(sidechain.trajectory.parent_action_id, file).toBeUndefined();
    expect(sidechain.trajectory.parent_step_id, file).toBeUndefined();
    expect(recordOfTrajectory(sidechain.trajectory)?.meta, file).toEqual(
      JSON.parse(readFileSync(metaPathOf(file), "utf8")),
    );
  }
  expect(unsupportedFields(read.trajectory, WORKSPACE, read.blobs)).toEqual([]);
});

// The meta file's one typed key, held at the boundary by the schema's rule: the key absent is an unlinked meta,
// which reads; a file that is no object, or names the key as anything but a string, refuses by name.
test.each([
  ["an array", "[]", ""],
  ["a number for its toolUseId", '{"agentType":"general-purpose","toolUseId":7}', "toolUseId"],
  ["a null toolUseId", '{"agentType":"general-purpose","toolUseId":null}', "toolUseId"],
])("a meta file holding %s refuses by name", async (_name, text, field) => {
  await withScratch(async (home) => {
    cpSync(UNLINKED_HOME, home, { recursive: true });
    const sidechain = join(home, relative(UNLINKED_HOME, UNLINKED_SIDECHAINS[1] ?? ""));
    writeFileSync(metaPathOf(sidechain), text);
    await expect(
      readSession(join(home, relative(UNLINKED_HOME, UNLINKED_SESSION))),
    ).rejects.toMatchObject({ name: "StoreError", refusal: { rule: "meta-shape", field } });
  });
});

// A response the harness cut short on 2.1.353 writes its usage with output_tokens 0 beside the thinking count it
// kept (output_tokens_details.thinking_tokens); the Messages API counts thinking tokens as output, and ATIF admits
// reasoning only inside output, so the step's output includes them, read from the response's last row, the
// writer admits the document, and each row's own counters on its record write back unchanged (counts.ts).
test("a response whose rows' output_tokens stand below their thinking tokens reads as output including them from its last row, writes, and writes back unchanged", async () => {
  await withScratch(async (home) => {
    const session = await callsSession(
      home,
      ["toolu_a"],
      [{ ids: ["toolu_a"] }],
      cutShortRows([uuidAt(7), uuidAt(8)], "2026-03-04T09:00:03.000Z"),
    );
    const last = session.trajectory.trajectories[0]?.steps.at(-1);

    expect(last?.metrics).toEqual({
      input_tokens: 4,
      output_tokens: 9,
      cache_read_tokens: 3,
      reasoning_tokens: 9,
      response_id: "msg_cut",
    });
    expect(() => atifText(session.trajectory)).not.toThrow();
    await expectWrittenByteEqual(session, sessionPath(home), join(home, "out"));
  });
});
