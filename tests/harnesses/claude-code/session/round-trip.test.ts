// Both round trips the writer must hold: a session this store wrote comes back byte for byte, sidechain included
// and its meta file as the same JSON, and a document from another harness survives a pass through the store with only the namespace added.
// A writer that reordered rows, dropped a side row, or re-spelled a block would pass every other test.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import permutations from "just-permutations";
import { readAtifFile } from "../../../../src/atif/read.ts";
import type { AtifTrajectory, Step } from "../../../../src/atif/records.ts";
import { VERBATIM_EXTENSION_NAMESPACE } from "../../../../src/atif/records.ts";
import type { StoreRow } from "../../../../src/harnesses/claude-code/records.ts";
import { readSession } from "../../../../src/harnesses/claude-code/session/read.ts";
import { writeRows, writeSession } from "../../../../src/harnesses/claude-code/session/write.ts";
import type { SessionDocument } from "../../../../src/harnesses/records.ts";
import {
  chained,
  derivedSession,
  FOREIGN_ATIF,
  FULL_HOME,
  FULL_SESSION,
  FULL_SIDECHAIN,
  profile,
  rowsOf,
  sidechainPathOf,
  WORKSPACE,
  withoutNamespace,
  withScratch,
  writeChecked,
} from "../fixtures.ts";

function stepsOf(document: AtifTrajectory): Step[] {
  return withoutNamespace([...(document.trajectories[0]?.steps ?? [])]);
}

// The foreign fixture names no image, so its document travels with no blobs.
function foreignDocument(): SessionDocument {
  return { trajectory: readAtifFile(FOREIGN_ATIF).document, blobs: new Map() };
}

test("to(from(s)) writes the session, its sidechain, and the sidechain's meta byte for byte", async () => {
  await withScratch((home) => {
    const written = writeChecked(readSession(FULL_SESSION), profile(), {
      home,
      workspace: WORKSPACE,
    });
    const [main, sidechain, meta] = written.paths;
    expect(written.paths).toHaveLength(3);
    expect(readFileSync(main ?? "", "utf8")).toBe(readFileSync(FULL_SESSION, "utf8"));
    expect(readFileSync(sidechain ?? "", "utf8")).toBe(readFileSync(FULL_SIDECHAIN, "utf8"));
    expect(JSON.parse(readFileSync(meta ?? "", "utf8"))).toEqual(
      JSON.parse(readFileSync(FULL_SIDECHAIN.replace(".jsonl", ".meta.json"), "utf8")),
    );
  });
});

// What the store cannot keep of a foreign document: the agent's identity becomes this harness's, and a session has
// no title, only the times its rows span.
function asThisStoreKeepsIt(document: AtifTrajectory): AtifTrajectory {
  const [trajectory] = document.trajectories;
  if (trajectory === undefined) throw new Error("no trajectory");

  return {
    ...document,
    sessions: document.sessions.map((session) => ({
      ...session,
      session: {
        start_time: trajectory.trajectory.start_time,
        end_time: trajectory.trajectory.end_time,
      },
    })),
    trajectories: [
      {
        ...trajectory,
        trajectory: {
          ...trajectory.trajectory,
          agent: { ...trajectory.trajectory.agent, name: "claude-code", version: "2.1.353" },
        },
      },
    ],
  };
}

test("from(to(x)) for a document from another harness gives the whole document back, plus the namespace", async () => {
  const foreign = foreignDocument();
  await withScratch((home) => {
    const written = writeChecked(foreign, profile(), { home, workspace: WORKSPACE });
    const back = readSession(written.paths[0] ?? "").trajectory;
    expect(written.sessionId).toBe("22222222-2222-4222-8222-222222222222");
    expect(withoutNamespace(back)).toEqual(asThisStoreKeepsIt(foreign.trajectory));
    for (const step of back.trajectories[0]?.steps ?? []) {
      expect(step.extensions?.[VERBATIM_EXTENSION_NAMESPACE]).toBeDefined();
    }
  });
});

