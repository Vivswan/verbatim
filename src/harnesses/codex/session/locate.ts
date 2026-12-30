// Where a thread's rollout is under a CODEX_HOME: the one file named by its id, or the only rollout in the home.
// A thread the home holds no rollout of locates to the path a thread started now under that id would be written
// at, which does not exist until it is, which is how the launcher's seed tells a session not yet written from one
// that is. The thread a home means when none is named, and the files that hold one, are here too, and `lay`, the
// inverse: a rollout file the harness wrote, put where locate finds it.

import { constants, type Dirent, readdirSync } from "node:fs";
import { copyFile, mkdir } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { validate } from "uuid";
import { isMissing } from "../../../shared/fs.ts";
import { isJsonObject, type JsonObject } from "../../../shared/json.ts";
import { fileLines } from "../../../shared/lines.ts";
import { REVERTED_ROLLOUT_NAME, ROLLOUT_FILE_NAME, SESSIONS_DIR } from "../harness/records.ts";
import { keptNameFate, rolloutPath, rolloutStamp } from "../store/util.ts";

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

/** A rollout's session_meta payload as a placement reads it: the thread id, a UUID, and the start; the rest as written. */
export type SessionMetaHead = JsonObject & { readonly id: string; readonly timestamp: string };

// The first line that says anything, read no further.
async function openingLine(file: string): Promise<string | undefined> {
  for await (const line of fileLines(file)) {
    if (line.trim() !== "") return line;
  }

  return undefined;
}

/**
 * The session_meta line a rollout opens with: the thread id, a UUID as the binary names threads and lists their
 * files, and the start, a timestamp naming the UTC day the file is placed under, with the rest of the payload as
 * written.
 *
 * @throws {Error} the first line is no session_meta, its id is no UUID, or its timestamp names no day
 */
export async function sessionMetaOf(file: string): Promise<SessionMetaHead> {
  const opening = (await openingLine(file)) ?? "";
  let line: unknown;
  try {
    line = JSON.parse(opening);
  } catch {
    line = undefined;
  }
  const payload =
    isJsonObject(line) && line.type === "session_meta" && isJsonObject(line.payload)
      ? line.payload
      : undefined;
  if (
    payload === undefined ||
    typeof payload.id !== "string" ||
    typeof payload.timestamp !== "string"
  ) {
    throw new Error(
      `${file}: the first line is no session_meta naming an id and a timestamp, so the file is no rollout`,
    );
  }
  if (!validate(payload.id)) {
    throw new Error(
      `${file}: the session_meta id ${JSON.stringify(payload.id)} is no UUID, the one name the binary lists a thread by`,
    );
  }
  if (rolloutStamp(payload.timestamp) === undefined) {
    throw new Error(
      `${file}: the session_meta timestamp ${JSON.stringify(payload.timestamp)} names no UTC day a rollout is placed under`,
    );
  }

  return { ...payload, id: payload.id, timestamp: payload.timestamp };
}

// What marks a reverted session's rollout: its name carrying a rollout id after the thread id, or its session_meta
// carrying `history_base`, the retained rollout its history continues from.
function lineageOf(name: string, meta: SessionMetaHead): string | undefined {
  if (REVERTED_ROLLOUT_NAME.test(name)) return "its name carries a rollout id after the thread id";
  if (meta.history_base !== undefined && meta.history_base !== null) {
    return "its session_meta carries history_base";
  }

  return undefined;
}

/**
 * Lay a rollout file the harness wrote where `locate` finds it: under the day its own name says when the name is a
 * rollout name carrying its thread id that the binary can list, else under the UTC day of its session_meta
 * timestamp with a fresh name; nothing under `home` is overwritten.
 *
 * @throws {Error} the first line is no session_meta naming a UUID and a timestamp, or the place is taken
 */
export async function lay(file: string, home: string): Promise<void> {
  const meta = await sessionMetaOf(file);
  const name = basename(file);
  const lineage = lineageOf(name, meta);
  if (lineage !== undefined) {
    throw new Error(
      `a reverted session's rollout (${lineage}) is not laid: its history continues from the retained rollout, which lay does not follow`,
    );
  }
  const id = meta.id.toLowerCase();
  const fate = keptNameFate(name, id, meta.id);
  const target = rolloutPath(home, id, meta.timestamp, fate.kind === "kept" ? fate : undefined);
  await mkdir(dirname(target), { recursive: true });
  await copyFile(file, target, constants.COPYFILE_EXCL);
}
