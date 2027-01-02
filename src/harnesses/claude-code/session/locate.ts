// Where a session lives under a Claude Code config directory: one folder per workspace under projects/, named by
// the workspace path with every character outside [A-Za-z0-9] turned into a dash, and one .jsonl file per session,
// named by its UUID: a .jsonl under a project folder with another name is no session.
// A name over 200 characters is cut there and given a dash and a hash of the whole path, as the probe showed: the
// Java-style 32-bit string hash of the path, its absolute value in base 36 (GAPS project-slug); cc-session-io's
// projectPathToHash is that rule, so the folder name is its. The store's identity is here too: the
// id it mints, the session a home means with none named, and the files that hold one, the session file, the
// subagent files under the folder of its name, and its task store under tasks/. `lay` is locate's inverse: a
// session file the harness wrote, put where locate finds it, with that folder.

import { randomUUID } from "node:crypto";
import { constants, readdirSync } from "node:fs";
import { copyFile, cp, mkdir } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { projectPathToHash } from "cc-session-io";
import { Schema } from "effect";
import { v5 } from "uuid";
import { isDirectorySync, isPresent, pathsUnder } from "../../../shared/fs.ts";
import { isJsonObject } from "../../../shared/json.ts";
import { fileLines, type LineTooLongError, namedLines } from "../../../shared/lines.ts";
import { isChainKind, PROJECTS_DIR, SESSION_SUFFIX } from "../harness/records.ts";
import { taskDirectory } from "../store/tasks.ts";

// A session id is a UUID's shape (hex in either case, any version), the one name the harness gives a session
// file, so an id names a file and nothing beyond it.
const isSessionId = Schema.is(Schema.String.check(Schema.isGUID()));
// The namespace a trajectory id that is no UUID becomes a session id under, so the writer and the derive agree.
const SESSION_NAMESPACE = "6ba7b812-9dad-11d1-80b4-00c04fd430c8";

/** The session file the harness writes for `sessionId` in `workspace`, under `home`. */
export function sessionPath(home: string, workspace: string, sessionId: string): string {
  return join(home, PROJECTS_DIR, projectPathToHash(workspace), `${sessionId}${SESSION_SUFFIX}`);
}

// The folder under the session's own folder where the harness saves a Bash output past its limit (GAPS `persisted-output`).
const TOOL_RESULTS_DIR = "tool-results";

/** What a persisted output's file name ends in under that folder. */
export const PERSISTED_SUFFIX = ".txt";

/** The folder holding the persisted outputs of the session at `path` with `sessionId`, under the folder of its name beside the file. */
export function toolResultsDir(path: string, sessionId: string): string {
  return join(dirname(path), sessionId, TOOL_RESULTS_DIR);
}

// Two listings, project folders then their files, not a walk (pathsUnder): the session files sit at this one depth,
// and a walk's order by whole path puts `-repo-a/<id>` before `-repo/<id>`, where this puts `-repo` first, the file
// locate returns for an id under both.
function sessionFiles(home: string): string[] {
  const projects = join(home, PROJECTS_DIR);
  if (!isPresent(projects)) return [];

  const files: string[] = [];
  for (const project of readdirSync(projects).sort()) {
    const dir = join(projects, project);
    if (!isDirectorySync(dir)) continue;

    for (const name of readdirSync(dir).sort()) {
      if (name.endsWith(SESSION_SUFFIX) && isSessionId(basename(name, SESSION_SUFFIX))) {
        files.push(join(dir, name));
      }
    }
  }

  return files;
}

/**
 * The session file under `home`: the one for `id`, or nothing when the harness has not written it yet (its folder
 * is the workspace's, which an id alone does not name); without an id, the one session the home holds.
 *
 * @throws {Error} the id is not a UUID; no id was given and the home holds no session or more than one
 * @throws {Error} the projects directory or a project folder cannot be read
 */
export function locate(home: string): string;
export function locate(home: string, id: string): string | undefined;
export function locate(home: string, id?: string): string | undefined {
  if (id !== undefined && !isSessionId(id)) {
    throw new Error(
      `session id ${JSON.stringify(id)} is not a UUID, the one name the harness gives a session`,
    );
  }

  const files = sessionFiles(home);
  if (id === undefined) {
    const [only, ...more] = files;
    if (only === undefined) throw new Error(`no session under ${home}`);
    if (more.length > 0) {
      throw new Error(`${files.length} sessions under ${home}; name one with --id`);
    }

    return only;
  }

  const wanted = `${id}${SESSION_SUFFIX}`;

  return files.find((file) => basename(file) === wanted);
}

