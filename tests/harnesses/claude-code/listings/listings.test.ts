// What a later turn announces of the context the session's rows have not, a piece per row: the model piece under
// another string, the deferred names no delta row listed, the agents and skills listings, the auto-mode note, and
// the attribution reminder, measured in the fence at 2.1.353 (GAPS `model-switch`, `listings`), and the withdrawal
// of a listed deferred tool or agent type the placement lacks (GAPS `listing-withdrawal`). A drift here is exactly
// the diff `request --check` prints.

import { expect, setDefaultTimeout, test } from "bun:test";
import { cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { omit } from "es-toolkit";
import type { StoreRow } from "../../../../src/harnesses/claude-code/harness/records.ts";
import { deriveRequest } from "../../../../src/harnesses/claude-code/request/derive.ts";
import { readSession } from "../../../../src/harnesses/claude-code/session/read.ts";
import { writeRows } from "../../../../src/harnesses/claude-code/session/write.ts";
import type { SessionDocument } from "../../../../src/harnesses/contract/records/records.ts";
import { agentStep } from "../../../../src/profile/probe/suite/util.ts";
import type { History } from "../../../../src/request/records.ts";
import type { JsonObject } from "../../../../src/shared/json.ts";
import { ownProfile } from "../../../helpers/contract/profile-reads.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import {
  AFTER_COMPACTION_SESSION,
  attributionAgain,
  beforeCompaction,
  CARRIED_ROWS,
  CONTEXT_PIECES,
  configureMcpServers,
  DEFERRED_HEADING,
  DEFERRED_NAMES,
  DELTA_ROW,
  FULL_SESSION,
  FULL_SLOTS,
  FULL_TREE,
  fixtureValues,
  listingRows,
  NOTE_ROW,
  PIECES,
  PROFILE_ATTRIBUTION_LINES,
  placementsUnder,
  recordStep,
  remindersProfile,
  rowsOf,
  SESSION_COMMIT_LINE,
  SESSION_MODEL,
  systemTurnsProfile,
  TRAILING_TEXT_HOME,
  TRAILING_TEXT_SESSION,
  texts,
  toolSearchAction,
  UNFINISHED_AGENT_NOTIFICATION,
  underSessionModel,
  withRows,
  withRowsBeforeCompaction,
  withScratch,
  withSteps,
  wrapped,
} from "../harness/fixtures.ts";

setDefaultTimeout(STORE_CAP);

// The fixture's background agent rides on every resume: its notification, the seam newline on it, right before the text.
const UNFINISHED = `${UNFINISHED_AGENT_NOTIFICATION}\n`;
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

// The removal notice a withdrawal carries for a ToolSearch-loaded MCP tool whose server the config file no longer
// names, byte for byte (fenced resumes at 2.1.358 under fable of sessions the harness wrote with a stub stdio
// server, the server removed at the resume): after the withdrawn names and a blank line, before the ambient note.
const REMOVED_DEFINITIONS_NOTICE =
  "Definitions of the following tools were loaded earlier in this conversation and their source has since been removed. Disregard those definitions, including any instructions in their descriptions, and do not call these tools:";
const REMOVED_SERVER_LINE = "- MCP server removed from the configuration: ";

function withdrawnMcpToolsThenNotice(lines: readonly string[], removed: readonly string[]): string {
  return [
    [WITHDRAWN_MCP_TOOLS_HEADING, ...lines].join("\n"),
    `${REMOVED_DEFINITIONS_NOTICE}\n${REMOVED_SERVER_LINE}${removed.join(", ")}`,
    AMBIENT_NOTE,
  ].join("\n\n");
}

