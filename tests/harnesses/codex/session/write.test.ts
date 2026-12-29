// What the Codex writer would lose silently: a rollout read and written back that is not the same bytes (a key
// out of place, a one-part output list turned into a text, arguments the model wrote rewritten, a line out of
// order, a cwd rewritten where it was not asked to be), a foreign trajectory whose steps do not survive the
// round trip, an edit to a read trajectory ignored (an appended part, an edited reasoning text, an edited
// compaction summary, a step inserted between kept ones), a fresh file whose usage records carry blank
// identities or per-response totals as cumulative, a fresh compaction restarting the window chain, or a profile
// exemplar missing without a name in the refusal.
import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { sha256Urn } from "../../../../src/atif/document/blobs.ts";
import { UnwritableDocumentError } from "../../../../src/atif/document/model.ts";
import {
  type Action,
  type ContentPart,
  type ExtensionRecord,
  type MediaSource,
  type Step,
  type TrajectoryWithSteps,
  VERBATIM_EXTENSION_NAMESPACE,
} from "../../../../src/atif/document/records.ts";
import { definition, RECORD_SCHEMA } from "../../../../src/atif/schema/position.ts";
import type {
  ActionExtension,
  PartExtension,
  StepExtension,
} from "../../../../src/harnesses/codex/harness/records.ts";
import { deriveRequest } from "../../../../src/harnesses/codex/request/request.ts";
import { exemplars } from "../../../../src/harnesses/codex/session/exemplars.ts";
import { read } from "../../../../src/harnesses/codex/session/read.ts";
import { extensionOf } from "../../../../src/harnesses/codex/session/util.ts";
import { write } from "../../../../src/harnesses/codex/session/write.ts";
import {
  type SessionDocument,
  UnsupportedFieldsError,
  withoutFields,
} from "../../../../src/harnesses/contract/records.ts";
import { isJsonObject, type JsonObject, type JsonValue } from "../../../../src/shared/json.ts";
import { ATIF_SHAPES, type AtifShape, atifPaths, shaped } from "../../contract/atif-schema.ts";
import {
  AGENTS_CHECKLIST,
  AGENTS_DIRECTORY_HEADING,
  AGENTS_REMOVAL,
  type Edit,
  expectReadsBackAs,
  FIXTURES,
  firstText,
  foreign,
  held,
  heldTrajectory,
  INSTRUCTIONS_TAG,
  inserting,
  items,
  type Line,
  linesOf,
  NEXT_TURN,
  PLACEMENT,
  PROFILE,
  RECORDED,
  ROLLOUTS,
  readFixtureDocument,
  refusalOf,
  replacing,
  stepsOf,
  UUID,
  WORKSPACE,
  withHome,
  withModel,
  without,
  withSteps,
  writeInto,
} from "../harness/fixtures.ts";
import { runCase } from "./differential.ts";
import { ATIF_FIELDS } from "./expected.ts";

test.each(ROLLOUTS)(
  "to(from(%s)) is the same bytes when the target workspace is the recorded cwd",
  async (name) => {
    const document = await read(join(FIXTURES, name));
    await withHome(async (home) => {
      const written = await writeInto(home, document);

      expect(readFileSync(written.path, "utf8")).toBe(readFileSync(join(FIXTURES, name), "utf8"));
      expect(written.sessionId).toBe(document.trajectory.trajectories[0]?.trajectory_id ?? "");
    });
  },
);

test("a rollout read back goes under sessions/YYYY/MM/DD by its start time, named by its stamp and id", async () => {
  const document = await read(join(FIXTURES, "text-turn.jsonl"));
  await withHome(async (home) => {
    const written = await writeInto(home, document);

    expect(relative(home, written.path)).toBe(
      "sessions/2026/03/04/rollout-2026-03-04T09-00-00-00000000-0000-4000-8000-000000000001.jsonl",
    );
  });
});

// RFC 3339 allows a leap second, which ECMAScript's Date has no instant for and Codex's name parser takes no 60th
// of: the file name takes the UTC day and clock of the instant, the offset taken off and the second as the 59th,
// while the rollout keeps the start as written.
test("a start time on a leap second names a fresh file by its UTC day and clock, the second as the 59th Codex parses, and keeps the leap second in the rollout", async () => {
  const given = withRoot(foreign("text-turn.atif.jsonl"), (root) => ({
    ...root,
    trajectory: { ...root.trajectory, start_time: "2016-12-31T21:59:60-02:00" },
  }));
  await withHome(async (home) => {
    const written = await writeInto(home, given);

    expect(relative(home, written.path)).toMatch(
      /^sessions\/2016\/12\/31\/rollout-2016-12-31T23-59-59-[0-9a-f-]{36}\.jsonl$/,
    );
    expect(written.lines[0]?.timestamp).toBe("2016-12-31T21:59:60-02:00");
  });
});

