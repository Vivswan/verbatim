// Claude Code 2.1.358's own cut of a Bash result past its limits, as the fence measured it (GAPS `persisted-output`):
// the 30,000-byte limit, the size note, the preview, the persisted form and its file, the errored form, and the
// round trips through the store. A writer that sent a long result whole, named the file otherwise, or a reader
// that kept the cut text while the file stood, would pass every other test.
import { expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import { setInUnsafe } from "@thi.ng/paths";
import { outputFileSync } from "fs-extra/esm";
import {
  type AtifTrajectory,
  type OutputContentPart,
  VERBATIM_EXTENSION_NAMESPACE,
} from "../../../../src/atif/document/records.ts";
import { harness } from "../../../../src/harnesses/claude-code/harness/harness.ts";
import type {
  Block,
  StoreRow,
  UserRow,
} from "../../../../src/harnesses/claude-code/harness/records.ts";
import { LONG_OUTPUT, rowTimed } from "../../../../src/harnesses/claude-code/launch/suite.ts";
import { reminder } from "../../../../src/harnesses/claude-code/request/blocks.ts";
import {
  bodyMessages,
  composeMessages,
  layoutOf,
  sentForms,
} from "../../../../src/harnesses/claude-code/request/wire.ts";
import {
  files,
  PERSISTED_SUFFIX,
  sessionPath,
  toolResultsDir,
} from "../../../../src/harnesses/claude-code/session/locate.ts";
import {
  erroredText,
  outputCutOf,
  persistedName,
  persistedPathOf,
  persistedText,
  previewOf,
  sizeNote,
} from "../../../../src/harnesses/claude-code/session/output-cut.ts";
import { readSession } from "../../../../src/harnesses/claude-code/session/read.ts";
import { admitted, writeRows } from "../../../../src/harnesses/claude-code/session/write.ts";
import { messageHash } from "../../../../src/harnesses/claude-code/store/hash.ts";
import { PARTS_PAST_LIMIT } from "../../../../src/harnesses/claude-code/walk/reasons.ts";
import type { SessionDocument } from "../../../../src/harnesses/contract/records/records.ts";
import {
  agentStep,
  at,
  childTrajectory,
  document,
  toolAction,
  userStep,
} from "../../../../src/profile/probe/suite/util.ts";
import type { Request } from "../../../../src/request/records.ts";
import { expectOnePass } from "../../../helpers/contract/one-pass.ts";
import { placedAt } from "../../../helpers/contract/placement.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import {
  chained,
  deriveUnder,
  profile,
  rowsOf,
  SEVERAL_BLOCK_SESSION,
  WORKSPACE,
  withScratch,
  writeChecked,
} from "../harness/fixtures.ts";

setDefaultTimeout(STORE_CAP);

// The measured lines: eleven bytes each in ASCII, twenty-one in the two-byte text, which is eleven characters.
const ASCII_LINE = "abcdefghij\n";
const WIDE_LINE = "\u00e4\u00f6\u00fc\u00e4\u00f6\u00fc\u00e4\u00f6\u00fc\u00e4\n";

const MEMBER_OUTPUT = (LONG_OUTPUT.trajectory.trajectories[0]?.steps[1]?.actions?.[0]?.output ??
  []) as readonly OutputContentPart[];
const MEMBER_TEXT = MEMBER_OUTPUT[0]?.type === "text" ? MEMBER_OUTPUT[0].text : "";
const MEMBER_DOCUMENT: SessionDocument = { trajectory: LONG_OUTPUT.trajectory, blobs: new Map() };

function bashDocument(id: string, output: string | readonly OutputContentPart[]): SessionDocument {
  const action = toolAction("call-1", "Bash", { command: "seq 1 3100" }, output);

  return {
    trajectory: rowTimed(
      document(id, [
        userStep("Number the notes."),
        agentStep("Numbering them.", [action]),
        agentStep("Numbered."),
      ]),
    ),
    blobs: new Map(),
  };
}

function resultRowOf(rows: readonly UserRow[]): UserRow {
  const row = rows.find(
    (candidate) =>
      candidate.type === "user" &&
      Array.isArray(candidate.message?.content) &&
      candidate.message.content[0]?.type === "tool_result",
  );
  if (row === undefined) throw new Error("no result row written");

  return row;
}

function resultTextOf(row: UserRow): string {
  const content = Array.isArray(row.message.content) ? row.message.content : [];

  return String(content[0]?.content);
}

function outputTextOf(read: SessionDocument): string {
  const output = read.trajectory.trajectories[0]?.steps[1]?.actions?.[0]?.output ?? [];

  return output.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("");
}

