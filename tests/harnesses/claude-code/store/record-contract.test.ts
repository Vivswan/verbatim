// The retained-record contract of this plug-in over the full fixture: the leaves the writer owns on read back, what
// an edit rebuilds while the rest of the row rides, and the GAPS rows this file settles, each test named after its
// row.
import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { rootTrajectory } from "../../../../src/atif/document/model.ts";
import type { ContentPart, Step } from "../../../../src/atif/document/records.ts";
import type {
  ApiRequestBlobRow,
  ApiRequestRow,
  StoreRow,
} from "../../../../src/harnesses/claude-code/harness/records.ts";
import { deriveRequest } from "../../../../src/harnesses/claude-code/request/derive.ts";
import { composeMessages, sentForms } from "../../../../src/harnesses/claude-code/request/wire.ts";
import { sessionPath } from "../../../../src/harnesses/claude-code/session/locate.ts";
import { readSession } from "../../../../src/harnesses/claude-code/session/read.ts";
import { writeRows } from "../../../../src/harnesses/claude-code/session/write.ts";
import {
  type HashedMessage,
  messageHash,
} from "../../../../src/harnesses/claude-code/store/hash.ts";
import { sideRowsOf } from "../../../../src/harnesses/claude-code/store/retained.ts";
import { unsupportedFields } from "../../../../src/harnesses/claude-code/walk/walk.ts";
import { type FieldKey, fieldPath } from "../../../../src/harnesses/contract/paths.ts";
import type { SessionDocument } from "../../../../src/harnesses/contract/records.ts";
import { isJsonObject, type JsonObject } from "../../../../src/shared/json.ts";
import {
  at,
  edited,
  expectOwned,
  type Keys,
  keysTo,
  type Owned,
  planted,
  without,
} from "../../census/record-contract.ts";
import { expectOnePass } from "../../contract/one-pass.ts";
import {
  FULL_SESSION,
  filledProfile,
  foreignDocument,
  PER_TURN_CONTROL_SESSION,
  PER_TURN_CONTROL_SESSION_ID,
  profile,
  rowsOf,
  SESSION_ID,
  WORKSPACE,
  withScratch,
  writeChecked,
} from "../harness/fixtures.ts";
import { entriesOf, fixture, NS, withStep } from "../harness/refusal-cases.ts";

const RECORD: Keys = ["extensions", NS, "record"];

const { header: headerKeys, step: stepKeys, action: actionKeys } = keysTo(RECORD);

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
const LOCAL_COMMAND = 17;

const LAST_RESPONSE_TEXT = "The folder is missing; the count is delegated.";

