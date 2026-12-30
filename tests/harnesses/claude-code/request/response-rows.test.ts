// The body a turn sends is composed from its steps' parts, whatever rows the steps were read from: a response read
// from one row of several blocks (GAPS several-block-row) and a result row holding several results or a text after
// its result (GAPS several-block-result-row) send what the same session read from one row per block sends, and so
// does the session `to` writes from either, whose result and turn rows the harness merges on send
// (`adjacent-user-rows`); the per-turn effort the derive reads off the rows the writer plans included.
import { expect, test } from "bun:test";
import { join, relative } from "node:path";
import { omit } from "es-toolkit";
import type { Action, Step } from "../../../../src/atif/document/records.ts";
import type { Row, StoreRow } from "../../../../src/harnesses/claude-code/harness/records.ts";
import { deriveRequest } from "../../../../src/harnesses/claude-code/request/derive.ts";
import { readSession } from "../../../../src/harnesses/claude-code/session/read.ts";
import {
  responseRowTemplates,
  writeRows,
} from "../../../../src/harnesses/claude-code/session/write.ts";
import { lastPerTurnEffort } from "../../../../src/harnesses/claude-code/store/rows.ts";
import type {
  Placement,
  SessionDocument,
  Turn,
} from "../../../../src/harnesses/contract/records.ts";
import type { Request } from "../../../../src/request/records.ts";
import type { JsonObject } from "../../../../src/shared/json.ts";
import { edited } from "../../census/record-contract.ts";
import {
  filledProfile,
  fullHomeWith,
  OWN_ROWS_HOME,
  OWN_ROWS_SESSION,
  oneBlockSession,
  profile,
  rowsOf,
  SEVERAL_BLOCK_SESSION,
  WORKSPACE,
  withResultRow,
  withScratch,
  withTextAfterResult,
  writeChecked,
} from "../harness/fixtures.ts";
import { withAction, withStep } from "../harness/refusal-cases.ts";

const TURN: Turn = { type: "user", text: "Thanks." };

// The derive composes the document's root trajectory, so the sidechain's turn derives from a document holding the
// sidechain alone.
function sidechainOnly(document: SessionDocument): SessionDocument {
  const [, sidechain] = document.trajectory.trajectories;
  if (sidechain === undefined) throw new Error("the fixture carries a sidechain");

  return { ...document, trajectory: { ...document.trajectory, trajectories: [sidechain] } };
}

// The parts of each user message that answers a call: a result as its call's id, any other part as its kind.
function resultMessages(request: Request): string[][] {
  return (request.messages ?? [])
    .filter((message) => message.parts.some((part) => part.type === "tool_result"))
    .map((message) =>
      message.parts.map((part) => (part.type === "tool_result" ? part.call_id : part.type)),
    );
}

test("a session read from several-block rows, and the one `to` writes from it, derive the request the same session read from one row per block derives, for the main trajectory and for the sidechain", async () => {
  await withScratch(async (home) => {
    const placement: Placement = { home, osHome: home, workspace: WORKSPACE, tree: WORKSPACE };
    const derive = (document: SessionDocument) =>
      deriveRequest(document, filledProfile(placement), TURN, placement, {});
    const several = await readSession(SEVERAL_BLOCK_SESSION);
    const control = await readSession(await oneBlockSession(join(home, "control")));
    const written = await writeChecked(several, profile(), {
      home: join(home, "written"),
      workspace: WORKSPACE,
    });
    const back = await readSession(written.paths[0] ?? "");

    expect(derive(several)).toEqual(derive(control));
    expect(derive(back)).toEqual(derive(control));
    expect(derive(sidechainOnly(several))).toEqual(derive(sidechainOnly(control)));
    expect(derive(sidechainOnly(back))).toEqual(derive(sidechainOnly(control)));

    // The comparison's own control: the body carries the four-block response as four parts in the row's order,
    // the two-result row as one message of its two results, and the result with the text after it as one message.
    const kinds = (derive(several).messages ?? [])
      .filter((message) => message.role === "assistant")
      .map((message) => message.parts.map((part) => part.type));
    expect(kinds).toEqual([
      ["reasoning", "reasoning", "tool_call", "tool_call"],
      ["tool_call"],
      ["reasoning", "text"],
    ]);
    expect(resultMessages(derive(several))).toEqual([
      ["toolu_401", "toolu_402"],
      ["toolu_403", "text"],
    ]);
    expect(resultMessages(derive(sidechainOnly(several)))).toEqual([
      ["toolu_411", "toolu_412", "toolu_413"],
    ]);
  });
});