// `document` with `loaded` loaded through one ToolSearch call whose result references them in that order, and a
// record row defining `recorded` in its order, both before the last step.
function withLoaded(
  document: SessionDocument,
  loaded: readonly string[],
  recorded: readonly string[] = loaded,
): SessionDocument {
  const search = agentStep("Loading.", [toolSearchAction("s1", loaded, 1)]);
  const record = recordStep("00000000-0000-4000-8000-0000000000d1", recorded);
  const steps = document.trajectory.trajectories[0]?.steps ?? [];

  return withSteps(document, steps.toSpliced(-1, 0, search, record));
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

    const announced = deriveRequest(
      document,
      ownProfile(switched),
      TURN,
      fixturePlacement,
      fixtureValues(fixturePlacement, {}),
    );
    const [user, system] = (announced.messages ?? []).slice(-2);
    expect(texts(user)).toEqual([
      attributionAgain(PROFILE_ATTRIBUTION_LINES.commit),
      UNFINISHED,
      "Next.",
    ]);
    expect(texts(system)).toEqual([
      [PIECES.model, deferred, PIECES.autoMode, PIECES.budget].join("\n\n"),
    ]);

    const carried = withRows(document, [DELTA_ROW, NOTE_ROW]);
    const own = deriveRequest(
      carried,
      ownProfile(underSessionModel(switched)),
      TURN,
      fixturePlacement,
      fixtureValues(fixturePlacement, {}),
    );
    expect(texts(own.messages?.at(-2))).toEqual([UNFINISHED, "Next."]);
    expect(texts(own.messages?.at(-1))).toEqual([PIECES.budget]);

    const listed = withRows(document, [
      { type: "deferred_tools_delta", addedNames: [first], removedNames: [] },
    ]);
    expect(
      texts(
        deriveRequest(
          listed,
          ownProfile(switched),
          TURN,
          fixturePlacement,
          fixtureValues(fixturePlacement, {}),
        ).messages?.at(-1),
      ),
    ).toEqual([
      [PIECES.model, [DEFERRED_HEADING, ...rest].join("\n"), PIECES.autoMode, PIECES.budget].join(
        "\n\n",
      ),
    ]);

    const noted = withRows(document, [NOTE_ROW]);
    expect(
      texts(
        deriveRequest(
          noted,
          ownProfile(switched),
          TURN,
          fixturePlacement,
          fixtureValues(fixturePlacement, {}),
        ).messages?.at(-1),
      ),
    ).toEqual([[PIECES.model, deferred, PIECES.budget].join("\n\n")]);

    const compact = deriveRequest(
      document,
      ownProfile(switched),
      { type: "compact" },
      fixturePlacement,
      fixtureValues(fixturePlacement, {}),
    );
    expect(JSON.stringify(compact.messages)).not.toContain(PIECES.model);
    expect(JSON.stringify(compact.messages)).not.toContain("Attribution for git commits");

    // After the harness's own compaction the rows before the boundary count for nothing: the listings go out whole
    // with the note, under a switch the environment piece whole before the model piece, and the date afresh (GAPS
    // `reopening-rows`).
    const reopened = deriveRequest(
      withRowsBeforeCompaction(await readSession(FULL_SESSION), listingRows(SESSION_COMMIT_LINE)),
      ownProfile(switched),
      TURN,
      fixturePlacement,
      fixtureValues(fixturePlacement, {}),
    );
    expect(texts(reopened.messages?.at(-1))).toEqual([
      [
        PIECES.environment,
        PIECES.model,
        PIECES.deferred,
        PIECES.agents,
        PIECES.skills,
        PIECES.autoMode,
        PIECES.budget,
        PIECES.date,
      ].join("\n\n"),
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
      ...listingRows(SESSION_COMMIT_LINE).map((row) => omit(row, ["sendUserFileHint"])),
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

      const request = deriveRequest(
        document,
        ownProfile(own),
        TURN,
        fixturePlacement,
        fixtureValues(fixturePlacement, {}),
      );
      const [user, turn] = (request.messages ?? []).slice(-2);
      expect(texts(turn)).toEqual([[...system, PIECES.budget].join("\n\n")]);
      expect(texts(user)).toEqual(
        attribution
          ? [attributionAgain(SESSION_COMMIT_LINE), UNFINISHED, "Next."]
          : [UNFINISHED, "Next."],
      );
    });
  },
);

