// The classifier is what turns two captured requests into a stored effect: an op inferred at an index instead of
// an anchor, a template that happens to hold at one probed value, or an op list that does not rebuild the live
// request byte for byte would each store an effect that derives a wrong request later. So every inferred op list
// is replayed on the control here and must give the live request back, and what cannot be rebuilt is unrenderable
// with its leaves, never an effect.
import { expect, setDefaultTimeout, test } from "bun:test";
import pointer from "json-pointer";
import { caseOf, readingOf } from "../../../../src/profile/settings/measure/classify.ts";
import { applyOps } from "../../../../src/profile/settings/read/apply.ts";
import {
  pointerOf,
  type ValueCase,
  type WireOp,
} from "../../../../src/profile/settings/read/records.ts";
import type { JsonObject, JsonValue } from "../../../../src/shared/json.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";

setDefaultTimeout(STORE_CAP);

const UNSTABLE: readonly string[] = ["body.metadata.stamp"];
const STAMP = "/body/metadata/stamp";
const REMINDER = "/body/messages/0/content/0/text";
const LISTING = "/body/messages/0/content/1/text";
const AGENT_EFFORT = "/body/tools/1/input_schema/properties/effort";

// The control request, hand-authored in the wire's shape.
function control(): JsonObject {
  return {
    body: {
      model: "probe-model",
      output_config: { effort: "high" },
      metadata: { stamp: "2026-01-01T00:00:00Z" },
      tools: [
        { name: "Bash", input_schema: { properties: { command: {} } } },
        { name: "Agent", input_schema: { properties: { prompt: {}, effort: {} } } },
        { name: "Read", input_schema: {} },
      ],
      messages: [
        {
          role: "user",
          content: [
            {
              type: "text",
              text: "<reminder>\n- End commit messages with:\nOld trailer\n- End PR descriptions with:\nOld footer\n</reminder>",
            },
            { type: "text", text: "Deferred tools:\nEdit\nGlob\nWrite" },
            { type: "text", text: "Say hello." },
          ],
        },
      ],
      system: "You are an agent.\nEffort: high.",
    },
  };
}

// A live request as a harness would send it under a setting: the control with its unstable leaf moved, changed by
// the pointer writes given, a `null` value removing the leaf.
function live(changes: Readonly<Record<string, JsonValue | null>>): JsonObject {
  const request = control();
  pointer.set(request, STAMP, "2026-01-01T00:00:07Z");
  for (const [at, value] of Object.entries(changes)) {
    if (value === null) pointer.remove(request, at);
    else pointer.set(request, at, value);
  }

  return request;
}

function toolsOf(request: JsonObject): JsonValue[] {
  return pointer.get(request, "/body/tools");
}

function effectOps(result: ValueCase): readonly [WireOp, ...WireOp[]] {
  if (result.kind !== "effect")
    throw new Error(`an effect was expected, the case reads ${result.kind}`);

  return result.ops;
}

// Replaying the ops on the control must give the live request back up to the unstable leaf: the classifier's own
// gate, held here from the outside too.
function rebuilds(ops: readonly WireOp[], value: JsonValue, expected: JsonObject): void {
  const rebuilt = applyOps(control(), ops, value);
  pointer.set(rebuilt, STAMP, pointer.get(expected, STAMP));

  expect(rebuilt).toEqual(expected);
}

test("a request equal to the control up to the unstable leaves reads quiet", () => {
  expect(caseOf("x", control(), live({}), UNSTABLE)).toEqual({ value: "x", kind: "quiet" });
});

