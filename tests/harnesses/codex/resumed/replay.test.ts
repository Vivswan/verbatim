// What the port of Codex's rollout replay would get wrong silently, each case a test of
// codex-rs/core/src/session/rollout_reconstruction_tests.rs at rust-v0.180.0 (named here by its Rust name) or a
// branch of the functions the replay calls: a rolled-back turn kept in the history, its context updates applied to
// the world, its segment restoring the reference; a non-user segment counted down by a rollback; a newer baseline
// without a turn context blocking an older one; a compaction clearing an older baseline, or not clearing one a
// turn context re-set after it; an unmatched abort or a late completion mistaken for the running turn; the window
// taken from the header where a compaction names one; a contextual fragment read as a user turn; a call left
// unanswered or an orphan output kept.
import { expect, setDefaultTimeout, test } from "bun:test";
import { updateInUnsafe } from "@thi.ng/paths";
import type { WorldStateLine } from "../../../../src/harnesses/codex/harness/records.ts";
import type { OriginatedItem } from "../../../../src/harnesses/codex/request/wire.ts";
import {
  dropLastUserTurns,
  isContextualUserFragment,
  isUserTurnBoundary,
  matchesMarked,
  type ReplayedItem,
  type ReplayItem,
  type ResumeMetadata,
  reconstructRollout,
  withCallOutputs,
  withoutOrphanOutputs,
} from "../../../../src/harnesses/codex/resumed/replay.ts";
import type { JsonObject } from "../../../../src/shared/json.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";

setDefaultTimeout(STORE_CAP);

const WINDOW_A = "00000000-0000-7000-8000-0000000000a1";
const WINDOW_B = "00000000-0000-7000-8000-0000000000a2";

function event(type: string, payload: JsonObject = {}): ReplayItem {
  return { kind: "event", type, payload: { type, ...payload } };
}

function turnStarted(turnId: string): ReplayItem {
  return event("task_started", { turn_id: turnId });
}

function turnCompleted(turnId: string): ReplayItem {
  return event("task_complete", { turn_id: turnId });
}

function userMessageEvent(): ReplayItem {
  return event("user_message", { message: "seed" });
}

function rollback(turns: number): ReplayItem {
  return event("thread_rolled_back", { num_turns: turns });
}

function turnAborted(turnId: string | null): ReplayItem {
  return event("turn_aborted", { turn_id: turnId, reason: "interrupted" });
}

function turnContext(turnId: string | undefined, model: string): ReplayItem {
  return { kind: "turn_context", turnId, model };
}

function world(full: boolean, state: JsonObject, ordinal = 0): ReplayItem {
  const line: WorldStateLine = {
    timestamp: "2026-03-04T15:00:00.000Z",
    ordinal,
    type: "world_state",
    payload: { full, state },
  };

  return { kind: "world_state", line };
}

function originated(item: JsonObject, step = 1): OriginatedItem {
  return { item, origin: { from: "step", step }, parts: [], baseFragment: false };
}

function replayed(item: JsonObject, metadata?: JsonObject, passthrough?: JsonObject): ReplayedItem {
  return { item: originated(item), metadata, passthrough, sent: true };
}

function configurationUpdate(sent: boolean): ReplayItem {
  return {
    kind: "response_item",
    entry: {
      item: originated({ type: "configuration_update", reasoning_effort: "high" }),
      metadata: sent ? { harness_authored_configuration: true } : undefined,
      passthrough: undefined,
      sent,
    },
  };
}

function user(text: string, metadata?: JsonObject, passthrough?: JsonObject): ReplayItem {
  return {
    kind: "response_item",
    entry: replayed(
      { type: "message", role: "user", content: [{ type: "input_text", text }] },
      metadata,
      passthrough,
    ),
  };
}

function assistant(text: string, metadata?: JsonObject): ReplayItem {
  return {
    kind: "response_item",
    entry: replayed(
      { type: "message", role: "assistant", content: [{ type: "output_text", text }] },
      metadata,
    ),
  };
}

function compacted(
  replacement: readonly ReplayItem[],
  options: {
    readonly windowNumber?: number;
    readonly windowId?: unknown;
    readonly resume?: ResumeMetadata;
  } = {},
): ReplayItem {
  return {
    kind: "compacted",
    replacement: replacement.flatMap((item) => (item.kind === "response_item" ? [item.entry] : [])),
    windowNumber: options.windowNumber ?? 1,
    windowId: options.windowId,
    resume: options.resume,
  };
}

function header(windowId: unknown): ReplayItem {
  return { kind: "session_meta", windowId };
}

function texts(history: readonly OriginatedItem[]): string[] {
  return history.map((entry) => {
    const content = entry.item.content as { text?: string }[] | undefined;

    return content?.[0]?.text ?? String(entry.item.type);
  });
}

// A completed user turn as Codex's `completed_user_turn_rollout` lays one: the start, the user event, the turn
// context, the items, the completion.
function completedUserTurn(
  turnId: string,
  model: string,
  items: readonly ReplayItem[] = [],
): ReplayItem[] {
  return [
    turnStarted(turnId),
    userMessageEvent(),
    turnContext(turnId, model),
    ...items,
    turnCompleted(turnId),
  ];
}