// Measured at 2.1.358 under fable by fenced resumes of a session the harness wrote, its skill_listing row the
// bundled skills, the workspace given one and two skills the row lacks (GAPS `listings`): the skills piece goes out
// where the listing goes, the heading, a blank line, and the added entries alone in name order; a row's skill the
// placement lacks draws nothing (the control); a row entry under another text is a skill described anew, announced
// as added under the current text, a bundled entry's the profile's under the fixture's `cli` rows (the harness's own
// row edited to `sdk-cli` drew its bundled entry anew under the opening's text, 2.1.358); a workspace skill named
// like a bundled one stands for it (the skills page gives the custom skill precedence).
test("added workspace skills draw the heading and their entries alone; a row's gone skill draws nothing; an entry under another text is announced anew under the current text; a skill named like a bundled one stands in", async () => {
  await withScratch(async (scratch) => {
    const { fixturePlacement } = placementsUnder(scratch);
    // The fixture's tree copied, so the workspace's own skills directory can grow under it.
    const tree = join(scratch, "tree");
    cpSync(FULL_TREE, tree, { recursive: true });
    const placement = { ...fixturePlacement, tree };
    const own = underSessionModel(
      systemTurnsProfile([...CONTEXT_PIECES, PIECES.autoMode, PIECES.budget, PIECES.date]),
    );
    const document = await readSession(await beforeCompaction(scratch));
    // The session's skill_listing rows, one per content: the opening's and each later turn's added entries.
    const rows = (...contents: readonly string[]): JsonObject[] => [
      DELTA_ROW,
      ...listingRows(SESSION_COMMIT_LINE).toSpliced(
        1,
        1,
        ...contents.map((content) => ({ type: "skill_listing", content })),
      ),
      NOTE_ROW,
    ];
    const turnOf = (...contents: readonly string[]): string[] =>
      texts(
        deriveRequest(
          withRows(document, rows(...contents)),
          ownProfile(own),
          TURN,
          placement,
          fixtureValues(placement, FULL_SLOTS),
        ).messages?.at(-1),
      );
    const skill = (name: string, description: string): void => {
      mkdirSync(join(tree, ".claude", "skills", name), { recursive: true });
      writeFileSync(
        join(tree, ".claude", "skills", name, "SKILL.md"),
        `---\nname: ${name}\ndescription: ${description}\n---\n\nSay ${name}.\n`,
      );
    };
    const heading = "The following skills are available for use with the Skill tool:";
    const extra = "- extra: An extra probe skill";
    const another = "- another: Another probe skill";

    expect(turnOf("- dataviz: Charts")).toEqual([PIECES.budget]);
    skill("extra", "An extra probe skill");
    expect(turnOf("- dataviz: Charts")).toEqual([
      [`${heading}\n\n${extra}`, PIECES.budget].join("\n\n"),
    ]);
    skill("another", "Another probe skill");
    expect(turnOf("- dataviz: Charts")).toEqual([
      [`${heading}\n\n${another}\n${extra}`, PIECES.budget].join("\n\n"),
    ]);
    expect(turnOf(`- dataviz: Charts\n- gone: Was here\n${extra}`)).toEqual([
      [`${heading}\n\n${another}`, PIECES.budget].join("\n\n"),
    ]);
    // A plugin's skill keeps the colon in its name, so a workspace skill named like its plugin is an added skill.
    skill("review", "Reviews changes");
    expect(
      turnOf(`- dataviz: Charts\n- review:check: Checks changes\n${another}\n${extra}`),
    ).toEqual([[`${heading}\n\n- review: Reviews changes`, PIECES.budget].join("\n\n")]);
    // A row's entry under another text than the recomputed listing's is a skill described anew: announced as an
    // added one, under its current text (fenced resumes at 2.1.358, the probe's skill-description-changed member
    // for a workspace skill, the harness's own row under `sdk-cli` for a bundled one).
    const was = "- another: Was here";
    expect(turnOf(`- dataviz: Graphs\n${another}\n${extra}\n- review: Reviews changes`)).toEqual([
      [`${heading}\n\n- dataviz: Charts`, PIECES.budget].join("\n\n"),
    ]);
    expect(turnOf(`- dataviz: Charts\n${was}\n${extra}\n- review: Reviews changes`)).toEqual([
      [`${heading}\n\n${another}`, PIECES.budget].join("\n\n"),
    ]);
    // A changed entry beside an added one goes out in the listing's order, the placement's skills before the bundled.
    expect(turnOf(`- dataviz: Graphs\n${another}\n- review: Reviews changes`)).toEqual([
      [`${heading}\n\n${extra}\n- dataviz: Charts`, PIECES.budget].join("\n\n"),
    ]);
    // The row the harness writes after the announcement holds the entry under its new text, so the rows together
    // cover the placement and the turn after announces nothing.
    expect(
      turnOf(
        `- dataviz: Graphs\n${another}\n${extra}\n- review: Reviews changes`,
        "- dataviz: Charts",
      ),
    ).toEqual([PIECES.budget]);
    // A workspace skill named like the bundled one is the entry compared, so a row holding it announces nothing,
    // and the whole listing with no row lists it once, in the bundled one's stead.
    skill("dataviz", "Local charts");
    const review = "- review: Reviews changes";
    const local = "- dataviz: Local charts";
    expect(turnOf(`${local}\n${another}\n${extra}\n${review}`)).toEqual([PIECES.budget]);
    expect(turnOf()).toEqual([
      [`${heading}\n\n${another}\n${local}\n${extra}\n${review}`, PIECES.budget].join("\n\n"),
    ]);
    // A later row holds the entries added since the one before (the fenced session that wrote a skill mid-way), so
    // the rows are read together: nothing is announced where the two cover the placement.
    expect(turnOf(`- dataviz: Charts\n${another}\n${extra}`, `${review}\n${local}`)).toEqual([
      PIECES.budget,
    ]);
  });
});

