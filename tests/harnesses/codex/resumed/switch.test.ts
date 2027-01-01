// The model section at a resumed turn (resumed/switch.ts): the `<model_switch>` developer item an ordinary window
// announces another model with, its place, the readings it is judged by (the replay's previous turn settings, the
// kept header's provenance, a stored world's retained marker), the `<model_instructions>` item an incremental
// window moves its model or base text with, and the refusals by name around them (a compaction Codex runs under
// the previous model, the built-in provider's passthrough).

import { expect, setDefaultTimeout, test } from "bun:test";
import { getInUnsafe, setInUnsafe } from "@thi.ng/paths";
import { VERBATIM_EXTENSION_NAMESPACE } from "../../../../src/atif/document/records.ts";
import type { StepExtension } from "../../../../src/harnesses/codex/harness/records.ts";
import type { deriveRequest } from "../../../../src/harnesses/codex/request/derive.ts";
import { extensionOf } from "../../../../src/harnesses/codex/store/util.ts";
import type {
  Placement,
  SessionDocument,
  Turn,
} from "../../../../src/harnesses/contract/records/records.ts";
import type { Profile } from "../../../../src/profile/store/records.ts";
import type { JsonObject } from "../../../../src/shared/json.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { planted, without } from "../../census/record-contract.ts";
import { PROFILE, readFixtureDocument, withModel, withSteps } from "../harness/fixtures.ts";
import {
  firstText,
  fresh,
  inputOf,
  instructionsItemOf,
  instructionsTextOf,
  keptRollout,
  legacyOf,
  PLACEMENT,
  PROFILE_LITE,
  PROFILE_OPENAI,
  RECORDED,
  requestFor,
  texts,
  withPlacement,
  worldStatePath,
} from "../request/helpers.ts";

setDefaultTimeout(STORE_CAP);

// The model-switch tests share one reading of the text-turn fixture: the thread without its stored world (a
// written session keeps none), the kept world lacking its `model` key, the history with its user step gone, the
// same-model request, and the switch text the plain profile announces (its base under the fixed preamble).
interface SwitchFixture {
  readonly document: SessionDocument;
  readonly unstored: SessionDocument;
  readonly unnamed: SessionDocument;
  readonly assistantOnly: SessionDocument;
  readonly same: ReturnType<typeof deriveRequest>;
  readonly switchText: string;
}

const USER_X = { type: "user", text: "x" } as const;
const COMPACTION_STEP = { source: "system", compaction: { summary: "Summary." } } as const;
const SWITCH_PREAMBLE =
  "The user was previously using a different model. Please continue the conversation according to the following instructions:";

function switchTextOf(base: string | undefined): string {
  return `<model_switch>\n${SWITCH_PREAMBLE}\n\n${base}\n</model_switch>`;
}

function switchDerive(
  turned: SessionDocument,
  slots: Parameters<typeof deriveRequest>[4],
  turn: Turn = USER_X,
  profile: Profile = PROFILE,
  placement: Placement = PLACEMENT,
): ReturnType<typeof requestFor> {
  return requestFor(turned, profile, turn, placement, slots);
}

/** Each input item's type, role and first text. */
function switchShape(
  request: ReturnType<typeof deriveRequest>,
): [string, string, string | undefined][] {
  return inputOf(request).map((item) => [String(item.type), String(item.role), firstText(item)]);
}

/** Whether any text part of the request announces a switch. */
function announces(request: ReturnType<typeof deriveRequest>): boolean {
  return inputOf(request)
    .flatMap(texts)
    .some((text) => text.includes("<model_switch>"));
}

/** The kept rollout's lines without its `world_state` ones: the thread with no stored world. */
function unstoredOf(document: SessionDocument): SessionDocument {
  const { path, lines } = keptRollout(document);

  return planted(
    document,
    [...path, "lines"],
    lines.filter((line) => line.type !== "world_state"),
  );
}

async function switchFixture(): Promise<SwitchFixture> {
  const document = await readFixtureDocument("text-turn.jsonl");
  const unstored = unstoredOf(document);
  const same = await switchDerive(unstored, RECORDED);

  return {
    document,
    unstored,
    unnamed: without(document, [...worldStatePath(document, true), "model"]),
    assistantOnly: withSteps(unstored, (steps) => steps.filter((step) => step.source !== "user")),
    same,
    switchText: switchTextOf(firstText(inputOf(same)[0])),
  };
}

// The item of its own: after the last history item, the rest of the request as the reference's.
function expectAnnounced(
  request: ReturnType<typeof deriveRequest>,
  model: string,
  reference: ReturnType<typeof deriveRequest>,
  switchText: string,
  kind = "model_switch",
): void {
  const items = switchShape(request);
  const at = items.findIndex(([, , text]) => text === switchText);
  expect(request.model).toBe(model);
  expect(at).toBeGreaterThan(0);
  expect(items[at]).toEqual(["message", "developer", switchText]);
  expect(items[at - 1]?.[1]).toBe("assistant");
  expect(request.messages?.[at]?.origin).toEqual({ from: "injected", kind });
  expect(items.toSpliced(at, 1)).toEqual(switchShape(reference));
}