test("a part appended after a read, a call added to a read response, and edited fields are written from the ATIF", async () => {
  const read = readSession(FULL_SESSION);
  const [main] = read.trajectory.trajectories;
  if (main === undefined) throw new Error("no main trajectory");

  const steps = main.steps.map((step, index) => {
    if (index === 6) {
      return {
        ...step,
        model: { name: "edited-model" },
        stop_reason: "end_turn",
        metrics: { ...step.metrics, input_tokens: 999, output_tokens: 77 },
        content: [
          ...(step.content ?? []),
          { type: "text" as const, text: "Appended after the read." },
        ],
        actions: [
          ...(step.actions ?? []),
          {
            action_id: "toolu_added",
            name: "Bash",
            arguments: { command: "true" },
            output: [{ type: "text" as const, text: "" }],
          },
        ],
      };
    }

    if (step.compaction !== undefined) {
      return { ...step, compaction: { ...step.compaction, trigger: "auto", tokens_before: 4242 } };
    }

    return step;
  });
  const document = {
    ...read,
    trajectory: { ...read.trajectory, trajectories: [{ ...main, steps }] },
  };
  await withScratch((home) => {
    const written = writeChecked(document, profile(), { home, workspace: WORKSPACE });
    const back = readSession(written.paths[0] ?? "").trajectory.trajectories[0];
    const agent = back?.steps[6];
    expect(agent).toMatchObject({ model: { name: "edited-model" }, stop_reason: "end_turn" });
    expect(agent?.metrics).toMatchObject({ input_tokens: 999, output_tokens: 77 });
    expect(agent?.content?.map((part) => part.type)).toEqual(["text", "action", "text", "action"]);
    expect(agent?.actions?.map((action) => action.action_id)).toEqual(["toolu_001", "toolu_added"]);
    expect(back?.steps.find((step) => step.compaction !== undefined)?.compaction).toMatchObject({
      trigger: "auto",
      tokens_before: 4242,
      tokens_after: 120,
    });
  });
});

test("a foreign system step with text and no compaction is written as the harness's own meta row", async () => {
  const foreign = foreignDocument();
  const [main] = foreign.trajectory.trajectories;
  if (main === undefined) throw new Error("no trajectory");

  const note = {
    source: "system" as const,
    start_time: "2026-03-04T10:00:00Z",
    content: [{ type: "text" as const, text: "A note another harness injected." }],
  };
  const document = {
    ...foreign,
    trajectory: {
      ...foreign.trajectory,
      trajectories: [{ ...main, steps: [main.steps[0] ?? note, note] }],
    },
  };
  await withScratch((home) => {
    const written = writeChecked(document, profile(), { home, workspace: WORKSPACE });
    const rows = rowsOf<{ type: string; isMeta?: boolean }>(written.paths[0] ?? "");
    expect(rows.map((row) => [row.type, row.isMeta ?? false])).toEqual([
      ["user", false],
      ["user", true],
    ]);
    expect(stepsOf(readSession(written.paths[0] ?? "").trajectory)[1]).toEqual(note);
  });
});

test("a synthesized session links every chain row to the one before it, a boundary by its logical parent, under the new session id", async () => {
  const foreign = foreignDocument();
  await withScratch((home) => {
    const written = writeChecked(foreign, profile(), { home, workspace: WORKSPACE });
    const rows = rowsOf<{
      uuid: string;
      parentUuid: string | null;
      logicalParentUuid?: string;
      sessionId: string;
      cwd: string;
      type: string;
    }>(written.paths[0] ?? "");
    expect(rows.map((row) => row.type)).toEqual([
      "user",
      "assistant",
      "assistant",
      "assistant",
      "user",
      "assistant",
      "user",
      "assistant",
      "system",
      "user",
      "user",
    ]);
    expect(rows[0]?.parentUuid).toBeNull();
    for (const [index, row] of rows.entries()) {
      expect(row.sessionId).toBe(written.sessionId);
      expect(row.cwd).toBe(WORKSPACE);
      if (index === 0) continue;

      if (row.type === "system") {
        expect(row.parentUuid).toBeNull();
        expect(row.logicalParentUuid).toBe(rows[index - 1]?.uuid ?? "");
      } else {
        expect(row.parentUuid).toBe(rows[index - 1]?.uuid ?? "");
      }
    }
  });
});

test("a step with no rows of its own needs the profile's exemplar of its kind, named in the refusal", async () => {
  const foreign = foreignDocument();
  const bare = { ...profile(), exemplars: {} };
  await withScratch((home) => {
    expect(() => writeChecked(foreign, bare, { home, workspace: WORKSPACE })).toThrow(
      /no user exemplar/,
    );
  });
});

