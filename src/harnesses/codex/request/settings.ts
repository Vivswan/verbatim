// What settles a resumed thread's request beside its history: the compaction limit config.toml sets and the turn it
// decides against the count Codex seeds from the rollout, and the request settings the thread's last owned settings
// record and the home's config.toml settle, each rendered into the live body as a fenced run measured Codex sends it.
import { dirname, isAbsolute, join, normalize, resolve, sep } from "node:path";
import { Result, Schema, SchemaIssue } from "effect";
import {
  cloneDeep,
  isPlainObject,
  isString,
  mapValues,
  mergeWith,
  pick,
  sortBy,
  trimEnd,
  trimStart,
} from "es-toolkit";
import { stringify as losslessStringify } from "lossless-json";
import { parse as parseToml, TomlError } from "smol-toml";
import type { TrajectoryWithSteps } from "../../../atif/document/records.ts";
import type { Profile } from "../../../profile/store/records.ts";
import { isDirectorySync } from "../../../shared/fs.ts";
import { isJsonObject, type JsonObject, type JsonValue } from "../../../shared/json.ts";
import { type ExternalRun, ExternalRunError } from "../../contract/harness/harness.ts";
import type { HomePath, HomeRoot, Placement, Roots, Turn } from "../../contract/records/records.ts";
import { fencedView, resolvePath } from "../../contract/view/resolve.ts";
import { valueAt } from "../../contract/walk/paths.ts";
import { strictText } from "../harness/files.ts";
import {
  AUTO_COMPACT_TOKEN_LIMIT,
  CODEX_VERSION,
  COMPACTION_TURN_TEXT,
  type ContextLine,
  type StepExtension,
} from "../harness/records.ts";
import type { UnreportedItems } from "../resumed/replay.ts";
import type { PlannedLine } from "../store/plan.ts";
import {
  extensionOf,
  lacksRequired,
  SETTINGS_REQUIRED,
  trimWhiteSpace,
  usageOf,
  uuidSpelled,
} from "../store/util.ts";
import { type ListingBudget, textTokens } from "./listing.ts";
import type { ItemMetadata, WireShape } from "./wire.ts";

export const CONFIG_FILE = "config.toml";

const TOKEN_COUNT = "token_count";

const TOKEN_COUNT_EXEMPLAR = "event_msg.token_count";

// The key at the top level of config.toml, as the launcher writes it; a profile's layer is not read, and a trusted
// project's layer for the keys `layeredSettings` applies and the tables naming a run outside the process.
const AUTO_COMPACT_KEY = "model_auto_compact_token_limit";

const CONTEXT_WINDOW_KEY = "model_context_window";

// `effective_context_window_percent`: 95 on every catalog entry and on the fallback model (`model_info.rs`).
const USABLE_WINDOW_PERCENT = 95;

/** What a token_count event's info says: the count, whether that count already holds the retained reasoning, and the usable context window of the model that wrote it. */
interface Counted {
  readonly total: number;
  readonly includesReasoning: boolean;
  readonly window: number | undefined;
}

/** What the resume runs on: the context Codex counts, the model's catalog window, and the thread's last owned settings record. */
export interface ResumeState {
  /** The count Codex seeds its token info from, the retained reasoning added where the event does not hold it. */
  readonly count: number;

  /** The usable window of the model's catalog entry, as the profile's token_count exemplar names it (`model_context_window`: `usable_context_window`, `turn_context.rs`), the probe having run under no override. */
  readonly catalogWindow: number | undefined;

  /** The thread's last owned `thread_settings_applied` record among those the rollout reader decodes. */
  readonly record: SettingsRecord | undefined;

  /** The collaboration selection of the last decoded record naming the thread's own id; an unattributed record counts for `record` alone. */
  readonly selection: CollaborationSelection | undefined;
}

/** What Codex counts before the turn's input against the asked model (`get_total_token_usage`, `compactionLimits`): the context, the automatic limit, and the usable window. */
export interface CountedContext {
  readonly count: bigint;
  readonly limit: bigint | undefined;
  readonly window: bigint | undefined;
}

/**
 * A settings record as the request reads it (`ThreadSettingsSnapshot`): the summary, one of its four levels, and
 * the tier as spelled, each absent where the record sets none.
 */
export interface SettingsRecord {
  /** `reasoning_summary`, one of its four levels. */
  readonly summary: string | undefined;

  /** `service_tier` as spelled. */
  readonly tier: string | undefined;

  /** `personality`, one of Codex's three names, which a resume assigns over config.toml's (`thread_processor.rs`). */
  readonly personality: string | undefined;
}

/** The collaboration mode a settings record selects (`collaboration_mode.mode`) and the developer instructions it saves with it, which a resume restores from the record naming the thread's own id (`resumed_thread_settings`). */
export interface CollaborationSelection {
  readonly mode: string | undefined;
  readonly instructions: string | undefined;
}

/** A settings record as the reader decodes it, the selection beside the model settings. */
interface DecodedRecord extends SettingsRecord {
  readonly selection: CollaborationSelection | undefined;
}

/** A config.toml as the derive reads it: its table, and the file a refusal at a key path names, the one whose value won that path. */
interface ConfigFile {
  /** The table, absent for a home with no config.toml. */
  readonly table: Record<string, unknown> | undefined;

  /** The file the value at `key`, or at a sub-key under it, came from, as the harness names it. */
  readonly fileOf: (key: string, ...within: readonly string[]) => string;
}

/** A project layer's config.toml as the loader loads it, trusted or not (`discover_project_layers`): a missing file is an empty table. */
export interface ProjectLayer extends ConfigFile {
  readonly table: Record<string, unknown>;
}

/** The home's config.toml as read once per derivation, or the same under the trusted layers' measured keys once `layeredSettings` laid them over it. */
export interface HomeConfig extends ConfigFile {
  /** The config.toml under the harness home, read or not; the launcher lays its forwarded keys there. */
  readonly path: string;

