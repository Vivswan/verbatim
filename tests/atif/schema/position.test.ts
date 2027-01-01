// The schema reading takes a composition as the inventory of what its branches declare, so a definition wrapped in
// a branch reads as what the branch says: a free object behind an allOf is free, and the fields of every branch
// are the record's, whatever the branches would let a value hold together.
import { expect, setDefaultTimeout, test } from "bun:test";
import { type Placed, RECORD_SCHEMA, typedAt } from "../../../src/atif/schema/position.ts";
import { STORE_CAP } from "../../helpers/host/constants.ts";

setDefaultTimeout(STORE_CAP);

test("a composition reads as the inventory of its branches: free when one is, the fields of all of them, and nothing beyond", () => {
  const wrapped: Placed = {
    from: RECORD_SCHEMA,
    node: { allOf: [{ $ref: "common-defs.schema.json#/$defs/JsonObject" }] },
  };
  expect(typedAt(wrapped, [])).toBe("free");
  expect(typedAt(wrapped, ["x", 0, "y"])).toBe("free");

  const mixed: Placed = {
    from: RECORD_SCHEMA,
    node: {
      allOf: [
        { properties: { a: { type: "string" } } },
        { properties: { c: { $ref: "common-defs.schema.json#/$defs/Timestamp" } } },
        { properties: { b: { $ref: "common-defs.schema.json#/$defs/Extensions" } } },
        { $ref: "#/$defs/DocumentManifest" },
      ],
    },
  };
  expect(typedAt(mixed, [])).toBe("fields");
  expect(typedAt(mixed, ["a"])).toBe("scalar");
  expect(typedAt(mixed, ["c"])).toBe("timestamp");
  expect(typedAt(mixed, ["b"])).toBe("namespaces");
  expect(typedAt(mixed, ["b", "com.example"])).toBe("free");
  expect(typedAt(mixed, ["sessions"])).toBe("list");
  expect(typedAt(mixed, ["sessions", 0, "session_id"])).toBe("scalar");
  expect(typedAt(mixed, ["constructor"])).toBe("none");
  expect(typedAt(mixed, ["a", "deeper"])).toBe("none");
});