function resultPartOf(request: Request, callId: string): string {
  for (const message of request.messages ?? []) {
    for (const part of message.parts) {
      if (part.type !== "tool_result" || part.call_id !== callId) continue;

      return (part.parts ?? [])
        .flatMap((inner) => (inner.type === "text" ? [inner.text] : []))
        .join("");
    }
  }

  throw new Error(`no result for ${callId} in the request`);
}

test("the limit is 30,000 bytes of the raw output, measured in UTF-8 bytes and not characters: one byte over persists, a two-byte text under it in characters but over it in bytes persists too", () => {
  expect(outputCutOf("Bash", false, "x".repeat(30_000))).toEqual({ kind: "whole" });
  expect(outputCutOf("Bash", false, "x".repeat(30_001))).toMatchObject({
    kind: "persisted",
    note: "29.3KB",
  });
  // 1,428 lines are 29,988 bytes; one more line passes the limit at 15,719 characters.
  expect(outputCutOf("Bash", false, WIDE_LINE.repeat(1428))).toEqual({ kind: "whole" });
  expect(outputCutOf("Bash", false, WIDE_LINE.repeat(1429))).toMatchObject({
    kind: "persisted",
    note: "29.3KB",
  });
  // A Read far past the limit rode whole.
  expect(outputCutOf("Read", false, "x".repeat(160_000))).toEqual({ kind: "whole" });
});

test.each([
  [30_001, "29.3KB"],
  [30_720, "30KB"],
  [100_000, "97.7KB"],
  [999_999, "976.6KB"],
  [1_023_999, "1000KB"],
  [1_048_524, "1023.9KB"],
  [1_048_525, "1MB"],
  [1_048_576, "1MB"],
  [2_000_000, "1.9MB"],
])(
  "the size note for %d bytes is %s: KB to one decimal with a trailing zero dropped, MB once the KB figure rounds to 1024",
  (bytes, note) => {
    expect(sizeNote(bytes)).toBe(note);
  },
);

test("the preview is the trimmed output's first 2,000 characters, ended before the last line end among them only where that line end sits past character 1,000", () => {
  const tail = "x".repeat(35_000);
  expect(previewOf(`${"h".repeat(1000)}\n${tail}`)).toHaveLength(2000);
  expect(previewOf(`${"h".repeat(1001)}\n${tail}`)).toHaveLength(1001);
  expect(previewOf(tail)).toHaveLength(2000);
  expect(previewOf(ASCII_LINE.repeat(3000))).toBe(`${ASCII_LINE.repeat(180)}abcdefghij`);
  expect(previewOf(`${"y".repeat(99)}\n`.repeat(350))).toHaveLength(1999);
  expect(previewOf(`\n${tail}`)).toBe("x".repeat(2000));
  expect(previewOf(WIDE_LINE.repeat(1500))).toHaveLength(1990);
});

test("the persisted block spells the note, the path and the preview in the harness's form, which persistedPathOf reads the path back out of; any other text names none", () => {
  const path = "/home/example/.claude/projects/-home-example-project/s/tool-results/b0example.txt";
  const text = persistedText("29.3KB", path, "abc\nabc");
  expect(text).toBe(
    `<persisted-output>\nOutput too large (29.3KB). Full output saved to: ${path}\n\nPreview (first 2KB):\nabc\nabc\n...\n</persisted-output>`,
  );
  expect(persistedPathOf(text)).toBe(path);
  expect(persistedPathOf("abc\nabc")).toBeUndefined();
  expect(persistedPathOf(erroredText("x".repeat(20_000)))).toBeUndefined();
});

test("a fresh file's name has the harness's shape, nine base-36 characters opening with b, and follows the call id, a subagent's with its trajectory id, since one folder holds every file", () => {
  expect(persistedName("call-1")).toMatch(/^b[0-9a-z]{8}$/);
  expect(persistedName("call-1")).toBe(persistedName("call-1"));
  expect(persistedName("call-2")).not.toBe(persistedName("call-1"));
  expect(persistedName("call-1", "probe-child")).toMatch(/^b[0-9a-z]{8}$/);
  expect(persistedName("call-1", "probe-child")).not.toBe(persistedName("call-1"));
});

