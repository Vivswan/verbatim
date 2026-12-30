// What a later turn announces of the context the session's rows have not, a piece per row: the model piece under
// another string, the deferred names no delta row listed, the agents and skills listings, the auto-mode note, and
// the attribution reminder, measured in the fence at 2.1.353 (GAPS `model-switch`, `listings`), and the withdrawal
// of a listed deferred tool or agent type the placement lacks (GAPS `listing-withdrawal`). A drift here is exactly
// the diff `request --check` prints.

import { expect, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { configFileOf } from "../../../../src/harnesses/claude-code/harness/records.ts";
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
  remindersProfile,
  SESSION_COMMIT_LINE,
  SESSION_MODEL,
  systemTurnsProfile,
  texts,
  underSessionModel,
  withRows,
  withRowsBeforeCompaction,
  withScratch,
  wrapped,
} from "../harness/fixtures.ts";

const TURN = { type: "user", text: "Next." } as const;

// The withdrawal pieces at 2.1.353, byte for byte (fenced resumes under fable and sonnet-5-5): the deferred tools
// under their heading one name per line, the agent types as entries, each piece closed by the ambient note.
const AMBIENT_NOTE =
  "This is ambient context \u2014 do not narrate it to the user unless they ask or it is directly relevant to their request.";
const WITHDRAWN_TOOLS_HEADING =
  "The following deferred tools are no longer available in this session. Do not search for them \u2014 ToolSearch will return no match:";
const WITHDRAWN_MCP_TOOLS_HEADING =
  "The following deferred tools are no longer available. Do not search for them \u2014 ToolSearch will return no match:";
const WITHDRAWN_AGENTS_HEADING = "The following agent types are no longer available:";

function withdrawnTools(names: readonly string[]): string {
  return `${[WITHDRAWN_TOOLS_HEADING, ...names].join("\n")}\n\n${AMBIENT_NOTE}`;
}

function withdrawnMcpTools(names: readonly string[]): string {
  return `${[WITHDRAWN_MCP_TOOLS_HEADING, ...names].join("\n")}\n\n${AMBIENT_NOTE}`;
}

function withdrawnAgents(types: readonly string[]): string {
  return `${[WITHDRAWN_AGENTS_HEADING, ...types.map((type) => `- ${type}`)].join("\n")}\n\n${AMBIENT_NOTE}`;
}

// A delta row listing the fixture's deferred names and `more`, less `removed`.
function deferredRow(more: readonly string[], removed: readonly string[] = []): JsonObject {
  return {
    type: "deferred_tools_delta",
    addedNames: [...DEFERRED_NAMES, ...more],
    removedNames: [...removed],
  };
}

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
  });
});

