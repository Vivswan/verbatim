// The script is the harness under test everywhere else, so its own turn loop is pinned here against the recorder
// in-process: the workspace's AGENTS.md left out of the prompt, a tool result that did not open the next call, a
// failed read not flagged as an error, a read reaching outside the workspace by path or by link, a path the
// filesystem cannot resolve crashing the script, a session touched after a refused post, or an empty or conflicting
// flag let through to fail at the endpoint would each show up later as a probe that disagreed with the derivation
// for no visible reason. A reply no next turn could take, written as it came, would fail that later turn instead.
// The home's tools file is the one piece the derivation leaves to the live side: a file not offered, or a malformed
// one posted, would hide the home's tools from a check. The home's hooks file is the one thing the script starts
// outside the process: a command not run, run elsewhere than the workspace, or its output left out of the prompt
// would make --live agree with a derive that refuses it.
import { expect, mock, setDefaultTimeout, spyOn, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempDisposableSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  EXAMPLE_NAME,
  EXAMPLE_PROMPT,
  EXAMPLE_TOOLS,
  EXAMPLE_VERSION,
} from "../../../../src/harnesses/example/harness/records.ts";
import {
  main,
  runScript,
  type ScriptRun,
  type Send,
} from "../../../../src/harnesses/example/launch/script.ts";
import { lay, locate } from "../../../../src/harnesses/example/session/locate.ts";
import { read } from "../../../../src/harnesses/example/session/read.ts";
import { write } from "../../../../src/harnesses/example/session/write.ts";
import { readLog } from "../../../../src/recorder/log.ts";
import type { ScriptedTurn } from "../../../../src/recorder/records.ts";
import { startRecorder } from "../../../../src/recorder/server.ts";
import type { FunctionTool } from "../../../../src/request/records.ts";
import type { JsonObject } from "../../../../src/shared/json.ts";
import { placedAt } from "../../../helpers/contract/placement.ts";
import { CHILD_CAP } from "../../../helpers/host/constants.ts";
import {
  exampleProfile,
  FAILING_COMMAND,
  FAILING_TAIL,
  HOME_TOOL,
  HOOK_MARKER,
  hooksText,
  MARKER_COMMAND,
  MODEL,
  REFUSED_HOOKS_FILES,
  readFileTurn,
  scriptedRequests,
  sessionWith,
  textTurn,
  writeHooksFile,
  writeToolsFile,
} from "../harness/fixtures.ts";

setDefaultTimeout(CHILD_CAP);

const ASK: { readonly type: "user"; readonly text: string } = {
  type: "user",
  text: "What is in notes.txt?",
};
const ENV = {
  EXAMPLE_ENDPOINT: "http://127.0.0.1:1",
  EXAMPLE_KEY: "example",
  EXAMPLE_KEY_HEADER: "authorization",
};
// A tool whose schema reaches a definition through an encoded pointer: a valid URI reference, which the draft passes.
const REF_TOOL: FunctionTool = {
  type: "function",
  name: "find_file",
  description: "Find a file by its path.",
  parameters: {
    type: "object",
    properties: { file: { $ref: "#/$defs/file%20path" } },
    $defs: { "file path": { type: "string" } },
  },
};
// A tool whose schema carries data spelled like schema members where the draft takes data (an example, a const, a
// default), which no URI grammar reads.
const DATA_TOOL: FunctionTool = {
  type: "function",
  name: "place_order",
  description: "Place an order.",
  parameters: {
    type: "object",
    properties: {
      order: { const: { $id: "order 1" } },
      note: { type: "object", default: { $schema: "not a uri" } },
    },
    examples: [{ $ref: "file path" }],
  },
};

interface Workspace {
  readonly home: string;
  readonly workspace: string;
  readonly log: string;
}

function layout(root: string, files: Readonly<Record<string, string>>): Workspace {
  const workspace = join(root, "workspace");
  mkdirSync(workspace, { recursive: true });
  for (const [name, text] of Object.entries(files)) writeFileSync(join(workspace, name), text);

  return { home: join(root, "home"), workspace, log: join(root, "recorder") };
}

