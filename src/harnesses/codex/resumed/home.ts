// What a resumed home and thread bring to a turn that the fence's never did. The launcher lays the fence's
// config.toml from the home's forwarded keys, which settings.ts reads or refuses by name, under its own
// (`laidConfig` in launch.ts: the model, the provider, web search off, the recorder as the endpoint, analytics
// off), so one of its own keys a resumed home sets to another value is a configuration no fenced run measured;
// the keys that reach no request stay behind (GAPS `request-settings`). And the dynamic tools a thread restores
// (`latest_dynamic_tools`), a catalog of the client's that the profile never declared, and the capability roots
// it restores, which can change the skills catalog Codex renders where the derivation renders a notice. Each is
// named for the refusal, on every turn.
import { isDeepStrictEqual } from "node:util";
import { isPlainObject, pick } from "es-toolkit";
import { stringify as stringifyToml } from "smol-toml";
import type { Step } from "../../../atif/document/records.ts";
import type { Profile } from "../../../profile/store/records.ts";
import { isJsonObject, type JsonObject, type JsonValue, ownValue } from "../../../shared/json.ts";
import { type CompactionExtension, PAGINATED } from "../harness/records.ts";
import { laidConfig } from "../launch/launch.ts";
import { FORWARDED_KEYS, type homeConfig, parsedConfig } from "../request/settings.ts";
import { extensionOf, loadedOnResume, threadIdOf, uuidSpelled } from "../store/util.ts";
import { exemplarResume } from "./laid.ts";

// The recorder's endpoint the launcher mints per run (`laidConfig`): `base_url` in the provider block, or
// `openai_base_url` for the built-in provider, a loopback URL ending in `/v1` whose port no home can foresee; the
// leaf compares by that shape, and a home pointing its provider elsewhere differs.
const ENDPOINT_KEYS = ["base_url", "openai_base_url"];

// The laid key a resumed thread's own record overrides: Codex restores the persisted model (`previous_turn_settings`,
// the writer's turn contexts carry it) and a `--model` naming another announces the switch (`checkStoredModel`), so
// the home's `model` key reaches no request. The provider is overridden the same way where the thread records one
// (measured: a home naming another provider, with its table, derived exact), and followed where it records none
// (measured: a home provider whose table named a dead port drew no request where the control did).
const OVERRIDDEN_KEYS = ["model"];

const PROVIDER_KEY = "model_provider";

const PROVIDERS_KEY = "model_providers";
const ENDPOINT_SHAPE = /^http:\/\/127\.0\.0\.1:\d+\/v1$/;
const ENDPOINT_MARK = Symbol("the recorder's endpoint");
const LAID_RECORDER = "http://127.0.0.1:0/v1";
const LAID_NAME = "the launcher's configuration";

/** What a resumed home's config.toml at `path` sets away from the launcher's own keys of the laid configuration, each named, or none; and the provider it names while the thread records none, which Codex follows. */
export interface HomeDifference {
  readonly path: string;
  readonly unmeasured: readonly string[];
  readonly provider: string | undefined;
}

/** The dynamic tools a thread restores, with the record they come from. */
export interface RestoredTools {
  readonly source: string;
  readonly tools: readonly JsonValue[];
}

type HomeConfig = ReturnType<typeof homeConfig>;

// A value as the comparison sees it: a plain object tree (the TOML reader's tables carry no prototype, its dates
// are `Date` instances, which `isPlainObject` tells apart), a date a scalar, each endpoint leaf of the recorder's
// shape replaced by one mark no TOML string can spell, so two runs' ports compare equal and another host, or the
// mark's own text, does not.
function comparable(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(comparable);
  if (!isPlainObject(node)) return node;

  return Object.fromEntries(
    Object.entries(node).map(([name, value]) => [
      name,
      ENDPOINT_KEYS.includes(name) && typeof value === "string" && ENDPOINT_SHAPE.test(value)
        ? ENDPOINT_MARK
        : comparable(value),
    ]),
  );
}

/**
 * The launcher's own keys of the configuration it lays for a thread under `model` and `provider`, read back
 * through the parser a home's config.toml goes through (`parsedConfig`, integers as bigints), so the two tables
 * compare like for like.
 */
