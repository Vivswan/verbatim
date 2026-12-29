// The retained-record contract of this plug-in over the full fixture: the leaves the writer owns on read back, what
// an edit rebuilds while the rest of the row rides, and the open GAPS rows the contract leaves, each with the test
// that would close it.
import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { rootTrajectory } from "../../../../src/atif/document/model.ts";
import type { ContentPart, Step } from "../../../../src/atif/document/records.ts";
import { readAtifFile } from "../../../../src/atif/v2/read.ts";
import type { StoreRow } from "../../../../src/harnesses/claude-code/harness/records.ts";
import { deriveRequest } from "../../../../src/harnesses/claude-code/request/derive.ts";
import {
  composeMessages,
  requestIndexOf,
} from "../../../../src/harnesses/claude-code/request/wire.ts";
import { readSession } from "../../../../src/harnesses/claude-code/session/read.ts";
import { unsupportedFields } from "../../../../src/harnesses/claude-code/session/unsupported.ts";
import { messageHash } from "../../../../src/harnesses/claude-code/store/hash.ts";
import {
  type FieldKey,
  fieldPath,
  type SessionDocument,
} from "../../../../src/harnesses/contract/records.ts";
import type { JsonObject } from "../../../../src/shared/json.ts";
import {
  at,
  edited,
  expectOwned,
  type Keys,
  type Owned,
  pathsUnder,
  planted,
  residueOf,
  without,
} from "../../census/record-contract.ts";
import { expectOnePass } from "../../contract/one-pass.ts";
import {
  FOREIGN_ATIF,
  FULL_SESSION,
  filledProfile,
  profile,
  rowsOf,
  SESSION_ID,
  WORKSPACE,
  withScratch,
  writeChecked,
} from "../harness/fixtures.ts";
import { entriesOf, fixture, NS, withStep } from "../session/refusal-cases.ts";

const RECORD: Keys = ["extensions", NS, "record"];

const { step: stepKeys, action: actionKeys } = pathsUnder(RECORD);

const OTHER_UUID = "00000000-0000-4000-8000-00000000ffff";

// The steps of the full fixture the cases read: the two-row response whose usage carries keys beyond the counts,
// the second prompt, the responses holding one call each, the last response before the compaction, the
// compaction with its summary row, and the caveat row after it.
const RESPONSE = 7;
const PROMPT = 8;
const FIRST_CALL = 6;
const IMAGE_CALL = 10;
const FAILED_CALL = 11;
const LAST_RESPONSE = 13;
const COMPACTION = 14;
const CAVEAT = 15;

const LAST_RESPONSE_TEXT = "The folder is missing; the count is delegated.";

// The third request row of the fixture, one an edit of the second prompt prunes.
const THIRD_REQUEST = "rrrrrrrr-0000-4000-8000-000000000003";

// The response the harness's resume writes for a session left on a user turn (GAPS dangling-user-turn).
const NO_RESPONSE = "No response requested.";