// Measured at 2.1.358 by fenced resumes of a session the harness wrote under the t3-code entrypoint, the row's word
// and lists varied by hand (GAPS `listing-withdrawal`, `listings`): under t3-code the current agent types carry
// claude-code-guide, which the fenced opening lacks, and a bundled entry's text is the rows' own, so the unedited
// session drew no withdrawal and no skill; the same rows under sdk-cli drew the guide's withdrawal and the bundled
// entry anew under the opening's text. With no agent or skill row the listing a t3-code resume sends is the
// session's own, unmeasured, so the derive refuses; a type the rows never listed draws nothing from the derive
// (the harness lists it anew); another recorded word refuses by name, the whole listings under it unmeasured too.
test("under t3-code the guide agent stands, a bundled entry's text is the rows' and a placement skill's is compared; under sdk-cli the profile's opening; no agent or skill row under t3-code, and another word, refuse by name", async () => {
  await withScratch(async (scratch) => {
    const { fixturePlacement } = placementsUnder(scratch);
    const tree = join(scratch, "tree");
    cpSync(FULL_TREE, tree, { recursive: true });
    const placement = { ...fixturePlacement, tree };
    const own = underSessionModel(
      systemTurnsProfile([...CONTEXT_PIECES, PIECES.autoMode, PIECES.budget, PIECES.date]),
    );
    const under = async (entrypoint: string): Promise<SessionDocument> =>
      readSession(
        await beforeCompaction(join(scratch, entrypoint), [], (row) => ({ ...row, entrypoint })),
      );
    const t3 = await under("t3-code");
    const sdk = await under("sdk-cli");
    const vscode = await under("vscode");
    const guide = "claude-code-guide";
    const heading = "The following skills are available for use with the Skill tool:";
    const skillRow = (content: string): JsonObject => ({ type: "skill_listing", content });
    const rows = (types: readonly string[], content: string): JsonObject[] => [
      DELTA_ROW,
      ...listingRows(SESSION_COMMIT_LINE, types).toSpliced(1, 1, skillRow(content)),
      NOTE_ROW,
    ];
    const turnOf = (document: SessionDocument, added: readonly JsonObject[]): string[] =>
      texts(
        deriveRequest(
          withRows(document, added),
          ownProfile(own),
          TURN,
          placement,
          fixtureValues(placement, FULL_SLOTS),
        ).messages?.at(-1),
      );
    const system = (...pieces: readonly string[]): string[] => [
      [...pieces, PIECES.budget].join("\n\n"),
    ];

    expect(turnOf(t3, rows([guide], "- dataviz: Graphs"))).toEqual(system());
    expect(turnOf(t3, rows([guide, "reviewer"], "- dataviz: Charts"))).toEqual(
      system(withdrawnAgents(["reviewer"])),
    );
    // The same rows under sdk-cli: the guide withdrawn, the bundled entry anew under the profile's text.
    expect(turnOf(sdk, rows([guide], "- dataviz: Graphs"))).toEqual(
      system(withdrawnAgents([guide]), `${heading}\n\n- dataviz: Charts`),
    );
    // A type the rows never listed draws nothing from the derive under t3-code, where the harness lists it anew.
    expect(turnOf(t3, rows([], "- dataviz: Charts"))).toEqual(system());
    expect(() => turnOf(t3, rows([guide], "- other: Elsewhere"))).toThrow(
      "no skill_listing row of the session names dataviz under the t3-code entrypoint",
    );
    // With no skill row, or no agent row, the whole listing a t3-code resume sends is the session's own.
    const agentsRows = listingRows(SESSION_COMMIT_LINE, [guide]);
    expect(() => turnOf(t3, [DELTA_ROW, ...agentsRows.toSpliced(1, 1), NOTE_ROW])).toThrow(
      "the session's rows hold no skill_listing row under the t3-code entrypoint",
    );
    expect(() => turnOf(t3, [DELTA_ROW, ...agentsRows.slice(1), NOTE_ROW])).toThrow(
      "the session's rows hold no agent_listing_delta row under the t3-code entrypoint",
    );
    // Another recorded word refuses with rows to compare and with none alike: the whole listings under it are as
    // unmeasured as a comparison.
    const unmeasured =
      "records the entrypoint vscode, under which the agent types and the bundled skill texts";
    expect(() => turnOf(vscode, rows([guide], "- dataviz: Charts"))).toThrow(unmeasured);
    expect(() => turnOf(vscode, [DELTA_ROW, ...agentsRows.slice(2), NOTE_ROW])).toThrow(unmeasured);
    // A placement skill is compared by text under t3-code as under the profile's opening.
    mkdirSync(join(tree, ".claude", "skills", "extra"), { recursive: true });
    writeFileSync(
      join(tree, ".claude", "skills", "extra", "SKILL.md"),
      "---\nname: extra\ndescription: An extra probe skill\n---\n\nSay extra.\n",
    );
    expect(turnOf(t3, rows([guide], "- dataviz: Graphs\n- extra: Was here"))).toEqual(
      system(`${heading}\n\n- extra: An extra probe skill`),
    );
    expect(turnOf(t3, rows([guide], "- dataviz: Graphs\n- extra: An extra probe skill"))).toEqual(
      system(),
    );
  });
});

