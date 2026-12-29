// Reads an ATIF v1.0 to v1.8 document into the document the v2 reader produces, by the spec's migration
// reference: one mapping from v1 fields to v2 records, v1 leftovers under the com.harborframework.v1 extension,
// continuation chains concatenated into one trajectory, embedded subagents flattened into sibling trajectories.
// The v1 shapes and their parser, which refuses a malformed document, live in v1-document.ts.
import { isDeepStrictEqual } from "node:util";
import { isJsonObject, type JsonObject, type JsonValue } from "../../shared/json.ts";
import {
  type Action,
  type AgentMetadata,
  ATIF_SCHEMA_VERSION,
  type AtifReadResult,
  type CanonicalAction,
  type CanonicalSubagent,
  type CompactionInfo,
  type ContentPart,
  type EnvironmentDefinition,
  type Extensions,
  type FinalMetrics,
  type Finding,
  type MediaSource,
  type ModelMetadata,
  type OutputContentPart,
  type RuleSlug,
  type Step,
  type StepMetrics,
  type Timestamp,
  type ToolDefinition,
  type Trajectory,
  type TrajectoryWithSteps,
  V1_EXTENSION_NAMESPACE,
  type VcsMetadata,
} from "../document/records.ts";
import {
  floatLiteral,
  isNonNegativeInt64,
  isNonNegativeNumber,
  type Mutable,
} from "../document/util.ts";
import { hydrate } from "../v2/hydrate.ts";
import {
  normalizeV1Timestamp,
  parseV1Document,
  refuse,
  type V1Agent,
  type V1FinalMetrics,
  type V1Metrics,
  type V1Part,
  type V1Ref,
  type V1Result,
  type V1Step,
  type V1ToolCall,
  type V1Trajectory,
} from "./document.ts";

// metrics.extra aliases in precedence order; the first non-negative integer wins.
const CACHE_WRITE_ALIASES = [
  "cache_write_tokens",
  "cache_write_input_tokens",
  "cache_creation_input_tokens",
  "cache_creation_tokens",
];
const REASONING_ALIASES = [
  "reasoning_tokens",
  "reasoning_output_tokens",
  "thoughts_tokens",
  "thoughts",
];
const STANDARD_FUNCTION_KEYS = new Set(["name", "description", "parameters"]);
const MAX_SUBAGENT_DEPTH = 64;
const MAX_CONTINUATION_SEGMENTS = 1024;

type Resolver = (ref: string) => string | undefined;

/** What a v1 read may be told beyond the text. */
export interface V1ReadOptions {
  /** The root's trajectory_id when the document names neither trajectory_id nor session_id. */
  readonly trajectoryId?: string;

  /** The predecessor of an isolated continuation file, which the file itself cannot name. */
  readonly parentTrajectoryId?: string;

  /** The text of a file the document names as a continuation or an external subagent, or undefined. */
  readonly resolve?: Resolver;
}

/**
 * The state of one upgrade; externalChildren maps an external file path and preferred id to the trajectory id
 * the file already got.
 */
interface Upgrade {
  readonly resolve: Resolver | undefined;
  readonly warnings: Finding[];
  readonly usedTrajectoryIds: Set<string>;
  readonly sessionOrder: string[];
  readonly trajectories: TrajectoryWithSteps[];
  readonly externalChildren: Map<string, string>;
}

/**
 * Where an upgraded trajectory sits: its ids and parent link, and the continuation refs and documents on the
 * active chain, so a reference back into it stops the walk.
 */
interface Placement {
  readonly tid: string;
  readonly sessionId: string | undefined;
  readonly omittedSessionId: boolean;
  readonly omittedTrajectoryId: boolean;
  readonly parentTrajectoryId: string | undefined;
  readonly parentReason: string | undefined;
  readonly parentActionId: string | undefined;
  readonly parentStepId: number | undefined;
  readonly activeRefs: ReadonlySet<string>;
  readonly activeDocs: readonly JsonObject[];
}

interface Spawn {
  readonly v1: V1Trajectory;
  readonly placement: Placement;
}

interface Chain {
  readonly segments: readonly V1Trajectory[];
  readonly unresolvedTail: string | undefined;
  readonly refs: ReadonlySet<string>;
  readonly docs: readonly JsonObject[];
}

/** One trajectory being upgraded: the state its steps share while they allocate ids and spawn children. */
interface Frame {
  readonly ctx: Upgrade;
  readonly placement: Placement;
  readonly chain: Chain;
  readonly usedActionIds: Set<string>;
  readonly spawned: Spawn[];
  nextSubIndex: number;
}

interface Segment {
  readonly index: number;
  readonly v1: V1Trajectory;
  readonly embedded: ReadonlyMap<string, { readonly index: number; readonly v1: V1Trajectory }>;
  readonly consumed: Set<number>;
  firstStepId: number | undefined;
}

interface ResolvedRef {
  readonly tid: string | undefined;
  readonly canonical: CanonicalSubagent;
}

/** How a child trajectory hangs off its parent: the lineage reason and the action and step that spawned it. */
interface Link {
  readonly reason: string;
  readonly actionId: string | undefined;
  readonly stepId: number | undefined;
}

/** What makes a step a compaction step, and which unsourced observation results fold into it. */
interface CompactionPlan {
  readonly management: JsonObject | undefined;
  readonly handoff: boolean;
  readonly folded: readonly V1Result[];
}

/** A step's observation results split by whether they name a tool call. */
interface Observations {
  readonly matched: Map<string, V1Result[]>;
  readonly unsourced: readonly V1Result[];
}

