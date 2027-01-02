// The turn metadata as the derive fills it, through the derive: the `x-codex-turn-metadata` string in Codex's field
// order with a settled effort among its extras, the client metadata's originator and lineage fields, the installation
// and sampling ids, the header's keys, the context window id, and the `workspaces` object the git slot composes from
// the workspace's repository, each as a fenced run measured Codex sends it. The rollouts and profiles are the
// hand-authored fixtures under tests/fixtures/sessions/codex.
import { expect, setDefaultTimeout, test } from "bun:test";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { omit, pick } from "es-toolkit";
import { version } from "uuid";
import { harness } from "../../../../src/harnesses/codex/harness/harness.ts";
import { deriveRequest } from "../../../../src/harnesses/codex/request/derive.ts";
import { read } from "../../../../src/harnesses/codex/session/read.ts";
import type {
  Placement,
  SessionDocument,
  Turn,
} from "../../../../src/harnesses/contract/records/records.ts";
import { markLive, rendererOf } from "../../../../src/profile/measure/slots.ts";
import type { LiveRequest, Profile, SlotValues } from "../../../../src/profile/store/records.ts";
import type { Request } from "../../../../src/request/records.ts";
import { makeHome } from "../../../../src/sandbox/process/home.ts";
import { layoutOf, placementLayout } from "../../../../src/sandbox/process/placement.ts";
import { messageOf } from "../../../../src/shared/error.ts";
import type { JsonObject } from "../../../../src/shared/json.ts";
import { ownProfile } from "../../../helpers/contract/profile-reads.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import {
  git,
  originUnder,
  REWRITTEN_ORIGIN,
  rewrittenRepository,
} from "../../../helpers/host/git.ts";
import { unpinned } from "../../../helpers/profile/census.ts";
import { planted, without } from "../../census/record-contract.ts";
import {
  keptRecordIndex,
  nonRootRefusal,
  PROFILE,
  readFixtureDocument,
  withRoot,
} from "../harness/fixtures.ts";
import {
  bodyOf,
  FIXTURES,
  fresh,
  injectedOf,
  isUuid,
  keptRollout,
  metadataOf,
  PLACEMENT,
  RECORDED,
  requestFor,
  withPlacement,
} from "./helpers.ts";

setDefaultTimeout(STORE_CAP);

function parsedMetadata(request: Request): JsonObject {
  return JSON.parse(String(metadataOf(request)["x-codex-turn-metadata"])) as JsonObject;
}

/** The world state the fixture's rollout stored, to move a value of it before a derive. */
function worldStateOf(document: SessionDocument): Record<string, unknown> {
  const [record] = document.trajectory.extensions;
  if (record === undefined) throw new Error("the fixture keeps no record");

  const rollout = (
    record.extension.data as { rollout: { lines: { type: string; payload: JsonObject }[] } }
  ).rollout;
  const world = rollout.lines.find((line) => line.type === "world_state");
  if (world === undefined) throw new Error("the fixture keeps no world state");

  return world.payload.state as Record<string, unknown>;
}

// Codex keeps a stored window id only when it is a UUIDv7 (`ContextWindowId::validated` in
// rollout_reconstruction.rs) and mints one otherwise (measured: under a v4 header id the live turn carried a
// fresh v7, GAPS `lineage`): a derivation sending the stored v4 literal differed from the live request there.
test("the context window id is the header's when it is a UUIDv7 and a fresh UUIDv7 when the stored one is not", async () => {
  const stored = await readFixtureDocument("second-turn.jsonl");
  const kept = keptRecordIndex(stored.trajectory);
  const at = [
    "extensions",
    kept,
    "extension",
    "data",
    "rollout",
    "meta",
    "payload",
    "context_window",
    "window_id",
  ];
  // The live turn's metadata string carries the key (0.180.0's `x-codex-turn-metadata`), which the hand
  // profile's request does not spell: the derive replaces the keys the live string names.
  const live = PROFILE.request.turn.body.client_metadata as JsonObject;
  const profile: Profile = {
    ...PROFILE,
    request: {
      ...PROFILE.request,
      turn: {
        ...PROFILE.request.turn,
        body: {
          ...PROFILE.request.turn.body,
          client_metadata: {
            ...live,
            "x-codex-turn-metadata": JSON.stringify({
              context_window_id: "00000000-0000-7000-8000-00000000ffff",
            }),
          },
        },
      },
    },
  };
  const windowOf = async (document: SessionDocument) => {
    const request = await requestFor(
      document,
      profile,
      { type: "user", text: "x" },
      PLACEMENT,
      RECORDED,
    );
    const turnMetadata = parsedMetadata(request);

    return String(turnMetadata.context_window_id);
  };

  const minted = await windowOf(stored);
  expect(version(minted)).toBe(7);
  expect(minted).not.toBe("00000000-0000-4000-8000-0000000000a4");
  expect(await windowOf(planted(stored, at, "00000000-0000-7000-8000-0000000000a4"))).toBe(
    "00000000-0000-7000-8000-0000000000a4",
  );
  // Codex reads the version nibble alone (`get_version_num`), never the variant bits, and refuses nothing: a
  // version-7 id with a zero variant is kept, a version-1 or version-9 id is minted over; a check through uuid's
  // RFC validation threw on all three.
  expect(await windowOf(planted(stored, at, "00000000-0000-7000-0000-000000000001"))).toBe(
    "00000000-0000-7000-0000-000000000001",
  );
  for (const stored_ of [
    "11111111-1111-1111-1111-111111111111",
    "00000000-0000-9000-8000-000000000001",
  ]) {
    const fresh = await windowOf(planted(stored, at, stored_));
    expect(fresh).not.toBe(stored_);
    expect(version(fresh)).toBe(7);
  }
});