/** Whether any text part of the request carries the incremental window's model item. */
function movesInstructions(request: ReturnType<typeof deriveRequest>): boolean {
  return instructionsItemOf(request) !== undefined;
}

// The merged first context: one developer item with the switch as its first text part and the blocks after it.
function expectMerged(request: ReturnType<typeof deriveRequest>, switchText: string): void {
  const merged = inputOf(request).filter((item) => texts(item).includes(switchText));
  expect(merged).toHaveLength(1);
  expect(merged[0]?.role).toBe("developer");
  expect(texts(merged[0])[0]).toBe(switchText);
  expect(texts(merged[0]).length).toBeGreaterThan(1);
}

/** The document with a kept event line added to its rollout's context lines, placed by `ordinal`. */
function withEvent(
  document: SessionDocument,
  ordinal: number,
  payload: Record<string, unknown>,
): SessionDocument {
  const { path, lines } = keptRollout(document);

  return planted(
    document,
    [...path, "lines"],
    [...lines, { timestamp: "2026-03-04T23:00:00.000Z", ordinal, type: "event_msg", payload }],
  );
}

// Codex announces a thread resumed under another model than its turns ran under in a `<model_switch>` developer
// item (`model.rs`): the asked model's base instructions under a fixed preamble, after the history and before the
// blocks, an item of its own on a user turn behind a context reference, the head of the first developer item on a
// plain window opened anew; the lite route follows its window (`current_window_uses_incremental_tools`), a legacy
// one ordinary, one opened anew incremental, which reasserts its base item and announces nothing. Each measured
// on 0.179.0 on a session the writer wrote. A kept rollout's stored world announces the same way, every other
// section diffing against its own snapshot (`render_history_diff`): measured on 0.180.0, `request --check` exact
// on the text-turn rollout resumed under another model, its catalog hashes stripped (`model-catalog-change`).
test(
  "over a thread the writer wrote naming another model the request carries the <model_switch> developer item after the history, the profile's text while the prefix keeps the header's; " +
    "a plain window opened anew merges it, a lite one announces only while legacy; a kept rollout's stored world announces the same",
  async () => {
    const { document, unstored, unnamed, same, switchText } = await switchFixture();
    const slot = { ...RECORDED, model: "slot-model" };

    expect((await switchDerive(fresh(), slot)).model).toBe("slot-model");
    expect(same.model).toBe("example-model");
    expect(announces(same)).toBe(false);
    expectAnnounced(await switchDerive(unstored, slot), "slot-model", same, switchText);
    // The switch carries the asked model's instructions, the profile's base text; the prefix keeps the thread's
    // own, the header's, so the two texts differ here to tell them apart.
    const headed = planted(
      unstored,
      ["trajectories", 0, "trajectory", "agent", "system_instructions"],
      "You are the header's own agent.",
    );
    const switched = await switchDerive(headed, slot);
    expect(firstText(inputOf(switched)[0])).toBe("You are the header's own agent.");
    expect(switchShape(switched).some(([, , text]) => text === switchText)).toBe(true);
    // A response's own model rides on its usage record, never on a turn context, so it moves nothing here.
    const last = document.trajectory.trajectories[0]?.steps.length ?? 0;
    const answered = planted(unstored, ["trajectories", 0, "steps", last - 1, "model"], {
      name: "other-response-model",
    });
    expectAnnounced(
      await switchDerive(answered, { ...RECORDED, model: "other-response-model" }),
      "other-response-model",
      await switchDerive(answered, RECORDED),
      switchText,
    );
    // A plain window opened anew behind a written compaction merges the switch text at the head of its first
    // developer item.
    const anew = withSteps(unstored, (steps) => [...steps, COMPACTION_STEP]);
    const openedPlain = await switchDerive(anew, slot);
    expectMerged(openedPlain, switchText);
    expect(texts(inputOf(openedPlain).find((item) => firstText(item) === switchText))[1]).toMatch(
      /^<skills_instructions>/,
    );
    // The lite route: a legacy window (no declaration in the history) announces an item of its own; a window
    // opened anew behind a plain-written compaction, and an incremental one behind a lite-written compaction (the
    // declaration kept in the history), take the incremental tools and announce nothing.
    const liteBase = String(
      getInUnsafe(PROFILE_LITE, ["request", "turn", "body", "input", 1, "content", 0, "text"]),
    );
    const other = { ...RECORDED, model: "other-model" };
    expectAnnounced(
      await switchDerive(unstored, other, USER_X, PROFILE_LITE),
      "other-model",
      await switchDerive(unstored, RECORDED, USER_X, PROFILE_LITE),
      switchTextOf(liteBase),
    );
    expect(announces(await switchDerive(anew, other, USER_X, PROFILE_LITE))).toBe(false);
    const liteUnstored = unstoredOf(await readFixtureDocument("lite.jsonl"));
    const openedLite = await switchDerive(
      withSteps(liteUnstored, (steps) => [...steps, COMPACTION_STEP]),
      other,
      USER_X,
      PROFILE_LITE,
    );
    expect(openedLite.model).toBe("other-model");
    expect(announces(openedLite)).toBe(false);
    // A stored world, naming the model or lacking the key, announces an item of its own like the written thread;
    // without a user step the kept full snapshot is the baseline and the retained turn context names the model,
    // so the announcement still stands.
    for (const kept of [document, unnamed]) {
      expectAnnounced(
        await switchDerive(kept, slot),
        "slot-model",
        await switchDerive(kept, RECORDED),
        switchText,
      );
    }
    const snapshotOnly = withSteps(unnamed, (steps) =>
      steps.filter((step) => step.source !== "user"),
    );
    expectAnnounced(
      await switchDerive(snapshotOnly, slot),
      "slot-model",
      await switchDerive(snapshotOnly, RECORDED),
      switchText,
    );
  },
);

