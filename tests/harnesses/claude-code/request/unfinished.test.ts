// What a resume meets that the process left unfinished, measured in the fence on hand-authored sessions. A drift in
// the rendered request here is exactly the diff `request --check` would print.
//
// The cases: a tool result pending under a max-turns stop, which the new turn joins instead of answering (GAPS
// `max-turns-stop`); a call the last response made with no result row, which the resume answers with its own
// interrupted result (GAPS `dangling-call`); the background agents and shell commands launched and never heard
// back from, named last before the turn's text (GAPS `resume-announcements`).

import { expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";
import { updateInUnsafe } from "@thi.ng/paths";
import { omit } from "es-toolkit";
import { rootTrajectory } from "../../../../src/atif/document/model.ts";
import { type Step, VERBATIM_EXTENSION_NAMESPACE } from "../../../../src/atif/document/records.ts";
import type { StoreRow } from "../../../../src/harnesses/claude-code/harness/records.ts";
import { deriveRequest } from "../../../../src/harnesses/claude-code/request/derive.ts";
import { sessionPath } from "../../../../src/harnesses/claude-code/session/locate.ts";
import { readSession } from "../../../../src/harnesses/claude-code/session/read.ts";
import { writeRows } from "../../../../src/harnesses/claude-code/session/write.ts";
import { resultIdsOf } from "../../../../src/harnesses/claude-code/store/retained.ts";
import type { SessionDocument, Turn } from "../../../../src/harnesses/contract/records/records.ts";
import type { Profile, SlotValues } from "../../../../src/profile/store/records.ts";
import type { Message, Request } from "../../../../src/request/records.ts";
import { bareText } from "../../../../src/request/util.ts";
import type { JsonObject } from "../../../../src/shared/json.ts";
import { ownProfile } from "../../../helpers/contract/profile-reads.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { planted } from "../../census/record-contract.ts";
import {
  AGENT_ID,
  ATTRIBUTION_ATTACHMENT,
  attachmentStep,
  CONTEXT_PIECES,
  chained,
  DELIVERED_NOTIFICATION,
  FULL_SESSION,
  FULL_SLOTS,
  fixtureValues,
  fullRowsAtBoundary,
  INTERRUPTED_RESULT,
  kept,
  type LinkedRow,
  NOTIFICATION_REMINDER_OPENING,
  OWN_ROWS_SESSION_ID,
  ownRowsWithResultOpener,
  PIECES,
  PNG_BLOBS,
  PNG_PART,
  pendingDocument,
  personRow,
  placementsUnder,
  remindersProfile,
  SESSION_ID,
  STORED_BUDGET,
  systemTexts,
  systemTurnsProfile,
  textBlock,
  textStep,
  texts,
  turnTexts,
  UNCOMMITTED_STOP,
  UNFINISHED,
  WORKSPACE,
  wireRoles,
  withScratch,
  withSteps,
  withStepsBefore,
  wrapped,
} from "../harness/fixtures.ts";
import { rowObject } from "../harness/lines.ts";

setDefaultTimeout(STORE_CAP);

// The turn after a max-turns stop (GAPS `max-turns-stop`), measured in the fence at 2.1.353 on hand-authored
// sessions: the harness's own `-p` run that hit its limit leaves the last tool result pending under a
// `max_turns_reached` row, and the resume joins the new turn to that result's message instead of answering it.
const AFTER_STOP_TURN = { type: "user", text: "And now?" } as const;

const NO_RESPONSE = "No response requested.";

const REREAD_OPENING =
  /^<system-reminder>\nInstruction files were re-read when this session started\./;

const ATTRIBUTION_OPENING = /^<system-reminder>\nAttribution for git commits/;

// The two days a resume may fall on: the one the session's date row records (no date line), and a later one.
const RESUME_DAYS: readonly SlotValues[] = [{ date: FULL_SLOTS.date }, {}];

// A reminder row the harness rendered on the user's side with a picture beside its text, as the reader keeps it:
// the row keeps the fragment's form alone (the blocks' identities), and the text rendered as a block carries the
// block's type in its extras.
const MIXED_NOTE = wrapped("A note with a picture.");

const MIXED_ROW: Step = {
  source: "system",
  content: [
    {
      type: "text",
      text: MIXED_NOTE,
      extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { extras: { type: "text" } } },
    },
    PNG_PART,
  ],
  extensions: kept(
    rowObject({
      type: "attachment",
      uuid: "mixed-row",
      attachment: { type: "example_note" },
      renderedRole: "user",
      rendered: [{ content: [{ type: "text" }, { type: "image" }] }],
    }) as StoreRow,
  ),
};

const ATTRIBUTION_ROW = attachmentStep("attribution-row", ATTRIBUTION_ATTACHMENT);

function afterStop(
  document: SessionDocument,
  profile: Profile,
  scratch: string,
  fixed: SlotValues = {},
): Request {
  const { placement } = placementsUnder(scratch);

  return deriveRequest(
    document,
    ownProfile(profile),
    AFTER_STOP_TURN,
    placement,
    fixtureValues(placement, fixed),
  );
}

