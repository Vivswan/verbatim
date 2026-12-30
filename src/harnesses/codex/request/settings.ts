// What settles a resumed thread's request beside its history: the compaction limit config.toml sets and the turn it
// decides against the count Codex seeds from the rollout, and the request settings the thread's last owned settings
// record and the home's config.toml settle, each rendered into the live body as a fenced run measured Codex sends it.
import { join } from "node:path";
import { isPlainObject, mapValues, pick } from "es-toolkit";
import { stringify as losslessStringify } from "lossless-json";
import { parse as parseToml, TomlError } from "smol-toml";
import type { Step, TrajectoryWithSteps } from "../../../atif/document/records.ts";
import type { Profile } from "../../../profile/store/records.ts";
import { isJsonObject, type JsonObject, type JsonValue } from "../../../shared/json.ts";
import type { Turn } from "../../contract/records.ts";
import {
  AUTO_COMPACT_TOKEN_LIMIT,
  COMPACTION_TURN_TEXT,
  type ContextLine,
  type StepExtension,
} from "../harness/records.ts";
import type { PlannedLine } from "../store/plan.ts";
import {
  extensionOf,
  lacksRequired,
  SETTINGS_REQUIRED,
  usageOf,
  uuidSpelled,
} from "../store/util.ts";
import { fileText } from "./files.ts";
import type { ItemMetadata, WireShape } from "./passthrough.ts";

export const CONFIG_FILE = "config.toml";

const TOKEN_COUNT = "token_count";

const TOKEN_COUNT_EXEMPLAR = "event_msg.token_count";

// The key at the top level of config.toml, as the launcher writes it; a profile's or a project's layer is not read.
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

// The user-role fragments Codex tells by their markers (`matches_marked_text` in `context-fragments`: the trimmed
// text opens with the first and closes with the second, case apart): the AGENTS.md block (`user_instructions.rs`),
// the environment context (`environment.rs`), and the notice of an aborted turn (`turn_aborted.rs`). The other
// matchers of `CONTEXTUAL_USER_FRAGMENT_MATCHERS` (`contextual_user_message.rs`) are under GAPS `reconstruction`.
const CONTEXTUAL_USER_MARKERS: readonly (readonly [string, string])[] = [
  ["# AGENTS.md instructions", "</INSTRUCTIONS>"],
  ["<environment_context>", "</environment_context>"],
  ["<turn_aborted>", "</turn_aborted>"],
];

/** What the resume runs on: the context Codex counts, the model's catalog window, and the thread's last owned settings record. */
export interface ResumeState {
  /** The count Codex seeds its token info from, the retained reasoning added where the event does not hold it. */
  readonly count: number;

  /** The usable window of the model's catalog entry, as the profile's token_count exemplar names it (`model_context_window`: `usable_context_window`, `turn_context.rs`), the probe having run under no override. */
  readonly catalogWindow: number | undefined;

  /** The thread's last owned `thread_settings_applied` record among those the rollout reader decodes. */
  readonly record: SettingsRecord | undefined;
}

/**
 * A settings record as the request reads it (`ThreadSettingsSnapshot`): the summary, one of its four levels, and
 * the tier as spelled, each absent where the record sets none.
 */
export interface SettingsRecord {
  readonly summary: string | undefined;
  readonly tier: string | undefined;
}