// The settings the replay restores (`previous_turn_settings`, replay.ts after `rollout_reconstruction.rs`) decide
// the switch; held here through the announcement, the fenced measurements being the assistant-only history behind
// a written compaction (announced from the checkpoint) and its same-model control: the newest segment with a
// context baseline restores its turn context, a user turn boundary or a `user_message` event opening one and a
// contextual message none; behind a checkpoint carrying resume metadata the segment before the first start event
// counts only once a completion naming its turn closed it, else the checkpoint's own settings stand; a kept
// checkpoint's are read as written, a fresh one's are the writer's, and a kept line needs no profile exemplar.
test(
  "the previous model follows Codex's order: the newest baseline segment's turn context (a user turn or a user_message event, a contextual message none), " +
    "else the compaction checkpoint's settings, the segment before the first start event counting only once a completion with its turn id closed it",
  async () => {
    const { unstored, assistantOnly, switchText } = await switchFixture();
    const slot = { ...RECORDED, model: "slot-model" };

    // No user turn boundary, so no segment Codex restores the settings from, and a written header names no
    // provenance: no announcement; a contextual user message (an aborted turn's notice) is no boundary either,
    // while a retained `user_message` event with no user item is one.
    const unbounded = await switchDerive(assistantOnly, slot);
    expect(unbounded.model).toBe("slot-model");
    expect(announces(unbounded)).toBe(false);
    const contextual = withSteps(unstored, (steps) =>
      steps.map((step) =>
        step.source === "user"
          ? {
              ...step,
              content: [
                { type: "text", text: "<turn_aborted>\nThe turn was aborted.\n</turn_aborted>" },
              ],
            }
          : step,
      ),
    );
    expect(announces(await switchDerive(contextual, slot))).toBe(false);
    const eventOnly = withEvent(assistantOnly, 12, {
      type: "user_message",
      message: "Say hello.",
      kind: "plain",
    });
    expectAnnounced(
      await switchDerive(eventOnly, slot),
      "slot-model",
      await switchDerive(eventOnly, RECORDED),
      switchText,
    );
    // A compaction checkpoint behind an assistant-only history carries the previous turn settings into the resume
    // (the writer's, the turn context before it), which Codex announces on the window opened anew; an exemplar
    // without the settings carries none.
    const checkpointed = withSteps(assistantOnly, (steps) => [...steps, COMPACTION_STEP]);
    expectMerged(await switchDerive(checkpointed, slot), switchText);
    expect(announces(await switchDerive(checkpointed, RECORDED))).toBe(false);
    const bareExemplar = setInUnsafe(
      PROFILE,
      ["exemplars", "compacted", "payload", "resume_metadata", "previous_turn_settings"],
      null,
    ) as Profile;
    expect(announces(await switchDerive(checkpointed, slot, USER_X, bareExemplar))).toBe(false);
    // A kept checkpoint's settings outrank the companion turn context whose turn no completion closed, and a kept
    // line without resume metadata leaves that context to stand.
    const compacted = await readFixtureDocument("compaction.jsonl");
    const unstoredCompacted = unstoredOf(compacted);
    const checkpointAt = compacted.trajectory.trajectories[0]?.steps.findIndex(
      (step) => step.compaction !== undefined,
    );
    const metadataPath = [
      "trajectories",
      0,
      "steps",
      checkpointAt ?? -1,
      "extensions",
      VERBATIM_EXTENSION_NAMESPACE,
      "compacted",
      "payload",
      "resume_metadata",
    ];
    const keptCheckpoint = planted(unstoredCompacted, metadataPath, {
      previous_turn_settings: { model: "kept-model" },
    });
    const keptModel = { ...RECORDED, model: "kept-model" };
    expect(announces(await switchDerive(keptCheckpoint, keptModel))).toBe(false);
    expectAnnounced(
      await switchDerive(keptCheckpoint, RECORDED),
      "example-model",
      await switchDerive(keptCheckpoint, keptModel),
      switchText,
    );
    expect(announces(await switchDerive(unstoredCompacted, RECORDED))).toBe(false);
    expectAnnounced(
      await switchDerive(unstoredCompacted, slot),
      "slot-model",
      await switchDerive(unstoredCompacted, RECORDED),
      switchText,
    );
    // Completion is matched by turn id: a completion of another turn inside the segment makes that turn the
    // segment's, so the companion turn context of the first turn is passed over (its settings and reference both,
    // the window opened anew) and the checkpoint's settings stand, announced merged; a completion naming the
    // companion's turn, even after a later start event, closes the segment and its turn context stands.
    const companion = "00000000-0000-4000-8000-0000000000b7";
    const otherTurn = withEvent(keptCheckpoint, 15, {
      type: "task_complete",
      turn_id: "00000000-0000-4000-8000-0000000000c9",
      last_agent_message: null,
    });
    expectMerged(await switchDerive(otherTurn, RECORDED), switchText);
    expect(announces(await switchDerive(otherTurn, keptModel))).toBe(false);
    const lateCompletion = withEvent(
      withEvent(keptCheckpoint, 15, {
        type: "task_started",
        turn_id: "00000000-0000-4000-8000-0000000000c8",
      }),
      16,
      { type: "task_complete", turn_id: companion, last_agent_message: null },
    );
    expect(announces(await switchDerive(lateCompletion, RECORDED))).toBe(false);
    expectAnnounced(
      await switchDerive(lateCompletion, keptModel),
      "kept-model",
      await switchDerive(lateCompletion, RECORDED),
      switchText,
    );
  },
);