// The name's parts come from the Date's own UTC reading, so an offset that crosses the day names the UTC day,
// and a year the name's four digits cannot spell is refused by its path before anything is written.
test("a start with an offset across midnight names the file by its UTC day and clock, and a start whose UTC year leaves four digits is refused by its path", async () => {
  const withStart = (start: string) =>
    withRoot(foreign("text-turn.atif.jsonl"), (root) => ({
      ...root,
      trajectory: { ...root.trajectory, start_time: start },
    }));
  await withHome(async (home) => {
    const written = await writeInto(join(home, "across"), withStart("2016-01-01T01:30:00+03:00"));

    expect(relative(join(home, "across"), written.path)).toMatch(
      /^sessions\/2015\/12\/31\/rollout-2015-12-31T22-30-00-[0-9a-f-]{36}\.jsonl$/,
    );
    await runCase(join(home, "past"), withStart("9999-12-31T23:59:59-02:00"), ["start_time"]);
    await runCase(join(home, "text"), withStart("not-a-timestamp"), ["start_time"]);
    // Codex reads the start back in milliseconds and takes a count before 2020 as seconds, so one millisecond
    // before 1969-09-26T12:49:58.772Z leaves its calendar on resume (measured on the binary); the edge resumes.
    const edge = await writeInto(join(home, "edge"), withStart("1969-09-26T12:49:58.772Z"));

    expect(relative(join(home, "edge"), edge.path)).toMatch(/^sessions\/1969\/09\/26\//);
    await runCase(join(home, "early"), withStart("1969-09-26T12:49:58.771Z"), ["start_time"]);
  });
});

// With no start on the trajectory, the first step's names the file: the first step on the document the drops
// leave, so a response refused whole (apart from the one that follows it) is passed over, and its own start is
// never named beside it.
test("a start the name cannot spell on the first step is judged on the first step the drops leave", async () => {
  const far = "9999-12-31T23:59:59-02:00";
  const response = (start: string, counted: boolean): Step => ({
    source: "agent",
    start_time: start,
    content: [{ type: "text", text: `at ${start}` }],
    ...(counted ? { metrics: { input_tokens: 1, output_tokens: 1 } } : {}),
  });
  const withSteps = (steps: readonly Step[]) =>
    withRoot(foreign("text-turn.atif.jsonl"), (root) => {
      const { start_time: _start, ...header } = root.trajectory;

      return { ...root, trajectory: header, steps: [...steps] };
    });
  await withHome(async (home) => {
    await runCase(join(home, "both-far"), withSteps([response(far, false), response(far, true)]), [
      "steps[0]",
      "steps[1].start_time",
    ]);
    await runCase(
      join(home, "second-far"),
      withSteps([response("2026-03-04T09:00:00Z", false), response(far, true)]),
      ["steps[0]", "steps[1].start_time"],
    );
    await runCase(join(home, "first-far"), withSteps([response(far, true), response(far, true)]), [
      "steps[0].start_time",
    ]);
  });
});

test("a rollout written for another workspace changes the cwd of session_meta, the root that was it, and every turn_context, nothing else", async () => {
  const document = await read(join(FIXTURES, "second-turn.jsonl"));
  await withHome(async (home) => {
    const { lines } = await writeInto(home, document, "/home/example/elsewhere");
    const original = linesOf(join(FIXTURES, "second-turn.jsonl"));

    expect(
      lines.filter((line) => line.type === "turn_context").map((line) => line.payload.cwd),
    ).toEqual(["/home/example/elsewhere", "/home/example/elsewhere"]);
    expect(lines[0]?.payload).toMatchObject({
      cwd: "/home/example/elsewhere",
      runtime_workspace_roots: ["/home/example/elsewhere", "/home/example/shared"],
    });
    expect(items(lines)).toEqual(items(original));
  });
});

// Codex resumes in the cwd of the last settings event before session_meta's, so a kept one moves with the session.
test("a kept thread_settings_applied event moves its cwd and the root that was it to the other workspace", async () => {
  const document = await read(join(FIXTURES, "second-turn.jsonl"));
  const [record] = document.trajectory.extensions;
  if (record === undefined) throw new Error("the fixture keeps no record");

  const rollout = (record.extension.data as unknown as { rollout: { lines: Line[] } }).rollout;
  const context = rollout.lines.find((line) => line.type === "turn_context");
  if (context === undefined) throw new Error("the fixture keeps no turn context");

  rollout.lines.push({
    ...context,
    type: "event_msg",
    payload: {
      type: "thread_settings_applied",
      thread_id: "00000000-0000-4000-8000-000000000002",
      thread_settings: {
        model: "example-model",
        cwd: "/home/example/project",
        runtime_workspace_roots: ["/home/example/project", "/home/example/shared"],
      },
    },
  } as Line);
  await withHome(async (home) => {
    const { lines } = await writeInto(home, document, "/home/example/elsewhere");
    const settings = lines.find(
      (line) => line.type === "event_msg" && line.payload.type === "thread_settings_applied",
    );

    expect(settings?.payload.thread_settings).toEqual({
      model: "example-model",
      cwd: "/home/example/elsewhere",
      runtime_workspace_roots: ["/home/example/elsewhere", "/home/example/shared"],
    });
  });
});

test.each(["text-turn.atif.jsonl", "tool-action.atif.jsonl", "compaction-step.atif.jsonl"])(
  "from(to(%s)) keeps every step of a trajectory from elsewhere, built from the profile's exemplars",
  async (name) => {
    const document = withModel(foreign(name), "example-model");
    await withHome(async (home) => {
      const written = await writeInto(home, document);
      const back = await read(written.path);

      expectReadsBackAs(back, document);
      expect(back.trajectory.trajectories[0]?.trajectory_id).toBe(written.sessionId);
      expect(written.sessionId).toMatch(UUID);
      expect(basename(written.path)).toContain(written.sessionId);
    });
  },
);

test("a fresh file has the lines resume reads, in the order the harness writes them, usage identified and summed", async () => {
  await withHome(async (home) => {
    const given = withModel(foreign("tool-action.atif.jsonl"), "example-model");
    const { lines, sessionId } = await writeInto(home, given);
    const kinds = lines.map((line) =>
      [line.type, line.payload.type ?? "", line.payload.role ?? ""]
        .filter((part) => part !== "")
        .join("."),
    );
    const [turn] = lines.filter((line) => line.type === "turn_context");
    const usage = lines
      .filter((line) => line.type === "token_usage_record")
      .map((line) => line.payload);

    expect(kinds).toEqual([
      "session_meta",
      "turn_context",
      "response_item.message.user",
      "response_item.message.assistant",
      "response_item.function_call",
      "token_usage_record",
      "event_msg.token_count",
      "response_item.function_call_output",
      "response_item.message.assistant",
      "token_usage_record",
      "event_msg.token_count",
    ]);
    expect(lines.map((line) => line.ordinal)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(lines[0]?.payload).toMatchObject({
      id: sessionId,
      session_id: sessionId,
      cwd: WORKSPACE,
      cli_version: "0.179.0",
      timestamp: "2026-01-02T11:00:00Z",
    });
    expect(lines[0]?.payload.base_instructions).toBeUndefined();
    expect(turn?.payload).toMatchObject({ cwd: WORKSPACE, model: "example-model" });
    expect(String(turn?.payload.turn_id)).toMatch(UUID);
    expect(lines[4]?.payload).toMatchObject({
      name: "shell",
      arguments: '{"command":"ls"}',
      call_id: "call-1",
    });
    expect(lines[6]?.payload).toMatchObject({
      type: "token_count",
      info: { last_token_usage: { total_tokens: 49 }, total_token_usage: { total_tokens: 49 } },
    });
    expect(lines[7]?.payload).toMatchObject({ call_id: "call-1", output: "README.md\n" });
    expect(lines[10]?.payload).toMatchObject({
      info: { last_token_usage: { total_tokens: 68 }, total_token_usage: { total_tokens: 117 } },
    });
    expect(usage[0]).toMatchObject({
      thread_id: sessionId,
      session_id: sessionId,
      turn_id: turn?.payload.turn_id,
      root_turn_id: turn?.payload.turn_id,
      usage: { input_tokens: 40, output_tokens: 9, total_tokens: 49 },
      turn_token_usage: { total_tokens: 49 },
      thread_token_usage: { total_tokens: 49 },
    });
    expect(usage[1]).toMatchObject({
      usage: { input_tokens: 60, output_tokens: 8, total_tokens: 68 },
      turn_token_usage: { input_tokens: 100, output_tokens: 17, total_tokens: 117 },
      thread_token_usage: { input_tokens: 100, output_tokens: 17, total_tokens: 117 },
    });
    expect(String(usage[0]?.response_id)).toMatch(/^resp_/);
    expect(
      lines.filter((line) => line.type === "response_item").map((line) => line.metadata),
    ).toEqual([
      { history_sequence: 1, sampled_through_sequence: 0, client_authored: false },
      { history_sequence: 2, sampled_through_sequence: 1, client_authored: false },
      { history_sequence: 3, sampled_through_sequence: 1, client_authored: false },
      { history_sequence: 4, sampled_through_sequence: 1, client_authored: false },
      { history_sequence: 5, sampled_through_sequence: 4, client_authored: false },
    ]);
  });
});

test("a step inserted between kept steps lands between them: order, sampling, and the usage sums of its turn", async () => {
  const document = await read(join(FIXTURES, "text-turn.jsonl"));
  const inserted: Step[] = [
    { source: "user", content: [{ type: "text", text: "Wait, one thing." }] },
    {
      source: "agent",
      content: [{ type: "text", text: "Yes?" }],
      metrics: { input_tokens: 10, output_tokens: 2 },
    },
  ];
  await withHome(async (home) => {
    const { lines } = await writeInto(
      home,
      withSteps(document, (steps) => [...steps.slice(0, 4), ...inserted, ...steps.slice(4)]),
    );

    expect(items(lines).map(firstText).slice(3)).toEqual([
      "Say hello.",
      "Wait, one thing.",
      "Yes?",
      "Hello from the model.",
    ]);
    expect(lines.map((line) => line.ordinal)).toEqual(lines.map((_line, index) => index));

    const metadata = lines
      .filter((line) => line.type === "response_item")
      .map(
        (line) => line.metadata as { history_sequence: number; sampled_through_sequence: number },
      );
    expect(metadata.map((entry) => entry.history_sequence)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(metadata.map((entry) => entry.sampled_through_sequence)).toEqual([0, 0, 0, 0, 0, 5, 4]);

    const [fresh, kept] = lines
      .filter((line) => line.type === "token_usage_record")
      .map((line) => line.payload);
    expect(fresh).toMatchObject({
      turn_token_usage: { input_tokens: 10, output_tokens: 2 },
      thread_token_usage: { input_tokens: 10, output_tokens: 2 },
    });
    expect(kept).toMatchObject({
      response_id: "resp_0001",
      turn_id: fresh?.turn_id,
      usage: { input_tokens: 120, output_tokens: 8 },
      turn_token_usage: { input_tokens: 130, output_tokens: 10 },
      thread_token_usage: { input_tokens: 130, output_tokens: 10 },
    });
    expect(fresh?.turn_id).not.toBe("00000000-0000-4000-8000-0000000000b1");
    expect(String(fresh?.turn_id)).toMatch(UUID);
  });
});

test("a part appended to a read message changes that message: its identity stays, the kept part keeps its bytes, the new one renders plain", async () => {
  const document = await read(join(FIXTURES, "text-turn.jsonl"));
  const appended = withSteps(document, (steps) =>
    steps.map((step, index) =>
      index === 4
        ? { ...step, content: [...(step.content ?? []), { type: "text", text: "And more." }] }
        : step,
    ),
  );
  await withHome(async (home) => {
    const { lines } = await writeInto(home, appended);
    const last = items(lines).at(-1);

    expect(last).toMatchObject({
      id: "msg_asst_1",
      role: "assistant",
      content: [
        { type: "output_text", text: "Hello from the model.", annotations: [] },
        { type: "output_text", text: "And more." },
      ],
    });
    const content = last?.content as unknown[] | undefined;
    expect(content?.[1]).toEqual({ type: "output_text", text: "And more." });
  });
});

test("an edited reasoning text renders from the text; an unchanged one keeps the summary list as it was", async () => {
  const document = await read(join(FIXTURES, "reasoning-and-custom-tool.jsonl"));
  const edited = withSteps(document, (steps) =>
    steps.map((step, index) =>
      index === 4
        ? {
            ...step,
            content: (step.content ?? []).map((part) =>
              part.type === "reasoning"
                ? { ...part, reasoning: { ...part.reasoning, text: "Edited thought." } }
                : part,
            ),
          }
        : step,
    ),
  );
  await withHome(async (home) => {
    const { lines } = await writeInto(home, edited);
    const reasoning = items(lines).find((item) => item.type === "reasoning");

    expect(reasoning).toMatchObject({
      summary: [{ type: "summary_text", text: "Edited thought." }],
      encrypted_content: "ZXhhbXBsZS1zaWduYXR1cmU=",
    });
    expect(reasoning?.content).toBeUndefined();
  });
});

test("an edited compaction summary rebuilds the replacement history; a fresh compaction after a kept one continues the window chain", async () => {
  const document = await read(join(FIXTURES, "compaction.jsonl"));
  const edited = withSteps(document, (steps) => [
    ...steps.map((step, index) =>
      index === 5 ? { ...step, compaction: { summary: "New summary." } } : step,
    ),
    { source: "system", compaction: { summary: "Second summary." } },
  ]);
  await withHome(async (home) => {
    const { lines } = await writeInto(home, edited);
    const [first, second] = lines
      .filter((line) => line.type === "compacted")
      .map((line) => line.payload);
    const history = (first?.replacement_history ?? []) as Record<string, unknown>[];

    expect(first?.message).toBe("New summary.");
    expect(history.map((item) => firstText(item)?.slice(0, 16))).toEqual([
      "<skills_instruct",
      "# AGENTS.md inst",
      "First question.",
      "New summary.",
    ]);
    expect(first?.replacement_history_metadata).toHaveLength(4);
    expect(second).toMatchObject({
      message: "Second summary.",
      window_number: 2,
      previous_window_id: "00000000-0000-4000-8000-0000000000a6",
    });
    expect(
      ((second?.replacement_history ?? []) as Record<string, unknown>[]).map((item) =>
        firstText(item)?.slice(0, 16),
      ),
    ).toEqual([
      "<skills_instruct",
      "# AGENTS.md inst",
      "First question.",
      "New summary.",
      "Second question.",
      "Second summary.",
    ]);
  });
});

test("fresh steps appended to a read rollout land after its trailing context lines, so its last step keeps its usage", async () => {
  const document = await read(join(FIXTURES, "text-turn.jsonl"));
  const appended = withSteps(document, (steps) => [
    ...steps,
    { source: "user", content: [{ type: "text", text: "One more." }] },
    {
      source: "agent",
      content: [{ type: "text", text: "Sure." }],
      metrics: { input_tokens: 5, output_tokens: 1 },
    },
  ]);
  await withHome(async (home) => {
    const { lines, path } = await writeInto(home, appended);
    const tail = lines
      .slice(-6)
      .map((line) => `${line.type}${line.payload.type ? `.${String(line.payload.type)}` : ""}`);
    const back = await read(path);

    expect(tail).toEqual([
      "event_msg.task_complete",
      "turn_context",
      "response_item.message",
      "response_item.message",
      "token_usage_record",
      "event_msg.token_count",
    ]);
    expect(back.trajectory.trajectories[0]?.steps[4]?.metrics?.response_id).toBe("resp_0001");
    expect(back.trajectory.trajectories[0]?.steps[6]?.metrics?.input_tokens).toBe(5);
  });
});

test("a fresh step prepended before the first kept step lands first, right after session_meta", async () => {
  const document = await read(join(FIXTURES, "text-turn.jsonl"));
  const prepended = withSteps(document, (steps) => [
    { source: "user", content: [{ type: "text", text: "Before anything." }] },
    ...steps,
  ]);
  await withHome(async (home) => {
    const { lines } = await writeInto(home, prepended);

    expect(lines.slice(0, 3).map((line) => line.type)).toEqual([
      "session_meta",
      "turn_context",
      "response_item",
    ]);
    expect(firstText(lines[2]?.payload)).toBe("Before anything.");
    expect(lines.map((line) => line.ordinal)).toEqual(lines.map((_line, index) => index));
  });
});

test("a fresh turn context and usage record name the trajectory's model, as the derivation does", async () => {
  const document = foreign("text-turn.atif.jsonl");
  const model = document.trajectory.trajectories[0]?.trajectory.agent.model?.name;
  await withHome(async (home) => {
    const { lines } = await writeInto(home, document);

    expect(model).toBeDefined();
    expect(lines.find((line) => line.type === "turn_context")?.payload.model).toBe(model);
    expect(lines.find((line) => line.type === "token_usage_record")?.payload.model).toBe(model);
  });
});

// The reader gives every call a marker at its item's place, so a call no marker names would come back with a
// marker the step never had: it is refused by its path, and the step less the call writes and reads back.
test("an agent step whose call has no marker in its content is refused by the call's path, and writes without it", async () => {
  const base = foreign("text-turn.atif.jsonl");
  const call = (id: string): Action => ({
    action_id: id,
    name: "shell",
    arguments: { command: "pwd" },
    output: [{ type: "text", text: "/tmp\n" }],
  });
  const document = withSteps(base, (steps) => [
    ...steps,
    {
      source: "agent",
      content: [
        { type: "text", text: "Checking." },
        { type: "action", action_id: "call-8" },
      ],
      actions: [call("call-8"), call("call-9")],
      metrics: { input_tokens: 3, output_tokens: 1 },
    },
  ]);
  const last = stepsOf(document).length - 1;
  await withHome(async (home) => {
    const error = await refusalOf(document, home);
    expect(error).toBeInstanceOf(UnsupportedFieldsError);
    expect((error as UnsupportedFieldsError).paths).toEqual([`steps[${last}].actions[1]`]);

    const reduced = {
      ...document,
      trajectory: withoutFields(document.trajectory, [`steps[${last}].actions[1]`]),
    };
    const written = await writeInto(home, reduced);
    const calls = items(written.lines).filter((item) => item.type === "function_call");
    expect(calls.map((item) => item.call_id)).toEqual(["call-8"]);
    expectReadsBackAs(await read(written.path), reduced);
  });
});

test("a fresh compaction carries the thread's first window and its last usage record, not the exemplar's blanks", async () => {
  const document = await read(join(FIXTURES, "compaction.jsonl"));
  const extended = withSteps(document, (steps) => [
    ...steps,
    { source: "system", compaction: { summary: "Second summary." } },
  ]);
  await withHome(async (home) => {
    const { lines } = await writeInto(home, extended);
    const fresh = lines.filter((line) => line.type === "compacted").at(-1)?.payload;

    expect(fresh).toMatchObject({
      first_window_id: "00000000-0000-4000-8000-0000000000a5",
      latest_token_usage_record: { response_id: "resp_0003" },
    });
    // Codex replays a compaction only with resume metadata it can read: the thread's id in its typed field, no
    // running turn when nothing follows, the model of the turn before; and no retained context of the probe's.
    expect(fresh).toMatchObject({
      resume_metadata: {
        dynamic_tools: { thread_id: "00000000-0000-4000-8000-000000000005", tools: [] },
        last_started_turn_id: null,
        turn_attribution: null,
        previous_turn_settings: { model: "example-model" },
      },
      retained_context: null,
    });
  });
  // With a turn after it, the turn that was running is the one the turn context after the line opens.
  const continued = withSteps(extended, (steps) => [
    ...steps,
    { source: "user", content: [{ type: "text", text: "Go on." }] },
  ]);
  await withHome(async (home) => {
    const { lines } = await writeInto(home, continued);
    const at = lines.findLastIndex((line) => line.type === "compacted");
    const turn = lines.slice(at + 1).find((line) => line.type === "turn_context")?.payload.turn_id;

    expect(typeof turn).toBe("string");
    expect(lines[at]?.payload.resume_metadata).toMatchObject({
      last_started_turn_id: turn,
      turn_attribution: { turn_id: turn, root_turn_id: turn, turn_trigger: "exec" },
    });
  });
});

// Codex seeds its token info on resume from the last token_count event and compacts past its count, so each fresh
// response's usage record is followed by one carrying that usage as the last and the thread total so far.
test("a fresh response's usage record is followed by a token_count event with its usage, the thread total, and the exemplar's window", async () => {
  const document = withModel(foreign("compaction-step.atif.jsonl"), "example-model");
  await withHome(async (home) => {
    const { lines } = await writeInto(home, document);
    const pairs = lines.flatMap((line, index) =>
      line.type === "token_usage_record" ? [[line, lines[index + 1]] as const] : [],
    );

    expect(pairs.length).toBeGreaterThan(0);
    for (const [record, next] of pairs) {
      expect(next?.type).toBe("event_msg");
      expect(next?.payload).toMatchObject({
        type: "token_count",
        info: {
          last_token_usage: record.payload.usage,
          total_token_usage: record.payload.thread_token_usage,
          model_context_window: 258400,
        },
      });
    }
  });
});

test("a profile whose exemplars came from exemplars() over hand-authored rollouts writes a foreign trajectory that reads back", async () => {
  const profile = {
    ...PROFILE,
    exemplars: await exemplars({
      sessionId: "",
      paths: ROLLOUTS.map((name) => join(FIXTURES, name)),
    }),
  };
  const document = withModel(foreign("tool-action.atif.jsonl"), "example-model");
  await withHome(async (home) => {
    const written = await writeInto(home, document, WORKSPACE, profile);

    expectReadsBackAs(await read(written.path), document);
  });
});

// Every turn context and usage record names a model, and neither the exemplar's nor a kept context's stands in
// for the document's: a read rollout whose agent and steps all lost their model is refused too, before anything
// is written, since its kept turn contexts would otherwise keep the model as read.
test("a trajectory naming no model anywhere is refused before anything is written, kept turn contexts included, and the exemplar's model never stands in", async () => {
  const document = foreign("tool-action.atif.jsonl");
  const NO_MODEL =
    "the rollout names a model on every turn context and usage record, and neither a step nor the trajectory names one";
  const read = await readFixtureDocument("second-turn.jsonl");
  const [root] = read.trajectory.trajectories;
  if (root === undefined) throw new Error("no trajectory");
  const { model: _agentModel, ...agent } = root.trajectory.agent;
  const modelless = withSteps(
    {
      ...read,
      trajectory: {
        ...read.trajectory,
        trajectories: [{ ...root, trajectory: { ...root.trajectory, agent } }],
      },
    },
    (steps) => steps.map((step) => without(step, "model")),
  );
  await withHome(async (home) => {
    // No drop makes such a document writable, so the writer raises the shared unwritable error, not a refusal.
    for (const unwritable of [document, modelless]) {
      const error = await write(unwritable, PROFILE, { home, workspace: WORKSPACE }).then(
        () => undefined,
        (thrown: unknown) => thrown,
      );
      expect(error).toBeInstanceOf(UnwritableDocumentError);
      expect(
        (error as Error).message.startsWith(`codex cannot write agent.model: ${NO_MODEL}`),
      ).toBe(true);
    }
    expect(readdirSync(home)).toEqual([]);

    const { lines } = await writeInto(home, withModel(document, "given-model"));
    const models = lines
      .filter((line) => line.type === "turn_context" || line.type === "token_usage_record")
      .map((line) => line.payload.model);
    expect(models.length).toBeGreaterThan(1);
    expect(new Set(models)).toEqual(new Set(["given-model"]));
  });
});

test("an action output part the store has no form for is refused by its path, not dropped; the only part, the output list goes whole with it folded under", async () => {
  const document = withSteps(foreign("text-turn.atif.jsonl"), (steps) => [
    ...steps,
    {
      source: "agent",
      content: [{ type: "action", action_id: "call-7" }],
      actions: [
        {
          action_id: "call-7",
          name: "shell",
          arguments: { command: "x" },
          output: [{ type: "data", data: { ok: true } }],
        },
      ],
    },
  ]);
  await withHome(async (home) => {
    const error = await refusalOf(document, home);

    expect(error).toBeInstanceOf(UnsupportedFieldsError);
    expect((error as UnsupportedFieldsError).fields).toEqual([
      {
        path: "steps[2].actions[0].output",
        why: "none of it would stand, so it goes whole; [0]: a tool output holds text and images alone",
      },
    ]);
  });
});

// The derivation builds items without the walk, so the builder's own guard says what the walk would have refused
// instead of writing an empty input in the call's place.
test("a retained custom call whose input is no string is refused by the item builder when the derivation reaches it without the walk", async () => {
  const document = await read(join(FIXTURES, "reasoning-and-custom-tool.jsonl"));
  const edited = withSteps(document, (steps) =>
    steps.map((step) => ({
      ...step,
      actions: step.actions?.map((action) =>
        extensionOf<ActionExtension>(action)?.item === undefined
          ? action
          : { ...action, arguments: { input: { x: 1 } } },
      ),
    })),
  );

  expect(() => deriveRequest(edited, PROFILE, NEXT_TURN, PLACEMENT, RECORDED)).toThrow(
    "has no string input, which the walk refuses before anything is built",
  );
});

test("a fresh user inserted before a kept response renumbers the kept compaction's history after it, with no number twice", async () => {
  const document = await read(join(FIXTURES, "compaction.jsonl"));
  const inserted = withSteps(document, (steps) => [
    ...steps.slice(0, 4),
    { source: "user", content: [{ type: "text", text: "Inserted." }] },
    ...steps.slice(4),
  ]);
  await withHome(async (home) => {
    const { lines } = await writeInto(home, inserted);
    const numbers = lines
      .filter((line) => line.type === "response_item")
      .map((line) => (line.metadata as { history_sequence: number }).history_sequence);
    const compacted = lines.find((line) => line.type === "compacted")?.payload;
    const history = (compacted?.replacement_history_metadata ?? []) as {
      history_sequence: number;
    }[];

    expect(numbers).toEqual([1, 2, 3, 4, 5, 6, 8, 9]);
    expect(history.map((entry) => entry.history_sequence)).toEqual([2, 3, 4, 5, 7]);
  });
});

test("a fresh turn prepended to a kept rollout lands whole before the first kept line, its usage under its own turn", async () => {
  const document = await read(join(FIXTURES, "text-turn.jsonl"));
  const prepended = withSteps(document, (steps) => [
    { source: "user", content: [{ type: "text", text: "Before anything." }] },
    {
      source: "agent",
      content: [{ type: "text", text: "Early." }],
      metrics: { input_tokens: 3, output_tokens: 1 },
    },
    ...steps,
  ]);
  await withHome(async (home) => {
    const { lines } = await writeInto(home, prepended);
    const head = lines.slice(0, 6);
    const turnId = head[1]?.payload.turn_id;

    expect(head.map((line) => line.type)).toEqual([
      "session_meta",
      "turn_context",
      "response_item",
      "response_item",
      "token_usage_record",
      "event_msg",
    ]);
    expect(head[4]?.payload).toMatchObject({ turn_id: turnId, root_turn_id: turnId });
    expect(lines[6]?.payload.type).toBe("task_started");
  });
});

test("a fresh agent step inside a kept turn takes that turn's id on its usage record, not the last turn's", async () => {
  const document = await read(join(FIXTURES, "second-turn.jsonl"));
  const inserted = withSteps(document, (steps) => [
    ...steps.slice(0, 5),
    {
      source: "agent",
      content: [{ type: "text", text: "More on the first." }],
      metrics: { input_tokens: 7, output_tokens: 1 },
    },
    ...steps.slice(5),
  ]);
  await withHome(async (home) => {
    const { lines } = await writeInto(home, inserted);
    const fresh = lines
      .filter((line) => line.type === "token_usage_record")
      .map((line) => line.payload)[1];

    expect(fresh).toMatchObject({
      usage: { input_tokens: 7 },
      turn_id: "00000000-0000-4000-8000-0000000000b4",
      root_turn_id: "00000000-0000-4000-8000-0000000000b4",
      turn_token_usage: { input_tokens: 57, output_tokens: 4 },
      thread_token_usage: { input_tokens: 57, output_tokens: 4 },
    });
  });
});

test("a fresh compaction inserted before a kept one takes the chain's first place, and the kept one follows it", async () => {
  const document = await read(join(FIXTURES, "compaction.jsonl"));
  const inserted = withSteps(document, (steps) => [
    ...steps.slice(0, 5),
    { source: "system", compaction: { summary: "Early summary." } },
    ...steps.slice(5),
  ]);
  await withHome(async (home) => {
    const { lines } = await writeInto(home, inserted);
    const [early, kept] = lines
      .filter((line) => line.type === "compacted")
      .map((line) => line.payload);

    expect(early).toMatchObject({
      window_number: 1,
      first_window_id: "00000000-0000-4000-8000-0000000000a5",
      previous_window_id: "00000000-0000-4000-8000-0000000000a5",
    });
    expect(kept).toMatchObject({
      window_number: 2,
      first_window_id: "00000000-0000-4000-8000-0000000000a5",
      previous_window_id: early?.window_id,
      window_id: "00000000-0000-4000-8000-0000000000a6",
    });
  });
});

// The differential: every edit the ATIF step shape allows, applied alone to every fixture at every place it
// applies, and after each: the file holds the invariants, from(to(x)) is x as edited within what the store holds,
// and the next-turn request derives the same from the edited document and from the file read back (or both refuse
// by the same documented name). The edits are the vocabulary below, by family; a family is held to yield cases
// for every fixture that has the shape it edits.
const EDITED_PIXEL = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]);
const DOT_PNG = new Uint8Array(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
    "base64",
  ),
);
const DOT_PNG_URL = `data:image/png;base64,${Buffer.from(DOT_PNG).toString("base64")}`;
const METRIC_COUNTS = [
  "input_tokens",
  "output_tokens",
  "cache_read_tokens",
  "cache_write_tokens",
  "reasoning_tokens",
] as const;

