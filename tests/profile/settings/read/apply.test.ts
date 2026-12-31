// The applier is what turns a measured effect into bytes on a user's request whose lists may sit in another order
// than the control's: an anchor matching the wrong item, a second match applied silently, a missing anchor papered
// over, or the caller's request mutated under it would each put a derived request out by a leaf no comparison
// names. Every op kind is applied here against hand-authored requests, and every refusal names its anchor.
import { expect, setDefaultTimeout, test } from "bun:test";
import pointer from "json-pointer";
import {
  AnchorError,
  applyOps,
  applyOpsTracked,
} from "../../../../src/profile/settings/read/apply.ts";
import {
  type ItemSite,
  type Pointer,
  pointerOf,
  type WireOp,
} from "../../../../src/profile/settings/read/records.ts";
import type { JsonObject, JsonValue } from "../../../../src/shared/json.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";

setDefaultTimeout(STORE_CAP);

const p = pointerOf;
const literal = (value: JsonValue) => ({ kind: "literal", value }) as const;
const input = (at = "") => ({ kind: "input", at: p(at) }) as const;
const byName = (name: string, list = "/body/tools"): ItemSite => ({
  list: p(list),
  item: { kind: "field", key: "name", equals: literal(name) },
});

// A request shaped like the wire: inline tools by name, messages whose blocks carry text.
function request(): JsonObject {
  return {
    body: {
      model: "probe-model",
      output_config: { effort: "high" },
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
              text: "<reminder>\n- End commit messages with:\nOld trailer\n- Keep going\n</reminder>",
            },
            { type: "text", text: "Say hello." },
          ],
        },
      ],
      system: "You are an agent.\nEffort: high.",
    },
  };
}

test("set and remove at fixed pointers take a literal or the user's value, a set adds a missing leaf, and the input is read at a pointer inside the value", () => {
  const ops: WireOp[] = [
    { kind: "set", at: p("/body/output_config/effort"), value: input() },
    { kind: "set", at: p("/body/output_config/added"), value: literal(1) },
    { kind: "remove", at: p("/body/model") },
  ];
  const applied = applyOps(request(), ops, "low");

  const { model: _model, ...rest } = request().body as JsonObject;
  expect(applied.body).toEqual({ ...rest, output_config: { effort: "low", added: 1 } });
  expect("model" in (applied.body as object)).toBe(false);

  const field: WireOp = { kind: "set", at: p("/body/model"), value: input("/commit") };
  expect(applyOps(request(), [field], { commit: "x", pr: "y" }).body).toMatchObject({ model: "x" });
});

test("a remove at a pointer the request lacks refuses by the pointer: the control had the leaf, so this request is not its shape", () => {
  expect(() => applyOps(request(), [{ kind: "remove", at: p("/body/nothing") }], null)).toThrow(
    new AnchorError("/body/nothing", "no leaf stands there"),
  );
});

test("an item is removed, inserted after an anchor or first, and patched by a field anchor, whatever its index", () => {
  const removed = applyOps(request(), [{ kind: "remove_item", site: byName("Agent") }], null);
  expect((removed.body as { tools: { name: string }[] }).tools.map((tool) => tool.name)).toEqual([
    "Bash",
    "Read",
  ]);

  const inserted = applyOps(
    request(),
    [
      {
        kind: "insert_item",
        list: p("/body/tools"),
        after: { kind: "field", key: "name", equals: literal("Bash") },
        item: { name: "Edit" },
      },
      { kind: "insert_item", list: p("/body/tools"), after: null, item: { name: "First" } },
    ],
    null,
  );
  expect((inserted.body as { tools: { name: string }[] }).tools.map((tool) => tool.name)).toEqual([
    "First",
    "Bash",
    "Edit",
    "Agent",
    "Read",
  ]);

  const patched = applyOps(
    request(),
    [
      {
        kind: "patch_item",
        site: byName("Agent"),
        ops: [
          { kind: "remove", at: p("/input_schema/properties/effort") },
          { kind: "set", at: p("/input_schema/note"), value: input() },
        ],
      },
    ],
    "capped",
  );
  expect((patched.body as { tools: unknown[] }).tools[1]).toEqual({
    name: "Agent",
    input_schema: { properties: { prompt: {} }, note: "capped" },
  });
});

test("an anchor matching no item or two items refuses naming the list and the anchor, and the user's value is read into a field anchor", () => {
  expect(() => applyOps(request(), [{ kind: "remove_item", site: byName("Nope") }], null)).toThrow(
    new AnchorError("/body/tools", 'no item has name equal to "Nope"'),
  );

  const doubled = request();
  (pointer.get(doubled, "/body/tools") as { name: string }[]).push({ name: "Bash" });
  expect(() => applyOps(doubled, [{ kind: "remove_item", site: byName("Bash") }], null)).toThrow(
    new AnchorError("/body/tools", 'two items have name equal to "Bash"'),
  );

  const site: ItemSite = {
    list: p("/body/tools"),
    item: { kind: "field", key: "name", equals: input() },
  };
  const removed = applyOps(request(), [{ kind: "remove_item", site }], "Read");
  expect((removed.body as { tools: { name: string }[] }).tools.map((tool) => tool.name)).toEqual([
    "Bash",
    "Agent",
  ]);
});