// With no settings restored, Codex takes the kept header's provenance model for the previous one where the
// thread's instructions differ from the asked model's (`world_state.rs`); measured in the fence on a kept header
// naming a model's provenance over its own text (announced merged, a custom provenance none); the asked model
// equal to the provenance's and an unchanged text are the source's cases.
test("with no settings restored the kept header's provenance model stands for the previous one where the thread's text differs from the asked model's; the same text, a custom provenance, or the provenance's own model announce nothing", async () => {
  const { unstored, assistantOnly, switchText } = await switchFixture();
  const slot = { ...RECORDED, model: "slot-model" };
  const provenance = [
    ...keptRollout(unstored).path,
    "meta",
    "payload",
    "base_instructions",
    "provenance",
  ];
  const ownText = ["trajectories", 0, "trajectory", "agent", "system_instructions"];
  const headerModel = planted(assistantOnly, provenance, { type: "model", model: "header-model" });
  const headerText = planted(headerModel, ownText, "You are the header's own agent.");
  const byProvenance = await switchDerive(headerText, slot);
  expect(firstText(inputOf(byProvenance)[0])).toBe("You are the header's own agent.");
  expectMerged(byProvenance, switchText);
  expect(announces(await switchDerive(headerText, { ...RECORDED, model: "header-model" }))).toBe(
    false,
  );
  expect(announces(await switchDerive(headerModel, slot))).toBe(false);
  // The two texts are compared as Codex renders them for the comparison, without the checklist-tool guidance
  // (`without_update_plan_instructions` under the default configuration): a header prompt carrying the plan-tool
  // section against a live base without it is the same text, so nothing is announced; a section of another kind
  // is a difference.
  const structured = setInUnsafe(
    PROFILE,
    ["request", "turn", "body", "input", 0, "content", 0, "text"],
    "# Agent\nYou are an example coding agent.\n\n# Work\nImplement.\n",
  ) as Profile;
  const planned = planted(
    headerModel,
    ownText,
    "# Agent\nYou are an example coding agent.\n\n## Planning\nYou have access to an `update_plan` tool which tracks steps.\n\n# Work\nImplement.\n",
  );
  expect(announces(await switchDerive(planned, slot, USER_X, structured))).toBe(false);
  const sectioned = planted(
    headerModel,
    ownText,
    "# Agent\nYou are an example coding agent.\n\n## Review\nRead it twice.\n\n# Work\nImplement.\n",
  );
  expect(announces(await switchDerive(sectioned, slot, USER_X, structured))).toBe(true);
  expect(
    announces(await switchDerive(planted(headerText, provenance, { type: "custom" }), slot)),
  ).toBe(false);
});

