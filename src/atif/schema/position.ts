// The ATIF schema as the writers read it: what the three files type at a path into a record, through every
// reference, composition, list, and map, so a key is told from a property and a payload from a record by where it
// sits, never by its name. A composition reads as the inventory of its branches: free when any branch types it so,
// with every branch's properties.

import pointer from "json-pointer";
import { isJsonObject, type JsonValue } from "../../shared/json.ts";
import atifRecord from "./atif-record.schema.json" with { type: "json" };
import canonicalActions from "./canonical-actions.schema.json" with { type: "json" };
import commonDefs from "./common-defs.schema.json" with { type: "json" };

/** The file the record definitions live in, by its $id, where every path into the document starts. */
export const RECORD_SCHEMA = atifRecord.$id;

// The three schema files by $id, which their relative references resolve against.
const SCHEMA_FILES: Readonly<Record<string, SchemaFile>> = {
  [atifRecord.$id]: atifRecord as unknown as SchemaFile,
  [commonDefs.$id]: commonDefs as unknown as SchemaFile,
  [canonicalActions.$id]: canonicalActions as unknown as SchemaFile,
};

// Each node's answers, found once: the schema is static, and the walks ask at every key of a document.
const SHAPES = new WeakMap<SchemaNode, Shape>();
const PROPERTIES = new WeakMap<SchemaNode, Map<string, Placed | undefined>>();

/** A trajectory record of the document: the schema's own, with its steps beside it under `steps`. */
export const TRAJECTORY_RECORD: Placed = {
  from: RECORD_SCHEMA,
  node: {
    allOf: [
      { $ref: "#/$defs/TrajectoryRecord" },
      { properties: { steps: { items: { $ref: "#/$defs/Step" } } } },
    ],
  },
};

/** The document: its header, its sessions, its trajectory records, and its extension records. */
export const DOCUMENT: Placed = {
  from: RECORD_SCHEMA,
  node: {
    properties: {
      meta: { $ref: "#/$defs/DocumentMeta" },
      sessions: { items: { $ref: "#/$defs/SessionRecord" } },
      trajectories: { items: TRAJECTORY_RECORD.node },
      extensions: { items: { $ref: "#/$defs/ExtensionRecord" } },
    },
  },
};

/** One node of the schema, in the keywords its readers use. */
export interface SchemaNode {
  readonly $ref?: string;
  readonly type?: string | readonly string[];
  readonly properties?: Readonly<Record<string, SchemaNode>>;
  readonly required?: readonly string[];
  readonly items?: SchemaNode;
  readonly enum?: readonly JsonValue[];
  readonly const?: JsonValue;
  readonly oneOf?: readonly SchemaNode[];
  readonly anyOf?: readonly SchemaNode[];
  readonly allOf?: readonly SchemaNode[];
  readonly then?: SchemaNode;
  readonly else?: SchemaNode;
  readonly additionalProperties?: SchemaNode | boolean;
  readonly format?: string;
}

/** One schema file: a node of its own (the record schema's root declares properties and branches) with its definitions. */
interface SchemaFile extends SchemaNode {
  readonly $defs: Readonly<Record<string, SchemaNode>>;
}

/** A node with the file its references resolve against. */
export interface Placed {
  readonly node: SchemaNode;
  readonly from: string;
}

// What a node is, through its references and branches: free JSON, a list's items, a map's values, named fields,
// a date-time string.
interface Shape {
  readonly free: boolean;
  readonly items: Placed | undefined;
  readonly values: Placed | undefined;
  readonly fields: boolean;
  readonly timestamp: boolean;
}

/**
 * What the schema types at a path: a record of named fields, a list, a map of free payloads under any key (an
 * `Extensions` map), a map of records under any key (a `modified_fields` map), free JSON (which everything beneath
 * it is too), a timestamp (a string the schema formats as a date-time), any other scalar, or nothing (a name no
 * record declares, and everything beneath it).
 */
export type SchemaKind =
  "fields" | "list" | "namespaces" | "keyed" | "free" | "timestamp" | "scalar" | "none";

/**
 * The node a reference names: the reference resolved against the $id of the file `from` (RFC 3986), its fragment
 * a JSON pointer (RFC 6901) into that file.
 *
 * @throws {Error} no such file or node
 */
