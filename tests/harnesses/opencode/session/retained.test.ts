// The retained records against the 2.6.7 row shapes and the writer's reuse of them: an assistant row's inline
// items held to the part union and reused only while they are the step's parts, a usage on a row kind without
// one, a call's error as the provider gave it, the reader's own copies of what a record shares with the
// trajectory, and the walk's one pass over a compaction that empties and a call doomed by its name.
import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setInUnsafe, updateInUnsafe } from "@thi.ng/paths";
import { intersection, omit } from "es-toolkit";
import { UnwritableDocumentError } from "../../../../src/atif/document/model.ts";
import {
  type Action,
  type AtifTrajectory,
  type ContentPart,
  type Step,
  type Trajectory,
  VERBATIM_EXTENSION_NAMESPACE,
  verbatimExtension,
} from "../../../../src/atif/document/records.ts";
import { type FieldKey, fieldKeys, fieldPath } from "../../../../src/harnesses/contract/paths.ts";
import type { SessionDocument } from "../../../../src/harnesses/contract/records.ts";
import { UNSPELLED_ID, UnsupportedFieldsError } from "../../../../src/harnesses/contract/walk.ts";
import { locate } from "../../../../src/harnesses/opencode/session/locate.ts";
import { read } from "../../../../src/harnesses/opencode/session/read.ts";
import { unsupportedFields } from "../../../../src/harnesses/opencode/session/unsupported.ts";
import { write } from "../../../../src/harnesses/opencode/session/write.ts";
import { recordFault } from "../../../../src/harnesses/opencode/store/record-schema.ts";
import { isJsonObject, type JsonObject, type JsonValue } from "../../../../src/shared/json.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { type AtifShape, atifFields } from "../../census/atif-schema.ts";
import {
  expectCoveredByPosition,
  extensionHolders,
  NAMESPACE_PAYLOADS,
  namespacePath,
  plantedKey,
} from "../../census/namespace-census.ts";
import { placed } from "../../census/placed.ts";
import { covered } from "../../census/record-census.ts";
import { edited, planted, withoutNamespace } from "../../census/record-contract.ts";
import { expectOnePass } from "../../contract/one-pass.ts";
import { foreignDocument, WORKSPACE } from "../harness/foreign.ts";
import {
  buildStore,
  fixture,
  fixtureDocument,
  PROFILE,
  type RowsFixture,
  type SchemaFixture,
  tableRows,
  withReasoningRow,
} from "../harness/store.ts";

// Most tests build or write the fixture store, so the file runs under the store cap.
setDefaultTimeout(STORE_CAP);

const U1 = "msg_example0000000000000000u1";
const A1 = "msg_example0000000000000000a1";
const A3 = "msg_example0000000000000000a3";
const C1 = "msg_example0000000000000000c1";
const READ_1 = "call_read_1";
const READ_2 = "call_read_2";
const NOTES = "/home/example/project/notes.txt";
const LONE_SURROGATE = "\ud800";
// Verbatim's namespace with nothing under it, which no reader writes.
const EMPTY_PAYLOAD = { [VERBATIM_EXTENSION_NAMESPACE]: {} };
// A row identity for a part read inline, for the controls that mix the two forms.
const ROW_IDENTITY = { ordinal: 0, time_created: 1736935202100, time_updated: 1736935202100 };
// The keys an assistant row binds to the response as read, which a changed response drops.
const RESPONSE_BOUND = {
  credentialID: "cred_1",
  native: { cache: "x" },
  snapshot: { start: "snap_1" },
  retry: { attempt: 1, at: 1736935202000, error: { type: "x", message: "m" } },
};
// The error a rate-limited provider leaves on a call (2.6.7 session-error.ts), past the type and message.
const RATE_LIMITED = {
  type: "rate_limit",
  message: "retry",
  status: 429,
  response: { body: "slow down" },
  retryAfterMs: 1000,
};

async function inScratch<T>(label: string, run: (root: string) => Promise<T>): Promise<T> {
  using scratch = mkdtempDisposableSync(join(tmpdir(), `verbatim-opencode-${label}-`));

  return await run(scratch.path);
}

function recordOf(step: Step): JsonObject {
  return verbatimExtension("step", step)?.record ?? {};
}

function withRecord(step: Step, record: JsonObject): Step {
  const payload = step.extensions?.[VERBATIM_EXTENSION_NAMESPACE] ?? {};

  return { ...step, extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { ...payload, record } } };
}

function stepWithId(id: string): (step: Step) => boolean {
  return (step) => recordOf(step).id === id;
}

function rootSteps(document: SessionDocument): readonly Step[] {
  return document.trajectory.trajectories[0]?.steps ?? [];
}

function editStep(
  document: SessionDocument,
  pick: (step: Step) => boolean,
  edit: (step: Step) => Step,
): SessionDocument {
  const [entry, ...rest] = document.trajectory.trajectories;
  if (entry === undefined) throw new Error("the document has no trajectory");

  return {
    ...document,
    trajectory: {
      ...document.trajectory,
      trajectories: [
        { ...entry, steps: entry.steps.map((step) => (pick(step) ? edit(step) : step)) },
        ...rest,
      ],
    },
  };
}

function dataOf(row: Record<string, unknown>): Record<string, unknown> {
  return row.data as Record<string, unknown>;
}

function writtenData(
  database: string,
  table: string,
  pick: (row: Record<string, unknown>) => boolean,
) {
  const order = table === "session_part" ? "message_id, ordinal" : "seq";
  const row = tableRows(database, table, order).find(pick);
  if (row === undefined) throw new Error(`no ${table} row written`);

  return JSON.parse(String(row.data)) as Record<string, unknown>;
}

// The walk's one pass over the document: its paths, and the document less them, which the walk passes.
function onePass(document: SessionDocument, label: string) {
  return expectOnePass(
    (trajectory: AtifTrajectory) => unsupportedFields(trajectory, document.blobs),
    document.trajectory,
    label,
  );
}

// The paths of the typed refusal a write gives, or a failure where it wrote.
async function refusedPaths(document: SessionDocument, home: string): Promise<string[]> {
  const thrown = await write(document, PROFILE, {
    home,
    osHome: home,
    workspace: WORKSPACE,
    tree: WORKSPACE,
  }).then(
    () => undefined,
    (error: unknown) => error,
  );
  expect(thrown).toBeInstanceOf(UnsupportedFieldsError);

  return (thrown as UnsupportedFieldsError).paths;
}

// The fixture rows with the first response's parts moved into its row's own content, as 2.6.7 writes a message
// with part rows off.
function inlineRows(extra: JsonObject = {}): RowsFixture {
  const rows = fixture<RowsFixture>("session.json");
  const inline = (rows.session_part ?? []).filter((row) => row.message_id === A1).map(dataOf);

  return {
    ...rows,
    session_message: (rows.session_message ?? []).map((row) =>
      row.id === A1 ? { ...row, data: { ...dataOf(row), ...extra, content: inline } } : row,
    ),
    session_part: (rows.session_part ?? []).filter((row) => row.message_id !== A1),
  };
}