// The script resumed once on `session` against a recorder answering `turns`; the recorder's request log.
async function resumed(
  session: string,
  workspace: string,
  log: string,
  turns: readonly ScriptedTurn[],
): Promise<string> {
  await using recorder = await startRecorder({
    directory: log,
    harness: { name: EXAMPLE_NAME, version: EXAMPLE_VERSION },
    turns,
    callsBefore: 0,
  });
  await runScript({
    session,
    wire: {},
    turn: ASK,
    endpoint: recorder.url,
    key: ENV.EXAMPLE_KEY,
    keyHeader: "authorization",
    headers: {},
    model: "env-model",
    workspace,
    version: EXAMPLE_VERSION,
  });

  return join(log, "requests.jsonl");
}

async function takeTurn(
  root: string,
  files: Readonly<Record<string, string>>,
  turns: readonly ScriptedTurn[],
  model: string | null = MODEL,
): Promise<{ readonly session: string; readonly log: string }> {
  const { home, workspace, log } = layout(root, files);
  const written = await write(sessionWith([], model), exampleProfile(), placedAt(home, workspace));
  const session = written.paths[0] ?? "";

  return { session, log: await resumed(session, workspace, log, turns) };
}

// A session written under a fresh layout and its bytes, for a turn that must leave the file as it was.
async function writtenSession(
  root: string,
): Promise<{ readonly workspace: string; readonly session: string; readonly before: string }> {
  const { home, workspace } = layout(root, {});
  const written = await write(sessionWith([]), exampleProfile(), placedAt(home, workspace));
  const session = written.paths[0] ?? "";

  return { workspace, session, before: readFileSync(session, "utf8") };
}

// One run of the script on `session` against the closed port, posting through `send`.
function runThrough(
  session: string,
  workspace: string,
  turn: ScriptRun["turn"],
  send: Send,
): Promise<void> {
  return runScript(
    {
      session,
      wire: {},
      turn,
      endpoint: ENV.EXAMPLE_ENDPOINT,
      key: ENV.EXAMPLE_KEY,
      keyHeader: "authorization",
      headers: {},
      model: "env-model",
      workspace,
      version: EXAMPLE_VERSION,
    },
    send,
  );
}

test("the prompt folds the workspace's AGENTS.md in, and the tool's result opens the second call", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-script-test-"));

  const { session, log } = await takeTurn(
    scratch.path,
    { "AGENTS.md": "Answer in one line.\n", "notes.txt": "Milk.\n" },
    [readFileTurn("notes.txt"), textTurn("Milk.")],
  );

  const [first, second] = await scriptedRequests(log);
  expect(first?.system).toEqual([{ text: `${EXAMPLE_PROMPT}\n\nAnswer in one line.\n` }]);
  expect(second?.messages?.at(-1)).toEqual({
    role: "user",
    parts: [{ type: "tool_result", call_id: "call_1", parts: [{ type: "text", text: "Milk.\n" }] }],
  });
  expect((await read(session)).trajectory.trajectories[0]?.steps).toHaveLength(3);
});

test("the home's tools file is offered after the script's own tool, in file order, and a home without one offers the script's alone", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-script-test-"));
  writeToolsFile(join(scratch.path, "home"), JSON.stringify([HOME_TOOL, REF_TOOL, DATA_TOOL]));
  using bare = mkdtempDisposableSync(join(tmpdir(), "verbatim-script-test-"));

  const { log } = await takeTurn(scratch.path, {}, [textTurn("Hi.")]);
  const { log: bareLog } = await takeTurn(bare.path, {}, [textTurn("Hi.")]);

  const [first] = await scriptedRequests(log);
  const [bareFirst] = await scriptedRequests(bareLog);
  expect(first?.tools).toHaveLength(4);
  expect(first?.tools).toMatchObject([...EXAMPLE_TOOLS, HOME_TOOL, REF_TOOL, DATA_TOOL]);
  expect(bareFirst?.tools).toHaveLength(1);
  expect(bareFirst?.tools).toMatchObject(EXAMPLE_TOOLS);
});

