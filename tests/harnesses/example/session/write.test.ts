// The session store's round trip is what the conversion tests of the example lean on: a document reshaped beyond
// what the ATIF writer itself normalizes, its text reprinted on the way (which respells numbers), its blobs lost,
// altered, or stored under a digest they do not hash to, a file placed where locate does not look, or a session named
// by anything but the document's own id would each break a resume that the writer said it set up. The one field the
// writer refuses, a compaction's count, must be one the file cannot hold, since the example is the template every
// plug-in copies: a refusal of a field the file kept, or a file that kept a refused field, would make the specimen
// a lie, and the build's settled gap for the suite's after-compaction member rests on it.
import { expect, test } from "bun:test";
import { existsSync, mkdtempDisposableSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sha256Urn } from "../../../../src/atif/document/blobs.ts";
import { UnwritableDocumentError } from "../../../../src/atif/document/model.ts";
import type { AtifTrajectory } from "../../../../src/atif/document/records.ts";
import { parseAtifV2 } from "../../../../src/atif/v2/read.ts";
import { withoutFields } from "../../../../src/harnesses/contract/paths.ts";
import { writeLessRefused } from "../../../../src/harnesses/contract/records.ts";
import { harness as example } from "../../../../src/harnesses/example/harness/harness.ts";
import { locate } from "../../../../src/harnesses/example/session/locate.ts";
import { parseSessionFile, read } from "../../../../src/harnesses/example/session/read.ts";
import {
  admit,
  renderSessionFile,
  unsupportedFields,
  write,
} from "../../../../src/harnesses/example/session/write.ts";
import { AFTER_COMPACTION } from "../../../../src/profile/probe/suite/after-compaction.ts";
import { atifText } from "../../../helpers/atif/text.ts";
import { asWritten } from "../../contract/derived.ts";
import { expectOnePass } from "../../contract/one-pass.ts";
import { documentWith, exampleProfile, SESSION_ID, sessionWith } from "../harness/fixtures.ts";

const STEPS = [{ source: "user", content: [{ type: "text", text: "Hello." }] }] as const;
const COUNT_PATH = "steps[7].compaction.tokens_before";

test("write then read gives the document back as the ATIF pair normalizes it, from the path locate names, with the home noted", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-session-test-"));
  const target = {
    home: join(scratch.path, "home"),
    osHome: join(scratch.path, "home"),
    workspace: join(scratch.path, "workspace"),
    tree: join(scratch.path, "workspace"),
  };
  const bytes = new Uint8Array([1, 2, 3, 255]);
  const blobs = new Map([[sha256Urn(bytes), bytes]]);
  const document = { trajectory: documentWith(STEPS), blobs };

  const written = await write(document, exampleProfile(), target);

  expect(written).toEqual({ sessionId: SESSION_ID, paths: [locate(target.home, SESSION_ID)] });
  expect(await read(written.paths[0] ?? "")).toEqual({
    trajectory: asWritten(document.trajectory),
    blobs,
    writtenBy: [],
  });
  const stored = JSON.parse(readFileSync(written.paths[0] ?? "", "utf8"));
  expect(stored.home).toBe(target.home);
  expect(stored.atif).toBe(atifText(document.trajectory));
});

// The file holds the document as the ATIF writer spells it, so the session record goes whole: every field the
// schema offers, with the times and the rollup as declared (the file fills only what a record leaves out), and a
// second record, written and read back as given; the walk names none of them.
test("a session record carrying every field, and a second record, are written whole and read back as given", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-session-test-"));
  const target = {
    home: join(scratch.path, "home"),
    osHome: join(scratch.path, "home"),
    workspace: join(scratch.path, "workspace"),
    tree: join(scratch.path, "workspace"),
  };
  const trajectory: AtifTrajectory = {
    ...documentWith(STEPS),
    sessions: [
      {
        type: "session",
        session_id: SESSION_ID,
        session: {
          title: "A title",
          principal: { identifier: "example-user" },
          tags: ["example"],
          extensions: { "com.example.vendor": { example: true } },
          start_time: "2026-03-05T01:00:00.000Z",
          end_time: "2026-03-05T03:00:00.000Z",
          final_metrics: { total_steps: 99 },
        },
      },
      { type: "session", session_id: "a-second-session", session: { title: "A second record" } },
    ],
  };

  expect(unsupportedFields(trajectory)).toEqual([]);
  const written = await write({ trajectory, blobs: new Map() }, exampleProfile(), target);
  const back = (await read(written.paths[0] ?? "")).trajectory;

  expect(back.sessions).toEqual(trajectory.sessions);
  expect(back).toEqual(asWritten(trajectory));
});