// A boundary preserves rows whole, so the live path keeps a text after a preserved result with the result; the
// turn read from that text names the row as its tail, which the compaction keeps as it keeps the result, from the
// row and from the rows `to` writes.
test("a text after a result the boundary preserves derives after the compaction, from the row and from the rows written", async () => {
  const rows = await withTextAfterResult("toolu_004", "Keep this instruction.");
  await withScratch(async (home) => {
    const placement: Placement = { home, osHome: home, workspace: WORKSPACE, tree: WORKSPACE };
    const derive = (document: SessionDocument) =>
      deriveRequest(document, filledProfile(placement), TURN, placement, {});
    const given = await readSession(await fullHomeWith(join(home, "given"), "main", rows));
    const written = await writeChecked(given, profile(), {
      home: join(home, "written"),
      workspace: WORKSPACE,
    });
    const back = await readSession(written.paths[0] ?? "");

    expect(resultMessages(derive(given))).toContainEqual(["toolu_004", "text"]);
    expect(derive(back)).toEqual(derive(given));
  });
});

// The boundary right after the result row, its lists emptied: the row is not preserved and nothing answered it, so
// the live path leaves the whole row behind, the result and the text after it alike (a result is never the turn
// the harness re-sends), and what `to` writes reads back to the same document, so both derive the same.
test("a text after a result the boundary does not preserve stays behind with it on the derive, from the row and from the rows written", async () => {
  const resultRow = "00000000-0000-4000-8000-000000000019";
  const responseAfter = "00000000-0000-4000-8000-000000000020";
  const rows = (await withTextAfterResult("toolu_004", "Old instruction."))
    .filter((row) => row.uuid !== responseAfter)
    .map((row): Row => {
      if (row.type !== "system" || row.subtype !== "compact_boundary") return row;

      const { preservedMessages: _kept, ...metadata } = row.compactMetadata;

      return {
        ...row,
        logicalParentUuid: resultRow,
        compactMetadata: { ...metadata, preservedMessages: { uuids: [], allUuids: [] } },
      };
    });
  await withScratch(async (home) => {
    const placement: Placement = { home, osHome: home, workspace: WORKSPACE, tree: WORKSPACE };
    const derive = (document: SessionDocument) =>
      deriveRequest(document, filledProfile(placement), TURN, placement, {});
    const given = await readSession(await fullHomeWith(join(home, "given"), "main", rows));
    const written = await writeChecked(given, profile(), {
      home: join(home, "written"),
      workspace: WORKSPACE,
    });
    const back = await readSession(written.paths[0] ?? "");

    expect(JSON.stringify(derive(given).messages)).not.toContain("Old instruction.");
    expect(resultMessages(derive(given))).toEqual([]);
    expect(derive(back)).toEqual(derive(given));
  });
});

