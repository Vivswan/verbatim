// A path in a tool call that is this machine's rather than the sandbox's would make the probe pass here and fail
// in the fence; the guard holds every path-valued argument to the workspace placeholder.
import { expect, setDefaultTimeout, test } from "bun:test";
import { homeConfig } from "../../../../src/harnesses/codex/config/file.ts";
import {
  configuredSettings,
  homeDiscovery,
} from "../../../../src/harnesses/codex/config/settings.ts";
import { launch } from "../../../../src/harnesses/codex/launch/launch.ts";
import { PROBE } from "../../../../src/harnesses/codex/launch/probe.ts";
import { agentsDelta } from "../../../../src/harnesses/codex/request/customizations.ts";
import { viewOf } from "../../../../src/harnesses/contract/placement/view.ts";
import type { ProbeFile, ProbeSuite } from "../../../../src/profile/probe/runner/records.ts";
import { laidText } from "../../../../src/profile/probe/runner/run.ts";
import { makeHome, sandboxPlacement } from "../../../../src/sandbox/process/home.ts";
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
// The AGENTS.md block is compared as the derive loads it, since two texts that differ as bytes can load as one
// block: a blank project document is skipped and the home's instructions are trimmed.
test("the two suite members place different files, so the blocks built from them differ", async () => {
  const [first, second] = PROBE;
  if (first === undefined || second === undefined) throw new Error("two suite members expected");

  const skills = (files: readonly ProbeFile[]) =>
    files
      .filter((file) => file.path.endsWith("/SKILL.md"))
      .map(({ path, text }) => ({ path, text }));
  // The AGENTS.md block a suite's files load to, laid as the runner lays them and read with the defaults a home
  // without config.toml gives (the document budget, the root markers), as the derive reads them; the workspace the
  // block names is read back as a placeholder, since each sandbox has its own.
  const loadedAgents = async (suite: ProbeSuite): Promise<string> => {
    await using home = await makeHome("default", launch.homeUnder, {
      kind: "laid",
      files: (placement) => suite.files(placement).map(laidText),
    });
    const placement = sandboxPlacement(home.paths);
    const view = viewOf(placement);
    const config = homeConfig(view, placement);
    const settings = configuredSettings(config, homeDiscovery(config));
    const delta = agentsDelta(
      { kind: "absent" },
      view,
      placement,
      settings.budget,
      settings.rootMarkers,
    );
    if (delta.kind !== "loaded") throw new Error(`no AGENTS.md block loaded: ${delta.kind}`);

    return delta.block.replaceAll(placement.workspace, "{workspace}");
  };
  const placement = {
    home: "/home/example/.codex",
    userHome: "/home/example",
    workspace: "/home/example/project",
    tree: "/home/example/project",
  };
  const one = skills(first.files(placement));
  const two = skills(second.files(placement));

  expect(await loadedAgents(second)).not.toBe(await loadedAgents(first));
  expect(one).toHaveLength(1);
  expect(two).toHaveLength(1);
  expect(two[0]?.path).not.toBe(one[0]?.path);
  expect(two[0]?.text).not.toBe(one[0]?.text);
});
