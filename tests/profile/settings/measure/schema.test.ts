// Nothing in this repository names a harness's settings keys, so the candidate list exists only as what these rules
// draw from a published schema: a child a level down left out, an open map's unnamed key dropped, a list probed
// whole instead of by element, a `$ref` left unresolved, a sentinel drawn where the schema had a pattern, a prose
// key stripped out of a value, or a digest that no longer matches the text fetched would each change what the
// probes measure with no test naming it.
import { expect, setDefaultTimeout, test } from "bun:test";
import { createHash } from "node:crypto";
import pointer from "json-pointer";
import {
  type Candidate,
  candidatesOf,
  type PageCandidate,
  publishedSchema,
  type Sampling,
  SENTINEL_VALUES,
  sampled,
  stripped,
} from "../../../../src/profile/settings/measure/schema.ts";
import { compiles } from "../../../../src/profile/settings/read/reader.ts";
import { pointerOf } from "../../../../src/profile/settings/read/records.ts";
import type { JsonObject } from "../../../../src/shared/json.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";

setDefaultTimeout(STORE_CAP);

const URL = "https://example.invalid/settings.json";
const NOW = "2026-01-02T00:00:00.000Z";

// A settings schema of an invented harness, hand-authored: every candidate shape once.
const SCHEMA = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  title: "Example settings",
  type: "object",
  properties: {
    $schema: { type: "string", description: "the schema url" },
    theme: { type: "string", enum: ["light", "dark"], description: "the look", "x-note": "n" },
    verbose: { type: "boolean", markdownDescription: "chatty" },
    retries: { type: "integer", default: 3, examples: [1, 3, 10], minimum: 0 },
    editor: {
      type: "object",
      description: "the editor block",
      properties: {
        tabs: { type: "integer", default: 2 },
        mode: { anyOf: [{ enum: ["vi"] }, { type: "string", pattern: "^custom-" }], title: "mode" },
        limits: {
          type: "object",
          properties: {
            max: { type: "number", minimum: 1 },
            label: { type: "string", pattern: "^x" },
          },
          required: ["max"],
        },
      },
      required: ["tabs"],
    },
    env: { type: "object", additionalProperties: { type: "string", examples: ["1"] } },
    rules: { type: "array", items: { $ref: "#/$defs/rule" }, deprecated: false },
    note: { anyOf: [{ type: "string" }, { type: "null" }] },
    "tool/path": { type: "boolean" },
  },
  // The rule's examples fit its pattern: a sample the schema refuses is never laid, so one that did not would read
  // unsampled.
  $defs: {
    rule: { type: "string", pattern: "^[A-Za-z]+(\\(.*\\))?$", examples: ["Bash(ls)", "Read"] },
  },
} as const satisfies JsonObject;

const TEXT = JSON.stringify(SCHEMA);

type Values = Extract<Sampling, { kind: "sampled" }>["values"];

// A candidate probed whole, sampled at `values`.
const value = (at: string, schema: JsonObject, values: Values): Candidate => ({
  pointer: pointerOf(at),
  schema,
  unit: "value",
  sampling: { kind: "sampled", values },
});

async function published() {
  return publishedSchema(
    URL,
    async (url) => {
      expect(url).toBe(URL);
      return TEXT;
    },
    () => NOW,
  );
}