export function laidTable(model: string, provider: string): Record<string, unknown> {
  const text = stringifyToml(laidConfig(model, provider, LAID_RECORDER), { numbersAsFloat: true });

  return parsedConfig(LAID_NAME, text);
}

// The home's value under `key` as compared with the laid one: the whole value, but for a provider table (a value
// that is none, a date included, is the loader's refusal and compares whole), whose entry under the laid provider
// alone is the launcher's (the recorder's endpoint under the thread's provider) and is compared where the home
// sets it; a home's table for another provider is its own and reaches no request.
function compared(
  table: Record<string, unknown>,
  laid: Record<string, unknown>,
  key: string,
): [unknown, unknown] {
  const own = ownValue(table, key);
  const expected = laid[key];
  if (key !== PROVIDERS_KEY || !isPlainObject(own) || !isPlainObject(expected)) {
    return [own, expected];
  }

  const set = pick(own, Object.keys(expected));

  return [set, pick(expected, Object.keys(set))];
}

/**
 * What the home's config.toml sets away from the launcher's own keys: each laid key the home sets must equal the
 * laid value, the recorder's endpoint by its shape under the thread's provider alone; a forwarded key
 * (`FORWARDED_KEYS`) is settings.ts's to read or refuse at any value, the thread's record overrides `model`, and
 * `model_provider` too while the thread records a provider (`recorded`); where it records none, another provider
 * is the one Codex follows, named apart, and a `model_provider` that is no string is the loader's refusal, named
 * with the differing keys; every other key reaches no request.
 */
export function homeDifference(
  config: HomeConfig,
  laid: Record<string, unknown>,
  recorded: boolean,
): HomeDifference {
  const table = config.table ?? {};
  const differs = (key: string): boolean => {
    if (!Object.hasOwn(table, key)) return false;

    const [own, expected] = compared(table, laid, key);

    return !isDeepStrictEqual(comparable({ [key]: own }), comparable({ [key]: expected }));
  };
  const own = ownValue(table, PROVIDER_KEY);
  const named = typeof own === "string" && differs(PROVIDER_KEY);
  const unmeasured = Object.keys(laid).filter((key) =>
    key === PROVIDER_KEY
      ? typeof own !== "string" && differs(key)
      : !FORWARDED_KEYS.includes(key) && !OVERRIDDEN_KEYS.includes(key) && differs(key),
  );

  return { path: config.path, unmeasured, provider: !recorded && named ? own : undefined };
}

/**
 * Stops a turn derived against a home that differs from the laid configuration.
 *
 * @throws {Error} naming the keys, or the provider a thread recording none would resume under
 */
export function refuseHomeDifference(home: HomeDifference): void {
  if (home.provider !== undefined) {
    throw new Error(
      `${home.path} sets ${PROVIDER_KEY} = ${JSON.stringify(home.provider)} and the thread records no provider; ` +
        "Codex then resumes under it and calls the endpoint its table names (measured: a table at a dead port drew no request where the control did), so use --live",
    );
  }
  if (home.unmeasured.length === 0) return;

  throw new Error(
    `${home.path} sets ${home.unmeasured.join(", ")} away from the launcher's fenced configuration, under which no fenced run measured a request, so use --live`,
  );
}

/** A compaction's dynamic-tools snapshot as Codex decodes it (`DynamicToolsSnapshot`, history/src/compaction_resume_metadata.rs L53-58): its owner, canonical, and its tools list. */
interface Snapshot {
  readonly owner: string;
  readonly tools: readonly JsonValue[];
}

// The refusal of a snapshot Codex's decoder rejects: its loaders skip the line on resume and build the context
// without it (an earlier checkpoint may then stand), which the derivation does not model.
function rejectedSnapshot(
  whose: string,
  field: string,
  value: JsonValue | undefined,
  reads: string,
): Error {
  return new Error(
    `${whose} resume_metadata.dynamic_tools${field} is ${JSON.stringify(value)}, ${reads}; ` +
      "Codex's loaders skip the line on resume and build the context without it, which the derivation does not model, so use --live",
  );
}