// `reconstruct_history_rollback_keeps_history_and_metadata_in_sync_for_completed_turns`: the rolled-back turn's
// items, its settings, its reference and its world patch all go; the first turn's stand.
test("a rollback drops the newest completed user turn whole: its items, its settings, its reference and its world patch", () => {
  const items = [
    turnStarted("t1"),
    userMessageEvent(),
    turnContext("t1", "first-model"),
    world(true, { test: { environment: "first" } }),
    user("turn 1 user"),
    assistant("turn 1 assistant"),
    turnCompleted("t1"),
    turnStarted("t2"),
    userMessageEvent(),
    turnContext("t2", "rolled-back-model"),
    world(false, { test: { environment: "rolled-back" } }),
    user("turn 2 user"),
    assistant("turn 2 assistant"),
    turnCompleted("t2"),
    rollback(1),
  ];
  const replay = reconstructRollout(items, true);

  expect(texts(replay.history)).toEqual(["turn 1 user", "turn 1 assistant"]);
  expect(replay.previousTurnSettings?.model).toBe("first-model");
  expect(replay.reference).toBe(true);
  expect(replay.world).toEqual({ test: { environment: "first" } });
});

// `reconstruct_history_rollback_keeps_history_and_metadata_in_sync_for_incomplete_turn`.
test("a rollback drops an incomplete user turn, the completed one before it standing", () => {
  const items = [
    ...completedUserTurn("t1", "first-model", [user("turn 1 user"), assistant("turn 1 assistant")]),
    turnStarted("incomplete"),
    userMessageEvent(),
    user("turn 2 user"),
    rollback(1),
  ];
  const replay = reconstructRollout(items, true);

  expect(texts(replay.history)).toEqual(["turn 1 user", "turn 1 assistant"]);
  expect(replay.previousTurnSettings?.model).toBe("first-model");
  expect(replay.reference).toBe(true);
});

// `reconstruct_history_rollback_skips_non_user_turns_for_history_and_metadata`: a standalone turn after the
// rolled-back one goes too while the rollback is pending, without counting as a turn dropped.
test("a rollback counts down user turns alone, a standalone turn after the dropped one going with it", () => {
  const items = [
    ...completedUserTurn("t1", "first-model", [user("turn 1 user"), assistant("turn 1 assistant")]),
    turnStarted("t2"),
    userMessageEvent(),
    user("turn 2 user"),
    assistant("turn 2 assistant"),
    turnCompleted("t2"),
    turnStarted("standalone"),
    assistant("standalone assistant"),
    world(true, {}),
    turnContext("standalone", "standalone-model"),
    turnCompleted("standalone"),
    rollback(1),
  ];
  const replay = reconstructRollout(items, true);

  expect(texts(replay.history)).toEqual(["turn 1 user", "turn 1 assistant"]);
  expect(replay.previousTurnSettings?.model).toBe("first-model");
  expect(replay.reference).toBe(true);
});

// `reconstruct_history_rollback_counts_inter_agent_assistant_turns`: an assistant message that is an inter-agent
// instruction is a turn boundary (`is_user_turn_boundary`), so a rollback of one drops it.
test("a rollback counts an inter-agent assistant instruction as a user turn", () => {
  const instruction = JSON.stringify({
    author: "/root",
    recipient: "/root/worker",
    other_recipients: [],
    content: "continue",
    trigger_turn: true,
  });
  const items = [
    ...completedUserTurn("t1", "first-model", [user("turn 1 user"), assistant("turn 1 assistant")]),
    turnStarted("assistant-turn"),
    turnContext("assistant-turn", "first-model"),
    assistant(instruction),
    assistant("worker reply"),
    turnCompleted("assistant-turn"),
    rollback(1),
  ];
  const replay = reconstructRollout(items, true);

  expect(texts(replay.history)).toEqual(["turn 1 user", "turn 1 assistant"]);
  expect(replay.reference).toBe(true);
});

// `reconstruct_history_rollback_clears_history_and_metadata_when_exceeding_user_turns`.
test("a rollback past the user turns empties the history and restores no settings and no reference", () => {
  const items = [
    ...completedUserTurn("only", "only-model", [user("only user"), assistant("only assistant")]),
    rollback(99),
  ];
  const replay = reconstructRollout(items, true);

  expect(replay.history).toEqual([]);
  expect(replay.previousTurnSettings).toBeUndefined();
  expect(replay.reference).toBe(false);
});

// `record_initial_history_resumed_rollback_skips_only_user_turns`: a standalone task turn (no user event) does not
// consume the rollback, so the user turn before it goes.
test("a standalone task turn after a user turn does not consume a rollback", () => {
  const items = [
    ...completedUserTurn("t1", "first-model"),
    turnStarted("task"),
    turnCompleted("task"),
    rollback(1),
  ];
  const replay = reconstructRollout(items, true);

  expect(replay.previousTurnSettings).toBeUndefined();
  expect(replay.reference).toBe(false);
});

// `record_initial_history_resumed_rollback_drops_incomplete_user_turn_compaction_metadata`, a legacy-mode
// rollout whose compaction carries no resume metadata and so bounds no replay (`select_input_compaction`).
test("under a legacy header a compaction without resume metadata bounds no replay, and a rolled-back compacted turn leaves the earlier settings standing", () => {
  const items = [
    ...completedUserTurn("t1", "first-model"),
    turnStarted("compacted"),
    userMessageEvent(),
    compacted([]),
    rollback(1),
  ];
  const replay = reconstructRollout(items, false);

  expect(replay.previousTurnSettings?.model).toBe("first-model");
  expect(replay.reference).toBe(true);
});