// A session's file notes the home it was written under; a file laid elsewhere resumes in the laying home, whose
// tools file is the one the harness would see.
test("a session laid into another home offers that home's tools file, not the one its note names", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-script-test-"));
  const { home, workspace, log } = layout(scratch.path, {});
  const written = await write(sessionWith([]), exampleProfile(), placedAt(home, workspace));
  const laying = join(scratch.path, "home-laid");
  writeToolsFile(laying, JSON.stringify([HOME_TOOL]));
  await lay(written.paths[0] ?? "", laying);

  const requests = await resumed(locate(laying, written.sessionId), workspace, log, [
    textTurn("Hi."),
  ]);

  const [first] = await scriptedRequests(requests);
  expect(first?.tools).toHaveLength(2);
  expect(first?.tools).toMatchObject([...EXAMPLE_TOOLS, HOME_TOOL]);
});

// The hook runs through the shell with the workspace as its directory (its marker lands there, and the file it
// reads sits there alone) and what it prints ends the prompt, after the AGENTS.md text; the control home has no
// hooks file.
test("the hooks file's command runs through the shell in the workspace, where it leaves its marker, and its output ends the prompt after the AGENTS.md text; a home without one leaves the prompt as it was", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-script-test-"));
  writeHooksFile(
    join(scratch.path, "home"),
    hooksText(`${MARKER_COMMAND} && read -r line < notes.txt && echo "$line"`),
  );
  using bare = mkdtempDisposableSync(join(tmpdir(), "verbatim-script-test-"));
  const files = { "AGENTS.md": "Answer in one line.\n", "notes.txt": "Milk.\n" };

  const { log } = await takeTurn(scratch.path, files, [textTurn("Hi.")]);
  const { log: bareLog } = await takeTurn(bare.path, files, [textTurn("Hi.")]);

  expect(existsSync(join(scratch.path, "workspace", HOOK_MARKER))).toBe(true);
  const [first] = await scriptedRequests(log);
  const [bareFirst] = await scriptedRequests(bareLog);
  expect(first?.system).toEqual([
    { text: `${EXAMPLE_PROMPT}\n\nAnswer in one line.\n\n\nMilk.\n` },
  ]);
  expect(bareFirst?.system).toEqual([{ text: `${EXAMPLE_PROMPT}\n\nAnswer in one line.\n` }]);
});

// Every refusal names the file; the structural ones name the fault's place in the list through the schema.
const ACCEPTS = ": expected a JSON list of function tools the API accepts (";
const REFUSED_TOOLS_FILES: readonly [name: string, text: string, tail: string][] = [
  ["text that is not JSON", "[", " is not a tools file: "],
  ["a JSON object", "{}", ACCEPTS],
  [
    "a list with a tool lacking its name",
    '[{"type":"function","parameters":{"type":"object"}}]',
    ACCEPTS,
  ],
  ["a list with a tool of another type", '[{"type":"opaque","body":{}}]', ACCEPTS],
  ["a list with a tool lacking its parameters", '[{"type":"function","name":"x"}]', ACCEPTS],
  [
    "a list with a tool whose name is empty",
    '[{"type":"function","name":"","parameters":{"type":"object"}}]',
    ACCEPTS,
  ],
  [
    "a list with a tool whose name has a space",
    '[{"type":"function","name":"list files","parameters":{"type":"object"}}]',
    ACCEPTS,
  ],
  [
    "a list with a tool whose name runs past 128 characters",
    `[{"type":"function","name":"${"x".repeat(129)}","parameters":{"type":"object"}}]`,
    ACCEPTS,
  ],
  [
    "a list with a tool whose parameters reference a pointer with a space",
    '[{"type":"function","name":"x","parameters":{"type":"object","properties":{"p":{"$ref":"#/$defs/file path"}}}}]',
    ACCEPTS,
  ],
  [
    "a list with a tool whose parameters carry an id that is no URI reference",
    '[{"type":"function","name":"x","parameters":{"type":"object","$id":"a b"}}]',
    ACCEPTS,
  ],
  [
    "a list with a tool whose parameters name a dialect that is no URI",
    '[{"type":"function","name":"x","parameters":{"type":"object","$schema":"not a uri"}}]',
    ACCEPTS,
  ],
  [
    "a list with a tool whose parameters reach a dynamic anchor with a space",
    '[{"type":"function","name":"x","parameters":{"type":"object","properties":{"p":{"$dynamicRef":"#a b"}}}}]',
    ACCEPTS,
  ],
  [
    "a list with a tool whose parameters are a schema of another type",
    '[{"type":"function","name":"x","parameters":{"type":"string"}}]',
    ACCEPTS,
  ],
  [
    "a list with a tool whose parameters name no type",
    '[{"type":"function","name":"x","parameters":{}}]',
    ACCEPTS,
  ],
  [
    "a list with a tool whose parameters are no schema",
    '[{"type":"function","name":"x","parameters":{"type":"object","properties":[]}}]',
    ACCEPTS,
  ],
  [
    "a list with a tool whose parameters name a type no schema has",
    '[{"type":"function","name":"x","parameters":{"type":"object","properties":{"p":{"type":"text"}}}}]',
    ACCEPTS,
  ],
  [
    "a list with a tool whose parameters are a string",
    '[{"type":"function","name":"x","parameters":"p"}]',
    ACCEPTS,
  ],
  [
    "a list with a tool carrying wire extras",
    '[{"type":"function","name":"x","parameters":{"type":"object"},"extras":{"description":5}}]',
    ACCEPTS,
  ],
  [
    "a list with a tool whose extras are a string",
    '[{"type":"function","name":"x","parameters":{"type":"object"},"extras":"bad"}]',
    ACCEPTS,
  ],
  [
    "a list with a tool carrying a key no tool has",
    '[{"type":"function","name":"x","parameters":{"type":"object"},"input_schema":{}}]',
    ACCEPTS,
  ],
  [
    "a list naming the script's own tool",
    '[{"type":"function","name":"read_file","parameters":{"type":"object"}}]',
    ': the tool "read_file" is offered twice',
  ],
  [
    "a list naming one tool twice",
    '[{"type":"function","name":"x","parameters":{"type":"object"}},{"type":"function","name":"x","parameters":{"type":"object"}}]',
    ': the tool "x" is offered twice',
  ],
];

