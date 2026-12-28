// `from(to(x))` must give back every field ATIF carries, and `to` must write what ATIF says and nothing a stored
// record said: a writer that kept a removed action, dropped a usage, or invented a result for an unanswered call
// would still produce a database that opens.
import { expect, test } from "bun:test";
import { join } from "node:path";
import { readAtifFile } from "../../../../src/atif/read.ts";
import type { Step } from "../../../../src/atif/records.ts";
import type { Conversation } from "../../../../src/harnesses/antigravity/records.ts";
import { readTrajectory } from "../../../../src/harnesses/antigravity/session/read.ts";
import {
  readConversation,
  writeConversation,
} from "../../../../src/harnesses/antigravity/session/store.ts";
import { writeTrajectory } from "../../../../src/harnesses/antigravity/session/write.ts";
import type { SessionDocument } from "../../../../src/harnesses/records.ts";
import { readFixture } from "../../../fixtures/sessions/antigravity/build.ts";
import { CONVERSATION, fixtureDb, profileFixture, withoutRecords, withScratch } from "../shared.ts";

const ATIF_FIXTURES = join(import.meta.dir, "../../../fixtures/atif");
const WORKSPACE = "/home/user/project";

function fromAtifFixture(name: string): SessionDocument {
  return { trajectory: readAtifFile(join(ATIF_FIXTURES, name)).document, blobs: new Map() };
}

function withSteps(document: SessionDocument, edit: (steps: Step[]) => Step[]): SessionDocument {
  const [trajectory] = document.trajectory.trajectories;
  if (trajectory === undefined) throw new Error("the fixture has no trajectory");

  return {
    ...document,
    trajectory: {
      ...document.trajectory,
      trajectories: [{ ...trajectory, steps: edit([...trajectory.steps]) }],
    },
  };
}

test("a conversation read, written, and read again keeps every ATIF field, records aside", async () => {
  const profile = await profileFixture();
  await withScratch(async (dir) => {
    const document = await readTrajectory(fixtureDb(dir));
    const home = join(dir, "home");

    const written = await writeTrajectory(document, profile, { home, workspace: WORKSPACE });
    const back = await readTrajectory(written.paths[0] as string);

    expect(written).toEqual({
      sessionId: "c0c0c0c0-c0c0-4c0c-8c0c-c0c0c0c0c0c0",
      paths: [
        join(home, ".gemini/antigravity-cli/conversations/c0c0c0c0-c0c0-4c0c-8c0c-c0c0c0c0c0c0.db"),
      ],
    });
    expect(withoutRecords(back.trajectory)).toEqual(withoutRecords(document.trajectory));
  });
});

test("a removed action is gone from the written conversation, its result step with it", async () => {
  const profile = await profileFixture();
  await withScratch(async (dir) => {
    const document = await readTrajectory(fixtureDb(dir));
    const edited = withSteps(document, (steps) => {
      const { actions: _removed, ...planner } = steps[1] as Step;
      steps[1] = {
        ...planner,
        content: (planner.content ?? []).filter((part) => part.type !== "action"),
      };

      return steps;
    });

    const written = await writeTrajectory(edited, profile, { home: dir, workspace: WORKSPACE });
    const conversation = readConversation(written.paths[0] as string);

    expect(conversation.steps).toHaveLength(12);
    expect(conversation.steps[1]?.payload.planner_response?.tool_calls).toBeUndefined();
    expect(conversation.steps[2]?.payload.type).toBe("CORTEX_STEP_TYPE_PLANNER_RESPONSE");
  });
});

