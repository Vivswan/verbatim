// Every key of config.toml as Codex's loader reads it, the home's file alone or the home's under its trusted layers:
// the loader's shape of each forwarded key, the tables and switches measured in the fence, the keys refused by name
// with their measured effect, what the home alone decides before any layer (the root markers and the projects
// table), and the settings the request reads off the result.
import { dirname, isAbsolute, join, normalize, resolve, sep } from "node:path";
import { Result, Schema, SchemaIssue } from "effect";
import { isPlainObject, mapValues, pick, sortBy, trimEnd, trimStart } from "es-toolkit";
import { stringify as losslessStringify } from "lossless-json";
import { isDirectorySync } from "../../../shared/fs.ts";
import { type ExternalRun, ExternalRunError } from "../../contract/harness/harness.ts";
import type { HomePath, HomeRoot } from "../../contract/records/records.ts";
import { fencedView, resolvePath } from "../../contract/view/resolve.ts";
import { valueAt } from "../../contract/walk/paths.ts";
import { strictText } from "../harness/files.ts";
import { CODEX_VERSION } from "../harness/records.ts";
import { PERSONALITY, SUMMARY_LEVELS, trimWhiteSpace } from "../store/util.ts";
import type { ConfigFile, HomeConfig } from "./file.ts";

// The key at the top level of config.toml, as the launcher writes it; a profile's layer is not read, and a trusted
// project's layer for the keys `layeredSettings` applies and the tables naming a run outside the process.
const AUTO_COMPACT_KEY = "model_auto_compact_token_limit";

export const CONTEXT_WINDOW_KEY = "model_context_window";

/** What the home's config.toml alone decides, before any layer (`merged_so_far` in `load_config_layers_state`, the user layer before any project one): whether it exists, the root markers the walk stops at, and the `projects` table that trusts a layer. */
export interface HomeDiscovery {
  /** Whether the home holds a config.toml at all; one without ran under the launcher's config alone. */
  readonly present: boolean;

  /** `project_root_markers` as the loader reads them: the names a directory holds to be the project root (`.git` where the key is absent), none disabling the walk above the workspace (`agents_md.rs`, `host_roots.rs`). */
  readonly rootMarkers: readonly string[];

  /** The `projects` table, validated, absent where the key is. */
  readonly projects: ProjectsTable | undefined;
}

// The scope config.toml may give the limit: `total` is the one modelled; `body_after_prefix` charges the body past
// the window's prefill, a baseline Codex keeps in its own state (`auto_compact_window_snapshot`), so it refuses.
const SCOPE_KEY = "model_auto_compact_token_limit_scope";

const PROFILE_KEY = "profile";

const PROJECT_DOC_KEY = "project_doc_max_bytes";

const PROJECTS_KEY = "projects";

/** A project's trust as the `projects` table marks it (`TrustLevel`); an untrusted one loads no project document. */
export type TrustLevel = "trusted" | "untrusted";

const TRUST_LEVELS: readonly TrustLevel[] = ["trusted", "untrusted"];

/** The `projects` table as Codex's loader reads it: each entry's `trust_level` under the entry's key, absent where the entry sets none. */
export type ProjectsTable = ReadonlyMap<string, TrustLevel | undefined>;

// Codex's default `project_doc_max_bytes` (`config.rs`).
const PROJECT_DOC_BUDGET = 32_768;

// The top-level keys of 0.180.0's config.toml (`ConfigToml`, `config/src/config_toml.rs`) the derivation reads
// nothing from, each measured in the fence to move nothing in the request: a laid home carrying the key against the
// control home, on gpt-6.3-astra under the launcher's provider (GAPS `request-settings` names the value measured). The
// keys that reach no request (UI, storage, auth, the sandbox the launcher's flags override) stay behind unlisted.
const INERT_KEYS = [
  "include_apps_instructions",
  "tool_suggest",
  "code_mode",
  "goals",
  "marketplaces",
  "browser_use",
  "experimental_use_unified_exec_tool",
  "daybreak",
  "model_post_turn_compact_threshold_percent",
  "tool_output_token_limit",
  "responses",
  "orchestrator",
  "cloud",
  "oss_provider",
];

// The switch of a measured table's entry.
const ENABLED_KEY = "enabled";

/** The GAPS row a refusal of a run outside the process names, the hooks file's (trust.ts) included. */
export const SETTINGS_ROW = "request-settings";

// The tables naming what Codex starts outside the process, each with what a refusal says of it: their presence
// refuses as `ExternalRunError`, a disabled entry included, in the home's config.toml and in a trusted project's
// layer alike (the project denylist leaves them to the layer). Each moved nothing in the fence at the one value
// measured but an enabled MCP server, which moved the tools (GAPS `request-settings`); their loader shapes (an MCP
// server's transport rule, `mcp_types.rs`; a plugin's and a hook handler's fields) are not encoded here, so no value
// the loader may refuse is forwarded as a derived request.
const EXTERNAL_RUN_TABLES: Readonly<Record<string, Pick<ExternalRun, "kind" | "effect">>> = {
  mcp_servers: {
    kind: "server",
    effect:
      "a table of MCP servers, each enabled one adding its namespace to the deferred tool namespaces after a handshake (measured: a <tools> block adding mcp__<name>), its transport shape (mcp_types.rs) not encoded here",
  },
  hooks: {
    kind: "hook",
    effect:
      "a table of hooks, which Codex runs once reviewed and trusted, the table refusing by presence, whatever its shape (HooksToml, the hooks file's events beside a state map)",
  },
  plugins: {
    kind: "plug-in",
    effect:
      "a table of plug-ins, each able to bundle hooks and MCP servers, its loader shape (PluginsConfigToml, a table of typed plugin entries) not encoded here",
  },
};

// The keys whose loader shape is a nested typed table this module does not encode (an app's and a computer-use
// entry's fields), so their presence refuses by name: forwarding a value the loader may refuse would derive a
// request Codex never sends. Each moved nothing in the fence at the one value measured (GAPS `request-settings`).
const UNENCODED_TABLES: Readonly<Record<string, string>> = {
  apps: "its loader shape (AppsConfigToml, a table of typed app entries) is not encoded here, so use --live",
  computer_use:
    "its loader shape (ComputerUseConfigToml, typed per platform) is not encoded here, so use --live",
};

const MODEL_INSTRUCTIONS_EFFECT =
  "Codex then takes the model's base instructions from it (on a resumed thread a <model_instructions> developer item " +
  "announcing the change and the history re-sent in its own item shape, on a written thread the base item itself, each " +
  "measured; a file it cannot read stops it before any turn), none of which the derivation models, so use --live";

// The two keys that replace the model's base instructions, in the home and in a trusted project layer alike
// (measured in a layer: the text became the base developer item).
const INSTRUCTIONS_KEY = "instructions";

const INSTRUCTIONS_FILE_KEY = "model_instructions_file";

// Keys Codex answers with items the derive lacks; project_doc_fallback_filenames alone rests on the source, unmeasured.
// The file's text comes before the key's (`base_instructions.or(file).or(cfg.instructions)`, core/src/config/mod.rs),
// so a refusal names the file key where both are set.
const REFUSED_KEYS: Readonly<Record<string, string>> = {
  [INSTRUCTIONS_FILE_KEY]: MODEL_INSTRUCTIONS_EFFECT,
  [INSTRUCTIONS_KEY]: MODEL_INSTRUCTIONS_EFFECT,
  project_doc_fallback_filenames:
    "Codex then reads the named files as project documents where a directory holds no AGENTS.md (candidate_filenames in agents_md.rs), which no fenced run measured, so use --live",
  model_catalog_json:
    "Codex then takes the model's catalog entry from that file, which decides the request's shape (the route, the tools, the context window), where the profile measured the bundled catalog's, so use --live",
};

