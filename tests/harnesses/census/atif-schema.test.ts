import { expect, setDefaultTimeout, test } from "bun:test";
import { differenceBy } from "es-toolkit";
import { STORE_CAP } from "../../helpers/host/constants.ts";
import { atifFields, atifPaths, censusOf, placementFaults, REQUIRED_KEYS } from "./atif-schema.ts";

setDefaultTimeout(STORE_CAP);

test("the census fields are the editable paths, the required keys, and every leaf under an opened object or list, once each", () => {
  const fields = atifFields();
  const paths = fields.map((field) => field.path);
  expect(new Set(paths).size).toBe(paths.length);
  expect(differenceBy(atifPaths(), fields, (field) => field.path)).toEqual([]);
  for (const [shape, keys] of Object.entries(REQUIRED_KEYS)) {
    for (const key of keys) expect(paths).toContain(`${shape}.${key}`);
  }

  const size = fields.find((field) => field.path === "step.content.source.size_bytes");
  expect(size).toMatchObject({
    shape: "step",
    keys: ["content", 0, "source", "size_bytes"],
    holder: "step.content",
  });
  expect(fields.find((field) => field.path === "step.error.code")?.holder).toBe("step.error");
  expect(fields.find((field) => field.path === "trajectory.environments.cwd")?.keys).toEqual([
    "environments",
    0,
    "cwd",
  ]);
  // The action is a shape of its own, so a step's list of them is one field, not opened again.
  expect(paths.filter((path) => path.startsWith("step.actions."))).toEqual([]);
  // Maps and opaque payloads are one value each.
  expect(paths.filter((path) => path.startsWith("action.arguments."))).toEqual([]);
  expect(paths.filter((path) => path.startsWith("step.extensions."))).toEqual([]);
  expect(fields.find((field) => field.path === "step.source")?.holder).toBeUndefined();
});

test("a leaf takes its holder's class where the holder is refused, own, or derived whole, and stands alone under a carried one", () => {
  const classes: Record<string, string[]> = {
    "step.citations": ["refused"],
    "step.content": ["carried"],
    "step.content.text": ["carried"],
    "trajectory.environments": ["own"],
  };
  const census = new Map(censusOf(atifFields(), (path) => classes[path] ?? []));
  expect(census.get("step.citations.uri")).toEqual(["refused"]);
  expect(census.get("trajectory.environments.vcs.branch")).toEqual(["own"]);
  expect(census.get("step.content.text")).toEqual(["carried"]);
  expect(census.get("step.content.source.size_bytes")).toEqual([]);
  expect(census.get("step.source")).toEqual([]);
});

test("a leaf's own class beside its holder's shows as the overlap it is, and a faulty holder reports once", () => {
  const classes: Record<string, string[]> = {
    "step.citations": ["refused"],
    "step.citations.uri": ["carried"],
    "step.citations.title": ["refused"],
    "trajectory.environments": ["own"],
    "trajectory.environments.os": ["refused"],
    "trajectory.environments.cwd": ["own"],
    "trajectory.environments.shell": ["carried"],
    "trajectory.final_metrics": ["derived"],
    "trajectory.final_metrics.total_steps": ["own"],
    "action.approval": ["refused", "own"],
    "action.approval.reason": ["refused"],
  };
  const census = new Map(censusOf(atifFields(), (path) => classes[path] ?? []));
  expect(census.get("step.citations.uri")).toEqual(["refused", "carried"]);
  expect(census.get("step.citations.title")).toEqual(["refused"]);
  expect(census.get("trajectory.environments.os")).toEqual(["refused"]);
  expect(census.get("trajectory.environments.cwd")).toEqual(["own"]);
  expect(census.get("trajectory.environments.shell")).toEqual(["own", "carried"]);
  expect(census.get("trajectory.final_metrics.total_steps")).toEqual(["derived", "own"]);
  expect(census.get("action.approval")).toEqual(["refused", "own"]);
  expect(census.get("action.approval.decision")).toEqual(["under action.approval"]);
  expect(census.get("action.approval.reason")).toEqual(["refused"]);
  expect(
    placementFaults([...census].filter(([path]) => path.startsWith("action.approval"))),
  ).toEqual(["action.approval: in 2 lists (refused, own)"]);
});

test("the placement check goes red for a field in no list and for a field in two, and is quiet otherwise", () => {
  expect(
    placementFaults([
      ["step.citations", []],
      ["step.start_time", ["carried", "own"]],
      ["step.content", ["carried"]],
    ]),
  ).toEqual(["step.citations: in no list", "step.start_time: in 2 lists (carried, own)"]);
  expect(placementFaults([])).toEqual([]);
});
