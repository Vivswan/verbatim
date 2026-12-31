// The client metadata minted for a turn, through the derive: the `x-codex-turn-metadata` string keeps Codex's own
// field order and puts a settled effort among the extras in key order, as the flattened BTreeMap serializes them.
import { expect, test } from "bun:test";
import { join } from "node:path";
import { deriveRequest } from "../../../../src/harnesses/codex/request/request.ts";
import { read } from "../../../../src/harnesses/codex/session/read.ts";
import type { SessionDocument } from "../../../../src/harnesses/contract/records.ts";
import type { Profile } from "../../../../src/profile/store/records.ts";
import type { JsonObject } from "../../../../src/shared/json.ts";
import { planted } from "../../census/record-contract.ts";
import { PROFILE } from "../harness/fixtures.ts";
import {
  bodyOf,
  FIXTURES,
  fresh,
  isUuid,
  keptRollout,
  metadataOf,
  PLACEMENT,
  RECORDED,
  withPlacement,
} from "./helpers.ts";

// The profile with the turn's live metadata string set to `live`.
function metadata(live: Record<string, unknown>): Profile {
  return {
    ...PROFILE,
    request: {
      ...PROFILE.request,
      turn: {
        ...PROFILE.request.turn,
        body: {
          ...PROFILE.request.turn.body,
          client_metadata: { "x-codex-turn-metadata": JSON.stringify(live) },
        },
      },
    },
  };
}

// The turn metadata string of the user turn `x` derived from `document` under `home`.
function serialized(document: SessionDocument, profile: Profile, home: string): string {
  const body = bodyOf(
    deriveRequest(document, profile, { type: "user", text: "x" }, { ...PLACEMENT, home }, RECORDED),
  );

  return String((body.client_metadata as JsonObject)["x-codex-turn-metadata"]);
}