interface Case {
  readonly name: string;
  readonly document: SessionDocument;
  /** The paths the writer must refuse, stated outright; the compound cases say theirs, the rest ask the model. */
  readonly refused?: readonly string[];
}

/** The document with one more blob, for a part whose source the edit points at it. */
function withPixel(document: SessionDocument): {
  readonly document: SessionDocument;
  readonly source: MediaSource;
} {
  const digest = sha256Urn(EDITED_PIXEL);
  const blobs = new Map(document.blobs);
  blobs.set(digest, EDITED_PIXEL);

  return {
    document: { ...document, blobs },
    source: { digest, media_type: "image/png", size_bytes: EDITED_PIXEL.byteLength },
  };
}

function replacedPart<P extends ContentPart>(
  document: SessionDocument,
  part: P,
): { readonly part: P; readonly document: SessionDocument } | undefined {
  if (part.type === "text") return { part: { ...part, text: "Edited text." }, document };
  if (part.type === "reasoning") {
    return {
      part: { ...part, reasoning: { ...part.reasoning, text: "Edited reasoning." } },
      document,
    };
  }

  if (part.type !== "image") return undefined;

  const pixel = withPixel(document);

  return { part: { ...part, source: pixel.source }, document: pixel.document };
}

/** An image part with its media type alone changed, the bytes as they were. */
function retypedPart(part: ContentPart): ContentPart | undefined {
  if (part.type !== "image") return undefined;

  return { ...part, source: { ...part.source, media_type: "image/jpeg" } };
}

