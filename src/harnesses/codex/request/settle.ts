// What settles a resumed thread's request beside its history: the compaction limit config.toml sets and the turn it
// decides against the count Codex seeds from the rollout, and the request settings the thread's last owned settings
// record and the home's config.toml settle, each rendered into the live body as a fenced run measured Codex sends it.
import type { TrajectoryWithSteps } from "../../../atif/document/records.ts";
import type { Profile } from "../../../profile/store/records.ts";
import { isJsonObject, type JsonObject, type JsonValue } from "../../../shared/json.ts";
import type { Turn } from "../../contract/records/records.ts";
import {
  CONTEXT_WINDOW_KEY,
  type ConfiguredSettings,
  type FeatureSwitches,
  FLEX_TIER,
  PERSONALITY_KEY,
  type PersonalitySetting,
  PRIORITY_TIER,
  SKILLS_BUDGET_KEY,
  SKILLS_KEY,
  spelled,
  TIER_KEY,
  type TierSetting,
} from "../config/settings.ts";
import {
  AUTO_COMPACT_TOKEN_LIMIT,
  COMPACTION_TURN_TEXT,
  type ContextLine,
  type StepExtension,
} from "../harness/records.ts";
import type { UnreportedItems } from "../resumed/replay.ts";
import {
  type CollaborationSelection,
  type LaidSettings,
  type SettingsLine,
  type SettingsRecord,
  settingsLineOf,
} from "../session/snapshot.ts";
import type { PlannedLine } from "../store/plan.ts";
import { extensionOf, THREAD_SETTINGS_APPLIED, usageOf } from "../store/util.ts";
import { type ListingBudget, textTokens } from "./listing.ts";
import type { ItemMetadata, WireShape } from "./wire.ts";

const TOKEN_COUNT = "token_count";

const TOKEN_COUNT_EXEMPLAR = "event_msg.token_count";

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

/** The compaction thresholds config.toml settles: the automatic limit, and the usable window Codex compacts at regardless. */
interface CompactionLimits {
  readonly limit: bigint | undefined;
  readonly window: bigint | undefined;
}

// Where the listing's budget comes from without an override, as the refusal names it.
const WINDOW_BUDGET = "two percent of the context window";

// What `stream_options` carries beside a summary under the built-in provider (`ReasoningSummaryDelivery`).
const SUMMARY_DELIVERY = { reasoning_summary_delivery: "sequential_cutoff" };

const OUTPUT_REPLAY_INCLUDE = "output.encrypted_content";

/** The request as the thread's settings shape it: the live body with each settled key rendered, the shape of its items, and the effort the turn metadata carries, absent for the live body's own. */
export interface SettledRequest {
  readonly wire: JsonObject;
  readonly shape: WireShape;
  readonly effort: string | undefined;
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
  laid: LaidSettings,
  profile: Profile,
  retainedReasoning: readonly string[],
): ResumeState {
  const fresh = exemplarCount(profile);
  let counted: Counted | undefined;
  const readings: SettingsReadings = { record: undefined, selection: undefined, foreign: false };
  for (const planned of lines.toReversed()) {
    if (planned.kind === "context") {
      counted ??= eventOf(planned.line);
      const settings = settingsLineOf(planned.line, owners, laid);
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
    source: `the thread's last settings record (${THREAD_SETTINGS_APPLIED}) names ${TIER_KEY} = ${spelled(record.tier)}`,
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