test("two sidechains with one file name in different folders each write to their recorded path", async () => {
  const read = readSession(FULL_SESSION);
  const [main, sidechain] = read.trajectory.trajectories;
  if (main === undefined || sidechain === undefined)
    throw new Error("the fixture lost a trajectory");

  const sibling = (folder: string, id: string) => ({
    ...sidechain,
    trajectory_id: id,
    trajectory: {
      ...sidechain.trajectory,
      extensions: {
        [VERBATIM_EXTENSION_NAMESPACE]: {
          ...sidechain.trajectory.extensions?.[VERBATIM_EXTENSION_NAMESPACE],
          record: {
            file: `${main.trajectory_id}/subagents/${folder}/calls.jsonl.record`,
            after: [],
          },
        },
      },
    },
  });
  const document = {
    ...read,
    trajectory: {
      ...read.trajectory,
      trajectories: [main, sibling("a", "agent-a"), sibling("b", "agent-b")],
    },
  };
  await withScratch((home) => {
    const written = writeChecked(document, profile(), { home, workspace: WORKSPACE });
    const files = written.paths.map((path) => path.slice(path.indexOf("/subagents/")));
    expect(files.slice(1)).toEqual([
      "/subagents/a/calls.jsonl.record",
      "/subagents/b/calls.jsonl.record",
    ]);
    expect(readFileSync(written.paths[1] ?? "", "utf8")).toBe(
      readFileSync(written.paths[2] ?? "", "utf8"),
    );
  });
});

test("a recorded sidechain path that leaves the session folder, or names the folder itself, is refused; a relative home still takes a valid one", async () => {
  const read = readSession(FULL_SESSION);
  const [main, sidechain] = read.trajectory.trajectories;
  if (main === undefined || sidechain === undefined)
    throw new Error("the fixture lost a trajectory");

  const withFile = (file: string) => ({
    ...read,
    trajectory: {
      ...read.trajectory,
      trajectories: [
        main,
        {
          ...sidechain,
          trajectory: {
            ...sidechain.trajectory,
            extensions: {
              [VERBATIM_EXTENSION_NAMESPACE]: {
                ...sidechain.trajectory.extensions?.[VERBATIM_EXTENSION_NAMESPACE],
                record: { file, after: [] },
              },
            },
          },
        },
      ],
    },
  });
  await withScratch((home) => {
    for (const file of [`${main.trajectory_id}/../outside.jsonl`, "only-a-name.jsonl"]) {
      expect(() => writeChecked(withFile(file), profile(), { home, workspace: WORKSPACE })).toThrow(
        /names a file outside its session folder/,
      );
    }

    const relativeHome = relative(process.cwd(), home);
    const written = writeChecked(
      withFile(`${main.trajectory_id}/subagents/agent-x.jsonl`),
      profile(),
      {
        home: relativeHome,
        workspace: WORKSPACE,
      },
    );
    expect(written.paths[1]?.endsWith("/subagents/agent-x.jsonl")).toBe(true);
    expect(written.paths[1]?.startsWith(resolve(home))).toBe(true);
  });
});

function withMainSteps(
  document: SessionDocument,
  edit: (steps: readonly Step[]) => Step[],
): SessionDocument {
  const [main, ...rest] = document.trajectory.trajectories;
  if (main === undefined) throw new Error("no main trajectory");

  return {
    ...document,
    trajectory: {
      ...document.trajectory,
      trajectories: [{ ...main, steps: edit(main.steps) }, ...rest],
    },
  };
}

test("a part removed from a read response and an answered call added to it are written from the parts", async () => {
  const read = readSession(FULL_SESSION);
  const edited = withMainSteps(read, (steps) =>
    steps.map((step, index) => {
      if (index !== 6) return step;

      const [, action] = step.content ?? [];
      return {
        ...step,
        content: action === undefined ? [] : [action],
        actions: [
          ...(step.actions ?? []),
          {
            action_id: "toolu_late",
            name: "Bash",
            arguments: { command: "true" },
            output: [{ type: "text" as const, text: "ok" }],
          },
        ],
      };
    }),
  );
  await withScratch((home) => {
    const written = writeChecked(edited, profile(), { home, workspace: WORKSPACE });
    const back = readSession(written.paths[0] ?? "").trajectory.trajectories[0]?.steps[6];
    expect(back?.content?.map((part) => part.type)).toEqual(["action", "action"]);
    expect(back?.actions?.map((action) => [action.action_id, action.output?.length])).toEqual([
      ["toolu_001", 1],
      ["toolu_late", 1],
    ]);
  });
});

