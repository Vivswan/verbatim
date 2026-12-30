// What a later turn announces of the context the session's rows have not, a piece per row: the model piece under
// another string, the deferred names no delta row listed, the agents and skills listings, the auto-mode note, and
// the attribution reminder, measured in the fence at 2.1.353 (GAPS `model-switch`, `listings`), and the withdrawal
// a listed name the placement lacks draws, which refuses (GAPS `listing-withdrawal`). A drift here is exactly the
// diff `request --check` prints.

import { expect, test } from "bun:test";
import { deriveRequest } from "../../../../src/harnesses/claude-code/request/derive.ts";
import { readSession } from "../../../../src/harnesses/claude-code/session/read.ts";
import type { JsonObject } from "../../../../src/shared/json.ts";
import {
  attributionAgain,
  beforeCompaction,
  CARRIED_ROWS,
  CONTEXT_PIECES,
  DEFERRED_HEADING,
  DEFERRED_NAMES,
  DELTA_ROW,
  FULL_SESSION,
  listingRows,
  NOTE_ROW,
  PIECES,
  PROFILE_ATTRIBUTION_LINES,
  placementsUnder,
  SESSION_COMMIT_LINE,
  systemTurnsProfile,
  texts,
  underSessionModel,
  withRows,
  withRowsBeforeCompaction,
  withScratch,
} from "../harness/fixtures.ts";

const TURN = { type: "user", text: "Next." } as const;

// Measured on 2.1.353 by fenced resumes of the harness's own sessions under another model string (fable under
// sonnet-5-5 and sonnet-4-5, sonnet-5-5 under fable; GAPS `model-switch`): a turn announces the string's model
// piece and its deferred listing cut to the names the session's rows never listed, before the task reminder, the
// auto-mode note where the string draws it and the session has no row of it, the budget as every turn, and the
// attribution reminder before the text, whose commit line names the model; nothing under the row's own model on a
// session carrying every row, and nothing on a compaction.
test("a switch announces the model piece, the never-listed deferred names, the note without its row, and the attribution whose commit line changed; a session carrying every row announces nothing under its own model, nothing on a compaction", async () => {
  await withScratch(async (scratch) => {
    const { fixturePlacement } = placementsUnder(scratch);
    const switched = systemTurnsProfile([
      ...CONTEXT_PIECES,
      PIECES.autoMode,
      PIECES.budget,
      PIECES.date,
    ]);
    const document = withRows(
      await readSession(await beforeCompaction(scratch)),
      listingRows(SESSION_COMMIT_LINE),
    );
    const [first = "", ...rest] = DEFERRED_NAMES;
    const deferred = PIECES.deferred;

    const announced = deriveRequest(document, switched, TURN, fixturePlacement, {});
    const [user, system] = (announced.messages ?? []).slice(-2);
    expect(texts(user)).toEqual([attributionAgain(PROFILE_ATTRIBUTION_LINES.commit), "Next."]);
    expect(texts(system)).toEqual([
      [PIECES.model, deferred, PIECES.autoMode, PIECES.budget].join("\n\n"),
    ]);

    const carried = withRows(document, [DELTA_ROW, NOTE_ROW]);
    const own = deriveRequest(carried, underSessionModel(switched), TURN, fixturePlacement, {});
    expect(texts(own.messages?.at(-2))).toEqual(["Next."]);
    expect(texts(own.messages?.at(-1))).toEqual([PIECES.budget]);

    const listed = withRows(document, [
      { type: "deferred_tools_delta", addedNames: [first], removedNames: [] },
    ]);
    expect(
      texts(deriveRequest(listed, switched, TURN, fixturePlacement, {}).messages?.at(-1)),
    ).toEqual([
      [PIECES.model, [DEFERRED_HEADING, ...rest].join("\n"), PIECES.autoMode, PIECES.budget].join(
        "\n\n",
      ),
    ]);

    const noted = withRows(document, [NOTE_ROW]);
    expect(
      texts(deriveRequest(noted, switched, TURN, fixturePlacement, {}).messages?.at(-1)),
    ).toEqual([[PIECES.model, deferred, PIECES.budget].join("\n\n")]);

    const compact = deriveRequest(document, switched, { type: "compact" }, fixturePlacement, {});
    expect(JSON.stringify(compact.messages)).not.toContain(PIECES.model);
    expect(JSON.stringify(compact.messages)).not.toContain("Attribution for git commits");

    // After the harness's own compaction the reopening's date and reminders go out anyway; the model piece and the
    // listing come first in the system turn, and the rows before the boundary count.
    const reopened = deriveRequest(
      withRowsBeforeCompaction(await readSession(FULL_SESSION), listingRows(SESSION_COMMIT_LINE)),
      switched,
      TURN,
      fixturePlacement,
      {},
    );
    expect(texts(reopened.messages?.at(-1))).toEqual([
      [PIECES.model, deferred, PIECES.autoMode, PIECES.budget, PIECES.date].join("\n\n"),
    ]);

    const dropped = withRows(document, [
      { type: "deferred_tools_delta", addedNames: [first, "Grep"], removedNames: [] },
    ]);
    expect(() => deriveRequest(dropped, switched, TURN, fixturePlacement, {})).toThrow(
      "deferred tools this placement lacks (Grep)",
    );
  });
});

