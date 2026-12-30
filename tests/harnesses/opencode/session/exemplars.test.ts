// The exemplars a probe session yields: the store's schema and migration ids, and one record of each kind with
// its identity blanked. A kind missing here leaves the writer nothing to clone for it; an identity field left
// in would stamp every written session with the probe's ids and times.
import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exemplars } from "../../../../src/harnesses/opencode/session/exemplars.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { buildStore, fixture, type RowsFixture, type SchemaFixture } from "../harness/store.ts";

// Both tests build the fixture store and read its exemplars, so the file runs under the store cap.
setDefaultTimeout(STORE_CAP);

test("every row kind of the probe session comes back blanked, with the schema beside it", async () => {
  const home = mkdtempSync(join(tmpdir(), "verbatim-opencode-exemplars-"));
  try {
    const database = buildStore(
      home,
      fixture<SchemaFixture>("schema.json"),
      fixture<RowsFixture>("session.json"),
    );
    const found = await exemplars({
      sessionId: "ses_example000000000000000000root",
      paths: [database],
    });
    expect(Object.keys(found).sort()).toEqual([
      "message.assistant",
      "message.compaction",
      "message.idle",
      "message.user",
      "part.text",
      "part.tool",
      "project",
      "schema",
      "session",
    ]);
    expect(found.schema?.migrations).toEqual(fixture<SchemaFixture>("schema.json").migrations);
    expect(found.schema?.statements).toHaveLength(6);
    expect(found.session).toMatchObject({
      id: null,
      directory: null,
      title: null,
      version: "2.6.7",
      idle_outcome: "succeeded",
    });
    expect(found.project).toMatchObject({
      id: null,
      worktree: null,
      name: "Example project",
      icon_color: "#336699",
      commands: '["bun test"]',
      sandboxes: "[]",
    });
    expect(found["message.user"]).toEqual({ time: null, text: null, files: null });
    expect(found["message.assistant"]).toMatchObject({
      time: null,
      agent: "build",
      model: null,
      finish: "tool-calls",
    });
    expect(found["message.compaction"]).toMatchObject({
      status: "failed",
      reason: "auto",
      error: null,
    });
    expect(found["part.tool"]).toMatchObject({ type: "tool", executed: false });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("a probe session the store lacks is refused by id", async () => {
  const home = mkdtempSync(join(tmpdir(), "verbatim-opencode-exemplars-"));
  try {
    const database = buildStore(
      home,
      fixture<SchemaFixture>("schema.json"),
      fixture<RowsFixture>("session.json"),
    );
    await expect(exemplars({ sessionId: "ses_nowhere", paths: [database] })).rejects.toThrow(
      "no session ses_nowhere",
    );
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