  /** The placement: the user home a path's leading `~` expands against (`dirs::home_dir`: HOME, which the fence sets to it), and the workspace whose files the tree holds. */
  readonly placement: Placement;
}

/** What the home's config.toml alone decides, before any layer (`merged_so_far` in `load_config_layers_state`, the user layer before any project one): whether it exists, the root markers the walk stops at, and the `projects` table that trusts a layer. */
export interface HomeDiscovery {
  /** Whether the home holds a config.toml at all; one without ran under the launcher's config alone. */
  readonly present: boolean;

  /** `project_root_markers` as the loader reads them: the names a directory holds to be the project root (`.git` where the key is absent), none disabling the walk above the workspace (`agents_md.rs`, `host_roots.rs`). */
  readonly rootMarkers: readonly string[];

  /** The `projects` table, validated, absent where the key is. */
  readonly projects: ProjectsTable | undefined;
}

/** The compaction thresholds config.toml settles: the automatic limit, and the usable window Codex compacts at regardless. */
interface CompactionLimits {
  readonly limit: bigint | undefined;
  readonly window: bigint | undefined;
}

// The scope config.toml may give the limit: `total` is the one modelled; `body_after_prefix` charges the body past
// the window's prefill, a baseline Codex keeps in its own state (`auto_compact_window_snapshot`), so it refuses.
const SCOPE_KEY = "model_auto_compact_token_limit_scope";

const SETTINGS_EVENT = "thread_settings_applied";

const PROFILE_KEY = "profile";

const PROJECT_DOC_KEY = "project_doc_max_bytes";

const PROJECTS_KEY = "projects";

/** A project's trust as the `projects` table marks it (`TrustLevel`); an untrusted one loads no project document. */
export type TrustLevel = "trusted" | "untrusted";

const TRUST_LEVELS: readonly TrustLevel[] = ["trusted", "untrusted"];

/** The `projects` table as Codex's loader reads it: each entry's `trust_level` under the entry's key, absent where the entry sets none. */
export type ProjectsTable = ReadonlyMap<string, TrustLevel | undefined>;

// The fields of a `thread_settings_applied` line whose decoding the rollout reader can fail on (`Err(_) => continue`
// in `rollout/src/list.rs`, the line then skipped): `ThreadSettingsSnapshot`'s required fields but `cwd` and
// `model_provider_id`, which the writer supplies on every line it writes (`movedSettings`), `model` a string, its
// typed optional ones (`ReasoningEffort` parses any string but an empty one, `ReasoningSummary` its four levels,
// `service_tier` any string), and `thread_id`, a UUID in any of the four spellings Codex parses (`ThreadId`). A
// required field at null fails as a missing one does, and `disabled_plugin_ids` fails where present and no list of
// strings (a `Vec<String>` with a default); the four structured fields' inner shapes are not checked.
const RECORD_REQUIRED = SETTINGS_REQUIRED.filter(
  (key) => key !== "cwd" && key !== "model_provider_id",
);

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

const SKILLS_KEY = "skills";

const SKILLS_LISTING_KEY = "include_instructions";

const SKILLS_LAYOUT_KEY = "catalog_layout";

const SKILLS_BUDGET_KEY = "max_context_tokens";

const SKILLS_BUNDLED_KEY = "bundled";

// Where the listing's budget comes from without an override, as the refusal names it.
const WINDOW_BUDGET = "two percent of the context window";

// The most `skills.max_context_tokens` buys (`MAX_CONFIGURED_SKILL_METADATA_TOKEN_BUDGET`, `ext/skills/src/render.rs`).
const SKILLS_BUDGET_CAP = 10_000n;

const ROOT_MARKERS_KEY = "project_root_markers";

const DEVELOPER_INSTRUCTIONS_KEY = "developer_instructions";

// Codex's default project root marker (`DEFAULT_PROJECT_ROOT_MARKERS`, `config/src/project_root_markers.rs`).
const DEFAULT_ROOT_MARKERS = [".git"];

// `personality`: friendly and pragmatic move nothing in the request (measured); none strips a section of the
// instructions, which no fenced run measured (`refuseStrippedPersonality`).
const PERSONALITY_KEY = "personality";
const PERSONALITY = Schema.Literals(["none", "friendly", "pragmatic"]);
const isPersonality = Schema.is(PERSONALITY);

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