type TokenPrefix = "" | "total_";

type TokenField =
  | "input_tokens"
  | "output_tokens"
  | "cache_read_tokens"
  | "cache_write_tokens"
  | "reasoning_tokens";

/** The promoted token fields under their v2 names for the prefix: `input_tokens` or `total_input_tokens`. */
type PromotedTokens<P extends TokenPrefix> = {
  readonly [K in TokenField as `${P}${K}`]?: number;
};

/** A v1 metrics or final_metrics object's three counts and its extra, as the promotion reads them. */
interface V1TokenCounts {
  readonly prompt?: number;
  readonly completion?: number;
  readonly cached?: number;
  readonly extra?: JsonObject;
}

function v1Extension(payload: JsonObject): Extensions | undefined {
  return Object.keys(payload).length === 0 ? undefined : { [V1_EXTENSION_NAMESPACE]: payload };
}

function warn(ctx: Upgrade, rule: RuleSlug, message: string): void {
  ctx.warnings.push({ rule, message });
}

function upgradePart(part: V1Part): OutputContentPart {
  if (part.type === "text") return { type: "text", text: part.text };

  const source: Mutable<MediaSource> = {
    uri: part.source.path,
    media_type: part.source.media_type,
  };
  if (part.source.duration_sec !== undefined) source.duration_sec = part.source.duration_sec;

  return { type: part.type, source };
}

/** True when a tool definition is exactly OpenAI's function shape, with nothing a v2 ToolDefinition would lose. */
function isPlainFunction(definition: JsonObject, fn: JsonObject): boolean {
  const outerExtra = Object.keys(definition).some((key) => key !== "type" && key !== "function");
  const innerExtra = Object.keys(fn).some((key) => !STANDARD_FUNCTION_KEYS.has(key));
  const oddTypes =
    ("description" in fn && typeof fn.description !== "string") ||
    ("parameters" in fn && !isJsonObject(fn.parameters));

  return !outerExtra && !innerExtra && !oddTypes;
}

function upgradeToolDefinition(definition: JsonObject, index: number): ToolDefinition {
  const fn =
    definition.type === "function" && isJsonObject(definition.function)
      ? definition.function
      : undefined;
  const name = typeof fn?.name === "string" && fn.name !== "" ? fn.name : undefined;

  if (fn === undefined || name === undefined) {
    const fallback = [definition.name, definition.type].find(
      (value) => typeof value === "string" && value !== "",
    );
    return {
      name: typeof fallback === "string" ? fallback : `tool-${index}`,
      extensions: v1Extension({ raw_tool_definition: definition }),
    };
  }

  const tool: Mutable<ToolDefinition> = { name };
  if (typeof fn.description === "string") tool.description = fn.description;
  if (isJsonObject(fn.parameters)) tool.input_schema = fn.parameters;
  if (!isPlainFunction(definition, fn)) {
    tool.extensions = v1Extension({ raw_tool_definition: definition });
  }

  return tool;
}

/** The environment a v1 agent's extra describes through `cwd` and `git`, or nothing. */
function environmentOf(extra: JsonObject): EnvironmentDefinition | undefined {
  const environment: Mutable<EnvironmentDefinition> = {};
  if (typeof extra.cwd === "string") environment.cwd = extra.cwd;

  if (isJsonObject(extra.git)) {
    const git = extra.git;
    const strings = (["repo_uri", "root_dir", "branch", "commit"] as const).flatMap((key) => {
      const value = git[key];

      return typeof value === "string" ? [[key, value] as const] : [];
    });
    const vcs: Mutable<VcsMetadata> = { system: "git", ...Object.fromEntries(strings) };
    if (typeof git.dirty === "boolean") vcs.dirty = git.dirty;
    environment.vcs = vcs;
  }

  return Object.keys(environment).length === 0 ? undefined : environment;
}

function upgradeAgent(agent: V1Agent): {
  agent: AgentMetadata;
  environments: EnvironmentDefinition[];
} {
  const result: Mutable<AgentMetadata> = { name: agent.name, version: agent.version };
  const environments: EnvironmentDefinition[] = [];
  if (agent.model_name !== undefined) result.model = { name: agent.model_name };

  const extra = agent.extra;
  if (extra !== undefined) {
    const instructions = [extra.system_instructions, extra.instructions].find(
      (value) => typeof value === "string",
    );
    if (typeof instructions === "string") result.system_instructions = instructions;
    const environment = environmentOf(extra);
    if (environment !== undefined) environments.push(environment);
  }

  if (agent.tool_definitions !== undefined && agent.tool_definitions.length > 0) {
    result.tools = agent.tool_definitions.map(upgradeToolDefinition);
  }
  if (extra !== undefined) result.extensions = v1Extension({ extra });

  return { agent: result, environments };
}

/** Where a warning points: the trajectory, and the step when the link has one. */
function stepLabel(tid: string, stepId: number | undefined): string {
  return stepId === undefined ? tid : `${tid} step ${stepId}`;
}

/**
 * `holder[key]` when a v2 integer field can take it: a non-negative integer written as one. The migration
 * reference copies only a JSON integer, never a float, and the spelling is what tells 1e18 from its digits
 * here; anything else stays in the v1 extension copy and is named.
 */