// The prefix carries the prompt copy of the thread's base instructions (`get_prompt_base_instructions`,
// session/mod.rs): a kept header under the model provenance goes without the checklist-tool guidance
// (`without_update_plan_instructions`: the checklist sections, the progress-visibility note, the two list items),
// a custom one whole, and a compaction's fallback base is the same copy. A header without a provenance is the
// model's only where its text equals the bundled template (`session.rs`), which a profile carries stripped alone, so
// a text that strips to the live base without equalling it refuses by name. Measured on 0.179.0 on a hand-authored
// header carrying each shape: `request --check` exact under the model provenance, where the text sent whole read
// red on input[0]; the custom control exact either way; the template whole under no provenance sent stripped.
test("the prefix carries a model-provenance header's text without the checklist-tool guidance, a custom header's whole, a compaction's base the same copy, and a header without a provenance whole or refused by name", async () => {
  const { unstored } = await switchFixture();
  const header = [...keptRollout(unstored).path, "meta", "payload", "base_instructions"];
  const ownText = ["trajectories", 0, "trajectory", "agent", "system_instructions"];
  const guided = [
    "You are an example coding agent.",
    "",
    "## Planning",
    "You have access to an `update_plan` tool which tracks steps and progress and renders them to the user.",
    "Use it for multi-step work.",
    "",
    "## Review",
    "Read it twice.",
    "",
    "Progress visibility:",
    "If update_plan is available, keep the plan current.",
    "",
    "- Use the plan tool to track steps.",
    "  Keep it short.",
    "- If you create a checklist or task list, update it as you go.",
    "- Answer in one line.",
    "",
    "# Work",
    "Implement.",
    "",
  ].join("\n");
  const stripped =
    "You are an example coding agent.\n\n## Review\nRead it twice.\n\n- Answer in one line.\n\n# Work\nImplement.\n";
  const headed = (provenance: JsonObject): SessionDocument =>
    planted(planted(unstored, header, { text: guided, provenance }), ownText, guided);
  const model = headed({ type: "model", model: "example-model" });
  const custom = headed({ type: "custom" });
  expect(firstText(inputOf(await switchDerive(model, RECORDED))[0])).toBe(stripped);
  expect(firstText(inputOf(await switchDerive(custom, RECORDED))[0])).toBe(guided);
  // The limit below the fixture's count, so the turn compacts; the plain route's history holds no base fragment,
  // so the compaction request carries the window's own base at the front.
  await withPlacement(
    { "home/config.toml": "model_auto_compact_token_limit = 128\n" },
    async (laid) => {
      const placement = { ...PLACEMENT, home: laid.home };
      const compact = { type: "compact" } as const;
      expect(
        firstText(inputOf(await switchDerive(model, RECORDED, compact, PROFILE, placement))[0]),
      ).toBe(stripped);
      expect(
        firstText(inputOf(await switchDerive(custom, RECORDED, compact, PROFILE, placement))[0]),
      ).toBe(guided);
    },
  );
  // No provenance: a text differing from the live base beyond the guidance goes whole; one that strips to the live
  // base without equalling it refuses by name; the live base's own text goes whole.
  const unmarked = planted(planted(unstored, header, { text: guided }), ownText, guided);
  expect(firstText(inputOf(await switchDerive(unmarked, RECORDED))[0])).toBe(guided);
  const structured = setInUnsafe(
    PROFILE,
    ["request", "turn", "body", "input", 0, "content", 0, "text"],
    stripped,
  ) as Profile;
  await expect(switchDerive(unmarked, RECORDED, USER_X, structured)).rejects.toThrow(
    "by the checklist-tool guidance alone",
  );
  const bare = planted(planted(unstored, header, { text: stripped }), ownText, stripped);
  expect(firstText(inputOf(await switchDerive(bare, RECORDED, USER_X, structured))[0])).toBe(
    stripped,
  );
});