// Measured on 2.1.353 by a fenced resume of a hand-authored session under its own string with no listing, note, or
// attribution row (the fixture before its compaction; GAPS `listings`): the harness drew the deferred, agents, and
// skills listings whole, the auto-mode note, and the attribution reminder, and no model piece; a session carrying
// the rows drew none of them (the control). Each piece follows its own row.
test.each<{ name: string; rows: readonly JsonObject[]; system: string[]; attribution: boolean }>([
  {
    name: "no listing, note, or attribution row: the three listings whole, the note, and the attribution",
    rows: [],
    system: [PIECES.deferred, PIECES.agents, PIECES.skills, PIECES.autoMode],
    attribution: true,
  },
  {
    name: "every row: nothing beyond the budget",
    rows: CARRIED_ROWS,
    system: [],
    attribution: false,
  },
  {
    name: "every row but the deferred-tools row: the deferred listing whole",
    rows: [...listingRows(SESSION_COMMIT_LINE), NOTE_ROW],
    system: [PIECES.deferred],
    attribution: false,
  },
  {
    name: "a deferred-tools row listing one name: the other announced",
    rows: [
      { type: "deferred_tools_delta", addedNames: DEFERRED_NAMES.slice(0, 1), removedNames: [] },
      ...listingRows(SESSION_COMMIT_LINE),
      NOTE_ROW,
    ],
    system: [[DEFERRED_HEADING, ...DEFERRED_NAMES.slice(1)].join("\n")],
    attribution: false,
  },
  {
    name: "every row but the agents row: the agents listing whole",
    rows: [DELTA_ROW, ...listingRows(SESSION_COMMIT_LINE).slice(1), NOTE_ROW],
    system: [PIECES.agents],
    attribution: false,
  },
  {
    name: "every row but the skills row: the skills listing whole",
    rows: [DELTA_ROW, ...listingRows(SESSION_COMMIT_LINE).toSpliced(1, 1), NOTE_ROW],
    system: [PIECES.skills],
    attribution: false,
  },
  {
    name: "every row but the note row: the auto-mode note",
    rows: [DELTA_ROW, ...listingRows(SESSION_COMMIT_LINE)],
    system: [PIECES.autoMode],
    attribution: false,
  },
  {
    name: "every row but the attribution row: the attribution",
    rows: [DELTA_ROW, ...listingRows(SESSION_COMMIT_LINE).slice(0, 2), NOTE_ROW],
    system: [],
    attribution: true,
  },
  {
    name: "an attribution row whose commit line names another model: the attribution",
    rows: [DELTA_ROW, ...listingRows(PROFILE_ATTRIBUTION_LINES.commit), NOTE_ROW],
    system: [],
    attribution: true,
  },
])(
  "a continuing turn under the session's own string: $name",
  async ({ rows, system, attribution }) => {
    await withScratch(async (scratch) => {
      const { fixturePlacement } = placementsUnder(scratch);
      const own = underSessionModel(
        systemTurnsProfile([...CONTEXT_PIECES, PIECES.autoMode, PIECES.budget, PIECES.date]),
      );
      const document = withRows(await readSession(await beforeCompaction(scratch)), rows);

      const request = deriveRequest(document, own, TURN, fixturePlacement, {});
      const [user, turn] = (request.messages ?? []).slice(-2);
      expect(texts(turn)).toEqual([[...system, PIECES.budget].join("\n\n")]);
      expect(texts(user)).toEqual(
        attribution ? [attributionAgain(SESSION_COMMIT_LINE), "Next."] : ["Next."],
      );
    });
  },
);

// One fenced resume of a real session another home had listed drew `The following deferred tools are no longer
// available` and `The following agent types are no longer available:` (GAPS `listing-withdrawal`), in a wording no
// capture holds: a listed name the placement lacks refuses by name, switch or not; a name a row removed is not listed.
test("a deferred-tools or agents row listing a name the placement lacks refuses by name under the session's own string; a removed name counts as never listed", async () => {
  await withScratch(async (scratch) => {
    const { fixturePlacement } = placementsUnder(scratch);
    const own = underSessionModel(systemTurnsProfile([...CONTEXT_PIECES, PIECES.date]));
    const document = await readSession(await beforeCompaction(scratch));
    const derive = (rows: JsonObject[]) => () =>
      deriveRequest(withRows(document, rows), own, TURN, fixturePlacement, {});

    expect(
      derive([
        { type: "deferred_tools_delta", addedNames: [...DEFERRED_NAMES, "Grep"], removedNames: [] },
      ]),
    ).toThrow("deferred tools this placement lacks (Grep)");
    expect(
      derive([
        { type: "agent_listing_delta", addedTypes: ["Explore", "reviewer"], removedTypes: [] },
      ]),
    ).toThrow("agent types this placement lacks (reviewer)");
    expect(
      derive([
        {
          type: "deferred_tools_delta",
          addedNames: [...DEFERRED_NAMES, "Grep"],
          removedNames: ["Grep"],
        },
      ]),
    ).not.toThrow();
  });
});