/** A home file the script refuses by its path before any post: how it is planted under a home, and what follows the path in the refusal. */
type RefusedHomeFile = readonly [name: string, plant: (home: string) => string, tail: string];

// The two files the script reads under its home: the tools file through the script's own reader, the hooks file
// through `hookOf`, which the derive shares; the hook that exits otherwise than 0 is the script's alone, since the
// derive starts none.
const REFUSED_HOME_FILES: readonly RefusedHomeFile[] = [
  ...REFUSED_TOOLS_FILES.map(
    ([name, text, tail]): RefusedHomeFile => [
      `a tools file holding ${name}`,
      (home) => writeToolsFile(home, text),
      tail,
    ],
  ),
  ...REFUSED_HOOKS_FILES.map(
    ([name, text, tail]): RefusedHomeFile => [
      `a hooks file holding ${name}`,
      (home) => writeHooksFile(home, text),
      tail,
    ],
  ),
  [
    "a hooks file whose command exits otherwise than 0",
    (home) => writeHooksFile(home, hooksText(FAILING_COMMAND)),
    FAILING_TAIL,
  ],
];

test.each(REFUSED_HOME_FILES)(
  "%s is refused naming the file before any post, the session left as it was",
  async (_name, plant, tail) => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-script-test-"));
    const { home, workspace } = layout(scratch.path, {});
    const file = plant(home);
    const written = await write(sessionWith([]), exampleProfile(), placedAt(home, workspace));
    const session = written.paths[0] ?? "";
    const before = readFileSync(session, "utf8");

    await expect(
      runScript({
        session,
        wire: {},
        turn: ASK,
        endpoint: ENV.EXAMPLE_ENDPOINT,
        key: ENV.EXAMPLE_KEY,
        keyHeader: "authorization",
        headers: {},
        model: "env-model",
        workspace,
        version: EXAMPLE_VERSION,
      }),
    ).rejects.toThrow(`${file}${tail}`);

    expect(readFileSync(session, "utf8")).toBe(before);
  },
);

test("the environment's model is what every request asks for, over the session's own, which the session keeps", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-script-test-"));

  const { session, log } = await takeTurn(scratch.path, { "notes.txt": "Milk.\n" }, [
    readFileTurn("notes.txt"),
    textTurn("Milk."),
  ]);

  expect((await scriptedRequests(log)).map((request) => request.model)).toEqual([
    "env-model",
    "env-model",
  ]);
  expect((await read(session)).trajectory.trajectories[0]?.trajectory.agent.model?.name).toBe(
    MODEL,
  );
});

