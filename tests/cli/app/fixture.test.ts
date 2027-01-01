// The CLI fixture owns a work directory: a build that fails after the directory exists and leaves it behind is the
// leak the house rule names, and only a failing build shows it.
import { expect, setDefaultTimeout, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { CLI_CAP } from "../../helpers/host/constants.ts";
import { tmpdirScope } from "../../helpers/host/env.ts";
import { fixture } from "./fixture.ts";

setDefaultTimeout(CLI_CAP);

test("a build whose cache root is a regular file fails the fixture, and the work directory made before it is gone", async () => {
  using root = tmpdirScope("verbatim-fixture-");
  const file = join(root.path, "not-a-directory");
  writeFileSync(file, "");

  await expect(fixture({ XDG_CACHE_HOME: file })).rejects.toThrow(
    /profile build failed: .*ENOTDIR/,
  );
  expect(root.leftovers()).toEqual(["not-a-directory"]);
});