function promotableInteger(
  ctx: Upgrade,
  holder: JsonObject,
  key: string,
  source: string,
  target: string,
): number | undefined {
  if (!(key in holder)) return undefined;

  const value = holder[key];
  const literal = floatLiteral(holder, key);
  if (isNonNegativeInt64(value) && literal === undefined) return value;

  warn(
    ctx,
    "migration-unpromoted-non-integer",
    `skipped promoting ${source}.${key}=${literal ?? JSON.stringify(value)} to ${target} because it is not a non-negative integer literal`,
  );

  return undefined;
}

/** The first alias holding a promotable integer; one holding anything else is named and passed over. */
function findAlias(
  ctx: Upgrade,
  extra: JsonObject,
  aliases: readonly string[],
  source: string,
  target: string,
): [string, number] | undefined {
  for (const alias of aliases) {
    const value = promotableInteger(ctx, extra, alias, source, target);
    if (value !== undefined) return [alias, value];
  }

  return undefined;
}

/** `value` when `room` holds it under the inclusive invariant; otherwise a warning names what was skipped. */
function withinRoom(
  ctx: Upgrade,
  what: string,
  value: number,
  room: number | undefined,
  roomName: string,
): number | undefined {
  if (room !== undefined && value <= room) return value;

  const reason =
    room === undefined
      ? `${roomName} is unset`
      : `${value} exceeds the room ${roomName} leaves (${room})`;
  warn(ctx, "migration-unpromoted-metric-alias", `skipped promoting ${what} because ${reason}`);

  return undefined;
}

/**
 * The v2 token fields a v1 metrics object promotes to, for `metrics` (no prefix) or `final_metrics`
 * (`total_`): the counts, the extra aliases that keep the inclusive invariant, and nothing that breaks it.
 */
function promoteTokens<P extends TokenPrefix>(
  ctx: Upgrade,
  counts: V1TokenCounts,
  where: string,
  prefix: P,
): PromotedTokens<P> {
  const label = prefix === "" ? "metrics" : "final_metrics";
  const rule: RuleSlug = prefix === "" ? "v1-invalid-step" : "v1-invalid-trajectory";
  const { prompt: input, completion: output, cached, extra } = counts;
  for (const [name, value] of Object.entries({ prompt: input, completion: output, cached })) {
    if (value !== undefined && !isNonNegativeInt64(value)) {
      refuse(rule, `${where}.${label}.${prefix}${name}_tokens`, "is not a non-negative integer");
    }
  }

  const promoted = new Map<string, number>();
  const promote = (field: TokenField, value: number | undefined): void => {
    if (value !== undefined) promoted.set(`${prefix}${field}`, value);
  };
  const inputName = `${where} ${label}.${prefix}input_tokens`;
  const outputName = `${where} ${label}.${prefix}output_tokens`;
  promote("input_tokens", input);
  promote("output_tokens", output);
  if (cached !== undefined) {
    const what = `${where} ${label}.${prefix}cached_tokens=${cached} to ${prefix}cache_read_tokens`;
    promote("cache_read_tokens", withinRoom(ctx, what, cached, input, inputName));
  }
  if (extra === undefined) return Object.fromEntries(promoted) as PromotedTokens<P>;

  const source = `${where} ${label}.extra`;
  const cacheWrite = findAlias(
    ctx,
    extra,
    CACHE_WRITE_ALIASES.map((alias) => `${prefix}${alias}`),
    source,
    `${prefix}cache_write_tokens`,
  );
  if (cacheWrite !== undefined) {
    const [alias, value] = cacheWrite;
    const read = promoted.get(`${prefix}cache_read_tokens`) ?? 0;
    const room = input === undefined ? undefined : input - read;
    const what = `${where} ${label}.extra.${alias}=${value} to ${prefix}cache_write_tokens`;
    promote("cache_write_tokens", withinRoom(ctx, what, value, room, inputName));
  }

  const reasoning = findAlias(
    ctx,
    extra,
    REASONING_ALIASES.map((alias) => `${prefix}${alias}`),
    source,
    `${prefix}reasoning_tokens`,
  );
  if (reasoning !== undefined) {
    const [alias, value] = reasoning;
    const what = `${where} ${label}.extra.${alias}=${value} to ${prefix}reasoning_tokens`;
    promote("reasoning_tokens", withinRoom(ctx, what, value, output, outputName));
  }

  return Object.fromEntries(promoted) as PromotedTokens<P>;
}

function costSource(extra: JsonObject | undefined): string | undefined {
  return typeof extra?.cost_source === "string" && extra.cost_source !== ""
    ? extra.cost_source
    : undefined;
}

function upgradeStepMetrics(ctx: Upgrade, v1: V1Metrics, where: string): StepMetrics {
  if (v1.cost_usd !== undefined && !isNonNegativeNumber(v1.cost_usd)) {
    refuse("v1-invalid-step", `${where}.metrics.cost_usd`, "is not a non-negative number");
  }

  const counts = {
    prompt: v1.prompt_tokens,
    completion: v1.completion_tokens,
    cached: v1.cached_tokens,
  };
  const metrics: Mutable<StepMetrics> = {
    ...promoteTokens(ctx, { ...counts, extra: v1.extra }, where, ""),
  };
  const source = costSource(v1.extra);
  if (v1.cost_usd !== undefined) metrics.cost_usd = v1.cost_usd;
  if (source !== undefined) metrics.cost_source = source;
  if (v1.prompt_token_ids !== undefined) metrics.prompt_token_ids = v1.prompt_token_ids;
  if (v1.completion_token_ids !== undefined) metrics.completion_token_ids = v1.completion_token_ids;
  if (v1.logprobs !== undefined) metrics.logprobs = v1.logprobs;
  if (v1.extra !== undefined) metrics.extensions = v1Extension({ extra: v1.extra });

  return metrics;
}