test("a text edit finds its item by the text's first line, replaces the run after its anchor lines with literal and input lines, and refuses a run that stands twice or nowhere", () => {
  const site = {
    kind: "item",
    site: {
      list: p("/body/messages/0/content"),
      item: { kind: "text", leaf: p("/text"), line: "<reminder>" },
    },
    leaf: p("/text"),
  } as const;
  const edit: WireOp = {
    kind: "edit_text",
    site,
    edits: [
      {
        anchor: ["- End commit messages with:"],
        remove: ["Old trailer"],
        insert: [{ kind: "input", at: p("/commit"), prefix: "", suffix: "" }],
      },
      { anchor: ["- Keep going"], remove: [], insert: [{ kind: "literal", text: "- And on" }] },
    ],
  };
  const applied = applyOps(request(), [edit], { commit: "New trailer", pr: "" });
  const content = (applied.body as { messages: { content: { text: string }[] }[] }).messages[0]
    ?.content;

  expect(content?.[0]?.text).toBe(
    "<reminder>\n- End commit messages with:\nNew trailer\n- Keep going\n- And on\n</reminder>",
  );
  expect(content?.[1]?.text).toBe("Say hello.");

  const twice = request();
  const textAt = "/body/messages/0/content/0/text";
  pointer.set(
    twice,
    textAt,
    `${pointer.get(twice, textAt)}\n- End commit messages with:\nOld trailer`,
  );
  expect(() => applyOps(twice, [edit], { commit: "x", pr: "" })).toThrow(
    new AnchorError(
      "/body/messages/0/content",
      'the lines ["- End commit messages with:","Old trailer"] stand twice in the text',
    ),
  );

  const gone: WireOp = {
    kind: "edit_text",
    site,
    edits: [{ anchor: ["- Missing"], remove: [], insert: [] }],
  };
  expect(() => applyOps(request(), [gone], null)).toThrow(
    new AnchorError(
      "/body/messages/0/content",
      'the lines ["- Missing"] stand nowhere in the text',
    ),
  );
});

test("a text edit at a fixed pointer edits the string there, with an empty anchor matching the text's start, and a non-string leaf refuses", () => {
  const edit: WireOp = {
    kind: "edit_text",
    site: { kind: "fixed", at: p("/body/system") },
    edits: [
      {
        anchor: [],
        remove: ["You are an agent."],
        insert: [{ kind: "input", at: p(""), prefix: "You are ", suffix: "." }],
      },
    ],
  };
  expect(applyOps(request(), [edit], "someone").body).toMatchObject({
    system: "You are someone.\nEffort: high.",
  });

  const number: WireOp = { ...edit, site: { kind: "fixed", at: p("/body/output_config") } };
  expect(() => applyOps(request(), [number], "x")).toThrow(
    new AnchorError("/body/output_config", "no text stands there"),
  );
});

test("the caller's request and the ops' own literals are left as they were, and ops apply in order so a later one sees the earlier one's result", () => {
  const original = request();
  const before = JSON.stringify(original);
  const ops: WireOp[] = [
    { kind: "set", at: p("/body/extra"), value: literal({ a: 1 }) },
    { kind: "set", at: p("/body/extra/b"), value: literal(2) },
  ];

  expect(applyOps(original, ops, null).body).toMatchObject({ extra: { a: 1, b: 2 } });
  expect(JSON.stringify(original)).toBe(before);
  // The second op wrote inside what the first had set: a copy of the literal, never the profile's own object.
  expect(ops[0]).toEqual({ kind: "set", at: p("/body/extra"), value: literal({ a: 1 }) });
});

test("an input pointer the user's value lacks refuses by the pointer", () => {
  const op: WireOp = { kind: "set", at: p("/body/model"), value: input("/pr") };

  expect(() => applyOps(request(), [op], { commit: "x" })).toThrow(
    new AnchorError("/pr", "the setting's value has nothing there"),
  );
});

// The branded pointer type is the one way a path enters an op: a dotted path or a bare word is refused at the
// constructor, so no op can carry one.
test.each([
  ["", true],
  ["/a/b~1c~0d", true],
  ["a.b", false],
  ["/a~2", false],
  ["/a~", false],
])("pointerOf(%j) accepts: %s", (text, ok) => {
  if (ok) expect(pointerOf(text) satisfies Pointer).toBe(text as Pointer);
  else expect(() => pointerOf(text)).toThrow(/is no JSON pointer/);
});

