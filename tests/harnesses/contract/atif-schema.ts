// The ATIF schema walked for the writers' differentials and censuses: every optional property of a step, an
// action, the trajectory, and the agent, and every leaf of the records a store holds in part (metrics, model,
// compaction), each with a value of its shape (`atifPaths`, the paths the differentials edit); and under them every
// leaf of every object and list the schema opens (a part's text and media source, an error's code, an environment's
// cwd) with the required keys (`atifFields`, the paths a census classifies), so a harness's table of what it carries,
// refuses, or answers for itself is held to the schema both ways and a field ATIF gains fails every harness until
// it is classified.
import atifRecord from "../../../src/atif/schema/atif-record.schema.json" with { type: "json" };
import canonicalActions from "../../../src/atif/schema/canonical-actions.schema.json" with {
  type: "json",
};
import commonDefs from "../../../src/atif/schema/common-defs.schema.json" with { type: "json" };
import type { FieldKey } from "../../../src/harnesses/contract/records.ts";
import type { JsonValue } from "../../../src/shared/json.ts";

interface AtifNode {
  readonly $ref?: string;
  readonly type?: string | readonly string[];
  readonly properties?: Record<string, AtifNode>;
  readonly required?: readonly string[];
  readonly items?: AtifNode;
  readonly enum?: readonly JsonValue[];
  readonly const?: JsonValue;
  readonly oneOf?: readonly AtifNode[];
  readonly anyOf?: readonly AtifNode[];
  readonly allOf?: readonly AtifNode[];
  readonly then?: AtifNode;
  readonly else?: AtifNode;
  readonly additionalProperties?: AtifNode | boolean;
  readonly format?: string;
}

// One schema file: a node of its own (the record schema's root declares properties and branches) with its definitions.
interface AtifSchema extends AtifNode {
  readonly $defs: Record<string, AtifNode>;
}

const ATIF_SCHEMAS: Readonly<Record<string, AtifSchema>> = {
  "atif-record.schema.json": atifRecord as unknown as AtifSchema,
  "common-defs.schema.json": commonDefs as unknown as AtifSchema,
  "canonical-actions.schema.json": canonicalActions as unknown as AtifSchema,
};
const ISO_TIME = "2026-03-05T02:00:00.000Z";
// Shapes the walk does not build: a part is a text part, bytes a digest, maps one example entry.
const SHAPED_REFS: Readonly<Record<string, JsonValue>> = {
  Timestamp: ISO_TIME,
  Sha256Urn: `urn:sha256:${"0".repeat(64)}`,
  ContentPart: { type: "text", text: "example" },
  OutputContentPart: { type: "text", text: "example" },
  JsonObject: { example: "value" },
  Extensions: { "com.example.vendor": { example: true } },
};

/** A record kind the ATIF schema types and the differentials edit, by its name in the schema. */
export type AtifShape = "step" | "action" | "trajectory" | "agent";

/**
 * The shapes the family edits: the definition and the names the differentials leave out: the required keys
 * (REQUIRED_KEYS, which the census classifies and no edit deletes), the wire-only numbering hydrate assigns
 * (`step_id`, `step_count`), and the agent, a shape of its own under the trajectory.
 */