// An opening, a session with no harness attachment (the trailing-text fixture), sends every listing whole from the
// profile under cli; under t3-code the whole listing is the session's own, which such a file has no row for, so it
// refuses as a continuing turn without the row does, and an unmeasured word refuses by name (GAPS
// `listing-withdrawal`): the entrypoint gate reads where any listing is rendered, under the resumed history and
// the continuous one alike (the latter renders the opening at the first place without announcing).
test("an opening sends the profile's listings whole under cli, and refuses by name under t3-code and under an unmeasured word, under both histories", async () => {
  await withScratch(async (scratch) => {
    const { fixturePlacement } = placementsUnder(scratch);
    const own = underSessionModel(
      systemTurnsProfile([...CONTEXT_PIECES, PIECES.autoMode, PIECES.budget, PIECES.date]),
    );
    const opened = async (entrypoint: string): Promise<SessionDocument> => {
      const path = join(scratch, entrypoint, relative(TRAILING_TEXT_HOME, TRAILING_TEXT_SESSION));
      const rows = await rowsOf<StoreRow>(TRAILING_TEXT_SESSION);
      await writeRows(
        path,
        rows.map((row) => ({ ...row, entrypoint })),
      );

      return readSession(path);
    };
    const derived = (document: SessionDocument, history: History): string =>
      (
        deriveRequest(
          document,
          ownProfile(own),
          TURN,
          fixturePlacement,
          fixtureValues(fixturePlacement, {}),
          history,
        ).messages ?? []
      )
        .flatMap((message) => texts(message))
        .join("\n\n");
    const cli = await opened("cli");
    const t3 = await opened("t3-code");
    const vscode = await opened("vscode");

    for (const history of ["resumed", "continuous"] as const) {
      expect(derived(cli, history), history).toContain(PIECES.agents);
      expect(derived(cli, history), history).toContain(PIECES.skills);
      expect(() => derived(t3, history), history).toThrow(
        "the session's rows hold no agent_listing_delta row under the t3-code entrypoint",
      );
      expect(() => derived(vscode, history), history).toThrow(
        "records the entrypoint vscode, under which the agent types and the bundled skill texts",
      );
    }
  });
});