// A leaf the writer owns on read back: a valid value planted there conflicts with what the writer derives, passes
// the walk unnamed, and comes back as the writer's own (the fixture's value, or `back`). `rowKeys` and `actionRowKeys` are function
// declarations below, hoisted.
const OWNED: readonly Owned[] = [
  {
    label: "a response row's parentUuid",
    keys: rowKeys(RESPONSE, 1, "parentUuid"),
    plant: OTHER_UUID,
  },
  {
    label: "a response row's model",
    keys: rowKeys(RESPONSE, 0, "message", "model"),
    plant: "other-model",
  },
  {
    label: "a response row's stop reason",
    keys: rowKeys(RESPONSE, 0, "message", "stop_reason"),
    plant: "max_tokens",
  },
  {
    label: "a response row's message id",
    keys: rowKeys(RESPONSE, 0, "message", "id"),
    plant: "msg_999",
  },
  {
    label: "a response row's output count",
    keys: rowKeys(RESPONSE, 1, "message", "usage", "output_tokens"),
    plant: 999,
  },
  { label: "a prompt row's side", keys: rowKeys(PROMPT, 0, "isSidechain"), plant: true },
  {
    label: "a prompt row's timestamp",
    keys: rowKeys(PROMPT, 0, "timestamp"),
    plant: "2026-03-04T08:00:00.000Z",
  },
  {
    label: "a boundary's trigger",
    keys: rowKeys(COMPACTION, 0, "compactMetadata", "trigger"),
    plant: "auto",
  },
  {
    label: "a boundary's preTokens",
    keys: rowKeys(COMPACTION, 0, "compactMetadata", "preTokens"),
    plant: 1,
  },
  {
    label: "a boundary's parentUuid",
    keys: rowKeys(COMPACTION, 0, "parentUuid"),
    plant: OTHER_UUID,
  },
  {
    label: "a boundary's logical parent",
    keys: rowKeys(COMPACTION, 0, "logicalParentUuid"),
    plant: OTHER_UUID,
  },
  {
    label: "a result block's call id",
    keys: actionRowKeys(FIRST_CALL, 0, "message", "content", 0, "tool_use_id"),
    plant: "toolu_999",
  },
  {
    label: "a result row's source",
    keys: actionRowKeys(FIRST_CALL, 0, "sourceToolAssistantUUID"),
    plant: OTHER_UUID,
  },
  {
    label: "a result block's error flag",
    keys: actionRowKeys(FIRST_CALL, 0, "message", "content", 0, "is_error"),
    plant: true,
    back: false,
  },
];

/** What one write of the fixture with the second prompt edited leaves: the rows, the request ids kept and dropped. */
interface Pruned {
  readonly back: SessionDocument;
  readonly rows: StoreRow[];
  readonly kept: string[];
  readonly dropped: string[];
}

function rowKeys(step: number, entry: number, ...rest: FieldKey[]): Keys {
  return stepKeys(step, "entries", entry, "row", ...rest);
}

function actionRowKeys(step: number, action: number, ...rest: FieldKey[]): Keys {
  return actionKeys(step, action, "entries", 0, "row", ...rest);
}

function walkPaths(document: SessionDocument): string[] {
  return unsupportedFields(document.trajectory, WORKSPACE, document.blobs).map((f) => f.path);
}

// The document written under a scratch home and read back, with the rows the main file holds.
function roundTrip(
  document: SessionDocument,
  home: string,
): { readonly back: SessionDocument; readonly rows: StoreRow[]; readonly path: string } {
  const written = writeChecked(document, profile(), { home, workspace: WORKSPACE });
  const path = written.paths[0] ?? "";

  return { back: readSession(path), rows: rowsOf<StoreRow>(path), path };
}

function recordOfStep(document: SessionDocument, step: number): JsonObject {
  return at(document, stepKeys(step)) as JsonObject;
}

function rowOf(record: JsonObject, entry = 0): JsonObject {
  return (entriesOf(record)[entry] as JsonObject).row as JsonObject;
}

function messageOf(row: JsonObject): JsonObject {
  return row.message as JsonObject;
}

function textOf(part: ContentPart | undefined): string {
  return part?.type === "text" ? part.text : "";
}

function withText(step: Step, index: number, text: string): Step {
  return {
    ...step,
    content: (step.content ?? []).map((part, i) =>
      i === index && part.type === "text" ? { ...part, text } : part,
    ),
  };
}

// The step with its call renamed, marker and action together, so the response is rendered anew.
function withCallRenamed(step: Step, from: string, to: string): Step {
  return {
    ...step,
    content: (step.content ?? []).map((part) =>
      part.type === "action" && part.action_id === from ? { ...part, action_id: to } : part,
    ),
    actions: (step.actions ?? []).map((action) =>
      action.action_id === from ? { ...action, action_id: to } : action,
    ),
  };
}

function rowsOfKind(rows: readonly StoreRow[], type: string): StoreRow[] {
  return rows.filter((row) => row.type === type);
}

function responseRows(rows: readonly StoreRow[], id: string): StoreRow[] {
  return rows.filter((row) => row.type === "assistant" && messageOf(row as JsonObject).id === id);
}