test("an edited text of a read attachment step is written back into its rendered fragments", async () => {
  const read = readSession(FULL_SESSION);
  const edited = withMainSteps(read, (steps) =>
    steps.map((step, index) =>
      index === 4
        ? {
            ...step,
            content: [
              {
                ...(step.content?.[0] as Step["content"] extends readonly (infer P)[] | undefined
                  ? P
                  : never),
                text: "<system-reminder>\nToday's date is 2026-03-05.\n</system-reminder>",
              },
            ],
          }
        : step,
    ),
  );
  await withScratch((home) => {
    const written = writeChecked(edited, profile(), { home, workspace: WORKSPACE });
    const rendered = rowsOf<{ attachment?: { type: string }; rendered?: unknown }>(
      written.paths[0] ?? "",
    ).find((row) => row.attachment?.type === "date")?.rendered;
    expect(rendered).toEqual([
      { content: "<system-reminder>\nToday's date is 2026-03-05.\n</system-reminder>" },
    ]);
    const back = readSession(written.paths[0] ?? "").trajectory.trajectories[0]?.steps[4];
    expect(back?.content?.[0]).toMatchObject({
      text: "<system-reminder>\nToday's date is 2026-03-05.\n</system-reminder>",
    });
  });
});

test("a foreign response without a model takes the trajectory's; one with no content and no actions is refused", async () => {
  const foreign = foreignDocument();
  const unnamed = withMainSteps(foreign, (steps) =>
    steps.map((step) => (step.source === "agent" ? { ...step, model: undefined } : step)),
  );
  await withScratch((home) => {
    const written = writeChecked(unnamed, profile(), { home, workspace: WORKSPACE });
    const models = rowsOf<{
      type: string;
      message?: { model?: string };
      requestedModel?: string;
    }>(written.paths[0] ?? "")
      .filter((row) => row.type === "assistant")
      .map((row) => [row.message?.model, row.requestedModel]);
    expect(models.length).toBeGreaterThan(0);
    for (const pair of models) expect(pair).toEqual(["example-model", "example-model"]);
  });
  const empty = withMainSteps(foreign, (steps) => [
    steps[0] ?? { source: "user" },
    { source: "agent", start_time: "2026-03-04T10:00:01Z", content: [] },
  ]);
  await withScratch((home) => {
    expect(() => writeChecked(empty, profile(), { home, workspace: WORKSPACE })).toThrow(
      /no content and no actions/,
    );
  });
});

test("a read session written for another workspace claims it on every row and files under its slug", async () => {
  const read = readSession(FULL_SESSION);
  await withScratch((home) => {
    const written = writeChecked(read, profile(), { home, workspace: "/home/example/other" });
    expect(written.paths[0]).toContain("/projects/-home-example-other/");
    const rows = rowsOf<{ cwd?: string }>(written.paths[0] ?? "");
    for (const row of rows) {
      if (row.cwd !== undefined) expect(row.cwd).toBe("/home/example/other");
    }
  });
});

test("an input count below the cached counts is refused on a read step and on a foreign one", async () => {
  const read = readSession(FULL_SESSION);
  const [main] = read.trajectory.trajectories;
  if (main === undefined) throw new Error("no main trajectory");

  const lowered = {
    ...read,
    trajectory: {
      ...read.trajectory,
      trajectories: [
        {
          ...main,
          steps: main.steps.map((step, index) =>
            index === 7 ? { ...step, metrics: { ...step.metrics, input_tokens: 50 } } : step,
          ),
        },
      ],
    },
  };
  const foreign = foreignDocument();
  const [theirs] = foreign.trajectory.trajectories;
  if (theirs === undefined) throw new Error("no foreign trajectory");

  const foreignLowered = {
    ...foreign,
    trajectory: {
      ...foreign.trajectory,
      trajectories: [
        {
          ...theirs,
          steps: theirs.steps.map((step) =>
            step.source === "agent"
              ? { ...step, metrics: { input_tokens: 10, cache_read_tokens: 100 } }
              : step,
          ),
        },
      ],
    },
  };
  await withScratch((home) => {
    expect(() => writeSession(lowered, profile(), { home, workspace: WORKSPACE })).toThrow(
      /input_tokens 50 is below the cached counts 100 read and 20 written/,
    );
    expect(() => writeSession(foreignLowered, profile(), { home, workspace: WORKSPACE })).toThrow(
      /usage: input_tokens 10 must cover cache_read_tokens 100 and cache_write_tokens 0/,
    );
  });
});