function upgradeFinalMetrics(ctx: Upgrade, v1: V1FinalMetrics, where: string): FinalMetrics {
  if (v1.total_cost_usd !== undefined && !isNonNegativeNumber(v1.total_cost_usd)) {
    refuse(
      "v1-invalid-trajectory",
      `${where}.final_metrics.total_cost_usd`,
      "is not a non-negative number",
    );
  }

  const counts = {
    prompt: v1.total_prompt_tokens,
    completion: v1.total_completion_tokens,
    cached: v1.total_cached_tokens,
  };
  const metrics: Mutable<FinalMetrics> = {
    ...promoteTokens(ctx, { ...counts, extra: v1.extra }, where, "total_"),
  };
  const source = costSource(v1.extra);
  if (v1.total_cost_usd !== undefined) metrics.total_cost_usd = v1.total_cost_usd;
  if (source !== undefined) metrics.cost_source = source;
  if (v1.total_steps !== undefined) metrics.total_steps = v1.total_steps;
  if (isNonNegativeNumber(v1.extra?.total_duration_ms)) {
    metrics.total_duration_ms = v1.extra.total_duration_ms;
  }
  if (v1.extra !== undefined) metrics.extensions = v1Extension({ extra: v1.extra });

  return metrics;
}

function refAgentName(ref: V1Ref): string | undefined {
  const candidates = [ref.extra?.agent_name, ref.extra?.subagent_type];

  return candidates.find((value): value is string => typeof value === "string" && value !== "");
}

function textOf(content: string | readonly V1Part[] | undefined): string | undefined {
  if (content === undefined) return undefined;
  if (typeof content === "string") return content === "" ? undefined : content;

  const joined = content.map((part) => (part.type === "text" ? part.text : "")).join("");
  return joined === "" ? undefined : joined;
}

function partsOf(content: string | readonly V1Part[] | undefined): OutputContentPart[] {
  if (content === undefined) return [];
  if (typeof content === "string") return [{ type: "text", text: content }];

  return content.map(upgradePart);
}

function uniqueId(base: string, used: Set<string>): string {
  let candidate = base;
  for (let suffix = 2; used.has(candidate); suffix += 1) candidate = `${base}-${suffix}`;
  used.add(candidate);

  return candidate;
}

// A reused tool_call_id is scoped to its step as "<step_id>:<id>"; a reused child id to its parent as "<parent>:<id>".
function allocateActionId(preferred: string, stepId: number, used: Set<string>): string {
  if (preferred !== "" && !used.has(preferred)) {
    used.add(preferred);
    return preferred;
  }

  return uniqueId(`${stepId}:${preferred === "" ? "call" : preferred}`, used);
}

function allocateChildId(
  ctx: Upgrade,
  preferred: string | undefined,
  parentId: string,
  subIndex: number,
): string {
  if (preferred === undefined || preferred === "") {
    return uniqueId(`${parentId}#sub-${subIndex}`, ctx.usedTrajectoryIds);
  }
  if (!ctx.usedTrajectoryIds.has(preferred)) {
    ctx.usedTrajectoryIds.add(preferred);
    return preferred;
  }

  return uniqueId(`${parentId}:${preferred}`, ctx.usedTrajectoryIds);
}

function resolveDocument(ctx: Upgrade, ref: string): V1Trajectory | undefined {
  const text = ctx.resolve?.(ref);

  return text === undefined ? undefined : parseV1Document(text, `"${ref}"`, ctx.warnings);
}

function inChain(docs: readonly JsonObject[], document: V1Trajectory): boolean {
  return docs.some((seen) => isDeepStrictEqual(seen, document.raw));
}

function collectChain(ctx: Upgrade, head: V1Trajectory, placement: Placement): Chain {
  const segments = [head];
  const refs = new Set(placement.activeRefs);
  const docs = [...placement.activeDocs, head.raw];
  let unresolvedTail: string | undefined;
  let current = head;

  while (current.continued_trajectory_ref !== undefined) {
    const ref = current.continued_trajectory_ref;
    unresolvedTail = ref;
    if (ref === "") {
      warn(
        ctx,
        "migration-unresolved-external-ref",
        `${placement.tid}: continued_trajectory_ref is empty`,
      );
      break;
    }
    if (segments.length >= MAX_CONTINUATION_SEGMENTS) {
      refuse(
        "v1-invalid-trajectory",
        placement.tid,
        `the continuation chain exceeds ${MAX_CONTINUATION_SEGMENTS} segments`,
      );
    }
    if (refs.has(ref)) {
      warn(
        ctx,
        "migration-continuation-cycle",
        `${placement.tid}: continued_trajectory_ref "${ref}" cycles; stopped there`,
      );
      break;
    }

    const next = resolveDocument(ctx, ref);
    if (next === undefined) {
      warn(
        ctx,
        "migration-unresolved-external-ref",
        `${placement.tid}: continued_trajectory_ref "${ref}" did not resolve`,
      );
      break;
    }
    if (inChain(docs, next)) {
      warn(
        ctx,
        "migration-continuation-cycle",
        `${placement.tid}: continued_trajectory_ref "${ref}" leads back into the chain`,
      );
      break;
    }

    refs.add(ref);
    docs.push(next.raw);
    segments.push(next);
    unresolvedTail = undefined;
    current = next;
  }

  return { segments, unresolvedTail, refs, docs };
}

