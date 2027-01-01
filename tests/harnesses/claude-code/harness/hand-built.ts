// Hand-built Claude Code sessions for the shared-row cases: one response holding one call per row, the measured
// form, answered by the result rows a spec lays out (several results in one row, blocks after them, a notice or
// a shape row before one), with the edits the cases make to their records. The rows link as the writer links them
// (GAPS `store-fields`): a result row hangs from the row holding its first call while nothing but the response's
// own rows stand between them, and every other chain row, a result after a notice included, from the chain row
// before it.

import { expect } from "bun:test";
import { readFileSync } from "node:fs";
import type { Step } from "../../../../src/atif/document/records.ts";
import {
  type Block,
  STORE_VERSION,
  type StoreRow,
} from "../../../../src/harnesses/claude-code/harness/records.ts";
import { sessionPath as storeSessionPath } from "../../../../src/harnesses/claude-code/session/locate.ts";
import { readSession } from "../../../../src/harnesses/claude-code/session/read.ts";
import { writeRows } from "../../../../src/harnesses/claude-code/session/write.ts";
import type {
  SessionDocument,
  SessionFiles,
} from "../../../../src/harnesses/contract/records/records.ts";
import type { JsonObject } from "../../../../src/shared/json.ts";
import { placedAt } from "../../../helpers/contract/placement.ts";
import { profile, textBlock, WORKSPACE, writeChecked } from "./fixtures.ts";
import { responseMessage, resultBlock, rowObject, timeAt, uuid } from "./lines.ts";
import { recordOf, withAction, withRecord, withRow } from "./refusal-cases.ts";

const SHARED_ROW_ID = "55555555-5555-4555-8555-555555555555";

// A chain row of a hand-built session: the fields every chain row carries, the ones given over them.
function chainRow(over: Record<string, unknown>): StoreRow {
  return rowObject({ sessionId: SHARED_ROW_ID, ...over }) as StoreRow;
}

function callRow(index: number, id: string, uuid: string, parentUuid: string): StoreRow {
  return chainRow({
    type: "assistant",
    uuid,
    parentUuid,
    apiBlockIndex: index,
    message: {
      ...responseMessage({
        type: "tool_use",
        id,
        name: "Bash",
        caller: { type: "direct" },
        input: { command: id },
      }),
      id: "msg_shared",
    },
  });
}

// The uuid of the hand-built session's chain row `index` (the prompt first, then one row per call, then the result rows).
export function uuidAt(index: number): string {
  return uuid(index + 1);
}

/** One result row of a hand-built session: the calls it answers, the blocks after their results, the fields over the row's, and the rows the file holds just before it (a notice, a side row). */
export interface ResultRowSpec {
  readonly ids: readonly string[];
  readonly after?: readonly Block[];
  readonly over?: Record<string, unknown>;
  readonly before?: readonly StoreRow[];
}

// A result row answering `ids` in order, its source `holder`, the row of its first call, hung from `parentUuid`.
function resultRow(
  spec: ResultRowSpec,
  uuid: string,
  holder: string,
  parentUuid: string,
  time: string,
): StoreRow {
  const results = spec.ids.map((id) => resultBlock(id) as Block);

  return chainRow({
    uuid,
    parentUuid,
    timestamp: time,
    message: { role: "user", content: [...results, ...(spec.after ?? [])] },
    sourceToolAssistantUUID: holder,
    ...spec.over,
  });
}

// A local command's notice row, as the harness writes one (the full fixture's shape), linked into the chain where
// it is written.
export function noticeRow(uuid: string, time: string, text: string): StoreRow {
  return chainRow({
    type: "system",
    subtype: "local_command",
    content: `<local-command-stdout>${text}</local-command-stdout>`,
    level: "info",
    uuid,
    timestamp: time,
    isMeta: false,
    commandRun: { command: "rename", args: text, form: "note" },
  });
}

// A request shape side row whose system prompt is `text`, which the reader derives the agent's instructions from
// (the last one in the file).
export function shapeRow(text: string, time: string): StoreRow {
  return {
    type: "api-request-shape",
    sessionId: SHARED_ROW_ID,
    shapeHash: `${text.length}`.padStart(64, "0"),
    timestamp: time,
    version: STORE_VERSION,
    shape: {
      system: [textBlock(text)],
      tools: [
        {
          name: "Bash",
          description: "Executes a bash command.",
          input_schema: {
            type: "object",
            properties: { command: { type: "string" } },
            required: ["command"],
          },
        },
      ],
    },
  };
}

// One row of a response of text blocks, `index` of the message `id`, linked into the chain where it is written.
export function textRow(
  id: string,
  index: number,
  text: string,
  uuid: string,
  time: string,
): StoreRow {
  return chainRow({
    type: "assistant",
    uuid,
    timestamp: time,
    apiBlockIndex: index,
    message: { ...responseMessage(textBlock(text)), id, stop_reason: "end_turn" },
  });
}

