// Every reader of a document must agree on which trajectory and model it means: a root picked by position where a
// child sits first, or a model read from the agent alone where only the steps name one, would make one command
// refuse a document another accepts.
import { expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  authored,
  modelOf,
  rootModelName,
  rootTrajectory,
  UnwritableDocumentError,
} from "../../../src/atif/document/model.ts";
import type {
  AtifTrajectory,
  Step,
  TrajectoryWithSteps,
} from "../../../src/atif/document/records.ts";
import {
  ATIF_SCHEMA_VERSION,
  VERBATIM_EXTENSION_NAMESPACE,
} from "../../../src/atif/document/records.ts";
import type { JsonObject } from "../../../src/shared/json.ts";
import { STORE_CAP } from "../../helpers/host/constants.ts";

setDefaultTimeout(STORE_CAP);

// A new schema owner of `model` needs a decision on whether `modelOf` reads it: one not listed here fails the test.
const MODEL_OWNERS = {
  AgentMetadataProperties: "resolved",
  Step: "resolved",
  Action: "excluded",
  ActionEvent: "excluded",
  StepEvent: "excluded",
  CanonicalGenerateMediaProps: "excluded",
} as const satisfies Record<string, "resolved" | "excluded">;

function trajectory(
  id: string,
  agentModel: string | undefined,
  steps: readonly Step[],
  parent?: string,
): TrajectoryWithSteps {
  return {
    type: "trajectory",
    trajectory_id: id,
    trajectory: {
      ...(parent === undefined ? {} : { parent_trajectory_id: parent }),
      agent: { name: "a", ...(agentModel === undefined ? {} : { model: { name: agentModel } }) },
    },
    steps,
  };
}

function documentOf(...trajectories: TrajectoryWithSteps[]): AtifTrajectory {
  return {
    meta: { schema_version: ATIF_SCHEMA_VERSION, document_type: "trajectories" },
    sessions: [],
    trajectories,
    extensions: [],
  };
}

test("the root is the first trajectory whose parent is absent or not in the document, wherever it sits", () => {
  const child = trajectory("child", "child-model", [], "root");
  const root = trajectory("root", "root-model", []);
  // A continuation whose parent sits in another document, and its own subagent before it.
  const continuation = trajectory("continuation", "continuation-model", [], "elsewhere");
  const subagent = trajectory("subagent", "subagent-model", [], "continuation");

  expect(rootTrajectory(documentOf(child, root)).trajectory_id).toBe("root");
  expect(rootTrajectory(documentOf(child)).trajectory_id).toBe("child");
  expect(rootTrajectory(documentOf(subagent, continuation)).trajectory_id).toBe("continuation");
  expect(() => rootTrajectory(documentOf())).toThrow(UnwritableDocumentError);
  expect(() => rootTrajectory(documentOf())).toThrow(
    "verbatim cannot write the document: the document holds no trajectory",
  );
});

test("the model is the agent's, else the last step's that names one, else none", () => {
  const steps: Step[] = [
    { source: "user", content: [] },
    { source: "agent", content: [], model: { name: "first-step-model" } },
    { source: "agent", content: [], model: { name: "last-step-model" } },
    { source: "agent", content: [] },
  ];

  expect(modelOf(documentOf(trajectory("r", "agent-model", steps)))).toBe("agent-model");
  expect(modelOf(documentOf(trajectory("r", undefined, steps)))).toBe("last-step-model");
  expect(modelOf(documentOf(trajectory("r", undefined, [])))).toBeUndefined();
  // The name with the record that spells it, the one a refusal of the spelling names.
  expect(rootModelName(documentOf(trajectory("r", "agent-model", steps)))).toEqual({
    name: "agent-model",
    holder: "agent.model",
    path: "agent.model.name",
  });
  expect(rootModelName(documentOf(trajectory("r", undefined, steps)))).toEqual({
    name: "last-step-model",
    holder: "steps[2].model",
    path: "steps[2].model.name",
  });
  expect(rootModelName(documentOf(trajectory("r", undefined, [])))).toBeUndefined();
});

