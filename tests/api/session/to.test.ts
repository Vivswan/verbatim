// `to` through the library: the result names the version it settled on, the session's files, and the workspace with
// its source (the caller's, else the trajectory's first environment, else the process's cwd). A store that cannot
// carry a field refuses by type before anything is written, `dropUnsupported` lists what it dropped, and a write
// that fails after the drop still names it.
//
// A document in memory writes what its file writes, and a malformed one is refused with the file's own error. The
// command tests pin the printed lines; this pins the records a caller gets and the errors it catches.
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempDisposableSync, realpathSync, symlinkSync } from "node:fs";
import { realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setInUnsafe } from "@thi.ng/paths";
import { attemptAsync, omit, pick } from "es-toolkit";
import { jsonl } from "js-jsonl";
import {
  type AtifTrajectory,
  from,
  type ResolvedHarness,
  resolveHarness,
  type SessionDocument,
  type Step,
  sessionDocumentOf,
  type TrajectoryWithSteps,
  to,
  UnsupportedFieldsError,
  UnwritableDocumentError,
  WriteAfterDropError,
  writeAtif,
} from "../../../src/api/entry/index.ts";
import { recordedCwd } from "../../../src/api/session/to.ts";
import { readAtifFile } from "../../../src/atif/v2/read.ts";
import { harness as claudeCode } from "../../../src/harnesses/claude-code/harness/harness.ts";
import type { ApiRequestRow } from "../../../src/harnesses/claude-code/harness/records.ts";
import { readSession } from "../../../src/harnesses/claude-code/session/read.ts";
import { readRows } from "../../../src/harnesses/claude-code/store/rows.ts";
import { harness as codex } from "../../../src/harnesses/codex/harness/harness.ts";
import { NPM_REGISTRY_VARIABLE } from "../../../src/harnesses/contract/harness/npm.ts";
import { printHarnessRef } from "../../../src/harnesses/contract/records/records.ts";
import { harness as opencode } from "../../../src/harnesses/opencode/harness/harness.ts";
import { OWN_PROVIDER } from "../../../src/harnesses/opencode/harness/provider.ts";
import { FRESH } from "../../../src/profile/probe/suite/fresh.ts";
import { underModel } from "../../../src/profile/probe/suite/util.ts";
import { probeDigest } from "../../../src/profile/store/digest.ts";
import { cacheRoot, PROBE_MODEL, profilePath } from "../../../src/profile/store/records.ts";
import { describeKey, writeProfile } from "../../../src/profile/store/store.ts";
import type { JsonObject } from "../../../src/shared/json.ts";
import {
  WORKSPACE as CLAUDE_WORKSPACE,
  FULL_SESSION,
  MIXED_STRINGS_SESSION,
  profileWithControl,
} from "../../harnesses/claude-code/harness/fixtures.ts";
import { withRecordedCwd } from "../../harnesses/example/harness/fixtures.ts";
import { endedDocument } from "../../harnesses/opencode/harness/refusals.ts";
import { rejection } from "../../helpers/atif/refusal.ts";
import { atifText } from "../../helpers/atif/text.ts";
import { STORE_CAP } from "../../helpers/host/constants.ts";
import { withVariable } from "../../helpers/host/env.ts";
import { listed, lockedDirectory } from "../../helpers/host/fs.ts";
import { expectUnfetched, unreachableRegistry } from "../../helpers/host/npm.ts";
import { cacheScope } from "../../helpers/profile/cache.ts";
import { BUILD_CAP } from "../../helpers/profile/constants.ts";
import { builtExample, builtProfile, type SuiteFixture } from "../../helpers/profile/example.ts";
import { fixtureProfile } from "../../helpers/profile/fixtures.ts";

setDefaultTimeout(STORE_CAP);

// The codex fixture profile, planted in the launcher's cache so its version needs no binary: the one plug-in among
// the CLI's with a store that cannot carry what the suite's trajectories say, and the two paths it names for LONG
// (a failing call's error, which no rollout field holds, and its flag, which the output text does not carry).
const CODEX_ID = fixtureProfile(codex).harness;
const CODEX: ResolvedHarness = { ...CODEX_ID, binary: undefined };
const CODEX_REFUSES = ["steps[4].actions[0].error", "steps[4].actions[0].errored"];
// The suite's fresh trajectory as `from` hands a document over: in memory, with no blobs.
const FRESH_DOCUMENT: SessionDocument = { trajectory: FRESH.trajectory, blobs: new Map() };

// The fields of a refusal a caller reads, compared whole between the two inputs.
const SHOWN = ["name", "rule", "detail", "line", "message"] as const;

/**
 * One malformed shape, made on the document in memory and on the records of the file written from it alike; a hole
 * among the file's records is an empty line.
 */
interface Malformed {
  readonly name: string;
  readonly object: (document: AtifTrajectory) => AtifTrajectory;
  readonly file: (records: JsonObject[]) => (JsonObject | undefined)[];
}

/** A list of `length` holes with `items` at their indexes: what `new Array(n)` and an assignment make. */
function sparse<T>(length: number, items: Readonly<Record<number, T>>): T[] {
  return Object.assign(new Array<T>(length), items);
}

/** The records with the one of the step numbered `stepId` changed by `change`; undefined is an empty line. */
function onStep(
  records: JsonObject[],
  stepId: number,
  change: (record: JsonObject) => JsonObject | undefined,
): (JsonObject | undefined)[] {
  return records.map((record) =>
    record.type === "step" && (record.step as JsonObject).step_id === stepId
      ? change(record)
      : record,
  );
}

