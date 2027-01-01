// The check's remainder is read leaf by leaf: a list of another length on the live side printed whole would show
// every object's own key order around the one changed item (the claude-code full fixture under claude-sonnet-5-5,
// whose live turn inserted a control message, printed that), and a leaf under a pair named by the wrong side's index
// would send the reader to a message that is not there.
import { expect, setDefaultTimeout, test } from "bun:test";
import { structuralDiff } from "../../../src/profile/measure/diff.ts";
import { type Leaf, listLeaves } from "../../../src/profile/measure/lists.ts";
import { STORE_CAP } from "../../helpers/host/constants.ts";

setDefaultTimeout(STORE_CAP);

type Message = Readonly<Record<string, unknown>>;
const OPENING: Message = { role: "user", content: "Read the notes." };
const ENVIRONMENT: Message = {
  role: "system",
  content: "# Environment",
  output_config: { effort: "medium" },
};
const ANSWER: Message = { role: "assistant", content: [{ type: "text", text: "Read." }] };
const NEXT: Message = { role: "user", content: "And now?" };
const INSERTED: Message = { role: "system", content: [], output_config: { effort: "medium" } };
const CONVERSATION = { messages: [OPENING, ENVIRONMENT, ANSWER, NEXT] };

function leaves(before: unknown, after: unknown) {
  return listLeaves(structuralDiff(before, after));
}

test("an inserted message beside a changed leaf: the leaf by its path, the inserted item by its index on the live side, never the whole list", () => {
  const live = {
    messages: [
      OPENING,
      { ...ENVIRONMENT, output_config: { effort: "high" } },
      ANSWER,
      INSERTED,
      NEXT,
    ],
  };

  expect(leaves(CONVERSATION, live)).toEqual([
    {
      keys: ["messages", 1, "output_config", "effort"],
      path: "messages[1].output_config.effort",
      before: "medium",
      after: "high",
      site: ["messages", 1, "output_config", "effort"],
      liveKeys: ["messages", 1, "output_config", "effort"],
    },
    {
      keys: ["messages", 3],
      path: "messages[3]",
      before: undefined,
      after: INSERTED,
      site: undefined,
      liveKeys: ["messages", 3],
    },
  ]);
});

test("objects whose keys stand in another order on the live side differ nowhere, beside an inserted item too", () => {
  const reordered = (message: Message): Message =>
    Object.fromEntries(Object.entries(message).reverse());
  const inserted = { messages: [OPENING, ENVIRONMENT, ANSWER, INSERTED, NEXT].map(reordered) };

  expect(leaves(CONVERSATION, { messages: CONVERSATION.messages.map(reordered) })).toEqual([]);
  expect(leaves(CONVERSATION, inserted).map((leaf) => leaf.path)).toEqual(["messages[3]"]);
});

// The two indices of a pair differ once an item was inserted before it: a leaf only the live side holds under the
// pair is named by the live side's components (an item of a nested list at the live index, a key with no derived
// coordinates of its own at the derived object that holds it, which `site` keeps); a gap's dropped and added
// items pair by position, the extra one standing alone.
const PAIRED: readonly [name: string, before: unknown, after: unknown, leaves: Leaf[]][] = [
  [
    "a live-only item of a nested list under a pair shifted by an insertion",
    { t: [{ n: 1 }, { a: [1] }] },
    { t: [{ n: 9 }, { n: 1 }, { a: [1, 2] }] },
    [
      {
        keys: ["t", 0],
        path: "t[0]",
        before: undefined,
        after: { n: 9 },
        site: undefined,
        liveKeys: ["t", 0],
      },
      {
        keys: ["t", 2, "a", 1],
        path: "t[2].a[1]",
        before: undefined,
        after: 2,
        site: undefined,
        liveKeys: ["t", 2, "a", 1],
      },
    ],
  ],
  [
    "a live-only key under a pair shifted by an insertion, its site the derived object's",
    { t: [{ n: 1 }, { a: 1 }] },
    { t: [{ n: 0 }, { n: 1 }, { a: 1, b: 2 }] },
    [
      {
        keys: ["t", 0],
        path: "t[0]",
        before: undefined,
        after: { n: 0 },
        site: undefined,
        liveKeys: ["t", 0],
      },
      {
        keys: ["t", 2, "b"],
        path: "t[2].b",
        before: undefined,
        after: 2,
        site: ["t", 1, "b"],
        liveKeys: ["t", 2, "b"],
      },
    ],
  ],
  [
    "a changed item shifted by an insertion carries the live side's components beside its own",
    { tools: [{ name: "read" }, { name: "write", description: "Write." }] },
    {
      tools: [{ name: "list" }, { name: "read" }, { name: "write", description: "Write a file." }],
    },
    [
      {
        keys: ["tools", 0],
        path: "tools[0]",
        before: undefined,
        after: { name: "list" },
        site: undefined,
        liveKeys: ["tools", 0],
      },
      {
        keys: ["tools", 1, "description"],
        path: "tools[1].description",
        before: "Write.",
        after: "Write a file.",
        site: ["tools", 1, "description"],
        liveKeys: ["tools", 2, "description"],
      },
    ],
  ],
  [
    "a key the derived side alone holds under a shifted pair keeps its own components as the live side's too",
    { tools: [{ name: "read" }, { name: "write", description: "Write." }] },
    { tools: [{ name: "list" }, { name: "read" }, { name: "write" }] },
    [
      {
        keys: ["tools", 0],
        path: "tools[0]",
        before: undefined,
        after: { name: "list" },
        site: undefined,
        liveKeys: ["tools", 0],
      },
      {
        keys: ["tools", 1, "description"],
        path: "tools[1].description",
        before: "Write.",
        after: undefined,
        site: ["tools", 1, "description"],
        liveKeys: ["tools", 1, "description"],
      },
    ],
  ],
  [
    "a replaced item and an extra one in one gap",
    { t: ["a", { n: 1 }, "c"] },
    { t: ["a", { n: 2 }, "y", "c"] },
    [
      {
        keys: ["t", 1, "n"],
        path: "t[1].n",
        before: 1,
        after: 2,
        site: ["t", 1, "n"],
        liveKeys: ["t", 1, "n"],
      },
      {
        keys: ["t", 2],
        path: "t[2]",
        before: undefined,
        after: "y",
        site: undefined,
        liveKeys: ["t", 2],
      },
    ],
  ],
  [
    "an item the derived side alone holds",
    { t: [1, 2] },
    { t: [2] },
    [
      {
        keys: ["t", 0],
        path: "t[0]",
        before: 1,
        after: undefined,
        site: ["t", 0],
        liveKeys: ["t", 0],
      },
    ],
  ],
  [
    "a list against a scalar stays the one leaf the diff gave",
    { t: [1] },
    { t: "x" },
    [{ keys: ["t"], path: "t", before: [1], after: "x", site: ["t"], liveKeys: ["t"] }],
  ],
];

test.each(PAIRED)("%s", (_name, before, after, expected) => {
  expect(leaves(before, after)).toEqual(expected);
});