function spawnEmbedded(
  frame: Frame,
  segment: Segment,
  embeddedIndex: number,
  child: V1Trajectory,
  link: Link,
): string {
  const tid = allocateChildId(
    frame.ctx,
    child.trajectory_id,
    frame.placement.tid,
    frame.nextSubIndex,
  );
  frame.nextSubIndex += 1;
  segment.consumed.add(embeddedIndex);
  frame.spawned.push({
    v1: child,
    placement: {
      tid,
      sessionId: child.session_id ?? frame.placement.sessionId,
      omittedSessionId: child.session_id === undefined,
      omittedTrajectoryId: child.trajectory_id === undefined,
      parentTrajectoryId: frame.placement.tid,
      parentReason: link.reason,
      parentActionId: link.actionId,
      parentStepId: link.stepId,
      activeRefs: frame.chain.refs,
      activeDocs: frame.chain.docs,
    },
  });

  return tid;
}

function spawnExternal(frame: Frame, ref: V1Ref, path: string, link: Link): string | undefined {
  const where = stepLabel(frame.placement.tid, link.stepId);
  if (frame.chain.refs.has(path)) {
    warn(
      frame.ctx,
      "migration-continuation-cycle",
      `${where}: subagent trajectory_path "${path}" cycles; not expanded`,
    );
    return undefined;
  }

  const external = resolveDocument(frame.ctx, path);
  if (external === undefined) {
    warn(
      frame.ctx,
      "migration-unresolved-external-ref",
      `${where}: subagent trajectory_path "${path}" did not resolve`,
    );
    return undefined;
  }
  if (inChain(frame.chain.docs, external)) {
    warn(
      frame.ctx,
      "migration-continuation-cycle",
      `${where}: subagent trajectory_path "${path}" leads back into the chain`,
    );
    return undefined;
  }

  const preferred = ref.trajectory_id ?? external.trajectory_id ?? external.session_id;
  const key = JSON.stringify([path, preferred]);
  const known = frame.ctx.externalChildren.get(key);
  if (known !== undefined) return known;

  const tid = allocateChildId(frame.ctx, preferred, frame.placement.tid, frame.nextSubIndex);
  frame.nextSubIndex += 1;
  frame.ctx.externalChildren.set(key, tid);
  frame.spawned.push({
    v1: external,
    placement: {
      tid,
      sessionId: external.session_id ?? frame.placement.sessionId,
      omittedSessionId: external.session_id === undefined,
      omittedTrajectoryId: external.trajectory_id === undefined,
      parentTrajectoryId: frame.placement.tid,
      parentReason: link.reason,
      parentActionId: link.actionId,
      parentStepId: link.stepId,
      activeRefs: new Set([...frame.chain.refs, path]),
      activeDocs: frame.chain.docs,
    },
  });

  return tid;
}

function resolveRef(frame: Frame, segment: Segment, ref: V1Ref, link: Link): ResolvedRef {
  let tid: string | undefined;
  const embedded =
    ref.trajectory_id === undefined ? undefined : segment.embedded.get(ref.trajectory_id);

  if (embedded !== undefined) {
    tid = segment.consumed.has(embedded.index)
      ? frame.spawned.find((spawn) => spawn.v1 === embedded.v1)?.placement.tid
      : spawnEmbedded(frame, segment, embedded.index, embedded.v1, link);
  } else if (ref.trajectory_path !== undefined) {
    tid = spawnExternal(frame, ref, ref.trajectory_path, link);
  }

  const canonical: Mutable<CanonicalSubagent> = {};
  const trajectoryId = tid ?? ref.trajectory_id;
  const agentName = refAgentName(ref);
  if (trajectoryId !== undefined) canonical.trajectory_id = trajectoryId;
  if (ref.trajectory_path !== undefined) canonical.uri = ref.trajectory_path;
  if (agentName !== undefined) canonical.agent_name = agentName;

  return { tid, canonical };
}

function canonicalFor(
  frame: Frame,
  segment: Segment,
  refs: readonly V1Ref[],
  actionId: string,
  stepId: number,
): CanonicalAction | undefined {
  if (refs.length === 0) return undefined;

  const actions: CanonicalAction[] = refs.map((ref) => ({
    type: "subagent",
    subagent: resolveRef(frame, segment, ref, { reason: "subagent", actionId, stepId }).canonical,
  }));

  return actions.length === 1
    ? (actions[0] as CanonicalAction)
    : { type: "multi", multi: { actions } };
}

function refDump(ref: V1Ref): JsonObject {
  const dump: Record<string, JsonValue> = {};
  if (ref.trajectory_id !== undefined) dump.trajectory_id = ref.trajectory_id;
  if (ref.session_id !== undefined) dump.session_id = ref.session_id;
  if (ref.trajectory_path !== undefined) dump.trajectory_path = ref.trajectory_path;
  if (ref.extra !== undefined) dump.extra = ref.extra;

  return dump;
}

/** The v1 leftovers of a tool call and its results, under the spec's three keys for them. */
function actionExtension(
  call: V1ToolCall | undefined,
  results: readonly V1Result[],
): Extensions | undefined {
  const refs = results.flatMap((result) => result.subagent_trajectory_ref ?? []);
  const extras = results.map((result) => result.extra).filter((extra) => extra !== undefined);

  const ext: Record<string, JsonValue> = {};
  if (call?.extra !== undefined) ext.tool_call_extra = call.extra;
  if (refs.length > 0) ext.subagent_trajectory_ref = refs.map(refDump);
  if (extras.length > 0) {
    ext.observation_extra = Object.fromEntries(extras.flatMap((extra) => Object.entries(extra)));
  }

  return v1Extension(ext);
}