test("a session naming no model takes the environment's and keeps it for the next turn", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-script-test-"));

  const { session, log } = await takeTurn(scratch.path, {}, [textTurn("Nothing.")], null);

  expect((await scriptedRequests(log)).map((request) => request.model)).toEqual(["env-model"]);
  expect((await read(session)).trajectory.trajectories[0]?.trajectory.agent.model?.name).toBe(
    "env-model",
  );
});

const ESCAPES: readonly [
  name: string,
  lay: (root: string, workspace: string) => void,
  asked: string,
][] = [
  ["a path that climbs out of the workspace", () => {}, "../secret.txt"],
  [
    "a link inside the workspace that points out of it",
    (root, workspace) => symlinkSync(join(root, "secret.txt"), join(workspace, "note.txt")),
    "note.txt",
  ],
  [
    "a missing file under a linked directory that points out of the workspace",
    (root, workspace) => symlinkSync(root, join(workspace, "out")),
    "out/missing.txt",
  ],
  [
    "a dangling link two hops long that points out of the workspace",
    (root, workspace) => {
      symlinkSync(join(root, "missing.txt"), join(workspace, "b"));
      symlinkSync(join(workspace, "b"), join(workspace, "a"));
    },
    "a",
  ],
  [
    "a missing name beneath a loop of links",
    (_root, workspace) => {
      symlinkSync(join(workspace, "loop2"), join(workspace, "loop1"));
      symlinkSync(join(workspace, "loop1"), join(workspace, "loop2"));
    },
    "loop1/missing.txt",
  ],
  [
    "a name under a regular file",
    (_root, workspace) => writeFileSync(join(workspace, "regular.txt"), "x\n"),
    "regular.txt/missing.txt",
  ],
  [
    "a relative dangling link under a linked directory outside the workspace, placed by its real parent",
    (root, workspace) => {
      mkdirSync(join(workspace, "a", "b"), { recursive: true });
      mkdirSync(join(root, "outside"));
      symlinkSync(join(root, "outside"), join(workspace, "a", "b", "out"));
      symlinkSync("../secret-missing.txt", join(root, "outside", "dangling"));
    },
    "a/b/out/dangling",
  ],
];

test.each(ESCAPES)(
  "%s is refused by the tool as an errored result, whatever the file holds",
  async (_name, lay, asked) => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-script-test-"));
    writeFileSync(join(scratch.path, "secret.txt"), "not for the model\n");
    const workspace = join(scratch.path, "workspace");
    mkdirSync(workspace, { recursive: true });
    lay(scratch.path, workspace);

    const { log } = await takeTurn(scratch.path, {}, [readFileTurn(asked), textTurn("No.")]);

    const [, second] = await scriptedRequests(log);
    expect(second?.messages?.at(-1)).toMatchObject({
      role: "user",
      parts: [
        {
          type: "tool_result",
          parts: [{ type: "text", text: `${asked} is not a file under the workspace` }],
          is_error: true,
        },
      ],
    });
  },
);

test("a path with a NUL byte is refused as not a path, before the filesystem sees it", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-script-test-"));

  const { log } = await takeTurn(scratch.path, {}, [
    readFileTurn("bad\0name.txt"),
    textTurn("No."),
  ]);

  const [, second] = await scriptedRequests(log);
  expect(second?.messages?.at(-1)).toMatchObject({
    role: "user",
    parts: [
      {
        type: "tool_result",
        parts: [{ type: "text", text: "a path with a NUL byte is not a path" }],
        is_error: true,
      },
    ],
  });
});

test("a missing file under a workspace reached through a link is unreadable, not outside", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-script-test-"));
  mkdirSync(join(scratch.path, "real-workspace"));
  symlinkSync(join(scratch.path, "real-workspace"), join(scratch.path, "workspace"));

  const { log } = await takeTurn(scratch.path, {}, [readFileTurn("missing.txt"), textTurn("No.")]);

  const [, second] = await scriptedRequests(log);
  expect(second?.messages?.at(-1)).toMatchObject({
    role: "user",
    parts: [
      {
        type: "tool_result",
        parts: [{ type: "text", text: "cannot read missing.txt" }],
        is_error: true,
      },
    ],
  });
});

