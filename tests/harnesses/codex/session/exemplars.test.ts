// An exemplar that keeps an id, a timestamp, or a path would put the probe's identity into every file the
// writer builds; a kind missing from the set would leave the writer with nothing to clone; and the harness's
// own block standing in for the person's message would give fresh user turns the wrong passthrough.
import { expect, test } from "bun:test";
import { join, resolve } from "node:path";
import { exemplars } from "../../../../src/harnesses/codex/session/exemplars.ts";

const FIXTURES = resolve(import.meta.dir, "../../../fixtures/sessions/codex");
const FILES = {
  sessionId: "00000000-0000-4000-8000-000000000002",
  paths: [
    join(FIXTURES, "tool-calls.jsonl"),
    join(FIXTURES, "reasoning-and-custom-tool.jsonl"),
    join(FIXTURES, "compaction.jsonl"),
    join(FIXTURES, "text-turn.jsonl"),
  ],
};

function identityValues(value: unknown, path = ""): string[] {
  if (Array.isArray(value))
    return value.flatMap((entry, index) => identityValues(entry, `${path}[${index}]`));
  if (value === null || typeof value !== "object") return [];

  return Object.entries(value).flatMap(([key, entry]) => {
    const here = `${path}.${key}`;
    const scalar = typeof entry === "string" || typeof entry === "number";
    if (
      /(^|_)ids?$|^timestamp$|^create_time$|^cwd$/.test(key) &&
      scalar &&
      entry !== "" &&
      entry !== 0
    ) {
      return [`${here}=${JSON.stringify(entry)}`];
    }

    return identityValues(entry, here);
  });
}

test("one line of each kind the writer clones, keyed by type, item type, and role", async () => {
  const found = await exemplars(FILES);

  expect(Object.keys(found).sort()).toEqual([
    "compacted",
    "event_msg.item_completed",
    "event_msg.task_complete",
    "event_msg.task_started",
    "event_msg.token_count",
    "response_item.custom_tool_call",
    "response_item.custom_tool_call_output",
    "response_item.function_call",
    "response_item.function_call_output",
    "response_item.message.assistant",
    "response_item.message.developer",
    "response_item.message.user",
    "response_item.reasoning",
    "session_meta",
    "token_usage_record",
    "turn_context",
    "world_state",
  ]);
});

test("every id, timestamp, path, and duration is blanked and every content the writer supplies is emptied; the shape stays", async () => {
  const found = await exemplars(FILES);

  expect(identityValues(found)).toEqual([]);
  expect(found.session_meta).toMatchObject({
    timestamp: "",
    ordinal: 0,
    payload: {
      id: "",
      cwd: "",
      runtime_workspace_roots: [],
      cli_version: "0.179.0",
      context_window: { window_id: "" },
      base_instructions: { text: "You are an example coding agent." },
    },
  });
  expect(found["response_item.function_call"]).toMatchObject({
    payload: { id: "", call_id: "", name: "exec_command", status: "completed" },
    metadata: { client_authored: false },
  });
  expect(found.compacted).toMatchObject({
    payload: { window_number: 1, compaction_response_id: "", window_id: "" },
  });
});

test("the person's own message outranks the harness's block as the user message exemplar, its content emptied", async () => {
  const found = await exemplars({
    sessionId: FILES.sessionId,
    paths: [join(FIXTURES, "text-turn.jsonl")],
  });
  const user = found["response_item.message.user"] as {
    payload: {
      content: unknown[];
      internal_chat_message_metadata_passthrough?: { content_item_kinds?: string[] };
    };
    metadata: { retained_source?: unknown };
  };

  expect(user.payload.content).toEqual([]);
  expect(user.payload.internal_chat_message_metadata_passthrough?.content_item_kinds).toEqual([
    "user.text",
  ]);
  expect(user.metadata.retained_source).toBeDefined();
});