/** The records with the meta line's `meta` replaced by `meta`. */
function withMeta(records: JsonObject[], meta: JsonObject | undefined): JsonObject[] {
  const [header, ...rest] = records;
  const first = header as JsonObject;

  return [meta === undefined ? omit(first, ["meta"]) : { ...first, meta }, ...rest];
}

// One fault per case, so the first error Ajv names is the same from either spelling; Ajv promises no order among
// several.
const MALFORMED: readonly Malformed[] = [
  {
    name: "no meta",
    object: (document) => omit(document, ["meta"]) as unknown as AtifTrajectory,
    file: (records) => withMeta(records, undefined),
  },
  {
    name: "another schema version",
    object: (document) => setInUnsafe(document, ["meta", "schema_version"], "ATIF-v1.0"),
    file: ([header, ...rest]) => [
      setInUnsafe(header as JsonObject, ["meta", "schema_version"], "ATIF-v1.0"),
      ...rest,
    ],
  },
  {
    name: "an events document",
    object: (document) => setInUnsafe(document, ["meta", "document_type"], "events"),
    file: ([header, ...rest]) => [
      setInUnsafe(header as JsonObject, ["meta", "document_type"], "events"),
      ...rest,
    ],
  },
  {
    name: "an events document with no schema version",
    object: (document) =>
      ({ ...document, meta: { document_type: "events" } }) as unknown as AtifTrajectory,
    file: (records) => withMeta(records, { document_type: "events" }),
  },
  {
    name: "a session that is not an object",
    object: (document) => ({
      ...document,
      sessions: [{ type: "session", session_id: "probe-fresh", session: [] }],
    }),
    file: ([header, ...rest]) => [
      header,
      { type: "session", session_id: "probe-fresh", session: [] },
      ...rest,
    ],
  },
  {
    name: "an unknown key beside the trajectory",
    object: (document) => setInUnsafe(document, ["trajectories", 0, "extra"], 1),
    file: (records) =>
      records.map((record) =>
        record.type === "trajectory" ? setInUnsafe(record, ["extra"], 1) : record,
      ),
  },
  {
    name: "a hole among the steps",
    object: (document) => ({
      ...document,
      trajectories: document.trajectories.map((entry) => ({
        ...entry,
        steps: sparse(entry.steps.length, { 1: entry.steps[1] as Step }),
      })),
    }),
    file: (records) => onStep(records, 1, () => undefined),
  },
  {
    name: "a hole among the sessions",
    object: (document) => ({ ...document, sessions: sparse(1, {}) }),
    file: ([header, ...rest]) => [header, undefined, ...rest],
  },
  {
    name: "a hole among the trajectories",
    object: (document) => ({
      ...document,
      trajectories: sparse(2, { 0: document.trajectories[0] as TrajectoryWithSteps }),
    }),
    file: (records) => [...records, undefined],
  },
  {
    name: "a hole among the extensions",
    object: (document) => ({ ...document, extensions: sparse(1, {}) }),
    file: (records) => [...records, undefined],
  },
  {
    name: "a first step id with no steps",
    object: (document) => ({
      ...document,
      trajectories: document.trajectories.map((entry) => ({
        ...entry,
        trajectory: { ...entry.trajectory, first_step_id: 1 },
        steps: [],
      })),
    }),
    // The file as the document spells it: no manifest, no step count, and no step lines.
    file: (records) =>
      withMeta(records, { schema_version: "ATIF-v2.0", document_type: "trajectories" })
        .filter((record) => record.type !== "step")
        .map((record) =>
          record.type === "trajectory"
            ? setInUnsafe(
                setInUnsafe(record, ["trajectory", "first_step_id"], 1),
                ["trajectory", "step_count"],
                undefined,
              )
            : record,
        ),
  },
  {
    name: "an unknown key on a step",
    object: (document) => setInUnsafe(document, ["trajectories", 0, "steps", 0, "extra"], 1),
    file: (records) => onStep(records, 1, (record) => setInUnsafe(record, ["step", "extra"], 1)),
  },
  {
    name: "a trajectory without its agent",
    object: (document) =>
      setInUnsafe(document, ["trajectories", 0, "trajectory", "agent"], undefined),
    file: (records) =>
      records.map((record) =>
        record.type === "trajectory"
          ? setInUnsafe(record, ["trajectory", "agent"], undefined)
          : record,
      ),
  },
  {
    name: "a step whose actions are not a list",
    object: (document) => setInUnsafe(document, ["trajectories", 0, "steps", 1, "actions"], {}),
    file: (records) => onStep(records, 2, (record) => setInUnsafe(record, ["step", "actions"], {})),
  },
];

let fx: SuiteFixture;
let example: ResolvedHarness;

beforeAll(async () => {
  fx = await builtExample();
  example = await resolveHarness({ harness: { name: "example" } });
}, BUILD_CAP);

afterAll(async () => {
  await fx[Symbol.asyncDispose]();
});