test("the source carries the digest of the text as fetched, the document has its `$ref` resolved in place, and the whole candidate list follows from the document and the pages", async () => {
  const { source, document } = await published();

  expect(source).toEqual({
    kind: "schema",
    url: URL,
    digest: `sha256:${createHash("sha256").update(TEXT).digest("hex")}`,
    fetched_at: NOW,
  });
  expect(pointer.get(document, "/properties/rules/items")).toEqual(SCHEMA.$defs.rule);

  const pages: PageCandidate[] = [
    { pointer: pointerOf("/retries"), schema: { type: "integer", default: 9 } },
    { pointer: pointerOf("/vendor_only"), schema: { type: "string", enum: ["on", "off"] } },
    { pointer: pointerOf("/vendor_only"), schema: { type: "string", enum: ["twice"] } },
    { pointer: pointerOf("/box"), schema: { type: "object", examples: [{}] } },
    { pointer: pointerOf("/box/on"), schema: { type: "boolean" } },
  ];
  // A key above measured children is never laid, whatever sample it has: its children are, one by one.
  const above: Candidate["sampling"] = { kind: "unsampled", why: "its children are probed" };

  expect(candidatesOf(document, pages)).toEqual([
    // The page's child joins the parent's schema for the reader, which holds the object whole to it.
    {
      pointer: pointerOf("/box"),
      schema: { type: "object", properties: { on: { type: "boolean" } } },
      unit: "value",
      sampling: above,
    },
    value("/box/on", { type: "boolean" }, [true, false]),
    {
      pointer: pointerOf("/editor"),
      schema: {
        type: "object",
        properties: {
          tabs: { type: "integer", default: 2 },
          mode: { anyOf: [{ enum: ["vi"] }, { type: "string", pattern: "^custom-" }] },
          limits: {
            type: "object",
            properties: {
              max: { type: "number", minimum: 1 },
              label: { type: "string", pattern: "^x" },
            },
            required: ["max"],
          },
        },
        required: ["tabs"],
      },
      unit: "value",
      sampling: above,
    },
    // An object below the first level is a parent too: its children are probed one by one, down to the leaves.
    {
      pointer: pointerOf("/editor/limits"),
      schema: {
        type: "object",
        properties: {
          max: { type: "number", minimum: 1 },
          label: { type: "string", pattern: "^x" },
        },
        required: ["max"],
      },
      unit: "value",
      sampling: above,
    },
    {
      pointer: pointerOf("/editor/limits/label"),
      schema: { type: "string", pattern: "^x" },
      unit: "value",
      sampling: { kind: "unsampled", why: "a pattern and no given value" },
    },
    value("/editor/limits/max", { type: "number", minimum: 1 }, [1, 2]),
    value("/editor/mode", { anyOf: [{ enum: ["vi"] }, { type: "string", pattern: "^custom-" }] }, [
      "vi",
    ]),
    value("/editor/tabs", { type: "integer", default: 2 }, [2, 3]),
    {
      pointer: pointerOf("/env"),
      schema: { type: "object", additionalProperties: { type: "string" } },
      unit: "value",
      sampling: above,
    },
    value("/env/-", { type: "string" }, ["1", ...SENTINEL_VALUES]),
    value("/note", { anyOf: [{ type: "string" }, { type: "null" }] }, [...SENTINEL_VALUES, null]),
    // The page's default joins the document's own given values, inside the document's bounds.
    value("/retries", { type: "integer", default: 3, minimum: 0 }, [3, 1, 10, 9, 0]),
    {
      pointer: pointerOf("/rules"),
      schema: { type: "array", items: { type: "string", pattern: "^[A-Za-z]+(\\(.*\\))?$" } },
      unit: "element",
      sampling: { kind: "sampled", values: ["Bash(ls)", "Read"] },
    },
    value("/theme", { type: "string", enum: ["light", "dark"] }, ["light", "dark"]),
    value("/tool~1path", { type: "boolean" }, [true, false]),
    value("/vendor_only", { type: "string", enum: ["on", "off"] }, ["on", "off"]),
    value("/verbose", { type: "boolean" }, [true, false]),
  ]);
});