test("content added to an unrendered attachment is refused by name; an emptied one drops its rendering; a model edit moves requestedModel", async () => {
  const read = readSession(FULL_SESSION);
  const [main] = read.trajectory.trajectories;
  if (main === undefined) throw new Error("no main trajectory");

  const edit = (index: number, change: (step: Step) => Step) => ({
    ...read,
    trajectory: {
      ...read.trajectory,
      trajectories: [
        { ...main, steps: main.steps.map((step, at) => (at === index ? change(step) : step)) },
      ],
    },
  });
  const image = {
    type: "image" as const,
    source: { media_type: "image/png", digest: "urn:sha256:00" as const, size_bytes: 1 },
  };
  await withScratch((home) => {
    expect(() =>
      writeSession(
        edit(5, (step) => ({ ...step, content: [image] })),
        profile(),
        { home, workspace: WORKSPACE },
      ),
    ).toThrow(/the prompt_snapshot attachment is unrendered and cannot take content/);

    const emptied = writeChecked(
      edit(4, (step) => ({ ...step, content: [] })),
      profile(),
      { home, workspace: WORKSPACE },
    );
    const rows = rowsOf<{ attachment?: { type: string }; rendered?: unknown }>(
      emptied.paths[0] ?? "",
    );
    expect("rendered" in (rows.find((row) => row.attachment?.type === "date") ?? {})).toBe(false);

    const renamed = writeChecked(
      edit(6, (step) => ({ ...step, model: { name: "other-model" } })),
      profile(),
      { home, workspace: WORKSPACE },
    );
    const response = rowsOf<{
      type: string;
      requestedModel?: string;
      message?: { model?: string };
    }>(renamed.paths[0] ?? "").find((row) => row.type === "assistant");
    expect([response?.message?.model, response?.requestedModel]).toEqual([
      "other-model",
      "other-model",
    ]);
    const asked = rowsOf<{ message?: { id?: string; model?: string }; requestedModel?: string }>(
      renamed.paths[0] ?? "",
    )
      .filter((row) => row.message?.id === "msg_002")
      .map((row) => [row.message?.model, row.requestedModel]);
    expect(asked).toEqual([
      ["example-model", "example-alias"],
      ["example-model", "example-alias"],
    ]);
  });
});

test("a result's own structured copy stands while its content is unchanged, and is the result's text once edited", async () => {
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
          steps: main.steps.map((step, at) =>
            at === 6
              ? {
                  ...step,
                  actions: (step.actions ?? []).map(({ errored: _flag, ...action }) => ({
                    ...action,
                    output: [{ type: "text" as const, text: "ok" }],
                  })),
                }
              : step,
          ),
        },
      ],
    },
  };
  interface ResultRow {
    type: string;
    toolUseResult?: unknown;
    message?: { content?: { type: string; tool_use_id?: string }[] };
  }
  const resultsOf = (path: string) =>
    new Map(
      rowsOf<ResultRow>(path)
        .filter((row) => row.message?.content?.[0]?.type === "tool_result")
        .map((row) => [row.message?.content?.[0]?.tool_use_id, row.toolUseResult]),
    );
  await withScratch((home) => {
    const written = writeChecked(edited, profile(), { home, workspace: WORKSPACE });
    const results = resultsOf(written.paths[0] ?? "");
    expect(results.get("toolu_001")).toBe("ok");
    expect(results.get("toolu_002")).toEqual(resultsOf(FULL_SESSION).get("toolu_002"));
  });
});

