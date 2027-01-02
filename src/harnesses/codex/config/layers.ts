// The trusted project layers folded over the home's config.toml as the loader merges them: the stack in the
// loader's order, each merged key judged by the file that set it highest, and the fold validated whole as the
// home's alone is.
import { cloneDeep, isPlainObject, mergeWith } from "es-toolkit";
import { ExternalRunError } from "../../contract/harness/harness.ts";
import { valueAt } from "../../contract/walk/paths.ts";
import type { ConfigFile, HomeConfig, ProjectLayer } from "./file.ts";
import {
  budgetOf,
  type ConfiguredSettings,
  configuredSettings,
  externalRunOf,
  FORWARDED_KEYS,
  type HomeDiscovery,
  LAYER_KEYS,
  LAYER_TABLE_KEYS,
  spelled,
} from "./settings.ts";

// The launcher's own keys of the fence's config.toml (`laidConfig` in launch.ts) a trusted layer can still set,
// which Codex merges over the launcher's: `web_search` (the hosted search tool follows the merged value where the
// model's route carries one, `resolve_web_search_mode`) and `analytics`; its other keys are on the layer denylist.
// Each refuses by name in a layer, unmeasured there.
const LAUNCHER_LAYER_KEYS = ["web_search", "analytics"];

// The launcher's `model`, which its `--model` masks in every layer (measured): a layer's is read for its shape
// alone, since Codex deserializes the merged value as a string before the flag applies (`config_toml.rs`).
const MODEL_KEY = "model";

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

/**
 * `project_doc_max_bytes` as the fenced run's loader settles it: the home's config.toml folded through the trusted
 * layers `stack` holds (`foldedLayers`, the loader's effective table), the one key read against its shape and no
 * other key judged (`budgetOf`), so a launch's document walk runs under the budget the run will whatever
 * else the derive refuses in the stack.
 */
export function layeredBudget(config: HomeConfig, stack: LayerStack): bigint {
  return budgetOf(
    foldedLayers({ table: cloneDeep(config.table ?? {}), fileOf: config.fileOf }, stack.layers),
  );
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
