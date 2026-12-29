// The exemplars drawn from the plug-in's own session are what the writer clones: identity blanked, content emptied,
// and enough kinds that a document from another harness writes under them. An identity left in would leak the
// probe's own ids into every written session; a kind missing would make the writer refuse a foreign document.
import { expect, test } from "bun:test";
import { readAtifFile } from "../../../../src/atif/v2/read.ts";
import { exemplarsOf } from "../../../../src/harnesses/claude-code/session/exemplars.ts";
import { readSession } from "../../../../src/harnesses/claude-code/session/read.ts";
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
  const exemplars = await exemplarsOf(files);
  expect(exemplars.user).toMatchObject({
    uuid: "",
    parentUuid: null,
    timestamp: "",
    sessionId: "",
    cwd: "",
    promptId: "",
    message: { role: "user", content: "" },
    permissionMode: "bypassPermissions",
  });
  expect(exemplars.tool_result?.message).toEqual({
    role: "user",
    content: [{ tool_use_id: "", type: "tool_result" }],
  });
  expect(exemplars.assistant?.message).toMatchObject({
    id: "",
    content: [],
    model: "example-model",
  });
  expect(exemplars.system).toMatchObject({
    logicalParentUuid: "",
    compactMetadata: { trigger: "manual" },
  });
  expect(exemplars["api-request-shape"]).toMatchObject({ shapeHash: "", sessionId: "" });
  expect(exemplars["subagent-meta"]).toMatchObject({ toolUseId: "", agentType: "general-purpose" });
  expect(exemplars.user?.agentId).toBeUndefined();
  expect(exemplars.tool_result?.toolUseResult).toBe("");
  expect(exemplars["attachment:environment"]).toBeUndefined();
  for (const needle of ["probe notes", "notes.txt", "chart.png", "Example project"]) {
    expect(JSON.stringify(exemplars)).not.toContain(needle);
  }
});

test("the extracted exemplars are enough to write a document from another harness, which reads back whole", async () => {
  const exemplars = await exemplarsOf(files);
  const { document } = readAtifFile(FOREIGN_ATIF);
  await withScratch((home) => {
    const written = writeChecked(
      { trajectory: document, blobs: new Map() },
      { ...profile(), exemplars },
      { home, workspace: WORKSPACE },
    );
    const back = readSession(written.paths[0] ?? "").trajectory;
    expect(back.trajectories[0]?.steps.map((step) => step.source)).toEqual(
      document.trajectories[0]?.steps.map((step) => step.source),
    );
  });
});