// The Messages API lets a result leave its content out; the composer spells the omission as the file does, so the
// derived body carries no parts for it where the control, an empty list, carries an empty one.
test("a result whose content the harness left out derives with no parts, as the row is written, where an empty list derives an empty one", async () => {
  const contentless = await withResultRow("toolu_004", (row) => {
    const [result] = row.message.content as readonly JsonObject[];
    const { content: _content, ...rest } = result ?? {};

    return { ...row, message: { role: "user", content: [rest] } } as unknown as typeof row;
  });
  const emptied = await withResultRow("toolu_004", (row) => {
    const [result] = row.message.content as readonly JsonObject[];

    return {
      ...row,
      message: { role: "user", content: [{ ...result, content: [] }] },
    } as unknown as typeof row;
  });
  await withScratch(async (home) => {
    const placement: Placement = { home, osHome: home, workspace: WORKSPACE, tree: WORKSPACE };
    const derive = (document: SessionDocument) =>
      deriveRequest(document, filledProfile(placement), TURN, placement, {});
    const partsOf = (document: SessionDocument) =>
      (derive(document).messages ?? [])
        .flatMap((message) => message.parts)
        .filter((part) => part.type === "tool_result" && part.call_id === "toolu_004")
        .map((part) => ("parts" in part ? part.parts : undefined));

    const given = await readSession(await fullHomeWith(join(home, "given"), "main", contentless));
    expect(partsOf(given)).toEqual([undefined]);
    const written = await writeChecked(given, profile(), {
      home: join(home, "written"),
      workspace: WORKSPACE,
    });
    expect(derive(await readSession(written.paths[0] ?? ""))).toEqual(derive(given));

    const control = await readSession(await fullHomeWith(join(home, "control"), "main", emptied));
    expect(partsOf(control)).toEqual([[]]);
  });
});

// A fresh result (no record) spells an empty output as an empty list, in the file as on the wire: the derive before
// writing and after rereading agree, where a recorded result (the test above) keeps its own spelling both times.
// The exemplar's blanked block is no recorded omission. The several-block home carries no compaction, so no
// boundary decides what the derive keeps.
test("a fresh result with an empty output derives an empty list before writing and after rereading", async () => {
  await withScratch(async (home) => {
    const placement: Placement = { home, osHome: home, workspace: WORKSPACE, tree: WORKSPACE };
    const derive = (document: SessionDocument) =>
      deriveRequest(document, filledProfile(placement), TURN, placement, {});
    const partsOf = (document: SessionDocument) =>
      (derive(document).messages ?? [])
        .flatMap((message) => message.parts)
        .filter((part) => part.type === "tool_result" && part.call_id === "toolu_401")
        .map((part) => ("parts" in part ? part.parts : undefined));

    const recorded = await readSession(SEVERAL_BLOCK_SESSION);
    const fresh = withStep(recorded, 1, (step) =>
      withAction(step, 0, (action) => ({ ...omit(action, ["extensions"]), output: [] }) as Action),
    );
    expect(partsOf(fresh)).toEqual([[]]);
    const written = await writeChecked(fresh, profile(), { home, workspace: WORKSPACE });
    const back = await readSession(written.paths[0] ?? "");
    expect(partsOf(back)).toEqual([[]]);
    expect(derive(back)).toEqual(derive(fresh));
  });
});

// What each message carries: its role (the system turn's, which the neutral request keeps in its extras), and each
// part's text, or its kind for a part with none.
function rolesAndTexts(request: Request): [string, string[]][] {
  return (request.messages ?? []).map((message) => [
    typeof message.extras?.role === "string" ? message.extras.role : message.role,
    message.parts.map((part) => (part.type === "text" ? part.text : part.type)),
  ]);
}

