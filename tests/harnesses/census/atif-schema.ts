// The ATIF schema walked for the writers' differentials and censuses: every optional property of a step, an
// action, the trajectory, and the agent, and every leaf of the records a store holds in part (metrics, model,
// compaction), each with a value of its shape (`atifPaths`, the paths the differentials edit); and under them every
// leaf of every object and list the schema opens (a part's text and media source, an error's code, an environment's
// cwd) with the required keys (`atifFields`, the paths a census classifies), so a harness's table of what it carries,
// refuses, or answers for itself is held to the schema both ways and a field ATIF gains fails every harness until
// it is classified.
import { difference } from "es-toolkit";
import {
  branches,
  definition,
  RECORD_SCHEMA,
  type SchemaNode,
} from "../../../src/atif/schema/position.ts";
import type { FieldKey } from "../../../src/harnesses/contract/walk/paths.ts";
import type { JsonValue } from "../../../src/shared/json.ts";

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
// The records a walk reads, by the prefix the grammar spells a root trajectory's fields under: the header bare, the
// steps, the extension records, and the session records.
const WALKED_ROOTS: readonly (readonly [prefix: string, ref: string])[] = [
  ["", "atif-record.schema.json#/$defs/Trajectory"],
  ["steps[]", "atif-record.schema.json#/$defs/Step"],
  ["extensions[]", "atif-record.schema.json#/$defs/ExtensionRecord"],
  ["sessions[]", "atif-record.schema.json#/$defs/SessionRecord"],
];
// How many times the free-position enumeration enters a definition below itself: once, so a multi action's members
// are listed and a multi among them is where the enumeration stops; the walks' own reading has no such limit.
const REENTRIES = 1;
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
  readonly node: SchemaNode;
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
  readonly node: SchemaNode;
  readonly from: string;
  readonly holder: string | undefined;
}

/**
 * A definition's properties through $ref and every composition (a property under any branch is one the shape
 * may carry), each with the file it came from, and the names allOf requires.
 */
function atifProperties(
  node: SchemaNode,
  from: string,
): { properties: Record<string, [SchemaNode, string]>; required: string[] } {
  if (node.$ref !== undefined) {
    const { node: target, from: source } = definition(node.$ref, from);

    return atifProperties(target, source);
  }

  const properties: Record<string, [SchemaNode, string]> = {};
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
function shapedScalar(node: SchemaNode, from: string, depth: number): JsonValue {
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
export function shaped(node: SchemaNode, from: string, depth = 0): JsonValue {
  if (node.$ref !== undefined) {
    const known = SHAPED_REFS[node.$ref.slice(node.$ref.lastIndexOf("/") + 1)];
    if (known !== undefined) return known;

    const { node: target, from: source } = definition(node.$ref, from);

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
    const { node, from } = definition(ref, RECORD_SCHEMA);
    for (const [leaf, [child, source]] of Object.entries(atifProperties(node, from).properties)) {
      if (skip.includes(leaf) || `${shape}.${leaf}` in ATIF_LEAVES) continue;

      paths.push({ path: `${shape}.${leaf}`, shape, keys: [leaf], node: child, from: source });
    }
  }

  for (const [object, ref] of Object.entries(ATIF_LEAVES)) {
    const { node, from } = definition(ref, RECORD_SCHEMA);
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
function resolved(node: SchemaNode, from: string): [SchemaNode, string, string | undefined] {
  if (node.$ref === undefined) return [node, from, undefined];

  const name = node.$ref.slice(node.$ref.lastIndexOf("/") + 1);
  const { node: target, from: source } = definition(node.$ref, from);
  const [deeper, deeperFrom, deeperName] = resolved(target, source);

  return [deeper, deeperFrom, deeperName ?? name];
}

// Whether a node is the schema's free object, `additionalProperties: true` with nothing declared (its `JsonObject`).
function isFreeObject(node: SchemaNode): boolean {
  return node.additionalProperties === true && node.properties === undefined;
}

// Every position under `node` at `path` the schema types as a free object: through `$ref`, the branches, the
// properties, and list items, a definition entered REENTRIES times below itself. An `extensions` map is the
// namespace rule's and not entered. A map's keys have no spelling, so a free object under one is an error here.
function freePositionsUnder(
  node: SchemaNode,
  from: string,
  path: string,
  open: ReadonlyMap<string, number>,
): string[] {
  if (node.$ref !== undefined) {
    const { node: target, from: source } = definition(node.$ref, from);
    const key = `${source}#${node.$ref.split("#")[1] ?? ""}`;
    const opened = open.get(key) ?? 0;
    if (opened > REENTRIES) return [];

    return freePositionsUnder(target, source, path, new Map(open).set(key, opened + 1));
  }
  if (isFreeObject(node)) return [path];

  const found = [
    ...branches(node).flatMap((branch) => freePositionsUnder(branch, from, path, open)),
    ...Object.entries(node.properties ?? {})
      .filter(([name]) => name !== "extensions")
      .flatMap(([name, child]) => {
        const under = path === "" ? name : `${path}.${name}`;

        return freePositionsUnder(child, from, under, open);
      }),
  ];
  if (node.items !== undefined) {
    found.push(...freePositionsUnder(node.items, from, `${path}[]`, open));
  }
  if (typeof node.additionalProperties === "object") {
    const keyed = freePositionsUnder(node.additionalProperties, from, `${path}[*]`, open);
    if (keyed.length > 0) {
      throw new Error(
        `a free object under a map's key, which no position spells: ${keyed.join(", ")}`,
      );
    }
  }

  return found;
}

/**
 * Every position of the records a walk reads (WALKED_ROOTS) the ATIF schema types as a free object, in the grammar
 * with every index as `[]`: the independent enumeration the walks' reading of the schema (`schemaAt` in
 * src/harnesses/contract/walk/paths.ts) is held to.
 */
export function freeJsonPositions(): Set<string> {
  return new Set(
    WALKED_ROOTS.flatMap(([prefix, ref]) => {
      const { node, from } = definition(ref, RECORD_SCHEMA);

      return freePositionsUnder(node, from, prefix, new Map());
    }),
  );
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
      const { node, from } = definition(ATIF_SHAPES[shape].ref, RECORD_SCHEMA);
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

    const beside = difference(own, allowed);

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
