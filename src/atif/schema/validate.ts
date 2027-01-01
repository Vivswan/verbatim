// One record's validity: the spec's JSON Schema through ajv, with the single-record rules the schema cannot say
// (integer spellings and widths, the RFC 3339 grammar, inclusive token sums, environment names, extension
// namespace syntax, media type prefixes, canonical action discriminators, root lineage) attached to it as ajv
// keywords, so each runs where the schema reaches its value, never by key name. Each refusal names a
// conformance rule slug.
//
// The three schema files beside this module are copies of spec/v2.0/schema/ in github.com/harbor-framework/atif
// at commit 8fae085020bd737a3fc712cfbcae032cb8433c49 (Apache-2.0), reformatted; tests/atif/schema/conformance.test.ts
// holds them equal to that commit's. They register by $id because the $id host answers 403 to every fetch.
// The validator compiles a copy of each with the keywords attached, so the files stay the spec's.
import type { ErrorObject, FuncKeywordDefinition, JSONType, ValidateFunction } from "ajv";
import Ajv2020 from "ajv/dist/2020.js";
import type { DataValidationCxt } from "ajv/dist/types/index.js";
import addFormats from "ajv-formats";
import pointer from "json-pointer";
import { checkKeyword } from "../../shared/ajv.ts";
import { isJsonObject, type JsonObject, type JsonValue } from "../../shared/json.ts";
import { AtifError, type AtifRecord, type RuleSlug } from "../document/records.ts";
import { floatLiteral, isTimestamp, shown } from "../document/util.ts";
import atifRecord from "./atif-record.schema.json" with { type: "json" };
import canonicalActions from "./canonical-actions.schema.json" with { type: "json" };
import commonDefs from "./common-defs.schema.json" with { type: "json" };

// The three schema files as JSON objects: a JSON module's inferred type gives a mixed array's members `?: undefined`,
// which JsonValue has no room for.
const ATIF_RECORD = atifRecord as unknown as JsonObject;
const COMMON_DEFS = commonDefs as unknown as JsonObject;
const CANONICAL_ACTIONS = canonicalActions as unknown as JsonObject;
// The definitions each object rule reads, by schema file: the keyword and its value at each pointer. The integer
// and timestamp rules attach by shape instead, to every `type: integer` and `format: date-time` node.
const RECORD_RULES: Attached = {
  "/$defs/TrajectoryProperties": { "rule-lineage": "trajectory", "rule-environment-names": true },
  "/$defs/ManifestTrajectory": { "rule-lineage": "preview", "rule-environment-names": true },
};
const COMMON_RULES: Attached = {
  "/$defs/Extensions/propertyNames": { "rule-namespace": "extensions key" },
  "/$defs/ExtensionPayload/properties/namespace": { "rule-namespace": "extension.namespace" },
  "/$defs/StepMetrics": { "rule-token-sums": true },
  "/$defs/GranularTokenUsage": { "rule-token-sums": true },
  "/$defs/FinalMetrics": { "rule-token-sums": true },
  "/$defs/ContentPartBase": { "rule-media-part": true },
  "/$defs/OutputContentPartBase": { "rule-media-part": true },
};
const CANONICAL_RULES: Attached = {
  "/$defs/CanonicalAction": { "rule-canonical-action": true },
  "/$defs/CanonicalActionStrict": { "rule-canonical-action": true },
  "/$defs/CanonicalActionPartial": { "rule-canonical-action": true },
};
// A rule's refusal by the error object ajv reports it through, so the slug comes back as typed as it went in.
const REFUSALS = new WeakMap<Partial<ErrorObject>, Refusal>();
// The keys of a canonical action that are not variants; every other declared property names one.
const CANONICAL_NON_VARIANTS = new Set(["type", "reason", "mcp", "extensions"]);
const CANONICAL_VARIANTS = Object.keys(
  canonicalActions.$defs.CanonicalActionStrict.properties,
).filter((key) => !CANONICAL_NON_VARIANTS.has(key));
// The namespace grammar is the spec validator's own (scripts/validate-spec.mjs and the Python SDK's validation.py
// at the pinned commit), not RFC 3986: it takes "[" and "]" in the path and the query. ajv-formats' uri is RFC
// 3986 and would refuse a key whose query holds "a[]=1", which the spec's validator accepts.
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
// Keywords whose error only says a subschema failed, which that subschema's own errors say better.
const WRAPPERS = new Set(["if", "propertyNames"]);
const EVENTS_UNREAD =
  "an event record; events belong to an events document, which verbatim does not read";