// The top-level switches whose off setting Codex answers with items the derivation has no copy of:
// `include_permissions_instructions = false` sent no permissions block where the stored permissions moved, and on
// a fresh thread the developer blocks in another order (measured); where the stored permissions stand it moved
// nothing.
const TOP_SWITCHES: Readonly<Record<string, Switch>> = {
  include_permissions_instructions: {
    defaultOn: true,
    on: undefined,
    off: "Codex then sends no permissions block and orders a fresh thread's developer blocks otherwise (measured), which the derivation does not model, so use --live",
  },
};

// The `[tools]` table's switches (`ToolsToml`): `web_search` under the launcher's own `web_search = "disabled"`
// moves nothing (measured on and off); `update_plan.enabled = true` adds the tool in an incremental tools update
// item, `experimental_request_user_input.enabled = false` withdraws `request_user_input_async` in a "no longer
// available" item (each measured), neither of which the derivation has a copy of.
const TOOLS_KEY = "tools";

const TOOLS_TABLE: TableRule = {
  inert: ["web_search"],
  aliases: [],
  switches: {
    update_plan: {
      defaultOn: false,
      on: "Codex then declares update_plan in an incremental tools update item and re-sends the history in its own item shape, which the derivation has no copy of (measured), so use --live",
      off: undefined,
    },
    experimental_request_user_input: {
      defaultOn: true,
      on: undefined,
      off: "Codex then withdraws request_user_input_async in a developer item and re-sends the history in its own item shape, which the derivation has no copy of (measured), so use --live",
    },
  },
};

// The `[agents]` table (`AgentsToml`): the thread limit counts the v2 runtime's slots, one more than written
// (`resolve_multi_agent_v2_config`), which the usage hint prints (resumed/updates.ts); the subagent defaults
// move nothing (measured); `enabled = false` withdraws the `multi_agent_v1` namespace in a `<tools>` block behind
// an incremental tools update item (measured); a role table is unmeasured. `max_threads` is serde's alias of the
// thread limit, one field under two names, which the loader refuses spelled twice.
const AGENTS_KEY = "agents";

const THREAD_LIMIT_KEYS = ["max_concurrent_threads_per_session", "max_threads"];

const AGENTS_TABLE: TableRule = {
  aliases: [THREAD_LIMIT_KEYS],
  read: THREAD_LIMIT_KEYS,
  inert: [
    "max_depth",
    "default_subagent_model",
    "default_subagent_reasoning_effort",
    "job_max_runtime_seconds",
    "interrupt_message",
  ],
  switches: {
    enabled: {
      defaultOn: true,
      on: undefined,
      off: "Codex then withdraws the multi_agent_v1 namespace in a <tools> block behind an incremental tools update item and re-sends the history in its own item shape, which the derivation has no copy of (measured), so use --live",
    },
  },
};

// The `[memories]` table (`MemoriesToml`): `use_memories` and `dedicated_tools` move nothing (measured); the
// pipeline's other keys are unmeasured.
const MEMORIES_KEY = "memories";

const MEMORIES_TABLE: TableRule = {
  inert: ["use_memories", "dedicated_tools"],
  switches: {},
  aliases: [],
};

export const SKILLS_KEY = "skills";

const SKILLS_LISTING_KEY = "include_instructions";

const SKILLS_LAYOUT_KEY = "catalog_layout";

export const SKILLS_BUDGET_KEY = "max_context_tokens";

const SKILLS_BUNDLED_KEY = "bundled";

// The most `skills.max_context_tokens` buys (`MAX_CONFIGURED_SKILL_METADATA_TOKEN_BUDGET`, `ext/skills/src/render.rs`).
const SKILLS_BUDGET_CAP = 10_000n;

const ROOT_MARKERS_KEY = "project_root_markers";

const DEVELOPER_INSTRUCTIONS_KEY = "developer_instructions";

// Codex's default project root marker (`DEFAULT_PROJECT_ROOT_MARKERS`, `config/src/project_root_markers.rs`).
const DEFAULT_ROOT_MARKERS = [".git"];

export const PERSONALITY_KEY = "personality";

const ENVIRONMENT_KEY = "include_environment_context";

const ENVIRONMENT_TIME_KEY = "include_environment_context_time";

// The switch that adds the collaboration mode section to the world state (`session/world_state.rs`), on by default
// (`config/mod.rs`); the derive renders none of its fragments and refuses what the section would re-emit.
const COLLABORATION_KEY = "include_collaboration_mode_instructions";

const COMPACT_PROMPT_KEY = "compact_prompt";

/** The config.toml key naming the compaction prompt file, which the launch shows to a fenced run where it stands. */
export const COMPACT_PROMPT_FILE_KEY = "experimental_compact_prompt_file";

const METADATA_KEY = "responses_api_metadata";

// The bounds Codex's loader holds `responses_api_metadata` to (`validate_extra_metadata`, `responses_metadata.rs`).
const METADATA_ENTRIES = 16;

const METADATA_KEY_BYTES = 64;

const METADATA_VALUE_BYTES = 128;

const METADATA_KEY_SHAPE = /^[A-Za-z][A-Za-z0-9_.-]*$/;

// The one reserved key Codex keeps as ordinary turn metadata (`set_responses_api_metadata`; measured: the entry rode
// in the string under its own name), and the one it removes from the table (a per-turn acknowledgement alone).
const CLIENT_SESSION_KEY = "ws_request_header_oai_client_session";

const MISALIGNMENT_KEY = "misalignment_override";

// The seven keys Codex owns in the turn metadata and once accepted in the table
// (`BACKWARD_COMPATIBLE_RESERVED_METADATA_KEYS`): they load and are filtered out.
const COMPATIBLE_METADATA_KEYS = new Set([
  CLIENT_SESSION_KEY,
  "guardian_recorded_items",
  "window_number",
  "forked_from_ordinal_exclusive",
  "analytics_enabled",
  "sampling_request_id",
  "predecessor_response_ids",
]);

// The keys Codex owns in the turn metadata (`RESERVED_METADATA_KEYS`): one in the table refuses the config, but for
// the compatible ones.
const RESERVED_METADATA_KEYS = new Set([
  ...COMPATIBLE_METADATA_KEYS,
  "guardian_credits_requested",
  "installation_id",
  "x-codex-installation-id",
  "session_id",
  "thread_id",
  "agent_name",
  "turn_id",
  "window_id",
  "context_window_id",
  "x-codex-window-id",
  "x-codex-turn-metadata",
  "x-codex-parent-thread-id",
  "x-openai-subagent",
  "request_kind",
  "compaction",
  "code_mode_tool_names",
  "tool_namespaces_info",
  "turn_started_at_unix_ms",
  "history_ingest_requested",
  "history_initialization",
  "forked_from_thread_id",
  "parent_thread_id",
  "parent_turn_id",
  "root_turn_id",
  "subagent_kind",
  "thread_source",
  "turn_trigger",
  "sandbox",
  "sandbox_mode",
  "auto_review_enabled",
  "node_repl_auto_review_required",
  "node_repl_disabled",
  "workspaces",
]);

// The loader's shape of each forwarded key (`ConfigToml` and its tables in `config/src/config_toml.rs`,
// `types.rs`, `hook_config.rs`, `skills_config.rs`, `browser_use.rs`, `computer_use.rs`; the enums as serde spells
// them), over the values smol-toml hands over (integers as bigints, tables as objects): a home value off its shape
// refuses as the loader refuses it, since forwarding it would derive a request Codex never sends. A sub-key the
// shape does not name passes here, as serde ignores it; the tables' own rules refuse an unmeasured one by name.
const Optional = Schema.optionalKey;

// A table shape reads a table alone: smol-toml's dates are `Date` instances with no own keys, which a struct or
// record decoder would read as an empty table where the loader refuses the date.
const PLAIN_TABLE = Schema.makeFilter((value: unknown) => isPlainObject(value), {
  expected: "a table",
});