test("the result names the settled version, the session's files, and the workspace by its source", async () => {
  const home = join(fx.work, "home");
  const cwdPath = join(fx.work, "with-cwd.atif.jsonl");
  await writeFile(cwdPath, atifText(withRecordedCwd(FRESH.trajectory, "/from/atif/")));

  const given = await to({ harness: example, atif: fx.atif("fresh"), home, workspace: "/w" });
  const fromTrajectory = await to({ harness: example, atif: cwdPath, home });
  // The directory the caller names is the claim whatever cwd the recording names, since the harness resumes on
  // this machine; an empty recording names no directory and claims nothing.
  const both = await to({ harness: example, atif: cwdPath, home, workspace: "/w" });
  const emptyGiven = await to({ harness: example, atif: cwdPath, home, workspace: "" });
  const emptyPath = join(fx.work, "empty-cwd.atif.jsonl");
  await writeFile(emptyPath, atifText(withRecordedCwd(FRESH.trajectory, "")));
  const emptied = await to({ harness: example, atif: emptyPath, home, workspace: "/w" });
  const fromProcess = await to({ harness: example, atif: fx.atif("fresh"), home });
  // A directory the caller names that stands on this host is the result's as the kernel resolves it; a spelling with
  // no directory at it (a cwd of another machine, a regular file, a link to one, a name under one) is the result's
  // as spelled, its separator included, while the written document is relocated to the claim normalized once
  // (`/w`), the one spelling the placement is built over, so a store that admits the cwd against the claim admits it.
  const slashedHome = join(fx.work, "to-slashed-home");
  const slashed = await to({
    harness: example,
    atif: cwdPath,
    home: slashedHome,
    workspace: "/w/",
  });
  const slashedWritten = await sessionDocumentOf(
    await from({ harness: { name: "example" }, home: slashedHome }),
  );
  // A recorded cwd is the claim by the same rule: the result keeps the recording's spelling and the written document
  // moves to its normalized spelling, so the walk's cwd is the placement's workspace.
  const recordedHome = join(fx.work, "to-recorded-home");
  const recorded = await to({ harness: example, atif: cwdPath, home: recordedHome });
  const recordedWritten = await sessionDocumentOf(
    await from({ harness: { name: "example" }, home: recordedHome }),
  );
  const file = join(fx.work, "a-file");
  await writeFile(file, "");
  symlinkSync(file, join(fx.work, "to-a-file"));
  const atFile = await to({ harness: example, atif: fx.atif("fresh"), home, workspace: file });
  const atLink = await to({
    harness: example,
    atif: fx.atif("fresh"),
    home,
    workspace: join(fx.work, "to-a-file"),
  });
  const underFile = await to({
    harness: example,
    atif: fx.atif("fresh"),
    home,
    workspace: `${file}/sub`,
  });
  // A directory the caller names is the claim whether or not the recording names a cwd, so one the kernel refuses
  // to even look at (a link to itself, ELOOP) is refused either way; a recording's cwd is never resolved.
  symlinkSync("loop", join(fx.work, "loop"));
  const loop = join(fx.work, "loop");

  // The home as the kernel reaches it, which the paths name; the temp directory may be an alias of it.
  expect(given).toEqual({
    harness: { name: "example", version: "1.0.0" },
    sessionId: "probe-fresh",
    paths: [join(await realpath(home), ".example", "sessions", "probe-fresh.json")],
    workspace: { path: "/w", source: "given" },
    dropped: [],
  });
  // The recorded cwd is the result's as recorded, its separator included, as the caller's spelling is; the written
  // document spells it as the claim (the `recorded` case below).
  expect(fromTrajectory.workspace).toEqual({ path: "/from/atif/", source: "trajectory" });
  expect(both.workspace).toEqual({ path: "/w", source: "given" });
  // An empty name names no directory, as an empty recording records none.
  expect(emptyGiven.workspace).toEqual({ path: "/from/atif/", source: "trajectory" });
  expect(emptied.workspace).toEqual({ path: "/w", source: "given" });
  expect(fromProcess.workspace).toEqual({ path: process.cwd(), source: "process" });
  expect(slashed.workspace).toEqual({ path: "/w/", source: "given" });
  expect(slashedWritten.trajectory.trajectories[0]?.trajectory.environments?.[0]?.cwd).toBe("/w");
  expect(recorded.workspace).toEqual({ path: "/from/atif/", source: "trajectory" });
  expect(recordedWritten.trajectory.trajectories[0]?.trajectory.environments?.[0]?.cwd).toBe(
    "/from/atif",
  );
  expect(atFile.workspace).toEqual({ path: file, source: "given" });
  expect(atLink.workspace).toEqual({ path: join(fx.work, "to-a-file"), source: "given" });
  expect(underFile.workspace).toEqual({ path: `${file}/sub`, source: "given" });
  await expect(to({ harness: example, atif: cwdPath, home, workspace: loop })).rejects.toThrow(
    expect.objectContaining({ code: "ELOOP" }),
  );
  await expect(
    to({ harness: example, atif: fx.atif("fresh"), home, workspace: loop }),
  ).rejects.toThrow(expect.objectContaining({ code: "ELOOP" }));
  expect(existsSync(given.paths[0] ?? "")).toBe(true);
});