test("an errored result's output after the exit line is held to its first 30,000 bytes, a split character read as U+FFFD, and trimmed; over 11,024 characters the whole keeps its first and last 5,000 around the note counting the rest", () => {
  const prefix = "Exit code 3\n";
  const at = (total: number): string => `${prefix}${ASCII_LINE.repeat(3000)}`.slice(0, total);
  expect(erroredText(at(11_024))).toBe(at(11_024));
  // Within both limits the text is as given, whitespace and all; past the threshold the output is trimmed first.
  expect(erroredText("Exit code 1\n  bad  \n")).toBe("Exit code 1\n  bad  \n");
  expect(erroredText(`${at(11_022)}\n\n\n`)).toBe(at(11_022));
  const cut = erroredText(at(11_025));
  expect(cut).toBe(
    `${at(5000)}\n\n... [1025 characters truncated] ...\n\n${at(11_025).slice(-5000)}`,
  );
  // 35,000 bytes of output are capped at 30,000 before the exit line counts, so the note says 20,012.
  expect(erroredText(`${prefix}${ASCII_LINE.repeat(3181)}abcdefghi`)).toContain(
    "... [20012 characters truncated] ...",
  );
  // Without an exit line the whole text is the output.
  expect(erroredText(ASCII_LINE.repeat(3181))).toContain("... [20000 characters truncated] ...");
  // Characters, not bytes: 15,719 characters at 29,987 bytes are cut by 5,719.
  expect(erroredText(`${prefix}${WIDE_LINE.repeat(1428).trimEnd()}`)).toContain(
    "... [5719 characters truncated] ...",
  );
  // The cap lands inside the 14,999th two-byte character after `ab\n`.
  const split = erroredText(`${prefix}ab\n${WIDE_LINE.repeat(3000)}`);
  expect(split.endsWith("\u00e4\u00f6\u00fc\u00e4\ufffd")).toBe(true);
  expect(split).toContain("... [5728 characters truncated] ...");
});

test("the walk refuses by path what the harness's form is unmeasured for, an output of several parts past the limit, reading the result alone; the session's and a subagent's one-text output pass", () => {
  const placement = placedAt("/tmp/example-home", WORKSPACE);
  const paths = (given: SessionDocument): Map<string, string> =>
    new Map(harness.session.walk(given, placement).map((field) => [field.path, field.why]));
  expect(paths(MEMBER_DOCUMENT).size).toBe(0);

  const parent = bashDocument("probe-parent", "short");
  const child = childTrajectory(
    "probe-child",
    { id: "probe-parent", stepId: 1, actionId: "call-1", at: 3 },
    "worker",
    [
      userStep("Number them."),
      agentStep("Numbering.", [
        toolAction("call-2", "Bash", { command: "seq 1 3100" }, MEMBER_TEXT),
      ]),
      agentStep("Numbered."),
    ],
  );
  const withChild: SessionDocument = {
    ...parent,
    trajectory: { ...parent.trajectory, trajectories: [...parent.trajectory.trajectories, child] },
  };
  expect([...paths(withChild).keys()].filter((path) => path.includes("actions[0].output"))).toEqual(
    [],
  );

  const half = MEMBER_TEXT.slice(0, 16_000);
  const parts = (text: string): OutputContentPart[] => [
    { type: "text", text: half },
    { type: "text", text },
  ];
  expect(paths(bashDocument("probe-parts", parts(half))).get("steps[1].actions[0].output[1]")).toBe(
    PARTS_PAST_LIMIT,
  );
  expect(paths(bashDocument("probe-parts", parts("x"))).has("steps[1].actions[0].output[1]")).toBe(
    false,
  );
  // One pass: the refused parts fold to the output whole, the call's end goes with them, and the second pass names
  // nothing more.
  const walk = (trajectory: AtifTrajectory) =>
    harness.session.walk({ trajectory, blobs: new Map() }, placement);
  const ended = (given: SessionDocument): AtifTrajectory =>
    setInUnsafe(given.trajectory, ["trajectories", 0, "steps", 1, "actions", 0, "end_time"], at(2));
  expect(
    expectOnePass(walk, ended(bashDocument("probe-parts", parts(half))), "parts").paths,
  ).toEqual(["steps[1].actions[0].output", "steps[1].actions[0].end_time"]);
  expect(expectOnePass(walk, withChild.trajectory, "sidechain").paths).not.toContain(
    "trajectories[1].steps[1].actions[0].output",
  );
  // An errored output of several parts is held to the byte cap too, over the output after the exit line as a bare
  // text is: 10,001 CJK characters at 30,003 bytes refuse, 10,000 at the cap pass.
  const wide = (count: number) =>
    [
      { type: "text", text: "Exit code 3\n" },
      { type: "text", text: "\u754c".repeat(count) },
    ] as const;
  expect(outputCutOf("Bash", true, wide(10_001))).toEqual({
    kind: "unmeasured",
    why: PARTS_PAST_LIMIT,
  });
  expect(outputCutOf("Bash", true, wide(10_000))).toEqual({ kind: "whole" });
  expect(
    outputCutOf("Bash", true, [wide(0)[0], { type: "text", text: "x".repeat(11_012) }]),
  ).toEqual({
    kind: "whole",
  });
  // A part with a key of its own the store has no field for: the refusal of the whole output takes it along.
  const keyed = bashDocument(
    "probe-keyed",
    parts(half).map((part, index) =>
      index === 0 ? ({ ...part, stray: 1 } as unknown as OutputContentPart) : part,
    ),
  );
  expect(expectOnePass(walk, ended(keyed), "keyed").paths).toEqual([
    "steps[1].actions[0].output",
    "steps[1].actions[0].end_time",
  ]);
  // One text part past the limit whose extras are empty: the emptied extension goes by its path, the text stands
  // bare and persists, so the output is not refused with it.
  const extras: OutputContentPart = {
    type: "text",
    text: MEMBER_TEXT,
    extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { extras: {} } },
  };
  expect(
    expectOnePass(walk, bashDocument("probe-extras", [extras]).trajectory, "extras").paths,
  ).toEqual(["steps[1].actions[0].output[0].extensions"]);
});

