// The diff is what `profile check` and `request --check` print and exit on: a leaf it missed would hide drift, a
// leaf it invented would fail a healthy check, and a report that printed whole sections instead of changed lines
// would bury the one changed field.
import { expect, setDefaultTimeout, test } from "bun:test";
import { renderDiff, structuralDiff } from "../../../src/profile/measure/diff.ts";
import { STORE_CAP } from "../../helpers/host/constants.ts";
import { exampleProfile } from "../../helpers/profile/example.ts";

setDefaultTimeout(STORE_CAP);

const LABELS = { labels: { before: "stored", after: "rebuilt" } };
const LEAVES: readonly [name: string, before: unknown, after: unknown, paths: string[]][] = [
  ["equal values", { a: [1, { b: "x" }] }, { a: [1, { b: "x" }] }, []],
  ["a changed string", { a: "x" }, { a: "y" }, ["a"]],
  ["a key on one side only", { a: 1 }, { a: 1, b: 2 }, ["b"]],
  [
    "one item of a same-length array",
    { t: [{ n: 1 }, { n: 2 }] },
    { t: [{ n: 1 }, { n: 3 }] },
    ["t[1].n"],
  ],
  ["an array that grew, as one leaf", { t: [1] }, { t: [1, 2] }, ["t"]],
  ["null against an object", { a: null }, { a: { b: 1 } }, ["a"]],
  ["two leaves in path order", { z: 1, a: { b: 1 } }, { z: 2, a: { b: 2 } }, ["a.b", "z"]],
  // A parsed `__proto__` entry (a modified_fields key may spell it) is an own key on the side that has it; the
  // other side has no such key, where an inherited read would find the prototype and compare it as a record.
  [
    "a __proto__ entry on one side only",
    JSON.parse('{"a":{"__proto__":{}}}'),
    { a: {} },
    ["a.__proto__"],
  ],
  [
    "a __proto__ entry on the other side only",
    { a: {} },
    JSON.parse('{"a":{"__proto__":{}}}'),
    ["a.__proto__"],
  ],
];

test.each(LEAVES)("%s", (_name, before, after, paths) => {
  expect(structuralDiff(before, after).map((entry) => entry.path)).toEqual(paths);
});

test("an ignored key path is skipped with its children, and a dotted key is not mistaken for a nested one", () => {
  const nested = structuralDiff({ built_at: "a", p: { q: 1 } }, { built_at: "b", p: { q: 2 } }, [
    ["built_at"],
    ["p"],
  ]);
  const dotted = structuralDiff({ "a.b": 1 }, { "a.b": 2 }, [["a", "b"]]);

  expect(nested).toEqual([]);
  expect(dotted.map((entry) => entry.keys)).toEqual([["a.b"]]);
});

test("a top-level key with a dot or a bracket in it stays one key component", () => {
  const entries = structuralDiff({ "vendor.a": 1, "x[0]": 1 }, { "vendor.a": 2, "x[0]": 2 });

  expect(entries.map((entry) => entry.keys)).toEqual([["vendor.a"], ["x[0]"]]);
});

test("a one-field change in a profile reports that field's changed line and nothing else", () => {
  const before = exampleProfile();
  const after = exampleProfile({
    prompt: { ...before.prompt, text: before.prompt.text.replace("example", "sample") },
  });

  const entries = structuralDiff(before, after);
  const report = renderDiff(entries, LABELS);

  expect(entries).toEqual([
    {
      keys: ["prompt", "text"],
      path: "prompt.text",
      before: before.prompt.text,
      after: after.prompt.text,
    },
  ]);
  expect(report).toBe(
    [
      "--- prompt.text\tstored",
      "+++ prompt.text\trebuilt",
      "@@ -1,2 +1,2 @@",
      "-You are example, working in {cwd}.",
      "+You are sample, working in {cwd}.",
      " Model: {model}.",
      "\\ No newline at end of file",
      "",
    ].join("\n"),
  );
});

test("a non-string leaf is reported as its pretty JSON, and a side with no value as empty", () => {
  const report = renderDiff(
    structuralDiff({ tools: [{ name: "a" }] }, { tools: [{ name: "a" }, { name: "b" }], extra: 1 }),
    LABELS,
  );

  expect(report).toContain("--- extra\tstored\n+++ extra\trebuilt\n@@ -0,0 +1,1 @@\n+1\n");
  expect(report).toContain("--- tools\tstored\n+++ tools\trebuilt\n@@ -2,4 +2,7 @@\n");
  expect(report).toContain('+  },\n+  {\n+    "name": "b"\n');
  expect(renderDiff([], LABELS)).toBe("");
});