// The first response less its content and calls, its record restated with no part rows and `content` inline.
function emptiedFirstResponse(document: SessionDocument, content: JsonObject[]): SessionDocument {
  return editStep(document, stepWithId(A1), (step) => {
    const rest = omit(step, ["content", "actions"]);

    return withRecord(rest, { ...recordOf(step), parts: 0, content });
  });
}

test("an inline item off the 2.6.7 part union takes the record whole, and the step less it writes and reads back empty", async () => {
  const given = emptiedFirstResponse(await fixtureDocument(), [{ type: "tool" }]);
  const at = rootSteps(given).findIndex(stepWithId(A1));
  const { paths, reduced } = onePass(given, "inline item off the union");
  expect(paths).toEqual([`steps[${at}].extensions`]);
  await inScratch("inline-off-union", async (root) => {
    expect(await refusedPaths(given, join(root, "refused"))).toEqual([`steps[${at}].extensions`]);
    const files = await write({ blobs: given.blobs, trajectory: reduced }, PROFILE, {
      home: join(root, "reduced"),
      osHome: join(root, "reduced"),
      workspace: WORKSPACE,
      tree: WORKSPACE,
    });
    const back = await read(locate(join(root, "reduced"), files.sessionId));
    const step = rootSteps(back)[at];
    expect(step?.source).toBe("agent");
    expect(step?.content).toBeUndefined();
    expect(step?.actions).toBeUndefined();
  });
});

test("an inline list the step's parts no longer answer to is not reused: the row's content empties and the parts take rows", async () => {
  await inScratch("inline-stale", async (root) => {
    // A row's list of one call beside a step with no parts: nothing refused, and the list is not written back,
    // since the reader would give the call back as a part the step does not carry.
    const rows = fixture<RowsFixture>("session.json");
    const call = (rows.session_part ?? []).find((row) => row.call_id === READ_1);
    const given = emptiedFirstResponse(await fixtureDocument(), [dataOf(call ?? {}) as JsonObject]);
    expect(onePass(given, "inline call beside no parts").paths).toEqual([]);
    const files = await write(given, PROFILE, {
      home: join(root, "emptied"),
      osHome: join(root, "emptied"),
      workspace: WORKSPACE,
      tree: WORKSPACE,
    });
    const database = files.paths[0] ?? "";
    expect(writtenData(database, "session_message", (row) => row.id === A1).content).toEqual([]);
    expect(
      tableRows(database, "session_part", "message_id, ordinal").some(
        (row) => row.message_id === A1,
      ),
    ).toBe(false);
    const back = await read(locate(join(root, "emptied"), files.sessionId));
    const step = rootSteps(back).find(stepWithId(A1));
    expect(step?.content).toBeUndefined();
    expect(step?.actions).toBeUndefined();

    // Parts read from the row's list, the text edited in the step and in its own record alike: the part reads
    // as its record, but the row's list still says the old text, so the parts take rows with the new one.
    buildStore(join(root, "source"), fixture<SchemaFixture>("schema.json"), inlineRows());
    const document = await read(locate(join(root, "source")));
    const edited = editStep(document, stepWithId(A1), (step) => ({
      ...step,
      content: (step.content ?? []).map((part) => {
        if (part.type !== "text") return part;

        const payload = part.extensions?.[VERBATIM_EXTENSION_NAMESPACE] ?? {};
        const record = isJsonObject(payload.record) ? payload.record : {};

        return {
          ...part,
          text: "Reading it again.",
          extensions: {
            [VERBATIM_EXTENSION_NAMESPACE]: {
              ...payload,
              record: { ...record, text: "Reading it again." },
            },
          },
        };
      }),
    }));
    const written = await write(edited, PROFILE, {
      home: join(root, "edited"),
      osHome: join(root, "edited"),
      workspace: WORKSPACE,
      tree: WORKSPACE,
    });
    const target = written.paths[0] ?? "";
    expect(writtenData(target, "session_message", (row) => row.id === A1).content).toEqual([]);
    const parts = tableRows(target, "session_part", "message_id, ordinal").filter(
      (row) => row.message_id === A1,
    );
    expect(
      parts.map((row) => JSON.parse(String(row.data)).text ?? JSON.parse(String(row.data)).id),
    ).toEqual(["Reading it again.", READ_1]);
    const reread = await read(locate(join(root, "edited"), written.sessionId));
    expect(rootSteps(reread).find(stepWithId(A1))?.content?.[0]).toMatchObject({
      type: "text",
      text: "Reading it again.",
    });
  });
});

test("a failed call's error keeps the status, response body, and retry delay the provider gave, written back as read", async () => {
  await inScratch("rate-limited", async (root) => {
    const rows = fixture<RowsFixture>("session.json");
    const parts = (rows.session_part ?? []).map((row) =>
      row.call_id === READ_2
        ? {
            ...row,
            data: {
              ...dataOf(row),
              state: { ...(dataOf(row).state as JsonObject), error: RATE_LIMITED },
            },
          }
        : row,
    );
    buildStore(join(root, "source"), fixture<SchemaFixture>("schema.json"), {
      ...rows,
      session_part: parts,
    });
    const document = await read(locate(join(root, "source")));
    const failed = rootSteps(document)
      .flatMap((step) => step.actions ?? [])
      .find((action) => action.action_id === READ_2);
    expect(failed?.error).toEqual({ code: "rate_limit", message: "retry" });
    expect(onePass(document, "rate-limited call").paths).toEqual([]);
    const files = await write(document, PROFILE, {
      home: join(root, "target"),
      osHome: join(root, "target"),
      workspace: WORKSPACE,
      tree: WORKSPACE,
    });
    const target = files.paths[0] ?? "";
    for (const [table, order] of [
      ["session_message", "seq"],
      ["session_part", "message_id, ordinal"],
    ] as const) {
      expect(tableRows(target, table, order), table).toEqual(
        tableRows(join(root, "source", ".local", "share", "opencode", "opencode.db"), table, order),
      );
    }
    // The steps read back as they were (the project id is the harness's own digest, so the header's record is not
    // compared), the provider's keys under the failed call's record included.
    const back = await read(locate(join(root, "target"), files.sessionId));
    expect(rootSteps(back)).toEqual(rootSteps(document));
  });
});

test("a usage on a user row, or on a running compaction row, is off the reader's shape and refused whole before anything renders", async () => {
  const document = await fixtureDocument();
  const user = rootSteps(document).findIndex(stepWithId(U1));
  const compaction = rootSteps(document).findIndex(stepWithId(C1));
  const costedUser = editStep(document, stepWithId(U1), (step) =>
    withRecord(step, { ...recordOf(step), cost: 3 }),
  );
  const runningWithCost = editStep(document, stepWithId(C1), (step) => {
    const rest = omit(recordOf(step), ["model", "tokens", "cost"]);

    return withRecord(step, { ...rest, status: "running", summary: "", cost: 3 });
  });
  await inScratch("usage-off-kind", async (root) => {
    for (const [given, at, label] of [
      [costedUser, user, "costed user"],
      [runningWithCost, compaction, "running with cost"],
    ] as const) {
      const { paths, reduced } = onePass(given, label);
      expect(paths, label).toEqual([`steps[${at}].extensions`]);
      expect(await refusedPaths(given, join(root, `${at}-refused`)), label).toEqual([
        `steps[${at}].extensions`,
      ]);
      const files = await write({ blobs: given.blobs, trajectory: reduced }, PROFILE, {
        home: join(root, `${at}-reduced`),
        osHome: join(root, `${at}-reduced`),
        workspace: WORKSPACE,
        tree: WORKSPACE,
      });
      expect(files.paths).toHaveLength(1);
    }
  });
});