// The harness's own rows as its resume sends them, measured in the fence on planted rows under claude-fable-5-1
// (GAPS synthetic-row, attachment-meta): a row flagged isApiErrorMessage is dropped and the user turn before it
// merges into the next user message with no response of the harness's own between; an unflagged synthetic row goes
// out as the assistant message it stores and closes the turn before it; a queued command rendered in the file
// replays its fragment as stored (worded apart from its prompt, so a regeneration would show), one not rendered
// goes into the system turn in its row's order, worded by its nested flag, true and false alike. The controls: the
// same session cut after a user turn draws `No response requested.` (GAPS dangling-user-turn).
test("the own-rows session derives as the harness resumes it: the flagged row dropped and its turn merged, the unflagged row sent, the queued commands by their rendering, and no response of the harness's own after a synthetic row", async () => {
  await withScratch(async (home) => {
    const placement: Placement = { home, osHome: home, workspace: WORKSPACE, tree: WORKSPACE };
    const derive = (document: SessionDocument) =>
      deriveRequest(document, filledProfile(placement), TURN, placement, {});
    const read = await readSession(OWN_ROWS_SESSION);
    const cut = (count: number): SessionDocument =>
      edited(read, ["trajectories", 0, "steps"], (steps: readonly Step[]) => steps.slice(0, count));

    const whole = rolesAndTexts(derive(read));
    expect(whole.slice(0, 7)).toEqual([
      ["user", ["Say ready."]],
      ["assistant", ["Ready."]],
      ["user", ["Now summarize.\n", "Try again."]],
      [
        "system",
        [
          [
            "[MESSAGE FROM NON-USER SOURCE - NOT USER INPUT]\nAlso note the time, as rendered.",
            "The user sent a new message while you were working:\nAnd keep it short.",
            "This is how Claude Code surfaces messages the user sends mid-turn \u2014 within the running turn, often alongside the next tool result, rather than as a separate conversation turn. Address the message above as you continue this turn.",
            "[MESSAGE FROM NON-USER SOURCE - NOT USER INPUT]\nThe notes changed on disk.",
          ].join("\n\n"),
        ],
      ],
      ["assistant", ["Ready again."]],
      ["user", ["Stop."]],
      ["assistant", ["[Request interrupted by user]"]],
    ]);
    expect(whole[7]?.[0]).toBe("user");
    expect(whole[7]?.[1].at(-1)).toBe(TURN.text);
    expect(whole.flatMap(([, texts]) => texts)).not.toContain("No response requested.");

    // Cut after the flagged row: the user turn before it merges into the new turn's message, no response between,
    // the turn's system turn after it as ever.
    const afterFlagged = rolesAndTexts(derive(cut(4)));
    expect(afterFlagged.slice(2).map(([role]) => role)).toEqual(["user", "system"]);
    expect(afterFlagged[2]?.[1][0]).toBe("Now summarize.");
    expect(afterFlagged[2]?.[1].at(-1)).toBe(TURN.text);

    // The control: cut after the user turn alone, the harness's own response stands between.
    const dangling = rolesAndTexts(derive(cut(3)));
    expect(dangling.slice(2, 4)).toEqual([
      ["user", ["Now summarize."]],
      ["assistant", ["No response requested."]],
    ]);
  });
});

// The launcher passes a resume the last `perTurnEffort` of every assistant row in the written file, the harness's
// own response row among them (GAPS per-turn-control, synthetic-row); the derive reads each step's rows through
// responseRowTemplates, so a synthetic row's effort must reach it as the file gives it to the launcher.
test("the derive reads a turn's effort off the harness's own response row as the launcher reads it off the written file", async () => {
  const efforts: Record<string, string> = {
    "00000000-0000-4000-8000-000000000509": "medium",
    "00000000-0000-4000-8000-000000000511": "xhigh",
  };
  const rows = (await rowsOf<StoreRow>(OWN_ROWS_SESSION)).map((row) => {
    const effort = efforts[String(row.uuid)];

    return effort === undefined ? row : { ...row, perTurnEffort: effort };
  });
  await withScratch(async (home) => {
    const given = join(home, "given", relative(OWN_ROWS_HOME, OWN_ROWS_SESSION));
    await writeRows(given, rows);
    const read = await readSession(given);
    const written = await writeChecked(read, profile(), {
      home: join(home, "written"),
      workspace: WORKSPACE,
    });
    const launcher = lastPerTurnEffort(await rowsOf<StoreRow>(written.paths[0] ?? ""));
    const steps = read.trajectory.trajectories[0]?.steps ?? [];
    const derive = lastPerTurnEffort(
      steps.flatMap((step) => responseRowTemplates(step, profile(), read.blobs)),
    );
    expect([launcher, derive]).toEqual(["xhigh", "xhigh"]);
  });
});