// The fixture with a call renamed on one step: the walk names the result's record alone (its line hangs on a row
// the rendered response no longer holds), and the document less it is what the CLI's drop writes.
function callRenamed(step: number, from: string, to: string): SessionDocument {
  const renamed = withStep(fixture(), step, (own) => withCallRenamed(own, from, to));
  const { paths, reduced } = expectOnePass(
    (document) => unsupportedFields(document, WORKSPACE, renamed.blobs),
    renamed.trajectory,
    `${from} renamed`,
  );
  expect(paths).toEqual([fieldPath("steps", step, "actions", 0, "extensions")]);

  return { ...renamed, trajectory: reduced };
}

// `document`, its second prompt edited, written under `home`: the main file's request rows, by the ids kept and
// dropped against the fixture's.
function prunedByPromptEdit(home: string, document = fixture()): Pruned {
  const ids = (rows: readonly StoreRow[]) =>
    rowsOfKind(rows, "api-request").map((row) => String(row.id));
  const { back, rows } = roundTrip(
    withStep(document, PROMPT, (step) => withText(step, 0, "Show me chart.png only.")),
    home,
  );
  const kept = ids(rows);

  return {
    back,
    rows,
    kept,
    dropped: ids(rowsOf<StoreRow>(FULL_SESSION)).filter((id) => !kept.includes(id)),
  };
}

test("a result's entry carries a digest on an answered and on a failed call, its block the identity with the harness's own keys around it; a response's entries carry no digest and identity blocks alone", () => {
  const document = fixture();
  const call = (step: number): Keys => actionKeys(step, 0);
  const digests = (keys: Keys) =>
    entriesOf(at(document, keys) as JsonObject).map((entry) => typeof entry.digest);
  const blocks = (keys: Keys, entry = 0) =>
    messageOf(rowOf(at(document, keys) as JsonObject, entry)).content;

  expect([digests(call(FIRST_CALL)), digests(call(FAILED_CALL))]).toEqual([["string"], ["string"]]);
  expect(blocks(call(FIRST_CALL))).toEqual([{ tool_use_id: "toolu_001", type: "tool_result" }]);
  expect(blocks(call(FAILED_CALL))).toEqual([
    { type: "tool_result", is_error: true, tool_use_id: "toolu_003" },
  ]);
  expect(digests(stepKeys(FIRST_CALL))).toEqual(["undefined", "undefined"]);
  expect([blocks(stepKeys(FIRST_CALL), 0), blocks(stepKeys(FIRST_CALL), 1)]).toEqual([
    [{ type: "text" }],
    [{ type: "tool_use", id: "toolu_001" }],
  ]);
});

test.each(OWNED)(
  "$label: a valid conflicting value passes the walk unnamed and comes back as the writer's own",
  (owned) =>
    expectOwned(fixture(), owned, walkPaths, (document) =>
      withScratch((home) => roundTrip(document, home).back),
    ),
);

test("an edited response text is written in place: the rows keep their uuids and their usage as read, the block takes the text", async () => {
  const document = withStep(fixture(), RESPONSE, (step) => withText(step, 1, "Edited answer."));
  await withScratch((home) => {
    const { back, rows } = roundTrip(document, home);
    const was = responseRows(rowsOf<StoreRow>(FULL_SESSION), "msg_002");
    const now = responseRows(rows, "msg_002");

    expect(now.map((row) => row.uuid)).toEqual(was.map((row) => row.uuid));
    expect(now.map((row) => JSON.stringify(messageOf(row as JsonObject).usage))).toEqual(
      was.map((row) => JSON.stringify(messageOf(row as JsonObject).usage)),
    );
    expect((messageOf(now[1] as JsonObject).content as JsonObject[])[0]?.text).toBe(
      "Edited answer.",
    );
    expect(textOf(rootTrajectory(back.trajectory).steps[RESPONSE]?.content?.[1])).toBe(
      "Edited answer.",
    );
  });
});

test("an edited output count rewrites that count alone: every other key of both rows' usage rides as read", async () => {
  const document = withStep(fixture(), RESPONSE, (step) => ({
    ...step,
    metrics: { ...step.metrics, output_tokens: 13 },
  }));
  await withScratch((home) => {
    const { rows } = roundTrip(document, home);
    const usage = (own: readonly StoreRow[]) =>
      responseRows(own, "msg_002").map((row) => messageOf(row as JsonObject).usage as JsonObject);

    expect(usage(rows)).toEqual(
      usage(rowsOf<StoreRow>(FULL_SESSION)).map((each) => ({ ...each, output_tokens: 13 })),
    );
  });
});

