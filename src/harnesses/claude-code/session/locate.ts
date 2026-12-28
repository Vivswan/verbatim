// Where a session lives under a Claude Code config directory: one folder per workspace under projects/, named by
// the workspace path with every character outside [A-Za-z0-9] turned into a dash, and one .jsonl file per session.
// A name over 200 characters is cut there and given a dash and a hash of the whole path, as the probe showed: the
// Java-style 32-bit string hash of the path, its absolute value in base 36.

import { existsSync, readdirSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { PROJECTS_DIR, SESSION_SUFFIX } from "../records.ts";

const NOT_ALPHANUMERIC = /[^A-Za-z0-9]/g;
const SLUG_LIMIT = 200;
const HASH_RADIX = 36;
const HASH_MULTIPLIER = 31;

function pathHash(path: string): string {
  let hash = 0;
  for (let index = 0; index < path.length; index += 1) {
    hash = (Math.imul(HASH_MULTIPLIER, hash) + path.charCodeAt(index)) | 0;
  }

  return Math.abs(hash).toString(HASH_RADIX);
}

/** The projects/ folder name the harness gives a workspace path. */
export function projectSlug(workspace: string): string {
  const slug = workspace.replace(NOT_ALPHANUMERIC, "-");
  if (slug.length <= SLUG_LIMIT) return slug;

  return `${slug.slice(0, SLUG_LIMIT)}-${pathHash(workspace)}`;
}

/** The session file the harness writes for `sessionId` in `workspace`, under `home`. */
export function sessionPath(home: string, workspace: string, sessionId: string): string {
  return join(home, PROJECTS_DIR, projectSlug(workspace), `${sessionId}${SESSION_SUFFIX}`);
}

function sessionFiles(home: string): string[] {
  const projects = join(home, PROJECTS_DIR);
  if (!existsSync(projects)) return [];

  const files: string[] = [];
  for (const project of readdirSync(projects).sort()) {
    const dir = join(projects, project);
    if (statSync(dir, { throwIfNoEntry: false })?.isDirectory() !== true) continue;

    for (const name of readdirSync(dir).sort()) {
      if (name.endsWith(SESSION_SUFFIX)) files.push(join(dir, name));
    }
  }

  return files;
}

/**
 * The session file for `id` under `home`, or the only session there when `id` is not given. A session the harness
 * has not written yet has no folder, since the folder is its workspace's: the path returned then sits directly
 * under projects/ and does not exist, which is what a caller asking before the first turn reads.
 *
 * @throws {Error} no id was given and the home holds no session or more than one
 */
export function locateSession(home: string, id?: string): string {
  const files = sessionFiles(home);
  if (id !== undefined) {
    const wanted = `${id}${SESSION_SUFFIX}`;

    return files.find((file) => basename(file) === wanted) ?? join(home, PROJECTS_DIR, wanted);
  }

  const [only, ...more] = files;
  if (only === undefined) throw new Error(`no session under ${home}`);
  if (more.length > 0) {
    throw new Error(`${files.length} sessions under ${home}; name one with --id`);
  }

  return only;
}
