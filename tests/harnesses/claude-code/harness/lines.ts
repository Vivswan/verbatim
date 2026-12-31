// The lines of a hand-built session file, each a JSON row over the measured defaults, and the file written under
// a scratch home: a chain row, a response row and its message, a notice, a request shape row, the uuids the rows
// link by, the text part an edit appends, and the placement such a file is read under. The store's boundary and
// chain tests and the session's locate test build their files from these; hand-built.ts beside this file builds
// rows as records for the shared-row cases.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { projectPathToHash } from "cc-session-io";
import type { ContentPart } from "../../../../src/atif/document/records.ts";
import { STORE_VERSION } from "../../../../src/harnesses/claude-code/harness/records.ts";
import type { Placement } from "../../../../src/harnesses/contract/records/records.ts";
import { WORKSPACE, withScratch } from "./fixtures.ts";

/** The placement a session is written under here: `home` as the harness home and the user home, WORKSPACE as the claimed workspace and the tree. */
export function placed(home: string): Placement {
  return { home, userHome: home, workspace: WORKSPACE, tree: WORKSPACE };
}

export const OTHER_ID = "33333333-3333-4333-8333-333333333333";

// The uuid of a hand-built session's chain row `n`, counted from one.
export function uuid(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
}

// The chain rows of a hand-built session, by position; built after its helper, so it sits below it.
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

export function row(over: Record<string, unknown>): string {
  return JSON.stringify({
    parentUuid: null,
    isSidechain: false,
    type: "user",
    message: { role: "user", content: "hello" },
    uuid: "00000000-0000-4000-8000-000000000001",
    timestamp: "2026-03-04T09:00:00.000Z",
    userType: "external",
    entrypoint: "cli",
    cwd: "/home/example/project",
    sessionId: OTHER_ID,
    version: STORE_VERSION,
    gitBranch: "main",
    ...over,
  });
}

export async function withSession<T>(
  lines: readonly string[],
  body: (path: string) => T | Promise<T>,
): Promise<T> {
  return await withScratch(async (home) => {
    const dir = join(home, "projects", projectPathToHash("/home/example/project"));
    mkdirSync(dir, { recursive: true });
    const path = join(dir, `${OTHER_ID}.jsonl`);
    writeFileSync(path, `${lines.join("\n")}\n`);

    return await body(path);
  });
}

export function response(over: Record<string, unknown>): string {
  return row({
    type: "assistant",
    uuid: "00000000-0000-4000-8000-000000000002",
    parentUuid: "00000000-0000-4000-8000-000000000001",
    message: {
      id: "msg_s1",
      type: "message",
      role: "assistant",
      model: "example-model",
      content: [{ type: "text", text: "Nothing to do." }],
      stop_reason: "end_turn",
      stop_sequence: null,
      usage: { input_tokens: 1, output_tokens: 1 },
    },
    ...over,
  });
}

// The notice rows the fenced probe of 2.1.353 drew (a Stop hook, a 529 answered once, `/rename`), in its key order.
export function notice(
  subtype: string,
  uuid: string,
  parentUuid: string | null,
  own: Record<string, unknown>,
  timestamp = "2026-03-04T09:00:01.000Z",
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
    cwd: "/home/example/project",
    sessionId: OTHER_ID,
    version: STORE_VERSION,
    gitBranch: "main",
  });
}

// A request shape row whose one system text is `text`, which the header's instructions read back from.
export function shape(text: string): string {
  return JSON.stringify({
    type: "api-request-shape",
    sessionId: OTHER_ID,
    shapeHash: text,
    shape: { system: [{ type: "text", text }], tools: [] },
  });
}

/** A text part an edit appends to a response. */
export const APPENDED: ContentPart = { type: "text", text: "Appended." };

// The message of one example response's row holding `block`, in the store's key order.
export function responseMessage(block: Record<string, unknown>): Record<string, unknown> {
  return {
    id: "msg_e1",
    type: "message",
    role: "assistant",
    model: "example-model",
    content: [block],
    stop_reason: "tool_use",
    stop_sequence: null,
    usage: { input_tokens: 1, output_tokens: 1 },
  };
}