function Table<F extends Schema.Struct.Fields>(fields: F) {
  return Schema.Unknown.check(PLAIN_TABLE).pipe(Schema.decodeTo(Schema.Struct(fields)));
}

function TableRecord<V extends Schema.Top>(value: V) {
  return Schema.Unknown.check(PLAIN_TABLE).pipe(
    Schema.decodeTo(Schema.Record(Schema.String, value)),
  );
}

// A key the loader reads as a boolean or a table (`tools.web_search`, `WebSearchToml`): the two arms behind one
// expectation, so a value that is neither names both.
const BOOLEAN_OR_TABLE = Schema.makeFilter(
  (value: unknown) => typeof value === "boolean" || isPlainObject(value),
  { expected: "a boolean or a table" },
);

function BooleanOrTable<F extends Schema.Struct.Fields>(fields: F) {
  return Schema.Unknown.check(BOOLEAN_OR_TABLE).pipe(
    Schema.decodeTo(Schema.Union([Schema.Boolean, Schema.Struct(fields)])),
  );
}

const Toggle = Table({ enabled: Optional(Schema.Boolean) });

// The integers by the field's width: `usize` and `u64` counts, the `NonZero` ones, `u32`, `i32`, `i64`, a count
// the loader converts to `i64` (`goals.max_goal_token_budget`, `config/mod.rs`), and a percent (`u8` the loader
// bounds to 100). Whether Codex's TOML parser takes a count above `i64`'s maximum before the typed read
// (`layer_io.rs` parses through `toml::Value` first) is unverified, so the unsigned width stands here.
const Count = Schema.BigInt.check(Schema.isBetweenBigInt({ minimum: 0n, maximum: 2n ** 64n - 1n }));

const Positive = Schema.BigInt.check(
  Schema.isBetweenBigInt({ minimum: 1n, maximum: 2n ** 64n - 1n }),
);

const PositiveSigned64 = Schema.BigInt.check(
  Schema.isBetweenBigInt({ minimum: 1n, maximum: 2n ** 63n - 1n }),
);

const Unsigned32 = Schema.BigInt.check(
  Schema.isBetweenBigInt({ minimum: 0n, maximum: 2n ** 32n - 1n }),
);

const Signed32 = Schema.BigInt.check(
  Schema.isBetweenBigInt({ minimum: -(2n ** 31n), maximum: 2n ** 31n - 1n }),
);

const Signed64 = Schema.BigInt.check(
  Schema.isBetweenBigInt({ minimum: -(2n ** 63n), maximum: 2n ** 63n - 1n }),
);

const Percent = Schema.BigInt.check(Schema.isBetweenBigInt({ minimum: 0n, maximum: 100n }));

const AllowDeny = Schema.Literals(["allow", "deny"]);

const OriginPolicy = Table({
  access: Optional(AllowDeny),
  downloads: Optional(AllowDeny),
  uploads: Optional(AllowDeny),
  full_cdp_access: Optional(AllowDeny),
});

const Discoverable = Table({
  type: Schema.Literals(["connector", "plugin"]),
  id: Schema.String,
});

const KEY_SHAPES: Readonly<Record<string, Schema.ConstraintDecoder<unknown>>> = {
  [DEVELOPER_INSTRUCTIONS_KEY]: Schema.String,
  instructions: Schema.String,
  model_instructions_file: Schema.String,
  compact_prompt: Schema.String,
  experimental_compact_prompt_file: Schema.String,
  model_catalog_json: Schema.String,
  oss_provider: Schema.String,
  include_permissions_instructions: Schema.Boolean,
  include_apps_instructions: Schema.Boolean,
  include_collaboration_mode_instructions: Schema.Boolean,
  include_environment_context: Schema.Boolean,
  include_environment_context_time: Schema.Boolean,
  experimental_use_unified_exec_tool: Schema.Boolean,
  daybreak: Schema.Boolean,
  project_doc_fallback_filenames: Schema.Array(Schema.String),
  project_root_markers: Schema.Array(Schema.String),
  personality: PERSONALITY,
  model_post_turn_compact_threshold_percent: Percent,
  tool_output_token_limit: Count,
  tools: Table({
    web_search: Optional(
      BooleanOrTable({
        context_size: Optional(Schema.Literals(["low", "medium", "high"])),
        allowed_domains: Optional(Schema.Array(Schema.String)),
        location: Optional(
          Table({
            country: Optional(Schema.String),
            region: Optional(Schema.String),
            city: Optional(Schema.String),
            timezone: Optional(Schema.String),
          }),
        ),
      }),
    ),
    experimental_request_user_input: Optional(Toggle),
    update_plan: Optional(Toggle),
  }),
  agents: Table({
    enabled: Optional(Schema.Boolean),
    max_concurrent_threads_per_session: Optional(Positive),
    max_threads: Optional(Positive),
    max_depth: Optional(Signed32),
    default_subagent_model: Optional(Schema.String),
    default_subagent_reasoning_effort: Optional(Schema.NonEmptyString),
    job_max_runtime_seconds: Optional(Count),
    interrupt_message: Optional(Schema.Boolean),
  }),
  memories: Table({
    version: Optional(Schema.Literals(["v1", "v2"])),
    dual_write: Optional(Schema.Boolean),
    disable_on_external_context: Optional(Schema.Boolean),
    generate_memories: Optional(Schema.Boolean),
    use_memories: Optional(Schema.Boolean),
    dedicated_tools: Optional(Schema.Boolean),
    // The three ranged limits are clamped on conversion (`types.rs`), not refused, so they take any count.
    max_raw_memories_for_consolidation: Optional(Count),
    max_unused_days: Optional(Signed64),
    max_rollout_age_days: Optional(Signed64),
    max_rollouts_per_startup: Optional(Count),
    min_rollout_idle_hours: Optional(Signed64),
    min_rate_limit_remaining_percent: Optional(Signed64),
    extract_model: Optional(Schema.String),
    consolidation_model: Optional(Schema.String),
    consolidation_service_tier: Optional(Schema.String),
  }),
  skills: Table({
    include_instructions: Optional(Schema.Boolean),
    max_context_tokens: Optional(Positive),
    catalog_layout: Optional(Schema.Literals(["legacy", "descriptions", "descriptions_and_names"])),
    bundled: Optional(Toggle),
    config: Optional(
      Schema.Array(
        Table({
          path: Optional(Schema.String),
          name: Optional(Schema.String),
          enabled: Schema.Boolean,
        }),
      ),
    ),
  }),
  marketplaces: TableRecord(
    Table({
      auto_update: Optional(Schema.Boolean),
      last_updated: Optional(Schema.String),
      last_revision: Optional(Schema.String),
      source_type: Optional(Schema.Literals(["git", "local"])),
      source: Optional(Schema.String),
      ref: Optional(Schema.String),
      sparse_paths: Optional(Schema.Array(Schema.String)),
    }),
  ),
  browser_use: Table({
    allow_history_access: Optional(Schema.Boolean),
    default_origin_policy: Optional(OriginPolicy),
    origins: Optional(TableRecord(OriginPolicy)),
  }),
  tool_suggest: Table({
    discoverables: Optional(Schema.Array(Discoverable)),
    disabled_tools: Optional(Schema.Array(Discoverable)),
  }),
  code_mode: Table({ heartbeat_interval_s: Optional(Unsigned32) }),
  goals: Table({ max_goal_token_budget: Optional(PositiveSigned64) }),
  responses: Table({
    process_mode: Optional(Schema.Literals(["streaming", "after_complete_response"])),
  }),
  orchestrator: Table({ skills: Optional(Toggle), mcp: Optional(Toggle) }),
  cloud: Table({ skills: Optional(Toggle) }),
  responses_api_metadata: TableRecord(Schema.String),
};

const EFFORT_KEY = "model_reasoning_effort";