/** A home's config.toml as read once per derivation: its path, and its table where the file exists. */
export interface HomeConfig {
  readonly path: string;
  readonly table: Record<string, unknown> | undefined;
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

// A project's trust as the `projects` table marks it (`TrustLevel`); an untrusted one loads no project document.
type TrustLevel = "trusted" | "untrusted";

const TRUST_LEVELS: readonly TrustLevel[] = ["trusted", "untrusted"];

/** The `projects` table as Codex's loader reads it: each entry's `trust_level` under the entry's key, absent where the entry sets none. */
type ProjectsTable = ReadonlyMap<string, TrustLevel | undefined>;

// The fields of a `thread_settings_applied` line whose decoding the rollout reader can fail on (`Err(_) => continue`
// in `rollout/src/list.rs`, the line then skipped): `ThreadSettingsSnapshot`'s required fields but `cwd` and
// `model_provider_id`, which the writer supplies on every line it writes (`movedSettings`), `model` a string, its
// typed optional ones (`ReasoningEffort` parses any string but an empty one, `ReasoningSummary` its four levels,
// `service_tier` any string), and `thread_id`, a UUID in any of the four spellings Codex parses (`ThreadId`). The
// shapes of the four structured fields, and `disabled_plugin_ids` at null, are not checked.
const RECORD_REQUIRED = SETTINGS_REQUIRED.filter(
  (key) => key !== "cwd" && key !== "model_provider_id",
);

// Codex's default `project_doc_max_bytes` (`config.rs`).
const PROJECT_DOC_BUDGET = 32_768;

// The top-level keys of 0.179.0's config.toml (`ConfigToml`, `config/src/config_toml.rs`) that shape the request
// (the instructions and prompt blocks, the tools, the model or its catalog, the compaction text) and no fenced run
// measured: one in the home's config.toml refuses by name. The launcher's own keys, the keys read in this module,
// and the keys that reach no request (UI, storage, auth, the sandbox the launcher's flags override) pass; GAPS lists
// every key by group.
const UNMEASURED_KEYS = [
  "instructions",
  "developer_instructions",
  "model_instructions_file",
  "compact_prompt",
  "experimental_compact_prompt_file",
  "include_permissions_instructions",
  "include_apps_instructions",
  "include_collaboration_mode_instructions",
  "include_environment_context",
  "include_environment_context_time",
  "project_doc_fallback_filenames",
  "project_root_markers",
  "mcp_servers",
  "tools",
  "tool_suggest",
  "code_mode",
  "agents",
  "goals",
  "memories",
  "skills",
  "plugins",
  "marketplaces",
  "apps",
  "hooks",
  "browser_use",
  "computer_use",
  "experimental_use_unified_exec_tool",
  "personality",
  "model_catalog_json",
  "daybreak",
  "model_post_turn_compact_threshold_percent",
  "tool_output_token_limit",
  "responses",
  "responses_api_metadata",
  "orchestrator",
  "cloud",
  "oss_provider",
];

const EFFORT_KEY = "model_reasoning_effort";

const SUMMARY_KEY = "model_reasoning_summary";

const VERBOSITY_KEY = "model_verbosity";

const TIER_KEY = "service_tier";

const FEATURES_KEY = "features";

/**
 * The home's config.toml keys the launcher carries into the fence's: the ones read here, which `configuredSettings`
 * validates as Codex's loader does, and the ones that shape the request unmeasured, which it refuses by name, so a
 * `--live` run meets them as the home has them; every other key reaches no request and stays behind.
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
  ...UNMEASURED_KEYS,
];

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
export interface FeatureSwitches {
  /** `reasoning_effort_override`: the effort update closing the input and the stored ones kept, under the built-in provider for a model taking updates. */
  readonly effortUpdate: boolean;

  /** `content_item_kinds`: each passthrough's element kinds and provenance. */
  readonly itemKinds: boolean;

  /** `concurrent_reasoning_summaries`: `stream_options` beside a summary, under the built-in provider. */
  readonly concurrentSummaries: boolean;

  /** `output_token_replay`: `output.encrypted_content` among `include`, under the built-in provider. */
  readonly tokenReplay: boolean;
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

/** config.toml as Codex's loader reads it, whole and before any turn is chosen: each setting absent where its key is, the tier as the loader spells it, the thresholds as `i64`. */
export interface ConfiguredSettings {
  /** The file's path, which every refusal names. */
  readonly path: string;

  /** Whether the home holds a config.toml at all; one without ran under the launcher's alone. */
  readonly present: boolean;

  readonly effort: string | undefined;

  readonly summary: string | undefined;

  readonly verbosity: string | undefined;

  readonly tier: string | undefined;

  /** `service_tier` as the home spells it (`fast` for a `priority` tier), for the refusal. */
  readonly tierSpelling: unknown;

