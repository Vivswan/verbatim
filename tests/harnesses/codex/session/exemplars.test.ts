// An exemplar that keeps an id, a timestamp, or a path would put the probe's identity into every file the
// writer builds; a kind missing from the set would leave the writer with nothing to clone; and the harness's
// own block standing in for the person's message would give fresh user turns the wrong passthrough.
import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { visit } from "neotraverse/safe";
import { exemplars } from "../../../../src/harnesses/codex/session/exemplars.ts";
import { readRollout } from "../../../../src/harnesses/codex/store/rollout.ts";
import { isJsonObject } from "../../../../src/shared/json.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { linesOf, PROFILE, writeRollout } from "../harness/fixtures.ts";
import { fresh, inputOf, requestFor, texts, withPlacement } from "../request/helpers.ts";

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

// Every text or number still carrying a value under an identity key (an id, a time, a path, a revision, a
// duration), by its pointer.
function identityValues(value: unknown): string[] {
  const carried: string[] = [];
  for (const node of visit(value)) {
    const identity =
      typeof node.key === "string" &&
      /(^|_)ids?$|^timestamp$|_at$|^create_time$|^revision$|^cwd$|_ms$|^duration$/.test(node.key);
    const text = typeof node.value === "string" && node.value !== "";
    const count = typeof node.value === "number" && node.value !== 0;
    if (identity && (text || count)) carried.push(`${node.pointer}=${JSON.stringify(node.value)}`);
  }

  return carried;
}

test("one line of each kind the writer clones, keyed by type, item type, and role", async () => {
  const found = await exemplars(FILES, FIXTURES);

  // Each key is spelled from the line under it: the line's type, then the item type and the role where its
  // payload names them.
  for (const [key, line] of Object.entries(found)) {
    const [type, item, role] = key.split(".");
    const payload = isJsonObject(line.payload) ? line.payload : {};

    expect({ key, type: line.type, item: payload.type, role: payload.role }).toEqual({
      key,
      type,
      item,
      role,
    });
  }
  expect(Object.keys(found).toSorted()).toEqual([
    "compacted",
    "event_msg.item_completed",
    "event_msg.task_complete",
    "event_msg.task_started",
    "event_msg.token_count",
    "installed_skills",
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

// The installed set and the marker are the probe's measurement of the built home's system root, handed to every
// derivation through the profile: a skill its interface file hides is carried hidden, and a fresh home lists the
// visible one alone.
test("the installed set measured in a built home reaches a fresh placement's listing through the profile, the hidden skill hidden", async () => {
  using home = mkdtempDisposableSync(join(tmpdir(), "verbatim-codex-exemplars-"));
  const system = join(home.path, "skills", ".system");
  for (const [path, text] of [
    [".codex-system-skills.marker", "installed\n"],
    ["hidden/SKILL.md", "---\nname: hidden\ndescription: Hidden.\n---\n"],
    ["hidden/agents/openai.yaml", "policy:\n  allow_implicit_invocation: false\n"],
    ["visible/SKILL.md", "---\nname: visible\ndescription: Visible.\n---\n"],
  ] as const) {
    mkdirSync(join(system, dirname(path)), { recursive: true });
    writeFileSync(join(system, path), text);
  }

  const found = await exemplars(FILES, home.path);
  const installed = found.installed_skills;

  expect(installed).toEqual({
    type: "installed_skills",
    payload: [
      { directory: "hidden", name: "hidden", listed: false },
      { directory: "visible", name: "visible", listed: true },
    ],
  });
  expect(found.system_marker).toEqual({ type: "system_marker", payload: "installed" });
  const profile = {
    ...PROFILE,
    exemplars: {
      ...PROFILE.exemplars,
      ...(installed === undefined ? {} : { installed_skills: installed }),
      ...(found.system_marker === undefined ? {} : { system_marker: found.system_marker }),
    },
  };
  const listed = (files: Readonly<Record<string, string>>): Promise<string[]> =>
    withPlacement(files, async (placement) => {
      const [, developer] = inputOf(
        await requestFor(fresh(), profile, { type: "user", text: "Hi." }, placement, {}),
      );

      return (texts(developer)[0]?.split("\n") ?? []).filter(
        (line) => line.startsWith("- ") && line.includes("(file: "),
      );
    });

  expect(await listed({ "home/skills/.keep": "" })).toEqual([
    "- visible: (file: r0/visible/SKILL.md)",
  ]);
  // The measured marker, not a fixed one, keeps a root: a home marked with it keeps its own skill, where the
  // installed set would list `visible`.
  expect(
    await listed({
      "home/skills/.system/.codex-system-skills.marker": "installed\n",
      "home/skills/.system/kept/SKILL.md": "---\nname: kept\ndescription: Kept.\n---\n",
    }),
  ).toEqual(["- kept: (file: r0/kept/SKILL.md)"]);
});

test("every id, timestamp, path, and duration is blanked and every content the writer supplies is emptied; the shape stays", async () => {
  const found = await exemplars(FILES, FIXTURES);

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
  const found = await exemplars(
    { sessionId: FILES.sessionId, paths: [join(FIXTURES, "text-turn.jsonl")] },
    FIXTURES,
  );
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
  const found = await exemplars({ sessionId: FILES.sessionId, paths }, FIXTURES);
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

// Identity is blanked wherever its key sits, a record inside a list of lists included: a walk that stopped at a
// list inside a list let such an id ride into the profile.
test("an identity key inside a list of lists is blanked", async () => {
  const nested = [[{ call_id: "deep-id", label: "kept" }], "text"];
  const lines = linesOf(join(FIXTURES, "text-turn.jsonl")).map((line) =>
    line.payload.type === "task_started" ? { ...line, payload: { ...line.payload, nested } } : line,
  );
  using directory = mkdtempDisposableSync(join(tmpdir(), "verbatim-codex-exemplars-"));
  const path = writeRollout(directory.path, lines);

  const found = await exemplars({ sessionId: FILES.sessionId, paths: [path] }, FIXTURES);

  expect(identityValues(found)).toEqual([]);
  expect(found["event_msg.task_started"]).toMatchObject({
    payload: { nested: [[{ call_id: "", label: "kept" }], "text"] },
  });
});
