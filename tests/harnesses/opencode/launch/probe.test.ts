// The probe suite in the harness's own vocabulary: every tool call names a tool the 2.6.7 request lists and
// spells its arguments as that tool's schema does, file paths are absolute through the workspace placeholder,
// the compaction is answered with the template the harness checks, and the two members differ in the placement
// text the prompt quotes. A wrong name runs under a repair note, a wrong key fails as invalid arguments, a summary
// off the template fails the compaction, and identical placements would let a cloned prompt pass as derived.
import { expect, test } from "bun:test";
import { parse as parseYaml } from "yaml";
import { PROBE } from "../../../../src/harnesses/opencode/launch/probe.ts";
import type { ModelStep } from "../../../../src/profile/probe/runner/records.ts";

// The tool names and required keys as the 2.6.7 request lists them, and the headings of its compaction template,
// copied from the probe's evidence: the test guards the probe against a renamed tool, a wrong key, or a dropped
// heading, not against the harness changing them.
const TOOLS: Readonly<Record<string, readonly string[]>> = {
  edit: ["path", "oldString", "newString"],
  glob: ["pattern"],
  grep: ["pattern"],
  read: ["path"],
  shell: ["command"],
  skill: ["id"],
  write: ["path", "content"],
};
const PATH_KEYS = new Set(["path"]);
const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---/;
const TEMPLATE_HEADINGS = [
  "## Objective",
  "## Requirements",
  "## Decisions",
  "## Work State",
  "### Completed",
  "### Active",
  "### Blocked",
  "## Next Move",
  "## Relevant Files",
  "## Important Context",
];

function modelSteps(): ModelStep[] {
  return PROBE.flatMap((suite) => suite.steps).filter(
    (step): step is ModelStep => step.type === "model",
  );
}

test("every tool call names a known tool and spells its required arguments", () => {
  for (const call of modelSteps().flatMap((step) => step.tool_calls)) {
    const required = TOOLS[call.name];
    expect(required, `${call.name} is not a tool the harness lists`).toBeDefined();
    for (const key of required ?? [])
      expect(Object.keys(call.arguments), `${call.name} lacks ${key}`).toContain(key);
  }
});

test("file paths go through the workspace placeholder, so absolute-path-only tools resolve", () => {
  for (const call of modelSteps().flatMap((step) => step.tool_calls)) {
    for (const [key, value] of Object.entries(call.arguments)) {
      if (PATH_KEYS.has(key)) expect(String(value)).toStartWith("{workspace}/");
    }
  }
});

test("each suite compacts, every compaction answered by a summary in the template the harness checks; the first compacts again after a turn, so the build measures the checkpoint and the update prompt", () => {
  for (const suite of PROBE) {
    const compactions = suite.steps.flatMap((step, at) => (step.type === "compact" ? [at] : []));
    expect(compactions.length, `${suite.name} has no compaction`).toBeGreaterThan(0);
    for (const at of compactions) {
      const summary = suite.steps[at + 1];
      const text = summary?.type === "model" ? summary.text : "";
      for (const heading of TEMPLATE_HEADINGS)
        expect(text, `${suite.name}: ${heading}`).toContain(heading);
    }
  }

  const [first] = PROBE;
  const compactions = (first?.steps ?? []).flatMap((step, at) =>
    step.type === "compact" ? [at] : [],
  );
  const [one, two] = compactions;
  expect(compactions).toHaveLength(2);
  if (one === undefined || two === undefined)
    throw new Error("the first suite compacts less than twice");

  const between = first?.steps.slice(one + 1, two) ?? [];
  expect(between.some((step) => step.type === "user")).toBe(true);
});

test("the suite members lay down instruction files and skills that differ in id, name, and text", () => {
  const placement = {
    home: "/home/example",
    osHome: "/home/example",
    workspace: "/home/example/project",
    tree: "/home/example/project",
  };
  const perSuite = PROBE.map((suite) => {
    const files = suite.files(placement);
    const skills = files.filter((file) => file.path.endsWith("SKILL.md"));
    const instructions = files.filter((file) => file.path.endsWith("AGENTS.md"));

    return {
      skillIds: skills.map((file) => file.path.split("/").at(-2)),
      skillNames: skills.map(
        (file) => (parseYaml(FRONTMATTER.exec(file.text)?.[1] ?? "") as { name?: string }).name,
      ),
      skillTexts: skills.map((file) => file.text),
      instructionTexts: instructions.map((file) => file.text),
    };
  });
  expect(perSuite).toHaveLength(2);
  const [first, second] = perSuite;
  expect(first?.skillIds.length).toBeGreaterThan(0);
  expect(first?.instructionTexts.length).toBeGreaterThan(0);
  expect(second?.skillIds.length).toBeGreaterThan(0);
  expect(second?.instructionTexts.length).toBeGreaterThan(0);
  for (const id of first?.skillIds ?? []) expect(second?.skillIds).not.toContain(id);
  for (const name of first?.skillNames ?? []) {
    expect(name).toBeDefined();
    expect(second?.skillNames).not.toContain(name);
  }
  for (const text of first?.skillTexts ?? []) expect(second?.skillTexts).not.toContain(text);
  for (const text of first?.instructionTexts ?? [])
    expect(second?.instructionTexts).not.toContain(text);
});