// Each rule of the sampler, with the schema as a vendor would write it (prose included).
test.each<[string, JsonObject, Sampling]>([
  [
    "a string with no given value takes the sentinels",
    { type: "string" },
    { kind: "sampled", values: [...SENTINEL_VALUES] },
  ],
  [
    "a string's default and examples take the sentinels beside them, since its default alone reads quiet",
    { type: "string", default: "a", examples: ["b", "a"] },
    { kind: "sampled", values: ["a", "b", ...SENTINEL_VALUES] },
  ],
  [
    "a number with one value of its own takes a neighbour inside its bounds beside it, never a value the bounds refuse",
    { type: "integer", minimum: 1 },
    { kind: "sampled", values: [1, 2] },
  ],
  [
    "an exclusive minimum gives no value of its own: the first whole number past it seeds the pair",
    { type: "integer", exclusiveMinimum: 10 },
    { kind: "sampled", values: [11, 12] },
  ],
  [
    "an exclusive minimum of zero is probed at one and two, never at the bound",
    { type: "integer", exclusiveMinimum: 0 },
    { kind: "sampled", values: [1, 2] },
  ],
  [
    "a number no value fits inside its bounds is unsampled, never probed outside them",
    { type: "integer", exclusiveMinimum: 5, exclusiveMaximum: 6 },
    { kind: "unsampled", why: "no value inside its bounds" },
  ],
  [
    "an integer's fractional exclusive minimum steps to the next whole numbers",
    { type: "integer", exclusiveMinimum: 1.5 },
    { kind: "sampled", values: [2, 3] },
  ],
  [
    "an integer's fractional minimum rounds inward, the bound itself no value",
    { type: "integer", minimum: 0.5 },
    { kind: "sampled", values: [1, 2] },
  ],
  [
    "a number's open interval is probed at its midpoint and lower quarter",
    { type: "number", exclusiveMinimum: 0, exclusiveMaximum: 1 },
    { kind: "sampled", values: [0.5, 0.25] },
  ],
  [
    "a string with a pattern and no given value is unsampled",
    { type: "string", pattern: "^x" },
    { kind: "unsampled", why: "a pattern and no given value" },
  ],
  ["a node with no type is unsampled", { description: "d" }, { kind: "unsampled", why: "no type" }],
  ["a const is its one value", { const: 7, type: "integer" }, { kind: "sampled", values: [7] }],
  [
    "a number's default, bounds, and examples are taken once each",
    { type: "number", minimum: 1, maximum: 5, default: 1, examples: [5, 2.5] },
    { kind: "sampled", values: [1, 5, 2.5] },
  ],
  [
    "a type list unions each type",
    { type: ["boolean", "null"] },
    { kind: "sampled", values: [true, false, null] },
  ],
  [
    "an object with no given value and no required property is unsampled: laying {} would read any object under it as quiet",
    { type: "object" },
    { kind: "unsampled", why: "an object with no given value and no required property" },
  ],
  [
    "an object's default is taken over its properties",
    { type: "object", default: { a: 1 }, properties: { b: { type: "boolean" } }, required: ["b"] },
    { kind: "sampled", values: [{ a: 1 }] },
  ],
  [
    "an object whose required property is unsampled is unsampled, naming it",
    {
      type: "object",
      properties: { label: { type: "string", pattern: "^x" } },
      required: ["label"],
    },
    { kind: "unsampled", why: "label: a pattern and no given value" },
  ],
  [
    "a required property with no schema is unsampled, naming it",
    { type: "object", required: ["ghost"] },
    { kind: "unsampled", why: "ghost: no type" },
  ],
  [
    "a list sampled whole needs an example",
    { type: "array" },
    { kind: "unsampled", why: "an array with no given value" },
  ],
  [
    "a list's examples are taken whole",
    { type: "array", examples: [["a"], ["a"]] },
    { kind: "sampled", values: [["a"]] },
  ],
  [
    "a union with every branch unsampled takes the first reason",
    { oneOf: [{ type: "string", pattern: "^a" }, { type: "array" }] },
    { kind: "unsampled", why: "a pattern and no given value" },
  ],
  [
    "a type beside a union holds for every branch",
    { type: "string", oneOf: [{ pattern: "^a" }, { pattern: "^b" }] },
    { kind: "unsampled", why: "a pattern and no given value" },
  ],
  [
    "a union's sampled branches are taken, the unsampled dropped",
    { type: "string", anyOf: [{ enum: ["a"] }, { pattern: "^b" }, { const: "a" }] },
    { kind: "sampled", values: ["a"] },
  ],
])("%s", (_label, schema, expected) => {
  expect(sampled(schema)).toEqual(expected);
});

// A page pointer the document resolves below its first level takes the document's own schema, its bounds kept (the
// page names the type alone, and a probe at 0 or 1.5 would fall outside them); a page-only child of a documented
// parent is folded into the parent's schema, so the reader, which holds the parent whole to it, admits the child a
// closed parent would otherwise refuse.
test("a page pointer below the document's first level keeps the document's constraints, and a page-only child joins its closed parent's schema", () => {
  const port: JsonObject = { type: "integer", minimum: 1, maximum: 65535 };
  const network: JsonObject = { type: "object", properties: { port } };
  const document: JsonObject = {
    type: "object",
    properties: {
      sandbox: { type: "object", properties: { network } },
      permissions: {
        type: "object",
        additionalProperties: false,
        properties: { allow: { type: "boolean" } },
      },
    },
  };
  const pages: PageCandidate[] = [
    { pointer: pointerOf("/sandbox/network/port"), schema: { type: "integer" } },
    { pointer: pointerOf("/permissions/denyInsteadOfPrompting"), schema: { type: "boolean" } },
  ];
  const above: Candidate["sampling"] = { kind: "unsampled", why: "its children are probed" };

  expect(candidatesOf(document, pages)).toEqual([
    {
      pointer: pointerOf("/permissions"),
      schema: {
        type: "object",
        additionalProperties: false,
        properties: { allow: { type: "boolean" }, denyInsteadOfPrompting: { type: "boolean" } },
      },
      unit: "value",
      sampling: above,
    },
    value("/permissions/allow", { type: "boolean" }, [true, false]),
    value("/permissions/denyInsteadOfPrompting", { type: "boolean" }, [true, false]),
    {
      pointer: pointerOf("/sandbox"),
      schema: { type: "object", properties: { network } },
      unit: "value",
      sampling: above,
    },
    { pointer: pointerOf("/sandbox/network"), schema: network, unit: "value", sampling: above },
    value("/sandbox/network/port", port, [1, 65535]),
  ]);
});