test("an effort-shaped change reads as one effect: a leaf set to the value, a line of the system text swapped, and a property removed from the item named Agent, the value templated wherever it stands", () => {
  const under = (word: string) =>
    live({
      "/body/output_config/effort": word,
      "/body/system": `You are an agent.\nEffort: ${word}.`,
      [AGENT_EFFORT]: null,
    });
  const sent = under("low");
  const ops = effectOps(caseOf("low", control(), sent, UNSTABLE));

  expect(ops).toEqual([
    {
      kind: "set",
      at: pointerOf("/body/output_config/effort"),
      value: { kind: "input", at: pointerOf("") },
    },
    {
      kind: "edit_text",
      site: { kind: "fixed", at: pointerOf("/body/system") },
      edits: [
        {
          anchor: ["You are an agent."],
          remove: ["Effort: high."],
          insert: [{ kind: "input", at: pointerOf(""), prefix: "Effort: ", suffix: "." }],
        },
      ],
    },
    {
      kind: "patch_item",
      site: {
        list: pointerOf("/body/tools"),
        item: { kind: "field", key: "name", equals: { kind: "literal", value: "Agent" } },
      },
      ops: [{ kind: "remove", at: pointerOf("/input_schema/properties/effort") }],
    },
  ]);
  rebuilds(ops, "low", sent);

  // The same ops at another word rebuild that word's request: the template holds where the value stands.
  rebuilds(ops, "medium", under("medium"));
});

test("a deny-shaped change reads as the item named by the value removed, whatever its index", () => {
  const sent = live({
    "/body/tools": toolsOf(control()).filter((tool) => (tool as JsonObject).name !== "Read"),
  });
  const ops = effectOps(caseOf("Read", control(), sent, UNSTABLE));

  expect(ops).toEqual([
    {
      kind: "remove_item",
      site: {
        list: pointerOf("/body/tools"),
        item: { kind: "field", key: "name", equals: { kind: "input", at: pointerOf("") } },
      },
    },
  ]);
  rebuilds(ops, "Read", sent);
});

test("an attribution-shaped change reads as text edits inside the block found by its first line, each field of the object value templated at its own pointer", () => {
  const value = { commit: "New trailer", pr: "New footer" };
  const sent = live({
    [REMINDER]:
      "<reminder>\n- End commit messages with:\nNew trailer\n- End PR descriptions with:\nNew footer\n</reminder>",
  });
  const ops = effectOps(caseOf(value, control(), sent, UNSTABLE));

  expect(ops).toEqual([
    {
      kind: "edit_text",
      site: {
        kind: "item",
        site: {
          list: pointerOf("/body/messages/0/content"),
          item: { kind: "text", leaf: pointerOf("/text"), line: "<reminder>" },
        },
        leaf: pointerOf("/text"),
      },
      edits: [
        {
          anchor: ["- End commit messages with:"],
          remove: ["Old trailer"],
          insert: [{ kind: "input", at: pointerOf("/commit"), prefix: "", suffix: "" }],
        },
        {
          anchor: ["- End PR descriptions with:"],
          remove: ["Old footer"],
          insert: [{ kind: "input", at: pointerOf("/pr"), prefix: "", suffix: "" }],
        },
      ],
    },
  ]);
  rebuilds(ops, value, sent);
});

test("names added to a listing text read as inserted literal lines and a tool added to the list as an item inserted after its neighbour, the ops in the diff's path order", () => {
  const added = { name: "TaskGet", input_schema: {} };
  const tools = toolsOf(control());
  tools.splice(2, 0, added);
  const sent = live({
    [LISTING]: "Deferred tools:\nEdit\nGlob\nTaskGet\nWrite",
    "/body/tools": tools,
  });
  const ops = effectOps(caseOf("1", control(), sent, UNSTABLE));

  expect(ops).toEqual([
    {
      kind: "edit_text",
      site: {
        kind: "item",
        site: {
          list: pointerOf("/body/messages/0/content"),
          item: { kind: "text", leaf: pointerOf("/text"), line: "Deferred tools:" },
        },
        leaf: pointerOf("/text"),
      },
      edits: [{ anchor: ["Glob"], remove: [], insert: [{ kind: "literal", text: "TaskGet" }] }],
    },
    {
      kind: "insert_item",
      list: pointerOf("/body/tools"),
      after: { kind: "field", key: "name", equals: { kind: "literal", value: "Agent" } },
      item: added,
    },
  ]);
  rebuilds(ops, "1", sent);
});