test("a document with no session record is stored under its trajectory id, where locate finds it with no id given", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-session-test-"));
  const target = {
    home: join(scratch.path, "home"),
    osHome: join(scratch.path, "home"),
    workspace: join(scratch.path, "workspace"),
    tree: join(scratch.path, "workspace"),
  };
  const document = { ...sessionWith(STEPS), trajectory: { ...documentWith(STEPS), sessions: [] } };

  const written = await write(document, exampleProfile(), target);

  expect(written.sessionId).toBe("traj-example");
  expect(written.paths).toEqual([locate(target.home)]);
  expect((await read(locate(target.home))).trajectory).toEqual(asWritten(document.trajectory));
});

// A session record with no trajectory under it is nothing to write: the root is asked for first, so the document
// is the shared unwritable error before anything is created, whatever its session records say.
test("a session-only document is unwritable on every path, nothing created", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-session-test-"));
  const target = {
    home: join(scratch.path, "home"),
    osHome: join(scratch.path, "home"),
    workspace: join(scratch.path, "workspace"),
    tree: join(scratch.path, "workspace"),
  };
  const document = {
    ...sessionWith(STEPS),
    trajectory: {
      ...documentWith(STEPS),
      sessions: [{ type: "session", session_id: "sess-only", session: {} }],
      trajectories: [],
    } as AtifTrajectory,
  };

  const thrown = await write(document, exampleProfile(), target).then(
    () => undefined,
    (error: unknown) => error,
  );
  expect(thrown).toBeInstanceOf(UnwritableDocumentError);
  expect((thrown as Error).message).toBe(
    "verbatim cannot write the document: the document holds no trajectory",
  );
  expect(() => admit(document, exampleProfile(), target)).toThrow((thrown as Error).message);
  expect(existsSync(target.home)).toBe(false);
});

// The store names a session's file by the id the document's session goes by, which the ATIF schema lets be any
// string. One that is not one path segment no drop makes one, so the writer refuses it as its own unwritable
// document by the field that spelled it, before anything is created; the locator's plain error would reach the
// CLI as a usage refusal, as if the invocation and not the input were at fault.
const NESTED_ID = "team/run";
const NESTED_WHY = `the session id ${JSON.stringify(NESTED_ID)} is not one path segment of plain characters; the store names the session's file by it`;
const BASE = documentWith(STEPS);
const NESTED: readonly { spelledBy: string; trajectory: AtifTrajectory; path: string }[] = [
  {
    spelledBy: "the root trajectory's id, with no session record",
    trajectory: {
      ...BASE,
      sessions: [],
      trajectories: BASE.trajectories.map((entry) => ({ ...entry, trajectory_id: NESTED_ID })),
    },
    path: "trajectory_id",
  },
  {
    spelledBy: "a session record's id",
    trajectory: {
      ...BASE,
      sessions: [{ type: "session", session_id: NESTED_ID, session: {} }],
      trajectories: BASE.trajectories.map((entry) => ({ ...entry, session_id: NESTED_ID })),
    },
    path: "sessions[0].session_id",
  },
];

test.each(NESTED)(
  "an id that is not one path segment is the writer's unwritable document by the field that spelled it, nothing created: $spelledBy",
  async ({ trajectory, path }) => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-session-test-"));
    const target = {
      home: join(scratch.path, "home"),
      osHome: join(scratch.path, "home"),
      workspace: join(scratch.path, "workspace"),
      tree: join(scratch.path, "workspace"),
    };

    const thrown = await write({ trajectory, blobs: new Map() }, exampleProfile(), target).then(
      () => undefined,
      (error: unknown) => error,
    );

    expect(thrown).toBeInstanceOf(UnwritableDocumentError);
    expect((thrown as Error).message).toBe(`example cannot write ${path}: ${NESTED_WHY}`);
    expect(() => admit({ trajectory, blobs: new Map() }, exampleProfile(), target)).toThrow(
      (thrown as Error).message,
    );
    expect(existsSync(target.home)).toBe(false);
  },
);

