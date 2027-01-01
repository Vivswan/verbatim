// The checker and the differential test seen failing on each class the writer once got wrong, so a green run means
// the guards would have caught it: each relationship the checker owns is broken once in a written file and the
// checker names it; each writer bug is re-introduced on a written file and the read-back comparison fails.

import { expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { setInUnsafe, updateInUnsafe } from "@thi.ng/paths";
import { maxBy, omit } from "es-toolkit";
import type { Step } from "../../../../src/atif/document/records.ts";
import { readSession } from "../../../../src/harnesses/claude-code/session/read.ts";
import { writeRows } from "../../../../src/harnesses/claude-code/session/write.ts";
import { callIdsOf, resultBlocksOf } from "../../../../src/harnesses/claude-code/store/retained.ts";
import { placedAt } from "../../../helpers/contract/placement.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { result as toolResult } from "../../../helpers/profile/batch.ts";
import {
  FULL_SESSION,
  profile,
  rowsOf,
  SESSION_ID,
  textBlock,
  WORKSPACE,
  withScratch,
  writeChecked,
} from "../harness/fixtures.ts";
import { stepOf, withStep } from "../harness/refusal-cases.ts";
import { contentViolationsOf, violationsOf } from "./invariants.ts";

setDefaultTimeout(STORE_CAP);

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
  return resultBlocksOf(row).length > 0;
}

function isCall(row: Row, id: string): boolean {
  return callIdsOf(row).includes(id);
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
  return updateInUnsafe(rows, [index], (row: Row) => ({ ...row, ...patch }));
}

const CONTROLS: Control[] = [
  // A chain link hangs backward, onto the chain the harness resumes or onto a branch it left behind; a link onto a
  // row after it, or onto no row of the file, is out of any chain.
  {
    name: "a chain row whose parent is a row after it",
    corrupt: (rows) =>
      replace(
        rows,
        at(rows, (row) => row.type === "user", 1),
        { parentUuid: rows[at(rows, (row) => row.type === "assistant", 3)]?.uuid },
      ),
    names: /parentUuid names a row after it/,
  },
  {
    name: "a chain row whose parent names no row of the file",
    corrupt: (rows) =>
      replace(
        rows,
        at(rows, (row) => row.type === "user", 1),
        { parentUuid: "00000000-0000-4000-8000-00000000dead" },
      ),
    names: /parentUuid names no row/,
  },
  {
    name: "a boundary hanging from a row",
    corrupt: (rows) =>
      replace(
        rows,
        at(rows, (row) => row.type === "system"),
        { parentUuid: rows[at(rows, (row) => row.type === "user")]?.uuid },
      ),
    names: /boundary parentUuid is not null/,
  },
  // The boundary stays the chain's root only while the file's leaf is the last chain row: the fixture's trailing
  // last-prompt row names a row before the boundary, which the corrupted link no longer bridges, so it goes too.
  {
    name: "a boundary whose logical parent is a row after it",
    corrupt: (rows) =>
      replace(
        rows,
        at(rows, (row) => row.type === "system"),
        { logicalParentUuid: rows[at(rows, (row) => row.type === "system", 1)]?.uuid },
      ).filter((row) => row.type !== "last-prompt"),
    names: /logicalParentUuid names a row after it/,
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
        message: { ...message, content: [textBlock("no call")] },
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
    await withScratch(async (home) => {
      const written = await writeChecked(
        await readSession(FULL_SESSION),
        profile(),
        placedAt(home, WORKSPACE),
      );
      const path = written.paths[0] ?? "";
      await writeRows(path, control.corrupt(await rowsOf<Row>(path)));
      expect(violationsOf(path).join("\n")).toMatch(control.names);
    });
  },
);

// The store never writes a blank line, so the checker names one; a JSON Lines parser that skipped it would pass a
// writer that emitted one.
test("the checker names a blank line between two rows", async () => {
  await withScratch(async (home) => {
    const written = await writeChecked(
      await readSession(FULL_SESSION),
      profile(),
      placedAt(home, WORKSPACE),
    );
    const path = written.paths[0] ?? "";
    const lines = readFileSync(path, "utf8").split("\n");
    writeFileSync(path, [...lines.slice(0, 3), "", ...lines.slice(3)].join("\n"));
    expect(violationsOf(path)).toEqual(["line 4: blank line"]);
  });
});

// A wire message a side row carries is not a row of the chain: its blocks answer nothing and answer for nothing.
test("the checker leaves the blocks of a wire message inside a blob row alone", async () => {
  const blob = (message: Record<string, unknown>): Row => ({
    type: "api-request-blob",
    sessionId: SESSION_ID,
    hash: "0000000000000000000000000000000000000000000000000000000000000000",
    message,
  });
  const resultBlock = (id: string) => toolResult(id, "x");
  await withScratch(async (home) => {
    const written = await writeChecked(
      await readSession(FULL_SESSION),
      profile(),
      placedAt(home, WORKSPACE),
    );
    const path = written.paths[0] ?? "";
    const rows = await rowsOf<Row>(path);
    const index = at(rows, isResult);

    const unanswered = blob({ role: "user", content: [resultBlock("toolu_nobody")] });
    await writeRows(path, [...rows.slice(0, index), unanswered, ...rows.slice(index)]);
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
    await writeRows(path, [...rows.slice(0, index), call, orphaned, ...rows.slice(index + 1)]);
    expect(violationsOf(path).join("\n")).toMatch(/tool_result toolu_blob answers no earlier call/);
  });
});

