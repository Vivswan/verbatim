// What would drift silently without this: which keys of a resumed home's config.toml count as a difference from
// the launcher's own keys of the configuration it lays (`laidConfig` in launch.ts, read back through the loader's
// parser): each away from its laid value, the recorder's endpoint by its shape, a forwarded key at any value and
// the inert rest no difference, each named, the provider by whether the thread records one; and `latest_dynamic_tools`
// (`history/src/lib.rs`): the thread's newest owned compaction checkpoint decides over the session_meta's list, a
// fresh compaction's own checkpoint from the writer's exemplar among them, another thread's not, ownership read as
// a parsed UUID under the written identity or the kept original, each named by its source.
import { expect, setDefaultTimeout, test } from "bun:test";
import { setInUnsafe } from "@thi.ng/paths";
import { stringify as stringifyToml } from "smol-toml";
import { type Step, VERBATIM_EXTENSION_NAMESPACE } from "../../../../src/atif/document/records.ts";
import { parsedConfig } from "../../../../src/harnesses/codex/config/file.ts";
import { laidConfig } from "../../../../src/harnesses/codex/launch/launch.ts";
import {
  homeDifference,
  laidTable,
  type RestoredRuntime,
  refuseHomeDifference,
  refuseRestoredRuntime,
  refuseRestoredTools,
  restoredDynamicTools,
  restoredRuntime,
} from "../../../../src/harnesses/codex/resumed/home.ts";
import type { PlacedLine } from "../../../../src/harnesses/codex/store/ordinals.ts";
import type { PlannedLine } from "../../../../src/harnesses/codex/store/plan.ts";
import { viewOf } from "../../../../src/harnesses/contract/placement/view.ts";
import type { JsonObject, JsonValue } from "../../../../src/shared/json.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { PROFILE_LITE } from "../request/helpers.ts";

setDefaultTimeout(STORE_CAP);

const PATH = "/home/example/.codex/config.toml";
const PLACEMENT = {
  home: "/home/example/.codex",
  userHome: "/home/example",
  workspace: "/home/example/project",
  tree: "/home/example/project",
};
const LAID = laidTable("gpt-example", "verbatim");

function difference(table: Record<string, unknown> | undefined, laid = LAID, recorded = true) {
  return homeDifference(
    { path: PATH, table, placement: PLACEMENT, fileOf: () => PATH, view: viewOf(PLACEMENT) },
    laid,
    recorded,
  );
}

// A home's config.toml as the launcher would write it for `provider` with the recorder at `endpoint`, read through
// the loader's parser as the home's own is.
function written(provider: string, endpoint: string): Record<string, unknown> {
  const config = laidConfig("gpt-example", provider, endpoint);

  return parsedConfig(
    PATH,
    stringifyToml(config as Parameters<typeof stringifyToml>[0], { numbersAsFloat: true }),
  );
}