test("the request index survives an edit the composition still answers for and goes when it does not", async () => {
  const read = readSession(FULL_SESSION);
  const [main] = read.trajectory.trajectories;
  if (main === undefined) throw new Error("no main trajectory");

  const withSteps = (steps: Step[]) => ({
    ...read,
    trajectory: { ...read.trajectory, trajectories: [{ ...main, steps }] },
  });
  const retitled = (index: number, text: string) =>
    main.steps.map((step, at) =>
      at === index ? { ...step, content: [{ type: "text" as const, text }] } : step,
    );
  const requestsIn = (path: string) =>
    rowsOf<{ type: string; id?: string; requestRef?: string }>(path).filter(
      (row) => row.type === "api-request" || row.requestRef !== undefined,
    ).length;
  await withScratch((home) => {
    const whole = writeChecked(read, profile(), {
      home: join(home, "whole"),
      workspace: WORKSPACE,
    });
    const baseline = requestsIn(whole.paths[0] ?? "");
    expect(baseline).toBeGreaterThan(0);
    const kept = writeChecked(withSteps(retitled(13, "A final line, edited.")), profile(), {
      home,
      workspace: WORKSPACE,
    });
    expect(requestsIn(kept.paths[0] ?? "")).toBe(baseline);
    const edited = writeChecked(withSteps(retitled(0, "An edited first prompt.")), profile(), {
      home: join(home, "a"),
      workspace: WORKSPACE,
    });
    expect(requestsIn(edited.paths[0] ?? "")).toBe(0);
    const deleted = writeChecked(withSteps(main.steps.slice(1)), profile(), {
      home: join(home, "b"),
      workspace: WORKSPACE,
    });
    expect(requestsIn(deleted.paths[0] ?? "")).toBe(0);
  });
});

test("an attachment the harness rendered as blocks keeps a block that is not text while the step is unchanged, and refuses a part that is not text when the step gains one", async () => {
  const INSTRUCTIONS_ROW = "00000000-0000-4000-8000-000000000004";
  const image = {
    type: "image",
    source: { type: "base64", media_type: "image/png", data: "aGVsbG8=" },
  };
  const withImageBlock = rowsOf<{ uuid?: string; rendered?: { content: unknown[] }[] }>(
    FULL_SESSION,
  ).map((row) =>
    row.uuid === INSTRUCTIONS_ROW
      ? { ...row, rendered: [{ content: [...(row.rendered?.[0]?.content ?? []), image] }] }
      : row,
  );
  await withScratch((home) => {
    const file = join(home, "derived", relative(FULL_HOME, FULL_SESSION));
    writeRows(file, withImageBlock as StoreRow[]);
    const derived = readSession(file);
    const instructions = derived.trajectory.trajectories[0]?.steps[3];
    expect((instructions?.content ?? []).map((part) => part.type)).toEqual(["text", "image"]);
    const kept = writeChecked(derived, profile(), {
      home: join(home, "kept"),
      workspace: WORKSPACE,
    });
    const row = (rows: readonly { uuid?: string }[]) =>
      rows.find((row) => row.uuid === INSTRUCTIONS_ROW);
    expect(row(rowsOf(kept.paths[0] ?? ""))).toEqual(row(withImageBlock));

    const read = readSession(FULL_SESSION);
    const [main] = read.trajectory.trajectories;
    const [digest] = read.blobs.keys();
    if (main === undefined || digest === undefined) throw new Error("no main trajectory or blob");

    const part = {
      type: "image" as const,
      source: { media_type: "image/png", digest, size_bytes: read.blobs.get(digest)?.length ?? 0 },
    };
    const gained = {
      ...read,
      trajectory: {
        ...read.trajectory,
        trajectories: [
          {
            ...main,
            steps: main.steps.map((step, at) =>
              at === 3 ? { ...step, content: [...(step.content ?? []), part] } : step,
            ),
          },
        ],
      },
    };
    expect(() =>
      writeSession(gained, profile(), { home: join(home, "gained"), workspace: WORKSPACE }),
    ).toThrow(
      /the instructions attachment renders text only and cannot take a part that is not text/,
    );
  });
});