// A snapshot value as Codex decodes it: none where the line keeps none (null or absent); else an object whose
// `thread_id` is a UUID (`ThreadId`, thread_id.rs) and whose `tools` is a list, or a line Codex rejects. The
// positional sequence serde would also decode for the struct is not represented here, so it refuses too.
function decodedSnapshot(value: JsonValue | undefined, whose: string): Snapshot | undefined {
  if (value === undefined || value === null) return undefined;
  if (!isJsonObject(value)) {
    throw new Error(
      `${whose} resume_metadata.dynamic_tools is ${JSON.stringify(value)}, no snapshot object; ` +
        "the positional sequence serde would also decode is not represented here, so use --live",
    );
  }

  const owner = uuidSpelled(value.thread_id);
  if (owner === undefined) {
    throw rejectedSnapshot(whose, ".thread_id", value.thread_id, "no thread id Codex parses");
  }
  if (!Array.isArray(value.tools)) {
    throw rejectedSnapshot(whose, ".tools", value.tools, "no list Codex decodes");
  }

  return { owner, tools: value.tools };
}

// A kept checkpoint's snapshot, where the line keeps one.
function keptSnapshot(step: Step): Snapshot | undefined {
  const kept = extensionOf<CompactionExtension>(step)?.compacted?.payload as JsonObject | undefined;
  const value =
    kept !== undefined && isJsonObject(kept.resume_metadata)
      ? kept.resume_metadata.dynamic_tools
      : undefined;

  return decodedSnapshot(value, "a kept compaction checkpoint's");
}

// A compaction step's own snapshot: the kept checkpoint's, or for a fresh compaction the exemplar's as the writer
// stamps it (`resumeMetadata` in write.ts: an object takes the written thread's id, anything else is written as
// it is), decoded the same way.
function compactionSnapshot(step: Step, profile: Profile, threadId: string): Snapshot | undefined {
  if (extensionOf<CompactionExtension>(step)?.compacted !== undefined) return keptSnapshot(step);

  const exemplar = exemplarResume(profile).dynamic_tools;
  const stamped = isJsonObject(exemplar) ? { ...exemplar, thread_id: threadId } : exemplar;

  return decodedSnapshot(stamped, "the fresh compaction's exemplar");
}

/**
 * The dynamic tools a resumed thread restores (`latest_dynamic_tools` in `history/src/lib.rs`): the newest
 * compaction whose snapshot the thread owns decides, a kept checkpoint's or the one a fresh compaction gets from
 * the writer's exemplar, else the laid header's own list; nothing where the thread restores none. The thread
 * owns a snapshot under the written identity (`trajectoryId`'s thread id) or the kept original the writer renames
 * (`keptId`), each a parsed UUID (`ThreadId`), whatever case it is spelled in; an owner that is none owns nothing.
 *
 * @param header - the header the writer lays for the thread (write.ts laidHeader): the kept header's, a fresh
 * thread's the exemplar's
 * @param keptId - the kept header's own thread id; none for a fresh thread
 * @throws {Error} a checkpoint the derive reads, kept or the fresh exemplar's, whose snapshot Codex's decoder
 * rejects (an owner no thread id parses, tools no list), a line its loaders skip
 */
export function restoredDynamicTools(
  steps: readonly Step[],
  header: JsonObject,
  keptId: string | undefined,
  profile: Profile,
  trajectoryId: string,
): RestoredTools | undefined {
  const threadId = threadIdOf(trajectoryId);
  const owners = new Set(
    [threadId, keptId].flatMap((id) => {
      const spelled = uuidSpelled(id);

      return spelled === undefined ? [] : [spelled];
    }),
  );
  // Under a paginated history Codex reads the newest checkpoint alone (rollout model_context.rs L39-56) and
  // prepends the header to the lines after it (thread-store model_context.rs L76-89, delegating at L190-197;
  // thread_processor.rs L5341-5395), so an earlier compaction's snapshot is out of its sight; a legacy history
  // replays every line (history/src/lib.rs L905-927). A kept or fresh snapshot Codex rejects refuses where it is read.
  const visible = loadedOnResume(
    steps,
    (step) => step.compaction !== undefined,
    header.history_mode === PAGINATED,
  ).filter((step) => step.compaction !== undefined);
  const owned = visible
    .map((step) => ({
      fresh: extensionOf<CompactionExtension>(step)?.compacted === undefined,
      snapshot: compactionSnapshot(step, profile, threadId),
    }))
    .findLast(({ snapshot }) => snapshot !== undefined && owners.has(snapshot.owner));
  const found =
    owned === undefined
      ? {
          source: "session_meta.dynamic_tools",
          tools: ownValue(header, "dynamic_tools"),
        }
      : {
          source: owned.fresh
            ? "the fresh compaction's own checkpoint, the writer's exemplar"
            : "the kept compaction checkpoint's resume_metadata.dynamic_tools",
          tools: owned.snapshot?.tools,
        };

  return Array.isArray(found.tools) && found.tools.length > 0
    ? { source: found.source, tools: found.tools }
    : undefined;
}