test("an action that left no output, error, or times gets no result step; one that failed gets an error step", async () => {
  const profile = await profileFixture();
  await withScratch(async (dir) => {
    const document = await readTrajectory(fixtureDb(dir));
    const edited = withSteps(document, (steps) => {
      const planner = steps[1] as Step;
      const [action] = planner.actions ?? [];
      if (action === undefined) throw new Error("the fixture's second step has no action");

      const { output: _output, start_time: _start, end_time: _end, ...pending } = action;
      steps[1] = { ...planner, actions: [pending] };

      return steps;
    });

    const written = await writeTrajectory(edited, profile, { home: dir, workspace: WORKSPACE });
    const kinds = readConversation(written.paths[0] as string).steps.map((step) => [
      step.payload.type,
      step.payload.status,
    ]);

    expect(kinds).toEqual([
      ["CORTEX_STEP_TYPE_USER_INPUT", "CORTEX_STEP_STATUS_DONE"],
      ["CORTEX_STEP_TYPE_PLANNER_RESPONSE", "CORTEX_STEP_STATUS_DONE"],
      ["CORTEX_STEP_TYPE_PLANNER_RESPONSE", "CORTEX_STEP_STATUS_DONE"],
      ["CORTEX_STEP_TYPE_GENERIC", "CORTEX_STEP_STATUS_ERROR"],
      ["CORTEX_STEP_TYPE_PLANNER_RESPONSE", "CORTEX_STEP_STATUS_DONE"],
      ["CORTEX_STEP_TYPE_USER_INPUT", "CORTEX_STEP_STATUS_DONE"],
      ["CORTEX_STEP_TYPE_SYSTEM_MESSAGE", "CORTEX_STEP_STATUS_DONE"],
      ["CORTEX_STEP_TYPE_ERROR_MESSAGE", "CORTEX_STEP_STATUS_DONE"],
      ["CORTEX_STEP_TYPE_PLANNER_RESPONSE", "CORTEX_STEP_STATUS_DONE"],
      ["CORTEX_STEP_TYPE_PLANNER_RESPONSE", "CORTEX_STEP_STATUS_DONE"],
      ["CORTEX_STEP_TYPE_GENERIC", "CORTEX_STEP_STATUS_DONE"],
      ["CORTEX_STEP_TYPE_GENERIC", "CORTEX_STEP_STATUS_DONE"],
    ]);
  });
});

test("a trajectory from another harness is written from the exemplars and keeps its text, calls, results, and usage", async () => {
  const profile = await profileFixture();
  // agy's store has no home for a trajectory's status, end, counts, or lineage, nor for a step's cost, so the
  // writer refuses them by path; the foreign document is reduced to what agy keeps before the write.
  const foreign = fromAtifFixture("tool-action.atif.jsonl");
  const [first] = foreign.trajectory.trajectories;
  if (first === undefined) throw new Error("the fixture has no trajectory");
  const { agent, start_time } = first.trajectory;
  const steps = first.steps.map((step) => {
    if (step.metrics === undefined) return step;

    const { cost_usd: _cost, ...metrics } = step.metrics;

    return { ...step, metrics };
  });
  const document: SessionDocument = {
    ...foreign,
    trajectory: {
      ...foreign.trajectory,
      trajectories: [{ ...first, trajectory: { agent, start_time }, steps }],
    },
  };
  await withScratch(async (dir) => {
    const written = await writeTrajectory(document, profile, { home: dir, workspace: WORKSPACE });
    const conversation = readConversation(written.paths[0] as string);
    const [user, planner, tool, reply] = conversation.steps;

    expect(written.sessionId).toMatch(/^[0-9a-f-]{36}$/);
    expect(conversation.trajectory).toMatchObject({
      cascade_id: written.sessionId,
      trajectory_type: 4,
      source: 17,
    });
    expect(conversation.metadata).toMatchObject({
      root_conversation_id: written.sessionId,
      workspace_uris: [`file://${WORKSPACE}`],
      project_id: "default-cli-project",
      source_metadata: { cli_invocation_mode: "CLI_INVOCATION_MODE_PRINT" },
    });
    expect(conversation.steps).toHaveLength(4);
    expect(user?.payload).toMatchObject({
      type: "CORTEX_STEP_TYPE_USER_INPUT",
      metadata: {
        created_at: { seconds: "1767351600" },
        source_trajectory_step_info: { cascade_id: written.sessionId },
      },
      user_input: {
        user_response: "List the files.",
        user_config: { planner_config: { plan_model: "MODEL_PLACEHOLDER_M341" } },
      },
    });
    expect(planner?.payload.metadata?.source_trajectory_step_info).toEqual({
      trajectory_id: conversation.trajectory.trajectory_id,
      step_index: 1,
      cascade_id: written.sessionId,
    });
    expect(planner?.payload.planner_response).toMatchObject({
      response: "Listing.",
      tool_calls: [{ id: "call-1", name: "shell", arguments_json: '{"command":"ls"}' }],
    });
    expect(tool?.payload).toMatchObject({
      type: "CORTEX_STEP_TYPE_GENERIC",
      status: "CORTEX_STEP_STATUS_DONE",
      metadata: { tool_call: { id: "call-1", name: "shell" } },
      generic: { args: { command: "ls" }, result: { result: "README.md\n" } },
    });
    expect(reply?.payload.planner_response?.response).toBe("One file: README.md.");
    expect(reply?.payload.metadata?.model_usage).toMatchObject({
      input_tokens: "60",
      output_tokens: "8",
    });

    const back = await readTrajectory(written.paths[0] as string);
    const steps = back.trajectory.trajectories[0]?.steps ?? [];
    const texts = (list: readonly Step[]): unknown[] =>
      list.map((step) => step.content?.filter((part) => part.type === "text"));
    expect(texts(steps)).toEqual(texts(document.trajectory.trajectories[0]?.steps ?? []));
    expect(steps[1]?.actions?.[0]?.output).toEqual([{ type: "text", text: "README.md\n" }]);
    expect(steps[2]?.metrics).toMatchObject({ input_tokens: 60, output_tokens: 8 });
  });
});

