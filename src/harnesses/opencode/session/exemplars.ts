// The records the writer clones, read from this harness's own probe session: the store's schema and migration
// ids, and one row or row `data` of each kind with its identity fields blanked, so a written session carries the
// harness's own column values wherever the trajectory says nothing. A call's id, tool, and state are blanked
// with them: the probe's workspace path sits in its input and result, and the writer reads the executed flag alone.

import type { DatabaseSync } from "node:sqlite";
import type { Exemplars } from "../../../profile/store/records.ts";
import type { JsonObject } from "../../../shared/json.ts";
import type { SessionFiles } from "../../contract/records/records.ts";
import type { MessageType } from "../harness/records.ts";
import { openStoreCopy } from "./util.ts";

const MESSAGE_KINDS: readonly MessageType[] = ["user", "assistant", "compaction", "idle"];
const PART_KINDS = ["text", "tool"] as const;
const BLANK_SESSION_COLUMNS = [
  "id",
  "project_id",
  "parent_id",
  "slug",
  "directory",
  "title",
  "model",
  "time_created",
  "time_updated",
  "time_busy",
  "time_idle",
  "time_compacting",
] as const;
const BLANK_PROJECT_COLUMNS = [
  "id",
  "worktree",
  "time_created",
  "time_updated",
  "time_active",
] as const;
const BLANK_DATA_KEYS = [
  "time",
  "text",
  "files",
  "summary",
  "metadata",
  "model",
  "error",
  "content",
  "id",
  "name",
  "state",
] as const;

function blanked(row: JsonObject, keys: readonly string[]): JsonObject {
  return Object.fromEntries(
    Object.entries(row).map(([key, value]) => [key, keys.includes(key) ? null : value] as const),
  );
}

function dataExemplar(
  db: DatabaseSync,
  table: string,
  column: string,
  kind: string,
): JsonObject | undefined {
  const row = db
    .prepare(`SELECT data FROM ${table} WHERE ${column} = ? ORDER BY rowid LIMIT 1`)
    .get(kind) as { data: string } | undefined;
  if (row === undefined) return undefined;

  return blanked(JSON.parse(row.data) as JsonObject, BLANK_DATA_KEYS);
}

function schemaExemplar(db: DatabaseSync): JsonObject {
  const statements = (
    db.prepare("SELECT sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY rowid").all() as {
      sql: string;
    }[]
  ).map((row) => row.sql);
  const migrations = (
    db.prepare("SELECT id FROM migration ORDER BY rowid").all() as { id: string }[]
  ).map((row) => row.id);

  return { statements, migrations };
}

/**
 * The exemplars of a probe session's store.
 *
 * @param files - what the probe's writer or resume left: the session id and the database file
 * @returns `schema`, `project`, `session`, one `message.<type>` per message kind found, one `part.<type>` per part kind found
 * @throws {Error} the store is missing, its tables are not the verified ones, or it has no such session
 */
export async function exemplars(files: SessionFiles): Promise<Exemplars> {
  const database = files.paths[0];
  if (database === undefined) {
    throw new Error("the probe session names no database file");
  }

  using store = openStoreCopy(database);
  const db = store.db;
  const session = db.prepare("SELECT * FROM session_v2 WHERE id = ?").get(files.sessionId) as
    | JsonObject
    | undefined;
  if (session === undefined) {
    throw new Error(`no session ${files.sessionId} in ${database}`);
  }

  const project = db
    .prepare("SELECT * FROM project WHERE id = ?")
    .get(String(session.project_id)) as JsonObject | undefined;
  const found: Record<string, JsonObject> = {
    schema: schemaExemplar(db),
    session: blanked(session, BLANK_SESSION_COLUMNS),
  };
  if (project !== undefined) found.project = blanked(project, BLANK_PROJECT_COLUMNS);

  const messages = MESSAGE_KINDS.flatMap((kind) => {
    const data = dataExemplar(db, "session_message", "type", kind);

    return data === undefined ? [] : [[`message.${kind}`, data] as const];
  });
  const parts = PART_KINDS.flatMap((kind) => {
    const data = dataExemplar(db, "session_part", "type", kind);

    return data === undefined ? [] : [[`part.${kind}`, data] as const];
  });

  return { ...found, ...Object.fromEntries(messages), ...Object.fromEntries(parts) };
}
