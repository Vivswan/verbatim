// The exemplars drawn from the plug-in's own session are what the writer clones: identity blanked, content emptied,
// and enough kinds that a document from another harness writes under them. An identity left in would leak the
// probe's own ids into every written session; a kind missing would make the writer refuse a foreign document.
import { expect, test } from "bun:test";
import { mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setInUnsafe } from "@thi.ng/paths";
import type { StoreRow } from "../../../../src/harnesses/claude-code/harness/records.ts";
import { catalogGaps, exemplars } from "../../../../src/harnesses/claude-code/session/exemplars.ts";
import { readSession } from "../../../../src/harnesses/claude-code/session/read.ts";
import { writeRows } from "../../../../src/harnesses/claude-code/session/write.ts";
import type { Exemplars } from "../../../../src/profile/store/records.ts";
import {
  FULL_SESSION,
  FULL_SIDECHAIN,
  foreignDocument,
  profile,
  rowsOf,
  SESSION_ID,
  WORKSPACE,
  withScratch,
  writeChecked,
} from "../harness/fixtures.ts";

const files = {
  sessionId: SESSION_ID,
  paths: [FULL_SESSION, FULL_SIDECHAIN, FULL_SIDECHAIN.replace(".jsonl", ".meta.json")],
};

test("identity and content are blanked, the harness's other fields kept, the result's error flag dropped", async () => {
  const got = await exemplars(files);
  expect(got.user).toMatchObject({
    uuid: "",
    parentUuid: null,
    timestamp: "",
    sessionId: "",
    cwd: "",
    promptId: "",
    message: { role: "user", content: "" },
    permissionMode: "bypassPermissions",
  });
  expect(got.tool_result?.message).toEqual({
    role: "user",
    content: [{ tool_use_id: "", type: "tool_result" }],
  });
  expect(got.assistant?.message).toMatchObject({
    id: "",
    content: [],
    model: "example-model",
  });
  expect(got.system).toMatchObject({
    logicalParentUuid: "",
    compactMetadata: { trigger: "manual" },
  });
  expect(got["api-request-shape"]).toMatchObject({ shapeHash: "", sessionId: "" });
  expect(got["subagent-meta"]).toMatchObject({ toolUseId: "", agentType: "general-purpose" });
  expect(got.user?.agentId).toBeUndefined();
  expect(got.tool_result?.toolUseResult).toBe("");
  expect(got["attachment:environment"]).toBeUndefined();
  for (const needle of ["probe notes", "notes.txt", "chart.png", "Example project"]) {
    expect(JSON.stringify(got)).not.toContain(needle);
  }
});

// The fixture's rows with `change` applied, written under a scratch home and read for their exemplars.
async function exemplarsOf(
  home: string,
  change: (rows: StoreRow[]) => StoreRow[],
): Promise<Exemplars> {
  const path = join(home, `${SESSION_ID}.jsonl`);
  await writeRows(path, change(await rowsOf<StoreRow>(FULL_SESSION)));

  return exemplars({ sessionId: SESSION_ID, paths: [path] });
}

// A profile's two builds must agree, and the writer clones the boundary exemplar into a fresh boundary: a run's own
// duration, the uuids its boundary preserved, and the request shape's prompt text (the run's cwd inside it) differ
// between runs, so none of them may stay in an exemplar; a tool definition under the shape is the version's own,
// so its description and its schema stay as they are (a property named `message` is no transcript message).
test("a boundary's duration and preserved uuids and a shape's texts are blanked by path; a tool definition stays", async () => {
  const note = { type: "string", description: "A note" };
  const withNote = (rows: StoreRow[]) =>
    rows.map((row) =>
      row.type === "api-request-shape"
        ? (setInUnsafe(
            row,
            ["shape", "tools", 0, "input_schema", "properties", "message"],
            note,
          ) as StoreRow)
        : row,
    );
  await withScratch(async (home) => {
    const got = await exemplarsOf(home, withNote);
    expect(got.system?.compactMetadata).toMatchObject({
      durationMs: 0,
      preservedMessages: { uuids: [], allUuids: [], anchorUuid: "" },
    });
    const shape = got["api-request-shape"]?.shape as {
      system: { text: string }[];
      tools: { description: string; input_schema: { properties: Record<string, unknown> } }[];
    };
    expect(shape.system.length).toBeGreaterThan(0);
    expect(shape.system.map((block) => block.text)).toEqual(shape.system.map(() => ""));
    expect(shape.tools[0]?.description).toBe("Reads a file from the local filesystem.");
    expect(shape.tools[0]?.input_schema.properties.message).toEqual(note);
  });
});