const SUMMARY_KEY = "model_reasoning_summary";

const VERBOSITY_KEY = "model_verbosity";

export const TIER_KEY = "service_tier";

const FEATURES_KEY = "features";

/**
 * The home's config.toml keys the launcher carries into the fence's: the ones read here, which `configuredSettings`
 * validates as Codex's loader does, the ones measured inert, and the ones it refuses by name with their measured
 * effect, so a `--live` run meets them as the home has them; every other key reaches no request and stays behind.
 */
export const FORWARDED_KEYS = [
  EFFORT_KEY,
  SUMMARY_KEY,
  VERBOSITY_KEY,
  TIER_KEY,
  FEATURES_KEY,
  AUTO_COMPACT_KEY,
  CONTEXT_WINDOW_KEY,
  SCOPE_KEY,
  PROJECT_DOC_KEY,
  PROJECTS_KEY,
  PROFILE_KEY,
  ENVIRONMENT_KEY,
  ENVIRONMENT_TIME_KEY,
  COLLABORATION_KEY,
  PERSONALITY_KEY,
  COMPACT_PROMPT_KEY,
  COMPACT_PROMPT_FILE_KEY,
  METADATA_KEY,
  DEVELOPER_INSTRUCTIONS_KEY,
  ROOT_MARKERS_KEY,
  SKILLS_KEY,
  TOOLS_KEY,
  AGENTS_KEY,
  MEMORIES_KEY,
  ...INERT_KEYS,
  ...Object.keys(REFUSED_KEYS),
  ...Object.keys(EXTERNAL_RUN_TABLES),
  ...Object.keys(UNENCODED_TABLES),
  ...Object.keys(TOP_SWITCHES),
];

// The keys a trusted project layer sets that the derive applies off the merged table (GAPS `project-layer`).
// Measured in the fence through a layer against the same layer untrusted: the four request settings, the document
// budget, the two environment switches, the compaction limit and the compaction prompt reach the request from the
// layer; `personality` and the collaboration switch moved nothing at the measured inputs (`friendly`, the switch
// off) from the layer or the home, so each flows to the home's own reader (`none` refuses there); `instructions`
// in a layer became the base developer item, so it meets the home's refusal. By the source alone:
// `model_instructions_file`, read before `instructions`, meets the same refusal, and `developer_instructions` is
// read off the merged table (`cfg.developer_instructions`, core/src/config/mod.rs), so a layer's opens the
// developer bundle of a window opened anew as the home's does (measured in the home).
export const LAYER_KEYS: ReadonlySet<string> = new Set([
  EFFORT_KEY,
  SUMMARY_KEY,
  VERBOSITY_KEY,
  TIER_KEY,
  PROJECT_DOC_KEY,
  ENVIRONMENT_KEY,
  ENVIRONMENT_TIME_KEY,
  AUTO_COMPACT_KEY,
  COMPACT_PROMPT_KEY,
  PERSONALITY_KEY,
  COLLABORATION_KEY,
  INSTRUCTIONS_KEY,
  INSTRUCTIONS_FILE_KEY,
  DEVELOPER_INSTRUCTIONS_KEY,
]);

// The tables a trusted layer sets whose listed sub-keys the derive applies, each table merged key by key over the
// home's as the loader merges them (`merge_toml_values`): `skills.include_instructions = false` in a layer hid the
// listing (measured, GAPS `project-layer`); any other sub-key refuses by name as unmeasured through a layer.
export const LAYER_TABLE_KEYS: Readonly<Record<string, readonly string[]>> = {
  [SKILLS_KEY]: [SKILLS_LISTING_KEY],
};

// The levels Codex sends as given (`resolve_reasoning_effort`); `ultra`, `persistent` and a custom string each
// refuse by name, `configuredEffort` saying why.
const EFFORT_LEVELS = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];

const VERBOSITY_LEVELS = ["low", "medium", "high"];

// The tier spellings that reach the wire (`get_service_tier`, `service_tier_for_request`): config.toml's `fast` is
// loaded as `priority`, a record carries the request value, and `default`, `ultrafast` under its switch off, and
// any other string send none; `priority` goes only where the catalog entry lists it, so it refuses by name.
export const PRIORITY_TIER = "priority";

export const FLEX_TIER = "flex";

const FAST_TIER = "fast";

/** The `[features]` switches that shape the request, each as the home's config.toml leaves it. */
export interface FeatureSwitches {
  /** `reasoning_effort_override`: the effort update closing the input and the stored ones kept, under the built-in provider for a model taking updates. */
  readonly effortUpdate: boolean;

  /** `content_item_kinds`: each passthrough's element kinds and provenance. */
  readonly itemKinds: boolean;

  /** `concurrent_reasoning_summaries`: `stream_options` beside a summary, under the built-in provider. */
  readonly concurrentSummaries: boolean;

  /** `output_token_replay`: `output.encrypted_content` among `include`, under the built-in provider. */
  readonly tokenReplay: boolean;

  /** `incremental_exec_tools`: the granular exec mode, under which an incremental window compares the stored exec catalog and draws its updates; off, the exec member compares like any other. */
  readonly incrementalExecTools: boolean;

  /** `suppress_model_change_announcements`: an incremental window's `<model_instructions>` item names no model where the name changed. */
  readonly suppressModelChangeAnnouncements: boolean;
}

/** One switch's key in the table and its default (`features/src/lib.rs`). */
interface SwitchKey {
  readonly key: string;
  readonly defaultOn: boolean;
}

const SWITCH_KEYS: Readonly<Record<keyof FeatureSwitches, SwitchKey>> = {
  effortUpdate: { key: "reasoning_effort_override", defaultOn: true },
  itemKinds: { key: "content_item_kinds", defaultOn: true },
  concurrentSummaries: { key: "concurrent_reasoning_summaries", defaultOn: true },
  tokenReplay: { key: "output_token_replay", defaultOn: false },
  incrementalExecTools: { key: "incremental_exec_tools", defaultOn: true },
  suppressModelChangeAnnouncements: {
    key: "suppress_model_change_announcements",
    defaultOn: false,
  },
};

// The switches measured to move nothing the derivation renders: `fast_mode` gates the `priority` tier alone,
// which refuses by name whatever the switch says.
const INERT_SWITCHES = ["fast_mode"];

/** A tier as the request spells it (`fast` loaded as `priority`), and the words naming the file and spelling that set it, which a refusal of `priority` opens with. */
export interface TierSetting {
  readonly value: string;
  readonly source: string;
}

/** `personality` as written, and the file that set it, which a refusal of `none` names. */
export interface PersonalitySetting {
  readonly value: string;
  readonly file: string;
}

/** config.toml as Codex's loader reads it, whole and before any turn is chosen: each setting absent where its key is, the tier as the loader spells it, the thresholds as `i64`; what the home alone decided rides along. */
export interface ConfiguredSettings extends HomeDiscovery {
  /** The home's config.toml path, which a refusal of a key the home alone sets names. */
  readonly path: string;

  /** `model_reasoning_effort` as written, absent where the key is. */
  readonly effort: string | undefined;

  /** `model_reasoning_summary` as written, absent where the key is. */
  readonly summary: string | undefined;

  /** `model_verbosity` as written, absent where the key is. */
  readonly verbosity: string | undefined;

  /** `service_tier` as the request spells it, with what set it; absent where the key is. */
  readonly tier: TierSetting | undefined;

  /** The `[features]` switches the derivation reads, each at the loader's default where absent. */
  readonly features: FeatureSwitches;

  /** `project_doc_max_bytes` as written (`Option<usize>`), the default where the key is absent. */
  readonly budget: bigint;

  /** `[agents] max_concurrent_threads_per_session` (or its alias `max_threads`) as written; the v2 runtime counts one more slot than it (`resolve_multi_agent_v2_config`). */
  readonly threadLimit: bigint | undefined;