export const ATIF_SHAPES: Readonly<Record<AtifShape, { ref: string; skip: readonly string[] }>> = {
  step: { ref: "atif-record.schema.json#/$defs/Step", skip: ["step_id", "source"] },
  action: { ref: "atif-record.schema.json#/$defs/Action", skip: ["action_id", "name"] },
  trajectory: {
    ref: "atif-record.schema.json#/$defs/TrajectoryProperties",
    skip: ["agent", "step_count"],
  },
  agent: { ref: "common-defs.schema.json#/$defs/AgentMetadata", skip: ["name"] },
};
/** The keys the schema requires of each shape: identity every writer carries or answers for, never edited away. */
export const REQUIRED_KEYS: Readonly<Record<AtifShape, readonly string[]>> = {
  step: ["source"],
  action: ["action_id", "name"],
  trajectory: [],
  agent: ["name"],
};
// Definitions the census takes as one value: maps, opaque payloads, and the canonical action union.
const LEAF_REFS: ReadonlySet<string> = new Set([
  "JsonObject",
  "Extensions",
  "ModifiedFieldsMap",
  "CanonicalActionStrict",
]);
// Lists whose elements are a shape of their own (the action), so the census does not open them again.
const SHAPE_LISTS: ReadonlySet<string> = new Set(["step.actions"]);
// What a leaf under a holder of one class may be on its own beside the class it inherits: under a refused or
// derived holder nothing else (the drop or the derivation takes the subtree), under an own holder a refusal by
// path (the store answers for the container and may still refuse a given leaf), never a carried claim.
const BESIDE_HOLDER: Readonly<Record<string, readonly string[]>> = {
  refused: ["refused"],
  derived: ["derived"],
  own: ["own", "refused"],
};
/** The objects the store holds in part, edited and classified leaf by leaf. */
const ATIF_LEAVES: Readonly<Record<string, string>> = {
  "step.metrics": "common-defs.schema.json#/$defs/StepMetrics",
  "step.model": "common-defs.schema.json#/$defs/ModelMetadata",
  "step.compaction": "common-defs.schema.json#/$defs/CompactionInfo",
  "agent.model": "common-defs.schema.json#/$defs/ModelMetadata",
};

/** One editable path of the schema: where it sits, its keys from the shape, and the node that shapes its value. */
export interface AtifPath {
  readonly path: string;
  readonly shape: AtifShape;
  readonly keys: readonly string[];
  readonly node: AtifNode;
  readonly from: string;
}

/**
 * One field of the census: an editable path, a required key, or a leaf under an editable path's object or list
 * (a list's leaves by its first element). `holder` is the editable path a leaf sits under, so a census gives it
 * the holder's class where the holder is refused, own, or derived whole (`censusOf`); an editable path or a
 * required key is under none.
 */
export interface AtifField {
  readonly path: string;
  readonly shape: AtifShape;
  readonly keys: readonly FieldKey[];
  readonly node: AtifNode;
  readonly from: string;
  readonly holder: string | undefined;
}

/** The node a `$ref` names, with the file it was found in. */
export function atifDef(ref: string, from: string): [AtifNode, string] {
  const [file = "", hash = ""] = ref.split("#");
  const source = file === "" ? from : file;
  const node = ATIF_SCHEMAS[source]?.$defs[hash.replace("/$defs/", "")];
  if (node === undefined) throw new Error(`no ATIF definition ${ref}`);

  return [node, source];
}

/**
 * A definition's properties through $ref and every composition (a property under any branch is one the shape
 * may carry), each with the file it came from, and the names allOf requires.
 */
function atifProperties(
  node: AtifNode,
  from: string,
): { properties: Record<string, [AtifNode, string]>; required: string[] } {
  if (node.$ref !== undefined) {
    const [target, source] = atifDef(node.$ref, from);

    return atifProperties(target, source);
  }

  const properties: Record<string, [AtifNode, string]> = {};
  for (const [name, child] of Object.entries(node.properties ?? {}))
    properties[name] = [child, from];
  const required = [...(node.required ?? [])];
  for (const branch of [...(node.allOf ?? []), ...(node.anyOf ?? []), ...(node.oneOf ?? [])]) {
    const inner = atifProperties(branch, from);
    for (const [name, entry] of Object.entries(inner.properties)) properties[name] = entry;
    if (node.allOf?.includes(branch)) required.push(...inner.required);
  }

  return { properties, required };
}

/** A value of a scalar or list node: strings by format, numbers one, lists of one element, maps of one entry. */
function shapedScalar(node: AtifNode, from: string, depth: number): JsonValue {
  const type = Array.isArray(node.type) ? node.type[0] : node.type;
  if (type === "string") return node.format === "date-time" ? ISO_TIME : "example";
  if (type === "integer" || type === "number") return 1;
  if (type === "boolean") return true;
  if (type === "array")
    return node.items === undefined ? [] : [shaped(node.items, from, depth + 1)];
  if (typeof node.additionalProperties === "object")
    return { example: shaped(node.additionalProperties, from, depth + 1) };

  return {};
}

