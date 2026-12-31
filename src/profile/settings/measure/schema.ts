// The published schema is where the probe's candidate list comes from, and so where a harness's own key names
// would otherwise leak into this code: a hand-kept list of keys and values would name a harness here and fall
// behind the vendor's next release with no word. So every candidate, its pointer, its unit, and the values probed
// at it are drawn from the document the build fetched, by rules that know JSON Schema and no harness, and a
// sub-schema no rule draws a value from is kept as unsampled with its reason rather than guessed at.

import $RefParser from "@apidevtools/json-schema-ref-parser";
import { isEqual, isNumber, isString, omit, uniqWith } from "es-toolkit";
import pointer from "json-pointer";
import {
  byUtf8Bytes,
  isJsonObject,
  type JsonObject,
  type JsonValue,
  ownValue,
  parsedObject,
} from "../../../shared/json.ts";
import { compiles, fits } from "../read/reader.ts";
import {
  OPEN_TOKEN,
  type Pointer,
  type ProbeUnit,
  pointerOf,
  SCHEMA_KEY,
  type SettingsSource,
} from "../read/records.ts";
import { sha256Of } from "./digest.ts";

// The keywords that carry prose or a vendor's own notes, stripped from a stored sub-schema.
const PROSE = new Set([
  "description",
  "markdownDescription",
  "title",
  "$comment",
  "examples",
  "deprecated",
]);

// The prefix of a vendor's own keywords, stripped with the prose.
const VENDOR_PREFIX = "x-";

// The keywords whose value is a map of sub-schemas by name.
const SCHEMA_MAPS = new Set([
  "properties",
  "patternProperties",
  "dependentSchemas",
  "$defs",
  "definitions",
]);

// The keywords whose value is one sub-schema, or a list of them.
const SCHEMA_SLOTS = new Set([
  "additionalProperties",
  "items",
  "prefixItems",
  "additionalItems",
  "contains",
  "propertyNames",
  "unevaluatedProperties",
  "unevaluatedItems",
  "anyOf",
  "oneOf",
  "allOf",
  "not",
  "if",
  "then",
  "else",
]);

/** The two words probed at every string beside its default and examples: a request carrying one carries the setting. */
export const SENTINEL_VALUES: readonly [string, string] = ["__verbatim_a1__", "__verbatim_a2__"];

// The numbers probed where the schema gives no value and no bound.
const INTEGER_FALLBACK: readonly [number, number] = [0, 1];
const NUMBER_FALLBACK: readonly [number, number] = [0, 1.5];

// The file and http resolvers are off, so a `$ref` out of the fetched text is refused rather than fetched: the one
// digest covers the whole document. A cycle is refused too, since a stored sub-schema must end. Every reference
// site gets its own copy of what it names, so a page merging a property into one site leaves the others as
// published.
const DEREFERENCE_OPTIONS = {
  resolve: { file: false, http: false },
  dereference: { circular: false, cloneReferences: true },
} as const;

/** A fetch of one URL's text; the build's own, so a test hands in a reader of files. */
export type FetchText = (url: string) => Promise<string>;

/** The published schema as read: its source record (kind "schema", url, sha256 digest of the text as `sha256:<hex>`, fetched_at from `now`) and the document with every `$ref` dereferenced. */
export interface PublishedSchema {
  readonly source: SettingsSource;
  readonly document: JsonObject;
}

/** The values the probes take for a sub-schema, or the reason none can be drawn. */
export type Sampling =
  | { readonly kind: "sampled"; readonly values: readonly [JsonValue, ...JsonValue[]] }
  | { readonly kind: "unsampled"; readonly why: string };

/** One key of the settings surface to probe: its pointer into the settings file, its sub-schema stripped of prose, whether the probes take the whole value or each element of its list, and the sampling. */
export interface Candidate {
  readonly pointer: Pointer;
  readonly schema: JsonObject;
  readonly unit: ProbeUnit;
  readonly sampling: Sampling;
}

/** A candidate a vendor page supplied beside the schema: a pointer and a sub-schema synthesized from the page (type, enum, default). */
export interface PageCandidate {
  readonly pointer: Pointer;
  readonly schema: JsonObject;
}