test("a two-call response rendered anew keeps each recorded row's own fields with its call, gives a new block the response's fields only, and sources each result from the row that holds its call", async () => {
  const read = readSession(FULL_SESSION);
  const [main, side] = read.trajectory.trajectories;
  if (main === undefined || side === undefined) throw new Error("no sidechain");

  const edited = (change: (step: Step) => Step) => ({
    ...read,
    trajectory: {
      ...read.trajectory,
      trajectories: [
        main,
        { ...side, steps: side.steps.map((step, at) => (at === 3 ? change(step) : step)) },
      ],
    },
  });
  interface SideRow {
    type: string;
    uuid?: string;
    sourceToolAssistantUUID?: string;
    toolInputStreamMs?: number;
    message?: { id?: string; content?: { type: string; id?: string; tool_use_id?: string }[] };
  }
  const sidechainOf = (paths: readonly string[]) =>
    rowsOf<SideRow>(paths.find((path) => /subagents\/agent-[^/]+\.jsonl$/.test(path)) ?? "");
  const blocksIn = (rows: readonly SideRow[]) =>
    rows
      .filter((row) => row.message?.id === "msg_102")
      .map((row) => [
        row.message?.content?.[0]?.id ?? row.message?.content?.[0]?.type,
        row.toolInputStreamMs,
      ]);
  const sourcesIn = (rows: readonly SideRow[]) =>
    rows
      .filter((row) => row.message?.content?.[0]?.type === "tool_result")
      .map((row) => [
        row.message?.content?.[0]?.tool_use_id,
        rows.find((holder) => holder.uuid === row.sourceToolAssistantUUID)?.message?.content?.[0]
          ?.id,
      ]);
  const swapped = (id: string) => ({ toolu_201: "toolu_202", toolu_202: "toolu_201" })[id] ?? id;
  await withScratch((home) => {
    const reversed = writeChecked(
      edited((step) => ({ ...step, content: [...(step.content ?? [])].reverse() })),
      profile(),
      { home: join(home, "reversed"), workspace: WORKSPACE },
    );
    expect(blocksIn(sidechainOf(reversed.paths))).toEqual([
      ["toolu_202", 9],
      ["toolu_201", 1],
    ]);

    const appended = writeChecked(
      edited((step) => ({
        ...step,
        content: [...(step.content ?? []), { type: "text", text: "Both counted." }],
      })),
      profile(),
      { home: join(home, "appended"), workspace: WORKSPACE },
    );
    expect(blocksIn(sidechainOf(appended.paths))).toEqual([
      ["toolu_201", 1],
      ["toolu_202", 9],
      ["text", undefined],
    ]);

    const exchanged = writeChecked(
      edited((step) => ({
        ...step,
        content: (step.content ?? []).map((part) =>
          part.type === "action" ? { ...part, action_id: swapped(part.action_id) } : part,
        ),
        actions: (step.actions ?? []).map((action) => ({
          ...action,
          action_id: swapped(action.action_id),
        })),
      })),
      profile(),
      { home: join(home, "exchanged"), workspace: WORKSPACE },
    );
    expect(sourcesIn(sidechainOf(exchanged.paths))).toEqual([
      ["toolu_202", "toolu_202"],
      ["toolu_201", "toolu_201"],
    ]);
  });
});

test("a new block of a recorded response takes the response's fields only: a field the roster does not name stays with its call", async () => {
  const rows = rowsOf<StoreRow>(FULL_SIDECHAIN).map((row) =>
    (row.message as { content?: { id?: string }[] } | undefined)?.content?.[0]?.id === "toolu_201"
      ? { ...row, toolQueueMs: 5 }
      : row,
  );
  await withScratch((home) => {
    const read = readSession(derivedSession(join(home, "derived"), rows));
    const [main, side] = read.trajectory.trajectories;
    if (main === undefined || side === undefined) throw new Error("no sidechain");

    const appended = {
      ...read,
      trajectory: {
        ...read.trajectory,
        trajectories: [
          main,
          {
            ...side,
            steps: side.steps.map((step, at) =>
              at === 3
                ? {
                    ...step,
                    content: [...(step.content ?? []), { type: "text" as const, text: "Both." }],
                  }
                : step,
            ),
          },
        ],
      },
    };
    const written = writeChecked(appended, profile(), {
      home: join(home, "out"),
      workspace: WORKSPACE,
    });
    const fields = rowsOf<{
      message?: { id?: string; content?: { type: string; id?: string }[] };
      toolInputStreamMs?: number;
      toolQueueMs?: number;
    }>(sidechainPathOf(written.paths))
      .filter((row) => row.message?.id === "msg_102")
      .map((row) => [
        row.message?.content?.[0]?.id ?? row.message?.content?.[0]?.type,
        row.toolInputStreamMs,
        row.toolQueueMs,
      ]);
    expect(fields).toEqual([
      ["toolu_201", 1, 5],
      ["toolu_202", 9, undefined],
      ["text", undefined, undefined],
    ]);
  });
});