// A response the harness cut short, as 2.1.353 writes one, in two rows of one message: a thinking block, then a
// text, each row's usage its own (its uncached input and cache read, `inputs` per row, the cache a count or null
// as the Messages API spells it), output_tokens 0 beside the thinking count the harness had kept by then.
export function cutShortRows(
  uuids: readonly [string, string],
  time: string,
  inputs: readonly [readonly [number, number | null], readonly [number, number | null]] = [
    [2, 1],
    [1, 3],
  ],
): StoreRow[] {
  const blocks: readonly [Block, number][] = [
    [{ type: "thinking", thinking: "Weighing it.", signature: "sig" }, 4],
    [{ type: "text", text: "Cut." }, 9],
  ];

  return blocks.map(([block, thinking], index) =>
    chainRow({
      type: "assistant",
      uuid: uuids[index],
      timestamp: time,
      apiBlockIndex: index,
      message: {
        id: "msg_cut",
        type: "message",
        role: "assistant",
        model: "example-model",
        content: [block],
        stop_reason: "end_turn",
        stop_sequence: null,
        usage: {
          input_tokens: inputs[index]?.[0],
          cache_read_input_tokens: inputs[index]?.[1],
          output_tokens: 0,
          output_tokens_details: { thinking_tokens: thinking },
        },
      },
    }),
  );
}

// A compaction's boundary row preserving nothing, linked into the chain where it is written.
export function boundaryRow(uuid: string, time: string): StoreRow {
  return chainRow({
    type: "system",
    subtype: "compact_boundary",
    content: "Conversation compacted",
    isMeta: false,
    uuid,
    timestamp: time,
    level: "info",
    compactMetadata: {
      trigger: "manual",
      preTokens: 500,
      postTokens: 120,
      durationMs: 20,
      preservedMessages: { uuids: [], allUuids: [] },
    },
  });
}

// The summary row a compaction's boundary is followed by.
export function summaryRow(uuid: string, time: string, text: string): StoreRow {
  return chainRow({
    uuid,
    timestamp: time,
    message: { role: "user", content: text },
    isVisibleInTranscriptOnly: true,
    isCompactSummary: true,
  });
}

// The transcript a hand-built session is written to under `home`.
export function sessionPath(home: string): string {
  return storeSessionPath(home, WORKSPACE, SHARED_ROW_ID);
}

// A hand-built session of one response holding one call per row, the measured form, answered by the result rows
// `rows` specifies in file order, one second apart; a row's `before` rows go ahead of it, a chain row among them
// linked in. A result row hangs from its call's row until a chain row before a result interleaves, from the chain
// row before it after that, as the writer links them.
export async function callsSession(
  home: string,
  calls: readonly string[],
  rows: readonly ResultRowSpec[],
  after: readonly StoreRow[] = [],
): Promise<SessionDocument> {
  const chain: StoreRow[] = [
    chainRow({ message: { role: "user", content: "Run them." } }),
    ...calls.map((id, index) => callRow(index, id, uuidAt(index + 1), uuidAt(index))),
  ];
  let parent = uuidAt(calls.length);
  let interleaved = false;
  const link = (row: StoreRow): void => {
    interleaved = interleaved || row.type !== "api-request-shape";
    if (row.type === "api-request-shape") {
      chain.push(row);
    } else if (row.subtype === "compact_boundary") {
      chain.push({ ...row, parentUuid: null, logicalParentUuid: parent });
      parent = String(row.uuid);
    } else {
      chain.push({ ...row, parentUuid: parent });
      parent = String(row.uuid);
    }
  };
  for (const [index, spec] of rows.entries()) {
    for (const row of spec.before ?? []) link(row);
    const uuid = uuidAt(calls.length + 1 + index);
    const holder = uuidAt(calls.indexOf(spec.ids[0] ?? "") + 1);
    const time = timeAt(2 + index);
    chain.push(resultRow(spec, uuid, holder, interleaved ? parent : holder, time));
    parent = uuid;
  }
  for (const row of after) link(row);
  const path = sessionPath(home);
  await writeRows(path, chain);

  return readSession(path);
}

// The session written from `document` under `home`, byte for byte the file `original` was read from; the files written.
export async function expectWrittenByteEqual(
  document: SessionDocument,
  original: string,
  home: string,
): Promise<SessionFiles> {
  const written = await writeChecked(document, profile(), placedAt(home, WORKSPACE));
  expect(readFileSync(written.paths[0] ?? "", "utf8")).toBe(readFileSync(original, "utf8"));

  return written;
}

// A two-call session answered by one row of both results (`shared`), or by one row per result (the control).
export function twoCallSession(home: string, shared: boolean): Promise<SessionDocument> {
  const [a, b] = ["toolu_a", "toolu_b"];

  return callsSession(home, [a, b], shared ? [{ ids: [a, b] }] : [{ ids: [a] }, { ids: [b] }]);
}

// A recorded row with its message's blocks as `edit` gives them.
export function withBlocks(
  row: JsonObject,
  edit: (blocks: readonly JsonObject[]) => readonly JsonObject[],
): JsonObject {
  const message = row.message as JsonObject;

  return { ...row, message: { ...message, content: edit(message.content as JsonObject[]) } };
}

// The call at `index` of `step` with a later block naming `id` appended to its recorded row, after its results.
export function namingAfterResults(
  step: Step,
  index: number,
  id: string,
  extra: JsonObject = {},
): Step {
  return withAction(step, index, (action) =>
    withRecord(
      action,
      withRow(recordOf(action), (row) =>
        withBlocks(row, (blocks) => {
          const results = blocks.filter((block) => block.type === "tool_result").length;

          return [
            ...blocks.slice(0, results),
            { tool_use_id: id, type: "tool_result", ...extra },
            ...blocks.slice(results),
          ];
        }),
      ),
    ),
  );
}