/**
 * Stops a turn whose thread restores dynamic tools the profile's catalog never declared.
 *
 * @throws {Error} naming the record the tools come from
 */
export function refuseRestoredTools(restored: RestoredTools | undefined): void {
  if (restored === undefined) return;

  throw new Error(
    `the thread restores ${restored.tools.length} dynamic tool(s) from ${restored.source} (\`latest_dynamic_tools\`), which the profile's catalog never declared, so the derivation cannot tell what Codex declares, defers or withdraws; use --live`,
  );
}

/**
 * Stops a turn whose thread restores selected capability roots, which can change the selected-environment skills
 * catalog Codex renders.
 *
 * @param header - the header the writer lays for the thread (write.ts laidHeader)
 * @throws {Error} naming the field and how many roots it holds
 */
// Codex restores the roots `session_meta.selected_capability_roots` names (`get_selected_capability_roots` in
// `history/src/lib.rs`, read at the thread's start in `session/mod.rs`) and discovers skills under those of the
// turn's environments (`session/mcp.rs`, `ext/skills/src/provider/executor.rs`), which the selected-environment
// skills section then lists where a thread with none draws the update the derivation renders (GAPS
// `skills-update`); what the section renders for a thread with roots is unmeasured.
export function refuseSelectedRoots(header: JsonObject): void {
  const roots = ownValue(header, "selected_capability_roots");
  if (!Array.isArray(roots) || roots.length === 0) return;

  throw new Error(
    `session_meta.selected_capability_roots names ${roots.length} root(s), which can change the selected-environment skills catalog Codex renders where the derivation renders the update; no fenced run measured one, so use --live`,
  );
}

/**
 * Refuse a session_meta `source` that is a sub-agent or internal source, which Codex resumes as a non-root agent
 * (`is_non_root_agent`).
 *
 * @param source - the `source` of the session_meta the writer lays (the kept rollout's, a fresh thread's the
 * exemplar's), as the identity is read from it
 * @throws {Error} naming the source and what the resumed request takes from it
 */
// Measured on 0.180.0 under unshare on a hand-authored rollout naming `{"subagent":"review"}`: Codex minted a fresh
// session identity (a non-root source whose header names its own id as the session takes
// `agent_control.control().identity()`, session/session.rs L1096-1110) into `client_metadata.session_id`, the turn
// metadata, `prompt_cache_key` and the `session-id` header, added `x-openai-subagent` and `subagent_kind`
// (responses_metadata.rs L583-613), and withheld the `goals` namespace (the goal extension hides its tools from a
// review sub-agent, ext/goal/src/extension.rs L108-117); a spawned child under multi-agent v2 takes no direct input at all
// (app-server/src/request_processors/thread_input.rs L12-21). None of it is modelled (GAPS `identity`).
export function refuseNonRootSource(source: unknown): void {
  if (!isJsonObject(source) || !("subagent" in source || "internal" in source)) return;

  throw new Error(
    `session_meta.source is ${JSON.stringify(source)}, which Codex resumes as a non-root agent: a fresh session identity, a sub-agent header and restricted tools, ` +
      "or, under the multi-agent v2 runtime, no direct input at all for a spawned child; the derivation does not model it, so use --live",
  );
}
