// One record's validity: the spec's JSON Schema through ajv, then the single-record rules the schema cannot say
// (integer widths, inclusive token sums, environment names, extension namespace syntax, media type prefixes,
// canonical action discriminators, root lineage). Each refusal names a conformance rule slug.
//
// The rules walk the record by the schema, not by key name: every object is visited with the definitions the
// schema reaches it through, and a value the schema types as an opaque JSON object (a tool's arguments, a
// content part's data, an extension payload, a requested schema) is never entered.
//
// The three schema files beside this module are copies of spec/v2.0/schema/ in github.com/harbor-framework/atif
// at commit 8fae085020bd737a3fc712cfbcae032cb8433c49 (Apache-2.0), reformatted; tests/atif/schema/conformance.test.ts
// holds them equal to that commit's. They register by $id because the $id host answers 403 to every fetch.
import type { ErrorObject } from "ajv";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import pointer from "json-pointer";
import { isJsonObject, type JsonObject } from "../../shared/json.ts";
import { AtifError, type AtifRecord, type RuleSlug } from "../document/records.ts";
import { floatLiteral, isTimestamp, shown } from "../document/util.ts";
import atifRecord from "./atif-record.schema.json" with { type: "json" };
import canonicalActions from "./canonical-actions.schema.json" with { type: "json" };
import commonDefs from "./common-defs.schema.json" with { type: "json" };

// strictRequired is off as in the spec's own validator: its anyOf branches require properties they do not declare.
const ajv = addFormats(new Ajv2020({ allErrors: true, strict: true, strictRequired: false }));
const validateSchema = ajv
  .addSchema(commonDefs)
  .addSchema(canonicalActions)
  .compile<SchemaRecord>(atifRecord);
// The three schema files as JSON objects: a JSON module's inferred type gives a mixed array's members `?: undefined`,
// which JsonValue has no room for.
const ATIF_RECORD = atifRecord as unknown as JsonObject;
const COMMON_DEFS = commonDefs as unknown as JsonObject;
const CANONICAL_ACTIONS = canonicalActions as unknown as JsonObject;
const SCHEMAS: ReadonlyMap<string, JsonObject> = new Map([
  [atifRecord.$id, ATIF_RECORD],
  [commonDefs.$id, COMMON_DEFS],
  [canonicalActions.$id, CANONICAL_ACTIONS],
]);
const RECORD_ROOT: Candidate = { node: ATIF_RECORD, base: atifRecord.$id, defs: new Set() };
// Keywords whose subschemas also describe the same value; `if` is a predicate, not a shape, and is skipped.
const BRANCH_KEYWORDS = ["allOf", "anyOf", "oneOf", "then", "else"];
// The keys of a canonical action that are not variants; every other declared property names one.
const CANONICAL_NON_VARIANTS = new Set(["type", "reason", "mcp", "extensions"]);
const CANONICAL_VARIANTS = Object.keys(
  canonicalActions.$defs.CanonicalActionStrict.properties,
).filter((key) => !CANONICAL_NON_VARIANTS.has(key));
const CANONICAL_DEFS = ["CanonicalAction", "CanonicalActionStrict", "CanonicalActionPartial"];
const TRAJECTORY_DEFS = ["TrajectoryProperties"];
const PREVIEW_DEFS = ["ManifestTrajectory"];
const CONTENT_PART_DEFS = ["ContentPartBase", "OutputContentPartBase"];
// The namespace grammar the spec's validator applies: a reverse-DNS domain or an RFC 3986 URI.
const NAMESPACE_RDNS = /^[A-Za-z][A-Za-z0-9-]*(?:\.[A-Za-z0-9][A-Za-z0-9_-]*)+$/;
const NAMESPACE_URI =
  /^[A-Za-z][A-Za-z0-9+.-]*:(?:%[0-9A-Fa-f]{2}|[A-Za-z0-9\-._~:/?[\]@!$&'()*+,;=])+(?:#(?:%[0-9A-Fa-f]{2}|[A-Za-z0-9\-._~:/?@!$&'()*+,;=])*)?$/;
