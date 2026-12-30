// The Responses Lite tool catalog an incremental window compares on resume, and what Codex sends when it moved:
// the declared tools by their hashes (`top_level_tools`) and the deferred namespaces listing (`tools`). Each
// rule here is a port of the section's `render_diff` at rust-v0.179.0, `context/world_state/top_level_tools.rs`
// and `context/world_state/tools.rs`, with Code Mode's granular exec updates and the names-only listing left out,
// and each rendered text measured in the fence on the probe's own rollout with its stored world edited.
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { Schema } from "effect";
import stableStringify from "json-stable-stringify";
import { isJsonObject, type JsonObject, type JsonValue, ownValue } from "../../../shared/json.ts";

// The wording Codex ships for the catalog items (`ResolvedIncrementalToolMessages::new` in
// `prompts/src/model_messages/incremental_tools.rs`); no entry of the bundled catalog overrides it at 0.179.0.
const TOOL_UPDATE_HINT =
  "This is an incremental tools update. Previously declared tools remain available for direct calls unless explicitly marked unavailable. If a tool is redefined here, its latest definition replaces the earlier one.";
const REMOVED_TOOLS_HEADER = "The following tools are no longer available. Do not call them:";
const REMOVED_NAMESPACES_HEADER =
  "The following namespaces are no longer available. Do not call tools in them unless those tools are declared in a later update:";
const NAMESPACE_INSTRUCTIONS_PREFIX = "Updated instructions for the {name} namespace:\n";
const NAMESPACE_INSTRUCTIONS_CLEARED =
  "The {name} namespace no longer has additional instructions.";
const NAME_SLOT = "{name}";

// The namespace Codex's own function tools declare under (`DEFAULT_FUNCTION_NAMESPACE`), which the deferred
// namespaces listing never names (`deferred_tool_namespaces` skips it), and Code Mode's exec tool in it.
const DEFAULT_NAMESPACE = "functions";
const EXEC_TOOL = "exec";

// The deferred namespaces listing (`tools.rs`): its tags, its group labels, and the byte cap of the rendered block.
const LISTING_OPEN = "<tools>";
const LISTING_CLOSE = "</tools>";
const LISTING_LABEL = "Deferred tool namespaces";
const ADDED_LABEL = "Added deferred tool namespaces";
const REMOVED_LABEL = "Removed deferred tool namespaces";
const LISTING_CAP = 4 * 1024;

// A map of strings, as serde reads a `BTreeMap<String, WorldStateHash>` and the namespaces' descriptions.
const isStringMap = Schema.is(Schema.Record(Schema.String, Schema.String));

// The markers a names-only listing writes into the stored values (`tools.rs`), under the `OmitToolNamespaceDescriptions` feature.
const NAMES_ONLY_MARKERS = [
  " (listed by name)",
  " (omitted from the names-only hint)",
  " (listed earlier, description omitted)",
  " (omitted from the expanded hint)",
];

/**
 * One update of the declared tools, placed as Codex places it (`Placement` in `context/world_state/mod.rs`): the
 * hint and the declaration are items of their own at the front, the namespace instructions a block that joins
 * the developer run, the removal notice a message of its own. The declaration update carries the live
 * declaration it takes its keys from.
 */
export type CatalogUpdate =
  | { readonly kind: "tools_update_hint"; readonly text: string }
  | {
      readonly kind: "additional_tools";
      readonly declaration: JsonObject;
      readonly tools: readonly JsonObject[];
    }
  | { readonly kind: "namespace_instructions"; readonly text: string }
  | { readonly kind: "tools_removed"; readonly text: string };

/** The kinds of the catalog's text updates, the ones a block carries. */
export type CatalogBlockKind = Exclude<CatalogUpdate["kind"], "additional_tools">;

/** The catalog a world records: each declaration's hash under its name, a member under `namespace.member`. */
type StoredHashes = ReadonlyMap<string, string>;

/** UTF-8 byte order, as Codex's BTreeMap orders names and paths. */
export function byUtf8Bytes(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
}