test("a root trajectory id that is not one path segment still writes when a session record carries a plain id", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-session-test-"));
  const target = {
    home: join(scratch.path, "home"),
    osHome: join(scratch.path, "home"),
    workspace: join(scratch.path, "workspace"),
    tree: join(scratch.path, "workspace"),
  };
  const trajectory = {
    ...BASE,
    trajectories: BASE.trajectories.map((entry) => ({ ...entry, trajectory_id: NESTED_ID })),
  };

  const written = await write({ trajectory, blobs: new Map() }, exampleProfile(), target);

  expect(written).toEqual({ sessionId: SESSION_ID, paths: [locate(target.home, SESSION_ID)] });
  expect((await read(locate(target.home, SESSION_ID))).trajectory).toEqual(asWritten(trajectory));
});

// The writer keeps a float literal's spelling; a reprint through JSON.parse and JSON.stringify would respell it
// as digits the ATIF reader then refuses as an integer past 2^53.
const FLOAT_SPELLED = [
  '{"type":"meta","meta":{"schema_version":"ATIF-v2.0","document_type":"trajectories"}}',
  '{"type":"session","session_id":"sess-float","session":{}}',
  '{"type":"trajectory","session_id":"sess-float","trajectory_id":"t","trajectory":{"agent":{"name":"a"}}}',
  '{"type":"step","session_id":"sess-float","trajectory_id":"t","step":{"step_id":1,"source":"agent","content":[{"type":"text","text":"x"}],"metrics":{"cost_usd":1e+20}}}',
  "",
].join("\n");

test("the stored text keeps the writer's number spelling, so a session with 1e+20 reads back", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-session-test-"));
  const target = {
    home: join(scratch.path, "home"),
    osHome: join(scratch.path, "home"),
    workspace: join(scratch.path, "workspace"),
    tree: join(scratch.path, "workspace"),
  };
  const trajectory = parseAtifV2(FLOAT_SPELLED).document;

  const written = await write({ trajectory, blobs: new Map() }, exampleProfile(), target);

  expect(JSON.parse(readFileSync(written.paths[0] ?? "", "utf8")).atif).toContain(
    '"cost_usd":1e+20',
  );
  expect((await read(written.paths[0] ?? "")).trajectory).toEqual(asWritten(trajectory));
});

test("a blob whose key is not the digest of its bytes is refused by name on write", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-session-test-"));
  const target = {
    home: join(scratch.path, "home"),
    osHome: join(scratch.path, "home"),
    workspace: join(scratch.path, "workspace"),
    tree: join(scratch.path, "workspace"),
  };
  const wrongKey = sha256Urn(new Uint8Array([1]));
  const document = {
    trajectory: documentWith(STEPS),
    blobs: new Map([[wrongKey, new Uint8Array([0])]]),
  };

  await expect(write(document, exampleProfile(), target)).rejects.toThrow(
    `blob ${wrongKey} does not hash to its digest`,
  );
});

test("the file has no place for a compaction's count: a member carrying one is refused by path before any write, reads back less that path once written through the drop, and a file spelled with the count reads back without it", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-session-test-"));
  const target = {
    home: join(scratch.path, "home"),
    osHome: join(scratch.path, "home"),
    workspace: join(scratch.path, "workspace"),
    tree: join(scratch.path, "workspace"),
  };
  const whole = { trajectory: AFTER_COMPACTION.trajectory, blobs: new Map() };
  const less = asWritten(withoutFields(AFTER_COMPACTION.trajectory, [COUNT_PATH]));

  await expect(write(whole, exampleProfile(), target)).rejects.toThrow(
    `example has no place for one field of the trajectory:\n  ${COUNT_PATH}: the example's compaction holds what replaced the history, never a count`,
  );
  expect(existsSync(target.home)).toBe(false);
  expect(expectOnePass(unsupportedFields, whole.trajectory, "example").paths).toEqual([COUNT_PATH]);
  expect(renderSessionFile({ home: target.home, document: whole })).not.toContain("tokens_before");

  const { written, dropped } = await writeLessRefused(
    example,
    whole,
    exampleProfile(),
    target,
    async () => new Map(),
  );

  expect(dropped.map((field) => field.path)).toEqual([COUNT_PATH]);
  expect((await read(written.paths[0] ?? "")).trajectory).toEqual(less);

  // The control: the plain ATIF writer keeps the count, so the loss above is the file's shape and not the member's;
  // a file spelled that way reads back in the file's shape all the same, the count gone.
  const kept = JSON.stringify({
    home: target.home,
    atif: atifText(whole.trajectory),
    blobs: {},
  });

  expect(atifText(whole.trajectory)).toContain("tokens_before");
  expect(parseSessionFile(kept, "kept").document.trajectory).toEqual(less);
});
