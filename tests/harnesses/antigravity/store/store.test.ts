// The store refuses what it does not understand instead of reading garbage: another program's SQLite file, a
// database from an agy whose tables differ, and a row whose columns disagree with its payload, each naming the
// version this plug-in is verified at; a database whose tables agree reads whatever its user_version stamp says,
// since the stamp is no shape. Without these a foreign file would decode into an empty or wrong trajectory with no
// error. The column numbers are the SQLite side of the contract, pinned against the values two independent
// recoveries of agy's store agree on.
import { expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { STORE_VERSION } from "../../../../src/harnesses/antigravity/harness/records.ts";
import {
  readConversation,
  writeConversation,
} from "../../../../src/harnesses/antigravity/store/store.ts";
import { verifiedAt } from "../../../../src/harnesses/contract/harness/harness.ts";
import { buildFixture, readFixture } from "../../../fixtures/sessions/antigravity/build.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { CONVERSATION, fixtureDb, withScratch } from "../harness/shared.ts";

setDefaultTimeout(STORE_CAP);

function alter(path: string, sql: string): void {
  const db = new DatabaseSync(path);
  db.exec(sql);
  db.close();
}

test("a built fixture reads back as the conversation it was built from", async () => {
  await withScratch((dir) => {
    expect(readConversation(fixtureDb(dir))).toEqual(readFixture(CONVERSATION));
  });
});

// USER_INPUT 14, PLANNER_RESPONSE 15, GENERIC 132, SYSTEM_MESSAGE 101, ERROR_MESSAGE 17; DONE 3, ERROR 7.
test("the step_type and status columns carry the numbers agy's store uses for each kind", async () => {
  await withScratch((dir) => {
    const db = new DatabaseSync(fixtureDb(dir), { readOnly: true });
    const rows = db
      .prepare("SELECT idx, step_type, status FROM steps ORDER BY idx")
      .all()
      .map((row) => [row.idx, row.step_type, row.status]);
    db.close();

    expect(rows).toEqual([
      [0, 14, 3],
      [1, 15, 3],
      [2, 132, 3],
      [3, 15, 3],
      [4, 132, 7],
      [5, 15, 3],
      [6, 14, 3],
      [7, 101, 3],
      [8, 17, 3],
      [9, 15, 3],
      [10, 15, 3],
      [11, 132, 3],
      [12, 132, 3],
    ]);
  });
});

test("a SQLite file with other tables refuses and names the version this plug-in is verified at", async () => {
  await withScratch((dir) => {
    const path = join(dir, "other.db");
    alter(path, "CREATE TABLE notes (id integer primary key, body text)");

    expect(() => readConversation(path)).toThrow(
      new RegExp(`the tables are not the ones .*; ${RegExp.escape(verifiedAt(STORE_VERSION))}$`),
    );
  });
});

test("a payload the recovered proto cannot decode refuses naming the step and the verified version", async () => {
  await withScratch((dir) => {
    const path = fixtureDb(dir);
    alter(path, "UPDATE steps SET step_payload = X'80' WHERE idx = 0");

    expect(() => readConversation(path)).toThrow(
      new RegExp(
        `step 0's payload cannot be read: .*; ${RegExp.escape(verifiedAt(STORE_VERSION))}$`,
      ),
    );
  });
});

// protobufjs keeps an enum number it has no name for as the number, so the payload decodes and the name lookup
// is where an unmeasured step type shows.
test("a step type number the proto has no name for refuses naming the step and the verified version", async () => {
  await withScratch((dir) => {
    const path = fixtureDb(dir);
    alter(path, "UPDATE steps SET step_payload = X'08804e2003', metadata = NULL WHERE idx = 0");

    expect(() => readConversation(path)).toThrow(
      new RegExp(
        `step 0's type and status cannot be read: .*9984.*; ${RegExp.escape(verifiedAt(STORE_VERSION))}$`,
      ),
    );
  });
});

test("a conversation under another user_version stamp reads as the conversation it was built from", async () => {
  await withScratch((dir) => {
    const path = fixtureDb(dir);
    alter(path, "PRAGMA user_version = 2");

    expect(readConversation(path)).toEqual(readFixture(CONVERSATION));
  });
});

test("a row whose type column disagrees with its payload refuses, naming the step", async () => {
  await withScratch((dir) => {
    const path = fixtureDb(dir);
    alter(path, "UPDATE steps SET step_type = 15 WHERE idx = 0");

    expect(() => readConversation(path)).toThrow(
      "step 0: payload type CORTEX_STEP_TYPE_USER_INPUT",
    );
  });
});

test("a NULL payload column refuses, naming the step", async () => {
  await withScratch((dir) => {
    const path = fixtureDb(dir);
    alter(path, "UPDATE steps SET step_payload = NULL WHERE idx = 5");

    expect(() => readConversation(path)).toThrow("step 5: the payload column is NULL");
  });
});

test("a payload whose type is the unspecified value refuses, naming the step", async () => {
  await withScratch((dir) => {
    const path = fixtureDb(dir);
    // Field 1 (type) varint 0 and field 4 (status) varint 3 and nothing else.
    alter(path, "UPDATE steps SET step_payload = X'08002003', step_type = 0 WHERE idx = 0");

    expect(() => readConversation(path)).toThrow("step 0: payload names no type or status");
  });
});

test("a metadata column that disagrees with the payload's metadata refuses, naming the step", async () => {
  await withScratch((dir) => {
    const path = fixtureDb(dir);
    // created_at = 1 s and nothing else, which no fixture step's metadata says.
    alter(path, "UPDATE steps SET metadata = X'0a020801' WHERE idx = 3");

    expect(() => readConversation(path)).toThrow("step 3: the metadata column disagrees");
  });
});

test("writing another conversation over an existing file refuses and leaves the file's bytes as they were", async () => {
  await withScratch((dir) => {
    const path = fixtureDb(dir);
    const before = readFileSync(path);
    const fixture = readFixture(CONVERSATION);
    const other = { ...fixture, steps: fixture.steps.slice(0, 1) };

    expect(() => writeConversation(path, other)).toThrow(path);
    expect(readFileSync(path).equals(before)).toBe(true);
  });
});

test("a step naming a status the schema lacks refuses and leaves no file behind", async () => {
  await withScratch((dir) => {
    const path = join(dir, "bad.db");
    const fixture = buildFixture(CONVERSATION, join(dir, "good.db"));
    const [first, ...rest] = fixture.steps;
    const broken = {
      ...fixture,
      steps: [
        { ...first, payload: { ...first?.payload, status: "CORTEX_STEP_STATUS_NOPE" } },
        ...rest,
      ],
    };

    expect(() => writeConversation(path, broken as typeof fixture)).toThrow(
      "CORTEX_STEP_STATUS_NOPE",
    );
    expect(existsSync(path)).toBe(false);
  });
});

// agy decodes these rows itself, so a fixture carries none; the store keeps whatever bytes a row holds.
test("rows in every table beside the steps read back as written, bytes and all", async () => {
  await withScratch((dir) => {
    const path = join(dir, "sides.db");
    const fixture = readFixture(CONVERSATION);
    const withRows = {
      ...fixture,
      tables: {
        gen_metadata: [{ idx: 0, data: "ZXhhbXBsZQ==", size: 7 }],
        executor_metadata: [{ idx: 0, data: "ZXhhbXBsZSB0d28=" }],
        parent_references: [{ idx: 0 }],
        battle_mode_infos: [
          { idx: 0, data: "ZXhhbXBsZSB0aHJlZQ==" },
          { idx: 1, data: "" },
        ],
      },
    };
    writeConversation(path, withRows);

    expect(readConversation(path)).toEqual(withRows);
  });
});