// A session that moved between directories while it ran records more than one cwd, so there is no one place to
// relocate it to and nothing measures such a move: a named claim refuses it by name, before any store judges it,
// while with no directory named the session is written as recorded, each cwd spelled as a claim is (a trailing
// separator spelled away) and both kept, so the unnamed write never relocates.
test("to refuses a trajectory recording more than one cwd under a named workspace by name; with none named it writes as recorded, the cwds spelled as claims", async () => {
  const cwds = async (
    name: string,
    environments: readonly { name: string; cwd: string }[],
  ): Promise<{ home: string; path: string }> => {
    const home = join(fx.work, `home-${name}`);
    const document = setInUnsafe(
      FRESH.trajectory,
      ["trajectories", 0, "trajectory", "environments"],
      environments,
    ) as AtifTrajectory;
    const path = join(fx.work, `${name}.atif.jsonl`);
    await writeFile(path, atifText(document));

    return { home, path };
  };
  // The refusal names the cwds as recorded, the spelling the caller sees in the file.
  const refusal = (old: string): string =>
    `the session moved between ${old} and /home/example/new while it ran: relocating a moved session is unmeasured, so --workspace cannot place it`;
  const moved = await cwds("moved", [
    { name: "old", cwd: "/home/example/old" },
    { name: "new", cwd: "/home/example/new" },
  ]);
  const slashed = await cwds("moved-slashed", [
    { name: "old", cwd: "/home/example/old/" },
    { name: "new", cwd: "/home/example/new" },
  ]);

  await expect(
    to({ harness: example, atif: moved.path, home: moved.home, workspace: "/w" }),
  ).rejects.toThrow(refusal("/home/example/old"));
  await expect(
    to({ harness: example, atif: slashed.path, home: slashed.home, workspace: "/w" }),
  ).rejects.toThrow(refusal("/home/example/old/"));
  const written = await to({ harness: example, atif: moved.path, home: moved.home });
  expect(written.workspace).toEqual({ path: "/home/example/old", source: "trajectory" });
  const writtenSlashed = await to({ harness: example, atif: slashed.path, home: slashed.home });
  expect(writtenSlashed.workspace).toEqual({ path: "/home/example/old/", source: "trajectory" });
  const back = await sessionDocumentOf(
    await from({ harness: { name: "example" }, home: slashed.home }),
  );
  expect(
    back.trajectory.trajectories[0]?.trajectory.environments?.map((environment) => environment.cwd),
  ).toEqual(["/home/example/old", "/home/example/new"]);
});

// A claude-code session keeps its cwd in the environment attachment's row too, which the store's walk holds to the
// ATIF environment. The fixture is prepared through the plug-in's `relocate`, the named move, which spells the
// trailing separator into the attachment as well; the unnamed write then runs `respell`, which spells each as the
// claim is, so the session is admitted and written under the normalized claim, and the read-back, which derives the
// environment from the attachment, shows it.
test("to writes a claude-code session recorded with a trailing separator unnamed, the attachment's directory normalized beside the environment's", async () => {
  using cache = cacheScope();
  const authored = fixtureProfile(claudeCode);
  await writeProfile(cache.root, { ...authored, model: "example-model" });
  const full = await readSession(FULL_SESSION);
  const slashedCwd = `${CLAUDE_WORKSPACE}/`;
  const environments = {
    ...full,
    trajectory: setInUnsafe(
      full.trajectory,
      ["trajectories", 0, "trajectory", "environments", 0, "cwd"],
      slashedCwd,
    ) as AtifTrajectory,
  };
  const recorded =
    claudeCode.session.relocate?.(environments, CLAUDE_WORKSPACE, slashedCwd) ?? environments;
  const atif = join(fx.work, "full-slashed.atif.jsonl");
  await writeAtif({ session: recorded, path: atif });
  const home = join(fx.work, "home-full-slashed");
  const settled: ResolvedHarness = { ...authored.harness, binary: undefined };

  const written = await to({ harness: settled, atif, home });

  expect(written.workspace).toEqual({ path: slashedCwd, source: "trajectory" });
  const back = await sessionDocumentOf(await from({ harness: { name: "claude-code" }, home }));
  expect(back.trajectory.trajectories[0]?.trajectory.environments?.[0]?.cwd).toBe(CLAUDE_WORKSPACE);
});

// The unnamed write's hook respells each retained attachment on its own, per trajectory, and judges nothing whole: a
// session whose root and subagent record different directories, one with a trailing separator, is written unnamed
// with both kept and spelled as claims are; named, the same session refuses as moved, the named relocation's rule.
test("to writes a claude-code session whose root and subagent record different directories unnamed, each spelled as a claim is and both kept; named, it refuses as moved", async () => {
  using cache = cacheScope();
  const authored = fixtureProfile(claudeCode);
  await writeProfile(cache.root, { ...authored, model: "example-model" });
  const full = await readSession(FULL_SESSION);
  const slashed = `${CLAUDE_WORKSPACE}/`;
  const other = "/home/example/other";
  const environments = {
    ...full,
    trajectory: setInUnsafe(
      setInUnsafe(
        full.trajectory,
        ["trajectories", 0, "trajectory", "environments", 0, "cwd"],
        slashed,
      ),
      ["trajectories", 1, "trajectory", "environments", 0, "cwd"],
      other,
    ) as AtifTrajectory,
  };
  const recorded =
    claudeCode.session.respell?.(environments, (_, agent) =>
      agent === undefined ? slashed : other,
    ) ?? environments;
  const atif = join(fx.work, "full-moved.atif.jsonl");
  await writeAtif({ session: recorded, path: atif });
  const settled: ResolvedHarness = { ...authored.harness, binary: undefined };
  const home = join(fx.work, "home-full-moved");

  await expect(
    to({ harness: settled, atif, home: join(fx.work, "home-full-moved-named"), workspace: "/w" }),
  ).rejects.toThrow("moved between");
  const written = await to({ harness: settled, atif, home });

  expect(written.workspace).toEqual({ path: slashed, source: "trajectory" });
  const back = await sessionDocumentOf(await from({ harness: { name: "claude-code" }, home }));
  expect(
    back.trajectory.trajectories.map((record) => record.trajectory.environments?.[0]?.cwd),
  ).toEqual([CLAUDE_WORKSPACE, other]);
});

