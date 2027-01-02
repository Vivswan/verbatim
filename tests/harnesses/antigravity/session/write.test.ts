// `from(to(x))` must give back every field ATIF carries, and `to` must write what ATIF says and nothing a stored
// record said: a writer that kept a removed action, dropped a usage, or invented a result for an unanswered call
// would still produce a database that opens.
import { expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { setInUnsafe } from "@thi.ng/paths";
import { Array as Arr } from "effect";
import { omit } from "es-toolkit";
import { outputFileSync } from "fs-extra/esm";
import { base64 } from "rfc4648";
import { validate, version } from "uuid";
import {
  type Action,
  type Step,
  type TrajectoryWithSteps,
  VERBATIM_EXTENSION_NAMESPACE,
} from "../../../../src/atif/document/records.ts";
import { textOf } from "../../../../src/atif/document/util.ts";
import type { Conversation } from "../../../../src/harnesses/antigravity/harness/records.ts";
import { files, outputPath } from "../../../../src/harnesses/antigravity/session/locate.ts";
import { readTrajectory } from "../../../../src/harnesses/antigravity/session/read.ts";
import {
  cutOf,
  cutOutput,
  OUTPUT_LIMIT,
} from "../../../../src/harnesses/antigravity/session/util.ts";
import {
  startConversation,
  writeTrajectory,
} from "../../../../src/harnesses/antigravity/session/write.ts";
import { GENERATOR_METADATA } from "../../../../src/harnesses/antigravity/store/schema.ts";
import {
  readConversation,
  writeConversation,
} from "../../../../src/harnesses/antigravity/store/store.ts";
import { unsupportedFields } from "../../../../src/harnesses/antigravity/walk/walk.ts";
import type { SessionDocument } from "../../../../src/harnesses/contract/records/records.ts";
import { withoutFields } from "../../../../src/harnesses/contract/walk/paths.ts";
import { UnsupportedFieldsError } from "../../../../src/harnesses/contract/walk/walk.ts";
import {
  agentStep,
  document as suiteDocument,
  toolAction,
  userStep,
} from "../../../../src/profile/probe/suite/util.ts";
import { buildFixture, readFixture } from "../../../fixtures/sessions/antigravity/build.ts";
import { expectOnePass } from "../../../helpers/contract/one-pass.ts";
import { placedAt } from "../../../helpers/contract/placement.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { planted } from "../../census/record-contract.ts";
import {
  CAPTURED_WITH_MEDIA,
  CONVERSATION,
  FIXTURES,
  fixtureDb,
  fromAtifFixture,
  generatorRow,
  profileFixture,
  respellings,
  unanswered,
  withBodiedCompact,
  withoutRecords,
  withScratch,
  withSteps,
  withStoredCompact,
  withTwoNames,
} from "../harness/shared.ts";

// Nearly every test builds the conversation database and writes it, so the file runs under the store cap.
setDefaultTimeout(STORE_CAP);

/** A text the wire has no bytes for: a lone surrogate. */
const LONE = "a\ud800";
const WORKSPACE = "/home/user/project";
const SHAPES = join(FIXTURES, "conversation-shapes.json");

// A trajectory from elsewhere less what the walk names, as the CLI's --drop-unsupported leaves it, through the
// one-pass contract, whose fold empties a container the drops empty as the writer's refusal does.
function lessRefused(document: SessionDocument, label: string): SessionDocument {
  return {
    ...document,
    trajectory: expectOnePass(unsupportedFields, document.trajectory, label).reduced,
  };
}

/** Each generator row's blob size and the step indices it names, in row order. */
function generatorIndices(
  conversation: Conversation,
): (number | readonly number[] | undefined)[][] {
  return conversation.tables.gen_metadata.map((row) => {
    const decoded = GENERATOR_METADATA.decode(base64.parse(row.data as string));

    return [row.size, decoded.step_indices ?? []];
  });
}

test("a conversation read, written, and read again keeps every ATIF field, records aside", async () => {
  const profile = profileFixture();
  await withScratch(async (dir) => {
    const document = await readTrajectory(fixtureDb(dir));
    const home = join(dir, "home");

    const written = await writeTrajectory(document, profile, placedAt(home, WORKSPACE));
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

// The generator rows name the steps' rows, and the reader takes a kept step's model name from the row naming it:
// left where they were, the rows would name the wrong steps. This fixture's rows give the placeholder one name,
// which would hide a stale index behind the step's placeholder, so the indices themselves are asserted.
test("a removed action is gone from the written conversation, its result step with it, and the generator rows follow the kept records to their rows", async () => {
  const profile = profileFixture();
  await withScratch(async (dir) => {
    const document = await readTrajectory(fixtureDb(dir));
    // Without its call the planner is a text answer, so its stop reason is `completed` (the end-state table).
    const edited = withSteps(document, (steps) => {
      const planner = omit(steps[1] as Step, ["actions"]);
      steps[1] = {
        ...planner,
        content: (planner.content ?? []).filter((part) => part.type !== "action"),
        stop_reason: "completed",
      };

      return steps;
    });

    const written = await writeTrajectory(edited, profile, placedAt(dir, WORKSPACE));
    const conversation = readConversation(written.paths[0] as string);

    expect(conversation.steps).toHaveLength(12);
    expect(conversation.steps[1]?.payload.planner_response?.tool_calls).toBeUndefined();
    expect(conversation.steps[2]?.payload.type).toBe("CORTEX_STEP_TYPE_PLANNER_RESPONSE");
    // The edited step keeps its row (1) for its re-rendering; the rows after the removed result (2) move up one.
    expect(generatorIndices(conversation)).toEqual([
      [46, [1]],
      [46, [2]],
      [46, [4]],
      [46, [8]],
      [46, [9]],
    ]);
    const back = await readTrajectory(written.paths[0] as string);
    expect(withoutRecords(back.trajectory)).toEqual(withoutRecords(edited.trajectory));
  });
});

// A step whose own record went but whose result keeps its record is rendered anew with the result's record at the
// second position; a generator row naming both rows must keep the result's, not move it onto the planner's.
test("a planner whose own record went keeps its result's generator row at the result, not the planner", async () => {
  const profile = profileFixture();
  const fixture = readFixture(CONVERSATION);
  await withScratch(async (dir) => {
    const path = join(dir, "both-rows.db");
    writeConversation(path, {
      ...fixture,
      tables: {
        ...fixture.tables,
        gen_metadata: [
          generatorRow(0, [1, 2], {
            placeholder: "MODEL_PLACEHOLDER_M341",
            name: "probe-model",
            response: "probe-model-api",
          }),
          ...fixture.tables.gen_metadata.slice(1),
        ],
      },
    });
    const document = await readTrajectory(path);
    const recordless = withSteps(document, (steps) => {
      steps[1] = omit(steps[1] as Step, ["extensions"]);

      return steps;
    });
    expect(unsupportedFields(recordless.trajectory)).toEqual([]);

    const written = await writeTrajectory(recordless, profile, placedAt(dir, WORKSPACE));
    const conversation = readConversation(written.paths[0] as string);

    expect(generatorIndices(conversation)[0]?.[1]).toEqual([2]);
    expect(conversation.steps[1]?.payload.metadata?.model_info).toEqual({
      model_name: "probe-model",
    });
    const back = await readTrajectory(written.paths[0] as string);
    expect(withoutRecords(back.trajectory)).toEqual(withoutRecords(recordless.trajectory));
  });
});

// A model step one of whose run actions lost its record is rendered anew, a result per run action in the actions'
// order; a generator row naming a later action's result row must follow that result to its written position, not
// move up onto the record-less action's.
test("a run action whose record went keeps a later result's generator row at that result, not at its own", async () => {
  const profile = profileFixture();
  const fixture = readFixture(CONVERSATION);
  await withScratch(async (dir) => {
    const path = join(dir, "later-result-row.db");
    // The last planner (row 10) calls call_5 and call_6, answered at rows 12 and 11; the row names it and call_6's result.
    writeConversation(path, {
      ...fixture,
      tables: {
        ...fixture.tables,
        gen_metadata: [
          ...fixture.tables.gen_metadata.slice(0, 4),
          generatorRow(4, [10, 11], {
            placeholder: "MODEL_PLACEHOLDER_M341",
            name: "probe-model",
            response: "probe-model-api",
          }),
        ],
      },
    });
    const document = await readTrajectory(path);
    const recordless = withSteps(document, (steps) => {
      const planner = Arr.getUnsafe(steps, 8);
      const actions = planner.actions ?? [];
      const { extensions: _gone, ...bare } = Arr.getUnsafe(actions, 0);
      steps[8] = { ...planner, actions: actions.with(0, bare) };

      return steps;
    });
    expect(unsupportedFields(recordless.trajectory)).toEqual([]);

    const written = await writeTrajectory(recordless, profile, placedAt(dir, WORKSPACE));
    const out = Arr.getUnsafe(written.paths, 0);
    const conversation = readConversation(out);

    // call_5's result renders at row 11 without a record; call_6's record follows its action to row 12.
    expect(generatorIndices(conversation)[4]?.[1]).toEqual([10, 12]);
    const back = await readTrajectory(out);
    expect(withoutRecords(back.trajectory)).toEqual(withoutRecords(recordless.trajectory));
  });
});

// A changed header drops the side tables (`header-fields`), the generator rows among them, which the reader took
// the steps' names from; the steps themselves did not change, so their records ride whole, the name stamped into
// each record's model info, and nothing agy stored on them (a background task's record, say) goes.
test("a header whose start moved keeps every unchanged step's record, its configured name stamped into the model info, and reads back the same", async () => {
  const profile = profileFixture();
  await withScratch(async (dir) => {
    const document = await readTrajectory(fixtureDb(dir));
    const [trajectory] = document.trajectory.trajectories;
    if (trajectory === undefined) throw new Error("the fixture has no trajectory");

    const restarted: SessionDocument = {
      ...document,
      trajectory: {
        ...document.trajectory,
        trajectories: [
          {
            ...trajectory,
            trajectory: { ...trajectory.trajectory, start_time: "2026-01-01T00:00:00.500000000Z" },
          },
        ],
      },
    };
    expect(unsupportedFields(restarted.trajectory)).toEqual([]);

    const written = await writeTrajectory(restarted, profile, placedAt(dir, WORKSPACE));
    const conversation = readConversation(written.paths[0] as string);
    const planner = conversation.steps[1];

    expect(conversation.tables.gen_metadata).toEqual([]);
    // The record rode whole: the placeholder stands beside the stamped name, where a rendered record carries none.
    expect(planner?.payload.metadata).toMatchObject({
      model_info: { model_name: "probe-model" },
      model_usage: { model: "MODEL_PLACEHOLDER_M341", input_tokens: "10" },
    });
    const back = await readTrajectory(written.paths[0] as string);
    expect(withoutRecords(back.trajectory)).toEqual(withoutRecords(restarted.trajectory));
  });
});

// A reply copied with its retained record is two kept steps on one read row; the generator row naming the row
// names both written rows, so each copy reads back under its name, and under a placeholder the rows name twice
// the walk names nothing and throws nothing.
test("a reply copied with its record under a placeholder the rows name twice passes the walk and reads back named on both rows", async () => {
  const profile = profileFixture();
  await withScratch(async (dir) => {
    const path = join(dir, "two-names.db");
    writeConversation(path, withTwoNames(readFixture(CONVERSATION)));
    const document = await readTrajectory(path);
    // The text-only reply (read row 5) copied after itself: a copy of a step with calls would repeat its call ids.
    const copied = withSteps(document, (steps) => [
      ...steps.slice(0, 4),
      steps[3] as Step,
      ...steps.slice(4),
    ]);
    expect(unsupportedFields(copied.trajectory)).toEqual([]);

    const written = await writeTrajectory(copied, profile, placedAt(dir, WORKSPACE));
    const conversation = readConversation(written.paths[0] as string);
    expect(generatorIndices(conversation)[2]).toEqual([47, [5, 6]]);
    const back = await readTrajectory(written.paths[0] as string);
    const names = (back.trajectory.trajectories[0]?.steps ?? []).map((step) => step.model?.name);
    expect(names.slice(3, 5)).toEqual(["probe-model", "probe-model"]);
    expect(withoutRecords(back.trajectory)).toEqual(withoutRecords(copied.trajectory));
  });
});

test("an action that left no output, error, or times gets no result step; one that failed gets an error step", async () => {
  const profile = profileFixture();
  await withScratch(async (dir) => {
    const document = await readTrajectory(fixtureDb(dir));
    const edited = withSteps(document, (steps) => {
      const planner = steps[1] as Step;
      const [action] = planner.actions ?? [];
      if (action === undefined) throw new Error("the fixture's second step has no action");

      const pending = omit(action, ["output", "start_time", "end_time"]);
      steps[1] = { ...planner, actions: [pending] };

      return steps;
    });

    const written = await writeTrajectory(edited, profile, placedAt(dir, WORKSPACE));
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
  const profile = profileFixture();
  // agy's store has no home for a trajectory's status or counts, a step's cost, or another namespace's
  // extensions, so the writer refuses them by path; the foreign document is reduced to what agy keeps, as the
  // CLI's --drop-unsupported reduces it, before the write.
  const document = lessRefused(fromAtifFixture("tool-action.atif.jsonl"), "tool-action.atif.jsonl");
  await withScratch(async (dir) => {
    const written = await writeTrajectory(document, profile, placedAt(dir, WORKSPACE));
    const conversation = readConversation(written.paths[0] as string);
    const [user, planner, tool, reply] = conversation.steps;

    // The document's session id is one plain path segment, which agy resumes as a conversation id, so it is kept.
    expect(written.sessionId).toBe("sess-tool-action");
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
    // ATIF's input covers the cache reads; agy's is what remains, so the store holds 30 of the document's 40.
    expect(planner?.payload.metadata?.model_usage).toEqual({
      input_tokens: "30",
      output_tokens: "9",
      cache_read_tokens: "10",
    });

    const back = await readTrajectory(written.paths[0] as string);
    const steps = back.trajectory.trajectories[0]?.steps ?? [];
    const texts = (list: readonly Step[]): unknown[] =>
      list.map((step) => step.content?.filter((part) => part.type === "text"));
    expect(texts(steps)).toEqual(texts(document.trajectory.trajectories[0]?.steps ?? []));
    expect(steps[1]?.actions?.[0]?.output).toEqual([{ type: "text", text: "README.md\n" }]);
    expect(steps[1]?.metrics).toEqual({
      input_tokens: 40,
      output_tokens: 9,
      cache_read_tokens: 10,
    });
    expect(steps[2]?.metrics).toMatchObject({ input_tokens: 60, output_tokens: 8 });
  });
});

// The document with its root's agent naming `model`, and each step in `own` naming its own.
function withModels(
  document: SessionDocument,
  model: string,
  own: Readonly<Record<number, string>> = {},
): SessionDocument {
  const [root] = document.trajectory.trajectories;
  if (root === undefined) throw new Error("the fixture has no trajectory");

  const steps = root.steps.map((step, index) => {
    const name = own[index];

    return name === undefined ? step : { ...step, model: { name } };
  });
  const agent = { ...root.trajectory.agent, model: { name: model } };

  return {
    ...document,
    trajectory: {
      ...document.trajectory,
      trajectories: [{ ...root, trajectory: { ...root.trajectory, agent }, steps }],
    },
  };
}

// One trajectory file goes to every harness unchanged: `agent.model` is ATIF's home for the recorded model. agy's
// store has no field for a conversation's own model, so the writer puts the agent's name on every model step naming
// none and the reader lifts the last model step's name back (GAPS `atif-fields`, the store's own where the document
// names none).
test("a trajectory naming its model on agent.model alone writes it on every model step naming none, and reads back with agent.model lifted from the last of them", async () => {
  const profile = profileFixture();
  const document = lessRefused(fromAtifFixture("text-turn.atif.jsonl"), "text-turn.atif.jsonl");
  expect(document.trajectory.trajectories[0]?.trajectory.agent.model).toEqual({
    name: "example-model",
  });
  await withScratch(async (dir) => {
    const written = await writeTrajectory(document, profile, placedAt(dir, WORKSPACE));
    const conversation = readConversation(written.paths[0] as string);
    const [user, reply] = conversation.steps;

    // `example-model` is outside agy's enum, so it goes where the writer puts a name agy does not know; the
    // person's step names none.
    expect(user?.payload.metadata?.model_info).toBeUndefined();
    expect(user?.payload.metadata?.model_usage).toBeUndefined();
    expect(reply?.payload.metadata?.model_info).toEqual({ model_name: "example-model" });
    const back = await readTrajectory(written.paths[0] as string);
    const [root] = back.trajectory.trajectories;
    expect(root?.trajectory.agent.model).toEqual({ name: "example-model" });
    expect(root?.steps.map((step) => step.model)).toEqual([undefined, { name: "example-model" }]);
  });
});

// A child trajectory listed before the root goes whole, which shifts the root on the reduced array: the agent's
// model is judged on the root found there, so the root's valid agent.model stands and the write lifts it back.
test("a child trajectory listed before the root is refused whole alone, and the root's agent.model stands and reads back", async () => {
  const profile = profileFixture();
  const base = lessRefused(fromAtifFixture("text-turn.atif.jsonl"), "text-turn.atif.jsonl");
  const [root] = base.trajectory.trajectories;
  if (root === undefined) throw new Error("the fixture has no trajectory");
  const child = {
    ...root,
    trajectory_id: "child",
    trajectory: { ...root.trajectory, parent_trajectory_id: root.trajectory_id },
  };
  // The session record's end and totals were derived from the root's steps alone.
  const trajectory = withoutFields({ ...base.trajectory, trajectories: [child, root] }, [
    "sessions[0].session.end_time",
    "sessions[0].session.final_metrics",
  ]);
  const document: SessionDocument = { ...base, trajectory };

  expect(unsupportedFields(trajectory).map((field) => field.path)).toEqual(["trajectories[0]"]);
  const { reduced: lessChild } = expectOnePass(unsupportedFields, trajectory, "child before root");
  await withScratch(async (dir) => {
    const written = await writeTrajectory(
      { ...document, trajectory: lessChild },
      profile,
      placedAt(dir, WORKSPACE),
    );
    const back = await readTrajectory(written.paths[0] as string);
    expect(back.trajectory.trajectories[0]?.trajectory.agent.model).toEqual({
      name: "example-model",
    });
  });
});

// The reader gives the agent the last model step's name, so a header naming another, or one with no model step to
// carry it, would not come back: refused whole at agent.model in one pass. A model step's own name stands under the
// agent's, and the agent's fills the model steps naming none.
test("agent.model is refused whole where the last model step names another model or no model step stands, and an earlier step's own name stands under it", async () => {
  const profile = profileFixture();
  const base = lessRefused(fromAtifFixture("tool-action.atif.jsonl"), "tool-action.atif.jsonl");
  const [root] = base.trajectory.trajectories;
  if (root === undefined) throw new Error("the fixture has no trajectory");
  expect(root.steps.map((step) => [step.source, step.model])).toEqual([
    ["user", undefined],
    ["agent", undefined],
    ["agent", undefined],
  ]);
  const lastNamesAnother = withModels(base, "recorded-model", { 2: "other-model" });
  const earlierNamesItsOwn = withModels(base, "recorded-model", { 1: "other-model" });
  // The session record's end and totals were derived from the steps cut away.
  const cut = withoutFields(
    { ...base.trajectory, trajectories: [{ ...root, steps: root.steps.slice(0, 1) }] },
    ["final_metrics", "sessions[0].session.end_time", "sessions[0].session.final_metrics"],
  );
  const noModelStep = withModels({ ...base, trajectory: cut }, "recorded-model");

  expect(unsupportedFields(lastNamesAnother.trajectory).map((field) => field.path)).toEqual([
    "agent.model",
  ]);
  expect(unsupportedFields(noModelStep.trajectory).map((field) => field.path)).toEqual([
    "agent.model",
  ]);
  expect(unsupportedFields(earlierNamesItsOwn.trajectory)).toEqual([]);
  const { reduced: lessModel } = expectOnePass(
    unsupportedFields,
    lastNamesAnother.trajectory,
    "the last model step names another",
  );
  await withScratch(async (dir) => {
    const models = async (written: { readonly paths: readonly string[] }) => {
      const back = await readTrajectory(written.paths[0] as string);
      const [entry] = back.trajectory.trajectories;

      return {
        agent: entry?.trajectory.agent.model,
        steps: entry?.steps.map((step) => step.model),
      };
    };

    const lifted = await writeTrajectory(
      { ...lastNamesAnother, trajectory: lessModel },
      profile,
      placedAt(join(dir, "lifted"), WORKSPACE),
    );
    expect(await models(lifted)).toEqual({
      agent: { name: "other-model" },
      steps: [undefined, undefined, { name: "other-model" }],
    });
    const kept = await writeTrajectory(
      earlierNamesItsOwn,
      profile,
      placedAt(join(dir, "kept"), WORKSPACE),
    );
    expect(await models(kept)).toEqual({
      agent: { name: "recorded-model" },
      steps: [undefined, { name: "other-model" }, { name: "recorded-model" }],
    });
  });
});

test("a step whose input the cache covers whole writes no input count, which agy's wire drops, and reads back as the cache sum", async () => {
  const profile = profileFixture();
  const metrics = {
    input_tokens: 15,
    output_tokens: 3,
    cache_read_tokens: 10,
    cache_write_tokens: 5,
    response_id: "chatcmpl-000001",
  };
  await withScratch(async (dir) => {
    const document = withSteps(await readTrajectory(fixtureDb(dir)), (steps) =>
      setInUnsafe(steps, [1, "metrics"], metrics),
    );
    expect(unsupportedFields(document.trajectory)).toEqual([]);

    const written = await writeTrajectory(
      document,
      profile,
      placedAt(join(dir, "home"), WORKSPACE),
    );
    const [, planner] = readConversation(written.paths[0] as string).steps;
    // The changed step renders anew under its configured name, which lies outside agy's enum (`model-name`).
    expect(planner?.payload.metadata).toMatchObject({
      model_info: { model_name: "probe-model" },
      model_usage: {
        output_tokens: "3",
        cache_read_tokens: "10",
        cache_write_tokens: "5",
        response_id: "chatcmpl-000001",
      },
    });
    expect(planner?.payload.metadata?.model_usage?.model).toBeUndefined();
    const back = await readTrajectory(written.paths[0] as string);
    expect(back.trajectory.trajectories[0]?.steps[1]?.metrics).toEqual(metrics);
  });
});

test("a document with more than one trajectory refuses every record past the root by its path, with the rest the store has no home for, and nothing is written", async () => {
  const profile = profileFixture();
  const document = fromAtifFixture("subagent-trajectory.atif.jsonl");

  await withScratch(async (dir) => {
    const home = join(dir, "home");
    const error = await writeTrajectory(document, profile, placedAt(home, WORKSPACE)).then(
      () => undefined,
      (thrown: unknown) => thrown,
    );

    expect(error).toBeInstanceOf(UnsupportedFieldsError);
    // Every record past the root by its path, with the extension and session fields the store has no home for,
    // in document order; an extensions container its one refused key empties is named whole, as the fold leaves it.
    expect((error as UnsupportedFieldsError).paths).toEqual([
      "extensions",
      "steps[0].extensions",
      "steps[1].extensions",
      "steps[1].actions[0].canonical",
      "steps[1].actions[0].extensions",
      "trajectories[1]",
      "sessions[0].session.end_time",
      "sessions[0].session.final_metrics",
    ]);
    expect(existsSync(home)).toBe(false);
  });
});

test("an extension on the document header and an extension record are refused by their own roots, nothing is written, and dropped, the conversation is", async () => {
  const profile = profileFixture();
  const base = lessRefused(fromAtifFixture("tool-action.atif.jsonl"), "tool-action.atif.jsonl");
  const document: SessionDocument = {
    ...base,
    trajectory: {
      ...base.trajectory,
      meta: { ...base.trajectory.meta, extensions: { "com.example.other": { x: 1 } } },
      extensions: [
        { type: "extension", extension: { namespace: VERBATIM_EXTENSION_NAMESPACE, data: {} } },
      ],
    },
  };

  await withScratch(async (dir) => {
    const home = join(dir, "home");
    const error = await writeTrajectory(document, profile, placedAt(home, WORKSPACE)).then(
      () => undefined,
      (thrown: unknown) => thrown,
    );

    expect(error).toBeInstanceOf(UnsupportedFieldsError);
    expect((error as UnsupportedFieldsError).paths).toEqual([
      'meta.extensions["com.example.other"]',
      "extensions[0]",
    ]);
    expect(existsSync(home)).toBe(false);

    const written = await writeTrajectory(
      lessRefused(document, "the extension records"),
      profile,
      placedAt(home, WORKSPACE),
    );
    expect(written.paths).toHaveLength(1);
  });
});

test("writing a conversation that already exists in the home refuses", async () => {
  const profile = profileFixture();
  await withScratch(async (dir) => {
    const document = await readTrajectory(fixtureDb(dir));
    const home = join(dir, "home");
    await writeTrajectory(document, profile, placedAt(home, WORKSPACE));

    await expect(writeTrajectory(document, profile, placedAt(home, WORKSPACE))).rejects.toThrow(
      "c0c0c0c0-c0c0-4c0c-8c0c-c0c0c0c0c0c0.db",
    );
  });
});

test("the tables beside the steps come back from the trajectory's record, row for row", async () => {
  const profile = profileFixture();
  await withScratch(async (dir) => {
    const source = join(dir, "sides.db");
    const tables = {
      gen_metadata: readFixture(CONVERSATION).tables.gen_metadata.slice(0, 1),
      executor_metadata: [{ idx: 0, data: "ZXhhbXBsZSB0d28=" }],
      parent_references: [],
      battle_mode_infos: [{ idx: 0, data: "ZXhhbXBsZSB0aHJlZQ==" }],
    };
    writeConversation(source, { ...readFixture(CONVERSATION), tables });
    const document = await readTrajectory(source);

    const written = await writeTrajectory(document, profile, placedAt(dir, WORKSPACE));

    expect(readConversation(written.paths[0] as string).tables).toEqual(tables);
  });
});

// The walk holds a side row to its shape, its index, and its order, not to agy's protobuf, except a generator row,
// which the reader decodes: a blob of any bytes in the other three tables passes and is copied as read, which the
// side-tables row says.
test("a side row whose blob is no protobuf passes the walk and is written back as read", async () => {
  const profile = profileFixture();
  await withScratch(async (dir) => {
    const source = join(dir, "bytes.db");
    const tables = {
      gen_metadata: [],
      executor_metadata: [{ idx: 0, data: "//8=" }],
      parent_references: [{ idx: 0, data: "/w==" }],
      battle_mode_infos: [{ idx: 0, data: "AA==" }],
    };
    writeConversation(source, { ...readFixture(CONVERSATION), tables });
    const document = await readTrajectory(source);
    expect(unsupportedFields(document.trajectory)).toEqual([]);

    const written = await writeTrajectory(document, profile, placedAt(dir, WORKSPACE));

    expect(readConversation(written.paths[0] as string).tables).toEqual(tables);
  });
});

test("a header unchanged since read keeps its further workspace URIs, its trajectory source, and its missing project; only the first URI follows the placement", async () => {
  const profile = profileFixture();
  await withScratch(async (dir) => {
    const source = join(dir, "two.db");
    const fixture = readFixture(CONVERSATION);
    const metadata = omit(fixture.metadata, ["project_id"]);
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

    const written = await writeTrajectory(document, profile, placedAt(dir, WORKSPACE));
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

// The fixture's trajectory with `steps` alone, written through the profile fixture into a scratch home and read back
// as stored. The fixture's totals, and the session record's end and totals, were derived from its own steps, which
// are gone, and the agent's model is the replaced steps' own.
async function writtenSteps(steps: Step[]): Promise<Conversation["steps"]> {
  const replaced = withSteps(
    lessRefused(fromAtifFixture("text-turn.atif.jsonl"), "text-turn.atif.jsonl"),
    () => steps,
  );
  const document = withoutFields(replaced.trajectory, [
    "agent.model",
    "final_metrics",
    "sessions[0].session.end_time",
    "sessions[0].session.final_metrics",
  ]);

  return withScratch(async (dir) => {
    const written = await writeTrajectory(
      { trajectory: document, blobs: new Map() },
      profileFixture(),
      placedAt(dir, WORKSPACE),
    );

    return readConversation(written.paths[0] as string).steps;
  });
}

// agy 1.6.5 stamps a checkpoint with its ordinal, the previous checkpoint's row, and its own row (the zeros dropped),
// measured on two compactions; a rendered checkpoint cloned the probe's start row and sections instead.
test("rendered checkpoints carry their place by position: the row they end at, their ordinal, and the previous checkpoint's row", async () => {
  const exchange = (text: string): Step[] => [
    { source: "user", content: [{ type: "text", text }] },
    {
      source: "agent",
      content: [{ type: "text", text: `Ok ${text}` }],
      model: { name: "MODEL_PLACEHOLDER_M341" },
    },
  ];
  const compaction = (summary: string): Step => ({ source: "system", compaction: { summary } });

  const steps = await writtenSteps([
    ...exchange("One."),
    compaction("<summary>one</summary>"),
    ...exchange("Two."),
    compaction("<summary>two</summary>"),
  ]);
  const checkpoints = steps.filter((step) => step.payload.type === "CORTEX_STEP_TYPE_CHECKPOINT");

  expect(checkpoints.map((step) => step.columns.idx)).toEqual([2, 5]);
  expect(checkpoints.map((step) => step.payload.checkpoint as Record<string, unknown>)).toEqual([
    {
      session_summary: "<summary>one</summary>",
      captured_user_requests: [{ text: "One." }],
      included_step_index_end: 2,
      render_latest_checkpoint: true,
    },
    {
      session_summary: "<summary>two</summary>",
      captured_user_requests: [{ text: "One." }, { text: "Two." }],
      checkpoint_index: 1,
      included_step_index_start: 2,
      included_step_index_end: 5,
      render_latest_checkpoint: true,
    },
  ]);
});

// Measured on agy 1.6.6: the `/compact` turn stays a user step in the store, and the checkpoint it made does not
// capture it among the requests (1.6.5 captured it last).
test("a /compact user step before a compaction is written as a user step and left out of the checkpoint's captured requests", async () => {
  const user = (text: string): Step => ({ source: "user", content: [{ type: "text", text }] });

  const steps = await writtenSteps([
    user("One."),
    {
      source: "agent",
      content: [{ type: "text", text: "Ok One." }],
      model: { name: "MODEL_PLACEHOLDER_M341" },
    },
    user("/compact"),
    { source: "system", compaction: { summary: "<summary>one</summary>" } },
  ]);

  expect(steps.map((step) => step.payload.type)).toEqual([
    "CORTEX_STEP_TYPE_USER_INPUT",
    "CORTEX_STEP_TYPE_PLANNER_RESPONSE",
    "CORTEX_STEP_TYPE_USER_INPUT",
    "CORTEX_STEP_TYPE_CHECKPOINT",
  ]);
  expect(steps[2]?.payload.user_input?.user_response).toBe("/compact");
  expect(steps[3]?.payload.checkpoint as Record<string, unknown>).toEqual({
    session_summary: "<summary>one</summary>",
    captured_user_requests: [{ text: "One." }],
    included_step_index_end: 3,
    render_latest_checkpoint: true,
  });
});

// Measured on agy 1.6.6 with a seeded checkpoint: a later checkpoint carries an older checkpoint's captured requests
// as stored, a bare /compact among them, and only a bare turn since the last checkpoint is left out. That a stored
// entry's media rides along is the store's proto and the release note, unmeasured in the fence. A rendered
// checkpoint after a kept one takes the kept one's list as its base, so the written store derives as agy's own.
test("a rendered checkpoint after a kept one carries the kept one's captured requests, a stored bare /compact among them", async () => {
  const fixture = readFixture(CONVERSATION);
  await withScratch(async (dir) => {
    const path = join(dir, "stored.db");
    writeConversation(path, withStoredCompact(fixture));
    const document = await readTrajectory(path);
    const carried = withSteps(document, (steps) => [
      ...steps,
      { source: "user", content: [{ type: "text", text: "After the stored one." }] },
      { source: "agent", content: [{ type: "text", text: "Ok." }] },
      { source: "user", content: [{ type: "text", text: "/compact" }] },
      { source: "system", compaction: { summary: "<summary>Second.</summary>" } },
    ]);

    const written = await writeTrajectory(
      carried,
      profileFixture(),
      placedAt(join(dir, "home"), WORKSPACE),
    );
    const checkpoints = readConversation(written.paths[0] as string).steps.filter(
      (step) => step.payload.type === "CORTEX_STEP_TYPE_CHECKPOINT",
    );

    expect(checkpoints.map((step) => step.payload.checkpoint?.captured_user_requests)).toEqual([
      [
        { text: "Read notes.txt, then the missing one." },
        CAPTURED_WITH_MEDIA,
        { text: "/compact" },
      ],
      [
        { text: "Read notes.txt, then the missing one." },
        CAPTURED_WITH_MEDIA,
        { text: "/compact" },
        { text: "After the stored one." },
      ],
    ]);
  });
});

// A kept checkpoint stored nothing where its body is absent or empty, and what it stored is what the next
// checkpoint starts from: a writer that fell back to the texts before it would list requests the checkpoint itself
// had left out.
test("a rendered checkpoint after a kept one whose body is absent or empty lists the requests since it alone", async () => {
  const fixture = readFixture(CONVERSATION);
  for (const body of [undefined, {}]) {
    await withScratch(async (dir) => {
      const path = join(dir, "bodied.db");
      writeConversation(path, withBodiedCompact(fixture, body));
      const document = await readTrajectory(path);
      const carried = withSteps(document, (steps) => [
        ...steps,
        { source: "user", content: [{ type: "text", text: "After." }] },
        { source: "agent", content: [{ type: "text", text: "Ok." }] },
        { source: "system", compaction: { summary: "<summary>Second.</summary>" } },
      ]);

      const written = await writeTrajectory(
        carried,
        profileFixture(),
        placedAt(join(dir, "home"), WORKSPACE),
      );
      const checkpoint = readConversation(written.paths[0] as string).steps.at(-1);

      expect(checkpoint?.payload.checkpoint?.captured_user_requests).toEqual([{ text: "After." }]);
    });
  }
});

// agy's checkpoint entries are text and media (the store's CapturedUserRequest), and its 1.6.6 release note keeps a
// bare /compact that carries media or review comments; headless `-p` attaches nothing, so the fence cannot show
// the entry agy writes and the rule is spelled from the proto and the note: a kept user record's media rides into
// the entry, and its review comments keep the bare turn listed though the entry has no field for them.
test("a rendered checkpoint's entries carry a kept user record's media, and a bare /compact with media or review comments stays listed", async () => {
  const fixture = readFixture(CONVERSATION);
  await withScratch(async (dir) => {
    const lastUser = fixture.steps[6];
    if (lastUser?.payload.user_input === undefined) throw new Error("the fixture changed shape");
    const media = [{ mime_type: "image/png", uri: "file:///home/user/project/pic.png" }];
    const withMedia = (idx: number, text: string): Conversation["steps"][number] => ({
      ...lastUser,
      columns: { ...lastUser.columns, idx },
      payload: {
        ...lastUser.payload,
        user_input: {
          ...lastUser.payload.user_input,
          user_response: text,
          items: [{ text, chunk: "text" }],
          media,
        },
      },
    });
    const commented: Conversation["steps"][number] = {
      ...lastUser,
      columns: { ...lastUser.columns, idx: 15 },
      payload: {
        ...lastUser.payload,
        user_input: {
          ...lastUser.payload.user_input,
          user_response: "/compact",
          items: [{ text: "/compact", chunk: "text" }],
          file_comments: [{ file_uri: "file:///home/user/project/notes.txt" }],
        },
      },
    };
    const path = join(dir, "media.db");
    writeConversation(path, {
      ...fixture,
      steps: [
        ...fixture.steps,
        withMedia(13, "Look at this."),
        withMedia(14, "/compact"),
        commented,
      ],
    });
    const document = await readTrajectory(path);
    const compacted = withSteps(document, (steps) => [
      ...steps,
      { source: "system", compaction: { summary: "<summary>Looked.</summary>" } },
    ]);

    const written = await writeTrajectory(
      compacted,
      profileFixture(),
      placedAt(join(dir, "home"), WORKSPACE),
    );
    const checkpoint = readConversation(written.paths[0] as string).steps.at(-1);

    expect(checkpoint?.payload.checkpoint?.captured_user_requests).toEqual([
      { text: "Read notes.txt, then the missing one." },
      { text: "One more turn." },
      { text: "Look at this.", media },
      { text: "/compact", media },
      { text: "/compact" },
    ]);
  });
});

// agy renders a user step's settings change from its `user_config` against its `last_user_config`, `from None` where
// the last is absent (measured on 1.6.5: a written step after a checkpoint rendered the block); the exemplar is a
// first step with no last, so every rendered user step after the first gets the exemplar's config as its last.
test("a rendered user step after the first carries the exemplar's user_config as its last_user_config; the first carries none", async () => {
  const profile = profileFixture();
  await withScratch(async (dir) => {
    const document = await readTrajectory(fixtureDb(dir));
    const fresh = { ...document, trajectory: withoutRecords(document.trajectory) };

    const written = await writeTrajectory(fresh, profile, placedAt(dir, WORKSPACE));
    const conversation = readConversation(written.paths[0] as string);
    const users = conversation.steps
      .filter((step) => step.payload.type === "CORTEX_STEP_TYPE_USER_INPUT")
      .map((step) => step.payload.user_input);
    const config = { planner_config: { plan_model: "MODEL_PLACEHOLDER_M341" } };

    expect(users.map((input) => [input?.user_config, input?.last_user_config])).toEqual([
      [config, undefined],
      [config, config],
    ]);
  });
});

// agy stamps a `metadata_index` beside the three ids on some of its own steps; a restamp that rebuilt the identity
// from the three ids alone dropped it.
test("a kept step's identity keeps the metadata_index agy stamped, under the written conversation's ids and row", async () => {
  const profile = profileFixture();
  await withScratch(async (dir) => {
    const fixture = readFixture(CONVERSATION);
    const source = join(dir, "indexed.db");
    writeConversation(source, {
      ...fixture,
      steps: setInUnsafe(fixture.steps, [1, "payload", "metadata", "source_trajectory_step_info"], {
        trajectory_id: fixture.trajectory.trajectory_id,
        step_index: 1,
        cascade_id: fixture.trajectory.cascade_id,
        metadata_index: 7,
      }),
    });
    const document = await readTrajectory(source);

    const written = await writeTrajectory(document, profile, placedAt(dir, WORKSPACE));
    const conversation = readConversation(written.paths[0] as string);
    const info = conversation.steps[1]?.payload.metadata?.source_trajectory_step_info;

    expect(info).toEqual({
      trajectory_id: conversation.trajectory.trajectory_id,
      step_index: 1,
      cascade_id: conversation.trajectory.cascade_id,
      metadata_index: 7,
    });
  });
});

// agy records its workspace as a canonical file URL, so a placement spelled with a trailing separator must not reach
// the store as one, whether the conversation is written whole or started empty.
test("a workspace spelled with a trailing separator stores the same URI as one without, on a written and on a started conversation", async () => {
  const profile = profileFixture();
  await withScratch(async (dir) => {
    const document = await readTrajectory(fixtureDb(dir));
    const firstUri = async (name: string, workspace: string): Promise<string | undefined> => {
      const written = await writeTrajectory(
        document,
        profile,
        placedAt(join(dir, name), workspace),
      );
      return readConversation(written.paths[0] as string).metadata.workspace_uris?.[0];
    };

    const plain = await firstUri("plain", WORKSPACE);
    expect(plain).toBe("file:///home/user/project");
    expect(await firstUri("slashed", `${WORKSPACE}/`)).toBe(plain);

    const started = startConversation("started", {
      home: join(dir, "started"),
      userHome: join(dir, "started"),
      workspace: `${WORKSPACE}/`,
    });
    expect(readConversation(started).metadata.workspace_uris?.[0]).toBe(plain);
  });
});

// A stored step's payload with the stamp the writer renews set aside, so a retained record compares whole.
function unstamped(conversation: Conversation): unknown[] {
  return conversation.steps.map((step) => {
    const metadata =
      step.payload.metadata === undefined
        ? {}
        : omit(step.payload.metadata, ["source_trajectory_step_info"]);

    return { ...step.payload, metadata };
  });
}

/** Every time a step carries, its actions' included: the key, the value, and the step with that time replaced. */
function timesOf(
  step: Step,
): { readonly at: string; readonly time: string; with(time: string): Step }[] {
  const own = (["start_time", "end_time"] as const).flatMap((key) => {
    const time = step[key];
    return time === undefined
      ? []
      : [{ at: key, time, with: (t: string): Step => ({ ...step, [key]: t }) }];
  });
  const actions = (step.actions ?? []).flatMap((action, index) =>
    (["start_time", "end_time"] as const).flatMap((key) => {
      const time = action[key];
      if (time === undefined) return [];
      const with_ = (t: string): Step => {
        const list = [...(step.actions ?? [])];
        list[index] = { ...action, [key]: t };
        return { ...step, actions: list };
      };
      return [{ at: `actions.${index}.${key}`, time, with: with_ }];
    }),
  );

  return [...own, ...actions];
}

// A time respelled to its own instant changes nothing the step says, so the step is written from the record it
// retained, and what agy alone put there (an error step's effect, a checkpoint's step index, a step of a kind the
// reader never renders) survives as it does for an untouched step; the step's own times and its actions' alike.
test("a step with any of its times respelled to its own instant is written from its retained record, as an untouched step is", async () => {
  const profile = profileFixture();
  await withScratch(async (dir) => {
    const shapes = join(dir, "shapes.db");
    buildFixture(SHAPES, shapes);
    for (const [name, source] of [
      ["fixture", fixtureDb(dir)],
      ["shapes", shapes],
    ] as const) {
      const document = await readTrajectory(source);
      const stored = unstamped(readConversation(source));
      const steps = document.trajectory.trajectories[0]?.steps ?? [];
      for (const [index, step] of steps.entries()) {
        for (const timed of timesOf(step)) {
          for (const respelled of respellings(timed.time)) {
            const label = `${name} step ${index} ${timed.at} ${respelled}`;
            const edited = withSteps(document, (list) => {
              list[index] = timed.with(respelled);
              return list;
            });
            const written = await writeTrajectory(
              edited,
              profile,
              placedAt(join(dir, label), WORKSPACE),
            );
            expect(unstamped(readConversation(written.paths[0] as string)), label).toEqual(stored);
          }
        }
      }
    }
  });
});

// agy's own store holds a call's arguments as Go marshals them (GAPS messages), so a written conversation's column
// reads as agy's own: an object already in byte order with none of the five characters (an extensions key and a
// plainly spelled time inside it stay the tool's own JSON) spells as JSON.stringify would, one with nested unsorted
// keys and the five characters does not; either reads back as given.
test.each([
  [
    "keys in byte order, an extensions key and a time inside",
    {
      command: "ls",
      extensions: { "com.example": { kept: true } },
      start_time: "2026-01-01T00:00:00Z",
    },
    '{"command":"ls","extensions":{"com.example":{"kept":true}},"start_time":"2026-01-01T00:00:00Z"}',
  ],
  [
    "nested unsorted keys and the five characters",
    {
      path: "notes.txt & more",
      old: { z: 1, a: "<beta>", rows: { "10": "a", "2": "b" } },
      new: "beta\ngamma\u2028\u2029",
      "\uff5e": "wide",
      "\u{1f600}": "emoji",
    },
    '{"new":"beta\\ngamma\\u2028\\u2029","old":{"a":"\\u003cbeta\\u003e","rows":{"10":"a","2":"b"},"z":1},"path":"notes.txt \\u0026 more","\uff5e":"wide","\u{1f600}":"emoji"}',
  ],
])(
  "a call's arguments are stored as agy's Go marshals them and read back as given: %s",
  async (_case, arguments_, stored) => {
    const profile = profileFixture();
    await withScratch(async (dir) => {
      const document = await readTrajectory(fixtureDb(dir));
      const edited = withSteps(document, (steps) => {
        const planner = steps[1] as Step;
        const [action, ...more] = planner.actions ?? [];
        if (action === undefined) throw new Error("the fixture's second step has no action");
        steps[1] = { ...planner, actions: [{ ...action, arguments: arguments_ }, ...more] };

        return steps;
      });

      const written = await writeTrajectory(edited, profile, placedAt(dir, WORKSPACE));
      const conversation = readConversation(written.paths[0] as string);
      const back = await readTrajectory(written.paths[0] as string);

      expect(conversation.steps[1]?.payload.planner_response?.tool_calls?.[0]?.arguments_json).toBe(
        stored,
      );
      expect(back.trajectory.trajectories[0]?.steps[1]?.actions?.[0]?.arguments).toEqual(
        arguments_,
      );
    });
  },
);

// The fixture's first call and its result, the result stored `copies` more times right after it: the reader folds
// one into the call and gives each copy as a step of its own.
async function withResultCopies(
  dir: string,
  copies: number,
): Promise<{
  readonly document: SessionDocument;
  readonly trajectory: TrajectoryWithSteps;
  readonly action: Action;
}> {
  const fixture = readFixture(CONVERSATION);
  const result = fixture.steps[2];
  if (result?.payload.type !== "CORTEX_STEP_TYPE_GENERIC") {
    throw new Error("the fixture changed shape");
  }
  const steps = [...fixture.steps];
  steps.splice(3, 0, ...Array.from({ length: copies }, () => result));
  const source = join(dir, "copies.db");
  writeConversation(source, {
    ...fixture,
    steps: steps.map((step, idx) => ({ ...step, columns: { ...step.columns, idx } })),
  });
  const document = await readTrajectory(source);
  const [trajectory] = document.trajectory.trajectories;
  const action = trajectory?.steps[1]?.actions?.[0];
  if (trajectory === undefined || action === undefined)
    throw new Error("the fixture changed shape");
  const kept = trajectory.steps.filter(
    (step, index) => index !== 1 && step.actions?.[0]?.action_id === action.action_id,
  );
  expect(kept).toHaveLength(copies);

  return { document, trajectory, action };
}

/** The document with the model's first call replaced by `call`, and the step `at` replaced by `edit` of it. */
function withFirstCall(
  document: SessionDocument,
  trajectory: TrajectoryWithSteps,
  call: Action,
  at?: { readonly index: number; readonly edit: (step: Step) => Step },
): SessionDocument {
  const steps = trajectory.steps.map((step, index) => {
    if (index === 1) return { ...step, actions: [call] };

    return at?.index === index ? at.edit(step) : step;
  });

  return {
    ...document,
    trajectory: { ...document.trajectory, trajectories: [{ ...trajectory, steps }] },
  };
}

// A retained copy of a result sits right after the model's step and names its call; whether the reader would fold
// it in is judged on the calls the drops leave, and every consecutive copy goes, since a drop moves the next up.
test("a call left unanswered beside a retained copy of its result refuses, as the copy would read back as the answer", async () => {
  const profile = profileFixture();
  await withScratch(async (dir) => {
    const { document, trajectory, action } = await withResultCopies(dir, 1);
    const unanswering = withFirstCall(document, trajectory, unanswered(action));
    const refusal = await writeTrajectory(
      unanswering,
      profile,
      placedAt(join(dir, "a"), WORKSPACE),
    ).then(
      () => undefined,
      (thrown: unknown) => thrown,
    );
    expect(refusal).toBeInstanceOf(UnsupportedFieldsError);
    expect((refusal as UnsupportedFieldsError).paths).toEqual(["steps[2]"]);

    const { reduced } = expectOnePass(unsupportedFields, unanswering.trajectory, "retained copy");
    const written = await writeTrajectory(
      { ...unanswering, trajectory: reduced },
      profile,
      placedAt(join(dir, "b"), WORKSPACE),
    );
    const back = await readTrajectory(written.paths[0] as string);
    const call = back.trajectory.trajectories[0]?.steps[1]?.actions?.[0];
    expect(call?.action_id).toBe(action.action_id);
    expect(call?.output).toBeUndefined();
  });
});

test("three retained copies of an unanswered call's result go in one pass, since each drop moves the next copy up to the call", async () => {
  const profile = profileFixture();
  await withScratch(async (dir) => {
    const { document, trajectory, action } = await withResultCopies(dir, 3);
    const unanswering = withFirstCall(document, trajectory, unanswered(action));
    expect(unsupportedFields(unanswering.trajectory).map((field) => field.path)).toEqual([
      "steps[2]",
      "steps[3]",
      "steps[4]",
    ]);
    const { reduced } = expectOnePass(unsupportedFields, unanswering.trajectory, "three copies");
    const written = await writeTrajectory(
      { ...unanswering, trajectory: reduced },
      profile,
      placedAt(join(dir, "b"), WORKSPACE),
    );
    const back = await readTrajectory(written.paths[0] as string);
    const steps = back.trajectory.trajectories[0]?.steps ?? [];
    expect(steps).toHaveLength(reduced.trajectories[0]?.steps.length ?? -1);
    expect(steps[1]?.actions?.[0]?.output).toBeUndefined();
  });
});

test("a call the wire drops frees no copy: an unanswered call with an empty name goes with its marker, and the retained copy stays as a step of its own", async () => {
  const profile = profileFixture();
  await withScratch(async (dir) => {
    const { document, trajectory, action } = await withResultCopies(dir, 1);
    const nameless = withFirstCall(document, trajectory, { ...unanswered(action), name: "" });
    const marker = (trajectory.steps[1] as Step).content?.findIndex(
      (part) => part.type === "action",
    );
    // The one call gone, `tools` would read back as completed, so the stop reason goes with the actions.
    expect(unsupportedFields(nameless.trajectory).map((field) => field.path)).toEqual([
      `steps[1].content[${marker}]`,
      "steps[1].actions",
      "steps[1].stop_reason",
    ]);
    const { reduced } = expectOnePass(unsupportedFields, nameless.trajectory, "nameless call");
    const written = await writeTrajectory(
      { ...nameless, trajectory: reduced },
      profile,
      placedAt(join(dir, "b"), WORKSPACE),
    );
    const back = await readTrajectory(written.paths[0] as string);
    const steps = back.trajectory.trajectories[0]?.steps ?? [];
    expect(steps).toHaveLength(reduced.trajectories[0]?.steps.length ?? -1);
    expect(steps[2]?.actions?.[0]?.action_id).toBe(action.action_id);
  });
});

test("an output refused whole leaves its call unanswered, so the retained copy goes in the same pass", async () => {
  const profile = profileFixture();
  await withScratch(async (dir) => {
    const { document, trajectory, action } = await withResultCopies(dir, 1);
    const emptied = withFirstCall(document, trajectory, { ...unanswered(action), output: [] });
    expect(unsupportedFields(emptied.trajectory).map((field) => field.path)).toEqual([
      "steps[1].actions[0].output",
      "steps[2]",
    ]);
    const { reduced } = expectOnePass(unsupportedFields, emptied.trajectory, "empty output");
    const written = await writeTrajectory(
      { ...emptied, trajectory: reduced },
      profile,
      placedAt(join(dir, "b"), WORKSPACE),
    );
    const back = await readTrajectory(written.paths[0] as string);
    expect(back.trajectory.trajectories[0]?.steps[1]?.actions?.[0]?.output).toBeUndefined();
  });
});

test("a retained copy carrying a foreign extension goes whole, nothing named under it", async () => {
  await withScratch(async (dir) => {
    const { document, trajectory, action } = await withResultCopies(dir, 1);
    const extended = withFirstCall(document, trajectory, unanswered(action), {
      index: 2,
      edit: (step) => ({
        ...step,
        extensions: { ...step.extensions, "com.example.other": { x: 1 } },
      }),
    });
    expect(unsupportedFields(extended.trajectory).map((field) => field.path)).toEqual(["steps[2]"]);
    expectOnePass(unsupportedFields, extended.trajectory, "extended copy");
  });
});

// The fixture's first result as a bare record: the call's id, no result body, no times, status done; hand-authored
// to exercise the reader's folding (agy replays such a step as an empty output, GAPS `bare-results`).
function bareResult(fixture: Conversation): Conversation["steps"][number] {
  const result = fixture.steps[2];
  if (result?.payload.type !== "CORTEX_STEP_TYPE_GENERIC") {
    throw new Error("the fixture changed shape");
  }
  const payload = omit(result.payload, ["generic"]);
  const metadata =
    payload.metadata === undefined ? {} : omit(payload.metadata, ["created_at", "completed_at"]);

  return { ...result, payload: { ...payload, metadata } };
}

// Two tool steps the reader gave as steps of their own, each with an unanswered call: written back as the generic
// steps they were, which fold into nothing, so the walk names neither.
test("tool steps read as steps of their own, each with an unanswered call, write back as they were, and the walk names nothing", async () => {
  const profile = profileFixture();
  const fixture = readFixture(CONVERSATION);
  // No result and no times: the call these steps carry has not run.
  const orphan: Conversation["steps"][number] = setInUnsafe(
    bareResult(fixture),
    ["payload", "metadata", "tool_call"],
    { id: "call_orphan", name: "read_file" },
  );
  const steps = [...fixture.steps];
  steps.splice(3, 0, orphan, orphan);
  const conversation = {
    ...fixture,
    steps: steps.map((step, idx) => ({ ...step, columns: { ...step.columns, idx } })),
  };
  await withScratch(async (dir) => {
    const source = join(dir, "orphans.db");
    writeConversation(source, conversation);
    const document = await readTrajectory(source);
    // The fixture's result folds into its call, so the two orphans read as the steps right after the model's.
    const read = document.trajectory.trajectories[0]?.steps ?? [];
    const orphans = read.flatMap((step, index) =>
      step.actions?.[0]?.action_id === "call_orphan" ? [index] : [],
    );
    expect(orphans).toEqual([2, 3]);
    for (const index of orphans) {
      expect(read[index]?.source).toBe("agent");
      expect(
        read[index]?.actions?.map((call) => [call.output, call.start_time, call.end_time]),
      ).toEqual([[undefined, undefined, undefined]]);
    }
    expect(unsupportedFields(document.trajectory)).toEqual([]);

    const written = await writeTrajectory(document, profile, placedAt(join(dir, "a"), WORKSPACE));
    expect(
      readConversation(written.paths[0] as string).steps.map((step) => step.payload.type),
    ).toEqual(conversation.steps.map((step) => step.payload.type));
  });
});

// The fixture's stored steps with `edit` applied to the list, re-indexed as the store holds them.
function withStoredSteps(
  fixture: Conversation,
  edit: (steps: Conversation["steps"]) => Conversation["steps"],
): Conversation {
  return {
    ...fixture,
    steps: edit([...fixture.steps]).map((step, idx) => ({
      ...step,
      columns: { ...step.columns, idx },
    })),
  };
}

// A bare result record folds into its call like any other: the call is answered by the record the writer keeps,
// not by an output or a time, so the copy after it stands as a step of its own and the walk names nothing.
test("a bare result record answers its call: the reader's own output, one copy folded and one left standing, passes the walk and writes back as it was", async () => {
  const profile = profileFixture();
  const fixture = readFixture(CONVERSATION);
  const bare = bareResult(fixture);
  const conversation = withStoredSteps(fixture, (steps) => steps.toSpliced(2, 1, bare, bare));
  await withScratch(async (dir) => {
    const source = join(dir, "bare.db");
    writeConversation(source, conversation);
    const document = await readTrajectory(source);
    const read = document.trajectory.trajectories[0]?.steps ?? [];
    const call = read[1]?.actions?.[0];
    expect([call?.output, call?.start_time, call?.end_time]).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
    expect(call?.extensions?.[VERBATIM_EXTENSION_NAMESPACE]).toBeDefined();
    expect(read[2]?.actions?.[0]?.action_id).toBe(call?.action_id);
    expect(unsupportedFields(document.trajectory).map((field) => field.path)).toEqual([]);

    const written = await writeTrajectory(document, profile, placedAt(join(dir, "a"), WORKSPACE));
    expect(
      readConversation(written.paths[0] as string).steps.map((step) => step.payload.type),
    ).toEqual(conversation.steps.map((step) => step.payload.type));
  });
});

// Whether a step after the model's is a copy the reader would fold is judged on the steps the walk's own drops
// leave: a bare copy's own refused field does not keep it from being the kept tool step it is once that is gone.
test("a bare retained copy whose call gained an empty output goes whole in one pass, nothing named beneath it", async () => {
  const profile = profileFixture();
  const fixture = readFixture(CONVERSATION);
  const bare = bareResult(fixture);
  const conversation = withStoredSteps(fixture, (steps) => steps.toSpliced(2, 1, bare, bare));
  await withScratch(async (dir) => {
    const source = join(dir, "bare.db");
    writeConversation(source, conversation);
    const document = await readTrajectory(source);
    const [trajectory] = document.trajectory.trajectories;
    const action = trajectory?.steps[1]?.actions?.[0];
    if (trajectory === undefined || action === undefined) {
      throw new Error("the fixture changed shape");
    }
    const emptied = withFirstCall(document, trajectory, unanswered(action), {
      index: 2,
      edit: (step) => ({
        ...step,
        actions: (step.actions ?? []).map((call) => ({ ...call, output: [] })),
      }),
    });
    expect(unsupportedFields(emptied.trajectory).map((field) => field.path)).toEqual(["steps[2]"]);
    const { reduced } = expectOnePass(unsupportedFields, emptied.trajectory, "emptied copy");
    const written = await writeTrajectory(
      { ...emptied, trajectory: reduced },
      profile,
      placedAt(join(dir, "b"), WORKSPACE),
    );
    const back = await readTrajectory(written.paths[0] as string);
    expect(back.trajectory.trajectories[0]?.steps[1]?.actions?.[0]?.output).toBeUndefined();
  });
});

// A full copy that lost its output is a changed tool step, written from the ATIF as the model's step and its
// result, not the kept copy the reader would fold: the output alone is named, and the rest writes back.
test("a full retained copy whose call lost its output is a changed step, the output alone named", async () => {
  const profile = profileFixture();
  await withScratch(async (dir) => {
    const { document, trajectory, action } = await withResultCopies(dir, 1);
    const emptied = withFirstCall(document, trajectory, unanswered(action), {
      index: 2,
      edit: (step) => ({
        ...step,
        actions: (step.actions ?? []).map((call) => ({ ...call, output: [] })),
      }),
    });
    expect(unsupportedFields(emptied.trajectory).map((field) => field.path)).toEqual([
      "steps[2].actions[0].output",
    ]);
    const { reduced } = expectOnePass(unsupportedFields, emptied.trajectory, "changed copy");
    const written = await writeTrajectory(
      { ...emptied, trajectory: reduced },
      profile,
      placedAt(join(dir, "b"), WORKSPACE),
    );
    const back = await readTrajectory(written.paths[0] as string);
    const steps = back.trajectory.trajectories[0]?.steps ?? [];
    expect(steps[1]?.actions?.[0]?.output).toBeUndefined();
    expect(steps[2]?.actions?.[0]?.action_id).toBe(action.action_id);
    expect(steps[2]?.actions?.[0]?.output).toBeUndefined();
  });
});

test("a retained copy that gained an agent name goes whole in one pass, nothing named beneath it", async () => {
  await withScratch(async (dir) => {
    const { document, trajectory, action } = await withResultCopies(dir, 1);
    const named = withFirstCall(document, trajectory, unanswered(action), {
      index: 2,
      edit: (step) => ({ ...step, agent_name: "helper" }),
    });
    expect(unsupportedFields(named.trajectory).map((field) => field.path)).toEqual(["steps[2]"]);
    expectOnePass(unsupportedFields, named.trajectory, "named copy");
  });
});

// A tool step kept as read is never the model's step that folds results, judged once its own drops are gone: an
// orphan with an agent name loses the name alone, and the orphan after it stands.
test("an orphan tool step with an agent name loses the name alone, and the orphan after it is not its result", async () => {
  const profile = profileFixture();
  const fixture = readFixture(CONVERSATION);
  const orphan = {
    ...bareResult(fixture),
    payload: {
      ...bareResult(fixture).payload,
      metadata: {
        ...bareResult(fixture).payload.metadata,
        tool_call: { id: "call_orphan", name: "read_file" },
      },
    },
  };
  const conversation = withStoredSteps(fixture, (steps) => steps.toSpliced(3, 0, orphan, orphan));
  await withScratch(async (dir) => {
    const source = join(dir, "orphans.db");
    writeConversation(source, conversation);
    const document = await readTrajectory(source);
    const [trajectory] = document.trajectory.trajectories;
    if (trajectory === undefined) throw new Error("the fixture changed shape");
    expect(trajectory.steps[2]?.actions?.[0]?.action_id).toBe("call_orphan");
    const named = planted(document, ["trajectories", 0, "steps", 2, "agent_name"], "helper");
    expect(unsupportedFields(named.trajectory).map((field) => field.path)).toEqual([
      "steps[2].agent_name",
    ]);
    const { reduced } = expectOnePass(unsupportedFields, named.trajectory, "named orphan");
    const written = await writeTrajectory(
      { ...named, trajectory: reduced },
      profile,
      placedAt(join(dir, "a"), WORKSPACE),
    );
    expect(
      readConversation(written.paths[0] as string).steps.map((step) => step.payload.type),
    ).toEqual(conversation.steps.map((step) => step.payload.type));
  });
});

// A step refused whole is no step of the written list, so the lookahead for copies passes over it.
test("a copy behind a foreign-kind step that goes whole goes in the same pass", async () => {
  const profile = profileFixture();
  const fixture = readFixture(CONVERSATION);
  const result = fixture.steps[2];
  if (result?.payload.type !== "CORTEX_STEP_TYPE_GENERIC") {
    throw new Error("the fixture changed shape");
  }
  const history: Conversation["steps"][number] = {
    columns: { idx: 0, step_format: 0, has_subtrajectory: 0 },
    payload: {
      type: "CORTEX_STEP_TYPE_CONVERSATION_HISTORY",
      status: "CORTEX_STEP_STATUS_DONE",
      metadata: { created_at: { seconds: "1767225800" }, source: "CORTEX_STEP_SOURCE_SYSTEM" },
    },
  };
  const conversation = withStoredSteps(fixture, (steps) => steps.toSpliced(3, 0, history, result));
  await withScratch(async (dir) => {
    const source = join(dir, "history.db");
    writeConversation(source, conversation);
    const document = await readTrajectory(source);
    const [trajectory] = document.trajectory.trajectories;
    const action = trajectory?.steps[1]?.actions?.[0];
    if (trajectory === undefined || action === undefined) {
      throw new Error("the fixture changed shape");
    }
    expect(trajectory.steps[3]?.actions?.[0]?.action_id).toBe(action.action_id);
    const edited = withFirstCall(document, trajectory, unanswered(action), {
      index: 2,
      edit: (step) => ({ ...step, content: [{ type: "text", text: "edited" }] }),
    });
    expect(unsupportedFields(edited.trajectory).map((field) => field.path)).toEqual([
      "steps[2]",
      "steps[3]",
    ]);
    const { reduced } = expectOnePass(unsupportedFields, edited.trajectory, "history then copy");
    const written = await writeTrajectory(
      { ...edited, trajectory: reduced },
      profile,
      placedAt(join(dir, "b"), WORKSPACE),
    );
    const back = await readTrajectory(written.paths[0] as string);
    expect(back.trajectory.trajectories[0]?.steps[1]?.actions?.[0]?.output).toBeUndefined();
  });
});

test("a tool step read as a step of its own writes back as that one step unchanged, and as a model step with its result once edited", async () => {
  const profile = profileFixture();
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

    const same = await writeTrajectory(document, profile, placedAt(join(dir, "a"), WORKSPACE));
    const retained = readConversation(same.paths[0] as string);
    // Every payload whole, the renewed stamp aside, and every column: the orphan's record among them.
    expect(unstamped(retained)).toEqual(unstamped(orphan));
    expect(retained.steps.map((step) => step.columns)).toEqual(
      orphan.steps.map((step) => step.columns),
    );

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

    const changed = await writeTrajectory(edited, profile, placedAt(join(dir, "b"), WORKSPACE));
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
  const profile = profileFixture();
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

      return writeTrajectory(edited, profile, placedAt(join(dir, home), WORKSPACE));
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
  const profile = profileFixture();
  const fixture = readFixture(CONVERSATION);
  const opaque: Conversation["steps"][number] = {
    columns: { idx: 13, step_format: 0, has_subtrajectory: 0 },
    payload: {
      type: "CORTEX_STEP_TYPE_GIT_COMMIT",
      status: "CORTEX_STEP_STATUS_DONE",
      metadata: { created_at: { seconds: "1767225800" }, source: "CORTEX_STEP_SOURCE_MODEL" },
    },
  };
  const stored = { ...fixture, steps: [...fixture.steps, opaque] };
  await withScratch(async (dir) => {
    const source = join(dir, "opaque.db");
    writeConversation(source, stored);
    const document = await readTrajectory(source);

    const same = await writeTrajectory(document, profile, placedAt(join(dir, "a"), WORKSPACE));
    const retained = readConversation(same.paths[0] as string);
    // Every payload whole, the renewed stamp aside, and every column: the opaque step's record among them.
    expect(unstamped(retained)).toEqual(unstamped(stored));
    expect(retained.steps.map((step) => step.columns)).toEqual(
      stored.steps.map((step) => step.columns),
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

    const rejected = writeTrajectory(edited, profile, placedAt(join(dir, "b"), WORKSPACE));
    await expect(rejected).rejects.toBeInstanceOf(UnsupportedFieldsError);
    await expect(rejected).rejects.toMatchObject({ paths: [`steps[${steps.length - 1}]`] });
  });
});

// An id the writer minted is a version 4 UUID (randomUUID), never the document's own.
function expectMinted(id: string): void {
  expect([validate(id), version(id)]).toEqual([true, 4]);
}

// The id the derive writes into the prompt is the one the writer names the conversation by, so the two share one
// rule: the session id, else the trajectory id, whichever is a UUID, else a minted one.
test("a document with no session id is written under its trajectory id when that is one plain path segment, else under a minted one", async () => {
  const profile = profileFixture();
  await withScratch(async (dir) => {
    const document = await readTrajectory(fixtureDb(dir));
    const [trajectory] = document.trajectory.trajectories;
    if (trajectory === undefined) throw new Error("the fixture has no trajectory");
    const unsessioned = omit(trajectory, ["session_id"]);
    // No session id anywhere: the record goes with the link, since a record no trajectory names derives nothing
    // and its declared start would be refused by its path.
    const withTrajectory = (entry: typeof unsessioned): SessionDocument => ({
      ...document,
      trajectory: { ...document.trajectory, sessions: [], trajectories: [entry] },
    });

    const byTrajectory = await writeTrajectory(
      withTrajectory(unsessioned),
      profile,
      placedAt(join(dir, "by-trajectory"), WORKSPACE),
    );
    expect(byTrajectory.sessionId).toBe(trajectory.trajectory_id);
    expect(readConversation(byTrajectory.paths[0] as string).trajectory.cascade_id).toBe(
      trajectory.trajectory_id,
    );

    const plain = await writeTrajectory(
      withTrajectory({ ...unsessioned, trajectory_id: "fresh" }),
      profile,
      placedAt(join(dir, "plain"), WORKSPACE),
    );
    expect(plain.sessionId).toBe("fresh");
    expectMinted(readConversation(plain.paths[0] as string).trajectory.trajectory_id);

    const minted = await writeTrajectory(
      withTrajectory({ ...unsessioned, trajectory_id: "not one/segment" }),
      profile,
      placedAt(join(dir, "minted"), WORKSPACE),
    );
    expectMinted(minted.sessionId);
    expect(minted.sessionId).not.toBe(trajectory.trajectory_id);

    // A lone surrogate fits neither grammar, so both ids are minted: the one store where such an id is no
    // refusal, since it hashes nothing and spells nothing of it.
    const lone = await writeTrajectory(
      withTrajectory({ ...unsessioned, trajectory_id: LONE }),
      profile,
      placedAt(join(dir, "lone"), WORKSPACE),
    );
    expectMinted(lone.sessionId);
    expectMinted(readConversation(lone.paths[0] as string).trajectory.trajectory_id);
  });
});

// The fixture's planner and its result, the call's arguments as `argumentsJson` says (none when undefined), the
// result bare and stored twice: the reader answers the call with the first and gives the second as a step of its
// own, the kept copy the rules at the drop boundary judge.
function withBareCopies(fixture: Conversation, argumentsJson?: string): Conversation {
  const planner = fixture.steps[1];
  const response = planner?.payload.planner_response;
  if (planner === undefined || response === undefined) {
    throw new Error("the fixture changed shape");
  }
  const call = {
    id: "call_1",
    name: "read_file",
    ...(argumentsJson === undefined ? {} : { arguments_json: argumentsJson }),
  };
  const bare = bareResult(fixture);
  const copy = {
    ...bare,
    payload: { ...bare.payload, metadata: { ...bare.payload.metadata, tool_call: call } },
  };
  const called = {
    ...planner,
    payload: { ...planner.payload, planner_response: { ...response, tool_calls: [call] } },
  };

  return withStoredSteps(fixture, (steps) => steps.toSpliced(1, 2, called, copy, copy));
}

// Whether the copy after the model's step is one the reader would fold, and what the read-back gives, is judged on
// the step list every drop of the pass leaves: the rules' and the encoding's, folded as refusalOf folds them. A
// kept planner whose only argument goes is the kept step it was once the argument record is gone whole, so the copy
// stands; one whose extra argument goes beside the one the record keeps is kept too; neither takes a second pass.
test.each([
  [
    "a lone surrogate as the only argument of a kept call",
    undefined,
    { bad: LONE },
    undefined,
    ["steps[1].actions[0].arguments.bad"],
  ],
  [
    "an unsafe count as the only argument, beside a copy with a refusal of its own",
    undefined,
    { a: 2 ** 53 },
    (step: Step): Step => ({ ...step, citations: [{ uri: "https://example.com/" }] }),
    ["steps[1].actions[0].arguments.a", "steps[2].citations"],
  ],
  [
    "an unsafe count beside the argument the record keeps",
    '{"x":1}',
    { x: 1, y: 2 ** 53 },
    undefined,
    ["steps[1].actions[0].arguments.y"],
  ],
])(
  "%s is named by path and the copy after the call stands, in one pass",
  async (name, argumentsJson, args, editCopy, refused) => {
    const conversation = withBareCopies(readFixture(CONVERSATION), argumentsJson);
    await withScratch(async (dir) => {
      const source = join(dir, "copies.db");
      writeConversation(source, conversation);
      const document = await readTrajectory(source);
      const [trajectory] = document.trajectory.trajectories;
      const action = trajectory?.steps[1]?.actions?.[0];
      if (trajectory === undefined || action === undefined) {
        throw new Error("the fixture changed shape");
      }
      expect(trajectory.steps[2]?.actions?.[0]?.action_id).toBe(action.action_id);
      const edited = withFirstCall(
        document,
        trajectory,
        { ...action, arguments: args },
        editCopy === undefined ? undefined : { index: 2, edit: editCopy },
      );
      expect(unsupportedFields(edited.trajectory).map((field) => field.path)).toEqual(refused);
      expectOnePass(unsupportedFields, edited.trajectory, name);
    });
  },
);

// Measured on 1.6.7 (GAPS `output-cut`): agy keeps a run_command result past 10,240 bytes as a preview naming the
// file under the conversation's brain folder, the whole text in the file; read_file pages itself and keeps no file.
// The writer spells the same store: the preview under the claimed home, the written id and row; ATIF keeps the
// whole text, so the written conversation reads back as the document given.
test("a run_command result past agy's limit is written as the preview naming the brain's file, which holds the whole text, and reads back whole; a short one and another tool's long one stand as given", async () => {
  const profile = profileFixture();
  // The head carries lines spelled like agy's notices, which the read-back must see past (`cutOf`).
  const long = `<truncated 500 bytes>\n<truncated 1 of 2 bytes from the middle of the output>\n${"x".repeat(OUTPUT_LIMIT)}`;
  const document: SessionDocument = {
    trajectory: suiteDocument("sess-long-output", [
      userStep("Run it, then read it."),
      agentStep("Running.", [
        toolAction("call-long", "run_command", { CommandLine: "yes x | head -c 10241" }, long),
      ]),
      agentStep("Reading.", [
        toolAction("call-read", "read_file", { Path: `${WORKSPACE}/big.txt` }, long),
      ]),
      agentStep("Checking.", [
        toolAction("call-short", "run_command", { CommandLine: "printf ok" }, "ok"),
      ]),
      agentStep("Done."),
    ]),
    blobs: new Map(),
  };
  await withScratch(async (dir) => {
    const written = await writeTrajectory(document, profile, placedAt(dir, WORKSPACE));
    const conversation = readConversation(written.paths[0] as string);
    const results = conversation.steps.flatMap((step) =>
      step.payload.type === "CORTEX_STEP_TYPE_GENERIC" ? [step] : [],
    );
    const [cut, read, short] = results.map((step) => step.payload.generic?.result);
    const file = outputPath(dir, "sess-long-output", 2);
    const uri = pathToFileURL(file).href;

    expect(written.sessionId).toBe("sess-long-output");
    expect(results.map((step) => step.columns.idx)).toEqual([2, 4, 6]);
    expect(
      cut?.result?.startsWith(
        `The tool's output was truncated due to being too long. You can find the full output in a file at ${uri}.\n\nHere is a preview with the middle of the output truncated:\n<truncated 500 bytes>\n`,
      ),
    ).toBe(true);
    expect(cutOf(cut?.result ?? "")).toEqual({ uri, total: Buffer.byteLength(long) });
    expect(Buffer.byteLength(cut?.result ?? "")).toBeLessThanOrEqual(OUTPUT_LIMIT);
    expect(cut?.full_output_uri).toBe(uri);
    expect(readFileSync(file, "utf8")).toBe(long);
    expect(read).toEqual({ result: long });
    expect(short).toEqual({ result: "ok" });
    expect(existsSync(outputPath(dir, "sess-long-output", 4))).toBe(false);
    expect(existsSync(outputPath(dir, "sess-long-output", 6))).toBe(false);

    expect(written.paths.slice(1)).toEqual([file]);

    const back = await readTrajectory(written.paths[0] as string);
    const steps = back.trajectory.trajectories[0]?.steps ?? [];
    expect(steps.map((step) => textOf(step.actions?.[0]?.output))).toEqual([
      "",
      long,
      long,
      "ok",
      "",
    ]);
  });
});

/** The fixture conversation with its first tool call a run_command whose result is agy's preview of `whole` under `uri`, as agy stores one at row 2. */
function withPreviewResult(whole: string, uri: string): Conversation {
  const fixture = readFixture(CONVERSATION);
  const call = {
    id: "call_1",
    name: "run_command",
    arguments_json: '{"CommandLine":"seq 1 3000"}',
  };

  return setInUnsafe(
    setInUnsafe(fixture, ["steps", 1, "payload", "planner_response", "tool_calls", 0], call),
    ["steps", 2, "payload"],
    {
      ...(fixture.steps[2] as Conversation["steps"][number]).payload,
      metadata: { ...fixture.steps[2]?.payload.metadata, tool_call: call },
      generic: {
        args: { CommandLine: "seq 1 3000" },
        result: { result: cutOutput(whole, uri), full_output_uri: uri },
      },
    },
  ) as Conversation;
}

// agy's own conversation keeps the whole text in the brain's file beside the store, which the reader gives back
// (GAPS `output-cut`); the record it keeps is agy's, so a step read whole is unchanged since read and written back
// as agy wrote it, identity aside: the preview and `full_output_uri` spelled under the new home and row as agy would
// spell them there, the whole text in the file beside the new store, which the session's file list names. A store
// read without its mirror gives the preview, which is then the action's own text: unchanged too, kept as read, and
// no file to write.
test("to(from(s)) on a conversation holding agy's preview keeps the record as read, its identity and file path restamped, and writes the whole text beside the new store; read without the file, the preview stands and none is written", async () => {
  const profile = profileFixture();
  const whole = "y".repeat(12_000);
  const id = readFixture(CONVERSATION).trajectory.cascade_id;
  const uri = `file:///home/user/.gemini/antigravity-cli/brain/${id}/.system_generated/steps/2/output.txt`;
  const conversation = withPreviewResult(whole, uri);
  const preview = conversation.steps[2]?.payload.generic?.result?.result ?? "";
  const sansIdentity = (step: Conversation["steps"][number] | undefined) => ({
    columns: step?.columns,
    payload: {
      ...step?.payload,
      metadata: omit(step?.payload.metadata ?? {}, ["source_trajectory_step_info"]),
      generic: {
        ...step?.payload.generic,
        result: omit(step?.payload.generic?.result ?? {}, ["result", "full_output_uri"]),
      },
    },
  });

  // What each read gives and each write leaves, with the file beside the store and without it.
  const roundTrip = async (dir: string, mirrored: boolean) => {
    const store = join(dir, "store", "conversations");
    const db = join(store, `${id}.db`);
    mkdirSync(store, { recursive: true });
    writeConversation(db, conversation);
    const file = join(dir, "store", "brain", id, ".system_generated", "steps", "2", "output.txt");
    if (mirrored) outputFileSync(file, whole);
    const home = join(dir, "home");
    const beside = outputPath(home, id, 2);
    const restamped = pathToFileURL(beside).href;
    const expected = mirrored
      ? { output: whole, preview: cutOutput(whole, restamped), uri: restamped, files: [beside] }
      : { output: preview, preview, uri, files: [] };

    const read = await readTrajectory(db);
    expect(textOf(read.trajectory.trajectories[0]?.steps[1]?.actions?.[0]?.output)).toBe(
      expected.output,
    );

    const written = await writeTrajectory(read, profile, placedAt(home, WORKSPACE));
    const back = readConversation(written.paths[0] as string);
    expect(written.sessionId).toBe(id);
    expect(sansIdentity(back.steps[2])).toEqual(sansIdentity(conversation.steps[2]));
    expect(back.steps[2]?.payload.generic?.result?.result).toBe(expected.preview);
    expect(back.steps[2]?.payload.generic?.result?.full_output_uri).toBe(expected.uri);
    expect(written.paths.slice(1)).toEqual(expected.files);
    expect(existsSync(beside) ? readFileSync(beside, "utf8") : undefined).toBe(
      mirrored ? whole : undefined,
    );

    const again = await readTrajectory(written.paths[0] as string);
    expect(textOf(again.trajectory.trajectories[0]?.steps[1]?.actions?.[0]?.output)).toBe(
      expected.output,
    );
  };

  await withScratch((dir) => roundTrip(dir, true));
  await withScratch((dir) => roundTrip(dir, false));
});

// The session's file list names every output file the writer left, by row in number order (the directory names
// them in name order, where 10 sorts before 2), so a session copied through the list carries each whole text.
test("the session's file list names the database and the output files at every row in row order, as the writer returned them", async () => {
  const profile = profileFixture();
  const long = "x".repeat(OUTPUT_LIMIT + 1);
  const short = (id: string) =>
    agentStep("Checking.", [toolAction(id, "run_command", { CommandLine: "printf ok" }, "ok")]);
  const document: SessionDocument = {
    trajectory: suiteDocument("sess-two-long-outputs", [
      userStep("Run it twice."),
      agentStep("Running.", [
        toolAction("call-first", "run_command", { CommandLine: "yes x | head -c 10241" }, long),
      ]),
      short("call-a"),
      short("call-b"),
      short("call-c"),
      agentStep("Running again.", [
        toolAction("call-last", "run_command", { CommandLine: "yes x | head -c 10241" }, long),
      ]),
      agentStep("Done."),
    ]),
    blobs: new Map(),
  };
  await withScratch(async (dir) => {
    const written = await writeTrajectory(document, profile, placedAt(dir, WORKSPACE));
    const outputs = [2, 10].map((row) => outputPath(dir, "sess-two-long-outputs", row));

    expect(written.paths).toEqual([written.paths[0] as string, ...outputs]);
    expect(files(dir, "sess-two-long-outputs")).toEqual(written.paths);
    expect(outputs.map((file) => readFileSync(file, "utf8"))).toEqual([long, long]);
  });
});

// A kept preview moved to a later row by a step written before it is spelled under that row, as agy would spell it
// there, and the file stands at that row.
test("a kept preview shifted to a later row is spelled under the new row, the file beside it", async () => {
  const profile = profileFixture();
  const whole = "y".repeat(12_000);
  const id = readFixture(CONVERSATION).trajectory.cascade_id;
  const uri = `file:///home/user/.gemini/antigravity-cli/brain/${id}/.system_generated/steps/2/output.txt`;
  await withScratch(async (dir) => {
    const store = join(dir, "store");
    const db = join(store, `${id}.db`);
    mkdirSync(store, { recursive: true });
    writeConversation(db, withPreviewResult(whole, uri));
    outputFileSync(
      join(store, "brain", id, ".system_generated", "steps", "2", "output.txt"),
      whole,
    );

    const read = await readTrajectory(db);
    const shifted = withSteps(read, (steps) => [
      steps[0] as Step,
      { source: "system", content: [{ type: "text", text: "Noted." }] },
      ...steps.slice(1),
    ]);
    const home = join(dir, "home");
    const written = await writeTrajectory(shifted, profile, placedAt(home, WORKSPACE));
    const back = readConversation(written.paths[0] as string);
    const beside = outputPath(home, written.sessionId, 3);
    const result = back.steps[3]?.payload.generic?.result;

    expect(back.steps[3]?.payload.metadata?.tool_call?.name).toBe("run_command");
    expect(result?.result).toBe(cutOutput(whole, pathToFileURL(beside).href));
    expect(result?.full_output_uri).toBe(pathToFileURL(beside).href);
    expect(written.paths.slice(1)).toEqual([beside]);
    expect(readFileSync(beside, "utf8")).toBe(whole);
    const again = await readTrajectory(written.paths[0] as string);
    expect(textOf(again.trajectory.trajectories[0]?.steps[2]?.actions?.[0]?.output)).toBe(whole);
  });
});

// An edit to the whole text moves the preview where it reaches the head or the tail, so the step is changed and
// rendered anew: the preview then names the new store's own file (the written id and row), and the file holds the
// edited text.
test("a kept preview whose whole text was edited is rendered anew under the new store's file, which holds the edited text", async () => {
  const profile = profileFixture();
  const whole = "y".repeat(12_000);
  const id = readFixture(CONVERSATION).trajectory.cascade_id;
  const uri = `file:///home/user/.gemini/antigravity-cli/brain/${id}/.system_generated/steps/2/output.txt`;
  await withScratch(async (dir) => {
    const store = join(dir, "store");
    const db = join(store, `${id}.db`);
    mkdirSync(store, { recursive: true });
    writeConversation(db, withPreviewResult(whole, uri));
    outputFileSync(
      join(store, "brain", id, ".system_generated", "steps", "2", "output.txt"),
      whole,
    );

    const read = await readTrajectory(db);
    const edited = withSteps(read, (steps) => {
      const planner = steps[1] as Step;
      const action = planner.actions?.[0] as Action;
      steps[1] = {
        ...planner,
        actions: [{ ...action, output: [{ type: "text", text: `edited ${whole}` }] }],
      };

      return steps;
    });
    const home = join(dir, "home");
    const written = await writeTrajectory(edited, profile, placedAt(home, WORKSPACE));
    const back = readConversation(written.paths[0] as string);
    const beside = outputPath(home, written.sessionId, 2);
    const result = back.steps[2]?.payload.generic?.result;

    expect(cutOf(result?.result ?? "")).toEqual({
      uri: pathToFileURL(beside).href,
      total: 12_007,
    });
    expect(result?.full_output_uri).toBe(pathToFileURL(beside).href);
    expect(readFileSync(beside, "utf8")).toBe(`edited ${whole}`);
  });
});
