// What settles a resumed thread's request beside its history: the compaction limit config.toml sets and the turn it
// decides against the count Codex seeds from the rollout, and the reasoning and service keys the thread's last owned
// settings record and config.toml settle, each held to the profile's live body by name where no fenced run measured
// its value.
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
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
import { extensionOf, usageOf } from "../store/util.ts";
import { fileText } from "./files.ts";

export const CONFIG_FILE = "config.toml";

const TOKEN_COUNT = "token_count";

const TOKEN_COUNT_EXEMPLAR = "event_msg.token_count";

// The key at the top level of config.toml, as the launcher writes it; a profile's or a project's layer is not read.
const AUTO_COMPACT_KEY = "model_auto_compact_token_limit";

const CONTEXT_WINDOW_KEY = "model_context_window";

// `effective_context_window_percent`: 95 on every catalog entry and on the fallback model (`model_info.rs`).
const USABLE_WINDOW_PERCENT = 95;

/** What a token_count event's info says: the count, and whether that count already holds the retained reasoning. */
interface Counted {
  readonly total: number;
  readonly includesReasoning: boolean;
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

/** What the written rollout tells the resume: the context Codex counts, and the thread's last owned settings record. */
export interface ResumeState {
  readonly count: number;
  readonly record: JsonObject | undefined;
}

/** A home's config.toml as read once per derivation: its path, and its table where the file exists. */
interface HomeConfig {
  readonly path: string;
  readonly table: Record<string, unknown> | undefined;
}

/** The compaction thresholds config.toml settles: the automatic limit, and the usable window Codex compacts at regardless. */
interface CompactionLimits {
  readonly limit: number | undefined;
  readonly window: number | undefined;
}

// The scope config.toml may give the limit: `total` is the one modelled; `body_after_prefix` charges the body past
// the window's prefill, a baseline Codex keeps in its own state (`auto_compact_window_snapshot`), so it refuses.
const SCOPE_KEY = "model_auto_compact_token_limit_scope";

/** One request setting: its config.toml key, its key in the thread's settings record where that record settles it, how Codex spells the settled value on the wire, and where the live body shows it. */
interface RequestSetting {
  readonly key: string;
  readonly recorded?: string;
  readonly sent?: (value: unknown) => unknown;
  readonly place: string;
  readonly shown: (wire: JsonObject) => JsonValue | undefined;
}

/** What settled a setting's value: the value, and the source named for the refusal. */
interface SettledValue {
  readonly value: unknown;
  readonly source: string;
}

const SETTINGS_EVENT = "thread_settings_applied";

// What settles the request's reasoning and service keys on a thread the launcher resumes, which names the model
// (`exec resume --model`, an explicit model override: `has_model_resume_override`, so `merge_persisted_resume_metadata`
// restores no saved effort and `session/mod.rs` takes `config.model_reasoning_effort` over the saved collaboration
// mode): the effort is config.toml's where it sets one, else the catalog's default the live body shows. The
// summary and the service tier are the thread's last owned settings record's whole, which the app-server restores
// over the config unless the request overrides the key (`latest_persisted_model_settings`, `restore_summary`,
// `restore_service_tier`), which `exec resume` never does, so config.toml's count on a thread with no record alone,
// and a record without the key leaves the catalog's default. The verbosity is config.toml's alone
// (`build_reasoning`, `create_text_param_for_request`, `service_tier_for_request` in `client.rs`).
const REQUEST_SETTINGS: readonly RequestSetting[] = [
  {
    key: "model_reasoning_effort",
    place: "reasoning.effort",
    shown: (wire) => reasoningOf(wire).effort,
  },
  {
    key: "model_reasoning_summary",
    recorded: "reasoning_summary",
    place: "reasoning.summary",
    shown: (wire) => reasoningOf(wire).summary ?? "none",
  },
  {
    key: "model_verbosity",
    place: "text.verbosity",
    shown: (wire) => (isJsonObject(wire.text) ? wire.text.verbosity : undefined),
  },
  {
    key: "service_tier",
    recorded: "service_tier",
    sent: sentServiceTier,
    place: "service_tier",
    shown: (wire) => wire.service_tier,
  },
];

/** One of Codex's feature switches the live body was measured under at its default: its key, its default, whether it shapes the request under the built-in provider alone, what of the body it shapes, and whether the body shows that work. */
interface FeatureSwitch {
  readonly key: string;
  readonly defaultOn: boolean;
  readonly builtInOnly?: true;
  readonly shapes: string;
  readonly shown: (wire: JsonObject) => boolean;
}

// The `[features]` switches that shape the request under the built-in provider, each measured at its default
// (`features/src/lib.rs`): `reasoning_effort_override` (the effort update closing the input,
// `reasoning_effort_override_enabled`), `content_item_kinds` (each item's kinds and provenance,
// `prepare_response_items_for_request`), `concurrent_reasoning_summaries` (`stream_options`), on by default; and
// `output_token_replay` (`output.encrypted_content` among `include`, under the built-in provider alone:
// `output_token_replay_enabled && is_openai`), off by default. A home switching one away from its default where
// the body shows the default's work names a request no fenced run measured.
const FEATURE_SWITCHES: readonly FeatureSwitch[] = [
  {
    key: "reasoning_effort_override",
    defaultOn: true,
    shapes: "the configuration_update item closing the input",
    shown: (wire) =>
      (Array.isArray(wire.input) ? wire.input : []).some(
        (item) => isJsonObject(item) && item.type === "configuration_update",
      ),
  },
  {
    key: "content_item_kinds",
    defaultOn: true,
    shapes: "the content_item_kinds of each item's passthrough",
    shown: (wire) =>
      passthroughsOf(wire).some((passthrough) => passthrough.content_item_kinds !== undefined),
  },
  {
    key: "concurrent_reasoning_summaries",
    defaultOn: true,
    shapes: "stream_options.reasoning_summary_delivery",
    shown: (wire) => isJsonObject(wire.stream_options),
  },
  {
    key: "output_token_replay",
    defaultOn: false,
    builtInOnly: true,
    shapes: "output.encrypted_content among include",
    shown: (wire) =>
      Array.isArray(wire.include) && wire.include.includes("output.encrypted_content"),
  },
];

// What a token_count event with info reports; nothing for any other line or an event with null info.
function countedBy(info: JsonValue | undefined): Counted | undefined {
  if (!isJsonObject(info) || !isJsonObject(info.last_token_usage)) return undefined;

  const total = info.last_token_usage.total_tokens;

  return typeof total === "number"
    ? { total, includesReasoning: info.last_usage_includes_reasoning === true }
    : undefined;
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

function matchesMarked(text: string, [open, close]: readonly [string, string]): boolean {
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

// The settings a `thread_settings_applied` line records where it is one of `owners`' (the thread's id, and the id
// the kept rollout was recorded under, which the writer renames to the thread's: `settleIdentity`); an event naming
// another thread is noted, since one naming no thread counts only before any such (`latest_persisted_model_settings`).
function ownedSettings(
  line: ContextLine,
  owners: readonly string[],
  crossed: { foreign: boolean },
): JsonObject | undefined {
  if (line.type !== "event_msg" || line.payload.type !== SETTINGS_EVENT) return undefined;

  const payload = line.payload as unknown as JsonObject;
  const settings = isJsonObject(payload.thread_settings) ? payload.thread_settings : {};
  if (typeof payload.thread_id === "string") {
    if (owners.includes(payload.thread_id)) return settings;
    crossed.foreign = true;

    return undefined;
  }

  return crossed.foreign ? undefined : settings;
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
  const exemplar = profile.exemplars[TOKEN_COUNT_EXEMPLAR];
  const freshInfo = isJsonObject(exemplar?.payload) ? exemplar.payload.info : undefined;
  let counted: Counted | undefined;
  let record: JsonObject | undefined;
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
        includesReasoning: countedBy(freshInfo)?.includesReasoning === true,
      };
    }
  }
  // No event seeds no token info: the count is the retained reasoning alone (`get_total_token_usage` with none).
  const { total, includesReasoning } = counted ?? { total: 0, includesReasoning: false };