// The home is made as spelled before the profile and resolved once it stands: a spelling the kernel refuses is its
// own error before any write, and a refused write takes back every made name while a home that stood stays.
// `new/../alias/home` is no dangling spelling: the kernel's mkdir makes `new` and the link then stands.
test("a refused write takes back every name the home's making made and leaves a home that stood; a link a made name makes valid lands the home under it", async () => {
  await writeProfile(cacheRoot(process.env), fixtureProfile(codex));
  using scratch = mkdtempDisposableSync(join(fx.work, "to-made-"));
  const root = realpathSync.native(scratch.path);
  mkdirSync(join(root, "stood"));
  symlinkSync(join(root, "new"), join(root, "alias"));
  const refused = { harness: CODEX, atif: fx.atif("long") };

  await expect(to({ ...refused, home: `${root}/missing/../home` })).rejects.toBeInstanceOf(
    UnsupportedFieldsError,
  );
  await expect(to({ ...refused, home: join(root, "stood") })).rejects.toBeInstanceOf(
    UnsupportedFieldsError,
  );
  expect(listed(root)).toEqual(["alias", "stood"]);
  expect(listed(join(root, "stood"))).toEqual([]);

  const linked = await to({
    harness: example,
    atif: fx.atif("fresh"),
    home: `${root}/new/../alias/home`,
  });

  expect(linked.paths).toEqual([
    join(root, "new", "home", ".example", "sessions", "probe-fresh.json"),
  ]);
  expect(listed(root)).toEqual(["alias", "new", "stood"]);
});

// The kernel's refusals come before any write, as its own errors: an empty home is ENOENT (a walk predicted the
// cwd and wrote there), and a name under a directory refusing writes is EACCES (a walk forgot the name and wrote
// beside the directory); the latter is skipped where the write is not denied.
test("an empty home spelling is the kernel's ENOENT before any write", async () => {
  using scratch = mkdtempDisposableSync(join(fx.work, "to-empty-"));
  const before = process.cwd();
  process.chdir(scratch.path);
  try {
    await expect(to({ harness: example, atif: fx.atif("fresh"), home: "" })).rejects.toThrow(
      expect.objectContaining({ code: "ENOENT" }),
    );
  } finally {
    process.chdir(before);
  }

  expect(listed(scratch.path)).toEqual([]);
});

const LOCKED = lockedDirectory();
afterAll(() => LOCKED[Symbol.dispose]());

test.skipIf(!LOCKED.denied)(
  "a home under a directory refusing writes is the kernel's EACCES before any write, nothing made",
  async () => {
    await expect(
      to({ harness: example, atif: fx.atif("fresh"), home: `${LOCKED.path}/missing/../../home` }),
    ).rejects.toThrow(expect.objectContaining({ code: "EACCES" }));
    expect(listed(LOCKED.root)).toEqual(["locked"]);
  },
);

// Each made directory is taken back by the physical path read when it was made: a notice that changes the cwd and
// throws during a build (an empty cache is where `to` speaks one) leaves the new cwd's directory alone, for a
// relative home and for one spelled through `/proc/self/cwd` alike.
test.each([
  ["a relative home", "home"],
  ["a home through /proc/self/cwd", "/proc/self/cwd/home"],
])(
  "a rollback after a notice changed the cwd takes back %s made, never a directory of the new cwd",
  async (_name, home) => {
    if (home.startsWith("/proc") && !existsSync("/proc/self/cwd")) return;
    using cache = cacheScope();
    using scratch = mkdtempDisposableSync(join(fx.work, "to-cwd-"));
    const root = realpathSync.native(scratch.path);
    mkdirSync(join(root, "a"));
    mkdirSync(join(root, "b", "home", "keep"), { recursive: true });
    const before = process.cwd();
    process.chdir(join(root, "a"));
    try {
      await expect(
        to({
          harness: example,
          atif: fx.atif("fresh"),
          home,
          notice: () => {
            process.chdir(join(root, "b"));
            throw new Error("the notice changed the cwd");
          },
        }),
      ).rejects.toThrow("the notice changed the cwd");
    } finally {
      process.chdir(before);
    }

    expect(existsSync(cache.root)).toBe(false);
    expect(listed(join(root, "a"))).toEqual([]);
    expect(listed(join(root, "b", "home"))).toEqual(["keep"]);
  },
  BUILD_CAP,
);

test("a document in memory writes the session its file writes: the same result, and the same document read back from the home", async () => {
  const fromFile = join(fx.work, "home-from-file");
  const fromMemory = join(fx.work, "home-from-memory");

  const file = await to({
    harness: example,
    atif: fx.atif("fresh"),
    home: fromFile,
    workspace: "/w",
  });
  const object = await to({
    harness: example,
    atif: FRESH_DOCUMENT,
    home: fromMemory,
    workspace: "/w",
  });

  expect(object).toEqual({
    ...file,
    paths: [join(await realpath(fromMemory), ".example", "sessions", "probe-fresh.json")],
  });
  expect(
    await sessionDocumentOf(await from({ harness: { name: "example" }, home: fromMemory })),
  ).toEqual(await sessionDocumentOf(await from({ harness: { name: "example" }, home: fromFile })));
});