test("the reader's arguments and data payloads are its own copies: an edit in place leaves the record as read, and the writer renders the edited call", async () => {
  await inScratch("snapshots", async (root) => {
    buildStore(join(root, "source"), fixture<SchemaFixture>("schema.json"), withReasoningRow());
    const document = await read(locate(join(root, "source")));
    const call = rootSteps(document)
      .flatMap((step) => step.actions ?? [])
      .find((action) => action.action_id === READ_1);
    if (call?.arguments === undefined) throw new Error("the fixture has no first read call");

    // The edits are made in place, as a program holding the document would make them.
    (call.arguments as Record<string, unknown>).path = "/home/example/project/other.txt";
    const state = verbatimExtension("action", call)?.record.state;
    expect(isJsonObject(state) && isJsonObject(state.input) ? state.input.path : undefined).toBe(
      NOTES,
    );

    const reasoning = rootSteps(document)
      .flatMap((step) => step.content ?? [])
      .find((part) => part.type === "data");
    if (reasoning?.type !== "data" || !isJsonObject(reasoning.data.native)) {
      throw new Error("the store has no reasoning row with native data");
    }

    (reasoning.data.native as Record<string, unknown>).signature = "edited";
    const record = reasoning.extensions?.[VERBATIM_EXTENSION_NAMESPACE]?.record;
    const native = isJsonObject(record) ? record.native : undefined;
    expect(isJsonObject(native) ? native.signature : undefined).toBe("sig");

    const files = await write(document, PROFILE, {
      home: join(root, "target"),
      osHome: join(root, "target"),
      workspace: WORKSPACE,
      tree: WORKSPACE,
    });
    const written = writtenData(
      files.paths[0] ?? "",
      "session_part",
      (row) => row.call_id === READ_1,
    ).state as JsonObject;
    expect(written).toEqual({
      status: "completed",
      input: { path: "/home/example/project/other.txt" },
      content: [{ type: "text", text: `Read file ${NOTES}, lines 1-1\n1: teh note` }], // typos: ignore
    });
  });
});

// A compaction judged on what the fold leaves: every key going empties it, and a system step without one has no
// row, so the step goes whole on the one pass; a key that stands leaves the others to go by their paths.
test.each([
  [{ tokens_before: 1 }, ["steps[4]"]],
  [{ boundary: "hard" }, ["steps[4]"]],
  [{ trigger: "other", tokens_before: 1 }, ["steps[4]"]],
  [{ extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { note: 1 } } }, ["steps[4]"]],
  [{ extensions: {} }, ["steps[4]"]],
  [{ summary: LONE_SURROGATE }, ["steps[4]"]],
  [{ trigger: "manual", tokens_before: 1 }, ["steps[4].compaction.tokens_before"]],
  [{ trigger: "manual", summary: LONE_SURROGATE }, ["steps[4].compaction.summary"]],
] as const)(
  "a failed compaction given %j is refused in one pass at %j",
  async (compaction, expected) => {
    const foreign = foreignDocument();
    const given = planted(foreign, ["trajectories", 0, "steps", 4, "compaction"], {
      ...compaction,
    });
    expect(given.trajectory.trajectories[0]?.steps[4]?.error).toBeDefined();
    expect(onePass(given, JSON.stringify(compaction)).paths).toEqual([...expected]);
    await inScratch("compaction-empties", async (root) => {
      expect(await refusedPaths(given, root)).toEqual([...expected]);
    });
  },
);

test("a call doomed by its name is no part of the markers' order, so the calls around it stand", () => {
  const foreign = foreignDocument();
  const given = edited(foreign, ["trajectories", 0, "steps", 1], (step: Step) => {
    const content = [...(step.content ?? [])];
    const [second, third] = [content[1], content[2]];
    if (second === undefined || third === undefined) throw new Error("no markers to swap");

    content[1] = third;
    content[2] = second;

    return setInUnsafe(
      { ...step, content },
      ["actions", 0, "name"],
      `sh${LONE_SURROGATE}ell`,
    ) as Step;
  });
  expect(onePass(given, "doomed call out of the order").paths.toSorted()).toEqual([
    "steps[1].actions[0]",
    "steps[1].content[2]",
  ]);
});

// The payload under verbatim's namespace, with a record or without one: the walk names each stray key by its
// path and never dereferences a record that is not there, on the first pass or the next.
test("a step payload without a record, or with a stray key beside a bad one, is refused by path in one pass and crashes nothing", async () => {
  const document = await fixtureDocument();
  const at = rootSteps(document).findIndex(stepWithId(U1));
  const strayAlone = editStep(document, stepWithId(U1), (step) => ({
    ...step,
    extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { other: 1 } },
  }));
  expect(onePass(strayAlone, "stray key alone").paths).toEqual([`steps[${at}].extensions`]);
  const strayBesideBad = editStep(document, stepWithId(U1), (step) => ({
    ...step,
    extensions: {
      [VERBATIM_EXTENSION_NAMESPACE]: { record: { ...recordOf(step), cost: 3 }, other: 1 },
    },
  }));
  const raw = unsupportedFields(strayBesideBad.trajectory, strayBesideBad.blobs).map(
    (field) => field.path,
  );
  expect(raw.toSorted()).toEqual([
    `steps[${at}].extensions["${VERBATIM_EXTENSION_NAMESPACE}"].other`,
    `steps[${at}].extensions["${VERBATIM_EXTENSION_NAMESPACE}"].record`,
  ]);
  expect(onePass(strayBesideBad, "stray key beside a bad record").paths).toEqual([
    `steps[${at}].extensions`,
  ]);
});