test("a subagent's Bash output past the limit is persisted under the session's own folder, as the session's is, under a name of its own where its call id repeats the session's, and both read back whole", async () => {
  const placement = placedAt("/tmp/example-home", WORKSPACE);
  // ATIF keeps a call id unique within its trajectory alone, so the subagent's call-1 is a second call-1.
  const parentText = "a".repeat(30_001);
  const parent = bashDocument("probe-parent", parentText);
  const child = childTrajectory(
    "probe-child",
    { id: "probe-parent", stepId: 1, actionId: "call-1", at: 3 },
    "worker",
    [
      userStep("Number them."),
      agentStep("Numbering.", [
        toolAction("call-1", "Bash", { command: "seq 1 3100" }, MEMBER_TEXT),
      ]),
      agentStep("Numbered."),
    ],
  );
  const { reduced } = expectOnePass(
    (trajectory) => harness.session.walk({ trajectory, blobs: new Map() }, placement),
    { ...parent.trajectory, trajectories: [...parent.trajectory.trajectories, child] },
    "subagent",
  );
  await withScratch(async (home) => {
    const written = await writeChecked(
      { trajectory: reduced, blobs: new Map() },
      profile(),
      placedAt(home, WORKSPACE),
    );
    const [main = ""] = written.paths;
    const dir = toolResultsDir(main, written.sessionId);
    const own = join(dir, `${persistedName("call-1")}${PERSISTED_SUFFIX}`);
    const file = join(dir, `${persistedName("call-1", "probe-child")}${PERSISTED_SUFFIX}`);
    expect(written.paths).toContain(own);
    expect(written.paths).toContain(file);
    expect(readFileSync(own, "utf8")).toBe(parentText);
    expect(readFileSync(file, "utf8")).toBe(MEMBER_TEXT);
    const back = await readSession(main);
    const textOf = (trajectory: number): string =>
      (back.trajectory.trajectories[trajectory]?.steps[1]?.actions?.[0]?.output ?? [])
        .flatMap((part) => (part.type === "text" ? [part.text] : []))
        .join("");
    expect(textOf(0)).toBe(parentText);
    expect(textOf(1)).toBe(MEMBER_TEXT);
  });
});

test("from(to(x)): a Bash output past the limit writes the persisted block and its file, listed among the files written; the reader gives the output back whole, and the read session writes the same rows and file again", async () => {
  await withScratch(async (first) => {
    const written = await writeChecked(MEMBER_DOCUMENT, profile(), placedAt(first, WORKSPACE));
    const [main = ""] = written.paths;
    const file = join(
      toolResultsDir(main, written.sessionId),
      `${persistedName("call-1")}${PERSISTED_SUFFIX}`,
    );
    expect(written.paths).toEqual([main, file]);
    expect(files(first, written.sessionId)).toEqual([main, file]);
    expect(readFileSync(file, "utf8")).toBe(MEMBER_TEXT);

    const row = resultRowOf(await rowsOf<UserRow>(main));
    const block = persistedText("30.3KB", file, previewOf(MEMBER_TEXT));
    expect(resultTextOf(row)).toBe(block);
    expect(row.toolUseResult).toBe(block);

    const read = await readSession(main);
    expect(outputTextOf(read)).toBe(MEMBER_TEXT);

    await withScratch(async (second) => {
      const again = await writeChecked(read, profile(), placedAt(second, WORKSPACE));
      const [other = ""] = again.paths;
      expect(readFileSync(other, "utf8")).toBe(readFileSync(main, "utf8"));
      expect(again.paths[1]).toBe(join(toolResultsDir(other, again.sessionId), basename(file)));
      expect(readFileSync(again.paths[1] ?? "", "utf8")).toBe(MEMBER_TEXT);
    });

    // The file gone, the block's own text is the output, under the limit, and writes back whole with no file.
    rmSync(file);
    const bare = await readSession(main);
    expect(outputTextOf(bare)).toBe(block);
    await withScratch(async (third) => {
      const once = await writeChecked(bare, profile(), placedAt(third, WORKSPACE));
      expect(once.paths).toHaveLength(1);
      expect(readFileSync(once.paths[0] ?? "", "utf8")).toBe(readFileSync(main, "utf8"));
    });
  });
});