test("an edited compaction summary rewrites the summary row's content under the row's own uuid", async () => {
  const pristine = fixture();
  const document = withStep(pristine, COMPACTION, (step) => ({
    ...step,
    compaction: { ...step.compaction, summary: "Shorter summary." },
  }));
  const summaryUuid = rowOf(recordOfStep(pristine, COMPACTION), 1).uuid;
  await withScratch((home) => {
    const { rows } = roundTrip(document, home);
    const summary = rows.find((row) => row.uuid === summaryUuid) as JsonObject;

    expect(messageOf(summary).content).toBe("Shorter summary.");
  });
});

residueOf("claude-code", (residue) => {
  // The harness's resume closes a session left on a user turn with a response of its own before the new turn.
  residue.failing(
    "dangling-user-turn",
    "a session left on a user turn composes a closing response before the new turn",
    () => {
      const main = rootTrajectory(fixture().trajectory);
      const left = { ...main, steps: main.steps.slice(0, PROMPT + 1) };

      expect(left.steps.at(-1)?.source).toBe("user");
      const { messages } = composeMessages(left, new Map());
      const closing = messages.at(-1);
      expect({ role: closing?.role, content: closing?.content }).toEqual({
        role: "assistant",
        content: [{ type: "text", text: NO_RESPONSE }],
      });
    },
  );

  // The harness sends a compaction summary and the user row after it as one user message of two text blocks, the
  // summary with a trailing newline; with nothing preserved between them, the composition would too.
  residue.failing(
    "adjacent-user-rows",
    "a summary and the user row after it compose as one user message of two text blocks",
    () => {
      const document = without(
        fixture(),
        rowKeys(COMPACTION, 0, "compactMetadata", "preservedMessages"),
      );
      const main = rootTrajectory(document.trajectory);
      const summary = main.steps[COMPACTION]?.compaction?.summary ?? "";
      const caveat = textOf(main.steps[CAVEAT]?.content?.[0]);

      const { messages } = composeMessages(main, document.blobs);
      const from = messages.findIndex((message) => message.content[0]?.text === `${summary}\n`);
      expect(from).toBeGreaterThan(-1);
      expect(messages.slice(from).map(({ role, content }) => ({ role, content }))).toEqual([
        {
          role: "user",
          content: [
            { type: "text", text: `${summary}\n` },
            { type: "text", text: caveat },
          ],
        },
      ]);
    },
  );

  // The harness's manual compaction request leaves out the last response, which it preserves verbatim after the
  // summary; the derived compaction request would too.
  residue.failing(
    "compaction-tail",
    "the derived compaction request leaves out the last response before the prompt",
    async () => {
      const before = edited<Step[]>(fixture(), ["trajectories", 0, "steps"], (steps) =>
        steps.slice(0, LAST_RESPONSE + 1),
      );
      await withScratch((home) => {
        const placement = { home, osHome: home, workspace: WORKSPACE };
        const request = deriveRequest(
          before,
          filledProfile(placement),
          { type: "compact" },
          placement,
          {},
        );
        const texts = (request.messages ?? []).flatMap((message) =>
          message.parts.flatMap((part) => (part.type === "text" ? [part.text] : [])),
        );

        expect(texts).not.toContain(LAST_RESPONSE_TEXT);
        expect(texts.at(-1)).toStartWith("CRITICAL: Respond with TEXT ONLY.");
      });
    },
  );

  // The system turn's agent listing is cloned from the probe; a placement with agents of its own under
  // .claude/agents would list them beside the bundled ones, as the skill listing is computed from the placement's
  // SKILL.md files.
  residue.failing(
    "listings",
    "an agent under the workspace's .claude/agents is listed in the derived system turn beside the bundled one",
    async () => {
      const foreign: SessionDocument = {
        trajectory: readAtifFile(FOREIGN_ATIF).document,
        blobs: new Map(),
      };
      await withScratch((scratch) => {
        const home = join(scratch, "home");
        const workspace = join(scratch, "work");
        mkdirSync(join(workspace, ".claude", "agents"), { recursive: true });
        writeFileSync(
          join(workspace, ".claude", "agents", "example-agent.md"),
          "---\nname: example-agent\ndescription: Counts the notes.\n---\n\nCount them.\n",
        );
        const placement = { home, osHome: home, workspace };
        const request = deriveRequest(
          foreign,
          filledProfile(placement),
          { type: "user", text: "Next." },
          placement,
          {},
        );
        const system = (request.messages ?? []).find(
          (message) => message.extras?.role === "system",
        );
        const text = (system?.parts ?? [])
          .flatMap((part) => (part.type === "text" ? [part.text] : []))
          .join("\n");

        expect(text).toContain("- example-agent: Counts the notes.");
        expect(text).toContain("- general-purpose: General-purpose agent.");
      });
    },
  );

  // The session file is named by the session id, so the main record's `file` is never read; the sidechain's is
  // held (retained-shape).
  residue.test(
    "main-record-file",
    "the main record's file is ignored unnamed: the written file and the record read back carry the session id's name",
    async () => {
      const keys: Keys = pathsUnder(RECORD).header("file");
      const document = planted(fixture(), keys, "other.jsonl");
      expect(walkPaths(document)).toEqual([]);

      await withScratch((home) => {
        const { back, path } = roundTrip(document, home);

        expect(basename(path)).toBe(`${SESSION_ID}.jsonl`);
        expect(at(back, keys)).toBe(`${SESSION_ID}.jsonl`);
      });
    },
  );

  // A request row the written conversation can no longer answer for, hash by hash or through its base, is
  // dropped; every kept row still resolves against the written session.
  residue.test(
    "pruned-requests",
    "an edited prompt drops exactly the request rows the edited conversation cannot answer, and every kept row still resolves",
    async () => {
      await withScratch((home) => {
        const { back, kept, dropped } = prunedByPromptEdit(home);
        const main = rootTrajectory(back.trajectory);
        const seen = new Set(composeMessages(main, back.blobs).seen.map(messageHash));
        const was = rowsOfKind(rowsOf<StoreRow>(FULL_SESSION), "api-request");

        expect([kept.length, dropped.length]).toEqual([2, 4]);
        // Each kept row is the fixture's own, base, keep, and tail included, before its answers are judged.
        const index = requestIndexOf(main);
        expect(index.requests as unknown as StoreRow[]).toEqual(
          was.filter((row) => kept.includes(String(row.id))),
        );

        const accepted = new Set<string>();
        for (const request of index.requests) {
          const answerable =
            request.tail.every((hash) => seen.has(hash)) &&
            (request.base === undefined || accepted.has(request.base));
          expect(answerable, String(request.id)).toBe(true);
          accepted.add(request.id);
        }
        for (const id of dropped) {
          const row = was.find((each) => each.id === id) as JsonObject;
          const unanswerable =
            !(row.tail as string[]).every((hash) => seen.has(hash)) ||
            (typeof row.base === "string" && dropped.includes(row.base));
          expect(unanswerable, String(id)).toBe(true);
        }
      });
    },
  );

  // A response's reference to a pruned request goes with it, and one to a kept request stays as it was: the
  // deletion is selective, row by row (round-trip.test.ts holds the whole index going, the first prompt edited).
  residue.test(
    "pruned-request-ref",
    "a response row referencing a pruned request loses the reference; every other response row keeps its own",
    async () => {
      const referencing = planted(
        fixture(),
        rowKeys(LAST_RESPONSE, 0, "requestRef"),
        THIRD_REQUEST,
      );
      const plantedUuid = rowOf(recordOfStep(referencing, LAST_RESPONSE)).uuid;
      const originals = new Map(
        rowsOfKind(rowsOf<StoreRow>(FULL_SESSION), "assistant").map((row) => [
          row.uuid,
          row.requestRef,
        ]),
      );
      await withScratch((home) => {
        const { rows, dropped } = prunedByPromptEdit(home, referencing);
        const responses = rowsOfKind(rows, "assistant");

        expect(dropped).toContain(THIRD_REQUEST);
        expect(new Map(responses.map((row) => [row.uuid, row.requestRef]))).toEqual(
          new Map(
            [...originals].map(([uuid, ref]) => [uuid, uuid === plantedUuid ? undefined : ref]),
          ),
        );
      });
    },
  );

  // A call-started row names its call, and goes once no written row holds that call.
  residue.test(
    "call-started-orphan",
    "a call-started row is written while its call stands and goes with a renamed call",
    async () => {
      const callStarted = rowsOfKind(rowsOf<StoreRow>(FULL_SESSION), "call-started");
      expect(callStarted.map((row) => row.toolUseId)).toEqual(["toolu_003"]);

      const renamed = callRenamed(FAILED_CALL, "toolu_003", "toolu_303");
      await withScratch((home) => {
        expect(
          rowsOfKind(roundTrip(fixture(), join(home, "same")).rows, "call-started"),
        ).toHaveLength(1);
        expect(
          rowsOfKind(roundTrip(renamed, join(home, "renamed")).rows, "call-started"),
        ).toHaveLength(0);
      });
    },
  );

  // A reference to a row re-identified by a rendering follows it, and one to a row no longer written goes.
  residue.test(
    "dangling-references",
    "a renamed call's response is re-identified, the result's source follows the new row, and the bookkeeping reference to the old row goes",
    async () => {
      const pristine = fixture();
      const document = callRenamed(IMAGE_CALL, "toolu_002", "toolu_302");
      // The response row the rendering re-identifies, and the result row the call-started row's lastRowUuid names.
      const oldResponseUuid = rowOf(recordOfStep(pristine, IMAGE_CALL)).uuid;
      const oldResultUuid = at(pristine, actionRowKeys(IMAGE_CALL, 0, "uuid"));
      expect(
        rowsOfKind(rowsOf<StoreRow>(FULL_SESSION), "call-started").map((row) => row.lastRowUuid),
      ).toEqual([oldResultUuid]);
      await withScratch((home) => {
        const { rows } = roundTrip(document, home);
        const response = responseRows(rows, "msg_003");
        const result = rows.find(
          (row) =>
            row.type === "user" &&
            (messageOf(row as JsonObject).content as JsonObject[])[0]?.tool_use_id === "toolu_302",
        ) as JsonObject;
        const started = rowsOfKind(rows, "call-started")[0] as JsonObject;

        expect(response).toHaveLength(1);
        expect(response[0]?.uuid).not.toBe(oldResponseUuid);
        expect(result.sourceToolAssistantUUID).toBe(response[0]?.uuid as string);
        expect(rows.some((row) => row.uuid === oldResponseUuid)).toBe(false);
        expect(rows.some((row) => row.uuid === oldResultUuid)).toBe(false);
        expect(Object.hasOwn(started, "lastRowUuid")).toBe(false);
        expect(started.promptUuid).toBe(rowOf(recordOfStep(pristine, PROMPT)).uuid);
      });
    },
  );

  // A response whose blocks changed is rendered anew: the surviving block keeps its own recorded row's fields, and
  // the gone block's row is not written, its own field values with it.
  residue.test(
    "lost-block-rows",
    "a response less its text is one fresh row with the thinking row's fields; the text row's own effort is gone with it",
    async () => {
      // The text row alone says a distinct effort, so a row written from it would show.
      const document = withStep(
        planted(fixture(), rowKeys(RESPONSE, 1, "effort"), "max"),
        RESPONSE,
        // One row left carries one time, so the step's end goes with the text (the walk names it otherwise).
        ({ end_time: _end, ...step }) => ({
          ...step,
          content: (step.content ?? []).filter((part) => part.type !== "text"),
        }),
      );
      const [thinking, text] = entriesOf(recordOfStep(fixture(), RESPONSE)).map(
        (entry) => entry.row as JsonObject,
      );
      await withScratch((home) => {
        const { rows } = roundTrip(document, home);
        const now = responseRows(rows, "msg_002");
        const fresh = now[0] as JsonObject;

        expect(now).toHaveLength(1);
        expect([thinking?.uuid, text?.uuid]).not.toContain(fresh.uuid);
        expect(fresh.effort).toBe(thinking?.effort as string);
        expect(fresh.effort).not.toBe("max");
        expect((messageOf(fresh).content as JsonObject[]).map((block) => block.type)).toEqual([
          "thinking",
        ]);
      });
    },
  );
});