// `record_initial_history_requires_surviving_full_snapshot_without_user_turn`: a bare turn context, a patch
// without a full snapshot, and a full snapshot before a compaction restore no reference.
test.each([
  ["a bare turn context", []],
  ["a patch without a full snapshot", [world(false, {})]],
  ["a full snapshot before a compaction", [world(true, {}), compacted([])]],
])("%s before a turn context restores no reference", (_name, before) => {
  const replay = reconstructRollout([...before, turnContext("t1", "model")], false);

  expect(replay.reference).toBe(false);
});

// `record_initial_history_resumed_does_not_seed_reference_context_item_after_compaction`.
test("a turn context before a compaction seeds no reference and no settings", () => {
  const replay = reconstructRollout([turnContext("t1", "model"), compacted([])], true);

  expect(replay.previousTurnSettings).toBeUndefined();
  expect(replay.reference).toBe(false);
});

// `reconstruct_history_restores_initial_window_from_session_meta` and
// `reconstruct_history_prefers_compacted_window_over_session_meta`; a window id that is no UUIDv7 is discarded
// (`ContextWindowId::validated`).
test("the window is the newest compaction's, else the header's, else the count of compactions with no id", () => {
  expect(reconstructRollout([header(WINDOW_A)], true)).toMatchObject({
    windowNumber: 0,
    windowId: WINDOW_A,
  });
  expect(
    reconstructRollout(
      [header(WINDOW_A), compacted([], { windowNumber: 3, windowId: WINDOW_B })],
      true,
    ),
  ).toMatchObject({ windowNumber: 3, windowId: WINDOW_B });
  expect(reconstructRollout([header("00000000-0000-4000-8000-0000000000a1")], true)).toMatchObject({
    windowNumber: 0,
    windowId: undefined,
  });
  expect(
    reconstructRollout(
      [header(WINDOW_A), compacted([], { windowNumber: 2, windowId: "not-a-uuid" })],
      true,
    ),
  ).toMatchObject({ windowNumber: 2, windowId: undefined });
});

// `record_initial_history_resumed_turn_context_after_compaction_reestablishes_reference_context_item` under a
// legacy header, where the compaction bounds no replay; under a paginated one the compaction is the checkpoint and
// the companion turn context after it restores the baseline alone (`paginated_compaction_does_not_restore_missing_companions_from_older_history`).
test("a turn context after a compaction re-establishes the reference in a full replay, and restores no settings of its own under a checkpoint", () => {
  const items = [
    turnStarted("t1"),
    userMessageEvent(),
    compacted([], { resume: undefined }),
    turnContext("t1", "previous-model"),
    turnCompleted("t1"),
  ];

  expect(reconstructRollout(items, false)).toMatchObject({
    previousTurnSettings: { model: "previous-model", compHash: undefined },
    reference: true,
  });
  expect(reconstructRollout(items, true)).toMatchObject({
    previousTurnSettings: undefined,
    reference: false,
  });
});

// `record_initial_history_resumed_aborted_turn_without_id_clears_active_turn_for_compaction_accounting`: the
// aborted turn's segment holds a user event and a compaction, so it clears the reference and settles no settings.
test("an aborted turn without an id and a compaction after it clear the reference, the earlier settings standing", () => {
  const items = [
    ...completedUserTurn("t1", "previous-model"),
    turnStarted("aborted"),
    userMessageEvent(),
    turnAborted(null),
    compacted([]),
  ];
  const replay = reconstructRollout(items, false);

  expect(replay.previousTurnSettings?.model).toBe("previous-model");
  expect(replay.reference).toBe(false);
});

// `record_initial_history_resumed_unmatched_abort_preserves_active_turn_for_later_turn_context`: the abort
// after the turn context and no completion, so an abort taken as the running turn's would open the segment under
// the other id and the context would not match it.
test("an abort naming another turn than the running one is skipped, the running turn's context standing", () => {
  const items = [
    ...completedUserTurn("t1", "previous-model"),
    turnStarted("current"),
    userMessageEvent(),
    turnContext("current", "current-model"),
    turnAborted("other"),
  ];
  const replay = reconstructRollout(items, true);

  expect(replay.previousTurnSettings?.model).toBe("current-model");
  expect(replay.reference).toBe(true);
});

// `record_initial_history_resumed_trailing_incomplete_turn_compaction_clears_reference_context_item` and
// `record_initial_history_resumed_replaced_incomplete_compacted_turn_clears_reference_context_item`.
test.each([
  ["left open", []],
  ["replaced by a newer start", [turnStarted("replacing")]],
])(
  "an incomplete user turn ending in a compaction, %s, clears the reference and keeps the earlier settings",
  (_name, after) => {
    const items = [
      ...completedUserTurn("t1", "previous-model"),
      turnStarted("incomplete"),
      userMessageEvent(),
      compacted([]),
      ...after,
    ];
    const replay = reconstructRollout(items, false);

    expect(replay.previousTurnSettings?.model).toBe("previous-model");
    expect(replay.reference).toBe(false);
  },
);

// `record_initial_history_resumed_trailing_incomplete_turn_preserves_turn_context_item`.
test("a trailing incomplete user turn with a turn context restores it", () => {
  const replay = reconstructRollout(
    [turnStarted("t1"), userMessageEvent(), turnContext("t1", "current-model")],
    true,
  );

  expect(replay.previousTurnSettings?.model).toBe("current-model");
  expect(replay.reference).toBe(true);
});