// The second request row of the fixture, whose tail names the first call's result message, and the third, one an
// edit of the second prompt prunes.
const SECOND_REQUEST = "rrrrrrrr-0000-4000-8000-000000000002";
const THIRD_REQUEST = "rrrrrrrr-0000-4000-8000-000000000003";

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
async function roundTrip(
  document: SessionDocument,
  home: string,
): Promise<{ readonly back: SessionDocument; readonly rows: StoreRow[]; readonly path: string }> {
  const written = await writeChecked(document, profile(), {
    home,
    userHome: home,
    workspace: WORKSPACE,
    tree: WORKSPACE,
  });
  const path = written.paths[0] ?? "";

  return { back: await readSession(path), rows: await rowsOf<StoreRow>(path), path };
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
async function prunedByPromptEdit(home: string, document = fixture()): Promise<Pruned> {
  const ids = (rows: readonly StoreRow[]) =>
    rowsOfKind(rows, "api-request").map((row) => String(row.id));
  const { back, rows } = await roundTrip(
    withStep(document, PROMPT, (step) => withText(step, 0, "Show me chart.png only.")),
    home,
  );
  const kept = ids(rows);

  return {
    back,
    rows,
    kept,
    dropped: ids(await rowsOf<StoreRow>(FULL_SESSION)).filter((id) => !kept.includes(id)),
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
      withScratch(async (home) => (await roundTrip(document, home)).back),
    ),
);

test("an edited response text is written in place: the rows keep their uuids and their usage as read, the block takes the text", async () => {
  const document = withStep(fixture(), RESPONSE, (step) => withText(step, 1, "Edited answer."));
  await withScratch(async (home) => {
    const { back, rows } = await roundTrip(document, home);
    const was = responseRows(await rowsOf<StoreRow>(FULL_SESSION), "msg_002");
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
  await withScratch(async (home) => {
    const { rows } = await roundTrip(document, home);
    const usage = (own: readonly StoreRow[]) =>
      responseRows(own, "msg_002").map((row) => messageOf(row as JsonObject).usage as JsonObject);

    expect(usage(rows)).toEqual(
      usage(await rowsOf<StoreRow>(FULL_SESSION)).map((each) => ({ ...each, output_tokens: 13 })),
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
  await withScratch(async (home) => {
    const { rows } = await roundTrip(document, home);
    const summary = rows.find((row) => row.uuid === summaryUuid) as JsonObject;

    expect(messageOf(summary).content).toBe("Shorter summary.");
  });
});

// The system turn's agent listing is recomputed from the placement's `.claude/agents` and the config directory's
// beside the bundled entries (GAPS `agents`), as the skill listing is from its SKILL.md files.
test("an agent under the workspace's .claude/agents is listed in the derived system turn beside the bundled one", async () => {
  const foreign = foreignDocument();
  await withScratch((scratch) => {
    const home = join(scratch, "home");
    const workspace = join(scratch, "work");
    mkdirSync(join(workspace, ".claude", "agents"), { recursive: true });
    writeFileSync(
      join(workspace, ".claude", "agents", "example-agent.md"),
      "---\nname: example-agent\ndescription: Counts the notes.\n---\n\nCount them.\n",
    );
    const placement = { home, userHome: home, workspace, tree: workspace };
    const request = deriveRequest(
      foreign,
      filledProfile(placement),
      { type: "user", text: "Next." },
      placement,
      {},
    );
    const system = (request.messages ?? []).find((message) => message.extras?.role === "system");
    const text = (system?.parts ?? [])
      .flatMap((part) => (part.type === "text" ? [part.text] : []))
      .join("\n");

    expect(text).toContain("- example-agent: Counts the notes.");
    expect(text).toContain("- general-purpose: General-purpose agent.");
  });
});

// The session file is named by the session id, so the main record's `file` is never read; the sidechain's is
// held (retained-shape).
test("main-record-file: the main record's file is ignored unnamed: the written file and the record read back carry the session id's name", async () => {
  const keys: Keys = headerKeys("file");
  const document = planted(fixture(), keys, "other.jsonl");
  expect(walkPaths(document)).toEqual([]);

  await withScratch(async (home) => {
    const { back, path } = await roundTrip(document, home);

    expect(basename(path)).toBe(`${SESSION_ID}.jsonl`);
    expect(at(back, keys)).toBe(`${SESSION_ID}.jsonl`);
  });
});
// The harness hashes a ToolSearch result's message with the `Tool loaded.` text it appends after the result (GAPS
// `tool-reference-result`), so a request row naming that message by hash stays only while the writer composes the
// session's own run with every reference standing; the second request's tail is that one message.
test("a request row whose tail names a ToolSearch result's message, its loaded text included, survives the write", async () => {
  const reference = { type: "tool_reference", tool_name: "WebFetch" };
  const searched = withStep(fixture(), FIRST_CALL, (step) => ({
    ...step,
    actions: (step.actions ?? []).map((action) => ({
      ...action,
      name: "ToolSearch",
      arguments: { query: "select:WebFetch" },
      output: [{ type: "data", data: reference }],
    })),
  }));
  const named = messageHash({
    role: "user",
    content: [
      { tool_use_id: "toolu_001", type: "tool_result", content: [reference] },
      { type: "text", text: "Tool loaded." },
    ],
  });
  const second = stepKeys(RESPONSE, "entries", 0, "before", 0);
  expect((at(searched, second) as ApiRequestRow).id).toBe(SECOND_REQUEST);
  const document = planted(searched, [...second, "tail"], [named]);

  await withScratch(async (home) => {
    const { rows } = await roundTrip(document, home);
    const kept = rowsOfKind(rows, "api-request").map((row) => String(row.id));
    expect(kept).toContain(SECOND_REQUEST);
  });
});

// A request row the written conversation can no longer answer for, hash by hash or through its base, is
// dropped; every kept row still resolves against the written session.
test("pruned-requests: an edited prompt drops exactly the request rows the edited conversation cannot answer, and every kept row still resolves", async () => {
  await withScratch(async (home) => {
    const { back, kept, dropped } = await prunedByPromptEdit(home);
    const main = rootTrajectory(back.trajectory);
    const seen = new Set(
      composeMessages(main, back.blobs, "system-turns", "all")
        .seen.flatMap(sentForms)
        .map(messageHash),
    );
    const was = rowsOfKind(await rowsOf<StoreRow>(FULL_SESSION), "api-request");

    expect([kept.length, dropped.length]).toEqual([2, 4]);
    // Each kept row is the fixture's own, base, keep, and tail included, before its answers are judged.
    const requests = sideRowsOf(main).filter(
      (row): row is ApiRequestRow => row.type === "api-request",
    );
    expect(requests as unknown as StoreRow[]).toEqual(
      was.filter((row) => kept.includes(String(row.id))),
    );

    const accepted = new Set<string>();
    for (const request of requests) {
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
});
// The writer composes each request row's index under the profile of the string its params name (GAPS
// `per-turn-control`), so a request row naming no model string, or an empty one no store keys a profile by, has
// nothing to compose under and is refused at its row; the harness writes the body's `model` into every request
// row's params.
test.each([
  [
    "no model string",
    ({ model: _dropped, ...params }: JsonObject) => params,
    "a required property",
  ],
  [
    "an empty model string",
    (params: JsonObject) => ({ ...params, model: "" }),
    "must NOT have fewer than 1 characters",
  ],
])("a request row whose params name %s is refused at its row", async (_case, edit, fault) => {
  const rows = await rowsOf<StoreRow>(PER_TURN_CONTROL_SESSION);
  const at = rows.findIndex((row) => row.type === "api-request");
  const params = edit((rows[at] as ApiRequestRow).params);
  const edited = rows.with(at, { ...rows[at], params } as StoreRow);
  await withScratch(async (home) => {
    const path = sessionPath(home, WORKSPACE, PER_TURN_CONTROL_SESSION_ID);
    await writeRows(path, edited);
    await expect(readSession(path)).rejects.toThrow(
      `:7: row type api-request lacks a valid params.model: ${fault}`,
    );
  });
});

// A response's reference to a pruned request goes with it, and one to a kept request stays as it was: the
// deletion is selective, row by row (round-trip.test.ts holds the whole index going, the first prompt edited).
test("pruned-request-ref: a response row referencing a pruned request loses the reference; every other response row keeps its own", async () => {
  const referencing = planted(fixture(), rowKeys(LAST_RESPONSE, 0, "requestRef"), THIRD_REQUEST);
  const plantedUuid = rowOf(recordOfStep(referencing, LAST_RESPONSE)).uuid;
  const originals = new Map(
    rowsOfKind(await rowsOf<StoreRow>(FULL_SESSION), "assistant").map((row) => [
      row.uuid,
      row.requestRef,
    ]),
  );
  await withScratch(async (home) => {
    const { rows, dropped } = await prunedByPromptEdit(home, referencing);
    const responses = rowsOfKind(rows, "assistant");

    expect(dropped).toContain(THIRD_REQUEST);
    expect(new Map(responses.map((row) => [row.uuid, row.requestRef]))).toEqual(
      new Map([...originals].map(([uuid, ref]) => [uuid, uuid === plantedUuid ? undefined : ref])),
    );
  });
});
// The writer keeps a request whose tail names the system turn as sent once (the budget's text, then the batching
// reminder's) once its base is answerable: the per-turn-control home with its opening blob's control taken off,
// so the opening request answers by content alone (the control's own form is `per-turn-control`'s).
test("pruned-requests: a request naming the system turn as sent once, the batching reminder appended, is kept with its base and every response's requestRef", async () => {
  const rows = await rowsOf<StoreRow>(PER_TURN_CONTROL_SESSION);
  const opening = rows.find(
    (row) =>
      row.type === "api-request-blob" &&
      isJsonObject(row.message) &&
      "output_config" in row.message,
  ) as ApiRequestBlobRow | undefined;
  if (opening === undefined) throw new Error("the fixture lost its control blob");
  const { output_config: _control, ...bare } = opening.message as JsonObject;
  const rehashed = messageHash(bare as HashedMessage);
  const edited = rows.map((row): StoreRow => {
    if (row === opening) return { ...row, hash: rehashed, message: bare };
    if (row.type !== "api-request") return row;

    const { tail } = row as ApiRequestRow;

    return { ...row, tail: tail.map((hash) => (hash === opening.hash ? rehashed : hash)) };
  });
  const ids = (list: readonly StoreRow[]) => rowsOfKind(list, "api-request").map((row) => row.id);
  const refs = (list: readonly StoreRow[]) =>
    rowsOfKind(list, "assistant").map((row) => row.requestRef);
  expect(ids(edited)).toHaveLength(4);

  await withScratch(async (scratch) => {
    const source = sessionPath(join(scratch, "source"), WORKSPACE, PER_TURN_CONTROL_SESSION_ID);
    await writeRows(source, edited);
    const written = await writeChecked(await readSession(source), profile(), {
      home: join(scratch, "written"),
      userHome: join(scratch, "written"),
      workspace: WORKSPACE,
      tree: WORKSPACE,
    });
    const back = await rowsOf<StoreRow>(written.paths[0] ?? "");

    expect(ids(back)).toEqual(ids(edited));
    expect(refs(back)).toEqual(refs(edited));
  });
});
// A call-started row names its call, and goes once no written row holds that call.
test("call-started-orphan: a call-started row is written while its call stands and goes with a renamed call", async () => {
  const callStarted = rowsOfKind(await rowsOf<StoreRow>(FULL_SESSION), "call-started");
  expect(callStarted.map((row) => row.toolUseId)).toEqual(["toolu_003"]);

  const renamed = callRenamed(FAILED_CALL, "toolu_003", "toolu_303");
  await withScratch(async (home) => {
    expect(
      rowsOfKind((await roundTrip(fixture(), join(home, "same"))).rows, "call-started"),
    ).toHaveLength(1);
    expect(
      rowsOfKind((await roundTrip(renamed, join(home, "renamed"))).rows, "call-started"),
    ).toHaveLength(0);
  });
});
// A reference to a row re-identified by a rendering follows it, and one to a row no longer written goes.
test("dangling-references: a renamed call's response is re-identified, the result's source follows the new row, and the bookkeeping reference to the old row goes", async () => {
  const pristine = fixture();
  const document = callRenamed(IMAGE_CALL, "toolu_002", "toolu_302");
  // The response row the rendering re-identifies, and the result row the call-started row's lastRowUuid names.
  const oldResponseUuid = rowOf(recordOfStep(pristine, IMAGE_CALL)).uuid;
  const oldResultUuid = at(pristine, actionRowKeys(IMAGE_CALL, 0, "uuid"));
  expect(
    rowsOfKind(await rowsOf<StoreRow>(FULL_SESSION), "call-started").map((row) => row.lastRowUuid),
  ).toEqual([oldResultUuid]);
  await withScratch(async (home) => {
    const { rows } = await roundTrip(document, home);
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
});
// A response whose blocks changed is rendered anew: the surviving block keeps its own recorded row's fields, and
// the gone block's row is not written, its own field values with it.
test("lost-block-rows: a response less its text is one fresh row with the thinking row's fields; the text row's own effort is gone with it", async () => {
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
  await withScratch(async (home) => {
    const { rows } = await roundTrip(document, home);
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
});

// The fixture's last turn ends in a background launch's result, which keeps the last response in the harness's
// manual compaction request (GAPS compaction-tail); the derived compaction request keeps it too, before the prompt.
test("compaction-tail: the derived compaction request keeps the last response after a background launch, before the prompt", async () => {
  const before = edited<Step[]>(fixture(), ["trajectories", 0, "steps"], (steps) =>
    steps.slice(0, LAST_RESPONSE + 1),
  );
  await withScratch((home) => {
    const placement = { home, userHome: home, workspace: WORKSPACE, tree: WORKSPACE };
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

    expect(texts.at(-2)).toBe(LAST_RESPONSE_TEXT);
    expect(texts.at(-1)).toStartWith("CRITICAL: Respond with TEXT ONLY.");
  });
});

// The harness sends a compaction summary, the user row after it, and a local command's output after that as one
// user message of three text blocks, each earlier text with a trailing newline; with nothing preserved between
// them, the composition would too (the hook summary between them, without a text, composes as nothing).
test("a summary, the user row after it, and a local command's notice compose as one user message of three text blocks", () => {
  const document = without(
    fixture(),
    rowKeys(COMPACTION, 0, "compactMetadata", "preservedMessages"),
  );
  const main = rootTrajectory(document.trajectory);
  const summary = main.steps[COMPACTION]?.compaction?.summary ?? "";
  const caveat = textOf(main.steps[CAVEAT]?.content?.[0]);
  const output = textOf(main.steps[LOCAL_COMMAND]?.content?.[0]);
  expect(output).toStartWith("<local-command-stdout>");

  const { messages } = composeMessages(main, document.blobs, "system-turns", "all");
  const from = messages.findIndex((message) => message.content[0]?.text === `${summary}\n`);
  expect(from).toBeGreaterThan(-1);
  expect(messages.slice(from).map(({ role, content }) => ({ role, content }))).toEqual([
    {
      role: "user",
      content: [
        { type: "text", text: `${summary}\n` },
        { type: "text", text: `${caveat}\n` },
        { type: "text", text: output },
      ],
    },
  ]);
});
