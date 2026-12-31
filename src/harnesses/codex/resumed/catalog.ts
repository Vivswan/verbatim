// The Responses Lite tool catalog an incremental window compares on resume, and what Codex sends when it moved:
// the declared tools by their hashes (`top_level_tools`), the exec catalog's entries under the granular exec mode,
// and the deferred namespaces listing (`tools`). Each rule here is a port of the section's `render_diff` at
// rust-v0.180.0, `context/world_state/top_level_tools.rs` and `context/world_state/tools.rs`, with the names-only
// listing left out and refused by name, and each rendered text measured in the fence on the probe's own rollout
// with its stored world edited.
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { Schema } from "effect";
import stableStringify from "json-stable-stringify";
import {
  byUtf8Bytes,
  isJsonObject,
  type JsonObject,
  type JsonValue,
  ownValue,
} from "../../../shared/json.ts";
import { CODEX_VERSION } from "../harness/records.ts";

// The wording Codex ships for the catalog items (`ResolvedIncrementalToolMessages::new` in
// `prompts/src/model_messages/incremental_tools.rs`); no entry of the bundled catalog overrides it at 0.180.0.
const TOOL_UPDATE_HINT =
  "This is an incremental tools update. Previously declared tools remain available for direct calls unless explicitly marked unavailable. If a tool is redefined here, its latest definition replaces the earlier one.";
const REMOVED_TOOLS_HEADER = "The following tools are no longer available. Do not call them:";
const REMOVED_NAMESPACES_HEADER =
  "The following namespaces are no longer available. Do not call tools in them unless those tools are declared in a later update:";
const NAMESPACE_INSTRUCTIONS_PREFIX = "Updated instructions for the {name} namespace:\n";
const NAMESPACE_INSTRUCTIONS_CLEARED =
  "The {name} namespace no longer has additional instructions.";
const NAME_SLOT = "{name}";
const EXEC_UPDATE_HINT =
  "Use these definitions and namespace instructions with `functions.exec`. Each replaces its earlier version in full. Unlisted tools keep their latest definitions and `tools` methods.";
const EXEC_REMOVED_HEADER =
  "Listed `Tool:` entries are unavailable until redefined or rediscovered. `Namespace instructions:` removes guidance only. Unlisted entries are unchanged.";

// The namespace Codex's own function tools declare under (`DEFAULT_FUNCTION_NAMESPACE`), which the deferred
// namespaces listing never names (`deferred_tool_namespaces` skips it), and Code Mode's exec tool in it.
const DEFAULT_NAMESPACE = "functions";
const EXEC_TOOL = "exec";
const EXEC_KEY = `${DEFAULT_NAMESPACE}.${EXEC_TOOL}`;
const EXEC_UPDATE_NAMESPACE = `## Namespace: ${DEFAULT_NAMESPACE}\n`;

