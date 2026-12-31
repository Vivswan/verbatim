// A reader change that dropped a field, paired a tool result with the wrong call, or stopped marking the text agy
// injects would still produce a valid document; these pin each step kind's ATIF against a hand-authored
// expectation and every record against the stored step it came from.

import { expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";
import { getInUnsafe, setInManyUnsafe } from "@thi.ng/paths";
import { Array as Arr } from "effect";
import { modelOf } from "../../../../src/atif/document/model.ts";
import type {
  AtifTrajectory,
  TrajectoryWithSteps,
  VerbatimTrajectoryExtension,
} from "../../../../src/atif/document/records.ts";
import {
  VERBATIM_EXTENSION_NAMESPACE,
  verbatimExtension,
} from "../../../../src/atif/document/records.ts";
import type { Conversation } from "../../../../src/harnesses/antigravity/harness/records.ts";
import { STORE_VERSION } from "../../../../src/harnesses/antigravity/harness/records.ts";
import { readTrajectory } from "../../../../src/harnesses/antigravity/session/read.ts";
import { storedRecord } from "../../../../src/harnesses/antigravity/session/retained.ts";
import { writeConversation } from "../../../../src/harnesses/antigravity/store/store.ts";
import { unsupportedFields } from "../../../../src/harnesses/antigravity/walk/walk.ts";
import type { JsonObject } from "../../../../src/shared/json.ts";
import { buildFixture, readFixture } from "../../../fixtures/sessions/antigravity/build.ts";
import { atifText } from "../../../helpers/atif/text.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import {
  CONVERSATION,
  EXPECTED_ATIF,
  FIXTURES,
  fixtureDb,
  withoutRecords,
  withScratch,
  withTwinCall,
  withTwoNames,
} from "../harness/shared.ts";

// Every case builds and reads a fixture database, so the file runs under the store cap.
setDefaultTimeout(STORE_CAP);

// Every record the reader placed, on steps and on actions, back in store order.
function recordsInOrder(document: AtifTrajectory): unknown[] {
  const records: Conversation["steps"][number][] = [];
  for (const step of document.trajectories[0]?.steps ?? []) {
    const own = verbatimExtension("step", step)?.record;
    if (own !== undefined) records.push(own as unknown as Conversation["steps"][number]);
    for (const action of step.actions ?? []) {
      const record = verbatimExtension("action", action)?.record;
      if (record !== undefined) records.push(record as unknown as Conversation["steps"][number]);
    }
  }

  return records.sort((a, b) => a.columns.idx - b.columns.idx);
}

// The store names no agy version, so the reader stamps the plug-in's verified one on the agent and on the harness
// mark, which the hand-authored expectation cannot spell: its two stamps are set from the plug-in here.
function stamped(expected: AtifTrajectory): AtifTrajectory {
  return setInManyUnsafe(
    expected,
    ["trajectories", 0, "trajectory", "agent", "version"],
    STORE_VERSION,
    [
      "trajectories",
      0,
      "trajectory",
      "extensions",
      VERBATIM_EXTENSION_NAMESPACE,
      "harness",
      "version",
    ],
    STORE_VERSION,
  );
}

test("the fixture conversation reads into the expected ATIF document, records aside", async () => {
  const expected = (await Bun.file(EXPECTED_ATIF).json()) as AtifTrajectory;
  const { trajectory } = await withScratch((dir) => readTrajectory(fixtureDb(dir)));

  expect(withoutRecords(trajectory)).toEqual(stamped(expected));
});

test("every stored step is carried by the step or action it became, nothing dropped", async () => {
  const fixture = readFixture(CONVERSATION);
  const { trajectory: document } = await withScratch((dir) => readTrajectory(fixtureDb(dir)));

  expect(recordsInOrder(document)).toEqual([...fixture.steps]);
  expect(verbatimExtension("trajectory", document.trajectories[0]?.trajectory ?? {})).toEqual({
    harness: { name: "antigravity", version: STORE_VERSION },
    record: {
      trajectory: { ...fixture.trajectory },
      metadata: fixture.metadata,
      tables: fixture.tables,
    },
  } as unknown as VerbatimTrajectoryExtension);
});