export function definition(ref: string, from: string): Placed {
  const url = new URL(ref, from);
  const segments = pointer.parse(decodeURIComponent(url.hash.slice(1)));
  url.hash = "";
  const file = SCHEMA_FILES[url.href];
  const node: unknown =
    file !== undefined && pointer.has(file, segments) ? pointer.get(file, segments) : undefined;
  if (!isJsonObject(node)) throw new Error(`no ATIF definition ${ref}`);

  return { node: node as unknown as SchemaNode, from: url.href };
}

/** A node's subschemas that describe the same value, as the validator expands them; `if` is a predicate, not a shape. */
export function branches(node: SchemaNode): SchemaNode[] {
  const found = [...(node.allOf ?? []), ...(node.anyOf ?? []), ...(node.oneOf ?? [])];
  if (node.then !== undefined) found.push(node.then);
  if (node.else !== undefined) found.push(node.else);

  return found;
}

function resolved(placed: Placed): Placed {
  if (placed.node.$ref === undefined) return placed;

  return resolved(definition(placed.node.$ref, placed.from));
}

// The first answer to `pick` from a node, its references followed, then from its branches in order.
function picked(
  placed: Placed,
  pick: (node: SchemaNode) => SchemaNode | undefined,
): Placed | undefined {
  const at = resolved(placed);
  const own = pick(at.node);
  if (own !== undefined) return { node: own, from: at.from };

  for (const branch of branches(at.node)) {
    const below = picked({ node: branch, from: at.from }, pick);
    if (below !== undefined) return below;
  }

  return undefined;
}

// Whether a node, or any branch of it, is the schema's free object: `additionalProperties: true` with nothing
// declared (its `JsonObject`).
function isFree(placed: Placed): boolean {
  const free = picked(placed, (node) =>
    node.additionalProperties === true && node.properties === undefined ? node : undefined,
  );

  return free !== undefined;
}

function shapeOf(placed: Placed): Shape {
  const known = SHAPES.get(placed.node);
  if (known !== undefined) return known;

  const shape: Shape = {
    free: isFree(placed),
    items: picked(placed, (node) => node.items),
    values: picked(placed, (node) =>
      typeof node.additionalProperties === "object" ? node.additionalProperties : undefined,
    ),
    fields:
      picked(placed, (node) => (node.properties === undefined ? undefined : node)) !== undefined,
    timestamp:
      picked(placed, (node) => (node.format === "date-time" ? node : undefined)) !== undefined,
  };
  SHAPES.set(placed.node, shape);

  return shape;
}

// A record's property by name, over own properties alone: a document's key the prototype would answer for (a
// `constructor`, a `toString`) is no property of the record.
function property(placed: Placed, name: string): Placed | undefined {
  const known = PROPERTIES.get(placed.node) ?? new Map<string, Placed | undefined>();
  PROPERTIES.set(placed.node, known);
  if (!known.has(name)) {
    const found = picked(placed, (node) =>
      node.properties !== undefined && Object.hasOwn(node.properties, name)
        ? node.properties[name]
        : undefined,
    );
    known.set(name, found);
  }

  return known.get(name);
}

function kindOf(placed: Placed): SchemaKind {
  const { free, items, values, fields, timestamp } = shapeOf(placed);
  if (free) return "free";
  if (values !== undefined) return shapeOf(values).free ? "namespaces" : "keyed";
  if (items !== undefined) return "list";
  if (fields) return "fields";

  return timestamp ? "timestamp" : "scalar";
}

// The node a key leads to from `at`: a list's items by an index, a record's property or a map's value by a name.
// A map's keys are a document's own and never looked up as properties, so the memo holds the schema's names alone.
function below(at: Placed, shape: Shape, key: string | number): Placed | undefined {
  if (typeof key === "number") return shape.items;
  if (shape.fields) return property(at, key) ?? shape.values;

  return shape.values;
}

// No json-schema-library getNode here: it settles a oneOf by the data at the pointer, and the readers here
// (valueDisagreement, schemaAt) ask by keys alone, for the kind over every branch with free told from namespaces.
/**
 * What the schema types at `keys` under `root`: a name is a property of the record there, else a key of its map,
 * and an index an element of its list.
 */
export function typedAt(root: Placed, keys: readonly (string | number)[]): SchemaKind {
  let at: Placed | undefined = root;
  for (const key of keys) {
    if (at === undefined) return "none";

    const shape = shapeOf(at);
    if (shape.free) return "free";

    at = below(at, shape, key);
  }

  return at === undefined ? "none" : kindOf(at);
}