// The table under comparison is the one the launcher writes, read back through the parser the home's own goes
// through, so launch.ts, settings.ts and this comparison cannot drift apart.
test("the laid configuration as its TOML spells it, a forwarded key at any value and an inert key are no difference; each of the launcher's own keys away from its laid value is, named", () => {
  const spelled = written("verbatim", "http://127.0.0.1:43121/v1");
  expect(difference(undefined).unmeasured).toEqual([]);
  expect(difference(LAID).unmeasured).toEqual([]);
  expect(difference(spelled).unmeasured).toEqual([]);
  // The recorder's endpoint is minted per run, so it compares by shape, a loopback URL ending in /v1, under either
  // provider; another host, another path, or a hostname differs, and so does the rest of the block.
  expect(
    difference(written("openai", "http://127.0.0.1:2/v1"), laidTable("gpt-example", "openai"))
      .unmeasured,
  ).toEqual([]);
  for (const endpoint of [
    "https://api.example.com",
    "http://127.0.0.1:2/proxy",
    "http://localhost:2",
  ]) {
    expect(difference(written("verbatim", endpoint)).unmeasured).toEqual(["model_providers"]);
    expect(
      difference(written("openai", endpoint), laidTable("gpt-example", "openai")).unmeasured,
    ).toEqual(["openai_base_url"]);
  }
  // The mark an endpoint of the shape compares as is no string, so a home spelling any text in its place differs.
  expect(
    difference(
      parsedConfig(PATH, 'openai_base_url = "<recorder>"\n'),
      laidTable("gpt-example", "openai"),
    ).unmeasured,
  ).toEqual(["openai_base_url"]);
  expect(
    difference(parsedConfig(PATH, '[model_providers.verbatim]\nbase_url = "<recorder>"\n'))
      .unmeasured,
  ).toEqual(["model_providers"]);
  // A TOML date is a scalar (the reader's `TomlDate` extends `Date`): as a laid key's value, or inside its table,
  // it differs from the laid table.
  expect(difference(parsedConfig(PATH, "analytics = 2026-01-01\n")).unmeasured).toEqual([
    "analytics",
  ]);
  expect(
    difference(parsedConfig(PATH, "[model_providers.verbatim]\nname = 2026-01-01T00:00:00Z\n"))
      .unmeasured,
  ).toEqual(["model_providers"]);
  // A forwarded key at any value (settings.ts reads or refuses it), a key that reaches no request, and `model`,
  // which the thread's persisted turn context overrides, are no difference; each other laid key away from its laid
  // value is.
  expect(
    difference({
      ...LAID,
      model_auto_compact_token_limit: 99,
      model_context_window: 258400,
      model_reasoning_effort: "high",
      model_reasoning_summary: "auto",
      model_verbosity: "low",
      service_tier: "flex",
      features: { reasoning_effort_override: true, defer_current_time_tool: true },
      mcp_servers: { notes: { command: "echo" } },
      agents: { max_threads: 2 },
      code_mode: { default_exec_yield_time_ms: 1 },
      hide_agent_reasoning: true,
      approval_policy: "never",
      tui: { theme: "dark" },
      model: "other-model",
    }).unmeasured,
  ).toEqual([]);
  expect(
    difference({
      ...LAID,
      model_provider: "other",
      web_search: "live",
      model_providers: {
        verbatim: {
          ...(LAID.model_providers as Record<string, object>).verbatim,
          wire_api: "chat",
        },
      },
      analytics: { enabled: true },
    }).unmeasured,
  ).toEqual(["web_search", "model_providers", "analytics"]);
  expect(() => refuseHomeDifference(difference({ analytics: { enabled: true } }))).toThrow(
    `${PATH} sets analytics away from the launcher's fenced configuration`,
  );
  expect(() => refuseHomeDifference(difference({}))).not.toThrow();
  // Measured in the fence on 0.179.0: a home naming another provider, with that provider's own table beside the
  // thread's, derived exact on a thread whose rollout records a provider (Codex resumes under the record, and the
  // other table reaches no request); on a thread recording none the same home drew no request within the lane's
  // time (stopped at the timeout) where the control drew one in two minutes, so the key is overridden with a
  // record and refused without one.
  const other = {
    ...LAID,
    model_provider: "other",
    model_providers: {
      ...(LAID.model_providers as Record<string, object>),
      other: { name: "Other", base_url: "http://127.0.0.1:9/v1", wire_api: "responses" },
    },
  };
  expect(difference(other)).toMatchObject({ unmeasured: [], provider: undefined });
  // The measured home: another provider's table alone, the thread's entry unset, so nothing is compared there.
  const alone = {
    model_provider: "other",
    model_providers: {
      other: { name: "Other", base_url: "http://127.0.0.1:9/v1", wire_api: "responses" },
    },
  };
  expect(difference(alone)).toMatchObject({ unmeasured: [], provider: undefined });
  expect(difference(alone, LAID, false).provider).toBe("other");
  // A value off the loader's shape is named among the differing keys, never followed or narrowed away: a number
  // under `model_provider`, a date under `model_providers` (`config_toml.rs` reads a string and a table there).
  expect(difference(parsedConfig(PATH, "model_provider = 42\n"), LAID, false)).toEqual({
    path: PATH,
    unmeasured: ["model_provider"],
    provider: undefined,
  });
  expect(difference(parsedConfig(PATH, "model_providers = 2026-01-01\n")).unmeasured).toEqual([
    "model_providers",
  ]);
  expect(difference(other, LAID, false)).toMatchObject({ unmeasured: [], provider: "other" });
  expect(difference(LAID, LAID, false).provider).toBeUndefined();
  expect(() => refuseHomeDifference(difference(other, LAID, false))).toThrow(
    `${PATH} sets model_provider = "other" and the thread records no provider; Codex then resumes under it and calls the endpoint its table names`,
  );
});

