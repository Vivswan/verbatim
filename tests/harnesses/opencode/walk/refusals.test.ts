// What the opencode writer refuses and what it leaves behind: a field the store has no home for, by its path
// before the store is touched; the writer's own errors (a document naming no model, a blob off its digest, a
// session the store already holds, a destination holding the workspace's minted project id under another
// worktree); and a record the walk holds whole. A refused write leaves a fresh home empty, and the document less
// the refused paths writes. What writes is round-trip.test.ts and edited-rows.test.ts.
import { expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hash } from "@opencode/util/hash";
import { setInUnsafe, updateInUnsafe } from "@thi.ng/paths";
import { omit } from "es-toolkit";
import { UnwritableDocumentError } from "../../../../src/atif/document/model.ts";
import {
  type Action,
  type AtifTrajectory,
  type ContentPart,
  type ModelMetadata,
  type Step,
  VERBATIM_EXTENSION_NAMESPACE,
  verbatimExtension,
} from "../../../../src/atif/document/records.ts";
import { hydrate } from "../../../../src/atif/v2/hydrate.ts";
import { writeLessRefused } from "../../../../src/harnesses/contract/harness/harness.ts";
import type { SessionDocument } from "../../../../src/harnesses/contract/records/records.ts";
import { withoutFields } from "../../../../src/harnesses/contract/walk/paths.ts";
import { RECORD_KEYS } from "../../../../src/harnesses/contract/walk/walk.ts";
import { harness } from "../../../../src/harnesses/opencode/harness/harness.ts";
import { databasePath } from "../../../../src/harnesses/opencode/session/util.ts";
import { write } from "../../../../src/harnesses/opencode/session/write.ts";
import { unsupportedFields } from "../../../../src/harnesses/opencode/walk/walk.ts";
import type { Profile } from "../../../../src/profile/store/records.ts";
import { fieldPath, type JsonObject } from "../../../../src/shared/json.ts";
import { expectOnePass } from "../../../helpers/contract/one-pass.ts";
import { placedAt } from "../../../helpers/contract/placement.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { edited } from "../../census/record-contract.ts";
import { FRESH, FRESH_TRAJECTORY, WORKSPACE } from "../harness/foreign.ts";
import { ACTION_REFUSALS, PARENTED_ROOT, refusalOf, refusedPaths } from "../harness/refusals.ts";
import {
  A1,
  buildStore,
  dataOf,
  editStep,
  fixture,
  fixtureDocument,
  MEDIA_HASH,
  MENTION,
  mediaRows,
  messageRow,
  PROFILE,
  type RowsFixture,
  readStore,
  type SchemaFixture,
  SECOND_PIXEL,
  stepWithId,
  tableRows,
  U2,
  withBlob,
  withRows,
  writtenData,
} from "../harness/store.ts";

setDefaultTimeout(STORE_CAP);

const NAMESPACE = JSON.stringify(VERBATIM_EXTENSION_NAMESPACE);

// A destination holding the id the writer would mint for the workspace under another directory is the destination's
// state: a plain error naming the id and that directory, never the store's own constraint message.
// Builds or writes the fixture store.
test(
  "a destination holding the workspace's minted project id under another worktree is refused by a plain error naming both",
  async () => {
    using root = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-rt-minted-clone-"));
    const source = join(root.path, "source");
    const target = join(root.path, "target");

    const minted = Hash.fast(`directory:${WORKSPACE}`);
    const rows = fixture<RowsFixture>("session.json");
    buildStore(source, fixture<SchemaFixture>("schema.json"), {
      ...rows,
      project: (rows.project ?? []).map((row) => ({ ...row, id: minted })),
      session_v2: (rows.session_v2 ?? []).map((row) => ({ ...row, project_id: minted })),
    });
    const document = await readStore(source);
    const [project] = rows.project ?? [];
    if (project === undefined) throw new Error("the fixture has no project row");

    buildStore(target, fixture<SchemaFixture>("schema.json"), {
      project: [{ ...project, id: minted, worktree: "/home/example/clone" }],
    });
    const thrown = await write(document, PROFILE, placedAt(target, WORKSPACE)).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(thrown).toBeInstanceOf(Error);
    expect(thrown).not.toBeInstanceOf(UnwritableDocumentError);
    expect((thrown as Error).message).toMatch(
      new RegExp(
        `(?<![\\w./-])${RegExp.escape(WORKSPACE)}(?![\\w./-]).*(?<![\\w-])${RegExp.escape(minted)}(?![\\w-]).*(?<![\\w./-])/home/example/clone(?![\\w./-])`,
      ),
    );
    expect(tableRows(databasePath(target), "session_v2", "id")).toEqual([]);
  },
  STORE_CAP,
);