/** A base-instructions part edited: the step is the source, so the mirror on the agent goes with it. */
function withoutMirror(document: SessionDocument, part: ContentPart): SessionDocument {
  if (extensionOf<PartExtension>(part)?.injected?.kind !== "base_instructions") return document;

  const [root, ...rest] = document.trajectory.trajectories;
  if (root === undefined) throw new Error("no trajectory");

  const { system_instructions: _mirror, ...agent } = root.trajectory.agent;

  return {
    ...document,
    trajectory: {
      ...document.trajectory,
      trajectories: [{ ...root, trajectory: { ...root.trajectory, agent } }, ...rest],
    },
  };
}

// The sources a step can be flipped to alone: a person's and the harness's step to the other; an agent step
// without actions to the person's (its calls have no place in a user message).
function sourceFlips(step: Step): Step["source"][] {
  if (step.source !== "agent") return [step.source === "user" ? "system" : "user"];

  return (step.actions ?? []).length === 0 ? ["user"] : [];
}

function scalarCases(document: SessionDocument, at: number, step: Step): Case[] {
  const set = (name: string, edit: Edit): Case => ({
    name: `step ${at}: set ${name}`,
    document: replacing(document, at, edit),
  });
  const drop = (key: Exclude<keyof Step, "source">): Case[] =>
    step[key] === undefined
      ? []
      : [
          {
            name: `step ${at}: delete ${key}`,
            document: replacing(document, at, (s) => without(s, key)),
          },
        ];

  const sources = sourceFlips(step);

  return [
    ...sources.map((source) => set(`source to ${source}`, (s) => ({ ...s, source }))),
    set("start_time", (s) => ({ ...s, start_time: "2026-03-05T01:00:00.000Z" })),
    ...drop("start_time"),
    set("end_time", (s) => ({ ...s, end_time: "2026-03-05T01:00:09.000Z" })),
    ...drop("end_time"),
    set("model", (s) => ({ ...s, model: { name: "other-model" } })),
    ...drop("model"),
    set("stop_reason", (s) => ({ ...s, stop_reason: "end_turn" })),
    ...drop("stop_reason"),
    set("error", (s) => ({ ...s, error: { message: "it broke" } })),
    ...drop("error"),
  ];
}

function metricsCases(document: SessionDocument, at: number, step: Step): Case[] {
  const metrics = step.metrics;
  if (metrics === undefined) {
    return [
      {
        name: `step ${at}: set metrics`,
        document: replacing(document, at, (s) => ({
          ...s,
          metrics: { input_tokens: 5, output_tokens: 2 },
        })),
      },
    ];
  }

  const field = (key: keyof typeof metrics, value: number | string): Case[] => [
    {
      name: `step ${at}: set metrics.${key}`,
      document: replacing(document, at, (s) => ({ ...s, metrics: { ...s.metrics, [key]: value } })),
    },
    ...(metrics[key] === undefined
      ? []
      : [
          {
            name: `step ${at}: delete metrics.${key}`,
            document: replacing(document, at, (s) => {
              const { [key]: _dropped, ...rest } = s.metrics ?? {};

              return { ...s, metrics: rest };
            }),
          },
        ]),
  ];

  return [
    ...METRIC_COUNTS.flatMap((key) => field(key, 77)),
    ...field("response_id", "resp_edited"),
    {
      name: `step ${at}: delete metrics`,
      document: replacing(document, at, (s) => without(s, "metrics")),
    },
  ];
}

function partCases(document: SessionDocument, at: number, step: Step): Case[] {
  const parts = step.content ?? [];
  if (step.compaction !== undefined) return [];

  const replaced = parts.flatMap((part, j) => {
    const edit = replacedPart(document, part);
    if (edit === undefined) return [];

    return [
      {
        name: `step ${at}: replace part ${j}'s ${part.type === "image" ? "source" : "text"}`,
        document: replacing(withoutMirror(edit.document, part), at, (s) => ({
          ...s,
          content: (s.content ?? []).map((own, index) => (index === j ? edit.part : own)),
        })),
      },
    ];
  });
  const retyped = parts.flatMap((part, j) => {
    const edit = retypedPart(part);

    return edit === undefined
      ? []
      : [
          {
            name: `step ${at}: replace part ${j}'s media type`,
            document: replacing(document, at, (s) => ({
              ...s,
              content: (s.content ?? []).map((own, index) => (index === j ? edit : own)),
            })),
          },
        ];
  });
  const [first] = parts;
  const freshContent =
    parts.length === 0
      ? []
      : [
          {
            name: `step ${at}: replace the content with a fresh part`,
            document: replacing(withoutMirror(document, first as ContentPart), at, (s) => ({
              ...s,
              content: [{ type: "text", text: "Fresh content." }],
            })),
          },
        ];

  return [
    ...replaced,
    ...retyped,
    ...freshContent,
    ...(parts.length < 2
      ? []
      : [
          {
            name: `step ${at}: reverse the parts`,
            document: replacing(document, at, (s) => ({
              ...s,
              content: [...(s.content ?? [])].reverse(),
            })),
          },
        ]),
    ...(first === undefined
      ? []
      : [
          {
            name: `step ${at}: remove the first part`,
            document: replacing(withoutMirror(document, first), at, (s) => ({
              ...s,
              content: (s.content ?? []).slice(1),
            })),
          },
        ]),
    {
      name: `step ${at}: append a part`,
      document: replacing(document, at, (s) => ({
        ...s,
        content: [...(s.content ?? []), { type: "text", text: "Appended." }],
      })),
    },
  ];
}

function actionCases(document: SessionDocument, at: number, step: Step): Case[] {
  const actions = step.compaction === undefined ? (step.actions ?? []) : [];
  const action = (
    k: number,
    name: string,
    edit: (own: Action) => Action,
    doc = document,
  ): Case => ({
    name: `step ${at}: action ${k}: ${name}`,
    document: replacing(doc, at, (s) => ({
      ...s,
      actions: (s.actions ?? []).map((own, index) => (index === k ? edit(own) : own)),
    })),
  });

  const renamed = (k: number): Case => ({
    name: `step ${at}: action ${k}: rename the action`,
    document: replacing(document, at, (s) => {
      const id = s.actions?.[k]?.action_id;

      return {
        ...s,
        content: (s.content ?? []).map((part) =>
          part.type === "action" && part.action_id === id
            ? { ...part, action_id: `${id}-renamed` }
            : part,
        ),
        actions: (s.actions ?? []).map((a, index) =>
          index === k ? { ...a, action_id: `${id}-renamed` } : a,
        ),
      };
    }),
  });

  return actions.flatMap((own, k) => [
    renamed(k),
    action(k, "rename the tool", (a) => ({ ...a, name: `${a.name}_renamed` })),
    ...(own.output === undefined
      ? []
      : [
          action(k, "remove the output", (a) => {
            const { output: _output, ...rest } = a;

            return rest;
          }),
        ]),
    action(k, "edit the arguments", (a): Action => {
      const input = a.arguments?.input;

      return typeof input === "string"
        ? { ...a, arguments: { input: `${input}\nedited` } }
        : { ...a, arguments: { ...a.arguments, edited: true } };
    }),
    ...(own.output ?? []).flatMap((part, m) => {
      const edit = replacedPart(document, part);
      if (edit === undefined) return [];

      return [
        action(
          k,
          `replace output part ${m}`,
          (a) => ({
            ...a,
            output: (a.output ?? []).map((p, index) => (index === m ? edit.part : p)),
          }),
          edit.document,
        ),
      ];
    }),
  ]);
}