// The newest baseline segment without a turn context leaves the reference unset, not cleared (L176-184), so the
// older segment's turn context stands; the older segment's settings stand too (L170-172).
test("a newer baseline without a turn context lets an older segment's turn context stand", () => {
  const items = [
    ...completedUserTurn("t1", "first-model", [user("hi")]),
    turnStarted("t2"),
    world(true, { seen: 2 }),
  ];
  const replay = reconstructRollout(items, true);

  expect(replay.reference).toBe(true);
  expect(replay.previousTurnSettings?.model).toBe("first-model");
  expect(replay.world).toEqual({ seen: 2 });
});

// A completion of an older turn written after a newer start (a stop hook, L383-387) is late: it does not open a
// segment for the newer turn, and it completes its own trailing segment under a resumed compaction, so that
// segment's settings stand over the compaction's (L522-533).
test("a late completion completes its own turn, not the newer one; an incomplete companion turn yields the compaction's settings", () => {
  const resume: ResumeMetadata = {
    lastStartedTurnId: "companion",
    attributionTurnId: undefined,
    previousTurnSettings: { model: "compaction-model", compHash: undefined },
  };
  const incomplete = [
    compacted([], { resume }),
    userMessageEvent(),
    turnContext("companion", "companion-model"),
  ];

  expect(reconstructRollout(incomplete, true).previousTurnSettings?.model).toBe("compaction-model");
  expect(
    reconstructRollout([...incomplete, turnStarted("newer"), turnCompleted("companion")], true)
      .previousTurnSettings?.model,
  ).toBe("companion-model");
});

// `select_input_compaction` (L80-88): under a paginated header the newest compaction bounds the replay whether or
// not it carries resume metadata; under a legacy one only with it, else every line replays and the scan reaches
// the turn context before the compaction (its reference cleared by the compaction, its settings kept).
test("a compaction without resume metadata bounds the replay under a paginated header alone", () => {
  const items = [
    header(WINDOW_A),
    ...completedUserTurn("t1", "before-model", [
      world(true, { stale: true }),
      user("u1"),
      assistant("a1"),
    ]),
    compacted([user("u1"), assistant("a1")], { windowNumber: 1, windowId: WINDOW_B }),
  ];

  expect(reconstructRollout(items, true)).toMatchObject({
    previousTurnSettings: undefined,
    reference: false,
    world: undefined,
    windowNumber: 1,
  });
  expect(reconstructRollout(items, false)).toMatchObject({
    previousTurnSettings: { model: "before-model", compHash: undefined },
    reference: false,
    world: undefined,
    windowNumber: 1,
  });
  expect(texts(reconstructRollout(items, false).history)).toEqual(["u1", "a1"]);
});

// The world replays only the surviving segments' lines chronologically (L670-701): a compaction resets it, a patch
// before any full line is dropped, a rolled-back segment's lines never apply.
test("the world folds the surviving segments' lines after the last compaction", () => {
  const items = [
    turnStarted("t1"),
    userMessageEvent(),
    world(false, { dropped: true }),
    world(true, { a: 1 }),
    world(false, { b: 2 }),
    turnCompleted("t1"),
  ];

  expect(reconstructRollout(items, true).world).toEqual({ a: 1, b: 2 });
  expect(reconstructRollout([...items, compacted([], { resume: undefined })], false).world).toBe(
    undefined,
  );
  // A patch before the newest full snapshot leaves no trace, so a key the merge-patch library cannot represent
  // there refuses nothing.
  expect(
    reconstructRollout(
      [
        world(true, {}),
        world(false, { constructor: "stale" }),
        world(true, { a: 1 }),
        world(false, { b: 2 }),
      ],
      true,
    ).world,
  ).toEqual({ a: 1, b: 2 });
});

// A hook prompt whose text a child element splits is two `$text` fields to quick-xml's struct binding, so serde
// refuses it and the message is a plain user turn: a rollback of one turn drops that turn alone, where the
// one-element form is a contextual fragment and the turn before it is the newest user turn.
test("a second turn opened by a hook-shaped text a child element splits is a user turn: a one-turn rollback keeps the earlier turn", () => {
  const second = (text: string) => [
    ...completedUserTurn("t1", "first-model", [user("turn 1 user"), assistant("turn 1 assistant")]),
    turnStarted("t2"),
    turnContext("t2", "second-model"),
    user(text),
    assistant("turn 2 assistant"),
    turnCompleted("t2"),
    rollback(1),
  ];

  expect(
    texts(
      reconstructRollout(second('<hook_prompt hook_run_id="run-1">a<child/>c</hook_prompt>'), true)
        .history,
    ),
  ).toEqual(["turn 1 user", "turn 1 assistant"]);
  expect(
    texts(
      reconstructRollout(second('<hook_prompt hook_run_id="run-1">ac</hook_prompt>'), true).history,
    ),
  ).toEqual([]);
});