test.each(MALFORMED)(
  "a malformed document in memory ($name) is refused with the error its file gets",
  async ({ name, object, file }) => {
    const path = join(fx.work, `malformed-${name.replaceAll(" ", "-")}.atif.jsonl`);
    const records = jsonl.parse<JsonObject>(atifText(FRESH.trajectory));
    await writeFile(path, `${jsonl.stringify(file(records))}\n`);
    const home = join(fx.work, "home-malformed");
    const document: SessionDocument = { trajectory: object(FRESH.trajectory), blobs: new Map() };

    const fromObject = await rejection(to({ harness: example, atif: document, home }));
    const fromFile = await rejection(to({ harness: example, atif: path, home }));

    expect(pick(fromObject, SHOWN)).toEqual(pick(fromFile, SHOWN));
    expect(existsSync(home)).toBe(false);
  },
);

test("a store that cannot carry a field refuses by type with every path and writes nothing; dropUnsupported drops exactly those and lists them", async () => {
  await writeProfile(cacheRoot(process.env), fixtureProfile(codex));
  const home = join(fx.work, "home-codex");
  const options = { harness: CODEX, atif: fx.atif("long"), home };

  const refusal = await to(options).then(
    () => undefined,
    (error: unknown) => error,
  );
  expect(refusal).toBeInstanceOf(UnsupportedFieldsError);
  expect((refusal as UnsupportedFieldsError).paths.toSorted()).toEqual(CODEX_REFUSES);
  expect(existsSync(home)).toBe(false);

  const dropped = await to({ ...options, dropUnsupported: true });
  expect(dropped.harness).toEqual(CODEX_ID);
  expect(dropped.dropped.map((field) => field.path).toSorted()).toEqual(CODEX_REFUSES);
  expect(dropped.paths.every((path) => existsSync(path))).toBe(true);

  const file = join(fx.work, "home-is-a-file");
  await writeFile(file, "");
  const failed = await to({ ...options, home: file, dropUnsupported: true }).then(
    () => undefined,
    (error: unknown) => error,
  );
  expect(failed).toBeInstanceOf(WriteAfterDropError);
  expect((failed as WriteAfterDropError).dropped.map((field) => field.path).toSorted()).toEqual(
    CODEX_REFUSES,
  );
  expect((failed as WriteAfterDropError).cause).toBeInstanceOf(Error);
});

// `to` reads a profile under each model string the session's request index records, beside the document's own (GAPS
// per-turn-control): a string with none stored is built before anything is written, so a build whose fetch the
// registry refuses leaves the home absent; with every string's profile stored, the index is written whole, nothing
// built. The plants go in a cache of the test's own.
test("to builds a recorded model string's missing profile before writing, a refused fetch leaving no home, and writes the whole index once every string's profile is stored", async () => {
  using cache = cacheScope();
  const read = await readSession(MIXED_STRINGS_SESSION);
  const atif = join(fx.work, "mixed-strings.atif.jsonl");
  await writeFile(atif, atifText(read.trajectory));
  const authored = fixtureProfile(claudeCode);
  const settled: ResolvedHarness = { ...authored.harness, binary: undefined };
  const home = join(fx.work, "home-mixed");
  // The document's own string, the last response's, is stored, its body carrying the control as the second turn's
  // request hashed it; the first turn's string is not.
  await writeProfile(cache.root, {
    ...profileWithControl({ effort: "medium" }),
    model: "example-model-next",
  });
  const lines: string[] = [];

  const [refusal] = await withVariable(NPM_REGISTRY_VARIABLE, await unreachableRegistry(), () =>
    attemptAsync(() => to({ harness: settled, atif, home, notice: (line) => lines.push(line) })),
  );

  expectUnfetched(refusal, authored.harness);
  expect(lines[0]).toBe(
    `building the profile of ${printHarnessRef(authored.harness)} under the model example-model on first use`,
  );
  expect(existsSync(home)).toBe(false);

  await writeProfile(cache.root, { ...authored, model: "example-model" });
  const written = await to({ harness: settled, atif, home });
  const rows = (await Array.fromAsync(readRows(written.paths[0] ?? ""))).map(({ row }) => row);
  expect(
    rows.flatMap((row) => (row.type === "api-request" ? [(row as ApiRequestRow).id] : [])),
  ).toEqual(["rrrrrrrr-0000-4000-8000-000000000901", "rrrrrrrr-0000-4000-8000-000000000902"]);
});