/** Where rules attach in one schema file: by JSON pointer, the keyword and its value. */
type Attached = Readonly<Record<string, Readonly<Record<string, JsonValue>>>>;

/** What a rule says of a value that breaks it: the conformance rule and the detail, without the line. */
interface Refusal {
  readonly rule: RuleSlug;
  readonly detail: string;
}

/** A rule over a value of one JSON type, with the keyword's value in the schema and where the value sits. */
type Rule<T> = (value: T, keywordValue: JsonValue, cxt: DataValidationCxt) => Refusal | undefined;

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

/**
 * Holds a number an integer-typed schema node describes to an integer spelling and to its atif.proto width:
 * a fraction or exponent in the literal is refused, and so is an int32 field's value past int32. A record held in
 * memory has no literal, so an integer past the safe range is refused by the exponent the writer spells it in; a
 * parsed integer literal past it never arrives, the parser refusing it, so no value reaches int64's edge.
 */
function checkInteger(
  value: number,
  _keyword: JsonValue,
  cxt: DataValidationCxt,
): Refusal | undefined {
  const key = String(cxt.parentDataProperty);
  const literal =
    floatLiteral(cxt.parentData, key) ??
    (Number.isSafeInteger(value) ? undefined : value.toExponential());
  if (literal !== undefined) {
    return { rule: "schema-violation", detail: `${key} is written as ${literal}, not an integer` };
  }

  if (INT32_FIELDS.has(key) && (value < INT32_MIN || value > INT32_MAX)) {
    return { rule: "integer-out-of-range", detail: `${key} ${value} is outside int32` };
  }

  return undefined;
}

/**
 * Holds a string a date-time-formatted schema node describes to the RFC 3339 grammar. ajv-formats also takes
 * an offset without minutes (`+01`), which RFC 3339 does not write and no chronology comparison here reads.
 */
function checkTimestamp(
  value: string,
  _keyword: JsonValue,
  cxt: DataValidationCxt,
): Refusal | undefined {
  if (isTimestamp(value)) return undefined;

  return {
    rule: "schema-violation",
    detail: `${String(cxt.parentDataProperty)} "${value}" is not an RFC 3339 date-time`,
  };
}

function isNamespace(value: string): boolean {
  return NAMESPACE_RDNS.test(value) || NAMESPACE_URI.test(value);
}

/** Holds an extensions key or an extension record's namespace (`site` says which) to the namespace grammar. */
function checkNamespace(value: string, site: JsonValue): Refusal | undefined {
  if (isNamespace(value)) return undefined;

  return {
    rule: "schema-violation",
    detail: `${String(site)} ${JSON.stringify(value)} is neither a reverse-DNS domain nor an RFC 3986 URI`,
  };
}

function count(object: JsonObject, field: string): number {
  const value = object[field];

  return typeof value === "number" ? value : 0;
}

function checkTokenSums(object: JsonObject): Refusal | undefined {
  for (const prefix of ["", "total_"]) {
    const input = object[`${prefix}input_tokens`];
    const cached =
      count(object, `${prefix}cache_read_tokens`) + count(object, `${prefix}cache_write_tokens`);
    if (typeof input === "number" && cached > input) {
      return {
        rule: "non-inclusive-tokens",
        detail: `${prefix}input_tokens ${input} is below the cache counts it must include (${cached})`,
      };
    }

    const output = object[`${prefix}output_tokens`];
    const reasoning = count(object, `${prefix}reasoning_tokens`);
    if (typeof output === "number" && reasoning > output) {
      return {
        rule: "non-inclusive-tokens",
        detail: `${prefix}output_tokens ${output} is below the reasoning tokens it must include (${reasoning})`,
      };
    }
  }

  return undefined;
}

