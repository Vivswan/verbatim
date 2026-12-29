// The exemplars drawn from the plug-in's own session are what the writer clones: identity blanked, content emptied,
// and enough kinds that a document from another harness writes under them. An identity left in would leak the
// probe's own ids into every written session; a kind missing would make the writer refuse a foreign document.
import { expect, test } from "bun:test";
import { readAtifFile } from "../../../../src/atif/v2/read.ts";
import { exemplars } from "../../../../src/harnesses/claude-code/session/exemplars.ts";
import { readSession } from "../../../../src/harnesses/claude-code/session/read.ts";
import { withoutFields } from "../../../../src/harnesses/contract/paths.ts";
import {
  FOREIGN_ATIF,
  FULL_SESSION,
  FULL_SIDECHAIN,
  profile,
  SESSION_ID,
  WORKSPACE,
  withScratch,
  writeChecked,
} from "../harness/fixtures.ts";

const files = {
  sessionId: SESSION_ID,
  paths: [FULL_SESSION, FULL_SIDECHAIN, FULL_SIDECHAIN.replace(".jsonl", ".meta.json")],
};

test("identity and content are blanked, the harness's other fields kept, the result's error flag dropped", async () => {
  const got = await exemplars(files);
  expect(got.user).toMatchObject({
    uuid: "",
    parentUuid: null,
    timestamp: "",
    sessionId: "",
    cwd: "",
    promptId: "",
    message: { role: "user", content: "" },
    permissionMode: "bypassPermissions",
  });
  expect(got.tool_result?.message).toEqual({
    role: "user",
    content: [{ tool_use_id: "", type: "tool_result" }],
  });
  expect(got.assistant?.message).toMatchObject({
    id: "",
    content: [],
    model: "example-model",
  });
  expect(got.system).toMatchObject({
    logicalParentUuid: "",
    compactMetadata: { trigger: "manual" },
  });
  expect(got["api-request-shape"]).toMatchObject({ shapeHash: "", sessionId: "" });
  expect(got["subagent-meta"]).toMatchObject({ toolUseId: "", agentType: "general-purpose" });
  expect(got.user?.agentId).toBeUndefined();
  expect(got.tool_result?.toolUseResult).toBe("");
  expect(got["attachment:environment"]).toBeUndefined();
  for (const needle of ["probe notes", "notes.txt", "chart.png", "Example project"]) {
    expect(JSON.stringify(got)).not.toContain(needle);
  }
});

test("the extracted exemplars are enough to write a document from another harness, which reads back whole", async () => {
  const got = await exemplars(files);
  // The foreign session record's title has no row of this plug-in's (refused by its path, round-trip.test.ts);
  // less it, the exemplars carry the rest.
  const document = withoutFields(readAtifFile(FOREIGN_ATIF).document, [
    "sessions[0].session.title",
  ]);
  await withScratch((home) => {
    const written = writeChecked(
      { trajectory: document, blobs: new Map() },
      { ...profile(), exemplars: got },
      { home, workspace: WORKSPACE },
    );
    const back = readSession(written.paths[0] ?? "").trajectory;
    expect(back.trajectories[0]?.steps.map((step) => step.source)).toEqual(
      document.trajectories[0]?.steps.map((step) => step.source),
    );
  });
});