// A session recording a label the version's table shows several ids under says nothing of which id ran (the rows
// record the label alone), so the write reads the first of the ids whose profile is stored: the ids' profiles
// record the label alike, and a write runs nothing, where a request under the same label refuses. The first id's
// profile is absent here and the second's stored, carrying the table; no binary stands to build with.
test("a document recording a label the version's table shows several ids under writes under the first of the ids whose profile is stored, the notice saying so", async () => {
  // The built profile is read from the run's cache before the private one takes its place.
  const exact = await builtProfile();
  using cache = cacheScope();
  const document = (await readAtifFile(fx.atif("fresh"))).document;
  const labeled = join(fx.work, "to-twin-label.atif.jsonl");
  await writeFile(
    labeled,
    atifText(
      setInUnsafe(
        document,
        ["trajectories", 0, "trajectory", "agent", "model", "name"],
        "Twin Label",
      ),
    ),
  );
  await writeProfile(cache.root, {
    ...exact,
    model: "other-model",
    model_labels: [
      { id: PROBE_MODEL, label: "Twin Label" },
      { id: "other-model", label: "Twin Label" },
    ],
  });
  const settled: ResolvedHarness = { ...example, binary: undefined };
  const notices: string[] = [];
  const home = join(fx.work, "home-twin-label");

  const result = await to({
    harness: settled,
    atif: labeled,
    home,
    notice: (line) => notices.push(line),
  });

  expect(result.paths).toHaveLength(1);
  expect(notices).toEqual([
    'example@1.0.0 shows other-model under the name "Twin Label", so the model is other-model',
  ]);
});

test("a document whose agent names an empty model writes under the probe name's profile, as one naming none does", async () => {
  const document = (await readAtifFile(fx.atif("fresh"))).document;
  const unnamed = join(fx.work, "to-unnamed.atif.jsonl");
  await writeFile(
    unnamed,
    atifText(
      setInUnsafe(document, ["trajectories", 0, "trajectory", "agent", "model", "name"], ""),
    ),
  );
  const home = join(fx.work, "home-unnamed");
  // The write runs off the probe name's stored profile alone: no build, so no line is heard.
  const settled: ResolvedHarness = { ...example, binary: undefined };
  const lines: string[] = [];

  const result = await to({
    harness: settled,
    atif: unnamed,
    home,
    notice: (line) => lines.push(line),
  });

  expect(result.harness).toEqual({ name: "example", version: "1.0.0" });
  expect(result.paths).toHaveLength(1);
  expect(lines).toEqual([]);
});

// The after-compaction member's compaction step, the path the codex writer refuses under the openai profile.
const COMPACTION_STEP = "steps[7].compaction";

// `to` reads the profile under the provider the session runs under, the rule `request` and `verify` read by
// (sessionProvider): a trajectory naming a provider the example declares reads the key under it (none stored here,
// so the build on first use names that key and stores under it, from the cache's fetched binary), one naming an
// identity it does not declare reads the launcher's own, the built one, and writes.
test(
  "to reads the profile under the provider the session runs under: the declared provider's key, built on first use, the launcher's own for an undeclared name",
  async () => {
    const document = (await readAtifFile(fx.atif("fresh"))).document;
    const naming = (provider: string): SessionDocument => ({
      trajectory: underModel(document, "probe-model", provider),
      blobs: new Map(),
    });
    const settled: ResolvedHarness = { ...example, binary: undefined };
    const key = {
      harness: { name: example.name, version: example.version },
      model: "probe-model",
      provider: "example-provider",
    };
    const lines: string[] = [];

    const declared = await to({
      harness: settled,
      atif: naming("example-provider"),
      home: join(fx.work, "home-declared"),
      notice: (line) => lines.push(line),
    });
    expect(lines[0]).toBe(`building the profile of ${describeKey(key)} on first use`);
    expect(declared.paths).toHaveLength(1);
    expect(existsSync(profilePath(cacheRoot(process.env), key))).toBe(true);

    lines.length = 0;
    const own = await to({
      harness: settled,
      atif: naming("other-provider"),
      home: join(fx.work, "home-undeclared"),
      notice: (line) => lines.push(line),
    });
    expect(own.paths).toHaveLength(1);
    expect(lines).toEqual([]);
  },
  BUILD_CAP,
);

// The plug-in's `underProviders` runs in `to` as in `request`: a root naming a model with no provider resolves to
// the entry the catalog serves it from (`mai-code-2`, the github-copilot row's alone), so the key is that entry's;
// one naming the launcher's own entry keys under none; each key read is the one the build on first use names (its
// fetch refused here, the registry unreachable, so nothing is written); an identity the launcher launches under but
// the plug-in builds no profile under (the catalog's `google` row) is refused by name before anything is written,
// the home taken back.
test("to keys the profile by the entry the plug-in resolves the root under, the build on first use naming it, and refuses by name an identity it builds no profile under, nothing written", async () => {
  const id = fixtureProfile(opencode).harness;
  const settled: ResolvedHarness = { ...id, binary: undefined };
  // The ended document's root names the launcher's own entry; the unresolved case names none at all.
  const rooted = (provider?: string): SessionDocument => ({
    trajectory:
      provider === undefined
        ? setInUnsafe(endedDocument([]), ["trajectories", 0, "trajectory", "agent", "model"], {
            name: "mai-code-2",
          })
        : underModel(endedDocument([]), "mai-code-2", provider),
    blobs: new Map(),
  });
  const lines: string[] = [];
  const refusal = async (atif: SessionDocument, home: string) =>
    (
      await attemptAsync(() =>
        to({ harness: settled, atif, home, notice: (line) => lines.push(line) }),
      )
    )[0];
  const unreachable = await unreachableRegistry();

  const resolvedHome = join(fx.work, "home-opencode-resolved");
  const resolved = await withVariable(NPM_REGISTRY_VARIABLE, unreachable, () =>
    refusal(rooted(), resolvedHome),
  );
  expectUnfetched(resolved, id);
  expect(lines[0]).toBe(
    `building the profile of ${describeKey({ harness: id, model: "mai-code-2", provider: "github-copilot" })} on first use`,
  );
  expect(existsSync(resolvedHome)).toBe(false);
  lines.length = 0;
  const ownHome = join(fx.work, "home-opencode-own");
  const own = await withVariable(NPM_REGISTRY_VARIABLE, unreachable, () =>
    refusal(rooted(OWN_PROVIDER), ownHome),
  );
  expectUnfetched(own, id);
  expect(lines[0]).toBe(
    `building the profile of ${describeKey({ harness: id, model: "mai-code-2" })} on first use`,
  );
  expect(existsSync(ownHome)).toBe(false);
  const home = join(fx.work, "home-opencode-unbuilt");
  const unbuilt = await refusal(rooted("google"), home);
  expect(unbuilt).toBeInstanceOf(UnwritableDocumentError);
  expect((unbuilt as UnwritableDocumentError).path).toBe("agent.model.provider");
  expect((unbuilt as UnwritableDocumentError).why).toBe(
    "the session runs under google, which opencode builds no profile under; the request has no shape to derive",
  );
  expect(existsSync(home)).toBe(false);
});