// Before a turn Codex compacts under the previous model (`maybe_run_previous_model_inline_compact`, turn.rs) where
// the previous settings name a compaction compatibility hash other than the asked model's, whatever the count, or
// where the count is past the asked model's limit and the previous model's usable window is the larger, a window
// Codex resolves from its catalog: each is a request of the previous model's profile, and the window a value no
// profile at hand names, so each refuses by name (measured on 0.180.0: a gpt-5.5 thread resumed under gpt-6.3-astra,
// and a gpt-6.2-sol thread at 300000 tokens resumed under gpt-6.3-astra, each sent the previous model's compaction;
// a gpt-6.3-astra thread at 300000 tokens resumed under gpt-6.2-sol sent gpt-6.2-sol's own). At the limit exactly
// the compaction fires (`token_limit_reached`, at or past) while the downshift reads not reached (past alone), so
// the asked model's own compaction stands, announcing nothing.
test("past the limit a compaction turn under a switch refuses by name, as does a moved compaction compatibility hash whatever the count; at the limit exactly the asked model's own compaction stands", async () => {
  const { unstored } = await switchFixture();
  const slot = { ...RECORDED, model: "slot-model" };
  const compact = { type: "compact" } as const;
  const undecided =
    "whether Codex compacts under example-model first is decided by its context window, which Codex resolves from its catalog and no profile at hand names, so use --live";

  // The limit below the fixtures' counts (128 and 149), so the request compacts: the same model's own, the
  // switch refused, on the plain and the lite route alike.
  await withPlacement(
    { "home/config.toml": "model_auto_compact_token_limit = 100\n" },
    async (laid) => {
      const placement = { ...PLACEMENT, home: laid.home };
      const same = await switchDerive(unstored, RECORDED, compact, PROFILE, placement);
      expect(firstText(inputOf(same).at(-1))?.startsWith("You are performing a CONTEXT")).toBe(
        true,
      );
      await expect(switchDerive(unstored, slot, compact, PROFILE, placement)).rejects.toThrow(
        `the thread ran under the model example-model and this turn names slot-model, with the context Codex counts past the limit; ${undecided}`,
      );
      const liteUnstored = unstoredOf(await readFixtureDocument("lite.jsonl"));
      expect(
        announces(await switchDerive(liteUnstored, RECORDED, compact, PROFILE_LITE, placement)),
      ).toBe(false);
      await expect(
        switchDerive(
          liteUnstored,
          { ...RECORDED, model: "other-model" },
          compact,
          PROFILE_LITE,
          placement,
        ),
      ).rejects.toThrow(
        "whether Codex compacts under example-lite-model first is decided by its context window",
      );
    },
  );
  // At the limit exactly: the fixture's 128 against a limit of 128.
  await withPlacement(
    { "home/config.toml": "model_auto_compact_token_limit = 128\n" },
    async (laid) => {
      const placement = { ...PLACEMENT, home: laid.home };
      const atLimit = await switchDerive(unstored, slot, compact, PROFILE, placement);
      expect(atLimit.model).toBe("slot-model");
      expect(announces(atLimit)).toBe(false);
      expect(switchShape(atLimit)).toEqual(
        switchShape(await switchDerive(unstored, RECORDED, compact, PROFILE, placement)),
      );
      // Behind a compaction the writer lays, Codex loads the checkpoint and the lines after it alone under the
      // fixture's paginated header (`loadedOnResume`): the kept event at the limit is out of its sight, no token
      // info seeds, and the replacement history's estimate is short of the limit, so the ordinary turn goes out
      // announcing the switch; under a legacy header every line loads and the asked model's own compaction stands.
      const behind = withSteps(unstored, (steps) => [...steps, COMPACTION_STEP]);
      const loaded = await switchDerive(behind, slot, USER_X, PROFILE, placement);
      expect(loaded.model).toBe("slot-model");
      expect(announces(loaded)).toBe(true);
      const legacy = await switchDerive(legacyOf(behind), slot, USER_X, PROFILE, placement);
      expect(announces(legacy)).toBe(false);
      expect(firstText(inputOf(legacy).at(-1))?.startsWith("You are performing a CONTEXT")).toBe(
        true,
      );
    },
  );
  // The hash: the kept turn context's against the profile's turn context exemplar's, both present and different,
  // under the same model too; the same hash, or one side naming none, compacts nothing.
  const { path, lines } = keptRollout(unstored);
  const contextAt = lines.findIndex((line) => line.type === "turn_context");
  const hashed = planted(unstored, [...path, "lines", contextAt, "payload", "comp_hash"], "2911");
  const hashedProfile = (hash: string) =>
    setInUnsafe(PROFILE, ["exemplars", "turn_context", "payload", "comp_hash"], hash) as Profile;
  // Under the same model the compaction is the own profile's, whatever the count; the derive composes it only
  // where the count calls it, so the move refuses by name without naming a profile it lacks. Under another model,
  // below the limit too, it is the previous model's request, which no profile at hand carries.
  await expect(switchDerive(hashed, RECORDED, USER_X, hashedProfile("3000"))).rejects.toThrow(
    "compaction compatibility hash 2911 and the model example-model carries 3000; Codex compacts under example-model before the turn whatever the count, a compaction this derive composes only where the count calls it, so use --live",
  );
  await expect(switchDerive(hashed, slot, USER_X, hashedProfile("3000"))).rejects.toThrow(
    "compaction compatibility hash 2911 and the model slot-model carries 3000; Codex compacts under the previous model example-model before the turn, a request of the example-model profile, which this derive has no copy of, so use --live",
  );
  expect(announces(await switchDerive(hashed, RECORDED, USER_X, hashedProfile("2911")))).toBe(
    false,
  );
  expect(announces(await switchDerive(hashed, RECORDED))).toBe(false);
  expect(announces(await switchDerive(unstored, RECORDED, USER_X, hashedProfile("3000")))).toBe(
    false,
  );
  // Under the built-in provider a compaction goes through the provider's remote route whatever model it runs
  // under, which no profile holds a body for, so a moved hash names that remedy (no fenced run, --live included)
  // under the same model and another alike, as a due compaction does, instead of pointing at --live.
  const openai = await readFixtureDocument("openai.jsonl");
  const openaiKept = keptRollout(openai);
  const openaiContextAt = openaiKept.lines.findIndex((line) => line.type === "turn_context");
  const openaiHashed = planted(
    openai,
    [...openaiKept.path, "lines", openaiContextAt, "payload", "comp_hash"],
    "2911",
  );
  const openaiProfile = setInUnsafe(
    PROFILE_OPENAI,
    ["exemplars", "turn_context", "payload", "comp_hash"],
    "3000",
  ) as Profile;
  const remote =
    "holds no live compaction request; under the provider openai Codex compacts through the provider's own route (compact_remote_v2), which the recorder cannot answer, so no fenced run measures it, --live included";
  await expect(switchDerive(openaiHashed, RECORDED, USER_X, openaiProfile)).rejects.toThrow(remote);
  await expect(
    switchDerive(openaiHashed, { ...RECORDED, model: "other-model" }, USER_X, openaiProfile),
  ).rejects.toThrow(remote);
});

