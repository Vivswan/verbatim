// The plug-in's own suite member exists to drive the writer's cut through a fenced build: a member whose result
// fits the limit, or whose call agy's run_command schema refuses, would pass every unit test and prove nothing there.
import { expect, setDefaultTimeout, test } from "bun:test";
import Ajv from "ajv";
import { textOf } from "../../../../src/atif/document/util.ts";
import { LONG_OUTPUT_MEMBER, suite } from "../../../../src/harnesses/antigravity/launch/suite.ts";
import { OUTPUT_LIMIT } from "../../../../src/harnesses/antigravity/session/util.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { profileFixture } from "../harness/shared.ts";

setDefaultTimeout(STORE_CAP);

// The member exists to drive the writer's cut through a fenced build, so its result runs past the limit the cut
// reads (a limit moved by a later measurement could leave the member whole, and the build proving nothing); its
// call takes the arguments agy's run_command schema takes (the profile fixture mirrors agy's tools), and its
// listing's first and last numbers are spelled as `seq -w` spells them, the width of the last number.
test("the long-output member's result runs past the cut's limit, its call passes agy's run_command schema, and its listing's first and last numbers are spelled as seq -w spells them", () => {
  const member = suite[LONG_OUTPUT_MEMBER];
  const action = member?.trajectory.trajectories[0]?.steps[1]?.actions?.[0];
  const lines = textOf(action?.output).split("\n");
  expect(Buffer.byteLength(textOf(action?.output))).toBeGreaterThan(OUTPUT_LIMIT);
  const tool = profileFixture().tools.find(
    (entry) => entry.type === "function" && entry.name === "run_command",
  );
  expect(tool?.type === "function" ? tool.parameters : undefined).toBeDefined();
  const validate = new Ajv({ strict: false }).compile(
    tool?.type === "function" ? (tool.parameters ?? {}) : {},
  );

  expect(validate(action?.arguments), JSON.stringify(validate.errors)).toBe(true);
  expect(lines.slice(3, 5)).toEqual(["0001", "0002"]);
  expect(lines.at(-2)).toBe("3000");
});
