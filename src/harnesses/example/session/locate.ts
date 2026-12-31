// Where a session file is under a home: by id when the caller has one, else the newest in the sessions folder,
// which is what the harness resumes when told nothing. An id is one path segment of plain characters; the ATIF
// schema allows any string, this store does not, so an id cannot climb out of the home or nest under it. The
// store's identity lives here too: the id it mints, the session a home means with none named, and the files that
// hold one, and `lay`, the inverse: a session file the harness wrote, put where locate finds it.

import { randomUUID } from "node:crypto";
import { constants, readdirSync, statSync } from "node:fs";
import { copyFile, mkdir } from "node:fs/promises";
import { basename, dirname, join, resolve, sep } from "node:path";
import { isPresent } from "../../../shared/fs.ts";
import { SESSION_ID_GRAMMAR, SESSION_SUFFIX, SESSIONS_DIR } from "../harness/records.ts";

const UP_TO_HOME = SESSIONS_DIR.split(sep).map(() => "..");

/** The folder every session of a home sits in. */
export function sessionsDir(home: string): string {
  return join(home, SESSIONS_DIR);
}

/**
 * The home a session path sits under, and the id its name carries: the inverse of `locate` with an id.
 *
 * @throws {Error} the path does not sit in a home's sessions folder, or its name is not a session id
 */
export function placedAs(sessionPath: string): { readonly home: string; readonly id: string } {
  const path = resolve(sessionPath);
  const home = resolve(dirname(path), ...UP_TO_HOME);
  const id = basename(path, SESSION_SUFFIX);
  const placed = dirname(path) === sessionsDir(home) && path.endsWith(SESSION_SUFFIX);
  if (!placed || !SESSION_ID_GRAMMAR.test(id)) {
    throw new Error(`${sessionPath} is not a session path under a home`);
  }

  return { home, id };
}

function newest(dir: string): string | undefined {
  if (!isPresent(dir)) return undefined;

  const files = readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(SESSION_SUFFIX))
    .filter((entry) => SESSION_ID_GRAMMAR.test(basename(entry.name, SESSION_SUFFIX)))
    .map((entry) => {
      const path = join(dir, entry.name);

      return { path, modified: statSync(path).mtimeMs };
    })
    .sort((a, b) => b.modified - a.modified || a.path.localeCompare(b.path));

  return files[0]?.path;
}

/**
 * The session file for `id`, or the newest one when `id` is absent.
 *
 * @throws {Error} the id is not one path segment of plain characters, or no id was given and the home holds no session
 */
export function locate(home: string, id?: string): string {
  const dir = sessionsDir(home);
  if (id !== undefined) {
    if (!SESSION_ID_GRAMMAR.test(id)) {
      throw new Error(
        `session id ${JSON.stringify(id)} is not one path segment of plain characters`,
      );
    }

    return join(dir, `${id}${SESSION_SUFFIX}`);
  }

  const found = newest(dir);
  if (found === undefined) throw new Error(`no example session under ${dir}`);

  return found;
}

/** A new session id: a UUID, which is one path segment of plain characters. */
export function mint(): string {
  return randomUUID();
}

/**
 * The id of the newest session under a home, the one the harness resumes when told nothing.
 *
 * @throws {Error} the home holds no session
 */
export function pick(home: string): string {
  return placedAs(locate(home)).id;
}

/**
 * The one file that holds the session, when it is written.
 *
 * @throws {Error} the id is not one path segment of plain characters
 */
export function files(home: string, id: string): readonly string[] {
  const path = locate(home, id);

  return isPresent(path) ? [path] : [];
}

/**
 * Lay a session file the harness wrote, named `<id>.json`, into the sessions folder under `home`; nothing under
 * `home` is overwritten.
 *
 * @throws {Error} the file is not named `<id>.json` with an id of one plain path segment, or the place is taken
 */
export async function lay(file: string, home: string): Promise<void> {
  const name = basename(file);
  const id = basename(name, SESSION_SUFFIX);
  if (!name.endsWith(SESSION_SUFFIX) || !SESSION_ID_GRAMMAR.test(id)) {
    throw new Error(
      `${file}: a session file is named <id>${SESSION_SUFFIX}, the id one path segment of plain characters`,
    );
  }

  const target = locate(home, id);
  await mkdir(dirname(target), { recursive: true });
  await copyFile(file, target, constants.COPYFILE_EXCL);
}