// The parsed document with every `$ref` replaced by what it names, in place.
async function dereferenced(document: JsonObject, url: string): Promise<JsonObject> {
  try {
    return (await $RefParser.dereference(document, DEREFERENCE_OPTIONS)) as JsonObject;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);

    throw new Error(`the schema at ${url} has a $ref that cannot be resolved: ${reason}`, {
      cause: error,
    });
  }
}

/**
 * The schema at `url`: fetched by `fetchText`, digested as fetched, parsed, and dereferenced; `now` stamps the
 * source record.
 *
 * @throws {Error} the text is not a JSON object, or a `$ref` names nothing in it, a document outside it, or a cycle
 */
export async function publishedSchema(
  url: string,
  fetchText: FetchText,
  now: () => string,
): Promise<PublishedSchema> {
  const text = await fetchText(url);
  const parsed = parsedObject(text);
  if (parsed === undefined) throw new Error(`the text at ${url} is no JSON object`);

  const document = await dereferenced(parsed, url);
  const source: SettingsSource = {
    kind: "schema",
    url,
    digest: sha256Of(text),
    fetched_at: now(),
  };

  return { source, document };
}

function unsampled(why: string): Sampling {
  return { kind: "unsampled", why };
}

// The distinct `values` as a sampling, or `otherwise` when there are none.
function sampledOr(values: readonly JsonValue[], otherwise: Sampling): Sampling {
  const [first, ...rest] = uniqWith([...values], isEqual);
  if (first === undefined) return otherwise;

  return { kind: "sampled", values: [first, ...rest] };
}

// The values a node gives outright: its default, then its examples.
function given(schema: JsonObject): JsonValue[] {
  const values: JsonValue[] = [];
  if (schema.default !== undefined) values.push(schema.default);
  if (Array.isArray(schema.examples)) values.push(...schema.examples);

  return values;
}

// Every sampled value of the samplings once; none sampled -> the first reason, or `none` for an empty list.
function unionOf(samplings: readonly Sampling[], none: string): Sampling {
  const values = samplings.flatMap((each) => (each.kind === "sampled" ? [...each.values] : []));
  const why = samplings.find((each) => each.kind === "unsampled")?.why ?? none;

  return sampledOr(values, unsampled(why));
}

// A key probed at its own default alone reads quiet whatever it does, so a number with fewer than two values of
// its own takes the fallback beside them, and a string takes both sentinels beside its default and examples.
// Whether `value` lies inside the schema's bounds, where it states any.
function withinBounds(schema: JsonObject, value: number): boolean {
  const { minimum, maximum, exclusiveMinimum, exclusiveMaximum } = schema;

  return (
    (!isNumber(minimum) || value >= minimum) &&
    (!isNumber(maximum) || value <= maximum) &&
    (!isNumber(exclusiveMinimum) || value > exclusiveMinimum) &&
    (!isNumber(exclusiveMaximum) || value < exclusiveMaximum)
  );
}

// The values a number schema's bounds seed, each just inside them: for an integer, an inclusive bound rounded inward
// and an exclusive one stepped one whole number inward, with the next whole number beside each; for a number, the
// midpoint and the lower quarter of an interval bounded at both ends, else one and two past an exclusive bound (an
// inclusive bound is a value of its own).
function boundSeeds(schema: JsonObject, integer: boolean): number[] {
  const { minimum, exclusiveMinimum, maximum, exclusiveMaximum } = schema;
  if (integer) {
    const low = innerInteger(exclusiveMinimum, minimum, 1);
    const high = innerInteger(exclusiveMaximum, maximum, -1);

    return [
      ...(low === undefined ? [] : [low, low + 1]),
      ...(high === undefined ? [] : [high, high - 1]),
    ];
  }

  const low = [exclusiveMinimum, minimum].find(isNumber);
  const high = [exclusiveMaximum, maximum].find(isNumber);
  if (low !== undefined && high !== undefined) {
    const middle = (low + high) / 2;

    return [middle, (low + middle) / 2];
  }
  if (isNumber(exclusiveMinimum)) return [exclusiveMinimum + 1, exclusiveMinimum + 2];
  if (isNumber(exclusiveMaximum)) return [exclusiveMaximum - 1, exclusiveMaximum - 2];

  return [];
}