// The built-in provider's passthrough on the switch item is unmeasured, so it refuses by name; a kept compaction
// under that profile reads no compacted exemplar, which the profile lacks (its compaction goes through the
// provider's own route).
test("under the built-in provider the switch item refuses by name while a kept compaction resumes without a compacted exemplar", async () => {
  const { unstored } = await switchFixture();
  await expect(
    switchDerive(unstored, { ...RECORDED, model: "slot-model" }, USER_X, PROFILE_OPENAI),
  ).rejects.toThrow(
    "the model_switch block's passthrough under the built-in provider is unmeasured, so use --live",
  );
  const compacted = unstoredOf(await readFixtureDocument("compaction.jsonl"));
  expect(PROFILE_OPENAI.exemplars.compacted).toBeUndefined();
  expect(announces(await switchDerive(compacted, RECORDED, USER_X, PROFILE_OPENAI))).toBe(false);
});

// An incremental window reads its stored pair alone (`for_incremental_tools` keeps no previous model, model.rs):
// the previous turn's settings naming another model move nothing where the pair matches the asked one.
test("under an incremental window the stored pair alone decides: the previous turn's settings naming another model move nothing where the pair matches the asked one", async () => {
  const lite = await readFixtureDocument("lite.jsonl");
  const asked = { ...RECORDED, model: "example-lite-model" };
  expect(movesInstructions(await switchDerive(lite, asked, USER_X, PROFILE_LITE))).toBe(false);
  const settled = await switchDerive(withModel(lite, "other-model"), asked, USER_X, PROFILE_LITE);
  expect(movesInstructions(settled)).toBe(false);
  expect(announces(settled)).toBe(false);
});

// The incremental window's `<model_instructions>` item (`render_diff` with a pair, model.rs; `model_instructions.rs`):
// against the stored pair the name and the base text's hash each move on their own, against a plain stored string
// the text moves with the name, and `[features] suppress_model_change_announcements` leaves the name line out.
// Measured on 0.180.0 in the fence, `request --check` exact: the lite rollout resumed under gpt-6.3-astra (both
// lines), and a lite rollout under gpt-6.3-astra whose stored hash moved (the replacement alone).
test("an incremental window sends a <model_instructions> item: the name line on a name change, the replacement text on a hash change, both or neither; a plain stored string moves both; suppress drops the name line; no section refuses", async () => {
  const lite = await readFixtureDocument("lite.jsonl");
  const same = await switchDerive(lite, RECORDED, USER_X, PROFILE_LITE);
  const other = { ...RECORDED, model: "other-lite-model" };
  const liteBase = String(
    getInUnsafe(PROFILE_LITE, ["request", "turn", "body", "input", 1, "content", 0, "text"]),
  );
  const modelPath = [...worldStatePath(lite, true), "model"];
  expect(movesInstructions(same)).toBe(false);

  // The pair's hash is the live base text's, so another name moves the name line alone, an item of its own after
  // the history; a moved hash the replacement alone; both both.
  expectAnnounced(
    await switchDerive(lite, other, USER_X, PROFILE_LITE),
    "other-lite-model",
    same,
    instructionsTextOf("other-lite-model", undefined),
    "model_instructions",
  );
  const rehashed = planted(
    lite,
    [...modelPath, "instructions"],
    "0000000000000000000000000000000000000000",
  );
  expectAnnounced(
    await switchDerive(rehashed, RECORDED, USER_X, PROFILE_LITE),
    "example-lite-model",
    same,
    instructionsTextOf(undefined, liteBase),
    "model_instructions",
  );
  expectAnnounced(
    await switchDerive(rehashed, other, USER_X, PROFILE_LITE),
    "other-lite-model",
    same,
    instructionsTextOf("other-lite-model", liteBase),
    "model_instructions",
  );
  // A plain stored string, an ordinary window's snapshot met by an incremental one, moves the text with the name.
  const plain = planted(lite, modelPath, "example-lite-model");
  expect(movesInstructions(await switchDerive(plain, RECORDED, USER_X, PROFILE_LITE))).toBe(false);
  expectAnnounced(
    await switchDerive(plain, other, USER_X, PROFILE_LITE),
    "other-lite-model",
    same,
    instructionsTextOf("other-lite-model", liteBase),
    "model_instructions",
  );
  // The suppress switch leaves the name line out: nothing where the hash stands, the replacement alone where it
  // moved; the reference is the same-model turn under the same home.
  await withPlacement(
    { "home/config.toml": "[features]\nsuppress_model_change_announcements = true\n" },
    async (laid) => {
      const placement = { ...PLACEMENT, home: laid.home };
      expect(
        movesInstructions(await switchDerive(lite, other, USER_X, PROFILE_LITE, placement)),
      ).toBe(false);
      expectAnnounced(
        await switchDerive(rehashed, other, USER_X, PROFILE_LITE, placement),
        "other-lite-model",
        await switchDerive(lite, RECORDED, USER_X, PROFILE_LITE, placement),
        instructionsTextOf(undefined, liteBase),
        "model_instructions",
      );
    },
  );
  // An emptied base text under a moved hash sends the removal notice in place of a replacement.
  const emptied = setInUnsafe(
    PROFILE_LITE,
    ["request", "turn", "body", "input", 1, "content", 0, "text"],
    "",
  ) as Profile;
  expect(instructionsItemOf(await switchDerive(lite, RECORDED, USER_X, emptied))).toBe(
    "<model_instructions>\nThe previous base instructions no longer apply. No replacement base instructions are active.\n</model_instructions>",
  );
  // No model section Codex can compare refuses by name (it reasserts the base in a prefix item, unmeasured),
  // unless the text is empty, which it reasserts with nothing.
  await expect(switchDerive(without(lite, modelPath), other, USER_X, PROFILE_LITE)).rejects.toThrow(
    "the stored world keeps no model section Codex can compare",
  );
  expect(
    instructionsItemOf(await switchDerive(without(lite, modelPath), other, USER_X, emptied)),
  ).toBeUndefined();
});

