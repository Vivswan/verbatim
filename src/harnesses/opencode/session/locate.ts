// Where a session is under a home: the one database file, and the session id in it, printed as one location
// string the reader takes back apart. With an id the location is computed alone, whether or not the harness has
// written the session yet; without one the store is searched for the home's only top-level session. The session a
// home means when none is named, and the files that hold one, the database and whichever WAL sidecars are beside
// it, are here too, and `lay`, the inverse: a database the harness wrote, put where locate finds it, its sidecars
// and blobs with it.

import { cp } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { copySqlite, isDirectorySync, isPresent, SQLITE_SIDECARS } from "../../../shared/fs.ts";
import { BLOBS_DIR, type MessageModel } from "../harness/records.ts";
import { databasePath, openStoreCopy, printLocation, sessionModelOf } from "./util.ts";

const SESSION_BY_ID = "SELECT model FROM session_v2 WHERE id = ?";
// The newest assistant message's model, the harness's next candidate when the row names none (2.6.7 session/store.ts
// lastModel), taken where a configured provider serves it (session/runner/model.ts).
const NEWEST_ASSISTANT_MODEL =
  "SELECT json_extract(data, '$.model') AS model FROM session_message WHERE session_id = ? AND type = 'assistant' ORDER BY seq DESC LIMIT 1";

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
 * The location of a session under a home.
 *
 * @param id - the session id; absent means the home's only top-level session
 * @returns `<database>#<session id>`
 * @throws {Error} no id was given and the store is missing, its tables not the verified ones, or holds no or several top-level
 *   sessions
 */
export function locate(home: string, id?: string): string {
  const database = databasePath(home);
  if (id !== undefined) return printLocation({ database, sessionId: id });

  using store = openStoreCopy(database);

  return printLocation({ database, sessionId: onlyRoot(database, store.db) });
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

/** The database and the sidecars beside it, when the store holds the session; none otherwise. */
export function files(home: string, id: string): readonly string[] {
  if (!holds(home, id)) return [];

  const database = databasePath(home);

  return [database, ...SQLITE_SIDECARS.map((suffix) => database + suffix)].filter((path) =>
    isPresent(path),
  );
}

/**
 * Lay a database the harness wrote at the data directory's database path under `home`, with the `-wal` and `-shm`
 * sidecars and the `blobs/` folder beside the file when they are there; nothing under `home` is overwritten.
 *
 * @throws {Error} the place is taken
 */
export async function lay(file: string, home: string): Promise<void> {
  const target = databasePath(home);
  await copySqlite(file, target);

  const blobs = join(dirname(file), BLOBS_DIR);
  if (isDirectorySync(blobs)) {
    await cp(blobs, join(dirname(target), BLOBS_DIR), {
      recursive: true,
      errorOnExist: true,
      force: false,
    });
  }
}