// The pages merge into one document before any candidate is read, shallow pointers first, so a page-only child two
// levels down stands in every ancestor's copy of its parent (the reader holds each ancestor whole to its schema), a
// page-only parent listed after its child still receives it, and a page entry below a list names a member the list
// may hold, joined to its items' given values and never made a property of a boolean-or-list union.
test("pages merge into one document: a deep page-only child in every ancestor, a page-only parent after its child, a list's member among the items' values", () => {
  const document: JsonObject = {
    type: "object",
    properties: {
      a: {
        type: "object",
        additionalProperties: false,
        properties: { b: { type: "object", additionalProperties: false, properties: {} } },
      },
      strict: { anyOf: [{ type: "boolean" }, { type: "array", items: { type: "string" } }] },
    },
  };
  const pages: PageCandidate[] = [
    { pointer: pointerOf("/a/b/c"), schema: { type: "boolean" } },
    { pointer: pointerOf("/box/on"), schema: { type: "boolean" } },
    { pointer: pointerOf("/box"), schema: { type: "object", additionalProperties: false } },
    { pointer: pointerOf("/strict/skills"), schema: { type: "string" } },
  ];
  const above: Candidate["sampling"] = { kind: "unsampled", why: "its children are probed" };
  const b: JsonObject = {
    type: "object",
    additionalProperties: false,
    properties: { c: { type: "boolean" } },
  };

  expect(candidatesOf(document, pages)).toEqual([
    {
      pointer: pointerOf("/a"),
      schema: { type: "object", additionalProperties: false, properties: { b } },
      unit: "value",
      sampling: above,
    },
    { pointer: pointerOf("/a/b"), schema: b, unit: "value", sampling: above },
    value("/a/b/c", { type: "boolean" }, [true, false]),
    {
      pointer: pointerOf("/box"),
      schema: {
        type: "object",
        additionalProperties: false,
        properties: { on: { type: "boolean" } },
      },
      unit: "value",
      sampling: above,
    },
    value("/box/on", { type: "boolean" }, [true, false]),
    value(
      "/strict",
      { anyOf: [{ type: "boolean" }, { type: "array", items: { type: "string" } }] },
      [true, false, ["skills"]],
    ),
  ]);
});

// The merged document is one schema the validator reads as it stands: a page merges in with its examples (the
// sampler's values), under a node carrying the vendor's prose and notes (the validator reads it stripped), and the
// candidate's stored schema is the stripped node.
test("a page's examples join the document's node and are sampled, under a node with prose the validator reads stripped", () => {
  const document: JsonObject = {
    type: "object",
    properties: { mode: { type: "string", markdownDescription: "m", "x-note": 1 } },
  };
  const pages: PageCandidate[] = [
    { pointer: pointerOf("/mode"), schema: { type: "string", examples: ["fast"], "x-note": 2 } },
  ];

  expect(candidatesOf(document, pages)).toEqual([
    value("/mode", { type: "string" }, ["fast", ...SENTINEL_VALUES]),
  ]);
});

// A union's object branch is the document's own node: a page property merges into it in place, so the parent's
// candidate carries the child and the parent is probed through its children, as any object parent is; the one
// rule for an object parent reads a type list and bare properties alike.
test("a page property under a union merges into its object branch in place, and a type list naming object is an object parent", () => {
  const document: JsonObject = {
    type: "object",
    properties: {
      hooks: { anyOf: [{ type: "boolean" }, { type: "object", properties: {} }] },
      box: { type: ["object", "null"], properties: { on: { type: "boolean" } } },
    },
  };
  const pages: PageCandidate[] = [
    { pointer: pointerOf("/hooks/onStart"), schema: { type: "boolean" } },
  ];
  const above: Candidate["sampling"] = { kind: "unsampled", why: "its children are probed" };

  expect(candidatesOf(document, pages)).toEqual([
    {
      pointer: pointerOf("/box"),
      schema: { type: ["object", "null"], properties: { on: { type: "boolean" } } },
      unit: "value",
      sampling: above,
    },
    value("/box/on", { type: "boolean" }, [true, false]),
    {
      pointer: pointerOf("/hooks"),
      schema: {
        anyOf: [
          { type: "boolean" },
          { type: "object", properties: { onStart: { type: "boolean" } } },
        ],
      },
      unit: "value",
      sampling: above,
    },
    value("/hooks/onStart", { type: "boolean" }, [true, false]),
  ]);
});