test("a file the tool cannot read comes back as an errored result and the turn still ends", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-script-test-"));

  const { log } = await takeTurn(scratch.path, {}, [
    readFileTurn("missing.txt"),
    textTurn("No file."),
  ]);

  const [, second] = await scriptedRequests(log);
  expect(second?.messages?.at(-1)).toEqual({
    role: "user",
    parts: [
      {
        type: "tool_result",
        call_id: "call_1",
        parts: [{ type: "text", text: "cannot read missing.txt" }],
        is_error: true,
      },
    ],
  });
});

// The send is the one boundary a refusal crosses; a rejection raised before it is no refused post.
test("a refused post rejects with the answer's status and text after the one send, and leaves the session file as it was", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-script-test-"));
  const { workspace, session, before } = await writtenSession(scratch.path);
  const refusing = mock<Send>(async () => ({ status: 429, text: "over the limit" }));

  await expect(runThrough(session, workspace, ASK, refusing)).rejects.toThrow(
    "429 from http://127.0.0.1:1/v1/messages: over the limit",
  );

  expect(refusing).toHaveBeenCalledTimes(1);
  expect(readFileSync(session, "utf8")).toBe(before);
});

// Beyond a block's fields, a reply is held to the turn it answers: a tool_use stop is one or more calls, and a
// compaction's reply is the summary the next turn resumes from, so each of the last three would post the same body
// again or write a session the next turn fails on.
const CALL = { type: "tool_use", id: "call_1", name: "read_file", input: { path: "notes.txt" } };
const COMPACT: ScriptRun["turn"] = { type: "compact" };
// What every post after the first is answered with: a loop that posts the refused shape's request again ends on
// this reply, so the test fails on the missing rejection instead of spinning on an answer that repeats.
const ENDING = { content: [{ type: "text", text: "Milk." }], stop_reason: "end_turn" };
const REFUSED_REPLIES: readonly [
  name: string,
  turn: ScriptRun["turn"],
  reply: JsonObject,
  message: string,
][] = [
  [
    "a tool_use block with no id",
    ASK,
    { content: [{ type: "tool_use", name: "read_file", input: {} }], stop_reason: "end_turn" },
    "reply/content/0 must have required property 'id'",
  ],
  [
    "a tool_use block with an empty id",
    ASK,
    { content: [{ ...CALL, id: "" }], stop_reason: "end_turn" },
    'reply/content/0/id must match pattern "^[a-zA-Z0-9_-]+$"',
  ],
  [
    "a block of a type the script does not record",
    ASK,
    { content: [{ type: "thinking", thinking: "Milk." }], stop_reason: "end_turn" },
    'reply/content/0 value of tag "type" must be in oneOf',
  ],
  [
    "a tool_use stop with no tool_use block",
    ASK,
    { content: [], stop_reason: "tool_use" },
    "reply stops for tool_use with no tool_use block",
  ],
  [
    "no text answering a compaction",
    COMPACT,
    { content: [], stop_reason: "end_turn" },
    "reply holds no text for the compaction summary",
  ],
  [
    "a tool call answering a compaction",
    COMPACT,
    { content: [CALL], stop_reason: "tool_use" },
    "reply calls a tool where the compaction summary is due",
  ],
];

test.each(REFUSED_REPLIES)(
  "%s in a reply is refused by name after the one send, and leaves the session file as it was",
  async (_name, turn, reply, message) => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-script-test-"));
    const { workspace, session, before } = await writtenSession(scratch.path);
    const answering = mock<Send>(async () => ({
      status: 200,
      text: JSON.stringify(ENDING),
    })).mockImplementationOnce(async () => ({ status: 200, text: JSON.stringify(reply) }));

    await expect(runThrough(session, workspace, turn, answering)).rejects.toThrow(message);

    expect(answering).toHaveBeenCalledTimes(1);
    expect(readFileSync(session, "utf8")).toBe(before);
  },
);