  /** `model_auto_compact_token_limit` as written, absent where the key is. */
  readonly limit: bigint | undefined;

  /** `model_context_window` as written, absent where the key is. */
  readonly window: bigint | undefined;

  /** `developer_instructions` where set and not empty, the text Codex injects as the first developer fragment of a window opened anew (`assemble_initial_context`), the skills listing behind it in the same item; nothing on a resumed window (measured). */
  readonly developerInstructions: string | undefined;

  /** `include_environment_context`, on where the key is absent: off, no environment block is sent (measured). */
  readonly environment: boolean;

  /** `include_environment_context_time`, on where absent: off, the date and timezone lines go, the date's giving way to `<current_date status="unavailable" />` where the stored snapshot had a date (measured on a moved cwd). */
  readonly environmentTime: boolean;

  /** `include_collaboration_mode_instructions`: whether the collaboration mode section stands in the world state (on by default). */
  readonly collaborationSection: boolean;

  /** `personality` as written with the file that set it, absent where the key is; a resume assigns the thread's own record over it. */
  readonly personality: PersonalitySetting | undefined;

  /** `skills.include_instructions`, on where absent: off, no listing; one the stored world holds gives way to the hidden-listing notices, a window opened anew or a thread with no stored world sends nothing in its place (measured). */
  readonly skillsListing: boolean;

  /** `skills.max_context_tokens` capped at Codex's 10000, the listing's token budget in place of the window's two percent, absent where the key is (measured: a budget of 1 trims the listing, which refuses by name). */
  readonly skillsBudget: bigint | undefined;

  /** The compaction prompt config.toml sets: `compact_prompt` trimmed where that leaves text, else the file's text trimmed, absent for the profile's own (measured). */
  readonly compactPrompt: string | undefined;

  /** `responses_api_metadata` less the keys Codex owns, in key order, each an extra of the turn metadata string (measured). */
  readonly metadata: readonly (readonly [string, string])[];
}

/** A measured switch: its setting where the key is absent (the loader's default), and the refusal each setting earns, none where that setting moves nothing. */
interface Switch {
  readonly defaultOn: boolean;
  readonly on: string | undefined;
  readonly off: string | undefined;
}

/** A table's rule: the sub-keys measured to move nothing, its switches (a boolean, or a table with `enabled`) by name, and the name sets serde reads as one field. */
interface TableRule {
  readonly inert: readonly string[];
  /** The sub-keys the derivation reads into the settings, forwarded to the fence with the table. */
  readonly read?: readonly string[];
  readonly switches: Readonly<Record<string, Switch>>;
  readonly aliases: readonly (readonly string[])[];
}

// A config value spelled for a refusal: as JSON, an integer as its digits at the root and nested alike (the parser
// hands integers as bigint, which lossless-json writes as numbers).
export function spelled(value: unknown): string {
  return losslessStringify(value) ?? String(value);
}

// An integer under `key` of config.toml, nothing where the key is absent; a float, a string, or a count outside
// `i64` is refused, as Codex's loader refuses it (zero and a negative count load, and the count compares
// inclusively against them; one past the safe integers stays a bigint until the cap or the comparison resolves it).
function integer(config: ConfigFile, key: string): bigint | undefined {
  const value = config.table?.[key];
  if (value === undefined) return undefined;
  if (typeof value !== "bigint" || value < -(2n ** 63n) || value >= 2n ** 63n) {
    throw new Error(
      `${config.fileOf(key)} sets ${key} to ${spelled(value)}; Codex reads an integer there`,
    );
  }

  return value;
}

function checkScope(config: ConfigFile): void {
  const scope = config.table?.[SCOPE_KEY];
  if (scope === undefined || scope === "total") return;
  if (scope === "body_after_prefix") {
    throw new Error(
      `${config.fileOf(SCOPE_KEY)} sets ${SCOPE_KEY} = "body_after_prefix"; Codex then counts the body past the window's prefill (context_window_token_status), a baseline the derivation has no copy of`,
    );
  }

  throw new Error(
    `${config.fileOf(SCOPE_KEY)} sets ${SCOPE_KEY} to ${spelled(scope)}; Codex reads total or body_after_prefix there`,
  );
}

// A config.toml value under `key` as one of `levels`, nothing where the key is absent; another is refused by name, as
// Codex's loader refuses a value outside the enum.
function configuredLevel(
  config: ConfigFile,
  key: string,
  levels: readonly string[],
): string | undefined {
  const value = config.table?.[key];
  if (value === undefined) return undefined;
  if (typeof value === "string" && levels.includes(value)) return value;

  throw new Error(
    `${config.fileOf(key)} sets ${key} to ${spelled(value)}; Codex reads one of ${levels.join(", ")} there`,
  );
}

// The effort config.toml sets, which a resume naming the model takes over any saved one (`has_model_resume_override`
// restores none). A level outside the ones sent as given refuses by what Codex does with it
// (`resolve_reasoning_effort`, `effort_for_configuration_update`): `ultra` against the catalog entry, `persistent`
// renamed, a custom string with no effort update; the body was measured for each, the update item for none.
function configuredEffort(config: ConfigFile): string | undefined {
  const value = config.table?.[EFFORT_KEY];
  if (value === undefined) return undefined;
  if (typeof value === "string" && EFFORT_LEVELS.includes(value)) return value;

  const sets = `${config.fileOf(EFFORT_KEY)} sets ${EFFORT_KEY} to ${spelled(value)}; `;
  if (value === "") throw new Error(`${sets}Codex reads a non-empty level there`);
  if (value === "ultra") {
    throw new Error(
      `${sets}Codex resolves ultra against the model's catalog entry (its multi-agent effort, else its highest level), which no profile carries, so use --live`,
    );
  }
  if (value === "persistent") {
    throw new Error(
      `${sets}Codex sends persistent as disabled, measured on the body alone and not on the effort update that closes the input under the built-in provider, so use --live`,
    );
  }
  if (typeof value === "string") {
    throw new Error(
      `${sets}Codex sends a non-empty level outside ${EFFORT_LEVELS.join(", ")} as given and closes the input with no effort update, unmeasured under the built-in provider, so use --live`,
    );
  }

  throw new Error(`${sets}Codex reads a string there`);
}

// The tier as config.toml spells it for the request: `fast` loads as `priority` (`config/src/types.rs`).
function configuredTier(config: ConfigFile): TierSetting | undefined {
  const value = config.table?.[TIER_KEY];
  if (value === undefined) return undefined;
  if (typeof value !== "string") {
    throw new Error(
      `${config.fileOf(TIER_KEY)} sets ${TIER_KEY} to ${spelled(value)}; Codex reads a string there`,
    );
  }

  return {
    value: value === FAST_TIER ? PRIORITY_TIER : value,
    source: `${config.fileOf(TIER_KEY)} sets ${TIER_KEY} = ${spelled(value)}`,
  };
}

// The `[agents]` thread limit under either of its names, its shape checked already (`Positive`); none where the
// table leaves it.
function threadLimitOf(config: ConfigFile): bigint | undefined {
  const agents = config.table?.[AGENTS_KEY];
  if (!isPlainObject(agents)) return undefined;

  const value = THREAD_LIMIT_KEYS.map((key) => (agents as Record<string, unknown>)[key]).find(
    (set) => set !== undefined,
  );

  return typeof value === "bigint" ? value : undefined;
}