const INT32_MIN = -(2 ** 31);
const INT32_MAX = 2 ** 31 - 1;
// The integer fields atif.proto declares as int32; every other integer field is int64.
const INT32_FIELDS = new Set([
  "candidate_count",
  "count",
  "exit_code",
  "first_step_id",
  "line_end",
  "line_start",
  "lines_added",
  "lines_deleted",
  "parent_step_id",
  "response_status",
  "retry_count",
  "step_count",
  "step_id",
  "step_id_end",
  "step_id_start",
  "total_llm_calls",
  "total_steps",
  "trajectory_depth",
]);
const CONTENT_PART_PATH = /\/(?:content|output)\/\d+(?:\/|$)/;
const CANONICAL_PATH = /\/canonical(?:\/|$)/;
const MEDIA_PREFIXED_TYPES = new Set(["image", "audio", "video"]);

/** A schema node that may describe a value, with the base URI its refs resolve against and the defs it came through. */
interface Candidate {
  readonly node: JsonObject;
  readonly base: string;
  readonly defs: ReadonlySet<string>;
}

type Check = (object: JsonObject, defs: ReadonlySet<string>) => void;

/** A record as the schema admits it: an object whose `type` is one of the six kinds, a trajectory record naming its id. */
type SchemaRecord = JsonObject &
  (
    | { readonly type: "trajectory"; readonly trajectory_id: string }
    | { readonly type: "meta" | "event" | "session" | "step" | "extension" }
  );

function ruleFor(error: ErrorObject): RuleSlug {
  const path = error.instancePath;

  if (error.keyword === "pattern" && error.schemaPath.includes("Sha256Urn")) {
    return "invalid-sha256-urn";
  }
  if (CONTENT_PART_PATH.test(path)) return "invalid-content-part";
  if (CANONICAL_PATH.test(path)) return "invalid-canonical-action";
  if (error.keyword === "additionalProperties") return "unknown-field";
  if (error.keyword === "dependentRequired") return "non-inclusive-tokens";
  if (path === "/type") return "invalid-record-type";
  if (path === "/meta/schema_version") return "invalid-schema-version";
  if (error.keyword === "enum") return "unknown-enum-value";

  return "schema-violation";
}

function describe(error: ErrorObject): string {
  const where = error.instancePath === "" ? "the record" : error.instancePath;
  const property = error.params.additionalProperty;
  const suffix = typeof property === "string" ? ` ("${property}")` : "";

  return `${where} ${error.message ?? "is invalid"}${suffix}`;
}

/** The schema node a `$ref` names, its document's $id, and the def's name (the fragment's last segment). */
function resolveRef(ref: string, base: string): Candidate & { readonly name: string } {
  const url = new URL(ref, base);
  const fragment = url.hash.slice(1);
  url.hash = "";
  const document = SCHEMAS.get(url.href);
  if (document === undefined) throw new Error(`unknown schema ${url.href} referenced as ${ref}`);

  // A pointer carried as a URI fragment (RFC 6901 section 6): the percent escapes undone, then the pointer escapes.
  const segments = pointer.parse(decodeURIComponent(fragment));
  const node: unknown = pointer.has(document, segments)
    ? pointer.get(document, segments)
    : undefined;
  if (!isJsonObject(node)) throw new Error(`unresolvable schema reference ${ref}`);

  return { node, base: url.href, defs: new Set(), name: segments.at(-1) ?? "" };
}

// A child candidate starts with no defs: the names describe the node reached, not the path down to it.
/** `candidate` and every node that also describes the same value: its $ref target and its branch subschemas. */
function expand(candidate: Candidate, out: Candidate[], seen: Set<JsonObject>): void {
  if (seen.has(candidate.node)) return;
  seen.add(candidate.node);
  out.push(candidate);

  const ref = candidate.node.$ref;
  if (typeof ref === "string") {
    const target = resolveRef(ref, candidate.base);
    const defs = new Set([...candidate.defs, target.name]);
    expand({ node: target.node, base: target.base, defs }, out, seen);
  }

  for (const keyword of BRANCH_KEYWORDS) {
    const branch = candidate.node[keyword];
    for (const sub of Array.isArray(branch) ? branch : [branch]) {
      if (isJsonObject(sub)) expand({ ...candidate, node: sub }, out, seen);
    }
  }
}

