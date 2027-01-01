// The catalog the codex binary embeds (`models.json`, printed by `codex debug models --bundled`: no refresh, no
// account), held to the fields its readers use by one schema: the pins reader's four, and the reasoning levels the
// profile keeps as its `catalog` exemplar for the model it is built under, resolved as the models manager resolves
// a string to its metadata.

import { Schema } from "effect";
import { maxBy } from "es-toolkit";
import { messageOf } from "../../../shared/error.ts";
import { MULTI_AGENT_RUNTIMES, type MultiAgentRuntime } from "../harness/records.ts";

// The arguments under which the binary prints its bundled catalog.
export const CATALOG_ARGS: readonly string[] = ["debug", "models", "--bundled"];

// The bound on that run, in milliseconds.
export const CATALOG_RUN_MS = 20000;

// A provider namespace as `find_model_by_namespaced_suffix` accepts it before the one slash: letters, digits, `_`, `-`.
const NAMESPACE = /^[A-Za-z0-9_-]+$/;

/**
 * What the profile keeps of a catalog entry: the reasoning levels it lists, in its order (a required field of
 * Codex's `ModelInfo`, empty where a model has none), their default where the entry has one, and the multi-agent
 * runtime a fresh thread of the model takes (`multi_agent_version`, null or absent where the features decide).
 */
const KeptFields = Schema.Struct({
  supported_reasoning_levels: Schema.Array(Schema.Struct({ effort: Schema.String })),
  default_reasoning_level: Schema.optionalKey(Schema.String),
  multi_agent_version: Schema.optionalKey(Schema.NullOr(Schema.Literals(MULTI_AGENT_RUNTIMES))),
});

// The runtime the features give a fresh thread whose entry names none (`multi_agent_version_from_features`,
// config/mod.rs): the Collab feature is on and MultiAgentV2 off by default, and the launcher lays neither.
const FEATURES_RUNTIME: MultiAgentRuntime = "v1";

/** A catalog entry held to the fields the readers use (`models.json` in the codex source, embedded in the binary): the pins rule's four and the reasoning fields. */
const CodexEntry = Schema.Struct({
  slug: Schema.String,
  visibility: Schema.String,
  use_responses_lite: Schema.Boolean,
  priority: Schema.Number,
  ...KeptFields.fields,
});
type CodexEntry = typeof CodexEntry.Type;

/** The codex catalog as the binary embeds it: the entries under `models`, at least one. */
export const CodexCatalog = Schema.Struct({ models: Schema.NonEmptyArray(CodexEntry) });
export type CodexCatalog = typeof CodexCatalog.Type;

/** The profile's `catalog` exemplar: the slug of the entry a string resolved to (the string itself where none did), the efforts that entry lists in its order, and its default, each where the entry has it. */
export const CatalogExemplar = Schema.Struct({ slug: Schema.String, ...KeptFields.fields });
export type CatalogExemplar = typeof CatalogExemplar.Type;

const decodeCatalog = Schema.decodeUnknownSync(Schema.fromJsonString(CodexCatalog));
const decodeExemplar = Schema.decodeUnknownSync(CatalogExemplar);

/**
 * The catalog `codex debug models --bundled` prints, read from its text and held to the fields the readers use; the
 * fields past the schema (an entry's prose among them) are dropped.
 *
 * @throws {Error} the text is not JSON, or not a catalog of at least one entry with those fields
 */
export function codexCatalogOf(text: string): CodexCatalog {
  try {
    return decodeCatalog(text);
  } catch (error) {
    throw new Error(
      `the text codex ${CATALOG_ARGS.join(" ")} printed is not its catalog: ${messageOf(error)}`,
    );
  }
}

// The entry whose slug is the longest prefix of `model` (`find_model_by_longest_prefix`, manager.rs): an exact slug
// is its own longest prefix, and the first of two equal lengths stands, as Codex keeps its first best.
function longestPrefix(catalog: CodexCatalog, model: string): CodexEntry | undefined {
  const matches = catalog.models.filter((candidate) => model.startsWith(candidate.slug));

  return maxBy(matches, (candidate) => candidate.slug.length);
}

// The entry a string resolves to as the models manager resolves it (`find_model_from_candidates`, manager.rs): the
// longest prefix, else, for `namespace/model` under one provider namespace, the longest prefix of the part after
// the slash.
function resolvedEntry(catalog: CodexCatalog, model: string): CodexEntry | undefined {
  const direct = longestPrefix(catalog, model);
  if (direct !== undefined) return direct;

  const slash = model.indexOf("/");
  if (slash < 0) return undefined;
  const namespace = model.slice(0, slash);
  const suffix = model.slice(slash + 1);
  if (!NAMESPACE.test(namespace) || suffix.includes("/")) return undefined;

  return longestPrefix(catalog, suffix);
}

/**
 * The profile's `catalog` exemplar of `model`: the entry it resolves to, projected to the exemplar's fields; a string
 * no entry resolves keeps its own slug and lists no level, as the metadata Codex makes for it does
 * (`model_info_from_slug`, model_info.rs).
 */
export function catalogExemplar(catalog: CodexCatalog, model: string): CatalogExemplar {
  const entry = resolvedEntry(catalog, model);

  return entry === undefined
    ? { slug: model, supported_reasoning_levels: [] }
    : decodeExemplar({ ...entry });
}

/** The exemplar a profile stores under `catalog`, where its payload is one; nothing for a profile built before the catalog was read. */
export function storedExemplar(payload: unknown): CatalogExemplar | undefined {
  return Schema.is(CatalogExemplar)(payload) ? payload : undefined;
}

/**
 * The multi-agent runtime a fresh thread of the exemplar's model takes under the laid configuration
 * (`multi_agent_version_for_model`, config/mod.rs): the entry's own, else the features' (`FEATURES_RUNTIME`). A
 * resumed thread takes the runtime its rollout names instead (resumed/home.ts restoredRuntime), so the seed the
 * launcher writes for a new thread names this one and Codex resumes it as a fresh thread of the model would run.
 */
export function freshRuntime(
  exemplar: Pick<CatalogExemplar, "multi_agent_version">,
): MultiAgentRuntime {
  return exemplar.multi_agent_version ?? FEATURES_RUNTIME;
}
