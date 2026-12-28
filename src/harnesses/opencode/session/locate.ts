// Where a session is under a home: the one database file, and the session id in it, printed as one location
// string the reader takes back apart.

import { databasePath, openStoreCopy, printLocation } from "./util.ts";

/**
 * The location of a session under a home.
 *
 * @param id - the session id; absent means the home's only top-level session
 * @returns `<database>#<session id>`
 * @throws {Error} the store is missing, the id is not in it, or no id was given and the home has none or several
 */
export function locate(home: string, id?: string): string {
  const database = databasePath(home);
  using store = openStoreCopy(database);
  if (id !== undefined) {
    const found = store.db.prepare("SELECT id FROM session_v2 WHERE id = ?").get(id);
    if (found === undefined) {
      throw new Error(`no session ${id} in ${database}`);
    }

    return printLocation({ database, sessionId: id });
  }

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