function upgradeToolCalls(
  frame: Frame,
  segment: Segment,
  step: V1Step,
  stepId: number,
  matched: Map<string, V1Result[]>,
): { actions: Action[]; markers: ContentPart[] } {
  const actions: Action[] = [];
  const markers: ContentPart[] = [];

  for (const call of step.tool_calls ?? []) {
    const actionId = allocateActionId(call.tool_call_id, stepId, frame.usedActionIds);
    markers.push({ type: "action", action_id: actionId });

    const results = matched.get(call.tool_call_id) ?? [];
    matched.delete(call.tool_call_id);
    const output = results.flatMap((result) => partsOf(result.content));
    const refs = results.flatMap((result) => result.subagent_trajectory_ref ?? []);

    const action: Mutable<Action> = {
      action_id: actionId,
      name: call.function_name === "" ? "unnamed_tool" : call.function_name,
      arguments: call.arguments,
    };
    if (output.length > 0) action.output = output;
    const canonical = canonicalFor(frame, segment, refs, actionId, stepId);
    if (canonical !== undefined) action.canonical = canonical;
    const extensions = actionExtension(call, results);
    if (extensions !== undefined) action.extensions = extensions;
    actions.push(action);
  }

  return { actions, markers };
}

function syntheticActions(
  frame: Frame,
  segment: Segment,
  results: readonly V1Result[],
  stepId: number,
): Action[] {
  return results.map((result, index) => {
    const actionId = uniqueId(`${stepId}-obs-${index}`, frame.usedActionIds);
    const refs = result.subagent_trajectory_ref ?? [];
    const output = partsOf(result.content);

    const action: Mutable<Action> = { action_id: actionId, type: "internal", name: "observation" };
    if (output.length > 0) action.output = output;
    const canonical = canonicalFor(frame, segment, refs, actionId, stepId);
    if (canonical !== undefined) action.canonical = canonical;
    const extensions = actionExtension(undefined, [result]);
    if (extensions !== undefined) action.extensions = extensions;

    return action;
  });
}

/** The trigger and boundary of a compaction step: a chain handoff is one by the migration reference's name. */
function compactionKind(
  management: JsonObject | undefined,
  handoff: boolean,
): Pick<Mutable<CompactionInfo>, "trigger" | "boundary"> {
  const kind: Pick<Mutable<CompactionInfo>, "trigger" | "boundary"> = {};
  const rawTrigger = management?.type;
  const rawBoundary = management?.boundary;
  const genericTrigger =
    typeof rawTrigger !== "string" || rawTrigger === "" || rawTrigger === "compaction";

  if (handoff && genericTrigger) kind.trigger = "subagent_handoff";
  else if (typeof rawTrigger === "string" && rawTrigger !== "") kind.trigger = rawTrigger;
  if (typeof rawBoundary === "string" && rawBoundary !== "") kind.boundary = rawBoundary;
  else if (handoff) kind.boundary = "replace";

  return kind;
}

/** The summary the reference picks: declared, then the folded results' text, then any result's, then the message. */
function compactionSummary(
  step: V1Step,
  management: JsonObject | undefined,
  folded: readonly V1Result[],
): string | undefined {
  if (typeof management?.summary === "string") return management.summary;

  const texts = [...folded, ...(step.observation ?? [])].map((result) => textOf(result.content));
  return texts.find((text) => text !== undefined) ?? textOf(step.message);
}

function compactionOf(
  frame: Frame,
  segment: Segment,
  step: V1Step,
  stepId: number,
  plan: CompactionPlan,
): CompactionInfo {
  const { management, handoff, folded } = plan;
  const compaction: Mutable<CompactionInfo> = { ...compactionKind(management, handoff) };

  if (handoff && segment.firstStepId !== undefined && stepId > segment.firstStepId) {
    compaction.step_id_start = segment.firstStepId;
    compaction.step_id_end = stepId - 1;
  }

  const refs = folded.flatMap((result) => result.subagent_trajectory_ref ?? []);
  for (const ref of refs) {
    const resolved = resolveRef(frame, segment, ref, {
      reason: "compaction",
      actionId: undefined,
      stepId,
    });
    compaction.compaction_trajectory_id ??= resolved.tid ?? ref.trajectory_id;
  }

  const summary = compactionSummary(step, management, folded);
  if (summary !== undefined) compaction.summary = summary;
  if (management !== undefined) {
    const source = `${stepLabel(frame.placement.tid, stepId)} extra.context_management`;
    const before = promotableInteger(
      frame.ctx,
      management,
      "tokens_before",
      source,
      "compaction.tokens_before",
    );
    const after = promotableInteger(
      frame.ctx,
      management,
      "tokens_after",
      source,
      "compaction.tokens_after",
    );
    if (before !== undefined) compaction.tokens_before = before;
    if (after !== undefined) compaction.tokens_after = after;
  }
  if (refs.length > 0) {
    compaction.extensions = v1Extension({ subagent_trajectory_ref: refs.map(refDump) });
  }

  return compaction;
}