// A derive lays origins on the request's parts by index, so it needs to know where a replay took an item out or put
// one in: each such op reports its list and index, in order, and an op that moves no item reports nothing.
// A whole write has no item to name: every fixed set and remove is tracked as the pointer replaced by what now
// stands there, the origins reading its new length where the pointer is a list they lay out (a scalar put where a
// list stood counting as one item, a string prompt one block, a list removed none) and passing over the rest.
test("every fixed set and remove is a replaced edit with what now stands there: a list's length, one for a scalar, none after a removal", () => {
  const root = request();
  pointer.set(root, "/body/system", [
    { type: "text", text: "a" },
    { type: "text", text: "b" },
  ]);
  const ops: WireOp[] = [
    { kind: "set", at: p("/body/system"), value: literal("one prompt") },
    { kind: "set", at: p("/body/extras"), value: literal([1, 2, 3]) },
    { kind: "remove", at: p("/body/extras") },
    { kind: "set", at: p("/body/model"), value: literal("m") },
  ];

  expect(applyOpsTracked(root, ops, null).edits).toEqual([
    { list: "/body/system", kind: "replaced", length: 1 },
    { list: "/body/extras", kind: "replaced", length: 3 },
    { list: "/body/extras", kind: "replaced", length: 0 },
    { list: "/body/model", kind: "replaced", length: 1 },
  ]);
});

// An op inside an item writes under the item's own pointer, tracked as a fixed one is: a message's content list set
// whole is a replaced list the origins follow, a leaf removed a pointer replaced by nothing.
test("an op inside an item is tracked under the item's pointer, a content list set whole with its length", () => {
  const ops: WireOp[] = [
    {
      kind: "patch_item",
      site: {
        list: p("/body/messages"),
        item: { kind: "field", key: "role", equals: literal("user") },
      },
      ops: [
        {
          kind: "set",
          at: p("/content"),
          value: literal([
            { type: "text", text: "one" },
            { type: "text", text: "two" },
          ]),
        },
      ],
    },
    {
      kind: "patch_item",
      site: byName("Agent"),
      ops: [{ kind: "remove", at: p("/input_schema") }],
    },
  ];

  expect(applyOpsTracked(request(), ops, null).edits).toEqual([
    { list: "/body/messages/0/content", kind: "replaced", length: 2 },
    { list: "/body/tools/1/input_schema", kind: "replaced", length: 0 },
  ]);
});

test("the tracked replay lists each item removed or inserted with its list and index, in order, beside the fixed writes", () => {
  const ops: WireOp[] = [
    { kind: "set", at: p("/body/model"), value: literal("m") },
    { kind: "remove_item", site: byName("Bash") },
    { kind: "insert_item", list: p("/body/tools"), after: null, item: { name: "Zed" } },
    { kind: "remove", at: p("/body/tools/1") },
  ];
  const replayed = applyOpsTracked(request(), ops, null);

  expect(replayed.edits).toEqual([
    { list: "/body/model", kind: "replaced", length: 1 },
    { list: "/body/tools", index: 0, kind: "removed" },
    { list: "/body/tools", index: 0, kind: "inserted" },
    { list: "/body/tools", index: 1, kind: "removed" },
  ]);
  expect(
    (pointer.get(replayed.request, "/body/tools") as { name: string }[]).map((tool) => tool.name),
  ).toEqual(["Zed", "Read"]);
});

// The one rule for a removal, at a fixed pointer or inside an item: an item of a list by its index where a list
// stands above it (a part of a message's content, an element that is itself a list), else the pointer replaced by
// nothing; and a list set to null counts no item, as the dialect reads a null system as absent. The origins follow
// each, so a derive neither keeps a part the replay spliced out nor counts a system block that is not there.
test("a removal inside an item by its index, a list element that is a list, and a set to null are tracked as the origins read them", () => {
  const inItem: WireOp[] = [
    {
      kind: "patch_item",
      site: {
        list: p("/body/messages"),
        item: { kind: "field", key: "role", equals: literal("user") },
      },
      ops: [{ kind: "remove", at: p("/content/0") }],
    },
  ];
  expect(applyOpsTracked(request(), inItem, null).edits).toEqual([
    { list: "/body/messages/0/content", index: 0, kind: "removed" },
  ]);

  const matrix = {
    body: {
      matrix: [
        [1, 2],
        [3, 4],
      ],
    },
  };
  expect(
    applyOpsTracked(matrix, [{ kind: "remove", at: p("/body/matrix/0") }], null).edits,
  ).toEqual([{ list: "/body/matrix", index: 0, kind: "removed" }]);

  const nulled: WireOp[] = [{ kind: "set", at: p("/body/system"), value: literal(null) }];
  expect(applyOpsTracked(request(), nulled, null).edits).toEqual([
    { list: "/body/system", kind: "replaced", length: 0 },
  ]);
});
