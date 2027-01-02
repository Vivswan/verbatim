// A probe step naming a tool agy lacks, or arguments its schema rejects, would fail only inside a profile build,
// after the binary ran; these check each suite against the tool schemas the profile fixture carries, which mirror
// agy's, and for the coverage the profile build counts on.
import { expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";
import Ajv from "ajv";
import { launch } from "../../../../src/harnesses/antigravity/launch/launch.ts";
import { PROBE } from "../../../../src/harnesses/antigravity/launch/probe.ts";
import {
  RULE_FILES,
  rulesBlock,
} from "../../../../src/harnesses/antigravity/request/customizations.ts";
import type { ModelStep, ProbeSuite } from "../../../../src/profile/probe/runner/records.ts";
import { laidText } from "../../../../src/profile/probe/runner/run.ts";
import { makeHome, sandboxPlacement } from "../../../../src/sandbox/process/home.ts";
import type { JsonObject } from "../../../../src/shared/json.ts";
import { placedAt } from "../../../helpers/contract/placement.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { profileFixture } from "../harness/shared.ts";

setDefaultTimeout(STORE_CAP);

const PLACEMENT = placedAt("/tmp/example-home", "/tmp/example-workspace");

function filled(value: JsonObject): JsonObject {
  return JSON.parse(
    JSON.stringify(value).replaceAll("{workspace}", PLACEMENT.workspace),
  ) as JsonObject;
}

function modelSteps(suite: ProbeSuite): ModelStep[] {
  return suite.steps.filter((step): step is ModelStep => step.type === "model");
}

test("every tool call of every suite names a tool of the profile and passes its parameter schema", () => {
  const profile = profileFixture();
  const ajv = new Ajv({ strict: false });
  const validators = new Map(
    profile.tools
      .filter((tool) => tool.type === "function")
      .map((tool) => [tool.name, ajv.compile(tool.parameters ?? {})] as const),
  );

  for (const suite of PROBE) {
    for (const step of modelSteps(suite)) {
      for (const call of step.tool_calls) {
        const validate = validators.get(call.name);
        expect(validate, `${suite.name}: ${call.name}`).toBeDefined();
        expect(
          validate?.(filled(call.arguments)),
          `${suite.name}: ${call.name} ${JSON.stringify(call.arguments)}`,
        ).toBe(true);
      }
    }
  }
});

test("every path argument is absolute through the workspace slot, as agy's tools demand", () => {
  for (const suite of PROBE) {
    for (const step of modelSteps(suite)) {
      for (const call of step.tool_calls) {
        const path = call.arguments.Path;
        if (path !== undefined) expect(path, suite.name).toMatch(/^\{workspace\}\//);
      }
    }
  }
});

// The suites' rule texts differ, so a derived request that cloned one suite's block for the other would differ
// from the live one there (probe.ts); each suite's files, laid as the runner lays them, give the derive a block
// framing that suite's own text.
test("each suite lays a rule file the derive reads: its rule text stands framed in the user_rules block, distinct from the other suite's", async () => {
  const texts: string[] = [];
  for (const suite of PROBE) {
    await using home = await makeHome("default", launch.homeUnder, {
      kind: "laid",
      files: (placement) => suite.files(placement).map(laidText),
    });
    const placement = sandboxPlacement(home.paths);
    const rules = suite
      .files(placement)
      .filter((file) => file.root === "workspace" && RULE_FILES.includes(file.path));
    expect(rules.length, suite.name).toBeGreaterThan(0);
    const block = rulesBlock(placement) ?? "";
    for (const rule of rules) {
      const path = join(placement.workspace, rule.path);
      expect(block, suite.name).toContain(`<RULE[${path}]>\n${rule.text}\n</RULE[${path}]>\n`);
    }
    texts.push(JSON.stringify(rules.map((rule) => rule.text)));
  }
  expect(new Set(texts).size).toBe(PROBE.length);
});