// Builds or writes the fixture store.
test(
  "a field the store has no home for is refused by its path before the store exists, a write that fails after the store was created leaves a fresh home empty, and an existing home's store stays intact",
  async () => {
    using home = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-rt-refused-"));

    const [entry] = FRESH_TRAJECTORY.trajectories;
    if (entry === undefined) throw new Error("the fresh document is short");

    // A stop reason the store lacks is refused by its path, every field at once, with nothing created.
    const refused: SessionDocument = {
      blobs: new Map(),
      trajectory: {
        ...FRESH_TRAJECTORY,
        trajectories: [
          {
            ...entry,
            trajectory: { ...entry.trajectory, tags: ["x"] },
            steps: entry.steps.map((step) =>
              step.source === "agent" ? { ...step, stop_reason: "cancelled" } : step,
            ),
          },
        ],
      },
    };
    expect(refusedPaths(await refusalOf(refused, home.path))).toEqual([
      "tags",
      "steps[1].stop_reason",
      "steps[2].stop_reason",
    ]);
    expect(existsSync(databasePath(home.path))).toBe(false);
    expect(existsSync(join(home.path, ".local"))).toBe(false);

    // A word whose finish reads back as another carries that word on the field: completed beside calls is tools.
    const completed: AtifTrajectory = {
      ...FRESH_TRAJECTORY,
      trajectories: [
        {
          ...entry,
          steps: entry.steps.map((step) =>
            step.source === "agent" ? { ...step, stop_reason: "completed" } : step,
          ),
        },
      ],
    };
    expect(
      unsupportedFields(completed, new Map()).map((field) => [field.path, field.readsBackAs]),
    ).toEqual([["steps[1].stop_reason", "tools"]]);

    // A row exemplar the profile lacks is met while the rows are built, after the store exists: the store goes,
    // the file, its sidecars, and the directories the write made.
    const partial: Profile = {
      ...PROFILE,
      exemplars: Object.fromEntries(
        Object.entries(PROFILE.exemplars).filter(([kind]) => kind !== "message.assistant"),
      ),
    };
    const noExemplar = "has no exemplar message.assistant";
    await expect(write(FRESH, partial, placedAt(home.path, WORKSPACE))).rejects.toThrow(noExemplar);
    expect(existsSync(databasePath(home.path))).toBe(false);
    expect(existsSync(join(home.path, ".local"))).toBe(false);

    // A home named with a trailing slash keeps the home itself.
    await expect(write(FRESH, partial, placedAt(`${home.path}/`, WORKSPACE))).rejects.toThrow(
      noExemplar,
    );
    expect(existsSync(home.path)).toBe(true);
    expect(existsSync(join(home.path, ".local"))).toBe(false);

    // A directory that stood before the write stays; only what the write made goes.
    mkdirSync(join(home.path, ".local", "share"), { recursive: true });
    await expect(write(FRESH, partial, placedAt(home.path, WORKSPACE))).rejects.toThrow(noExemplar);
    expect(existsSync(join(home.path, ".local", "share"))).toBe(true);
    expect(existsSync(join(home.path, ".local", "share", "opencode"))).toBe(false);

    // The same document again is refused once the store exists, by the session id it already holds.
    const files = await write(FRESH, PROFILE, placedAt(home.path, WORKSPACE));
    await expect(write(FRESH, PROFILE, placedAt(home.path, WORKSPACE))).rejects.toThrow(
      /refuses trajectory_id\b.*(?<![\w-])ses_fresh00000000000000000000001(?![\w-])/,
    );
    const back = await readStore(home.path, files.sessionId);
    expect(back.trajectory.trajectories).toHaveLength(1);
    expect(tableRows(files.paths[0] ?? "", "session_v2", "id")).toHaveLength(1);
  },
  STORE_CAP,
);

test("an agent step with no model name anywhere is the writer's own error before anything is created, once nothing is named under the step's model or the agent's; an empty provider is refused by its path, the agent's standing for a step's", async () => {
  using home = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-rt-model-"));

  const [entry] = FRESH_TRAJECTORY.trajectories;
  if (entry === undefined) throw new Error("the fresh document is short");

  const agent = omit(entry.trajectory.agent, ["model"]);
  // The fresh trajectory with the agent's model as given and each agent step's as given, none by default, the
  // first agent step carrying `more`.
  const firstAgent = entry.steps.findIndex((step) => step.source === "agent");
  const modelled = (
    agentModel: ModelMetadata | undefined,
    stepModel?: ModelMetadata,
    more: Partial<Step> = {},
  ): SessionDocument => ({
    blobs: new Map(),
    trajectory: {
      ...FRESH_TRAJECTORY,
      trajectories: [
        {
          ...entry,
          trajectory: {
            ...entry.trajectory,
            agent: agentModel === undefined ? agent : { ...agent, model: agentModel },
          },
          steps: entry.steps.map((step, index) => {
            const carried = index === firstAgent ? { ...step, ...more } : step;

            return stepModel === undefined || step.source !== "agent"
              ? omit(carried, ["model"])
              : { ...carried, model: stepModel };
          }),
        },
      ],
    },
  });
  const named = (document: SessionDocument): string[] =>
    unsupportedFields(document.trajectory, document.blobs).map((field) => field.path);
  const unwritten = write(modelled(undefined), PROFILE, placedAt(home.path, WORKSPACE));
  await expect(unwritten).rejects.toBeInstanceOf(UnwritableDocumentError);
  await expect(unwritten).rejects.toMatchObject({ path: "steps[1]" });
  expect(existsSync(join(home.path, ".local"))).toBe(false);

  // A nameless agent model beside a step naming a model one catalog row lists, and an empty provider on an agent
  // model the steps inherit: the pass names the field by its path and throws nothing, since the pass after the drop
  // resolves what is left, so the drop writes the model under the one row.
  const copilotOnly = "mai-code-2";
  const namelessAgent = modelled({ reasoning_effort: "high" }, { name: copilotOnly });
  expect(named(namelessAgent)).toEqual(["agent.model"]);
  const inherited = modelled({ name: copilotOnly, provider: "" });
  expect(named(inherited)).toEqual(["agent.model.provider"]);
  // A compaction on the agent step goes by itself and the step is judged by its own kind: the agent model named
  // on the header is named all the same, so nothing is thrown here either.
  const withCompaction = modelled(
    { reasoning_effort: "high" },
    { name: copilotOnly },
    { compaction: { trigger: "auto", summary: "Earlier work" } },
  );
  expect(named(withCompaction)).toEqual(["agent.model", "steps[1].compaction"]);
  for (const [document, at] of [
    [namelessAgent, "steps[1].model"],
    [inherited, "agent.model"],
    [withCompaction, "steps[1].model"],
  ] as const) {
    using dropped = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-rt-model-"));
    const { written, dropped: refused } = await writeLessRefused(
      harness,
      document,
      PROFILE,
      placedAt(dropped.path, WORKSPACE),
      async () => new Map(),
    );
    expect(refused.map((field) => field.path)).toEqual(named(document));
    const back = await readStore(dropped.path, written.sessionId);
    const [root] = back.trajectory.trajectories;
    const model = at === "agent.model" ? root?.trajectory.agent.model : root?.steps[1]?.model;
    expect(model).toEqual({ name: copilotOnly, provider: "github-copilot" });
  }

  const emptyProvider: SessionDocument = {
    blobs: new Map(),
    trajectory: {
      ...FRESH_TRAJECTORY,
      trajectories: [
        {
          ...entry,
          trajectory: {
            ...entry.trajectory,
            agent: { ...agent, model: { name: "example-model", provider: "" } },
          },
        },
      ],
    },
  };
  // One pass names the empty provider by its path; the write's admit drops it and walks on, where the model is one
  // no entry lists, so the write refuses the document whole by the same path before anything is created.
  expect(named(emptyProvider)).toEqual(["agent.model.provider"]);
  const whole = await refusalOf(emptyProvider, home.path);
  expect(whole).toBeInstanceOf(UnwritableDocumentError);
  expect((whole as UnwritableDocumentError).path).toBe("agent.model.provider");
  expect(existsSync(join(home.path, ".local"))).toBe(false);

  // A name that is no reference tail (a second `#`), and a provider whose `/` the reference's split would lend to
  // the id, each refuse the document whole by their own path before anything is created.
  const doubled = await refusalOf(
    modelled({ name: "claude-opus-5#high#extra", provider: "anthropic" }),
    home.path,
  );
  expect(doubled).toMatchObject({
    path: "agent.model.name",
    message: expect.stringContaining("is no model reference the harness reads"),
  });
  const slashed = await refusalOf(modelled({ name: "example-model", provider: "a/b" }), home.path);
  expect(slashed).toMatchObject({
    path: "agent.model.provider",
    message: expect.stringContaining('"a/b" is no provider id the harness reads'),
  });
  // A step naming its model borrows the agent's provider, so the provider's refusal names the agent's field.
  const borrowed = await refusalOf(
    modelled({ name: "example-model", provider: "a/b" }, { name: "example-model" }),
    home.path,
  );
  expect(borrowed).toMatchObject({ path: "agent.model.provider" });
  expect(existsSync(join(home.path, ".local"))).toBe(false);
});

