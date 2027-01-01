// An exemplar that keeps an id, a timestamp, or a path would put the probe's identity into every file the
// writer builds; a kind missing from the set would leave the writer with nothing to clone; and the harness's
// own block standing in for the person's message would give fresh user turns the wrong passthrough.
import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { exemplars } from "../../../../src/harnesses/codex/session/exemplars.ts";
import { readRollout } from "../../../../src/harnesses/codex/store/rollout.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";

setDefaultTimeout(STORE_CAP);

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
      cli_version: "0.180.0",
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

// An exemplar is cloned into rollouts this plug-in reads, so emptying must leave a line of the verified shape: a
// reasoning item's null `content` or `encrypted_content` stays null (a list in its place is out of shape), and a
// local shell or web search `action` keeps its `type` with its leaves emptied (an empty object is no action).
// The response items are read under the fixture's own header: a blanked identity the schema holds to a UUID
// pattern (the header's id, a thread id) is the writer's to fill, not a shape the reader takes as blanked.
test("the extracted response items of the local shell and web search fixtures stay lines the rollout reader accepts, nulls and action types kept", async () => {
  const paths = [join(FIXTURES, "web-search.jsonl"), join(FIXTURES, "local-shell.jsonl")];
  const found = await exemplars({ sessionId: FILES.sessionId, paths });
  const [header] = readFileSync(paths[0] as string, "utf8").split("\n");
  const body = Object.entries(found)
    .filter(([key]) => key.startsWith("response_item."))
    .map(([, line]) => JSON.stringify(line));

  expect(found["response_item.reasoning"]).toMatchObject({
    payload: { content: [], encrypted_content: null },
  });
  expect(found["response_item.local_shell_call"]).toMatchObject({
    payload: { call_id: "", action: { type: "exec", command: [], timeout_ms: null } },
  });
  expect(found["response_item.web_search_call"]).toMatchObject({
    payload: { action: { type: "search", query: "" } },
  });

  using directory = mkdtempDisposableSync(join(tmpdir(), "verbatim-codex-exemplars-"));

  const path = join(directory.path, "rollout.jsonl");
  writeFileSync(path, `${[header, ...body].join("\n")}\n`);
  const rollout = await readRollout(path);

  expect(rollout.lines.length).toBe(body.length);
});