test("an object the control lacks is set leaf by leaf, so the value standing in one leaf templates and two sentinels read parametric; an empty object stays one leaf", () => {
  const under = (word: string) => live({ "/body/extras": { greeting: word, kind: "probe" } });
  const first = caseOf("__verbatim_a1__", control(), under("__verbatim_a1__"), UNSTABLE);
  const second = caseOf("__verbatim_a2__", control(), under("__verbatim_a2__"), UNSTABLE);
  const ops = effectOps(first);

  expect(ops).toEqual([
    {
      kind: "set",
      at: pointerOf("/body/extras/greeting"),
      value: { kind: "input", at: pointerOf("") },
    },
    { kind: "set", at: pointerOf("/body/extras/kind"), value: { kind: "literal", value: "probe" } },
  ]);
  rebuilds(ops, "__verbatim_a1__", under("__verbatim_a1__"));
  expect(readingOf([first, second], { type: "string" })).toEqual({
    kind: "parametric",
    ops,
    verified: ["__verbatim_a1__", "__verbatim_a2__"],
    except: [],
  });

  const empty = effectOps(caseOf("x", control(), live({ "/body/extras": {} }), UNSTABLE));
  expect(empty).toEqual([
    { kind: "set", at: pointerOf("/body/extras"), value: { kind: "literal", value: {} } },
  ]);
});

test("a change no anchored op rebuilds reads unrenderable with its leaves: two items sharing the anchor field's value, and a list of scalars reordered, each element a leaf", () => {
  const twins = live({
    "/body/tools": [...toolsOf(control()), { name: "Bash", input_schema: { properties: {} } }],
  });
  expect(caseOf("x", control(), twins, UNSTABLE)).toEqual({
    value: "x",
    kind: "unrenderable",
    leaves: ["body.tools"],
  });

  const scalars = control();
  pointer.set(scalars, "/body/list", ["a", "b"]);
  const reordered = structuredClone(scalars);
  pointer.set(reordered, "/body/list", ["b", "a"]);
  expect(caseOf("x", scalars, reordered, UNSTABLE)).toEqual({
    value: "x",
    kind: "unrenderable",
    leaves: ["body.list[0]", "body.list[1]"],
  });
});

test("the binary's own report on stderr reads as rejected or skipped before any diff is read", () => {
  const sent = live({ "/body/output_config/effort": "low" });

  expect(caseOf(0, control(), sent, UNSTABLE, { kind: "rejected", report: "x (k): bad" })).toEqual({
    value: 0,
    kind: "rejected",
    report: "x (k): bad",
  });
  expect(caseOf(0, control(), sent, UNSTABLE, { kind: "skipped", report: "x (k): odd" })).toEqual({
    value: 0,
    kind: "skipped",
    report: "x (k): odd",
  });
});

test(
  "the cases of one key read together: all quiet is quiet over the probed values; a finite domain is each case by " +
    "value; an open domain whose templated ops agree across the values is parametric, a value whose ops differ kept " +
    "as its own case; disagreeing templates stay by value",
  () => {
    const quiet: ValueCase[] = [
      { value: true, kind: "quiet" },
      { value: false, kind: "quiet" },
    ];
    expect(readingOf(quiet, { type: "boolean" })).toEqual({ kind: "quiet", probed: [true, false] });

    const set: WireOp = {
      kind: "set",
      at: pointerOf("/body/x"),
      value: { kind: "input", at: pointerOf("") },
    };
    const finite: [ValueCase, ...ValueCase[]] = [
      { value: "a", kind: "effect", ops: [set] },
      { value: "b", kind: "quiet" },
    ];
    expect(readingOf(finite, { type: "string", enum: ["a", "b"] })).toEqual({
      kind: "by_value",
      cases: finite,
    });

    const blank: ValueCase = { value: "", kind: "unrenderable", leaves: ["body.x"] };
    const open: [ValueCase, ...ValueCase[]] = [
      { value: "__verbatim_a1__", kind: "effect", ops: [set] },
      { value: "__verbatim_a2__", kind: "effect", ops: [set] },
      blank,
    ];
    expect(readingOf(open, { type: "string" })).toEqual({
      kind: "parametric",
      ops: [set],
      verified: ["__verbatim_a1__", "__verbatim_a2__"],
      except: [blank],
    });

    const differing: [ValueCase, ...ValueCase[]] = [
      { value: "p", kind: "effect", ops: [set] },
      { value: "q", kind: "effect", ops: [{ kind: "remove", at: pointerOf("/body/y") }] },
    ];
    expect(readingOf(differing, { type: "string" })).toEqual({
      kind: "by_value",
      cases: differing,
    });
  },
);