// The content of the tool result a message opens with, where it is one bare text: the form the harness sends a
// string result in, folded or not.
function resultContent(message: Message | undefined): string | undefined {
  const [first] = message?.parts ?? [];

  return first?.type === "tool_result" ? bareText(first.parts ?? []) : undefined;
}

// The re-read notice stands because the scratch placement lacks the session's CLAUDE.md. On the recorded day no date
// line parts the notice from the attribution and the text, so the three reach the result as one message.
test(
  "a pending tool result under an uncommitted max-turns stop takes the new turn into its message: no synthetic response, the reminder rows " +
    "folded into the result, the attribution and the text as blocks, on the recorded day and a later one",
  async () => {
    const document = await pendingDocument(UNCOMMITTED_STOP);
    const withAttribution = await pendingDocument(UNCOMMITTED_STOP, 7, {
      opening: [ATTRIBUTION_ROW],
    });
    await withScratch((scratch) => {
      for (const day of RESUME_DAYS) {
        const later = day.date === undefined;
        const systemTurns = afterStop(
          document,
          systemTurnsProfile([...CONTEXT_PIECES, PIECES.budget, PIECES.date]),
          scratch,
          day,
        );
        expect(JSON.stringify(systemTurns.messages)).not.toContain(NO_RESPONSE);
        expect(wireRoles(systemTurns).slice(-3)).toEqual(["assistant", "user", "system"]);
        const joined = systemTurns.messages?.at(-2);
        expect(joined?.parts.map((part) => part.type)).toEqual(["tool_result", "text", "text"]);
        const content = resultContent(joined) ?? "";
        expect(content).toStartWith(
          "1\tprobe notes\n2\n\n<system-reminder>\nInstruction files were re-read",
        );
        expect(content).toEndWith("</system-reminder>");
        expect(content.split("<system-reminder>")).toHaveLength(2);
        expect(texts(joined)).toEqual([expect.stringMatching(ATTRIBUTION_OPENING), "And now?"]);
        expect(texts(joined)[0]).toEndWith("</system-reminder>\n");
        const systemTurn = systemTexts(systemTurns)[0] ?? "";
        expect(systemTurn).toStartWith(`${STORED_BUDGET}\n\n`);
        expect(systemTurn).toContain(PIECES.budget);
        expect(systemTurn.includes("The date has changed")).toBe(later);

        const reminders = afterStop(document, remindersProfile("claude-sonnet-4-5"), scratch, day);
        expect(JSON.stringify(reminders.messages)).not.toContain(NO_RESPONSE);
        expect(wireRoles(reminders).slice(-2)).toEqual(["assistant", "user"]);
        const folded = reminders.messages?.at(-1);
        const pieces = resultContent(folded)?.split("\n\n<system-reminder>\n") ?? [];
        expect(pieces[0]).toBe("1\tprobe notes\n2");
        expect(pieces.slice(1).map((piece) => piece.split("\n")[0])).toEqual([
          STORED_BUDGET,
          ...[...CONTEXT_PIECES, PIECES.budget].map((piece) => piece.split("\n")[0]),
          "Instruction files were re-read when this session started.",
          ...(later ? [expect.stringMatching(/^The date has changed\. Today's date is now /)] : []),
        ]);
        expect(texts(folded)).toEqual([expect.stringMatching(ATTRIBUTION_OPENING), "And now?"]);

        // With the attribution on file nothing but the notice stands between the result and the text: the notice
        // folds without the seam newline the text would have put on it, and the text follows the result (measured
        // under fable on the recorded day).
        const quiet = afterStop(
          withAttribution,
          systemTurnsProfile([...CONTEXT_PIECES, PIECES.budget, PIECES.date]),
          scratch,
          day,
        );
        const plain = quiet.messages?.at(-2);
        expect(plain?.parts.map((part) => part.type)).toEqual(["tool_result", "text"]);
        expect(resultContent(plain)).toBe(content);
        expect(texts(plain)).toEqual(["And now?"]);
      }
    });
  },
);

// The controls: a committed stop, or none, draws the harness's own response before the turn (GAPS
// `dangling-user-turn`), the notice then a block of the turn's message; a stop after a response changes nothing;
// a reminder row with a picture after the result merges as blocks (unmeasured, kept as before) and nothing folds
// past it.
test("a committed stop, no stop, or a stop after a response: the pending result is answered as before, and a response's turn is unchanged; a reminder with a picture after the result keeps its blocks", async () => {
  const committed = await pendingDocument({ ...UNCOMMITTED_STOP, exitCommitted: true });
  const bare = await pendingDocument(undefined);
  const afterResponse = await pendingDocument(UNCOMMITTED_STOP, 8);
  const mixed = {
    ...(await pendingDocument(UNCOMMITTED_STOP, 7, { between: [MIXED_ROW] })),
    blobs: PNG_BLOBS,
  };
  const profile = systemTurnsProfile([...CONTEXT_PIECES, PIECES.budget, PIECES.date]);
  const turnBlocks = [
    expect.stringMatching(REREAD_OPENING),
    expect.stringMatching(ATTRIBUTION_OPENING),
    "And now?",
  ];
  await withScratch((scratch) => {
    for (const document of [committed, bare]) {
      const request = afterStop(document, profile, scratch);
      expect(wireRoles(request).slice(-5)).toEqual([
        "user",
        "system",
        "assistant",
        "user",
        "system",
      ]);
      expect(texts(request.messages?.at(-3))).toEqual([NO_RESPONSE]);
      expect(resultContent(request.messages?.at(-5))).toBe("1\tprobe notes\n2\t");
      expect(texts(request.messages?.at(-4))).toEqual([STORED_BUDGET]);
      expect(turnTexts(request)).toEqual(turnBlocks);
    }

    const answered = afterStop(afterResponse, profile, scratch);
    expect(JSON.stringify(answered.messages)).not.toContain(NO_RESPONSE);
    expect(wireRoles(answered).slice(-3)).toEqual(["assistant", "user", "system"]);
    expect(turnTexts(answered)).toEqual(turnBlocks);
    expect(systemTexts(answered)[0]).toStartWith(`${STORED_BUDGET}\n\n`);

    const pictured = afterStop(mixed, profile, scratch);
    expect(JSON.stringify(pictured.messages)).not.toContain(NO_RESPONSE);
    const joined = pictured.messages?.at(-2);
    expect(joined?.parts.map((part) => part.type)).toEqual([
      "tool_result",
      "text",
      "image",
      "text",
      "text",
      "text",
    ]);
    expect(resultContent(joined)).toBe("1\tprobe notes\n2\t");
    expect(texts(joined)).toEqual([MIXED_NOTE, ...turnBlocks]);
  });
});

// The background agents a resume names as launched and never heard back from (GAPS `resume-announcements`),
// measured in the fence at 2.1.353 under fable on hand-authored sessions: one reminder, the last block before the
// turn's text, after the attribution, on a continuing turn and on the turn after the harness's own compaction, the
// agents in their result rows' order; a stored task notification naming the id, bare or in the harness's reminder,
// silences it (the id anywhere in a text holding a notification, never a bare id, measured at 2.1.358), one naming
// another id does not, a compaction request carries none, and a launch whose output an edit
// changed launches nothing, since the write drops its marker, and a marker short of its description refuses by row.
// Nothing but this test holds the derive to the wording.
const SEVERAL_NOTE =
  "<note>They were running when the previous Claude Code process exited and did not complete. Their in-process state was lost. Check each agent's worktree/output for partial work before assuming the tasks landed.</note>";
const NOTES_THEN_BYTES = [
  `${NOTIFICATION_REMINDER_OPENING}<task-notification>`,
  `<task-id>${AGENT_ID}</task-id>`,
  "<task-id>aaaa000000000002</task-id>",
  "<status>failed</status>",
  `<summary>2 background agents didn't finish before the previous session ended: "Count the notes" (${AGENT_ID}), "Count the bytes" (aaaa000000000002).</summary>`,
  SEVERAL_NOTE,
  "</task-notification>",
  "</system-reminder>",
  "",
].join("\n");
const BYTES_THEN_NOTES = [
  `${NOTIFICATION_REMINDER_OPENING}<task-notification>`,
  "<task-id>aaaa000000000002</task-id>",
  `<task-id>${AGENT_ID}</task-id>`,
  "<status>failed</status>",
  `<summary>2 background agents didn't finish before the previous session ended: "Count the bytes" (aaaa000000000002), "Count the notes" (${AGENT_ID}).</summary>`,
  SEVERAL_NOTE,
  "</task-notification>",
  "</system-reminder>",
  "",
].join("\n");
// A stored notification as the reader keeps the harness's meta user row: a system step over the row's text.
function notificationStep(text: string): Step {
  return textStep("system", text, kept({ ...personRow("notification-row"), isMeta: true }));
}

/** A row of the full fixture's file, by the fields the launches below read and copy. */
type LaunchRow = StoreRow & {
  readonly uuid: string;
  readonly subtype?: string;
  readonly message?: JsonObject;
  readonly toolUseResult?: JsonObject;
};

// The row holding the call of tool `name`, the fixture's one call per row.
function callRowIndex(rows: readonly LaunchRow[], name: string): number {
  return rows.findIndex(
    (row) =>
      row.type === "assistant" && JSON.stringify(row.message?.content).includes(`"name":"${name}"`),
  );
}

function resultRowIndex(rows: readonly LaunchRow[], id: string): number {
  return rows.findIndex((row) => row.type === "user" && resultIdsOf(row)[0] === id);
}

// The full fixture's rows before its compaction as `cut` leaves them, written under `home` and read back, so the
// rows link and digest as a file's do.
async function cutSession(
  home: string,
  cut: (rows: readonly LaunchRow[]) => readonly LinkedRow[],
): Promise<SessionDocument> {
  const { rows, boundary } = await fullRowsAtBoundary<LaunchRow>();
  const path = sessionPath(home, WORKSPACE, SESSION_ID);
  await writeRows(path, chained(cut(rows.slice(0, boundary))));

  return readSession(path);
}

/** The launches a written session holds: two in the first's response, their result rows in call order or reversed, or the fixture's one with its result row's description gone. */
type Launches = "in order" | "reversed" | "no description";

// The full fixture's rows before its compaction with its launch rows as `shape` says: a second launch's call row
// beside the first's and its result row after the first's or before it (the call names the agent otherwise than the
// result row does, which is what the harness quotes), or the first's result row without its description.
function launchesWritten(home: string, shape: Launches): Promise<SessionDocument> {
  return cutSession(home, (rows) => {
    const call = callRowIndex(rows, "Agent");
    const first = rows[call] as LaunchRow;
    const firstResult = rows[call + 1] as LaunchRow;
    const second: LaunchRow = {
      ...first,
      uuid: "00000000-0000-4000-8000-0000000000a5",
      apiBlockIndex: 1,
      message: {
        ...first.message,
        content: [
          {
            type: "tool_use",
            id: "toolu_005",
            name: "Agent",
            input: {
              description: "Count bytes",
              prompt: "Read notes.txt and report its byte count.",
              subagent_type: "general-purpose",
            },
          },
        ],
      },
    };
    const secondResult: LaunchRow = {
      ...firstResult,
      uuid: "00000000-0000-4000-8000-0000000000a6",
      message: {
        ...firstResult.message,
        content: [
          {
            tool_use_id: "toolu_005",
            type: "tool_result",
            content: [textBlock("Async agent launched successfully.")],
          },
        ],
      },
      toolUseResult: {
        ...firstResult.toolUseResult,
        agentId: "aaaa000000000002",
        description: "Count the bytes",
      },
    };
    const headless =
      firstResult.toolUseResult === undefined
        ? {}
        : omit(firstResult.toolUseResult, ["description"]);
    const launches: Record<Launches, LaunchRow[]> = {
      "in order": [first, second, firstResult, secondResult],
      reversed: [first, second, secondResult, firstResult],
      "no description": [first, { ...firstResult, toolUseResult: headless }],
    };

    return [...rows.slice(0, call), ...launches[shape], ...rows.slice(call + 2)];
  });
}

test("a resume names the background agents never heard back from, last before the turn's text: one, two in result-row order, none once a notification names the id or an edit changed the launch, none on a compaction", async () => {
  const document = await readSession(FULL_SESSION);
  const steps = rootTrajectory(document.trajectory).steps;
  const before = steps.slice(
    0,
    steps.findIndex((step) => step.compaction !== undefined),
  );
  const launch = before.findIndex((step) =>
    step.actions?.some((action) => action.name === "Agent"),
  );
  const one = withSteps(document, before);
  const withStep = (step: Step): SessionDocument => withStepsBefore(one, [step], launch + 1);
  const edited = planted(
    one,
    ["trajectories", 0, "steps", launch, "actions", 0, "output", 0, "text"],
    "Launched.",
  );
  const turn = { type: "user", text: "And now?" } as const;
  const profile = systemTurnsProfile([...CONTEXT_PIECES, PIECES.budget, PIECES.date]);
  await withScratch(async (scratch) => {
    const { fixturePlacement } = placementsUnder(scratch);
    const values = fixtureValues(fixturePlacement, { date: FULL_SLOTS.date });
    const turnOf = (authored: SessionDocument): Message | undefined =>
      deriveRequest(authored, ownProfile(profile), turn, fixturePlacement, values).messages?.find(
        (message) => texts(message).includes(turn.text),
      );
    const cases: readonly (readonly [string, SessionDocument, string | undefined])[] = [
      ["one", one, UNFINISHED],
      ["two in row order", await launchesWritten(scratch, "in order"), NOTES_THEN_BYTES],
      [
        "two with the result rows reversed",
        await launchesWritten(scratch, "reversed"),
        BYTES_THEN_NOTES,
      ],
      ["delivered bare", withStep(notificationStep(DELIVERED_NOTIFICATION(AGENT_ID))), undefined],
      [
        "delivered wrapped",
        withStep(
          notificationStep(
            `${NOTIFICATION_REMINDER_OPENING}${DELIVERED_NOTIFICATION(AGENT_ID)}\n</system-reminder>`,
          ),
        ),
        undefined,
      ],
      [
        "another id",
        withStep(notificationStep(DELIVERED_NOTIFICATION("aaaa000000000009"))),
        UNFINISHED,
      ],
      [
        "another id's notification beside the bare id",
        withStep(
          notificationStep(
            `${DELIVERED_NOTIFICATION("aaaa000000000009")}\nStill waiting for <task-id>${AGENT_ID}</task-id>`,
          ),
        ),
        undefined,
      ],
      [
        "the bare id with no notification",
        withStep(notificationStep(`Still waiting for <task-id>${AGENT_ID}</task-id>`)),
        UNFINISHED,
      ],
      ["an edited launch output", edited, undefined],
    ];
    for (const [name, authored, expected] of cases) {
      const message = turnOf(authored);
      expect(texts(message), name).toEqual([
        expect.stringMatching(ATTRIBUTION_OPENING),
        ...(expected === undefined ? [] : [expected]),
        turn.text,
      ]);
      if (expected !== undefined) {
        expect(message?.parts.at(-2)?.origin, name).toEqual({
          from: "injected",
          kind: "agents-unfinished",
        });
      }
    }

    const compaction = deriveRequest(
      one,
      ownProfile(profile),
      { type: "compact" },
      fixturePlacement,
      values,
    );
    expect(JSON.stringify(compaction.messages)).not.toContain("[SYSTEM NOTIFICATION");
    // Store data is refused at the boundary: a launch marker short of its description names the row.
    const headless = await launchesWritten(scratch, "no description");
    expect(() => turnOf(headless)).toThrow(
      /row [0-9a-f-]+ marks an async Agent launch without a string agentId and description/,
    );

    // The fixture whole ends in the harness's own compaction, which the launch precedes.
    const reopened = turnOf(document);
    expect(texts(reopened).slice(-2)).toEqual([UNFINISHED, turn.text]);
    expect(JSON.stringify(reopened).split("<task-notification>")).toHaveLength(2);
  });
});

// The background shell command a resume names as launched and never heard back from (GAPS `resume-announcements`,
// a fenced live resume at 2.1.358): a Bash result row whose `toolUseResult` carries `backgroundTaskId` draws its
// reminder after the agents' notice (the derive's assumption, GAPS `shell-notice`) and before the turn's text;
// a task-notification user row, a `queued_command` attachment of that origin, or a TaskStop call naming the id
// silences it, one naming another task or a `queued_command` of another origin does not, nor does a
// `queue-operation` row naming it, and a compaction request carries none. Every case launches at most one shell;
// several in one session stay unmeasured. The text is the template around the two ids, the em dash the harness's byte.
// Nothing but this test holds the derive to the wording.
const SHELL_ID = "bbbb000000000001";
const OTHER_ID = "bbbb000000000009";
const BASH_CALL = "toolu_003";
const STOP_CALL = "toolu_005";
const SHELL_UNFINISHED = [
  `${NOTIFICATION_REMINDER_OPENING}<task-notification>`,
  `<task-id>${SHELL_ID}</task-id>`,
  `<tool-use-id>${BASH_CALL}</tool-use-id>`,
  "<status>stopped</status>",
  "<summary>Background shell command didn't finish before the previous session ended</summary>",
  [
    "<note>No completion record was found for it in the previous session.",
    " It may have been stopped (via the UI, Monitor timeout, or agent teardown \u2014 these leave no transcript marker),",
    " or it may have been running when the previous Claude Code process exited.",
    " Check the output file for partial results before assuming it completed.</note>",
  ].join(""),
  "</task-notification>",
  "</system-reminder>",
  "",
].join("\n");
// The notification the harness delivers when the command `id` finishes, hand-authored to the delivered form: the
// output file named, no note.
function shellDelivered(id: string): string {
  return [
    "<task-notification>",
    `<task-id>${id}</task-id>`,
    `<tool-use-id>${BASH_CALL}</tool-use-id>`,
    "<status>completed</status>",
    '<summary>Background command "ls missing/" completed (exit code 2)</summary>',
    `<output-file>/home/example/project/.tasks/${id}.output</output-file>`,
    "</task-notification>",
  ].join("\n");
}

/** The rows a written session holds right after its background launch's result row: none, one of the three silencers, or the queue row that silences nothing. */
type Inserted = "none" | "delivered row" | "queued attachment" | "TaskStop call" | "queue row";

/** One shell session: the rows inserted after the launch's result row, the task they name, a queued command's origin kind, and the notices the resume queues before the turn's text. */
interface ShellCase {
  readonly name: string;
  readonly inserted: Inserted;
  readonly task: string;
  readonly queuedOrigin: string;
  readonly notices: readonly string[];
}

const NOTIFICATION_ORIGIN = "task-notification";
const ALONE: ShellCase = {
  name: "alone",
  inserted: "none",
  task: SHELL_ID,
  queuedOrigin: NOTIFICATION_ORIGIN,
  notices: [SHELL_UNFINISHED],
};
// A silencer naming the launch's task silences it; one naming another task, a queued command of another origin,
// and the queue row leave the notice standing.
const SILENCER_CASES: readonly ShellCase[] = [
  { ...ALONE, name: "delivered row", inserted: "delivered row", notices: [] },
  { ...ALONE, name: "delivered row of another task", inserted: "delivered row", task: OTHER_ID },
  { ...ALONE, name: "queued attachment", inserted: "queued attachment", notices: [] },
  {
    ...ALONE,
    name: "queued attachment of another task",
    inserted: "queued attachment",
    task: OTHER_ID,
  },
  {
    ...ALONE,
    name: "queued attachment of another origin",
    inserted: "queued attachment",
    queuedOrigin: "example-kind",
  },
  { ...ALONE, name: "TaskStop call", inserted: "TaskStop call", notices: [] },
  { ...ALONE, name: "TaskStop call of another task", inserted: "TaskStop call", task: OTHER_ID },
  { ...ALONE, name: "queue row", inserted: "queue row" },
];

// The full fixture's rows before its compaction with the task id on the first Read's result row and its Bash call
// left as the fixture has it: the field on another tool's result launches no shell command.
function fieldOnReadWritten(home: string): Promise<SessionDocument> {
  return cutSession(home, (rows) => {
    const kept = rows.toSpliced(callRowIndex(rows, "Agent"), 2);
    const at = resultRowIndex(kept, "toolu_001");
    const read = kept[at] as LaunchRow;

    return kept.with(at, {
      ...read,
      toolUseResult: { ...read.toolUseResult, backgroundTaskId: SHELL_ID },
    });
  });
}

// The full fixture's rows before its compaction with its Bash call's result row as the harness writes a
// `run_in_background` call's: the task id in its `toolUseResult`, the launch line as its content; the Agent launch
// kept or removed; the case's rows inserted right after the launch's result row, each built from a row of the
// fixture with the fields the harness writes on it, naming the case's task.
function shellWritten(
  home: string,
  agent: boolean,
  { inserted, task, queuedOrigin }: ShellCase,
): Promise<SessionDocument> {
  return cutSession(home, (rows) => {
    const kept = agent ? rows : rows.toSpliced(callRowIndex(rows, "Agent"), 2);
    const at = resultRowIndex(kept, BASH_CALL);
    const result = kept[at] as LaunchRow;
    const call = kept[callRowIndex(kept, "Bash")] as LaunchRow;
    const chain = omit(result, [
      "message",
      "promptId",
      "sandboxed",
      "sourceToolAssistantUUID",
      "toolUseResult",
    ]);
    const launched = {
      ...result,
      message: {
        ...result.message,
        content: [
          {
            type: "tool_result",
            content: `Command running in background with ID: ${SHELL_ID}`,
            tool_use_id: BASH_CALL,
          },
        ],
      },
      toolUseResult: {
        backgroundTaskId: SHELL_ID,
        command: "ls missing/",
        outputFile: `/home/example/project/.tasks/${SHELL_ID}.output`,
      },
    };
    const delivered = {
      ...chain,
      type: "user",
      uuid: "00000000-0000-4000-8000-0000000000b1",
      message: { role: "user", content: shellDelivered(task) },
      origin: { kind: "task-notification", producer: "session-task" },
      promptSource: "system",
      queueSkipAttachments: true,
      queueTranscriptOnly: true,
      rowSource: "harness",
    };
    const queued = {
      ...chain,
      type: "attachment",
      uuid: "00000000-0000-4000-8000-0000000000b2",
      attachment: {
        type: "queued_command",
        prompt: shellDelivered(task),
        origin: { kind: queuedOrigin },
        isMeta: true,
      },
    };
    const stopCall = {
      ...call,
      uuid: "00000000-0000-4000-8000-0000000000b3",
      message: {
        ...call.message,
        id: "msg_0b3",
        content: [{ type: "tool_use", id: STOP_CALL, name: "TaskStop", input: { task_id: task } }],
      },
    };
    const stopResult = {
      ...result,
      uuid: "00000000-0000-4000-8000-0000000000b4",
      message: {
        role: "user",
        content: [
          { type: "tool_result", content: `Task ${task} stopped.`, tool_use_id: STOP_CALL },
        ],
      },
      toolUseResult: `Task ${task} stopped.`,
    };
    const enqueued = {
      type: "queue-operation",
      operation: "enqueue",
      timestamp: result.timestamp,
      sessionId: result.sessionId,
      content: shellDelivered(SHELL_ID),
    };
    const insertedRows: Record<Inserted, readonly LinkedRow[]> = {
      none: [],
      "delivered row": [delivered],
      "queued attachment": [queued],
      "TaskStop call": [stopCall, stopResult],
      "queue row": [enqueued],
    };

    return [...kept.slice(0, at), launched, ...insertedRows[inserted], ...kept.slice(at + 1)];
  });
}

test(
  "a resume names the background shell command never heard back from, after the agents' notice and before the turn's text; " +
    "a task-notification row, a queued_command of that origin, or a TaskStop call naming the id silences it, a queue-operation row does not; none on a compaction",
  async () => {
    const turn = { type: "user", text: "And now?" } as const;
    const profile = systemTurnsProfile([...CONTEXT_PIECES, PIECES.budget, PIECES.date]);
    // The delivered row's text as every request frames a task notification (GAPS `result-reminders`).
    const framed = (id: string): string =>
      JSON.stringify(
        `${NOTIFICATION_REMINDER_OPENING}${shellDelivered(id)}\n</system-reminder>`,
      ).slice(1, -1);
    await withScratch(async (scratch) => {
      const { placement, fixturePlacement } = placementsUnder(scratch);
      const alone = await shellWritten(join(scratch, "alone"), false, ALONE);
      // Each case's document, the notices expected, and the task whose delivered row the session holds, if any.
      const cases: (readonly [string, SessionDocument, readonly string[], string | undefined])[] = [
        ["alone", alone, ALONE.notices, undefined],
        [
          "beside the agent",
          await shellWritten(join(scratch, "agent"), true, ALONE),
          [UNFINISHED, SHELL_UNFINISHED],
          undefined,
        ],
        [
          "the field on a Read result",
          await fieldOnReadWritten(join(scratch, "read")),
          [],
          undefined,
        ],
      ];
      for (const [index, shellCase] of SILENCER_CASES.entries()) {
        cases.push([
          shellCase.name,
          await shellWritten(join(scratch, `silencer-${index}`), false, shellCase),
          shellCase.notices,
          shellCase.inserted === "delivered row" ? shellCase.task : undefined,
        ]);
      }
      for (const [name, document, notices, delivered] of cases) {
        const values = fixtureValues(fixturePlacement, { date: FULL_SLOTS.date });
        const request = deriveRequest(
          document,
          ownProfile(profile),
          turn,
          fixturePlacement,
          values,
        );
        const message = request.messages?.find((candidate) => texts(candidate).includes(turn.text));
        expect(texts(message), name).toEqual([
          expect.stringMatching(ATTRIBUTION_OPENING),
          ...notices,
          turn.text,
        ]);
        expect(
          message?.parts.slice(1, -1).map((part) => part.origin),
          name,
        ).toEqual(
          notices.map((notice) => ({
            from: "injected",
            kind: notice === UNFINISHED ? "agents-unfinished" : "shell-unfinished",
          })),
        );
        // A delivered row goes out framed once and nowhere else, whichever task it names; the silencers leave no
        // stopped status anywhere in the request, and the agents' notice says failed, not stopped.
        const wire = JSON.stringify(request.messages);
        const shells = notices.filter((notice) => notice === SHELL_UNFINISHED).length;
        expect(wire, name).toIncludeRepeated("<status>stopped</status>", shells);
        for (const id of [SHELL_ID, OTHER_ID]) {
          expect(wire, `${name}, ${id}`).toIncludeRepeated(framed(id), delivered === id ? 1 : 0);
        }
      }

      // Where the placement lacks the session's CLAUDE.md the re-read notice stands, and the notice follows it.
      const values = fixtureValues(placement, { date: FULL_SLOTS.date });
      const reread = deriveRequest(alone, ownProfile(profile), turn, placement, values);
      expect(turnTexts(reread)).toEqual([
        expect.stringMatching(REREAD_OPENING),
        expect.stringMatching(ATTRIBUTION_OPENING),
        SHELL_UNFINISHED,
        turn.text,
      ]);

      const compaction = deriveRequest(
        alone,
        ownProfile(profile),
        { type: "compact" },
        fixturePlacement,
        values,
      );
      expect(JSON.stringify(compaction.messages)).not.toContain("[SYSTEM NOTIFICATION");
    });
  },
);

// A call the conversation's last response made with no result row (GAPS `dangling-call`), measured in the fence at
// 2.1.358 on hand-authored sessions cut from the full fixture: the resume keeps the call and answers it with its own
// error result, which a user turn then meets as `dangling-user-turn` says and a compaction's prompt joins; the
// result row present answers as before; a call a response follows, one under a stop row, and one a compaction kept
// without its result are stripped, and a synthetic row's tool_result is no call.
test("a call the last response made with no result row: the resume answers it with the interrupted result before the next turn; a present result row answers as before; a call a response, a stop row, or a boundary follows is stripped", async () => {
  const turn = { type: "user", text: "And now?" } as const;
  const profile = systemTurnsProfile([...CONTEXT_PIECES, PIECES.budget, PIECES.date]);
  await withScratch(async (scratch) => {
    const { fixturePlacement } = placementsUnder(scratch);
    const values = fixtureValues(fixturePlacement, { date: FULL_SLOTS.date });
    const under = (
      name: string,
      cut: (rows: readonly LaunchRow[]) => readonly LaunchRow[],
    ): Promise<SessionDocument> => cutSession(join(scratch, name), cut);
    const agent = await under("agent", (rows) => rows.slice(0, callRowIndex(rows, "Agent") + 1));
    const bash = await under("bash", (rows) => rows.slice(0, callRowIndex(rows, "Bash") + 1));
    const answered = await under("answered", (rows) =>
      rows.slice(0, resultRowIndex(rows, "toolu_003") + 1),
    );
    const earlier = await under("earlier", (rows) =>
      rows.toSpliced(resultRowIndex(rows, "toolu_001"), 1),
    );
    const derive = (document: SessionDocument, asked: Turn = turn): Request =>
      deriveRequest(document, ownProfile(profile), asked, fixturePlacement, values);

    const ending: readonly (readonly [string, SessionDocument, string, string])[] = [
      ["Agent", agent, "toolu_004", "Agent"],
      ["Bash", bash, "toolu_003", "Bash"],
    ];
    for (const [name, document, id, tool] of ending) {
      const request = derive(document);
      const messages = request.messages ?? [];
      expect(wireRoles(request).slice(-5), name).toEqual([
        "assistant",
        "user",
        "assistant",
        "user",
        "system",
      ]);
      expect(
        messages
          .at(-5)
          ?.parts.map((part) => (part.type === "tool_call" ? [part.name, part.id] : part.type)),
        name,
      ).toEqual([[tool, id]]);
      expect(messages.at(-4), name).toMatchObject({
        role: "user",
        origin: { from: "injected", kind: "interrupted-result" },
        parts: [{ type: "tool_result", call_id: id, is_error: true }],
      });
      expect(resultContent(messages.at(-4)), name).toBe(INTERRUPTED_RESULT);
      expect(texts(messages.at(-3)), name).toEqual([NO_RESPONSE]);
      expect(turnTexts(request).at(-1), name).toBe(turn.text);
      // No launch result row, so no background agent to announce (GAPS `resume-announcements`).
      expect(JSON.stringify(messages), name).not.toContain("<task-notification>");
    }

    const compaction = derive(agent, { type: "compact" });
    const joined = compaction.messages?.findLast((message) =>
      message.parts.some((part) => part.type === "tool_result"),
    );
    expect(JSON.stringify(compaction.messages)).not.toContain(NO_RESPONSE);
    expect(joined?.parts.map((part) => part.type)).toEqual(["tool_result", "text"]);
    expect(resultContent(joined)).toBe(INTERRUPTED_RESULT);
    expect(texts(joined)[0]).toStartWith("CRITICAL: Respond with TEXT ONLY.");

    const before = derive(answered);
    expect(JSON.stringify(before.messages)).not.toContain(INTERRUPTED_RESULT);
    expect(wireRoles(before).slice(-4)).toEqual(["user", "assistant", "user", "system"]);
    expect(before.messages?.at(-4)).toMatchObject({
      parts: [{ type: "tool_result", call_id: "toolu_003", is_error: true }],
    });
    expect(resultContent(before.messages?.at(-4))).toBe(
      "Exit code 2\nls: cannot access 'missing/': No such file or directory",
    );
    expect(texts(before.messages?.at(-3))).toEqual([NO_RESPONSE]);

    const stripped = derive(earlier);
    expect(JSON.stringify(stripped.messages)).not.toContain(INTERRUPTED_RESULT);
    expect(JSON.stringify(stripped.messages)).not.toContain("toolu_001");

    // A stop row after the call is unmeasured: the call stays stripped, as before.
    const stopped = derive(
      withSteps(agent, [
        ...rootTrajectory(agent.trajectory).steps,
        attachmentStep("stop-row", UNCOMMITTED_STOP),
      ]),
    );
    expect(JSON.stringify(stopped.messages)).not.toContain(INTERRUPTED_RESULT);
    expect(JSON.stringify(stopped.messages)).not.toContain("toolu_004");

    // The harness's own compaction kept the call's row and not its result's: the result row exists, so the call
    // is not unanswered, and the boundary's cut strips it as before.
    const { rows: all, boundary } = await fullRowsAtBoundary<LaunchRow>();
    const callUuid = [all[callRowIndex(all, "Agent")]?.uuid];
    const preserving = updateInUnsafe(
      all.slice(0, boundary + 2),
      [boundary, "compactMetadata", "preservedMessages"],
      (preserved: Record<string, unknown>) => ({
        ...preserved,
        uuids: callUuid,
        allUuids: callUuid,
      }),
    ) as LaunchRow[];
    const keptPath = sessionPath(join(scratch, "kept"), WORKSPACE, SESSION_ID);
    await writeRows(keptPath, preserving);
    const kept = derive(await readSession(keptPath));
    expect(JSON.stringify(kept.messages)).not.toContain(INTERRUPTED_RESULT);
    expect(JSON.stringify(kept.messages)).not.toContain("toolu_004");

    // The harness's own row opening with a tool_result block (GAPS `synthetic-row`) made no call: its text goes
    // out as the response it is, and nothing is answered.
    const ownPath = sessionPath(join(scratch, "own"), WORKSPACE, OWN_ROWS_SESSION_ID);
    await writeRows(ownPath, await ownRowsWithResultOpener());
    const synthetic = derive(await readSession(ownPath));
    expect(texts(synthetic.messages?.findLast((message) => message.role === "assistant"))).toEqual([
      "done",
    ]);
    expect(JSON.stringify(synthetic.messages)).not.toContain(INTERRUPTED_RESULT);
    expect(
      synthetic.messages?.filter(
        (message) =>
          message.role === "user" && message.parts.some((part) => part.type === "tool_result"),
      ),
    ).toEqual([]);
  });
});
