// A probe step naming a tool agy lacks, or arguments its schema rejects, would fail only inside a profile build,
// after the binary ran; these check each suite against the tool schemas the profile fixture carries, which mirror
// agy's, and for the coverage the profile build counts on.
import { expect, setDefaultTimeout, test } from "bun:test";
import Ajv from "ajv";
import { PROBE } from "../../../../src/harnesses/antigravity/launch/probe.ts";
import { RULE_FILES } from "../../../../src/harnesses/antigravity/request/customizations.ts";
import type { ModelStep, ProbeSuite } from "../../../../src/profile/probe/runner/records.ts";
import type { JsonObject } from "../../../../src/shared/json.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { profileFixture } from "../harness/shared.ts";

setDefaultTimeout(STORE_CAP);

const PLACEMENT = {
  home: "/tmp/example-home",
  userHome: "/tmp/example-home",
  workspace: "/tmp/example-workspace",
  tree: "/tmp/example-workspace",
};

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

test("each suite places a rule file the derive reads, so the request shows the rules block", () => {
  for (const suite of PROBE) {
    const files = suite.files(PLACEMENT);

    expect(
      files.some((file) => file.root === "workspace" && RULE_FILES.includes(file.path)),
      suite.name,
    ).toBe(true);
  }
});