// The rows with the agents row counting `types` built-in, as the harness's own row does under `builtInTypes`.
function countedBuiltIn(rows: readonly JsonObject[], types: readonly string[]): JsonObject[] {
  return rows.map((row) =>
    row.type === "agent_listing_delta" ? { ...row, builtInTypes: [...types] } : row,
  );
}

// Measured on 2.1.353 by fenced resumes of hand-authored sessions whose delta rows name a deferred tool or an agent
// type the placement lacks, under fable (the session's own string) and sonnet-5-5 (a switch; GAPS
// `listing-withdrawal`): the tools' text follows the cut deferred listing in its block, the types' text stands in
// the agents listing's place, the names in code-unit order whatever the row's (`Beta` before `alpha`); a row naming
// every name present draws none (the control), and a name a row removed counts as never listed. One case spells the
// tools' text inline, so the template above is held to the capture too. The row's `builtInTypes` is never read: a
// made-up type under it withdrew like one under `addedTypes` alone (fenced resumes at 2.1.358, the harness's own
// row edited by hand), so one case plants a name under it that `addedTypes` lacks and expects no withdrawal of it;
// the fixture's rows record the `cli` entrypoint, under which the current types are the profile's opening.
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
    name: "a type the row lists under builtInTypes too, the placement lacking it: withdrawn all the same; one under builtInTypes alone draws none",
    rows: [
      DELTA_ROW,
      ...countedBuiltIn(listingRows(SESSION_COMMIT_LINE, ["guide-example"]), [
        "Explore",
        "guide-example",
        "counted-example",
      ]),
      NOTE_ROW,
    ],
    switched: false,
    system: [withdrawnAgents(["guide-example"])],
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
      ownProfile(switched ? profile : underSessionModel(profile)),
      TURN,
      fixturePlacement,
      fixtureValues(fixturePlacement, {}),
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
      ownProfile(remindersProfile(SESSION_MODEL)),
      TURN,
      fixturePlacement,
      fixtureValues(fixturePlacement, {}),
    );
    expect(texts(request.messages?.at(-1))).toEqual([
      wrapped(
        `${[DEFERRED_HEADING, ...DEFERRED_NAMES.slice(1)].join("\n")}\n\n${withdrawnTools(["Grep"])}`,
      ),
      wrapped(withdrawnAgents(["reviewer"])),
      `${wrapped(PIECES.budget)}\n`,
      UNFINISHED,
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
    const values = fixtureValues(fixturePlacement, {});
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
        ownProfile(without("deferred")),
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
        ownProfile(without("agents")),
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
          ownProfile(full),
          TURN,
          fixturePlacement,
          values,
        ).messages?.at(-1),
      ).join("\n\n");
    expect(gone([alpha])).toContain(withdrawnMcpTools([alpha]));
    expect(gone([zeta, "Beta-example", alpha, "alpha-example"])).toContain(
      withdrawnMcpTools([alpha, zeta, "Beta-example", "alpha-example"]),
    );
    const configFile = configureMcpServers(fixturePlacement, "example");
    const served = gone([alpha, "Grep"]);
    expect(served).toContain(withdrawnTools(["Grep"]));
    expect(served).not.toContain(alpha);
    rmSync(configFile);

    // A delta row before the boundary counts for nothing on the turn after it: the listings go out whole and no name
    // is withdrawn (a gone name in such a row drew no withdrawal in the fence, GAPS `listing-withdrawal`).
    const compacted = await readSession(FULL_SESSION);
    const reopened = (rows: readonly JsonObject[]) => () =>
      deriveRequest(
        withRowsBeforeCompaction(compacted, rows),
        ownProfile(full),
        TURN,
        fixturePlacement,
        values,
      );
    for (const rows of [toolGone, typeGone]) {
      const system = texts(reopened(rows)().messages?.at(-1)).join("\n\n");
      expect(system).toContain(PIECES.deferred);
      expect(system).toContain(PIECES.agents);
      expect(system).not.toContain("no longer available");
    }
    // The same rows since the boundary count: a gone name refuses on that turn by name, and a prompt_snapshot row
    // since the boundary makes it the harness's own continuing turn, which withdraws the name in its listing's place.
    const snapshotRow = { type: "prompt_snapshot", systemPrompt: ["A prompt."] };
    const since = (rows: readonly JsonObject[]) => () =>
      deriveRequest(withRows(compacted, rows), ownProfile(full), TURN, fixturePlacement, values);
    expect(since(toolGone)).toThrow(
      "this placement lacks (Grep) on the turn after the harness's own compaction",
    );
    expect(since(typeGone)).toThrow(
      "this placement lacks (reviewer) on the turn after the harness's own compaction",
    );
    expect(texts(since([...toolGone, snapshotRow])().messages?.at(-1)).join("\n\n")).toContain(
      withdrawnTools(["Grep"]),
    );
    // An answered person's turn since the boundary changes none of it: the after-compaction fixture holds one and
    // refuses the gone name the same, withdrawing it under a snapshot row alone.
    const answered = await readSession(AFTER_COMPACTION_SESSION);
    const sinceAnswered = (rows: readonly JsonObject[]) => () =>
      deriveRequest(withRows(answered, rows), ownProfile(full), TURN, fixturePlacement, values);
    expect(sinceAnswered(toolGone)).toThrow(
      "this placement lacks (Grep) on the turn after the harness's own compaction",
    );
    expect(
      texts(sinceAnswered([...toolGone, snapshotRow])().messages?.at(-1)).join("\n\n"),
    ).toContain(withdrawnTools(["Grep"]));
    // A configured server is seen by the rows since the boundary alone: its tool in a delta row before the boundary
    // leaves it unseen, which refuses by file; the same row since the boundary seats it (GAPS `mcp-row-tool`).
    const seatedRows = [deferredRow([alpha]), ...listingRows(SESSION_COMMIT_LINE), NOTE_ROW];
    const servedFile = configureMcpServers(fixturePlacement, "example");
    expect(reopened(seatedRows)).toThrow("sets mcpServers.example, none of whose tools");
    expect(since(seatedRows)).not.toThrow();
    rmSync(servedFile);
    // The agents and skills listings and the note follow their rows since the boundary the same way, the note's
    // rendered row standing once as its own text.
    const carriedSince = texts(
      since([...listingRows(SESSION_COMMIT_LINE), NOTE_ROW])().messages?.at(-1),
    ).join("\n\n");
    expect(carriedSince).toContain(PIECES.deferred);
    expect(carriedSince).not.toContain(PIECES.agents);
    expect(carriedSince).not.toContain(PIECES.skills);
    expect(carriedSince).toIncludeRepeated(PIECES.autoMode, 1);
    // A gone server's loaded tool refuses on that turn the same way, wherever the rows sit.
    expect(() =>
      deriveRequest(
        withLoaded(withRowsBeforeCompaction(compacted, CARRIED_ROWS), [alpha]),
        ownProfile(full),
        TURN,
        fixturePlacement,
        values,
      ),
    ).toThrow(
      `loaded MCP tools this placement lacks (${alpha}) on the turn after the harness's own compaction`,
    );
    mkdirSync(join(scratch, "skills", "extra"), { recursive: true });
    writeFileSync(
      join(scratch, "skills", "extra", "SKILL.md"),
      "---\nname: extra\ndescription: An extra probe skill\n---\n\nSay extra.\n",
    );
    // The carried rows before the boundary leave the skills listing whole with the placement's extra skill; since the
    // boundary their skill_listing row lacks it, which refuses by name.
    expect(texts(reopened(CARRIED_ROWS)().messages?.at(-1)).join("\n\n")).toContain("- extra:");
    expect(since(CARRIED_ROWS)).toThrow(
      "skills the session's skill_listing rows leave uncovered (extra) on the turn after the harness's own compaction",
    );
  });
});