function listCases(document: SessionDocument, count: number): Case[] {
  const inserted: readonly (readonly [string, Step])[] = [
    [
      "a user step",
      {
        source: "user",
        content: [{ type: "text", text: "Inserted." }],
        start_time: "2026-03-04T23:00:00.000Z",
        end_time: "2026-03-04T23:00:00.000Z",
      },
    ],
    [
      "an agent step with metrics",
      {
        source: "agent",
        content: [{ type: "text", text: "Answered." }],
        metrics: { input_tokens: 11, output_tokens: 3 },
        start_time: "2026-03-04T23:00:01.000Z",
        end_time: "2026-03-04T23:00:01.000Z",
      },
    ],
    [
      "an agent step without metrics",
      {
        source: "agent",
        content: [{ type: "text", text: "Uncounted." }],
        start_time: "2026-03-04T23:00:01.000Z",
        end_time: "2026-03-04T23:00:01.000Z",
      },
    ],
    [
      "a compaction",
      {
        source: "system",
        compaction: { summary: "Inserted summary." },
        start_time: "2026-03-04T23:00:02.000Z",
        end_time: "2026-03-04T23:00:02.000Z",
      },
    ],
    [
      "a system step carrying the AGENTS.md removal notice, a block whose heading names no directory",
      {
        source: "system",
        content: [{ type: "text", text: AGENTS_REMOVAL }],
        start_time: "2026-03-04T23:00:03.000Z",
        end_time: "2026-03-04T23:00:03.000Z",
      },
    ],
    [
      "a system step carrying an AGENTS.md block whose heading names the directory",
      {
        source: "system",
        content: [
          {
            type: "text",
            text: `${AGENTS_DIRECTORY_HEADING}/home/example/project${INSTRUCTIONS_TAG}# Project\n\nBe brief.\n</INSTRUCTIONS>`,
          },
        ],
        start_time: "2026-03-04T23:00:04.000Z",
        end_time: "2026-03-04T23:00:04.000Z",
      },
    ],
    // A heading that goes on past Codex's two forms is a person's text, whichever side it comes from.
    [
      "a user step whose text opens with the AGENTS.md heading and goes on",
      {
        source: "user",
        content: [{ type: "text", text: AGENTS_CHECKLIST }],
        start_time: "2026-03-04T23:00:05.000Z",
        end_time: "2026-03-04T23:00:05.000Z",
      },
    ],
    [
      "a system step whose text opens with the AGENTS.md heading and goes on",
      {
        source: "system",
        content: [{ type: "text", text: AGENTS_CHECKLIST }],
        start_time: "2026-03-04T23:00:06.000Z",
        end_time: "2026-03-04T23:00:06.000Z",
      },
    ],
  ];

  return [
    ...Array.from({ length: count }, (_value, at) => ({
      name: `remove step ${at}`,
      document: withSteps(document, (steps) => steps.filter((_step, index) => index !== at)),
    })),
    ...Array.from({ length: Math.max(0, count - 1) }, (_value, at) => ({
      name: `remove steps ${at} and ${at + 1}`,
      document: withSteps(document, (steps) =>
        steps.filter((_step, index) => index !== at && index !== at + 1),
      ),
    })),
    ...Array.from({ length: Math.max(0, count - 1) }, (_value, at) => ({
      name: `swap steps ${at} and ${at + 1}`,
      document: withSteps(document, (steps) =>
        steps.map((step, index) => {
          if (index === at) return steps[at + 1] ?? step;

          return index === at + 1 ? (steps[at] ?? step) : step;
        }),
      ),
    })),
    ...Array.from({ length: count + 1 }, (_value, at) =>
      inserted.map(([what, step]) => ({
        name: `insert ${what} before ${at}`,
        document: inserting(document, at, step),
      })),
    ).flat(),
  ];
}

function withRoot(
  document: SessionDocument,
  edit: (root: TrajectoryWithSteps) => TrajectoryWithSteps,
): SessionDocument {
  const [root, ...rest] = document.trajectory.trajectories;
  if (root === undefined) throw new Error("no trajectory");

  return {
    ...document,
    trajectory: { ...document.trajectory, trajectories: [edit(root), ...rest] },
  };
}

// The trajectory's own fields and the agent's, each optional one deleted alone, the base instructions deleted
// as a whole (the part and the mirror; the step and the mirror), and the kept rollout extension dropped.
function trajectoryCases(document: SessionDocument): Case[] {
  const [root] = document.trajectory.trajectories;
  if (root === undefined) return [];

  const { trajectory } = root;
  const baseAt = root.steps.findIndex((step) =>
    (step.content ?? []).some(
      (part) => extensionOf<PartExtension>(part)?.injected?.kind === "base_instructions",
    ),
  );
  const withoutMirrorOf = (doc: SessionDocument) =>
    withRoot(doc, (own) => {
      const { system_instructions: _mirror, ...agent } = own.trajectory.agent;

      return { ...own, trajectory: { ...own.trajectory, agent } };
    });
  const fields = Object.keys(trajectory).filter((key) => key !== "agent" && key !== "extensions");
  const agentFields = Object.keys(trajectory.agent);
  const withRecord = (record: ExtensionRecord): SessionDocument => ({
    ...document,
    trajectory: {
      ...document.trajectory,
      extensions: [...document.trajectory.extensions, record],
    },
  });

  return [
    ...fields.map((key) => ({
      name: `trajectory: delete ${key}`,
      document: withRoot(document, (own) => {
        const { [key]: _dropped, ...rest } = own.trajectory as unknown as Record<string, unknown>;

        return { ...own, trajectory: rest as unknown as TrajectoryWithSteps["trajectory"] };
      }),
    })),
    {
      name: "trajectory: set trajectory_id",
      document: ((renamed: SessionDocument) => ({
        ...renamed,
        trajectory: {
          ...renamed.trajectory,
          extensions: renamed.trajectory.extensions.map((entry) =>
            entry.trajectory_id === root.trajectory_id
              ? { ...entry, trajectory_id: "00000000-0000-4000-8000-00000000ffff" }
              : entry,
          ),
        },
      }))(
        withRoot(document, (own) => ({
          ...own,
          trajectory_id: "00000000-0000-4000-8000-00000000ffff",
        })),
      ),
    },
    ...agentFields.map((key) => ({
      name: `agent: delete ${key}`,
      document: withRoot(document, (own) => {
        const { [key]: _dropped, ...agent } = own.trajectory.agent as unknown as Record<
          string,
          unknown
        >;

        return {
          ...own,
          trajectory: {
            ...own.trajectory,
            agent: agent as unknown as TrajectoryWithSteps["trajectory"]["agent"],
          },
        };
      }),
    })),
    {
      name: "agent: set model",
      document: withRoot(document, (own) => ({
        ...own,
        trajectory: {
          ...own.trajectory,
          agent: { ...own.trajectory.agent, model: { name: "other-model" } },
        },
      })),
    },
    // With a base step, the mirror goes; without one, the text is the base instructions.
    {
      name: "agent: set system_instructions",
      document: withRoot(document, (own) => ({
        ...own,
        trajectory: {
          ...own.trajectory,
          agent: { ...own.trajectory.agent, system_instructions: "Other instructions." },
        },
      })),
      ...(baseAt === -1 ? {} : { refused: ["agent.system_instructions"] }),
    },
    ...(baseAt === -1
      ? []
      : [
          {
            name: "trajectory: delete the base instructions (the part and the mirror)",
            document: withoutMirrorOf(replacing(document, baseAt, (s) => ({ ...s, content: [] }))),
          },
          {
            name: "trajectory: delete the base instructions (the step and the mirror)",
            document: withoutMirrorOf(
              withSteps(document, (steps) => steps.filter((_step, index) => index !== baseAt)),
            ),
          },
        ]),
    {
      name: "trajectory: drop the kept rollout extension",
      document: { ...document, trajectory: { ...document.trajectory, extensions: [] } },
    },
    {
      name: "document: add an extension on the header",
      document: {
        ...document,
        trajectory: {
          ...document.trajectory,
          meta: { ...document.trajectory.meta, extensions: { "com.example.other": { x: 1 } } },
        },
      },
    },
    {
      name: "document: add an extension record under another namespace",
      document: withRecord({
        type: "extension",
        trajectory_id: root.trajectory_id,
        extension: { namespace: "com.example.other", data: { x: 1 } },
      }),
    },
    {
      name: "document: add verbatim's record for a trajectory the document does not hold",
      document: withRecord({
        type: "extension",
        trajectory_id: "elsewhere",
        extension: { namespace: VERBATIM_EXTENSION_NAMESPACE, data: { rollout: {} } },
      }),
    },
    {
      name: "document: add a second rollout record for the root, which the writer does not read",
      document: withRecord({
        type: "extension",
        trajectory_id: root.trajectory_id,
        extension: { namespace: VERBATIM_EXTENSION_NAMESPACE, data: { rollout: {} } },
      }),
      refused: [`extensions[${document.trajectory.extensions.length}]`],
    },
  ];
}

// The ATIF schema drives a family of its own: every optional property of a step, an action, the trajectory,
// and the agent, and every leaf of the objects the store holds in part (metrics, model, compaction), set to a
// schema-shaped value and deleted alone, whether or not a fixture carries it. ATIF_FIELDS classifies each as
// carried (the projection compares it), refused (the writer names it by path, GAPS `atif-fields` lists it), or
// the store's own (read back as the store has it, whatever the document said: an identity, a lineage index, a
// flag the output derives); the tests below hold the table to the schema, the projection, and GAPS both ways.

function getAt(record: unknown, keys: readonly string[]): unknown {
  return keys.reduce<unknown>(
    (value, key) =>
      typeof value === "object" && value !== null
        ? (value as Record<string, unknown>)[key]
        : undefined,
    record,
  );
}

/** The record with the value at `keys` set, or deleted when `value` is undefined. */
function setAt(
  record: JsonObject,
  keys: readonly string[],
  value: JsonValue | undefined,
): JsonObject {
  const [head, ...rest] = keys;
  if (head === undefined) return record;
  if (rest.length === 0) {
    const { [head]: _dropped, ...kept } = record;

    return value === undefined ? kept : { ...kept, [head]: value };
  }

  const inner = record[head];

  return { ...record, [head]: setAt(isJsonObject(inner) ? inner : {}, rest, value) };
}

/** A document edited at one path of one shape: the step at `at`, its first action, the trajectory, or the agent. */
function editedAt(
  document: SessionDocument,
  shape: AtifShape,
  at: number,
  keys: readonly string[],
  value: JsonValue | undefined,
): SessionDocument {
  if (shape === "trajectory") {
    return withRoot(document, (own) => ({
      ...own,
      trajectory: setAt(
        own.trajectory as unknown as JsonObject,
        keys,
        value,
      ) as unknown as typeof own.trajectory,
    }));
  }

  if (shape === "agent") {
    return withRoot(document, (own) => ({
      ...own,
      trajectory: {
        ...own.trajectory,
        agent: setAt(
          own.trajectory.agent as unknown as JsonObject,
          keys,
          value,
        ) as unknown as typeof own.trajectory.agent,
      },
    }));
  }

  if (shape === "action") {
    return replacing(document, at, (step) => ({
      ...step,
      actions: (step.actions ?? []).map((action, index) =>
        index === 0
          ? (setAt(action as unknown as JsonObject, keys, value) as unknown as Action)
          : action,
      ),
    }));
  }

  return replacing(
    document,
    at,
    (step) => setAt(step as unknown as JsonObject, keys, value) as unknown as Step,
  );
}

/** Where a shape's paths are edited in a fixture, and which of those sites take a set (a step's two positions). */
interface AtifSites {
  readonly all: readonly number[];
  readonly set: readonly number[];
}

// A step path is set on the last agent step and the first user step and deleted on every step that has it; an
// action path on the first action of the first step with one; the trajectory's and the agent's once.
function atifSites(steps: readonly Step[], shape: AtifShape, keys: readonly string[]): AtifSites {
  if (shape === "trajectory" || shape === "agent") return { all: [0], set: [0] };
  if (shape === "action") {
    const acting = steps.findIndex((step) => (step.actions?.length ?? 0) > 0);

    return acting === -1 ? { all: [], set: [] } : { all: [acting], set: [acting] };
  }

  const positions = [
    steps.findLastIndex((step) => step.source === "agent"),
    steps.findIndex((step) => step.source === "user"),
  ].filter((index) => index !== -1);
  const holding = steps.flatMap((step, at) => (getAt(step, keys) === undefined ? [] : [at]));

  return { all: [...new Set([...positions, ...holding])], set: positions };
}

function atifHolder(document: SessionDocument, shape: AtifShape, at: number): unknown {
  const [root] = document.trajectory.trajectories;
  if (shape === "trajectory") return root?.trajectory;
  if (shape === "agent") return root?.trajectory.agent;

  const step = stepsOf(document)[at];

  return shape === "action" ? step?.actions?.[0] : step;
}

