// The claude-code walk's cases over the rows a step's retained records restore: a result row shared by several
// calls and the record that holds it, a tail (a turn written back into a result row's blocks) and its place among the
// rows, a notice going back among the step before's rows, the harness's own response row and the kind it holds, and
// the values the rows give back as given. Most cases write the document through the production writer and read it
// back, a few read the walk alone; the case machinery is ../harness/refusal-cases.ts, the tables refusals.test.ts.

import { expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";
import { omit } from "es-toolkit";
import type {
  Action,
  AtifTrajectory,
  ContentPart,
  Step,
} from "../../../../src/atif/document/records.ts";
import { readSession } from "../../../../src/harnesses/claude-code/session/read.ts";
import {
  blockIdentities,
  blockOfPart,
  identityBlocksOf,
  injectedKindOf,
} from "../../../../src/harnesses/claude-code/store/parts.ts";
import { ABOVE_OUTPUT } from "../../../../src/harnesses/claude-code/walk/reasons.ts";
import { unsupportedFields } from "../../../../src/harnesses/claude-code/walk/walk.ts";
import type { SessionDocument } from "../../../../src/harnesses/contract/records/records.ts";
import type { JsonObject } from "../../../../src/shared/json.ts";
import { expectOnePass } from "../../../helpers/contract/one-pass.ts";
import { placedAt } from "../../../helpers/contract/placement.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { withoutNamespace } from "../../census/record-contract.ts";
import {
  OWN_ROWS_SESSION,
  oneBlockSession,
  profile,
  SEVERAL_BLOCK_SESSION,
  stepsOf,
  WORKSPACE,
  withScratch,
  writeChecked,
  writeUnder,
} from "../harness/fixtures.ts";
import {
  boundaryRow,
  callsSession,
  cutShortRows,
  expectWrittenByteEqual,
  namingAfterResults,
  noticeRow,
  type ResultRowSpec,
  sessionPath,
  shapeRow,
  summaryRow,
  textRow,
  twoCallSession,
  uuidAt,
  withBlocks,
} from "../harness/hand-built.ts";
import {
  AUDIO,
  BYTES,
  type Case,
  DIGEST,
  type Edit,
  entriesOf,
  expectOwnRow,
  expectRefusal,
  expectRefused,
  extensionsOf,
  fixture,
  NS,
  recordOf,
  recordPath,
  stepOf,
  tailPath,
  walkPaths,
  withAction,
  withArguments,
  withEntry,
  withHeader,
  withPart,
  withRecord,
  withRow,
  withSplitSummary,
  withStep,
  withTrajectory,
} from "../harness/refusal-cases.ts";

setDefaultTimeout(STORE_CAP);

/** The several-block document and its one-result control, read from the hand-authored home. */
async function pair(home: string): Promise<{ several: SessionDocument; control: SessionDocument }> {
  return {
    several: await readSession(SEVERAL_BLOCK_SESSION),
    control: await readSession(await oneBlockSession(home)),
  };
}

// The one-pass contract over the document: nothing named under a record refused whole, and the reduced walks clean.
function onePass(document: SessionDocument, label: string): void {
  expectOnePass(
    (trajectory) => unsupportedFields(trajectory, WORKSPACE, document.blobs),
    document.trajectory,
    label,
  );
}

async function writtenBack(document: SessionDocument, home: string): Promise<SessionDocument> {
  const written = await writeChecked(document, profile(), placedAt(home, WORKSPACE));

  return readSession(written.paths[0] ?? "");
}

// The writer lays rows out by line, so a call's row moved past the shared result row would put an answer before
// its question; the row's record goes whole for any call the row holds, as a one-result row's own goes.
test("a held call's row moved past the shared result row refuses the row's record, as a one-result row's own record refuses", async () => {
  await withScratch(async (home) => {
    const shared = await twoCallSession(join(home, "shared"), true);
    const moved = withStep(shared, 1, (step) =>
      withRecord(
        step,
        withEntry(recordOf(step), (entry) => ({ ...entry, line: 9 }), 1),
      ),
    );
    expect(walkPaths(moved)).toEqual([recordPath("steps[1].actions[0]")]);

    const control = await twoCallSession(join(home, "control"), false);
    const movedControl = withStep(control, 1, (step) =>
      withRecord(
        step,
        withEntry(recordOf(step), (entry) => ({ ...entry, line: 9 }), 1),
      ),
    );
    expect(walkPaths(movedControl)).toEqual([recordPath("steps[1].actions[1]")]);
  });
});

// One row carries one time, so a result sharing it cannot keep an end of its own.
test("a result sharing a row keeps the row's end: an end apart from the holder's is refused by its path, where a one-result row keeps the end it is given", async () => {
  await withScratch(async (home) => {
    const { several, control } = await pair(home);
    const later = "2026-03-04T09:10:02.100Z";
    const edited = withStep(several, 1, (step) =>
      withAction(step, 1, (action) => ({ ...action, end_time: later })),
    );
    expect(walkPaths(edited)).toEqual(["steps[1].actions[1].end_time"]);

    // The row's own time is the step's end too, so the control moves both, as any edit of a last result's end does.
    const editedControl = withStep(control, 1, (step) => ({
      ...withAction(step, 1, (action) => ({ ...action, end_time: later })),
      end_time: later,
    }));
    expect(walkPaths(editedControl)).toEqual([]);
    const back = await writtenBack(editedControl, join(home, "written"));
    expect(stepsOf(back)[1]?.actions?.[1]?.end_time).toBe(later);
  });
});

// The turn read from a row's trailing blocks starts when the row does and reads with the row's marks; an edit to
// either cannot ride in the row, so the tail goes and the turn writes as a row of its own.
test("a tail whose turn's source or start left the row is refused as a tail, where a one-result row's own turn keeps its start", async () => {
  await withScratch(async (home) => {
    const { several, control } = await pair(home);
    const later = "2026-03-04T09:10:04.500Z";
    expect(walkPaths(withStep(several, 3, (step) => ({ ...step, source: "system" })))).toEqual([
      tailPath(3),
    ]);
    expect(walkPaths(withStep(several, 3, (step) => ({ ...step, start_time: later })))).toEqual([
      tailPath(3),
    ]);

    const editedControl = withStep(control, 3, (step) => ({ ...step, start_time: later }));
    expect(walkPaths(editedControl)).toEqual([]);
    const back = await writtenBack(editedControl, join(home, "written"));
    expect(stepsOf(back)[3]?.start_time).toBe(later);
  });
});

// A tail with nothing left to write would vanish from the row and the document; the tail goes instead.
test("a tail emptied, as given or by its parts' refusals, is refused as a tail, where a one-result row's own turn stands", async () => {
  await withScratch(async (home) => {
    const { several, control } = await pair(home);
    expect(walkPaths(withStep(several, 3, (step) => ({ ...step, content: undefined })))).toEqual([
      tailPath(3),
    ]);
    expect(walkPaths(withStep(several, 3, (step) => ({ ...step, content: [AUDIO] })))).toEqual([
      "steps[3].content[0]",
      tailPath(3),
    ]);

    const emptiedControl = withStep(control, 3, (step) => ({ ...step, content: undefined }));
    expect(walkPaths(emptiedControl)).toEqual([]);
    const back = await writtenBack(emptiedControl, join(home, "written"));
    expect(stepsOf(back)).toHaveLength(stepsOf(control).length);
  });
});

// The row carries its tail's blocks at its own place in the file; a turn moved past a response, a compaction, or
// another turn would read back before it.
test("a tail moved past a response, or with a turn put between it and its row, is refused as a tail", async () => {
  const several = await readSession(SEVERAL_BLOCK_SESSION);
  const [main, ...rest] = several.trajectory.trajectories;
  const tail = main?.steps[3];
  if (main === undefined || tail === undefined)
    throw new Error("the fixture carries the tail turn");

  const reordered = (steps: Step[]): SessionDocument => ({
    ...several,
    trajectory: { ...several.trajectory, trajectories: [{ ...main, steps }, ...rest] },
  });
  const past = reordered([...main.steps.slice(0, 3), ...main.steps.slice(4), tail]);
  expect(walkPaths(past)).toEqual([tailPath(4)]);

  const prompt: Step = { source: "user", content: [{ type: "text", text: "Also this." }] };
  const between = reordered([...main.steps.slice(0, 3), prompt, ...main.steps.slice(3)]);
  expect(walkPaths(between)).toEqual([tailPath(4)]);
});

// A row carries one turn's blocks after its results: a second turn naming the row stands past the first, a turn,
// and a tool_result among a tail's blocks would read as a misplaced result.
test("a second turn naming one row as its tail stands past the first, and a tool_result among a tail's blocks is refused by its path", async () => {
  const several = await readSession(SEVERAL_BLOCK_SESSION);
  const [main, ...rest] = several.trajectory.trajectories;
  const tail = main?.steps[3];
  if (main === undefined || tail === undefined)
    throw new Error("the fixture carries the tail turn");

  const twice: SessionDocument = {
    ...several,
    trajectory: {
      ...several.trajectory,
      trajectories: [
        { ...main, steps: [...main.steps.slice(0, 4), tail, ...main.steps.slice(4)] },
        ...rest,
      ],
    },
  };
  expect(walkPaths(twice)).toEqual([tailPath(4)]);

  const resultPart: ContentPart = {
    type: "data",
    data: { type: "tool_result", tool_use_id: "toolu_403", content: "x" },
  };
  const withResult = withStep(several, 3, (step) => ({
    ...step,
    content: [...(step.content ?? []), resultPart],
  }));
  expect(walkPaths(withResult)).toEqual(["steps[3].content[1]"]);
});

// A call's result has one place among the step's rows: its own record's, else the first later block naming it. A
// block naming a call placed already (by its own record, by a block before it in the row, or by another record's
// row) would be written over or dropped with its fields, and so would a block naming no answered call of the
// step: either sends the holder's record whole.
test("a record whose later block names a call placed already, by its own record, by a block before it, or by another record's row, or no answered call of the step, goes whole, where the shared row holding both stands", async () => {
  await withScratch(async (home) => {
    const [a, b, c] = ["toolu_a", "toolu_b", "toolu_c"];
    const control = await twoCallSession(join(home, "control"), false);
    const owned = withStep(control, 1, (step) => namingAfterResults(step, 0, b));
    expect(walkPaths(owned)).toEqual([recordPath("steps[1].actions[0]")]);

    const shared = await twoCallSession(join(home, "shared"), true);
    expect(walkPaths(shared)).toEqual([]);
    const twice = withStep(shared, 1, (step) =>
      namingAfterResults(step, 0, b, { cache_control: { type: "ephemeral" } }),
    );
    expect(walkPaths(twice)).toEqual([recordPath("steps[1].actions[0]")]);
    onePass(twice, "a call named twice in one row");

    // A later result block naming no call at all is a result the row cannot place, not a block of another kind.
    const unnamed = withStep(shared, 1, (step) =>
      withAction(step, 0, (action) =>
        withRecord(
          action,
          withRow(recordOf(action), (row) =>
            withBlocks(row, (blocks) => [
              ...blocks,
              { type: "tool_result", cache_control: { type: "ephemeral" } },
            ]),
          ),
        ),
      ),
    );
    expect(walkPaths(unnamed)).toEqual([recordPath("steps[1].actions[0]")]);
    onePass(unnamed, "a later result naming no call");

    // The reader refuses a row whose result stands past a block of another kind, so a record with one cannot be
    // written back as it is: the writer would hoist the result ahead of the block.
    const late = withStep(shared, 1, (step) =>
      withAction(step, 0, (action) =>
        withRecord(
          action,
          withRow(recordOf(action), (row) =>
            withBlocks(row, (blocks) => [
              blocks[0] as JsonObject,
              { type: "text" },
              blocks[1] as JsonObject,
            ]),
          ),
        ),
      ),
    );
    expect(walkPaths(late)).toEqual([recordPath("steps[1].actions[0]")]);
    onePass(late, "a later result past a text block");

    // A record refused for a fault of its own frees the call it owned: the valid shared record naming that call
    // keeps it, and the stray's record alone goes.
    const first = stepsOf(control)[1]?.actions?.[0]?.end_time;
    const partner = withStep(control, 1, (step) => ({
      ...withAction(
        namingAfterResults(namingAfterResults(step, 0, b), 1, "toolu_999"),
        1,
        (action) => ({ ...action, end_time: first }),
      ),
      end_time: first,
    }));
    expect(walkPaths(partner)).toEqual([recordPath("steps[1].actions[1]")]);
    onePass(partner, "a stray beside a valid shared record");

    // A record naming its own call again is at fault itself, so a valid shared partner naming that call keeps it;
    // the held call's end and the response's end follow the row that holds it.
    const second = stepsOf(control)[1]?.actions?.[1]?.end_time;
    const selfTwice = withStep(control, 1, (step) => ({
      ...withAction(namingAfterResults(namingAfterResults(step, 0, a), 1, a), 0, (action) => ({
        ...action,
        end_time: second,
      })),
      end_time: second,
    }));
    expect(walkPaths(selfTwice)).toEqual([recordPath("steps[1].actions[0]")]);
    onePass(selfTwice, "a record naming its own call again beside a partner naming it");
    const mirror = withStep(control, 1, (step) => ({
      ...withAction(namingAfterResults(namingAfterResults(step, 0, b), 1, b), 1, (action) => ({
        ...action,
        end_time: first,
      })),
      end_time: first,
    }));
    expect(walkPaths(mirror)).toEqual([recordPath("steps[1].actions[1]")]);
    onePass(mirror, "a partner naming a call whose record names it again");

    // The line rule reads the head run alone, so a late result reports as late, whatever its call row's line.
    const lateMoved = withStep(late, 1, (step) =>
      withRecord(
        step,
        withEntry(recordOf(step), (entry) => ({ ...entry, line: 9 }), 1),
      ),
    );
    expect(walkPaths(lateMoved)).toEqual([recordPath("steps[1].actions[0]")]);

    const three = await callsSession(
      join(home, "three"),
      [a, b, c],
      [{ ids: [a, c] }, { ids: [b] }],
    );
    expect(walkPaths(three)).toEqual([]);
    const across = withStep(three, 1, (step) => namingAfterResults(step, 1, c));
    expect(walkPaths(across)).toEqual([recordPath("steps[1].actions[1]")]);
    onePass(across, "a call named by two records' rows");

    const dropped = withStep(shared, 1, (step) => ({
      ...step,
      content: (step.content ?? []).filter(
        (part) => part.type !== "action" || part.action_id !== "toolu_b",
      ),
      actions: (step.actions ?? []).filter((action) => action.action_id !== "toolu_b"),
    }));
    expect(walkPaths(dropped)).toEqual([recordPath("steps[1].actions[0]")]);
  });
});

// A record the plan refuses leaves it whole: its row is held for no tail and its results are timed as fresh ones,
// on the first pass as on the second, so nothing stands on the first pass that the second would refuse.
test("a refused shared record holds its row for no tail and times no result: the tail naming the row goes with it, and nothing else does", async () => {
  const several = await readSession(SEVERAL_BLOCK_SESSION);
  const stray = (step: Step): Step => namingAfterResults(step, 0, "toolu_999");
  const main = withStep(several, 2, stray);
  expect(walkPaths(main)).toEqual([recordPath("steps[2].actions[0]"), tailPath(3)]);
  onePass(main, "a stray block on the tail's row");

  // The sidechain's record holds the first and third results and a stray; the second writes fresh, at an end of
  // its own, the response's. With the refused record still in the plan the second result would sit last and the
  // end would stand, where the plan without it puts the third result last, at its own earlier end.
  const [, response, after] = several.trajectory.trajectories[1]?.steps ?? [];
  const later = after?.start_time;
  if (response === undefined || later === undefined)
    throw new Error("the sidechain carries a step after its response");
  const sidechain = withStep(
    several,
    1,
    (step) => ({
      ...withAction(
        withAction(step, 0, (action) =>
          withRecord(
            action,
            withRow(recordOf(action), (row) =>
              withBlocks(row, (blocks) => [
                blocks[0] as JsonObject,
                blocks[2] as JsonObject,
                { tool_use_id: "toolu_999", type: "tool_result" },
              ]),
            ),
          ),
        ),
        1,
        (action) => ({ ...action, end_time: later }),
      ),
      end_time: later,
    }),
    1,
  );
  expect(walkPaths(sidechain)).toEqual([
    `trajectories[1].${recordPath("steps[1].actions[0]")}`,
    "trajectories[1].steps[1].end_time",
  ]);
  onePass(sidechain, "a stray block on the three-result row");
});

// A result without an end writes at the time of the result before it, else the step's start, and a result sharing
// its row keeps that time, the row's; the rule holds the result to the time the row is written at, not to an end
// the holder never named.
test("a result sharing a row whose holder names no end keeps the time the row is written at, the step's start, where the one-result control keeps its own end", async () => {
  await withScratch(async (home) => {
    const shared = await twoCallSession(join(home, "shared"), true);
    const start = stepsOf(shared)[1]?.start_time;
    const untimed = (document: SessionDocument, end: string | undefined): SessionDocument =>
      withStep(document, 1, (step) => ({
        ...withAction(
          withAction(step, 0, (action) => omit(action, ["end_time"])),
          1,
          (action) => ({ ...action, end_time: end }),
        ),
        end_time: end,
      }));
    const atStart = untimed(shared, start);
    expect(walkPaths(atStart)).toEqual([]);
    const back = await writtenBack(atStart, join(home, "written"));
    expect([
      ...(stepsOf(back)[1]?.actions ?? []).map((action) => action.end_time),
      stepsOf(back)[1]?.end_time,
    ]).toEqual([start, start, start]);

    const control = await twoCallSession(join(home, "control"), false);
    const own = stepsOf(control)[1]?.actions?.[1]?.end_time;
    const controlUntimed = untimed(control, own);
    expect(walkPaths(controlUntimed)).toEqual([]);
    const controlBack = await writtenBack(controlUntimed, join(home, "control-written"));
    expect(stepsOf(controlBack)[1]?.actions?.map((action) => action.end_time)).toEqual([
      start,
      own,
    ]);
  });
});

// The rows carry their tails in the file's order: a turn naming a row before one whose tail a turn took already
// would read back before that turn.
test("a tail naming a result row before one whose tail a turn took already is refused as a tail, where the tails in the rows' order stand", async () => {
  await withScratch(async (home) => {
    const [a, b] = ["toolu_a", "toolu_b"];
    const tailed = await callsSession(
      join(home, "tailed"),
      [a, b],
      [a, b].map((id) => ({ ids: [id], after: [{ type: "text", text: `After ${id}.` }] })),
    );
    const texts = (document: SessionDocument) =>
      stepsOf(document).map((step) =>
        step.content?.map((part) => part.type === "text" && part.text),
      );
    expect(walkPaths(tailed)).toEqual([]);
    const back = await writtenBack(tailed, join(home, "written"));
    expect(texts(back)).toEqual(texts(tailed));

    const swapTails = (document: SessionDocument): SessionDocument =>
      withTrajectory(document, 0, (entry) => ({
        ...entry,
        steps: [...entry.steps.slice(0, 2), ...entry.steps.slice(2).toReversed()],
      }));
    const swapped = swapTails(tailed);
    expect(walkPaths(swapped)).toEqual([tailPath(3)]);
    onePass(swapped, "tails in the other order");

    // Two rows at one line and one time are ordered as the writer breaks the tie, by call order, and their tails
    // are held to that order too.
    const steps = stepsOf(tailed);
    const at = steps[2]?.start_time;
    const firstAction = steps[1]?.actions?.[0];
    const line = firstAction === undefined ? undefined : entriesOf(recordOf(firstAction))[0]?.line;
    if (at === undefined || typeof line !== "number")
      throw new Error("the first tail has a start and a line");
    const tied = withStep(
      withStep(tailed, 3, (step) => ({ ...step, start_time: at })),
      1,
      (step) => ({
        ...withAction(step, 1, (action) => ({
          ...withRecord(
            action,
            withRow(
              withEntry(recordOf(action), (entry) => ({ ...entry, line })),
              (row) => ({ ...row, timestamp: at }),
            ),
          ),
          end_time: at,
        })),
        end_time: at,
      }),
    );
    expect(walkPaths(tied)).toEqual([]);
    const tiedBack = await writtenBack(tied, join(home, "tied"));
    expect(texts(tiedBack)).toEqual(texts(tailed));
    const tiedSwapped = swapTails(tied);
    expect(walkPaths(tiedSwapped)).toEqual([tailPath(3)]);
    onePass(tiedSwapped, "tied tails in the other order");
  });
});

// The reader folds a response's results into its step, so a notice the file held among those rows reads as the
// step after the response, or after the tail read from a result row before it; the writer puts it back where the
// file had it, so the response's span of rows stays open across its tails (which write no row of their own), and a
// side row before the notice stays before the one at the next result row, the last shape the header reads.
test("a notice between a result row with a tail and the response's next result row writes back to its line, with the shape rows around it in order, as without the tail", async () => {
  await withScratch(async (home) => {
    const [a, b] = ["toolu_a", "toolu_b"];
    const rows = (tail: boolean): ResultRowSpec[] => [
      { ids: [a], after: tail ? [{ type: "text", text: "After a." }] : [] },
      {
        ids: [b],
        before: [
          shapeRow("First prompt.", "2026-03-04T09:00:02.200Z"),
          noticeRow(uuidAt(9), "2026-03-04T09:00:02.500Z", "between"),
          shapeRow("Second prompt.", "2026-03-04T09:00:02.800Z"),
        ],
      },
    ];
    for (const [dir, tail] of [
      ["control", false],
      ["tailed", true],
    ] as const) {
      const session = await callsSession(join(home, dir), [a, b], rows(tail));
      expect(session.trajectory.trajectories[0]?.trajectory.agent.system_instructions).toBe(
        "Second prompt.",
      );
      expect(walkPaths(session)).toEqual([]);
      await expectWrittenByteEqual(session, sessionPath(join(home, dir)), join(home, `${dir}-out`));
    }
  });
});

// A notice the file held between a call row and its result row reads after the response, before the tail the
// result row's trailing blocks read as; it goes back to its line on write, between none of the response's result
// rows and the turns after them, so the row stays open for its tail.
test("a notice between a call row and its result row with a tail leaves the row open for the tail: the session walks clean and writes back byte for byte, as without the tail", async () => {
  await withScratch(async (home) => {
    for (const [dir, tail] of [
      ["control", false],
      ["tailed", true],
    ] as const) {
      const session = await callsSession(
        join(home, dir),
        ["toolu_a"],
        [
          {
            ids: ["toolu_a"],
            before: [noticeRow(uuidAt(9), "2026-03-04T09:00:01.500Z", "between")],
            after: tail ? [{ type: "text", text: "After a." }] : [],
          },
        ],
      );
      expect(stepsOf(session).map((step) => step.source)).toEqual(
        tail ? ["user", "agent", "system", "user"] : ["user", "agent", "system"],
      );
      expect(walkPaths(session)).toEqual([]);
      await expectWrittenByteEqual(session, sessionPath(join(home, dir)), join(home, `${dir}-out`));
    }
  });
});

// A fresh turn (no record) emits a row at the end of the rows before it, so it closes the response's span: a notice
// after it in the document cannot go back among the response's rows, and the last shape the header reads changes
// with it. The walk reads the rows by the writer's own emission rule, so it names the header field on pass one
// where the written file would change it in silence, and the reduced document reads back in step order. A tail the
// walk refuses makes the same fresh turn of its step.
test("a fresh turn between a response and a notice closes the response's span, as the writer does: the header's shape is named on pass one and the steps read back in order", async () => {
  await withScratch(async (home) => {
    const [a, b] = ["toolu_a", "toolu_b"];
    const shaped = (ids: readonly string[], spec: Partial<ResultRowSpec>): ResultRowSpec => ({
      ids,
      ...spec,
      before: [
        shapeRow("First prompt.", "2026-03-04T09:00:01.200Z"),
        noticeRow(uuidAt(9), "2026-03-04T09:00:01.500Z", "between"),
        shapeRow("Second prompt.", "2026-03-04T09:00:01.800Z"),
      ],
    });
    const fresh: Step = { source: "user", content: [{ type: "text", text: "Also this." }] };
    const inserted = (document: SessionDocument, at: number, step: Step): SessionDocument =>
      withTrajectory(document, 0, (entry) => ({
        ...entry,
        steps: [...entry.steps.slice(0, at), step, ...entry.steps.slice(at)],
      }));
    const instructionsOf = (document: SessionDocument) =>
      document.trajectory.trajectories[0]?.trajectory.agent.system_instructions;
    const readBack = async (document: SessionDocument, dir: string) => {
      const back = await writtenBack(document, join(home, dir));

      return {
        sources: stepsOf(back).map((step) => step.source),
        instructions: instructionsOf(back),
      };
    };

    const session = await callsSession(join(home, "fresh"), [a], [shaped([a], {})]);
    expect(instructionsOf(session)).toBe("Second prompt.");
    const edited = inserted(session, 2, fresh);
    expect(walkPaths(edited)).toEqual(["agent.system_instructions"]);
    onePass(edited, "a fresh turn before a notice");
    const reduced = withHeader(edited, (header) => ({
      ...header,
      agent: omit(header.agent, ["system_instructions"]),
    }));
    expect(await readBack(reduced, "fresh-out")).toEqual({
      sources: ["user", "agent", "user", "system"],
      instructions: "First prompt.",
    });

    const tailed = await callsSession(
      join(home, "tailed"),
      [a, b],
      [{ ids: [a], after: [{ type: "text", text: "After a." }] }, shaped([b], {})],
    );
    expect(walkPaths(tailed)).toEqual([]);
    const refusedTail = withStep(tailed, 2, (step) => ({
      ...step,
      start_time: "2026-03-04T09:00:02.250Z",
    }));
    expect(walkPaths(refusedTail)).toEqual([tailPath(2), "agent.system_instructions"]);
    onePass(refusedTail, "a refused tail before a notice");
    const reducedTail = withHeader(
      withStep(refusedTail, 2, (step) => ({ ...step, extensions: undefined })),
      (header) => ({ ...header, agent: omit(header.agent, ["system_instructions"]) }),
    );
    expect(await readBack(reducedTail, "tailed-out")).toEqual({
      sources: ["user", "agent", "user", "system"],
      instructions: "First prompt.",
    });
  });
});

// The cursors a tail leaves (the row it took, the rank it closed to) belong to the span it took them in: a later
// span, a second response's rows or a compaction's boundary and summary, starts with none, so a notice going back
// among its rows is judged against that span alone, whatever lines the records put the earlier rows at.
test("a notice going back among a later span's rows is judged by that span alone, after a tail took a row whose record puts it past the notice", async () => {
  await withScratch(async (home) => {
    const tailed: ResultRowSpec = { ids: ["toolu_a"], after: [{ type: "text", text: "After a." }] };
    const notice = noticeRow(uuidAt(9), "2026-03-04T09:00:03.500Z", "between");
    const spans = {
      response: [
        textRow("msg_two", 0, "First.", uuidAt(7), "2026-03-04T09:00:03.000Z"),
        notice,
        textRow("msg_two", 1, "Second.", uuidAt(8), "2026-03-04T09:00:04.000Z"),
      ],
      compaction: [
        boundaryRow(uuidAt(7), "2026-03-04T09:00:03.000Z"),
        notice,
        summaryRow(uuidAt(8), "2026-03-04T09:00:04.000Z", "What was said so far."),
      ],
    };
    for (const [name, after] of Object.entries(spans)) {
      const session = await callsSession(join(home, name), ["toolu_a"], [tailed], after);
      const sources = stepsOf(session).map((step) => step.source);
      expect(sources).toEqual([
        "user",
        "agent",
        "user",
        name === "response" ? "agent" : "system",
        "system",
      ]);
      expect(walkPaths(session)).toEqual([]);
      const past = withStep(session, 1, (step) =>
        withAction(step, 0, (action) =>
          withRecord(
            action,
            withEntry(recordOf(action), (entry) => ({ ...entry, line: 9 })),
          ),
        ),
      );
      expect(walkPaths(past)).toEqual([]);
      const back = await writtenBack(past, join(home, `${name}-out`));
      expect(stepsOf(back).map((step) => step.source)).toEqual(sources);
    }
  });
});

// Under an edit beside the output (the input), a cut-short response's rows each keep their output_tokens 0 and
// their own thinking count, the step's output and reasoning being the response's reading (its final row's), and
// take the step's input fields; the written rows read back with the edit and the same counts. Reasoning above the
// output it must stand inside is refused by its path: a document saying so would read back with the output raised
// to it.
test("an edit beside a cut-short response's output keeps the row's zero, and reasoning above the output is refused by path", async () => {
  await withScratch(async (home) => {
    const session = await callsSession(
      home,
      ["toolu_a"],
      [{ ids: ["toolu_a"] }],
      cutShortRows([uuidAt(7), uuidAt(8)], "2026-03-04T09:00:03.000Z"),
    );
    const last = stepsOf(session).length - 1;
    // The reading is the final row's: input 1 beside 3 cached reads as 4; an input edit to 6 writes the step's input
    // fields onto every row, the uncached 3 beside the step's 3 cached reads.
    const metrics = {
      input_tokens: 6,
      output_tokens: 9,
      cache_read_tokens: 3,
      reasoning_tokens: 9,
      response_id: "msg_cut",
    };
    const edited = withStep(session, last, (step) => ({ ...step, metrics }));

    expect(unsupportedFields(edited.trajectory, WORKSPACE, edited.blobs)).toEqual([]);
    const back = await writtenBack(edited, join(home, "out"));
    const step = stepsOf(back)[last];
    expect(step?.metrics).toEqual(metrics);
    const rows = entriesOf(recordOf(step as Step)).map((entry) => entry.row as JsonObject);
    expect(rows.map((row) => (row.message as JsonObject).usage)).toEqual([
      {
        input_tokens: 3,
        cache_read_input_tokens: 3,
        output_tokens: 0,
        output_tokens_details: { thinking_tokens: 4 },
      },
      {
        input_tokens: 3,
        cache_read_input_tokens: 3,
        output_tokens: 0,
        output_tokens_details: { thinking_tokens: 9 },
      },
    ]);

    // An edit of the output alone leaves each row's own input and cache where the step's are the reading's.
    const raisedOutput = withStep(session, last, (step) => ({
      ...step,
      metrics: {
        input_tokens: 4,
        output_tokens: 10,
        cache_read_tokens: 3,
        reasoning_tokens: 9,
        response_id: "msg_cut",
      },
    }));
    const outputBack = stepsOf(await writtenBack(raisedOutput, join(home, "output")))[last];
    expect(outputBack?.metrics).toEqual({
      input_tokens: 4,
      output_tokens: 10,
      cache_read_tokens: 3,
      reasoning_tokens: 9,
      response_id: "msg_cut",
    });
    expect(
      entriesOf(recordOf(outputBack as Step)).map(
        (entry) => ((entry.row as JsonObject).message as JsonObject).usage,
      ),
    ).toEqual([
      {
        input_tokens: 2,
        cache_read_input_tokens: 1,
        output_tokens: 10,
        output_tokens_details: { thinking_tokens: 4 },
      },
      {
        input_tokens: 1,
        cache_read_input_tokens: 3,
        output_tokens: 10,
        output_tokens_details: { thinking_tokens: 9 },
      },
    ]);

    const raised = withStep(session, last, (step) => ({
      ...step,
      metrics: { ...metrics, output_tokens: 8 },
    }));
    const refused = unsupportedFields(raised.trajectory, WORKSPACE, raised.blobs);
    expect(refused.map((field) => field.why)).toEqual([ABOVE_OUTPUT]);
    expect(refused[0]?.path).toBe(`steps[${last}].metrics.reasoning_tokens`);
  });
});

// An edited input or cache count writes the step's input fields onto every row, so a row whose own cache stood
// above the edited input carries the step's cache and a zero or positive uncached input, never a negative one;
// the walk's rule over the step's cache counts is the only guard the writer needs.
test("an input edit below a cut-short row's own cache writes the step's input fields onto that row", async () => {
  await withScratch(async (home) => {
    const session = await callsSession(
      home,
      ["toolu_a"],
      [{ ids: ["toolu_a"] }],
      cutShortRows([uuidAt(7), uuidAt(8)], "2026-03-04T09:00:03.000Z", [
        [1, 5],
        [3, 3],
      ]),
    );
    const last = stepsOf(session).length - 1;
    const reading = {
      input_tokens: 6,
      output_tokens: 9,
      cache_read_tokens: 3,
      reasoning_tokens: 9,
      response_id: "msg_cut",
    };
    expect(stepsOf(session)[last]?.metrics).toEqual(reading);

    const lowered = withStep(session, last, (step) => ({
      ...step,
      metrics: { ...reading, input_tokens: 4 },
    }));
    expect(unsupportedFields(lowered.trajectory, WORKSPACE, lowered.blobs)).toEqual([]);
    const back = stepsOf(await writtenBack(lowered, join(home, "out")))[last];
    expect(back?.metrics).toEqual({ ...reading, input_tokens: 4 });
    expect(
      entriesOf(recordOf(back as Step)).map(
        (entry) => ((entry.row as JsonObject).message as JsonObject).usage,
      ),
    ).toEqual([
      {
        input_tokens: 1,
        cache_read_input_tokens: 3,
        output_tokens: 0,
        output_tokens_details: { thinking_tokens: 4 },
      },
      {
        input_tokens: 1,
        cache_read_input_tokens: 3,
        output_tokens: 0,
        output_tokens_details: { thinking_tokens: 9 },
      },
    ]);
  });
});

// The response's final row carries the step's counts whatever row it was rendered from: a text appended to a
// cut-short response (a new row from the first row's template) or its final text removed reads back with the
// step's metrics, not the template row's.
test("a cut-short response with a text appended or its final text removed reads back with the step's counts", async () => {
  await withScratch(async (home) => {
    const session = await callsSession(
      home,
      ["toolu_a"],
      [{ ids: ["toolu_a"] }],
      cutShortRows([uuidAt(7), uuidAt(8)], "2026-03-04T09:00:03.000Z"),
    );
    const last = stepsOf(session).length - 1;
    const metrics = stepsOf(session)[last]?.metrics;
    const appended = withStep(session, last, (step) => ({
      ...step,
      content: [...(step.content ?? []), { type: "text", text: "More." }],
    }));
    const trimmed = withStep(session, last, (step) => ({
      ...step,
      content: (step.content ?? []).slice(0, 1),
    }));

    expect(metrics).toMatchObject({ output_tokens: 9, reasoning_tokens: 9 });
    expect(stepsOf(await writtenBack(appended, join(home, "appended")))[last]?.metrics).toEqual(
      metrics,
    );
    expect(stepsOf(await writtenBack(trimmed, join(home, "trimmed")))[last]?.metrics).toEqual(
      metrics,
    );
  });
});

// A cache count the step dropped leaves every row without its field, a zero or null a row spelled included: the
// final row a new text is rendered from (the first row's template) carries no spelled zero or null beside rows
// that lost the count, under the reading's output or under the template's own counts (where the row's counts are
// the step's, and only the edit against the reading says it is rendered anew).
test.each([
  ["spelled zero under the reading's output", 0, 9],
  ["spelled zero under the template's own counts", 0, 4],
  ["spelled null under the reading's output", null, 9],
  ["spelled null under the template's own counts", null, 4],
] as const)(
  "a cache count dropped from a cut-short response leaves no row with its field, the templated final row's %s included",
  async (_name, spelled, output) => {
    await withScratch(async (home) => {
      const session = await callsSession(
        home,
        ["toolu_a"],
        [{ ids: ["toolu_a"] }],
        cutShortRows([uuidAt(7), uuidAt(8)], "2026-03-04T09:00:03.000Z", [
          [4, spelled],
          [1, 3],
        ]),
      );
      const last = stepsOf(session).length - 1;
      expect(stepsOf(session)[last]?.metrics).toEqual({
        input_tokens: 4,
        output_tokens: 9,
        cache_read_tokens: 3,
        reasoning_tokens: 9,
        response_id: "msg_cut",
      });
      // The step's input stays the first row's own (4, no cache); its output and reasoning are the reading's (9)
      // or the first row's own (4, its thinking count), so the templated final row's counts equal the step's.
      const metrics = {
        input_tokens: 4,
        output_tokens: output,
        reasoning_tokens: output,
        response_id: "msg_cut",
      };
      const dropped = withStep(session, last, (step) => ({
        ...step,
        metrics,
        content: [...(step.content ?? []), { type: "text", text: "More." }],
      }));
      expect(unsupportedFields(dropped.trajectory, WORKSPACE, dropped.blobs)).toEqual([]);
      const back = stepsOf(await writtenBack(dropped, join(home, "out")))[last];
      expect(back?.metrics).toEqual(metrics);
      const usages = entriesOf(recordOf(back as Step)).map(
        (entry) => ((entry.row as JsonObject).message as JsonObject).usage as JsonObject,
      );
      expect(
        usages.map((usage) => [usage.input_tokens, "cache_read_input_tokens" in usage]),
      ).toEqual([
        [4, false],
        [4, false],
        [4, false],
      ]);
    });
  },
);

// The reading leaves out a zero cache count, so a step whose final row reads no cache names none; an edit beside
// the input (the output) then keeps an earlier row's positive cache count and its input with it, and only a zero a
// row spelled leaves with the count the step lacks.
test("an output-only edit keeps an earlier row's positive cache count where the final row reads none", async () => {
  await withScratch(async (home) => {
    const session = await callsSession(
      home,
      ["toolu_a"],
      [{ ids: ["toolu_a"] }],
      cutShortRows([uuidAt(7), uuidAt(8)], "2026-03-04T09:00:03.000Z", [
        [2, 1],
        [4, 0],
      ]),
    );
    const last = stepsOf(session).length - 1;
    const reading = {
      input_tokens: 4,
      output_tokens: 9,
      reasoning_tokens: 9,
      response_id: "msg_cut",
    };
    expect(stepsOf(session)[last]?.metrics).toEqual(reading);

    const raised = withStep(session, last, (step) => ({
      ...step,
      metrics: { ...reading, output_tokens: 10 },
    }));
    expect(unsupportedFields(raised.trajectory, WORKSPACE, raised.blobs)).toEqual([]);
    const back = stepsOf(await writtenBack(raised, join(home, "out")))[last];
    expect(back?.metrics).toEqual({ ...reading, output_tokens: 10 });
    expect(
      entriesOf(recordOf(back as Step)).map(
        (entry) => ((entry.row as JsonObject).message as JsonObject).usage,
      ),
    ).toEqual([
      {
        input_tokens: 2,
        cache_read_input_tokens: 1,
        output_tokens: 10,
        output_tokens_details: { thinking_tokens: 4 },
      },
      { input_tokens: 4, output_tokens: 10, output_tokens_details: { thinking_tokens: 9 } },
    ]);
  });
});

// A response's later row adds to the step the reader already holds for it, so a boundary between two rows of one
// response stays open for its summary: the summary joins the compaction, and no step of its own appears for it.
test("a response continued after a boundary leaves the compaction open for its summary", async () => {
  await withScratch(async (home) => {
    const session = await callsSession(
      home,
      ["toolu_a"],
      [{ ids: ["toolu_a"] }],
      [
        textRow("msg_two", 0, "First.", uuidAt(7), "2026-03-04T09:00:03.000Z"),
        boundaryRow(uuidAt(8), "2026-03-04T09:00:04.000Z"),
        textRow("msg_two", 1, "Second.", uuidAt(9), "2026-03-04T09:00:05.000Z"),
        summaryRow(uuidAt(10), "2026-03-04T09:00:06.000Z", "What was said so far."),
      ],
    );
    const steps = stepsOf(session);

    expect(steps.map((step) => step.source)).toEqual(["user", "agent", "agent", "system"]);
    expect(
      steps[2]?.content?.map((part) => (part.type === "text" ? part.text : part.type)),
    ).toEqual(["First.", "Second."]);
    expect(steps[3]?.compaction?.summary).toBe("What was said so far.");
    expect(walkPaths(session)).toEqual([]);
  });
});

// A notice goes back to its line, so it closes the open result rows at or before that line, and it cannot go back
// ahead of a tail a turn before it took: a document that swaps a notice and a tail across each other's rows reads
// back in step order, or refuses, never swapped in silence.
test("a notice and a tail swapped across each other's rows read back in step order or refuse: the notice closes the rows at or before its line, and one behind a taken tail loses its record", async () => {
  await withScratch(async (home) => {
    const [a, b] = ["toolu_a", "toolu_b"];
    const swapLast = (document: SessionDocument): SessionDocument =>
      withTrajectory(document, 0, (entry) => ({
        ...entry,
        steps: [...entry.steps.slice(0, -2), ...entry.steps.slice(-2).toReversed()],
      }));
    const sourcesBack = async (document: SessionDocument, dir: string) =>
      stepsOf(await writtenBack(document, join(home, dir))).map((step) => step.source);

    // The notice after the tailed row: swapped, the tail's row is closed by the notice, so the tail goes.
    const after = await callsSession(
      join(home, "after"),
      [a, b],
      [
        { ids: [a], after: [{ type: "text", text: "After a." }] },
        { ids: [b], before: [noticeRow(uuidAt(9), "2026-03-04T09:00:02.500Z", "between")] },
      ],
    );
    expect(stepsOf(after).map((step) => step.source)).toEqual(["user", "agent", "user", "system"]);
    const noticeFirst = swapLast(after);
    expect(walkPaths(noticeFirst)).toEqual([tailPath(3)]);
    onePass(noticeFirst, "a notice moved before the tail of a row before it");
    const reducedTail = withStep(noticeFirst, 3, (step) => ({ ...step, extensions: undefined }));
    expect(await sourcesBack(reducedTail, "after-out")).toEqual([
      "user",
      "agent",
      "system",
      "user",
    ]);

    // The notice before the tailed row: swapped, the tail took the row the notice would go back ahead of, so the
    // notice's record goes and the notice writes fresh after the tail.
    const before = await callsSession(
      join(home, "before"),
      [a],
      [
        {
          ids: [a],
          before: [noticeRow(uuidAt(9), "2026-03-04T09:00:01.500Z", "between")],
          after: [{ type: "text", text: "After a." }],
        },
      ],
    );
    const tailFirst = swapLast(before);
    expect(walkPaths(tailFirst)).toEqual([recordPath("steps[3]")]);
    onePass(tailFirst, "a notice moved after the tail of a row after it");
    const reducedNotice = withStep(tailFirst, 3, (step) => ({ ...step, extensions: undefined }));
    expect(await sourcesBack(reducedNotice, "before-out")).toEqual([
      "user",
      "agent",
      "user",
      "system",
    ]);
  });
});

// The harness's meta row gives its tail's texts the meta mark, whatever the step says of itself: a summary mark on
// the harness's turn after it is no mark of that row, where the source rule alone would let it stand.
test("a mark on a tail's text after the harness's meta result row is judged by the row: the meta mark stands, a summary mark is refused", async () => {
  await withScratch(async (home) => {
    const meta = await callsSession(
      join(home, "meta"),
      ["toolu_a"],
      [{ ids: ["toolu_a"], after: [{ type: "text", text: "After it." }], over: { isMeta: true } }],
    );
    expect(stepsOf(meta)[2]?.source).toBe("system");
    expect(walkPaths(meta)).toEqual([]);
    const back = await writtenBack(meta, join(home, "written"));
    expect(withoutNamespace(stepsOf(back), ["steps"])).toEqual(
      withoutNamespace(stepsOf(meta), ["steps"]),
    );

    const summary = withStep(meta, 2, (step) => ({
      ...step,
      content: (step.content ?? []).map((part) => ({
        ...part,
        extensions: { [NS]: { ...part.extensions?.[NS], injected: { kind: "compact_summary" } } },
      })),
    }));
    expect(walkPaths(summary)).toEqual([
      `steps[2].content[0].extensions[${JSON.stringify(NS)}].injected`,
    ]);
  });
});

// A tail's text carries the mark its row gives, the result row's kind (none for the person's), whatever the step
// says of itself.
test("a mark on a tail's text is judged by the row it goes back into, not the turn's source", async () => {
  const several = await readSession(SEVERAL_BLOCK_SESSION);
  const marked = withStep(several, 3, (step) => ({
    ...step,
    content: (step.content ?? []).map((part) => ({
      ...part,
      extensions: { [NS]: { ...part.extensions?.[NS], injected: { kind: "meta" } } },
    })),
  }));
  expect(walkPaths({ trajectory: marked.trajectory, blobs: several.blobs })).toEqual([
    `steps[3].content[0].extensions[${JSON.stringify(NS)}].injected`,
  ]);
});

// The row is timed as the writer times it: the holder's end, else the result before it, else the step's start;
// a tail's start must be that time, whichever rule gives it.
test("a tail's start is checked against the time the row is written at when its result carries no end", async () => {
  await withScratch(async (home) => {
    const { several, control } = await pair(home);
    const untimed = withStep(several, 2, (step) =>
      withAction(step, 0, (action) => omit(action, ["end_time"])),
    );
    expect(walkPaths({ trajectory: untimed.trajectory, blobs: several.blobs })).toEqual([
      "steps[2].end_time",
      tailPath(3),
    ]);

    const untimedControl = withStep(control, 2, (step) =>
      withAction(step, 0, (action) => omit(action, ["end_time"])),
    );
    expect(walkPaths({ trajectory: untimedControl.trajectory, blobs: control.blobs })).toEqual([
      "steps[2].end_time",
    ]);
  });
});

// Any step between the row's results and its tail would read back on the other side of the row's blocks, the
// harness's own included.
test("a tail with the harness's own step between it and its row is refused as a tail", async () => {
  const several = await readSession(SEVERAL_BLOCK_SESSION);
  const [main, ...rest] = several.trajectory.trajectories;
  if (main === undefined) throw new Error("the fixture carries a main trajectory");

  const meta: Step = {
    source: "system",
    content: [
      { type: "text", text: "META MESSAGE", extensions: { [NS]: { injected: { kind: "meta" } } } },
    ],
  };
  const between = {
    ...several.trajectory,
    trajectories: [
      { ...main, steps: [...main.steps.slice(0, 3), meta, ...main.steps.slice(3)] },
      ...rest,
    ],
  };
  expect(walkPaths({ trajectory: between, blobs: several.blobs })).toEqual([tailPath(4)]);
});

// Claude Code's JSONL keeps a lone surrogate as its escape, so a string is held to no encoding here.
test("a lone surrogate in a call's arguments is written and read back as given", async () => {
  const given = withArguments(fixture(), { text: "half \ud83d of a pair" });
  await withScratch(async (home) => {
    const written = await writeChecked(given, profile(), placedAt(home, WORKSPACE));
    const back = (await readSession(written.paths[0] ?? "")).trajectory;
    expect(stepOf(back, [0, 6])?.actions?.[0]?.arguments).toEqual(
      stepOf(given.trajectory, [0, 6])?.actions?.[0]?.arguments,
    );
  });
});

test("a zero and the largest exact integer are written as given", async () => {
  const given = withArguments(fixture(), { offset: 0, limit: 2 ** 53 - 1 });
  await withScratch(async (home) => {
    const written = await writeChecked(given, profile(), placedAt(home, WORKSPACE));
    const back = (await readSession(written.paths[0] ?? "")).trajectory;
    expect(stepOf(back, [0, 6])?.actions?.[0]?.arguments).toEqual(
      stepOf(given.trajectory, [0, 6])?.actions?.[0]?.arguments,
    );
  });
});

// Only a text part carries an injected kind back, so a kind on an image part is refused by its path; what is left
// (no kind on a text part) is written as the meta row, which the reader never folds.
test("a system step whose injected kind rides on an image part is refused there and written as its text says", async () => {
  const document = withSplitSummary(fixture(), () => []);
  const given = {
    ...withStep(document, 15, (step) => ({
      ...step,
      content: [
        {
          type: "image",
          source: { digest: DIGEST, media_type: "image/png", size_bytes: BYTES.byteLength },
          extensions: { [NS]: { injected: { kind: "compact_summary" } } },
        },
        { type: "text", text: "what was said so far" },
      ],
    })),
    blobs: new Map([...document.blobs, [DIGEST, BYTES]]),
  };
  const walk = (document: AtifTrajectory) => unsupportedFields(document, WORKSPACE, given.blobs);
  await withScratch(async (home) => {
    await expectRefusal(
      "a kind on an image part",
      given,
      () => writeUnder(given, profile(), placedAt(join(home, "given"), WORKSPACE)),
      {
        refused: ["steps[15].content[0].extensions"],
        walked: [`steps[15].content[0].extensions["${NS}"].injected`],
      },
    );
    const { reduced } = expectOnePass(walk, given.trajectory, "a kind on an image part");
    const written = await writeChecked(
      { ...given, trajectory: reduced },
      profile(),
      placedAt(join(home, "reduced"), WORKSPACE),
    );
    const back = (await readSession(written.paths[0] ?? "")).trajectory;
    const row = entriesOf(recordOf(stepOf(back, [0, 15]) as Step))[0]?.row as JsonObject;
    expect([
      back.trajectories[0]?.steps.length,
      stepOf(back, [0, 14])?.compaction?.summary,
      row.isMeta,
      row.isCompactSummary,
    ]).toEqual([reduced.trajectories[0]?.steps.length, undefined, true, undefined]);
  });
});

// The writer gives a compact summary step of one plain text part a string row, which the reader folds into the
// open boundary; blocks (two text parts, or extras on one) it never folds, so such a step stands as its own.
test("a compact summary step of two text parts after a summaryless compaction is written as its own row", async () => {
  const document = withSplitSummary(fixture(), () => []);
  const given = withStep(document, 15, (step) => ({
    ...step,
    content: [...(step.content ?? []), { type: "text", text: "and more" }],
  }));
  await withScratch(async (home) => {
    const written = await writeChecked(given, profile(), placedAt(home, WORKSPACE));
    const back = (await readSession(written.paths[0] ?? "")).trajectory;
    expect([
      back.trajectories[0]?.steps.length,
      stepOf(back, [0, 14])?.compaction?.summary,
    ]).toEqual([given.trajectory.trajectories[0]?.steps.length, undefined]);
  });
});

// The walk judges whether a record's rows restore in place by the identities the writer's blocks carry, so a
// tool_use block the reader kept as data (no name or input) must read alike on both sides.
test("a tool_use block kept as a data part carries its call id in both identity readings", () => {
  const part: ContentPart = { type: "data", data: { type: "tool_use", id: "toolu_x" } };
  const identities = blockIdentities(identityBlocksOf([part]));
  expect([identities, blockIdentities([blockOfPart(part, [], new Map())])]).toEqual([
    ["call:toolu_x"],
    ["call:toolu_x"],
  ]);
});

// Extras with an empty container alone are extras all the same: the writer gives blocks, which the reader never
// folds, so the step stands as its own row.
test("a compact summary step whose text carries extras of an empty list is written as its own row", async () => {
  const document = withSplitSummary(fixture(), () => []);
  const given = withStep(document, 15, (step) => ({
    ...step,
    content: [
      {
        type: "text",
        text: "what was said so far",
        extensions: {
          [NS]: { injected: { kind: "compact_summary" }, extras: { type: "text", nested: [] } },
        },
      },
    ],
  }));
  await withScratch(async (home) => {
    const written = await writeChecked(given, profile(), placedAt(home, WORKSPACE));
    expectOwnRow("compact_summary")(
      given.trajectory,
      (await readSession(written.paths[0] ?? "")).trajectory,
    );
  });
});

// A media source's extras with a key ride beside the digest and come back.
test("a media source's extras with a key come back beside the digest", async () => {
  const given = {
    ...withStep(fixture(), 8, (step) => ({
      ...step,
      content: [
        ...(step.content ?? []),
        {
          type: "image",
          source: { digest: DIGEST, media_type: "image/png", size_bytes: BYTES.byteLength },
          extensions: { [NS]: { extras: { source: { label: "ok" } } } },
        },
      ],
    })),
    blobs: new Map([...fixture().blobs, [DIGEST, BYTES]]),
  };
  await withScratch(async (home) => {
    const written = await writeChecked(given, profile(), placedAt(home, WORKSPACE));
    const back = (await readSession(written.paths[0] ?? "")).trajectory;
    expect(stepOf(back, [0, 8])?.content?.[1]?.extensions).toEqual({
      [NS]: { extras: { source: { label: "ok" } } },
    });
  });
});

// A result block past a person's opening writes as given, so a content the reader holds to text or blocks is
// named where it sits: the content itself, whatever the validator names under it (a block missing its type is a
// property the document does not hold, which no drop could remove), the block standing without it. The walk alone
// is held here, since the written row would answer no call.
test.each([
  ["an object", { text: "unreadable" }],
  ["a block without a type", [{}]],
  ["a block whose type is a number", [{ type: 3, text: "bad" }]],
])(
  "a user turn carrying a tool_result payload whose content is %s is refused at that content, once",
  async (_what, content) => {
    const given = withStep(fixture(), 8, (step) => ({
      ...step,
      content: [
        ...(step.content ?? []),
        {
          type: "data",
          data: { type: "tool_result", tool_use_id: "toolu_x", content },
        } as unknown as ContentPart,
      ],
    }));
    await withScratch(async (home) => {
      await expectRefusal(
        "a malformed result content",
        given,
        () => writeUnder(given, profile(), placedAt(home, WORKSPACE)),
        {
          refused: ["steps[8].content[1].data.content"],
          walked: ["steps[8].content[1].data.content"],
        },
      );
      expectOnePass(
        (document) => unsupportedFields(document, WORKSPACE, given.blobs),
        given.trajectory,
        "a malformed result content",
      );
    });
  },
);

// The same content under a call's output names the content alone: the part stands without it, so the call stays
// answered and keeps its flag, its end, and its retained row, which a refusal of the whole part would have taken
// (the result row then written fresh, the flag and the end gone with it).
test("a call's output holding a tool_result payload whose content is neither text nor blocks keeps the call answered", async () => {
  await expectRefused({
    name: "a malformed result content under a call's output",
    edit: (document) =>
      withStep(document, 11, (step) =>
        withAction(step, 0, (action) => ({
          ...action,
          output: [
            {
              type: "data",
              data: { type: "tool_result", tool_use_id: "toolu_x", content: { text: "bad" } },
            },
          ] as unknown as Action["output"],
        })),
      ),
    refused: ["steps[11].actions[0].output[0].data.content"],
    walked: ["steps[11].actions[0].output[0].data.content"],
    same: [0, 11],
  });
});

// A result whose record went (a fresh result) is written at the last line the step's rows and recorded results
// reach, after a recorded result at that line only by call order, so the end the rows give back is the recorded
// second result's, the step's own, and nothing is refused; a walk placing the fresh result past every row read
// the end as the first result's and refused the step's end. The sidechain's step 4 answers two calls, its second
// result at line 9.
test("a response whose first result lost its record keeps its end, which the recorded second result still carries", async () => {
  const given = withStep(
    fixture(),
    3,
    (step) => withAction(step, 0, (action) => omit(action, ["extensions"])),
    1,
  );
  await withScratch(async (home) => {
    const written = await writeChecked(given, profile(), placedAt(home, WORKSPACE));
    const back = (await readSession(written.paths[0] ?? "")).trajectory;
    expect(stepOf(back, [1, 3])?.end_time).toBe(stepOf(given.trajectory, [1, 3])?.end_time);
  });
});

const OWN_ROWS_DOCUMENT = await readSession(OWN_ROWS_SESSION);

// A case on the own-rows fixture: step `at` edited, and what it reads back as, through the step and its row.
interface OwnRowCase {
  readonly name: string;
  readonly at: number;
  readonly edit: Edit<Step>;
  readonly refused: readonly string[];
  readonly walked: readonly string[];
  readonly within?: Case["within"];
  /** What the step and its row read back as, held to `expected`. */
  readonly back: (step: Step | undefined, row: JsonObject | undefined) => unknown;
  readonly expected: unknown;
}

function ownRowCase({ name, at, edit, refused, walked, within, back, expected }: OwnRowCase): Case {
  return {
    name,
    document: () => structuredClone(OWN_ROWS_DOCUMENT),
    edit: (document) => withStep(document, at, edit),
    refused,
    walked,
    within,
    back: (_reduced, read) => {
      const step = stepOf(read, [0, at]);
      const row = entriesOf(recordOf(step as Step))[0]?.row as JsonObject | undefined;
      expect(back(step, row), name).toEqual(expected);
    },
  };
}

const modelOf = (row: JsonObject | undefined) => (row?.message as JsonObject | undefined)?.model;

// The harness's own response row (GAPS synthetic-row) comes back by the rule the reader read it with, and what no
// row would give back is refused: a user step over it maps to a user row (its record goes whole, a fresh user row
// is written); a text marked otherwise loses its mark (the row carries synthetic back); a step left with no part
// has no row; a response or the trajectory's agent naming the synthetic model goes whole at its model (one path,
// its keys unjudged), and a response record holding such a row is off its shape; a fresh step marked synthetic
// has no row of its own and writes as a meta row.
const OWN_ROW_CASES: Case[] = [
  ownRowCase({
    name: "a user step over the row",
    at: 3,
    edit: (step) => ({
      ...step,
      source: "user",
      content: [omit(step.content?.[0] as ContentPart, ["extensions"]) as ContentPart],
    }),
    refused: [extensionsOf("steps[3]")],
    walked: [`steps[3].extensions["${NS}"].record`],
    back: (step, row) => [step?.source, row?.type, row?.isApiErrorMessage],
    expected: ["user", "user", undefined],
  }),
  ownRowCase({
    name: "a text marked meta over the row",
    at: 3,
    edit: (step) =>
      withPart(step, 0, (part) => ({
        ...part,
        extensions: { [NS]: { injected: { kind: "meta" } } },
      })),
    refused: [extensionsOf("steps[3].content[0]")],
    walked: [`steps[3].content[0].extensions["${NS}"].injected`],
    back: (step, row) => [
      injectedKindOf(step?.content?.[0] as ContentPart),
      row?.isApiErrorMessage,
    ],
    expected: ["synthetic", true],
  }),
  ownRowCase({
    name: "the step left with no part",
    at: 3,
    edit: (step) => omit(step, ["content"]),
    refused: ["steps[3]"],
    walked: ["steps[3]"],
    back: (step) => step?.content?.map((part) => (part.type === "text" ? part.text : part.type)),
    expected: ["Try again."],
  }),
  ownRowCase({
    name: "a response naming the synthetic model, with a key beside the name",
    at: 1,
    edit: (step) => ({ ...step, model: { name: "<synthetic>", provider: "example" } }),
    refused: ["steps[1].model"],
    walked: ["steps[1].model"],
    back: (step, row) => [step?.model, modelOf(row), row?.uuid],
    expected: [{ name: "example-model" }, "example-model", "00000000-0000-4000-8000-000000000502"],
  }),
  ownRowCase({
    name: "a response over the harness's own row",
    at: 3,
    edit: (step) => ({ ...step, source: "agent", model: { name: "<synthetic>" } }),
    refused: [
      extensionsOf("steps[3]"),
      "steps[3].model",
      `steps[3].content[0].extensions["${NS}"].injected`,
    ],
    walked: [
      `steps[3].content[0].extensions["${NS}"].injected`,
      `steps[3].extensions["${NS}"].record`,
      "steps[3].model",
    ],
    within: [["steps[3].extensions", "entries[0].row.isApiErrorMessage"]],
    back: (step, row) => [step?.source, step?.model, modelOf(row)],
    expected: ["agent", { name: "example-model" }, "example-model"],
  }),
  ownRowCase({
    name: "a fresh step marked synthetic",
    at: 10,
    edit: (step) => omit(step, ["extensions"]),
    refused: [`steps[10].content[0].extensions["${NS}"].injected`],
    walked: [`steps[10].content[0].extensions["${NS}"].injected`],
    back: (step, row) => [
      step?.source,
      injectedKindOf(step?.content?.[0] as ContentPart),
      row?.isMeta,
    ],
    expected: ["system", "meta", true],
  }),
  {
    name: "the trajectory's agent naming the synthetic model, with a key beside the name",
    document: () => structuredClone(OWN_ROWS_DOCUMENT),
    edit: (document) =>
      withHeader(document, (header) => ({
        ...header,
        agent: { ...header.agent, model: { name: "<synthetic>", provider: "example" } },
      })),
    refused: ["agent.model"],
    walked: ["agent.model"],
    back: (_reduced, read) => {
      expect(read.trajectories[0]?.trajectory.agent.model).toEqual({
        name: "example-model",
        provider: "anthropic",
      });
    },
  },
];

test.each(OWN_ROW_CASES)("the harness's own response row holds its kind: $name", expectRefused);