// A list of one item makes every field unique, `type` included, and a later request may hold two items of that
// type: the anchor is a line of the item's own text, which the replay on a two-block message finds once.
test("a one-item list is anchored by a line of its text, not by a field a second item would share", () => {
  const single = control();
  pointer.set(single, "/body/messages/0/content", [{ type: "text", text: "Greeting:\nold" }]);
  const changed = structuredClone(single);
  pointer.set(changed, "/body/messages/0/content/0/text", "Greeting:\nnew");
  pointer.set(changed, STAMP, "2026-01-01T00:00:07Z");
  const ops = effectOps(caseOf("x", single, changed, UNSTABLE));
  expect(ops).toEqual([
    {
      kind: "edit_text",
      site: {
        kind: "item",
        site: {
          list: pointerOf("/body/messages/0/content"),
          item: { kind: "text", leaf: pointerOf("/text"), line: "Greeting:" },
        },
        leaf: pointerOf("/text"),
      },
      edits: [
        { anchor: ["Greeting:"], remove: ["old"], insert: [{ kind: "literal", text: "new" }] },
      ],
    },
  ]);

  const twoBlocks = structuredClone(single);
  pointer.set(twoBlocks, "/body/messages/0/content", [
    { type: "text", text: "Greeting:\nold" },
    { type: "text", text: "Other." },
  ]);
  expect(pointer.get(applyOps(twoBlocks, ops, "x"), "/body/messages/0/content/0/text")).toBe(
    "Greeting:\nnew",
  );
});

// The anchor depth a text edit needs is read from every string the diff carries, a list that changed length
// included: a repeated line inside an item of a grown list needs two anchor lines, and the diff holds that item
// inside the list's own entry.
test("a text edit inside a list that also grew still finds its anchor depth and reads as an effect", () => {
  const before = control();
  pointer.set(before, "/body/messages/0/content", [
    { type: "text", text: "Head:\n- item\n- item\nTail." },
    { type: "text", text: "Say hello." },
  ]);
  const after = structuredClone(before);
  pointer.set(after, "/body/messages/0/content", [
    { type: "text", text: "Head:\n- item\n- item\nnew\nTail." },
    { type: "text", text: "Say hello." },
    { type: "text", text: "Third." },
  ]);
  pointer.set(after, STAMP, "2026-01-01T00:00:07Z");

  const result = caseOf("x", before, after, UNSTABLE);
  expect(result.kind).toBe("effect");
  const rebuilt = applyOps(before, effectOps(result), "x");
  pointer.set(rebuilt, STAMP, pointer.get(after, STAMP));
  expect(rebuilt).toEqual(after);
});

// The unstable set holds inside an item as it does at the top: a tool's stamp the build declared unstable moves
// beside the description the setting changed, and the op carries the description alone, so the user's own stamp
// stands after the replay.
test("an unstable leaf inside an anchored item is left out of the item's patch", () => {
  const before = control();
  pointer.set(before, "/body/tools/1/stamp", "a");
  const after = structuredClone(before);
  pointer.set(after, "/body/tools/1/stamp", "b");
  pointer.set(after, "/body/tools/1/description", "Launch one agent.");
  pointer.set(after, STAMP, "2026-01-01T00:00:07Z");
  const unstable = [...UNSTABLE, "body.tools[*].stamp"];

  const ops = effectOps(caseOf("x", before, after, unstable));
  expect(ops).toEqual([
    {
      kind: "patch_item",
      site: {
        list: pointerOf("/body/tools"),
        item: { kind: "field", key: "name", equals: { kind: "literal", value: "Agent" } },
      },
      ops: [
        {
          kind: "set",
          at: pointerOf("/description"),
          value: { kind: "literal", value: "Launch one agent." },
        },
      ],
    },
  ]);
  expect(pointer.get(applyOps(before, ops, "x"), "/body/tools/1/stamp")).toBe("a");
});

