// Where a session is under a home: the one database file, and the session id in it, printed as one location
// string the reader takes back apart. With an id the location is computed alone, whether or not the harness has
// written the session yet; without one the store is searched for the home's only top-level session.

import { databasePath, openStoreCopy, printLocation } from "./util.ts";

/**
 * The location of a session under a home.
 *
 * @param id - the session id; absent means the home's only top-level session
 * @returns `<database>#<session id>`; `read` refuses a session the store lacks
 * @throws {Error} no id was given and the store is missing, another version's, or holds no or several top-level
 *   sessions
 */
export function locate(home: string, id?: string): string {
  const database = databasePath(home);
  if (id !== undefined) return printLocation({ database, sessionId: id });

  using store = openStoreCopy(database);
  const roots = store.db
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

  return printLocation({ database, sessionId: only.id });
}
