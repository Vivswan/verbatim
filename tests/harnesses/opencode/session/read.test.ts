// Each OpenCode row kind to its ATIF shape: a user message with an attachment, an assistant message with text
// and tool parts, a failed tool, an edit's patch, a compaction, the idle rows, a child session, and the token
// sums made inclusive. A field dropped or moved here would be lost silently by `from` and never put back by `to`.
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Blobs } from "../../../../src/atif/blobs.ts";
import { parseAtifV2 } from "../../../../src/atif/read.ts";
import { type AtifTrajectory, type Step, verbatimExtension } from "../../../../src/atif/records.ts";
import { writeAtifV2 } from "../../../../src/atif/write.ts";
import { locate } from "../../../../src/harnesses/opencode/session/locate.ts";
import { read } from "../../../../src/harnesses/opencode/session/read.ts";
import { buildStore, fixture, type RowsFixture, type SchemaFixture } from "./store.ts";

const ROOT = "ses_example000000000000000000root";
const CHILD = "ses_example00000000000000000child";

async function readFixture(): Promise<{
  document: AtifTrajectory;
  blobs: Blobs;
  home: string;
  location: string;
}> {
  const home = mkdtempSync(join(tmpdir(), "verbatim-opencode-read-"));
  try {
    buildStore(home, fixture<SchemaFixture>("schema.json"), fixture<RowsFixture>("session.json"));
    const location = locate(home);
    const { trajectory, blobs } = await read(location);

    return { document: trajectory, blobs, home, location };
  } catch (error) {
    rmSync(home, { recursive: true, force: true });
    throw error;
  }
}

function record(owner: Parameters<typeof verbatimExtension>[1]): Record<string, unknown> {
  return verbatimExtension("step", owner)?.record ?? {};
}

function steps(document: AtifTrajectory, id: string): readonly Step[] {
  const entry = document.trajectories.find((candidate) => candidate.trajectory_id === id);
  if (entry === undefined) throw new Error(`no trajectory ${id}`);

  return entry.steps;
}

