// What a resumed home and thread bring to a turn that the fence's never did. The launcher lays the fence's
// config.toml from the home's forwarded keys, which settings.ts reads or refuses by name, under its own
// (`laidConfig` in launch.ts: the model, the provider, web search off, the recorder as the endpoint, analytics
// off), so one of its own keys a resumed home sets to another value is a configuration no fenced run measured;
// the keys that reach no request stay behind (GAPS `request-settings`). And the dynamic tools a thread restores
// (`latest_dynamic_tools`), a catalog of the client's that the profile never declared. Each is named for the
// refusal, on every turn.
import { isDeepStrictEqual } from "node:util";
import { stringify as stringifyToml } from "smol-toml";
import type { Step } from "../../../atif/document/records.ts";
import type { Profile } from "../../../profile/store/records.ts";
import { isJsonObject, type JsonObject, type JsonValue, ownValue } from "../../../shared/json.ts";
import type { CompactionExtension } from "../harness/records.ts";
import { laidConfig } from "../launch/launch.ts";
import { FORWARDED_KEYS, type homeConfig, parsedConfig } from "../request/settings.ts";
import { extensionOf, type keptExtension, threadIdOf, uuidSpelled } from "../store/util.ts";

// The recorder's endpoint the launcher mints per run (`laidConfig`): `base_url` in the provider block, or
// `openai_base_url` for the built-in provider, a loopback URL ending in `/v1` whose port no home can foresee; the
// leaf compares by that shape, and a home pointing its provider elsewhere differs.
const ENDPOINT_KEYS = ["base_url", "openai_base_url"];

// The laid key a resumed thread's own record overrides: Codex restores the persisted model (`previous_turn_settings`,
// the writer's turn contexts carry it) and a `--model` naming another announces the switch (`checkStoredModel`), so
// the home's `model` key reaches no request.
const OVERRIDDEN_KEYS = ["model"];
const ENDPOINT_SHAPE = /^http:\/\/127\.0\.0\.1:\d+\/v1$/;
const ENDPOINT_MARK = Symbol("the recorder's endpoint");
const LAID_RECORDER = "http://127.0.0.1:0";
const LAID_NAME = "the launcher's configuration";

/** What a resumed home's config.toml at `path` sets away from the launcher's own keys of the laid configuration, each named, or none. */
export interface HomeDifference {
  readonly path: string;
  readonly unmeasured: readonly string[];
}

/** The dynamic tools a thread restores, with the record they come from. */
export interface RestoredTools {
  readonly source: string;
  readonly tools: readonly JsonValue[];
}

type HomeConfig = ReturnType<typeof homeConfig>;

// A table of config.toml as Codex's loader reads it: an object that is no date (the TOML reader's dates are
// `Date` instances); any other value is a shape the loader rejects.
function tableOf(value: unknown): JsonObject | undefined {
  return isJsonObject(value) && !(value instanceof Date) ? value : undefined;
}

// A value as the comparison sees it: a plain object tree (the TOML reader's tables carry no prototype), a date a
// scalar, each endpoint leaf of the recorder's shape replaced by one mark no TOML string can spell, so two runs'
// ports compare equal and another host, or the mark's own text, does not.
function comparable(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(comparable);
  const table = tableOf(node);
  if (table === undefined) return node;

  return Object.fromEntries(
    Object.entries(table).map(([name, value]) => [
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

/**
 * What the home's config.toml sets away from the launcher's own keys: each laid key the home sets must equal the
 * laid value, the recorder's endpoint by its shape; a forwarded key (`FORWARDED_KEYS`) is settings.ts's to read or
 * refuse at any value, the thread's record overrides `model`, and every other key reaches no request.
 */
export function homeDifference(config: HomeConfig, laid: Record<string, unknown>): HomeDifference {
  const table = config.table ?? {};
  const unmeasured = Object.keys(laid).filter(
    (key) =>
      !FORWARDED_KEYS.includes(key) &&
      !OVERRIDDEN_KEYS.includes(key) &&
      Object.hasOwn(table, key) &&
      !isDeepStrictEqual(
        comparable({ [key]: ownValue(table, key) }),
        comparable({ [key]: laid[key] }),
      ),
  );

  return { path: config.path, unmeasured };
}

/**
 * Stops a turn derived against a home that differs from the laid configuration.
 *
 * @throws {Error} naming the keys
 */
export function refuseHomeDifference(home: HomeDifference): void {
  if (home.unmeasured.length === 0) return;

  throw new Error(
    `${home.path} sets ${home.unmeasured.join(", ")} away from the launcher's fenced configuration, under which no fenced run measured a request, so use --live`,
  );
}

// A compaction step's own dynamic-tools snapshot: the kept checkpoint's, or for a fresh compaction the one the
// writer stamps from the profile's compacted exemplar with the written thread's id (`resumeMetadata` in write.ts).
function compactionSnapshot(step: Step, profile: Profile, threadId: string): JsonValue | undefined {
  const kept = extensionOf<CompactionExtension>(step)?.compacted?.payload as JsonObject | undefined;
  if (kept !== undefined) {
    return isJsonObject(kept.resume_metadata) ? kept.resume_metadata.dynamic_tools : undefined;
  }

  const exemplar = profile.exemplars.compacted?.payload;
  const resume = isJsonObject(exemplar) ? exemplar.resume_metadata : undefined;
  const snapshot = isJsonObject(resume) ? resume.dynamic_tools : undefined;

  return isJsonObject(snapshot) ? { ...snapshot, thread_id: threadId } : undefined;
}

/**
 * The dynamic tools a resumed thread restores (`latest_dynamic_tools` in `history/src/lib.rs`): the newest
 * compaction whose snapshot the thread owns decides, a kept checkpoint's or the one a fresh compaction gets from
 * the writer's exemplar, else the session_meta's own list; nothing where the thread restores none. The thread
 * owns a snapshot under the written identity (`trajectoryId`'s thread id) or the kept original the writer renames,
 * each a parsed UUID (`ThreadId`), whatever case it is spelled in; an owner that is none owns nothing.
 */
export function restoredDynamicTools(
  steps: readonly Step[],
  kept: ReturnType<typeof keptExtension>,
  profile: Profile,
  trajectoryId: string,
): RestoredTools | undefined {
  const meta = kept?.rollout.meta.payload as unknown as JsonObject | undefined;
  const threadId = threadIdOf(trajectoryId);
  const owners = new Set(
    [threadId, meta?.id].flatMap((id) => {
      const spelled = typeof id === "string" ? uuidSpelled(id) : undefined;

      return spelled === undefined ? [] : [spelled];
    }),
  );
  const owned = steps
    .filter((step) => step.compaction !== undefined)
    .map((step) => ({
      fresh: extensionOf<CompactionExtension>(step)?.compacted === undefined,
      snapshot: compactionSnapshot(step, profile, threadId),
    }))
    .findLast(({ snapshot }) => {
      const owner =
        isJsonObject(snapshot) && typeof snapshot.thread_id === "string"
          ? uuidSpelled(snapshot.thread_id)
          : undefined;

      return owner !== undefined && owners.has(owner);
    });
  const found =
    owned === undefined
      ? {
          source: "session_meta.dynamic_tools",
          tools: meta === undefined ? undefined : ownValue(meta, "dynamic_tools"),
        }
      : {
          source: owned.fresh
            ? "the fresh compaction's own checkpoint, the writer's exemplar"
            : "the kept compaction checkpoint's resume_metadata.dynamic_tools",
          tools: isJsonObject(owned.snapshot) ? owned.snapshot.tools : undefined,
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
