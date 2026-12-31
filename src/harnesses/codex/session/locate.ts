// Where a thread's rollout is under a CODEX_HOME: the newest file named by its id, as Codex resumes a thread
// (`thread/revert` leaves the earlier rollouts beside the one it continues from), or the only thread in the home.
// A thread the home holds no rollout of locates to the path a thread started now under that id would be written
// at, which does not exist until it is, which is how the launcher's seed tells a session not yet written from one
// that is. The thread a home means when none is named, and the files that hold one, are here too, and `lay`, the
// inverse: a rollout file the harness wrote, put where locate finds it.

import { constants } from "node:fs";
import { copyFile, mkdir } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { validate } from "uuid";
import { isJsonObject, type JsonObject } from "../../../shared/json.ts";
import { fileLines, type LineTooLongError, namedLines } from "../../../shared/lines.ts";
import { ARCHIVED_SESSIONS_DIR, SESSIONS_DIR } from "../harness/records.ts";
import {
  freshRolloutName,
  keptNameFate,
  parseRolloutName,
  type RolloutFile,
  rolloutPath,
  rolloutStamp,
  rolloutsUnder,
  uuidSpelled,
} from "../store/util.ts";

// The thread's rollouts in Codex's order, the one it resumes last; the id in any spelling Codex parses. Codex
// resolves a named thread among the active sessions and reads archived storage on a miss alone
// (`thread_rollout_resolver.rs`), so the archived tree counts when the active one holds none of the thread.
function rollouts(home: string, id: string): RolloutFile[] {
  const thread = uuidSpelled(id) ?? id;
  const under = (dir: string): RolloutFile[] =>
    rolloutsUnder([join(home, dir)], "tree").filter((found) => found.threadId === thread);
  const active = under(SESSIONS_DIR);

  return active.length > 0 ? active : under(ARCHIVED_SESSIONS_DIR);
}

// The newest rollout, the one Codex resumes: a compressed one is refused by name, since this plug-in does not
// decompress it and the plain file before it would be another history.
function newestOf(found: readonly RolloutFile[]): RolloutFile | undefined {
  const newest = found.at(-1);
  if (newest?.compressed) {
    throw new Error(
      `${newest.path}: the thread's newest rollout is compressed (.jsonl.zst), which this plug-in does not read`,
    );
  }

  return newest;
}

// The one thread a home holds, when no id names one: its newest rollout.
function only(home: string): RolloutFile {
  const found = rolloutsUnder([join(home, SESSIONS_DIR)], "tree");
  const threads = new Set(found.map((candidate) => candidate.threadId));
  if (threads.size > 1) {
    throw new Error(
      `${threads.size} threads under ${join(home, SESSIONS_DIR)}; name the thread id`,
    );
  }

  const newest = newestOf(found);
  if (newest === undefined) throw new Error(`no rollout under ${join(home, SESSIONS_DIR)}`);

  return newest;
}

/**
 * The rollout file of a thread under `home`, the newest of the thread's by its name's stamp, then its rollout id,
 * among the active sessions, else among the archived ones.
 *
 * @param id - the thread id; absent means the home must hold exactly one thread among the active sessions
 * @returns the file named by the id, or for a thread the home holds none of, the path a thread started now under
 *   that id would be written at, which does not exist
 * @throws {Error} the sessions directory cannot be read, the newest rollout is compressed, or no id was given and
 *   the home holds no rollout or more than one thread
 */
export function locate(home: string, id?: string): string {
  if (id === undefined) return only(home).path;

  const newest = newestOf(rollouts(home, id));

  return (
    newest?.path ??
    rolloutPath(home, freshRolloutName(uuidSpelled(id) ?? id, new Date().toISOString()))
  );
}

/**
 * The id of the one thread a home holds.
 *
 * @throws {Error} the home holds no rollout
 * @throws {Error} the sessions directory cannot be read, or holds more than one thread
 */
export function pick(home: string): string {
  return only(home).threadId;
}

/** The thread's rollout files, when the home holds any, in Codex's order, the one it resumes last, a compressed one among them, the archived ones when the active sessions hold none; none otherwise. */
export function files(home: string, id: string): readonly string[] {
  return rollouts(home, id).map((candidate) => candidate.path);
}

/** A rollout's session_meta payload as a placement reads it: the thread id, a UUID, and the start; the rest as written. */
export type SessionMetaHead = JsonObject & { readonly id: string; readonly timestamp: string };

// The first line that says anything, read no further.
async function openingLine(file: string): Promise<string | undefined> {
  const named = (error: LineTooLongError) => new Error(`${file}:${error.line}: ${error.detail}`);
  for await (const line of namedLines(fileLines(file), named)) {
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
  const parsed = parseRolloutName(name);
  if (parsed !== undefined && parsed.rolloutId !== parsed.threadId) {
    return "its name carries a rollout id after the thread id";
  }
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
  const id = uuidSpelled(meta.id) ?? meta.id.toLowerCase();
  const fate = keptNameFate(name, id, meta.id, 0);
  const target = rolloutPath(
    home,
    fate.kind === "kept" ? fate : freshRolloutName(id, meta.timestamp),
  );
  await mkdir(dirname(target), { recursive: true });
  await copyFile(file, target, constants.COPYFILE_EXCL);
}