// A namespace or a built-in is named by its `name`, a built-in without one by its `type`
// (`definition_name` in `top_level_tools.rs`).
function definitionName(definition: JsonObject): string {
  return typeof definition.name === "string" ? definition.name : String(definition.type);
}

function isNamespace(definition: JsonObject): definition is JsonObject & { tools: JsonValue[] } {
  return Array.isArray(definition.tools);
}

function namespaceOf(key: string): string {
  return key.split(".", 1)[0] ?? key;
}

/** `value` as a map of strings, or nothing for any other value, which Codex's sections read as unknown state. */
export function stringMap(value: unknown): Record<string, string> | undefined {
  return isJsonObject(value) && isStringMap(value) ? value : undefined;
}

/**
 * Codex's hash of a declaration (`WorldStateHash::from_json` in `context/world_state/mod.rs`): sha1, in hex, over
 * serde_json's compact spelling of the value with every object's keys sorted (`sort_all_objects`).
 * json-stable-stringify spells the same bytes for the strings, integers, booleans and nesting a declaration holds;
 * a leaf the two spell apart (a float such as 1e-6) stops at the check against the profile's recorded hashes.
 */
function declarationHash(value: JsonValue): string {
  const text = stableStringify(value, { cmp: (a, b) => byUtf8Bytes(a.key, b.key) }) ?? "null";

  return createHash("sha1").update(text, "utf8").digest("hex");
}

/**
 * The hashes of a declaration's tools as `TopLevelToolsState::new` records them: a namespace header without its
 * `tools` under its name, each member under `namespace.member`, a built-in whole under its name or type.
 */
export function declaredHashes(tools: readonly JsonObject[]): Map<string, string> {
  const hashes = new Map<string, string>();
  for (const definition of tools) {
    const name = definitionName(definition);
    if (!isNamespace(definition)) {
      hashes.set(name, declarationHash(definition));
      continue;
    }

    const { tools: members, ...header } = definition;
    for (const member of members) {
      if (!isJsonObject(member))
        throw new Error(`the ${name} namespace declares a member that is no object`);
      hashes.set(`${name}.${definitionName(member)}`, declarationHash(member));
    }
    hashes.set(name, declarationHash(header));
  }

  return hashes;
}

/**
 * The stored catalog as serde reads a `TopLevelToolsSnapshot`: the flat map of hashes, or none where the world
 * keeps no catalog or one neither variant reads, which Codex then declares anew.
 *
 * @throws {Error} the snapshot is Code Mode's `WithExec` (two maps of hashes and an optional helper hash), whose
 * granular updates no probe has measured
 */
function storedHashes(stored: JsonValue | undefined): StoredHashes | undefined {
  if (!isJsonObject(stored)) return undefined;

  const helpers = ownValue(stored, "exec_helpers");
  const withExec =
    stringMap(ownValue(stored, "tools")) !== undefined &&
    stringMap(ownValue(stored, "exec")) !== undefined &&
    (helpers === undefined || helpers === null || typeof helpers === "string");
  if (withExec) {
    throw new Error(
      "the tool catalog snapshot is a `WithExec` snapshot under the granular exec mode (features.incremental_exec_tools, on by default from the 0.180.0 line), " +
        "whose updates no probe at 0.179.0 has measured, so use --live",
    );
  }

  const flat = stringMap(stored);

  return flat === undefined ? undefined : new Map(Object.entries(flat));
}

// Every hash the derivation computed over the profile's declaration must be the one the profile's own world
// recorded for it, name for name: the port is proven on this very catalog, or the derivation stops. A profile
// whose own snapshot is Code Mode's `WithExec` (the 0.180.0 line's default) stops as that shape, by name.
function checkedCurrent(
  declared: ReadonlyMap<string, string>,
  recorded: JsonValue | undefined,
): void {
  const expected = storedHashes(recorded);
  if (expected === undefined || !isDeepStrictEqual(declared, expected)) {
    throw new Error(
      "the derivation's hashes of the profile's tools declaration differ from the ones its world state recorded, so the port of Codex's hash does not hold for this catalog; use --live",
    );
  }
}

