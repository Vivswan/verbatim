// The client metadata minted for a turn, through the derive: the `x-codex-turn-metadata` string keeps Codex's own
// field order and puts a settled effort among the extras in key order, as the flattened BTreeMap serializes them.
import { expect, test } from "bun:test";
import { join } from "node:path";
import { deriveRequest } from "../../../../src/harnesses/codex/request/request.ts";
import { read } from "../../../../src/harnesses/codex/session/read.ts";
import type { Profile } from "../../../../src/profile/store/records.ts";
import type { JsonObject } from "../../../../src/shared/json.ts";
import { PROFILE } from "../harness/fixtures.ts";
import { bodyOf, FIXTURES, PLACEMENT, RECORDED, withPlacement } from "./helpers.ts";

// Codex writes the effort it resolved into the turn metadata (`x-codex-turn-metadata`): the payload's own fields
// in their order, then its extra map in key order (`CodexTurnMetadataPayload`), so a settled effort lands in the
// sorted run where the live metadata carried none, and in place where it did.
test("a configured effort lands in the turn metadata string: replaced in place, or inserted among the extras in key order", async () => {
  const document = await read(join(FIXTURES, "text-turn.jsonl"));
  const metadata = (live: Record<string, string>): Profile => ({
    ...PROFILE,
    request: {
      ...PROFILE.request,
      turn: {
        ...PROFILE.request.turn,
        client_metadata: { "x-codex-turn-metadata": JSON.stringify(live) },
      },
    },
  });
  const serialized = (profile: Profile, home: string): string => {
    const body = bodyOf(
      deriveRequest(
        document,
        profile,
        { type: "user", text: "x" },
        { ...PLACEMENT, home },
        RECORDED,
      ),
    );

    return String((body.client_metadata as JsonObject)["x-codex-turn-metadata"]);
  };
  const live = {
    turn_id: "t",
    analytics_enabled: "false",
    model: "probe-model",
    workspace_kind: "local",
  };
  const tail = (text: string): string => text.slice(text.indexOf('"analytics_enabled"'));

  expect(tail(serialized(metadata(live), PLACEMENT.home))).toBe(
    '"analytics_enabled":"false","model":"example-model","workspace_kind":"local"}',
  );
  await withPlacement({ "home/config.toml": 'model_reasoning_effort = "high"\n' }, (laid) => {
    expect(tail(serialized(metadata(live), laid.home))).toBe(
      '"analytics_enabled":"false","model":"example-model","reasoning_effort":"high","workspace_kind":"local"}',
    );
    // A live effort sits in the sorted run already, and is replaced in place.
    const withLow = {
      turn_id: "t",
      analytics_enabled: "false",
      model: "probe-model",
      reasoning_effort: "low",
      workspace_kind: "local",
    };
    expect(tail(serialized(metadata(withLow), laid.home))).toBe(
      '"analytics_enabled":"false","model":"example-model","reasoning_effort":"high","workspace_kind":"local"}',
    );
  });
});

// A compaction's request metadata carries no effort: `compaction_responses_metadata_for_window` applies no execution
// metadata where `responses_metadata` does for a turn (measured: the recorded compaction request's string ends at
// `analytics_enabled` and `compaction`, the turn's at `model` and `reasoning_effort`).
test("a configured effort stays out of a compaction request's turn metadata", async () => {
  const document = await read(join(FIXTURES, "text-turn.jsonl"));
  const live = JSON.stringify({
    turn_id: "t",
    request_kind: "compaction",
    analytics_enabled: "false",
    compaction: { trigger: "auto" },
  });
  const profile: Profile = {
    ...PROFILE,
    request: {
      ...PROFILE.request,
      compact: { ...PROFILE.request.compact, client_metadata: { "x-codex-turn-metadata": live } },
    },
  };
  await withPlacement(
    { "home/config.toml": 'model_auto_compact_token_limit = 1\nmodel_reasoning_effort = "high"\n' },
    (laid) => {
      const body = bodyOf(
        deriveRequest(
          document,
          profile,
          { type: "compact" },
          { ...PLACEMENT, home: laid.home },
          RECORDED,
        ),
      );
      const metadata = String((body.client_metadata as JsonObject)["x-codex-turn-metadata"]);

      expect((body.reasoning as JsonObject).effort).toBe("high");
      expect(metadata).not.toContain("reasoning_effort");
      expect(metadata.slice(metadata.indexOf('"analytics_enabled"'))).toBe(
        '"analytics_enabled":"false","compaction":{"trigger":"auto"}}',
      );
    },
  );
});