// Where the reader writes no payload under verbatim's namespace, one goes whole; where it writes a record, a key
// beside the record goes by its own path and the record stands.
test.each([
  [
    "a user step's text part",
    (step: Step) => step.source === "user",
    "content[0]",
    (step: Step) => ({
      ...step,
      content: [
        {
          ...(step.content?.[0] as { type: "text"; text: string }),
          extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { record: { text: "x" } } },
        },
        ...(step.content ?? []).slice(1),
      ],
    }),
  ],
  [
    "an action's output text",
    (step: Step) => (step.actions ?? []).some((action) => action.output !== undefined),
    "actions[0].output[0]",
    (step: Step) =>
      updateInUnsafe(
        step,
        ["actions", 0, "output"],
        (output: readonly ContentPart[] | undefined) => [
          {
            ...(output?.[0] as { type: "text"; text: string }),
            extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { note: 1 } },
          },
        ],
      ) as Step,
  ],
  [
    "a step's metrics",
    (step: Step) => step.metrics !== undefined && step.source === "agent",
    "metrics",
    (step: Step) => ({
      ...step,
      metrics: { ...step.metrics, extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { note: 1 } } },
    }),
  ],
  [
    "a step's model",
    (step: Step) => step.model !== undefined,
    "model",
    (step: Step) => ({
      ...step,
      model: {
        ...step.model,
        name: step.model?.name ?? "m",
        extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { note: 1 } },
      },
    }),
  ],
  [
    "a step's error",
    (step: Step) => step.error !== undefined && step.source === "system",
    "error",
    (step: Step) => ({
      ...step,
      error: { ...step.error, extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { note: 1 } } },
    }),
  ],
  [
    "a compaction",
    (step: Step) => step.compaction?.summary !== undefined,
    "compaction",
    (step: Step) => ({
      ...step,
      compaction: {
        ...step.compaction,
        extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { note: 1 } },
      },
    }),
  ],
] as const)(
  "a verbatim payload on %s goes whole by its path",
  async (_label, pick, under, edit) => {
    const document = await fixtureDocument();
    const at = rootSteps(document).findIndex(pick);
    expect(at).toBeGreaterThanOrEqual(0);
    const given = editStep(document, (step) => step === rootSteps(document)[at], edit);
    expect(onePass(given, `payload on ${under}`).paths).toEqual([
      `steps[${at}].${under}.extensions`,
    ]);
  },
);

test("a verbatim payload on the agent, its model, or an environment goes whole, and a key beside the header's harness and record by its own path", async () => {
  const document = await fixtureDocument();
  const [entry] = document.trajectory.trajectories;
  if (entry === undefined) throw new Error("the fixture has no trajectory");

  const withHeader = (edit: (header: Trajectory) => Trajectory) =>
    edited(document, ["trajectories", 0, "trajectory"], edit);
  const payload = { [VERBATIM_EXTENSION_NAMESPACE]: { note: 1 } };
  const onAgent = withHeader((header) => ({
    ...header,
    agent: { ...header.agent, extensions: payload },
  }));
  expect(onePass(onAgent, "payload on the agent").paths).toEqual(["agent.extensions"]);
  const onModel = withHeader((header) => ({
    ...header,
    agent: {
      ...header.agent,
      model: { ...header.agent.model, name: "example-model", extensions: payload },
    },
  }));
  expect(onePass(onModel, "payload on the agent's model").paths).toEqual([
    "agent.model.extensions",
  ]);
  const onEnvironment = withHeader((header) => ({
    ...header,
    environments: [{ ...(header.environments?.[0] ?? { cwd: WORKSPACE }), extensions: payload }],
  }));
  expect(onePass(onEnvironment, "payload on an environment").paths).toEqual([
    "environments[0].extensions",
  ]);
  const besideHarness = withHeader((header) => {
    const own = header.extensions?.[VERBATIM_EXTENSION_NAMESPACE] ?? {};

    return { ...header, extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { ...own, note: 1 } } };
  });
  expect(onePass(besideHarness, "key beside the header's payload").paths).toEqual([
    `extensions["${VERBATIM_EXTENSION_NAMESPACE}"].note`,
  ]);
});

// An empty payload under verbatim's namespace is nothing the reader writes (the shared walk's rule): it goes by the
// namespace's path on the first pass, the map it empties with it, and the reduced document writes with the
// reader's own record coming back in its place.
test.each([
  ["step", (step: Step): Step => ({ ...step, extensions: EMPTY_PAYLOAD }), "steps[1]"],
  [
    "call",
    (step: Step): Step => setInUnsafe(step, ["actions", 0, "extensions"], EMPTY_PAYLOAD) as Step,
    "steps[1].actions[0]",
  ],
  [
    "part",
    (step: Step): Step => setInUnsafe(step, ["content", 0, "extensions"], EMPTY_PAYLOAD) as Step,
    "steps[1].content[0]",
  ],
] as const)(
  "an empty verbatim payload on a %s goes by the namespace's path in one pass, and the reader's record comes back in its place",
  async (label, edit, owner) => {
    const foreign = foreignDocument();
    const given = edited(foreign, ["trajectories", 0, "steps", 1], edit);
    const raw = unsupportedFields(given.trajectory, given.blobs).map((field) => field.path);
    expect(raw).toEqual([`${owner}.extensions["${VERBATIM_EXTENSION_NAMESPACE}"]`]);
    const { paths, reduced } = onePass(given, `empty payload on a ${label}`);
    expect(paths).toEqual([`${owner}.extensions`]);
    await inScratch(`empty-payload-${label}`, async (root) => {
      const files = await write({ blobs: given.blobs, trajectory: reduced }, PROFILE, {
        home: root,
        osHome: root,
        workspace: WORKSPACE,
        tree: WORKSPACE,
      });
      const back = await read(locate(root, files.sessionId));
      const step = rootSteps(back)[1];
      const holders = { step, call: step?.actions?.[0], part: step?.content?.[0] };
      const holder = holders[label];
      const payload = holder?.extensions?.[VERBATIM_EXTENSION_NAMESPACE];
      expect(isJsonObject(payload) ? Object.keys(payload) : payload).toEqual(["record"]);
      expect(
        isJsonObject(payload) && isJsonObject(payload.record)
          ? Object.keys(payload.record).length
          : 0,
      ).toBeGreaterThan(0);
    });
  },
);

// The record the shape names on the foreign document, by the first key under it: a step is the completed
// compaction for a compaction key, the errored response for an error key, else the first response; an action is
// the failed call for an error key, else the first call.
function holderOf(
  document: AtifTrajectory,
  shape: AtifShape,
  first: FieldKey | undefined,
): { readonly keys: FieldKey[]; readonly root: readonly FieldKey[] } {
  if (shape === "trajectory") return { keys: ["trajectories", 0, "trajectory"], root: [] };
  if (shape === "agent")
    return { keys: ["trajectories", 0, "trajectory", "agent"], root: ["agent"] };

  const steps = document.trajectories[0]?.steps ?? [];
  if (shape === "step") {
    const at =
      first === "compaction"
        ? steps.findIndex((step) => step.compaction?.summary !== undefined)
        : steps.findIndex((step) =>
            first === "error" ? step.error !== undefined : step.source === "agent",
          );

    return { keys: ["trajectories", 0, "steps", at], root: ["steps", at] };
  }

  const at = steps.findIndex((step) => (step.actions ?? []).length > 1);
  const call = first === "error" ? 1 : 0;

  return {
    keys: ["trajectories", 0, "steps", at, "actions", call],
    root: ["steps", at, "actions", call],
  };
}