/** A value of the node's shape: every property at the top, the required ones below, one element per list. */
export function shaped(node: AtifNode, from: string, depth = 0): JsonValue {
  if (node.$ref !== undefined) {
    const known = SHAPED_REFS[node.$ref.slice(node.$ref.lastIndexOf("/") + 1)];
    if (known !== undefined) return known;

    const [target, source] = atifDef(node.$ref, from);

    return shaped(target, source, depth);
  }

  if (node.const !== undefined) return node.const;
  if (node.enum !== undefined) return node.enum[0] ?? "example";
  const first = node.oneOf?.[0] ?? node.anyOf?.[0];
  if (first !== undefined) return shaped(first, from, depth);
  if (node.allOf === undefined && node.properties === undefined)
    return shapedScalar(node, from, depth);

  const { properties, required } = atifProperties(node, from);
  const out: Record<string, JsonValue> = {};
  for (const [name, [child, source]] of Object.entries(properties)) {
    if (depth === 0 || required.includes(name)) out[name] = shaped(child, source, depth + 1);
  }

  return out;
}

/** Every path the schema offers the family, as ATIF_FIELDS must name them. */
export function atifPaths(): AtifPath[] {
  const paths: AtifPath[] = [];
  for (const [shape, { ref, skip }] of Object.entries(ATIF_SHAPES) as [
    AtifShape,
    { ref: string; skip: readonly string[] },
  ][]) {
    const [node, from] = atifDef(ref, "atif-record.schema.json");
    for (const [leaf, [child, source]] of Object.entries(atifProperties(node, from).properties)) {
      if (skip.includes(leaf) || `${shape}.${leaf}` in ATIF_LEAVES) continue;

      paths.push({ path: `${shape}.${leaf}`, shape, keys: [leaf], node: child, from: source });
    }
  }

  for (const [object, ref] of Object.entries(ATIF_LEAVES)) {
    const [node, from] = atifDef(ref, "atif-record.schema.json");
    const [shape, field = ""] = object.split(".") as [AtifShape, string];
    for (const [leaf, [child, source]] of Object.entries(atifProperties(node, from).properties)) {
      paths.push({
        path: `${object}.${leaf}`,
        shape,
        keys: [field, leaf],
        node: child,
        from: source,
      });
    }
  }

  return paths;
}

// The node a field's value takes, through `$ref`, with the name of the definition it reached (for the leaf refs).
function resolved(node: AtifNode, from: string): [AtifNode, string, string | undefined] {
  if (node.$ref === undefined) return [node, from, undefined];

  const name = node.$ref.slice(node.$ref.lastIndexOf("/") + 1);
  const [target, source] = atifDef(node.$ref, from);
  const [deeper, deeperFrom, deeperName] = resolved(target, source);

  return [deeper, deeperFrom, deeperName ?? name];
}

// A node's subschemas that describe the same value, as the validator expands them; `if` is a predicate, not a shape.
function branches(node: AtifNode): AtifNode[] {
  const found = [...(node.allOf ?? []), ...(node.anyOf ?? []), ...(node.oneOf ?? [])];
  if (node.then !== undefined) found.push(node.then);
  if (node.else !== undefined) found.push(node.else);

  return found;
}

// Every property of a node and of its inline structure (the branches, list items, map values); a `$ref` is a leaf
// here, resolved by the caller, since every definition is walked on its own.
function inlineProperties(node: AtifNode): [string, AtifNode][] {
  const found: [string, AtifNode][] = [];
  for (const [name, child] of Object.entries(node.properties ?? {})) {
    found.push([name, child], ...inlineProperties(child));
  }
  for (const branch of branches(node)) found.push(...inlineProperties(branch));
  if (node.items !== undefined) found.push(...inlineProperties(node.items));
  if (typeof node.additionalProperties === "object") {
    found.push(...inlineProperties(node.additionalProperties));
  }

  return found;
}

/**
 * The names of the properties the ATIF schema types as free JSON, `additionalProperties: true` with no property
 * declared (its `JsonObject`), through the root and every definition of the three files: the payloads no walk
 * descends into, which OPAQUE_KEYS in src/harnesses/contract/records.ts names.
 */