// The whole number just inside an integer's bound: one step of `direction` past an exclusive bound's whole part,
// else the inclusive bound rounded inward; none where the schema states neither.
function innerInteger(
  exclusive: unknown,
  inclusive: unknown,
  direction: 1 | -1,
): number | undefined {
  if (isNumber(exclusive)) {
    return direction === 1 ? Math.floor(exclusive) + 1 : Math.ceil(exclusive) - 1;
  }
  if (isNumber(inclusive)) return direction === 1 ? Math.ceil(inclusive) : Math.floor(inclusive);

  return undefined;
}

// A number with fewer than two values of its own (its given values and its inclusive bounds, each the schema admits)
// is padded to two: the neighbours of its first value, then what its bounds seed, then the fallback, each inside the
// bounds, a whole number for an integer, and not already there; so a minimum of 1 is probed at 1 and 2, an exclusive
// minimum of 10 at 11 and 12, an exclusive minimum of 1.5 on an integer at 2 and 3, and the open interval from 0 to
// 1 on a number at 0.5 and 0.25. One no value fits is unsampled.
function numbers(schema: JsonObject, fallback: readonly [number, number]): Sampling {
  const integer = schema.type === "integer";
  const admits = (one: number): boolean =>
    withinBounds(schema, one) && (!integer || Number.isInteger(one));
  const own = uniqWith(
    [...given(schema), schema.minimum, schema.maximum].filter(isNumber).filter(admits),
    isEqual,
  );
  const [first] = own;
  const padding = [
    ...(first === undefined ? [] : [first + 1, first - 1]),
    ...boundSeeds(schema, integer),
    ...fallback,
  ].filter((one) => admits(one) && !own.includes(one));
  const values = own.length < 2 ? uniqWith([...own, ...padding], isEqual).slice(0, 2) : own;

  return sampledOr(values, unsampled("no value inside its bounds"));
}

function strings(schema: JsonObject): Sampling {
  const own = given(schema).filter(isString);
  if (isString(schema.pattern)) return sampledOr(own, unsampled("a pattern and no given value"));

  return sampledOr([...own, ...SENTINEL_VALUES], { kind: "sampled", values: SENTINEL_VALUES });
}

// One object holding each required property at its first sampled value; a required property no value can be drawn
// for makes the object unsampled, naming the property. The sampler is called back into here, so the two are
// defined around each other.
function requiredObject(schema: JsonObject): Sampling {
  const properties = isJsonObject(schema.properties) ? schema.properties : {};
  const required = Array.isArray(schema.required) ? schema.required.filter(isString) : [];
  const built: [string, JsonValue][] = [];
  for (const name of required) {
    const own = ownValue(properties, name);
    const sampling = sampled(isJsonObject(own) ? own : {});
    if (sampling.kind === "unsampled") return unsampled(`${name}: ${sampling.why}`);

    built.push([name, sampling.values[0]]);
  }

  return { kind: "sampled", values: [Object.fromEntries(built)] };
}

// An object is sampled at the objects it gives, else at one object of its required properties' first values; one
// with neither names no value a probe can lay (laying `{}` would read any object under it as quiet), so it is
// unsampled.
function objects(schema: JsonObject): Sampling {
  const required = Array.isArray(schema.required) ? schema.required : [];
  const otherwise =
    required.length === 0
      ? unsampled("an object with no given value and no required property")
      : requiredObject(schema);

  return sampledOr(given(schema).filter(isJsonObject), otherwise);
}

// An array is sampled at the lists it gives, else at one-item lists of what its items give (a member a page names
// joins the items' given values), else unsampled.
function arrays(schema: JsonObject): Sampling {
  const items = isJsonObject(schema.items) ? schema.items : undefined;
  const own = given(schema).filter(Array.isArray);
  const members = items === undefined ? [] : given(items).map((member) => [member]);

  return sampledOr([...own, ...members], unsampled("an array with no given value"));
}

// The sampling of `schema` read as one `type`.
function ofType(schema: JsonObject, type: string): Sampling {
  switch (type) {
    case "boolean":
      return { kind: "sampled", values: [true, false] };
    case "null":
      return { kind: "sampled", values: [null] };
    case "integer":
      return numbers(schema, INTEGER_FALLBACK);
    case "number":
      return numbers(schema, NUMBER_FALLBACK);
    case "string":
      return strings(schema);
    case "object":
      return objects(schema);
    case "array":
      return arrays(schema);
    default:
      return unsampled(`a type ${JSON.stringify(type)} no rule samples`);
  }
}