test("the newest owned checkpoint decides the restored dynamic tools over the session_meta's list, a fresh compaction clears them, another thread's leaves them, ownership read as a UUID under either identity", () => {
  const thread = "0000abcd-0000-4000-8000-00000000cafe";
  const renamed = "00000000-0000-4000-8000-000000000020";
  const spec = {
    type: "function",
    name: "x",
    description: "d",
    inputSchema: {},
    deferLoading: true,
  };
  const kept = (tools: JsonValue[] | undefined): JsonObject => ({
    id: thread,
    ...(tools === undefined ? {} : { dynamic_tools: tools }),
  });
  const checkpoint = (owner: string, tools: JsonValue[]) => ({
    source: "system" as const,
    compaction: { summary: "s" },
    extensions: {
      [VERBATIM_EXTENSION_NAMESPACE]: {
        compacted: { payload: { resume_metadata: { dynamic_tools: { thread_id: owner, tools } } } },
      },
    },
  });
  const fresh = { source: "system" as const, compaction: { summary: "s" } };
  const other = "00000000-0000-4000-8000-0000000000ff";
  // The checkpoints are the compaction steps the derive hands over, those among the lines Codex loads (request/
  // derive.ts replayed): every one under a legacy header, the newest and after under a paginated one; the lists
  // below spell each reading. A kept header owns under its own id; a fresh thread's header is the exemplar's and
  // owns under the written id alone.
  const restored = (steps: readonly Step[], header: JsonObject | undefined) =>
    restoredDynamicTools(
      steps,
      header ?? {},
      header === undefined ? undefined : thread,
      PROFILE_LITE,
      thread,
    );

  expect(restored([], undefined)).toBeUndefined();
  expect(
    restoredDynamicTools([], { dynamic_tools: [spec] }, undefined, PROFILE_LITE, thread),
  ).toEqual({
    source: "session_meta.dynamic_tools",
    tools: [spec],
  });
  expect(restored([], kept(undefined))).toBeUndefined();
  expect(restored([], kept([spec]))).toEqual({
    source: "session_meta.dynamic_tools",
    tools: [spec],
  });
  expect(restored([checkpoint(thread, [])], kept([spec]))).toBeUndefined();
  expect(restored([checkpoint(thread, [spec])], kept([]))).toEqual({
    source: "the kept compaction checkpoint's resume_metadata.dynamic_tools",
    tools: [spec],
  });
  expect(restored([checkpoint(other, [spec])], kept([]))).toBeUndefined();
  expect(
    restored([checkpoint(thread, [spec]), checkpoint(thread, [])], kept([spec])),
  ).toBeUndefined();
  // The owner is read as a UUID: the thread's id in upper case, the written identity or the kept original; a
  // header whose id is none owns nothing.
  //
  // A kept or fresh snapshot Codex's decoder rejects (an owner no thread id parses, tools no list) is a line its
  // loaders skip, building the context without it, so it refuses by name where the derive reads it: every
  // checkpoint under a legacy history, the newest alone under a paginated one, where an earlier rejected
  // checkpoint behind a fresh compaction is out of sight.
  expect(restored([checkpoint(thread.toUpperCase(), [spec])], kept([]))?.tools).toEqual([spec]);
  expect(
    restoredDynamicTools(
      [checkpoint(thread, [spec])],
      { id: "not-a-uuid" },
      "not-a-uuid",
      PROFILE_LITE,
      "not-a-uuid-either",
    ),
  ).toBeUndefined();
  const dropped = "no thread id Codex parses";
  const rejected = [checkpoint("", []), fresh];
  expect(() => restored([checkpoint("not-a-uuid", [spec])], kept([]))).toThrow(dropped);
  // A rejected checkpoint refuses wherever it stands among the handed ones: alone, or behind a fresh compaction.
  expect(() => restored([checkpoint("", [])], kept([spec]))).toThrow(dropped);
  expect(() => restored(rejected, kept([spec]))).toThrow(dropped);
  const unlisted = {
    source: "system" as const,
    compaction: { summary: "s" },
    extensions: {
      [VERBATIM_EXTENSION_NAMESPACE]: {
        compacted: {
          payload: { resume_metadata: { dynamic_tools: { thread_id: other, tools: null } } },
        },
      },
    },
  };
  expect(() => restored([unlisted], kept([spec]))).toThrow("no list Codex decodes");
  // A fresh compaction's snapshot is the exemplar's as the writer stamps it, decoded the same way: an exemplar
  // whose tools is no list writes a line Codex rejects.
  const unlistedExemplar = setInUnsafe(
    PROFILE_LITE,
    ["exemplars", "compacted", "payload", "resume_metadata", "dynamic_tools", "tools"],
    null,
  );
  expect(() =>
    restoredDynamicTools([fresh], kept([spec]), thread, unlistedExemplar, thread),
  ).toThrow("no list Codex decodes");
  expect(
    restoredDynamicTools([checkpoint(thread, [spec])], kept([]), thread, PROFILE_LITE, renamed)
      ?.tools,
  ).toEqual([spec]);
  expect(
    restoredDynamicTools([checkpoint(renamed, [spec])], kept([]), thread, PROFILE_LITE, renamed)
      ?.tools,
  ).toEqual([spec]);
  // A fresh compaction takes the profile's compacted exemplar, whose snapshot lists no tools, under the written
  // thread's id: an owned clear after the session_meta's list, after an owned checkpoint's, and with no kept rollout.
  expect(restored([fresh], kept([spec]))).toBeUndefined();
  expect(restored([checkpoint(thread, [spec]), fresh], kept([]))).toBeUndefined();
  expect(restored([fresh], undefined)).toBeUndefined();
  expect(restored([fresh, checkpoint(thread, [spec])], kept([]))?.source).toBe(
    "the kept compaction checkpoint's resume_metadata.dynamic_tools",
  );
  // The fresh compaction's snapshot is the exemplar's payload, which the writer refuses where it is no object.
  const withoutPayload = setInUnsafe(PROFILE_LITE, ["exemplars", "compacted"], {});
  expect(() => restoredDynamicTools([fresh], {}, undefined, withoutPayload, thread)).toThrow(
    'exemplar "compacted" has no payload object',
  );
  expect(() =>
    refuseRestoredTools({ source: "session_meta.dynamic_tools", tools: [spec] }),
  ).toThrow("restores 1 dynamic tool(s) from session_meta.dynamic_tools");
  expect(() => refuseRestoredTools(undefined)).not.toThrow();
  // A complete compaction without a snapshot (resume_metadata null) restores nothing of its own: handed alone, as
  // a paginated resume hands the newest checkpoint, the header's list is restored; handed behind an earlier owned
  // clear, as a legacy resume hands every checkpoint, the clear stands (the bound itself is pinned through the
  // derive in request/derive.test.ts).
  const unsnapshotted = {
    source: "system" as const,
    compaction: { summary: "s" },
    extensions: {
      [VERBATIM_EXTENSION_NAMESPACE]: { compacted: { payload: { resume_metadata: null } } },
    },
  };
  expect(restored([unsnapshotted], kept([spec]))).toEqual({
    source: "session_meta.dynamic_tools",
    tools: [spec],
  });
  expect(restored([checkpoint(thread, []), unsnapshotted], kept([spec]))).toBeUndefined();
});

