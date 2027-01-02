// A path in a tool call that is this machine's rather than the sandbox's would make the probe pass here and fail
// in the fence; the guard holds every path-valued argument to the workspace placeholder.
import { expect, setDefaultTimeout, test } from "bun:test";
import { PROBE } from "../../../../src/harnesses/codex/launch/probe.ts";
import type { ProbeFile } from "../../../../src/profile/probe/runner/records.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";

setDefaultTimeout(STORE_CAP);

const calls = PROBE.flatMap((suite) =>
  suite.steps.flatMap((step) => (step.type === "model" ? step.tool_calls : [])),
);

// Every token of a string argument that is an absolute path starts with a placeholder: a second path in a
// command (`cat {workspace}/a /etc/hosts`) is caught token by token, not by the command as a whole.
test("every absolute path in a tool argument begins with a placeholder, never a path of this machine", () => {
  const tokens = calls.flatMap((call) =>
    Object.values(call.arguments).flatMap((value) =>
      typeof value === "string" ? value.split(/\s+/).filter((token) => token.includes("/")) : [],
    ),
  );
  const absolute = tokens.filter((token) => /(^|[>=:"'])\//.test(token));

  expect(tokens.length).toBeGreaterThan(0);
  expect(absolute).toEqual([]);
  expect(tokens.some((token) => token.startsWith("{workspace}/"))).toBe(true);
  for (const token of tokens) expect(token).toMatch(/^\{(workspace|home)\}\//);
});

// The second suite member exists for one reason: its placement differs from the first's, so a block the harness
// builds from the placement (AGENTS.md, skills) comes out differently and the profile can tell slot from text.
test("the two suite members place different files, so the blocks built from them differ", () => {
  const [first, second] = PROBE;
  if (first === undefined || second === undefined) throw new Error("two suite members expected");

  const placement = {
    home: "/home/example/.codex",
    userHome: "/home/example",
    workspace: "/home/example/project",
    tree: "/home/example/project",
  };
  // The inputs of the blocks the harness builds from a placement, by what names each in its block: AGENTS.md by
  // its root, a skill by its path.
  const inputs = (files: readonly ProbeFile[]) => ({
    instructions: Object.fromEntries(
      files.filter((file) => file.path === "AGENTS.md").map((file) => [file.root, file.text]),
    ),
    skills: files
      .filter((file) => file.path.endsWith("/SKILL.md"))
      .map(({ path, text }) => ({ path, text })),
  });
  const one = inputs(first.files(placement));
  const two = inputs(second.files(placement));

  expect(Object.keys(one.instructions).toSorted()).toEqual(["home", "workspace"]);
  expect(Object.keys(two.instructions).toSorted()).toEqual(["home", "workspace"]);
  expect(one.skills).toHaveLength(1);
  expect(two.skills).toHaveLength(1);
  for (const root of Object.keys(one.instructions)) {
    expect(two.instructions[root]).not.toBe(one.instructions[root]);
  }
  expect(two.skills[0]?.path).not.toBe(one.skills[0]?.path);
  expect(two.skills[0]?.text).not.toBe(one.skills[0]?.text);
});