// The namespace census (tests/harnesses/census/namespace-census.ts): every holder the ATIF schema gives an extensions
// map, each payload no reader gives back as given under verbatim's namespace, and the one question of the walk's
// first pass; the reduced document passes the walk.
test("a payload under verbatim's namespace at every holder the schema gives extensions is named on the first pass", () => {
  const document = foreignDocument();
  const holders = extensionHolders();
  const fields = atifFields().filter(({ path }) => holders.includes(path));
  const silent: string[] = [];
  for (const { path, shape, keys } of fields) {
    for (const [name, payload] of NAMESPACE_PAYLOADS) {
      const holder = holderOf(document.trajectory, shape, keys[0]);
      const trajectory = placed(document.trajectory, [...holder.keys, ...keys], {
        [VERBATIM_EXTENSION_NAMESPACE]: payload,
      }) as AtifTrajectory;
      const target = namespacePath(fieldPath(...holder.root, ...keys));
      const { paths } = onePass({ trajectory, blobs: document.blobs }, `${path}: ${name}`);
      if (!covered(paths, fieldKeys(target), plantedKey(payload)))
        silent.push(`${path} given ${name}: ${JSON.stringify(paths)}`);
    }
  }
  expect(silent).toEqual([]);
});

// The store's JSON rule names a leaf the same way wherever it sits, so a record, a count, or a key it fails goes
// whole on the pass that finds it, not on the next.
test("a record, a running call's metadata, and a count the store's JSON would not give back are refused whole in one pass", async () => {
  const document = await fixtureDocument();
  const user = rootSteps(document).findIndex(stepWithId(U1));
  const agent = rootSteps(document).findIndex(stepWithId(A1));
  const badKey = editStep(document, stepWithId(U1), (step) => {
    const record = recordOf(step);

    return withRecord(step, {
      ...record,
      files: [{ mime: "image/png", source: { "\ud800": 1 }, data: `urn:sha256:${"0".repeat(64)}` }],
    });
  });
  expect(onePass(badKey, "lone surrogate in a record key").paths).toEqual([
    `steps[${user}].extensions`,
  ]);

  const infiniteMetadata = editStep(document, stepWithId(A1), (step) => ({
    ...step,
    actions: (step.actions ?? []).map((action) => {
      const unanswered = omit(action, ["output", "end_time"]);
      const payload = action.extensions?.[VERBATIM_EXTENSION_NAMESPACE] ?? {};
      const record = isJsonObject(payload.record) ? payload.record : {};

      return {
        ...unanswered,
        extensions: {
          [VERBATIM_EXTENSION_NAMESPACE]: {
            ...payload,
            record: {
              ...record,
              state: {
                status: "running",
                input: action.arguments ?? {},
                metadata: { x: Number.POSITIVE_INFINITY },
              },
            },
          },
        },
      };
    }),
  }));
  const { paths } = onePass(infiniteMetadata, "infinite running metadata");
  expect(paths).toContain(`steps[${agent}].actions`);

  const infiniteCount = editStep(document, stepWithId(A1), (step) => ({
    ...step,
    metrics: { ...step.metrics, input_tokens: Number.POSITIVE_INFINITY, output_tokens: 1 },
  }));
  expect(onePass(infiniteCount, "infinite count").paths).toEqual([`steps[${agent}].metrics`]);
});

// The header payload's harness is the reader's own record of its name and version: a key past them goes by its
// path, a value of another shape whole, and the read-back carries the reader's two keys as always.
test("a key inside the header's harness goes by its path, and a harness that is not the reader's record goes whole", async () => {
  const document = await fixtureDocument();
  const [entry, ...rest] = document.trajectory.trajectories;
  if (entry === undefined) throw new Error("the fixture has no trajectory");

  const withHarness = (harness: JsonValue): SessionDocument => {
    const own = entry.trajectory.extensions?.[VERBATIM_EXTENSION_NAMESPACE] ?? {};

    return {
      ...document,
      trajectory: {
        ...document.trajectory,
        trajectories: [
          {
            ...entry,
            trajectory: {
              ...entry.trajectory,
              extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { ...own, harness } },
            },
          },
          ...rest,
        ],
      },
    };
  };
  const namespace = `extensions["${VERBATIM_EXTENSION_NAMESPACE}"]`;
  const extra = withHarness({ name: "opencode", version: "2.6.7", extra: 1 });
  const { paths, reduced } = onePass(extra, "harness extra key");
  expect(paths).toEqual([`${namespace}.harness.extra`]);
  await inScratch("harness-extra", async (root) => {
    const files = await write({ blobs: extra.blobs, trajectory: reduced }, PROFILE, {
      home: root,
      osHome: root,
      workspace: WORKSPACE,
      tree: WORKSPACE,
    });
    const back = await read(locate(root, files.sessionId));
    const payload =
      back.trajectory.trajectories[0]?.trajectory.extensions?.[VERBATIM_EXTENSION_NAMESPACE];
    expect(isJsonObject(payload) ? payload.harness : undefined).toEqual({
      name: "opencode",
      version: "2.6.7",
    });
  });
  expect(onePass(withHarness("bad"), "harness no record").paths).toEqual([`${namespace}.harness`]);
  // A record that is not the reader's goes whole: a key missing, a value of another type, or another name, since
  // a key dropped alone would leave a record the reader never writes; another version string is the row's own.
  const others: JsonValue[] = [
    {},
    { name: "opencode" },
    { name: { extra: 1 }, version: "2.6.7" },
    { name: "opencode", version: 2 },
    { name: "other", version: "2.6.7" },
  ];
  for (const harness of others) {
    expect(onePass(withHarness(harness), JSON.stringify(harness)).paths).toEqual([
      `${namespace}.harness`,
    ]);
  }
});

// A record set aside for its shape is no empty payload: the leaf check runs on the document as given, so the
// walk names the record alone and its reason says what was given.
test("a record off the schema is named once, with no empty-payload reason beside it", async () => {
  const document = await fixtureDocument();
  const at = rootSteps(document).findIndex(stepWithId(U1));
  const given = editStep(document, stepWithId(U1), (step) => withRecord(step, { bad: 1 }));
  const raw = unsupportedFields(given.trajectory, given.blobs);
  expect(raw.map((field) => field.path)).toEqual([
    `steps[${at}].extensions["${VERBATIM_EXTENSION_NAMESPACE}"].record`,
  ]);
  expect(raw[0]?.why).toContain("the record is not the shape the reader wrote");
  expect(onePass(given, "record off the schema").paths).toEqual([`steps[${at}].extensions`]);
});

test("a header record off the schema beside a harness name the store's text cannot spell: both named on the first pass", async () => {
  const document = await fixtureDocument();
  const [entry, ...rest] = document.trajectory.trajectories;
  if (entry === undefined) throw new Error("the fixture has no trajectory");

  const own = entry.trajectory.extensions?.[VERBATIM_EXTENSION_NAMESPACE] ?? {};
  const record = isJsonObject(own.record) ? own.record : {};
  const given = {
    ...document,
    trajectory: {
      ...document.trajectory,
      trajectories: [
        {
          ...entry,
          trajectory: {
            ...entry.trajectory,
            extensions: {
              [VERBATIM_EXTENSION_NAMESPACE]: {
                ...own,
                harness: { name: "opencode\ud800", version: "2.6.7" },
                record: { ...record, metadata: { bad: 1 } },
              },
            },
          },
        },
        ...rest,
      ],
    },
  };
  // The harness with a name that is not the reader's goes whole beside the record, and the namespace with both
  // of its keys named folds to the header's extensions.
  const named = [
    `extensions["${VERBATIM_EXTENSION_NAMESPACE}"].harness`,
    `extensions["${VERBATIM_EXTENSION_NAMESPACE}"].record`,
  ];
  const raw = unsupportedFields(given.trajectory, given.blobs).map((field) => field.path);
  expect(raw.toSorted()).toEqual(named);
  expect(onePass(given, "header record beside an unspelled harness name").paths).toEqual([
    "extensions",
  ]);
});