function atifCases(document: SessionDocument): Case[] {
  const steps = stepsOf(document);
  const cases: Case[] = [];
  for (const { path, shape, keys, node, from } of atifPaths()) {
    const sites = atifSites(steps, shape, keys);
    for (const at of sites.all) {
      const where = shape === "trajectory" || shape === "agent" ? path : `step ${at}: ${path}`;
      if (sites.set.includes(at)) {
        const value = shaped(node, from);
        cases.push({ name: `set ${where}`, document: editedAt(document, shape, at, keys, value) });
      }

      if (getAt(atifHolder(document, shape, at), keys) !== undefined) {
        cases.push({
          name: `delete ${where}`,
          document: editedAt(document, shape, at, keys, undefined),
        });
      }
    }
  }

  return cases;
}

// The projection compares exactly the carried paths: its keys, mapped to the table's paths, are the carried set.
const HELD_TO_PATH: Readonly<Record<string, string>> = {
  content: "step.content",
  actions: "step.actions",
  compaction: "step.compaction.summary",
  "metrics.input_tokens": "step.metrics.input_tokens",
  "metrics.output_tokens": "step.metrics.output_tokens",
  "metrics.cache_read_tokens": "step.metrics.cache_read_tokens",
  "metrics.cache_write_tokens": "step.metrics.cache_write_tokens",
  "metrics.reasoning_tokens": "step.metrics.reasoning_tokens",
  "metrics.response_id": "step.metrics.response_id",
  "metrics.model": "step.model.name",
  start_time: "step.start_time",
  end_time: "step.end_time",
  "actions.arguments": "action.arguments",
  "actions.output": "action.output",
  "actions.errored": "action.errored",
  "actions.start_time": "action.start_time",
  "actions.end_time": "action.end_time",
  "trajectory.start_time": "trajectory.start_time",
  "trajectory.model": "agent.model.name",
  "trajectory.provider": "agent.model.provider",
  "trajectory.system_instructions": "agent.system_instructions",
};

// The header's derived paths (`status`, `final_metrics`) are compared by the derivation, the action's flag (derived
// from its output) by the projection, since the read-back shows it.
test("the projection compares every carried path, the action's derived flag, and no other", () => {
  const { node: stepNode, from: stepFrom } = definition(ATIF_SHAPES.step.ref, RECORD_SCHEMA);
  const full = {
    ...(shaped(stepNode, stepFrom) as JsonObject),
    source: "agent",
  } as unknown as Step;
  const { compaction: _compaction, ...response } = full;
  const projected = held("expected", response, response, { model: undefined, blobs: new Map() });
  const metrics = Object.keys(projected.metrics as JsonObject).map((key) => `metrics.${key}`);
  const actions = Object.keys((projected.actions as JsonObject[])[0] ?? {})
    .filter((key) => key !== "action_id" && key !== "name")
    .map((key) => `actions.${key}`);
  const top = Object.keys(projected).filter((key) => key !== "source" && key !== "metrics");
  const bare = {
    trajectory_id: "",
    trajectory: { agent: { name: "x" } },
    steps: [],
  } as unknown as TrajectoryWithSteps;
  const trajectory = Object.keys(heldTrajectory("expected", bare, bare, undefined))
    .filter((key) => key !== "trajectory_id")
    .map((key) => `trajectory.${key}`);
  // The extensions keys compare that nothing under a namespace the walk refuses survives a write, and that the
  // reader's own record stands where it writes one; they map to no carried field.
  const compared = [...top, ...metrics, ...actions, ...trajectory]
    .filter((key) => !key.endsWith("extensions"))
    .map((key) => {
      const path = HELD_TO_PATH[key];
      if (path === undefined)
        throw new Error(`the projection compares ${key}, which maps to no ATIF path`);

      return path;
    });
  // The projection compares the editable paths; a carried leaf under one (a part's text) rides in its holder.
  const editable = new Set(atifPaths().map((entry) => entry.path));
  const carried = Object.entries(ATIF_FIELDS)
    .filter(
      ([path, kind]) => editable.has(path) && (kind === "carried" || path === "action.errored"),
    )
    .map(([path]) => path);

  expect(compared.toSorted()).toEqual(carried.toSorted());
});