// Codex spells the turn metadata string through its ASCII serializer (`to_ascii_json_string`,
// utils/string/src/json.rs), in the body's client metadata and in the header alike: a model name outside ASCII is
// escaped as UTF-16 units in both, where JSON.stringify would carry the character raw.
test("a model name outside ASCII is \\u-escaped in the turn metadata string, in the body and in its header alike", async () => {
  const model = "mod\u00e8le";
  const request = await requestFor(fresh(), PROFILE, { type: "user", text: "x" }, PLACEMENT, {
    ...RECORDED,
    model,
  });
  const spelled = String(metadataOf(request)["x-codex-turn-metadata"]);

  expect(spelled).toContain('"model":"mod\\u00e8le"');
  expect(request.headers["x-codex-turn-metadata"]).toBe(spelled);
  expect((JSON.parse(spelled) as JsonObject).model).toBe(model);
});

// The client metadata minted for a turn, through the derive: the `x-codex-turn-metadata` string keeps Codex's own
// field order and puts a settled effort among the extras in key order, as the flattened BTreeMap serializes them.
// The profile with the turn's live metadata string set to `live`, and its header's to `header` where given.
function metadata(live: Record<string, unknown>, header?: Record<string, unknown>): Profile {
  const turn = PROFILE.request.turn;

  return {
    ...PROFILE,
    request: {
      ...PROFILE.request,
      turn: {
        ...turn,
        headers:
          header === undefined
            ? turn.headers
            : { ...turn.headers, "x-codex-turn-metadata": JSON.stringify(header) },
        body: {
          ...turn.body,
          client_metadata: { "x-codex-turn-metadata": JSON.stringify(live) },
        },
      },
    },
  };
}

// The turn metadata string of the user turn `x` derived from `document` under `home`.
async function serialized(
  document: SessionDocument,
  profile: Profile,
  home: string,
): Promise<string> {
  const body = bodyOf(
    await requestFor(
      document,
      profile,
      { type: "user", text: "x" },
      { ...PLACEMENT, home },
      RECORDED,
    ),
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

  expect(tail(await serialized(document, metadata(live), PLACEMENT.home))).toBe(
    '"analytics_enabled":"false","model":"example-model","workspace_kind":"local"}',
  );
  await withPlacement({ "home/config.toml": 'model_reasoning_effort = "high"\n' }, async (laid) => {
    expect(tail(await serialized(document, metadata(live), laid.home))).toBe(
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
    expect(tail(await serialized(document, metadata(withLow), laid.home))).toBe(
      '"analytics_enabled":"false","model":"example-model","reasoning_effort":"high","workspace_kind":"local"}',
    );
  });
});

// The thread's originator (`effective_originator`, thread_manager.rs): the session_meta's where it names one, else
// the process default, which `codex exec` sets to `codex_exec`; a fresh thread's session_meta is the exemplar's, as
// the writer lays it. The header carries it too where it is a header value (`add_originator_header`), trimmed as
// Node's parser trims it. Measured on 0.180.0: a rollout naming another originator posted it in both places.
test("client_metadata.originator and the originator header are the kept session_meta's where it names one, the exemplar's on a fresh thread, and the live metadata's where neither names one", async () => {
  const document = await read(join(FIXTURES, "text-turn.jsonl"));
  const originatorPath = [...keptRollout(document).path, "meta", "payload", "originator"];
  // The metadata's originator, and the header's, which must spell the same.
  const originatorOf = async (edited: SessionDocument, profile = PROFILE): Promise<unknown> => {
    const request = await requestFor(
      edited,
      profile,
      { type: "user", text: "x" },
      PLACEMENT,
      RECORDED,
    );
    const named = metadataOf(request).originator;
    expect(named).toBe(request.headers.originator);

    return named;
  };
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
    await originatorOf(
      planted(document, originatorPath, "example_acp_client"),
      laying("example_laid"),
    ),
  ).toBe("example_acp_client");
  expect(await originatorOf(planted(document, originatorPath, ""), laying("example_laid"))).toBe(
    "example_process",
  );
  expect(await originatorOf(fresh(), laying("example_laid"))).toBe("example_laid");
  expect(await originatorOf(fresh(), laying(""))).toBe("example_process");
  // The header's grammar and the recorder's reading, each case the raw originator and the header it yields: an
  // invalid character keeps the probe's process default (`add_originator_header` rejects it, default_client.rs
  // L127-141), a tab is admitted, DEL is not, the outer whitespace the parser strips comes off (a whitespace-only
  // originator is non-empty to Codex and a header value to both parsers, so it posts and reads as the empty
  // header), and UTF-8 bytes read as Latin-1; the metadata keeps the raw string throughout.
  for (const [raw, header] of [
    ["invalid\noriginator", "codex_exec"],
    ["tab\there", "tab\there"],
    ["del\u007fhere", "codex_exec"],
    ["example_app ", "example_app"],
    [" \texample_app", "example_app"],
    [" \t", ""],
    ["\u00e9lan", "\u00c3\u00a9lan"],
  ]) {
    const request = await requestFor(
      planted(document, originatorPath, raw),
      laying("example_laid"),
      { type: "user", text: "x" },
      PLACEMENT,
      RECORDED,
    );
    expect(metadataOf(request).originator).toBe(raw);
    expect(request.headers.originator).toBe(header);
  }
});