// Codex refuses a stored effort update the harness did not author before recording it (`record_item_with_metadata`,
// history.rs L903), so it never stands between a turn's environment message and its user message: a rollback's
// trim reaches the environment message as if the update were not there, where a recorded (harness-authored) update
// is neither a developer nor a contextual user item and stops the trim above it.
test("an unsent effort update never joins the history: a rollback trims the environment message before it, where a sent one shields that message", () => {
  const second = (update: ReplayItem[]) => [
    ...completedUserTurn("t1", "first-model", [user("turn 1 user"), assistant("turn 1 assistant")]),
    turnStarted("t2"),
    userMessageEvent(),
    user("<environment_context>\n  <cwd>/x</cwd>\n</environment_context>"),
    ...update,
    user("turn 2 user"),
    assistant("turn 2 assistant"),
    turnCompleted("t2"),
    rollback(1),
  ];

  expect(texts(reconstructRollout(second([configurationUpdate(false)]), true).history)).toEqual([
    "turn 1 user",
    "turn 1 assistant",
  ]);
  expect(texts(reconstructRollout(second([]), true).history)).toEqual([
    "turn 1 user",
    "turn 1 assistant",
  ]);
  expect(texts(reconstructRollout(second([configurationUpdate(true)]), true).history)).toEqual([
    "turn 1 user",
    "turn 1 assistant",
    "<environment_context>\n  <cwd>/x</cwd>\n</environment_context>",
    "configuration_update",
  ]);
});

// `get_non_last_reasoning_items_tokens` (history.rs L1358-1382) counts the encrypted reasoning before the last
// instruction boundary, found as `is_instruction_turn_boundary` finds it: a session-end realtime input is no
// boundary, so the reasoning after the last real user turn adds nothing; a plaintext reasoning item counts for nothing.
test("the retained reasoning is the encrypted content before the last instruction boundary, a session-end realtime input no boundary", () => {
  const reasoning = (encrypted: string | undefined): ReplayItem => ({
    kind: "response_item",
    entry: replayed({
      type: "reasoning",
      summary: [],
      ...(encrypted === undefined ? {} : { encrypted_content: encrypted }),
    }),
  });
  const items = (closing: ReplayItem[]) => [
    turnStarted("t1"),
    userMessageEvent(),
    user("u1"),
    reasoning("first"),
    reasoning(undefined),
    assistant("a1"),
    turnCompleted("t1"),
    turnStarted("t2"),
    userMessageEvent(),
    user("u2"),
    reasoning("second"),
    assistant("a2"),
    turnCompleted("t2"),
    ...closing,
  ];
  const sessionEnd = user("saved", { realtime_session_end_input: true });

  expect(reconstructRollout(items([]), true).retainedReasoning).toEqual(["first"]);
  expect(reconstructRollout(items([sessionEnd]), true).retainedReasoning).toEqual(["first"]);
  expect(reconstructRollout(items([user("u3")]), true).retainedReasoning).toEqual([
    "first",
    "second",
  ]);
});

// `replace_annotated` installs a checkpoint's replacement history whole; the recording refusal of an unsent effort
// update (history.rs L903) applies to the lines after it alone.
test("a checkpoint's replacement history is installed whole, its unsent effort update included; one after the checkpoint never joins", () => {
  const unsent = configurationUpdate(false);
  const items = [
    header(WINDOW_A),
    compacted([user("u1"), assistant("a1"), unsent], { windowNumber: 1, windowId: WINDOW_B }),
    unsent,
    user("u2"),
  ];

  expect(texts(reconstructRollout(items, true).history)).toEqual([
    "u1",
    "a1",
    "configuration_update",
    "u2",
  ]);
});

// `is_user_turn_boundary` and `CONTEXTUAL_USER_FRAGMENT_MATCHERS`: each contextual text is no boundary, a plain
// text or an empty message is one, a summary-prefixed message is none, an inter-agent instruction is one.
test.each([
  ["# AGENTS.md instructions for /x\n\n<INSTRUCTIONS>\nbe brief\n</INSTRUCTIONS>", false],
  ["<environment_context>\n  <cwd>/x</cwd>\n</environment_context>", false],
  ["<external_notes>\nremember\n</external_notes>", false],
  // A bare `&` in the body: Codex matches by slices, not by an XML parse.
  ["<external_notes>a & b</external_notes>", false],
  ["<agent_message_board_notification>\nx\n</agent_message_board_notification>", false],
  ["<skill>\nname: x\n</skill>", false],
  ["<user_shell_command>\nls\n</user_shell_command>", false],
  ["<turn_aborted>\nInterrupted\n</turn_aborted>", false],
  ["<subagent_notification>\nx\n</subagent_notification>", false],
  ['<codex_internal_context source="user_goal">\nship it\n</codex_internal_context>', false],
  ["<goal_context>\nship it\n</goal_context>", false],
  ["<recommended_plugins>\nx\n</recommended_plugins>", false],
  ["Warning: The maximum number of unified exec processes you can keep open is 10", false],
  ['<hook_prompt hook_run_id="run-1">be careful</hook_prompt>', false],
  ['<hook_prompt hook_run_id="run-1">42</hook_prompt>', false],
  ['<?xml version="1.0"?><hook_prompt hook_run_id="run-1">yes</hook_prompt>', false],
  ['<hook_prompt hook_run_id="run-1">yes</hook_prompt>\nfollow up', false],
  ['<hook_prompt hook_run_id="run-1">a &amp; b</hook_prompt>', false],
  ['<hook_prompt hook_run_id="run-1">a &notDefined; b</hook_prompt>', true],
  ['<hook_prompt hook_run_id="run-1">ok<!-- &bogus; --></hook_prompt>', false],
  ['<hook_prompt hook_run_id="a/>b">ok</hook_prompt>', false],
  ['<hook_prompt hook_run_id="run-1">ok</hook_prompt><other/>', false],
  ['<hook_prompt hook_run_id="run-1">ok</hook_prompt></stray>', false],
  ['<hook_prompt hook_run_id="run-1"/>', true],
  ['<hook_prompt hook_run_id="run-1">a<child/>c</hook_prompt>', true],
  ['<hook_prompt hook_run_id="run-1">be careful</wrong>', true],
  ['<hook_prompt hook_run_id="run-1">a<child></wrong>c</hook_prompt>', true],
  ['<hook_prompt hook_run_id="run-1"> \n\t </hook_prompt>', true],
  ['<hook_prompt hook_run_id="run-1">a<child>inner</child> \n</hook_prompt>', false],
  ['<hook_prompt hook_run_id="run-1"><child/>c</hook_prompt>', false],
  ['<hook_prompt hook_run_id="run-1">a<!-- note -->b</hook_prompt>', false],
  ['<hook_prompt hook_run_id="run-1">a<![CDATA[<b>]]>c</hook_prompt>', false],
  ["  <ENVIRONMENT_CONTEXT>upper case markers</environment_context>  ", false],
  ["<environment_context>\n  <cwd>/x</cwd>", true],
  ['<hook_prompt hook_run_id="  ">blank run id</hook_prompt>', true],
  ['<codex_internal_context source="User Goal">\nship it\n</codex_internal_context>', true],
  ["Say hello.", true],
])("the user text %p is a turn boundary: %p", (text, boundary) => {
  const item = { type: "message", role: "user", content: [{ type: "input_text", text }] };

  expect(isUserTurnBoundary(item)).toBe(boundary);
  expect(isContextualUserFragment({ type: "input_text", text })).toBe(!boundary);
});