test("the derive sends the persisted block as the writer spells it under the placement, the file's path under the claimed home", async () => {
  await withScratch(async (home) => {
    const placement = placedAt(home, WORKSPACE);
    const request = deriveUnder(MEMBER_DOCUMENT, profile(), LONG_OUTPUT.turn, placement);
    const written = await writeChecked(MEMBER_DOCUMENT, profile(), placement);
    expect(resultPartOf(request, "call-1")).toBe(
      resultTextOf(resultRowOf(await rowsOf<UserRow>(written.paths[0] ?? ""))),
    );
    expect(resultPartOf(request, "call-1")).toContain(written.paths[1] ?? "none");
  });
});

test("an errored Bash output past the cap is written in the middle-cut form with no file, its copy `Error: ` first, and reads back as that text", async () => {
  const output = `Exit code 3\n${ASCII_LINE.repeat(3181)}abcdefghi`;
  const errored: SessionDocument = {
    trajectory: rowTimed(
      document("probe-errored", [
        userStep("Number the notes."),
        // The flag alone: the store has no field for ATIF's error object (GAPS `atif-fields`).
        agentStep("Numbering them.", [
          {
            ...toolAction("call-1", "Bash", { command: "seq 1 3181; exit 3" }, output),
            errored: true,
          },
        ]),
        agentStep("Numbered."),
      ]),
    ),
    blobs: new Map(),
  };
  await withScratch(async (home) => {
    const written = await writeChecked(errored, profile(), placedAt(home, WORKSPACE));
    expect(written.paths).toHaveLength(1);
    const row = resultRowOf(await rowsOf<UserRow>(written.paths[0] ?? ""));
    const text = erroredText(output);
    expect(resultTextOf(row)).toBe(text);
    expect(text).toHaveLength(10_000 + "\n\n... [20012 characters truncated] ...\n\n".length);
    expect(row.toolUseResult).toBe(`Error: ${text}`);

    const read = await readSession(written.paths[0] ?? "");
    expect(outputTextOf(read)).toBe(text);
    expect(read.trajectory.trajectories[0]?.steps[1]?.actions?.[0]?.errored).toBe(true);
  });
});

// A session the harness itself wrote, in the shapes the fence showed at 2.1.358, hand-authored here: the persisted
// row's copy carries the path and the raw size, the file sits under the session's folder.
const OWN_SESSION_ID = "12121212-1212-4121-8121-121212121212";
const OWN_OUTPUT = "probe notes\n".repeat(3000);
const OWN_FILE_NAME = "b0example";
const OWN_NOTED_PATH = `/home/example/.claude/projects/-home-example-project/${OWN_SESSION_ID}/tool-results/${OWN_FILE_NAME}${PERSISTED_SUFFIX}`;
const OWN_IDENTITY = {
  isSidechain: false,
  userType: "external",
  entrypoint: "cli",
  cwd: WORKSPACE,
  sessionId: OWN_SESSION_ID,
  version: "2.1.358",
  gitBranch: "main",
};
const OWN_USAGE = {
  input_tokens: 30,
  cache_creation_input_tokens: 0,
  cache_read_input_tokens: 0,
  output_tokens: 3,
  output_tokens_details: { thinking_tokens: 0 },
  service_tier: "standard",
};

function ownBlock(): string {
  return persistedText(
    sizeNote(Buffer.byteLength(OWN_OUTPUT)),
    OWN_NOTED_PATH,
    previewOf(OWN_OUTPUT),
  );
}