// Builds or writes the fixture store.
test(
  "a session already in the store is refused, and so is a document with two roots",
  async () => {
    using home = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-rt-refuse-"));

    await write(FRESH, PROFILE, placedAt(home.path, WORKSPACE));
    // A collision is the destination's state: a plain error with its own message, not the document's class.
    const collision = await write(FRESH, PROFILE, placedAt(home.path, WORKSPACE)).then(
      () => undefined,
      (thrown: unknown) => thrown,
    );
    expect(collision).toBeInstanceOf(Error);
    expect(collision).not.toBeInstanceOf(UnwritableDocumentError);
    expect((collision as Error).message).toMatch(
      /refuses trajectory_id\b.*(?<![\w-])ses_fresh00000000000000000000001(?![\w-])/,
    );
    // A document with no trajectory is one no drop makes writable: the shared error, as the CLI's workspace default
    // raises it, so both paths say one thing.
    const rootless = await write(
      { ...FRESH, trajectory: { ...FRESH_TRAJECTORY, trajectories: [] } },
      PROFILE,
      placedAt(join(home.path, "rootless"), WORKSPACE),
    ).then(
      () => undefined,
      (thrown: unknown) => thrown,
    );
    expect(rootless).toBeInstanceOf(UnwritableDocumentError);
    expect(rootless).toMatchObject({
      harness: undefined,
      path: undefined,
      why: expect.stringContaining("no trajectory"),
    });
    expect(existsSync(join(home.path, "rootless"))).toBe(false);
    const twoRoots: SessionDocument = {
      blobs: FRESH.blobs,
      trajectory: {
        ...FRESH_TRAJECTORY,
        trajectories: FRESH_TRAJECTORY.trajectories.flatMap((entry) => [
          entry,
          { ...entry, trajectory_id: "ses_other" },
        ]),
      },
    };
    expect(refusedPaths(await refusalOf(twoRoots, join(home.path, "two")))).toEqual([
      "trajectories[1]",
    ]);
    expect(existsSync(join(home.path, "two"))).toBe(false);
    // A root naming a parent is refused at the field, as the other three harnesses refuse it, and a parentless
    // trajectory after it goes whole as unreachable, the first candidate staying the session; dropped, the root
    // is parentless and writes as the session.
    const parentedCases: readonly (readonly [string, AtifTrajectory, string[]])[] = [
      ["parented", PARENTED_ROOT.edit(FRESH_TRAJECTORY), [PARENTED_ROOT.path]],
      ["mixed", PARENTED_ROOT.edit(twoRoots.trajectory), [PARENTED_ROOT.path, "trajectories[1]"]],
    ];
    for (const [name, trajectory, paths] of parentedCases) {
      const refused = await refusalOf({ blobs: FRESH.blobs, trajectory }, join(home.path, name));
      expect(refusedPaths(refused).toSorted()).toEqual(paths);
      expect(existsSync(join(home.path, name))).toBe(false);
      const less = await write(
        { blobs: FRESH.blobs, trajectory: withoutFields(trajectory, paths) },
        PROFILE,
        placedAt(join(home.path, `${name}-less`), WORKSPACE),
      );
      expect(less.sessionId).toBe("ses_fresh00000000000000000000001");
    }
  },
  STORE_CAP,
);