// The branches of a node's anyOf or oneOf, each refined by the node's own keywords: a `type` or a `pattern` beside
// the union holds for every branch. Nothing when the node has neither.
function branchesOf(schema: JsonObject): JsonObject[] | undefined {
  const union = schema.anyOf ?? schema.oneOf;
  if (!Array.isArray(union)) return undefined;

  const own = omit(schema, ["anyOf", "oneOf"]);

  return union.filter(isJsonObject).map((branch) => ({ ...own, ...branch }));
}

/** The sampling rule for one sub-schema, with or without its prose: deterministic, and `unsampled` with the reason where no value can be drawn. */
export function sampled(schema: JsonObject): Sampling {
  if (schema.const !== undefined) return { kind: "sampled", values: [schema.const] };
  if (Array.isArray(schema.enum)) return sampledOr(schema.enum, unsampled("an empty enum"));

  const branches = branchesOf(schema);
  if (branches !== undefined) return unionOf(branches.map(sampled), "a union with no branch");

  const type = schema.type;
  if (Array.isArray(type)) {
    const each = type.filter(isString).map((one) => ofType(schema, one));

    return unionOf(each, "no type");
  }

  if (isString(type)) return ofType(schema, type);

  return unsampled("no type");
}

// A sub-schema slot's value stripped: a schema, a list of schemas, or a boolean kept as it is. Only a slot the
// grammar marks as a schema is entered, so a property named `title` or a default holding a `description` key is
// kept as the value it is. The stripper is called back into here, so the two are defined around each other.
function strippedSlot(value: JsonValue): JsonValue {
  if (Array.isArray(value)) return value.map(strippedSlot);

  return isJsonObject(value) ? stripped(value) : value;
}

function strippedValue(key: string, value: JsonValue): JsonValue {
  if (SCHEMA_MAPS.has(key) && isJsonObject(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([name, sub]) => [name, strippedSlot(sub)]),
    );
  }

  return SCHEMA_SLOTS.has(key) ? strippedSlot(value) : value;
}

/** `schema` as stored and validated: without its prose (description, markdownDescription, title, $comment, examples, deprecated, and any key starting with "x-"), a bare `properties` object typed as one (the form the reader's strict validator compiles), everything else kept, the sub-schemas under it the same way. */
export function stripped(schema: JsonObject): JsonObject {
  const kept = Object.entries(schema).filter(
    ([key]) => !PROSE.has(key) && !key.startsWith(VENDOR_PREFIX),
  );
  const stored = Object.fromEntries(kept.map(([key, value]) => [key, strippedValue(key, value)]));
  if (stored.type === undefined && isJsonObject(stored.properties)) stored.type = "object";

  return stored;
}

// The sampling with every value the schema refuses taken out: a whole value held to its schema, an element to the
// items schema and, as a one-item list, to the list's; unsampled where none remains, so the build never lays a value
// the reader could not accept (a required `uri` sampled as a sentinel word).
function admitted(sampling: Sampling, schema: JsonObject, items: JsonObject | undefined): Sampling {
  if (sampling.kind !== "sampled") return sampling;

  const whole = stripped(schema);
  const unit = items === undefined ? undefined : stripped(items);
  const values = sampling.values.filter((value) =>
    unit === undefined ? fits(whole, value) : fits(unit, value) && fits(whole, [value]),
  );

  return sampledOr(values, unsampled("no sampled value the schema admits"));
}

// Why an element candidate has no sample of its own list's: no list among its given values.
const NO_MEMBERS = "a list with no given value";

/** The pointers the vendor's pages name, as a refusal tells a page's schema from the published document's. */
type Paged = ReadonlySet<string>;

// The stored form of a candidate's schema, compiled by the reader's validator first: one it refuses refuses the
// build here, by the pointer and by whether a page names it, never a derive later.
function storedSchema(tokens: readonly string[], schema: JsonObject, paged: Paged): JsonObject {
  const stored = stripped(schema);
  const why = compiles(stored);
  if (why === undefined) return stored;

  const at = pointer.compile([...tokens]);
  const named = paged.has(at) ? "which a page names" : "which the published schema alone names";
  throw new Error(
    `the schema at ${at}, ${named}, does not compile under the reader's validator: ${why}`,
  );
}