// The `[features]` table's switches, each at its default where the table leaves it; a switch no fenced run
// measured refuses by name, as does a value that is no boolean.
function featureSwitches(config: ConfigFile): FeatureSwitches {
  const features = config.table?.[FEATURES_KEY];
  if (features !== undefined && !isPlainObject(features)) {
    throw new Error(
      `${config.fileOf(FEATURES_KEY)} sets ${FEATURES_KEY} to ${spelled(features)}; Codex reads a table there`,
    );
  }

  const table = (features ?? {}) as Record<string, unknown>;
  const measured = new Set([
    ...Object.values(SWITCH_KEYS).map((entry) => entry.key),
    ...INERT_SWITCHES,
  ]);
  for (const key of Object.keys(table)) {
    if (measured.has(key)) continue;

    throw new Error(
      `${config.fileOf(FEATURES_KEY, key)} sets ${FEATURES_KEY}.${key}, a switch no fenced run measured, so use --live`,
    );
  }

  const switched = (key: string, defaultOn: boolean): boolean => {
    const set = table[key];
    if (set === undefined) return defaultOn;
    if (typeof set === "boolean") return set;

    throw new Error(
      `${config.fileOf(FEATURES_KEY, key)} sets ${FEATURES_KEY}.${key} to ${spelled(set)}; Codex reads a boolean there`,
    );
  };
  for (const key of INERT_SWITCHES) switched(key, true);

  return mapValues(SWITCH_KEYS, (entry) => switched(entry.key, entry.defaultOn));
}

// `project_doc_max_bytes` as Codex reads it (`Option<usize>`, `load_project_instructions` in `agents_md.rs`): the
// byte budget across the project documents, zero loading none at all, nothing where the key is absent; a negative
// count refuses, and any other stays a bigint until the documents' own lengths bound it.
function configuredBudget(config: ConfigFile): bigint | undefined {
  const value = integer(config, PROJECT_DOC_KEY);
  if (value === undefined) return undefined;
  if (value < 0n) {
    throw new Error(
      `${config.fileOf(PROJECT_DOC_KEY)} sets ${PROJECT_DOC_KEY} to ${value}; Codex reads a non-negative integer there`,
    );
  }

  return value;
}

// Whether a value is one of the two trust levels.
function isTrustLevel(value: unknown): value is TrustLevel {
  return typeof value === "string" && (TRUST_LEVELS as readonly string[]).includes(value);
}

// The `projects` table as Codex's loader reads it: a table of tables, each `trust_level` one of the two words.
function checkedProjects(config: ConfigFile): ProjectsTable | undefined {
  const projects = config.table?.[PROJECTS_KEY];
  if (projects === undefined) return undefined;
  if (!isPlainObject(projects)) {
    throw new Error(
      `${config.fileOf(PROJECTS_KEY)} sets ${PROJECTS_KEY} to ${spelled(projects)}; Codex reads a table there`,
    );
  }

  const table = new Map<string, TrustLevel | undefined>();
  for (const [key, entry] of Object.entries(projects as Record<string, unknown>)) {
    if (!isPlainObject(entry)) {
      throw new Error(
        `${config.fileOf(PROJECTS_KEY, key)} sets ${PROJECTS_KEY}.${JSON.stringify(key)} to ${spelled(entry)}; Codex reads a table there`,
      );
    }

    const level = (entry as Record<string, unknown>).trust_level;
    if (level !== undefined && !isTrustLevel(level)) {
      throw new Error(
        `${config.fileOf(PROJECTS_KEY, key)} sets ${PROJECTS_KEY}.${JSON.stringify(key)}.trust_level to ${spelled(level)}; Codex reads one of ${TRUST_LEVELS.join(", ")} there`,
      );
    }
    table.set(key, level);
  }

  return table;
}

/**
 * The trust the `projects` table gives the active project (`get_active_project`, `ProjectTrustLookup`): the first
 * of `paths` (the cwd by its canonical and its given spelling, then the repository root by both) the table keys
 * exactly, never an ancestor, its level or none where the entry sets no level; nothing where the table names none.
 */
export function projectTrust(
  projects: ProjectsTable | undefined,
  paths: readonly string[],
): TrustLevel | undefined {
  const keyed = paths.find((path) => projects?.has(path));

  return keyed === undefined ? undefined : projects?.get(keyed);
}

/** The keys of a home's config.toml table the launcher forwards into the fence's (`FORWARDED_KEYS`), as laid. */
export function forwardedConfig(table: Record<string, unknown>): Record<string, unknown> {
  return pick(table, FORWARDED_KEYS);
}

/** The first run table `table` holds, in the tables' order, as the derive refuses it, under the file `fileOf` names for that key; nothing with none. */
export function externalRunOf(
  table: Record<string, unknown>,
  fileOf: (key: string) => string,
): ExternalRun | undefined {
  const found = Object.entries(EXTERNAL_RUN_TABLES).find(([key]) => table[key] !== undefined);
  if (found === undefined) return undefined;

  const [key, { kind, effect }] = found;

  return { kind, file: fileOf(key), key, effect, row: SETTINGS_ROW };
}

// A measured switch, its shape checked already: a boolean, or a table whose `enabled` is one, at the loader's
// default where the table leaves it (an empty `[tools.update_plan]` is off); each setting earns its measured
// refusal or passes.
function checkSwitch(file: string, named: string, value: unknown, refusal: Switch): void {
  const nested = isPlainObject(value);
  const spot = nested ? `${named}.${ENABLED_KEY}` : named;
  const set = nested ? (value as Record<string, unknown>)[ENABLED_KEY] : value;
  const enabled = typeof set === "boolean" ? set : refusal.defaultOn;
  const effect = enabled ? refusal.on : refusal.off;
  if (effect !== undefined) throw new Error(`${file} sets ${spot} = ${enabled}; ${effect}`);
}

// One key of config.toml decoded against the loader's shape of it (`KEY_SHAPES`), nothing where the key is absent;
// a value off its shape refuses by name, the leaf and what the loader expects there named (the standard issue
// formatter gives the leaf's path and message), by the file that set the leaf.
function decodedShape(config: ConfigFile, key: string): unknown {
  const value = config.table?.[key];
  const shape = KEY_SHAPES[key];
  if (value === undefined || shape === undefined) return undefined;

  const result = Schema.decodeUnknownResult(shape)(value);
  if (Result.isSuccess(result)) return result.success;

  const issue = SchemaIssue.makeFormatterStandardSchemaV1()(result.failure.issue).issues[0];
  const path = (issue?.path ?? []).map((step) => (typeof step === "number" ? step : String(step)));
  const expected = issue?.message.replace(/^Expected /, "") ?? "another shape";
  const named = path.filter((step): step is string => typeof step === "string");
  throw new Error(
    `${config.fileOf(key, ...named)} sets ${[key, ...path].join(".")} to ${spelled(valueAt(value, path))}; Codex's loader reads ${expected} there`,
  );
}

// Each forwarded key the table sets, decoded against the loader's shape of it: the decoded values by key, so each
// shape has one owner; the root markers are the discovery's, decoded there alone.
function decodedShapes(config: ConfigFile): Record<string, unknown> {
  const table = config.table ?? {};

  return Object.fromEntries(
    Object.keys(KEY_SHAPES)
      .filter((key) => key !== ROOT_MARKERS_KEY && table[key] !== undefined)
      .map((key) => [key, decodedShape(config, key)]),
  );
}

// A measured table's sub-keys as the home spells them (the decoder drops the keys the shape does not name, so
// the home's own table is read, its values shape-checked already): an inert one passes, a switch earns its
// setting's refusal, two names of one field spelled together refuse as serde refuses the duplicate, and any other
// sub-key refuses by name as unmeasured (a role table under `agents` among them).
function checkTable(config: ConfigFile, key: string, rule: TableRule): void {
  const table = config.table?.[key];
  if (!isPlainObject(table)) return;

  const entries = table as Record<string, unknown>;
  for (const aliases of rule.aliases) {
    const spelled = aliases.filter((name) => entries[name] !== undefined);
    if (spelled.length > 1) {
      throw new Error(
        `${config.fileOf(key)} sets ${key}.${spelled.join(` and ${key}.`)}, two names of one field, which Codex's loader refuses as a duplicate`,
      );
    }
  }
  for (const [name, value] of Object.entries(entries)) {
    if (rule.inert.includes(name) || rule.read?.includes(name) === true) continue;

    const refusal = Object.hasOwn(rule.switches, name) ? rule.switches[name] : undefined;
    if (refusal === undefined) {
      throw new Error(
        `${config.fileOf(key, name)} sets ${key}.${name}, which no fenced run measured, so use --live`,
      );
    }
    checkSwitch(config.fileOf(key, name), `${key}.${name}`, value, refusal);
  }
}