/** A new session id: a UUID, the name the harness gives a session file. */
export function mint(): string {
  return randomUUID();
}

/** The session id a trajectory is written under: its own id when that is a UUID, else the v5 UUID of it, the same on every write. */
export function sessionIdOf(trajectoryId: string): string {
  return isSessionId(trajectoryId) ? trajectoryId : v5(trajectoryId, SESSION_NAMESPACE);
}

/**
 * The id of the one session a home holds.
 *
 * @throws {Error} the home holds no session or more than one
 * @throws {Error} the projects directory or a project folder cannot be read
 */
export function pick(home: string): string {
  return basename(locate(home), SESSION_SUFFIX);
}

// Every file under `dir`, sorted; none where no directory is there, a file in its place included.
function filesUnder(dir: string): string[] {
  if (!isDirectorySync(dir)) return [];

  return pathsUnder(dir, (entry) => entry.isFile()).map((path) => join(dir, path));
}

/**
 * The files that hold the session: its file, every file under the folder of its name beside it, where the harness
 * keeps its subagents and the persisted outputs of its Bash results (GAPS `persisted-output`), and every file of
 * its task store under tasks/; none when the harness has not written it yet.
 *
 * @throws {Error} the id is not a UUID
 * @throws {Error} the projects directory, a project folder, the folder of the session's name, or its task store
 *   cannot be read
 */
export function files(home: string, id: string): readonly string[] {
  const path = locate(home, id);
  if (path === undefined) return [];

  return [path, ...filesUnder(join(dirname(path), id)), ...filesUnder(taskDirectory(home, id))];
}

// A line past what one string holds, named with the file as the store names it (store/rows.ts).
function tooLong(file: string): (error: LineTooLongError) => Error {
  return (error) =>
    new Error(`${file}:${error.line}: ${error.detail}, so the file is no session file`);
}

// The first chain row's identity, the two fields that place a session file, read no further than that row; a
// line that is no JSON refuses the whole file, since the reader would read nothing after it either.
async function identityOf(
  file: string,
): Promise<{ readonly sessionId: string; readonly cwd: string }> {
  let index = 0;
  for await (const text of namedLines(fileLines(file), tooLong(file))) {
    index += 1;
    if (text.trim() === "") continue;

    let row: unknown;
    try {
      row = JSON.parse(text);
    } catch {
      throw new Error(`${file}:${index}: not JSON, so the file is no session file`);
    }
    if (!isJsonObject(row) || typeof row.type !== "string" || !isChainKind(row.type)) continue;
    if (typeof row.sessionId !== "string" || typeof row.cwd !== "string") {
      throw new Error(
        `${file}:${index}: the first chain row names no sessionId and cwd, which place a session file`,
      );
    }

    return { sessionId: row.sessionId, cwd: row.cwd };
  }

  throw new Error(
    `${file}: no chain row names a session id and a cwd, so the file is no session file`,
  );
}

/**
 * Lay a session file the harness wrote where `locate` finds it: under the projects folder of the cwd its first
 * chain row records, named by that row's session id, with the folder of its name beside the file, its subagents
 * and persisted outputs, when there is one; nothing under `home` is overwritten.
 *
 * @throws {Error} no chain row names a session id and a cwd, the id is not a UUID, or the place is taken
 */
export async function lay(file: string, home: string): Promise<void> {
  const { sessionId, cwd } = await identityOf(file);
  if (!isSessionId(sessionId)) {
    throw new Error(
      `${file}: session id ${JSON.stringify(sessionId)} is not a UUID, the one name the harness gives a session`,
    );
  }

  const target = sessionPath(home, cwd, sessionId);
  await mkdir(dirname(target), { recursive: true });
  await copyFile(file, target, constants.COPYFILE_EXCL);

  const beside = join(dirname(file), sessionId);
  if (isDirectorySync(beside)) {
    await cp(beside, join(dirname(target), sessionId), {
      recursive: true,
      errorOnExist: true,
      force: false,
    });
  }
}
