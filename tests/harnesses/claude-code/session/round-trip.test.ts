// Both round trips the writer must hold: a session this store wrote comes back byte for byte, sidechain included
// and its meta file as the same JSON, and a document from another harness survives a pass through the store with only the namespace added.
// A writer that reordered rows, dropped a side row, or re-spelled a block would pass every other test.

import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { basename, join, relative, resolve } from "node:path";
import { deleteIn, setIn, updateIn } from "@thi.ng/paths";
import { omit } from "es-toolkit";
import permutations from "just-permutations";
import { markedStep, UnwritableDocumentError } from "../../../../src/atif/document/model.ts";
import type {
  Action,
  AtifTrajectory,
  ContentPart,
  MediaPart,
  Step,
  TrajectoryWithSteps,
} from "../../../../src/atif/document/records.ts";
import { VERBATIM_EXTENSION_NAMESPACE } from "../../../../src/atif/document/records.ts";
import {
  type ApiRequestRow,
  type Block,
  COMPACT_BOUNDARY,
  isChainKind,
  isChainRow,
  type Row,
  type StoreRow,
} from "../../../../src/harnesses/claude-code/harness/records.ts";
import { deriveRequest } from "../../../../src/harnesses/claude-code/request/derive.ts";
import { readSession } from "../../../../src/harnesses/claude-code/session/read.ts";
import { mainFileRows, writeRows } from "../../../../src/harnesses/claude-code/session/write.ts";
import { lastRowEffort } from "../../../../src/harnesses/claude-code/store/rows.ts";
import { unsupportedFields } from "../../../../src/harnesses/claude-code/walk/walk.ts";
import type {
  Placement,
  SessionDocument,
} from "../../../../src/harnesses/contract/records/records.ts";
import { withoutFields } from "../../../../src/harnesses/contract/walk/paths.ts";
import type { Profile } from "../../../../src/profile/store/records.ts";
import { anthropic } from "../../../../src/request/anthropic.ts";
import { isJsonObject, type JsonObject, type JsonValue } from "../../../../src/shared/json.ts";
import { asWritten } from "../../../helpers/contract/derived.ts";
import { expectOnePass } from "../../../helpers/contract/one-pass.ts";
import { ownProfile } from "../../../helpers/profile/fixtures.ts";
import { metaPathOf } from "../../../helpers/sessions/claude_code.ts";
import { planted, withoutNamespace } from "../../census/record-contract.ts";
import {
  AGENT_ID,
  COMPACTED_HOME,
  COMPACTED_SESSION,
  chained,
  FORKED_SESSION,
  FULL_HOME,
  FULL_SESSION,
  FULL_SIDECHAIN,
  fixtureValues,
  foreignDocument,
  fullHomeWith,
  MIXED_STRINGS_SESSION,
  OWN_ROWS_HOME,
  OWN_ROWS_SESSION,
  oneBlockResponses,
  ownRowsWithResultOpener,
  PER_TURN_CONTROL_SESSION,
  profile,
  profileWithControl,
  rowsOf,
  SESSION_ID,
  SEVERAL_BLOCK_HOME,
  SEVERAL_BLOCK_SESSION,
  SEVERAL_BLOCK_SIDECHAIN,
  sidechainPathOf,
  TRAILING_TEXT_SESSION,
  UNLINKED_SESSION,
  UNLINKED_SIDECHAINS,
  WORKSPACE,
  withResultRow,
  withScratch,
  withTextAfterResult,
  writeChecked,
  writeUnder,
} from "../harness/fixtures.ts";
import {
  expectRefusal,
  fixture,
  type Refusal,
  withPart,
  withStep,
} from "../harness/refusal-cases.ts";

function stepsOf(document: AtifTrajectory): Step[] {
  return withoutNamespace([...(document.trajectories[0]?.steps ?? [])], ["steps"]);
}

// A file's rows less the identities the writer mints: a chain row's uuid, its link, and a result's source.
function unidentified(rows: readonly StoreRow[]): Record<string, unknown>[] {
  return rows.map((row) =>
    isChainKind(row.type) ? omit(row, ["uuid", "parentUuid", "sourceToolAssistantUUID"]) : row,
  );
}

// The control a 5-5 string's build shows on its system message, at the string's default.
const CONTROL = { effort: "medium" };

/** A response row's two effort fields as one shape sets them, and the effort the rows then record: none where the harness falls back to its default. */
interface EffortShape {
  readonly name: string;
  readonly row: (row: StoreRow) => StoreRow;
  readonly records: string | undefined;
}

// The per-turn effort as the harness reads it back from a response's rows, measured on 2.1.353 under
// claude-sonnet-5-5 (default medium): the row's `perTurnEffort` where it carries the key, a null one recording none,
// else its `effort`. Rows at high with no `perTurnEffort` drew high at the first message's control, low beside high
// drew low, null beside high drew the default. The full fixture's response rows carry `effort: high` and no
// `perTurnEffort`.
const EFFORT_SHAPES: readonly EffortShape[] = [
  { name: "effort high alone", row: (row) => row, records: "high" },
  {
    name: "perTurnEffort low beside effort high",
    row: (row) => ({ ...row, perTurnEffort: "low" }),
    records: "low",
  },
  {
    name: "perTurnEffort low alone",
    row: (row) => ({ ...(omit(row, ["effort"]) as StoreRow), perTurnEffort: "low" }),
    records: "low",
  },
  {
    name: "perTurnEffort null beside effort high",
    row: (row) => ({ ...row, perTurnEffort: null }),
    records: undefined,
  },
];

// What the store cannot keep of a foreign document: the agent's identity becomes this harness's.
function asThisStoreKeepsIt(document: AtifTrajectory): AtifTrajectory {
  return updateIn(document, ["trajectories", 0, "trajectory", "agent"], (agent) => ({
    ...agent,
    name: "claude-code",
    version: "2.1.358",
  }));
}

// The value as read with every agentId its rows carry set to `id`, as the rows of a sidechain of that id carry it.
function reidentified<T>(value: T, id: string): T {
  if (Array.isArray(value)) return value.map((item) => reidentified(item, id)) as T;
  if (typeof value !== "object" || value === null) return value;

  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      key === "agentId" ? id : reidentified(item, id),
    ]),
  ) as T;
}

