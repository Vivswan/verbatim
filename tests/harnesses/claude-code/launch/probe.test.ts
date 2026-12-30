// What the probe suites owe other parts: paths the runner can place, an Edit of a file read first as the harness's
// tool requires, two members with different skills so the listing is seen computed, and the memory file where the
// store's slug rule puts it. None of these is visible in the suite data alone.
import { expect, test } from "bun:test";
import { probe } from "../../../../src/harnesses/claude-code/launch/probe.ts";
import { skillOfText } from "../../../../src/harnesses/claude-code/request/skills.ts";
import type { ModelStep, ProbeStep } from "../../../../src/profile/probe/runner/records.ts";

const PLACEMENT = {
  home: "/tmp/example-home",
  osHome: "/tmp/example-home",
  workspace: "/tmp/example-work",
  tree: "/tmp/example-work",
};

function modelSteps(steps: readonly ProbeStep[]): ModelStep[] {
  return steps.filter((step): step is ModelStep => step.type === "model");
}

function suite(name: string): { steps: readonly ProbeStep[]; calls: ModelStep["tool_calls"] } {
  const found = probe.find((candidate) => candidate.name === name);
  if (found === undefined) throw new Error(`no suite ${name}`);

  return { steps: found.steps, calls: modelSteps(found.steps).flatMap((step) => step.tool_calls) };
}

test("the fresh suite edits a file it read first, as the harness's Edit tool requires", () => {
  const { calls } = suite("fresh-session");
  const names = calls.map((call) => call.name);
  const edit = calls.find((call) => call.name === "Edit");
  expect(edit).toBeDefined();
  expect(
    calls
      .slice(0, names.indexOf("Edit"))
      .some(
        (call) => call.name === "Read" && call.arguments.file_path === edit?.arguments.file_path,
      ),
  ).toBe(true);
});

test("two members place different skills, so a listing cloned from one would be wrong for the other", () => {
  const skillsOf = (name: string): string[] =>
    (probe.find((candidate) => candidate.name === name)?.files(PLACEMENT) ?? [])
      .filter((file) => file.path.endsWith("SKILL.md"))
      .map((file) => skillOfText(file.text, "").name);
  const fresh = skillsOf("fresh-session");
  const memory = skillsOf("with-memory");
  expect(fresh.length).toBeGreaterThan(0);
  expect(memory.length).toBeGreaterThan(0);
  expect(fresh.some((name) => memory.includes(name))).toBe(false);
});

test("the memory suite places the memory file under the home by the store's slug rule", () => {
  const memory = probe.find((candidate) => candidate.name === "with-memory");
  expect(memory?.files(PLACEMENT).find((file) => file.root === "home")?.path).toBe(
    "projects/-tmp-example-work/memory/MEMORY.md",
  );
});