// The candidate at `tokens`: a list of a sub-schema is probed one element at a time, at the members of the list's
// own given values (a value given on the list is a value of its elements) and at what the items schema gives,
// the items' reason standing where the list gives none; anything else as a whole; its samples are the ones its
// schema admits.
function candidateAt(tokens: readonly string[], schema: JsonObject, paged: Paged): Candidate {
  const at = pointerOf(pointer.compile([...tokens]));
  const stored = storedSchema(tokens, schema, paged);
  const items = schema.type === "array" && isJsonObject(schema.items) ? schema.items : undefined;
  const unit: ProbeUnit = items === undefined ? "value" : "element";
  const members = given(schema).flatMap((value) => (Array.isArray(value) ? value : []));
  const sampling =
    items === undefined
      ? sampled(schema)
      : unionOf(
          [
            ...(members.length === 0 ? [] : [sampledOr(members, unsampled(NO_MEMBERS))]),
            sampled(items),
          ],
          NO_MEMBERS,
        );

  return { pointer: at, schema: stored, unit, sampling: admitted(sampling, schema, items) };
}

// Why a candidate above other candidates is never laid: each child is probed on its own.
const CHILDREN_PROBED = "its children are probed";

/** A node of the merged document, the build's own copy, written as the pages merge in. */
type Node = Record<string, JsonValue>;

// Whether `branch` admits `type` (its one type or one of its list).
function admitsType(branch: JsonObject, type: string): boolean {
  return branch.type === type || (Array.isArray(branch.type) && branch.type.includes(type));
}

// Whether `branch` is an object schema: typed so, or holding properties.
function isObjectSchema(branch: JsonObject): boolean {
  return admitsType(branch, "object") || isJsonObject(branch.properties);
}

// `node` and the branches of its anyOf or oneOf, the nodes themselves (never copies), so a write lands in the
// document.
function branchNodes(node: Node): Node[] {
  const union = node.anyOf ?? node.oneOf;
  const branches = Array.isArray(union) ? union.filter(isJsonObject) : [];

  return [node, ...branches] as Node[];
}

// The object schema `node` holds properties in: itself where it is one, else its object branch in a union; the one
// rule for what is an object parent, the merge and the candidates reading alike.
function objectIn(node: Node): Node | undefined {
  return branchNodes(node).find(isObjectSchema);
}

// The items schema of `node` where it admits a list: its own, or its list branch's in a union.
function listIn(node: Node): Node | undefined {
  const list = branchNodes(node).find(
    (branch) => admitsType(branch, "array") && isJsonObject(branch.items),
  );

  return list === undefined ? undefined : (list.items as Node);
}

// A page's given values (its default, examples and enum words) joined to `node`'s own, each one `node` admits; the
// node's constraints stay (a page names a value, never a shape). The validator reads the node stripped of its prose,
// which it would refuse as keywords; the sampler reads the examples the node keeps.
function withGiven(node: Node, page: JsonObject, at: string): void {
  const offered = [...given(page), ...(Array.isArray(page.enum) ? page.enum : [])];
  const constraints = stripped(node);
  const why = compiles(constraints);
  if (why !== undefined) {
    throw new Error(
      `the schema at ${at}, which a page names, does not compile under the reader's validator: ${why}`,
    );
  }
  const fitting = offered.filter((value) => fits(constraints, value));
  if (fitting.length === 0) return;

  const examples = Array.isArray(node.examples) ? node.examples : [];
  node.examples = uniqWith([...examples, ...fitting], isEqual);
}

