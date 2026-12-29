// The checker and the differential test seen failing on each class the writer once got wrong, so a green run means
// the guards would have caught it: each relationship the checker owns is broken once in a written file and the
// checker names it; each writer bug is re-introduced on a written file and the read-back comparison fails.
import { expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import type { Step } from "../../../../src/atif/document/records.ts";
import { readSession } from "../../../../src/harnesses/claude-code/session/read.ts";
import { writeRows } from "../../../../src/harnesses/claude-code/session/write.ts";
import {
  FULL_SESSION,
  profile,
  rowsOf,
  SESSION_ID,
  WORKSPACE,
  withScratch,
  writeChecked,
} from "../harness/fixtures.ts";
import { contentViolationsOf, violationsOf } from "./invariants.ts";

type Row = Record<string, unknown> & {
  type: string;
  uuid?: string;
  message?: Record<string, unknown>;
};

/** One relationship broken on purpose, and the violation the checker must name for it. */
interface Control {
  readonly name: string;
  readonly corrupt: (rows: Row[]) => Row[];
  readonly names: RegExp;
}

function isResult(row: Row): boolean {
  const content = row.message?.content;

  return Array.isArray(content) && (content as Row[])[0]?.type === "tool_result";
}

function isCall(row: Row, id: string): boolean {
  const content = row.message?.content;

  return (
    Array.isArray(content) &&
    (content as Row[]).some((block) => block.type === "tool_use" && block.id === id)
  );
}

function at(rows: Row[], predicate: (row: Row) => boolean, skip = 0): number {
  let seen = 0;
  for (const [index, row] of rows.entries()) {
    if (!predicate(row)) continue;
    if (seen === skip) return index;

    seen += 1;
  }

  throw new Error("no such row");
}

function replace(rows: Row[], index: number, patch: Partial<Row>): Row[] {
  return rows.map((row, position) => (position === index ? { ...row, ...patch } : row));
}

const CONTROLS: Control[] = [
  {
    name: "a user row whose parent is not the row before it",
    corrupt: (rows) =>
      replace(
        rows,
        at(rows, (row) => row.type === "user", 1),
        { parentUuid: rows[0]?.uuid },
      ),
    names: /parentUuid is not the row before it/,
  },
  {
    name: "a boundary whose logical parent is not the row before it",
    corrupt: (rows) =>
      replace(
        rows,
        at(rows, (row) => row.type === "system"),
        { logicalParentUuid: rows[0]?.uuid },
      ),
    names: /logicalParentUuid is not the row before it/,
  },
  {
    name: "a boundary preserving a row that no longer exists",
    corrupt: (rows) => {
      const index = at(rows, (row) => row.type === "system");
      const metadata = rows[index]?.compactMetadata as Record<string, unknown>;

      return replace(rows, index, {
        compactMetadata: {
          ...metadata,
          preservedMessages: { uuids: ["00000000-0000-4000-8000-00000000dead"] },
        },
      });
    },
    names: /uuids names no row/,
  },
  {
    name: "a result answering a call no row made",
    corrupt: (rows) => {
      const index = at(rows, (row) => isResult(row));
      const message = rows[index]?.message as Record<string, unknown>;
      const [block] = message.content as Row[];

      return replace(rows, index, {
        message: { ...message, content: [{ ...block, tool_use_id: "toolu_nobody" }] },
      });
    },
    names: /tool_result toolu_nobody answers no earlier call/,
  },
  {
    name: "a result moved past a boundary after its call",
    corrupt: (rows) => {
      const index = at(rows, (row) => isResult(row));
      const [moved] = rows.splice(index, 1);
      const boundary = at(rows, (row) => row.type === "system");
      rows.splice(boundary + 1, 0, moved as Row);

      return rows;
    },
    names: /sits past a boundary after its call/,
  },
  {
    name: "two rows with one uuid",
    corrupt: (rows) =>
      replace(
        rows,
        at(rows, (row) => row.type === "assistant"),
        {
          uuid: rows[at(rows, (row) => row.type === "user")]?.uuid,
        },
      ),
    names: /duplicate uuid/,
  },
  {
    name: "a row marked as a sidechain in the main file",
    corrupt: (rows) =>
      replace(
        rows,
        at(rows, (row) => row.type === "user"),
        { isSidechain: true },
      ),
    names: /isSidechain is not false/,
  },
  {
    name: "a response naming a request the file does not hold",
    corrupt: (rows) =>
      replace(
        rows,
        at(rows, (row) => row.type === "assistant"),
        { requestRef: "00000000-0000-4000-8000-00000000beef" },
      ),
    names: /requestRef names no request/,
  },
  {
    name: "a result whose source row is an assistant row without its call",
    corrupt: (rows) =>
      replace(
        rows,
        at(rows, (row) => typeof row.sourceToolAssistantUUID === "string"),
        {
          sourceToolAssistantUUID: rows[at(rows, (row) => row.type === "assistant")]?.uuid,
        },
      ),
    names: /sourceToolAssistantUUID does not carry call toolu_001/,
  },
  {
    name: "a call's bookkeeping row and result left behind when its tool_use becomes text",
    corrupt: (rows) => {
      const index = at(rows, (row) => isCall(row, "toolu_003"));
      const message = rows[index]?.message as Record<string, unknown>;

      return replace(rows, index, {
        message: { ...message, content: [{ type: "text", text: "no call" }] },
      });
    },
    names: /toolUseId names no call[\s\S]*tool_result toolu_003 answers no earlier call/,
  },
  {
    name: "a result row that names no source",
    corrupt: (rows) => replace(rows, at(rows, isResult), { sourceToolAssistantUUID: undefined }),
    names: /tool_result toolu_001 names no source row/,
  },
  {
    name: "a result pointing at an assistant row that is gone",
    corrupt: (rows) =>
      replace(
        rows,
        at(rows, (row) => typeof row.sourceToolAssistantUUID === "string"),
        { sourceToolAssistantUUID: "00000000-0000-4000-8000-00000000dead" },
      ),
    names: /sourceToolAssistantUUID names no row/,
  },
];

test.each(CONTROLS.map((control) => [control.name, control] as const))(
  "the checker names %s",
  async (_name, control) => {
    await withScratch((home) => {
      const written = writeChecked(readSession(FULL_SESSION), profile(), {
        home,
        workspace: WORKSPACE,
      });
      const path = written.paths[0] ?? "";
      writeRows(path, control.corrupt(rowsOf<Row>(path)));
      expect(violationsOf(path).join("\n")).toMatch(control.names);
    });
  },
);

// A wire message a side row carries is not a row of the chain: its blocks answer nothing and answer for nothing.
test("the checker leaves the blocks of a wire message inside a blob row alone", async () => {
  const blob = (message: Record<string, unknown>): Row => ({
    type: "api-request-blob",
    sessionId: SESSION_ID,
    hash: "0000000000000000000000000000000000000000000000000000000000000000",
    message,
  });
  const resultBlock = (id: string) => ({ type: "tool_result", tool_use_id: id, content: "x" });
  await withScratch((home) => {
    const written = writeChecked(readSession(FULL_SESSION), profile(), {
      home,
      workspace: WORKSPACE,
    });
    const path = written.paths[0] ?? "";
    const rows = rowsOf<Row>(path);
    const index = at(rows, isResult);

    const unanswered = blob({ role: "user", content: [resultBlock("toolu_nobody")] });
    writeRows(path, [...rows.slice(0, index), unanswered, ...rows.slice(index)]);
    expect(violationsOf(path)).toEqual([]);

    const call = blob({
      role: "assistant",
      content: [{ type: "tool_use", id: "toolu_blob", name: "Bash", input: {} }],
    });
    const result = rows[index] as Row;
    const orphaned = {
      ...result,
      message: { ...result.message, content: [resultBlock("toolu_blob")] },
    };
    writeRows(path, [...rows.slice(0, index), call, orphaned, ...rows.slice(index + 1)]);
    expect(violationsOf(path).join("\n")).toMatch(/tool_result toolu_blob answers no earlier call/);
  });
});

// The writer's own past bugs, re-introduced on a written file: the guards that own them fail.
test("a response regenerated without relinking the next row is named by the checker", async () => {
  await withScratch((home) => {
    const written = writeChecked(readSession(FULL_SESSION), profile(), {
      home,
      workspace: WORKSPACE,
    });
    const path = written.paths[0] ?? "";
    const rows = rowsOf<Row>(path);
    const index = at(rows, (row) => row.type === "assistant");
    writeRows(path, replace(rows, index, { uuid: "00000000-0000-4000-8000-00000000f1e5" }));
    expect(violationsOf(path).join("\n")).toMatch(/parentUuid is not the row before it/);
  });
});

test("a usage count written from the record while the step speaks is named against the document", async () => {
  const read = readSession(FULL_SESSION);
  const [main] = read.trajectory.trajectories;
  if (main === undefined) throw new Error("no main trajectory");

  const edited = {
    ...read,
    trajectory: {
      ...read.trajectory,
      trajectories: [
        {
          ...main,
          steps: main.steps.map((step: Step, index) =>
            index === 6 ? { ...step, metrics: { ...step.metrics, output_tokens: 777 } } : step,
          ),
        },
      ],
    },
  };
  await withScratch((home) => {
    const written = writeChecked(edited, profile(), { home, workspace: WORKSPACE });
    const path = written.paths[0] ?? "";
    const rows = rowsOf<Row>(path);
    const index = at(rows, (row) => row.type === "assistant");
    const message = rows[index]?.message as Record<string, unknown>;
    const usage = message.usage as Record<string, unknown>;
    writeRows(
      path,
      replace(rows, index, { message: { ...message, usage: { ...usage, output_tokens: 8 } } }),
    );
    expect(contentViolationsOf(edited.trajectory, path).join("\n")).toMatch(
      /output_tokens 777 written as 8/,
    );
  });
});

test("a text block written from its block's old text instead of the part is named against the document", async () => {
  const read = readSession(FULL_SESSION);
  await withScratch((home) => {
    const written = writeChecked(read, profile(), { home, workspace: WORKSPACE });
    const path = written.paths[0] ?? "";
    const rows = rowsOf<Row>(path);
    const index = at(rows, (row) => row.type === "assistant");
    const message = rows[index]?.message as Record<string, unknown>;
    writeRows(
      path,
      replace(rows, index, { message: { ...message, content: [{ type: "text", text: "old" }] } }),
    );
    expect(contentViolationsOf(read.trajectory, path).join("\n")).toMatch(
      /text "Reading it." is not in its rows/,
    );
  });
});

// The schema's complement: a payload is opaque, whatever keys or uuid-shaped values it carries.
test("a tool input carrying reference-shaped keys and uuid-shaped values is written whole and passes the checker", async () => {
  const read = readSession(FULL_SESSION);
  const [main] = read.trajectory.trajectories;
  if (main === undefined) throw new Error("no main trajectory");

  const input = {
    uuids: ["abc"],
    anchorUuid: "abc",
    customer: "00000000-0000-4000-8000-00000000c0de",
  };
  const edited = {
    ...read,
    trajectory: {
      ...read.trajectory,
      trajectories: [
        {
          ...main,
          steps: main.steps.map((step: Step, index) =>
            index === 6
              ? {
                  ...step,
                  actions: (step.actions ?? []).map((action) => ({ ...action, arguments: input })),
                }
              : step,
          ),
        },
      ],
    },
  };
  await withScratch((home) => {
    const written = writeChecked(edited, profile(), { home, workspace: WORKSPACE });
    const back = readSession(written.paths[0] ?? "").trajectory.trajectories[0]?.steps[6];
    expect(back?.actions?.[0]?.arguments).toEqual(input);
  });
});

test("the checker names a sidechain meta whose call the main session does not make", async () => {
  await withScratch((home) => {
    const written = writeChecked(readSession(FULL_SESSION), profile(), {
      home,
      workspace: WORKSPACE,
    });
    const [main, sidechain, meta] = written.paths;
    if (main === undefined || sidechain === undefined || meta === undefined) {
      throw new Error("the fixture's sidechain was not written");
    }

    const parsed = JSON.parse(readFileSync(meta, "utf8")) as Record<string, unknown>;
    writeFileSync(meta, JSON.stringify({ ...parsed, toolUseId: "toolu_nobody" }));
    expect(violationsOf(sidechain, main).join("\n")).toMatch(
      /meta: toolUseId toolu_nobody names no call of the session/,
    );
    expect(violationsOf(sidechain)).toEqual([]);
  });
});
