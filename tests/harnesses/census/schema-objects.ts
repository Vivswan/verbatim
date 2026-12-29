// The object nodes a retained-record schema declares, and the ones a record instantiates, so a census asserts its
// fixtures reach every declared node: the enumeration of a fixture's objects (record-census.ts) mutates only what
// the fixture holds, so a node no fixture reaches could open and no mutation would show it, until an instance is
// planted for each node named uncovered here. Written against the constructs these schemas use (properties,
// additionalProperties, items, prefixItems, allOf, oneOf, anyOf, if/then/else, $ref by JSON pointer into a
// document); a construct past them throws with its pointer named.
import Ajv2020, { type ValidateFunction } from "ajv/dist/2020.js";
import { isJsonObject, type JsonObject, type JsonValue } from "../../../src/shared/json.ts";

// The constructs that could hide an object node, which no retained-record schema uses; each is refused by name.
const UNSUPPORTED = [
  "patternProperties",
  "dependentSchemas",
  "contains",
  "unevaluatedProperties",
  "unevaluatedItems",
  "$dynamicRef",
] as const;
// The keywords whose branches apply to the same value as their holder.
const BRANCH_LISTS = ["allOf", "oneOf", "anyOf"] as const;
// Every keyword the walk follows, by whether it holds a list of schemas or one; `if` is not among them, since it
// is a test over the value and declares nothing of its shape (the branch it selects is followed).
const LISTED = [...BRANCH_LISTS, "prefixItems"] as const;
const SINGLE = ["then", "else", "items", "additionalProperties"] as const;

/** The schemas a census holds its records to. */
export interface RecordSchemas {
  /** Each document under the key its `$ref`s name it by: its `$id`, else the key the plug-in adds it under. */
  readonly documents: Readonly<Record<string, JsonObject>>;

  /** The nodes the records are held to, as `key#/$defs/name`. */
  readonly roots: readonly string[];

  /** Declared nodes no record can instantiate (a union branch a sibling enum rules out), the reason at the call. */
  readonly except?: readonly string[];
}

/** The object nodes of a census's schemas, each named `key#/pointer`. */
export interface SchemaObjects {
  /** Every node with `properties` the roots reach, less the exceptions. */
  readonly declared: ReadonlySet<string>;

  /**
   * The declared nodes the objects of `value` instantiate under `root`: for each object, every node applied to it
   * (the node, its `$ref`, each `allOf` branch, each `oneOf` or `anyOf` branch the object fits, the `then` or
   * `else` its `if` selects).
   *
   * @throws {Error} the value does not fit the root
   */
  reached(root: string, value: JsonValue): Set<string>;
}

/** The documents by key, as the walk reads them. */
type Documents = Readonly<Record<string, JsonObject>>;

// The documents, and ajv over the same documents for the question whether a value fits a branch.
interface Loaded {
  readonly documents: Documents;
  readonly ajv: Ajv2020;
}

function escaped(key: string): string {
  return key.replaceAll("~", "~0").replaceAll("/", "~1");
}

function unescaped(segment: string): string {
  return segment.replaceAll("~1", "/").replaceAll("~0", "~");
}

// The schema a `key#/pointer` reference names: an object node, or a boolean schema.
function nodeAt(documents: Documents, ref: string): JsonObject | boolean {
  const hash = ref.indexOf("#");
  let node: JsonValue | undefined = documents[ref.slice(0, hash)];
  for (const segment of ref.slice(hash + 2).split("/")) {
    if (Array.isArray(node)) node = node[Number(segment)];
    else if (isJsonObject(node)) node = node[unescaped(segment)];
    else node = undefined;
  }

  if (!isJsonObject(node) && typeof node !== "boolean") {
    throw new Error(`${ref} names no schema node`);
  }

  return node;
}

// The reference a node's `$ref` names: a pointer into the node's own document, or `key#/pointer` into another.
function refTarget(from: string, target: string): string {
  if (target.startsWith("#/")) return `${from.slice(0, from.indexOf("#"))}${target}`;
  if (target.includes("#/")) return target;

  throw new Error(`${from}: $ref ${JSON.stringify(target)} is no JSON pointer into a document`);
}

// Every schema under a node the walk follows: its `$ref`, each listed keyword's branches, each single keyword's
// schema, and each property's.
function edgesOf(ref: string, node: JsonObject): string[] {
  const edges: string[] = [];
  if (typeof node.$ref === "string") edges.push(refTarget(ref, node.$ref));
  for (const keyword of LISTED) {
    const branches = node[keyword];
    if (!Array.isArray(branches)) continue;
    edges.push(...branches.map((_branch, index) => `${ref}/${keyword}/${index}`));
  }
  for (const keyword of SINGLE) {
    if (isJsonObject(node[keyword])) edges.push(`${ref}/${keyword}`);
  }
  const properties = isJsonObject(node.properties) ? node.properties : {};
  edges.push(...Object.keys(properties).map((key) => `${ref}/properties/${escaped(key)}`));

  return edges;
}

// Every node under `ref` by the edges above, each once.
function visit(documents: Documents, ref: string, seen: Set<string>): void {
  if (seen.has(ref)) return;
  seen.add(ref);

  const node = nodeAt(documents, ref);
  if (typeof node === "boolean") return;

  for (const keyword of UNSUPPORTED) {
    if (keyword in node) {
      throw new Error(`${ref}: ${keyword} is no construct the retained-record schemas use`);
    }
  }

  for (const edge of edgesOf(ref, node)) visit(documents, edge, seen);
}

function validatorOf(ajv: Ajv2020, ref: string): ValidateFunction {
  const validate = ajv.getSchema(ref);
  if (validate === undefined || "$async" in validate) {
    throw new Error(`${ref} names no synchronous schema node`);
  }

  return validate;
}