// Codex restores a thread's identity from its session_meta on resume and posts it in the body's client metadata,
// the turn metadata string and the head alike (`effective_sources`, `forked_from_id` and
// `get_resumed_parent_thread_id` on the resume path; `client_metadata`, `turn_metadata_payload` and
// `compatibility_headers` in responses_metadata.rs), so the probe's own values never stand in for a thread that
// names others; a parent-owned thread posts no fork (`responses_metadata_template`). Measured on 0.180.0 under
// unshare: a rollout naming `example_feature` posted it, one naming a fork posted both fork fields, one naming a
// parent posted the parent in the string, the metadata and the head and no fork.
test("a resumed thread's thread_source, fork and parent follow its session_meta into the client metadata, the turn metadata string in Codex's field order, and the head", async () => {
  const document = await read(join(FIXTURES, "text-turn.jsonl"));
  const metaPath = [...keptRollout(document).path, "meta", "payload"];
  const conditional = ["x-codex-parent-thread-id"];
  const fields = [
    "forked_from_thread_id",
    "forked_from_ordinal_exclusive",
    "parent_thread_id",
    "thread_source",
  ];
  // A hand-written live string whose own thread_source stands in for a probe's, so the rollout's is told from it.
  const live = {
    thread_id: "",
    turn_id: "",
    root_turn_id: "",
    thread_source: "user",
    analytics_enabled: "false",
    model: "{model}",
  };
  const identityOf = async (edits: Record<string, unknown>): Promise<unknown> => {
    const edited = Object.entries(edits).reduce(
      (held, [key, value]) =>
        value === undefined
          ? without(held, [...metaPath, key])
          : planted(held, [...metaPath, key], value),
      document,
    );
    const request = await requestFor(
      edited,
      metadata(live, live),
      { type: "user", text: "x" },
      PLACEMENT,
      RECORDED,
    );
    const body = metadataOf(request);
    const payload = JSON.parse(String(body["x-codex-turn-metadata"])) as Record<string, unknown>;
    // The head's projection carries the identity fields as the body's string does.
    expect(JSON.parse(String(request.headers["x-codex-turn-metadata"]))).toEqual(payload);

    return {
      body: pick(body, conditional),
      headers: pick(request.headers, conditional),
      payload: pick(payload, fields),
      keys: Object.keys(payload),
    };
  };
  const fork = {
    forked_from_id: "00000000-0000-4000-8000-0000000000F0",
    forked_from_ordinal_exclusive: 7,
  };
  const parent = "00000000-0000-4000-8000-0000000000e0";

  // The control: the fixture's own header, an exec thread of the user's.
  expect(await identityOf({})).toEqual({
    body: {},
    headers: {},
    payload: { thread_source: "user" },
    keys: ["thread_id", "turn_id", "root_turn_id", "thread_source", "analytics_enabled", "model"],
  });
  expect(await identityOf({ thread_source: "example_feature" })).toMatchObject({
    payload: { thread_source: "example_feature" },
  });
  expect(await identityOf({ thread_source: undefined })).toMatchObject({
    payload: {},
    keys: ["thread_id", "turn_id", "root_turn_id", "analytics_enabled", "model"],
  });
  // A fork's id is spelled as `ThreadId` displays it, and the pair lands in the payload's field order.
  expect(await identityOf(fork)).toEqual({
    body: {},
    headers: {},
    payload: {
      forked_from_thread_id: "00000000-0000-4000-8000-0000000000f0",
      forked_from_ordinal_exclusive: 7,
      thread_source: "user",
    },
    keys: [
      "thread_id",
      "turn_id",
      "forked_from_thread_id",
      "forked_from_ordinal_exclusive",
      "root_turn_id",
      "thread_source",
      "analytics_enabled",
      "model",
    ],
  });
  expect(await identityOf({ forked_from_id: fork.forked_from_id })).toMatchObject({
    payload: {
      forked_from_thread_id: "00000000-0000-4000-8000-0000000000f0",
      thread_source: "user",
    },
  });
  expect(await identityOf({ ...fork, parent_thread_id: parent })).toEqual({
    body: { "x-codex-parent-thread-id": parent },
    headers: { "x-codex-parent-thread-id": parent },
    payload: { parent_thread_id: parent, thread_source: "user" },
    keys: [
      "thread_id",
      "turn_id",
      "parent_thread_id",
      "root_turn_id",
      "thread_source",
      "analytics_enabled",
      "model",
    ],
  });
  // A custom source is a root agent's: nothing of the identity moves.
  expect(await identityOf({ source: { custom: "example_host" } })).toMatchObject({
    body: {},
    headers: {},
    payload: { thread_source: "user" },
  });
  // Measured on 0.180.0 under unshare: a rollout naming `{"subagent":"review"}` resumed under a fresh session
  // identity (client_metadata.session_id, the turn metadata, prompt_cache_key and the session-id header), the
  // `x-openai-subagent` header and `subagent_kind`, and without the `goals` namespace; the derivation models none
  // of it (session.rs L1096-1110, responses_metadata.rs L583-613), so a non-root source refuses by name.
  const nonRoot: JsonObject[] = [{ subagent: "review" }, { internal: "guardian" }];
  for (const source of nonRoot) {
    await expect(identityOf({ source })).rejects.toThrow(nonRootRefusal(source));
  }
});

