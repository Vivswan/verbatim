// A store whose tables are not the ones this plug-in is verified at refuses by name instead of being read by
// guess: a missing table or a column set that drifted would otherwise map rows to the wrong fields without a
// word. The version column of a session row is no shape: rows another OpenCode wrote read, and the version they
// carry rides on the trajectory, named against the verified one and taken back by the writer's walk.
import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { verbatimExtension } from "../../../../src/atif/document/records.ts";
import { versionNotice } from "../../../../src/harnesses/contract/harness/harness.ts";
import { harness } from "../../../../src/harnesses/opencode/harness/harness.ts";
import { OPENCODE_VERSION } from "../../../../src/harnesses/opencode/harness/records.ts";
import { pick } from "../../../../src/harnesses/opencode/session/locate.ts";
import { walk } from "../../../../src/harnesses/opencode/walk/walk.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import {
  buildStore,
  fixture,
  fixtureDocument,
  type RowsFixture,
  type SchemaFixture,
} from "../harness/store.ts";

setDefaultTimeout(STORE_CAP);

const CASES: readonly {
  readonly name: string;
  readonly edit: (sql: string) => string;
  readonly says: string;
}[] = [
  {
    name: "a table missing",
    edit: (sql) =>
      sql.includes("`session_part`") ? "CREATE TABLE `part_v3` (`id` text PRIMARY KEY)" : sql,
    says: "no table session_part",
  },
  {
    name: "a column renamed",
    edit: (sql) =>
      sql.replace(
        "`seq` integer NOT NULL, `time_created`",
        "`sequence` integer NOT NULL, `time_created`",
      ),
    says: "table session_message has columns",
  },
];

for (const { name, edit, says } of CASES) {
  test(`${name} refuses and names the version this plug-in is verified at`, () => {
    using home = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-schema-"));

    const schema = fixture<SchemaFixture>("schema.json");
    buildStore(home.path, { ...schema, statements: schema.statements.map(edit) }, {});
    expect(() => pick(home.path)).toThrow(says);
    expect(() => pick(home.path)).toThrow(`this plug-in is verified at ${OPENCODE_VERSION}`);
  });
}

test("rows other versions wrote read, each trajectory carrying its row's, named once in the store's order, and walk clean", async () => {
  const rows = fixture<RowsFixture>("session.json");
  const document = await fixtureDocument({
    ...rows,
    session_v2: (rows.session_v2 ?? []).map((row) => ({
      ...row,
      version: row.parent_id === null ? "2.6.5" : "2.6.6",
    })),
  });
  const headers = document.trajectory.trajectories.map(({ trajectory }) => trajectory);

  expect(headers.map((header) => header.agent.version)).toEqual(["2.6.5", "2.6.6"]);
  expect(headers.map((header) => verbatimExtension("trajectory", header)?.harness)).toEqual([
    { name: "opencode", version: "2.6.5" },
    { name: "opencode", version: "2.6.6" },
  ]);
  expect(document.writtenBy).toEqual(["2.6.5", "2.6.6"]);
  expect(versionNotice(harness, document.writtenBy)).toBe(
    `opencode session written by 2.6.5, 2.6.6; this plug-in is verified at ${OPENCODE_VERSION}`,
  );
  expect(
    walk(document, {
      home: "/home/example",
      userHome: "/home/example",
      workspace: "/home/example/project",
      tree: "/home/example/project",
    }),
  ).toEqual([]);
});

test("a home without a store refuses with the path it looked at", () => {
  using home = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-schema-"));

  expect(() => pick(home.path)).toThrow(`no OpenCode store at ${home.path}`);
});