test("a document with more than one trajectory refuses, naming the count", async () => {
  const profile = await profileFixture();
  const document = fromAtifFixture("subagent-trajectory.atif.jsonl");

  await withScratch(async (dir) => {
    await expect(
      writeTrajectory(document, profile, { home: dir, workspace: WORKSPACE }),
    ).rejects.toThrow(
      `one trajectory per conversation; the document has ${document.trajectory.trajectories.length}`,
    );
  });
});

test("writing a conversation that already exists in the home refuses", async () => {
  const profile = await profileFixture();
  await withScratch(async (dir) => {
    const document = await readTrajectory(fixtureDb(dir));
    const home = join(dir, "home");
    await writeTrajectory(document, profile, { home, workspace: WORKSPACE });

    await expect(
      writeTrajectory(document, profile, { home, workspace: WORKSPACE }),
    ).rejects.toThrow("c0c0c0c0-c0c0-4c0c-8c0c-c0c0c0c0c0c0.db");
  });
});

test("the tables beside the steps come back from the trajectory's record, row for row", async () => {
  const profile = await profileFixture();
  await withScratch(async (dir) => {
    const source = join(dir, "sides.db");
    const tables = {
      gen_metadata: [{ idx: 0, data: "ZXhhbXBsZQ==", size: 7 }],
      executor_metadata: [{ idx: 0, data: "ZXhhbXBsZSB0d28=" }],
      parent_references: [],
      battle_mode_infos: [{ idx: 0, data: "ZXhhbXBsZSB0aHJlZQ==" }],
    };
    writeConversation(source, { ...readFixture(CONVERSATION), tables });
    const document = await readTrajectory(source);

    const written = await writeTrajectory(document, profile, { home: dir, workspace: WORKSPACE });

    expect(readConversation(written.paths[0] as string).tables).toEqual(tables);
  });
});

test("a header unchanged since read keeps its further workspace URIs, its trajectory source, and its missing project; only the first URI follows the placement", async () => {
  const profile = await profileFixture();
  await withScratch(async (dir) => {
    const source = join(dir, "two.db");
    const fixture = readFixture(CONVERSATION);
    const { project_id: _project, ...metadata } = fixture.metadata;
    writeConversation(source, {
      ...fixture,
      trajectory: { ...fixture.trajectory, source: 16 },
      metadata: {
        ...metadata,
        workspace_uris: ["file:///home/user/one", "file:///home/user/two"],
        workspaces: [
          { workspace_folder_absolute_uri: "file:///home/user/one", repository: {} },
          { workspace_folder_absolute_uri: "file:///home/user/two", repository: {} },
        ],
      },
    });
    const document = await readTrajectory(source);

    const written = await writeTrajectory(document, profile, { home: dir, workspace: WORKSPACE });
    const conversation = readConversation(written.paths[0] as string);

    expect(conversation.trajectory.source).toBe(16);
    expect(conversation.metadata.project_id).toBeUndefined();
    expect(conversation.metadata.workspace_uris).toEqual([
      `file://${WORKSPACE}`,
      "file:///home/user/two",
    ]);
    expect(conversation.metadata.workspaces).toEqual([
      { workspace_folder_absolute_uri: `file://${WORKSPACE}`, repository: {} },
      { workspace_folder_absolute_uri: "file:///home/user/two", repository: {} },
    ]);
  });
});

