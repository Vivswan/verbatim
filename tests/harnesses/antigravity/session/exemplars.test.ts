// The exemplars are what a foreign trajectory is written from; an exemplar that kept a probe's ids or text would
// stamp them into every written conversation, and one that dropped agy's configuration snapshot would write a
// user step agy treats as a settings change on every turn.
import { expect, test } from "bun:test";
import { EXEMPLAR } from "../../../../src/harnesses/antigravity/harness/records.ts";
import { exemplars } from "../../../../src/harnesses/antigravity/session/exemplars.ts";
import { fixtureDb, profileFixture, withScratch } from "../harness/shared.ts";

test("the fixture conversation yields one blanked record per kind, matching the profile fixture's", async () => {
  const profile = await profileFixture();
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