// `page` merged into the document at `tokens` under `node`: at a documented node its given values join; below a
// list it names a member the list may hold, joined to the items' given values, never a property; below an object it
// opens a property, a closed object's too and a union's object branch's, an ancestor the document lacks made as an
// object on the way; below a node that holds neither list nor properties it is passed over, a row the page and the
// schema disagree on.
function mergeAt(node: Node, tokens: readonly string[], page: JsonObject, at: string): void {
  const [token, ...rest] = tokens;
  if (token === undefined) {
    withGiven(node, page, at);
    return;
  }

  const items = listIn(node);
  if (items !== undefined && rest.length === 0) {
    withGiven(items, { examples: [token] }, at);
    return;
  }

  const object = objectIn(node);
  if (object === undefined) return;

  const properties = isJsonObject(object.properties) ? object.properties : {};
  const held = properties[token];
  const child = childFor(held, rest, page);
  object.properties = { ...properties, [token]: child };
  if (object.type === undefined) object.type = "object";
  if (isJsonObject(held) || rest.length > 0) mergeAt(child, rest, page, at);
}

// The node a page entry goes on under a property: the property as documented, the page's own schema for a leaf
// the document lacks, or an object made for an ancestor it lacks.
function childFor(held: JsonValue | undefined, rest: readonly string[], page: JsonObject): Node {
  if (isJsonObject(held)) return held as Node;
  if (rest.length === 0) return structuredClone(page);

  return { type: "object", properties: {} };
}

// The document with every page candidate merged in as it is (its examples among its given values), shallow pointers
// first, so a parent a page supplies is in place before its children and every ancestor's copy of a child is the
// child's own: the one schema the build's candidates and the reader's checks both read.
function mergedDocument(document: JsonObject, pages: readonly PageCandidate[]): JsonObject {
  const merged: Node = structuredClone(document);
  const ordered = pages.toSorted(
    (a, b) =>
      pointer.parse(a.pointer).length - pointer.parse(b.pointer).length ||
      byUtf8Bytes(a.pointer, b.pointer),
  );
  for (const page of ordered)
    mergeAt(merged, pointer.parse(page.pointer), page.schema, page.pointer);

  return merged;
}

// The candidates under `schema` at `tokens`: an object with a documented child (a union's object branch included)
// or an open map is probed through its children, itself an unsampled entry with its schema (the reader holds the
// object whole to it, its required children and its key set, before reading the children), down to the leaves; the
// unnamed key of an open map; anything else as a whole, an object with no child of its own included (its given
// objects are its values).
function candidatesUnder(tokens: readonly string[], schema: JsonObject, paged: Paged): Candidate[] {
  const object = objectIn(schema as Node);
  const properties =
    object !== undefined && isJsonObject(object.properties) ? object.properties : {};
  const children = Object.entries(properties).filter((entry): entry is [string, JsonObject] =>
    isJsonObject(entry[1]),
  );
  const open =
    object !== undefined && isJsonObject(object.additionalProperties)
      ? object.additionalProperties
      : undefined;
  if (children.length === 0 && open === undefined) return [candidateAt(tokens, schema, paged)];

  const found: Candidate[] = [
    {
      pointer: pointerOf(pointer.compile([...tokens])),
      schema: storedSchema(tokens, schema, paged),
      unit: "value",
      sampling: unsampled(CHILDREN_PROBED),
    },
  ];
  for (const [child, sub] of children) {
    found.push(...candidatesUnder([...tokens, child], sub, paged));
  }
  if (open !== undefined) found.push(candidateAt([...tokens, OPEN_TOKEN], open, paged));

  return found;
}

/**
 * The candidates of a dereferenced schema document with the vendor's page candidates merged into it (a page's given
 * values beside a documented node's constraints, a page-only key as a property of its parent, a closed one
 * included, a page's member of a list among the items' given values), every documented leaf one candidate and
 * every object above one an unsampled entry, in pointer order (UTF-8 byte order), each one's schema compiled by the
 * reader's validator.
 *
 * @throws {Error} a candidate's schema does not compile under the reader's validator, named by its pointer and by
 *   whether a page names it
 */
export function candidatesOf(
  document: JsonObject,
  pages: readonly PageCandidate[],
): readonly Candidate[] {
  const merged = mergedDocument(document, pages);
  const paged: Paged = new Set(pages.map((page) => page.pointer));
  const properties = isJsonObject(merged.properties) ? merged.properties : {};
  const found: Candidate[] = [];
  for (const [name, schema] of Object.entries(properties)) {
    if (name === SCHEMA_KEY || !isJsonObject(schema)) continue;

    found.push(...candidatesUnder([name], schema, paged));
  }

  return found.sort((a, b) => byUtf8Bytes(a.pointer, b.pointer));
}