function modelOf(step: V1Step, where: string): ModelMetadata | undefined {
  if (step.model_name === undefined && step.reasoning_effort === undefined) return undefined;

  const model: Mutable<ModelMetadata> = {};
  if (step.model_name !== undefined) model.name = step.model_name;
  if (typeof step.reasoning_effort === "string") model.reasoning_effort = step.reasoning_effort;
  if (typeof step.reasoning_effort === "number") {
    if (!isNonNegativeNumber(step.reasoning_effort)) {
      refuse("v1-invalid-step", `${where}.reasoning_effort`, "is a negative number");
    }
    model.reasoning_budget = step.reasoning_effort;
  }

  return model;
}

/** The step's timestamp as RFC 3339 UTC, with the warning a naive one earns. */
function stepTime(ctx: Upgrade, step: V1Step, where: string): Timestamp | undefined {
  if (step.timestamp === undefined) return undefined;

  const normalized = normalizeV1Timestamp(step.timestamp);
  if (normalized.naive) {
    warn(
      ctx,
      "migration-naive-timestamp",
      `${where}: timestamp "${step.timestamp}" has no offset; read as UTC`,
    );
  }

  return normalized.value;
}

/** The reasoning and message parts, in that order; a tool-only agent step's empty message adds no part. */
function stepContent(step: V1Step, ext: Record<string, JsonValue>): ContentPart[] {
  const content: ContentPart[] = [];
  if (step.reasoning_content !== undefined) {
    content.push({ type: "reasoning", reasoning: { text: step.reasoning_content } });
  }

  if (typeof step.message === "string") {
    ext.message_was_string = true;
    const toolOnly =
      step.message === "" && step.source === "agent" && (step.tool_calls?.length ?? 0) > 0;
    if (!toolOnly) content.push({ type: "text", text: step.message });
    return content;
  }

  if (step.message.every((part) => part.type === "text")) ext.message_was_string = false;
  content.push(...step.message.map(upgradePart));

  return content;
}

function splitObservations(step: V1Step): Observations {
  const matched = new Map<string, V1Result[]>();
  const unsourced: V1Result[] = [];

  for (const observed of step.observation ?? []) {
    if (observed.source_call_id === undefined) {
      unsourced.push(observed);
      continue;
    }

    const siblings = matched.get(observed.source_call_id) ?? [];
    siblings.push(observed);
    matched.set(observed.source_call_id, siblings);
  }

  return { matched, unsourced };
}

/**
 * Whether the step compacts context (declared context_management, or a chain handoff), and whether its
 * unsourced observation results fold into that record instead of becoming synthetic actions.
 */
function planCompaction(
  step: V1Step,
  unsourced: readonly V1Result[],
  lastWithSuccessor: boolean,
): { plan: CompactionPlan | undefined; folds: boolean } {
  const management = isJsonObject(step.extra?.context_management)
    ? step.extra.context_management
    : undefined;
  const unsourcedRefs = unsourced.some(
    (observed) => (observed.subagent_trajectory_ref?.length ?? 0) > 0,
  );
  const handoff = lastWithSuccessor && unsourcedRefs;
  if (management === undefined && !handoff) return { plan: undefined, folds: false };

  const folds = step.source === "system" && unsourcedRefs;
  return { plan: { management, handoff, folded: folds ? unsourced : [] }, folds };
}

function upgradeStep(
  frame: Frame,
  segment: Segment,
  step: V1Step,
  stepId: number,
  lastWithSuccessor: boolean,
): Step {
  const { ctx, placement } = frame;
  const where = stepLabel(placement.tid, stepId);
  const ext: Record<string, JsonValue> = {};
  if (step.llm_call_count !== undefined) ext.llm_call_count = step.llm_call_count;
  if (step.extra !== undefined) ext.extra = step.extra;

  const result: Mutable<Step> = { source: step.source };
  if (step.is_copied_context === true) {
    result.original_trajectory_id = placement.parentTrajectoryId ?? "(unknown)";
    result.original_trajectory_reason = placement.parentReason ?? "continuation";
  }
  const time = stepTime(ctx, step, where);
  if (time !== undefined) {
    result.start_time = time;
    result.end_time = time;
  }
  const model = modelOf(step, where);
  if (model !== undefined) result.model = model;

  const content = stepContent(step, ext);
  const { matched, unsourced } = splitObservations(step);
  const { plan, folds } = planCompaction(step, unsourced, lastWithSuccessor);

  const { actions, markers } = upgradeToolCalls(frame, segment, step, stepId, matched);
  content.push(...markers);
  if (plan !== undefined) result.compaction = compactionOf(frame, segment, step, stepId, plan);
  if (!folds) actions.push(...syntheticActions(frame, segment, unsourced, stepId));

  if (content.length > 0) result.content = content;
  if (actions.length > 0) result.actions = actions;
  if (step.metrics !== undefined) result.metrics = upgradeStepMetrics(ctx, step.metrics, where);
  const extensions = v1Extension(ext);
  if (extensions !== undefined) result.extensions = extensions;

  return result;
}

function upgradeSegment(
  frame: Frame,
  segment: Segment,
  steps: Step[],
  hasSuccessor: boolean,
): void {
  const v1Steps = segment.v1.steps;

  v1Steps.forEach((step, position) => {
    if (segment.index > 0 && step.is_copied_context === true) return;

    const stepId = steps.length + 1;
    segment.firstStepId ??= stepId;
    const lastWithSuccessor = hasSuccessor && position === v1Steps.length - 1;
    steps.push(upgradeStep(frame, segment, step, stepId, lastWithSuccessor));
  });

  (segment.v1.subagent_trajectories ?? []).forEach((child, index) => {
    if (segment.consumed.has(index)) return;
    spawnEmbedded(frame, segment, index, child, {
      reason: "subagent",
      actionId: undefined,
      stepId: undefined,
    });
  });
}

