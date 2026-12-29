// Where a thread's rollout is under a CODEX_HOME: the one file named by its id, or the only rollout in the home.
// A thread the home holds no rollout of locates to the path a thread started now under that id would be written
// at, which does not exist until it is, which is how the launcher's seed tells a session not yet written from one
// that is. The thread a home means when none is named, and the files that hold one, are here too.

import { type Dirent, readdirSync } from "node:fs";
import { join } from "node:path";
import { isMissing } from "../../../shared/fs.ts";
import { ROLLOUT_FILE_NAME, SESSIONS_DIR } from "../harness/records.ts";
import { rolloutPath } from "../store/util.ts";

interface Found {
  readonly id: string;
  readonly path: string;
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

// The one rollout a home holds, when no id names one.
function only(home: string): Found {
  const found = rollouts(home);
  const [first, ...rest] = found;
  if (first === undefined) throw new Error(`no rollout under ${join(home, SESSIONS_DIR)}`);

  if (rest.length > 0) {
    throw new Error(
      `${found.length} rollouts under ${join(home, SESSIONS_DIR)}; name the thread id`,
    );
  }

  return first;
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
  if (id === undefined) return only(home).path;

  const match = rollouts(home).find((candidate) => candidate.id === id);

  return match?.path ?? rolloutPath(home, id, new Date().toISOString());
}

/**
 * The id of the one thread a home holds.
 *
 * @throws {Error} the home holds no rollout
 * @throws {Error} the sessions directory cannot be read, or holds more than one rollout
 */
export function pick(home: string): string {
  return only(home).id;
}

/** The thread's rollout file, when the home holds it; none otherwise. */
export function files(home: string, id: string): readonly string[] {
  return rollouts(home)
    .filter((candidate) => candidate.id === id)
    .map((candidate) => candidate.path);
}