// The writer's own past bugs, re-introduced on a written file: the guards that own them fail.
test("a response regenerated without relinking the next row is named by the checker", async () => {
  await withScratch(async (home) => {
    const written = await writeChecked(
      await readSession(FULL_SESSION),
      profile(),
      placedAt(home, WORKSPACE),
    );
    const path = written.paths[0] ?? "";
    const rows = await rowsOf<Row>(path);
    const index = at(rows, (row) => row.type === "assistant");
    await writeRows(path, replace(rows, index, { uuid: "00000000-0000-4000-8000-00000000f1e5" }));
    expect(violationsOf(path).join("\n")).toMatch(/parentUuid names no row/);
  });
});

test("a usage count written from the record while the step speaks is named against the document", async () => {
  const read = await readSession(FULL_SESSION);
  const [main] = read.trajectory.trajectories;
  if (main === undefined) throw new Error("no main trajectory");

  const mainOnly = { ...read, trajectory: { ...read.trajectory, trajectories: [main] } };
  const edited = withStep(
    mainOnly,
    6,
    (step) => setInUnsafe(step, ["metrics", "output_tokens"], 777) as Step,
  );
  await withScratch(async (home) => {
    const written = await writeChecked(edited, profile(), placedAt(home, WORKSPACE));
    const path = written.paths[0] ?? "";
    const rows = await rowsOf<Row>(path);
    // The checker reads a response's counts from its highest-indexed row, as the reader does.
    const first = rows[at(rows, (row) => row.type === "assistant")]?.message as Record<
      string,
      unknown
    >;
    const response = rows.flatMap((row, index) =>
      row.type === "assistant" && (row.message as Record<string, unknown>).id === first.id
        ? [{ row, index }]
        : [],
    );
    const { row, index } = maxBy(response, ({ row }) => Number(row.apiBlockIndex ?? 0)) ?? {
      row: rows[0] as Row,
      index: 0,
    };
    const message = row.message as Record<string, unknown>;
    const usage = message.usage as Record<string, unknown>;
    await writeRows(
      path,
      replace(rows, index, { message: { ...message, usage: { ...usage, output_tokens: 8 } } }),
    );
    expect(contentViolationsOf(edited.trajectory, path).join("\n")).toMatch(
      /output_tokens 777 written as 8/,
    );
  });
});

test("a text block written from its block's old text instead of the part is named against the document", async () => {
  const read = await readSession(FULL_SESSION);
  await withScratch(async (home) => {
    const written = await writeChecked(read, profile(), placedAt(home, WORKSPACE));
    const path = written.paths[0] ?? "";
    const rows = await rowsOf<Row>(path);
    const index = at(rows, (row) => row.type === "assistant");
    const message = rows[index]?.message as Record<string, unknown>;
    await writeRows(
      path,
      replace(rows, index, { message: { ...message, content: [textBlock("old")] } }),
    );
    expect(contentViolationsOf(read.trajectory, path).join("\n")).toMatch(
      /text "Reading it." is not in its rows/,
    );
  });
});

// The schema's complement: a payload is opaque, whatever keys or uuid-shaped values it carries.
test("a tool input carrying reference-shaped keys and uuid-shaped values is written whole and passes the checker", async () => {
  const read = await readSession(FULL_SESSION);
  const [main] = read.trajectory.trajectories;
  if (main === undefined) throw new Error("no main trajectory");

  const input = {
    uuids: ["abc"],
    anchorUuid: "abc",
    customer: "00000000-0000-4000-8000-00000000c0de",
  };
  const mainOnly = { ...read, trajectory: { ...read.trajectory, trajectories: [main] } };
  const edited = withStep(mainOnly, 6, (step) => ({
    ...step,
    actions: (step.actions ?? []).map((action) => ({ ...action, arguments: input })),
  }));
  await withScratch(async (home) => {
    const written = await writeChecked(edited, profile(), placedAt(home, WORKSPACE));
    const back = stepOf((await readSession(written.paths[0] ?? "")).trajectory, [0, 6]);
    expect(back?.actions?.[0]?.arguments).toEqual(input);
  });
});

test("the checker names a sidechain meta whose call the main session does not make", async () => {
  await withScratch(async (home) => {
    const written = await writeChecked(
      await readSession(FULL_SESSION),
      profile(),
      placedAt(home, WORKSPACE),
    );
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

    // The key of another type is named, as is a file that is no object; one lacking the key is unlinked and holds.
    writeFileSync(meta, JSON.stringify({ ...parsed, toolUseId: 7 }));
    expect(violationsOf(sidechain, main)).toEqual(["meta: toolUseId is no string"]);
    for (const text of ["[]", "7", "null"]) {
      writeFileSync(meta, text);
      expect(violationsOf(sidechain, main), text).toEqual(["meta: not a JSON object"]);
    }
    writeFileSync(meta, "{");
    expect(violationsOf(sidechain, main)).toEqual(["meta: not JSON"]);
    const unlinked = omit(parsed, ["toolUseId"]);
    writeFileSync(meta, JSON.stringify(unlinked));
    expect(violationsOf(sidechain, main)).toEqual([]);
  });
});