// Every sample goes through the validator the reader uses before the build lays it: a string the schema wants as
// a URI has no sentinel word that qualifies, so it is unsampled with the reason; a list element is held to the items
// schema and, as a one-item list, to the list's.
test("a sample the schema refuses is never laid: a URI string is unsampled, a list's elements are held to the list's own bounds", () => {
  const document: JsonObject = {
    type: "object",
    properties: {
      site: { type: "string", format: "uri" },
      pair: { type: "array", items: { type: "string", examples: ["a"] }, minItems: 2 },
      one: { type: "array", items: { type: "string", examples: ["a"] }, maxItems: 1 },
    },
  };
  const refused: Candidate["sampling"] = {
    kind: "unsampled",
    why: "no sampled value the schema admits",
  };

  expect(candidatesOf(document, [])).toEqual([
    {
      pointer: pointerOf("/one"),
      schema: { type: "array", items: { type: "string" }, maxItems: 1 },
      unit: "element",
      sampling: { kind: "sampled", values: ["a", ...SENTINEL_VALUES] },
    },
    {
      pointer: pointerOf("/pair"),
      schema: { type: "array", items: { type: "string" }, minItems: 2 },
      unit: "element",
      sampling: refused,
    },
    {
      pointer: pointerOf("/site"),
      schema: { type: "string", format: "uri" },
      unit: "value",
      sampling: refused,
    },
  ]);
});

test("the strip enters sub-schema slots alone: a property named like a prose keyword, and a default holding one, are values and stay; a bare properties object is stored typed", () => {
  const schema: JsonObject = {
    title: "t",
    "x-note": 1,
    properties: { title: { type: "string", description: "d" }, description: { type: "number" } },
    default: { description: "kept" },
    items: [{ title: "a", type: "string" }],
    additionalProperties: false,
    $defs: { word: { type: "string", examples: ["w"] } },
  };

  expect(stripped(schema)).toEqual({
    properties: { title: { type: "string" }, description: { type: "number" } },
    default: { description: "kept" },
    items: [{ type: "string" }],
    additionalProperties: false,
    $defs: { word: { type: "string" } },
    type: "object",
  });
});

test.each<[string, string]>([
  ["not json", "{"],
  ["a list", "[]"],
  [
    "a `$ref` naming nothing",
    JSON.stringify({ properties: { a: { $ref: "#/$defs/nope" } }, $defs: {} }),
  ],
  [
    "a `$ref` out of the document",
    JSON.stringify({ properties: { a: { $ref: "other.json#/x" } } }),
  ],
  [
    "a circular `$ref`",
    JSON.stringify({
      properties: { a: { $ref: "#/$defs/node" } },
      $defs: { node: { type: "object", properties: { child: { $ref: "#/$defs/node" } } } },
    }),
  ],
])("a schema that is %s is refused naming the url", async (_label, text) => {
  await expect(
    publishedSchema(
      URL,
      async () => text,
      () => NOW,
    ),
  ).rejects.toThrow(URL);
});

// A list's own examples and default are values of its elements, beside what the items schema gives: a published
// example `[["sonnet", "haiku"]]` on a list of strings is two element samples, which the sentinels alone would
// never reach and the reader would refuse at element 0.
test("a list's own given values sample its elements, before the items schema's values", () => {
  const document: JsonObject = {
    type: "object",
    properties: {
      models: { type: "array", items: { type: "string" }, examples: [["sonnet", "haiku"]] },
    },
  };

  expect(candidatesOf(document, [])).toEqual([
    {
      pointer: pointerOf("/models"),
      schema: { type: "array", items: { type: "string" } },
      unit: "element",
      sampling: { kind: "sampled", values: ["sonnet", "haiku", ...SENTINEL_VALUES] },
    },
  ]);
});

