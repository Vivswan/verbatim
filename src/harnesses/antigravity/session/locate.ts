// Where a conversation lives under a home: `conversations/<id>.db` under the store directory, by id, or the one
// database there when no id is given. An id is one path segment of plain characters, so it cannot climb out of
// the store or nest under it. The conversation a home means when none is named, and the files that hold one, are
// here too, and `lay`, the inverse: a database the harness wrote, put where locate finds it, its mirror with it.

import { readdirSync } from "node:fs";
import { cp } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { copySqlite, isDirectorySync, isPresent, SQLITE_SIDECARS } from "../../../shared/fs.ts";
import { isMissing } from "../../../shared/paths.ts";
import { CONVERSATION_ID_GRAMMAR, STORE_DIR } from "../harness/records.ts";

const CONVERSATIONS_DIR = "conversations";
const DB_SUFFIX = ".db";
// The transcript mirror agy keeps beside the conversations, one folder per conversation id, and under it the file
// holding a `run_command` result's whole text by the result's row (GAPS `output-cut`).
const BRAIN_DIR = "brain";
const SYSTEM_DIR = ".system_generated";
const STEPS_DIR = "steps";
const OUTPUT_FILE = "output.txt";

/** The conversation directory of a home. */
function conversationsDir(home: string): string {
  return join(home, STORE_DIR, CONVERSATIONS_DIR);
}

// The names in the conversation directory; none where the harness has made no directory yet.
function entriesOf(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch (error) {
    if (isMissing(error)) return [];

    throw error;
  }
}

/** The file agy keeps a `run_command` result's whole text in under `home`: the conversation's brain folder, by the result's row. */
export function outputPath(home: string, id: string, row: number): string {
  return join(home, STORE_DIR, BRAIN_DIR, id, SYSTEM_DIR, STEPS_DIR, String(row), OUTPUT_FILE);
}

// The output files under the conversation's brain folder, by row: the whole texts of the results the store keeps as
// previews (GAPS `output-cut`); none where agy or the writer kept none.
function outputFiles(home: string, id: string): string[] {
  const steps = join(home, STORE_DIR, BRAIN_DIR, id, SYSTEM_DIR, STEPS_DIR);
  const rows = entriesOf(steps)
    .filter((name) => /^(?:0|[1-9]\d*)$/.test(name))
    .map(Number)
    .sort((a, b) => a - b);

  return rows.map((row) => outputPath(home, id, row)).filter(isPresent);
}

/**
 * The id of the one conversation a home holds.
 *
 * @throws {Error} the home holds no conversation or more than one
 */
export function pick(home: string): string {
  const dir = conversationsDir(home);
  const ids = entriesOf(dir)
    .filter((name) => name.endsWith(DB_SUFFIX))
    .map((name) => name.slice(0, -DB_SUFFIX.length))
    .sort();
  const [only, ...rest] = ids;
  if (only === undefined) throw new Error(`${dir}: no conversation to pick; give an id`);
  if (rest.length > 0) {
    throw new Error(`${dir}: ${ids.length} conversations (${ids.join(", ")}); give an id`);
  }

  return only;
}

/**
 * The database path of a conversation.
 *
 * @throws {Error} the id is not one plain path segment, or no id was given and the home holds no conversation or
 *   more than one
 */
export function locate(home: string, id?: string): string {
  const dir = conversationsDir(home);
  if (id === undefined) return join(dir, `${pick(home)}${DB_SUFFIX}`);

  if (!CONVERSATION_ID_GRAMMAR.test(id)) {
    throw new Error(
      `conversation id ${JSON.stringify(id)} is not one path segment of plain characters`,
    );
  }

  return join(dir, `${id}${DB_SUFFIX}`);
}

/**
 * The conversation's database, when it is written, with the WAL sidecars beside it while a process holds them: one
 * process fed every turn keeps its rows in the sidecars until it exits (measured on 1.6.7 between the turns of a
 * stream-json process), so a copy taken between turns reads as the store stands, and the output files the brain
 * keeps beside it (`outputPath`), in row order. None when nothing is written.
 *
 * @throws {Error} the id is not one plain path segment
 */
export function files(home: string, id: string): readonly string[] {
  const path = locate(home, id);
  if (!isPresent(path)) return [];

  return [
    path,
    ...SQLITE_SIDECARS.map((suffix) => path + suffix).filter(isPresent),
    ...outputFiles(home, id),
  ];
}

// The mirror a drop carries for `id`: `brain/<id>/` beside the database, or, for a database still in its store's
// conversation directory, beside that directory as agy keeps it; nothing when neither is there.
function mirrorBeside(file: string, id: string): string | undefined {
  // Resolved, so a bare name given from inside the conversation directory still reads that directory's name.
  const dir = resolve(dirname(file));
  const candidates = [join(dir, BRAIN_DIR, id)];
  if (basename(dir) === CONVERSATIONS_DIR) candidates.push(join(dirname(dir), BRAIN_DIR, id));

  return candidates.find((candidate) => isDirectorySync(candidate));
}

/** That file beside a conversation database (`mirrorBeside`), or nothing where the database stands without its mirror. */
export function outputBeside(file: string, id: string, row: number): string | undefined {
  const mirror = mirrorBeside(file, id);

  return mirror === undefined
    ? undefined
    : join(mirror, SYSTEM_DIR, STEPS_DIR, String(row), OUTPUT_FILE);
}

/**
 * Lay a conversation database the harness wrote, named `<id>.db`, with its WAL sidecars, where `locate` finds it,
 * and the `brain/<id>/` mirror beside the file, or beside its conversation directory, into the store's brain when
 * the drop carried it; nothing under `home` is overwritten.
 *
 * @throws {Error} the file is not named `<id>.db` with an id of one plain path segment, or the place is taken
 */
export async function lay(file: string, home: string): Promise<void> {
  const name = basename(file);
  if (!name.endsWith(DB_SUFFIX)) {
    throw new Error(`${file}: a conversation database is named <id>${DB_SUFFIX}`);
  }

  const id = name.slice(0, -DB_SUFFIX.length);
  const target = locate(home, id);
  copySqlite(file, target);

  const mirror = mirrorBeside(file, id);
  if (mirror !== undefined) {
    await cp(mirror, join(home, STORE_DIR, BRAIN_DIR, id), {
      recursive: true,
      errorOnExist: true,
      force: false,
    });
  }
}