test("locate names the only root session, places any id without opening the store, and read refuses an id the store lacks", async () => {
  const { home, location } = await readFixture();
  try {
    expect(location.endsWith(`#${ROOT}`)).toBe(true);
    expect(locate(home, CHILD).endsWith(`#${CHILD}`)).toBe(true);
    const unwritten = join(home, "unwritten");
    expect(locate(unwritten, CHILD)).toBe(locate(home, CHILD).replace(home, unwritten));
    await expect(read(locate(home, "ses_nowhere"))).rejects.toThrow("no session ses_nowhere");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("the document validates and carries the root and the child as sibling trajectories", async () => {
  const { document, home } = await readFixture();
  try {
    expect(parseAtifV2(writeAtifV2(document)).warnings).toEqual([]);
    expect(document.sessions.map((session) => session.session_id)).toEqual([ROOT]);
    expect(document.trajectories.map((entry) => entry.trajectory_id)).toEqual([ROOT, CHILD]);
    const child = document.trajectories[1]?.trajectory;
    expect(child?.parent_trajectory_id).toBe(ROOT);
    expect(child?.title).toBe("explore the notes");
    const root = document.trajectories[0]?.trajectory;
    expect(root?.agent).toEqual({
      name: "opencode",
      version: "2.6.7",
      model: { name: "example-model", provider: "anthropic" },
    });
    expect(root?.environments).toEqual([{ cwd: "/home/example/project" }]);
    expect(verbatimExtension("trajectory", root ?? {})?.harness).toEqual({
      name: "opencode",
      version: "2.6.7",
    });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("messages become steps in sequence order with the idle rows on the step before them", async () => {
  const { document, home } = await readFixture();
  try {
    const kinds = steps(document, ROOT).map(
      (step) => `${step.source}${step.compaction === undefined ? "" : ":compaction"}`,
    );
    expect(kinds).toEqual([
      "user",
      "agent",
      "agent",
      "agent",
      "user",
      "agent",
      "user",
      "system:compaction",
      "system:compaction",
      "agent",
    ]);
    const idles = steps(document, ROOT).map((step) => record(step).idle);
    expect(idles.map((idle) => (Array.isArray(idle) ? idle.length : 0))).toEqual([
      0, 0, 0, 1, 0, 1, 0, 0, 0, 1,
    ]);
    expect((idles[3] as Record<string, unknown>[])[0]).toMatchObject({
      id: "msg_example0000000000000000i1",
      seq: 28,
      outcome: "succeeded",
    });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("an assistant message keeps its text, its tool calls as actions, and inclusive token counts", async () => {
  const { document, home } = await readFixture();
  try {
    const first = steps(document, ROOT)[1];
    expect(first?.agent_name).toBe("build");
    expect(first?.stop_reason).toBe("tool-calls");
    expect(first?.model).toEqual({ name: "example-model", provider: "anthropic" });
    expect(first?.metrics).toEqual({
      input_tokens: 1200,
      output_tokens: 20,
      cache_read_tokens: 100,
      cache_write_tokens: 100,
      reasoning_tokens: 0,
      cost_usd: 0,
    });
    expect(first?.start_time).toBe("2025-01-15T10:00:02.000Z");
    expect(first?.end_time).toBe("2025-01-15T10:00:03.000Z");
    expect(first?.content?.map((part) => part.type)).toEqual(["text", "action"]);
    const action = first?.actions?.[0];
    expect(action).toMatchObject({
      action_id: "call_read_1",
      name: "read",
      arguments: { path: "/home/example/project/notes.txt" },
      output: [
        { type: "text", text: "Read file /home/example/project/notes.txt, lines 1-1\n1: teh note" },
      ],
      start_time: "2025-01-15T10:00:02.500Z",
      end_time: "2025-01-15T10:00:03.000Z",
    });
    expect(record(first ?? {})).toMatchObject({
      id: "msg_example0000000000000000a1",
      seq: 6,
      rawFinish: "tool_use",
      model: { variant: "default" },
    });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("a failed tool is an errored action and an edit's patch stays under the action's record", async () => {
  const { document, home } = await readFixture();
  try {
    const second = steps(document, ROOT)[2];
    const [edit, missing] = second?.actions ?? [];
    expect(missing).toMatchObject({
      action_id: "call_read_2",
      errored: true,
      error: {
        code: "tool.execution",
        message: "File not found: /home/example/project/missing.txt",
      },
    });
    expect(missing?.output).toBeUndefined();
    const state = verbatimExtension("action", edit ?? {})?.record.state as Record<string, unknown>;
    const metadata = state.metadata as Record<string, unknown>;
    expect((metadata.files as Record<string, unknown>[])[0]?.patch).toContain(
      "-teh note\n+the note",
    );
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("a user attachment is an image part whose bytes travel as a blob by digest, and a compaction is a system step with its error code", async () => {
  const { document, blobs, home } = await readFixture();
  try {
    const withImage = steps(document, ROOT)[4];
    expect(withImage?.content?.[0]).toEqual({ type: "text", text: "What is in this picture?" });
    const image = withImage?.content?.[1];
    expect(image).toMatchObject({
      type: "image",
      source: { media_type: "image/png", filename: "dot.png", size_bytes: 69 },
    });
    const digest = image?.type === "image" ? image.source.digest : undefined;
    expect(digest).toStartWith("urn:sha256:");
    expect(blobs.size).toBe(1);
    const bytes = blobs.get(digest ?? "urn:sha256:") ?? new Uint8Array();
    expect(Buffer.from(bytes).toString("base64")).toStartWith("iVBORw0KGgo");
    const failed = steps(document, ROOT)[7];
    expect(failed?.source).toBe("system");
    expect(failed?.compaction).toEqual({ trigger: "auto" });
    expect(failed?.error).toEqual({
      code: "compaction.failed",
      message: "Compaction summary did not match the required template",
    });
    expect(record(failed ?? {})).toMatchObject({ status: "failed" });
    const compaction = steps(document, ROOT)[8];
    expect(compaction?.source).toBe("system");
    expect(compaction?.compaction?.trigger).toBe("auto");
    expect(compaction?.compaction?.summary).toContain("## Objective");
    expect(compaction?.error).toBeUndefined();
    expect(record(compaction ?? {})).toMatchObject({
      status: "completed",
      metadata: { keepID: "msg_example0000000000000000u3" },
    });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("a message type this plug-in has no step for is refused by name", async () => {
  const home = mkdtempSync(join(tmpdir(), "verbatim-opencode-read-unknown-"));
  try {
    const rows = fixture<RowsFixture>("session.json");
    const shell = {
      id: "msg_example00000000000000shell",
      session_id: ROOT,
      type: "shell",
      seq: 60,
      time_created: 1736935231000,
      time_updated: 1736935231000,
      data: { time: { created: 1736935231000 }, command: "ls" },
    };
    buildStore(home, fixture<SchemaFixture>("schema.json"), {
      ...rows,
      session_message: [...(rows.session_message ?? []), shell],
    });
    await expect(read(locate(home))).rejects.toThrow(
      'type "shell", which this plug-in has no step for',
    );
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("a call result item of a kind this plug-in has no part for is refused by name", async () => {
  const home = mkdtempSync(join(tmpdir(), "verbatim-opencode-read-result-kind-"));
  try {
    const rows = fixture<RowsFixture>("session.json");
    const parts = (rows.session_part ?? []).map((row) =>
      row.call_id === "call_read_1"
        ? {
            ...row,
            data: {
              ...(row.data as Record<string, unknown>),
              state: {
                status: "completed",
                input: { path: "/home/example/project/notes.txt" },
                content: [{ type: "image", mime: "image/png", data: "" }],
              },
            },
          }
        : row,
    );
    buildStore(home, fixture<SchemaFixture>("schema.json"), { ...rows, session_part: parts });
    await expect(read(locate(home))).rejects.toThrow(
      'call call_read_1 holds a result item of type "image", which this plug-in has no part for',
    );
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