for (const { name, edit, paths } of ACTION_REFUSALS) {
  test(`the writer refuses ${name} by its path`, async () => {
    using home = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-rt-refusal-"));

    const steps = FRESH_TRAJECTORY.trajectories[0]?.steps ?? [];
    const edited = updateInUnsafe(steps, [1], edit) as Step[];
    const document: SessionDocument = {
      blobs: FRESH.blobs,
      trajectory: {
        ...FRESH_TRAJECTORY,
        trajectories: FRESH_TRAJECTORY.trajectories.map((entry) => ({ ...entry, steps: edited })),
      },
    };
    const error = await refusalOf(document, home.path);
    expect(refusedPaths(error).toSorted()).toEqual(
      paths.map((own) => `steps[1].${own}`).toSorted(),
    );
    expect(existsSync(join(home.path, ".local"))).toBe(false);
  });
}

const REFUSED: readonly { readonly name: string; readonly step: Step; readonly path: string }[] = [
  // A system step with no compaction has no row, so the step is refused whole.
  {
    name: "a system step without a compaction",
    step: {
      source: "system",
      start_time: "2026-02-01T08:00:05.000Z",
      content: [{ type: "text", text: "note" }],
    },
    path: "steps[3]",
  },
  {
    name: "an agent step carrying a compaction",
    step: {
      source: "agent",
      start_time: "2026-02-01T08:00:05.000Z",
      compaction: { trigger: "auto", summary: "## Objective\n- x" },
    },
    path: "steps[3].compaction",
  },
];

for (const { name, step, path } of REFUSED) {
  test(`${name} is refused by its path`, async () => {
    using home = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-rt-refused-"));

    const document: SessionDocument = {
      blobs: FRESH.blobs,
      trajectory: {
        ...FRESH_TRAJECTORY,
        trajectories: FRESH_TRAJECTORY.trajectories.map((entry) => ({
          ...entry,
          steps: [...entry.steps, step],
        })),
      },
    };
    expect(refusedPaths(await refusalOf(document, home.path))).toEqual([path]);
  });
}

test("a blob that does not hash to its digest is the document's defect, the writer's own error before anything is created", async () => {
  using home = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-rt-blob-"));

  const digest =
    "urn:sha256:0000000000000000000000000000000000000000000000000000000000000000" as const;
  const steps = FRESH_TRAJECTORY.trajectories[0]?.steps ?? [];
  const withImage = updateInUnsafe(
    steps,
    [0, "content"],
    (content: readonly ContentPart[]): ContentPart[] => [
      ...content,
      { type: "image", source: { digest, media_type: "image/png", filename: "x.png" } },
    ],
  ) as Step[];
  const document: SessionDocument = {
    blobs: new Map([[digest, new Uint8Array([1, 2, 3])]]),
    trajectory: {
      ...FRESH_TRAJECTORY,
      trajectories: FRESH_TRAJECTORY.trajectories.map((entry) => ({
        ...entry,
        steps: withImage,
      })),
    },
  };
  const unhashed = write(document, PROFILE, placedAt(home.path, WORKSPACE));
  await expect(unhashed).rejects.toBeInstanceOf(UnwritableDocumentError);
  await expect(unhashed).rejects.toMatchObject({ path: "steps[0].content[1].source.digest" });
  expect(existsSync(join(home.path, ".local"))).toBe(false);
});

// A metrics record equal to what its own row reads back passes whatever its shape; a key with no column beside it
// is refused by its path alone, so the one drop leaves the row's own reading.
// Builds or writes the fixture store.
test(
  "a key with no column beside a row's own cost-only reading is refused by its path alone",
  async () => {
    using root = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-rt-cost-only-"));
    const source = join(root.path, "source");

    const rows = withRows((row) => {
      if (row.id !== "msg_example0000000000000000a2") return row;

      const rest = omit(dataOf(row), ["tokens", "cost"]);

      return { ...row, data: { ...rest, cost: 0.25 } };
    });
    buildStore(source, fixture<SchemaFixture>("schema.json"), rows);
    const document = await readStore(source);
    const [entry] = document.trajectory.trajectories;
    if (entry === undefined) throw new Error("the fixture has no trajectory");

    expect(entry.steps[2]?.metrics).toEqual({ cost_usd: 0.25 });
    const steps = setInUnsafe(entry.steps, [2, "metrics", "duration_ms"], 5) as Step[];
    const timed = {
      blobs: document.blobs,
      trajectory: { ...document.trajectory, trajectories: [{ ...entry, steps }] },
    };
    const named = refusedPaths(await refusalOf(timed, join(root.path, "timed")));
    expect(named).toEqual(["steps[2].metrics.duration_ms"]);
    const dropped = { ...timed, trajectory: withoutFields(timed.trajectory, named) };
    const files = await write(dropped, PROFILE, placedAt(join(root.path, "less"), WORKSPACE));
    const back = await readStore(join(root.path, "less"), files.sessionId);
    expect(back.trajectory.trajectories[0]?.steps[2]?.metrics).toEqual({ cost_usd: 0.25 });
  },
  STORE_CAP,
);

