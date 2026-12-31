// The script is the harness under test everywhere else, so its own turn loop is pinned here against the recorder
// in-process: the workspace's AGENTS.md left out of the prompt, a tool result that did not open the next call, a
// failed read not flagged as an error, a read reaching outside the workspace by path or by link, a path the
// filesystem cannot resolve crashing the script, a session touched after a refused
// post, or an empty or conflicting flag let through to fail at the endpoint would each show up later as a probe that
// disagreed with the derivation for no visible reason.
import { expect, test } from "bun:test";
import {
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
  EXAMPLE_VERSION,
} from "../../../../src/harnesses/example/harness/records.ts";
import { main, runScript } from "../../../../src/harnesses/example/launch/script.ts";
import { read } from "../../../../src/harnesses/example/session/read.ts";
import { write } from "../../../../src/harnesses/example/session/write.ts";
import type { ScriptedTurn } from "../../../../src/recorder/records.ts";
import { startRecorder } from "../../../../src/recorder/server.ts";
import {
  exampleProfile,
  MODEL,
  readFileTurn,
  scriptedRequests,
  sessionWith,
  textTurn,
} from "../harness/fixtures.ts";

const ASK: { readonly type: "user"; readonly text: string } = {
  type: "user",
  text: "What is in notes.txt?",
};
const ENV = { EXAMPLE_ENDPOINT: "http://127.0.0.1:1" };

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

async function takeTurn(
  root: string,
  files: Readonly<Record<string, string>>,
  turns: readonly ScriptedTurn[],
  model: string | null = MODEL,
): Promise<{ readonly session: string; readonly log: string }> {
  const { home, workspace, log } = layout(root, files);
  const written = await write(sessionWith([], model), exampleProfile(), {
    home,
    osHome: home,
    workspace,
    tree: workspace,
  });
  const session = written.paths[0] ?? "";
  {
    await using recorder = await startRecorder({
      directory: log,
      harness: { name: EXAMPLE_NAME, version: EXAMPLE_VERSION },
      turns,
      callsBefore: 0,
    });
    await runScript({
      session,
      turn: ASK,
      endpoint: recorder.url,
      model: "env-model",
      workspace,
      version: EXAMPLE_VERSION,
    });
  }

  return { session, log: join(log, "requests.jsonl") };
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
  ["a name longer than the kernel opens", () => {}, "x".repeat(300)],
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

test("a refused post leaves the session file as it was", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-script-test-"));
  const { home, workspace } = layout(scratch.path, {});
  const written = await write(sessionWith([]), exampleProfile(), {
    home,
    osHome: home,
    workspace,
    tree: workspace,
  });
  const session = written.paths[0] ?? "";
  const before = readFileSync(session, "utf8");

  await expect(
    runScript({
      session,
      turn: ASK,
      endpoint: ENV.EXAMPLE_ENDPOINT,
      model: undefined,
      workspace,
      version: EXAMPLE_VERSION,
    }),
  ).rejects.toThrow();

  expect(readFileSync(session, "utf8")).toBe(before);
});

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
  const written = await write(sessionWith([], null), exampleProfile(), {
    home,
    osHome: home,
    workspace,
    tree: workspace,
  });

  await expect(
    main([`--session=${written.paths[0]}`, "--text=hi"], { ...ENV, EXAMPLE_MODEL: "" }, workspace),
  ).rejects.toThrow("names no model and EXAMPLE_MODEL is unset");
});

test("a user text opening with a slash is answered by the script itself: no call reaches the endpoint, and the session is left as it was", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-script-test-"));
  const { home, workspace } = layout(scratch.path, {});
  const written = await write(sessionWith([]), exampleProfile(), {
    home,
    osHome: home,
    workspace,
    tree: workspace,
  });
  const session = written.paths[0] ?? "";
  const before = readFileSync(session, "utf8");

  await runScript({
    session,
    turn: { type: "user", text: "/help" },
    endpoint: "http://127.0.0.1:1",
    model: "env-model",
    workspace,
    version: EXAMPLE_VERSION,
  });

  expect(readFileSync(session, "utf8")).toBe(before);
});