  return {
    count: total + (includesReasoning ? 0 : retainedReasoningTokens(trajectory)),
    record,
  };
}

// A config value spelled for a refusal: an integer as its digits, nested in a list or a table too (the parser hands
// integers as bigint, which JSON cannot write of itself), anything else as JSON.
function spelled(value: unknown): string {
  if (typeof value === "bigint") return value.toString();

  return JSON.stringify(value, (_key, entry: unknown) =>
    typeof entry === "bigint" ? JSON.rawJSON(entry.toString()) : entry,
  );
}

// config.toml as TOML, its integers kept apart from its floats (`integersAsBigInt`: Codex's `Option<i64>` keys refuse
// `10000.0`); a file Codex itself could not load is refused by its path and the parse position alone, since the
// parser quotes the file's lines in its message and a config.toml can hold private values.
function configOf(path: string, text: string): Record<string, unknown> {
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

  return { path, table: text === undefined ? undefined : configOf(path, text) };
}

// A positive integer under `key` of config.toml, nothing where the key is absent; a float, a string, or a count past
// the safe integers is refused, as Codex's integer loader refuses it.
function positiveInteger(config: HomeConfig, key: string): number | undefined {
  const value = config.table?.[key];
  if (value === undefined) return undefined;
  if (typeof value !== "bigint" || value <= 0n || value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error(
      `${config.path} sets ${key} to ${spelled(value)}; Codex reads a positive integer there`,
    );
  }

  return Number(value);
}

