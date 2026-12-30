// The composer's sent forms against the harness's own request index (GAPS `batching-reminder`, `pruned-requests`):
// a system turn a `batching_reminder_sent` row follows composes as every later request and a resume send it, the
// budget alone, and its sent-once form appends the reminder's text as the one request right after those results
// did, hashing to the session's own blob. A composer that joined the text into the turn would answer no request's
// hash; one that sent it on the derive would send what the harness's resume does not.
import { expect, test } from "bun:test";
import { rootTrajectory } from "../../../../src/atif/document/model.ts";
import type {
  ApiRequestBlobRow,
  ApiRequestRow,
  AttachmentRow,
  StoreRow,
} from "../../../../src/harnesses/claude-code/harness/records.ts";
import { deriveRequest } from "../../../../src/harnesses/claude-code/request/derive.ts";
import {
  type ComposedMessage,
  composeMessages,
  type Layout,
  sentForms,
} from "../../../../src/harnesses/claude-code/request/wire.ts";
import { readSession } from "../../../../src/harnesses/claude-code/session/read.ts";
import { messageHash } from "../../../../src/harnesses/claude-code/store/hash.ts";
import { recordOf } from "../../../../src/harnesses/claude-code/store/retained.ts";
import type { Placement, SessionDocument } from "../../../../src/harnesses/contract/records.ts";
import { anthropic } from "../../../../src/request/anthropic.ts";
import { isJsonObject, type JsonObject } from "../../../../src/shared/json.ts";
import {
  FULL_SESSION,
  filledProfile,
  PER_TURN_CONTROL_SESSION,
  rowsOf,
  WORKSPACE,
  withScratch,
  withSteps,
} from "../harness/fixtures.ts";

const BATCHING_KIND = "batching_reminder_sent";

// The texts of a message's content as the wire carries it: a bare string, or its text blocks' texts.
function textsOf(content: unknown): string[] {
  if (typeof content === "string") return [content];
  if (!Array.isArray(content)) return [];

  return content.flatMap((block) =>
    isJsonObject(block) && typeof block.text === "string" ? [block.text] : [],
  );
}

// The attachment rows of `kind` among `rows`, with the text each carries.
function attachmentTexts(rows: readonly StoreRow[], kind: string): string[] {
  return rows.flatMap((row) => {
    const attachment = (row as AttachmentRow).attachment;

    return row.type === "attachment" &&
      attachment.type === kind &&
      typeof attachment.text === "string"
      ? [attachment.text]
      : [];
  });
}

// The messages that follow a message of tool results alone, as the harness puts the budget and the reminder there.
function afterResults(messages: readonly JsonObject[]): JsonObject[] {
  return messages.flatMap((message, at) => {
    const content = message.content;
    const results =
      Array.isArray(content) &&
      content.length > 0 &&
      content.every((block) => isJsonObject(block) && block.type === "tool_result");
    const next = messages[at + 1];

    return results && next !== undefined ? [next] : [];
  });
}

// `document` without its batching reminder steps: what the composition must read as, the rows aside.
function withoutBatching(document: SessionDocument): SessionDocument {
  const steps = document.trajectory.trajectories[0]?.steps ?? [];

  return withSteps(
    document,
    steps.filter((step) => {
      const row = recordOf(step)?.entries[0]?.row;

      return !(isJsonObject(row?.attachment) && row.attachment.type === BATCHING_KIND);
    }),
  );
}

// The messages `document` composes to under `layout`, role and content alone, every block and nested content included.
function composedWire(document: SessionDocument, layout: Layout): JsonObject[] {
  return composeMessages(
    rootTrajectory(document.trajectory),
    document.blobs,
    layout,
    "all",
  ).messages.map(({ role, content }) => ({ role, content }) as JsonObject);
}

test("a batching reminder row composes as a sent-once block of the system turn after its results: the budget alone as content, the sent-once form hashing to the blob the requests after a result name, the derive sending the turn without it", async () => {
  const document = await readSession(PER_TURN_CONTROL_SESSION);
  const main = rootTrajectory(document.trajectory);
  const rows = await rowsOf<StoreRow>(PER_TURN_CONTROL_SESSION);
  const requests = rows.filter((row): row is ApiRequestRow => row.type === "api-request");
  const blobs = rows.filter((row): row is ApiRequestBlobRow => row.type === "api-request-blob");
  const [batching] = attachmentTexts(rows, BATCHING_KIND);
  const [opening, afterResult] = attachmentTexts(rows, "total_tokens_reminder");
  const control = blobs.find((blob) => "output_config" in blob.message)?.hash;
  if (batching === undefined || afterResult === undefined || control === undefined) {
    throw new Error("the fixture lost its reminder rows or its control blob");
  }
  expect(afterResult).not.toBe(opening);

  // The two system turns after results carry the reminder once, the budget their content; no other message does.
  const composition = composeMessages(main, document.blobs, "system-turns", "all");
  const once = composition.messages.filter((message) => message.sentOnce !== undefined);
  const texts = (message: ComposedMessage): [string[], string[]] => [
    textsOf(message.content),
    textsOf(message.sentOnce),
  ];
  expect(once.map(texts)).toEqual([
    [[afterResult], [batching]],
    [[afterResult], [batching]],
  ]);
  expect(composition.messages.filter((message) => message.role === "system")).toHaveLength(4);

  // The sent-once form is the blob the requests made right after each result name last, and every hash those
  // requests name is answered; the opening request's blob hashes its control, which no form carries yet, and the
  // resume's request names that blob too (GAPS per-turn-control).
  const forms = new Set(composition.seen.flatMap(sentForms).map(messageHash));
  const lastNamed = requests.map((request) => request.tail.at(-1) ?? "");
  expect(once.map((message) => sentForms(message).map(messageHash)[1])).toEqual(
    lastNamed.slice(1, 3),
  );
  expect(requests.map((request) => request.tail.filter((hash) => !forms.has(hash)))).toEqual([
    [control],
    [],
    [],
    [control],
  ]);

  // Under either layout the messages read as the same session without the reminder rows, nested result content
  // included (the reminders layout folds a system-side piece after a result into the result); the derived next
  // turn sends the budget alone after each result and the reminder's text nowhere.
  const plain = withoutBatching(document);
  expect(composedWire(document, "reminders")).toEqual(composedWire(plain, "reminders"));
  expect(composedWire(document, "system-turns")).toEqual(composedWire(plain, "system-turns"));
  expect(
    composeMessages(main, document.blobs, "reminders", "all").seen.flatMap(sentForms),
  ).toHaveLength(composeMessages(main, document.blobs, "reminders", "all").seen.length);
  await withScratch(async (scratch) => {
    const placement: Placement = {
      home: scratch,
      osHome: scratch,
      workspace: WORKSPACE,
      tree: WORKSPACE,
    };
    const derived = deriveRequest(
      document,
      filledProfile(placement),
      { type: "user", text: "Next." },
      placement,
      {},
    );
    const messages = anthropic.render(derived).messages as JsonObject[];
    expect(
      afterResults(messages).map((message) => [message.role, textsOf(message.content)]),
    ).toEqual([
      ["system", [afterResult]],
      ["system", [afterResult]],
    ]);
    expect(JSON.stringify(messages)).not.toContain(batching);
  });

  // The control: a session with no such row has one form per message.
  const full = await readSession(FULL_SESSION);
  const fullForms = composeMessages(
    rootTrajectory(full.trajectory),
    full.blobs,
    "system-turns",
    "all",
  ).seen;
  expect(fullForms.length).toBeGreaterThan(0);
  expect(fullForms.flatMap(sentForms)).toHaveLength(fullForms.length);
});