export function freeJsonKeys(): Set<string> {
  const names = new Set<string>();
  for (const [file, schema] of Object.entries(ATIF_SCHEMAS)) {
    for (const holder of [schema, ...Object.values(schema.$defs)]) {
      for (const [name, child] of inlineProperties(holder)) {
        const [node] = resolved(child, file);
        if (node.additionalProperties === true && node.properties === undefined) names.add(name);
      }
    }
  }

  return names;
}

// Every field under one: a list's by its first element, an object's by name, each followed down to its leaves.
function leavesUnder(field: AtifField, holder: string): AtifField[] {
  const [node, from, name] = resolved(field.node, field.from);
  if (name !== undefined && LEAF_REFS.has(name)) return [];
  if (node.type === "array") {
    if (node.items === undefined) return [];

    return leavesUnder({ ...field, keys: [...field.keys, 0], node: node.items, from }, holder);
  }

  const { properties } = atifProperties(node, from);

  return Object.entries(properties).flatMap(([leaf, [child, source]]) => {
    const under: AtifField = {
      path: `${field.path}.${leaf}`,
      shape: field.shape,
      keys: [...field.keys, leaf],
      node: child,
      from: source,
      holder,
    };
    const below = leavesUnder(under, holder);

    return below.length === 0 ? [under] : below;
  });
}

/**
 * Every field a census classifies: the required keys of each shape, each editable path, and the leaves under an
 * editable path whose value is an object or a list of objects, so a part's text, an error's code, and an
 * environment's cwd are each a field of their own beside the content, error, or environments that hold them.
 */
export function atifFields(): AtifField[] {
  const required = (Object.entries(REQUIRED_KEYS) as [AtifShape, readonly string[]][]).flatMap(
    ([shape, keys]) => {
      const [node, from] = atifDef(ATIF_SHAPES[shape].ref, "atif-record.schema.json");
      const { properties } = atifProperties(node, from);

      return keys.map((key): AtifField => {
        const [child, source] = properties[key] ?? [{}, from];

        return {
          path: `${shape}.${key}`,
          shape,
          keys: [key],
          node: child,
          from: source,
          holder: undefined,
        };
      });
    },
  );

  return [
    ...required,
    ...atifPaths().flatMap((editable) => {
      const field: AtifField = { ...editable, holder: undefined };

      return SHAPE_LISTS.has(editable.path)
        ? [field]
        : [field, ...leavesUnder(field, editable.path)];
    }),
  ];
}

/**
 * The census: each field with its classes. A leaf under a holder refused, own, or derived whole inherits that
 * class; a class of its own the holder's class does not allow beside it (BESIDE_HOLDER) stands beside the
 * inherited one, so the overlap shows at the leaf; under a carried holder each leaf stands on its own
 * classification; a holder in no list or in two reports once, at the holder, its leaves saying only whose they are.
 */
export function censusOf(
  fields: readonly AtifField[],
  classify: (path: string) => readonly string[],
): [string, readonly string[]][] {
  return fields.map((field) => {
    const own = classify(field.path);
    if (field.holder === undefined) return [field.path, own];

    const above = classify(field.holder);
    if (above.length !== 1) return [field.path, own.length > 0 ? own : [`under ${field.holder}`]];

    const [inherited = ""] = above;
    const allowed = BESIDE_HOLDER[inherited];
    if (allowed === undefined) return [field.path, own];
    if (own.length === 0) return [field.path, [inherited]];

    const beside = own.filter((kind) => !allowed.includes(kind));

    return [field.path, beside.length === 0 ? own : [inherited, ...beside]];
  });
}

/** The faults of a census of fields and their classes: a field in no class, or in more than one, one line each. */
export function placementFaults(census: Iterable<readonly [string, readonly string[]]>): string[] {
  return [...census].flatMap(([path, classes]) => {
    if (classes.length === 1) return [];

    return [
      classes.length === 0
        ? `${path}: in no list`
        : `${path}: in ${classes.length} lists (${classes.join(", ")})`,
    ];
  });
}