// Every definition in the three schema files whose properties include `model`, by its name.
function modelOwnersInSchemas(): string[] {
  const owners: string[] = [];
  const walk = (node: unknown, name: string): void => {
    if (Array.isArray(node)) {
      for (const item of node) walk(item, name);
      return;
    }
    if (typeof node !== "object" || node === null) return;

    const record = node as Record<string, unknown>;
    const properties = record.properties;
    if (typeof properties === "object" && properties !== null && "model" in properties)
      owners.push(name);
    for (const [key, value] of Object.entries(record)) walk(value, key);
  };
  for (const file of ["atif-record", "canonical-actions", "common-defs"]) {
    const path = join(
      import.meta.dir,
      "..",
      "..",
      "..",
      "src",
      "atif",
      "schema",
      `${file}.schema.json`,
    );
    walk(JSON.parse(readFileSync(path, "utf8")), file);
  }

  return owners.sort();
}

test("every schema definition that owns a model property is classified as resolved or excluded", () => {
  const owners = modelOwnersInSchemas();

  expect(owners.length).toBeGreaterThan(0);
  expect(owners.filter((owner) => !(owner in MODEL_OWNERS))).toEqual([]);
  expect(Object.keys(MODEL_OWNERS).sort()).toEqual(owners);
});

// A store's reader keeps what the store put in beside what a hand wrote: the harness's own rows as steps whose
// parts it marks injected, and its record under verbatim's namespace on every header, step, part and action. The
// build judges the continuous derive on the hand-authored view, so the view must drop exactly those and nothing a
// hand wrote (the plain part beside an injected one, the step's times, another namespace).
test("authored drops the injected parts, the steps they made up and verbatim's namespace, and keeps every hand-written field and another namespace", () => {
  const own = (payload: JsonObject) => ({ [VERBATIM_EXTENSION_NAMESPACE]: payload });
  const read: AtifTrajectory = {
    meta: { schema_version: ATIF_SCHEMA_VERSION, document_type: "trajectories" },
    sessions: [],
    trajectories: [
      {
        type: "trajectory",
        trajectory_id: "t1",
        trajectory: {
          agent: { name: "a", model: { name: "m" } },
          environments: [{ cwd: "/work" }],
          extensions: { ...own({ record: { file: "x" } }), other: { kept: true } },
        },
        steps: [
          {
            source: "user",
            start_time: "2026-01-02T10:00:00.000Z",
            content: [{ type: "text", text: "Hi.", extensions: own({ record: 1 }) }],
            extensions: own({ record: { entries: [] } }),
          },
          {
            source: "system",
            content: [
              {
                type: "text",
                text: "# Environment",
                extensions: own({ injected: { kind: "environment" } }),
              },
            ],
            extensions: own({ record: { entries: [] } }),
          },
          {
            source: "user",
            content: [
              {
                type: "text",
                text: "<system-reminder>",
                extensions: own({ injected: { kind: "reminder" } }),
              },
              { type: "text", text: "Go." },
            ],
          },
          {
            source: "agent",
            content: [{ type: "text", text: "Ok." }],
            actions: [
              {
                action_id: "c1",
                name: "Read",
                output: [{ type: "text", text: "a" }],
                end_time: "2026-01-02T10:00:03.000Z",
                extensions: own({ record: { entries: [] } }),
              },
            ],
            metrics: { input_tokens: 100, output_tokens: 10 },
            extensions: own({ record: { entries: [] } }),
          },
          {
            source: "system",
            compaction: { trigger: "compaction", summary: "s" },
            extensions: own({ record: 1 }),
          },
        ],
      },
    ],
    extensions: [],
  };

  const expected: AtifTrajectory = {
    ...read,
    trajectories: [
      {
        type: "trajectory",
        trajectory_id: "t1",
        trajectory: {
          agent: { name: "a", model: { name: "m" } },
          environments: [{ cwd: "/work" }],
          extensions: { other: { kept: true } },
        },
        steps: [
          {
            source: "user",
            start_time: "2026-01-02T10:00:00.000Z",
            content: [{ type: "text", text: "Hi." }],
          },
          { source: "user", content: [{ type: "text", text: "Go." }] },
          {
            source: "agent",
            content: [{ type: "text", text: "Ok." }],
            actions: [
              {
                action_id: "c1",
                name: "Read",
                output: [{ type: "text", text: "a" }],
                end_time: "2026-01-02T10:00:03.000Z",
              },
            ],
            metrics: { input_tokens: 100, output_tokens: 10 },
          },
          { source: "system", compaction: { trigger: "compaction", summary: "s" } },
        ],
      },
    ],
  };
  expect(authored(read)).toEqual(expected);
  // A hand-written document is its own view.
  expect(authored(expected)).toEqual(expected);
});