// The model section reads an ordinary window's stored model only beside a retained `<model_switch>` developer
// text in the surviving history (`render_history_diff`, world_state/mod.rs; `matches_retained_fragment`, model.rs);
// without one the previous turn's settings stand. The reading decides what is announced against: the stored string
// a retained marker makes the previous model, so the asked model equal to it announces nothing while the settings'
// own model, asked, does.
test("a stored world announces against the previous turn's settings, or against the stored model a retained switch text makes the previous one", async () => {
  const document = await readFixtureDocument("legacy.jsonl");
  const { path, lines } = keptRollout(document);
  const snapshot = planted(
    document,
    [...path, "lines"],
    [
      ...lines,
      {
        timestamp: "2026-03-04T15:01:00.000Z",
        ordinal: 8,
        type: "event_msg",
        payload: { type: "task_started", turn_id: "00000000-0000-4000-8000-0000000000b4" },
      },
      {
        timestamp: "2026-03-04T15:01:00.100Z",
        ordinal: 9,
        type: "world_state",
        payload: { full: true, state: { model: "next-model" } },
      },
    ],
  );
  const derive = (target: SessionDocument, model: string) =>
    requestFor(target, PROFILE, { type: "user", text: "x" }, PLACEMENT, { ...RECORDED, model });

  // No retained marker: the settings alone decide; the snapshot's model moves nothing.
  expect(announces(await derive(snapshot, "example-model"))).toBe(false);
  expect(announces(await derive(snapshot, "next-model"))).toBe(true);

  // A retained marker makes the stored model the previous one: under it the asked model matching the snapshot
  // announces nothing though the settings name another, and the settings' model, asked, announces.
  const switchText = "<model_switch>\nThe model is now next-model.\n</model_switch>";
  const retained = withSteps(snapshot, (steps) => [
    ...steps,
    { source: "system", content: [{ type: "text", text: switchText }] },
  ]);
  expect(
    inputOf(await derive(retained, "next-model"))
      .flatMap(texts)
      .filter((text) => text.includes("<model_switch>")),
  ).toEqual([switchText]);
  const announced = await derive(retained, "example-model");
  expect(
    inputOf(announced)
      .flatMap(texts)
      .filter((text) => text.includes("<model_switch>")),
  ).toEqual([switchText, switchTextOf(firstText(inputOf(announced)[0]))]);

  // A developer output_text carrying the markers is no retained fragment (`render_history_diff` reads `InputText`
  // alone), so the previous turn's model stands as if no switch text were kept.
  const spoken = withSteps(snapshot, (steps) => {
    const user = steps.find((step) => step.source === "user");
    const kept = user === undefined ? undefined : extensionOf<StepExtension>(user)?.items[0];
    if (kept === undefined) throw new Error("the user step keeps no item");

    return [
      ...steps,
      {
        source: "system",
        content: [{ type: "text", text: switchText }],
        extensions: {
          [VERBATIM_EXTENSION_NAMESPACE]: {
            items: [
              {
                line: { ...kept.line, timestamp: "2026-03-04T15:01:00.200Z", ordinal: 10 },
                item: {
                  type: "message",
                  role: "developer",
                  content: [{ type: "output_text", text: switchText }],
                  id: "msg_dev_1",
                },
              },
            ],
          } as unknown as JsonObject,
        },
      },
    ];
  });
  const switchTexts = async (model: string): Promise<string[]> =>
    inputOf(await derive(spoken, model))
      .flatMap(texts)
      .filter((text) => text.includes("<model_switch>"));
  expect(await switchTexts("example-model")).toEqual([switchText]);
  expect(await switchTexts("next-model")).toEqual([
    switchText,
    switchTextOf(firstText(inputOf(await derive(spoken, "next-model"))[0])),
  ]);
});