function expandAll(candidates: readonly Candidate[]): Candidate[] {
  const out: Candidate[] = [];
  const seen = new Set<JsonObject>();
  for (const candidate of candidates) expand(candidate, out, seen);

  return out;
}

function propertyCandidates(expanded: readonly Candidate[], name: string): Candidate[] {
  const out: Candidate[] = [];

  for (const candidate of expanded) {
    const declared = isJsonObject(candidate.node.properties)
      ? candidate.node.properties[name]
      : undefined;
    if (isJsonObject(declared)) out.push({ node: declared, base: candidate.base, defs: new Set() });

    const additional = candidate.node.additionalProperties;
    if (isJsonObject(additional))
      out.push({ node: additional, base: candidate.base, defs: new Set() });
  }

  return out;
}

function itemCandidates(expanded: readonly Candidate[]): Candidate[] {
  return expanded.flatMap((candidate) =>
    isJsonObject(candidate.node.items)
      ? [{ node: candidate.node.items, base: candidate.base, defs: new Set<string>() }]
      : [],
  );
}

/** An object the schema leaves open (`additionalProperties: true`): a payload ATIF does not interpret. */
function isOpaque(expanded: readonly Candidate[]): boolean {
  return expanded.some((candidate) => candidate.node.additionalProperties === true);
}

/**
 * Holds a number an integer-typed schema node describes to an integer spelling and to its atif.proto width:
 * a fraction or exponent in the literal is refused, and so is an int32 field's value past int32. A record held in
 * memory has no literal, so an integer past the safe range is refused by the exponent the writer spells it in; a
 * parsed integer literal past it never arrives, the parser refusing it, so no value reaches int64's edge.
 */
function checkInteger(
  holder: object,
  key: string,
  value: number,
  candidates: readonly Candidate[],
  line: number | undefined,
): void {
  const integerTyped = expandAll(candidates).some((candidate) => candidate.node.type === "integer");
  if (!integerTyped) return;

  const literal =
    floatLiteral(holder, key) ?? (Number.isSafeInteger(value) ? undefined : value.toExponential());
  if (literal !== undefined) {
    throw new AtifError(
      "schema-violation",
      `${key} is written as ${literal}, not an integer`,
      line,
    );
  }

  if (INT32_FIELDS.has(key) && (value < INT32_MIN || value > INT32_MAX)) {
    throw new AtifError("integer-out-of-range", `${key} ${value} is outside int32`, line);
  }
}

/**
 * Holds a string a date-time-formatted schema node describes to the RFC 3339 grammar. ajv-formats also takes
 * an offset without minutes (`+01`), which RFC 3339 does not write and no chronology comparison here reads.
 */
function checkTimestamp(
  key: string,
  value: string,
  candidates: readonly Candidate[],
  line: number | undefined,
): void {
  const dateTime = expandAll(candidates).some((candidate) => candidate.node.format === "date-time");
  if (dateTime && !isTimestamp(value)) {
    throw new AtifError("schema-violation", `${key} "${value}" is not an RFC 3339 date-time`, line);
  }
}

/** Visits every object the schema describes under `value`, with the defs it is reached through. */
function walk(
  value: unknown,
  candidates: readonly Candidate[],
  check: Check,
  line: number | undefined,
): void {
  const expanded = expandAll(candidates);

  if (Array.isArray(value)) {
    const items = itemCandidates(expanded);
    value.forEach((item, index) => {
      if (typeof item === "number") checkInteger(value, String(index), item, items, line);
      if (typeof item === "string") checkTimestamp(String(index), item, items, line);
      walk(item, items, check, line);
    });
    return;
  }

  if (!isJsonObject(value) || isOpaque(expanded)) return;
  check(value, new Set(expanded.flatMap((candidate) => [...candidate.defs])));

  for (const [name, child] of Object.entries(value)) {
    const own = propertyCandidates(expanded, name);
    if (typeof child === "number") checkInteger(value, name, child, own, line);
    if (typeof child === "string") checkTimestamp(name, child, own, line);
    walk(child, own, check, line);
  }
}