// The walk and the writer judge a row's own usage by one rule: carried counts equal to what the row reads as, an
// explicit zero of a count the columns cannot hold set aside and named by its path.
// Builds or writes the fixture store.
test(
  "a cost-only reading writes the usage as read; an empty extensions map and a zero count beside it are each named alone",
  async () => {
    using root = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-cost-only-"));

    const rows = withRows((row) => {
      if (row.id !== "msg_example0000000000000000a2") return row;

      const rest = omit(dataOf(row), ["tokens", "cost"]);

      return { ...row, data: { ...rest, cost: 0.25 } };
    });
    buildStore(join(root.path, "source"), fixture<SchemaFixture>("schema.json"), rows);
    const document = await readStore(join(root.path, "source"));
    // An empty extensions map is refused by its path (the shared leaf check: no store carries one); dropped, the
    // cost-only usage writes back as read.
    const withExtensions = editStep(
      document,
      stepWithId("msg_example0000000000000000a2"),
      (step) => ({
        ...step,
        metrics: { cost_usd: 0.25, extensions: {} },
      }),
    );
    const mapNamed = refusedPaths(await refusalOf(withExtensions, join(root.path, "ext-refused")));
    expect(mapNamed).toEqual(["steps[2].metrics.extensions"]);
    const files = await write(
      { ...withExtensions, trajectory: withoutFields(withExtensions.trajectory, mapNamed) },
      PROFILE,
      placedAt(join(root.path, "ext"), WORKSPACE),
    );
    const back = await readStore(join(root.path, "ext"), files.sessionId);
    expect(back.trajectory.trajectories[0]?.steps[2]?.metrics).toEqual({ cost_usd: 0.25 });

    const withZero = editStep(document, stepWithId("msg_example0000000000000000a2"), (step) => ({
      ...step,
      metrics: { cost_usd: 0.25, cache_read_tokens: 0 },
    }));
    const named = refusedPaths(await refusalOf(withZero, join(root.path, "zero")));
    expect(named).toEqual(["steps[2].metrics.cache_read_tokens"]);
    const less = { ...withZero, trajectory: withoutFields(withZero.trajectory, named) };
    const again = await write(less, PROFILE, placedAt(join(root.path, "less"), WORKSPACE));
    const reduced = await readStore(join(root.path, "less"), again.sessionId);
    expect(reduced.trajectory.trajectories[0]?.steps[2]?.metrics).toEqual({ cost_usd: 0.25 });
  },
  STORE_CAP,
);

// The store keys a message row by its id and brands it with msg_: an idle row's id another row carries, and a step
// id outside the brand, are refused by their paths; dropped, the writer mints ids and the document writes.
// Builds or writes the fixture store.
test(
  "a message id another row carries, or one outside the store's brand, is refused by its path",
  async () => {
    using root = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-message-ids-"));

    buildStore(
      join(root.path, "source"),
      fixture<SchemaFixture>("schema.json"),
      fixture<RowsFixture>("session.json"),
    );
    const document = await readStore(join(root.path, "source"));
    const withRecord = (step: Step, patch: (record: JsonObject) => JsonObject): Step => {
      const payload = step.extensions?.[VERBATIM_EXTENSION_NAMESPACE] ?? {};
      const record = (payload.record ?? {}) as JsonObject;

      return {
        ...step,
        extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { ...payload, record: patch(record) } },
      };
    };
    const idleOwner = (step: Step): boolean =>
      Array.isArray(verbatimExtension("step", step)?.record.idle);
    const steps = document.trajectory.trajectories[0]?.steps ?? [];
    const owner = steps.findIndex(idleOwner);
    const duplicate = editStep(
      document,
      (step) => step === steps[owner],
      (step) =>
        withRecord(step, (record) =>
          setInUnsafe(record, ["idle", 0, "id"], "msg_example0000000000000000u1"),
        ),
    );
    expect(refusedPaths(await refusalOf(duplicate, join(root.path, "duplicate")))).toEqual([
      `steps[${owner}].extensions[${NAMESPACE}].record.idle[0].id`,
    ]);

    const branded = editStep(document, stepWithId(A1), (step) =>
      withRecord(step, (record) => ({ ...record, id: "evt_example00000000000000001" })),
    );
    const named = refusedPaths(await refusalOf(branded, join(root.path, "branded")));
    expect(named).toEqual([`steps[1].extensions[${NAMESPACE}].record.id`]);
    const less = { ...branded, trajectory: withoutFields(branded.trajectory, named) };
    const files = await write(less, PROFILE, placedAt(join(root.path, "less"), WORKSPACE));
    const ids = tableRows(files.paths[0] ?? "", "session_message", "seq").map((row) =>
      String(row.id),
    );
    expect(ids.every((id) => id.startsWith("msg_"))).toBe(true);
    expect(new Set(ids).size).toBe(ids.length);
  },
  STORE_CAP,
);

