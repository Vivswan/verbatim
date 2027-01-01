// The comparator behind the writer's read-back check and so the one place its two allowances live; a third
// allowance, or either of the two reaching into a tool's JSON, would let a loss through every write.
import { expect, setDefaultTimeout, test } from "bun:test";
import { firstDifference } from "../../../../src/harnesses/antigravity/store/difference.ts";
import type { FieldKey } from "../../../../src/harnesses/contract/walk/paths.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";

setDefaultTimeout(STORE_CAP);

/** The keys of an action, under which its arguments are free JSON. */
const ACTION: readonly FieldKey[] = ["steps", 0, "actions", 0];

/** An instant spelled without a fraction. */
const PLAIN = "2026-01-01T00:00:00Z";

/** The same instant as the reader spells it. */
const SPELLED = "2026-01-01T00:00:00.000000000Z";

test("at ATIF's own positions a time is the same instant however spelled, and extensions are set aside", () => {
  expect(firstDifference({ start_time: PLAIN }, { start_time: SPELLED }, [])).toBeUndefined();
  expect(
    firstDifference({ end_time: "2026-01-01T01:00:00+01:00" }, { end_time: SPELLED }, []),
  ).toBeUndefined();
  expect(firstDifference({ extensions: { "com.example": { a: 1 } } }, {}, [])).toBeUndefined();
  expect(
    firstDifference(
      { actions: [{ action_id: "c", extensions: { x: {} } }] },
      { actions: [{ action_id: "c" }] },
      ["steps", 0],
    ),
  ).toBeUndefined();
});

test("a different instant, however close, and a record of another type are differences at their keys", () => {
  expect(
    firstDifference(
      { start_time: "2026-01-01T00:00:00.1234567899Z" },
      { start_time: "2026-01-01T00:00:00.123456789Z" },
      ["steps", 1],
    ),
  ).toEqual(["steps", 1, "start_time"]);
  expect(
    firstDifference(
      { start_time: "2016-12-31T23:59:60Z" },
      { start_time: "2017-01-01T00:00:00Z" },
      [],
    ),
  ).toEqual(["start_time"]);
  expect(
    firstDifference(
      { content: [{ type: "text", text: "a" }] },
      { content: [{ type: "action", action_id: "a" }] },
      ["steps", 0],
    ),
  ).toEqual(["steps", 0, "content", 0]);
  expect(firstDifference({ tags: ["a", "b"] }, { tags: ["a"] }, [])).toEqual(["tags", 1]);
});

test("inside a tool's arguments and a data payload every byte counts, extensions and times included", () => {
  expect(
    firstDifference(
      { arguments: { start_time: PLAIN } },
      { arguments: { start_time: SPELLED } },
      ACTION,
    ),
  ).toEqual([...ACTION, "arguments", "start_time"]);
  expect(
    firstDifference({ arguments: { extensions: { a: 1 } } }, { arguments: {} }, ACTION),
  ).toEqual([...ACTION, "arguments", "extensions"]);
  expect(
    firstDifference(
      { arguments: { nested: { extensions: {}, end_time: PLAIN } } },
      { arguments: { nested: { extensions: {}, end_time: SPELLED } } },
      ACTION,
    ),
  ).toEqual([...ACTION, "arguments", "nested", "end_time"]);
  expect(
    firstDifference(
      { content: [{ type: "data", data: { start_time: PLAIN } }] },
      { content: [{ type: "data", data: { start_time: SPELLED } }] },
      ["steps", 0],
    ),
  ).toEqual(["steps", 0, "content", 0, "data", "start_time"]);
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
  // The callers' roots are the grammar's: the header bare, a list of steps under `steps`.
  expect(
    firstDifference(
      { agent: { model: { parameters: { start_time: PLAIN } } } },
      { agent: { model: { parameters: { start_time: SPELLED } } } },
      [],
    ),
  ).toEqual(["agent", "model", "parameters", "start_time"]);
  expect(
    firstDifference(
      [{ actions: [{ arguments: { start_time: PLAIN } }] }],
      [{ actions: [{ arguments: { start_time: SPELLED } }] }],
      ["steps"],
    ),
  ).toEqual(["steps", 0, "actions", 0, "arguments", "start_time"]);
});

test("a key is read by its position: a modified_fields entry named extensions is a record, and a key holding a dot or digits stays one key", () => {
  const named = (truncation: Record<string, unknown>) => ({
    modified_fields: { extensions: { truncation } },
  });
  expect(
    firstDifference(named({ original_bytes: 1 }), named({ original_bytes: 2 }), ["steps", 0]),
  ).toEqual(["steps", 0, "modified_fields", "extensions", "truncation", "original_bytes"]);
  // An integer-like key is listed first, and stays the string it is.
  const keyed = (truncation: Record<string, unknown>) => ({
    modified_fields: { "a.b": { truncation }, "0": { truncation } },
  });
  expect(
    firstDifference(keyed({ original_bytes: 1 }), keyed({ original_bytes: 2 }), ["steps", 0]),
  ).toEqual(["steps", 0, "modified_fields", "0", "truncation", "original_bytes"]);
  expect(
    firstDifference(
      { arguments: { "a.b": { start_time: PLAIN }, "0": PLAIN } },
      { arguments: { "a.b": { start_time: SPELLED }, "0": PLAIN } },
      ACTION,
    ),
  ).toEqual([...ACTION, "arguments", "a.b", "start_time"]);
  // A keyed map has no type of its own: an entry named type is a record like any other.
  const typed = (truncation: Record<string, unknown>) => ({
    modified_fields: { type: { truncation } },
  });
  expect(
    firstDifference(typed({ original_bytes: 1 }), typed({ original_bytes: 1 }), ["steps", 0]),
  ).toBeUndefined();
  expect(
    firstDifference(typed({ original_bytes: 1 }), typed({ original_bytes: 2 }), ["steps", 0]),
  ).toEqual(["steps", 0, "modified_fields", "type", "truncation", "original_bytes"]);
});

test("a tool argument named type is a value like any other: an object or a list survives its JSON round trip, and a change in it is named", () => {
  const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
  const record = { arguments: { type: { name: "x" }, count: 1 } };
  const list = { arguments: { type: ["a", "b"] } };

  expect(firstDifference(record, copy(record), ACTION)).toBeUndefined();
  expect(firstDifference(list, copy(list), ACTION)).toBeUndefined();
  expect(firstDifference(record, { arguments: { type: { name: "y" }, count: 1 } }, ACTION)).toEqual(
    [...ACTION, "arguments", "type", "name"],
  );
  expect(firstDifference(list, { arguments: { type: ["a"] } }, ACTION)).toEqual([
    ...ACTION,
    "arguments",
    "type",
    1,
  ]);
  // A key one side lacks is absent there, never the prototype's: an own `__proto__` added is a difference.
  const proto = JSON.parse('{"arguments":{"type":{"__proto__":{}}}}') as Record<string, unknown>;
  expect(firstDifference({ arguments: { type: {} } }, proto, ACTION)).toEqual([
    ...ACTION,
    "arguments",
    "type",
    "__proto__",
  ]);
  expect(
    firstDifference(
      { content: [{ type: "data", data: { type: { kind: "k" } } }] },
      { content: [{ type: "data", data: { type: { kind: "k" } } }] },
      ["steps", 0],
    ),
  ).toBeUndefined();
});