// The thresholds as Codex resolves them (`auto_compact_token_limit`, `usable_context_window` in
// `openai_models.rs`, `context_window_token_status`): the automatic limit is config.toml's
// `model_auto_compact_token_limit` capped at nine tenths of `model_context_window` where that is set, nine tenths
// of it alone where only the window is; the usable window is `effective_context_window_percent` (95 for every
// catalog entry and the fallback) of the window. A home with no config.toml ran under the launcher's alone, whose
// config sets the limit; where config.toml sets neither key the thresholds come from a catalog the derivation has
// no copy of, as does the catalog's own cap on a configured limit.
function compactionLimits(config: HomeConfig): CompactionLimits {
  if (config.table === undefined) return { limit: AUTO_COMPACT_TOKEN_LIMIT, window: undefined };

  const configured = positiveInteger(config, AUTO_COMPACT_KEY);
  const window = positiveInteger(config, CONTEXT_WINDOW_KEY);
  if (window === undefined) return { limit: configured, window: undefined };

  const capped = Math.floor((window * 9) / 10);

  return {
    limit: configured === undefined ? capped : Math.min(configured, capped),
    window: Math.floor((window * USABLE_WINDOW_PERCENT) / 100),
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
// turn was asked (`run_pre_sampling_compact`, `context_window_token_status`, before the input is recorded); else
// the turn, a compact one as the plain user turn of its text. Where config.toml leaves both thresholds to the
// catalog a user turn is derived plain, and a compact turn, asking for what cannot be judged, refuses.
export function askedTurn(turn: Turn, count: number, config: HomeConfig): Turn {
  checkScope(config);
  const { limit, window } = compactionLimits(config);
  if (limit === undefined && window === undefined) {
    if (turn.type === "user") return turn;

    throw new Error(
      `${config.path} sets neither model_auto_compact_token_limit nor model_context_window; Codex takes the model's own limit from its catalog, which the derivation cannot read, so set a key or use --live`,
    );
  }

  const due = (limit !== undefined && count >= limit) || (window !== undefined && count >= window);
  if (due) return { type: "compact" };

  return turn.type === "compact" ? { type: "user", text: COMPACTION_TURN_TEXT } : turn;
}

// The reasoning the live body carries, as a record.
function reasoningOf(wire: JsonObject): JsonObject {
  return isJsonObject(wire.reasoning) ? wire.reasoning : {};
}

// A configured service tier as the request spells it (`ServiceTier::from_request_value`, `request_value` in
// `config_types.rs`; `service_tier_for_request` in `openai_models.rs`): `fast` and `priority` are `priority` (under
// `fast_mode`, on by default), `flex` is `flex`, `default` is no tier on the wire, anything else as given.
function sentServiceTier(value: unknown): unknown {
  if (value === "fast" || value === "priority") return "priority";

  return value === "default" ? undefined : value;
}

// The value a setting takes on the resumed thread, by the precedence above, and what names it.
function settledValue(
  setting: RequestSetting,
  config: HomeConfig,
  record: JsonObject | undefined,
): SettledValue | undefined {
  const configured = config.table?.[setting.key];
  const fromConfig: SettledValue | undefined =
    configured === undefined
      ? undefined
      : { value: configured, source: `${config.path} sets ${setting.key}` };
  if (setting.recorded === undefined || record === undefined) return fromConfig;

  const recorded = record[setting.recorded];

  return recorded === undefined
    ? undefined
    : {
        value: recorded,
        source: `the thread's last settings record (${SETTINGS_EVENT}) names ${setting.recorded}`,
      };
}

// The passthroughs of a live body's input items.
function passthroughsOf(wire: JsonObject): JsonObject[] {
  const input = Array.isArray(wire.input) ? wire.input : [];

  return input.flatMap((item) => {
    const passthrough = isJsonObject(item)
      ? item.internal_chat_message_metadata_passthrough
      : undefined;

    return isJsonObject(passthrough) ? [passthrough] : [];
  });
}

function checkFeatureSwitches(config: HomeConfig, wire: JsonObject, builtIn: boolean): void {
  const features = config.table?.features;
  if (!isJsonObject(features as JsonValue)) return;

  for (const feature of FEATURE_SWITCHES) {
    const set = (features as Record<string, unknown>)[feature.key];
    if (set === undefined || (feature.builtInOnly && !builtIn)) continue;
    if (typeof set !== "boolean") {
      throw new Error(
        `${config.path} sets features.${feature.key} to ${spelled(set)}; Codex reads a boolean there`,
      );
    }
    // A switch at its default changes nothing; one away from it matters where the body shows the default's work.
    if (set === feature.defaultOn || feature.shown(wire) !== feature.defaultOn) continue;

    const state = feature.defaultOn ? "on" : "off";
    throw new Error(
      `${config.path} sets features.${feature.key} = ${set}, where the profile's live body ${feature.defaultOn ? "carries" : "lacks"} ${feature.shapes}, measured with the switch ${state}; ` +
        "the launcher lays the fence's config.toml whole, so no fenced run measures a turn with it otherwise",
    );
  }
}

// A setting settled to a value other than the live body's names a request no fenced run measured: the launcher lays
// the fence's config.toml whole (`configText`) and seeds no settings record, so neither the build nor a live run
// meets another value, and Codex renders the key from it on every turn.
export function checkRequestSettings(
  config: HomeConfig,
  record: JsonObject | undefined,
  wire: JsonObject,
  builtIn: boolean,
): void {
  checkFeatureSwitches(config, wire, builtIn);
  for (const setting of REQUEST_SETTINGS) {
    const settled = settledValue(setting, config, record);
    if (settled === undefined) continue;

    const sent = setting.sent === undefined ? settled.value : setting.sent(settled.value);
    const shown = setting.shown(wire);
    if (isDeepStrictEqual(sent, shown)) continue;

    const carried = shown === undefined ? "unset" : JSON.stringify(shown);
    throw new Error(
      `${settled.source} = ${spelled(settled.value)}, where the profile's live body carries ${setting.place} ${carried}; ` +
        "the launcher lays the fence's config.toml whole and seeds no settings record, so no fenced run measures a turn under that value",
    );
  }
}
