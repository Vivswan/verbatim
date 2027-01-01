// What would drift silently without this: the merge Codex applies to a turn's updates (`merge_world_state_updates`
// in `context_manager/updates.rs`), each placement pinned on its own: an item of its own closes the run before
// it, a standalone block is a message of its own, mergeable blocks share one run under their role and a new role
// opens a new run; and the catalog's updates placed under theirs, the declaration update under a fresh `at_` id,
// refused whole under the built-in provider's shape, whose passthrough on them no probe has measured; and the
// selected-environment skills notice drawn as Codex's section draws it against the stored world and the history.
import { expect, setDefaultTimeout, test } from "bun:test";
import type { Minted, OriginatedItem } from "../../../../src/harnesses/codex/request/wire.ts";
import {
  type Block,
  type ContextUpdate,
  catalogContext,
  mergeUpdates,
  selectedSkillsNotice,
} from "../../../../src/harnesses/codex/resumed/updates.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { isUuid } from "../request/helpers.ts";

setDefaultTimeout(STORE_CAP);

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

test("the hint, the notice and the exec fragments stand alone, the namespace instructions join the developer run, the declaration update is an item under a fresh at_ id, and the built-in provider's shape refuses them whole", () => {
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
      { kind: "exec_update", text: "exec update" },
      { kind: "exec_removed", text: "exec removed" },
    ],
    MINTED,
  );

  // Merged with a developer block behind them: the hint alone, the declaration an item, the instructions sharing
  // the run with the block that follows, the notice and the two exec fragments each alone before it.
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
    "exec_update",
    "exec_removed",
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

// The developer message the legacy matcher reads: a text part opening and closing on the skills markers, the
// listing's content aside; a user message, or a text under other markers, is no listing to it.
const listing = (role: "developer" | "user", text: string): OriginatedItem => ({
  item: { type: "message", id: "msg_1", role, content: [{ type: "input_text", text }] },
  origin: { from: "step", step: 1 },
  parts: [],
  baseFragment: false,
});
const SKILLS_TEXT =
  "<skills_instructions>\n## Skills\n### Available skills\n- greet: (file: r0/greet/SKILL.md)\n</skills_instructions>";
const HIDDEN: Block = {
  kind: "selected_skills",
  text: "<skills_instructions>\n## Skills update\nSelected-environment skills are not listed automatically. Explicit skill mentions can still be resolved when available.\n</skills_instructions>",
};
const UPDATE: Block = {
  kind: "selected_skills",
  text: "<skills_instructions>\n## Skills update\nNo selected-environment skills are currently available.\n</skills_instructions>",
};

// `executor_skills_world_state_section` (`ext/skills/src/world_state.rs`) under `render_history_diff`
// (`context/world_state/mod.rs`): a stored section is known and stands while its body is none under included
// instructions; with none stored, a developer `<skills_instructions>` text in the history makes the previous state
// unknown and draws the update, no such text makes it absent; with the listing switched off the hidden notice
// stands in the same places. The bodies and the markers are the source's constants; the text is trimmed as Rust trims it (the
// Unicode White_Space property, U+0085 in it and U+FEFF not) and matched case kept.
test.each([
  [
    "no stored section, a listing in the history",
    undefined,
    [listing("developer", SKILLS_TEXT)],
    true,
    UPDATE,
  ],
  [
    "no stored section, the listing under a user role",
    undefined,
    [listing("user", SKILLS_TEXT)],
    true,
    undefined,
  ],
  [
    "no stored section, the tags in upper case",
    undefined,
    [listing("developer", SKILLS_TEXT.toUpperCase())],
    true,
    undefined,
  ],
  [
    "no stored section, the listing under surrounding whitespace",
    undefined,
    [listing("developer", `\n ${SKILLS_TEXT} \n`)],
    true,
    UPDATE,
  ],
  [
    "no stored section, a next-line control after the closing tag, which Rust trims",
    undefined,
    [listing("developer", `${SKILLS_TEXT}\u0085`)],
    true,
    UPDATE,
  ],
  [
    "no stored section, a byte order mark before the opening tag, which Rust keeps",
    undefined,
    [listing("developer", `\uFEFF${SKILLS_TEXT}`)],
    true,
    undefined,
  ],
  [
    "no stored section, another developer text",
    undefined,
    [listing("developer", "<tools>\nnone\n</tools>")],
    true,
    undefined,
  ],
  ["a stored world without the section", {}, [listing("developer", SKILLS_TEXT)], true, UPDATE],
  [
    "a stored section without a body, instructions included",
    { skills: { includeInstructions: true } },
    [listing("developer", SKILLS_TEXT)],
    true,
    undefined,
  ],
  [
    "a stored section with a null body",
    { skills: { body: null, includeInstructions: true, lastAvailableFingerprint: null } },
    [],
    true,
    undefined,
  ],
  [
    "a stored section with its instructions off",
    { skills: { includeInstructions: false } },
    [],
    true,
    UPDATE,
  ],
  [
    "a stored section with a body",
    { skills: { body: "listed", includeInstructions: true } },
    [],
    true,
    UPDATE,
  ],
  ["a stored section of another shape", { skills: null }, [], true, UPDATE],
  [
    "the listing switched off, a stored section hidden already",
    { skills: { includeInstructions: false } },
    [],
    false,
    undefined,
  ],
  [
    "the listing switched off, a stored section listing nothing under the switch on",
    { skills: { includeInstructions: true } },
    [],
    false,
    HIDDEN,
  ],
  [
    "the listing switched off, no stored section, a listing in the history",
    undefined,
    [listing("developer", SKILLS_TEXT)],
    false,
    HIDDEN,
  ],
] as const)(
  "the selected-environment skills update: %s",
  (_name, stored, history, listing, expected) => {
    expect(selectedSkillsNotice(stored, history, listing)).toEqual(expected);
  },
);