function isNamespace(value: unknown): boolean {
  return typeof value === "string" && (NAMESPACE_RDNS.test(value) || NAMESPACE_URI.test(value));
}

function checkNamespaces(object: JsonObject, defs: ReadonlySet<string>, line?: number): void {
  if (defs.has("Extensions")) {
    for (const namespace of Object.keys(object)) {
      if (isNamespace(namespace)) continue;
      throw new AtifError(
        "schema-violation",
        `extensions key "${namespace}" is neither a reverse-DNS domain nor an RFC 3986 URI`,
        line,
      );
    }
  }

  if (defs.has("ExtensionPayload") && !isNamespace(object.namespace)) {
    throw new AtifError(
      "schema-violation",
      `extension.namespace ${JSON.stringify(object.namespace)} is neither a reverse-DNS domain nor an RFC 3986 URI`,
      line,
    );
  }
}

function count(object: JsonObject, field: string): number {
  const value = object[field];

  return typeof value === "number" ? value : 0;
}

function checkTokenSums(object: JsonObject, line?: number): void {
  for (const prefix of ["", "total_"]) {
    const input = object[`${prefix}input_tokens`];
    const cached =
      count(object, `${prefix}cache_read_tokens`) + count(object, `${prefix}cache_write_tokens`);
    if (typeof input === "number" && cached > input) {
      throw new AtifError(
        "non-inclusive-tokens",
        `${prefix}input_tokens ${input} is below the cache counts it must include (${cached})`,
        line,
      );
    }

    const output = object[`${prefix}output_tokens`];
    const reasoning = count(object, `${prefix}reasoning_tokens`);
    if (typeof output === "number" && reasoning > output) {
      throw new AtifError(
        "non-inclusive-tokens",
        `${prefix}output_tokens ${output} is below the reasoning tokens it must include (${reasoning})`,
        line,
      );
    }
  }
}

function checkEnvironmentNames(object: JsonObject, line?: number): void {
  const environments = object.environments;
  if (!Array.isArray(environments) || environments.length < 2) return;

  const names = new Set<string>();
  for (const environment of environments) {
    const name = isJsonObject(environment) ? environment.name : undefined;
    if (typeof name !== "string" || name.length === 0) {
      throw new AtifError(
        "invalid-environment-name",
        "every environments[] entry needs a name once more than one is declared",
        line,
      );
    }

    if (names.has(name)) {
      throw new AtifError(
        "invalid-environment-name",
        `environments[] name "${name}" repeats`,
        line,
      );
    }
    names.add(name);
  }
}

function checkMediaPart(part: JsonObject, line?: number): void {
  if (typeof part.type !== "string" || !MEDIA_PREFIXED_TYPES.has(part.type)) return;

  const mediaType = isJsonObject(part.source) ? part.source.media_type : undefined;
  if (typeof mediaType === "string" && !mediaType.toLowerCase().startsWith(`${part.type}/`)) {
    throw new AtifError(
      "invalid-content-part",
      `a "${part.type}" part carries source.media_type "${mediaType}"`,
      line,
    );
  }
}

function checkCanonicalAction(canonical: JsonObject, line?: number): void {
  const present = CANONICAL_VARIANTS.filter((variant) => canonical[variant] !== undefined);
  let expected: string | undefined;
  if (present.length === 1) expected = present[0];
  else if (present.length === 0 && canonical.mcp !== undefined) expected = "mcp_tool";
  if (expected === undefined || canonical.type !== expected) {
    throw new AtifError(
      "invalid-canonical-action",
      `canonical.type ${JSON.stringify(canonical.type)} does not name the populated variant (${present.join(", ") || "none"})`,
      line,
    );
  }
}

