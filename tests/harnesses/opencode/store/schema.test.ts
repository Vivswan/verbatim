// A store of another OpenCode version refuses by name instead of being read by guess: a missing table or a
// column set that drifted would otherwise map rows to the wrong fields without a word.
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OPENCODE_VERSION } from "../../../../src/harnesses/opencode/harness/records.ts";
import { locate } from "../../../../src/harnesses/opencode/session/locate.ts";
import { buildStore, fixture, type SchemaFixture } from "../harness/store.ts";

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
  test(`${name} refuses and names the version this plug-in reads`, () => {
    const home = mkdtempSync(join(tmpdir(), "verbatim-opencode-schema-"));
    try {
      const schema = fixture<SchemaFixture>("schema.json");
      buildStore(home, { ...schema, statements: schema.statements.map(edit) }, {});
      expect(() => locate(home)).toThrow(says);
      expect(() => locate(home)).toThrow(OPENCODE_VERSION);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
}

test("a home without a store refuses with the path it looked at", () => {
  const home = mkdtempSync(join(tmpdir(), "verbatim-opencode-schema-"));
  try {
    expect(() => locate(home)).toThrow(`no OpenCode store at ${home}`);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
