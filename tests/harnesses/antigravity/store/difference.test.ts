// The comparator behind the writer's read-back check and so the one place its two allowances live; a third
// allowance, or either of the two reaching into a tool's JSON, would let a loss through every write.
import { expect, test } from "bun:test";
import { basename, join } from "node:path";
import {
  firstDifference,
  OPAQUE_PATHS,
} from "../../../../src/harnesses/antigravity/store/difference.ts";
import { isJsonObject } from "../../../../src/shared/json.ts";

/** The directory the three ATIF schema files live in. */
const SCHEMA_DIR = join(import.meta.dir, "../../../../src/atif/schema");

/** The three schema files, the record schema first. */
const SCHEMA_FILES = [
  "atif-record.schema.json",
  "common-defs.schema.json",
  "canonical-actions.schema.json",
];

/** A reference to the free-JSON definition. */
const FREE_JSON = /\/JsonObject$/;

/** Where the comparator's two roots sit in the record schema. */
const ROOTS: readonly (readonly [string, string])[] = [
  ["trajectory", "#/$defs/Trajectory"],
  ["steps.*", "#/$defs/Step"],
];

/** The path of an action, under which its arguments are free JSON. */
const ACTION = "steps.0.actions.0";

/** An instant spelled without a fraction. */
const PLAIN = "2026-01-01T00:00:00Z";

/** The same instant as the reader spells it. */
const SPELLED = "2026-01-01T00:00:00.000000000Z";

type Schema = Record<string, unknown>;

async function schemas(): Promise<Map<string, Schema>> {
  const loaded = new Map<string, Schema>();
  for (const name of SCHEMA_FILES) {
    loaded.set(name, (await Bun.file(join(SCHEMA_DIR, name)).json()) as Schema);
  }

  return loaded;
}

function resolve(
  files: ReadonlyMap<string, Schema>,
  ref: string,
  file: string,
): readonly [Schema, string] {
  const [target = "", pointer = ""] = ref.split("#");
  const name = target === "" ? file : basename(target);
  const root = files.get(name);
  if (root === undefined) throw new Error(`${ref} points outside the three schema files`);

  const node = pointer
    .split("/")
    .slice(1)
    .reduce<unknown>((at, key) => (isJsonObject(at) ? at[key] : undefined), root);
  if (!isJsonObject(node)) throw new Error(`${ref} names no schema`);

  return [node, name];
}

function* parts(node: Schema): Generator<Schema> {
  for (const key of ["allOf", "anyOf", "oneOf"]) {
    const list = node[key];
    if (Array.isArray(list)) for (const item of list) if (isJsonObject(item)) yield item;
  }
  for (const key of ["then", "else"]) {
    const item = node[key];
    if (isJsonObject(item)) yield item;
  }
}

// Every position under `path` whose schema is the free-JSON definition: through references across the files,
// compositions, properties, and list items; extensions are set aside by the comparator and skipped here; a
// definition already open above is not entered again, which ends the table at the schema's own recursion.
function* freePositions(
  files: ReadonlyMap<string, Schema>,
  node: Schema,
  file: string,
  path: string,
  open: ReadonlySet<string>,
): Generator<string> {
  const ref = node.$ref;
  if (typeof ref === "string") {
    if (FREE_JSON.test(ref)) {
      yield path;
    } else if (!open.has(`${file}${ref}`)) {
      const [target, name] = resolve(files, ref, file);
      yield* freePositions(files, target, name, path, new Set([...open, `${file}${ref}`]));
    }

    return;
  }
  for (const part of parts(node)) yield* freePositions(files, part, file, path, open);
  if (isJsonObject(node.properties)) {
    for (const [name, child] of Object.entries(node.properties)) {
      if (name !== "extensions" && isJsonObject(child)) {
        yield* freePositions(files, child, file, `${path}.${name}`, open);
      }
    }
  }
  if (isJsonObject(node.items)) yield* freePositions(files, node.items, file, `${path}.*`, open);
}