const TIER_KEY = "service_tier";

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
const LAYER_KEYS: ReadonlySet<string> = new Set([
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
const LAYER_TABLE_KEYS: Readonly<Record<string, readonly string[]>> = {
  [SKILLS_KEY]: [SKILLS_LISTING_KEY],
};

// The launcher's own keys of the fence's config.toml (`laidConfig` in launch.ts) a trusted layer can still set,
// which Codex merges over the launcher's: `web_search` (the hosted search tool follows the merged value where the
// model's route carries one, `resolve_web_search_mode`) and `analytics`; its other keys are on the layer denylist.
// Each refuses by name in a layer, unmeasured there.
const LAUNCHER_LAYER_KEYS = ["web_search", "analytics"];

// The launcher's `model`, which its `--model` masks in every layer (measured): a layer's is read for its shape
// alone, since Codex deserializes the merged value as a string before the flag applies (`config_toml.rs`).
const MODEL_KEY = "model";

// The levels Codex sends as given (`resolve_reasoning_effort`); `ultra`, `persistent` and a custom string each
// refuse by name, `configuredEffort` saying why.
const EFFORT_LEVELS = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];

const SUMMARY_LEVELS = ["auto", "concise", "detailed", "none"];

const VERBOSITY_LEVELS = ["low", "medium", "high"];

// The tier spellings that reach the wire (`get_service_tier`, `service_tier_for_request`): config.toml's `fast` is
// loaded as `priority`, a record carries the request value, and `default`, `ultrafast` under its switch off, and
// any other string send none; `priority` goes only where the catalog entry lists it, so it refuses by name.
const PRIORITY_TIER = "priority";

const FLEX_TIER = "flex";

const FAST_TIER = "fast";

// What `stream_options` carries beside a summary under the built-in provider (`ReasoningSummaryDelivery`).
const SUMMARY_DELIVERY = { reasoning_summary_delivery: "sequential_cutoff" };

const OUTPUT_REPLAY_INCLUDE = "output.encrypted_content";

/** The `[features]` switches that shape the request, each as the home's config.toml leaves it. */
interface FeatureSwitches {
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

/** The request as the thread's settings shape it: the live body with each settled key rendered, the shape of its items, and the effort the turn metadata carries, absent for the live body's own. */
export interface SettledRequest {
  readonly wire: JsonObject;
  readonly shape: WireShape;
  readonly effort: string | undefined;
}

/** A tier as the request spells it (`fast` loaded as `priority`), and the words naming the file and spelling that set it, which a refusal of `priority` opens with. */
interface TierSetting {
  readonly value: string;
  readonly source: string;
}

/** `personality` as written, and the file that set it, which a refusal of `none` names. */
interface PersonalitySetting {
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

// What a token_count event with info reports; nothing for any other line or an event with null info.
function countedBy(info: JsonValue | undefined): Counted | undefined {
  if (!isJsonObject(info) || !isJsonObject(info.last_token_usage)) return undefined;

  const total = info.last_token_usage.total_tokens;
  if (typeof total !== "number") return undefined;

  const window = info.model_context_window;

  return {
    total,
    includesReasoning: info.last_usage_includes_reasoning === true,
    window: typeof window === "number" ? window : undefined,
  };
}

// The event a kept line carries, as Codex reads it.
function eventOf(line: ContextLine): Counted | undefined {
  if (line.type !== "event_msg" || line.payload.type !== TOKEN_COUNT) return undefined;

  return countedBy((line.payload as unknown as JsonObject).info);
}

// Codex's token estimate for retained encrypted reasoning (`estimate_reasoning_length`, then
// `approx_tokens_from_byte_count`): three quarters of the encoded length less 650 bytes, four bytes a token.
function reasoningTokens(encoded: string): number {
  const bytes = Math.max(Math.floor((Buffer.byteLength(encoded) * 3) / 4) - 650, 0);

  return Math.floor((bytes + 3) / 4);
}

// The retained reasoning Codex adds to a count that does not hold it (`get_total_token_usage`): the encrypted
// contents the replay read before the restored history's last instruction boundary (replay.ts
// `retainedReasoningOf`), each estimated as Codex estimates it. Codex also stops at
// `last_server_reported_usage_item_count`, the items its last usage covered, a count the derivation does not read
// (GAPS `compaction`).
function retainedReasoningTokens(encrypted: readonly string[]): number {
  return encrypted.reduce((tokens, content) => tokens + reasoningTokens(content), 0);
}

// An optional string field of a record as serde decodes it: absent or null is none, a string is itself, anything
// else fails the line.
function optionalString(settings: JsonObject, key: string): { ok: boolean; value?: string } {
  const value = settings[key];
  if (value === undefined || value === null) return { ok: true };

  return typeof value === "string" ? { ok: true, value } : { ok: false };
}

// The record a `thread_settings_applied` line carries where the rollout reader decodes the line; nothing for one it
// skips, which leaves the record before it standing.
function decodedRecord(payload: JsonObject): DecodedRecord | undefined {
  const settings = payload.thread_settings;
  if (!isJsonObject(settings)) return undefined;
  if (lacksRequired(settings, RECORD_REQUIRED)) return undefined;
  if (typeof settings.model !== "string") return undefined;
  const plugins = settings.disabled_plugin_ids;
  if (plugins !== undefined && !(Array.isArray(plugins) && plugins.every(isString)))
    return undefined;

  const thread = payload.thread_id;
  if (thread !== undefined && thread !== null && uuidSpelled(thread) === undefined)
    return undefined;

  const effort = optionalString(settings, "reasoning_effort");
  const summary = optionalString(settings, "reasoning_summary");
  const tier = optionalString(settings, TIER_KEY);
  const personality = optionalString(settings, PERSONALITY_KEY);
  if (!effort.ok || effort.value === "" || !summary.ok || !tier.ok || !personality.ok) {
    return undefined;
  }
  if (summary.value !== undefined && !SUMMARY_LEVELS.includes(summary.value)) return undefined;
  // `Option<Personality>`: a name outside the enum fails serde, and Codex skips the line.
  if (personality.value !== undefined && !isPersonality(personality.value)) return undefined;

  return {
    summary: summary.value,
    tier: tier.value,
    personality: personality.value,
    selection: selectionOf(settings.collaboration_mode),
  };
}

// The selection a record's `collaboration_mode` object carries: its mode, and the developer instructions saved
// in its settings where they are a non-empty text; none where the object is not one.
function selectionOf(mode: JsonValue | undefined): CollaborationSelection | undefined {
  if (!isJsonObject(mode)) return undefined;

  const saved = isJsonObject(mode.settings) ? mode.settings.developer_instructions : undefined;

  return {
    mode: typeof mode.mode === "string" ? mode.mode : undefined,
    instructions: typeof saved === "string" && saved !== "" ? saved : undefined,
  };
}

/** A `thread_settings_applied` line as the resume reads it: the record Codex decodes, and whose it is. */
interface SettingsLine {
  readonly record: DecodedRecord;
  /** The thread's own (its id, or the one the kept rollout was recorded under, which the writer renames to the thread's: `settleIdentity`), another thread's, or none named. */
  readonly owner: "own" | "other" | "none";
}

/** The settings readings the resume's backward scan collects. */
interface SettingsReadings {
  record: SettingsRecord | undefined;
  selection: CollaborationSelection | undefined;
  /** Whether another thread's record was passed, after which one naming no thread counts for nothing. */
  foreign: boolean;
}

// One settings line's part, newest first: `latest_persisted_model_settings` takes the newest own record, or one
// naming no thread before any other thread's; `resumed_thread_settings` the newest own record alone.
function noteSettings(settings: SettingsLine, readings: SettingsReadings): void {
  if (settings.owner === "other") readings.foreign = true;
  if (settings.owner === "own" || (settings.owner === "none" && !readings.foreign)) {
    readings.record ??= settings.record;
  }
  if (settings.owner === "own") readings.selection ??= settings.record.selection;
}

// The record a context line carries where it is a settings event Codex decodes; nothing for any other line.
function recordOf(line: ContextLine): DecodedRecord | undefined {
  if (line.type !== "event_msg" || line.payload.type !== SETTINGS_EVENT) return undefined;

  return decodedRecord(line.payload as unknown as JsonObject);
}

/**
 * Whether `line` is a settings event Codex decodes once the writer has supplied its cwd and provider, whatever
 * thread it names: the startup backfill then reads the thread's provider off it (GAPS `model-provider`).
 */
export function recordsProvider(line: ContextLine): boolean {
  return recordOf(line) !== undefined;
}

// The settings event a context line is, decoded as the reader decodes it, with its owner, ids compared in their one
// spelling; nothing for any other line, or for one Codex's deserialize fails, which its loaders skip whole.
function settingsLineOf(line: ContextLine, owners: readonly string[]): SettingsLine | undefined {
  const record = recordOf(line);
  if (record === undefined) return undefined;

  const payload = line.payload as unknown as JsonObject;
  const thread = uuidSpelled(payload.thread_id);
  if (thread === undefined) return { record, owner: "none" };

  return { record, owner: owners.some((owner) => uuidSpelled(owner) === thread) ? "own" : "other" };
}

// What Codex reads back from the lines it loads on resume (`loadedOnResume`), in the writer's own line order
// (`planLines`): the count it seeds its token info from (`last_token_info_from_rollout`: the last token_count event
// with info, a kept event at its place, the event the writer adds after each fresh response's usage record carrying
// that response's usage under the profile's exemplar info, a kept response's usage record counting for nothing of
// itself, zero where no event is loaded) with the retained reasoning of the restored history added where that count
// does not hold it (`get_total_token_usage`); the model settings record (`latest_persisted_model_settings`: the
// newest own record, or one naming no thread before any other thread's); and the collaboration selection
// (`resumed_thread_settings`: the newest own record alone). All are read backward through the same order.
export function resumeState(
  trajectory: TrajectoryWithSteps,
  lines: readonly PlannedLine[],
  owners: readonly string[],
  profile: Profile,
  retainedReasoning: readonly string[],
): ResumeState {
  const fresh = exemplarCount(profile);
  let counted: Counted | undefined;
  const readings: SettingsReadings = { record: undefined, selection: undefined, foreign: false };
  for (const planned of lines.toReversed()) {
    if (planned.kind === "context") {
      counted ??= eventOf(planned.line);
      const settings = settingsLineOf(planned.line, owners);
      if (settings !== undefined) noteSettings(settings, readings);
      continue;
    }
    if (planned.kind !== "usage" || counted !== undefined) continue;

    const step = trajectory.steps[planned.step];
    if (step !== undefined && extensionOf<StepExtension>(step)?.usage === undefined) {
      counted = {
        total: usageOf(step).total_tokens,
        includesReasoning: fresh?.includesReasoning === true,
        window: undefined,
      };
    }
  }
  // No event seeds no token info: the count is the retained reasoning alone (`get_total_token_usage` with none).
  const { total, includesReasoning } = counted ?? { total: 0, includesReasoning: false };

  return {
    count: total + (includesReasoning ? 0 : retainedReasoningTokens(retainedReasoning)),
    // A kept event's window is its own run's, a past override included; the current one is the catalog's, which
    // the exemplar names.
    catalogWindow: fresh?.window,
    record: readings.record,
    selection: readings.selection,
  };
}

/**
 * Refuses by name the personality that strips the Personality section from the instructions Codex renders and
 * hashes (`strip_personality_section`, model_info.rs), which no fenced run measured: the thread's own record
 * assigns its personality over config.toml's whatever the model override (`thread_processor.rs`), none included.
 *
 * @throws {Error} `none` in the last owned record, or in config.toml where no record stands
 */
export function refuseStrippedPersonality(
  configured: ConfiguredSettings,
  record: SettingsRecord | undefined,
): void {
  const source =
    record === undefined ? strippingFile(configured.personality) : strippingRecord(record);
  if (source === undefined) return;

  throw new Error(
    `${source} sets ${PERSONALITY_KEY} = "none"; Codex strips the Personality section from the model's instructions before rendering and hashing them, which no fenced run measured, so use --live`,
  );
}

// The file whose `personality = "none"` strips the section, the home's or a trusted layer's; nothing for another level or none.
function strippingFile(personality: PersonalitySetting | undefined): string | undefined {
  return personality?.value === "none" ? personality.file : undefined;
}

// The record naming the stripping personality; nothing for another level or none.
function strippingRecord(record: SettingsRecord): string | undefined {
  return record.personality === "none"
    ? "the thread's last settings record (thread_settings_applied)"
    : undefined;
}

// What the profile's token_count exemplar reports, the probe having run under no override.
function exemplarCount(profile: Profile): Counted | undefined {
  const exemplar = profile.exemplars[TOKEN_COUNT_EXEMPLAR];

  return countedBy(isJsonObject(exemplar?.payload) ? exemplar.payload.info : undefined);
}

/** The usable window of the model's catalog entry as the profile's exemplar names it (`model_context_window` of its token_count event: `usable_context_window`), nothing where it names none. */
export function catalogWindow(profile: Profile): number | undefined {
  return exemplarCount(profile)?.window;
}

// Two percent of a context window in tokens, at least one (`skill_metadata_budget` in `ext/skills/src/render.rs`).
function twoPercent(window: bigint): bigint {
  const budget = (window * 2n) / 100n;

  return budget < 1n ? 1n : budget;
}

/**
 * The token budget Codex renders the skills listing under (`skill_metadata_budget`): `skills.max_context_tokens`
 * where set (capped at 10000), else two percent of the model's resolved context window, config.toml's
 * `model_context_window` where set (one past the catalog's refused with the compaction thresholds), else the
 * catalog entry's, which the profile's exemplar names by its usable 95 percent.
 *
 * @throws {Error} no window above zero known: Codex then sizes the listing by its own character budget
 * (`DEFAULT_SKILL_METADATA_CHAR_BUDGET`), which no fenced run measured
 */
export function skillsBudget(
  configured: ConfiguredSettings,
  catalog: number | undefined,
): ListingBudget {
  if (configured.skillsBudget !== undefined) {
    return { tokens: configured.skillsBudget, source: `${SKILLS_KEY}.${SKILLS_BUDGET_KEY}` };
  }
  if (configured.window !== undefined && configured.window > 0n) {
    return { tokens: twoPercent(configured.window), source: WINDOW_BUDGET };
  }
  if (configured.window === undefined && catalog !== undefined) {
    // The smallest window whose 95 percent, truncated, is the usable one. Two windows share a usable count only
    // as a multiple of 20 and the one after it, between which no multiple of 50 lies, so both give this budget.
    return { tokens: twoPercent((BigInt(catalog) * 100n + 94n) / 95n), source: WINDOW_BUDGET };
  }

  const known =
    configured.window === undefined
      ? `${configured.path} sets no ${CONTEXT_WINDOW_KEY} and the profile's token_count exemplar names no model_context_window`
      : `${configured.path} sets ${CONTEXT_WINDOW_KEY} to ${configured.window}`;
  throw new Error(
    `${known}; Codex then sizes the skills listing by an 8000-character budget of its own, which no fenced run measured, so set ${CONTEXT_WINDOW_KEY} or use --live`,
  );
}

// A config value spelled for a refusal: as JSON, an integer as its digits at the root and nested alike (the parser
// hands integers as bigint, which lossless-json writes as numbers).
function spelled(value: unknown): string {
  return losslessStringify(value) ?? String(value);
}

/**
 * config.toml as TOML, its integers kept apart from its floats (`integersAsBigInt`: Codex's `Option<i64>` keys refuse
 * `10000.0`), for the derivation and the launcher alike.
 *
 * @throws {Error} a file Codex itself could not load, refused by its path and the parse position alone, since the
 * parser quotes the file's lines in its message and a config.toml can hold private values
 */
export function parsedConfig(path: string, text: string): Record<string, unknown> {
  try {
    return parseToml(text, { integersAsBigInt: true });
  } catch (error) {
    const position = error instanceof TomlError ? `:${error.line}:${error.column}` : "";
    throw new Error(`${path}${position} is not TOML`);
  }
}

/**
 * The table config.toml under the harness home holds, as the launcher and the derivation read it, through the one
 * strict read every layer gets (`read_file_text`); absent for a home with none, which has run Codex only under the
 * launcher, whose config every live run writes.
 *
 * @throws {Error} the file is not TOML, by its path and position; a directory at the path, or bytes that are not
 * UTF-8, which stop Codex before any turn
 */
export function homeTable(roots: Roots): Record<string, unknown> | undefined {
  const path = join(roots.home, CONFIG_FILE);
  const text = strictText(path, path);

  return text === undefined ? undefined : parsedConfig(path, text);
}

/** config.toml as the derivation reads it in `placement`, once per derivation; the home's file names every key of its own. */
export function homeConfig(placement: Placement): HomeConfig {
  const path = join(placement.home, CONFIG_FILE);

  return { path, table: homeTable(placement), placement, fileOf: () => path };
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

/**
 * The usable window of a context window Codex is configured with: its 95 percent, bigint division truncating as
 * Codex's `i64` does (`usable_context_window`, protocol/src/openai_models.rs, on the window model_info.rs has
 * applied config.toml's overrides to).
 */
function usableWindow(window: bigint): bigint {
  return (window * BigInt(USABLE_WINDOW_PERCENT)) / 100n;
}

// The thresholds as Codex resolves them (`auto_compact_token_limit`, `usable_context_window` in
// `openai_models.rs`, `context_window_token_status`): the automatic limit is config.toml's
// `model_auto_compact_token_limit` capped at nine tenths of the context window, nine tenths of it alone where no
// limit is set; the usable window is 95 percent of it. The window is config.toml's `model_context_window`, which
// the models manager caps at the catalog entry's maximum (`model_info.rs`), unread here, so one past the catalog's
// own window refuses by name; else the catalog's, whose usable 95 percent the profile's exemplar names, nine
// tenths of it being eighteen nineteenths of that (exact where the window is a multiple of 20, every entry's;
// measured at 0.179.0 on gpt-6.3-astra: 244800 drew the compaction, 244799 the turn; at 0.180.0 the estimates
// `askedTurn` adds move that boundary). A home with no config.toml ran under the launcher's alone, whose config
// sets the limit the live run writes for it, the window staying the catalog's.
function compactionLimits(
  configured: ConfiguredSettings,
  catalog: number | undefined,
): CompactionLimits {
  const usable = catalog === undefined ? undefined : BigInt(catalog);
  if (!configured.present) return { limit: BigInt(AUTO_COMPACT_TOKEN_LIMIT), window: usable };

  const { limit, window } = configured;
  if (window !== undefined && usable !== undefined && window * 95n > usable * 100n) {
    throw new Error(
      `${configured.path} sets ${CONTEXT_WINDOW_KEY} to ${window}, past the model's catalog window; Codex caps it at the model's maximum, which no profile carries, so use --live`,
    );
  }

  // bigint division truncates toward zero, as Codex's `i64` division does.
  let capped: bigint | undefined;
  if (window !== undefined) capped = (window * 9n) / 10n;
  else if (usable !== undefined) capped = (usable * 18n) / 19n;
  if (capped === undefined) return { limit, window: undefined };

  return {
    limit: limit === undefined || limit > capped ? capped : limit,
    window: window === undefined ? usable : usableWindow(window),
  };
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

/** The context Codex counts before the turn's input (`get_total_token_usage`: the seeded count with the unreported items' estimate) and the asked model's thresholds, what `askedTurn` and the previous-model compaction check (resumed/switch.ts) judge on. */
export function countedContext(
  resumed: ResumeState,
  configured: ConfiguredSettings,
  unreported: UnreportedItems,
): CountedContext {
  const { limit, window } = compactionLimits(configured, resumed.catalogWindow);

  return { count: BigInt(resumed.count) + unreported.tokens, limit, window };
}

// The turn Codex runs for the one asked: a compaction once the context it counts, the unreported items' estimate
// and the asked text's added (`pending_tokens` in `turn.rs`), reaches a threshold, whatever turn was asked
// (`run_pre_sampling_compact`, `input_reaches_limit` and `token_limit_reached` of `context_window_token_status`
// in `session/context_window.rs`, before the input is recorded); else the turn, a compact one as the plain user
// turn of its text, which is the text estimated for it. Where config.toml leaves both thresholds to the catalog
// and the profile's exemplar names no window, a user turn passes the judgment (the skills listing then refuses by
// name, `skillsBudget`), and a compact turn, asking for what cannot be judged, refuses. The keys were validated
// with the rest of config.toml before any turn was chosen (`configuredSettings`).
export function askedTurn(
  turn: Turn,
  context: CountedContext,
  configured: ConfiguredSettings,
  unreported: UnreportedItems,
): Turn {
  const { limit, window } = context;
  if (limit === undefined && window === undefined) {
    if (turn.type === "user") return turn;

    throw new Error(
      `${configured.path} sets neither model_auto_compact_token_limit nor model_context_window and the profile's token_count exemplar names no model_context_window; ` +
        `Codex takes the limit from its catalog, which the derivation cannot read, so set a key or use --live`,
    );
  }

  const text = turn.type === "user" ? turn.text : COMPACTION_TURN_TEXT;
  const pending = unreported.countsPendingInput ? textTokens(text) : 0n;
  const count = context.count + pending;
  const due = (limit !== undefined && count >= limit) || (window !== undefined && count >= window);
  if (due) return { type: "compact" };

  return turn.type === "compact" ? { type: "user", text: COMPACTION_TURN_TEXT } : turn;
}

// The reasoning the live body carries, as a record.
function reasoningOf(wire: JsonObject): JsonObject {
  return isJsonObject(wire.reasoning) ? wire.reasoning : {};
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
function configuredSettings(config: HomeConfig, discovery: HomeDiscovery): ConfiguredSettings {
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

/** One key of the trusted layers' merged table the derive refuses: the key's path in the table, and why, the words after `sets <path>`. */
interface LayerRefusal {
  readonly at: readonly [string, ...string[]];
  readonly why: string;
}

// Why one key of the trusted layers' merged table refuses, nothing where it passes: a measured key passes to the
// merged table (`sanitize_project_config` has stripped the denylist before); a measured table passes where its
// sub-keys are the measured ones, a value that is no table left to the merged check; `model` is read as the loader
// reads it, a string, before the launcher's `--model` masks it; a launcher key a layer can reach, a forwarded key
// no fenced run measured through a layer, and every other key, which reaches the fence whole where the home's
// unforwarded keys do not, refuse by name.
function layerRefusal(key: string, value: unknown): LayerRefusal | undefined {
  if (LAYER_KEYS.has(key)) return undefined;

  const measured = LAYER_TABLE_KEYS[key];
  if (measured !== undefined) {
    if (!isPlainObject(value)) return undefined;

    const unmeasured = Object.keys(value).find((name) => !measured.includes(name));

    return unmeasured === undefined
      ? undefined
      : {
          at: [key, unmeasured],
          why: "in a project layer, which no fenced run measured there (the home's config.toml alone was), so use --live",
        };
  }
  if (key === MODEL_KEY) {
    return typeof value === "string"
      ? undefined
      : { at: [key], why: `to ${spelled(value)}; Codex reads a string there` };
  }
  if (LAUNCHER_LAYER_KEYS.includes(key)) {
    return {
      at: [key],
      why: `in a project layer, over the launcher's own ${key}, which no fenced run measured, so use --live`,
    };
  }
  if (FORWARDED_KEYS.includes(key)) {
    return {
      at: [key],
      why: "in a project layer, which no fenced run measured there (the home's config.toml alone was), so use --live",
    };
  }

  return {
    at: [key],
    why: `in a project layer, which reaches the fence with the tree where the home's ${key} is not forwarded, unmeasured, so use --live`,
  };
}

// What a layer's value at a key becomes when folded over the table below it (`merge_toml_values_at_path` in
// config/src/merge.rs): two tables are left to the library, which merges them key by key; any other pair takes the
// layer's value whole, a table or an array copied so no later fold writes into a layer's own table. Left to
// itself the library would merge a table's keys onto an array below it, the array standing where Codex reads the
// table.
function takenFromAbove(under: unknown, over: unknown): unknown {
  if (isPlainObject(over) && isPlainObject(under)) return undefined;

  return isPlainObject(over) || Array.isArray(over) ? cloneDeep(over) : over;
}

// One layer folded over the table below it as the loader folds a layer over the table so far
// (`merge_toml_values`): `below` is written to and returned, so it is always a copy of this module's own.
function foldLayer(
  below: Record<string, unknown>,
  above: Record<string, unknown>,
): Record<string, unknown> {
  return mergeWith(below, above, takenFromAbove);
}

// The file the value at a key path of `above` folded over `below` came from: `above`'s where it sets the path, else
// `below`'s.
function fileOfLayered(
  below: ConfigFile,
  above: ProjectLayer,
): (key: string, ...within: readonly string[]) => string {
  return (key, ...within) =>
    valueAt(above.table, [key, ...within]) === undefined
      ? below.fileOf(key, ...within)
      : above.fileOf(key, ...within);
}

// The layers folded in the loader's order over `base`, the project root's first, each key path named by the highest
// layer that sets it, else as `base` names it.
function foldedLayers(base: ProjectLayer, layers: readonly ProjectLayer[]): ProjectLayer {
  return layers.reduce<ProjectLayer>(
    (below, layer) => ({
      table: foldLayer(below.table, layer.table),
      fileOf: fileOfLayered(below, layer),
    }),
    base,
  );
}

// The layers' own fold, over an empty table; nothing with no layer. The key judgment reads it: what the layers set,
// apart from the home.
function mergedLayer(layers: readonly ProjectLayer[]): ProjectLayer | undefined {
  const [first] = layers;

  return first === undefined
    ? undefined
    : foldedLayers({ table: {}, fileOf: first.fileOf }, layers);
}

/** The trusted project layers as the loader stacks them: each in the loader's order, the project root's first, and their fold over an empty table, computed once for the run check and the settings alike. */
export interface LayerStack<L extends ProjectLayer = ProjectLayer> {
  readonly layers: readonly L[];
  readonly merged: ProjectLayer | undefined;
}

/** `layers` as a stack, their fold computed once. */
export function layerStack<L extends ProjectLayer>(layers: readonly L[]): LayerStack<L> {
  return { layers, merged: mergedLayer(layers) };
}

// The trusted layers' merged keys as the loader reads them: each judged by `layerRefusal`, a refusal naming the
// file that set the key path highest.
function checkLayerKeys(layer: ProjectLayer): void {
  for (const [key, value] of Object.entries(layer.table)) {
    const refused = layerRefusal(key, value);
    if (refused === undefined) continue;

    throw new Error(`${layer.fileOf(...refused.at)} sets ${refused.at.join(".")} ${refused.why}`);
  }
}

/**
 * config.toml as Codex's loader reads it under the trusted project layers, in the loader's order
 * (`load_config_layers_state`, config/src/loader/mod.rs: the user layer, then the project layers, the project
 * root's first and the workspace's last): the layers' own fold judged by the value that won, the home's table folded
 * through each layer in that order (`effective_config`, config/src/state.rs: two tables merge key by key, any other
 * pair takes the layer's value whole, as Codex's merge does), and the result validated whole as the home's alone is,
 * so a value the derive refuses in the home or in a lower layer stands only where no higher layer sets the key.
 *
 * @param discovery - what the home alone decides, read once by `homeDiscovery`
 * @param stack - the trusted layers as `trustedLayers` loads them, none where the fence would hold none
 * @throws {ExternalRunError} the home's file names an MCP server, a hook, or a plugin
 * @throws {Error} a key Codex's loader refuses, one no fenced run measured in the home, or one no fenced run
 * measured through a layer, named with the file whose value won it
 */
export function layeredSettings(
  config: HomeConfig,
  discovery: HomeDiscovery,
  stack: LayerStack,
): ConfiguredSettings {
  if (stack.merged === undefined) return configuredSettings(config, discovery);

  // The home's own run tables refuse first, as `ExternalRunError`, whatever a layer sets.
  const homeRun = externalRunOf(config.table ?? {}, config.fileOf);
  if (homeRun !== undefined) throw new ExternalRunError(homeRun);

  // The layers' keys are judged once, as the loader deserializes the merged table alone (`effective_config`): a
  // lower layer's value Codex could not read stands only where no higher layer sets the key.
  checkLayerKeys(stack.merged);
  const effective = foldedLayers(
    { table: cloneDeep(config.table ?? {}), fileOf: config.fileOf },
    stack.layers,
  );

  return configuredSettings(
    { ...config, table: effective.table, fileOf: effective.fileOf },
    discovery,
  );
}

// The summary: the record's where the thread has one (`restore_summary` takes the record's whole, a record without
// the key leaving the catalog's default the live body shows), else config.toml's. Measured against a `-c` flag too:
// the record wins, since `exec` passes no summary among the request's overrides.
function settledSummary(
  configured: string | undefined,
  record: SettingsRecord | undefined,
): string | undefined {
  return record === undefined ? configured : record.summary;
}

// The tier as the request spells it: the record's whole where the thread has one (`restore_service_tier`; a record
// without the key sends none, config.toml's passed over), else config.toml's. `flex` is sent for every model
// (`supports_service_tier`); `priority` where the catalog entry lists the tier, which no profile carries, so it
// refuses by name; `default`, a record's `fast`, `ultrafast` and any other spelling send none. Null is none,
// absent the live body's own.
function settledTier(
  configured: ConfiguredSettings,
  record: SettingsRecord | undefined,
): string | null | undefined {
  if (record === undefined) {
    return configured.tier === undefined ? undefined : wireTier(configured.tier);
  }
  if (record.tier === undefined) return null;

  return wireTier({
    value: record.tier,
    source: `the thread's last settings record (${SETTINGS_EVENT}) names ${TIER_KEY} = ${spelled(record.tier)}`,
  });
}

// The tier the request carries for a settled one: `flex` as given, `priority` refused, any other none.
function wireTier(tier: TierSetting): string | null {
  if (tier.value === FLEX_TIER) return tier.value;
  if (tier.value !== PRIORITY_TIER) return null;

  throw new Error(
    `${tier.source}; Codex sends priority where the model's catalog entry lists the tier (service_tiers), which no profile carries, so set service_tier to flex or default, or use --live`,
  );
}

/** The values the thread settles, each absent where the live body's own stands; a null tier is none. */
interface SettledValues {
  /** The effort in effect; null is none, an effort Codex leaves out of the body. */
  readonly effort: string | null | undefined;
  readonly summary: string | undefined;
  readonly verbosity: string | undefined;
  readonly tier: string | null | undefined;
  readonly features: FeatureSwitches;
}

// The reasoning as Codex renders it (`build_reasoning`): the settled effort, and a summary of `none` leaving the
// object without one, the object itself staying.
function renderedReasoning(wire: JsonObject, values: SettledValues): JsonObject {
  const reasoning: Record<string, JsonValue> = { ...reasoningOf(wire) };
  if (values.effort === null) delete reasoning.effort;
  else if (values.effort !== undefined) reasoning.effort = values.effort;
  if (values.summary === "none") delete reasoning.summary;
  else if (values.summary !== undefined) reasoning.summary = values.summary;

  return reasoning;
}

// The keys the built-in provider alone carries (`build_responses_request_base`): `stream_options` beside a summary
// while its switch is on, and `output.encrypted_content` among `include` while its switch is on.
function builtInKeys(
  wire: JsonObject,
  reasoning: JsonObject,
  features: FeatureSwitches,
): Record<string, JsonValue> {
  const keys: Record<string, JsonValue> = {};
  if (reasoning.summary !== undefined && features.concurrentSummaries) {
    keys.stream_options = SUMMARY_DELIVERY;
  }

  const include = (Array.isArray(wire.include) ? wire.include : []).filter(
    (entry) => entry !== OUTPUT_REPLAY_INCLUDE,
  );
  if (features.tokenReplay) keys.include = [...include, OUTPUT_REPLAY_INCLUDE];
  else if (wire.include !== undefined) keys.include = include;

  return keys;
}

// The live body with the settled keys as Codex renders them: a verbosity lands only where the body carries
// `text.verbosity`, the model supporting one (`create_text_param_for_request`); a null tier is none.
function renderedBody(wire: JsonObject, values: SettledValues, builtIn: boolean): JsonObject {
  const { stream_options: _streamOptions, ...body } = wire;
  const reasoning = renderedReasoning(wire, values);
  const rendered: Record<string, JsonValue> = builtIn
    ? { ...body, ...builtInKeys(wire, reasoning, values.features) }
    : { ...wire };
  if (wire.reasoning !== undefined || Object.keys(reasoning).length > 0) {
    rendered.reasoning = reasoning;
  }
  if (
    values.verbosity !== undefined &&
    isJsonObject(wire.text) &&
    wire.text.verbosity !== undefined
  ) {
    rendered.text = { ...wire.text, verbosity: values.verbosity };
  }
  if (values.tier === null) delete rendered.service_tier;
  else if (values.tier !== undefined) rendered.service_tier = values.tier;

  return rendered;
}

// The items' shape under the settings: no effort update at all with its switch off (the stored ones go too,
// `build_responses_request_base`), else the live one carrying the settled effort; no element metadata with the
// kinds switched off.
function settledShape(
  shape: WireShape,
  effort: string | null | undefined,
  features: FeatureSwitches,
): WireShape {
  const metadata: ItemMetadata = features.itemKinds ? shape.metadata : "none";
  const live = shape.effortUpdate;
  if (!features.effortUpdate || live === undefined) {
    return { ...shape, effortUpdate: undefined, metadata };
  }

  const effortUpdate =
    effort === undefined || effort === null
      ? live
      : { ...live, reasoning: { ...reasoningOf(live), effort } };

  return { ...shape, effortUpdate, metadata };
}

/**
 * The request as the thread's settings shape it, by the precedence Codex applies on a resume naming the model (the
 * launcher's `exec resume --model`), each measured in the fence on 0.179.0: the effort is config.toml's over the
 * catalog's default, a saved one never restored; the summary and the service tier are the thread's last owned
 * settings record's whole, else config.toml's; the verbosity is config.toml's alone; the `[features]` switches
 * shape the effort update, the passthrough kinds, `stream_options` and `include`.
 *
 * @param configured - config.toml as `configuredSettings` read it
 * @param record - the thread's last owned settings record, from `resumeState`
 * @param wire - the profile's live body of the turn's kind, as measured under the launcher's own config
 * @param shape - the items' shape read off the live body
 * @param builtIn - whether the profile was built under the built-in provider, which alone carries the passthrough,
 * `stream_options` and the replay member of `include`
 * @param effort - the effort in effect where the thread's settings do not decide it (the previous model's compaction,
 * by `with_model`'s rule): a string sent, null left out of the body; config.toml's by default
 * @throws {Error} a `priority` tier, which the model's catalog entry decides
 */
export function settleRequest(
  configured: ConfiguredSettings,
  record: SettingsRecord | undefined,
  wire: JsonObject,
  shape: WireShape,
  builtIn: boolean,
  effort: string | null | undefined = configured.effort,
): SettledRequest {
  const values: SettledValues = {
    effort,
    summary: settledSummary(configured.summary, record),
    verbosity: configured.verbosity,
    tier: settledTier(configured, record),
    features: configured.features,
  };

  return {
    wire: renderedBody(wire, values, builtIn),
    shape: settledShape(shape, values.effort, configured.features),
    effort: values.effort ?? undefined,
  };
}
