// The sandbox reads a run's log through this reader and counts on an absent file reading as no calls, since a turn
// the harness answered with no model call leaves none; a path that cannot be read for any other reason is raised, so
// a reader that swallowed every error would pass the sandbox's test and hide a broken log.
import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readLog } from "../../src/recorder/log.ts";
import { STORE_CAP } from "../helpers/host/constants.ts";

setDefaultTimeout(STORE_CAP);

test("an absent log reads as no calls; a path under a file is raised, not read as none", async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "verbatim-recorder-log-"));
  const file = join(dir.path, "a-file");
  writeFileSync(file, "");

  expect(await readLog(join(dir.path, "never-written.jsonl"))).toEqual([]);
  await expect(readLog(join(file, "under-a-file.jsonl"))).rejects.toThrow();
});
