// The session store's round trip is what the conversion tests of the example lean on: a document reshaped beyond
// what the ATIF writer itself normalizes, its text reprinted on the way (which respells numbers), its blobs lost,
// altered, or stored under a digest they do not hash to, a file placed where locate does not look, or a session named
// by anything but the document's own id would each break a resume that the writer said it set up.
import { expect, test } from "bun:test";
import { existsSync, mkdtempDisposableSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sha256Urn } from "../../../../src/atif/document/blobs.ts";
import { UnwritableDocumentError } from "../../../../src/atif/document/model.ts";
import type { AtifTrajectory } from "../../../../src/atif/document/records.ts";
import { parseAtifV2 } from "../../../../src/atif/v2/read.ts";
import { writeAtifV2 } from "../../../../src/atif/v2/write.ts";
import { locate } from "../../../../src/harnesses/example/session/locate.ts";
import { read } from "../../../../src/harnesses/example/session/read.ts";
import { write } from "../../../../src/harnesses/example/session/write.ts";
import { documentWith, exampleProfile, SESSION_ID, sessionWith } from "../harness/fixtures.ts";

const STEPS = [{ source: "user", content: [{ type: "text", text: "Hello." }] }] as const;

// What the ATIF writer and reader make of a document on their own: the store may add nothing beyond that.
function normalized(document: AtifTrajectory): AtifTrajectory {
  return parseAtifV2(writeAtifV2(document)).document;
}

test("write then read gives the document back as the ATIF pair normalizes it, from the path locate names, with the home noted", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-session-test-"));
  const target = { home: join(scratch.path, "home"), workspace: join(scratch.path, "workspace") };
  const bytes = new Uint8Array([1, 2, 3, 255]);
  const blobs = new Map([[sha256Urn(bytes), bytes]]);
  const document = { trajectory: documentWith(STEPS), blobs };

  const written = await write(document, exampleProfile(), target);

  expect(written).toEqual({ sessionId: SESSION_ID, paths: [locate(target.home, SESSION_ID)] });
  expect(await read(written.paths[0] ?? "")).toEqual({
    trajectory: normalized(document.trajectory),
    blobs,
  });
  const stored = JSON.parse(readFileSync(written.paths[0] ?? "", "utf8"));
  expect(stored.home).toBe(target.home);
  expect(stored.atif).toBe(writeAtifV2(document.trajectory));
});

test("a document with no session record is stored under its trajectory id, where locate finds it with no id given", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-session-test-"));
  const target = { home: join(scratch.path, "home"), workspace: join(scratch.path, "workspace") };
  const document = { ...sessionWith(STEPS), trajectory: { ...documentWith(STEPS), sessions: [] } };

  const written = await write(document, exampleProfile(), target);

  expect(written.sessionId).toBe("traj-example");
  expect(written.paths).toEqual([locate(target.home)]);
  expect((await read(locate(target.home))).trajectory).toEqual(normalized(document.trajectory));
});

// A session record with no trajectory under it is nothing to write: the root is asked for first, so the document
// is the shared unwritable error before anything is created, whatever its session records say.
test("a session-only document is unwritable on every path, nothing created", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-session-test-"));
  const target = { home: join(scratch.path, "home"), workspace: join(scratch.path, "workspace") };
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
  expect(existsSync(target.home)).toBe(false);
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
  const target = { home: join(scratch.path, "home"), workspace: join(scratch.path, "workspace") };
  const trajectory = parseAtifV2(FLOAT_SPELLED).document;

  const written = await write({ trajectory, blobs: new Map() }, exampleProfile(), target);

  expect(JSON.parse(readFileSync(written.paths[0] ?? "", "utf8")).atif).toContain(
    '"cost_usd":1e+20',
  );
  expect((await read(written.paths[0] ?? "")).trajectory).toEqual(normalized(trajectory));
});

test("a blob whose key is not the digest of its bytes is refused by name on write", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-session-test-"));
  const target = { home: join(scratch.path, "home"), workspace: join(scratch.path, "workspace") };
  const wrongKey = sha256Urn(new Uint8Array([1]));
  const document = {
    trajectory: documentWith(STEPS),
    blobs: new Map([[wrongKey, new Uint8Array([0])]]),
  };

  await expect(write(document, exampleProfile(), target)).rejects.toThrow(
    `blob ${wrongKey} does not hash to its digest`,
  );
});