// Shapes where two rules meet on one step, or a rule meets a part, each inserted after the first step, so the
// one-pass contract is pinned on compound documents: a compaction on a person's step that also counts tokens; a
// failed one-text output behind a part the output has no form for, the flag said both ways; a person's step with
// actions and a marker naming none of them; a reasoning part on a person's step; a zero cache count; an image by
// URL with a type and a size; a custom call's arguments past its input, on the fixture that retains one.
function kindCases(document: SessionDocument): Case[] {
  const exited = { type: "text", text: "Process exited with code 1" } as const;
  const data = { type: "data", data: { ok: false } } as const;
  const failing = (errored: boolean): Step => ({
    source: "agent",
    content: [{ type: "action", action_id: "call-k" }],
    actions: [
      {
        action_id: "call-k",
        name: "shell",
        arguments: { command: "x" },
        errored,
        output: [exited, data],
      },
    ],
    metrics: { input_tokens: 3, output_tokens: 1 },
  });
  const custom = stepsOf(document).findIndex((step) =>
    (step.actions ?? []).some((action) => {
      const index = extensionOf<ActionExtension>(action)?.item;
      const kept =
        index === undefined ? undefined : extensionOf<StepExtension>(step)?.items?.[index];

      return kept?.item.type === "custom_tool_call";
    }),
  );
  const at = (name: string, step: Step, refused?: string[], from = document): Case => ({
    name,
    document: inserting(from, 1, step),
    ...(refused === undefined ? {} : { refused }),
  });
  const pixel = withPixel(document);
  // A text beside the image keeps the step a survivor, so each case names the image's own path.
  const image = (source: MediaSource): Step => ({
    source: "user",
    content: [
      { type: "image", source },
      { type: "text", text: "Shown." },
    ],
  });
  const customMarker =
    custom === -1
      ? -1
      : (stepsOf(document)[custom]?.content ?? []).findIndex(
          (part) =>
            part.type === "action" &&
            part.action_id === stepsOf(document)[custom]?.actions?.[0]?.action_id,
        );
  const typedUrl = {
    type: "image",
    source: { uri: "https://example.com/dot.png", media_type: "image/png" },
  } as const;
  const marked = (text: string): ContentPart => ({
    type: "text",
    text,
    extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { injected: { kind: "base_instructions" } } },
  });
  const baseAt = stepsOf(document).findIndex((step) =>
    (step.content ?? []).some(
      (part) => extensionOf<PartExtension>(part)?.injected?.kind === "base_instructions",
    ),
  );
  // A reasoning part rendering a kept reasoning item, for the fixture that retains one.
  const reasoned = stepsOf(document).findIndex((step) =>
    (step.content ?? []).some((part) => {
      const index = extensionOf<PartExtension>(part)?.item;

      return (
        part.type === "reasoning" &&
        index !== undefined &&
        extensionOf<StepExtension>(step)?.items?.[index]?.item.type === "reasoning"
      );
    }),
  );
  const reasonedPart = (stepsOf(document)[reasoned]?.content ?? []).find(
    (part) => part.type === "reasoning",
  ) as ContentPart;
  const T = ["2026-03-04T13:00:00.000Z", "2026-03-04T13:00:01.000Z", "2026-03-04T13:00:02.000Z"];
  const shell = (action: Partial<Action>): Action => ({
    action_id: "call-t",
    name: "shell",
    arguments: { command: "x" },
    ...action,
  });
  const next = stepsOf(document)[1];
  const exitedThenImage = (errored: boolean): Step => ({
    source: "agent",
    content: [{ type: "action", action_id: "call-k" }],
    actions: [
      {
        action_id: "call-k",
        name: "shell",
        arguments: { command: "x" },
        errored,
        output: [exited, typedUrl],
      },
    ],
    metrics: { input_tokens: 3, output_tokens: 1 },
  });

  return [
    // The compound shapes the one-pass rule is proved on, each with the paths it must name, stated outright.
    // The times a line cannot carry (GAPS `line-times`): a one-line step's end past its start, a start the first
    // line's call names otherwise, an end the last line's call names otherwise.
    at(
      "insert a person's step whose end is past its start",
      {
        source: "user",
        content: [{ type: "text", text: "Hi." }],
        start_time: T[0],
        end_time: T[1],
      },
      ["steps[1].end_time"],
    ),
    at(
      "insert a response opening on a call whose own start differs from the step's",
      {
        source: "agent",
        content: [{ type: "action", action_id: "call-t" }],
        actions: [
          shell({ start_time: T[1], end_time: T[2], output: [{ type: "text", text: "ok" }] }),
        ],
        start_time: T[0],
        end_time: T[2],
        metrics: { input_tokens: 3, output_tokens: 1 },
      },
      ["steps[1].start_time"],
    ),
    at(
      "insert a response closing on a call whose own start differs from the step's end",
      {
        source: "agent",
        content: [
          { type: "text", text: "Running." },
          { type: "action", action_id: "call-t" },
        ],
        actions: [shell({ start_time: T[1] })],
        start_time: T[0],
        end_time: T[2],
      },
      next?.source === "agent" ? ["steps[1]"] : ["steps[1].end_time"],
    ),
    // A response with nothing between it and the next response, once the summaryless compaction between them
    // goes, is told from it by nothing: adjacency is judged on the steps the drops leave.
    {
      name: "insert a response, a compaction without a summary, and a response",
      document: withSteps(document, (steps) => [
        ...steps.slice(0, 1),
        { source: "agent", content: [{ type: "text", text: "First." }] },
        { source: "system", compaction: {} },
        {
          source: "agent",
          content: [{ type: "text", text: "Second." }],
          metrics: { input_tokens: 3, output_tokens: 1 },
        },
        ...steps.slice(1),
      ]),
      refused: ["steps[1]", "steps[2]"],
    },
    at(
      "insert a response whose call is unfailed and flagged false",
      {
        source: "agent",
        content: [{ type: "action", action_id: "call-t" }],
        actions: [shell({ errored: false, output: [{ type: "text", text: "ok" }] })],
        metrics: { input_tokens: 3, output_tokens: 1 },
      },
      ["steps[1].actions[0].errored"],
    ),
    at(
      "insert a response with a reasoning part naming no text",
      {
        source: "agent",
        content: [
          { type: "reasoning", reasoning: { summarized: true } },
          { type: "text", text: "Said." },
        ],
        metrics: { input_tokens: 3, output_tokens: 1 },
      },
      ["steps[1].content[0]"],
    ),
    at(
      "insert a response whose call takes a negative zero as its one argument",
      {
        source: "agent",
        content: [{ type: "action", action_id: "call-t" }],
        actions: [shell({ arguments: { n: -0 }, output: [{ type: "text", text: "ok" }] })],
        metrics: { input_tokens: 3, output_tokens: 1 },
      },
      ["steps[1].actions[0].arguments"],
    ),
    at(
      "insert a response whose call carries a lone surrogate in an argument key",
      {
        source: "agent",
        content: [{ type: "action", action_id: "call-t" }],
        actions: [
          shell({ arguments: { "a\uD800": 1, ok: 2 }, output: [{ type: "text", text: "ok" }] }),
        ],
        metrics: { input_tokens: 3, output_tokens: 1 },
      },
      ['steps[1].actions[0].arguments["a\\ud800"]'],
    ),
    at(
      "insert a person's step with a lone surrogate in one of two texts",
      {
        source: "user",
        content: [
          { type: "text", text: "a\uD800b" },
          { type: "text", text: "Fine." },
        ],
      },
      ["steps[1].content[0]"],
    ),
    at(
      "insert a response with a negative zero cache count",
      {
        source: "agent",
        content: [{ type: "text", text: "Said." }],
        metrics: { input_tokens: 3, output_tokens: 1, cache_read_tokens: -0 },
      },
      ["steps[1].metrics.cache_read_tokens"],
    ),
    // The turn contexts carry the trajectory's model; a document of the harness's steps alone writes none.
    {
      name: "keep the harness's steps alone, with the agent naming a model",
      document: withModel(
        withSteps(foreign("text-turn.atif.jsonl"), () => [
          { source: "system", content: [{ type: "text", text: "You are terse." }] },
        ]),
        "example-model",
      ),
      refused: ["agent.model"],
    },
    ...(reasoned === -1
      ? []
      : [
          {
            name: "name one kept reasoning item from two reasoning parts",
            document: replacing(document, reasoned, (step) => ({
              ...step,
              content: [...(step.content ?? []), reasonedPart],
            })),
            refused: [
              `steps[${reasoned}].content[${stepsOf(document)[reasoned]?.content?.length}]`,
            ],
          },
        ]),
    at(
      "insert a response whose metrics all go, so its model has no usage record to sit on",
      {
        source: "agent",
        content: [{ type: "text", text: "Said." }],
        model: { name: "example-model" },
        metrics: { cost_usd: 1 },
      },
      ["steps[1].model", "steps[1].metrics"],
    ),
    at(
      "insert a response whose metrics are zero counts alone, so the record and its model go",
      {
        source: "agent",
        content: [{ type: "text", text: "Said." }],
        model: { name: "example-model" },
        metrics: { cache_read_tokens: 0, reasoning_tokens: 0 },
      },
      ["steps[1].model", "steps[1].metrics"],
    ),
    at(
      "insert a response with an empty metrics record",
      { source: "agent", content: [{ type: "text", text: "Said." }], metrics: {} },
      ["steps[1].metrics"],
    ),
    {
      name: "insert a response with no metrics and no output before a response",
      document: inserting(
        inserting(document, 1, {
          source: "agent",
          content: [{ type: "text", text: "Second." }],
          metrics: { input_tokens: 3, output_tokens: 1 },
        }),
        1,
        { source: "agent", content: [{ type: "text", text: "First." }] },
      ),
      refused: ["steps[1]"],
    },
    {
      name: "insert a response with a call answered by an output before a response",
      document: inserting(
        inserting(document, 1, {
          source: "agent",
          content: [{ type: "text", text: "Second." }],
          metrics: { input_tokens: 3, output_tokens: 1 },
        }),
        1,
        {
          source: "agent",
          content: [{ type: "action", action_id: "call-a" }],
          actions: [
            { action_id: "call-a", name: "shell", arguments: { command: "x" }, output: [exited] },
          ],
        },
      ),
      refused: [],
    },
    // A usage record always writes an input and an output count, so a record lacking one, counting only verbatim's
    // namespace, or counting a negative zero (which JSON spells as 0) goes whole, and the model with it.
    at(
      "insert a response whose metrics lack the output count",
      {
        source: "agent",
        content: [{ type: "text", text: "Said." }],
        model: { name: "example-model" },
        metrics: { input_tokens: 3 },
      },
      ["steps[1].model", "steps[1].metrics"],
    ),
    at(
      "insert a response whose metrics carry verbatim's namespace alone",
      {
        source: "agent",
        content: [{ type: "text", text: "Said." }],
        metrics: { extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { x: 1 } } },
      },
      ["steps[1].metrics"],
    ),
    at(
      "insert a response whose input count is a negative zero",
      {
        source: "agent",
        content: [{ type: "text", text: "Said." }],
        metrics: { input_tokens: -0, output_tokens: 1 },
      },
      ["steps[1].metrics"],
    ),
    // An empty list reads back as none, and so does an empty arguments object; each goes by its path.
    at(
      "insert a response with an empty content list",
      { source: "agent", content: [], metrics: { input_tokens: 3, output_tokens: 1 } },
      ["steps[1].content"],
    ),
    at(
      "insert a response with an empty actions list",
      {
        source: "agent",
        content: [{ type: "text", text: "Said." }],
        actions: [],
        metrics: { input_tokens: 3, output_tokens: 1 },
      },
      ["steps[1].actions"],
    ),
    at("insert a user step with an empty content list", { source: "user", content: [] }, [
      "steps[1].content",
    ]),
    at(
      "insert a call with an empty arguments object",
      {
        source: "agent",
        content: [{ type: "action", action_id: "call-e" }],
        actions: [{ action_id: "call-e", name: "shell", arguments: {}, output: [exited] }],
        metrics: { input_tokens: 3, output_tokens: 1 },
      },
      ["steps[1].actions[0].arguments"],
    ),
    // A call's end rides on its output line; a call no marker names, and a call whose marker sits before an
    // earlier call's, go whole with their markers, since the reader places every call by its marker.
    at(
      "insert a call with an end and no output",
      {
        source: "agent",
        content: [{ type: "action", action_id: "call-t" }],
        actions: [
          {
            action_id: "call-t",
            name: "shell",
            arguments: { command: "pwd" },
            start_time: "2026-03-04T23:00:01.000Z",
            end_time: "2026-03-04T23:00:02.000Z",
          },
        ],
        metrics: { input_tokens: 3, output_tokens: 1 },
      },
      ["steps[1].actions[0].end_time"],
    ),
    at(
      "insert a response whose only call no marker names",
      {
        source: "agent",
        content: [{ type: "text", text: "Checking." }],
        actions: [
          { action_id: "call-n", name: "shell", arguments: { command: "pwd" }, output: [exited] },
        ],
        metrics: { input_tokens: 3, output_tokens: 1 },
      },
      ["steps[1].actions"],
    ),
    at(
      "insert a response with a call no marker names beside a marked one",
      {
        source: "agent",
        content: [
          { type: "text", text: "Checking." },
          { type: "action", action_id: "call-m" },
        ],
        actions: [
          { action_id: "call-m", name: "shell", arguments: { command: "pwd" }, output: [exited] },
          { action_id: "call-n", name: "shell", arguments: { command: "ls" }, output: [exited] },
        ],
        metrics: { input_tokens: 3, output_tokens: 1 },
      },
      ["steps[1].actions[1]"],
    ),
    at(
      "insert a response whose markers sit out of the calls' order",
      {
        source: "agent",
        content: [
          { type: "action", action_id: "call-b" },
          { type: "action", action_id: "call-a" },
        ],
        actions: [
          { action_id: "call-a", name: "shell", arguments: { command: "a" }, output: [exited] },
          { action_id: "call-b", name: "shell", arguments: { command: "b" }, output: [exited] },
        ],
        metrics: { input_tokens: 3, output_tokens: 1 },
      },
      ["steps[1].content[1]", "steps[1].actions[0]"],
    ),
    // A compacted line holds its summary; a compaction naming none goes whole, an empty one standing in else.
    at("insert a compaction with no summary", { source: "system", compaction: {} }, ["steps[1]"]),
    // The rollout tells the harness's message from a person's by the role and the text's opening: a person's
    // step made of block texts alone, and the harness's user-role block beside a plain text, read back as the
    // other's, so each goes whole; a person's text that opens with the AGENTS.md heading and goes on stands.
    at(
      "insert a user step whose only text opens a harness block",
      {
        source: "user",
        content: [{ type: "text", text: "<environment_context>\n  <cwd>/x</cwd>" }],
      },
      ["steps[1]"],
    ),
    at(
      "insert a system step with a user-role block beside a plain text",
      {
        source: "system",
        content: [
          { type: "text", text: "<environment_context>\n  <cwd>/x</cwd>" },
          { type: "text", text: "And a note." },
        ],
      },
      ["steps[1]"],
    ),
    at(
      "insert a user step whose text opens with the AGENTS.md heading and goes on, beside a block",
      {
        source: "user",
        content: [
          { type: "text", text: AGENTS_CHECKLIST },
          { type: "text", text: "<environment_context>\n  <cwd>/x</cwd>" },
        ],
      },
      [],
    ),
    // JSON spells a negative zero as 0, so one anywhere the file is written goes by its path.
    at(
      "insert a call whose arguments hold a negative zero",
      {
        source: "agent",
        content: [{ type: "action", action_id: "call-z" }],
        actions: [
          { action_id: "call-z", name: "shell", arguments: { x: -0, y: 0 }, output: [exited] },
        ],
        metrics: { input_tokens: 3, output_tokens: 1 },
      },
      ["steps[1].actions[0].arguments.x"],
    ),
    // The rollout indexes usage records by response id: a second step naming one goes by its path and takes a
    // minted id.
    {
      name: "insert two responses naming one response id",
      document: inserting(
        inserting(document, 1, {
          source: "agent",
          content: [{ type: "text", text: "Second." }],
          metrics: { input_tokens: 3, output_tokens: 1, response_id: "resp_twice" },
        }),
        1,
        {
          source: "agent",
          content: [{ type: "text", text: "First." }],
          metrics: { input_tokens: 2, output_tokens: 1, response_id: "resp_twice" },
        },
      ),
      refused: ["steps[2].metrics.response_id"],
    },
    at(
      "insert a user step with an image by digest and a URL beside it",
      image({ ...pixel.source, uri: "https://example.com/dot.png" }),
      ["steps[1].content[0].source.uri"],
      pixel.document,
    ),
    at(
      "insert a user step with an image by digest sized otherwise",
      image({ ...pixel.source, size_bytes: 1 }),
      ["steps[1].content[0].source.size_bytes"],
      pixel.document,
    ),
    at(
      "insert a user step with an image by a digest the document holds no bytes for",
      image(pixel.source),
      ["steps[1].content[0]"],
    ),
    at(
      "insert a user step with an image by data URL typed otherwise",
      image({ uri: DOT_PNG_URL, media_type: "image/jpeg" }),
      ["steps[1].content[0]"],
    ),
    at(
      "insert a user step with an image by base64 data URL sized otherwise",
      image({ uri: DOT_PNG_URL, media_type: "image/png", size_bytes: 1 }),
      ["steps[1].content[0].source.size_bytes"],
    ),
    at(
      "insert a user step with an image by a data URL that is not base64, sized",
      image({ uri: "data:image/svg+xml,<svg/>", media_type: "image/svg+xml", size_bytes: 5 }),
      ["steps[1].content[0].source.size_bytes"],
    ),
    at(
      "insert a user step with an image by base64 data URL, typed and sized as its bytes",
      image({ uri: DOT_PNG_URL, media_type: "image/png", size_bytes: DOT_PNG.byteLength }),
      [],
    ),
    at(
      "insert a call whose exit line is followed by a typed URL image, errored false",
      exitedThenImage(false),
      ["steps[1].actions[0].output[1]", "steps[1].actions[0].errored"],
    ),
    at(
      "insert a call whose exit line is followed by a typed URL image, errored true",
      exitedThenImage(true),
      ["steps[1].actions[0].output[1]"],
    ),
    at(
      "insert a user step carrying a compaction and metrics",
      {
        source: "user",
        content: [{ type: "text", text: "Summed up." }],
        compaction: { summary: "s" },
        metrics: { input_tokens: 1, output_tokens: 1 },
      },
      ["steps[1].compaction", "steps[1].metrics"],
    ),
    at(
      "insert a failed call with a data part behind its exit line, errored false",
      failing(false),
      ["steps[1].actions[0].output[1]", "steps[1].actions[0].errored"],
    ),
    at("insert a failed call with a data part behind its exit line, errored true", failing(true), [
      "steps[1].actions[0].output[1]",
    ]),
    // The call's own error is under a record refused whole, so it is not named.
    at(
      "insert a user step with actions and a marker naming none of them",
      {
        source: "user",
        content: [
          { type: "action", action_id: "call-none" },
          { type: "text", text: "Do it." },
        ],
        actions: [
          {
            action_id: "call-u",
            name: "shell",
            arguments: { command: "x" },
            error: { message: "it broke" },
          },
        ],
      },
      ["steps[1].actions", "steps[1].content[0]"],
    ),
    at(
      "insert a user step with a reasoning part",
      {
        source: "user",
        content: [
          { type: "reasoning", reasoning: { text: "hm" } },
          { type: "text", text: "Hi." },
        ],
      },
      ["steps[1].content[0]"],
    ),
    at(
      "insert a response with a zero cache count",
      {
        source: "agent",
        content: [{ type: "text", text: "Counted." }],
        metrics: { input_tokens: 2, output_tokens: 1, cache_read_tokens: 0 },
      },
      ["steps[1].metrics.cache_read_tokens"],
    ),
    at(
      "insert a user step with an image by URL, typed and sized",
      image({ uri: "https://example.com/dot.png", media_type: "image/png", size_bytes: 68 }),
      ["steps[1].content[0]"],
    ),
    at(
      "insert a user step with an image by URL of the unknown type, sized",
      image({ uri: "https://example.com/dot.png", media_type: "image/*", size_bytes: 68 }),
      ["steps[1].content[0].source.size_bytes"],
    ),
    at(
      "insert a user step with an image by digest whose media type carries parameters",
      image({ ...pixel.source, media_type: "image/png;charset=binary" }),
      ["steps[1].content[0]"],
      pixel.document,
    ),
    // The blob's data URL is read back by the one decoder: a comma ends the head, a slash past the first or a
    // bare type is no media type, and a fragment mark (a token character) ends the URL, so none of these comes
    // back as given.
    at(
      "insert a user step with an image by digest whose media type carries a comma",
      image({ ...pixel.source, media_type: "image/png,extra" }),
      ["steps[1].content[0]"],
      pixel.document,
    ),
    at(
      "insert a user step with an image by digest whose media type has a second slash",
      image({ ...pixel.source, media_type: "image/a/b" }),
      ["steps[1].content[0]"],
      pixel.document,
    ),
    at(
      "insert a user step with an image by digest whose media type names no subtype",
      image({ ...pixel.source, media_type: "image/" }),
      ["steps[1].content[0]"],
      pixel.document,
    ),
    at(
      "insert a user step with an image by digest whose media type carries a fragment mark",
      image({ ...pixel.source, media_type: "image/a#b" }),
      ["steps[1].content[0]"],
      pixel.document,
    ),
    at(
      "insert a response with a marker naming no call, under another namespace's extension",
      {
        source: "agent",
        content: [
          { type: "text", text: "Ran." },
          { type: "action", action_id: "call-none", extensions: { "com.example": { k: 1 } } },
        ],
        metrics: { input_tokens: 3, output_tokens: 1 },
      },
      ["steps[1].content[1]"],
    ),
    at(
      "insert a user step carrying an extension under a namespace an identifier spells",
      {
        source: "user",
        content: [{ type: "text", text: "Hi." }],
        extensions: { example: { k: 1 } },
      },
      ["steps[1].extensions"],
    ),
    at(
      "insert a response with two markers naming one call",
      {
        source: "agent",
        content: [
          { type: "action", action_id: "call-r" },
          { type: "text", text: "Ran." },
          { type: "action", action_id: "call-r" },
        ],
        actions: [
          { action_id: "call-r", name: "shell", arguments: { command: "x" }, output: [exited] },
        ],
        metrics: { input_tokens: 3, output_tokens: 1 },
      },
      ["steps[1].content[2]"],
    ),
    // The base step is the source of the base instructions on the document the drops leave: a marked base text
    // on a compaction goes with the compaction's content, so the mirror is judged against the base step alone.
    {
      name: "insert a compaction carrying two marked base texts before the base step",
      document: inserting(document, 0, {
        source: "system",
        compaction: { summary: "s" },
        content: [marked("Other instructions."), marked("More instructions.")],
      }),
      refused: ["steps[0].content"],
    },
    {
      name: "insert a compaction carrying one marked base text before the base step",
      document: inserting(document, 0, {
        source: "system",
        compaction: { summary: "s" },
        content: [marked("Other instructions.")],
      }),
      refused: ["steps[0].content"],
    },
    // The compaction's marked text goes with its content; a mirror that matches it still contradicts the base
    // step that survives, so the mirror goes with the content wherever the fixture has a base step.
    {
      name: "insert a compaction carrying the mirror's text as a marked base text before a differing base step",
      document: withRoot(
        inserting(document, 0, {
          source: "system",
          compaction: { summary: "s" },
          content: [marked("Other instructions.")],
        }),
        (own) => ({
          ...own,
          trajectory: {
            ...own.trajectory,
            agent: { ...own.trajectory.agent, system_instructions: "Other instructions." },
          },
        }),
      ),
      refused: ["steps[0].content", ...(baseAt === -1 ? [] : ["agent.system_instructions"])],
    },
    {
      name: "insert a response carrying the mirror's text as a marked base part, with no metrics, before a response",
      document: withRoot(
        inserting(
          inserting(document, 0, {
            source: "agent",
            content: [{ type: "text", text: "Second." }],
            metrics: { input_tokens: 3, output_tokens: 1 },
          }),
          0,
          { source: "agent", content: [marked("Other instructions.")] },
        ),
        (own) => ({
          ...own,
          trajectory: {
            ...own.trajectory,
            agent: { ...own.trajectory.agent, system_instructions: "Other instructions." },
          },
        }),
      ),
      refused: ["steps[0]", ...(baseAt === -1 ? [] : ["agent.system_instructions"])],
    },
    ...(custom === -1
      ? []
      : [
          {
            name: "give the retained custom call an argument past its input",
            document: replacing(document, custom, (step) => ({
              ...step,
              actions: (step.actions ?? []).map((action) => ({
                ...action,
                arguments: { ...action.arguments, extra: true },
              })),
            })),
            refused: [`steps[${custom}].actions[0].arguments.extra`],
          },
          {
            name: "give the retained custom call an argument under an empty key",
            document: replacing(document, custom, (step) => ({
              ...step,
              actions: (step.actions ?? []).map((action) => ({
                ...action,
                arguments: { ...action.arguments, "": true },
              })),
            })),
            refused: [`steps[${custom}].actions[0].arguments[""]`],
          },
          {
            name: "give the retained custom call an argument under a key with a dot",
            document: replacing(document, custom, (step) => ({
              ...step,
              actions: (step.actions ?? []).map((action) => ({
                ...action,
                arguments: { ...action.arguments, "x.y": 1 },
              })),
            })),
            refused: [`steps[${custom}].actions[0].arguments["x.y"]`],
          },
          {
            name: "give the retained custom call an input that is no string",
            document: replacing(document, custom, (step) => ({
              ...step,
              actions: (step.actions ?? []).map((action) => ({
                ...action,
                arguments: { input: { x: 1 } },
              })),
            })),
            refused: [
              `steps[${custom}].actions`,
              `steps[${custom}].content[${customMarker}]`,
              `steps[${custom}].extensions["${VERBATIM_EXTENSION_NAMESPACE}"].items[1]`,
            ],
          },
          {
            name: "delete the retained custom call's arguments",
            document: replacing(document, custom, (step) => ({
              ...step,
              actions: (step.actions ?? []).map(({ arguments: _input, ...action }) => action),
            })),
            refused: [
              `steps[${custom}].actions`,
              `steps[${custom}].content[${customMarker}]`,
              `steps[${custom}].extensions["${VERBATIM_EXTENSION_NAMESPACE}"].items[1]`,
            ],
          },
          {
            name: "mark the retained custom call twice and take its input away",
            document: replacing(document, custom, (step) => ({
              ...step,
              content: [
                ...(step.content ?? []),
                { type: "action", action_id: step.actions?.[0]?.action_id ?? "" },
              ],
              actions: (step.actions ?? []).map(({ arguments: _input, ...action }) => action),
            })),
            refused: [
              `steps[${custom}].actions`,
              `steps[${custom}].content[${customMarker}]`,
              `steps[${custom}].content[${stepsOf(document)[custom]?.content?.length}]`,
              `steps[${custom}].extensions["${VERBATIM_EXTENSION_NAMESPACE}"].items[1]`,
            ],
          },
        ]),
  ];
}

