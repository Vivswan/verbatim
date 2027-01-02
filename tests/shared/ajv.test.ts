// The picker exists for a failing anyOf: Ajv reports each branch's error, the first branch's first. Each case is a
// value against a union, the pick what a refusal then names, under allErrors false as every store validates; the
// first case is the input src/shared/ajv.ts refuses better-ajv-errors on.
import { expect, setDefaultTimeout, test } from "bun:test";
import type { ErrorObject } from "ajv";
import Ajv2020 from "ajv/dist/2020.js";
import { deepestError } from "../../src/shared/ajv.ts";
import type { JsonObject } from "../../src/shared/json.ts";
import { STORE_CAP } from "../helpers/host/constants.ts";

setDefaultTimeout(STORE_CAP);

// A record shape told apart by `type` and closed to its keys, as the stores' schemas have them.
const BRANCH_A: JsonObject = {
  type: "object",
  properties: { type: { const: "a" }, left: { type: "string" } },
  required: ["type", "left"],
  additionalProperties: false,
};

// The other shape, told apart and closed the same way.
const BRANCH_B: JsonObject = {
  type: "object",
  properties: { type: { const: "b" }, right: { type: "string" } },
  required: ["type", "right"],
  additionalProperties: false,
};

// Both shapes under one key, so a pick inside one sits two segments down.
const RECORDS: JsonObject = {
  type: "object",
  properties: { item: { anyOf: [BRANCH_A, BRANCH_B] } },
};

// A fault one segment down, under a long key.
const LONG_KEY: JsonObject = { type: "object", properties: { longname: { type: "string" } } };

// A fault two segments down, under short keys.
const TWO_DOWN: JsonObject = {
  type: "object",
  properties: { a: { type: "object", properties: { b: { type: "string" } } } },
};

// Each case: the schema a value fails, the value, the pick as `keyword@instancePath params`, and the pick over the
// same errors in the reverse order, which the picker's own rule (depth, then tier) holds equal; where the order alone
// decides, the case says so and names the other first-given error.
const CASES: readonly [
  name: string,
  schema: JsonObject,
  value: unknown,
  pick: string,
  reversedPick?: string,
][] = [
  [
    "a leaf of the wrong type inside the branch the value meant, over the other branch's missing key",
    RECORDS,
    { item: { type: "a", left: 3 } },
    'type@/item/left {"type":"string"}',
  ],
  [
    "a leaf of the wrong type, reported after the other branch's missing key: the deeper stands",
    { anyOf: [BRANCH_B, BRANCH_A] },
    { type: "a", left: 3 },
    'type@/left {"type":"string"}',
  ],
  [
    "depth counts segments: a fault two keys down beats one under a longer key, reported first",
    { anyOf: [LONG_KEY, TWO_DOWN] },
    { longname: 1, a: { b: 1 } },
    'type@/a/b {"type":"string"}',
  ],
  [
    "a key over, at one depth with the other branch's missing key: the first reported stands",
    RECORDS,
    { item: { type: "a", left: "x", extra: 1 } },
    'additionalProperties@/item {"additionalProperty":"extra"}',
    'required@/item {"missingProperty":"right"}',
  ],
  [
    "a key missing in each branch, at one depth: the first reported stands",
    RECORDS,
    { item: { type: "a" } },
    'required@/item {"missingProperty":"left"}',
    'required@/item {"missingProperty":"right"}',
  ],
  [
    "a key missing, reported after a scalar branch's type at the same depth",
    { anyOf: [{ type: "string" }, BRANCH_A] },
    {},
    'required@ {"missingProperty":"type"}',
  ],
  [
    "a key missing, reported after a const branch at the same depth",
    { anyOf: [{ const: "none" }, BRANCH_A] },
    {},
    'required@ {"missingProperty":"type"}',
  ],
  [
    "a key missing, reported after an enum branch at the same depth",
    { anyOf: [{ enum: ["none", "all"] }, BRANCH_A] },
    {},
    'required@ {"missingProperty":"type"}',
  ],
  [
    "a key missing, reported after a not branch at the same depth",
    { anyOf: [{ not: { type: "object" } }, BRANCH_A] },
    {},
    'required@ {"missingProperty":"type"}',
  ],
  [
    "a key missing, reported after a nested union's two type faults and its own keyword at the same depth",
    { anyOf: [{ oneOf: [{ type: "string" }, { type: "null" }] }, BRANCH_A] },
    {},
    'required@ {"missingProperty":"type"}',
  ],
  [
    "a scalar branch's type, reported after a not branch at the same depth",
    { anyOf: [{ not: { type: "object" } }, { type: "string" }] },
    {},
    'type@ {"type":"string"}',
  ],
  [
    "a const branch, reported after a not branch at the same depth",
    { anyOf: [{ not: { type: "object" } }, { const: "none" }] },
    {},
    'const@ {"allowedValue":"none"}',
  ],
  [
    "an enum branch, reported after a not branch at the same depth",
    { anyOf: [{ not: { type: "object" } }, { enum: ["none", "all"] }] },
    {},
    'enum@ {"allowedValues":["none","all"]}',
  ],
  [
    "a scalar branch's type, reported after a nested union two of whose branches match",
    { anyOf: [{ oneOf: [{ type: "object" }, { type: ["object", "null"] }] }, { type: "string" }] },
    {},
    'type@ {"type":"string"}',
  ],
  [
    "two scalar branches' types, reported before the union's own keyword: the first reported stands",
    { anyOf: [{ type: "string" }, { type: "number" }] },
    {},
    'type@ {"type":"string"}',
    'type@ {"type":"number"}',
  ],
  [
    "a scalar branch's type, reported after a nested union's not branch and that union's own keyword",
    { anyOf: [{ anyOf: [{ not: { type: "object" } }] }, { type: "string" }] },
    {},
    'type@ {"type":"string"}',
  ],
];

// The pick over `errors` as `keyword@instancePath params`.
function spelled(errors: readonly ErrorObject[]): string {
  const error = deepestError(errors);
  if (error === undefined) throw new Error("the validator refused and named no error");

  return `${error.keyword}@${error.instancePath} ${JSON.stringify(error.params)}`;
}

// The picks over Ajv's errors for `value` against `schema`: in the order reported, and in the reverse order.
function picksOf(schema: JsonObject, value: unknown): [string, string] {
  const validate = new Ajv2020({ allErrors: false, strict: true }).compile(schema);
  expect(validate(value)).toBe(false);
  const errors = validate.errors ?? [];

  return [spelled(errors), spelled([...errors].reverse())];
}

for (const [name, schema, value, pick, reversedPick = pick] of CASES) {
  test(name, () => {
    expect(picksOf(schema, value)).toEqual([pick, reversedPick]);
  });
}