test("an empty user message is a boundary, a summary-prefixed one is not, and an assistant message is one only as an inter-agent instruction", () => {
  const summary = [
    "Another language model started to solve this problem and produced a summary of its thinking process.",
    "You also have access to the state of the tools that were used by that language model.",
    "Use this to build on the work that has already been done and avoid duplicating work.",
    "Here is the summary produced by the other language model, use the information in this summary to assist with your own analysis:\nthe summary",
  ].join(" ");
  const message = (role: string, text: string | undefined) => ({
    type: "message",
    role,
    content: text === undefined ? [] : [{ type: "input_text", text }],
  });

  expect(isUserTurnBoundary(message("user", undefined))).toBe(true);
  expect(isUserTurnBoundary(message("user", summary))).toBe(false);
  expect(isUserTurnBoundary(message("assistant", "plain"))).toBe(false);
  expect(
    isUserTurnBoundary(
      message(
        "assistant",
        JSON.stringify({
          author: "/root",
          recipient: "/morpheus",
          content: "go",
          trigger_turn: false,
        }),
      ),
    ),
  ).toBe(true);
  expect(
    isUserTurnBoundary(
      message(
        "assistant",
        JSON.stringify({
          author: "/Root",
          recipient: "/root/w",
          content: "go",
          trigger_turn: true,
        }),
      ),
    ),
  ).toBe(false);
  expect(isUserTurnBoundary({ type: "agent_message", content: [] })).toBe(true);
  // The passthrough's `DefaultOnError` fields (models.rs L1096-1111) read as none on a wrong value, the message
  // still an instruction; a wrong `turn_id` or `create_time` fails the whole struct.
  const withPassthrough = (passthrough: Record<string, unknown>) =>
    isUserTurnBoundary(
      message(
        "assistant",
        JSON.stringify({
          author: "/root",
          recipient: "/root/w",
          content: "go",
          trigger_turn: true,
          internal_chat_message_metadata_passthrough: passthrough,
        }),
      ),
    );
  expect(withPassthrough({ content_token_count: "unknown", content_item_kinds: [null] })).toBe(
    true,
  );
  expect(withPassthrough({ turn_id: 7 })).toBe(false);
  expect(withPassthrough({ create_time: "soon" })).toBe(false);
  // An empty marker matches nothing (`matches_marked_text`'s first guard), a text ending in the close included.
  expect(matchesMarked("</x>", ["", "</x>"])).toBe(false);
});