test.each([["bad"], [null]])(
  "a reasoning part's native data of %j is refused by its path, and the step less it writes and reads back on the schema",
  async (native) => {
    const document = await fixtureDocument();
    const at = rootSteps(document).findIndex(stepWithId(A3));
    const given = editStep(document, stepWithId(A3), (step) => ({
      ...step,
      content: [
        ...(step.content ?? []),
        { type: "data", data: { type: "reasoning", text: "Weighing it.", native } },
      ],
    }));
    const appended = rootSteps(given)[at]?.content?.length ?? 0;
    const { paths, reduced } = onePass(given, `native ${JSON.stringify(native)}`);
    expect(paths).toEqual([`steps[${at}].content[${appended - 1}].data.native`]);
    await inScratch("reasoning-native", async (root) => {
      const files = await write({ blobs: given.blobs, trajectory: reduced }, PROFILE, {
        home: root,
        osHome: root,
        workspace: WORKSPACE,
        tree: WORKSPACE,
      });
      const back = await read(locate(root, files.sessionId));
      const part = rootSteps(back)[at]?.content?.at(-1);
      expect(part).toMatchObject({
        type: "data",
        data: { type: "reasoning", text: "Weighing it." },
      });
      const record = part?.extensions?.[VERBATIM_EXTENSION_NAMESPACE]?.record;
      expect(recordFault("reasoning", record)).toBeUndefined();
    });
  },
);

test("a child trajectory whose id is not well formed goes whole with the sessions under it, and such a root id is the writer's own error", async () => {
  const document = await fixtureDocument();
  const [root, child, ...rest] = document.trajectory.trajectories;
  if (root === undefined || child === undefined)
    throw new Error("the fixture has no child session");

  const unspelled = `${root.trajectory_id}\ud800`;
  const rootUnspelled = {
    ...document,
    trajectory: {
      ...document.trajectory,
      trajectories: [
        { ...root, trajectory_id: unspelled },
        { ...child, trajectory: { ...child.trajectory, parent_trajectory_id: unspelled } },
        ...rest,
      ],
    },
  };
  const own = (): unknown => unsupportedFields(rootUnspelled.trajectory, rootUnspelled.blobs);
  expect(own).toThrow(`opencode cannot write trajectory_id: ${UNSPELLED_ID}`);
  await inScratch("root-unspelled", async (root) => {
    const thrown = await write(rootUnspelled, PROFILE, {
      home: root,
      osHome: root,
      workspace: WORKSPACE,
      tree: WORKSPACE,
    }).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(thrown).toBeInstanceOf(UnwritableDocumentError);
    expect(thrown).not.toBeInstanceOf(UnsupportedFieldsError);
  });
  // A grandchild under the unspelled child goes with it.
  const childId = `${child.trajectory_id}\ud800`;
  const grandchild = {
    ...child,
    trajectory_id: "ses_example0000000000000000grand",
    trajectory: { ...child.trajectory, parent_trajectory_id: childId },
  };
  const childUnspelled = {
    ...document,
    trajectory: {
      ...document.trajectory,
      trajectories: [root, { ...child, trajectory_id: childId }, grandchild, ...rest],
    },
  };
  expect(onePass(childUnspelled, "child id unspelled").paths).toEqual([
    "trajectories[1]",
    "trajectories[2]",
  ]);
  const fields = unsupportedFields(childUnspelled.trajectory, childUnspelled.blobs);
  expect(fields.find((field) => field.path === "trajectories[1]")?.why).toBe(UNSPELLED_ID);
  // The control: a paired surrogate is well formed, so an id in the store's grammar is kept and read back as given.
  const paired = "ses_foreign000000000000000\u{1F600}";
  const foreign = foreignDocument();
  const [only] = foreign.trajectory.trajectories;
  if (only === undefined) throw new Error("the foreign document has no trajectory");
  const rootPaired = {
    ...foreign,
    trajectory: { ...foreign.trajectory, trajectories: [{ ...only, trajectory_id: paired }] },
  };
  expect(onePass(rootPaired, "root id paired").paths).toEqual([]);
  await inScratch("root-paired", async (scratch) => {
    const files = await write(rootPaired, PROFILE, {
      home: scratch,
      osHome: scratch,
      workspace: WORKSPACE,
      tree: WORKSPACE,
    });
    expect(files.sessionId).toBe(paired);
    const back = await read(locate(scratch, files.sessionId));
    expect(back.trajectory.trajectories[0]?.trajectory_id).toBe(paired);
  });
});

test("a failed compaction given an empty compaction stands, its trigger the store's own on read back", async () => {
  const foreign = foreignDocument();
  const given = planted(foreign, ["trajectories", 0, "steps", 4, "compaction"], {});
  expect(onePass(given, "empty compaction").paths).toEqual([]);
  await inScratch("empty-compaction", async (root) => {
    const files = await write(given, PROFILE, {
      home: root,
      osHome: root,
      workspace: WORKSPACE,
      tree: WORKSPACE,
    });
    const back = await read(locate(root, files.sessionId));
    expect(rootSteps(back)[4]?.compaction).toEqual({ trigger: "auto" });
  });
});

test("a trajectory start edited past the session's recorded update moves the update with it", async () => {
  const document = await fixtureDocument();
  const [entry, ...rest] = document.trajectory.trajectories;
  if (entry === undefined) throw new Error("the fixture has no trajectory");

  const started = "2025-01-16T09:00:00.000Z";
  const given = {
    ...document,
    trajectory: {
      ...document.trajectory,
      trajectories: [
        { ...entry, trajectory: { ...entry.trajectory, start_time: started } },
        ...rest,
      ],
    },
  };
  await inScratch("session-times", async (root) => {
    const files = await write(given, PROFILE, {
      home: root,
      osHome: root,
      workspace: WORKSPACE,
      tree: WORKSPACE,
    });
    const row = tableRows(files.paths[0] ?? "", "session_v2", "id").find(
      (candidate) => candidate.id === files.sessionId,
    );
    expect(row?.time_created).toBe(Date.parse(started));
    expect(row?.time_updated).toBe(Date.parse(started));
  });
});

// The parts of one response mixing the two identity forms: a changed response, so the writer gives every part a
// row and empties the row's list, the retained state of an unfinished call kept; the walk refuses nothing for
// the mix and judges each part on its own.