// `multi_agent_version_from_items` (history/src/lib.rs): the header's runtime first, else the newest loaded turn
// context's or compaction checkpoint's, a fresh line the writer's exemplar's, else v1 for the resumed thread every
// written file is (`resolve_multi_agent_version`, session/mod.rs); a value outside Codex's closed set names none.
// A profile whose turn context exemplar names no runtime compares nothing.
test("the restored runtime is the header's, else the newest turn context's or checkpoint's among the loaded lines, a fresh line the exemplar's, else v1; a value outside the closed set names none, and a profile naming no runtime compares nothing", () => {
  const placed = (order: number): PlacedLine => ({ key: { major: order, minor: 0 }, order });
  const context = (order: number, version?: "v1" | "v2"): PlannedLine => ({
    ...placed(order),
    kind: "context",
    index: order,
    line: {
      timestamp: "2026-03-04T16:00:00.000Z",
      ordinal: order,
      type: "turn_context",
      payload: {
        turn_id: "t",
        root_turn_id: "t",
        cwd: "/home/example/project",
        model: "m",
        approval_policy: "never",
        sandbox_policy: {},
        permission_profile: {},
        summary: "none",
        ...(version === undefined ? {} : { multi_agent_version: version }),
      },
    },
  });
  const freshContext = (order: number): PlannedLine => ({
    ...placed(order),
    kind: "turn_context",
    step: 0,
  });
  const checkpointLine = (order: number, step: number): PlannedLine => ({
    ...placed(order),
    kind: "compacted",
    step,
  });
  const usage = (order: number): PlannedLine => ({ ...placed(order), kind: "usage", step: 0 });
  const checkpointOf = (resume: JsonValue): Step => ({
    source: "system",
    compaction: { summary: "s" },
    extensions: {
      [VERBATIM_EXTENSION_NAMESPACE]: { compacted: { payload: { resume_metadata: resume } } },
    },
  });
  const steps: Step[] = [
    checkpointOf({ multi_agent_version: "v2" }),
    { source: "system", compaction: { summary: "s" } },
    checkpointOf(null),
  ];
  const restored = (lines: PlannedLine[], header: JsonObject = {}) =>
    restoredRuntime(header, lines, steps, PROFILE_LITE);
  const byContext: RestoredRuntime = {
    source: "the kept turn context's multi_agent_version",
    version: "v2",
  };

  expect(restored([context(0, "v1")], { multi_agent_version: "v2" })).toEqual({
    source: "session_meta.multi_agent_version",
    version: "v2",
  });
  expect(restored([context(0, "v2")], { multi_agent_version: "v9" })).toEqual(byContext);
  expect(restored([context(0, "v1"), context(1, "v2")])).toEqual(byContext);
  // A line naming none is passed over, a null resume metadata among them.
  expect(restored([context(0, "v2"), context(1), usage(2)])).toEqual(byContext);
  expect(restored([context(0, "v2"), checkpointLine(1, 2)])).toEqual(byContext);
  expect(restored([checkpointLine(0, 0), context(1, "v1")])?.version).toBe("v1");
  expect(restored([context(0, "v1"), checkpointLine(1, 0), usage(2)])).toEqual({
    source: "the kept compaction checkpoint's resume_metadata.multi_agent_version",
    version: "v2",
  });
  // A fresh line carries what the writer lays from the exemplar, the probe's own runtime.
  expect(restored([context(0, "v2"), checkpointLine(1, 1)])).toEqual({
    source: "the fresh compaction's exemplar",
    version: "v1",
  });
  expect(restored([context(0, "v2"), freshContext(1)])).toEqual({
    source: "the fresh turn context's, the writer's exemplar",
    version: "v1",
  });
  const byDefault: RestoredRuntime = {
    source: "a thread naming no runtime, which Codex resumes under v1",
    version: "v1",
  };
  expect(restored([context(0)])).toEqual(byDefault);
  expect(restored([])).toEqual(byDefault);
  // A missing exemplar payload is tolerated (request/derive.test.ts derives a kept thread under one), so a profile
  // naming no runtime compares nothing.
  const unnamed = setInUnsafe(PROFILE_LITE, ["exemplars", "turn_context"], {});
  const other: RestoredRuntime = { source: "s", version: "v2" };
  expect(() => refuseRestoredRuntime(other, unnamed)).not.toThrow();
  expect(() => refuseRestoredRuntime(other, PROFILE_LITE)).toThrow(
    "the thread resumes under the v2 multi-agent runtime (s) where the profile's probe threads ran under v1",
  );
});