// Codex reads the home's installation_id as a UUID in any spelling its parser takes and posts the canonical one,
// writing a fresh v4 over a malformed or empty file (`resolve_installation_id`,
// runtime-agent-instance/src/installation_id.rs); the header carries the same id where the probe's head carried
// one (`add_responses_installation_id`, a trusted destination). The file is read whole as UTF-8 before any
// parsing, so a directory at the path or bytes that are not UTF-8 stop Codex at startup.
test("the installation id is the home's file in canonical spelling, a fresh v4 over a malformed one, in the metadata, the turn metadata string and the header alike; a directory or non-UTF-8 bytes refuse", async () => {
  const document = await read(join(FIXTURES, "text-turn.jsonl"));
  const turn = PROFILE.request.turn;
  const profile: Profile = {
    ...PROFILE,
    request: {
      ...PROFILE.request,
      turn: { ...turn, headers: { ...turn.headers, "x-codex-installation-id": "" } },
    },
  };
  const installationOf = (text: string): Promise<string> =>
    withPlacement({ "home/installation_id": text }, async (laid) => {
      const request = await requestFor(
        document,
        profile,
        { type: "user", text: "x" },
        laid,
        RECORDED,
      );
      const body = metadataOf(request);
      const spelled = String(body["x-codex-installation-id"]);

      expect(JSON.parse(String(body["x-codex-turn-metadata"])).installation_id).toBe(spelled);
      expect(request.headers["x-codex-installation-id"]).toBe(spelled);

      return spelled;
    });
  const canonical = "0f2b1c4d-0000-4000-8000-0000000000ab";

  expect(await installationOf(" 0F2B1C4D-0000-4000-8000-0000000000AB\n")).toBe(canonical);
  expect(await installationOf("0F2B1C4D0000400080000000000000AB")).toBe(canonical);
  for (const malformed of ["not-a-uuid", "0f2b1c4d-0000-4000-8000-0000000000a", ""]) {
    const fresh = await installationOf(malformed);

    expect(fresh).not.toBe(malformed);
    expect(isUuid(fresh, 4)).toBe(true);
  }
  const refused = (lay: (home: string) => void): Promise<ReturnType<typeof deriveRequest>> =>
    withPlacement({}, (laid) => {
      lay(laid.home);

      return requestFor(document, profile, { type: "user", text: "x" }, laid, RECORDED);
    });

  await expect(refused((home) => mkdirSync(join(home, "installation_id")))).rejects.toThrow(
    "the home's installation_id cannot be read (EISDIR)",
  );
  await expect(
    refused((home) => writeFileSync(join(home, "installation_id"), Buffer.from([0xff]))),
  ).rejects.toThrow("is not UTF-8");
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
  await withPlacement({ "home/config.toml": 'model_reasoning_effort = "high"\n' }, async (laid) => {
    const text = await serialized(document, metadata(internal), laid.home);
    const parsed = JSON.parse(text) as Record<string, unknown>;
    const minted = String(parsed.sampling_request_id);

    expect(isUuid(minted, 4)).toBe(true);
    expect(minted).toBe(minted.toLowerCase());
    expect(minted).not.toBe(liveId);
    // The thread_source is the rollout's, never the probe's `cli`.
    expect(text.slice(text.indexOf('"sampling_request_id"'))).toBe(
      `"sampling_request_id":"${minted}","predecessor_response_ids":[],"thread_source":"user","analytics_enabled":"false","model":"example-model","reasoning_effort":"high","workspace_kind":"local"}`,
    );
    // Two derivations mint two ids.
    expect(
      JSON.parse(await serialized(document, metadata(internal), laid.home)).sampling_request_id,
    ).not.toBe(minted);
  });
  const custom = { root_turn_id: "t", analytics_enabled: "false", model: "probe-model" };

  expect(
    Object.keys(JSON.parse(await serialized(document, metadata(custom), PLACEMENT.home))),
  ).toEqual(["root_turn_id", "thread_source", "analytics_enabled", "model"]);
});

