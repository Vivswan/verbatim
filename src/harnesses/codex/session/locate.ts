// Where a thread's rollout is under a CODEX_HOME: the one file named by its id, or the only rollout in the home.

import { type Dirent, readdirSync } from "node:fs";
import { join } from "node:path";
import { ROLLOUT_FILE_NAME, SESSIONS_DIR } from "../records.ts";

interface Found {
  readonly id: string;
  readonly path: string;
}

/** The home holds no rollout for the request: no sessions directory, no file for the id, or none at all. */
export class RolloutNotFound extends Error {}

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
 * @throws {RolloutNotFound} the home has no rollout for the id, or none at all
 * @throws {Error} the sessions directory cannot be read, or holds more than one rollout when no id names one
 */
export function locate(home: string, id?: string): string {
  const found = rollouts(home);
  if (id !== undefined) {
    const match = found.find((candidate) => candidate.id === id);
    if (match === undefined) {
      throw new RolloutNotFound(`no rollout for thread ${id} under ${join(home, SESSIONS_DIR)}`);
    }

    return match.path;
  }

  const [only, ...rest] = found;
  if (only === undefined) throw new RolloutNotFound(`no rollout under ${join(home, SESSIONS_DIR)}`);

  if (rest.length > 0) {
    throw new Error(
      `${found.length} rollouts under ${join(home, SESSIONS_DIR)}; name the thread id`,
    );
  }

  return only.path;
}