test("a tool's arguments are the tool's JSON: an extensions key and a plainly spelled time inside them survive byte for byte", async () => {
  const profile = await profileFixture();
  await withScratch(async (dir) => {
    const document = await readTrajectory(fixtureDb(dir));
    const opaque = {
      command: "ls",
      extensions: { "com.example": { kept: true } },
      start_time: "2026-01-01T00:00:00Z",
    };
    const edited = withSteps(document, (steps) => {
      const planner = steps[1] as Step;
      const [action, ...more] = planner.actions ?? [];
      if (action === undefined) throw new Error("the fixture's second step has no action");
      steps[1] = { ...planner, actions: [{ ...action, arguments: opaque }, ...more] };

      return steps;
    });

    const written = await writeTrajectory(edited, profile, { home: dir, workspace: WORKSPACE });
    const back = await readTrajectory(written.paths[0] as string);

    expect(back.trajectory.trajectories[0]?.steps[1]?.actions?.[0]?.arguments).toEqual(opaque);
  });
});

test("a call left unanswered beside a retained copy of its result refuses, as the copy would read back as the answer", async () => {
  const profile = await profileFixture();
  await withScratch(async (dir) => {
    // The fixture's first call and its result, the result stored twice; the reader gives the copy as a step of
    // its own, since the call is answered once.
    const fixture = readFixture(CONVERSATION);
    const result = fixture.steps[2];
    if (result?.payload.type !== "CORTEX_STEP_TYPE_GENERIC")
      throw new Error("the fixture changed shape");
    const steps = [...fixture.steps];
    steps.splice(3, 0, { ...result, columns: { ...result.columns, idx: 3 } });
    const source = join(dir, "twice.db");
    writeConversation(source, {
      ...fixture,
      steps: steps.map((step, idx) => ({ ...step, columns: { ...step.columns, idx } })),
    });
    const document = await readTrajectory(source);
    const [trajectory] = document.trajectory.trajectories;
    const planner = trajectory?.steps[1];
    const [action] = planner?.actions ?? [];
    if (trajectory === undefined || planner === undefined || action === undefined) {
      throw new Error("the fixture changed shape");
    }
    const copies = trajectory.steps.filter(
      (step, index) => index !== 1 && step.actions?.[0]?.action_id === action.action_id,
    );
    expect(copies).toHaveLength(1);

    const { output: _o, start_time: _s, end_time: _e, extensions: _x, ...unanswered } = action;
    const edited = [...trajectory.steps];
    edited[1] = { ...planner, actions: [unanswered] };
    const written = writeTrajectory(
      {
        ...document,
        trajectory: { ...document.trajectory, trajectories: [{ ...trajectory, steps: edited }] },
      },
      profile,
      { home: dir, workspace: WORKSPACE },
    );

    await expect(written).rejects.toThrow(/^steps\.1\.actions\.0\./);
  });
});

test("a tool step read as a step of its own writes back as that one step unchanged, and as a model step with its result once edited", async () => {
  const profile = await profileFixture();
  const fixture = readFixture(CONVERSATION);
  const orphan = {
    ...fixture,
    steps: fixture.steps.map((step) =>
      step.columns.idx === 2
        ? {
            ...step,
            payload: {
              ...step.payload,
              metadata: {
                ...step.payload.metadata,
                tool_call: { id: "call_x", name: "read_file", arguments_json: "{}" },
              },
            },
          }
        : step,
    ),
  };
  await withScratch(async (dir) => {
    const source = join(dir, "orphan.db");
    writeConversation(source, orphan);
    const document = await readTrajectory(source);

    const same = await writeTrajectory(document, profile, {
      home: join(dir, "a"),
      workspace: WORKSPACE,
    });
    expect(
      readConversation(same.paths[0] as string).steps.map((step) => step.payload.type),
    ).toEqual(orphan.steps.map((step) => step.payload.type));

    const [trajectory] = document.trajectory.trajectories;
    const steps = [...(trajectory?.steps ?? [])];
    const read = steps[2] as Step;
    const [action] = read.actions ?? [];
    if (trajectory === undefined || action === undefined)
      throw new Error("the fixture changed shape");
    steps[2] = {
      ...read,
      actions: [{ ...action, output: [{ type: "text", text: "edited output" }] }],
    };
    const edited = {
      ...document,
      trajectory: { ...document.trajectory, trajectories: [{ ...trajectory, steps }] },
    };

    const changed = await writeTrajectory(edited, profile, {
      home: join(dir, "b"),
      workspace: WORKSPACE,
    });
    const written = readConversation(changed.paths[0] as string);
    const types = orphan.steps.map((step) => step.payload.type);
    types.splice(2, 0, "CORTEX_STEP_TYPE_PLANNER_RESPONSE");
    expect(written.steps.map((step) => step.payload.type)).toEqual(types);
    expect(written.steps[2]?.payload.planner_response?.tool_calls).toEqual([
      { id: "call_x", name: "read_file", arguments_json: "{}" },
    ]);
    expect(written.steps[3]?.payload.generic?.result?.result).toBe("edited output");
  });
});