function withPartRecord(part: ContentPart, edit: (record: JsonObject) => JsonObject): ContentPart {
  const payload = part.extensions?.[VERBATIM_EXTENSION_NAMESPACE] ?? {};
  const record = isJsonObject(payload.record) ? payload.record : {};

  return {
    ...part,
    extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { ...payload, record: edit(record) } },
  } as ContentPart;
}

function rowBacked(part: ContentPart): ContentPart {
  return withPartRecord(part, (record) => ({ ...omit(record, ["inline"]), ...ROW_IDENTITY }));
}

// The inline call left unfinished in the state given, its answer and arguments gone with it.
function unfinished(action: Action, state: JsonObject): Action {
  const rest = omit(action, ["output", "end_time", "arguments"]);
  const payload = action.extensions?.[VERBATIM_EXTENSION_NAMESPACE] ?? {};
  const record = isJsonObject(payload.record) ? payload.record : {};

  return {
    ...rest,
    ...(state.status === "running" ? { arguments: state.input as JsonObject } : {}),
    extensions: {
      [VERBATIM_EXTENSION_NAMESPACE]: {
        ...payload,
        record: { ...record, state, time: { created: 1736935202400 } },
      },
    },
  };
}

// A step's retained data apart from the part identities the writer re-mints: the message record whole (its row
// identity is kept), and each part's record (an action's for a marker) less a row's ordinal and times or an
// inline index.
function retainedOf(step: Step | undefined): { message: JsonObject; parts: JsonObject[] } {
  const actions = new Map((step?.actions ?? []).map((action) => [action.action_id, action]));
  const parts = (step?.content ?? []).map((part) => {
    const owner = part.type === "action" ? actions.get(part.action_id) : undefined;
    const payload = (owner ?? part).extensions?.[VERBATIM_EXTENSION_NAMESPACE] ?? {};

    return omit(isJsonObject(payload.record) ? payload.record : {}, [
      "ordinal",
      "time_created",
      "time_updated",
      "inline",
    ]);
  });

  return { message: step === undefined ? {} : recordOf(step), parts };
}

async function mixedInline(
  source: string,
  edit: (step: Step) => Step,
  extra: JsonObject = {},
): Promise<{ given: SessionDocument; at: number }> {
  buildStore(source, fixture<SchemaFixture>("schema.json"), inlineRows(extra));
  const document = await read(locate(source));

  return {
    given: editStep(document, stepWithId(A1), edit),
    at: rootSteps(document).findIndex(stepWithId(A1)),
  };
}

test.each([
  ["streaming", { status: "streaming", input: "{" }],
  ["running", { status: "running", input: { path: NOTES }, metadata: {} }],
] as const)(
  "a row-backed text beside an inline call left %s: nothing refused, every part takes a row, and the call reads back in its state",
  async (status, state) => {
    await inScratch(`mixed-${status}`, async (root) => {
      const { given, at } = await mixedInline(join(root, "source"), (step) => ({
        ...step,
        content: (step.content ?? []).map((part) =>
          part.type === "text" ? rowBacked(part) : part,
        ),
        actions: (step.actions ?? []).map((action) => unfinished(action, state)),
      }));
      expect(onePass(given, `mixed ${status}`).paths).toEqual([]);
      const files = await write(given, PROFILE, {
        home: join(root, "target"),
        osHome: join(root, "target"),
        workspace: WORKSPACE,
        tree: WORKSPACE,
      });
      const target = files.paths[0] ?? "";
      expect(writtenData(target, "session_message", (row) => row.id === A1).content).toEqual([]);
      const rows = tableRows(target, "session_part", "message_id, ordinal").filter(
        (row) => row.message_id === A1,
      );
      expect(rows.map((row) => row.type)).toEqual(["text", "tool"]);
      const back = await read(locate(join(root, "target"), files.sessionId));
      const step = rootSteps(back)[at];
      expect(step?.content?.map((part) => part.type)).toEqual(["text", "action"]);
      const call = step?.actions?.[0];
      expect(call?.output).toBeUndefined();
      expect(verbatimExtension("action", call ?? {})?.record.state).toEqual(state);
    });
  },
);

// A record's replay data is the store's own value: an empty map inside a text row's native data is no extensions
// map of the document's, so the walk keeps the record and the row writes back as read.
test("an empty map inside a part record's native data is kept with the record and written back as read", async () => {
  const document = await fixtureDocument();
  const at = rootSteps(document).findIndex(stepWithId(A1));
  const given = editStep(document, stepWithId(A1), (step) => ({
    ...step,
    content: (step.content ?? []).map((part) =>
      part.type === "text"
        ? withPartRecord(part, (record) => ({ ...record, native: { extensions: {} } }))
        : part,
    ),
  }));
  expect(onePass(given, "empty map in native").paths).toEqual([]);
  await inScratch("native-empty-map", async (root) => {
    const files = await write(given, PROFILE, {
      home: root,
      osHome: root,
      workspace: WORKSPACE,
      tree: WORKSPACE,
    });
    const row = writtenData(
      files.paths[0] ?? "",
      "session_part",
      (candidate) => candidate.message_id === A1 && candidate.ordinal === 0,
    );
    expect(row).toEqual({ type: "text", text: "Reading it.", native: { extensions: {} } });
    const back = await read(locate(root, files.sessionId));
    const part = rootSteps(back)[at]?.content?.[0];
    expect(verbatimExtension("part", part ?? {})?.record).toMatchObject({
      native: { extensions: {} },
    });
  });
});

// An inline call's arguments edited: the row's list no longer says what the rows would, so the parts take rows and
// the new input is written and read back; the list is never reused over an edit.
test("an inline call's edited arguments take the parts to rows, the new input written and read back", async () => {
  await inScratch("inline-arguments", async (root) => {
    const { given, at } = await mixedInline(join(root, "source"), (step) => ({
      ...step,
      actions: (step.actions ?? []).map((action) =>
        action.action_id === READ_1 ? { ...action, arguments: { path: "edited.txt" } } : action,
      ),
    }));
    expect(onePass(given, "inline arguments edited").paths).toEqual([]);
    const files = await write(given, PROFILE, {
      home: join(root, "target"),
      osHome: join(root, "target"),
      workspace: WORKSPACE,
      tree: WORKSPACE,
    });
    const target = files.paths[0] ?? "";
    expect(writtenData(target, "session_message", (row) => row.id === A1).content).toEqual([]);
    const rows = tableRows(target, "session_part", "message_id, ordinal").filter(
      (row) => row.message_id === A1,
    );
    expect(rows.map((row) => row.type)).toEqual(["text", "tool"]);
    expect(
      writtenData(target, "session_part", (row) => row.call_id === READ_1).state,
    ).toMatchObject({
      input: { path: "edited.txt" },
    });
    const back = await read(locate(join(root, "target"), files.sessionId));
    expect(rootSteps(back)[at]?.actions?.[0]?.arguments).toEqual({ path: "edited.txt" });
  });
});