function ownRows(tool = "Bash"): UserRow[] {
  const block = ownBlock();
  const rows = [
    {
      parentUuid: null,
      ...OWN_IDENTITY,
      promptId: "pppppppp-0000-4000-8000-000000001201",
      type: "user",
      message: { role: "user", content: "Print the notes." },
      uuid: "00000000-0000-4000-8000-000000001201",
      timestamp: "2026-03-07T09:00:00.000Z",
      permissionMode: "bypassPermissions",
      promptSource: "cli",
    },
    {
      parentUuid: null,
      ...OWN_IDENTITY,
      message: {
        id: "msg_1201",
        type: "message",
        role: "assistant",
        model: "example-model",
        content: [
          {
            type: "tool_use",
            id: "toolu_1201",
            name: tool,
            input: { command: "yes 'probe notes' | head -n 3000", description: "Print the notes" },
          },
        ],
        stop_reason: "tool_use",
        stop_sequence: null,
        usage: OWN_USAGE,
      },
      apiBlockIndex: 0,
      requestedModel: "example-model",
      type: "assistant",
      uuid: "00000000-0000-4000-8000-000000001202",
      timestamp: "2026-03-07T09:00:01.000Z",
      effort: "high",
      madeBy: "model",
    },
    {
      parentUuid: null,
      ...OWN_IDENTITY,
      promptId: "pppppppp-0000-4000-8000-000000001201",
      type: "user",
      message: {
        role: "user",
        content: [
          { tool_use_id: "toolu_1201", type: "tool_result", content: block, is_error: false },
        ],
      },
      uuid: "00000000-0000-4000-8000-000000001203",
      timestamp: "2026-03-07T09:00:02.000Z",
      toolUseResult: {
        stdout: OWN_OUTPUT.slice(0, 30_000).trim(),
        stderr: "",
        interrupted: false,
        isImage: false,
        noOutputExpected: false,
        persistedOutputPath: OWN_NOTED_PATH,
        persistedOutputSize: Buffer.byteLength(OWN_OUTPUT),
      },
      toolResultScreened: false,
      permissionDecision: { decision: "accept", source: "config", reasonType: "mode" },
    },
    {
      parentUuid: null,
      ...OWN_IDENTITY,
      message: {
        id: "msg_1202",
        type: "message",
        role: "assistant",
        model: "example-model",
        content: [{ type: "text", text: "Printed." }],
        stop_reason: "end_turn",
        stop_sequence: null,
        usage: OWN_USAGE,
      },
      apiBlockIndex: 0,
      requestedModel: "example-model",
      type: "assistant",
      uuid: "00000000-0000-4000-8000-000000001204",
      timestamp: "2026-03-07T09:00:03.000Z",
      effort: "high",
      madeBy: "model",
    },
  ];

  return chained(rows) as unknown as UserRow[];
}

test("to(from(s)) on the harness's own persisted row: the reader gives the file's raw text, the writer keeps the note's path as recorded and lays the file under the target, and the rows come back byte for byte", async () => {
  await withScratch(async (home) => {
    const main = sessionPath(home, WORKSPACE, OWN_SESSION_ID);
    const file = join(toolResultsDir(main, OWN_SESSION_ID), basename(OWN_NOTED_PATH));
    await writeRows(main, ownRows());
    outputFileSync(file, OWN_OUTPUT);

    const read = await readSession(main);
    expect(outputTextOf(read)).toBe(OWN_OUTPUT);

    await withScratch(async (target) => {
      const written = await writeChecked(read, profile(), placedAt(target, WORKSPACE));
      const [other = "", laid = ""] = written.paths;
      expect(readFileSync(other, "utf8")).toBe(readFileSync(main, "utf8"));
      expect(laid).toBe(join(toolResultsDir(other, OWN_SESSION_ID), basename(OWN_NOTED_PATH)));
      expect(readFileSync(laid, "utf8")).toBe(OWN_OUTPUT);
    });
  });
});