test("a zero count, a zero error code, and a code above 32 bits refuse by path instead of vanishing", async () => {
  const profile = await profileFixture();
  await withScratch(async (dir) => {
    const document = await readTrajectory(fixtureDb(dir));
    const [trajectory] = document.trajectory.trajectories;
    if (trajectory === undefined) throw new Error("the fixture has no trajectory");
    const planner = trajectory.steps[1] as Step;
    const failed = trajectory.steps[2] as Step;
    const errorStep = trajectory.steps[6] as Step;
    const attempt = (index: number, step: Step, home: string): Promise<unknown> => {
      const steps = [...trajectory.steps];
      steps[index] = step;
      const edited = {
        ...document,
        trajectory: { ...document.trajectory, trajectories: [{ ...trajectory, steps }] },
      };

      return writeTrajectory(edited, profile, { home: join(dir, home), workspace: WORKSPACE });
    };

    await expect(
      attempt(1, { ...planner, metrics: { ...planner.metrics, cache_write_tokens: 0 } }, "a"),
    ).rejects.toThrow("metrics.cache_write_tokens");
    await expect(
      attempt(6, { ...errorStep, error: { ...errorStep.error, code: "0" } }, "b"),
    ).rejects.toThrow("error.code");
    await expect(
      attempt(6, { ...errorStep, error: { ...errorStep.error, code: "4294967297" } }, "c"),
    ).rejects.toThrow("error.code");
    const [action] = failed.actions ?? [];
    if (action === undefined) throw new Error("the fixture's third step has no action");
    await expect(
      attempt(
        2,
        { ...failed, actions: [{ ...action, error: { ...action.error, code: "0" } }] },
        "d",
      ),
    ).rejects.toThrow("error.code");
  });
});

test("a step of a kind the reader never renders writes back unchanged, and refuses by name once edited", async () => {
  const profile = await profileFixture();
  const fixture = readFixture(CONVERSATION);
  const opaque: Conversation["steps"][number] = {
    columns: { idx: 13, step_format: 0, has_subtrajectory: 0 },
    payload: {
      type: "CORTEX_STEP_TYPE_GIT_COMMIT",
      status: "CORTEX_STEP_STATUS_DONE",
      metadata: { created_at: { seconds: "1767225800" }, source: "CORTEX_STEP_SOURCE_MODEL" },
    },
  };
  await withScratch(async (dir) => {
    const source = join(dir, "opaque.db");
    writeConversation(source, { ...fixture, steps: [...fixture.steps, opaque] });
    const document = await readTrajectory(source);

    const same = await writeTrajectory(document, profile, {
      home: join(dir, "a"),
      workspace: WORKSPACE,
    });
    expect(readConversation(same.paths[0] as string).steps.at(-1)?.payload.type).toBe(
      "CORTEX_STEP_TYPE_GIT_COMMIT",
    );

    const [trajectory] = document.trajectory.trajectories;
    const steps = [...(trajectory?.steps ?? [])];
    const last = steps.at(-1);
    if (trajectory === undefined || last === undefined)
      throw new Error("the fixture changed shape");
    steps[steps.length - 1] = { ...last, start_time: "2026-01-01T00:03:21Z" };
    const edited = {
      ...document,
      trajectory: { ...document.trajectory, trajectories: [{ ...trajectory, steps }] },
    };

    await expect(
      writeTrajectory(edited, profile, { home: join(dir, "b"), workspace: WORKSPACE }),
    ).rejects.toThrow("CORTEX_STEP_TYPE_GIT_COMMIT changed since it was read");
  });
});