function withMainSteps(
  document: SessionDocument,
  edit: (steps: readonly Step[]) => readonly Step[],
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

test("to(from(s)) writes the session, its sidechain, and the sidechain's meta byte for byte", async () => {
  await withScratch(async (home) => {
    const written = await writeChecked(await readSession(FULL_SESSION), profile(), {
      home,
      userHome: home,
      workspace: WORKSPACE,
      tree: WORKSPACE,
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

// An unlinked meta names no call, so the writer has no link to name it from and writes it back byte for byte
// (GAPS `unlinked-sidechain`); a writer naming the Skill call, or writing no file, passes the full fixture's
// round trip above.
test("to(from(s)) writes a session with a teammate and a forked-skill sidechain back byte for byte, their meta files naming no call", async () => {
  await withScratch(async (home) => {
    const written = await writeChecked(await readSession(UNLINKED_SESSION), profile(), {
      home,
      userHome: home,
      workspace: WORKSPACE,
      tree: WORKSPACE,
    });
    const writtenNamed = (name: string) =>
      readFileSync(written.paths.find((path) => path.endsWith(name)) ?? "", "utf8");
    expect(written.paths).toHaveLength(5);
    expect(readFileSync(written.paths[0] ?? "", "utf8")).toBe(
      readFileSync(UNLINKED_SESSION, "utf8"),
    );
    for (const sidechain of UNLINKED_SIDECHAINS) {
      const meta = metaPathOf(sidechain);
      expect(writtenNamed(basename(sidechain)), sidechain).toBe(readFileSync(sidechain, "utf8"));
      expect(writtenNamed(basename(meta)), meta).toBe(readFileSync(meta, "utf8"));
    }
  });
});

// The latest stamp among the steps can sit on a row before the file's final chain row (measured on 2.1.353: a manual
// compaction's command stdout row, written ahead of the attachments that follow it).
// `to` and `request` hold the written file's session end and rollups to that latest stamp.
// A header end taken from the final chain row sat before it and was refused there.
test("to(from(s)) on a session the harness compacted passes the derivation check as `to` reads the file and round-trips byte for byte, its end the stdout row's stamp and not the final chain row's; cut before the boundary it is the control", async () => {
  await withScratch(async (scratch) => {
    const rows = await rowsOf<Row>(COMPACTED_SESSION);
    const chain = rows.filter(isChainRow);
    const stdout = chain.find(
      (row) =>
        row.type === "user" &&
        typeof row.message.content === "string" &&
        row.message.content.startsWith("<local-command-stdout>"),
    );
    const final = chain.at(-1);
    if (stdout === undefined || final === undefined) {
      throw new Error("the fixture has no stdout row");
    }
    expect(
      stdout.timestamp > final.timestamp,
      "the stdout row is stamped after the final chain row",
    ).toBe(true);

    const boundary = rows.findIndex(
      (row) => row.type === "system" && row.subtype === COMPACT_BOUNDARY,
    );
    if (boundary === -1) throw new Error("the fixture has no compaction boundary");
    const before = rows.slice(0, boundary);
    const control = join(scratch, "control", relative(COMPACTED_HOME, COMPACTED_SESSION));
    writeRows(control, before);

    const cases = [
      ["compacted", COMPACTED_SESSION, stdout.timestamp],
      ["control", control, before.filter(isChainRow).at(-1)?.timestamp],
    ] as const;
    for (const [name, path, end] of cases) {
      const { trajectory, blobs } = await readSession(path);
      const written = asWritten(trajectory);

      expect(written.trajectories[0]?.trajectory.end_time, name).toBe(end);
      expect(written.sessions[0]?.session.end_time, name).toBe(end);
      expect(unsupportedFields(written, WORKSPACE, blobs), name).toEqual([]);
      const files = await writeChecked({ trajectory: written, blobs }, profile(), {
        home: join(scratch, name, "home"),
        userHome: join(scratch, name, "home"),
        workspace: WORKSPACE,
        tree: WORKSPACE,
      });
      expect(readFileSync(files.paths[0] ?? "", "utf8"), name).toBe(readFileSync(path, "utf8"));
    }
  });
});

// A session whose every response has its rows asks the writer for no exemplar, so a profile without an assistant
// exemplar restores it as any profile does; the exemplar is read only where a response has no row of its own.
test("to(from(s)) under a profile without an assistant exemplar still writes a session whose responses all keep their rows byte for byte", async () => {
  await withScratch(async (home) => {
    const exemplars = omit(profile().exemplars, ["assistant"]);
    const written = await writeChecked(
      await readSession(FULL_SESSION),
      { ...profile(), exemplars },
      {
        home,
        userHome: home,
        workspace: WORKSPACE,
        tree: WORKSPACE,
      },
    );
    expect(readFileSync(written.paths[0] ?? "", "utf8")).toBe(readFileSync(FULL_SESSION, "utf8"));
  });
});

// The structured copy each written result row carries, by the call it answers.
function resultCopies(rows: readonly Row[]): Map<unknown, unknown> {
  return new Map(
    rows.flatMap((row) => {
      if (row.type !== "user" || typeof row.message.content === "string") return [];

      const [block] = row.message.content;

      return block?.type === "tool_result" ? [[block.tool_use_id, row.toolUseResult]] : [];
    }),
  );
}

// A several-block row, a response's or a result's, is the harness's own write under a path no probe drives. A
// response renders one row per block, as it writes any response whose blocks changed (GAPS several-block-row,
// lost-block-rows); a result row writes back whole, its results over their recorded blocks and the turn after
// them in the row (GAPS several-block-result-row). So the written rows are the fixture's with the responses alone
// split, but for the identities the writer mints.
test("to(from(s)) of a session holding several-block rows writes a response's blocks one row apiece and a result row whole, and reads back as read", async () => {
  const read = await readSession(SEVERAL_BLOCK_SESSION);
  await withScratch(async (home) => {
    const written = await writeChecked(read, profile(), {
      home: join(home, "written"),
      userHome: join(home, "written"),
      workspace: WORKSPACE,
      tree: WORKSPACE,
    });
    expect(unidentified(await rowsOf<Row>(written.paths[0] ?? ""))).toEqual(
      unidentified(oneBlockResponses(await rowsOf<Row>(SEVERAL_BLOCK_SESSION))),
    );
    expect(unidentified(await rowsOf<Row>(sidechainPathOf(written.paths)))).toEqual(
      unidentified(oneBlockResponses(await rowsOf<Row>(SEVERAL_BLOCK_SIDECHAIN))),
    );
    const back = await readSession(written.paths[0] ?? "");
    expect(withoutNamespace(back.trajectory)).toEqual(withoutNamespace(read.trajectory));
  });
});

// A result row's text reads as the turn after it and writes back into the row, under the row's identity, so the
// file comes back byte for byte and the boundary that preserved the row still names every block of it.
test("to(from(s)) of a session whose boundary preserves a result row with a text after it writes the file byte for byte, and reads back as read", async () => {
  const rows = await withTextAfterResult("toolu_004", "Keep this instruction.");
  await withScratch(async (home) => {
    const given = await fullHomeWith(join(home, "given"), "main", rows);
    const read = await readSession(given);
    expect(unsupportedFields(read.trajectory, WORKSPACE, read.blobs)).toEqual([]);

    const written = await writeChecked(read, profile(), {
      home: join(home, "written"),
      userHome: join(home, "written"),
      workspace: WORKSPACE,
      tree: WORKSPACE,
    });
    expect(readFileSync(written.paths[0] ?? "", "utf8")).toBe(readFileSync(given, "utf8"));
    const back = await readSession(written.paths[0] ?? "");
    expect(withoutNamespace(back.trajectory)).toEqual(withoutNamespace(read.trajectory));
  });
});

// The Messages API lets a result leave its content out; the record keeps the block without its content, so the
// writer spells an empty output as the block did: the file comes back byte for byte, the request index's entry
// for the row with it, and the harness's structured copy stands, since the results hash as recorded.
test("a result whose content the harness left out writes back without one, byte for byte, the request index entry standing", async () => {
  const rows = await withResultRow("toolu_004", (row) => {
    const [result] = row.message.content as readonly JsonObject[];
    const contentless = result === undefined ? {} : omit(result, ["content"]);

    return { ...row, message: { role: "user", content: [contentless] } } as unknown as typeof row;
  });
  await withScratch(async (home) => {
    const given = await fullHomeWith(join(home, "given"), "main", rows);
    const read = await readSession(given);
    expect(unsupportedFields(read.trajectory, WORKSPACE, read.blobs)).toEqual([]);

    const written = await writeChecked(read, profile(), {
      home: join(home, "written"),
      userHome: join(home, "written"),
      workspace: WORKSPACE,
      tree: WORKSPACE,
    });
    expect(readFileSync(written.paths[0] ?? "", "utf8")).toBe(readFileSync(given, "utf8"));
    const back = await readSession(written.paths[0] ?? "");
    expect(withoutNamespace(back.trajectory)).toEqual(withoutNamespace(read.trajectory));
  });
});

// Two result rows of one response, each with a text after its result, read as two turns in a row, each the tail
// of its own row; the first turn takes its row alone, so the second still names an open one, and both write back.
test("to(from(s)) of a response answered by two result rows each with a text after its result writes both rows back as they were", async () => {
  const rows = (await rowsOf<Row>(SEVERAL_BLOCK_SESSION)).flatMap((row): Row[] => {
    if (row.type !== "user" || typeof row.message.content === "string") return [row];

    const [first, second] = row.message.content;
    if (first?.tool_use_id !== "toolu_401" || second === undefined) return [row];

    const texted = (block: Block, text: string) => [block, { type: "text", text }];

    return [
      { ...row, message: { role: "user", content: texted(first, "After the first.") } },
      {
        ...row,
        uuid: `${row.uuid}-1`,
        parentUuid: row.uuid,
        message: { role: "user", content: texted(second, "After the second.") },
      },
    ];
  });
  await withScratch(async (home) => {
    const given = join(home, "given", relative(SEVERAL_BLOCK_HOME, SEVERAL_BLOCK_SESSION));
    await writeRows(given, rows);
    const read = await readSession(given);
    expect(read.trajectory.trajectories[0]?.steps.map((step) => step.source)).toEqual([
      "user",
      "agent",
      "user",
      "user",
      "agent",
      "user",
      "agent",
    ]);
    expect(unsupportedFields(read.trajectory, WORKSPACE, read.blobs)).toEqual([]);

    const written = await writeChecked(read, profile(), {
      home: join(home, "written"),
      userHome: join(home, "written"),
      workspace: WORKSPACE,
      tree: WORKSPACE,
    });
    const back = await rowsOf<Row>(written.paths[0] ?? "");
    const results = (file: readonly Row[]) =>
      file.filter((row) => row.type === "user" && typeof row.message.content !== "string");
    expect(results(back).map((row) => row.message)).toEqual(
      results(rows).map((row) => row.message),
    );
  });
});

// The harness's own assistant rows and the attachment rows with the nested flag (GAPS synthetic-row,
// attachment-meta) are restored whole: a synthetic row around the text its step carries, flag and model as read.
test("to(from(s)) of the own-rows session writes it byte for byte, and a synthetic row's text edited writes into its row with its flag and model standing", async () => {
  const read = await readSession(OWN_ROWS_SESSION);
  await withScratch(async (home) => {
    const same = await writeChecked(read, profile(), {
      home: join(home, "same"),
      userHome: join(home, "same"),
      workspace: WORKSPACE,
      tree: WORKSPACE,
    });
    expect(same.paths).toHaveLength(1);
    expect(readFileSync(same.paths[0] ?? "", "utf8")).toBe(readFileSync(OWN_ROWS_SESSION, "utf8"));

    const text = "API Error: 529 overloaded";
    const edited = withStep(read, 3, (step) => withPart(step, 0, (part) => ({ ...part, text })));
    const written = await writeChecked(edited, profile(), {
      home: join(home, "edited"),
      userHome: join(home, "edited"),
      workspace: WORKSPACE,
      tree: WORKSPACE,
    });
    const rows = await rowsOf<JsonObject>(written.paths[0] ?? "");
    const given = await rowsOf<JsonObject>(OWN_ROWS_SESSION);
    const error = given[3] as JsonObject;
    expect(rows[3]).toEqual({
      ...error,
      message: { ...(error.message as JsonObject), content: [{ type: "text", text }] },
    });
    expect(rows.filter((_row, index) => index !== 3)).toEqual(
      given.filter((_row, index) => index !== 3),
    );
    const back = await readSession(written.paths[0] ?? "");
    expect(withoutNamespace(back.trajectory)).toEqual(withoutNamespace(edited.trajectory));
  });
});

// A real response row carrying the flag as false is the model's own, so its record stands and the row writes back.
test("a response row flagged isApiErrorMessage false is the model's response: read as an agent step, its record stands, and the row writes back as read", async () => {
  const rows = (await rowsOf<StoreRow>(OWN_ROWS_SESSION)).map((row) =>
    row.uuid === "00000000-0000-4000-8000-000000000502"
      ? { ...row, isApiErrorMessage: false }
      : row,
  );
  await withScratch(async (home) => {
    const given = join(home, "given", relative(OWN_ROWS_HOME, OWN_ROWS_SESSION));
    await writeRows(given, rows);
    const read = await readSession(given);
    expect(read.trajectory.trajectories[0]?.steps[1]?.source).toBe("agent");
    expect(unsupportedFields(read.trajectory, WORKSPACE, read.blobs)).toEqual([]);
    const written = await writeChecked(read, profile(), {
      home: join(home, "written"),
      userHome: join(home, "written"),
      workspace: WORKSPACE,
      tree: WORKSPACE,
    });
    expect(readFileSync(written.paths[0] ?? "", "utf8")).toBe(readFileSync(given, "utf8"));
  });
});

test("from(to(x)) for a document from another harness refuses a session title planted on it by its path, no row holding one, and as given comes back whole under this harness's identity, plus the namespace", async () => {
  const foreign = foreignDocument();
  // A session record's title has no row of this plug-in's: refused by its path, never dropped in silence.
  const titled = setIn(foreign, ["trajectory", "sessions", 0, "session", "title"], "A title");
  await withScratch(async (home) => {
    await expectRefusal(
      "a planted session title",
      titled,
      () =>
        writeChecked(titled, profile(), {
          home,
          userHome: home,
          workspace: WORKSPACE,
          tree: WORKSPACE,
        }),
      { refused: ["sessions[0].session.title"], walked: ["sessions[0].session.title"] },
    );
    const written = await writeChecked(foreign, profile(), {
      home,
      userHome: home,
      workspace: WORKSPACE,
      tree: WORKSPACE,
    });
    const back = (await readSession(written.paths[0] ?? "")).trajectory;
    expect(written.sessionId).toBe("22222222-2222-4222-8222-222222222222");
    expect(withoutNamespace(back)).toEqual(asThisStoreKeepsIt(foreign.trajectory));
    for (const step of back.trajectories[0]?.steps ?? []) {
      expect(step.extensions?.[VERBATIM_EXTENSION_NAMESPACE]).toBeDefined();
    }
  });
});

// A caller writing ATIF from the spec alone may name no call's place: ATIF appends such a call's marker to the
// content, the writer lays the call there, and the reader gives the marker back there (GAPS atif-fields, the filled
// bullet); a call listed before one a marker names would come back reordered, so the calls go with their markers.
test("a call no part names is laid after the content and reads back with its marker there, in the calls' order; listed before a call a marker names, the calls go with their markers", async () => {
  const foreign = foreignDocument();
  const call = (id: string, end: string): Action => ({
    action_id: id,
    name: "Bash",
    arguments: { command: "pwd" },
    output: [{ type: "text", text: "/home/example/project\n" }],
    end_time: end,
  });
  const calls = [call("call_a", "2026-03-04T10:00:11Z"), call("call_b", "2026-03-04T10:00:12Z")];
  const text: ContentPart = { type: "text", text: "Checking both." };
  const marker = (id: string): ContentPart => ({ type: "action", action_id: id });
  const appended = (content: ContentPart[] | undefined): SessionDocument => {
    const [main, ...rest] = foreign.trajectory.trajectories;
    if (main === undefined) throw new Error("no main trajectory");

    const step: Step = {
      source: "agent",
      start_time: "2026-03-04T10:00:10Z",
      end_time: "2026-03-04T10:00:12Z",
      model: { name: "example-model" },
      stop_reason: "tools",
      metrics: { input_tokens: 10, output_tokens: 3, response_id: "msg_f004" },
      ...(content === undefined ? {} : { content }),
      actions: calls,
    };

    return {
      ...foreign,
      trajectory: {
        ...foreign.trajectory,
        trajectories: [{ ...main, steps: [...main.steps, step] }, ...rest],
      },
    };
  };
  await withScratch(async (home) => {
    for (const [index, content] of [[text], [text, marker("call_a")], undefined].entries()) {
      const document = appended(content);
      const written = await writeChecked(document, profile(), {
        home: join(home, String(index)),
        userHome: join(home, String(index)),
        workspace: WORKSPACE,
        tree: WORKSPACE,
      });
      const back = stepsOf((await readSession(written.paths[0] ?? "")).trajectory);
      expect(
        back.at(-1)?.content?.map((part) => (part.type === "action" ? part.action_id : part.type)),
      ).toEqual(content === undefined ? ["call_a", "call_b"] : ["text", "call_a", "call_b"]);
      expect(back).toEqual(stepsOf(document.trajectory).map(markedStep));
    }
    // An empty list the row cannot tell from none is refused, as the other writers refuse it; dropped, the calls
    // take their markers as with no content at all (the control above).
    const emptied = appended([]);
    await expectRefusal(
      "an empty content list",
      emptied,
      () =>
        writeChecked(emptied, profile(), {
          home: join(home, "empty"),
          userHome: join(home, "empty"),
          workspace: WORKSPACE,
          tree: WORKSPACE,
        }),
      { refused: ["steps[6].content"], walked: ["steps[6].content"] },
    );
    const reversed = appended([text, marker("call_b")]);
    await expectRefusal(
      "a text before the second marker",
      reversed,
      () =>
        writeChecked(reversed, profile(), {
          home: join(home, "reversed"),
          userHome: join(home, "reversed"),
          workspace: WORKSPACE,
          tree: WORKSPACE,
        }),
      {
        refused: new Set(["steps[6].actions", "steps[6].content[1]", "steps[6].end_time"]),
        walked: ["steps[6].actions", "steps[6].content[1]", "steps[6].end_time"],
      },
    );
  });
});

test("a part appended after a read, a call added to a read response, and edited fields are written from the ATIF", async () => {
  const read = await readSession(FULL_SESSION);
  const [main] = read.trajectory.trajectories;
  if (main === undefined) throw new Error("no main trajectory");

  const steps = main.steps.map((step, index) => {
    if (index === 6) {
      return {
        ...step,
        model: { name: "edited-model" },
        stop_reason: "tools",
        metrics: { ...step.metrics, input_tokens: 999, output_tokens: 77 },
        content: [
          ...(step.content ?? []),
          { type: "text" as const, text: "Appended after the read." },
          { type: "action" as const, action_id: "toolu_added" },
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
  await withScratch(async (home) => {
    const written = await writeChecked(document, profile(), {
      home,
      userHome: home,
      workspace: WORKSPACE,
      tree: WORKSPACE,
    });
    const back = (await readSession(written.paths[0] ?? "")).trajectory.trajectories[0];
    const agent = back?.steps[6];
    expect(agent).toMatchObject({ model: { name: "edited-model" }, stop_reason: "tools" });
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
  // No response is left to carry the agent's model, so the document names none.
  const agent = omit(main.trajectory.agent, ["model"]);
  const document = {
    ...foreign,
    trajectory: {
      ...foreign.trajectory,
      trajectories: [
        {
          ...main,
          trajectory: { ...main.trajectory, agent },
          steps: [main.steps[0] ?? note, note],
        },
      ],
    },
  };
  await withScratch(async (home) => {
    const written = await writeChecked(document, profile(), {
      home,
      userHome: home,
      workspace: WORKSPACE,
      tree: WORKSPACE,
    });
    const rows = await rowsOf<{ type: string; isMeta?: boolean }>(written.paths[0] ?? "");
    expect(rows.map((row) => [row.type, row.isMeta ?? false])).toEqual([
      ["user", false],
      ["user", true],
    ]);
    expect(stepsOf((await readSession(written.paths[0] ?? "")).trajectory)[1]).toEqual(note);
  });
});

// The reader folds a result into its call by the call's id, so a parallel call's result rows read the same hung
// from their own call's rows (the harness's shape, GAPS store-fields) or each from the chain row before it (the
// shape this store once wrote); `to` writes the harness's, so the other comes back relinked and otherwise byte for
// byte.
test("a parallel call's result rows read the same hung from their call's rows or from the row before each, and both write the harness's links", async () => {
  const sideSteps = (document: SessionDocument): Step[] =>
    withoutNamespace([...(document.trajectory.trajectories[1]?.steps ?? [])], ["steps"]);
  const given = await rowsOf<Row>(FULL_SIDECHAIN);
  const isResult = (row: Row): boolean =>
    row.type === "user" &&
    typeof row.message.content !== "string" &&
    row.message.content[0]?.type === "tool_result";
  const linear = given.map((row, index) =>
    isResult(row) ? { ...row, parentUuid: given[index - 1]?.uuid ?? null } : row,
  );
  expect(linear.filter((row, index) => row !== given[index])).toHaveLength(2);

  await withScratch(async (home) => {
    const read = await readSession(await fullHomeWith(join(home, "linear"), "sidechain", linear));
    expect(sideSteps(read)).toEqual(sideSteps(await readSession(FULL_SESSION)));

    const written = await writeChecked(read, profile(), {
      home: join(home, "out"),
      userHome: join(home, "out"),
      workspace: WORKSPACE,
      tree: WORKSPACE,
    });
    expect(readFileSync(sidechainPathOf(written.paths), "utf8")).toBe(
      readFileSync(FULL_SIDECHAIN, "utf8"),
    );
  });
});

// A synthesized session links as the harness links a file it writes (GAPS store-fields): a result row hangs from
// the row holding its call, the row its source names, and every other chain row from the chain row before it.
test("a synthesized session links every chain row to the one before it, a result row to its call's row, a boundary by its logical parent, under the new session id", async () => {
  const foreign = foreignDocument();
  await withScratch(async (home) => {
    const written = await writeChecked(foreign, profile(), {
      home,
      userHome: home,
      workspace: WORKSPACE,
      tree: WORKSPACE,
    });
    const rows = await rowsOf<{
      uuid: string;
      parentUuid: string | null;
      logicalParentUuid?: string;
      sourceToolAssistantUUID?: string;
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
      } else if (row.sourceToolAssistantUUID === undefined) {
        expect(row.parentUuid).toBe(rows[index - 1]?.uuid ?? "");
      } else {
        expect(row.parentUuid).toBe(row.sourceToolAssistantUUID);
      }
    }
    expect(rows.filter((row) => row.sourceToolAssistantUUID !== undefined)).toHaveLength(2);
  });
});

test("a step with no rows of its own needs the profile's exemplar of its kind, named in the refusal", async () => {
  const foreign = foreignDocument();
  const bare = { ...profile(), exemplars: {} };
  await withScratch(async (home) => {
    await expect(
      writeChecked(foreign, bare, { home, userHome: home, workspace: WORKSPACE, tree: WORKSPACE }),
    ).rejects.toMatchObject({ name: "MissingExemplarError", kind: "user" });
  });
});

test("two sidechains with one file name in different folders each write to their recorded path, under the id their rows carry", async () => {
  const read = await readSession(FULL_SESSION);
  const [main, sidechain] = read.trajectory.trajectories;
  if (main === undefined || sidechain === undefined)
    throw new Error("the fixture lost a trajectory");

  // A recorded sidechain without a meta file reads with no parent links, and gets no meta file back.
  const unlinked = omit(sidechain.trajectory, ["parent_action_id", "parent_step_id"]);
  const sibling = (folder: string, id: string) =>
    reidentified(
      {
        ...sidechain,
        trajectory_id: id,
        trajectory: {
          ...unlinked,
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
      },
      id,
    );
  const document = {
    ...read,
    trajectory: {
      ...read.trajectory,
      trajectories: [main, sibling("a", "agent-a"), sibling("b", "agent-b")],
    },
  };
  await withScratch(async (home) => {
    const written = await writeChecked(document, profile(), {
      home,
      userHome: home,
      workspace: WORKSPACE,
      tree: WORKSPACE,
    });
    const files = written.paths.map((path) => path.slice(path.indexOf("/subagents/")));
    expect(files.slice(1)).toEqual([
      "/subagents/a/calls.jsonl.record",
      "/subagents/b/calls.jsonl.record",
    ]);
    expect(readFileSync(written.paths[1] ?? "", "utf8").replaceAll("agent-a", "agent-b")).toBe(
      readFileSync(written.paths[2] ?? "", "utf8"),
    );
    expect(
      (await readSession(written.paths[0] ?? "")).trajectory.trajectories.map(
        (trajectory) => trajectory.trajectory_id,
      ),
    ).toEqual([main.trajectory_id, "agent-a", "agent-b"]);
  });
});

test("a response with no rows of its own sits ahead of the results that kept their lines", async () => {
  const read = await readSession(FULL_SESSION);
  const [main] = read.trajectory.trajectories;
  if (main === undefined) throw new Error("no main trajectory");

  // The step's record carried the shape row, so the header fields it answered for go with it.
  const agent = omit(main.trajectory.agent, ["system_instructions", "tools"]);
  const fresh = withMainSteps(
    {
      ...read,
      trajectory: {
        ...read.trajectory,
        trajectories: [{ ...main, trajectory: { ...main.trajectory, agent } }],
      },
    },
    (steps) => updateIn(steps, [6], (step) => omit(step, ["extensions"])),
  );
  await withScratch(async (home) => {
    const written = await writeChecked(fresh, profile(), {
      home,
      userHome: home,
      workspace: WORKSPACE,
      tree: WORKSPACE,
    });
    const rows = await rowsOf<{
      type: string;
      message?: { id?: string; content?: { type: string }[] };
    }>(written.paths[0] ?? "");
    const call = rows.findLastIndex((row) => row.message?.id === "msg_001");
    const result = rows.findIndex((row) => row.message?.content?.[0]?.type === "tool_result");
    expect(call).toBeGreaterThan(-1);
    // The result's recorded row follows the response's rows, with its own side row before it.
    expect(rows.slice(call + 1, result + 1).map((row) => row.type)).toEqual(["tools-used", "user"]);
    const back = (await readSession(written.paths[0] ?? "")).trajectory.trajectories[0]?.steps[6];
    expect(back?.actions?.[0]?.end_time).toBe(
      fresh.trajectory.trajectories[0]?.steps[6]?.actions?.[0]?.end_time,
    );
  });
});

test("a recorded sidechain path that leaves the session folder, names the folder itself, sits outside subagents/, or lacks a transcript suffix is refused by the record's path; a relative home still takes a valid one", async () => {
  const read = await readSession(FULL_SESSION);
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
  await withScratch(async (home) => {
    for (const file of [
      `${main.trajectory_id}/../outside.jsonl`,
      "only-a-name.jsonl",
      `${main.trajectory_id}/notes/agent-x.jsonl`,
      `${main.trajectory_id}/subagents/agent-x.txt`,
    ]) {
      const misfiled = withFile(file);
      await expectRefusal(
        `a sidechain filed at ${file}`,
        misfiled,
        () =>
          writeUnder(misfiled, profile(), {
            home,
            userHome: home,
            workspace: WORKSPACE,
            tree: WORKSPACE,
          }),
        {
          refused: [`trajectories[1].extensions["${VERBATIM_EXTENSION_NAMESPACE}"].record`],
          walked: [`trajectories[1].extensions["${VERBATIM_EXTENSION_NAMESPACE}"].record`],
          within: [
            [`trajectories[1].extensions["${VERBATIM_EXTENSION_NAMESPACE}"].record`, "file"],
          ],
        },
      );
    }

    const relativeHome = relative(process.cwd(), home);
    const written = await writeChecked(
      withFile(`${main.trajectory_id}/subagents/agent-x.jsonl`),
      profile(),
      {
        home: relativeHome,
        userHome: relativeHome,
        workspace: WORKSPACE,
        tree: WORKSPACE,
      },
    );
    expect(written.paths[1]?.endsWith("/subagents/agent-x.jsonl")).toBe(true);
    expect(written.paths[1]?.startsWith(resolve(home))).toBe(true);
  });
});

test("a part removed from a read response and an answered call added to it are written from the parts", async () => {
  const read = await readSession(FULL_SESSION);
  const edited = withMainSteps(read, (steps) =>
    updateIn(steps, [6], (step) => {
      const [, action] = step.content ?? [];

      return {
        ...step,
        content: [
          ...(action === undefined ? [] : [action]),
          { type: "action" as const, action_id: "toolu_late" },
        ],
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
  await withScratch(async (home) => {
    const written = await writeChecked(edited, profile(), {
      home,
      userHome: home,
      workspace: WORKSPACE,
      tree: WORKSPACE,
    });
    const back = (await readSession(written.paths[0] ?? "")).trajectory.trajectories[0]?.steps[6];
    expect(back?.content?.map((part) => part.type)).toEqual(["action", "action"]);
    expect(back?.actions?.map((action) => [action.action_id, action.output?.length])).toEqual([
      ["toolu_001", 1],
      ["toolu_late", 1],
    ]);
  });
});

test("an edited text of a read attachment step is written back into its rendered fragments", async () => {
  const read = await readSession(FULL_SESSION);
  const edited = withMainSteps(read, (steps) =>
    updateIn(steps, [4, "content"], (content) => [
      {
        ...(content?.[0] as ContentPart),
        text: "<system-reminder>\nToday's date is 2026-03-05.\n</system-reminder>",
      },
    ]),
  );
  await withScratch(async (home) => {
    const written = await writeChecked(edited, profile(), {
      home,
      userHome: home,
      workspace: WORKSPACE,
      tree: WORKSPACE,
    });
    const rendered = (
      await rowsOf<{ attachment?: { type: string }; rendered?: unknown }>(written.paths[0] ?? "")
    ).find((row) => row.attachment?.type === "date")?.rendered;
    expect(rendered).toEqual([
      { content: "<system-reminder>\nToday's date is 2026-03-05.\n</system-reminder>" },
    ]);
    const back = (await readSession(written.paths[0] ?? "")).trajectory.trajectories[0]?.steps[4];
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
  await withScratch(async (home) => {
    const written = await writeChecked(unnamed, profile(), {
      home,
      userHome: home,
      workspace: WORKSPACE,
      tree: WORKSPACE,
    });
    const models = (
      await rowsOf<{
        type: string;
        message?: { model?: string };
        requestedModel?: string;
      }>(written.paths[0] ?? "")
    )
      .filter((row) => row.type === "assistant")
      .map((row) => [row.message?.model, row.requestedModel]);
    expect(models.length).toBeGreaterThan(0);
    for (const pair of models) expect(pair).toEqual(["example-model", "example-model"]);
  });
  const empty = withMainSteps(foreign, (steps) => [
    steps[0] ?? { source: "user" },
    { source: "agent", start_time: "2026-03-04T10:00:01Z", content: [] },
  ]);
  // The empty response names no model, so the trajectory's agrees with no response and goes with the step.
  await withScratch(async (home) => {
    await expectRefusal(
      "an empty response",
      empty,
      () =>
        writeChecked(empty, profile(), {
          home,
          userHome: home,
          workspace: WORKSPACE,
          tree: WORKSPACE,
        }),
      { refused: new Set(["agent.model", "steps[1]"]), walked: ["agent.model", "steps[1]"] },
    );
  });
});

test("a read session written for another workspace claims it on every row and files under its slug", async () => {
  const read = await readSession(FULL_SESSION);
  await withScratch(async (home) => {
    const written = await writeChecked(read, profile(), {
      home,
      userHome: home,
      workspace: "/home/example/other",
      tree: "/home/example/other",
    });
    expect(written.paths[0]).toContain("/projects/-home-example-other/");
    const rows = await rowsOf<{ cwd?: string }>(written.paths[0] ?? "");
    for (const row of rows) {
      if (row.cwd !== undefined) expect(row.cwd).toBe("/home/example/other");
    }
  });
});

// Every file's rows are built before the first is written: a sidechain refusal used to fire after the session file
// was already on disk, leaving a home with half a session in it. The reader takes a sidechain's parent action from
// its meta file alone, so a sidechain that hangs on no call the session makes is written without one, unlinked.
test("a sidechain naming a call the session does not make is refused by its links with the home left empty; dropped, it is written with no meta file and reads back unlinked", async () => {
  const read = await readSession(FULL_SESSION);
  const [main, sidechain] = read.trajectory.trajectories;
  if (main === undefined || sidechain === undefined) throw new Error("no sidechain");

  const linked = (header: typeof sidechain.trajectory) => ({
    ...read,
    trajectory: { ...read.trajectory, trajectories: [main, { ...sidechain, trajectory: header }] },
  });
  const elsewhere = linked({ ...sidechain.trajectory, parent_action_id: "toolu_nobody" });
  await withScratch(async (home) => {
    await expectRefusal(
      "a parent action no step of the session holds",
      elsewhere,
      () =>
        writeUnder(elsewhere, profile(), {
          home,
          userHome: home,
          workspace: WORKSPACE,
          tree: WORKSPACE,
        }),
      {
        refused: new Set([
          "trajectories[1].parent_action_id",
          "trajectories[1].parent_step_id",
          `trajectories[1].extensions["${VERBATIM_EXTENSION_NAMESPACE}"].record.meta`,
        ]),
        walked: [
          `trajectories[1].extensions["${VERBATIM_EXTENSION_NAMESPACE}"].record.meta`,
          "trajectories[1].parent_action_id",
          "trajectories[1].parent_step_id",
        ],
      },
    );
    expect(readdirSync(home)).toEqual([]);
  });

  // Dropped as named, the sidechain writes no meta file.
  const reduced = {
    ...elsewhere,
    trajectory: withoutFields(elsewhere.trajectory, [
      "trajectories[1].parent_action_id",
      "trajectories[1].parent_step_id",
      `trajectories[1].extensions["${VERBATIM_EXTENSION_NAMESPACE}"].record.meta`,
    ]),
  };
  await withScratch(async (home) => {
    const written = await writeChecked(reduced, profile(), {
      home,
      userHome: home,
      workspace: WORKSPACE,
      tree: WORKSPACE,
    });
    expect(written.paths.map((path) => path.split("/").at(-1))).toEqual([
      `${SESSION_ID}.jsonl`,
      `agent-${sidechain.trajectory_id}.jsonl`,
    ]);
    const back = (await readSession(written.paths[0] ?? "")).trajectory.trajectories[1]?.trajectory;
    expect([back?.parent_trajectory_id, back?.parent_reason, back?.parent_action_id]).toEqual([
      main.trajectory_id,
      "subagent",
      undefined,
    ]);
  });
});

test("a response left with no model, its own or its trajectory's, is the unwritable-document error with the home left empty", async () => {
  const foreign = foreignDocument();
  const [theirs] = foreign.trajectory.trajectories;
  if (theirs === undefined) throw new Error("no foreign trajectory");

  const agent = omit(theirs.trajectory.agent, ["model"]);
  const unnamed = {
    ...foreign,
    trajectory: {
      ...foreign.trajectory,
      trajectories: [
        {
          ...theirs,
          trajectory: { ...theirs.trajectory, agent },
          steps: theirs.steps.map((step) => omit(step, ["model"])),
        },
      ],
    },
  };
  await withScratch(async (home) => {
    const write = () =>
      writeUnder(unnamed, profile(), {
        home,
        userHome: home,
        workspace: WORKSPACE,
        tree: WORKSPACE,
      });
    const refusal = write();
    await expect(refusal).rejects.toBeInstanceOf(UnwritableDocumentError);
    await expect(refusal).rejects.toMatchObject({ harness: "claude-code", path: "steps[1]" });
    expect(readdirSync(home)).toEqual([]);
  });
});

// The session is the document's root as the shared rule spells it bare, so the walk and the writer hold one notion
// of the main. The old rule promoted a subagent to the session when its continuation's parent was missing; now the
// continuation is the session and the subagent its sidechain, the continuation's parent links by path and any
// other trajectory whole, in one pass, read back as reduced.
/** The fixture as a continuation (a parent elsewhere) and its subagent, the subagent first. */
interface Parented {
  readonly document: SessionDocument;
  readonly subagent: TrajectoryWithSteps;
  readonly continuation: TrajectoryWithSteps;
}

function withTrajectoryList(
  document: SessionDocument,
  trajectories: readonly TrajectoryWithSteps[],
): SessionDocument {
  return setIn(document, ["trajectory", "trajectories"], trajectories);
}

async function parented(): Promise<Parented> {
  const read = await readSession(FULL_SESSION);
  const [main, sidechain] = read.trajectory.trajectories;
  if (main === undefined || sidechain === undefined) throw new Error("no sidechain");

  const continuation = updateIn(main, ["trajectory"], (trajectory) => ({
    ...trajectory,
    parent_trajectory_id: "other-missing",
    parent_reason: "continuation",
  }));

  return {
    document: withTrajectoryList(read, [sidechain, continuation]),
    subagent: sidechain,
    continuation,
  };
}

// The identities a file's chain rows carry, as `[isSidechain, agentId]` pairs: a session file's rows carry the
// session's alone, whatever trajectory they were rendered from, and a sidechain file's its own.
async function chainIdentities(path: string): Promise<Set<string>> {
  return new Set(
    (await rowsOf<Row>(path))
      .filter(isChainRow)
      .map((row) => JSON.stringify([row.isSidechain, row.agentId])),
  );
}

// A second trajectory whose parent is not in the document, after the continuation: the rule's first candidate
// stays the session, and this one is no sidechain of it.
function secondRoot(subagent: TrajectoryWithSteps): TrajectoryWithSteps {
  return {
    ...setIn(subagent, ["trajectory", "parent_trajectory_id"], "other-missing"),
    trajectory_id: "aaaa000000000002",
  };
}

// The subagent with a text part appended to its first response, so that step renders fresh while the rest restore.
function withAppendedText(subagent: TrajectoryWithSteps): TrajectoryWithSteps {
  return updateIn(subagent, ["steps", 2, "content"], (content): ContentPart[] => [
    ...(content ?? []),
    { type: "text", text: "Appended." },
  ]);
}

// The trajectory with its agent naming no model, so each response stands on its own model or none.
function withoutAgentModel(entry: TrajectoryWithSteps): TrajectoryWithSteps {
  return deleteIn(entry, ["trajectory", "agent", "model"]);
}

const AUDIO: MediaPart = {
  type: "audio",
  source: { uri: "https://example.com/a.wav", media_type: "audio/wav" },
};
const PARENTED_CASES: readonly (readonly [
  name: string,
  edit: (given: Parented) => SessionDocument,
  also: string[],
  walked: string[],
  within: Refusal["within"],
])[] = [
  ["as given", ({ document }) => document, [], ["parent_reason", "parent_trajectory_id"], []],
  [
    "with a second root after the continuation",
    ({ document, subagent }) =>
      withTrajectoryList(document, [...document.trajectory.trajectories, secondRoot(subagent)]),
    ["trajectories[2]"],
    ["parent_reason", "parent_trajectory_id", "trajectories[2]"],
    [],
  ],
  [
    "with a text part appended to the subagent's first response",
    ({ document, subagent, continuation }) =>
      withTrajectoryList(document, [withAppendedText(subagent), continuation]),
    [],
    ["parent_reason", "parent_trajectory_id"],
    [],
  ],
  [
    "with a record out of shape on the subagent",
    ({ document, subagent, continuation }) =>
      withTrajectoryList(document, [
        setIn(subagent, ["trajectory", "extensions", VERBATIM_EXTENSION_NAMESPACE, "record"], {
          after: [],
        }),
        continuation,
      ]),
    [`trajectories[0].extensions["${VERBATIM_EXTENSION_NAMESPACE}"].record`],
    [
      "parent_reason",
      "parent_trajectory_id",
      `trajectories[0].extensions["${VERBATIM_EXTENSION_NAMESPACE}"].record`,
    ],
    [[`trajectories[0].extensions["${VERBATIM_EXTENSION_NAMESPACE}"].record`, "file"]],
  ],
  [
    "with a response of no surviving block and no model at the subagent's last response, neither agent naming one",
    ({ document, subagent, continuation }) =>
      withTrajectoryList(document, [
        updateIn(
          withoutAgentModel(subagent),
          ["steps", 4],
          (step): Step => ({ source: "agent", start_time: step.start_time, content: [AUDIO] }),
        ),
        withoutAgentModel(continuation),
      ]),
    ["trajectories[0].steps[4]"],
    ["parent_reason", "parent_trajectory_id", "trajectories[0].steps[4]"],
    [],
  ],
  [
    "with a step refused whole carrying the response id of the step before it",
    ({ document, subagent, continuation }) =>
      withTrajectoryList(document, [
        subagent,
        updateIn(
          continuation,
          ["steps", 13],
          (step): Step => ({
            ...step,
            source: "agent",
            content: [{ type: "reasoning", reasoning: { signature: "c2ln" } }],
            metrics: { input_tokens: 1, output_tokens: 1, response_id: "msg_005" },
          }),
        ),
      ]),
    ["steps[13]"],
    ["parent_reason", "parent_trajectory_id", "steps[13]"],
    [],
  ],
];

test.each(PARENTED_CASES)(
  "a continuation and its subagent write the continuation as the session and the subagent as its sidechain in one pass, %s",
  async (name, edit, also, walked, within) => {
    const given = edit(await parented());
    const walk = (document: AtifTrajectory) => unsupportedFields(document, WORKSPACE, given.blobs);
    await withScratch(async (home) => {
      await expectRefusal(
        name,
        given,
        () =>
          writeUnder(given, profile(), {
            home: join(home, "given"),
            userHome: join(home, "given"),
            workspace: WORKSPACE,
            tree: WORKSPACE,
          }),
        { refused: new Set(["parent_trajectory_id", "parent_reason", ...also]), walked, within },
      );

      const { reduced } = expectOnePass(walk, given.trajectory, name);
      const written = await writeChecked({ ...given, trajectory: reduced }, profile(), {
        home: join(home, "reduced"),
        userHome: join(home, "reduced"),
        workspace: WORKSPACE,
        tree: WORKSPACE,
      });
      const stepsById = (document: AtifTrajectory) =>
        new Map(document.trajectories.map((entry) => [entry.trajectory_id, entry.steps.length]));
      expect(stepsById((await readSession(written.paths[0] ?? "")).trajectory)).toEqual(
        stepsById(reduced),
      );
      expect(await chainIdentities(written.paths[0] ?? "")).toEqual(
        new Set([JSON.stringify([false, undefined])]),
      );
      expect(await chainIdentities(sidechainPathOf(written.paths))).toEqual(
        new Set([JSON.stringify([true, AGENT_ID])]),
      );
    });
  },
);

// A subagent alone is the session, by the same rule: its four parent links go by their bare paths, and so does
// its retained meta, since the session has no meta file to hold it; its rows, restored or rendered fresh (the
// appended text), shed the agent id they were read with.
test("a subagent alone is the session, its parent links and its retained meta refused by their bare paths", async () => {
  const { document, subagent } = await parented();
  const alone = withTrajectoryList(document, [withAppendedText(subagent)]);
  const walk = (document: AtifTrajectory) => unsupportedFields(document, WORKSPACE, alone.blobs);
  await withScratch(async (home) => {
    await expectRefusal(
      "a subagent alone",
      alone,
      () =>
        writeUnder(alone, profile(), {
          home: join(home, "given"),
          userHome: join(home, "given"),
          workspace: WORKSPACE,
          tree: WORKSPACE,
        }),
      {
        refused: new Set([
          "parent_trajectory_id",
          "parent_reason",
          "parent_action_id",
          "parent_step_id",
          `extensions["${VERBATIM_EXTENSION_NAMESPACE}"].record.meta`,
        ]),
        walked: [
          `extensions["${VERBATIM_EXTENSION_NAMESPACE}"].record.meta`,
          "parent_action_id",
          "parent_reason",
          "parent_step_id",
          "parent_trajectory_id",
        ],
      },
    );

    const { reduced } = expectOnePass(walk, alone.trajectory, "a subagent alone");
    const written = await writeChecked({ ...alone, trajectory: reduced }, profile(), {
      home: join(home, "reduced"),
      userHome: join(home, "reduced"),
      workspace: WORKSPACE,
      tree: WORKSPACE,
    });
    expect(written.paths).toHaveLength(1);
    expect((await readSession(written.paths[0] ?? "")).trajectory.trajectories).toHaveLength(1);
    expect(await chainIdentities(written.paths[0] ?? "")).toEqual(
      new Set([JSON.stringify([false, undefined])]),
    );
  });
});

// A document with no trajectory has nothing the store could write; the shared error, as the CLI reports a refusal.
test("a document with no trajectory is the unwritable-document error", async () => {
  const read = await readSession(FULL_SESSION);
  const empty = withTrajectoryList(read, []);
  await withScratch(async (home) => {
    const write = () =>
      writeUnder(empty, profile(), { home, userHome: home, workspace: WORKSPACE, tree: WORKSPACE });
    const refusal = write();
    await expect(refusal).rejects.toBeInstanceOf(UnwritableDocumentError);
    await expect(refusal).rejects.toMatchObject({ harness: undefined, path: undefined });
    expect(readdirSync(home)).toEqual([]);
  });
});

// A session with no step left to write is no field to drop but a document the store cannot hold, raised before
// anything is built, as the CLI reports a refusal.
test("a session left with no step is the unwritable-document error with the home left empty", async () => {
  const read = await readSession(FULL_SESSION);
  const [main] = read.trajectory.trajectories;
  if (main === undefined) throw new Error("no main trajectory");

  const stepless = {
    ...read,
    trajectory: { ...read.trajectory, trajectories: [{ ...main, steps: [] }] },
  };
  await withScratch(async (home) => {
    const write = () =>
      writeUnder(stepless, profile(), {
        home,
        userHome: home,
        workspace: WORKSPACE,
        tree: WORKSPACE,
      });
    const refusal = write();
    await expect(refusal).rejects.toBeInstanceOf(UnwritableDocumentError);
    await expect(refusal).rejects.toMatchObject({ harness: "claude-code", path: "steps" });
    expect(readdirSync(home)).toEqual([]);
  });
});

test("cache counts an input count does not cover are refused by their paths on a read step and on a foreign one, and the input stands once they are dropped", async () => {
  const read = await readSession(FULL_SESSION);
  const [main] = read.trajectory.trajectories;
  if (main === undefined) throw new Error("no main trajectory");

  const lowered = {
    ...read,
    trajectory: {
      ...read.trajectory,
      trajectories: [
        updateIn(main, ["steps", 7, "metrics"], (metrics) => ({ ...metrics, input_tokens: 50 })),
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
              ? { ...step, metrics: { input_tokens: 10, output_tokens: 2, cache_read_tokens: 100 } }
              : step,
          ),
        },
      ],
    },
  };
  const agents = theirs.steps.flatMap((step, index) => (step.source === "agent" ? [index] : []));
  await withScratch(async (home) => {
    const read = ["steps[7].metrics.cache_read_tokens", "steps[7].metrics.cache_write_tokens"];
    await expectRefusal(
      "cache counts past the input on a read step",
      lowered,
      () =>
        writeUnder(lowered, profile(), {
          home,
          userHome: home,
          workspace: WORKSPACE,
          tree: WORKSPACE,
        }),
      {
        refused: read,
        walked: ["steps[7].metrics.cache_read_tokens", "steps[7].metrics.cache_write_tokens"],
      },
    );
    await expectRefusal(
      "cache counts past the input on a foreign document's steps",
      foreignLowered,
      () =>
        writeUnder(foreignLowered, profile(), {
          home,
          userHome: home,
          workspace: WORKSPACE,
          tree: WORKSPACE,
        }),
      {
        refused: agents.map((index) => `steps[${index}].metrics.cache_read_tokens`),
        walked: [
          "steps[1].metrics.cache_read_tokens",
          "steps[2].metrics.cache_read_tokens",
          "steps[3].metrics.cache_read_tokens",
        ],
      },
    );
    expect(readdirSync(home)).toEqual([]);

    const reduced = {
      ...lowered,
      trajectory: withoutFields(lowered.trajectory, read),
    };
    const written = await writeChecked(reduced, profile(), {
      home,
      userHome: home,
      workspace: WORKSPACE,
      tree: WORKSPACE,
    });
    const back = (await readSession(written.paths[0] ?? "")).trajectory.trajectories[0]?.steps[7];
    expect(back?.metrics).toEqual({
      input_tokens: 50,
      output_tokens: 12,
      reasoning_tokens: 6,
      response_id: "msg_002",
    });
  });
});

// A response row writes input_tokens and output_tokens: a fresh response whose metrics lack one, or hold a cache
// count alone (zero, or past an input it does not name), is refused as the record whole, in one pass, and reads
// back with the zero usage the row writes, under an id the writer minted.
test.each([
  ["a cache read count alone", { cache_read_tokens: 5 }, ["steps[1].metrics"]],
  ["a zero cache read count alone", { cache_read_tokens: 0 }, ["steps[1].metrics"]],
  ["an output count alone", { output_tokens: 3 }, ["steps[1].metrics"]],
])(
  "a fresh response with %s is refused as its metrics whole, in one pass",
  async (name, metrics, walked) => {
    const foreign = foreignDocument();
    const [theirs] = foreign.trajectory.trajectories;
    if (theirs === undefined) throw new Error("no foreign trajectory");

    const partial = {
      ...foreign,
      trajectory: {
        ...foreign.trajectory,
        trajectories: [setIn(theirs, ["steps", 1, "metrics"], metrics)],
      },
    };
    await withScratch(async (home) => {
      await expectRefusal(
        name,
        partial,
        () =>
          writeUnder(partial, profile(), {
            home,
            userHome: home,
            workspace: WORKSPACE,
            tree: WORKSPACE,
          }),
        {
          refused: ["steps[1].metrics"],
          walked,
        },
      );
      const { reduced } = expectOnePass(
        (document) => unsupportedFields(document, WORKSPACE, new Map()),
        partial.trajectory,
        "partial metrics",
      );
      const written = await writeChecked({ ...partial, trajectory: reduced }, profile(), {
        home,
        userHome: home,
        workspace: WORKSPACE,
        tree: WORKSPACE,
      });
      const back = (await readSession(written.paths[0] ?? "")).trajectory.trajectories[0]?.steps[1];
      expect(back?.metrics).toEqual({
        input_tokens: 0,
        output_tokens: 0,
        response_id: expect.stringMatching(/^msg_/) as unknown as string,
      });
    });
  },
);

test("content added to an unrendered attachment is refused by its path, as is an emptied list; one with no content loses its layout by path and writes unrendered; a model edit moves requestedModel", async () => {
  const read = await readSession(FULL_SESSION);
  const [main] = read.trajectory.trajectories;
  if (main === undefined) throw new Error("no main trajectory");

  const edit = (index: number, change: (step: Step) => Step) => ({
    ...read,
    trajectory: {
      ...read.trajectory,
      trajectories: [updateIn(main, ["steps", index], change)],
    },
  });
  const image = {
    type: "image" as const,
    source: { media_type: "image/png", digest: "urn:sha256:00" as const, size_bytes: 1 },
  };
  await withScratch(async (home) => {
    const placement = { home, userHome: home, workspace: WORKSPACE, tree: WORKSPACE };
    const imaged = edit(5, (step) => ({ ...step, content: [image] }));
    await expectRefusal(
      "content on an unrendered attachment",
      imaged,
      () => writeUnder(imaged, profile(), placement),
      { refused: ["steps[5].content"], walked: ["steps[5].content"] },
    );
    const emptiedList = edit(4, (step) => ({ ...step, content: [] }));
    const layoutPath = `steps[4].extensions["${VERBATIM_EXTENSION_NAMESPACE}"].record.entries[0].row.rendered`;
    await expectRefusal(
      "an emptied content list on a rendered attachment",
      emptiedList,
      () => writeUnder(emptiedList, profile(), placement),
      {
        refused: ["steps[4].content", layoutPath],
        walked: [
          "steps[4].content",
          `steps[4].extensions["${VERBATIM_EXTENSION_NAMESPACE}"].record.entries[0].row.rendered`,
        ],
      },
    );

    // The layout the record keeps has no parts to render, so it goes by its path and the row writes unrendered.
    const bare = edit(4, (step) => omit(step, ["content"]));
    await expectRefusal(
      "an attachment with no content",
      bare,
      () => writeUnder(bare, profile(), placement),
      {
        refused: [layoutPath],
        walked: [
          `steps[4].extensions["${VERBATIM_EXTENSION_NAMESPACE}"].record.entries[0].row.rendered`,
        ],
      },
    );
    const emptied = await writeChecked(
      { ...bare, trajectory: withoutFields(bare.trajectory, [layoutPath]) },
      profile(),
      { home, userHome: home, workspace: WORKSPACE, tree: WORKSPACE },
    );
    const date = (
      await rowsOf<{ type: string; uuid: string; attachment?: { type: string } }>(
        emptied.paths[0] ?? "",
      )
    ).find((row) => row.attachment?.type === "date");
    expect(date).toMatchObject({
      type: "attachment",
      uuid: "00000000-0000-4000-8000-000000000005",
    });
    expect("rendered" in (date ?? {})).toBe(false);

    const renamed = await writeChecked(
      edit(6, (step) => ({ ...step, model: { name: "other-model" } })),
      profile(),
      { home, userHome: home, workspace: WORKSPACE, tree: WORKSPACE },
    );
    const response = (
      await rowsOf<{
        type: string;
        requestedModel?: string;
        message?: { model?: string };
      }>(renamed.paths[0] ?? "")
    ).find((row) => row.type === "assistant");
    expect([response?.message?.model, response?.requestedModel]).toEqual([
      "other-model",
      "other-model",
    ]);
    const asked = (
      await rowsOf<{ message?: { id?: string; model?: string }; requestedModel?: string }>(
        renamed.paths[0] ?? "",
      )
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
  const read = await readSession(FULL_SESSION);
  const [main] = read.trajectory.trajectories;
  if (main === undefined) throw new Error("no main trajectory");

  const edited = {
    ...read,
    trajectory: {
      ...read.trajectory,
      trajectories: [
        updateIn(main, ["steps", 6, "actions"], (actions) =>
          (actions ?? []).map((action) => ({
            ...omit(action, ["errored"]),
            output: [{ type: "text" as const, text: "ok" }],
          })),
        ),
      ],
    },
  };
  await withScratch(async (home) => {
    const written = await writeChecked(edited, profile(), {
      home,
      userHome: home,
      workspace: WORKSPACE,
      tree: WORKSPACE,
    });
    const results = resultCopies(await rowsOf<Row>(written.paths[0] ?? ""));
    expect(results.get("toolu_001")).toBe("ok");
    expect(results.get("toolu_002")).toEqual(
      resultCopies(await rowsOf<Row>(FULL_SESSION)).get("toolu_002"),
    );
  });
});

test("the request index survives an edit the composition still answers for and goes when it does not", async () => {
  const read = await readSession(FULL_SESSION);
  const [main] = read.trajectory.trajectories;
  if (main === undefined) throw new Error("no main trajectory");

  const withSteps = (steps: readonly Step[]) => ({
    ...read,
    trajectory: { ...read.trajectory, trajectories: [{ ...main, steps }] },
  });
  const retitled = (index: number, text: string) =>
    setIn(main.steps, [index, "content"], [{ type: "text" as const, text }]);
  const requestsIn = async (path: string) =>
    (await rowsOf<{ type: string; id?: string; requestRef?: string }>(path)).filter(
      (row) => row.type === "api-request" || row.requestRef !== undefined,
    ).length;
  await withScratch(async (home) => {
    const whole = await writeChecked(read, profile(), {
      home: join(home, "whole"),
      userHome: join(home, "whole"),
      workspace: WORKSPACE,
      tree: WORKSPACE,
    });
    const baseline = await requestsIn(whole.paths[0] ?? "");
    expect(baseline).toBeGreaterThan(0);
    const kept = await writeChecked(withSteps(retitled(13, "A final line, edited.")), profile(), {
      home,
      userHome: home,
      workspace: WORKSPACE,
      tree: WORKSPACE,
    });
    expect(await requestsIn(kept.paths[0] ?? "")).toBe(baseline);
    const edited = await writeChecked(
      withSteps(retitled(0, "An edited first prompt.")),
      profile(),
      {
        home: join(home, "a"),
        userHome: join(home, "a"),
        workspace: WORKSPACE,
        tree: WORKSPACE,
      },
    );
    expect(await requestsIn(edited.paths[0] ?? "")).toBe(0);
    const deleted = await writeChecked(withSteps(main.steps.slice(1)), profile(), {
      home: join(home, "b"),
      userHome: join(home, "b"),
      workspace: WORKSPACE,
      tree: WORKSPACE,
    });
    expect(await requestsIn(deleted.paths[0] ?? "")).toBe(0);
  });
});

test("an attachment the harness rendered as blocks keeps a block that is not text while the step is unchanged, and refuses the content whole, its layout with it, when the step gains a part", async () => {
  const INSTRUCTIONS_ROW = "00000000-0000-4000-8000-000000000004";
  const image = {
    type: "image",
    source: { type: "base64", media_type: "image/png", data: "aGVsbG8=" },
  };
  const withImageBlock = (
    await rowsOf<{ uuid?: string; rendered?: { content: unknown[] }[] }>(FULL_SESSION)
  ).map((row) =>
    row.uuid === INSTRUCTIONS_ROW
      ? { ...row, rendered: [{ content: [...(row.rendered?.[0]?.content ?? []), image] }] }
      : row,
  );
  await withScratch(async (home) => {
    const file = join(home, "derived", relative(FULL_HOME, FULL_SESSION));
    await writeRows(file, withImageBlock as StoreRow[]);
    const derived = await readSession(file);
    const instructions = derived.trajectory.trajectories[0]?.steps[3];
    expect((instructions?.content ?? []).map((part) => part.type)).toEqual(["text", "image"]);
    const kept = await writeChecked(derived, profile(), {
      home: join(home, "kept"),
      userHome: join(home, "kept"),
      workspace: WORKSPACE,
      tree: WORKSPACE,
    });
    const row = (rows: readonly { uuid?: string }[]) =>
      rows.find((row) => row.uuid === INSTRUCTIONS_ROW);
    expect(row(await rowsOf(kept.paths[0] ?? ""))).toEqual(row(withImageBlock));

    const read = await readSession(FULL_SESSION);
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
          updateIn(main, ["steps", 3, "content"], (content) => [...(content ?? []), part]),
        ],
      },
    };
    // The walk names each part before the fold lifts them to the content, so a refusal at the wrong level fails.
    const layoutPath = `steps[3].extensions["${VERBATIM_EXTENSION_NAMESPACE}"].record.entries[0].row.rendered`;
    await expectRefusal(
      "a part gained beside the recorded layout",
      gained,
      () =>
        writeUnder(gained, profile(), {
          home: join(home, "gained"),
          userHome: join(home, "gained"),
          workspace: WORKSPACE,
          tree: WORKSPACE,
        }),
      {
        refused: ["steps[3].content", layoutPath],
        walked: ["steps[3].content[0]", "steps[3].content[1]", layoutPath],
      },
    );
  });
});

test("a two-call response rendered anew keeps each recorded row's own fields with its call, gives a new block the response's fields only, and sources each result from the row that holds its call", async () => {
  const read = await readSession(FULL_SESSION);
  const [main, side] = read.trajectory.trajectories;
  if (main === undefined || side === undefined) throw new Error("no sidechain");

  const edited = (change: (step: Step) => Step) => ({
    ...read,
    trajectory: {
      ...read.trajectory,
      trajectories: [main, updateIn(side, ["steps", 3], change)],
    },
  });
  interface SideRow {
    type: string;
    uuid?: string;
    sourceToolAssistantUUID?: string;
    toolInputStreamMs?: number;
    message?: { id?: string; content?: { type: string; id?: string; tool_use_id?: string }[] };
  }
  const sidechainOf = async (paths: readonly string[]) =>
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
  await withScratch(async (home) => {
    const reversed = await writeChecked(
      edited((step) => ({
        ...step,
        content: [...(step.content ?? [])].reverse(),
        actions: [...(step.actions ?? [])].reverse(),
      })),
      profile(),
      {
        home: join(home, "reversed"),
        userHome: join(home, "reversed"),
        workspace: WORKSPACE,
        tree: WORKSPACE,
      },
    );
    expect(blocksIn(await sidechainOf(reversed.paths))).toEqual([
      ["toolu_202", 9],
      ["toolu_201", 1],
    ]);

    const appended = await writeChecked(
      edited((step) => ({
        ...step,
        content: [...(step.content ?? []), { type: "text", text: "Both counted." }],
      })),
      profile(),
      {
        home: join(home, "appended"),
        userHome: join(home, "appended"),
        workspace: WORKSPACE,
        tree: WORKSPACE,
      },
    );
    expect(blocksIn(await sidechainOf(appended.paths))).toEqual([
      ["toolu_201", 1],
      ["toolu_202", 9],
      ["text", undefined],
    ]);

    const exchanged = await writeChecked(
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
      {
        home: join(home, "exchanged"),
        userHome: join(home, "exchanged"),
        workspace: WORKSPACE,
        tree: WORKSPACE,
      },
    );
    expect(sourcesIn(await sidechainOf(exchanged.paths))).toEqual([
      ["toolu_202", "toolu_202"],
      ["toolu_201", "toolu_201"],
    ]);
  });
});

test("a new block of a recorded response takes the response's fields only: a field the roster does not name stays with its call", async () => {
  const rows = (await rowsOf<StoreRow>(FULL_SIDECHAIN)).map((row) =>
    (row.message as { content?: { id?: string }[] } | undefined)?.content?.[0]?.id === "toolu_201"
      ? { ...row, toolQueueMs: 5 }
      : row,
  );
  await withScratch(async (home) => {
    const read = await readSession(await fullHomeWith(join(home, "derived"), "sidechain", rows));
    const [main, side] = read.trajectory.trajectories;
    if (main === undefined || side === undefined) throw new Error("no sidechain");

    const appended = {
      ...read,
      trajectory: {
        ...read.trajectory,
        trajectories: [
          main,
          updateIn(side, ["steps", 3, "content"], (content) => [
            ...(content ?? []),
            { type: "text" as const, text: "Both." },
          ]),
        ],
      },
    };
    const written = await writeChecked(appended, profile(), {
      home: join(home, "out"),
      userHome: join(home, "out"),
      workspace: WORKSPACE,
      tree: WORKSPACE,
    });
    const fields = (
      await rowsOf<{
        message?: { id?: string; content?: { type: string; id?: string }[] };
        toolInputStreamMs?: number;
        toolQueueMs?: number;
      }>(sidechainPathOf(written.paths))
    )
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
  const rows = await rowsOf<ChainRow>(FULL_SIDECHAIN);
  const at = rows.findIndex((row) => row.message?.id === "msg_102");
  const [one, two] = rows.slice(at, at + 2);
  const closing = rows.at(-1);
  if (one === undefined || two === undefined || closing?.message?.id !== "msg_103") {
    throw new Error("no two-call response followed by a closing one");
  }

  const untimed = omit(one, ["toolInputStreamMs"]);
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
  await withScratch(async (home) => {
    for (const [index, order] of permutations([0, 1, 2]).entries()) {
      const pick = (rows: readonly ChainRow[]) =>
        order.map((position) => rows[position] as ChainRow);
      const file = chained([
        ...rows.slice(0, at),
        ...pick(response),
        ...rows.slice(at + 2, -1),
        ...pick(unanswered),
      ]);
      const main = await fullHomeWith(
        join(home, `derived-${index}`),
        "sidechain",
        file as StoreRow[],
      );
      const sidechain = join(join(home, `derived-${index}`), relative(FULL_HOME, FULL_SIDECHAIN));
      const read = await readSession(main);
      const written = await writeChecked(read, profile(), {
        home: join(home, `out-${index}`),
        userHome: join(home, `out-${index}`),
        workspace: WORKSPACE,
        tree: WORKSPACE,
      });
      const writtenSidechain = sidechainPathOf(written.paths);
      expect(readFileSync(writtenSidechain, "utf8")).toBe(readFileSync(sidechain, "utf8"));

      const [, side] = read.trajectory.trajectories;
      if (side === undefined) throw new Error("no sidechain");

      const renamed = await writeChecked(
        {
          ...read,
          trajectory: {
            ...read.trajectory,
            trajectories: [
              read.trajectory.trajectories[0] as (typeof read.trajectory.trajectories)[number],
              {
                ...side,
                trajectory: {
                  ...side.trajectory,
                  agent: { ...side.trajectory.agent, model: { name: "other-model" } },
                },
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
        {
          home: join(home, `renamed-${index}`),
          userHome: join(home, `renamed-${index}`),
          workspace: WORKSPACE,
          tree: WORKSPACE,
        },
      );
      const renamedSidechain = sidechainPathOf(renamed.paths);
      expect(timedModels(await rowsOf<ChainRow>(renamedSidechain))).toEqual(
        timedModels(file).map(([uuid, time]) => [uuid, time, "other-model"]),
      );
    }
  });
});

// The rows keep a time as the text written, so a fraction finer than a millisecond reads back as given; a writer
// that passed it through Date would truncate it in silence and pass every other test here. The step is a person's
// after the first, so the trajectory's start and the session's derivation stand.
test("a time finer than a millisecond reads back as the text written", async () => {
  const document = fixture();
  const steps = document.trajectory.trajectories[0]?.steps ?? [];
  const index = steps.findIndex((step, at) => at > 0 && step.source === "user");
  const start = steps[index]?.start_time ?? "";
  if (!/\.\d{3}Z$/.test(start)) throw new Error(`the fixture's step ${index} start is ${start}`);

  const given = `${start.slice(0, -1)}4567Z`;
  const edited = withStep(document, index, (step) => ({ ...step, start_time: given }));
  await withScratch(async (home) => {
    const written = await writeChecked(edited, profile(), {
      home,
      userHome: home,
      workspace: WORKSPACE,
      tree: WORKSPACE,
    });
    const back = await readSession(written.paths[0] ?? "");
    expect(back.trajectory.trajectories[0]?.steps[index]?.start_time).toBe(given);
  });
});

// The reader never reads the harness's own response row as a result row, whatever block it opens with, so the walk
// judges its parts as a response row's blocks and the row writes back as read (GAPS synthetic-row).
test("a synthetic row opening with a tool_result block reads as the harness's step with a data part, the walk names nothing, and the row writes back byte for byte", async () => {
  const rows = await ownRowsWithResultOpener();
  await withScratch(async (home) => {
    const given = join(home, "given", relative(OWN_ROWS_HOME, OWN_ROWS_SESSION));
    await writeRows(given, rows);
    const read = await readSession(given);
    const step = read.trajectory.trajectories[0]?.steps[10];
    expect(step?.source).toBe("system");
    expect(step?.content?.map((part) => part.type)).toEqual(["data", "text"]);
    expect(unsupportedFields(read.trajectory, WORKSPACE, read.blobs)).toEqual([]);
    const written = await writeChecked(read, profile(), {
      home: join(home, "written"),
      userHome: join(home, "written"),
      workspace: WORKSPACE,
      tree: WORKSPACE,
    });
    expect(readFileSync(written.paths[0] ?? "", "utf8")).toBe(readFileSync(given, "utf8"));
  });
});

// The forked home's rows off the chain ride on the rerun's record and write back in place with their own links,
// its last-prompt row after the last chain row, and the parallel call's two result rows hang from their own call's
// rows as the harness hung them (GAPS forked-chain, store-fields), so the file comes back byte for byte and reads
// back as read.
test("to(from(s)) of the forked home writes every row back in place, the parallel call's result rows from their own call's rows, byte for byte, and reads back as read", async () => {
  const read = await readSession(FORKED_SESSION);
  await withScratch(async (home) => {
    const written = await writeChecked(read, profile(), {
      home,
      userHome: home,
      workspace: WORKSPACE,
      tree: WORKSPACE,
    });
    expect(readFileSync(written.paths[0] ?? "", "utf8")).toBe(readFileSync(FORKED_SESSION, "utf8"));
    const back = await readSession(written.paths[0] ?? "");
    expect(withoutNamespace(back.trajectory)).toEqual(withoutNamespace(read.trajectory));

    // The rows off the chain take the file's identity as the restored rows do; the session claims the other
    // workspace (the home has no environment attachment, so the environment follows the rows).
    const [main, ...rest] = read.trajectory.trajectories;
    if (main === undefined) throw new Error("no main trajectory");

    const claiming = {
      ...read,
      trajectory: {
        ...read.trajectory,
        trajectories: [
          {
            ...main,
            trajectory: {
              ...main.trajectory,
              environments: main.trajectory.environments?.map((environment) => ({
                ...environment,
                cwd: "/home/example/other",
              })),
            },
          },
          ...rest,
        ],
      },
    };
    const elsewhere = await writeChecked(claiming, profile(), {
      home: join(home, "elsewhere"),
      userHome: join(home, "elsewhere"),
      workspace: "/home/example/other",
      tree: "/home/example/other",
    });
    const moved = (await rowsOf<Row>(elsewhere.paths[0] ?? "")).filter((row) =>
      isChainKind(row.type),
    );
    expect(moved.map((row) => row.cwd)).toEqual(moved.map(() => "/home/example/other"));
  });
});

// The trailing-text home's response is three rows, two calls then a text, each result hanging from its call's row
// as the harness links them (GAPS forked-chain), the text row off the leaf's walk and read with its response. The
// writer keeps the rows in block order and links each result row to its call's row too (store-fields), so the file
// comes back byte for byte and reads back as read.
test("to(from(s)) of the trailing-text home writes the response's rows back in block order, byte for byte, and reads back as read", async () => {
  const read = await readSession(TRAILING_TEXT_SESSION);
  await withScratch(async (home) => {
    const written = await writeChecked(read, profile(), {
      home,
      userHome: home,
      workspace: WORKSPACE,
      tree: WORKSPACE,
    });
    expect(readFileSync(written.paths[0] ?? "", "utf8")).toBe(
      readFileSync(TRAILING_TEXT_SESSION, "utf8"),
    );
    const back = await readSession(written.paths[0] ?? "");
    expect(withoutNamespace(back.trajectory)).toEqual(withoutNamespace(read.trajectory));
  });
});

// The harness's own request index spans the control blob and the sent-once form (GAPS per-turn-control,
// pruned-requests, batching-reminder): under a profile whose body carries the control the writer answers for every
// hash and the file comes back byte for byte; under one without it the control blob is unanswered and the index
// goes, so the control's form is what keeps it.
test("to(from(s)) of the per-turn-control home writes the file byte for byte under a profile carrying the control, its request index whole, and loses the index under one without", async () => {
  const read = await readSession(PER_TURN_CONTROL_SESSION);
  const source = await rowsOf<Row>(PER_TURN_CONTROL_SESSION);
  const indexed = source.filter((row) => row.type === "api-request").length;
  expect(indexed).toBeGreaterThan(0);
  await withScratch(async (home) => {
    const written = await writeChecked(read, profileWithControl({ effort: "medium" }), {
      home,
      userHome: home,
      workspace: WORKSPACE,
      tree: WORKSPACE,
    });
    expect(readFileSync(written.paths[0] ?? "", "utf8")).toBe(
      readFileSync(PER_TURN_CONTROL_SESSION, "utf8"),
    );
    const back = await readSession(written.paths[0] ?? "");
    expect(withoutNamespace(back.trajectory)).toEqual(withoutNamespace(read.trajectory));

    const plain = await writeChecked(read, profile(), {
      home: join(home, "plain"),
      userHome: join(home, "plain"),
      workspace: WORKSPACE,
      tree: WORKSPACE,
    });
    const rows = await rowsOf<Row>(plain.paths[0] ?? "");
    expect(rows.filter((row) => row.type === "api-request")).toHaveLength(0);
    expect(rows).toHaveLength(source.length - indexed);
  });
});

// A session that switched model strings between its turns (GAPS per-turn-control): each request row is answered
// under the profile of the string its params name, so the index comes back whole and the file byte for byte. Under
// one string's profile for every row, the other string's request goes: the earlier one under the later's profile,
// which puts the control on the opening system turn the earlier request hashed without it, and the later one under
// the earlier's, which puts none where the later request hashed one.
test("to(from(s)) of the mixed-strings home writes the file byte for byte with its index whole under each string's own profile, and loses one string's request under the other's profile", async () => {
  const read = await readSession(MIXED_STRINGS_SESSION);
  const source = await rowsOf<Row>(MIXED_STRINGS_SESSION);
  const requests = source.filter((row): row is ApiRequestRow => row.type === "api-request");
  const ids = requests.map((row) => row.id);
  const plain = profile();
  const controlled = profileWithControl({ effort: "medium" });
  await withScratch(async (home) => {
    const own = new Map([
      ["example-model", plain],
      ["example-model-next", controlled],
    ]);
    const written = await writeChecked(
      read,
      controlled,
      { home, userHome: home, workspace: WORKSPACE, tree: WORKSPACE },
      own,
    );
    expect(readFileSync(written.paths[0] ?? "", "utf8")).toBe(
      readFileSync(MIXED_STRINGS_SESSION, "utf8"),
    );

    const kept = async (profileForAll: Profile, under: string) => {
      const files = await writeChecked(read, profileForAll, {
        home: join(home, under),
        userHome: join(home, under),
        workspace: WORKSPACE,
        tree: WORKSPACE,
      });

      return (await rowsOf<Row>(files.paths[0] ?? "")).flatMap((row) =>
        row.type === "api-request" ? [String(row.id)] : [],
      );
    };
    expect(await kept(controlled, "later")).toEqual(ids.slice(1));
    expect(await kept(plain, "earlier")).toEqual(ids.slice(0, 1));
  });
});

// A direct result link that would change the chain the harness reads is not written (GAPS store-fields): with a
// second call added to the forked home's rerun response, the rerun's result would hang from its call's row off the
// final reply's chain, and the reread would pull the denial, the first result row in the file for the call; the
// writer keeps the file-order links there, so the reread reads what the document holds.
test("a call added to the forked home's rerun response keeps the rerun as the call's result on reread, the direct links yielding where they would change the chain", async () => {
  const read = await readSession(FORKED_SESSION);
  const added = withStep(read, 2, (step) => ({
    ...step,
    content: [...(step.content ?? []), { type: "action" as const, action_id: "toolu_added" }],
    actions: [
      ...(step.actions ?? []),
      {
        action_id: "toolu_added",
        name: "Bash",
        arguments: { command: "true" },
        output: [{ type: "text" as const, text: "" }],
      },
    ],
  }));
  const answers = (document: SessionDocument) =>
    document.trajectory.trajectories[0]?.steps.map((step) => [
      step.source,
      ...(step.actions ?? []).map(
        (action) => `${action.action_id}: ${JSON.stringify(action.output)}`,
      ),
    ]);
  await withScratch(async (home) => {
    const written = await writeChecked(added, profile(), {
      home,
      userHome: home,
      workspace: WORKSPACE,
      tree: WORKSPACE,
    });
    const back = await readSession(written.paths[0] ?? "");
    expect(answers(back)).toEqual(answers(added));
    expect(answers(back)?.[2]).toContain('toolu_703: [{"type":"text","text":"removed build"}]');

    // The rerun's row hangs from the live chain row before it, the added call's row, not from its own call's row,
    // which the denial's branch hangs from too.
    const rows = await rowsOf<Row>(written.paths[0] ?? "");
    const rerun = rows.find(
      (row) =>
        row.type === "user" &&
        typeof row.message.content !== "string" &&
        row.message.content[0]?.tool_use_id === "toolu_703" &&
        JSON.stringify(row.message.content[0]?.content).includes("removed build"),
    );
    const parent = rows.find((row) => row.uuid === rerun?.parentUuid);
    expect(parent?.type === "assistant" ? parent.message.content[0]?.id : undefined).toBe(
      "toolu_added",
    );
  });
});

// The row spells a stop reason with the Messages API's word (harness/end-state.ts): an API word given as the ATIF
// word would read back as the table's, and `completed` on a response with calls as `tools` (a response with calls
// stopped to call tools, whatever word the row holds), so each goes by its path naming that word; the table's word
// stands, `tools` on a response without calls included (its row says tool_use, which reads as tools).
test("an API stop word given as the ATIF word, or completed on a response with calls, is refused at its path, and the table's word stands", () => {
  const document = fixture();
  const root = document.trajectory.trajectories[0];
  const steps = root?.steps ?? [];
  const answer = steps.findIndex((step) => step.source === "agent" && step.actions === undefined);
  const calling = steps.findIndex((step) => step.source === "agent" && step.actions !== undefined);
  if (root === undefined || answer < 0 || calling < 0) {
    throw new Error("the fixture lacks a response with calls or one without");
  }

  const respelled = (at: number, stop: string): SessionDocument =>
    planted(document, ["trajectories", 0, "steps", at, "stop_reason"], stop);
  // The word the row would read back is the field's own, typed; the sentence is never read.
  const refused = (at: number, stop: string) =>
    unsupportedFields(respelled(at, stop).trajectory, WORKSPACE, respelled(at, stop).blobs)
      .filter((field) => field.path.endsWith("stop_reason"))
      .map((field) => [field.path, field.readsBackAs]);

  expect(refused(answer, "end_turn")).toEqual([[`steps[${answer}].stop_reason`, "completed"]]);
  expect(refused(calling, "end_turn")).toEqual([[`steps[${calling}].stop_reason`, "tools"]]);
  expect(refused(calling, "completed")).toEqual([[`steps[${calling}].stop_reason`, "tools"]]);
  expect(refused(answer, "completed")).toEqual([]);
  expect(refused(calling, "tools")).toEqual([]);
  expect(refused(answer, "tools")).toEqual([]);
  expect(refused(answer, "pause_turn")).toEqual([]);
});

// The rule every harness shares: a response with calls stopped to call tools, whatever word its row holds, so a
// row holding end_turn beside a tool_use block reads as `tools`; unchanged, the row writes back with its own word
// (the table's word is a fresh or changed row's), so the file comes back byte for byte.
test("a response row holding end_turn beside a tool_use block reads as tools, and unchanged writes back as read", async () => {
  const callRow = (row: Row): boolean =>
    row.type === "assistant" &&
    Array.isArray(row.message.content) &&
    row.message.content.some((block) => block.type === "tool_use");
  const rows = (await rowsOf<Row>(FULL_SESSION)).map(
    (row): Row =>
      callRow(row) && row.type === "assistant"
        ? { ...row, message: { ...row.message, stop_reason: "end_turn" } }
        : row,
  );
  expect(rows.filter(callRow).length).toBeGreaterThan(0);
  await withScratch(async (home) => {
    const given = await fullHomeWith(join(home, "given"), "main", rows);
    const read = await readSession(given);
    const calling = (read.trajectory.trajectories[0]?.steps ?? []).filter(
      (step) => step.source === "agent" && step.actions !== undefined,
    );
    expect(calling.length).toBeGreaterThan(0);
    expect(calling.map((step) => step.stop_reason)).toEqual(calling.map(() => "tools"));
    expect(unsupportedFields(read.trajectory, WORKSPACE, read.blobs)).toEqual([]);
    const written = await writeChecked(read, profile(), {
      home: join(home, "written"),
      userHome: join(home, "written"),
      workspace: WORKSPACE,
      tree: WORKSPACE,
    });
    const back = await rowsOf<Row>(written.paths[0] ?? "");
    const words = back
      .filter(callRow)
      .map((row) => (row.type === "assistant" ? row.message.stop_reason : undefined));
    expect(words).toEqual(words.map(() => "end_turn"));
    expect(readFileSync(written.paths[0] ?? "", "utf8")).toBe(readFileSync(given, "utf8"));
    const reread = await readSession(written.paths[0] ?? "");
    expect(withoutNamespace(reread.trajectory)).toEqual(withoutNamespace(read.trajectory));
  });
});

// The launcher passes a resume the written file's last row effort (lastRowEffort: a row's `perTurnEffort` where it
// carries the key, else its `effort`) over every assistant row, the harness's own response row among them (GAPS
// per-turn-control, synthetic-row); the derive reads each step's rows through the rows the writer plans
// (mainFileRows), so a synthetic row's effort must reach it as the file gives it to the launcher.
test("the derive reads a turn's effort off the harness's own response row as the launcher reads it off the written file", async () => {
  const efforts: Record<string, string> = {
    "00000000-0000-4000-8000-000000000509": "medium",
    "00000000-0000-4000-8000-000000000511": "xhigh",
  };
  const rows = (await rowsOf<StoreRow>(OWN_ROWS_SESSION)).map((row) => {
    const effort = efforts[String(row.uuid)];

    return effort === undefined ? row : { ...row, perTurnEffort: effort };
  });
  await withScratch(async (home) => {
    const given = join(home, "given", relative(OWN_ROWS_HOME, OWN_ROWS_SESSION));
    await writeRows(given, rows);
    const read = await readSession(given);
    const written = await writeChecked(read, profile(), {
      home: join(home, "written"),
      userHome: join(home, "written"),
      workspace: WORKSPACE,
      tree: WORKSPACE,
    });
    const launcher = lastRowEffort(await rowsOf<StoreRow>(written.paths[0] ?? ""));
    const derive = mainFileRows(read, profile(), {
      home: join(home, "derive"),
      workspace: WORKSPACE,
    }).efforts.findLast((effort) => effort !== undefined);
    expect([launcher, derive]).toEqual(["xhigh", "xhigh"]);
  });
});

// Every turn of the session at one effort, so one control alone goes out (after the summary, the fixture being
// compacted) and the new turn and the body follow the session's; a shape recording none reads as the profile's own,
// the message's control and the body's own key each, and the written file the launcher reads records none.
test("a turn's effort is the response rows' perTurnEffort where the key is there, else their effort: the derive's control and body and the written file's last agree on every shape", async () => {
  await withScratch(async (home) => {
    const placement: Placement = { home, userHome: home, workspace: WORKSPACE, tree: WORKSPACE };
    const turn = { type: "user", text: "Thanks." } as const;
    const controlled = profileWithControl(CONTROL);
    const bodyControl = controlled.request.turn.body.output_config;
    const own = isJsonObject(bodyControl) ? bodyControl.effort : undefined;
    const rows = await rowsOf<StoreRow>(FULL_SESSION);
    const readings: {
      name: string;
      controls: JsonValue[];
      body: JsonValue | undefined;
      written: string | undefined;
    }[] = [];

    for (const [at, shape] of EFFORT_SHAPES.entries()) {
      const shaped = rows.map((row) => (row.type === "assistant" ? shape.row(row) : row));
      const read = await readSession(
        await fullHomeWith(join(home, `stored-${at}`), "main", shaped),
      );

      const rendered = anthropic.render(
        deriveRequest(read, ownProfile(controlled), turn, placement, fixtureValues(placement, {})),
      ) as JsonObject;
      const controls = (rendered.messages as JsonObject[]).flatMap((message) =>
        message.output_config === undefined ? [] : [message.output_config],
      );

      const target = join(home, `written-${at}`);
      const written = await writeChecked(read, controlled, {
        home: target,
        userHome: target,
        workspace: WORKSPACE,
        tree: WORKSPACE,
      });

      readings.push({
        name: shape.name,
        controls,
        body: (rendered.output_config as JsonObject).effort,
        written: lastRowEffort(await rowsOf<StoreRow>(written.paths[0] ?? "")),
      });
    }

    expect(readings).toEqual(
      EFFORT_SHAPES.map((shape) => ({
        name: shape.name,
        controls: [{ effort: shape.records ?? CONTROL.effort }],
        body: shape.records ?? own,
        written: shape.records,
      })),
    );
  });
});