const EMPTY_VALUES: readonly [
  name: string,
  argv: readonly string[],
  env: Record<string, string>,
  message: string,
][] = [
  ["an empty --session=", ["--session=", "--text=hi"], ENV, "usage:"],
  ["an empty --text=", ["--session=/none.json", "--text="], ENV, "usage:"],
  ["--version beside a session", ["--version", "--session=/none.json"], ENV, "usage:"],
  [
    "an empty EXAMPLE_ENDPOINT",
    ["--session=/none.json", "--text=hi"],
    { EXAMPLE_ENDPOINT: "" },
    "EXAMPLE_ENDPOINT is unset",
  ],
  [
    "an unset EXAMPLE_KEY",
    ["--session=/none.json", "--text=hi"],
    { EXAMPLE_ENDPOINT: ENV.EXAMPLE_ENDPOINT },
    "EXAMPLE_KEY is unset",
  ],
  [
    "an unset EXAMPLE_KEY_HEADER",
    ["--session=/none.json", "--text=hi"],
    { EXAMPLE_ENDPOINT: ENV.EXAMPLE_ENDPOINT, EXAMPLE_KEY: ENV.EXAMPLE_KEY },
    "EXAMPLE_KEY_HEADER is unset",
  ],
  [
    "an EXAMPLE_KEY_HEADER naming another header",
    ["--session=/none.json", "--text=hi"],
    { ...ENV, EXAMPLE_KEY_HEADER: "x-goog-api-key" },
    "EXAMPLE_KEY_HEADER is x-goog-api-key, neither x-api-key nor authorization",
  ],
  [
    "EXAMPLE_HEADERS that is not an object of lines",
    ["--session=/none.json", "--text=hi"],
    { ...ENV, EXAMPLE_HEADERS: '["x-test", "1"]' },
    "EXAMPLE_HEADERS is not a JSON object of header lines",
  ],
];

test.each(EMPTY_VALUES)(
  "%s is refused at the boundary, before any post",
  async (_name, argv, env, message) => {
    await expect(main(argv, env, "/nonexistent")).rejects.toThrow(message);
  },
);

test("an empty EXAMPLE_MODEL counts as unset, so a session naming no model is refused before any post", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-script-test-"));
  const { home, workspace } = layout(scratch.path, {});
  const written = await write(sessionWith([], null), exampleProfile(), placedAt(home, workspace));

  await expect(
    main([`--session=${written.paths[0]}`, "--text=hi"], { ...ENV, EXAMPLE_MODEL: "" }, workspace),
  ).rejects.toThrow("names no model and EXAMPLE_MODEL is unset");
});

test("a user text opening with a slash is answered by the script itself on stdout: nothing is sent, and the session is left as it was", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-script-test-"));
  const { workspace, session, before } = await writtenSession(scratch.path);
  const posting = mock<Send>(() => Promise.reject(new Error("a call reached the endpoint")));
  using stdout = spyOn(process.stdout, "write").mockReturnValue(true);

  await runThrough(session, workspace, { type: "user", text: "/help" }, posting);

  expect(stdout.mock.calls).toEqual([["/help: answered by the example itself, no model call\n"]]);
  expect(posting).not.toHaveBeenCalled();
  expect(readFileSync(session, "utf8")).toBe(before);
});

// The two forms Anthropic's API takes, each sent as the one credential header the environment names: the recorder
// keeps the header's name, so the wire form is read off the log and never off the script's own environment.
test.each([
  ["x-api-key", ["x-api-key"]],
  ["authorization", ["authorization"]],
] as const)(
  "under EXAMPLE_KEY_HEADER=%s the one request carries that credential header alone",
  async (keyHeader, credentials) => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-script-test-"));
    const { home, workspace, log } = layout(scratch.path, {});
    const written = await write(
      sessionWith([], MODEL),
      exampleProfile(),
      placedAt(home, workspace),
    );
    {
      await using recorder = await startRecorder({
        directory: log,
        harness: { name: EXAMPLE_NAME, version: EXAMPLE_VERSION },
        turns: [textTurn("Hello.")],
        callsBefore: 0,
      });
      await main(
        [`--session=${written.paths[0]}`, "--text=hi"],
        { ...ENV, EXAMPLE_ENDPOINT: recorder.url, EXAMPLE_KEY_HEADER: keyHeader },
        workspace,
      );
    }

    expect((await readLog(join(log, "requests.jsonl"))).map((call) => call.credentials)).toEqual([
      credentials,
    ]);
  },
);