// A built-in's declaration goes whole where none was recorded; one recorded under another hash is a shape no
// probe has measured, the fence declaring namespaces alone.
function builtInUpdate(
  definition: JsonObject,
  name: string,
  stored: StoredHashes | undefined,
  changed: boolean,
): JsonObject | undefined {
  if (stored !== undefined && changed) {
    throw new Error(
      `the ${name} built-in tool's declaration differs from the stored world's; no probe has measured a changed built-in, so use --live`,
    );
  }

  return changed ? definition : undefined;
}

// The text a namespace whose header alone changed draws: its instructions under the prefix, or the cleared line.
function headerInstructions(definition: JsonObject, name: string): string {
  const description = typeof definition.description === "string" ? definition.description : "";

  // A replacer function, so a `$` in the name is kept as Rust's literal substitution keeps it.
  const named = (template: string): string => template.replace(NAME_SLOT, () => name);

  return description === ""
    ? named(NAMESPACE_INSTRUCTIONS_CLEARED)
    : named(NAMESPACE_INSTRUCTIONS_PREFIX) + description;
}

// The changed declarations and the namespace instruction updates (`render_declaration_updates`): a namespace
// with only its changed members, a built-in whole, and for a namespace whose header alone changed the
// instructions text; a namespace declared anew carries every member, since none was recorded.
function declarationUpdates(
  declaration: JsonObject,
  tools: readonly JsonObject[],
  current: ReadonlyMap<string, string>,
  stored: StoredHashes | undefined,
): CatalogUpdate[] {
  const changed = (name: string): boolean => stored?.get(name) !== current.get(name);
  const declared: JsonObject[] = [];
  const instructions: CatalogUpdate[] = [];
  for (const definition of tools) {
    const name = definitionName(definition);
    if (!isNamespace(definition)) {
      const update = builtInUpdate(definition, name, stored, changed(name));
      if (update !== undefined) declared.push(update);
      continue;
    }

    const members = definition.tools.filter(
      (member) => isJsonObject(member) && changed(`${name}.${definitionName(member)}`),
    );
    if (members.length > 0) {
      declared.push({ ...definition, tools: members });
      continue;
    }
    if (!changed(name)) continue;

    const text = headerInstructions(definition, name);
    if (text !== "") instructions.push({ kind: "namespace_instructions", text });
  }

  return [
    ...(declared.length === 0
      ? []
      : [{ kind: "additional_tools", declaration, tools: declared } as const]),
    ...instructions,
  ];
}

// Whether the declaration's default namespace holds a member the predicate accepts.
function defaultNamespaceHas(
  tools: readonly JsonObject[],
  accepts: (member: JsonObject) => boolean,
): boolean {
  return tools.some(
    (definition) =>
      definition.name === DEFAULT_NAMESPACE &&
      isNamespace(definition) &&
      definition.tools.some((member) => isJsonObject(member) && accepts(member)),
  );
}

// Whether a tool declaration names Code Mode's exec in the default namespace.
function declaresExec(tools: readonly JsonObject[]): boolean {
  return defaultNamespaceHas(
    tools,
    (member) => member.type === "custom" && member.name === EXEC_TOOL,
  );
}

// The spec types Codex's router sees as a plain tool (`ToolSpec::Function`, `ToolSpec::Freeform`).
const VISIBLE_SPEC_TYPES: ReadonlySet<unknown> = new Set(["function", "custom"]);

/**
 * Whether the catalog exposes the plain tool `name` to the model, as `exposes_tool` in Codex's router reads it: a
 * Code Mode tool name, which the custom exec of the default namespace carries, a member of the default namespace,
 * or a visible function or custom spec of the name at the top level; `declaration` and the live body's own
 * `tools` are read alike, so a default namespace among the tools exposes its members, and a member of another
 * namespace, or a namespace of the name, is not it.
 */