// Codex projects the turn metadata twice (`responses_metadata.rs`): the body's client_metadata string carries the
// internal pair, `sampling_request_id` and `predecessor_response_ids`, and the header's projection leaves both out;
// measured on 0.180.0 under the built-in provider, where the derived header carried both and `request --check`
// named it. The derived header is the body's string less the keys the live body carries and the live header lacks,
// the rest at the body's values and in the body's order.
test("the derived turn metadata header leaves out the keys the live body carries and the live header lacks, the rest at the body's values", async () => {
  const header = { thread_id: "", turn_id: "", root_turn_id: "", model: "{model}" };
  const live = {
    thread_id: "",
    turn_id: "",
    root_turn_id: "",
    sampling_request_id: "00000000-0000-4000-8000-0000000000aa",
    predecessor_response_ids: [],
    model: "{model}",
  };
  const request = await requestFor(
    fresh(),
    metadata(live, header),
    { type: "user", text: "x" },
    PLACEMENT,
    RECORDED,
  );
  const body = parsedMetadata(request);

  expect([isUuid(body.sampling_request_id, 4), body.predecessor_response_ids]).toEqual([true, []]);
  expect(request.headers["x-codex-turn-metadata"]).toBe(
    JSON.stringify(omit(body, ["sampling_request_id", "predecessor_response_ids"])),
  );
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
    async (laid) => {
      const body = bodyOf(
        await requestFor(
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
// `responses_metadata_template`), so each entry lands among the extras in key order, the client session header
// kept under its name. The filter is the source's: a key Codex once accepted
// (`BACKWARD_COMPATIBLE_RESERVED_METADATA_KEYS`, five at 0.179.0, the sampling pair added by 0.180.0) loads and is
// filtered out.
test("responses_api_metadata rides in the turn metadata string among the extras in key order, the once-accepted reserved keys filtered out and the client session header kept", async () => {
  const document = await read(join(FIXTURES, "text-turn.jsonl"));
  const profile = metadata({ turn_id: "t", analytics_enabled: "false", model: "probe-model" });
  const config = [
    "[responses_api_metadata]",
    'team = "example"',
    'alpha = "first"',
    'window_number = "7"',
    'predecessor_response_ids = "example"',
    'sampling_request_id = "example"',
    'ws_request_header_oai_client_session = "example-session"',
    'constructor = "own"',
    'model = "audit"',
    "",
  ].join("\n");
  await withPlacement({ "home/config.toml": config }, async (laid) => {
    const text = await serialized(document, profile, laid.home);

    // The execution metadata writes the model as run over a configured `model`; a key named like a prototype
    // member is the home's own.
    expect(text.slice(text.indexOf('"analytics_enabled"'))).toBe(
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
  await withPlacement({ "home/config.toml": config }, async (laid) => {
    const body = bodyOf(
      await requestFor(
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
// The environment block is re-sent only where a tagged value moved since the stored world, each read between its
// tags; a cwd spelling the tags of the values after it, or one a tag spells (`/cwd` inside `</cwd>`), read as moved
// under a search over the filled block. Under the world's own cwd no block goes; under another it still does. The
// fixture stands in for a filled profile, so it is marked here and filled by the derive with the cwd at hand.
test.each([
  "/home/example/project</cwd>\n  <shell>zsh</shell>\n  <current_date>2026-03-05</current_date>\n  <timezone>Mars/Phobos</timezone>",
  "/cwd",
])(
  "a workspace %j is read whole from the environment block: a world at that cwd re-sends no block, one elsewhere does",
  async (cwd) => {
    // The document claims the workspace, as `request` places a session at the cwd its trajectory records.
    const document = withRoot(await readFixtureDocument("text-turn.jsonl"), (own) => ({
      ...own,
      trajectory: { ...own.trajectory, environments: [{ cwd }] },
    }));
    // Marked as the build marks it: the escaped form inside the tags Codex escapes, the raw form elsewhere.
    const marked = JSON.parse(
      JSON.stringify(PROFILE)
        .replaceAll("/home/example/project", "{cwd}")
        .replaceAll("<cwd>{cwd}</cwd>", "<cwd>{cwd:xml}</cwd>")
        .replaceAll("<root>{cwd}</root>", "<root>{cwd:xml}</root>"),
    ) as Profile;
    const placement = { ...PLACEMENT, workspace: cwd };
    const slots = { ...RECORDED, cwd };
    const injected = (): string[][] =>
      injectedOf(
        deriveRequest(document, ownProfile(marked), { type: "user", text: "x" }, placement, slots),
      );
    const environments = worldStateOf(document).environments as {
      environments: { local: Record<string, unknown> };
    };

    expect(injected()).toEqual([["user", "<environment_context>"]]);

    environments.environments.local.cwd = cwd;
    expect(injected()).toEqual([]);
  },
);

// The turn metadata's `workspaces` object, which Codex collects with git for its cwd's repository
// (`collect_git_workspaces`, core/src/turn_metadata.rs at the tag) and the derive reads in-process under the shared
// git slot: measured in the fence on 0.180.0 across a plain tree, a clean, an untracked, a modified, an unborn, a
// detached and a remote-less repository, two remotes, a credentialed url, and a compaction.
const GIT_SLOTS: SlotValues = { ...RECORDED, git: "true" };

const USER_TURN: Turn = { type: "user", text: "x" };

// The placement's own workspace made a repository naming the spelled origin, the user home carrying the rewrite.
function withRepository<T>(run: (laid: Placement, sha: string) => Promise<T>): Promise<T> {
  return withPlacement({ "workspace/notes.txt": "the note\n" }, (laid) => {
    rewrittenRepository(laid.userHome, laid.tree, { commit: true });

    return run(laid, git(laid.tree, laid.userHome, ["rev-parse", "HEAD"]));
  });
}

test(
  [
    "the turn metadata string carries the workspaces object for a workspace that is a repository: keyed by the",
    "claimed path, the origin as the user home's insteadOf rewrites it, HEAD's commit, has_changes by the status,",
    "among the payload's own fields; the header and a compaction carry it too",
  ].join(" "),
  async () => {
    const document = await read(join(FIXTURES, "text-turn.jsonl"));
    await withRepository(async (laid, sha) => {
      const request = await requestFor(document, PROFILE, USER_TURN, laid, GIT_SLOTS);
      const text = String(metadataOf(request)["x-codex-turn-metadata"]);
      const entry = `"associated_remote_urls":{"origin":"${REWRITTEN_ORIGIN}"},"latest_git_commit_hash":"${sha}","has_changes":false`;

      // The payload's own fields in Codex's order once one is inserted, the extras after them by name.
      expect(Object.keys(parsedMetadata(request))).toEqual([
        "installation_id",
        "session_id",
        "thread_id",
        "turn_id",
        "window_id",
        "window_number",
        "context_window_id",
        "root_turn_id",
        "thread_source",
        "workspaces",
        "turn_started_at_unix_ms",
        "model",
        "reasoning_effort",
      ]);
      expect(text).toContain(
        `"workspaces":{${JSON.stringify(laid.workspace)}:{${entry}}},"turn_started_at_unix_ms":`,
      );
      expect(request.headers["x-codex-turn-metadata"]).toBe(text);
      const compact = await requestFor(document, PROFILE, { type: "compact" }, laid, GIT_SLOTS);
      expect(String(metadataOf(compact)["x-codex-turn-metadata"])).toContain(`{${entry}}`);

      writeFileSync(join(laid.tree, "extra.txt"), "new\n");
      const changed = await requestFor(document, PROFILE, USER_TURN, laid, GIT_SLOTS);
      expect(parsedMetadata(changed).workspaces).toEqual({
        [laid.workspace]: {
          associated_remote_urls: { origin: REWRITTEN_ORIGIN },
          latest_git_commit_hash: sha,
          has_changes: true,
        },
      });
    });
  },
);

// The git slot is the fence's reading under `--check`, so a repository the fenced git cannot see (no git on the
// image's PATH) derives none, as the live run sends none.
test("no workspaces object under a git slot other than true, or outside a repository; one the live string carried is removed there and replaced in a repository", async () => {
  const document = await read(join(FIXTURES, "text-turn.jsonl"));
  const carrying = metadata({
    turn_id: "t",
    workspaces: { "/elsewhere": { has_changes: true } },
    turn_started_at_unix_ms: 0,
    model: "probe-model",
  });
  const workspacesOf = async (
    laid: Placement,
    slots: SlotValues,
    profile = PROFILE,
  ): Promise<unknown> =>
    parsedMetadata(await requestFor(document, profile, USER_TURN, laid, slots)).workspaces;
  await withPlacement({ "workspace/notes.txt": "the note\n" }, async (laid) => {
    expect(await workspacesOf(laid, RECORDED)).toBeUndefined();
    expect(await workspacesOf(laid, { ...RECORDED, git: "false" })).toBeUndefined();
    expect(await workspacesOf(laid, { ...RECORDED, git: "false" }, carrying)).toBeUndefined();

    rewrittenRepository(laid.userHome, laid.tree, { commit: true });
    expect(await workspacesOf(laid, RECORDED)).toBeUndefined();
    expect(Object.keys((await workspacesOf(laid, GIT_SLOTS, carrying)) as JsonObject)).toEqual([
      laid.workspace,
    ]);
  });
});

test(
  [
    "a repository without a remote carries no associated_remote_urls, an unborn branch no latest_git_commit_hash;",
    "every remote is listed by name in byte order, a name of digits included, as Codex's sanitizer spells it; a",
    "linked worktree is keyed by its own path, a workspace below the top by the top",
  ].join(" "),
  async () => {
    const document = await read(join(FIXTURES, "text-turn.jsonl"));
    const workspacesOf = async (laid: Placement): Promise<JsonObject> =>
      parsedMetadata(await requestFor(document, PROFILE, USER_TURN, laid, GIT_SLOTS))
        .workspaces as JsonObject;
    const textOf = async (laid: Placement): Promise<string> =>
      String(
        metadataOf(await requestFor(document, PROFILE, USER_TURN, laid, GIT_SLOTS))[
          "x-codex-turn-metadata"
        ],
      );
    await withPlacement({ "workspace/notes.txt": "the note\n" }, async (laid) => {
      const run = (...args: string[]): string => git(laid.tree, laid.userHome, args);
      run("init", "-q", "-b", "main");
      run("remote", "add", "origin", "https://example.com/octocat/Example.git");
      expect(await workspacesOf(laid)).toEqual({
        [laid.workspace]: {
          associated_remote_urls: { origin: "https://example.com/octocat/Example.git" },
          has_changes: true,
        },
      });

      run("add", ".");
      run("commit", "-q", "-m", "notes");
      const sha = run("rev-parse", "HEAD");
      // SanitizedGitUrl over gix-url 0.40.1 inside the grammar: a user or password leaves an authority, ssh's git
      // stays where no password rides with it (the scheme spelled ssh, ssh+git or git+ssh; the user
      // percent-decoded), an scp-like user leaves unless it is git, a bracketed IPv6 host reads.
      const remotes: [string, string, string][] = [
        [
          "origin",
          "https://alice:secret@example.com/octocat/Example.git",
          "https://example.com/octocat/Example.git",
        ],
        ["upstream", "alice@example.com:octocat/Upstream.git", "example.com:octocat/Upstream.git"],
        ["ssh", "ssh://git@example.com/octocat/Ssh.git", "ssh://git@example.com/octocat/Ssh.git"],
        [
          "legacy",
          "git+ssh://git:pw@example.com:2222/octocat/Legacy.git",
          "git+ssh://git@example.com:2222/octocat/Legacy.git",
        ],
        [
          "escaped",
          "ssh://%67it@example.com/octocat/Escaped.git",
          "ssh://%67it@example.com/octocat/Escaped.git",
        ],
        ["Scp", "git@example.com:octocat/Scp.git", "git@example.com:octocat/Scp.git"],
        ["six", "alice@[::1]:octocat/Six.git", "[::1]:octocat/Six.git"],
        // gix-url's ssh authority runs to the first slash, so a `?` rides inside the password; the password goes,
        // ssh's git stays.
        [
          "query",
          "ssh://git:12?34@example.com/octocat/Query.git",
          "ssh://git@example.com/octocat/Query.git",
        ],
        ["10", "https://example.com/octocat/Ten.git", "https://example.com/octocat/Ten.git"],
        ["2", "https://example.com/octocat/Two.git", "https://example.com/octocat/Two.git"],
      ];
      run("remote", "set-url", "origin", remotes[0]?.[1] as string);
      for (const [name, url] of remotes.slice(1)) run("remote", "add", name, url);
      const expected = Object.fromEntries(remotes.map(([name, , kept]) => [name, kept]));
      expect((await workspacesOf(laid))[laid.workspace]).toEqual({
        associated_remote_urls: expected,
        latest_git_commit_hash: sha,
        has_changes: false,
      });
      expect(await textOf(laid)).toContain(
        `"associated_remote_urls":{"10":"https://example.com/octocat/Ten.git","2":"https://example.com/octocat/Two.git","Scp":`,
      );

      for (const [name] of remotes) run("remote", "remove", name);
      expect(await workspacesOf(laid)).toEqual({
        [laid.workspace]: { latest_git_commit_hash: sha, has_changes: false },
      });

      const linked = join(dirname(laid.tree), "linked");
      run("worktree", "add", "-q", linked);
      expect(await workspacesOf({ ...laid, tree: linked, workspace: linked })).toEqual({
        [linked]: { latest_git_commit_hash: sha, has_changes: false },
      });
      // A workspace below the top is keyed by the top, where Codex's walk up from its cwd finds `.git`.
      const below = join(laid.tree, "below");
      mkdirSync(below);
      expect(await workspacesOf({ ...laid, tree: below, workspace: below })).toEqual({
        [laid.tree]: { latest_git_commit_hash: sha, has_changes: false },
      });
    });
  },
);

// The remote states the derive composes under: one insteadOf prefix leading a url, transfer.credentialsInUrl
// unset, a branch's upstream whole (its remote a configured one) or absent; each other state refuses by name.
test("a url led by two insteadOf prefixes, transfer.credentialsInUrl set, or a half-set or dangling upstream refuses by name; a whole upstream composes, a local one too", async () => {
  const document = await read(join(FIXTURES, "text-turn.jsonl"));
  await withRepository(async (laid, sha) => {
    const run = (...args: string[]): string => git(laid.tree, laid.userHome, args);
    const configuration = join(laid.userHome, ".gitconfig");
    const rewrite = (...sections: [base: string, prefix: string][]): void => {
      writeFileSync(
        configuration,
        sections.map(([base, prefix]) => `[url "${base}"]\n\tinsteadOf = ${prefix}\n`).join(""),
      );
    };
    const refusal = async (): Promise<string> => {
      try {
        await requestFor(document, PROFILE, USER_TURN, laid, GIT_SLOTS);
      } catch (error) {
        return messageOf(error);
      }

      return "no refusal";
    };
    const entry = async (): Promise<JsonObject> =>
      (
        parsedMetadata(await requestFor(document, PROFILE, USER_TURN, laid, GIT_SLOTS))
          .workspaces as Record<string, JsonObject>
      )[laid.workspace] as JsonObject;
    const composed = {
      associated_remote_urls: { origin: REWRITTEN_ORIGIN },
      latest_git_commit_hash: sha,
      has_changes: false,
    };

    rewrite(
      ["https://example.com/", "example:"],
      ["https://octocat.example.com/", "example:octocat/"],
    );
    expect(await refusal()).toMatch(
      /^remote\.origin\.url is led by 2 insteadOf prefixes.*run with --live$/,
    );
    rewrite(["https://example.com/", "example:"]);

    run("config", "transfer.credentialsInUrl", "warn");
    expect(await refusal()).toMatch(
      /^transfer\.credentialsinurl stands outside git's canonical configuration.*run with --live$/,
    );
    run("config", "--unset", "transfer.credentialsInUrl");

    run("config", "branch.main.remote", "origin");
    expect(await refusal()).toMatch(
      /^branch\.main\.remote stands without branch\.main\.merge.*run with --live$/,
    );
    run("config", "branch.main.merge", "refs/heads/main");
    expect(await entry()).toEqual(composed);
    run("config", "branch.main.remote", "https://alice:secret@example.com/octocat/Direct.git");
    const message = await refusal();
    expect(message).toMatch(/^branch\.main\.remote names no configured remote.*run with --live$/);
    expect(message).not.toContain("secret");
    run("config", "--unset", "branch.main.remote");
    expect(await refusal()).toMatch(
      /^branch\.main\.merge stands without branch\.main\.remote.*run with --live$/,
    );
    // A local branch's upstream (`git branch --track` on a local branch) names this repository as `.`.
    run("config", "branch.main.remote", ".");
    expect(await entry()).toEqual(composed);
    run("config", "--unset", "branch.main.remote");
    run("config", "--unset", "branch.main.merge");
    expect(await entry()).toEqual(composed);
  });
});

test(
  [
    "the derive refuses by name, pointing at --live, where the reader cannot answer as Codex's git would:",
    "reftable refs, a string Codex would fit its remote urls into; a string over the bound with no workspaces",
    "object or none that fit goes whole",
  ].join(" "),
  async () => {
    const document = await read(join(FIXTURES, "text-turn.jsonl"));
    const refusal = async (laid: Placement, profile = PROFILE): Promise<string> => {
      try {
        await requestFor(document, profile, USER_TURN, laid, GIT_SLOTS);
      } catch (error) {
        return messageOf(error);
      }

      return "no refusal";
    };
    const textOf = async (laid: Placement, profile: Profile, slots: SlotValues): Promise<string> =>
      String(
        metadataOf(await requestFor(document, profile, USER_TURN, laid, slots))[
          "x-codex-turn-metadata"
        ],
      );
    // The header carries the same payload (measured: the two strings byte-equal), so it is bounded alike.
    const wideLive = {
      turn_id: "t",
      turn_started_at_unix_ms: 0,
      model: "probe-model",
      workspace_kind: "x".repeat(8096),
    };
    const wide = metadata(wideLive, wideLive);
    // A header projecting fewer keys is bounded on its own, and fits urls where the body does not.
    const wideBody = metadata(wideLive, {
      turn_id: "t",
      turn_started_at_unix_ms: 0,
      model: "probe-model",
    });
    await withRepository(async (laid) => {
      const run = (...args: string[]): string => git(laid.tree, laid.userHome, args);
      run("remote", "remove", "origin");
      run("remote", "add", "origin", `https://example.com/${"a".repeat(9000)}`);
      expect(await refusal(laid)).toMatch(
        /past the 8096 bytes.*\(GAPS workspaces\); run with --live$/,
      );
      expect(await refusal(laid, wideBody)).toMatch(
        /past the 8096 bytes.*\(GAPS workspaces\); run with --live$/,
      );
      expect((await textOf(laid, wide, GIT_SLOTS)).length).toBeGreaterThan(8096);
    });
    await withPlacement({ "workspace/notes.txt": "the note\n" }, async (laid) => {
      expect((await textOf(laid, wide, RECORDED)).length).toBeGreaterThan(8096);
      git(laid.tree, laid.userHome, ["init", "-q", "-b", "main", "--ref-format=reftable"]);
      expect(await refusal(laid)).toMatch(/reftable.*\(GAPS workspaces\); run with --live$/);
    });
  },
);

// A remote url outside the grammar the derive spells as Codex's sanitizer does (the URL and scp-like forms) refuses
// by name, the remote and the reason alone, never the url's bytes.
test.each([
  ["/srv/octocat/Local.git", "is a local path"],
  ["file:///srv/octocat/File.git", "spells a scheme outside http, https and ssh"],
])("a remote url %s refuses by name: it %s", async (url, what) => {
  const document = await read(join(FIXTURES, "text-turn.jsonl"));
  await withRepository(async (laid) => {
    git(laid.tree, laid.userHome, ["remote", "set-url", "origin", url]);
    let message = "no refusal";
    try {
      await requestFor(document, PROFILE, USER_TURN, laid, GIT_SLOTS);
    } catch (error) {
      message = messageOf(error);
    }

    expect(message).toMatch(
      new RegExp(
        `^remote\\.origin\\.url .*${RegExp.escape(what)}.*\\(GAPS workspaces\\); run with --live$`,
      ),
    );
    expect(message).not.toContain("octocat");
  });
});

// A claimed workspace apart from the tree (a fence showing the tree there) is the key Codex files the object under,
// and the place its git judges a conditional include against: an include on the claimed `.git` turning untracked
// files off reads as the fenced git would, where the tree's own path would not match it (the shared reader's
// rule, which the claude-code reminder inherits).
test("a workspace claimed apart from the tree keys the object by the claim and judges an includeIf gitdir condition there; an excludes file under the claim, a linked worktree and a tree below its top so claimed refuse by name", async () => {
  const document = await read(join(FIXTURES, "text-turn.jsonl"));
  await withRepository(async (laid, sha) => {
    const claimed = { ...laid, workspace: "/claimed/project" };
    writeFileSync(join(laid.tree, "extra.txt"), "new\n");
    const workspacesOf = async (placement: Placement): Promise<unknown> =>
      parsedMetadata(await requestFor(document, PROFILE, USER_TURN, placement, GIT_SLOTS))
        .workspaces;
    expect(await workspacesOf(claimed)).toEqual({
      "/claimed/project": {
        associated_remote_urls: { origin: REWRITTEN_ORIGIN },
        latest_git_commit_hash: sha,
        has_changes: true,
      },
    });

    appendFileSync(
      join(laid.userHome, ".gitconfig"),
      '[includeIf "gitdir:/claimed/project/.git"]\n\tpath = quiet\n',
    );
    writeFileSync(join(laid.userHome, "quiet"), "[status]\n\tshowUntrackedFiles = no\n");
    expect(await workspacesOf(claimed)).toMatchObject({
      "/claimed/project": { has_changes: false },
    });
    expect(await workspacesOf(laid)).toMatchObject({ [laid.workspace]: { has_changes: true } });
    // An excludes file under the claim is one the fenced git reads in the laid tree, this reader on the host.
    git(laid.tree, laid.userHome, ["config", "core.excludesFile", "/claimed/project/.ignore"]);
    await expect(workspacesOf(claimed)).rejects.toThrow(/under the claimed workspace/);
    git(laid.tree, laid.userHome, ["config", "--unset", "core.excludesFile"]);

    const linked = join(dirname(laid.tree), "linked");
    git(laid.tree, laid.userHome, ["worktree", "add", "-q", linked]);
    await expect(
      workspacesOf({ ...laid, tree: linked, workspace: "/claimed/linked" }),
    ).rejects.toThrow(/keeps its git directory outside the tree/);
    const below = join(laid.tree, "below");
    mkdirSync(below);
    await expect(
      workspacesOf({ ...laid, tree: below, workspace: "/claimed/below" }),
    ).rejects.toThrow(/sits below its repository's top/);
  });
});

// The fenced git reads the user home's insteadOf only where the placement lays the user's git files (measured: a
// rewrite in a user home the placement left out never reached the fenced origin): the sandbox home the live run
// lays from this plug-in's placement paths gives git the rewritten origin.
test("the sandbox home laid from placementPaths carries the origin's rewrite", async () => {
  await withRepository(async (laid) => {
    await using home = await makeHome(
      layoutOf(laid, harness.launch.homeUnder),
      harness.launch.homeUnder,
      {
        kind: "bound",
        tree: laid.tree,
        claim: laid.workspace,
        files: await placementLayout(harness, laid),
      },
    );

    expect(originUnder(home.paths.userHome, home.paths.tree)).toBe(REWRITTEN_ORIGIN);
  });
});

// A git slot declared for this plug-in refused every fresh build ("codex printed none of git false where it prints
// the slot"), and a bare site would mark the word `false` in a tool description and the metadata string: the slot
// stays undeclared, its reading reaching the derive all the same, and a draft marks nothing for it.
test("a codex draft marks no git site: false in a tool description and the metadata string stays text under a git reading and under none", () => {
  const render = rendererOf(harness);
  const live: LiveRequest = {
    query: "",
    headers: {},
    body: {
      client_metadata: { "x-codex-turn-metadata": '{"auto_review_enabled":false}' },
      tools: [{ type: "function", name: "probe", description: "Returns false." }],
    },
  };
  for (const values of [{ git: "false" }, { git: "true" }, {}] satisfies SlotValues[]) {
    expect(markLive(live, unpinned(values), render, ["turn"])).toEqual(live);
  }
});