// A one-line block ties its `type` word on lines; the anchor is the block's own words, the leaf the setting
// changed, however short (a `type` word recurs on every block, content once), so a later message holding two such
// blocks still finds the edited one by them. One line replaced whole is a set inside the item's patch, not a text
// edit: the two texts share no line to anchor an edit on.
test("a one-item list of a one-line block is anchored by the block's text, not its type, however short the text", () => {
  const single = control();
  pointer.set(single, "/body/messages/0/content", [{ type: "text", text: "Hi" }]);
  const changed = structuredClone(single);
  pointer.set(changed, "/body/messages/0/content/0/text", "Hello");
  pointer.set(changed, STAMP, "2026-01-01T00:00:07Z");
  const ops = effectOps(caseOf("x", single, changed, UNSTABLE));
  expect(ops).toHaveLength(1);
  expect(ops[0]?.kind === "patch_item" ? ops[0].site.item : null).toEqual({
    kind: "text",
    leaf: pointerOf("/text"),
    line: "Hi",
  });

  const two = structuredClone(single);
  pointer.set(two, "/body/messages/0/content", [
    { type: "text", text: "Other" },
    { type: "text", text: "Hi" },
  ]);
  expect(pointer.get(applyOps(two, ops, "x"), "/body/messages/0/content/1/text")).toBe("Hello");
});

// A later edit's anchor reads the text as it stands once the earlier edits are applied, the inserted line included,
// so two edits under repeated lines each find their place (a deeper anchor once skipped the inserted line and a
// reproducible two-edit effect read as unrenderable).
test("two edits under repeated lines anchor on the text as the earlier edit leaves it, the inserted line included", () => {
  const before = control();
  pointer.set(before, "/body/system", "Intro\nold\nheading\nsame\nsection\nheading\nsame\nend");
  const after = structuredClone(before);
  pointer.set(after, "/body/system", "Intro\nnew\nheading\nchanged\nsection\nheading\nsame\nend");
  pointer.set(after, STAMP, "2026-01-01T00:00:08Z");

  const ops = effectOps(caseOf("x", before, after, UNSTABLE));

  expect(ops).toEqual([
    {
      kind: "edit_text",
      site: { kind: "fixed", at: pointerOf("/body/system") },
      edits: [
        { anchor: ["Intro"], remove: ["old"], insert: [{ kind: "literal", text: "new" }] },
        {
          anchor: ["new", "heading"],
          remove: ["same"],
          insert: [{ kind: "literal", text: "changed" }],
        },
      ],
    },
  ]);
  expect(pointer.get(applyOps(before, ops, "x"), "/body/system")).toBe(
    pointer.get(after, "/body/system"),
  );
});

// A text is read by its lines whatever its length: a one-line prompt that gained lines keeps its line as the anchor
// (the line without a line break at the text's end is the line it would be with one), the value templated in the
// inserted line, so a replay keeps whatever else a user's prompt holds; a text the two requests share no line of
// is replaced whole, which no anchored edit says and a set would say over a user's own text, so it reads
// unrenderable at the leaf.
test("a one-line text that gained lines reads as an edit anchored on its line, and a text replaced whole reads unrenderable", () => {
  const before = { body: { system: "You are the example.", model: "m" } };
  const gained = { body: { system: "You are the example.\n\nDirectories: x", model: "m" } };

  expect(caseOf("x", before, gained, [])).toEqual({
    value: "x",
    kind: "effect",
    ops: [
      {
        kind: "edit_text",
        site: { kind: "fixed", at: pointerOf("/body/system") },
        edits: [
          {
            anchor: ["You are the example."],
            remove: [],
            insert: [
              { kind: "literal", text: "" },
              { kind: "input", at: pointerOf(""), prefix: "Directories: ", suffix: "" },
            ],
          },
        ],
      },
    ],
  });
  expect(caseOf("x", { body: { system: "A\nB" } }, { body: { system: "C\nD" } }, [])).toEqual({
    value: "x",
    kind: "unrenderable",
    leaves: ["body.system"],
  });
  // A one-line word that changed whole is a value, not a text: set.
  expect(caseOf("n", { body: { model: "m" } }, { body: { model: "n" } }, [])).toEqual({
    value: "n",
    kind: "effect",
    ops: [
      { kind: "set", at: pointerOf("/body/model"), value: { kind: "input", at: pointerOf("") } },
    ],
  });
});