/** The trajectory record of an upgraded chain: lineage from the placement, the rest from the head segment. */
function trajectoryOf(ctx: Upgrade, placement: Placement, chain: Chain): Trajectory {
  const head = chain.segments[0] as V1Trajectory;
  const isChain = chain.segments.length > 1;

  const ext: Record<string, JsonValue> = { schema_version: head.schema_version };
  if (placement.omittedSessionId) ext.omitted_session_id = true;
  if (placement.omittedTrajectoryId) ext.omitted_trajectory_id = true;
  if (!isChain && chain.unresolvedTail !== undefined) {
    ext.continued_trajectory_ref = chain.unresolvedTail;
  }
  if (head.extra !== undefined) ext.extra = head.extra;

  const { agent, environments } = upgradeAgent(head.agent);
  const trajectory: Mutable<Trajectory> = { agent };
  if (placement.parentTrajectoryId !== undefined) {
    trajectory.parent_trajectory_id = placement.parentTrajectoryId;
  }
  if (placement.parentReason !== undefined) trajectory.parent_reason = placement.parentReason;
  if (placement.parentActionId !== undefined) {
    trajectory.parent_action_id = placement.parentActionId;
  }
  if (placement.parentStepId !== undefined) trajectory.parent_step_id = placement.parentStepId;
  if (environments.length > 0) trajectory.environments = environments;
  if (!isChain && head.final_metrics !== undefined) {
    trajectory.final_metrics = upgradeFinalMetrics(ctx, head.final_metrics, placement.tid);
  }
  if (head.notes !== undefined) trajectory.notes = head.notes;
  trajectory.extensions = v1Extension(ext);

  return trajectory;
}

function upgradeTrajectory(
  ctx: Upgrade,
  v1: V1Trajectory,
  placement: Placement,
  depth: number,
): void {
  if (depth > MAX_SUBAGENT_DEPTH) {
    refuse(
      "v1-invalid-subagent-ref",
      placement.tid,
      `subagents nest deeper than ${MAX_SUBAGENT_DEPTH}`,
    );
  }
  if (placement.sessionId !== undefined && !ctx.sessionOrder.includes(placement.sessionId)) {
    ctx.sessionOrder.push(placement.sessionId);
  }

  const chain = collectChain(ctx, v1, placement);
  const frame: Frame = {
    ctx,
    placement,
    chain,
    usedActionIds: new Set(),
    spawned: [],
    nextSubIndex: 0,
  };
  const steps: Step[] = [];

  chain.segments.forEach((segmentDoc, index) => {
    const embedded = new Map<string, { index: number; v1: V1Trajectory }>();
    (segmentDoc.subagent_trajectories ?? []).forEach((child, childIndex) => {
      if (child.trajectory_id !== undefined) {
        embedded.set(child.trajectory_id, { index: childIndex, v1: child });
      }
    });
    const segment: Segment = {
      index,
      v1: segmentDoc,
      embedded,
      consumed: new Set(),
      firstStepId: undefined,
    };
    upgradeSegment(frame, segment, steps, index < chain.segments.length - 1);
  });

  const entry: Mutable<TrajectoryWithSteps> = {
    type: "trajectory",
    trajectory_id: placement.tid,
    trajectory: trajectoryOf(ctx, placement, chain),
    steps,
  };
  if (placement.sessionId !== undefined) entry.session_id = placement.sessionId;
  ctx.trajectories.push(entry);

  for (const spawn of frame.spawned) upgradeTrajectory(ctx, spawn.v1, spawn.placement, depth + 1);
}

/**
 * Parses the text of an ATIF v1.0 to v1.8 document into the hydrated in-memory document.
 *
 * @throws {AtifError} the document, or a file it names, is not valid ATIF v1; or the root names no trajectory
 *   and `options.trajectoryId` is absent
 */
export function parseAtifV1(text: string, options: V1ReadOptions = {}): AtifReadResult {
  const warnings: Finding[] = [];
  const root = parseV1Document(text, "the document", warnings);
  const ctx: Upgrade = {
    resolve: options.resolve,
    warnings,
    usedTrajectoryIds: new Set(),
    sessionOrder: [],
    trajectories: [],
    externalChildren: new Map(),
  };
  const tid = options.trajectoryId ?? root.trajectory_id ?? root.session_id;
  if (tid === undefined) {
    refuse(
      "v1-invalid-session-id",
      "the document",
      "names neither trajectory_id nor session_id; pass a trajectory id",
    );
  }

  ctx.usedTrajectoryIds.add(tid);
  upgradeTrajectory(
    ctx,
    root,
    {
      tid,
      sessionId: root.session_id,
      omittedSessionId: false,
      omittedTrajectoryId: root.trajectory_id === undefined,
      parentTrajectoryId: options.parentTrajectoryId,
      parentReason: options.parentTrajectoryId === undefined ? undefined : "continuation",
      parentActionId: undefined,
      parentStepId: undefined,
      activeRefs: new Set(),
      activeDocs: [],
    },
    0,
  );

  const document = hydrate({
    meta: { schema_version: ATIF_SCHEMA_VERSION, document_type: "trajectories" },
    sessions: ctx.sessionOrder.map((session_id) => ({ type: "session", session_id, session: {} })),
    trajectories: ctx.trajectories,
    extensions: [],
  });

  return { document, warnings: ctx.warnings };
}
