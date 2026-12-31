// The script's report grammar and the spec's reader are two files that must agree, and the build reads a refused
// settings file through the reader alone: a heading renamed on one side, an entry's line dropped, or a block not
// closed at the next unindented line would make the build read a refused file as quiet, or a quiet one as refused,
// in every profile built from the script.
import { expect, setDefaultTimeout, test } from "bun:test";
import { SETTINGS_NOT_LOADED } from "../../../../src/harnesses/example/harness/records.ts";
import { settings } from "../../../../src/harnesses/example/launch/settings.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";

setDefaultTimeout(STORE_CAP);

const FILE = "/home/user/.example/settings.json";
const ENTRY = `${FILE} (retries): must be at least 1`;

test("rejections reads one entry per indented line under the heading and closes the block at an unindented line; a text with no heading reads none", () => {
  const stderr = [SETTINGS_NOT_LOADED, `  ${ENTRY}`, "done", `  ${ENTRY}`, ""].join("\n");

  expect(settings.rejections(stderr)).toEqual([{ kind: "rejected", report: ENTRY }]);
  expect(settings.rejections("")).toEqual([]);
  expect(settings.rejections(`  ${ENTRY}\n`)).toEqual([]);
});
