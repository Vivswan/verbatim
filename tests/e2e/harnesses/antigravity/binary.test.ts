// The installed agy must be found and report its version, or every other end-to-end check runs against nothing;
// without agy on PATH this skips and says so.
import { expect, test } from "bun:test";
import { launch } from "../../../../src/harnesses/antigravity/launch/launch.ts";

test("binary finds the installed agy and reports its version", async () => {
  const found = await launch.binary();
  if (found === undefined) {
    console.log("skip: agy is not on PATH");
    return;
  }

  expect(found.path).toMatch(/agy$/);
  expect(found.version).toMatch(/^\d+\.\d+\.\d+$/);
});