// A boolean switch, decoded already, at its default where the key is absent.
function configuredSwitch(
  decoded: Record<string, unknown>,
  key: string,
  defaultOn: boolean,
): boolean {
  const value = decoded[key];

  return typeof value === "boolean" ? value : defaultOn;
}

/** What the `[skills]` table sets of the listing: whether it is rendered, and its token budget where overridden. */
interface SkillsTable {
  readonly listing: boolean;
  readonly budget: bigint | undefined;
}

// The `[skills]` table's keys (`SkillsConfig`): `include_instructions` and `max_context_tokens` are read;
// `catalog_layout` draws another listing (`descriptions` measured: a grouped catalog under "Available plugins and
// skills" with `- name [path]` entries, `preparation.rs`) and `bundled.enabled = false` seeds no system root (measured:
// a "No host skills are currently available" notice in place of the listing), neither of which the derivation
// renders; the per-skill entries are unmeasured.
function checkSkillsKeys(config: ConfigFile, table: Record<string, unknown>): void {
  for (const name of Object.keys(table)) {
    if (name === SKILLS_LISTING_KEY || name === SKILLS_BUDGET_KEY) continue;

    const sets = `${config.fileOf(SKILLS_KEY, name)} sets ${SKILLS_KEY}.${name}`;
    if (name === SKILLS_LAYOUT_KEY) {
      throw new Error(
        `${sets} = ${spelled(table[name])}; Codex then renders the skills listing in that catalog layout (measured: a grouped listing with other prose and entries), which the derivation renders in the legacy layout alone, so use --live`,
      );
    }
    if (name === SKILLS_BUNDLED_KEY) {
      throw new Error(
        `${sets}; Codex then seeds its bundled skills or not by the switch and lists what remains (measured: a "No host skills are currently available" notice with none), where the derivation lists the system root as seeded, so use --live`,
      );
    }

    throw new Error(`${sets}, which no fenced run measured, so use --live`);
  }
}

// The `[skills]` table as the listing reads it: its keys as the home spells them (checked), its values shape-checked
// already, its budget capped.
function skillsTable(config: ConfigFile): SkillsTable {
  const skills = config.table?.[SKILLS_KEY];
  if (!isPlainObject(skills)) return { listing: true, budget: undefined };

  const table = skills as Record<string, unknown>;
  checkSkillsKeys(config, table);
  const listing = table[SKILLS_LISTING_KEY];
  const budget = table[SKILLS_BUDGET_KEY];

  return {
    listing: typeof listing === "boolean" ? listing : true,
    budget:
      typeof budget !== "bigint" || budget <= SKILLS_BUDGET_CAP
        ? (budget as bigint | undefined)
        : SKILLS_BUDGET_CAP,
  };
}

/**
 * Where the compaction prompt file is read, where the placement lays it, and the opening every refusal about it
 * shares (`sets`, naming the key and its value). A relative one is laid under a root (`placed`) and read there
 * (`path`); an absolute one is read where its fenced lookup finds a file, none where it finds no file, which the
 * read then refuses.
 */
type PromptFile = { readonly sets: string } & (
  | { readonly path: string; readonly placed: HomePath }
  | { readonly path: string | undefined; readonly placed: undefined }
);

// Where `experimental_compact_prompt_file` points, as Codex resolves it (`resolve_path_against_base`, `utils/absolute-path`).
// The text's normalized form decides whether it stays under its root: a final-path predicate (is-path-inside, `within`
// on the resolved path) accepts `../cfg/compact.md` re-entering under the home's own name, which the laid config.toml
// resolves elsewhere in the sandbox. A directory refuses as Codex stops on one, before the layout would walk it whole.
//   /abs/compact.md               -> read where it stands, by the derivation and the binary alike, a `..` collapsed first as Codex collapses it (one under the workspace is the laid tree's); not laid
//   ~/x                           -> under the user home (HOME), laid there
//   compact.md, ./sub/../x        -> under the config.toml's directory (measured: the binary stopped on that name under the sandbox home), laid there
//   ../x, ., ./sub/.., ~, ~/..    -> refused by name: the root itself, or above it, which the sandbox lays nothing of
function promptFileOf(config: HomeConfig, file: string): PromptFile {
  const sets = `${config.fileOf(COMPACT_PROMPT_FILE_KEY)} sets ${COMPACT_PROMPT_FILE_KEY} = ${spelled(file)}`;
  const aDirectory = (): Error =>
    new Error(
      `${sets}, a directory; Codex reads a file there and stops before any turn, so no request is sent`,
    );
  if (!isAbsolute(file)) {
    const prompt = placedPromptFile(config, sets, file);
    if (isDirectorySync(prompt.path)) throw aDirectory();

    return prompt;
  }

  const { workspace, tree } = config.placement;
  const placed = resolvePath(resolve(file), fencedView(workspace, tree));
  if (placed.kind === "directory") throw aDirectory();

  return { path: placed.kind === "file" ? placed.hostPath : undefined, placed: undefined, sets };
}

// A relative prompt file under its root: the user home for a leading `~` (`maybe_expand_home_directory`: `~` alone or
// `~/rest` on every platform, `~\rest` on Windows alone, the separators after it stripped), else the config.toml's
// directory; the text normalized as Codex's `normalize_path` does, trailing separators gone, and refused once a `..`
// would walk above the root or the text names the root itself. The separator alone is trimmed: a backslash is a
// name's character on Unix.
//
// untildify expands `~` against os.homedir(), the running user's, never the placement's user home.
function placedPromptFile(
  config: HomeConfig,
  sets: string,
  file: string,
): Extract<PromptFile, { readonly placed: HomePath }> {
  const tilde = file === "~" || file.startsWith("~/") || file.startsWith(`~${sep}`);
  const root: HomeRoot = tilde ? "userHome" : "home";
  const base = tilde ? config.placement.userHome : dirname(config.path);
  const text = tilde ? trimStart(file.slice(1), sep) : file;
  const inside = trimEnd(normalize(text), sep);
  if (inside === "." || inside === ".." || inside.startsWith(`..${sep}`)) {
    throw new Error(
      `${sets}, a path Codex resolves against ${base} that names it or walks above it; the sandbox lays nothing outside the two homes, so set a path under it or an absolute one`,
    );
  }

  return { path: join(base, inside), placed: { root, path: inside }, sets };
}

/**
 * The paths under the two homes config.toml names relative to them, which `placementPaths` lists so the sandbox lays
 * each where the laid config.toml names it: the compaction prompt file under the user home for a leading `~`, under
 * the harness home for a relative path; none for an absolute one, read where it stands, or no key.
 *
 * @throws {Error} the path names its root or walks above it, or names a directory
 */
export function configuredHomePaths(config: HomeConfig): readonly HomePath[] {
  const file = config.table?.[COMPACT_PROMPT_FILE_KEY];
  if (typeof file !== "string") return [];

  const { placed } = promptFileOf(config, file);

  return placed === undefined ? [] : [placed];
}