  readonly features: FeatureSwitches;

  /** `project_doc_max_bytes` as written (`Option<usize>`), the default where the key is absent. */
  readonly budget: bigint;

  /** `model_auto_compact_token_limit` as written, absent where the key is. */
  readonly limit: bigint | undefined;

  /** `model_context_window` as written, absent where the key is. */
  readonly window: bigint | undefined;

  /** The `projects` table, validated, absent where the key is. */
  readonly projects: ProjectsTable | undefined;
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

/** Whether `text`, trimmed, opens and closes on the markers, case aside, as Codex recognizes a contextual fragment. */
export function matchesMarked(text: string, [open, close]: readonly [string, string]): boolean {
  const trimmed = text.trim();

  return (
    trimmed.slice(0, open.length).toLowerCase() === open.toLowerCase() &&
    trimmed.slice(-close.length).toLowerCase() === close.toLowerCase()
  );
}

// Whether a step's message is a user turn boundary as Codex counts one (`is_user_turn_boundary`): a user message
// no part of whose text is a contextual fragment (`is_contextual_user_message_content` excludes the whole message
// at one, read from the text whatever its retention), an empty one included.
export function isUserTurn(step: Step): boolean {
  return (
    step.source === "user" &&
    step.compaction === undefined &&
    !(step.content ?? []).some(
      (part) =>
        part.type === "text" &&
        CONTEXTUAL_USER_MARKERS.some((markers) => matchesMarked(part.text, markers)),
    )
  );
}

// The retained reasoning Codex adds to a count that does not hold it (`get_non_last_reasoning_items_tokens`): every
// reasoning item with encrypted content before the last user turn boundary of the history it resumes, which is the
// steps after the last compaction up to the last user turn (`isUserTurn`); a reasoning item a compaction's
// replacement history carried is outside this reading, a recorded difference for the replay port. The content is
// the step's reasoning part's signature, which the writer writes as the item's `encrypted_content`.
function retainedReasoningTokens(trajectory: TrajectoryWithSteps): number {
  const steps = trajectory.steps;
  const lastCompaction = steps.findLastIndex((step) => step.compaction !== undefined);
  const resumed = steps.slice(lastCompaction + 1);
  const boundary = resumed.findLastIndex(isUserTurn);
  if (boundary === -1) return 0;

  let tokens = 0;
  for (const step of resumed.slice(0, boundary)) {
    for (const part of step.content ?? []) {
      if (part.type === "reasoning" && typeof part.reasoning?.signature === "string") {
        tokens += reasoningTokens(part.reasoning.signature);
      }
    }
  }

  return tokens;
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
function decodedRecord(payload: JsonObject): SettingsRecord | undefined {
  const settings = payload.thread_settings;
  if (!isJsonObject(settings)) return undefined;
  if (lacksRequired(settings, RECORD_REQUIRED)) return undefined;
  if (typeof settings.model !== "string") return undefined;

  const thread = payload.thread_id;
  if (thread !== undefined && thread !== null && threadOf(thread) === undefined) return undefined;

  const effort = optionalString(settings, "reasoning_effort");
  const summary = optionalString(settings, "reasoning_summary");
  const tier = optionalString(settings, TIER_KEY);
  if (!effort.ok || effort.value === "" || !summary.ok || !tier.ok) return undefined;
  if (summary.value !== undefined && !SUMMARY_LEVELS.includes(summary.value)) return undefined;

  return { summary: summary.value, tier: tier.value };
}

// A thread id as Codex's parser reads it, in the one spelling ids are compared in; nothing for a text that is none.
function threadOf(value: JsonValue): string | undefined {
  return typeof value === "string" ? uuidSpelled(value) : undefined;
}

// The settings a `thread_settings_applied` line records where the reader decodes it and it is one of `owners`' (the
// thread's id, and the id the kept rollout was recorded under, which the writer renames to the thread's:
// `settleIdentity`), ids compared in their one spelling; an event naming another thread is noted, since one naming
// no thread counts only before any such (`latest_persisted_model_settings`).
function ownedSettings(
  line: ContextLine,
  owners: readonly string[],
  crossed: { foreign: boolean },
): SettingsRecord | undefined {
  if (line.type !== "event_msg" || line.payload.type !== SETTINGS_EVENT) return undefined;

  const payload = line.payload as unknown as JsonObject;
  const record = decodedRecord(payload);
  if (record === undefined) return undefined;

  const thread = payload.thread_id === undefined ? undefined : threadOf(payload.thread_id);
  if (thread !== undefined) {
    if (owners.some((owner) => uuidSpelled(owner) === thread)) return record;
    crossed.foreign = true;

    return undefined;
  }

  return crossed.foreign ? undefined : record;
}

// What Codex reads back from the rollout as written, in the writer's own line order (`planLines`): the count it
// seeds its token info from (`last_token_info_from_rollout`: the last token_count event with info, a kept event at
// its place, the event the writer adds after each fresh response's usage record carrying that response's usage under
// the profile's exemplar info, a kept response's usage record counting for nothing of itself, zero where no event is
// written) with the retained reasoning added where that count does not hold it (`get_total_token_usage`), and the
// thread's last owned settings record. Both are read backward through the same order, the newest first.
export function resumeState(
  trajectory: TrajectoryWithSteps,
  lines: readonly PlannedLine[],
  owners: readonly string[],
  profile: Profile,
): ResumeState {
  const fresh = exemplarCount(profile);
  let counted: Counted | undefined;
  let record: SettingsRecord | undefined;
  const crossed = { foreign: false };
  for (const planned of lines.toReversed()) {
    if (planned.kind === "context") {
      counted ??= eventOf(planned.line);
      record ??= ownedSettings(planned.line, owners, crossed);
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
    count: total + (includesReasoning ? 0 : retainedReasoningTokens(trajectory)),
    // A kept event's window is its own run's, a past override included; the current one is the catalog's, which
    // the exemplar names.
    catalogWindow: fresh?.window,
    record,
  };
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
 * The token budget Codex renders the skills listing under (`skill_metadata_budget`): two percent of the model's
 * resolved context window, config.toml's `model_context_window` where set (one past the catalog's refused with the
 * compaction thresholds), else the catalog entry's, which the profile's exemplar names by its usable 95 percent.
 * The `[skills]` table's own override refuses with the table.
 *
 * @throws {Error} no window above zero known: Codex then sizes the listing by its own character budget
 * (`DEFAULT_SKILL_METADATA_CHAR_BUDGET`), which no fenced run measured
 */
export function skillsBudget(configured: ConfiguredSettings, catalog: number | undefined): bigint {
  if (configured.window !== undefined && configured.window > 0n)
    return twoPercent(configured.window);
  if (configured.window === undefined && catalog !== undefined) {
    // The smallest window whose 95 percent, truncated, is the usable one. Two windows share a usable count only
    // as a multiple of 20 and the one after it, between which no multiple of 50 lies, so both give this budget.
    return twoPercent((BigInt(catalog) * 100n + 94n) / 95n);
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

// A home with no config.toml has run Codex only under the launcher, whose config every live run writes.
export function homeConfig(home: string): HomeConfig {
  const path = join(home, CONFIG_FILE);
  const text = fileText(path);

  return { path, table: text === undefined ? undefined : parsedConfig(path, text) };
}

// An integer under `key` of config.toml, nothing where the key is absent; a float, a string, or a count outside
// `i64` is refused, as Codex's loader refuses it (zero and a negative count load, and the count compares
// inclusively against them; one past the safe integers stays a bigint until the cap or the comparison resolves it).
function integer(config: HomeConfig, key: string): bigint | undefined {
  const value = config.table?.[key];
  if (value === undefined) return undefined;
  if (typeof value !== "bigint" || value < -(2n ** 63n) || value >= 2n ** 63n) {
    throw new Error(
      `${config.path} sets ${key} to ${spelled(value)}; Codex reads an integer there`,
    );
  }

  return value;
}

// The thresholds as Codex resolves them (`auto_compact_token_limit`, `usable_context_window` in
// `openai_models.rs`, `context_window_token_status`): the automatic limit is config.toml's
// `model_auto_compact_token_limit` capped at nine tenths of the context window, nine tenths of it alone where no
// limit is set; the usable window is 95 percent of it. The window is config.toml's `model_context_window`, which
// the models manager caps at the catalog entry's maximum (`model_info.rs`), unread here, so one past the catalog's
// own window refuses by name; else the catalog's, whose usable 95 percent the profile's exemplar names, nine
// tenths of it being eighteen nineteenths of that (exact where the window is a multiple of 20, every entry's;
// measured on gpt-6.3-astra: 244800 drew the compaction, 244799 the turn). A home with no config.toml ran under
// the launcher's alone, whose config sets the limit the live run writes for it.
function compactionLimits(
  configured: ConfiguredSettings,
  catalog: number | undefined,
): CompactionLimits {
  if (!configured.present) return { limit: BigInt(AUTO_COMPACT_TOKEN_LIMIT), window: undefined };

  const { limit, window } = configured;
  const usable = catalog === undefined ? undefined : BigInt(catalog);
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
    window: window === undefined ? usable : (window * BigInt(USABLE_WINDOW_PERCENT)) / 100n,
  };
}

function checkScope(config: HomeConfig): void {
  const scope = config.table?.[SCOPE_KEY];
  if (scope === undefined || scope === "total") return;
  if (scope === "body_after_prefix") {
    throw new Error(
      `${config.path} sets ${SCOPE_KEY} = "body_after_prefix"; Codex then counts the body past the window's prefill (context_window_token_status), a baseline the derivation has no copy of`,
    );
  }

  throw new Error(
    `${config.path} sets ${SCOPE_KEY} to ${spelled(scope)}; Codex reads total or body_after_prefix there`,
  );
}

// The turn Codex runs for the one asked: a compaction once the context it counts reaches a threshold, whatever
// turn was asked (`run_pre_sampling_compact` in `turn.rs`, `token_limit_reached` of `context_window_token_status`
// in `session/context_window.rs`, before the input is recorded); else the turn, a compact one as the plain user
// turn of its text. Where config.toml leaves both thresholds to the catalog and the profile's exemplar names no
// window, a user turn passes the judgment (the skills listing then refuses by name, `skillsBudget`), and a compact
// turn, asking for what cannot be judged, refuses. The keys
// were validated with the rest of config.toml before any turn was chosen (`configuredSettings`).
export function askedTurn(turn: Turn, resumed: ResumeState, configured: ConfiguredSettings): Turn {
  const { limit, window } = compactionLimits(configured, resumed.catalogWindow);
  if (limit === undefined && window === undefined) {
    if (turn.type === "user") return turn;

    throw new Error(
      `${configured.path} sets neither model_auto_compact_token_limit nor model_context_window and the profile's token_count exemplar names no model_context_window; ` +
        `Codex takes the limit from its catalog, which the derivation cannot read, so set a key or use --live`,
    );
  }

  const count = BigInt(resumed.count);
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
  config: HomeConfig,
  key: string,
  levels: readonly string[],
): string | undefined {
  const value = config.table?.[key];
  if (value === undefined) return undefined;
  if (typeof value === "string" && levels.includes(value)) return value;

  throw new Error(
    `${config.path} sets ${key} to ${spelled(value)}; Codex reads one of ${levels.join(", ")} there`,
  );
}

// The effort config.toml sets, which a resume naming the model takes over any saved one (`has_model_resume_override`
// restores none). A level outside the ones sent as given refuses by what Codex does with it
// (`resolve_reasoning_effort`, `effort_for_configuration_update`): `ultra` against the catalog entry, `persistent`
// renamed, a custom string with no effort update; the body was measured for each, the update item for none.
function configuredEffort(config: HomeConfig): string | undefined {
  const value = config.table?.[EFFORT_KEY];
  if (value === undefined) return undefined;
  if (typeof value === "string" && EFFORT_LEVELS.includes(value)) return value;

  const sets = `${config.path} sets ${EFFORT_KEY} to ${spelled(value)}; `;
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
function configuredTier(config: HomeConfig): string | undefined {
  const value = config.table?.[TIER_KEY];
  if (value === undefined) return undefined;
  if (typeof value !== "string") {
    throw new Error(
      `${config.path} sets ${TIER_KEY} to ${spelled(value)}; Codex reads a string there`,
    );
  }

  return value === FAST_TIER ? PRIORITY_TIER : value;
}

// The `[features]` table's switches, each at its default where the table leaves it; a switch no fenced run
// measured refuses by name, as does a value that is no boolean.
function featureSwitches(config: HomeConfig): FeatureSwitches {
  const features = config.table?.[FEATURES_KEY];
  if (features !== undefined && !isPlainObject(features)) {
    throw new Error(
      `${config.path} sets ${FEATURES_KEY} to ${spelled(features)}; Codex reads a table there`,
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
      `${config.path} sets ${FEATURES_KEY}.${key}, a switch no fenced run measured, so use --live`,
    );
  }

  const switched = (key: string, defaultOn: boolean): boolean => {
    const set = table[key];
    if (set === undefined) return defaultOn;
    if (typeof set === "boolean") return set;

    throw new Error(
      `${config.path} sets ${FEATURES_KEY}.${key} to ${spelled(set)}; Codex reads a boolean there`,
    );
  };
  for (const key of INERT_SWITCHES) switched(key, true);

  return mapValues(SWITCH_KEYS, (entry) => switched(entry.key, entry.defaultOn));
}

// `project_doc_max_bytes` as Codex reads it (`Option<usize>`, `load_project_instructions` in `agents_md.rs`): the
// byte budget across the project documents, zero loading none at all, the default where the key is absent; a
// negative count refuses, and any other stays a bigint until the documents' own lengths bound it.
function projectDocBudget(config: HomeConfig): bigint {
  const value = integer(config, PROJECT_DOC_KEY);
  if (value === undefined) return BigInt(PROJECT_DOC_BUDGET);
  if (value < 0n) {
    throw new Error(
      `${config.path} sets ${PROJECT_DOC_KEY} to ${value}; Codex reads a non-negative integer there`,
    );
  }

  return value;
}

// Whether a value is one of the two trust levels.
function isTrustLevel(value: unknown): value is TrustLevel {
  return typeof value === "string" && (TRUST_LEVELS as readonly string[]).includes(value);
}

// The `projects` table as Codex's loader reads it: a table of tables, each `trust_level` one of the two words.
function checkedProjects(config: HomeConfig): ProjectsTable | undefined {
  const projects = config.table?.[PROJECTS_KEY];
  if (projects === undefined) return undefined;
  if (!isPlainObject(projects)) {
    throw new Error(
      `${config.path} sets ${PROJECTS_KEY} to ${spelled(projects)}; Codex reads a table there`,
    );
  }

  const table = new Map<string, TrustLevel | undefined>();
  for (const [key, entry] of Object.entries(projects as Record<string, unknown>)) {
    if (!isPlainObject(entry)) {
      throw new Error(
        `${config.path} sets ${PROJECTS_KEY}.${JSON.stringify(key)} to ${spelled(entry)}; Codex reads a table there`,
      );
    }

    const level = (entry as Record<string, unknown>).trust_level;
    if (level !== undefined && !isTrustLevel(level)) {
      throw new Error(
        `${config.path} sets ${PROJECTS_KEY}.${JSON.stringify(key)}.trust_level to ${spelled(level)}; Codex reads one of ${TRUST_LEVELS.join(", ")} there`,
      );
    }
    table.set(key, level);
  }

  return table;
}

/**
 * The trust the `projects` table gives the active project (`get_active_project`, `ProjectTrustLookup`): the first
 * of `paths` (the cwd by its canonical and its given spelling, then the repository root by both) the table keys
 * exactly, never an ancestor; nothing where the table names none of them or the entry sets no level.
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

// The keys Codex refuses to load, or whose request no fenced run measured, each refused by name.
function checkKeys(config: HomeConfig): void {
  const table = config.table ?? {};
  if (table[PROFILE_KEY] !== undefined) {
    throw new Error(
      `${config.path} sets ${PROFILE_KEY} = ${spelled(table[PROFILE_KEY])}; Codex 0.179.0 refuses the legacy profile key and exits before any turn (use --profile with a <name>.config.toml), so no request is sent`,
    );
  }

  for (const key of UNMEASURED_KEYS) {
    if (table[key] === undefined) continue;

    throw new Error(
      `${config.path} sets ${key}, which shapes the request and no fenced run measured, so use --live`,
    );
  }
}

/**
 * config.toml as Codex's loader reads it, whole and before any record is restored or any turn is chosen, since a
 * value the loader refuses stops the resume however the record would settle it and whatever turn was asked.
 *
 * @throws {Error} a key Codex's loader refuses or one no fenced run measured, named with the key and what Codex
 * reads or sends
 */
export function configuredSettings(config: HomeConfig): ConfiguredSettings {
  checkKeys(config);
  checkScope(config);

  return {
    path: config.path,
    present: config.table !== undefined,
    effort: configuredEffort(config),
    summary: configuredLevel(config, SUMMARY_KEY, SUMMARY_LEVELS),
    verbosity: configuredLevel(config, VERBOSITY_KEY, VERBOSITY_LEVELS),
    tier: configuredTier(config),
    tierSpelling: config.table?.[TIER_KEY],
    features: featureSwitches(config),
    budget: projectDocBudget(config),
    limit: integer(config, AUTO_COMPACT_KEY),
    window: integer(config, CONTEXT_WINDOW_KEY),
    projects: checkedProjects(config),
  };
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
  const raw = record === undefined ? configured.tier : record.tier;
  if (raw === undefined) return record === undefined ? undefined : null;
  if (raw === FLEX_TIER) return raw;
  if (raw !== PRIORITY_TIER) return null;

  const source =
    record === undefined
      ? `${configured.path} sets ${TIER_KEY} = ${spelled(configured.tierSpelling)}`
      : `the thread's last settings record (${SETTINGS_EVENT}) names ${TIER_KEY} = ${spelled(raw)}`;
  throw new Error(
    `${source}; Codex sends priority where the model's catalog entry lists the tier (service_tiers), which no profile carries, so set service_tier to flex or default, or use --live`,
  );
}

/** The values the thread settles, each absent where the live body's own stands; a null tier is none. */
interface SettledValues {
  readonly effort: string | undefined;
  readonly summary: string | undefined;
  readonly verbosity: string | undefined;
  readonly tier: string | null | undefined;
  readonly features: FeatureSwitches;
}

// The reasoning as Codex renders it (`build_reasoning`): the settled effort, and a summary of `none` leaving the
// object without one, the object itself staying.
function renderedReasoning(wire: JsonObject, values: SettledValues): JsonObject {
  const reasoning: Record<string, JsonValue> = { ...reasoningOf(wire) };
  if (values.effort !== undefined) reasoning.effort = values.effort;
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
  effort: string | undefined,
  features: FeatureSwitches,
): WireShape {
  const metadata: ItemMetadata = features.itemKinds ? shape.metadata : "none";
  const live = shape.effortUpdate;
  if (!features.effortUpdate || live === undefined) {
    return { ...shape, effortUpdate: undefined, metadata };
  }

  const effortUpdate =
    effort === undefined ? live : { ...live, reasoning: { ...reasoningOf(live), effort } };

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
 * @throws {Error} a `priority` tier, which the model's catalog entry decides
 */
export function settleRequest(
  configured: ConfiguredSettings,
  record: SettingsRecord | undefined,
  wire: JsonObject,
  shape: WireShape,
  builtIn: boolean,
): SettledRequest {
  const values: SettledValues = {
    effort: configured.effort,
    summary: settledSummary(configured.summary, record),
    verbosity: configured.verbosity,
    tier: settledTier(configured, record),
    features: configured.features,
  };

  return {
    wire: renderedBody(wire, values, builtIn),
    shape: settledShape(shape, values.effort, configured.features),
    effort: values.effort,
  };
}
