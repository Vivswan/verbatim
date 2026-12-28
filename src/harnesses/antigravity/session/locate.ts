// Where a conversation lives under a home: `conversations/<id>.db` under the store directory, by id, or the one
// database there when no id is given. An id is one path segment of plain characters, so it cannot climb out of
// the store or nest under it.

import { readdirSync } from "node:fs";
import { join } from "node:path";
import { CONVERSATION_ID_GRAMMAR, STORE_DIR } from "../records.ts";

const CONVERSATIONS_DIR = "conversations";
const DB_SUFFIX = ".db";

/** The conversation directory of a home. */
export function conversationsDir(home: string): string {
  return join(home, STORE_DIR, CONVERSATIONS_DIR);
}

/**
 * The database path of a conversation.
 *
 * @throws {Error} the id is not one plain path segment, or no id was given and the home holds no conversation or
 *   more than one
 */
export function locate(home: string, id?: string): string {
  const dir = conversationsDir(home);
  if (id !== undefined) {
    if (!CONVERSATION_ID_GRAMMAR.test(id)) {
      throw new Error(
        `conversation id ${JSON.stringify(id)} is not one path segment of plain characters`,
      );
    }

    return join(dir, `${id}${DB_SUFFIX}`);
  }

  const ids = readdirSync(dir)
    .filter((name) => name.endsWith(DB_SUFFIX))
    .map((name) => name.slice(0, -DB_SUFFIX.length))
    .sort();
  const [only, ...rest] = ids;
  if (only === undefined) throw new Error(`${dir}: no conversation to pick; give an id`);
  if (rest.length > 0) {
    throw new Error(`${dir}: ${ids.length} conversations (${ids.join(", ")}); give an id`);
  }

  return join(dir, `${only}${DB_SUFFIX}`);
}
