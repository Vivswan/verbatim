// Every reader of a document must agree on which trajectory and model it means: a root picked by position where a
// child sits first, or a model read from the agent alone where only the steps name one, would make one command
// refuse a document another accepts.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  modelOf,
  rootTrajectory,
  UnwritableDocumentError,
} from "../../../src/atif/document/model.ts";
import type {
  AtifTrajectory,
  Step,
  TrajectoryWithSteps,
} from "../../../src/atif/document/records.ts";
import { ATIF_SCHEMA_VERSION } from "../../../src/atif/document/records.ts";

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