// The nodes applied beside `node` to the same value: its `$ref`, each `allOf` branch, each `oneOf` or `anyOf`
// branch the value fits (one of a `oneOf`, since the record fits its root; each of an `anyOf` it fits), and the
// `then` or `else` its `if` selects.
function besideOf(loaded: Loaded, ref: string, node: JsonObject, value: JsonValue): string[] {
  const beside: string[] = [];
  if (typeof node.$ref === "string") beside.push(refTarget(ref, node.$ref));
  for (const keyword of BRANCH_LISTS) {
    const branches = node[keyword];
    if (!Array.isArray(branches)) continue;
    for (const index of branches.keys()) {
      const branch = `${ref}/${keyword}/${index}`;
      if (keyword === "allOf" || validatorOf(loaded.ajv, branch)(value)) beside.push(branch);
    }
  }
  if (node.if !== undefined) {
    const branch = validatorOf(loaded.ajv, `${ref}/if`)(value) ? "then" : "else";
    if (node[branch] !== undefined) beside.push(`${ref}/${branch}`);
  }

  return beside;
}

// Every node applied to `value` at `ref`, by reference, each once.
function applied(
  loaded: Loaded,
  ref: string,
  value: JsonValue,
  out: Map<string, JsonObject>,
): void {
  if (out.has(ref)) return;

  const node = nodeAt(loaded.documents, ref);
  if (typeof node === "boolean") return;
  out.set(ref, node);

  for (const next of besideOf(loaded, ref, node, value)) applied(loaded, next, value, out);
}

// Where a list's element at `index` goes under each applied node: `prefixItems` at the index, else `items`.
function itemEdges(nodes: ReadonlyMap<string, JsonObject>, index: number): string[] {
  const edges: string[] = [];
  for (const [at, node] of nodes) {
    if (Array.isArray(node.prefixItems) && index < node.prefixItems.length) {
      edges.push(`${at}/prefixItems/${index}`);
    } else if (node.items !== undefined) {
      edges.push(`${at}/items`);
    }
  }

  return edges;
}

// Where an object's `key` goes under each applied node: its `properties` entry, else its `additionalProperties`
// schema.
function propertyEdges(nodes: ReadonlyMap<string, JsonObject>, key: string): string[] {
  const edges: string[] = [];
  for (const [at, node] of nodes) {
    if (isJsonObject(node.properties) && Object.hasOwn(node.properties, key)) {
      edges.push(`${at}/properties/${escaped(key)}`);
    } else if (isJsonObject(node.additionalProperties)) {
      edges.push(`${at}/additionalProperties`);
    }
  }

  return edges;
}

// The declared nodes the objects under `value` at `ref` instantiate: for an object, the applied nodes with
// `properties`, then each key through them; for a list, each element through them.
function reach(loaded: Loaded, ref: string, value: JsonValue, out: Set<string>): void {
  const nodes = new Map<string, JsonObject>();
  applied(loaded, ref, value, nodes);

  if (Array.isArray(value)) {
    for (const [index, item] of value.entries()) {
      for (const edge of itemEdges(nodes, index)) reach(loaded, edge, item, out);
    }

    return;
  }

  if (!isJsonObject(value)) return;
  for (const [at, node] of nodes) {
    if (isJsonObject(node.properties)) out.add(at);
  }
  for (const [key, inner] of Object.entries(value)) {
    for (const edge of propertyEdges(nodes, key)) reach(loaded, edge, inner, out);
  }
}

/**
 * The object nodes of `schemas`: the ones its roots declare, and the walk that says which a record reaches.
 *
 * @throws {Error} a root names no node, an exception names no declared node, or a schema uses a construct the
 * walk does not follow
 */
export function schemaObjects(schemas: RecordSchemas): SchemaObjects {
  const { documents, roots, except = [] } = schemas;
  // strictTypes is off: a branch is compiled on its own to ask whether a value fits it, and a typeless branch
  // (`required` alone, an `if` over properties) takes its type from its holder only when compiled with it. The
  // other options are the plug-ins' own.
  const ajv = new Ajv2020({
    allErrors: false,
    strict: true,
    strictTypes: false,
    strictRequired: false,
    strictTuples: false,
    discriminator: true,
  });
  for (const [key, document] of Object.entries(documents)) ajv.addSchema(document, key);
  const loaded: Loaded = { documents, ajv };

  const seen = new Set<string>();
  for (const root of roots) visit(documents, root, seen);
  const declared = new Set<string>();
  for (const ref of seen) {
    const node = nodeAt(documents, ref);
    if (typeof node !== "boolean" && isJsonObject(node.properties)) declared.add(ref);
  }
  for (const ref of except) {
    if (!declared.delete(ref)) throw new Error(`${ref} is no declared object node to except`);
  }

  return {
    declared,
    reached(root, value) {
      const validate = validatorOf(ajv, root);
      if (!validate(value)) {
        const [first] = validate.errors ?? [];

        throw new Error(
          `the value does not fit ${root}: ${first?.instancePath ?? ""} ${first?.message ?? ""}`,
        );
      }

      const out = new Set<string>();
      reach(loaded, root, value, out);

      return out;
    },
  };
}

/**
 * The declared nodes none of `records` (each a root and a value held to it) instantiates, sorted: what a census
 * has yet to plant.
 */
export function uncoveredObjects(
  objects: SchemaObjects,
  records: Iterable<readonly [root: string, value: JsonValue]>,
): string[] {
  const reached = new Set<string>();
  for (const [root, value] of records) {
    for (const ref of objects.reached(root, value)) reached.add(ref);
  }

  return [...objects.declared.difference(reached)].sort();
}
