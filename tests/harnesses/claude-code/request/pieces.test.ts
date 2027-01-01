// The pieces the derive sends beside the conversation and the per-turn control, each read off the profile's own
// body and the session's rows. A drift in the rendered request here is exactly the diff `request --check` would
// print.
//
// The pieces: the task reminder once enough rows stand since the last call or boundary; the token budget and the
// auto-mode note in the order the profile's system turn shows them, the note again over a row the compaction
// carries; that turn's pieces bare or each in a reminder.
//
// The rows that steer them: the rules row a session in auto mode carries, and the refusal of a session whose rows
// record the mode; the control with the effort the rows record, the written file's last as the launcher reads it.

import { expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";
import { setInUnsafe } from "@thi.ng/paths";
import { omit, uniq } from "es-toolkit";
import type { ContentPart, Step } from "../../../../src/atif/document/records.ts";
import type { StoreRow } from "../../../../src/harnesses/claude-code/harness/records.ts";
import { deriveRequest } from "../../../../src/harnesses/claude-code/request/derive.ts";
import { sessionPath } from "../../../../src/harnesses/claude-code/session/locate.ts";
import { readSession } from "../../../../src/harnesses/claude-code/session/read.ts";
import { writeRows } from "../../../../src/harnesses/claude-code/session/write.ts";
import { recordOf, resultBlocksOf } from "../../../../src/harnesses/claude-code/store/retained.ts";
import { lastRowEffort } from "../../../../src/harnesses/claude-code/store/rows.ts";
import type {
  Placement,
  SessionDocument,
  Turn,
} from "../../../../src/harnesses/contract/records/records.ts";
import { agentStep, toolAction, userStep } from "../../../../src/profile/probe/suite/util.ts";
import type { Profile } from "../../../../src/profile/store/records.ts";
import type { Request } from "../../../../src/request/records.ts";
import { placedAt } from "../../../helpers/contract/placement.ts";
import { ownProfile } from "../../../helpers/contract/profile-reads.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { edited } from "../../census/record-contract.ts";
import {
  AFTER_COMPACTION_SESSION,
  attachmentStep,
  beforeCompaction,
  bodyEffortOf,
  boundaryStep,
  CARRIED_ROWS,
  COMPACT_CONTROL,
  CONTEXT_PIECES,
  CONTROL,
  controlsOf,
  conversation,
  definedControls,
  derive,
  deriveUnder,
  FULL_SESSION,
  fixtureValues,
  fullHomeWith,
  MIXED_STRINGS_SESSION_ID,
  NOTE_ROW,
  PIECES,
  placementsUnder,
  profile,
  reminderOf,
  remindersProfile,
  rowsOf,
  sourcesOf,
  stepsOf,
  suiteDocument,
  systemTexts,
  systemTurnsProfile,
  systemTurnText,
  textBlock,
  texts,
  underSessionModel,
  WORKSPACE,
  wireMessagesOf,
  wireRoles,
  withRows,
  withRowsBefore,
  withRowsBeforeCompaction,
  withScratch,
  withSteps,
  withStepsBefore,
  wrapped,
  writeChecked,
} from "../harness/fixtures.ts";
import { responseMessage, rowObject, uuid } from "../harness/lines.ts";
import { entriesOf, recordOf as recordAsGiven, withRecord } from "../harness/refusal-cases.ts";

setDefaultTimeout(STORE_CAP);

// A document whose first response makes a task call and then says `after` more things, then one more response: the
// rows the task reminder counts are `after + 1`, the call's own row excluded.
function afterTaskCall(after: number): SessionDocument {
  const call = toolAction(
    "task_1",
    "TaskCreate",
    { subject: "Count", description: "Count the rows" },
    "Task #1 created successfully: Count",
  );
  const steps: Step[] = [
    userStep("Track it."),
    {
      source: "agent",
      content: [
        { type: "action", action_id: call.action_id },
        ...Array.from({ length: after }, (_, at) => ({
          type: "text" as const,
          text: `Note ${at + 1}.`,
        })),
      ],
      actions: [call],
      stop_reason: "tools",
      metrics: { input_tokens: 100, output_tokens: 10 },
    },
    agentStep("Done."),
  ];

  return suiteDocument("task-doc", steps);
}

// A document of `responses` responses, a compaction boundary, then `after` more: the boundary restarts the count.
function afterBoundary(responses: number, after = 1): SessionDocument {
  const steps: Step[] = [
    userStep("Count."),
    ...Array.from({ length: responses }, (_, at) => agentStep(`Row ${at + 1}.`)),
    boundaryStep(),
    ...Array.from({ length: after }, (_, at) => agentStep(`After ${at + 1}.`)),
  ];

  return suiteDocument("boundary-doc", steps);
}

// The texts of the last message of a one-exchange conversation derived under `profile` at `placement` for `turn`:
// the system turn, as the dialect places it.
function lastTexts(profile: Profile, placement: Placement, turn: Turn): string[] {
  return systemTexts(deriveUnder(conversation(1), profile, turn, placement));
}

// The count restarts after a task call's own row (the blocks after it in the same response count) and at a
// compaction boundary, a written one as the harness's own (measured under claude-sonnet-4-5: ten rows, a written
// boundary, one row, a turn drew no reminder; the same eleven rows without the boundary drew it). With a task on
// file the reminder carries the list after the cloned text, as 2.1.353 renders it (GAPS `task-list`).
test("the task reminder's count restarts after a task call's row, counting the blocks after it, and at a compaction boundary; a task on file puts the list after the text", async () => {
  await withScratch((scratch) => {
    const { placement } = placementsUnder(scratch);
    const turn = { type: "user", text: "Next." } as const;
    const profile = remindersProfile("claude-sonnet-4-5");
    const lastTextsOf = (document: SessionDocument): string[] =>
      systemTexts(
        deriveRequest(
          document,
          ownProfile(profile),
          turn,
          placement,
          fixtureValues(placement, { model: "claude-sonnet-4-5" }),
        ),
      );
    const listed = wrapped(`${PIECES.task}\n\nHere are the existing tasks:\n\n#1. [pending] Count`);

    expect(lastTextsOf(afterTaskCall(8)).filter((text) => text.includes("task tools"))).toEqual([]);
    expect(lastTextsOf(afterTaskCall(9))).toContain(listed);
    expect(lastTextsOf(afterBoundary(10))).not.toContain(wrapped(PIECES.task));
    expect(lastTextsOf(afterBoundary(10, 10))).toContain(wrapped(PIECES.task));
    expect(lastTextsOf(conversation(10))).toContain(wrapped(PIECES.task));
  });
});

test("the per-turn control a profile's system message carries goes on the system message after the first message, into one with no content where none follows it, and nowhere else; a profile without it adds nothing", async () => {
  await withScratch(async (scratch) => {
    const { placement, fixturePlacement } = placementsUnder(scratch);
    const turn = { type: "user", text: "Next." } as const;
    const controlled = systemTurnsProfile(
      [...CONTEXT_PIECES, PIECES.date],
      CONTROL,
      COMPACT_CONTROL,
    );

    // An empty history: the turn's own message comes first and the context system turn follows it, its text kept.
    const opening = deriveUnder(suiteDocument("empty-doc", []), controlled, turn, placement);
    expect(wireRoles(opening)).toEqual(["user", "system"]);
    expect(controlsOf(opening)).toEqual([undefined, CONTROL]);
    expect(texts(opening.messages?.[1])[0]).toStartWith(PIECES.environment);
    expect(texts(opening.messages?.[1])[0]).toEndWith(PIECES.date);

    // A history verbatim wrote: the response follows the first prompt, so a content-less message stands between;
    // the unanswered result draws the harness's own response before the turn.
    const history = deriveUnder(conversation(1), controlled, turn, placement);
    expect(wireRoles(history)).toEqual([
      "user",
      "system",
      "assistant",
      "user",
      "assistant",
      "user",
      "system",
    ]);
    expect(controlsOf(history)).toEqual([undefined, CONTROL, ...Array(5).fill(undefined)]);
    expect(history.messages?.[1]).toMatchObject({
      parts: [],
      origin: { from: "injected", kind: "output-config" },
    });

    // After the harness's own compaction the summary is the first message and a preserved response follows it;
    // the fixture's rows record high through `effort`, so the control carries the session's own over the profile's.
    const reopened = deriveUnder(
      await readSession(FULL_SESSION),
      controlled,
      { type: "user", text: "And now?" },
      fixturePlacement,
    );
    expect(texts(reopened.messages?.[0])[0]).toStartWith("This session is being continued");
    expect(wireRoles(reopened).slice(0, 3)).toEqual(["user", "system", "assistant"]);
    const reopenedControls = controlsOf(reopened);
    expect(reopenedControls[1]).toEqual({ effort: "high" });
    expect(reopenedControls.filter((control) => control !== undefined)).toHaveLength(1);
    expect(reopened.messages?.[1]?.parts).toEqual([]);

    // The compaction prompt: the inserted message carries the compaction body's control and nothing else; the cache
    // mark stays on the message before the prompt's, past the inserted one; the date follows the prompt as its own
    // system turn.
    const compact = deriveUnder(conversation(1), controlled, { type: "compact" }, placement);
    expect(wireRoles(compact)).toEqual(["user", "system", "assistant", "user", "system"]);
    expect(wireMessagesOf(compact)[1]).toEqual({
      role: "system",
      content: [],
      output_config: COMPACT_CONTROL,
    });
    expect(controlsOf(compact).slice(2)).toEqual([undefined, undefined, undefined]);
    const marked = compact.messages?.[2]?.parts.at(-1);
    expect(marked?.type === "tool_call" ? marked.extras?.cache_control : undefined).toEqual({
      type: "ephemeral",
    });

    // A profile whose system message carries no key: nothing is added.
    const plain = deriveUnder(
      conversation(1),
      systemTurnsProfile([...CONTEXT_PIECES, PIECES.date]),
      turn,
      placement,
    );
    expect(wireRoles(plain)).toEqual(["user", "assistant", "user", "assistant", "user", "system"]);
    expect(controlsOf(plain)).toEqual(Array(6).fill(undefined));
  });
});

// The auto-mode note (the harness's `auto_mode` row), measured on 2.1.353 under claude-opus-5-5 and
// claude-fable-5-1: a system-side piece between the skills listing and the date, sent as the date is on a user turn
// and never on a compaction, in the wording the session's permission mode gives it (bypass in the fence; auto on a
// session the harness wrote in it).
const AUTO_MODE_NOTE =
  "While auto mode is active:\n\nStop and ask the user when a rule blocks the work.";

test.each([PIECES.autoMode, AUTO_MODE_NOTE])(
  "the auto-mode note a system turn carries goes out at the opening after the listings, again after the harness's compaction with the date, not with a compaction prompt, which carries the date alone, nor on one more turn of a session with the row: %s",
  async (note) => {
    await withScratch(async (scratch) => {
      const { placement, fixturePlacement } = placementsUnder(scratch);
      const noted = systemTurnsProfile([...CONTEXT_PIECES, note, PIECES.date]);
      const turn = { type: "user", text: "Next." } as const;
      const tail = `${note}\n\n${PIECES.date}`;

      const opening = lastTexts(noted, placement, turn);
      expect(opening).toHaveLength(1);
      expect(opening[0]).toStartWith(PIECES.environment);
      expect(opening[0]).toEndWith(`${PIECES.skills}\n\n${tail}`);

      // The carried rows sit after the last response and before the boundary, which is not read: they ride as the
      // compaction's tail (Composer#addCompaction), so the note row's own rendering heads the system turn, and the
      // listings, the model piece, and the note go out again after it.
      const reopened = deriveUnder(
        withRowsBeforeCompaction(await readSession(FULL_SESSION), CARRIED_ROWS),
        underSessionModel(noted),
        { type: "user", text: "And now?" },
        fixturePlacement,
      );
      expect(systemTexts(reopened)).toHaveLength(1);
      expect(systemTexts(reopened)[0]).toStartWith(`${PIECES.autoMode}\n\n${PIECES.model}`);
      expect(systemTexts(reopened)[0]).toEndWith(`${PIECES.skills}\n\n${tail}`);

      expect(lastTexts(noted, placement, { type: "compact" })).toEqual([PIECES.date]);

      const continuing = deriveUnder(
        withRows(await readSession(await beforeCompaction(scratch)), CARRIED_ROWS),
        underSessionModel(noted),
        turn,
        fixturePlacement,
      );
      // The turn's own system turn carries no note; the row's rendering, the fixture profile's note whichever one
      // the profile here shows, stands before the last response.
      expect(systemTurnText(continuing)).not.toContain(note);
    });
  },
);

// The texts of every message of the request, joined.
function requestText(request: Request): string {
  return (request.messages ?? []).flatMap(texts).join("\n");
}

// The row the harness carries over its own compaction (`carried`, kept unrendered) counts for nothing: the next turn
// sends the note again with a rendered row of its own, after the model row and before the budget (a build at
// 2.1.358 under claude-fable-5-1, the after-compaction suite's fourth turn); a rendered row since the boundary, as
// the row helpers plant the note's, withdraws it, and the carried row itself renders nothing.
test("a user turn after the harness's own boundary sends the note again over the unrendered auto_mode row the compaction carries, between the listings and the budget; a rendered row since the boundary withdraws it", async () => {
  await withScratch(async (scratch) => {
    const { fixturePlacement } = placementsUnder(scratch);
    const noteFirst = systemTurnsProfile([
      ...CONTEXT_PIECES,
      PIECES.autoMode,
      PIECES.budget,
      PIECES.date,
    ]);
    const stored = await readSession(AFTER_COMPACTION_SESSION);
    const steps = stepsOf(stored);
    const afterSummary = steps.findIndex((step) => step.compaction !== undefined) + 1;
    const carried = withStepsBefore(
      stored,
      [attachmentStep("carried", { ...NOTE_ROW, carried: true })],
      afterSummary,
    );
    const rendered = withRowsBefore(stored, [NOTE_ROW], afterSummary);
    const request = (document: SessionDocument): Request =>
      deriveUnder(
        document,
        underSessionModel(noteFirst),
        { type: "user", text: "Next." },
        fixturePlacement,
      );

    const overCarried = request(carried);
    expect(systemTurnText(overCarried)).toEndWith(
      `${PIECES.skills}\n\n${PIECES.autoMode}\n\n${PIECES.budget}\n\n${PIECES.date}`,
    );
    expect(requestText(overCarried)).toIncludeRepeated(PIECES.autoMode, 1);
    const overRendered = request(rendered);
    expect(systemTurnText(overRendered)).toEndWith(
      `${PIECES.skills}\n\n${PIECES.budget}\n\n${PIECES.date}`,
    );
    expect(requestText(overRendered)).toIncludeRepeated(PIECES.autoMode, 1);
  });
});

// Under claude-fable-5-1 the harness's system turn carries the auto-mode note before the budget (a build at 2.1.353),
// under no measured string the reverse: the derive emits the two in the order its profile's system turn shows them.
test("the budget and the auto-mode note go out in the profile's order, the note first where the profile shows it first, at the opening and after the harness's compaction; one more turn of a session carrying the row gets the budget alone", async () => {
  await withScratch(async (scratch) => {
    const { placement, fixturePlacement } = placementsUnder(scratch);
    const noteFirst = systemTurnsProfile([
      ...CONTEXT_PIECES,
      PIECES.autoMode,
      PIECES.budget,
      PIECES.date,
    ]);
    const turn = { type: "user", text: "Next." } as const;
    const tail = `${PIECES.autoMode}\n\n${PIECES.budget}\n\n${PIECES.date}`;

    const opening = lastTexts(noteFirst, placement, turn);
    expect(opening[0]).toEndWith(`${PIECES.skills}\n\n${tail}`);

    const reopened = deriveUnder(
      withRowsBeforeCompaction(await readSession(FULL_SESSION), CARRIED_ROWS),
      underSessionModel(noteFirst),
      { type: "user", text: "And now?" },
      fixturePlacement,
    );
    expect(systemTexts(reopened)[0]).toEndWith(`${PIECES.skills}\n\n${tail}`);

    const continuing = deriveUnder(
      withRows(await readSession(await beforeCompaction(scratch)), CARRIED_ROWS),
      underSessionModel(noteFirst),
      turn,
      fixturePlacement,
    );
    expect(systemTexts(continuing)).toEqual([PIECES.budget]);
  });
});

// Under claude-sonnet-5 the harness sends the system turn's pieces each inside a reminder, where every other
// system-turn string sends them bare (measured on 2.1.353 by the fenced build of each). The profile's turn body shows
// which, so the derive reads the pieces out of their wrappers and sends them back in; the test pins the two blank
// lines a cut at the bare openings left after each opening tag, which the fenced build under claude-sonnet-5 found.
// A first piece no opening names (synthetic: no string drew one) is the head under both, as the bare turn's text
// before its first opening.
test("a profile whose system turn wraps each piece in a reminder sends the system turn that way, a first piece no opening names kept as the head; the bare profile sends the same pieces bare", async () => {
  await withScratch((scratch) => {
    const { placement } = placementsUnder(scratch);
    const pieces = [
      "A note no opening names.",
      PIECES.environment,
      PIECES.model,
      PIECES.budget,
      PIECES.date,
    ];
    const turn = { type: "user", text: "Next." } as const;

    expect(lastTexts(systemTurnsProfile(pieces.map(wrapped)), placement, turn)).toEqual([
      pieces.map(wrapped).join("\n\n"),
    ]);
    expect(lastTexts(systemTurnsProfile(pieces), placement, turn)).toEqual([pieces.join("\n\n")]);
  });
});

// A session the harness wrote in auto mode under settings with deny rules carries an `auto_mode_rules` row holding
// the rules' text and nothing rendered; when it sends that row's message the harness renders the row under its
// heading as the message's first block, and the turn's user-side reminders form one list whose last block takes the
// seam newline where the list meets the row's text (measured on 2.1.353 by `request --check` on such a session).
const RULES_TEXT =
  "In auto mode an automated check reviews tool calls.\n\nDenied tool calls, as tool or tool(pattern):\n- WebFetch";

const INSTRUCTIONS_TEXT =
  "Codebase and user instructions are shown below.\n\nContents of /w/CLAUDE.md (project instructions, checked into the codebase):\n\nAnswer tersely.";

const GIT_CONTEXT =
  "As you answer the user's questions, you can use the following context:\n# gitStatus\nCurrent branch: main";

// The first turn of a session the harness opened: the rules row right after the prompt where the harness writes it,
// the context pieces, two user-side reminders, the date, then the response.
function openedByHarness(withRules: boolean): SessionDocument {
  const rules = withRules
    ? [attachmentStep("r1", { type: "auto_mode_rules", text: RULES_TEXT })]
    : [];

  return suiteDocument(withRules ? "rules-doc" : "no-rules-doc", [
    userStep("Read it."),
    ...rules,
    attachmentStep("e1", { type: "environment" }, PIECES.environment, "system"),
    attachmentStep("i1", { type: "instructions" }, INSTRUCTIONS_TEXT, "user"),
    attachmentStep("c1", { type: "session_context" }, GIT_CONTEXT, "user"),
    attachmentStep("d1", { type: "date" }, PIECES.date, "system"),
    agentStep("Done."),
  ]);
}

// The file-reference notes a compaction leaves are the one pair of reminders the harness joins with the seam
// newline: the after-compaction suite's fourth turn and a hand-authored session with two such rows before a
// session_context row both put it on the first note and none on the second.
const NOTE_A =
  'Note: the file "/w/hello.sh" was read or changed before this conversation was summarized.';

const NOTE_B =
  'Note: the file "/w/notes.txt" was read or changed before this conversation was summarized.';

function fileNotes(): SessionDocument {
  return suiteDocument("notes-doc", [
    userStep("Read it."),
    attachmentStep(
      "n1",
      { type: "compact_file_reference", filename: "/w/hello.sh" },
      NOTE_A,
      "user",
    ),
    attachmentStep(
      "n2",
      { type: "compact_file_reference", filename: "/w/notes.txt" },
      NOTE_B,
      "user",
    ),
    attachmentStep("c1", { type: "session_context" }, GIT_CONTEXT, "user"),
    attachmentStep("d1", { type: "date" }, PIECES.date, "system"),
    agentStep("Done."),
  ]);
}

test("an unrendered auto_mode_rules row goes out first in its message under the heading, naming its step; the seam newline sits on the last reminder before the row's text, and between two file-reference notes alone", async () => {
  await withScratch((scratch) => {
    const { placement } = placementsUnder(scratch);
    const profile = systemTurnsProfile([...CONTEXT_PIECES, PIECES.date]);
    const turn = { type: "user", text: "Next." } as const;

    const withRules = deriveUnder(openedByHarness(true), profile, turn, placement);
    expect(texts(withRules.messages?.[0])).toEqual([
      wrapped(`## Auto mode rules\n${RULES_TEXT}`),
      wrapped(INSTRUCTIONS_TEXT),
      reminderOf(GIT_CONTEXT),
      "Read it.",
    ]);
    expect(withRules.messages?.[0]?.parts[0]?.origin).toEqual({ from: "step", step: 2 });
    expect(texts(withRules.messages?.[1])).toEqual([`${PIECES.environment}\n\n${PIECES.date}`]);

    // The control: without the row, the list is the two reminders, the seam still on the second.
    const without = deriveUnder(openedByHarness(false), profile, turn, placement);
    expect(texts(without.messages?.[0])).toEqual([
      wrapped(INSTRUCTIONS_TEXT),
      reminderOf(GIT_CONTEXT),
      "Read it.",
    ]);

    // Two file-reference notes take the seam between them, the second none before the next reminder.
    const noted = deriveUnder(fileNotes(), profile, turn, placement);
    expect(texts(noted.messages?.[0])).toEqual([
      reminderOf(NOTE_A),
      wrapped(NOTE_B),
      reminderOf(GIT_CONTEXT),
      "Read it.",
    ]);
  });
});

// The last recorded effort the launcher reads off the session as `profile` writes `document` under `home`.
async function writtenEffort(
  document: SessionDocument,
  profile: Profile,
  home: string,
): Promise<string | undefined> {
  const written = await writeChecked(document, profile, placedAt(home, WORKSPACE));

  return lastRowEffort(await rowsOf<StoreRow>(written.paths[0] ?? ""));
}

// `document` with every retained record's entries reversed, so a record's array order no longer agrees with its
// rows' file order: what a reader of another make could hand the derive.
function withReversedEntries(document: SessionDocument): SessionDocument {
  const steps = stepsOf(document);

  return withSteps(
    document,
    steps.map((step) => {
      if (recordOf(step) === undefined) return step;
      const record = recordAsGiven(step);

      return withRecord(step, { ...record, entries: [...entriesOf(record)].reverse() });
    }),
  );
}

// `document` with `steps` appended to its first trajectory.
function appended(document: SessionDocument, steps: readonly Step[]): SessionDocument {
  return withStepsBefore(document, steps, stepsOf(document).length);
}

// The per-turn control's value follows the session's own rows (hand-authored sessions at xhigh checked under the
// fence's high on 2.1.353): a turn's effort is the last effort the rows the writer gives the response that answered
// it record (round-trip.test.ts pins which field a row records it in), the new turn's the session's last, which
// the launcher passes as `--effort` off the written file (the profile's where the session has none); the control
// goes on the system message after a user message whose effort
// differs from the one before, a system message with no content inserted where none follows, the first message's
// always; the body's own control follows the session's effort too. The written file is the control: the launcher
// reads it, so the derive's effort and the file's last must agree, a fresh response (the exemplar's rows) and an
// unanswered prompt (no response row) included.
test("the per-turn control takes each turn's effort as the writer's rows record it: a control where a turn's differs, inserted empty where none follows, the written file's last on the new turn and the body", async () => {
  await withScratch(async (scratch) => {
    const { placement, fixturePlacement } = placementsUnder(scratch);
    const fixture = profile();
    const atMedium: Profile = {
      ...systemTurnsProfile([...CONTEXT_PIECES, PIECES.budget, PIECES.date], CONTROL),
      exemplars: {
        ...fixture.exemplars,
        assistant: { ...fixture.exemplars.assistant, perTurnEffort: "medium" },
      },
    };
    const turn = { type: "user", text: "Next." } as const;

    // The first turn's responses at medium, the second's at xhigh: medium at the first system message, a
    // content-less system message after the second prompt with xhigh, nothing on the new turn at xhigh.
    const efforts = ["medium", "medium", "xhigh", "xhigh", "xhigh", "xhigh"];
    const stored = async (home: string, at?: readonly string[]) =>
      readSession(await beforeCompaction(join(scratch, home), at));
    const written = (document: SessionDocument, name: string) =>
      writtenEffort(document, atMedium, join(scratch, name));
    const twoTurns = await stored("a", efforts);
    const two = deriveUnder(twoTurns, atMedium, turn, fixturePlacement);
    expect(controlsOf(two)[1]).toEqual(CONTROL);
    expect(definedControls(two)).toEqual([CONTROL, { effort: "xhigh" }]);
    const messages = wireMessagesOf(two);
    const inserted = messages.findIndex(
      (message) => Array.isArray(message.content) && message.content.length === 0,
    );
    expect(messages[inserted]?.output_config).toEqual({ effort: "xhigh" });
    expect(messages[inserted - 1]?.role).toBe("user");
    expect(bodyEffortOf(two)).toBe("xhigh");
    expect(await written(twoTurns, "written-a")).toBe("xhigh");

    // A fresh answered exchange after rows at xhigh: its rows are the exemplar's, so a control at medium after its
    // prompt, the new turn and the body at medium, as the written file's last row says.
    const atXhigh = await stored("b", Array(6).fill("xhigh"));
    const fresh = appended(atXhigh, [userStep("Thanks."), agentStep("Welcome.")]);
    const answered = deriveUnder(fresh, atMedium, turn, fixturePlacement);
    expect(definedControls(answered)).toEqual([{ effort: "xhigh" }, CONTROL]);
    expect(bodyEffortOf(answered)).toBe("medium");
    expect(await written(fresh, "written-b")).toBe("medium");

    // A response whose two rows carry high (the first in the file) then xhigh, read by a reader that lists its
    // record's entries last row first, the other responses' rows recording high through `effort`: the writer
    // restores the rows in file order, so that turn's control says xhigh (reversed, its last row would say high and
    // no control would change) and the session's effort is the later rows' high, the derive's and the file's alike.
    type Indexed = StoreRow & { message?: { id?: string }; apiBlockIndex?: number };
    const perRow = await rowsOf<Indexed>(FULL_SESSION);
    const twoRows = perRow.filter((row) => row.type === "assistant").map((row) => row.message?.id);
    const second = uniq(twoRows)[1];
    const reversedPath = await beforeCompaction(join(scratch, "d"), [], (row: Indexed) =>
      row.type === "assistant" && row.message?.id === second
        ? { ...row, perTurnEffort: row.apiBlockIndex === 0 ? "high" : "xhigh" }
        : row,
    );
    const reversedDocument = withReversedEntries(await readSession(reversedPath));
    const reversedRequest = deriveUnder(reversedDocument, atMedium, turn, fixturePlacement);
    expect(definedControls(reversedRequest)).toEqual([
      { effort: "high" },
      { effort: "xhigh" },
      { effort: "high" },
    ]);
    expect(bodyEffortOf(reversedRequest)).toBe("high");
    expect(await written(reversedDocument, "written-d")).toBe("high");

    // The same reversed record with a text block appended to the response whose call a result answers: the rows
    // are rendered anew from the first file row, so they keep their place before the result and the written
    // session reads back, its effort the derive's.
    const firstResponse = stepsOf(reversedDocument).findIndex((step) => step.source === "agent");
    const also: ContentPart = { type: "text", text: "Also." };
    const grown = edited(
      reversedDocument,
      ["trajectories", 0, "steps", firstResponse, "content"],
      (content: readonly ContentPart[] = []) => [...content, also],
    );
    const grownRequest = deriveUnder(grown, atMedium, turn, fixturePlacement);
    expect(bodyEffortOf(grownRequest)).toBe((await written(grown, "written-e")) ?? "");

    // An unanswered prompt after rows at xhigh writes no response row: the session stays at xhigh, the harness's
    // own answer carries no effort of its own, and the body says xhigh, as the file does.
    const pending = appended(atXhigh, [userStep("Thanks.")]);
    const unanswered = deriveUnder(pending, atMedium, turn, fixturePlacement);
    expect(definedControls(unanswered)).toEqual([{ effort: "xhigh" }]);
    expect(bodyEffortOf(unanswered)).toBe("xhigh");
    expect(await written(pending, "written-c")).toBe("xhigh");

    // A document with no rows of its own: every response is written from the exemplar, so the first message's
    // control alone goes out (as the 5-5 builds measured) and the body is at the exemplar's effort.
    const bare = deriveUnder(conversation(1), atMedium, turn, placement);
    expect(definedControls(bare)).toEqual([CONTROL]);
    expect(bodyEffortOf(bare)).toBe("medium");
  });
});

// Every request of a session in auto mode carries `safeguards` while the server review is on, which the derive
// does not compose (GAPS `auto-mode-request`), so the rows that record the mode refuse the derive by name: a user
// row's `permissionMode`, or the auto-mode note row with its `bypass` flag off (GAPS `permission-mode`); the live
// path stays.
test("a session whose rows record auto mode is refused naming safeguards, by a user row's permissionMode or an auto_mode row with bypass false; the same session under bypass derives", async () => {
  await withScratch(async (scratch) => {
    const { placement, fixturePlacement } = placementsUnder(scratch);
    const turn = { type: "user", text: "Next." } as const;
    const rows = await rowsOf<StoreRow & { permissionMode?: string }>(FULL_SESSION);
    const withMode = (mode: string): StoreRow[] =>
      rows.map((row) =>
        row.permissionMode === undefined ? row : { ...row, permissionMode: mode },
      );
    const derived = async (written: readonly StoreRow[]) =>
      derive(
        await readSession(await fullHomeWith(scratch, "main", written)),
        turn,
        fixturePlacement,
      );

    await expect(derived(withMode("auto"))).rejects.toThrow(/safeguards/);
    await expect(derived(withMode("bypassPermissions"))).resolves.toBeDefined();

    // The mode on a tool result's user row alone, which the reader retains on the result's action, refuses too.
    const result = withMode("bypassPermissions").findIndex(
      (row) => row.type === "user" && resultBlocksOf(row).length > 0,
    );
    expect(result).toBeGreaterThan(-1);
    await expect(
      derived(setInUnsafe(withMode("bypassPermissions"), [result, "permissionMode"], "auto")),
    ).rejects.toThrow(/safeguards/);

    const noted = (bypass: boolean): SessionDocument =>
      suiteDocument("note-doc", [
        userStep("Read it."),
        attachmentStep("a1", { type: "auto_mode", bypass }, PIECES.autoMode, "system"),
        agentStep("Done."),
      ]);
    expect(() => derive(noted(false), turn, placement)).toThrow(/safeguards/);
    expect(() => derive(noted(true), turn, placement)).not.toThrow();
  });
});

// The launcher passes a resume the written file's last row effort (lastRowEffort: a row's `perTurnEffort` where it
// carries the key, else its `effort`), whatever response row carries it, so the derive reads the rows the writer
// would write, the rows off the chain included: a trailing branch's later effort is the session's, not the chain's.
test("the session's effort follows the written file's last row effort, a row off the chain included, as the launcher reads it", async () => {
  await withScratch(async (scratch) => {
    const { fixturePlacement } = placementsUnder(scratch);
    const fixture = profile();
    const atMedium: Profile = {
      ...systemTurnsProfile([...CONTEXT_PIECES, PIECES.budget, PIECES.date], CONTROL),
      exemplars: {
        ...fixture.exemplars,
        assistant: { ...fixture.exemplars.assistant, perTurnEffort: "medium" },
      },
    };
    const chain = (over: Record<string, unknown>): StoreRow =>
      rowObject({
        sessionId: MIXED_STRINGS_SESSION_ID,
        version: "2.1.353",
        ...over,
      }) as StoreRow;
    const reply = (n: number, parent: number, id: string, text: string, effort: string): StoreRow =>
      chain({
        type: "assistant",
        uuid: uuid(n),
        parentUuid: uuid(parent),
        timestamp: `2026-03-04T09:0${n}:00.000Z`,
        apiBlockIndex: 0,
        perTurnEffort: effort,
        message: { ...responseMessage(textBlock(text)), id, stop_reason: "end_turn" },
      });
    const prompt = (n: number, parent: number, text: string): StoreRow =>
      chain({
        uuid: uuid(n),
        parentUuid: uuid(parent),
        timestamp: `2026-03-04T09:0${n}:00.000Z`,
        message: { role: "user", content: text },
      });
    // The fruit branch is the chain (the last-prompt row names Pear); the animal branch trails at high.
    const rows: StoreRow[] = [
      chain({ message: { role: "user", content: "Name a color." } }),
      reply(2, 1, "msg_h1", "Blue.", "medium"),
      prompt(3, 2, "Name a fruit."),
      reply(4, 3, "msg_f1", "Pear.", "low"),
      prompt(5, 2, "Name an animal."),
      reply(6, 5, "msg_a1", "Otter.", "high"),
      {
        type: "last-prompt",
        lastPrompt: "Name a fruit.",
        leafUuid: uuid(4),
        sessionId: MIXED_STRINGS_SESSION_ID,
      },
    ];
    const path = sessionPath(join(scratch, "forked"), WORKSPACE, MIXED_STRINGS_SESSION_ID);
    await writeRows(path, rows);
    const document = await readSession(path);
    expect(sourcesOf(document)).toEqual(["user", "agent", "user", "agent"]);

    const derived = deriveUnder(
      document,
      atMedium,
      { type: "user", text: "Next." },
      fixturePlacement,
    );
    expect(bodyEffortOf(derived)).toBe("high");
    expect(await writtenEffort(document, atMedium, join(scratch, "written"))).toBe("high");
  });
});

// A response of `tokens` input tokens and ten output tokens, calling one read that answers.
function readingStep(id: string, tokens: number): Step {
  const call = toolAction(id, "Read", { file_path: "/tmp/notes.txt" }, "1\tnotes\n2\t");

  return {
    source: "agent",
    content: [{ type: "action", action_id: call.action_id }],
    actions: [call],
    stop_reason: "tools",
    metrics: { input_tokens: tokens, output_tokens: 10 },
  };
}

// The budget figures a derived request carries, in message order, wherever a budget piece or row stands.
function budgetsOf(request: Request): string[] {
  return (request.messages ?? [])
    .flatMap((message) => texts(message))
    .flatMap((text) => [...text.matchAll(/<total_tokens>(\d+) tokens left<\/total_tokens>/g)])
    .map((match) => match[1] ?? "");
}

// The harness re-anchors the budget's countdown at each person's turn and never raises the figure within one (its
// words on totalTokensReminderAfterUserTurn; fenced at 2.1.358 over a second turn whose anchor counted 1240: a reply
// of 1540 left 14999700, one of 1040 after it 14999700 still, where the first turn's 1240 from nothing had left
// 14998760), so a batch's rows carry the full budget less the most any response of the turn has counted over the
// latest response before the prompt, none before the first.
test(
  "under the continuous history the budget after a batch of results counts the turn's peak over the response before its prompt: " +
    "the first turn's from nothing, a later turn's from its predecessor, which refuses without metrics; a fall never raises the figure",
  async () => {
    await withScratch((scratch) => {
      const { placement } = placementsUnder(scratch);
      const turn = { type: "user", text: "Next." } as const;
      const profile = systemTurnsProfile([...CONTEXT_PIECES, PIECES.budget, PIECES.date]);
      const steps = (closing: Step): Step[] => [
        userStep("Read it."),
        readingStep("call_1", 1200),
        closing,
        userStep("Again."),
        readingStep("call_2", 1550),
        readingStep("call_3", 1100),
        readingStep("call_4", 1400),
        readingStep("call_5", 1700),
        agentStep("Done again."),
      ];
      const derived = (document: SessionDocument): Request =>
        deriveRequest(
          document,
          ownProfile(profile),
          turn,
          placement,
          fixtureValues(placement, {}),
          "continuous",
        );

      const closing: Step = {
        ...agentStep("Done."),
        metrics: { input_tokens: 1300, output_tokens: 50 },
      };
      const request = derived(suiteDocument("anchored-budget", steps(closing)));
      // The opening's budget; the first batch's, 1210 from nothing; the second prompt's; the second turn's four
      // batches over the 1350 before its prompt: 1560 counts 210, 1110 and 1410 leave the 210 standing, 1710 counts
      // 360; and the new turn's.
      expect(budgetsOf(request)).toEqual([
        "15000000",
        "14998790",
        "15000000",
        "14999790",
        "14999790",
        "14999790",
        "14999640",
        "15000000",
      ]);

      const unmetered = suiteDocument("bare-anchor", steps(omit(agentStep("Done."), ["metrics"])));
      expect(() => derived(unmetered)).toThrow(
        /^step 3's response carries no input and output token metrics, which the budget after a batch of results counts under the continuous history/,
      );
    });
  },
);