// `drop_last_n_user_turns` (history.rs L1209-1313): the cut's acceptance order bounds the surviving assistant
// messages and calls; the trim above a later turn takes the contextual items and stops at a plain one; a cut at
// the first turn strips the rebuilt developer texts of that turn.
test("a rollback bounds survivors by the cut's acceptance order, trims the context above a later turn, and strips the first turn's rebuilt developer texts", () => {
  const order = (n: number) => ({ user_input_order: n });
  const history: ReplayedItem[] = [
    replayed(
      { type: "message", role: "user", content: [{ type: "input_text", text: "u1" }] },
      order(0),
    ),
    replayed(
      { type: "message", role: "assistant", content: [{ type: "output_text", text: "a1" }] },
      order(1),
    ),
    replayed(
      { type: "message", role: "assistant", content: [{ type: "output_text", text: "late" }] },
      order(5),
    ),
    replayed({
      type: "message",
      role: "developer",
      content: [{ type: "input_text", text: "<permissions instructions>\nx" }],
    }),
    replayed({
      type: "message",
      role: "user",
      content: [{ type: "input_text", text: "<environment_context>\nx\n</environment_context>" }],
    }),
    replayed(
      { type: "message", role: "user", content: [{ type: "input_text", text: "u2" }] },
      order(2),
    ),
    replayed(
      { type: "message", role: "assistant", content: [{ type: "output_text", text: "a2" }] },
      order(3),
    ),
  ];

  expect(texts(dropLastUserTurns(history, 1).map((entry) => entry.item))).toEqual(["u1", "a1"]);
  expect(texts(dropLastUserTurns(history, 0).map((entry) => entry.item))).toHaveLength(7);

  const firstTurn: ReplayedItem[] = [
    replayed(
      {
        type: "message",
        role: "developer",
        content: [
          { type: "input_text", text: "<model_switch>\nnow x\n</model_switch>" },
          { type: "input_text", text: "<permissions instructions>\nx" },
        ],
        internal_chat_message_metadata_passthrough: {
          turn_id: "t1",
          content_item_kinds: ["model.switch", "permissions.instructions"],
          content_item_metadata: [{ attribution: "switch" }, { attribution: "permissions" }],
        },
      },
      undefined,
      {
        turn_id: "t1",
        content_item_kinds: ["model.switch", "permissions.instructions"],
        content_item_metadata: [{ attribution: "switch" }, { attribution: "permissions" }],
      },
    ),
    replayed(
      {
        type: "message",
        role: "developer",
        content: [{ type: "input_text", text: "<persistent_mode>\nplan\n</persistent_mode>" }],
      },
      undefined,
      { turn_id: "t1" },
    ),
    replayed(
      { type: "message", role: "user", content: [{ type: "input_text", text: "u1" }] },
      undefined,
      { turn_id: "t1" },
    ),
    replayed({
      type: "message",
      role: "assistant",
      content: [{ type: "output_text", text: "a1" }],
    }),
  ];
  const kept = dropLastUserTurns(firstTurn, 1);

  expect(kept.map((entry) => entry.item.item.content)).toEqual([
    [{ type: "input_text", text: "<permissions instructions>\nx" }],
  ]);
  // The kinds and the provenance are cut with the content (`to_annotated_content` zips the three,
  // `set_annotated_content` writes them back; history.rs L1263-1275), on the item and beside it alike.
  const cut = {
    turn_id: "t1",
    content_item_kinds: ["permissions.instructions"],
    content_item_metadata: [{ attribution: "permissions" }],
  };
  expect(kept[0]?.item.item.internal_chat_message_metadata_passthrough).toEqual(cut);
  expect(kept[0]?.passthrough).toEqual(cut);
  // A kinds list holding anything but strings, or a provenance list holding anything but objects, reads as none
  // (`DefaultOnError`), a field serde leaves out after the cut.
  const unreadable: ReplayedItem[] = updateInUnsafe(
    firstTurn,
    [0, "passthrough"],
    (passthrough: JsonObject | undefined): JsonObject => ({
      ...passthrough,
      content_item_kinds: ["model.switch", null],
      content_item_metadata: [{ attribution: "switch" }, "permissions"],
    }),
  );
  expect(dropLastUserTurns(unreadable, 1)[0]?.passthrough).toEqual({ turn_id: "t1" });

  // A kinds list holding anything but strings reads as none (`DefaultOnError`), so a plain developer text under a
  // saved-prefix kind beside a null is no context update and stays above the cut.
  const stamped: ReplayedItem[] = [
    replayed({ type: "message", role: "user", content: [{ type: "input_text", text: "u1" }] }),
    replayed(
      {
        type: "message",
        role: "developer",
        content: [
          { type: "input_text", text: "plain" },
          { type: "input_text", text: "more" },
        ],
      },
      undefined,
      { content_item_kinds: ["permissions.approved_command_prefix_saved", null] },
    ),
    replayed({ type: "message", role: "user", content: [{ type: "input_text", text: "u2" }] }),
  ];
  expect(texts(dropLastUserTurns(stamped, 1).map((entry) => entry.item))).toEqual(["u1", "plain"]);
});

// `ensure_call_outputs_present` (normalize.rs): an unanswered call of each kind gets its output right after it,
// a local shell call answered as a function call, and the id follows the call's own; `remove_orphan_outputs`
// drops an output whose call is gone, a server tool search's excepted.
test("an unanswered call gets an aborted output of its kind after it, and an orphan output goes", () => {
  const history = [
    originated({ type: "function_call", id: "fc_1", call_id: "c1", name: "exec", arguments: "{}" }),
    originated({ type: "custom_tool_call", call_id: "c2", name: "patch", input: "x" }),
    originated({ type: "local_shell_call", call_id: "c3", status: "completed", action: {} }),
    originated({ type: "function_call_output", call_id: "c3", output: "done" }),
    originated({
      type: "tool_search_call",
      id: "ts_1",
      call_id: "c4",
      execution: "client",
      arguments: {},
    }),
    originated({ type: "function_call_output", call_id: "gone", output: "orphan" }),
    originated({
      type: "tool_search_output",
      call_id: "server",
      status: "completed",
      execution: "server",
      tools: [],
    }),
  ];
  const paired = withoutOrphanOutputs(withCallOutputs(history));

  expect(paired.map((entry) => [entry.item.type, entry.item.call_id])).toEqual([
    ["function_call", "c1"],
    ["function_call_output", "c1"],
    ["custom_tool_call", "c2"],
    ["custom_tool_call_output", "c2"],
    ["local_shell_call", "c3"],
    ["function_call_output", "c3"],
    ["tool_search_call", "c4"],
    ["tool_search_output", "c4"],
    ["tool_search_output", "server"],
  ]);
  expect(paired[1]?.item).toEqual({
    type: "function_call_output",
    id: "fco_d08ee114-ed5d-5706-8dbd-16ccacd40aa4",
    call_id: "c1",
    output: "aborted",
  });
  expect(paired[3]?.item).toEqual({
    type: "custom_tool_call_output",
    call_id: "c2",
    output: "aborted",
  });
  expect(paired[7]?.item).toMatchObject({ status: "completed", execution: "client", tools: [] });
  expect(paired[1]?.origin).toEqual(paired[0]?.origin);
});

