// The CLI fixture owns a work directory: a build that fails after the directory exists and leaves it behind is the
// leak the house rule names, and only a failing build shows it.
import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpRoot } from "../app/tmp-root.ts";
import { fixture } from "./commands.ts";

test("a build whose cache root is a regular file fails the fixture, and the work directory made before it is gone", async () => {
  using root = tmpRoot("verbatim-fixture-");
  const file = join(root.path, "not-a-directory");
  writeFileSync(file, "");

  await expect(fixture({ XDG_CACHE_HOME: file })).rejects.toThrow(/prefetch failed: .*ENOTDIR/);
  expect(root.entries()).toEqual(["not-a-directory"]);
});
