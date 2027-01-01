// A profile's exemplars are compared across builds: an exemplar that kept a session id, a step id, or a timestamp
// would make two builds of the same harness differ, and a step kind missing from the set would leave the writer
// of that kind unchecked.
import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exemplars } from "../../../../src/harnesses/example/session/exemplars.ts";
import { write } from "../../../../src/harnesses/example/session/write.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { exampleProfile, sessionWith } from "../harness/fixtures.ts";

setDefaultTimeout(STORE_CAP);

const STEPS = [
  {
    source: "user",
    content: [{ type: "text", text: "Hello." }],
    start_time: "2026-01-02T00:00:00Z",
  },
  { source: "agent", content: [{ type: "text", text: "Hi." }] },
  { source: "agent", content: [{ type: "text", text: "Again." }] },
  {
    source: "system",
    compaction: { trigger: "manual", boundary: "replace", summary: "S" },
    content: [{ type: "text", text: "S" }],
  },
] as const;

test("one record per kind, the first of each, with every id and timestamp blanked", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-exemplars-test-"));
  const target = {
    home: join(scratch.path, "home"),
    userHome: join(scratch.path, "home"),
    workspace: join(scratch.path, "workspace"),
    tree: join(scratch.path, "workspace"),
  };
  const written = await write(sessionWith(STEPS), exampleProfile(), target);

  const found = await exemplars(written);

  expect(Object.keys(found).sort()).toEqual([
    "meta",
    "session",
    "step:agent",
    "step:system",
    "step:user",
    "trajectory",
  ]);
  expect(found["step:user"]).toEqual({
    type: "step",
    session_id: "",
    trajectory_id: "",
    step: {
      step_id: 0,
      source: "user",
      content: [{ type: "text", text: "Hello." }],
      start_time: "",
    },
  });
  expect(found["step:agent"]).toMatchObject({ step: { content: [{ type: "text", text: "Hi." }] } });
  expect(JSON.stringify(found)).not.toContain("sess-example");
  expect(JSON.stringify(found)).not.toContain("traj-example");
});
