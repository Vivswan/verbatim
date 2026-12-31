// The probe suite in the harness's own vocabulary: every tool call names a tool the 2.7.0 request lists under the
// model and spells its arguments as that tool's schema does, file paths are absolute through the workspace
// placeholder, the compaction is answered with the template the harness checks, and the two members differ in the
// placement text the prompt quotes. A wrong name runs under a repair note, a wrong key fails as invalid arguments, a
// summary off the template fails the compaction, and identical placements would let a cloned prompt pass as
// derived. The edit step follows the tool the harness offers: patch under the gpt ids it gates, edit elsewhere.
import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { Glob } from "bun";
import { parse as parseYaml } from "yaml";
import { probe } from "../../../../src/harnesses/opencode/launch/probe.ts";
import type {
  ModelStep,
  ProbeStep,
  ProbeSuite,
} from "../../../../src/profile/probe/runner/records.ts";
import { PROBE_MODEL } from "../../../../src/profile/store/records.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";

setDefaultTimeout(STORE_CAP);

import { placedAt } from "../../../helpers/contract/placement.ts";

// The tool names and required keys as the 2.7.0 request lists them, and the headings of its compaction template,
// copied from the probe's evidence: the test guards the probe against a renamed tool, a wrong key, or a dropped
// heading, not against the harness changing them.
const TOOLS: Readonly<Record<string, readonly string[]>> = {
  edit: ["path", "oldString", "newString"],
  glob: ["pattern"],
  grep: ["pattern"],
  patch: ["patchText"],
  read: ["path"],
  shell: ["command"],
  skill: ["id"],
  write: ["path", "content"],
};
// One id per edit tool: the probe name takes edit, a gpt-5 id patch (model-policy.ts gates edit and write under it).
const MODELS = [PROBE_MODEL, "gpt-6.3-astra"] as const;
const PATH_KEYS = new Set(["path"]);
const PLACEMENT = placedAt("/home/example", "/home/example/project");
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

const PROBE = probe(PROBE_MODEL);

function modelStepsOf(steps: readonly ProbeStep[]): ModelStep[] {
  return steps.filter((step): step is ModelStep => step.type === "model");
}
function modelSteps(model: string): ModelStep[] {
  return modelStepsOf(probe(model).flatMap((suite) => suite.steps));
}

// What `rg --files` lists under a member's workspace: its laid files and the ones a `write` call adds before the
// glob runs, less any path with a hidden segment, since the glob call asks for none.
function listable(suite: ProbeSuite, before: number): string[] {
  const laid = suite
    .files(PLACEMENT)
    .filter((file) => file.root === "workspace")
    .map((file) => file.path);
  const written = modelStepsOf(suite.steps.slice(0, before))
    .flatMap((step) => step.tool_calls)
    .filter((call) => call.name === "write")
    .map((call) => String(call.arguments.path).replace("{workspace}/", ""));

  return [...laid, ...written].filter(
    (path) => !path.split("/").some((segment) => segment.startsWith(".")),
  );
}

test.each(MODELS)(
  "every tool call under %s names a known tool and spells its required arguments",
  (model) => {
    for (const call of modelSteps(model).flatMap((step) => step.tool_calls)) {
      const required = TOOLS[call.name];
      expect(required, `${call.name} is not a tool the harness lists`).toBeDefined();
      for (const key of required ?? [])
        expect(Object.keys(call.arguments), `${call.name} lacks ${key}`).toContain(key);
    }
  },
);

test("the edit step calls edit under the probe name and patch under a gated gpt id", () => {
  const names = (model: string) =>
    modelSteps(model).flatMap((step) => step.tool_calls.map((call) => call.name));
  expect(names(PROBE_MODEL)).toContain("edit");
  expect(names(PROBE_MODEL)).not.toContain("patch");
  expect(names("gpt-6.3-astra")).toContain("patch");
  expect(names("gpt-6.3-astra")).not.toContain("edit");
  expect(names("gpt-4o")).toContain("edit");
});

test("file paths go through the workspace placeholder, so absolute-path-only tools resolve", () => {
  for (const call of modelSteps(PROBE_MODEL).flatMap((step) => step.tool_calls)) {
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

// The harness's glob is `rg --files` with no sort, and ripgrep's parallel walk hands sibling files to its worker
// threads in a race, so a pattern matching two files of the workspace came back in either order between a build
// and a check of 2.6.7, twice in one day; one match has one order.
test("every glob call's pattern matches one listable file of its member's workspace, read as ripgrep reads a pattern without a slash (against each basename), and the expectation names that file", () => {
  for (const suite of PROBE) {
    suite.steps.forEach((step, at) => {
      if (step.type !== "model") return;

      for (const call of step.tool_calls) {
        if (call.name !== "glob") continue;

        const { pattern: given, hidden, path } = call.arguments;
        const pattern = String(given);
        expect(
          [hidden, path],
          `${suite.name}: glob ${pattern} searches the workspace, hidden out`,
        ).toEqual([undefined, undefined]);
        const glob = new Glob(pattern);
        const matched = listable(suite, at).filter((path) =>
          glob.match(pattern.includes("/") ? path : basename(path)),
        );
        expect(matched, `${suite.name}: glob ${pattern}`).toEqual([call.expect.result_contains]);
      }
    });
  }
});

test("the suite members lay down instruction files and skills that differ in id, name, and text", () => {
  const perSuite = PROBE.map((suite) => {
    const files = suite.files(PLACEMENT);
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

// The build keeps every skill the probe's listing shows beyond the suite's own as a built-in of the harness, so a
// skill root the host holds above the probe's workspace would ride into every derived request as one. The suites
// refuse such a placement by name before the harness starts; the same placement with nothing above it is measured.
test("each suite refuses a probe placement with a skill root above its workspace, naming the root; one with nothing above is measured", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-probe-"));
  const root = join(scratch.path, "sandbox");
  const placement = {
    home: join(root, "home"),
    userHome: join(root, "home"),
    workspace: join(root, "workspace"),
    tree: join(root, "workspace"),
  };
  mkdirSync(placement.workspace, { recursive: true });
  for (const suite of PROBE) expect(suite.refusal?.(placement)).toBeUndefined();

  const above = join(scratch.path, ".agents", "skills");
  mkdirSync(join(above, "ambient"), { recursive: true });
  writeFileSync(
    join(above, "ambient", "SKILL.md"),
    "---\nname: Ambient\ndescription: Above the probe\n---\n\nSay ambient.\n",
  );
  for (const suite of PROBE) {
    expect(suite.refusal?.(placement)).toBe(
      `the host holds skill roots above the probe's workspace ${placement.workspace}, which the build would keep as the harness's built-in skills: ${above}; build under a temp root with no .claude, .agents or .opencode above it`,
    );
  }
});