// Every order a response's rows can take in the file against their block order; the reader takes the step's times
// from the first and last rows of the file and the blocks by `apiBlockIndex`, so a writer that confused the two
// orders would swap the recorded times or the blocks.
test("a response's rows restore byte for byte, each with its own time, in every file order against the block order", async () => {
  interface ChainRow {
    type: string;
    uuid?: string;
    parentUuid?: string | null;
    timestamp?: string;
    apiBlockIndex?: number;
    toolInputStreamMs?: number;
    message?: { id?: string; model?: string; content?: unknown };
  }
  const rows = rowsOf<ChainRow>(FULL_SIDECHAIN);
  const at = rows.findIndex((row) => row.message?.id === "msg_102");
  const [one, two] = rows.slice(at, at + 2);
  const closing = rows.at(-1);
  if (one === undefined || two === undefined || closing?.message?.id !== "msg_103") {
    throw new Error("no two-call response followed by a closing one");
  }

  const { toolInputStreamMs: _measured, ...untimed } = one;
  const response: ChainRow[] = [
    {
      ...untimed,
      uuid: "00000000-0000-4000-8000-000000000109",
      message: { ...one.message, content: [{ type: "text", text: "Counting." }] },
      apiBlockIndex: 0,
      timestamp: "2026-03-04T09:00:08.000Z",
    },
    { ...one, apiBlockIndex: 1, timestamp: "2026-03-04T09:00:08.100Z" },
    { ...two, apiBlockIndex: 2, timestamp: "2026-03-04T09:00:08.200Z" },
  ];
  // The unanswered response: its last file row carries the step's end time, wherever its block index sits.
  const unanswered: ChainRow[] = ["One line,", " twelve", " bytes."].map((text, position) => ({
    ...closing,
    ...(position === 0 ? {} : { uuid: `00000000-0000-4000-8000-00000000011${position}` }),
    message: { ...closing.message, content: [{ type: "text", text }] },
    apiBlockIndex: position,
    timestamp: `2026-03-04T09:00:10.${position}00Z`,
  }));
  const timedModels = (file: readonly ChainRow[]) =>
    file
      .filter((row) => row.message?.id === "msg_102" || row.message?.id === "msg_103")
      .map((row) => [row.uuid, row.timestamp, row.message?.model]);
  await withScratch((home) => {
    permutations([0, 1, 2]).forEach((order, index) => {
      const pick = (rows: readonly ChainRow[]) =>
        order.map((position) => rows[position] as ChainRow);
      const file = chained([
        ...rows.slice(0, at),
        ...pick(response),
        ...rows.slice(at + 2, -1),
        ...pick(unanswered),
      ]);
      const main = derivedSession(join(home, `derived-${index}`), file as StoreRow[]);
      const sidechain = join(join(home, `derived-${index}`), relative(FULL_HOME, FULL_SIDECHAIN));
      const read = readSession(main);
      const written = writeChecked(read, profile(), {
        home: join(home, `out-${index}`),
        workspace: WORKSPACE,
      });
      const writtenSidechain = sidechainPathOf(written.paths);
      expect(readFileSync(writtenSidechain, "utf8")).toBe(readFileSync(sidechain, "utf8"));

      const [, side] = read.trajectory.trajectories;
      if (side === undefined) throw new Error("no sidechain");

      const renamed = writeChecked(
        {
          ...read,
          trajectory: {
            ...read.trajectory,
            trajectories: [
              read.trajectory.trajectories[0] as (typeof read.trajectory.trajectories)[number],
              {
                ...side,
                steps: side.steps.map((step, position) =>
                  position === 3 || position === 4
                    ? { ...step, model: { name: "other-model" } }
                    : step,
                ),
              },
            ],
          },
        },
        profile(),
        { home: join(home, `renamed-${index}`), workspace: WORKSPACE },
      );
      const renamedSidechain = sidechainPathOf(renamed.paths);
      expect(timedModels(rowsOf<ChainRow>(renamedSidechain))).toEqual(
        timedModels(file).map(([uuid, time]) => [uuid, time, "other-model"]),
      );
    });
  });
});