// Codex writes the effort it resolved into the turn metadata (`x-codex-turn-metadata`): the payload's own fields
// in their order, then its extra map in key order (`CodexTurnMetadataPayload`), so a settled effort lands in the
// sorted run where the live metadata carried none, and in place where it did.
test("a configured effort lands in the turn metadata string: replaced in place, or inserted among the extras in key order", async () => {
  const document = await read(join(FIXTURES, "text-turn.jsonl"));
  const live = {
    turn_id: "t",
    analytics_enabled: "false",
    model: "probe-model",
    workspace_kind: "local",
  };
  const tail = (text: string): string => text.slice(text.indexOf('"analytics_enabled"'));

  expect(tail(serialized(document, metadata(live), PLACEMENT.home))).toBe(
    '"analytics_enabled":"false","model":"example-model","workspace_kind":"local"}',
  );
  await withPlacement({ "home/config.toml": 'model_reasoning_effort = "high"\n' }, (laid) => {
    expect(tail(serialized(document, metadata(live), laid.home))).toBe(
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
    expect(tail(serialized(document, metadata(withLow), laid.home))).toBe(
      '"analytics_enabled":"false","model":"example-model","reasoning_effort":"high","workspace_kind":"local"}',
    );
  });
});

// Codex resumes a thread under the originator its session_meta names (`effective_originator` in
// `thread_manager.rs`, an empty one read as none by `get_session_originator`), else the process default, which
// `codex exec` sets to `codex_exec` (`exec/src/lib.rs`) and the profile's live metadata carries; a fresh thread's
// session_meta is the exemplar's, as the writer lays it. Measured: a rollout naming another originator, resumed
// under `codex exec`, posted the rollout's, where the derive had posted the live one; the control naming
// `codex_exec` was exact.
test("client_metadata.originator is the kept session_meta's where it names one, the exemplar's on a fresh thread, and the live metadata's where neither names one", async () => {
  const document = await read(join(FIXTURES, "text-turn.jsonl"));
  const originatorPath = [...keptRollout(document).path, "meta", "payload", "originator"];
  const originatorOf = (edited: SessionDocument, profile = PROFILE): unknown =>
    metadataOf(deriveRequest(edited, profile, { type: "user", text: "x" }, PLACEMENT, RECORDED))
      .originator;
  // The profile whose live metadata names one originator (the process default of the probe's run) and whose
  // session_meta exemplar names another, which the writer lays for a fresh thread, so each step of the precedence
  // is told from the next.
  const laying = (exemplar: string): Profile => ({
    ...PROFILE,
    request: {
      ...PROFILE.request,
      turn: {
        ...PROFILE.request.turn,
        body: {
          ...PROFILE.request.turn.body,
          client_metadata: {
            ...(PROFILE.request.turn.body.client_metadata as JsonObject),
            originator: "example_process",
          },
        },
      },
    },
    exemplars: {
      ...PROFILE.exemplars,
      session_meta: {
        ...PROFILE.exemplars.session_meta,
        payload: {
          ...(PROFILE.exemplars.session_meta?.payload as JsonObject),
          originator: exemplar,
        },
      },
    },
  });

  expect(
    originatorOf(planted(document, originatorPath, "example_acp_client"), laying("example_laid")),
  ).toBe("example_acp_client");
  expect(originatorOf(planted(document, originatorPath, ""), laying("example_laid"))).toBe(
    "example_process",
  );
  expect(originatorOf(fresh(), laying("example_laid"))).toBe("example_laid");
  expect(originatorOf(fresh(), laying(""))).toBe("example_process");
});

// Under the built-in provider Codex sends its internal request metadata whatever the base URL
// (`create_openai_provider` sets `include_internal_metadata`): a v4 `sampling_request_id` minted per request
// (`SamplingRequest::new`, `hook_runtime/sampling.rs`) and, on a turn's first request, `predecessor_response_ids`
// as the empty list (`Source::First` in `turn_metadata/sampling_lineage.rs`), both payload fields after
// `root_turn_id`, before the extras. The custom provider's live string carries neither, so the derive adds neither.
test("a live sampling_request_id is minted anew as a v4 and the empty predecessor list is kept, in Codex's field order; a string without them gains none", async () => {
  const document = await read(join(FIXTURES, "text-turn.jsonl"));
  const liveId = "d562d97e-9bd8-4f62-afaf-0d120eb55efb";
  const internal = {
    root_turn_id: "t",
    sampling_request_id: liveId,
    predecessor_response_ids: [],
    thread_source: "cli",
    analytics_enabled: "false",
    model: "probe-model",
    workspace_kind: "local",
  };
  await withPlacement({ "home/config.toml": 'model_reasoning_effort = "high"\n' }, (laid) => {
    const text = serialized(document, metadata(internal), laid.home);
    const parsed = JSON.parse(text) as Record<string, unknown>;
    const minted = String(parsed.sampling_request_id);

    expect(isUuid(minted, 4)).toBe(true);
    expect(minted).toBe(minted.toLowerCase());
    expect(minted).not.toBe(liveId);
    expect(text.slice(text.indexOf('"sampling_request_id"'))).toBe(
      `"sampling_request_id":"${minted}","predecessor_response_ids":[],"thread_source":"cli","analytics_enabled":"false","model":"example-model","reasoning_effort":"high","workspace_kind":"local"}`,
    );
    // Two derivations mint two ids.
    expect(
      JSON.parse(serialized(document, metadata(internal), laid.home)).sampling_request_id,
    ).not.toBe(minted);
  });
  const custom = { root_turn_id: "t", analytics_enabled: "false", model: "probe-model" };

  expect(Object.keys(JSON.parse(serialized(document, metadata(custom), PLACEMENT.home)))).toEqual([
    "root_turn_id",
    "analytics_enabled",
    "model",
  ]);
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
  const compact = PROFILE.request.compact;
  if (compact === null) throw new Error("the fixture measured no compaction");
  const profile: Profile = {
    ...PROFILE,
    request: {
      ...PROFILE.request,
      compact: {
        ...compact,
        body: { ...compact.body, client_metadata: { "x-codex-turn-metadata": live } },
      },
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
      const text = String((body.client_metadata as JsonObject)["x-codex-turn-metadata"]);

      expect((body.reasoning as JsonObject).effort).toBe("high");
      expect(text).not.toContain("reasoning_effort");
      expect(text.slice(text.indexOf('"analytics_enabled"'))).toBe(
        '"analytics_enabled":"false","compaction":{"trigger":"auto"}}',
      );
    },
  );
});

// Measured in the fence on 0.179.0: a `[responses_api_metadata]` entry rode in the `x-codex-turn-metadata` string
// after `reasoning_effort`, where Codex's `BTreeMap` of extras puts it (`set_responses_api_metadata`,
// `responses_metadata_template`), so each entry lands among the extras in key order; a key Codex once accepted
// (`BACKWARD_COMPATIBLE_RESERVED_METADATA_KEYS`) loads and is filtered out, the client session header kept
// (measured under its own name).
test("responses_api_metadata rides in the turn metadata string among the extras in key order, a once-accepted reserved key filtered out and the client session header kept", async () => {
  const document = await read(join(FIXTURES, "text-turn.jsonl"));
  const profile: Profile = {
    ...PROFILE,
    request: {
      ...PROFILE.request,
      turn: {
        ...PROFILE.request.turn,
        body: {
          ...PROFILE.request.turn.body,
          client_metadata: {
            "x-codex-turn-metadata": JSON.stringify({
              turn_id: "t",
              analytics_enabled: "false",
              model: "probe-model",
            }),
          },
        },
      },
    },
  };
  const config = [
    "[responses_api_metadata]",
    'team = "example"',
    'alpha = "first"',
    'window_number = "7"',
    'ws_request_header_oai_client_session = "example-session"',
    'constructor = "own"',
    'model = "audit"',
    "",
  ].join("\n");
  await withPlacement({ "home/config.toml": config }, (laid) => {
    const body = bodyOf(
      deriveRequest(
        document,
        profile,
        { type: "user", text: "x" },
        { ...PLACEMENT, home: laid.home },
        RECORDED,
      ),
    );
    const metadata = String((body.client_metadata as JsonObject)["x-codex-turn-metadata"]);

    // The execution metadata writes the model as run over a configured `model`; a key named like a prototype
    // member is the home's own.
    expect(metadata.slice(metadata.indexOf('"analytics_enabled"'))).toBe(
      '"analytics_enabled":"false","alpha":"first","constructor":"own","model":"example-model","team":"example","ws_request_header_oai_client_session":"example-session"}',
    );
  });
});

// A compaction's request metadata takes no execution metadata (`compaction_responses_metadata_for_window` in
// `session/session.rs`, `ExecutionMetadata::apply_to` in `turn_metadata.rs`), so a configured `model` or
// `reasoning_effort` entry stands there as given, from the source (an ordinary entry was measured on a compaction);
// a non-ASCII value is escaped as Codex escapes it (`to_ascii_json_string`: UTF-16 code units).
test("a configured model and effort entry stand in a compaction request's turn metadata, and a non-ASCII value is escaped", async () => {
  const document = await read(join(FIXTURES, "text-turn.jsonl"));
  const live = JSON.stringify({
    turn_id: "t",
    request_kind: "compaction",
    analytics_enabled: "false",
  });
  const compactLive = PROFILE.request.compact;
  if (compactLive === null) throw new Error("the fixture measured no compaction");
  const profile: Profile = {
    ...PROFILE,
    request: {
      ...PROFILE.request,
      compact: {
        ...compactLive,
        body: { ...compactLive.body, client_metadata: { "x-codex-turn-metadata": live } },
      },
    },
  };
  const config = [
    "model_auto_compact_token_limit = 1",
    "[responses_api_metadata]",
    'model = "audit"',
    'reasoning_effort = "high"',
    'team = "\u00e9t\u00e9"',
    "",
  ].join("\n");
  await withPlacement({ "home/config.toml": config }, (laid) => {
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

    expect(metadata.slice(metadata.indexOf('"analytics_enabled"'))).toBe(
      '"analytics_enabled":"false","model":"audit","reasoning_effort":"high","team":"\\u00e9t\\u00e9"}',
    );
  });
});