// 2.7.0 may store a user file as a reference to its blob directory (media:<sha256>, the bytes at <data>/blobs/<hash>):
// the reader takes the bytes from that file, the reference stays under the record and is refused by its path (the
// writer lays no blob row or file; measured: an unmapped reference resumes unavailable), and a reference without its
// blob file is refused by name.
// Builds or writes the fixture store.
test(
  "a media reference reads its bytes from the store's blob file, is refused under the record by its path, writes back as the document less it, and names its missing blob",
  async () => {
    using root = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-media-ref-"));

    const rows = mediaRows((file) => ({ ...file, description: "a dot", mention: MENTION }));
    const home = join(root.path, "source");
    const database = buildStore(home, fixture<SchemaFixture>("schema.json"), rows);
    await expect(readStore(home)).rejects.toThrow(`media:${MEDIA_HASH}`);

    withBlob(database);
    const document = await readStore(home);
    const step = document.trajectory.trajectories[0]?.steps.find(stepWithId(U2));
    const image = step?.content?.[1];
    expect(image?.type === "image" ? image.source.digest : undefined).toBe(
      `urn:sha256:${MEDIA_HASH}`,
    );
    const {
      written: files,
      document: less,
      dropped: refused,
    } = await writeLessRefused(
      harness,
      document,
      PROFILE,
      placedAt(join(root.path, "inline"), WORKSPACE),
      async () => new Map(),
    );
    expect(refused.map((field) => field.path)).toEqual([
      fieldPath("steps", 4, ...RECORD_KEYS, "files", 0, "uri"),
    ]);
    const written = writtenData(files.paths[0] ?? "", "session_message", messageRow(U2))
      .files as Record<string, unknown>[];
    // The attachment the dropped reference described is the one written: its bytes inline, its own keys as read.
    expect(written[0]).toEqual({
      mime: "image/png",
      source: { type: "inline" },
      name: "dot.png",
      description: "a dot",
      mention: MENTION,
      data: SECOND_PIXEL,
    });
    // The record kept the bytes' digest under `data`, as it does for inline bytes, so the written store reads
    // back as the document less the reference: nothing of the entry went beside the path named.
    const back = await readStore(join(root.path, "inline"), files.sessionId);
    const recordOf = (made: SessionDocument): unknown =>
      verbatimExtension("step", made.trajectory.trajectories[0]?.steps.find(stepWithId(U2)) ?? {})
        ?.record.files;
    expect(recordOf(back)).toEqual(recordOf(less));
    // The reference of an attachment the step dropped is never written, so it is nothing to refuse.
    const dropped = editStep(document, stepWithId(U2), (step) => ({
      ...step,
      content: (step.content ?? []).filter((part) => part.type === "text"),
    }));
    const gone = await write(dropped, PROFILE, placedAt(join(root.path, "gone"), WORKSPACE));
    expect(writtenData(gone.paths[0] ?? "", "session_message", messageRow(U2)).files).toEqual([]);
  },
  STORE_CAP,
);

// The walk holds every retained record to the reader's shape: a files entry that is no object fails the record
// schema, so the record goes whole (the map with it, its one namespace) rather than meeting the writer.
// Builds or writes the fixture store.
test(
  "a files entry of the record that is no object takes the record whole",
  async () => {
    using root = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-file-record-"));

    buildStore(
      join(root.path, "source"),
      fixture<SchemaFixture>("schema.json"),
      fixture<RowsFixture>("session.json"),
    );
    const document = await readStore(join(root.path, "source"));
    const broken = editStep(document, stepWithId(U2), (step) => {
      const payload = step.extensions?.[VERBATIM_EXTENSION_NAMESPACE] ?? {};
      const record = (payload.record ?? {}) as JsonObject;

      return {
        ...step,
        extensions: {
          [VERBATIM_EXTENSION_NAMESPACE]: { ...payload, record: { ...record, files: [null] } },
        },
      };
    });
    const named = refusedPaths(await refusalOf(broken, join(root.path, "refused")));
    expect(named).toEqual(["steps[4].extensions"]);
    const less = { ...broken, trajectory: withoutFields(broken.trajectory, named) };
    await write(less, PROFILE, placedAt(join(root.path, "less"), WORKSPACE));
  },
  STORE_CAP,
);

// A step whose record kept no usage has none to write back as read: its metrics are held to the columns, so an
// empty record, one with no column key, and one of a zero cost alone go whole (GAPS `atif-fields`).
test.each([
  ["empty", {}],
  ["with no column key", { duration_ms: 10 }],
  ["of a zero cost alone", { cost_usd: 0 }],
])("a fresh step's metrics %s go whole", async (_name, metrics) => {
  using home = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-fresh-metrics-"));

  const [entry] = FRESH_TRAJECTORY.trajectories;
  if (entry === undefined) throw new Error("the fresh document has no trajectory");

  const steps = setInUnsafe(entry.steps, [1, "metrics"], metrics) as Step[];
  const document = {
    blobs: new Map(),
    trajectory: { ...FRESH_TRAJECTORY, trajectories: [{ ...entry, steps }] },
  };
  expect(refusedPaths(await refusalOf(document, home.path))).toEqual(["steps[1].metrics"]);
});

// The writer gives each surviving attachment the first unused record of its identity in record order, and the walk
// consumes the records the same way: of two attachments with one identity (the same bytes, mime, and name), the
// first inline and the second a media reference, deleting the second leaves the reference to a record nothing is
// written from, so nothing is named, while keeping both names the reference alone. A name the encoding pass drops
// counts as absent on the one pass, so a twin that becomes one by that drop is told on the same pass.
test(
  "a media reference behind a deleted twin of an inline attachment is unnamed, behind a kept twin named alone, and a twin by an uncarried name told on one pass",
  async () => {
    using root = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-media-twin-"));
    const twins = (name: string | undefined): RowsFixture =>
      withRows((row) => {
        if (row.id !== U2) return row;

        const data = dataOf(row);
        const [first] = data.files as Record<string, unknown>[];
        const rest = first === undefined ? {} : omit(first, ["data", "name"]);
        const named = name === undefined ? {} : { name };

        return {
          ...row,
          data: {
            ...data,
            files: [
              { ...rest, ...named, description: "first", data: SECOND_PIXEL },
              { ...rest, ...named, description: "second", uri: `media:${MEDIA_HASH}` },
            ],
          },
        };
      });
    const home = join(root.path, "source");
    withBlob(buildStore(home, fixture<SchemaFixture>("schema.json"), twins("dot.png")));
    const document = await readStore(home);
    const twinGone = editStep(document, stepWithId(U2), (step) => ({
      ...step,
      content: (step.content ?? []).slice(0, 2),
    }));
    expect(await refusalOf(twinGone, join(root.path, "twin-gone"))).toBeUndefined();
    const written = writtenData(
      databasePath(join(root.path, "twin-gone")),
      "session_message",
      messageRow(U2),
    );
    expect(written.files).toEqual([
      {
        mime: "image/png",
        source: { type: "inline" },
        name: "dot.png",
        description: "first",
        data: SECOND_PIXEL,
      },
    ]);
    const reference = fieldPath("steps", 4, ...RECORD_KEYS, "files", 1, "uri");
    expect(refusedPaths(await refusalOf(document, join(root.path, "both")))).toEqual([reference]);

    const nameless = join(root.path, "nameless");
    withBlob(buildStore(nameless, fixture<SchemaFixture>("schema.json"), twins(undefined)));
    const unnamed = await readStore(nameless);
    const misnamed = editStep(unnamed, stepWithId(U2), (step) =>
      setInUnsafe(step, ["content", 2, "source", "filename"], "dot\uD800.png"),
    );
    const { paths } = expectOnePass(
      (trajectory) => unsupportedFields(trajectory, misnamed.blobs),
      misnamed.trajectory,
      "a twin by an uncarried name",
    );
    expect(paths.toSorted()).toEqual(
      [fieldPath("steps", 4, "content", 2, "source", "filename"), reference].toSorted(),
    );
  },
  STORE_CAP,
);

