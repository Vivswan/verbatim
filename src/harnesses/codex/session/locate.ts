// Where a thread's rollout is under a CODEX_HOME: the one file named by its id, or the only rollout in the home.
// A thread the home holds no rollout of locates to the path a thread started now under that id would be written
// at, which does not exist until it is; the launcher's seed and the build's snapshot before a first turn tell a
// session not yet written from one that is by that path's existence, as they do for every store.

import { type Dirent, readdirSync } from "node:fs";
import { join } from "node:path";
import { ROLLOUT_FILE_NAME, SESSIONS_DIR } from "../records.ts";
import { rolloutPath } from "./util.ts";

interface Found {
  readonly id: string;
  readonly path: string;
}

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === "ENOENT";
}

function entriesUnder(root: string): Dirent[] {
  try {
    return readdirSync(root, { recursive: true, withFileTypes: true });
  } catch (error) {
    if (isMissing(error)) return [];

    throw error;
  }
}

function rollouts(home: string): Found[] {
  const found: Found[] = [];
  for (const entry of entriesUnder(join(home, SESSIONS_DIR))) {
    const id = ROLLOUT_FILE_NAME.exec(entry.name)?.groups?.id;
    if (entry.isFile() && id !== undefined)
      found.push({ id, path: join(entry.parentPath, entry.name) });
  }

  return found.toSorted((a, b) => a.path.localeCompare(b.path));
}

/**
 * The rollout file of a thread under `home`.
 *
 * @param id - the thread id; absent means the home must hold exactly one rollout
 * @returns the file named by the id, or for a thread the home holds none of, the path a thread started now under
 *   that id would be written at, which does not exist
 * @throws {Error} the sessions directory cannot be read, or no id was given and the home holds no rollout or
 *   more than one
 */
export function locate(home: string, id?: string): string {
  const found = rollouts(home);
  if (id !== undefined) {
    const match = found.find((candidate) => candidate.id === id);

    return match?.path ?? rolloutPath(home, id, new Date().toISOString());
  }

  const [only, ...rest] = found;
  if (only === undefined) throw new Error(`no rollout under ${join(home, SESSIONS_DIR)}`);

  if (rest.length > 0) {
    throw new Error(
      `${found.length} rollouts under ${join(home, SESSIONS_DIR)}; name the thread id`,
    );
  }

  return only.path;
}