test("at ATIF's own positions a time is the same instant however spelled, and extensions are set aside", () => {
  expect(firstDifference({ start_time: PLAIN }, { start_time: SPELLED }, "")).toBeUndefined();
  expect(
    firstDifference({ end_time: "2026-01-01T01:00:00+01:00" }, { end_time: SPELLED }, ""),
  ).toBeUndefined();
  expect(firstDifference({ extensions: { "com.example": { a: 1 } } }, {}, "")).toBeUndefined();
  expect(
    firstDifference(
      { actions: [{ action_id: "c", extensions: { x: {} } }] },
      { actions: [{ action_id: "c" }] },
      "",
    ),
  ).toBeUndefined();
});

test("a different instant, however close, and a record of another type are differences at their path", () => {
  expect(
    firstDifference(
      { start_time: "2026-01-01T00:00:00.1234567899Z" },
      { start_time: "2026-01-01T00:00:00.123456789Z" },
      "steps.1",
    ),
  ).toBe("steps.1.start_time");
  expect(
    firstDifference(
      { start_time: "2016-12-31T23:59:60Z" },
      { start_time: "2017-01-01T00:00:00Z" },
      "",
    ),
  ).toBe("start_time");
  expect(
    firstDifference(
      { content: [{ type: "text", text: "a" }] },
      { content: [{ type: "action", action_id: "a" }] },
      "",
    ),
  ).toBe("content.0");
  expect(firstDifference({ a: [1, 2] }, { a: [1] }, "")).toBe("a.1");
});

test("inside a tool's arguments and a data payload every byte counts, extensions and times included", () => {
  expect(
    firstDifference(
      { arguments: { start_time: PLAIN } },
      { arguments: { start_time: SPELLED } },
      ACTION,
    ),
  ).toBe(`${ACTION}.arguments.start_time`);
  expect(firstDifference({ arguments: { extensions: { a: 1 } } }, { arguments: {} }, ACTION)).toBe(
    `${ACTION}.arguments.extensions`,
  );
  expect(
    firstDifference(
      { arguments: { nested: { extensions: {}, end_time: PLAIN } } },
      { arguments: { nested: { extensions: {}, end_time: SPELLED } } },
      ACTION,
    ),
  ).toBe(`${ACTION}.arguments.nested.end_time`);
  expect(
    firstDifference(
      { content: [{ type: "data", data: { start_time: PLAIN } }] },
      { content: [{ type: "data", data: { start_time: SPELLED } }] },
      "steps.0",
    ),
  ).toBe("steps.0.content.0.data.start_time");
  expect(
    firstDifference(
      { arguments: { extensions: { a: 1 }, start_time: PLAIN } },
      { arguments: { extensions: { a: 1 }, start_time: PLAIN } },
      ACTION,
    ),
  ).toBeUndefined();
  // The same keys at an ATIF position are ATIF's own, and the rules apply.
  expect(
    firstDifference({ start_time: PLAIN, extensions: { a: 1 } }, { start_time: SPELLED }, ACTION),
  ).toBeUndefined();
});

test("a tool argument named type is a value like any other: an object or a list survives its JSON round trip, and a change in it is named", () => {
  const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
  const record = { arguments: { type: { name: "x" }, count: 1 } };
  const list = { arguments: { type: ["a", "b"] } };

  expect(firstDifference(record, copy(record), ACTION)).toBeUndefined();
  expect(firstDifference(list, copy(list), ACTION)).toBeUndefined();
  expect(firstDifference(record, { arguments: { type: { name: "y" }, count: 1 } }, ACTION)).toBe(
    `${ACTION}.arguments.type.name`,
  );
  expect(firstDifference(list, { arguments: { type: ["a"] } }, ACTION)).toBe(
    `${ACTION}.arguments.type.1`,
  );
  expect(
    firstDifference(
      { content: [{ type: "data", data: { type: { kind: "k" } } }] },
      { content: [{ type: "data", data: { type: { kind: "k" } } }] },
      "steps.0",
    ),
  ).toBeUndefined();
});

test("the opaque positions are exactly the free-JSON positions of the schemas, from the header and the steps", async () => {
  const files = await schemas();
  const found = new Set<string>();
  for (const [path, ref] of ROOTS) {
    const [node, file] = resolve(files, ref, "atif-record.schema.json");
    for (const position of freePositions(files, node, file, path, new Set())) found.add(position);
  }

  expect([...found].sort()).toEqual([...OPAQUE_PATHS].sort());
});