test("a tool step answering no call of the step before it becomes a model step holding that one action", async () => {
  const fixture = readFixture(CONVERSATION);
  const orphan: Conversation = {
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
  const { trajectory } = await withScratch(async (dir) => {
    const path = join(dir, "orphan.db");
    writeConversation(path, orphan);

    return readTrajectory(path);
  });
  const steps = trajectory.trajectories[0]?.steps ?? [];

  expect(steps).toHaveLength(10);
  expect(steps[1]?.actions?.[0]?.output).toBeUndefined();
  expect(steps[2]).toMatchObject({
    source: "agent",
    start_time: "2026-01-01T00:00:02.300000000Z",
    content: [{ type: "action", action_id: "call_x" }],
    actions: [
      {
        action_id: "call_x",
        name: "read_file",
        output: [{ type: "text", text: "Showing lines 1-1 of 1\nalpha line" }],
      },
    ],
  });
  expect(verbatimExtension("action", steps[2]?.actions?.[0] ?? {})).toBeUndefined();
  expect(verbatimExtension("step", steps[2] ?? {})?.record).toEqual(
    orphan.steps[2] as unknown as JsonObject,
  );
});

test("an answered call whose output is empty text keeps an empty output, not none", async () => {
  const fixture = readFixture(CONVERSATION);
  const silent: Conversation = {
    ...fixture,
    steps: fixture.steps.map((step) =>
      step.columns.idx === 2
        ? {
            ...step,
            payload: { ...step.payload, generic: { ...step.payload.generic, result: {} } },
          }
        : step,
    ),
  };
  const { trajectory } = await withScratch(async (dir) => {
    const path = join(dir, "silent.db");
    writeConversation(path, silent);

    return readTrajectory(path);
  });

  expect(trajectory.trajectories[0]?.steps[1]?.actions?.[0]?.output).toEqual([
    { type: "text", text: "" },
  ]);
});

test("a second result for the same call stays a step of its own with its record, never dropped", async () => {
  const fixture = readFixture(CONVERSATION);
  const second = fixture.steps[2] as Conversation["steps"][number];
  const doubled: Conversation = {
    ...fixture,
    steps: fixture.steps
      .flatMap((step) => (step.columns.idx === 2 ? [step, second] : [step]))
      .map((step, idx) => ({ ...step, columns: { ...step.columns, idx } })),
  };
  const { trajectory } = await withScratch(async (dir) => {
    const path = join(dir, "doubled.db");
    writeConversation(path, doubled);

    return readTrajectory(path);
  });
  const steps = trajectory.trajectories[0]?.steps ?? [];

  expect(steps).toHaveLength(10);
  expect(steps[1]?.actions).toHaveLength(1);
  expect(steps[2]?.actions?.[0]?.action_id).toBe("call_1");
  expect(verbatimExtension("step", steps[2] ?? {})?.record).toMatchObject({ columns: { idx: 3 } });
});

test("two calls sharing an id take their results by position, the repeat named by its ordinal so ATIF accepts the document, and a call beyond the results stays unanswered", async () => {
  const shared = withTwinCall(readFixture(CONVERSATION));
  const { trajectory } = await withScratch(async (dir) => {
    const path = join(dir, "shared.db");
    writeConversation(path, shared);

    return readTrajectory(path);
  });
  const step = trajectory.trajectories[0]?.steps[1];
  const actions = step?.actions ?? [];

  expect(actions.map((action) => action.action_id)).toEqual(["call_1", "call_1#2"]);
  expect(step?.content).toContainEqual({ type: "action", action_id: "call_1#2" });
  expect(actions[0]?.output).toEqual([
    { type: "text", text: "Showing lines 1-1 of 1\nalpha line" },
  ]);
  expect(actions[0]?.arguments).toEqual({ Path: "/home/user/project/notes.txt" });
  expect(actions[1]?.arguments).toEqual({ Path: "/home/user/project/other.txt" });
  expect(actions[1]?.output).toBeUndefined();
  expect(trajectory.trajectories[0]?.steps).toHaveLength(9);
  expect(() => atifText(trajectory)).not.toThrow();
});

// The summary call leaves no generator row, so the checkpoint's name is the one the rows give its placeholder.
test("a checkpoint reads as a compaction step with its summary, model, and usage", async () => {
  const fixture = readFixture(CONVERSATION);
  const checkpoint: Conversation["steps"][number] = {
    columns: { idx: 13, step_format: 0, has_subtrajectory: 0 },
    payload: {
      type: "CORTEX_STEP_TYPE_CHECKPOINT",
      status: "CORTEX_STEP_STATUS_DONE",
      metadata: {
        created_at: { seconds: "1767225710" },
        source: "CORTEX_STEP_SOURCE_SYSTEM",
        model_usage: { model: "MODEL_PLACEHOLDER_M341", input_tokens: "50", output_tokens: "9" },
      },
      checkpoint: {
        session_summary: "<summary>Read notes.txt; the missing file was missing.</summary>",
        included_step_index_end: 13,
        captured_user_requests: [{ text: "Read notes.txt, then the missing one." }],
      },
    },
  };
  const { trajectory } = await withScratch(async (dir) => {
    const path = join(dir, "compacted.db");
    writeConversation(path, { ...fixture, steps: [...fixture.steps, checkpoint] });

    return readTrajectory(path);
  });
  const step = trajectory.trajectories[0]?.steps.at(-1);

  expect(step).toMatchObject({
    source: "system",
    start_time: "2026-01-01T00:01:50.000000000Z",
    model: { name: "probe-model" },
    metrics: { input_tokens: 50, output_tokens: 9 },
    compaction: { summary: "<summary>Read notes.txt; the missing file was missing.</summary>" },
  });
  expect(step?.content).toBeUndefined();
});

test("a thinking signature, every usage count, an action's error code, and argument absence all come through", async () => {
  const fixture = readFixture(CONVERSATION);
  const steps = fixture.steps.map((step) => {
    if (step.columns.idx === 1) {
      return {
        ...step,
        payload: {
          ...step.payload,
          metadata: {
            ...step.payload.metadata,
            model_usage: {
              ...step.payload.metadata?.model_usage,
              cache_write_tokens: "3",
              thinking_output_tokens: "4",
            },
          },
          planner_response: {
            ...step.payload.planner_response,
            thinking_signature: "c2ln",
            tool_calls: [{ id: "call_1", name: "read_file" }],
          },
        },
      };
    }
    if (step.columns.idx === 2) {
      return { ...step, payload: { ...step.payload, generic: { args: {} } } };
    }
    if (step.columns.idx === 4) {
      return {
        ...step,
        payload: { ...step.payload, error: { ...step.payload.error, error_code: 7 } },
      };
    }

    return step;
  });
  const { trajectory } = await withScratch(async (dir) => {
    const path = join(dir, "fields.db");
    writeConversation(path, { ...fixture, steps });

    return readTrajectory(path);
  });
  const [, first, second] = trajectory.trajectories[0]?.steps ?? [];

  expect(first?.content?.[0]).toEqual({
    type: "reasoning",
    reasoning: { text: "The user wants the notes file.", signature: "c2ln" },
  });
  expect(first?.metrics).toEqual({
    input_tokens: 13,
    output_tokens: 5,
    cache_write_tokens: 3,
    reasoning_tokens: 4,
    response_id: "chatcmpl-000001",
  });
  expect(first?.actions?.[0]?.arguments).toBeUndefined();
  expect(second?.actions?.[0]?.error).toEqual({ code: "7", message: "file does not exist" });
});

// ATIF's input covers the cache reads and writes and its output the reasoning (the file's non-inclusive-tokens
// law); agy stores the input left after the cache and an output that covers its thinking (GAPS `token-counts`), so a
// reader copying the counts gave an input below its cache as soon as the cache reads exceeded the uncached input.
test("the shapes fixture's cached step, its cache reads above its stored input, reads as ATIF's inclusive counts, which the file's law accepts", async () => {
  await withScratch(async (dir) => {
    const path = join(dir, "shapes.db");
    buildFixture(join(FIXTURES, "conversation-shapes.json"), path);
    const document = await readTrajectory(path);
    const cached = (document.trajectory.trajectories[0]?.steps ?? []).find(
      (step) => storedRecord(step)?.columns.idx === 1,
    );

    expect(cached?.metrics).toEqual({
      input_tokens: 67,
      output_tokens: 7,
      cache_read_tokens: 60,
      cache_write_tokens: 3,
      reasoning_tokens: 4,
      response_id: "chatcmpl-000101",
    });
    expect(() => atifText(document.trajectory)).not.toThrow();
  });
});

test.each([
  [
    "an input the cache covers whole, which agy's wire dropped",
    { output_tokens: "5", cache_read_tokens: "10" },
    { input_tokens: 10, output_tokens: 5, cache_read_tokens: 10 },
  ],
  [
    "an output that is all thinking",
    { input_tokens: "10", output_tokens: "5", thinking_output_tokens: "5" },
    { input_tokens: 10, output_tokens: 5, reasoning_tokens: 5 },
  ],
])(
  "a usage with %s reads as ATIF's inclusive counts, which the file's law accepts",
  async (_name, usage, metrics) => {
    const fixture = readFixture(CONVERSATION);
    const steps = fixture.steps.map((step) =>
      step.columns.idx === 1
        ? {
            ...step,
            payload: {
              ...step.payload,
              metadata: {
                ...step.payload.metadata,
                model_usage: {
                  model: "MODEL_PLACEHOLDER_M341",
                  ...usage,
                  response_id: "chatcmpl-000001",
                },
              },
            },
          }
        : step,
    );
    const { trajectory } = await withScratch(async (dir) => {
      const path = join(dir, "usage.db");
      writeConversation(path, { ...fixture, steps });

      return readTrajectory(path);
    });

    expect(trajectory.trajectories[0]?.steps[1]?.metrics).toEqual({
      ...metrics,
      response_id: "chatcmpl-000001",
    });
    expect(() => atifText(trajectory)).not.toThrow();
  },
);

test("a workspace URI that is not a file URL refuses with the database path and the URI", async () => {
  const fixture = readFixture(CONVERSATION);
  await withScratch(async (dir) => {
    const path = join(dir, "uri.db");
    writeConversation(path, {
      ...fixture,
      metadata: { ...fixture.metadata, workspace_uris: ["ssh://host/x"] },
    });

    await expect(readTrajectory(path)).rejects.toThrow(
      `${path}: the conversation's workspace URI "ssh://host/x"`,
    );
  });
});

// The wire drops an empty id or name, and the schema requires neither: a call the reader never turns into an action
// reads through without them, and the one it does is refused by its place.
test.each([
  [
    "a result step's call, paired by its id alone",
    ["steps", 2, "payload", "metadata", "tool_call"],
    { id: "call_1" },
    (root: TrajectoryWithSteps) => Arr.getUnsafe(Arr.getUnsafe(root.steps, 1).actions ?? [], 0),
  ],
  [
    "a user step's call",
    ["steps", 0, "payload", "metadata", "tool_call"],
    { arguments_json: "{}" },
    (root: TrajectoryWithSteps) => Arr.getUnsafe(root.steps, 0),
  ],
  [
    "a nested generic step's call",
    ["steps", 2, "payload", "generic_step"],
    { metadata: { tool_call: { arguments_json: "{}" } } },
    (root: TrajectoryWithSteps) => Arr.getUnsafe(Arr.getUnsafe(root.steps, 1).actions ?? [], 0),
  ],
] as const)("%s reads through without an id or a name", async (_name, path, value, owner) => {
  const fixture = readFixture(CONVERSATION);
  await withScratch(async (dir) => {
    const untouched = join(dir, "untouched.db");
    const planted = join(dir, "planted.db");
    writeConversation(untouched, fixture);
    writeConversation(planted, setInManyUnsafe(fixture, [...path], value));

    const [baseline] = (await readTrajectory(untouched)).trajectory.trajectories;
    const read = await readTrajectory(planted);
    const [root] = read.trajectory.trajectories;
    expect(root?.steps.length).toBe(baseline?.steps.length);
    expect(root?.steps[1]?.actions?.[0]?.output).toEqual(baseline?.steps[1]?.actions?.[0]?.output);
    // The planted call stands on the record the step or action retained, as the wire gave it back.
    const record = storedRecord(owner(Arr.getUnsafe(read.trajectory.trajectories, 0)));
    expect(getInUnsafe(record, [...path.slice(2)])).toEqual(value);
    // The walk reads the call as the reader did, so the document it read writes back without a refusal.
    expect(unsupportedFields(read.trajectory)).toEqual([]);
  });
});

test("a reply's call without an id is refused by its place", async () => {
  const fixture = readFixture(CONVERSATION);
  await withScratch(async (dir) => {
    const db = join(dir, "no-id.db");
    writeConversation(
      db,
      setInManyUnsafe(fixture, ["steps", 1, "payload", "planner_response", "tool_calls", 0], {
        name: "read_file",
      }),
    );

    await expect(readTrajectory(db)).rejects.toThrow(
      "step 1: planner_response.tool_calls[0] has no id",
    );
  });
});

test("a user step with no text reads as a step with no content, not an empty part", async () => {
  const fixture = readFixture(CONVERSATION);
  const silent = {
    ...fixture,
    steps: fixture.steps.map((step) =>
      step.columns.idx === 6
        ? {
            ...step,
            payload: {
              ...step.payload,
              user_input: { user_config: step.payload.user_input?.user_config },
            },
          }
        : step,
    ),
  };
  const { trajectory } = await withScratch(async (dir) => {
    const path = join(dir, "silent-user.db");
    writeConversation(path, silent);

    return readTrajectory(path);
  });
  const step = trajectory.trajectories[0]?.steps[4];

  expect(step?.source).toBe("user");
  expect(step?.content).toBeUndefined();
});

// agy stores a slash command as an item of its own beside an empty text chunk, and lists the turn by its response
// text in its own captured requests; a reader that took the empty chunk would list an empty request.
test("a user step whose text items say nothing reads as its response text, as a slash command is stored", async () => {
  await withScratch(async (dir) => {
    const path = join(dir, "shapes.db");
    buildFixture(join(FIXTURES, "conversation-shapes.json"), path);
    const document = await readTrajectory(path);
    const steps = document.trajectory.trajectories[0]?.steps ?? [];
    const command = steps.find((step) => storedRecord(step)?.columns.idx === 6);

    expect(command?.content).toEqual([{ type: "text", text: "/compact" }]);
  });
});

// Measured on agy 1.6.5 and 1.6.6: a compact command with trailing text is stored as a slash-command item beside a
// text item holding the remainder (" keep it short"), its response the whole turn, which the request prints and the
// checkpoint captures; a reader that took the text item would list the remainder alone.
test("a user step with a slash-command item reads as its response text, the trailing text item notwithstanding", async () => {
  await withScratch(async (dir) => {
    const shapes = readFixture(join(FIXTURES, "conversation-shapes.json"));
    const path = join(dir, "trailing.db");
    writeConversation(path, {
      ...shapes,
      steps: shapes.steps.map((step) =>
        step.columns.idx === 6
          ? {
              ...step,
              payload: {
                ...step.payload,
                user_input: {
                  ...step.payload.user_input,
                  user_response: "/compact keep it short",
                  items: (step.payload.user_input?.items ?? []).map((item) =>
                    item.chunk === "text" ? { ...item, text: " keep it short" } : item,
                  ),
                },
              },
            }
          : step,
      ),
    });
    const document = await readTrajectory(path);
    const steps = document.trajectory.trajectories[0]?.steps ?? [];
    const command = steps.find((step) => storedRecord(step)?.columns.idx === 6);

    expect(command?.content).toEqual([{ type: "text", text: "/compact keep it short" }]);
  });
});

/** The fixture with its first model step's placeholder replaced and the generator row naming that step gone. */
function withUnnamedStep(fixture: Conversation, placeholder: string): Conversation {
  return {
    ...fixture,
    tables: {
      ...fixture.tables,
      gen_metadata: fixture.tables.gen_metadata.filter((row) => row.idx !== 0),
    },
    steps: fixture.steps.map((step) =>
      step.columns.idx === 1
        ? {
            ...step,
            payload: {
              ...step.payload,
              metadata: {
                ...step.payload.metadata,
                model_usage: { ...step.payload.metadata?.model_usage, model: placeholder },
              },
            },
          }
        : step,
    ),
  };
}

// agy keeps a placeholder enum for the gateway model on each step (`MODEL_PLACEHOLDER_M341` for a name it does
// not recognize) and the configured name in the generator row that names the step's row; a reader giving the
// placeholder derives a request the provider refuses (`model_not_supported`). The writer puts a name outside the
// enum in `model_info.model_name`, which comes first; a step no row names (a checkpoint's summary call leaves
// none) takes the one name the rows give its placeholder, else the placeholder.
test.each([
  [
    "the configured name of the generator row naming the step's row, before the names the rows give its placeholder",
    (fixture: Conversation): Conversation => withTwoNames(fixture),
    "probe-model",
  ],
  [
    "the model info's own name before the row's",
    (fixture: Conversation): Conversation => ({
      ...fixture,
      steps: fixture.steps.map((step) =>
        step.columns.idx === 1
          ? {
              ...step,
              payload: {
                ...step.payload,
                metadata: { ...step.payload.metadata, model_info: { model_name: "written-model" } },
              },
            }
          : step,
      ),
    }),
    "written-model",
  ],
  [
    "the one name the rows give its placeholder where no row names the step's row",
    (fixture: Conversation): Conversation => withUnnamedStep(fixture, "MODEL_PLACEHOLDER_M341"),
    "probe-model",
  ],
  [
    "the placeholder where no row names the step's row or its placeholder",
    (fixture: Conversation): Conversation => withUnnamedStep(fixture, "MODEL_PLACEHOLDER_M357"),
    "MODEL_PLACEHOLDER_M357",
  ],
])("a stored step's model name is %s", async (_name, edit, name) => {
  const conversation = edit(readFixture(CONVERSATION));
  const { trajectory } = await withScratch(async (dir) => {
    const path = join(dir, "named.db");
    writeConversation(path, conversation);

    return readTrajectory(path);
  });
  const step = (trajectory.trajectories[0]?.steps ?? []).find(
    (candidate) => storedRecord(candidate)?.columns.idx === 1,
  );

  expect(step?.model).toEqual({ name });
});

// Two gateway configurations agy does not recognize may share one stored enum; the rows tell their steps apart, so
// each keeps its own name, and the agent's model, lifted from the last model step, is the one switched to.
test("two gateway names under one placeholder keep distinct names by row, the last the trajectory's model", async () => {
  const { trajectory } = await withScratch(async (dir) => {
    const path = join(dir, "two-names.db");
    writeConversation(path, withTwoNames(readFixture(CONVERSATION)));

    return readTrajectory(path);
  });
  const steps = trajectory.trajectories[0]?.steps ?? [];
  const nameAt = (idx: number) =>
    steps.find((step) => storedRecord(step)?.columns.idx === idx)?.model?.name;

  expect([nameAt(1), nameAt(9), nameAt(10)]).toEqual(["probe-model", "probe-model", "other-model"]);
  expect(trajectory.trajectories[0]?.trajectory.agent.model).toEqual({ name: "other-model" });
  expect(modelOf(trajectory)).toBe("other-model");
});

// A name agy does not recognize takes a placeholder two names may share, so a conversation that switched
// between two such names gives the placeholder two configured names; a step no row names is then unnamed, and
// the read refuses rather than take one.
test("a step no row names whose placeholder the rows name twice refuses the read by the step's row", async () => {
  const fixture = withTwoNames(
    withUnnamedStep(readFixture(CONVERSATION), "MODEL_PLACEHOLDER_M341"),
  );
  await withScratch(async (dir) => {
    const path = join(dir, "twice-named.db");
    writeConversation(path, fixture);

    await expect(readTrajectory(path)).rejects.toThrow(
      /\bstep 1: no generator row names its row\b/,
    );
  });
});

test("a generator row that does not decode refuses the read by the row's index", async () => {
  const fixture = readFixture(CONVERSATION);
  await withScratch(async (dir) => {
    const path = join(dir, "garbage-row.db");
    writeConversation(path, {
      ...fixture,
      tables: { ...fixture.tables, gen_metadata: [{ idx: 7, data: "/w==", size: 1 }] },
    });

    await expect(readTrajectory(path)).rejects.toThrow(/\bgen_metadata row 7 does not decode\b/);
  });
});