// The compaction prompt file's text as Codex reads it (`try_read_non_empty_file`, over the file system's strict
// UTF-8 read), whatever `compact_prompt` says: a missing file, one the strict reader raises (unreadable, or not
// UTF-8), or one empty after a trim stops Codex before any turn, so it refuses by name.
function compactPromptFile(config: HomeConfig, file: string | undefined): string | undefined {
  if (file === undefined) return undefined;

  const { path, sets } = promptFileOf(config, file);
  const read = path === undefined ? undefined : strictText(path, `${sets}: the file`);
  if (read === undefined) {
    throw new Error(
      `${sets}, which cannot be read; Codex stops before any turn, so no request is sent`,
    );
  }

  const text = trimWhiteSpace(read);
  if (text === "") {
    throw new Error(
      `${sets}, a file empty after a trim; Codex stops before any turn, so no request is sent`,
    );
  }

  return text;
}

// The compaction prompt as Codex resolves it (`compact_prompt` in `config/mod.rs`): the file read first whatever
// the key says, then the key's text trimmed (`str::trim`) where that leaves any, else the file's.
function compactPromptOf(config: HomeConfig, decoded: Record<string, unknown>): string | undefined {
  const file = compactPromptFile(config, decoded[COMPACT_PROMPT_FILE_KEY] as string | undefined);
  const prompt = decoded[COMPACT_PROMPT_KEY];
  const trimmed = typeof prompt === "string" ? trimWhiteSpace(prompt) : "";

  return trimmed === "" ? file : trimmed;
}

// One entry of `responses_api_metadata`, a string already, as Codex's loader bounds it (`validate_extra_metadata`):
// the pair where the turn metadata takes it, nothing for a key Codex owns and once accepted, which it filters out
// (the client session header kept as ordinary metadata), nor for the acknowledgement key it removes.
function metadataEntry(sets: string, key: string, value: string): [string, string] | undefined {
  if (Buffer.byteLength(key) > METADATA_KEY_BYTES || !METADATA_KEY_SHAPE.test(key)) {
    throw new Error(
      `${sets}.${JSON.stringify(key)}; Codex reads keys of at most ${METADATA_KEY_BYTES} bytes opening on a letter, of letters, digits, _, . and -`,
    );
  }
  if (RESERVED_METADATA_KEYS.has(key) && !COMPATIBLE_METADATA_KEYS.has(key)) {
    throw new Error(`${sets}.${key}, a key Codex reserves for the turn metadata it writes itself`);
  }
  if (Buffer.byteLength(value) > METADATA_VALUE_BYTES) {
    throw new Error(
      `${sets}.${key} to a value of ${Buffer.byteLength(value)} bytes; Codex reads at most ${METADATA_VALUE_BYTES}`,
    );
  }

  const dropped =
    (RESERVED_METADATA_KEYS.has(key) && key !== CLIENT_SESSION_KEY) || key === MISALIGNMENT_KEY;

  return dropped ? undefined : [key, value];
}

// `responses_api_metadata`, a table of strings already, as Codex's loader bounds it and as the turn metadata takes
// it (`filter_extra_metadata`: the keys Codex owns dropped), in key order, as the `BTreeMap` holds it.
function metadataOf(
  config: ConfigFile,
  decoded: Record<string, unknown>,
): readonly (readonly [string, string])[] {
  const metadata = decoded[METADATA_KEY];
  if (!isPlainObject(metadata)) return [];

  const entries = Object.entries(metadata as Record<string, string>);
  const sets = `${config.fileOf(METADATA_KEY)} sets ${METADATA_KEY}`;
  if (entries.length > METADATA_ENTRIES) {
    throw new Error(
      `${sets} with ${entries.length} entries; Codex reads at most ${METADATA_ENTRIES}`,
    );
  }

  const kept = entries.flatMap(([key, value]) => {
    const entry = metadataEntry(sets, key, value);

    return entry === undefined ? [] : [entry];
  });

  return sortBy(kept, [([key]) => key]);
}

// The keys Codex refuses to load, the tables naming a run outside the process, the tables this module does not
// encode, and the keys whose request the derivation has no copy of, each refused by name with the measured effect;
// then the measured tables' sub-keys.
function checkKeys(config: ConfigFile, decoded: Record<string, unknown>): void {
  const table = config.table ?? {};
  if (table[PROFILE_KEY] !== undefined) {
    throw new Error(
      `${config.fileOf(PROFILE_KEY)} sets ${PROFILE_KEY} = ${spelled(table[PROFILE_KEY])}; Codex ${CODEX_VERSION} refuses the legacy profile key and exits before any turn (use --profile with a <name>.config.toml), so no request is sent`,
    );
  }

  const run = externalRunOf(table, config.fileOf);
  if (run !== undefined) throw new ExternalRunError(run);

  for (const [key, effect] of Object.entries({ ...UNENCODED_TABLES, ...REFUSED_KEYS })) {
    if (table[key] === undefined) continue;

    throw new Error(`${config.fileOf(key)} sets ${key}; ${effect}`);
  }
  for (const [key, refusal] of Object.entries(TOP_SWITCHES)) {
    if (decoded[key] !== undefined) checkSwitch(config.fileOf(key), key, decoded[key], refusal);
  }

  checkTable(config, TOOLS_KEY, TOOLS_TABLE);
  checkTable(config, AGENTS_KEY, AGENTS_TABLE);
  checkTable(config, MEMORIES_KEY, MEMORIES_TABLE);
}

/**
 * What the home's config.toml alone decides, read before any other key and any layer: whether it exists, and the
 * two keys the loader reads off the layers below the project ones (`merged_so_far`,
 * `project_root_markers_from_config`); the rest of the home is read merged with the layers, as the loader reads it.
 *
 * @throws {Error} a value Codex's loader refuses in either key, named with the key and what Codex reads
 */
export function homeDiscovery(config: HomeConfig): HomeDiscovery {
  const markers = decodedShape(config, ROOT_MARKERS_KEY);

  return {
    present: config.table !== undefined,
    rootMarkers: Array.isArray(markers) ? (markers as string[]) : DEFAULT_ROOT_MARKERS,
    projects: checkedProjects(config),
  };
}

// config.toml as Codex's loader reads it, whole and before any record is restored or any turn is chosen, since a
// value the loader refuses stops the resume however the record would settle it and whatever turn was asked: the
// home's file alone, or the home's under its trusted layers' keys (`layeredSettings`), under what the home alone
// decided. A run table refuses as `ExternalRunError`; a key the loader refuses or one no fenced run measured
// refuses named with the key, the file whose value won it, and what Codex reads or sends.
export function configuredSettings(
  config: HomeConfig,
  discovery: HomeDiscovery,
): ConfiguredSettings {
  const decoded = decodedShapes(config);
  checkKeys(config, decoded);
  checkScope(config);
  const skills = skillsTable(config);
  const developer = decoded[DEVELOPER_INSTRUCTIONS_KEY];

  return {
    ...discovery,
    path: config.path,
    effort: configuredEffort(config),
    summary: configuredLevel(config, SUMMARY_KEY, SUMMARY_LEVELS),
    verbosity: configuredLevel(config, VERBOSITY_KEY, VERBOSITY_LEVELS),
    tier: configuredTier(config),
    features: featureSwitches(config),
    budget: configuredBudget(config) ?? BigInt(PROJECT_DOC_BUDGET),
    threadLimit: threadLimitOf(config),
    limit: integer(config, AUTO_COMPACT_KEY),
    window: integer(config, CONTEXT_WINDOW_KEY),
    developerInstructions:
      typeof developer === "string" && developer !== "" ? developer : undefined,
    environment: configuredSwitch(decoded, ENVIRONMENT_KEY, true),
    environmentTime: configuredSwitch(decoded, ENVIRONMENT_TIME_KEY, true),
    collaborationSection: configuredSwitch(decoded, COLLABORATION_KEY, true),
    personality:
      typeof decoded[PERSONALITY_KEY] === "string"
        ? { value: decoded[PERSONALITY_KEY], file: config.fileOf(PERSONALITY_KEY) }
        : undefined,
    skillsListing: skills.listing,
    skillsBudget: skills.budget,
    compactPrompt: compactPromptOf(config, decoded),
    metadata: metadataOf(config, decoded),
  };
}