export function exposesTool(
  declaration: readonly JsonObject[],
  tools: readonly JsonObject[],
  name: string,
): boolean {
  const specs = [...declaration, ...tools];

  return (
    declaresExec(specs) ||
    defaultNamespaceHas(specs, (member) => member.name === name) ||
    specs.some(
      (spec) => !isNamespace(spec) && VISIBLE_SPEC_TYPES.has(spec.type) && spec.name === name,
    )
  );
}

// Where Codex's tool router may route a withdrawn tool that is now deferred instead of withdrawing it
// (`separate_deferred_tools`): through exec under Code Mode, or through a tool_search built-in; with neither
// declared, every withdrawal is a plain removal. A deferred tool of the default namespace, which the listing
// never names, arises only under config.toml keys home.ts refuses first.
function routedNamespaces(
  tools: readonly JsonObject[],
  deferred: ReadonlySet<string>,
): ReadonlySet<string> {
  const routes =
    declaresExec(tools) || tools.some((definition) => definition.type === "tool_search");

  return routes ? deferred : new Set();
}

// The removal notice (`append_removed_tools`): the stored namespaces gone whole, then the stored tools gone, each
// list in byte order, a tool under a gone namespace folded into it. A gone tool the router may route is refused,
// since the derivation has no router.
function removalNotice(
  current: ReadonlyMap<string, string>,
  stored: StoredHashes,
  deferred: ReadonlySet<string>,
): CatalogUpdate | undefined {
  const keys = [...stored.keys()].sort(byUtf8Bytes);
  const goneNamespaces = [
    ...new Set(
      keys
        .filter((key) => key.includes("."))
        .map(namespaceOf)
        .filter((namespace) => stored.has(namespace) && !current.has(namespace)),
    ),
  ].sort(byUtf8Bytes);
  const gone = keys.filter((key) => !current.has(key) && !goneNamespaces.includes(key));
  const routed = [...goneNamespaces, ...gone].filter((key) => deferred.has(namespaceOf(key)));
  if (routed.length > 0) {
    throw new Error(
      `the stored world declares ${routed.join(", ")} under a deferred namespace, which Codex's tool router may send through a deferred route instead of withdrawing; the derivation has no copy of the router, so use --live`,
    );
  }

  const goneTools = gone.filter((key) => !goneNamespaces.includes(namespaceOf(key)));
  if (goneNamespaces.length === 0 && goneTools.length === 0) return undefined;

  const sections = [
    [REMOVED_NAMESPACES_HEADER, goneNamespaces],
    [REMOVED_TOOLS_HEADER, goneTools],
  ] as const;
  const text = sections
    .filter(([, names]) => names.length > 0)
    .map(([header, names]) => [header, ...names.map((name) => `- ${name}`)].join("\n"))
    .join("\n\n");

  return { kind: "tools_removed", text };
}

/**
 * What Codex sends for the declared tools at a turn of an incremental window (`TopLevelToolsState::render_diff`
 * under a flat snapshot): nothing while the stored hashes match the profile's `declaration` item; the whole
 * declaration anew where the stored world keeps none it can read; else the hint, the changed declarations, the
 * namespace instructions, and the removal notice, each only where it has content.
 *
 * @param recorded - the profile's own `top_level_tools` state, which must hash the declaration the same
 * @param deferred - the profile's deferred namespaces, whose tools the router routes instead of withdrawing
 * @throws {Error} the hash port does not hold for this catalog, the stored snapshot is Code Mode's, a built-in
 * changed, or a withdrawal may take a deferred route
 */