function checkEnvironmentNames(object: JsonObject): Refusal | undefined {
  const environments = object.environments;
  if (!Array.isArray(environments) || environments.length < 2) return undefined;

  const names = new Set<string>();
  for (const environment of environments) {
    const name = isJsonObject(environment) ? environment.name : undefined;
    if (typeof name !== "string" || name.length === 0) {
      return {
        rule: "invalid-environment-name",
        detail: "every environments[] entry needs a name once more than one is declared",
      };
    }

    if (names.has(name)) {
      return { rule: "invalid-environment-name", detail: `environments[] name "${name}" repeats` };
    }
    names.add(name);
  }

  return undefined;
}

function checkMediaPart(part: JsonObject): Refusal | undefined {
  if (typeof part.type !== "string" || !MEDIA_PREFIXED_TYPES.has(part.type)) return undefined;

  const mediaType = isJsonObject(part.source) ? part.source.media_type : undefined;
  if (typeof mediaType !== "string" || mediaType.toLowerCase().startsWith(`${part.type}/`)) {
    return undefined;
  }

  return {
    rule: "invalid-content-part",
    detail: `a "${part.type}" part carries source.media_type "${mediaType}"`,
  };
}

function checkCanonicalAction(canonical: JsonObject): Refusal | undefined {
  const present = CANONICAL_VARIANTS.filter((variant) => canonical[variant] !== undefined);
  let expected: string | undefined;
  if (present.length === 1) expected = present[0];
  else if (present.length === 0 && canonical.mcp !== undefined) expected = "mcp_tool";
  if (expected !== undefined && canonical.type === expected) return undefined;

  return {
    rule: "invalid-canonical-action",
    detail: `canonical.type ${JSON.stringify(canonical.type)} does not name the populated variant (${present.join(", ") || "none"})`,
  };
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
): Refusal | undefined {
  const parent = trajectory.parent_trajectory_id;
  const depth = trajectory.trajectory_depth;
  const ancestors = trajectory.ancestor_trajectory_ids;
  const root: boolean[] = [];
  if (parent !== undefined || kind === "trajectory") root.push(parent === undefined);
  if (typeof depth === "number") root.push(depth === 0);
  if (Array.isArray(ancestors)) root.push(ancestors.length === 0);

  if (root.includes(true) && root.includes(false)) {
    return {
      rule: "schema-violation",
      detail: `lineage fields disagree on whether the trajectory is a root: parent_trajectory_id ${shown(parent)}, trajectory_depth ${shown(depth)}, ancestor_trajectory_ids ${shown(ancestors)}`,
    };
  }

  if (typeof depth === "number" && Array.isArray(ancestors) && depth !== ancestors.length) {
    return {
      rule: "schema-violation",
      detail: `lineage fields disagree: trajectory_depth ${depth} but ancestor_trajectory_ids lists ${ancestors.length}`,
    };
  }

  const last = Array.isArray(ancestors) ? ancestors.at(-1) : undefined;
  if (typeof parent === "string" && last !== undefined && last !== parent) {
    return {
      rule: "schema-violation",
      detail: `lineage fields disagree: ancestor_trajectory_ids ends with ${shown(last)}, not parent_trajectory_id "${parent}"`,
    };
  }

  if (!Array.isArray(ancestors)) return undefined;

  if (ownId !== undefined && ancestors.includes(ownId)) {
    return {
      rule: "schema-violation",
      detail: `lineage fields disagree: ancestor_trajectory_ids names the trajectory itself, "${ownId}"`,
    };
  }

  if (new Set(ancestors).size !== ancestors.length) {
    return {
      rule: "schema-violation",
      detail: "lineage fields disagree: ancestor_trajectory_ids repeats an id",
    };
  }

  return undefined;
}

/** The lineage rule at a trajectory's properties or a manifest preview, the record's own id known for the first. */
function checkLineage(
  trajectory: JsonObject,
  kind: JsonValue,
  cxt: DataValidationCxt,
): Refusal | undefined {
  const record: unknown = cxt.rootData;
  const recordId =
    isJsonObject(record) && record.type === "trajectory" ? record.trajectory_id : undefined;
  if (kind !== "trajectory") return checkLineageAgreement(trajectory, "preview", undefined);

  return checkLineageAgreement(
    trajectory,
    "trajectory",
    typeof recordId === "string" ? recordId : undefined,
  );
}

