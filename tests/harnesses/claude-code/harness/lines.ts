// The lines of a hand-built session file, each a JSON row over the measured defaults, and the file written under a
// scratch home. The store's boundary and chain tests and the session's locate test build their files from these.
//
// The rows: a chain row, a response row and its message, a notice, a request shape row, the uuids the rows link by,
// the fixture clock's times, the result and call blocks a message carries, the text part an edit appends, and the
// placement such a file is read under. hand-built.ts beside this file builds rows as records for the shared-row cases.

import type { ContentPart } from "../../../../src/atif/document/records.ts";
import { STORE_VERSION } from "../../../../src/harnesses/claude-code/harness/records.ts";
import type { Placement } from "../../../../src/harnesses/contract/records/records.ts";
import type { JsonObject } from "../../../../src/shared/json.ts";
import { plantSession } from "../../../helpers/sessions/claude_code.ts";
import { SESSION_MODEL, textBlock, WORKSPACE, withScratch } from "./fixtures.ts";

/** The session id withSession's file takes. */
export const OTHER_ID = "33333333-3333-4333-8333-333333333333";

/** The first eight chain-row uuids, UUIDS[n] being uuid(n + 1). */
export const UUIDS = [
  uuid(1),
  uuid(2),
  uuid(3),
  uuid(4),
  uuid(5),
  uuid(6),
  uuid(7),
  uuid(8),
] as const;

/** A text part an edit appends to a response. */
export const APPENDED: ContentPart = { type: "text", text: "Appended." };

/** The placement a session is written under here: `home` as the harness home and the user home, WORKSPACE as the claimed workspace and the tree. */
export function placed(home: string): Placement {
  return { home, userHome: home, workspace: WORKSPACE, tree: WORKSPACE };
}

/** The uuid of a hand-built session's chain row `n`, counted from one. */
export function uuid(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
}

/** A result block answering `id`, its text the id, in the key order the harness's rows carry. */
export function resultBlock(id: string): JsonObject {
  return { tool_use_id: id, type: "tool_result", content: id };
}

/** A Bash call block `id` running `command`, the id itself unless given. */
export function callBlock(id: string, command = id): JsonObject {
  return { type: "tool_use", id, name: "Bash", input: { command } };
}

/** The fixture clock's time at `second` of its first minute, the chain rows' timestamps one second apart. */
export function timeAt(second: number): string {
  return `2026-03-04T09:00:0${second}.000Z`;
}

/** The fields every chain row of a hand-built session carries, in the measured key order, `over` replacing or adding any. */
export function rowObject(over: Record<string, unknown>): Record<string, unknown> {
  return {
    parentUuid: null,
    isSidechain: false,
    type: "user",
    uuid: UUIDS[0],
    timestamp: timeAt(0),
    userType: "external",
    entrypoint: "cli",
    cwd: WORKSPACE,
    sessionId: OTHER_ID,
    version: STORE_VERSION,
    gitBranch: "main",
    ...over,
  };
}

/** A chain row as the harness writes a person's turn, the default message in its measured slot, `over` replacing any field. */
export function row(over: Record<string, unknown>): string {
  const { parentUuid, isSidechain, type, ...rest } = rowObject(over);

  return JSON.stringify({
    parentUuid,
    isSidechain,
    type,
    message: { role: "user", content: "hello" },
    ...rest,
  });
}

/** The file of `lines` planted where the harness keeps OTHER_ID's session for WORKSPACE under a scratch home, its path handed to `body`. */
export async function withSession<T>(
  lines: readonly string[],
  body: (path: string) => T | Promise<T>,
): Promise<T> {
  return await withScratch(
    async (home) =>
      await body(await plantSession(home, WORKSPACE, OTHER_ID, [`${lines.join("\n")}\n`])),
  );
}

/** A response row of one text block hanging from the first chain row, `over` replacing any of its fields. */
export function response(over: Record<string, unknown>): string {
  return row({
    type: "assistant",
    uuid: UUIDS[1],
    parentUuid: UUIDS[0],
    message: {
      ...responseMessage(textBlock("Nothing to do.")),
      id: "msg_s1",
      stop_reason: "end_turn",
    },
    ...over,
  });
}

/** A notice row of `subtype`, in the key order the fenced probe of 2.1.353 drew (a Stop hook, a 529 answered once, `/rename`). */
export function notice(
  subtype: string,
  uuid: string,
  parentUuid: string | null,
  own: Record<string, unknown>,
  timestamp = timeAt(1),
): string {
  return JSON.stringify({
    parentUuid,
    isSidechain: false,
    type: "system",
    subtype,
    ...own,
    timestamp,
    uuid,
    userType: "external",
    entrypoint: "cli",
    cwd: WORKSPACE,
    sessionId: OTHER_ID,
    version: STORE_VERSION,
    gitBranch: "main",
  });
}

/** A request shape row whose one system text is `text`, which the header's instructions read back from. */
export function shape(text: string): string {
  return JSON.stringify({
    type: "api-request-shape",
    sessionId: OTHER_ID,
    shapeHash: text,
    shape: { system: [textBlock(text)], tools: [] },
  });
}

/** The message of one example response's row holding `block`, in the store's key order. */
export function responseMessage(block: Record<string, unknown>): Record<string, unknown> {
  return {
    id: "msg_e1",
    type: "message",
    role: "assistant",
    model: SESSION_MODEL,
    content: [block],
    stop_reason: "tool_use",
    stop_sequence: null,
    usage: { input_tokens: 1, output_tokens: 1 },
  };
}