// The writer clones the system exemplar into a fresh compaction's boundary row; a notice ahead of the boundary in
// the probe's session must not stand in for it, or the written boundary reads back as a notice.
test("the system exemplar is the compaction boundary, not a notice that came before it", async () => {
  const isNotice = (row: StoreRow) => row.type === "system" && row.subtype !== "compact_boundary";
  const noticesFirst = (rows: StoreRow[]) => {
    const rest = rows.filter((row) => !isNotice(row));
    const boundary = rest.findIndex((row) => row.type === "system");

    return [...rest.slice(0, boundary), ...rows.filter(isNotice), ...rest.slice(boundary)];
  };
  await withScratch(async (home) => {
    const got = await exemplarsOf(home, noticesFirst);
    expect(got.system?.subtype).toBe("compact_boundary");
    expect(got["system:stop_hook_summary"]).toBeUndefined();
  });
});

// The harness writes a response of its own when a request fails (GAPS synthetic-row), and a probe's session can
// open with one: cloned as the assistant exemplar, its `isApiErrorMessage` flag would ride on every fresh response,
// which then reads back as the harness's step, not the model's.
function syntheticFirst(rows: StoreRow[]): StoreRow[] {
  const first = rows.findIndex((row) => row.type === "assistant");
  const response = rows[first] as StoreRow & { message: Record<string, unknown> };
  const own: StoreRow = {
    ...response,
    uuid: "00000000-0000-4000-8000-0000000000e1",
    message: {
      ...response.message,
      id: "00000000-0000-4000-8000-0000000000e2",
      model: "<synthetic>",
      content: [{ type: "text", text: "API Error: 500" }],
    },
    isApiErrorMessage: true,
  };

  return rows.toSpliced(first, 0, own);
}

test("the extracted exemplars are enough to write a document from another harness, which reads back whole, from the fixture and from a session opening with a response the harness made up", async () => {
  const document = foreignDocument();
  await withScratch(async (home) => {
    const sets = [await exemplars(files), await exemplarsOf(home, syntheticFirst)];
    for (const [index, got] of sets.entries()) {
      const written = await writeChecked(
        document,
        { ...profile(), exemplars: got },
        { home: join(home, `written-${index}`), workspace: WORKSPACE },
      );
      const back = (await readSession(written.paths[0] ?? "")).trajectory;
      expect(back.trajectories[0]?.steps.map((step) => step.source)).toEqual(
        document.trajectory.trajectories[0]?.steps.map((step) => step.source),
      );
    }
  });
});

// The fixture session ran under a model the binary knows no row for (its model attachment names no marketing name);
// a copy whose row names one is the control.
test("the catalog gap: a session whose model row names no marketing name yields the published-catalog gap naming the model, one that names it yields none", async () => {
  expect(await catalogGaps(files)).toEqual([
    {
      kind: "published-catalog",
      note: expect.stringContaining("no row for the model example-model"),
    },
  ]);

  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-catalog-"));
  const known = join(scratch.path, `${SESSION_ID}.jsonl`);
  writeFileSync(
    known,
    readFileSync(FULL_SESSION, "utf8").replace(
      '"marketingName":null',
      '"marketingName":"Example 1"',
    ),
  );
  expect(await catalogGaps({ sessionId: SESSION_ID, paths: [known] })).toEqual([]);

  // No model row at all: nothing observed, said so rather than passed as a match.
  const rowless = join(scratch.path, "rowless.jsonl");
  writeFileSync(
    rowless,
    readFileSync(FULL_SESSION, "utf8")
      .split("\n")
      .filter((line) => !line.includes('"attachment":{"type":"model"'))
      .join("\n"),
  );
  expect(await catalogGaps({ sessionId: SESSION_ID, paths: [rowless] })).toEqual([
    { kind: "published-catalog", note: expect.stringContaining("unmeasured") },
  ]);
});