// Measured on 2.1.353 by a fenced resume of a hand-authored session under its own string with no listing, note, or
// attribution row (the fixture before its compaction; GAPS `listings`): the harness drew the deferred, agents, and
// skills listings whole, the auto-mode note, and the attribution reminder, and no model piece; a session carrying
// the rows drew none of them (the control). Each piece follows its own row. The attribution row holds the reminder
// back only with `sendUserFileHint` false beside the string's lines: fenced resumes of the harness's own session
// with one field varied per run drew it again without the field, with it true, and with another commit line.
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
  {
    name: "an attribution row with the string's lines but without the harness's sendUserFileHint field: the attribution",
    rows: [
      DELTA_ROW,
      ...listingRows(SESSION_COMMIT_LINE).map(({ sendUserFileHint: _hint, ...row }) => row),
      NOTE_ROW,
    ],
    system: [],
    attribution: true,
  },
  {
    name: "an attribution row with the string's lines and sendUserFileHint true: the attribution",
    rows: [
      DELTA_ROW,
      ...listingRows(SESSION_COMMIT_LINE).map((row) =>
        row.type === "remote_session_change" ? { ...row, sendUserFileHint: true } : row,
      ),
      NOTE_ROW,
    ],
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

// Measured on 2.1.353 by fenced resumes of hand-authored sessions whose delta rows name a deferred tool or an agent
// type the placement lacks, under fable (the session's own string) and sonnet-5-5 (a switch; GAPS
// `listing-withdrawal`): the tools' text follows the cut deferred listing in its block, the types' text stands in
// the agents listing's place, the names in code-unit order whatever the row's (`Beta` before `alpha`); a row naming
// every name present draws none (the control), and a name a row removed counts as never listed. One case spells the
// tools' text inline, so the template above is held to the capture too.
test.each<{ name: string; rows: readonly JsonObject[]; switched: boolean; system: string[] }>([
  {
    name: "a deferred-tools row naming one tool the placement lacks: its withdrawal",
    rows: [deferredRow(["Grep"]), ...listingRows(SESSION_COMMIT_LINE), NOTE_ROW],
    switched: false,
    system: [withdrawnTools(["Grep"])],
  },
  {
    name: "two tools, a lower-case name first in the row: withdrawn in code-unit order",
    rows: [deferredRow(["alpha", "Beta"]), ...listingRows(SESSION_COMMIT_LINE), NOTE_ROW],
    switched: false,
    system: [withdrawnTools(["Beta", "alpha"])],
  },
  {
    name: "an agents row naming one type the placement lacks: its withdrawal",
    rows: [DELTA_ROW, ...listingRows(SESSION_COMMIT_LINE, ["reviewer"]), NOTE_ROW],
    switched: false,
    system: [withdrawnAgents(["reviewer"])],
  },
  {
    name: "two types, a lower-case name first in the row: withdrawn in code-unit order",
    rows: [DELTA_ROW, ...listingRows(SESSION_COMMIT_LINE, ["alpha", "Beta"]), NOTE_ROW],
    switched: false,
    system: [withdrawnAgents(["Beta", "alpha"])],
  },
  {
    name: "a tool and a type the placement lacks: the tools' piece, then the agents'",
    rows: [deferredRow(["Grep"]), ...listingRows(SESSION_COMMIT_LINE, ["reviewer"]), NOTE_ROW],
    switched: false,
    system: [withdrawnTools(["Grep"]), withdrawnAgents(["reviewer"])],
  },
  {
    name: "a never-listed name beside a gone one: the listing cut to the one, then the withdrawal",
    rows: [
      {
        type: "deferred_tools_delta",
        addedNames: [...DEFERRED_NAMES.slice(0, 1), "Grep"],
        removedNames: [],
      },
      ...listingRows(SESSION_COMMIT_LINE, ["reviewer"]),
      NOTE_ROW,
    ],
    switched: false,
    system: [
      [DEFERRED_HEADING, ...DEFERRED_NAMES.slice(1)].join("\n"),
      withdrawnTools(["Grep"]),
      withdrawnAgents(["reviewer"]),
    ],
  },
  {
    name: "a name a row removed: never listed, nothing withdrawn",
    rows: [deferredRow(["Grep"], ["Grep"]), ...listingRows(SESSION_COMMIT_LINE), NOTE_ROW],
    switched: false,
    system: [],
  },
  {
    name: "a tool gone and no agents row: the tools' text, then the agents listing whole",
    rows: [deferredRow(["Grep"]), ...listingRows(SESSION_COMMIT_LINE).slice(1), NOTE_ROW],
    switched: false,
    system: [
      [
        "The following deferred tools are no longer available in this session. Do not search for them \u2014 ToolSearch will return no match:",
        "Grep",
        "",
        "This is ambient context \u2014 do not narrate it to the user unless they ask or it is directly relevant to their request.",
      ].join("\n"),
      PIECES.agents,
    ],
  },
  {
    name: "a type gone and no skills row: the types' text, then the skills listing whole",
    rows: [DELTA_ROW, ...listingRows(SESSION_COMMIT_LINE, ["reviewer"]).toSpliced(1, 1), NOTE_ROW],
    switched: false,
    system: [withdrawnAgents(["reviewer"]), PIECES.skills],
  },
  {
    name: "under a switch: the model piece, then the two withdrawals",
    rows: [deferredRow(["Grep"]), ...listingRows(SESSION_COMMIT_LINE, ["reviewer"]), NOTE_ROW],
    switched: true,
    system: [PIECES.model, withdrawnTools(["Grep"]), withdrawnAgents(["reviewer"])],
  },
])("a listed name the placement lacks: $name", async ({ rows, switched, system }) => {
  await withScratch(async (scratch) => {
    const { fixturePlacement } = placementsUnder(scratch);
    const profile = systemTurnsProfile([
      ...CONTEXT_PIECES,
      PIECES.autoMode,
      PIECES.budget,
      PIECES.date,
    ]);
    const document = withRows(await readSession(await beforeCompaction(scratch)), rows);

    const request = deriveRequest(
      document,
      switched ? profile : underSessionModel(profile),
      TURN,
      fixturePlacement,
      {},
    );
    expect(texts(request.messages?.at(-1))).toEqual([[...system, PIECES.budget].join("\n\n")]);
  });
});

// Measured on 2.1.353 by one fenced resume under sonnet-4-5 (the reminders layout) with a never-listed name beside a
// gone one and a gone type: the cut listing and the tools' withdrawal are one wrapped block, the types' withdrawal
// its own, each before the budget and the text; under system turns the same pieces join as above. The session's
// attribution row holds the profile's lines, so no attribution rides along.
test("under the reminders layout the cut listing and the tools' withdrawal share one wrapped block, the types' withdrawal is its own", async () => {
  await withScratch(async (scratch) => {
    const { fixturePlacement } = placementsUnder(scratch);
    const commit = PIECES.attribution.split("\n")[2] ?? "";
    const rows = [
      {
        type: "deferred_tools_delta",
        addedNames: [...DEFERRED_NAMES.slice(0, 1), "Grep"],
        removedNames: [],
      },
      ...listingRows(commit, ["reviewer"]),
      NOTE_ROW,
    ];
    const document = withRows(await readSession(await beforeCompaction(scratch)), rows);

    const request = deriveRequest(
      document,
      remindersProfile(SESSION_MODEL),
      TURN,
      fixturePlacement,
      {},
    );
    expect(texts(request.messages?.at(-1))).toEqual([
      wrapped(
        `${[DEFERRED_HEADING, ...DEFERRED_NAMES.slice(1)].join("\n")}\n\n${withdrawnTools(["Grep"])}`,
      ),
      wrapped(withdrawnAgents(["reviewer"])),
      `${wrapped(PIECES.budget)}\n`,
      "Next.",
    ]);
  });
});

// A withdrawal has a measured place only beside its listing (GAPS `listing-withdrawal`): a profile whose opening
// carries no deferred listing (one no measured string gives) lists nothing, so every listed tool is gone and the
// refusal names them all; one without the agents listing refuses the listed types the same way; the reopening
// turn, the first after the harness's own compaction, refuses either, since no capture measured a withdrawal there.
// An MCP name among the gone takes the MCP heading, the MCP names first, each group in code-unit order (fenced
// captures under fable with no server: one name, one beside a built-in, two beside two); one whose server the
// config file names is not withdrawn, and the rest keep the built-in heading.
test("a withdrawal with no listing in the profile's opening or on the turn after the harness's own compaction refuses by name; an MCP name among the gone takes the MCP heading and leads, and a named server's name is not withdrawn", async () => {
  await withScratch(async (scratch) => {
    const { fixturePlacement } = placementsUnder(scratch);
    const values = {};
    const pieces = [...CONTEXT_PIECES, PIECES.autoMode, PIECES.budget, PIECES.date];
    const full = underSessionModel(systemTurnsProfile(pieces));
    const without = (kind: keyof typeof PIECES) =>
      underSessionModel(systemTurnsProfile(pieces.filter((piece) => piece !== PIECES[kind])));
    const document = await readSession(await beforeCompaction(scratch));
    const toolGone = [deferredRow(["Grep"]), ...listingRows(SESSION_COMMIT_LINE), NOTE_ROW];
    const typeGone = [DELTA_ROW, ...listingRows(SESSION_COMMIT_LINE, ["reviewer"]), NOTE_ROW];

    expect(() =>
      deriveRequest(
        withRows(document, toolGone),
        without("deferred"),
        TURN,
        fixturePlacement,
        values,
      ),
    ).toThrow(
      "the session's rows list deferred tools this placement lacks (Grep, WebFetch, WebSearch), and the profile's opening carries no deferred listing to place their withdrawal in",
    );
    expect(() =>
      deriveRequest(
        withRows(document, typeGone),
        without("agents"),
        TURN,
        fixturePlacement,
        values,
      ),
    ).toThrow(
      "the session's rows list agent types this placement lacks (Explore, reviewer), and the profile's opening carries no agents listing to place their withdrawal in",
    );

    const alpha = "mcp__example__alpha";
    const zeta = "mcp__example__zeta";
    const gone = (names: readonly string[]): string =>
      texts(
        deriveRequest(
          withRows(document, [deferredRow(names), ...listingRows(SESSION_COMMIT_LINE), NOTE_ROW]),
          full,
          TURN,
          fixturePlacement,
          values,
        ).messages?.at(-1),
      ).join("\n\n");
    expect(gone([alpha])).toContain(withdrawnMcpTools([alpha]));
    expect(gone([zeta, "Beta-example", alpha, "alpha-example"])).toContain(
      withdrawnMcpTools([alpha, zeta, "Beta-example", "alpha-example"]),
    );
    const { root, path } = configFileOf(fixturePlacement);
    const configFile = join(fixturePlacement[root], path);
    writeFileSync(
      configFile,
      JSON.stringify({ mcpServers: { example: { type: "stdio", command: "node" } } }),
    );
    const served = gone([alpha, "Grep"]);
    expect(served).toContain(withdrawnTools(["Grep"]));
    expect(served).not.toContain(alpha);
    rmSync(configFile);

    const compacted = await readSession(FULL_SESSION);
    const reopened = (rows: readonly JsonObject[]) => () =>
      deriveRequest(
        withRowsBeforeCompaction(compacted, rows),
        full,
        TURN,
        fixturePlacement,
        values,
      );
    expect(reopened(toolGone)).toThrow(
      "this placement lacks (Grep) on the turn after the harness's own compaction, where their withdrawal is unmeasured",
    );
    expect(reopened(typeGone)).toThrow(
      "this placement lacks (reviewer) on the turn after the harness's own compaction, where their withdrawal is unmeasured",
    );
  });
});