/**
 * Refuses lineage fields that disagree about whether the trajectory is a root: a parent_trajectory_id says
 * it is not, a trajectory_depth of 0 or an empty ancestor_trajectory_ids says it is. A trajectory record
 * without parent_trajectory_id is a root; a manifest preview, every field of it optional, says nothing by
 * omission. Below the root, trajectory_depth counts the ancestors, the ancestors end at the parent, and none of
 * them is the trajectory itself or repeated.
 */
function checkLineageAgreement(
  trajectory: JsonObject,
  kind: "trajectory" | "preview",
  ownId: string | undefined,
  line?: number,
): void {
  const parent = trajectory.parent_trajectory_id;
  const depth = trajectory.trajectory_depth;
  const ancestors = trajectory.ancestor_trajectory_ids;
  const root: boolean[] = [];
  if (parent !== undefined || kind === "trajectory") root.push(parent === undefined);
  if (typeof depth === "number") root.push(depth === 0);
  if (Array.isArray(ancestors)) root.push(ancestors.length === 0);

  if (root.includes(true) && root.includes(false)) {
    throw new AtifError(
      "schema-violation",
      `lineage fields disagree on whether the trajectory is a root: parent_trajectory_id ${shown(parent)}, trajectory_depth ${shown(depth)}, ancestor_trajectory_ids ${shown(ancestors)}`,
      line,
    );
  }

  if (typeof depth === "number" && Array.isArray(ancestors) && depth !== ancestors.length) {
    throw new AtifError(
      "schema-violation",
      `lineage fields disagree: trajectory_depth ${depth} but ancestor_trajectory_ids lists ${ancestors.length}`,
      line,
    );
  }

  const last = Array.isArray(ancestors) ? ancestors.at(-1) : undefined;
  if (typeof parent === "string" && last !== undefined && last !== parent) {
    throw new AtifError(
      "schema-violation",
      `lineage fields disagree: ancestor_trajectory_ids ends with ${shown(last)}, not parent_trajectory_id "${parent}"`,
      line,
    );
  }

  if (!Array.isArray(ancestors)) return;

  if (ownId !== undefined && ancestors.includes(ownId)) {
    throw new AtifError(
      "schema-violation",
      `lineage fields disagree: ancestor_trajectory_ids names the trajectory itself, "${ownId}"`,
      line,
    );
  }

  if (new Set(ancestors).size !== ancestors.length) {
    throw new AtifError(
      "schema-violation",
      "lineage fields disagree: ancestor_trajectory_ids repeats an id",
      line,
    );
  }
}

/**
 * Refuses `record` unless it is one valid ATIF v2.0 trajectories-document record.
 *
 * @param line - the NDJSON line the record came from, named in the refusal
 * @throws {AtifError} the first rule the record breaks
 */
export function validateRecord(record: unknown, line?: number): asserts record is AtifRecord {
  if (!validateSchema(record)) {
    const errors = validateSchema.errors ?? [];
    const error = errors.find((item) => item.keyword !== "if") ?? errors[0];
    if (error === undefined) {
      throw new AtifError("schema-violation", "the record does not match the schema", line);
    }
    throw new AtifError(ruleFor(error), describe(error), line);
  }

  if (record.type === "event") {
    throw new AtifError(
      "invalid-record-type",
      "an event record; events belong to an events document, which verbatim does not read",
      line,
    );
  }

  const ownId = record.type === "trajectory" ? record.trajectory_id : undefined;
  const check: Check = (object, defs) => {
    checkNamespaces(object, defs, line);
    checkTokenSums(object, line);
    checkEnvironmentNames(object, line);
    if (CONTENT_PART_DEFS.some((def) => defs.has(def))) checkMediaPart(object, line);
    if (CANONICAL_DEFS.some((def) => defs.has(def))) checkCanonicalAction(object, line);
    if (TRAJECTORY_DEFS.some((def) => defs.has(def))) {
      checkLineageAgreement(object, "trajectory", ownId, line);
    }
    if (PREVIEW_DEFS.some((def) => defs.has(def))) {
      checkLineageAgreement(object, "preview", undefined, line);
    }
  };
  walk(record, [RECORD_ROOT], check, line);
}
