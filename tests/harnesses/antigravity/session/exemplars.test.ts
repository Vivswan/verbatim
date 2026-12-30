// The exemplars are what a foreign trajectory is written from; an exemplar that kept a probe's ids or text would
// stamp them into every written conversation, and one that dropped agy's configuration snapshot would write a
// user step agy treats as a settings change on every turn.
import { expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";
import type { Conversation } from "../../../../src/harnesses/antigravity/harness/records.ts";
import { EXEMPLAR } from "../../../../src/harnesses/antigravity/harness/records.ts";
import { exemplars } from "../../../../src/harnesses/antigravity/session/exemplars.ts";
import { writeConversation } from "../../../../src/harnesses/antigravity/store/store.ts";
import { readFixture } from "../../../fixtures/sessions/antigravity/build.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { CONVERSATION, fixtureDb, profileFixture, withScratch } from "../harness/shared.ts";

// Both tests build the conversation database, so the file runs under the store cap.
setDefaultTimeout(STORE_CAP);

test("the fixture conversation yields one blanked record per kind, matching the profile fixture's", async () => {
  const profile = profileFixture();
  const found = await withScratch((dir) =>
    exemplars({ sessionId: "c0c0c0c0-c0c0-4c0c-8c0c-c0c0c0c0c0c0", paths: [fixtureDb(dir)] }),
  );

  expect(Object.keys(found).sort()).toEqual(
    [
      EXEMPLAR.errorMessage,
      EXEMPLAR.generic,
      EXEMPLAR.plannerResponse,
      EXEMPLAR.systemMessage,
      EXEMPLAR.trajectoryMetadata,
      EXEMPLAR.userInput,
    ].sort(),
  );
  expect(found[EXEMPLAR.userInput]).toEqual(profile.exemplars[EXEMPLAR.userInput]);
  expect(found[EXEMPLAR.trajectoryMetadata]).toEqual({
    workspace_uris: ["file://{cwd}"],
    project_id: "default-cli-project",
  });
  expect(JSON.stringify(found)).not.toMatch(
    /c0c0c0c0|0f0f0f0f|chatcmpl|Reading it|notes\.txt|created_at/,
  );
  expect(found[EXEMPLAR.generic]).toEqual({
    columns: { idx: 0, step_format: 0, has_subtrajectory: 0 },
    payload: {
      type: "CORTEX_STEP_TYPE_GENERIC",
      status: "CORTEX_STEP_STATUS_DONE",
      metadata: { source: "CORTEX_STEP_SOURCE_MODEL" },
      generic: {},
    },
  });
});

// The probe's checkpoint carries the run's own place and its accumulated sections (file URIs under the probe's
// sandbox); cloned, they would stamp a foreign conversation with rows and files that never were.
test("the checkpoint exemplar is blanked of its place, its captured requests, and its accumulated sections", async () => {
  const fixture = readFixture(CONVERSATION);
  const checkpoint = {
    columns: { idx: fixture.steps.length, step_format: 0, has_subtrajectory: 0 },
    payload: {
      type: "CORTEX_STEP_TYPE_CHECKPOINT",
      status: "CORTEX_STEP_STATUS_DONE",
      metadata: { source: "CORTEX_STEP_SOURCE_SYSTEM" },
      checkpoint: {
        checkpoint_index: 1,
        included_step_index_start: 4,
        included_step_index_end: fixture.steps.length,
        session_summary: "<summary>done</summary>",
        captured_user_requests: [{ text: "Read notes.txt" }],
        accumulated_sections: [{ key: "file_diffs", title: "Agent Edits", items: [] }],
        render_latest_checkpoint: true,
      },
    },
  } as unknown as Conversation["steps"][number];
  const found = await withScratch(async (dir) => {
    const path = join(dir, "checkpoint.db");
    writeConversation(path, { ...fixture, steps: [...fixture.steps, checkpoint] });

    return exemplars({ sessionId: "c0c0c0c0-c0c0-4c0c-8c0c-c0c0c0c0c0c0", paths: [path] });
  });

  expect(found[EXEMPLAR.checkpoint]).toEqual({
    columns: { idx: 0, step_format: 0, has_subtrajectory: 0 },
    payload: {
      type: "CORTEX_STEP_TYPE_CHECKPOINT",
      status: "CORTEX_STEP_STATUS_DONE",
      metadata: { source: "CORTEX_STEP_SOURCE_SYSTEM" },
      checkpoint: { render_latest_checkpoint: true },
    },
  });
});