test("a persisted output edited past its preview, which leaves the block as it was, still writes the edited file and replaces the harness's structured copy with the block's text", async () => {
  await withScratch(async (home) => {
    const main = sessionPath(home, WORKSPACE, OWN_SESSION_ID);
    await writeRows(main, ownRows());
    outputFileSync(
      join(toolResultsDir(main, OWN_SESSION_ID), basename(OWN_NOTED_PATH)),
      OWN_OUTPUT,
    );
    const read = await readSession(main);
    const edited = `${OWN_OUTPUT.slice(0, 2500)}Q${OWN_OUTPUT.slice(2501)}`;
    const changed: SessionDocument = setInUnsafe(
      read,
      ["trajectory", "trajectories", 0, "steps", 1, "actions", 0, "output", 0, "text"],
      edited,
    );

    await withScratch(async (target) => {
      const written = await writeChecked(changed, profile(), placedAt(target, WORKSPACE));
      const row = resultRowOf(await rowsOf<UserRow>(written.paths[0] ?? ""));
      const block = persistedText(
        sizeNote(Buffer.byteLength(edited)),
        OWN_NOTED_PATH,
        previewOf(edited),
      );
      expect(resultTextOf(row)).toBe(block);
      expect(row.toolUseResult).toBe(block);
      expect(readFileSync(written.paths[1] ?? "", "utf8")).toBe(edited);
    });
  });
});

test("two persisted results in one recorded row keep distinct files through a second write: the row's copy names the first call's file, the other call keeps the writer's own name", async () => {
  const read = await readSession(SEVERAL_BLOCK_SESSION);
  const at =
    read.trajectory.trajectories[0]?.steps.findIndex((step) =>
      (step.actions ?? []).some((action) => action.action_id === "toolu_401"),
    ) ?? -1;
  const outputs = { toolu_401: "a".repeat(31_000), toolu_402: "b".repeat(31_000) };
  const long: SessionDocument = setInUnsafe(
    read,
    ["trajectory", "trajectories", 0, "steps", at, "actions"],
    (read.trajectory.trajectories[0]?.steps[at]?.actions ?? []).map((action) => ({
      ...action,
      output: [{ type: "text", text: outputs[action.action_id as keyof typeof outputs] }],
    })),
  );
  const outputsOf = (document: SessionDocument): string[] =>
    (document.trajectory.trajectories[0]?.steps[at]?.actions ?? []).map((action) =>
      (action.output ?? []).flatMap((part) => (part.type === "text" ? [part.text] : [])).join(""),
    );

  await withScratch(async (first) => {
    const once = await writeChecked(long, profile(), placedAt(first, WORKSPACE));
    const back = await readSession(once.paths[0] ?? "");
    expect(outputsOf(back)).toEqual([outputs.toolu_401, outputs.toolu_402]);

    await withScratch(async (second) => {
      const twice = await writeChecked(back, profile(), placedAt(second, WORKSPACE));
      const files = twice.paths.filter((path) => path.endsWith(PERSISTED_SUFFIX));
      expect(new Set(files.map((path) => basename(path))).size).toBe(2);
      expect(files.map((path) => readFileSync(path, "utf8"))).toEqual([
        outputs.toolu_401,
        outputs.toolu_402,
      ]);
      expect(outputsOf(await readSession(twice.paths[0] ?? ""))).toEqual([
        outputs.toolu_401,
        outputs.toolu_402,
      ]);
    });
  });
});

test("an errored Bash result within both limits is written as given, whitespace included, and reads back the same", async () => {
  const text = "Exit code 1\n  bad  \n";
  const errored = bashDocument("probe-small-error", text);
  const step = errored.trajectory.trajectories[0]?.steps[1];
  const marked: SessionDocument = setInUnsafe(
    errored,
    ["trajectory", "trajectories", 0, "steps", 1],
    {
      ...step,
      actions: (step?.actions ?? []).map((action) => ({ ...action, errored: true })),
    },
  );
  await withScratch(async (home) => {
    const written = await writeChecked(marked, profile(), placedAt(home, WORKSPACE));
    expect(resultTextOf(resultRowOf(await rowsOf<UserRow>(written.paths[0] ?? "")))).toBe(text);
    expect(outputTextOf(await readSession(written.paths[0] ?? ""))).toBe(text);
  });
});

test("a Read result whose text has the persisted block's shape stays as stored, the file beside it unread, since the harness persists a Bash result alone", async () => {
  await withScratch(async (home) => {
    const main = sessionPath(home, WORKSPACE, OWN_SESSION_ID);
    await writeRows(main, ownRows("Read"));
    outputFileSync(
      join(toolResultsDir(main, OWN_SESSION_ID), basename(OWN_NOTED_PATH)),
      OWN_OUTPUT,
    );
    const read = await readSession(main);
    expect(outputTextOf(read)).toBe(ownBlock());
    await withScratch(async (target) => {
      const written = await writeChecked(read, profile(), placedAt(target, WORKSPACE));
      expect(written.paths).toHaveLength(1);
      expect(readFileSync(written.paths[0] ?? "", "utf8")).toBe(readFileSync(main, "utf8"));
    });
  });
});