test("an unedited step mixing one row part with one inline part reads back lossless, its response-bound keys dropped", async () => {
  await inScratch("mixed-unedited", async (root) => {
    const { given, at } = await mixedInline(
      join(root, "source"),
      (step) => ({
        ...step,
        content: (step.content ?? []).map((part) =>
          part.type === "text" ? rowBacked(part) : part,
        ),
      }),
      RESPONSE_BOUND,
    );
    expect(onePass(given, "unedited mix").paths).toEqual([]);
    const files = await write(given, PROFILE, {
      home: join(root, "target"),
      osHome: join(root, "target"),
      workspace: WORKSPACE,
      tree: WORKSPACE,
    });
    const target = files.paths[0] ?? "";
    const message = writtenData(target, "session_message", (row) => row.id === A1);
    expect(message.content).toEqual([]);
    expect(intersection(Object.keys(message), Object.keys(RESPONSE_BOUND))).toEqual([]);
    expect(
      tableRows(target, "session_part", "message_id, ordinal")
        .filter((row) => row.message_id === A1)
        .map((row) => row.type),
    ).toEqual(["text", "tool"]);
    const back = await read(locate(join(root, "target"), files.sessionId));
    const exposed = rootSteps(given)[at];
    const reread = rootSteps(back)[at];
    if (exposed === undefined || reread === undefined) throw new Error("the mixed step is gone");
    expect(withoutNamespace(omit(reread, ["extensions"]), ["steps", 0])).toEqual(
      withoutNamespace(omit(exposed, ["extensions"]), ["steps", 0]),
    );
    // The retained data apart: the message record, its row identity included, comes back with the inline list
    // emptied and the response-bound keys gone, and each part's record less the identity keys that moved comes back as
    // read, the call's state included.
    const givenRetained = retainedOf(rootSteps(given)[at]);
    const backRetained = retainedOf(rootSteps(back)[at]);
    const unbound = omit(givenRetained.message, Object.keys(RESPONSE_BOUND));
    expect(backRetained.message).toEqual({ ...unbound, content: [] });
    expect(backRetained.parts).toEqual(givenRetained.parts);
    expect(backRetained.parts).toHaveLength(2);
  });
});

test("a doomed part beside a mixed identity goes alone, and the survivors write and read back", async () => {
  await inScratch("mixed-doomed", async (root) => {
    // The row-backed text the store cannot spell: it goes, the inline call stays unfinished in its row.
    const text = await mixedInline(join(root, "text-source"), (step) => ({
      ...step,
      content: (step.content ?? []).map((part) =>
        part.type === "text" ? { ...rowBacked(part), text: `bad${LONE_SURROGATE}` } : part,
      ),
      actions: (step.actions ?? []).map((action) =>
        unfinished(action, { status: "streaming", input: "{" }),
      ),
    }));
    const { paths, reduced } = onePass(text.given, "doomed row-backed text");
    expect(paths).toEqual([`steps[${text.at}].content[0]`]);
    const files = await write({ blobs: text.given.blobs, trajectory: reduced }, PROFILE, {
      home: join(root, "text"),
      osHome: join(root, "text"),
      workspace: WORKSPACE,
      tree: WORKSPACE,
    });
    const back = await read(locate(join(root, "text"), files.sessionId));
    expect(rootSteps(back)[text.at]?.content?.map((part) => part.type)).toEqual(["action"]);
    expect(rootSteps(back)[text.at]?.actions?.[0]?.output).toBeUndefined();

    // A marker to a doomed row-backed call (its answer gone, no state to hold it): the call and its marker go, the
    // inline text alone takes a row.
    const call = await mixedInline(join(root, "call-source"), (step) => ({
      ...step,
      actions: (step.actions ?? []).map((action) => {
        const rest = omit(action, ["output", "end_time"]);

        return withPartRecord(rest as unknown as ContentPart, (record) => ({
          ...omit(record, ["inline"]),
          ...ROW_IDENTITY,
          ordinal: 1,
        })) as unknown as Action;
      }),
    }));
    const doomedCall = onePass(call.given, "doomed row-backed call");
    expect(doomedCall.paths.toSorted()).toEqual([
      `steps[${call.at}].actions`,
      `steps[${call.at}].content[1]`,
    ]);
    const written = await write(
      { blobs: call.given.blobs, trajectory: doomedCall.reduced },
      PROFILE,
      {
        home: join(root, "call"),
        osHome: join(root, "call"),
        workspace: WORKSPACE,
        tree: WORKSPACE,
      },
    );
    const reread = await read(locate(join(root, "call"), written.sessionId));
    expect(rootSteps(reread)[call.at]?.content?.map((part) => part.type)).toEqual(["text"]);
    expect(rootSteps(reread)[call.at]?.actions).toBeUndefined();

    // A doomed data part (a text the store cannot spell) with a valid inline reasoning record beside a row-backed
    // text: the part goes alone.
    const data = await mixedInline(join(root, "data-source"), (step) => ({
      ...step,
      content: [
        ...(step.content ?? []).flatMap((part) => (part.type === "text" ? [rowBacked(part)] : [])),
        {
          type: "data",
          data: { type: "reasoning", text: LONE_SURROGATE },
          extensions: {
            [VERBATIM_EXTENSION_NAMESPACE]: { record: { inline: 1, type: "reasoning", text: "r" } },
          },
        },
      ],
      actions: undefined,
    }));
    const doomedData = onePass(data.given, "doomed data part");
    expect(doomedData.paths).toEqual([`steps[${data.at}].content[1]`]);
    const made = await write({ blobs: data.given.blobs, trajectory: doomedData.reduced }, PROFILE, {
      home: join(root, "data"),
      osHome: join(root, "data"),
      workspace: WORKSPACE,
      tree: WORKSPACE,
    });
    const again = await read(locate(join(root, "data"), made.sessionId));
    expect(rootSteps(again)[data.at]?.content?.map((part) => part.type)).toEqual(["text"]);
  });
});

test("an inline part's record is its own copy of the row's item, so an edit of one in place leaves the other as read", async () => {
  await inScratch("inline-copies", async (root) => {
    buildStore(join(root, "source"), fixture<SchemaFixture>("schema.json"), inlineRows());
    const document = await read(locate(join(root, "source")));
    const step = rootSteps(document).find(stepWithId(A1));
    const call = step?.actions?.find((action) => action.action_id === READ_1);
    const state = verbatimExtension("action", call ?? {})?.record.state;
    if (!isJsonObject(state) || !isJsonObject(state.input)) throw new Error("no call record state");

    (state.input as Record<string, unknown>).path = "/elsewhere";
    const items = step === undefined ? undefined : recordOf(step).content;
    const item = Array.isArray(items) ? items[1] : undefined;
    const kept = isJsonObject(item) && isJsonObject(item.state) ? item.state.input : undefined;
    expect(isJsonObject(kept) ? kept.path : undefined).toBe(NOTES);
  });
});

test("an empty extensions map under a modified_fields entry named arguments is covered on pass one", () => {
  const document = foreignDocument();
  const walk = (reduced: AtifTrajectory) => unsupportedFields(reduced, document.blobs);
  expectCoveredByPosition(walk, document.trajectory);
});