/** A rule as an ajv keyword over values of `type`: its refusal becomes the error ajv reports at the value. */
function ruleKeyword<T>(
  keyword: string,
  type: JSONType,
  schemaType: JSONType,
  rule: Rule<T>,
): FuncKeywordDefinition {
  return checkKeyword<T>(keyword, type, schemaType, (value, keywordValue, cxt) => {
    const refusal = rule(value, keywordValue, cxt);
    if (refusal === undefined) return undefined;

    const error: Partial<ErrorObject> = { message: refusal.detail };
    REFUSALS.set(error, refusal);

    return error;
  });
}

// An object's rule runs before its members' rules, as the walk checked an object before its children.
function objectRule(
  keyword: string,
  schemaType: JSONType,
  rule: Rule<JsonObject>,
): FuncKeywordDefinition {
  return { ...ruleKeyword(keyword, "object", schemaType, rule), before: "properties" };
}

/**
 * A copy of `file` with the rules attached as keywords, so the file stays the spec's: every `type: integer` node
 * and every `format: date-time` node by shape, and the nodes `rules` names by pointer.
 */
function attached(file: JsonObject, rules: Attached): JsonObject {
  const copy: JsonObject = JSON.parse(JSON.stringify(file), (_key: string, value: unknown) => {
    if (!isJsonObject(value)) return value;
    if (value.type === "integer") return { ...value, "rule-integer": true };
    if (value.format === "date-time") return { ...value, "rule-timestamp": true };

    return value;
  });
  for (const [at, keywords] of Object.entries(rules))
    Object.assign(pointer.get(copy, at), keywords);

  return copy;
}

// The validator, compiled at load so a reader's first record pays nothing, and below the rule functions its
// keywords name rather than in the constants block. strictRequired is off as in the spec's own validator: its
// anyOf branches require properties they do not declare.
const validateSchema: ValidateFunction<SchemaRecord> = addFormats(
  new Ajv2020({ allErrors: true, strict: true, strictRequired: false }),
)
  .addKeyword(ruleKeyword("rule-integer", "integer", "boolean", checkInteger))
  .addKeyword(ruleKeyword("rule-timestamp", "string", "boolean", checkTimestamp))
  .addKeyword(ruleKeyword("rule-namespace", "string", "string", checkNamespace))
  .addKeyword(objectRule("rule-token-sums", "boolean", checkTokenSums))
  .addKeyword(objectRule("rule-environment-names", "boolean", checkEnvironmentNames))
  .addKeyword(objectRule("rule-media-part", "boolean", checkMediaPart))
  .addKeyword(objectRule("rule-canonical-action", "boolean", checkCanonicalAction))
  .addKeyword(objectRule("rule-lineage", "string", checkLineage))
  .addSchema(attached(COMMON_DEFS, COMMON_RULES))
  .addSchema(attached(CANONICAL_ACTIONS, CANONICAL_RULES))
  .compile<SchemaRecord>(attached(ATIF_RECORD, RECORD_RULES));

// The first refusal in the order the checks ran before the rules were keywords: the schema's own, then an
// event record's, then a rule's.
function refusalOf(
  errors: readonly ErrorObject[],
  record: unknown,
  line: number | undefined,
): AtifError {
  const own = errors.find((error) => !WRAPPERS.has(error.keyword) && !REFUSALS.has(error));
  if (own !== undefined) return new AtifError(ruleFor(own), describe(own), line);

  if (isJsonObject(record) && record.type === "event") {
    return new AtifError("invalid-record-type", EVENTS_UNREAD, line);
  }

  const rule = errors.map((error) => REFUSALS.get(error)).find((found) => found !== undefined);
  if (rule !== undefined) return new AtifError(rule.rule, rule.detail, line);

  return new AtifError("schema-violation", "the record does not match the schema", line);
}

/**
 * Refuses `record` unless it is one valid ATIF v2.0 trajectories-document record.
 *
 * @param line - the NDJSON line the record came from, named in the refusal
 * @throws {AtifError} the first rule the record breaks
 */
export function validateRecord(record: unknown, line?: number): asserts record is AtifRecord {
  if (!validateSchema(record)) throw refusalOf(validateSchema.errors ?? [], record, line);

  if (record.type === "event") throw new AtifError("invalid-record-type", EVENTS_UNREAD, line);
}