// A media reference is refused only for an attachment the step still carries once its own drops are made: a part
// the walk refuses whole takes its reference with it, unnamed, and the reduced step writes without the file.
// Builds or writes the fixture store.
test(
  "an attachment refused whole leaves its media reference unnamed, and the reduced step writes without it",
  async () => {
    using root = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-media-gone-"));

    const home = join(root.path, "source");
    withBlob(buildStore(home, fixture<SchemaFixture>("schema.json"), mediaRows()));
    const document = await readStore(home);
    const moved = editStep(document, stepWithId(U2), (step) => ({
      ...step,
      content: [...(step.content ?? [])].reverse(),
    }));
    const retyped = editStep(document, stepWithId(U2), (step) => ({
      ...step,
      content: (step.content ?? []).map((part) =>
        part.type === "image" ? { ...part, type: "document" } : part,
      ),
    }));
    const shapes: readonly [string, SessionDocument, number][] = [
      ["moved before the text", moved, 0],
      ["retyped against its mime", retyped, 1],
    ];
    for (const [name, edited, index] of shapes) {
      const named = refusedPaths(await refusalOf(edited, join(root.path, `${index}-refused`)));
      expect(named, name).toEqual([`steps[4].content[${index}]`]);
      const less = { ...edited, trajectory: withoutFields(edited.trajectory, named) };
      const files = await write(
        less,
        PROFILE,
        placedAt(join(root.path, `${index}-less`), WORKSPACE),
      );
      expect(writtenData(files.paths[0] ?? "", "session_message", messageRow(U2)).files).toEqual(
        [],
      );
    }
  },
  STORE_CAP,
);

// The store's time columns and a row's `time` fields are integers of milliseconds (`instantOf` on write,
// `toISOString` on read), so a finer fraction counted as the column's own instant and a leap second as no instant
// (the writer fell back to the session's creation): either passed the writer unnamed and read back as another time.
// The walk names each by its path under the store's count; a time at the millisecond reads back as given.
test.each([
  ["a fraction past the millisecond", (start: string) => `${start.slice(0, -1)}5Z`],
  ["a leap second", (start: string) => `${start.slice(0, 11)}23:59:60Z`],
])(
  "%s on a step's start is refused by its path, and a start at the millisecond reads back as given",
  async (_name, finer) => {
    using root = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-time-precision-"));
    const document = await fixtureDocument();
    const steps = document.trajectory.trajectories[0]?.steps ?? [];
    const index = steps.findIndex(stepWithId(A1));
    const start = steps[index]?.start_time;
    if (start === undefined) throw new Error("the fixture's step A1 names no start");

    const retimed = (time: string): SessionDocument =>
      editStep(document, stepWithId(A1), (step) => ({ ...step, start_time: time }));
    const fields = unsupportedFields(retimed(finer(start)).trajectory, document.blobs);
    expect(fields.map((field) => field.path)).toEqual([fieldPath("steps", index, "start_time")]);
    expect(fields[0]?.why).toContain("count of milliseconds");

    const moved = `${start.slice(0, -2)}${start.at(-2) === "9" ? "0" : "9"}Z`;
    const written = await write(
      retimed(moved),
      PROFILE,
      placedAt(join(root.path, "target"), WORKSPACE),
    );
    const back = await readStore(join(root.path, "target"));
    expect(written.paths.length).toBeGreaterThan(0);
    expect(back.trajectory.trajectories[0]?.steps[index]?.start_time).toBe(moved);
  },
);

// The columns count a time by its digits, through the ATIF parser: a millisecond spelled wide (`.0010000000Z`,
// every digit past the third a zero) is the millisecond its digits say, where Date.parse reads such a width by
// rules of its own (V8 gives `.010Z`).
test("a millisecond spelled with ten fraction digits writes the column its digits say and reads back at three", async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-wide-fraction-"));
  const document = await fixtureDocument();
  const steps = document.trajectory.trajectories[0]?.steps ?? [];
  const index = steps.findIndex(stepWithId(A1));
  const start = steps[index]?.start_time;
  if (start === undefined || !/\.000Z$/.test(start)) {
    throw new Error(`the fixture's step A1 starts at ${start}, not on a whole second`);
  }

  const whole = start.slice(0, -5);
  const edited = editStep(document, stepWithId(A1), (step) => ({
    ...step,
    start_time: `${whole}.0010000000Z`,
  }));
  expect(unsupportedFields(edited.trajectory, document.blobs)).toEqual([]);
  const home = join(root.path, "target");
  const written = await write(edited, PROFILE, placedAt(home, WORKSPACE));
  const row = tableRows(written.paths[0] ?? "", "session_message", "seq").find(messageRow(A1));
  const back = await readStore(home);
  expect([row?.time_created, back.trajectory.trajectories[0]?.steps[index]?.start_time]).toEqual([
    Date.parse(start) + 1,
    `${whole}.001Z`,
  ]);
});