// The exec catalog's entries as the exec declaration's description holds them (`build_exec_tool_description_and_definitions`
// in `code-mode-protocol/src/description.rs`): a block opening after a blank line on a tool's heading, whose first
// backticked name is the entry's identifier, or on a namespace's, whose first line names the namespace.
const ENTRY_OPENING = /(?<=^|\n\n)(?=## |### `)/g;
const TOOL_HEADING = /^### `([^`]+)`/;
const NAMESPACE_HEADING = "## ";
const TOOL_ENTRY_PREFIX = "Tool: tools.";
const NAMESPACE_ENTRY_PREFIX = "Namespace instructions: ";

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
 * the developer run, the removal notice, the exec update and the exec removal each a message of its own. The
 * declaration update carries the live declaration it takes its keys from.
 */
export type CatalogUpdate =
  | { readonly kind: "tools_update_hint"; readonly text: string }
  | {
      readonly kind: "additional_tools";
      readonly declaration: JsonObject;
      readonly tools: readonly JsonObject[];
    }
  | { readonly kind: "namespace_instructions"; readonly text: string }
  | { readonly kind: "tools_removed"; readonly text: string }
  | { readonly kind: "exec_update"; readonly text: string }
  | { readonly kind: "exec_removed"; readonly text: string };

/** The kinds of the catalog's text updates, the ones a block carries. */
export type CatalogBlockKind = Exclude<CatalogUpdate["kind"], "additional_tools">;

/** The catalog a world records: each declaration's hash under its name, a member under `namespace.member`. */
type StoredHashes = ReadonlyMap<string, string>;

/**
 * The stored catalog as serde reads a `TopLevelToolsSnapshot`, an untagged enum tried `WithExec` first: the
 * declarations' hashes alone (`ToolsOnly`), or under the granular exec mode (`incremental_exec_tools`, on by
 * default since 0.180.0) the exec entries' hashes beside them with the helper signatures' hash, absent while exec
 * is not advertised (`WithExec`).
 */
type StoredSnapshot =
  | { readonly kind: "flat"; readonly tools: StoredHashes }
  | {
      readonly kind: "exec";
      readonly tools: StoredHashes;
      readonly exec: ReadonlyMap<string, string>;
      readonly execHelpers: string | undefined;
    };

type ExecSnapshot = Extract<StoredSnapshot, { kind: "exec" }>;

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

// The stored catalog as serde reads a `TopLevelToolsSnapshot`: `WithExec` where `tools` and `exec` are maps of
// hashes and `exec_helpers` is absent, null or a hash; else the flat map (`ToolsOnly`); none where the world keeps
// no catalog or one neither variant reads, which Codex then declares anew.
function storedSnapshot(stored: JsonValue | undefined): StoredSnapshot | undefined {
  if (!isJsonObject(stored)) return undefined;

  const helpers = ownValue(stored, "exec_helpers");
  const tools = stringMap(ownValue(stored, "tools"));
  const exec = stringMap(ownValue(stored, "exec"));
  const readable = helpers === undefined || helpers === null || typeof helpers === "string";
  if (tools !== undefined && exec !== undefined && readable) {
    return {
      kind: "exec",
      tools: new Map(Object.entries(tools)),
      exec: new Map(Object.entries(exec)),
      execHelpers: typeof helpers === "string" ? helpers : undefined,
    };
  }

  const flat = stringMap(stored);

  return flat === undefined ? undefined : { kind: "flat", tools: new Map(Object.entries(flat)) };
}

// Every hash the derivation computed over the profile's declaration must be the one the profile's own world
// recorded for it, name for name: the port is proven on this very catalog, or the derivation stops. A profile
// declaring exec records the exec entries beside them since 0.180.0, so one recording the flat map predates the
// pin, whatever the stored world holds.
function checkedCurrent(
  declared: ReadonlyMap<string, string>,
  recorded: JsonValue | undefined,
  exec: JsonObject | undefined,
): StoredSnapshot {
  const expected = storedSnapshot(recorded);
  if (expected === undefined || !isDeepStrictEqual(declared, expected.tools)) {
    throw new Error(
      "the derivation's hashes of the profile's tools declaration differ from the ones its world state recorded, so the port of Codex's hash does not hold for this catalog; use --live",
    );
  }
  if (exec !== undefined && expected.kind !== "exec") {
    throw new Error(
      `the profile's own catalog snapshot is the flat map where the granular exec mode records the exec entries beside it (\`WithExec\`, ${CODEX_VERSION}), so the profile predates the pinned version; rebuild it`,
    );
  }

  return expected;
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
// instructions text; a namespace declared anew carries every member, since none was recorded. Against a known
// catalog the granular exec mode leaves the exec member to `execUpdates` (`managed`).
function declarationUpdates(
  declaration: JsonObject,
  tools: readonly JsonObject[],
  current: ReadonlyMap<string, string>,
  stored: StoredHashes | undefined,
  managed: boolean,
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
      (member) =>
        isJsonObject(member) &&
        !(managed && name === DEFAULT_NAMESPACE && definitionName(member) === EXEC_TOOL) &&
        changed(`${name}.${definitionName(member)}`),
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

// The exec declaration as the granular exec mode sends it alone: the default namespace with its custom exec
// member (Code Mode's exec), nothing where the declaration names none.
function execDeclaration(tools: readonly JsonObject[]): JsonObject | undefined {
  for (const definition of tools) {
    if (definition.name !== DEFAULT_NAMESPACE || !isNamespace(definition)) continue;

    const exec = definition.tools.find(
      (member) => isJsonObject(member) && member.type === "custom" && member.name === EXEC_TOOL,
    );
    if (exec !== undefined) return { ...definition, tools: [exec] };
  }

  return undefined;
}

// Whether a tool declaration names Code Mode's exec in the default namespace.
function declaresExec(tools: readonly JsonObject[]): boolean {
  return execDeclaration(tools) !== undefined;
}

// The exec catalog's entries in catalog order, each under the key Codex records it by: a block runs from its
// heading to the blank line before the next.
function execEntries(description: string): [key: string, text: string][] {
  const openings = [...description.matchAll(ENTRY_OPENING)].map((match) => match.index);

  return openings.map((start, index) => {
    const next = openings[index + 1];
    const text = description.slice(start, next === undefined ? undefined : next - 2);
    const tool = TOOL_HEADING.exec(text);
    if (tool !== null) return [`${TOOL_ENTRY_PREFIX}${tool[1]}`, text];

    const newline = text.indexOf("\n");
    const name = text.slice(NAMESPACE_HEADING.length, newline < 0 ? undefined : newline);

    return [`${NAMESPACE_ENTRY_PREFIX}${name}`, text];
  });
}

// The exec member's description, which the exec declaration holds as its one member.
function execDescription(exec: JsonObject): string {
  const [member] = Array.isArray(exec.tools) ? exec.tools : [];

  return isJsonObject(member) && typeof member.description === "string" ? member.description : "";
}

// Every entry the split finds must hash to the one the profile's own world recorded under its key, and none
// beyond them: the split is proven on this very catalog, or the composition stops.
function heldEntries(
  exec: JsonObject,
  recorded: ReadonlyMap<string, string>,
): [key: string, text: string][] {
  const entries = execEntries(execDescription(exec));
  const hashes = new Map(entries.map(([key, text]) => [key, declarationHash(text)]));
  if (!isDeepStrictEqual(hashes, new Map(recorded))) {
    throw new Error(
      "the derivation's split of the profile's exec declaration into catalog entries does not hash to the ones its world state recorded, so the port of Codex's exec catalog does not hold for this profile; use --live",
    );
  }

  return entries;
}

// What the granular exec mode draws against a stored `WithExec` snapshot (`append_exec_updates`, measured at
// 0.180.0 on the probe's rollout with its stored world edited): moved helper signatures the exec declaration as
// an item of its own; else a changed or added entry the exec update, the entries' texts in catalog order under
// the hint and the namespace line; then a gone entry the removal fragment, the keys in byte order.
function granularUpdates(
  declaration: JsonObject,
  exec: JsonObject,
  previous: ExecSnapshot,
  recorded: ExecSnapshot,
): CatalogUpdate[] {
  const updates: CatalogUpdate[] = [];
  const moved = [...recorded.exec].some(([key, hash]) => previous.exec.get(key) !== hash);
  if (previous.execHelpers !== recorded.execHelpers) {
    updates.push({ kind: "additional_tools", declaration, tools: [exec] });
  } else if (moved) {
    const texts = heldEntries(exec, recorded.exec)
      .filter(([key]) => previous.exec.get(key) !== recorded.exec.get(key))
      .map(([, text]) => text);
    updates.push({
      kind: "exec_update",
      text: `${EXEC_UPDATE_HINT}\n\n${EXEC_UPDATE_NAMESPACE}${texts.join("\n\n")}`,
    });
  }

  const gone = [...previous.exec.keys()].filter((key) => !recorded.exec.has(key)).sort(byUtf8Bytes);
  if (gone.length > 0) {
    updates.push({ kind: "exec_removed", text: `${EXEC_REMOVED_HEADER}\n- ${gone.join("\n- ")}` });
  }

  return updates;
}

// What the granular exec mode draws for exec against a known catalog (`append_exec_updates`): a flat stored
// snapshot draws nothing while its exec hash stands and the exec declaration as an item of its own, after the
// removal notice, where it moved (measured at 0.180.0: the field's shape, a moved exec beside withdrawn keys and
// beside a moved member); a `WithExec` snapshot draws the granular updates.
function execUpdates(
  declaration: JsonObject,
  exec: JsonObject,
  current: ReadonlyMap<string, string>,
  previous: StoredSnapshot,
  recorded: ExecSnapshot,
): CatalogUpdate[] {
  if (previous.kind === "exec") return granularUpdates(declaration, exec, previous, recorded);
  if (previous.tools.get(EXEC_KEY) === current.get(EXEC_KEY)) return [];

  return [{ kind: "additional_tools", declaration, tools: [exec] }];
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
 * What Codex sends for the declared tools at a turn of an incremental window (`TopLevelToolsState::render_diff`):
 * nothing while the stored snapshot matches the profile's `declaration` item and exec catalog; the whole
 * declaration anew where the stored world keeps none it can read; else the hint, the changed declarations, the
 * namespace instructions, the removal notice, and the exec catalog's updates last, each only where it has content.
 *
 * @param recorded - the profile's own `top_level_tools` state, which must hash the declaration the same
 * @param deferred - the profile's deferred namespaces, whose tools the router routes instead of withdrawing
 * @param granular - whether the home keeps the granular exec mode on (`features.incremental_exec_tools`); off, the exec member is compared like any other and no exec update is drawn
 * @throws {Error} the hash port fails, the profile predates the exec mode, the exec entries' split does not hash, a built-in changed, or a withdrawal may take a deferred route
 */
export function catalogUpdates(
  declaration: JsonObject,
  recorded: JsonValue | undefined,
  stored: JsonValue | undefined,
  deferred: ReadonlySet<string>,
  granular: boolean,
): CatalogUpdate[] {
  const tools = Array.isArray(declaration.tools) ? declaration.tools.filter(isJsonObject) : [];
  const current = declaredHashes(tools);
  const exec = execDeclaration(tools);
  const profile = checkedCurrent(current, recorded, exec);
  const previous = storedSnapshot(stored);
  // Only an advertised exec under the switch, against a known catalog, gets granular updates (`exec_definitions`).
  const granularExec =
    granular && previous !== undefined && exec !== undefined && profile.kind === "exec"
      ? { exec, profile, previous }
      : undefined;
  const updates = declarationUpdates(
    declaration,
    tools,
    current,
    previous?.tools,
    granularExec !== undefined,
  );
  if (previous === undefined) return updates;

  const notice = removalNotice(current, previous.tools, routedNamespaces(tools, deferred));
  const execCatalog =
    granularExec === undefined
      ? []
      : execUpdates(
          declaration,
          granularExec.exec,
          current,
          granularExec.previous,
          granularExec.profile,
        );
  const ordered = [...updates, ...(notice === undefined ? [] : [notice]), ...execCatalog];
  const declaring = ordered.findIndex(
    (update) =>
      update.kind === "additional_tools" &&
      update.tools.some((definition) => definition.type === "namespace"),
  );
  // The hint goes once before the first declaration that carries a namespace, and only against a known catalog.
  if (declaring >= 0)
    ordered.splice(declaring, 0, { kind: "tools_update_hint", text: TOOL_UPDATE_HINT });

  return ordered;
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