test("a rewrite of the session under the same home lays the tool-results folder afresh: a file an earlier write left for an output since shortened is gone", async () => {
  await withScratch(async (home) => {
    const placement = placedAt(home, WORKSPACE);
    const long = await writeChecked(MEMBER_DOCUMENT, profile(), placement);
    const [main = ""] = long.paths;
    expect(files(home, long.sessionId)).toHaveLength(2);
    const short = await writeChecked(
      setInUnsafe(
        MEMBER_DOCUMENT,
        ["trajectory", "trajectories", 0, "steps", 1, "actions", 0, "output"],
        [{ type: "text", text: "note 0001" }],
      ),
      profile(),
      placement,
    );
    expect(short.paths).toEqual([main]);
    expect(files(home, long.sessionId)).toEqual([main]);
  });
});

// The notice the harness renders after a result, which the resume folds into that result's block, so the message
// the request index hashes is the composed one and not the row's own.
const OWN_NOTICE = reminder(
  [
    `Note: ${WORKSPACE}/notes.txt was modified, either by the user or by a linter. Don't tell the user this, since they are already aware.`,
    " This change was intentional, so make sure to take it into account as you proceed (ie. don't revert it unless the user asks you to).",
    " So that you don't need to re-read the file, here's the result of running `cat -n` on a snippet of the edited file:",
    "\n     1\tprobe notes",
  ].join(""),
);

function indexRow(tail: readonly string[]): StoreRow {
  return {
    type: "api-request",
    sessionId: OWN_SESSION_ID,
    id: "rrrrrrrr-0000-4000-8000-000000001201",
    timestamp: "2026-03-07T09:00:02.500Z",
    version: "2.1.358",
    querySource: "cli",
    shapeHash: "04cc61ef6f8ccce75ed81e829d1d37f1c130e6e4496ac256a8c48b6eb3a79694",
    params: { model: "example-model", betas: ["claude-code-20250219"], max_tokens: 32000 },
    thread: { type: "none" },
    echoWireToolInputs: false,
    keep: 1,
    cacheControl: [],
    requestDigest: "d4735e3a265e16eee03f59718b9b5d03019c07d8b6c51f90da3a666eec13ab35",
    tail,
  };
}

test("the request index answers for a persisted result as the harness sent it: an index row hashing the cut block with the notice folded in survives to(from(s)), one hashing the raw output does not", async () => {
  const notice = {
    parentUuid: null,
    ...OWN_IDENTITY,
    attachment: {
      type: "edited_text_file",
      filename: `${WORKSPACE}/notes.txt`,
      snippet: "     1\tprobe notes",
    },
    type: "attachment",
    uuid: "00000000-0000-4000-8000-000000001205",
    timestamp: "2026-03-07T09:00:02.000Z",
    rendered: [{ content: OWN_NOTICE }],
    renderedRole: "user",
  };
  const rows = ownRows();
  const [prompt, call, result, reply] = rows;
  const withNotice = chained([prompt, call, result, notice, reply] as unknown as UserRow[]);
  await withScratch(async (home) => {
    const main = sessionPath(home, WORKSPACE, OWN_SESSION_ID);
    await writeRows(main, withNotice);
    outputFileSync(
      join(toolResultsDir(main, OWN_SESSION_ID), basename(OWN_NOTED_PATH)),
      OWN_OUTPUT,
    );
    const read = await readSession(main);
    const forms = (answers: ReadonlyMap<string, Block>): string[] =>
      composeMessages(
        admitted(read, WORKSPACE).main,
        layoutOf(bodyMessages(profile().request.turn.body)),
        "all",
        { answers },
      )
        .seen.flatMap(sentForms)
        .map(messageHash);
    const cut = new Map([
      ["toolu_1201", (result as unknown as UserRow).message.content[0] as Block],
    ]);
    const sent = forms(cut).filter((hash) => !forms(new Map()).includes(hash));
    expect(sent).not.toHaveLength(0);
    const raw = forms(new Map()).filter((hash) => !forms(cut).includes(hash));

    const indexed = async (tail: readonly string[]): Promise<number> => {
      await writeRows(main, [...withNotice.slice(0, 4), indexRow(tail), ...withNotice.slice(4)]);
      const again = await readSession(main);
      return await withScratch(async (target) => {
        const written = await writeChecked(again, profile(), placedAt(target, WORKSPACE));
        return (await rowsOf<{ type: string }>(written.paths[0] ?? "")).filter(
          (row) => row.type === "api-request",
        ).length;
      });
    };
    expect(await indexed(sent)).toBe(1);
    expect(await indexed(raw)).toBe(0);
  });
});