function text(value: string): JsonObject {
  return { type: "input_text", text: value };
}

function call(type: string, callId: string): ReplayItem {
  return {
    kind: "response_item",
    entry: replayed(
      type === "function_call"
        ? { type, call_id: callId, name: "exec_command", arguments: "{}" }
        : { type, call_id: callId, name: "exec", input: "x" },
    ),
  };
}

function answer(
  type: string,
  callId: string,
  output: JsonObject[] | string,
  metadata?: JsonObject,
): ReplayItem {
  return { kind: "response_item", entry: replayed({ type, call_id: callId, output }, metadata) };
}

// The outputs of a replayed history's tool answers, in order.
function outputs(history: readonly OriginatedItem[]): unknown[] {
  return history.flatMap((entry) =>
    typeof entry.item.call_id === "string" && "output" in entry.item ? [entry.item.output] : [],
  );
}

// Measured on codex 0.180.0 under unshare, on a hand-authored rollout of ten outputs: as an item joins the history
// on replay (`record_item_with_metadata` through `truncate_function_output_payload`), a tool output's list body
// loses every empty `input_text` element at any place, a lone one leaving `[]`; a string body, a list whose line
// carries `tool_audio_budget_applied` (history.rs L911-921), and a checkpoint's replacement history stand.
test("a replayed tool output's list body loses its empty text elements at any place, a lone one leaving an empty list; a string body, a budgeted output and a checkpoint's replacement stand", () => {
  const pairs = [
    call("custom_tool_call", "c1"),
    answer("custom_tool_call_output", "c1", [text("a"), text(""), text("b")]),
    call("function_call", "c2"),
    answer("function_call_output", "c2", [text(""), text("b")]),
    call("custom_tool_call", "c3"),
    answer("custom_tool_call_output", "c3", [text("a"), text("")]),
    call("custom_tool_call", "c4"),
    answer("custom_tool_call_output", "c4", [text("")]),
    call("function_call", "c5"),
    answer("function_call_output", "c5", ""),
    call("function_call", "c6"),
    answer("function_call_output", "c6", [text("a"), text(""), text("b")], {
      tool_audio_budget_applied: true,
    }),
    call("custom_tool_call", "c7"),
    answer("custom_tool_call_output", "c7", [text("a"), text("b")]),
    call("function_call", "c8"),
    answer("function_call_output", "c8", [text("")], { tool_audio_budget_applied: true }),
  ];

  expect(outputs(reconstructRollout([user("u1"), ...pairs], false).history)).toEqual([
    [text("a"), text("b")],
    [text("b")],
    [text("a")],
    [],
    "",
    [text("a"), text(""), text("b")],
    [text("a"), text("b")],
    [text("")],
  ]);
  // The checkpoint's replacement history is installed as the compaction wrote it, the empty element included.
  expect(
    outputs(
      reconstructRollout([header(WINDOW_A), compacted([user("u1"), ...pairs.slice(0, 2)])], true)
        .history,
    ),
  ).toEqual([[text("a"), text(""), text("b")]]);
});

// A line's `fallback_token_limit_override` is the token budget the output was recorded under, which Codex reads as
// `history_truncation_token_limit` (history/src/lib.rs L168-175) and cuts the output to again on replay
// (history.rs L911-921, `TruncationPolicy::Tokens`): a list body charged text by text with the omission notice, a
// string body cut around the removed-tokens notice; a line flagged `tool_audio_budget_applied` stands whatever its
// budget, and a budget the output fits stands it whole less the empty elements.
test("a replayed tool output is cut to the token budget its line persisted: a list body to the omission notice, a string body around the removed-tokens notice; a flagged line and a fitting budget stand", () => {
  const pairs = [
    call("function_call", "c1"),
    answer("function_call_output", "c1", [text("a"), text("b")], {
      fallback_token_limit_override: 1,
    }),
    call("custom_tool_call", "c2"),
    answer("custom_tool_call_output", "c2", "abcdefghij", { fallback_token_limit_override: 1 }),
    call("function_call", "c3"),
    answer("function_call_output", "c3", [text("a"), text("b")], {
      fallback_token_limit_override: 1,
      tool_audio_budget_applied: true,
    }),
    call("function_call", "c4"),
    answer("function_call_output", "c4", [text("a"), text(""), text("b")], {
      fallback_token_limit_override: 5,
    }),
    call("custom_tool_call", "c5"),
    answer("custom_tool_call_output", "c5", "abcd", { fallback_token_limit_override: 1 }),
  ];

  expect(outputs(reconstructRollout([user("u1"), ...pairs], false).history)).toEqual([
    [text("a"), text("[omitted 1 text items ...]")],
    "ab\u20262 tokens truncated\u2026ij",
    [text("a"), text("b")],
    [text("a"), text("b")],
    "abcd",
  ]);
});