// A list with no given value of its own is unsampled for the items schema's reason, which says what the build
// would need (a pattern's value, an object's required property), not that the list gave none.
test("a list with no given value of its own reads the items schema's reason", () => {
  const document: JsonObject = {
    type: "object",
    properties: { rules: { type: "array", items: { type: "string", pattern: "^x" } } },
  };

  expect(candidatesOf(document, [])).toEqual([
    {
      pointer: pointerOf("/rules"),
      schema: { type: "array", items: { type: "string", pattern: "^x" } },
      unit: "element",
      sampling: { kind: "unsampled", why: "a pattern and no given value" },
    },
  ]);
});

// Two properties referencing one definition are two nodes of the merged document: a page merging a property into
// one leaves the other as published, since each reference site gets its own copy when the document is read.
test("a page-only property under one reference site does not reach another site of the same definition", async () => {
  const text = JSON.stringify({
    type: "object",
    properties: { left: { $ref: "#/$defs/box" }, right: { $ref: "#/$defs/box" } },
    $defs: {
      box: { type: "object", additionalProperties: false, properties: { on: { type: "boolean" } } },
    },
  });
  const { document } = await publishedSchema(
    URL,
    async () => text,
    () => NOW,
  );
  const above: Candidate["sampling"] = { kind: "unsampled", why: "its children are probed" };

  expect(
    candidatesOf(document, [{ pointer: pointerOf("/left/only"), schema: { type: "boolean" } }]),
  ).toEqual([
    {
      pointer: pointerOf("/left"),
      schema: {
        type: "object",
        additionalProperties: false,
        properties: { on: { type: "boolean" }, only: { type: "boolean" } },
      },
      unit: "value",
      sampling: above,
    },
    value("/left/on", { type: "boolean" }, [true, false]),
    value("/left/only", { type: "boolean" }, [true, false]),
    {
      pointer: pointerOf("/right"),
      schema: {
        type: "object",
        additionalProperties: false,
        properties: { on: { type: "boolean" } },
      },
      unit: "value",
      sampling: above,
    },
    value("/right/on", { type: "boolean" }, [true, false]),
  ]);
});

// An object with no documented child is a value of its own, not a parent: its given objects are its samples, an
// object with none is unsampled by its true reason, and a union's scalar branch beside an empty object stays.
test("an object with no child of its own is sampled as a value: its default, its true unsampled reason, or the union's other branch", () => {
  const document: JsonObject = {
    type: "object",
    properties: {
      bare: { type: "object", properties: {} },
      either: { anyOf: [{ type: "boolean" }, { type: "object", properties: {} }] },
      given: { type: "object", properties: {}, default: { a: 1 } },
    },
  };

  expect(candidatesOf(document, [])).toEqual([
    {
      pointer: pointerOf("/bare"),
      schema: { type: "object", properties: {} },
      unit: "value",
      sampling: {
        kind: "unsampled",
        why: "an object with no given value and no required property",
      },
    },
    value("/either", { anyOf: [{ type: "boolean" }, { type: "object", properties: {} }] }, [
      true,
      false,
    ]),
    value("/given", { type: "object", properties: {}, default: { a: 1 } }, [{ a: 1 }]),
  ]);
});

// Every schema the build keeps is one the reader's strict validator compiles: a bare `properties` object is stored
// typed, and a schema the validator refuses (a keyword off its type) refuses the build naming the pointer and
// whether a page names it, never a derive later.
test("a bare properties object is stored typed, every candidate compiles, and a schema the validator refuses names its pointer", () => {
  const document: JsonObject = {
    type: "object",
    properties: { box: { properties: { on: { type: "boolean" } } } },
  };
  const candidates = candidatesOf(document, []);

  expect(candidates.map((candidate) => [candidate.pointer, candidate.schema])).toEqual([
    [pointerOf("/box"), { type: "object", properties: { on: { type: "boolean" } } }],
    [pointerOf("/box/on"), { type: "boolean" }],
  ]);
  for (const candidate of candidates) expect(compiles(candidate.schema)).toBeUndefined();

  const refused: JsonObject = {
    type: "object",
    properties: { bad: { type: "string", minimum: 1 } },
  };
  expect(() => candidatesOf(refused, [])).toThrow(
    /the schema at \/bad, which the published schema alone names, does not compile under the reader's validator: /,
  );
  expect(() =>
    candidatesOf(refused, [{ pointer: pointerOf("/bad"), schema: { type: "string" } }]),
  ).toThrow(/the schema at \/bad, which a page names, does not compile/);
});