// A response's stop reason is judged on the calls that stand: a `completed` response whose only call goes (an
// unanswered call, which the store cannot hold) keeps its word, and the trajectory its status, in one pass; the
// written store reads both back.
test("a completed response whose only call is refused keeps its stop reason and the trajectory its status", async () => {
  const [entry] = FRESH_TRAJECTORY.trajectories;
  if (entry === undefined) throw new Error("the fresh document is short");

  const last = entry.steps.length - 1;
  const unanswered: Step = {
    source: "agent",
    content: [
      { type: "text", text: "Checking." },
      { type: "action", action_id: "call_1" },
    ],
    actions: [{ action_id: "call_1", name: "bash", arguments: { command: "true" } }],
    stop_reason: "completed",
  };
  const document: AtifTrajectory = {
    ...FRESH_TRAJECTORY,
    trajectories: [
      {
        ...entry,
        trajectory: { ...entry.trajectory, status: "completed" },
        steps: setInUnsafe(entry.steps, [last], unanswered),
      },
    ],
  };
  const { paths, reduced } = expectOnePass(
    (current) => unsupportedFields(current, new Map()),
    document,
    "the walk",
  );
  expect(paths.toSorted()).toEqual([`steps[${last}].actions`, `steps[${last}].content[1]`]);
  using home = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-rt-stop-"));

  await write({ trajectory: reduced, blobs: new Map() }, PROFILE, placedAt(home.path, WORKSPACE));
  const back = hydrate((await readStore(home.path)).trajectory).trajectories[0];

  expect(back?.steps[last]?.stop_reason).toBe("completed");
  expect(back?.trajectory.status).toBe("completed");
});

// A turn row is held to the schema the reader wrote it by, as every retained record is: an agent-switched entry
// without its agent is no row 2.7.0 decodes (session-message.ts AgentSelected), so the record goes whole, the map
// with it, and the step writes as one from elsewhere once it is dropped.
test("an agent-switched entry without its agent takes the record whole, and the step writes once it is dropped", async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-agent-switched-record-"));
  const document = await fixtureDocument();
  const steps = document.trajectory.trajectories[0]?.steps ?? [];
  const holder = steps.findIndex((step) =>
    ((verbatimExtension("step", step)?.record.idle as JsonObject[] | undefined) ?? []).some(
      (row) => row.type === "agent-switched",
    ),
  );
  expect(holder).toBeGreaterThan(-1);
  const agentless = editStep(
    document,
    (step) => step === steps[holder],
    (step) => {
      const payload = step.extensions?.[VERBATIM_EXTENSION_NAMESPACE] ?? {};
      const record = (payload.record ?? {}) as JsonObject;
      const idle = (record.idle as JsonObject[]).map((row) =>
        row.type === "agent-switched" ? omit(row, ["agent"]) : row,
      );

      return {
        ...step,
        extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { ...payload, record: { ...record, idle } } },
      };
    },
  );
  const named = refusedPaths(await refusalOf(agentless, join(root.path, "refused")));
  expect(named).toEqual([`steps[${holder}].extensions`]);
  const reduced = { ...agentless, trajectory: withoutFields(agentless.trajectory, named) };
  const less = join(root.path, "less");
  const files = await write(reduced, PROFILE, placedAt(less, WORKSPACE));
  const kinds = tableRows(files.paths[0] ?? "", "session_message", "seq").map((row) => row.type);
  expect(kinds.filter((kind) => kind === "agent-switched")).toEqual([]);
});

// The store keeps a completed result of several texts past the output limit as one cut text (tool-output.ts joins
// them), so the walk refuses it by its path; the shell tool cuts its first item alone and keeps the exit notice as
// its own item (measured), a failed call's result is written whole, and a short result stays several texts.
test("a completed result of several texts past the output limit is refused by its path; the shell tool's, a failed call's and a short one pass", () => {
  const long = { type: "text", text: `${"x".repeat(30_000)}\n` } as const;
  const past = { type: "text", text: `${"x".repeat(60_000)}\n` } as const;
  const short = { type: "text", text: "short\n" } as const;
  const withResult = (
    name: string,
    output: readonly { readonly type: "text"; readonly text: string }[],
    error?: { readonly code: string; readonly message: string },
  ): SessionDocument =>
    edited<Action>(FRESH, ["trajectories", 0, "steps", 1, "actions", 0], (action) => ({
      ...action,
      name,
      output: [...output],
      ...(error === undefined ? {} : { errored: true, error }),
    }));
  const pathsOf = (document: SessionDocument): string[] =>
    unsupportedFields(document.trajectory, new Map()).map((field) => field.path);

  expect(pathsOf(withResult("read", [long, long]))).toEqual(["steps[1].actions[0].output"]);
  expect(pathsOf(withResult("read", [long]))).toEqual([]);
  expect(pathsOf(withResult("read", [short, short]))).toEqual([]);
  expect(pathsOf(withResult("shell", [past, { type: "text", text: "Exit code: 1" }]))).toEqual([]);
  expect(
    pathsOf(withResult("read", [long, long], { code: "tool.execution", message: "boom" })),
  ).toEqual([]);
  // An item refused on its own (a lone surrogate) names its path once; the collapse is not refused beside it.
  expect(
    pathsOf(withResult("read", [long, { type: "text", text: `${"x".repeat(30_000)}\uD800` }])),
  ).toEqual(["steps[1].actions[0].output[1]"]);
});