// `to` lays no request tree, so the cwd a session records is not read for the project file: a recorded cwd holding
// an opencode.json that sets a model, which a derive refuses under a laid tree (GAPS opencode `wire`), writes all
// the same.
test("to writes an opencode session whose recorded cwd holds a project file setting a model, since to lays no request tree", async () => {
  await writeProfile(cacheRoot(process.env), fixtureProfile(opencode));
  const cwd = join(fx.work, "recorded-cwd");
  mkdirSync(cwd, { recursive: true });
  await writeFile(join(cwd, "opencode.json"), JSON.stringify({ model: "openai/gpt-5" }));
  const fresh = (await readAtifFile(fx.atif("fresh"))).document;

  const written = await to({
    harness: { ...fixtureProfile(opencode).harness, binary: undefined },
    atif: {
      trajectory: withRecordedCwd(underModel(fresh, "probe-model", OWN_PROVIDER), cwd),
      blobs: new Map(),
    },
    home: join(fx.work, "home-project-file"),
    dropUnsupported: true,
  });

  expect(written.workspace).toEqual({ source: "trajectory", path: cwd });
  expect(written.paths.length).toBeGreaterThan(0);
});

// Under `openai` codex's profile holds no compacted record (the recorder answers no remote compaction), so `to` of a
// compaction step under it meets the writer's refusal by name, as `request` does (GAPS codex `remote-compaction`),
// and a drop removes the step's compaction; under the launcher's own the record is held, and the drop removes the
// member's other refused fields alone.
test("to of a compaction step under codex's openai profile drops the step's compaction by name; the launcher's own profile keeps it", async () => {
  using cache = cacheScope();
  const authored = fixtureProfile(codex);
  await writeProfile(cache.root, authored);
  // The authored profile under the provider's key, less the record the recorder cannot answer there.
  await writeProfile(cache.root, {
    ...authored,
    provider: "openai",
    probe_digest: probeDigest(codex, authored.model, "openai"),
    exemplars: omit(authored.exemplars, ["compacted"]),
  });
  const document = (await readAtifFile(fx.atif("after-compaction"))).document;
  const under: SessionDocument = {
    trajectory: underModel(document, authored.model, "openai"),
    blobs: new Map(),
  };
  const dropped = async (atif: string | SessionDocument, home: string) =>
    (await to({ harness: CODEX, atif, home, dropUnsupported: true })).dropped;

  // The own profile drops the compaction's fields the store has no column for, the openai one the compaction whole.
  const own = await dropped(fx.atif("after-compaction"), join(fx.work, "home-codex-own"));
  const openai = await dropped(under, join(fx.work, "home-codex-openai"));
  const ownPaths = own.map((field) => field.path);
  expect(ownPaths).not.toContain(COMPACTION_STEP);
  expect(openai.map((field) => field.path).toSorted()).toEqual(
    [
      ...ownPaths.filter((path) => !path.startsWith(`${COMPACTION_STEP}.`)),
      COMPACTION_STEP,
    ].toSorted(),
  );
  expect(openai.find((field) => field.path === COMPACTION_STEP)?.why).toContain(
    "remote-compaction",
  );
});

// The cwd a trajectory records enters every placement through one reader, which keeps it as recorded (the result
// reports that spelling; the placement built over it settles the claim once, `normalizedClaim`, so the provider's
// resolution and every derive read one spelling); a spelling no harness has as its working directory (a relative
// one, a `..` segment) refuses in the document's own shape, the field named.
test("recordedCwd keeps the recorded cwd as recorded and refuses a relative or dot-dot one as the document's own error, naming the field", async () => {
  const fresh = (await readAtifFile(fx.atif("fresh"))).document;

  expect(recordedCwd(withRecordedCwd(fresh, "/home/example//project/"))).toBe(
    "/home/example//project/",
  );
  expect(recordedCwd(fresh)).toBeUndefined();
  for (const cwd of ["project", "/home/example/../project"]) {
    let thrown: unknown;
    try {
      recordedCwd(withRecordedCwd(fresh, cwd));
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(UnwritableDocumentError);
    expect((thrown as UnwritableDocumentError).path).toBe("environments[0].cwd");
    expect((thrown as UnwritableDocumentError).why).toContain(
      `the recorded cwd ${cwd} is not a normalized absolute path`,
    );
  }
});
