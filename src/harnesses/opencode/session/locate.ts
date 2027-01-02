// Where a session is under a home: the one database file, and the session id in it. The session a home means when
// none is named is its only top-level session; the files that hold one are the database, whichever WAL sidecars
// are beside it, and the whole outputs of its cut results; and `lay` is the inverse of a read: a database the
// harness wrote, put where the store is looked for, its sidecars and blobs with it.

import { cp } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { uniq } from "es-toolkit";
import { copySqlite, isDirectorySync, isPresent, SQLITE_SIDECARS } from "../../../shared/fs.ts";
import { isJsonObject } from "../../../shared/json.ts";
import { BLOBS_DIR, type MessageModel } from "../harness/records.ts";
import { cutStateOf, storedOutputPath } from "./output.ts";
import { databasePath, openStoreCopy, sessionModelOf } from "./util.ts";

// The session row's model, the harness's first candidate for the next turn (2.7.0 session/store.ts).
const SESSION_BY_ID = "SELECT model FROM session_v2 WHERE id = ?";

// The newest assistant message's model, the candidate when the row names none (store.ts lastModel, runner/model.ts).
const NEWEST_ASSISTANT_MODEL =
  "SELECT json_extract(data, '$.model') AS model FROM session_message WHERE session_id = ? AND type = 'assistant' ORDER BY seq DESC LIMIT 1";

// The session tree's messages by seq, each with its tool part rows by ordinal, or one partless row standing for its inline items.
const TOOL_ITEMS = `
  WITH RECURSIVE tree(id) AS (
    SELECT id FROM session_v2 WHERE id = ?
    UNION ALL
    SELECT child.id FROM session_v2 AS child JOIN tree ON child.parent_id = tree.id
  )
  SELECT session_message.data AS message, session_part.data AS part
  FROM session_message
  LEFT JOIN session_part ON session_part.message_id = session_message.id AND session_part.type = 'tool'
  WHERE session_message.session_id IN (SELECT id FROM tree)
  ORDER BY session_message.seq, session_part.ordinal
`;

/**
 * A session's standing in the store under a home: not held, or held with its stored candidate for the next turn's
 * model, its row's, else its newest assistant message's, else none. The harness fails on a row's model no
 * configured provider serves, and passes over such a message's model for the config's default.
 */
export type Standing =
  { readonly held: false } | { readonly held: true; readonly model: MessageModel | undefined };

/** The session's standing in the store under a home; a home with no store holds none. */
export function standing(home: string, id: string): Standing {
  const database = databasePath(home);
  if (!isPresent(database)) return { held: false };

  using store = openStoreCopy(database);
  const row = store.db.prepare(SESSION_BY_ID).get(id) as { model: string | null } | undefined;
  if (row === undefined) return { held: false };
  if (row.model !== null) return { held: true, model: sessionModelOf(row.model) };

  const newest = store.db.prepare(NEWEST_ASSISTANT_MODEL).get(id) as
    | { model: string | null }
    | undefined;

  return { held: true, model: sessionModelOf(newest?.model ?? null) };
}

/** Whether the store under a home holds the session; a home with no store holds none. */
export function holds(home: string, id: string): boolean {
  return standing(home, id).held;
}

// The id of the home's only top-level session.
function onlyRoot(database: string, db: DatabaseSync): string {
  const roots = db
    .prepare("SELECT id FROM session_v2 WHERE parent_id IS NULL ORDER BY time_created, id")
    .all() as { id: string }[];
  const [only, ...more] = roots;
  if (only === undefined) {
    throw new Error(`no sessions in ${database}`);
  }

  if (more.length > 0) {
    throw new Error(
      `${roots.length} top-level sessions in ${database}; name one: ${roots.map((row) => row.id).join(", ")}`,
    );
  }

  return only.id;
}

/**
 * The id of the home's only top-level session.
 *
 * @throws {Error} the store is missing, or the home has no top-level session or several
 */
export function pick(home: string): string {
  const database = databasePath(home);
  using store = openStoreCopy(database);

  return onlyRoot(database, store.db);
}

// A message's inline tool items: the items of type `tool` in its data's content list; none where the list is absent.
function inlineToolItems(message: unknown): unknown[] {
  const content = isJsonObject(message) ? message.content : undefined;

  return Array.isArray(content)
    ? content.filter((item) => isJsonObject(item) && item.type === "tool")
    : [];
}

// The whole outputs of the session's cut results as this store holds them, each once, in message order.
function savedOutputs(database: string, id: string): string[] {
  using store = openStoreCopy(database);
  const dataDir = dirname(database);
  const rows = store.db.prepare(TOOL_ITEMS).all(id) as { message: string; part: string | null }[];
  const items = rows
    .flatMap((row) =>
      row.part === null
        ? inlineToolItems(JSON.parse(row.message))
        : [JSON.parse(row.part) as unknown],
    )
    .filter(isJsonObject);

  return uniq(
    items.flatMap((item) => {
      const path =
        isJsonObject(item.state) && typeof item.name === "string"
          ? storedOutputPath(cutStateOf(item.state), item.name, dataDir)
          : undefined;

      return path === undefined ? [] : [path];
    }),
  );
}

/**
 * The database and the sidecars beside it, then the whole outputs of the session's cut results as this store holds
 * them under the home (storedOutputPath), when the store holds the session; none otherwise. A copy of them under
 * another home is the session whole, which the build makes of one process's session between its turns.
 */
export function files(home: string, id: string): readonly string[] {
  if (!holds(home, id)) return [];

  const database = databasePath(home);
  const store = [database, ...SQLITE_SIDECARS.map((suffix) => database + suffix)].filter((path) =>
    isPresent(path),
  );

  return [...store, ...savedOutputs(database, id)];
}

/**
 * Lay a database the harness wrote at the data directory's database path under `home`, with the `-wal` and `-shm`
 * sidecars and the `blobs/` folder beside the file when they are there; nothing under `home` is overwritten.
 *
 * @throws {Error} the place is taken
 */
export async function lay(file: string, home: string): Promise<void> {
  const target = databasePath(home);
  copySqlite(file, target);

  const blobs = join(dirname(file), BLOBS_DIR);
  if (isDirectorySync(blobs)) {
    await cp(blobs, join(dirname(target), BLOBS_DIR), {
      recursive: true,
      errorOnExist: true,
      force: false,
    });
  }
}
