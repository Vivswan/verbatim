// What would drift silently without this: the merge Codex applies to a turn's updates (`merge_world_state_updates`
// in `context_manager/updates.rs`), each placement pinned on its own: an item of its own closes the run before
// it, a standalone block is a message of its own, mergeable blocks share one run under their role and a new role
// opens a new run; and the catalog's updates placed under theirs, the declaration update under a fresh `at_` id,
// refused whole under the built-in provider's shape, whose passthrough on them no probe has measured.
import { expect, test } from "bun:test";
import type {
  Minted,
  OriginatedItem,
} from "../../../../src/harnesses/codex/request/passthrough.ts";
import {
  type Block,
  type ContextUpdate,
  catalogContext,
  mergeUpdates,
} from "../../../../src/harnesses/codex/resumed/updates.ts";
import { isUuid } from "../request/helpers.ts";

const block = (text: string, kind: Block["kind"] = "skills_instructions"): Block => ({
  kind,
  text,
});
const item: OriginatedItem = {
  item: { type: "additional_tools", id: "at_x", role: "developer", tools: [] },
  origin: { from: "injected", kind: "additional_tools" },
  parts: [],
  baseFragment: false,
};
const mergeable = (role: "developer" | "user", text: string): ContextUpdate => ({
  placement: "mergeable",
  fragment: { role, block: block(text) },
});
const standalone = (text: string): ContextUpdate => ({
  placement: "standalone",
  fragment: { role: "developer", block: block(text, "tools_removed") },
});

const MINTED: Minted = {
  shape: { attributed: false, metadata: "none", effortUpdate: undefined },
  turnId: "t",
  createTime: 0,
};

test("an item closes the run before it, a standalone block stands alone, mergeable blocks share a run under their role until the role changes", () => {
  expect(
    mergeUpdates([
      mergeable("developer", "a"),
      mergeable("developer", "b"),
      mergeable("user", "c"),
      mergeable("user", "d"),
      mergeable("developer", "e"),
      { placement: "item", item },
      mergeable("developer", "f"),
      standalone("g"),
      mergeable("developer", "h"),
    ]),
  ).toEqual([
    { role: "developer", blocks: [block("a"), block("b")] },
    { role: "user", blocks: [block("c"), block("d")] },
    { role: "developer", blocks: [block("e")] },
    { item },
    { role: "developer", blocks: [block("f")] },
    { role: "developer", blocks: [block("g", "tools_removed")] },
    { role: "developer", blocks: [block("h")] },
  ]);
  expect(mergeUpdates([])).toEqual([]);
});

test("the hint and the notice stand alone, the namespace instructions join the developer run, the declaration update is an item under a fresh at_ id, and the built-in provider's shape refuses them whole", () => {
  const declaration = {
    type: "additional_tools",
    id: "at_old",
    role: "developer",
    tools: [{ a: 1 }],
  };
  const placed = catalogContext(
    [
      { kind: "tools_update_hint", text: "hint" },
      {
        kind: "additional_tools",
        declaration,
        tools: [{ type: "namespace", name: "n", tools: [] }],
      },
      { kind: "namespace_instructions", text: "instructions" },
      { kind: "tools_removed", text: "removed" },
    ],
    MINTED,
  );

  // Merged with a developer block behind them: the hint alone, the declaration an item, the instructions sharing
  // the run with the block that follows, the notice alone before it.
  const trailing = mergeable("developer", "skills");
  expect(
    mergeUpdates([...placed, trailing]).map((run) =>
      "item" in run ? "item" : run.blocks.map((entry) => entry.kind).join("+"),
    ),
  ).toEqual([
    "tools_update_hint",
    "item",
    "namespace_instructions",
    "tools_removed",
    "skills_instructions",
  ]);
  expect(
    mergeUpdates([placed[2] as ContextUpdate, trailing]).map((run) =>
      "item" in run ? "item" : run.blocks.map((entry) => entry.kind).join("+"),
    ),
  ).toEqual(["namespace_instructions+skills_instructions"]);
  const declared = placed[1];
  if (declared?.placement !== "item") throw new Error("the declaration update is no item");
  expect(declared.item.item).toEqual({
    type: "additional_tools",
    id: expect.any(String),
    role: "developer",
    tools: [{ type: "namespace", name: "n", tools: [] }],
  });
  expect(isUuid(declared.item.item.id, 7, "at_")).toBe(true);
  expect(declared.item.origin).toEqual({ from: "injected", kind: "additional_tools" });
  const attributed = { ...MINTED, shape: { ...MINTED.shape, attributed: true } };
  expect(catalogContext([], attributed)).toEqual([]);
  expect(() => catalogContext([{ kind: "tools_update_hint", text: "hint" }], attributed)).toThrow(
    "under the built-in provider",
  );
});
