// The rollout schema is the census of a line's fields; the writer's three tables classify every one of them, and a
// line kind or a property a later version adds fails here until it is classified.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  CONTENT_FIELDS,
  DERIVED_FIELDS,
  FINAL_PASS,
  type FinalSettler,
  VERBATIM_FIELDS,
} from "../../../../src/harnesses/codex/session/write.ts";

// The schema is the census of a line's fields, and the classification is total: every property path of every
// line kind `$defs.line.oneOf` lists (named by its discriminator; `line.<field>` for the envelope,
// `response_item.metadata.<field>` for an item's metadata) is named in exactly one of DERIVED_FIELDS,
// VERBATIM_FIELDS, and CONTENT_FIELDS, and every entry of the three is a path the schema has, so a line kind or a
// property a later version adds fails here until it is classified, and a stale entry fails too. The walk follows
// every schema composition (properties, items, $ref, oneOf, allOf, anyOf, if, then), so a restructured payload
// cannot shrink the census. Every settler a derived field names runs in the final pass, and every settler of the
// pass is named by a field.
const SCHEMA_PATH = resolve(
  import.meta.dir,
  "../../../../src/harnesses/codex/store/rollout.schema.json",
);

interface SchemaNode {
  readonly const?: string;
  readonly properties?: Record<string, SchemaNode>;
  readonly additionalProperties?: SchemaNode | boolean;
  readonly items?: SchemaNode;
  readonly $ref?: string;
  readonly oneOf?: readonly SchemaNode[];
  readonly allOf?: readonly SchemaNode[];
  readonly anyOf?: readonly SchemaNode[];
  readonly if?: SchemaNode;
  readonly then?: SchemaNode;
}

type Defs = Record<string, SchemaNode>;

function resolveRef(node: SchemaNode, defs: Defs): SchemaNode {
  return node.$ref === undefined ? node : (defs[node.$ref.replace("#/$defs/", "")] ?? {});
}

function branchesOf(node: SchemaNode, defs: Defs): SchemaNode[] {
  const ref = node.$ref === undefined ? [] : [resolveRef(node, defs)];
  const nested = [...(node.oneOf ?? []), ...(node.allOf ?? []), ...(node.anyOf ?? [])];
  const conditional = [node.if, node.then].flatMap((branch) =>
    branch === undefined ? [] : [branch],
  );

  return [
    node,
    ...ref,
    ...nested,
    ...conditional,
    ...(node.items === undefined ? [] : [node.items]),
  ];
}

// The paths below a node's values: `<prefix>.<name>` for each property and `<prefix>.*` for a map's values, so a
// payload typed through a map is a census entry of its own; a list's elements carry the list's own prefix.
function valuePaths(prefix: string, node: SchemaNode): [string, SchemaNode][] {
  const own = Object.entries(node.properties ?? {}).map(([name, child]): [string, SchemaNode] => [
    `${prefix}.${name}`,
    child,
  ]);
  const map =
    typeof node.additionalProperties === "object"
      ? [[`${prefix}.*`, node.additionalProperties] as [string, SchemaNode]]
      : [];

  return [...own, ...map];
}

// Every `<prefix>.<field>` reachable from a node, through every composition, each field once; a definition
// reached again on the same path (a cycle) stops, one reached under another parent is walked again there.
function fieldNames(
  prefix: string,
  node: SchemaNode | undefined,
  defs: Defs,
  path: ReadonlySet<SchemaNode> = new Set(),
): string[] {
  if (node === undefined || path.has(node)) return [];

  const chain = new Set(path).add(node);
  const own = valuePaths(prefix, node).flatMap(([name, child]) => [
    name,
    ...fieldNames(name, child, defs, chain),
  ]);
  const deeper = branchesOf(node, defs)
    .filter((branch) => branch !== node)
    .flatMap((branch) => fieldNames(prefix, branch, defs, chain));

  return [...new Set([...own, ...deeper])];
}

/** The census: the envelope's keys, then each line kind as a path of its own with its payload and metadata below it. */
function censusOf(schema: { $defs: Defs }): string[] {
  const defs = schema.$defs;
  const envelope = Object.keys(defs.line?.properties ?? {}).map((name) => `line.${name}`);
  const kinds = (defs.line?.oneOf ?? []).map((member) => resolveRef(member, defs));

  return [
    ...envelope,
    ...kinds.flatMap((kind) => {
      const name = kind.properties?.type?.const;
      if (name === undefined) throw new Error("a line kind without a type discriminator");

      return [
        name,
        ...fieldNames(name, kind.properties?.payload, defs),
        ...fieldNames(`${name}.metadata`, kind.properties?.metadata, defs),
      ];
    }),
  ];
}

test("every property path of the rollout schema is classified once as derived, kept as read, or content, and no entry is stale", () => {
  const schema = JSON.parse(readFileSync(SCHEMA_PATH, "utf8")) as { $defs: Defs };
  const names = censusOf(schema);
  const tables = [DERIVED_FIELDS, VERBATIM_FIELDS, CONTENT_FIELDS];
  const classifiedIn = (name: string) => tables.filter((table) => name in table).length;
  const unclassified = names.filter((name) => classifiedIn(name) === 0);
  const twice = names.filter((name) => classifiedIn(name) > 1);
  const stale = tables.flatMap(Object.keys).filter((name) => !names.includes(name));

  expect(unclassified).toEqual([]);
  expect(twice).toEqual([]);
  expect(stale).toEqual([]);
  expect(names.length).toBeGreaterThan(100);
});

test("every settler a derived field names runs in the final pass, and every settler of the pass is named", () => {
  const derivers = new Set(Object.values(DERIVED_FIELDS));
  const outside = [...derivers].filter((deriver) => !FINAL_PASS.includes(deriver as FinalSettler));

  expect(outside.map((deriver) => deriver.name).toSorted()).toEqual([
    "history",
    "sessionMeta",
    "texts",
  ]);
  expect(FINAL_PASS.filter((settle) => !derivers.has(settle))).toEqual([]);
});

// A line kind added to the schema shows in the census even when its payload is a map: the kind is a path, and a
// map's values are one.
test("a new line kind with a map payload grows the census by the kind and its values", () => {
  const schema = JSON.parse(readFileSync(SCHEMA_PATH, "utf8")) as { $defs: Defs };
  const before = censusOf(schema);
  const extended = {
    $defs: {
      ...schema.$defs,
      line: {
        ...schema.$defs.line,
        oneOf: [...(schema.$defs.line?.oneOf ?? []), { $ref: "#/$defs/newKindLine" }],
      },
      newKindLine: {
        properties: {
          type: { const: "new_kind" },
          payload: { additionalProperties: { properties: { ref: {}, state: {} } } },
        },
      },
    },
  };
  const after = censusOf(extended);

  expect(after.filter((name) => !before.includes(name))).toEqual([
    "new_kind",
    "new_kind.*",
    "new_kind.*.ref",
    "new_kind.*.state",
  ]);
});