/** Every case the vocabulary yields for one fixture, by family. */
function casesOf(document: SessionDocument): Record<string, Case[]> {
  const steps = stepsOf(document);

  return {
    scalars: steps.flatMap((step, at) => scalarCases(document, at, step)),
    metrics: steps.flatMap((step, at) => metricsCases(document, at, step)),
    parts: steps.flatMap((step, at) => partCases(document, at, step)),
    actions: steps.flatMap((step, at) => actionCases(document, at, step)),
    list: listCases(document, steps.length),
    trajectory: trajectoryCases(document),
    atif: atifCases(document),
    kinds: kindCases(document),
  };
}

const DOCUMENTS = new Map(
  await Promise.all(
    ROLLOUTS.map(async (name) => [name, await read(join(FIXTURES, name))] as const),
  ),
);
const VOCABULARY = [...DOCUMENTS].map(([name, document]) => [name, casesOf(document)] as const);

test("every family yields cases for every fixture that has the shape it edits", () => {
  for (const [name, families] of VOCABULARY) {
    const document = DOCUMENTS.get(name);
    if (document === undefined) throw new Error(`no document for ${name}`);

    const steps = stepsOf(document);
    const has = {
      scalars: steps.length > 0,
      metrics: steps.some((step) => step.source === "agent"),
      parts: steps.some((step) => (step.content?.length ?? 0) > 0),
      actions: steps.some((step) => (step.actions?.length ?? 0) > 0),
      list: true,
      trajectory: true,
      atif: true,
      kinds: true,
    };
    for (const [family, cases] of Object.entries(families)) {
      expect([name, family, cases.length > 0]).toEqual([
        name,
        family,
        has[family as keyof typeof has],
      ]);
    }
  }
});

for (const [name, families] of VOCABULARY) {
  for (const [family, cases] of Object.entries(families)) {
    test(`${name}: every ${family} edit alone writes a file that holds the invariants, reads back as edited, and derives the same request`, async () => {
      await withHome(async (home) => {
        for (const [index, { name: caseName, document, refused }] of cases.entries()) {
          try {
            await runCase(join(home, String(index)), document, refused);
          } catch (error) {
            throw new Error(`${caseName}: ${(error as Error).message}`, { cause: error });
          }
        }
      });
    });
  }
}