export function catalogUpdates(
  declaration: JsonObject,
  recorded: JsonValue | undefined,
  stored: JsonValue | undefined,
  deferred: ReadonlySet<string>,
): CatalogUpdate[] {
  const tools = Array.isArray(declaration.tools) ? declaration.tools.filter(isJsonObject) : [];
  const current = declaredHashes(tools);
  checkedCurrent(current, recorded);
  const previous = storedHashes(stored);
  const updates = declarationUpdates(declaration, tools, current, previous);
  if (previous === undefined) return updates;

  const notice = removalNotice(current, previous, routedNamespaces(tools, deferred));
  const declaring = updates.findIndex(
    (update) =>
      update.kind === "additional_tools" &&
      update.tools.some((definition) => definition.type === "namespace"),
  );
  // The hint goes once before the first declaration that carries a namespace, and only against a known catalog.
  if (declaring >= 0)
    updates.splice(declaring, 0, { kind: "tools_update_hint", text: TOOL_UPDATE_HINT });

  return notice === undefined ? updates : [...updates, notice];
}

function hasMarker(namespaces: Readonly<Record<string, string>>): boolean {
  return Object.values(namespaces).some((value) => NAMES_ONLY_MARKERS.includes(value));
}

function rows(entries: readonly (readonly [string, string])[]): string {
  return entries
    .map(([name, description]) =>
      description === "" ? `- ${name}\n` : `- ${name}: ${description}\n`,
    )
    .join("");
}

// The groups the listing renders (`ToolsState::render_diff`): every current namespace where the stored world
// keeps no state Codex can read, else what was added, then what was removed, each group in byte order.
function listingGroups(
  stored: Readonly<Record<string, string>> | undefined,
  current: Readonly<Record<string, string>>,
): (readonly [string, (readonly [string, string])[]])[] {
  const byName = (a: readonly [string, string], b: readonly [string, string]): number =>
    byUtf8Bytes(a[0], b[0]);
  if (stored === undefined) return [[LISTING_LABEL, Object.entries(current).sort(byName)]];

  const added = Object.entries(current)
    .filter(([name, description]) => ownValue(stored, name) !== description)
    .sort(byName);
  const removed = Object.entries(stored)
    .filter(([name]) => ownValue(current, name) === undefined)
    .sort(byName);

  return [[ADDED_LABEL, added] as const, [REMOVED_LABEL, removed] as const].filter(
    ([, entries]) => entries.length > 0,
  );
}

/**
 * The `<tools>` block a turn carries for the deferred namespaces (`ToolsState::render_diff` under descriptions,
 * then `render_namespace_groups` without a tracked hint): every one of the profile's `current` namespaces where
 * the `stored` world keeps none Codex can read, else the added namespaces, then the removed, each as
 * `- name: description`; nothing while every stored name stands with its description.
 *
 * @throws {Error} a value carries a names-only marker, the profile lists no namespace against a stored set (the
 * emptied listing's closing line is unmeasured), or the block would cross Codex's byte cap, past which it omits
 * names or cuts descriptions
 */
export function namespacesListing(
  stored: Readonly<Record<string, string>> | undefined,
  current: Readonly<Record<string, string>>,
): string | undefined {
  if ((stored !== undefined && hasMarker(stored)) || hasMarker(current)) {
    throw new Error(
      "the deferred namespaces carry a names-only listing marker, whose listing no probe has measured, so use --live",
    );
  }
  if (isDeepStrictEqual(stored ?? {}, current)) return undefined;
  if (Object.keys(current).length === 0) {
    throw new Error(
      "the stored world names deferred tool namespaces where the profile lists none; the listing Codex then sends, closing on the line that none remain, is unmeasured, so use --live",
    );
  }

  const groups = listingGroups(stored, current);
  const body = groups.map(([label, entries]) => `${label}:\n${rows(entries)}`).join("");
  const text = `${LISTING_OPEN}\n${body}${LISTING_CLOSE}`;
  const bytes = Buffer.byteLength(text, "utf8");
  if (bytes > LISTING_CAP) {
    throw new Error(
      `the deferred namespaces listing would run to ${bytes} bytes against Codex's cap of ${LISTING_CAP}, past which it omits names or cuts descriptions in a shape no probe has measured, so use --live`,
    );
  }

  return text;
}