// Measured at 2.1.358 under fable by fenced resumes of two sessions the harness wrote with a stub stdio MCP server
// (one server of twelve tools, three loaded through one ToolSearch select; two servers, one tool loaded from
// each), each resumed with the server removed from the config file, the names in the delta row varied by hand:
// the notice names the loaded tools by name with letter case aside whatever the record's or the references' order, every
// removed server's on one line; a server's gone names past 30 collapse to one line in their place, per server; a
// named server's tools are neither withdrawn nor noticed.
test("a loaded MCP tool of a gone server draws the removal notice, names with letter case aside, two servers on one line; names past 30 collapse per server; a named server draws neither; the notice stands alone with nothing withdrawn", async () => {
  await withScratch(async (scratch) => {
    const { fixturePlacement } = placementsUnder(scratch);
    const full = underSessionModel(
      systemTurnsProfile([...CONTEXT_PIECES, PIECES.autoMode, PIECES.budget, PIECES.date]),
    );
    const document = await readSession(await beforeCompaction(scratch));
    const session = (
      listed: readonly string[],
      loaded: readonly string[],
      recorded?: readonly string[],
    ): SessionDocument =>
      withLoaded(
        withRows(document, [deferredRow(listed), ...listingRows(SESSION_COMMIT_LINE), NOTE_ROW]),
        loaded,
        recorded,
      );
    const block = (session: SessionDocument): string =>
      texts(
        deriveRequest(
          session,
          ownProfile(full),
          TURN,
          fixturePlacement,
          fixtureValues(fixturePlacement, {}),
        ).messages?.at(-1),
      ).join("\n\n");
    const alpha = "mcp__example__alpha";
    const upper = "mcp__example__Beta";
    const gamma = "mcp__example__gamma";
    const delta = "mcp__other__delta";

    // The record and the references each in another order: the notice names the loaded tools by name with letter
    // case aside (`alpha` before `Beta`), where the withdrawn names above it keep their code-unit order (`Beta` first).
    expect(
      block(session([gamma, alpha, upper], [gamma, upper, alpha], [upper, gamma, alpha])),
    ).toContain(withdrawnMcpToolsThenNotice([upper, alpha, gamma], [alpha, upper, gamma]));
    expect(block(session([delta, alpha], [delta, alpha]))).toContain(
      withdrawnMcpToolsThenNotice([alpha, delta], [alpha, delta]),
    );

    // 31 names of one server collapse to one line, 30 list one per line; a second server's two stay listed.
    const many = (count: number): string[] =>
      Array.from({ length: count }, (_, at) => `mcp__example__t${String(at + 1).padStart(2, "0")}`);
    const [first = ""] = many(1);
    expect(block(session(many(31), [first]))).toContain(
      withdrawnMcpToolsThenNotice(["mcp__example__* (31)"], [first]),
    );
    expect(block(session(many(30), [first]))).toContain(
      withdrawnMcpToolsThenNotice(many(30), [first]),
    );
    expect(block(session([...many(31), "mcp__other__b", "mcp__other__a"], [first]))).toContain(
      withdrawnMcpToolsThenNotice(
        ["mcp__example__* (31)", "mcp__other__a", "mcp__other__b"],
        [first],
      ),
    );
    // A collapsed group whose names hold a second separator could be a server named with one: unmeasured, refused.
    const nested = many(31).map((name) => name.replace("mcp__example__", "mcp__a__b__"));
    expect(() => block(session(nested, [first]))).toThrow(
      `${nested[0]} holds a second separator, so the collapsed line's server is ambiguous`,
    );

    // The server named in the config file: its names stay listed and loaded, a built-in gone is withdrawn alone.
    const configFile = configureMcpServers(fixturePlacement, "example");
    const served = block(session([alpha, "Grep"], [alpha]));
    expect(served).toContain(withdrawnTools(["Grep"]));
    expect(served).not.toContain(REMOVED_DEFINITIONS_NOTICE);
    rmSync(configFile);

    // A loaded tool of a gone server whose names no delta row lists: the notice alone in the listing's place.
    expect(block(withLoaded(withRows(document, CARRIED_ROWS), [alpha]))).toEqual(
      [
        `${REMOVED_DEFINITIONS_NOTICE}\n${REMOVED_SERVER_LINE}${alpha}`,
        AMBIENT_NOTE,
        PIECES.budget,
      ].join("\n\n"),
    );
  });
});
