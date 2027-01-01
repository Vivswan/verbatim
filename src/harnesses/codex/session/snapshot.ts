// A `thread_settings_applied` line's snapshot as Codex decodes it (settingsOf in store/util.ts): the record the
// resume and the request read, whose it is, the writer's projection of a kept line, and the cwd a thread resumes
// under.

import { isJsonObject, type JsonObject, type JsonValue } from "../../../shared/json.ts";
import { type BodyLine, type ContextLine, PAGINATED } from "../harness/records.ts";
import {
  absolutized,
  type KindedLine,
  loadedOnResume,
  settingsOf,
  uuidSpelled,
} from "../store/util.ts";

/**
 * A settings record as the request reads it (`ThreadSettingsSnapshot`): the summary, one of its four levels, and
 * the tier as spelled, each absent where the record sets none.
 */
export interface SettingsRecord {
  /** `reasoning_summary`, one of its four levels. */
  readonly summary: string | undefined;

  /** `service_tier` as spelled. */
  readonly tier: string | undefined;

  /** `personality`, one of Codex's three names, which a resume assigns over config.toml's (`thread_processor.rs`). */
  readonly personality: string | undefined;
}

/** The collaboration mode a settings record selects (`collaboration_mode.mode`) and the developer instructions it saves with it, which a resume restores from the record naming the thread's own id (`resumed_thread_settings`). */
export interface CollaborationSelection {
  readonly mode: string | undefined;
  readonly instructions: string | undefined;
}

/** A settings record as the reader decodes it, the selection beside the model settings. */
interface DecodedRecord extends SettingsRecord {
  readonly selection: CollaborationSelection | undefined;
}

/** A `thread_settings_applied` line as the resume reads it: the record Codex decodes, and whose it is. */
export interface SettingsLine {
  readonly record: DecodedRecord;
  /** The thread's own (its id, or the one the kept rollout was recorded under, which the writer renames to the thread's: `settleIdentity`), another thread's, or none named. */
  readonly owner: "own" | "other" | "none";
}

/** What the writer supplies on every settings line it lays: the workspace the rollout is written for, the provider the thread resumes under, and the session's recorded cwd (`from`), which the roots are matched by. */
export interface LaidSettings {
  readonly workspace: string;
  readonly provider: string;
  readonly from: JsonValue | undefined;
}

/**
 * A kept snapshot as the writer lays it: the workspace and provider supplied, the roots a list (none, or no list,
 * written as an empty one), each root that was the snapshot's own cwd or the recorded one moved to the workspace.
 * The writer lays every kept settings line through this, and the derivation judges a kept line as written through
 * it (asWritten) under the same placement, so both read one record; the writer's model substitution beside it
 * replaces one string with another and never fills a missing one, so it decodes alike.
 */
export function laidSnapshot(settings: JsonObject, laid: LaidSettings): JsonObject {
  const roots = Array.isArray(settings.runtime_workspace_roots)
    ? settings.runtime_workspace_roots
    : [];

  return {
    ...settings,
    model_provider_id: laid.provider,
    cwd: laid.workspace,
    runtime_workspace_roots: roots.map((root) =>
      root === settings.cwd || root === laid.from ? laid.workspace : root,
    ),
  };
}

// The record a settings line carries where Codex decodes it (settingsOf): the model settings and the collaboration
// selection; nothing for one it skips, which leaves the record before it standing.
function decodedRecord(line: KindedLine): DecodedRecord | undefined {
  const snapshot = settingsOf(line);
  if (snapshot === undefined) return undefined;

  return {
    summary: snapshot.reasoning_summary ?? undefined,
    tier: snapshot.service_tier ?? undefined,
    personality: snapshot.personality ?? undefined,
    selection: selectionOf(snapshot.collaboration_mode),
  };
}

// The selection a record's `collaboration_mode` object carries: its mode, and the developer instructions saved
// in its settings where they are a non-empty text; none where the object is not one.
function selectionOf(mode: unknown): CollaborationSelection | undefined {
  if (!isJsonObject(mode)) return undefined;

  const saved = isJsonObject(mode.settings) ? mode.settings.developer_instructions : undefined;

  return {
    mode: typeof mode.mode === "string" ? mode.mode : undefined,
    instructions: typeof saved === "string" && saved !== "" ? saved : undefined,
  };
}

// A line as the writer lays it: its settings object through laidSnapshot, any other line as it is; the decoder
// (settingsOf) then recognizes the event.
function asWritten(line: KindedLine, laid: LaidSettings): KindedLine {
  const payload = line.payload;
  if (!isJsonObject(payload)) return line;
  const settings = payload.thread_settings;
  if (!isJsonObject(settings)) return line;

  return {
    type: line.type,
    payload: { ...payload, thread_settings: laidSnapshot(settings, laid) },
  };
}

// The record a line carries where it is a settings event Codex decodes as the writer lays it; nothing for any other.
function recordOf(line: KindedLine, laid: LaidSettings): DecodedRecord | undefined {
  return decodedRecord(asWritten(line, laid));
}

// Whose a settings event is: the thread's own (one of `owners`: its id, or the one the kept rollout was recorded
// under, which the writer renames to the thread's: `settleIdentity`), another thread's, or none named; ids are
// compared in their one spelling.
function ownerOf(payload: JsonObject, owners: readonly string[]): SettingsLine["owner"] {
  const thread = uuidSpelled(payload.thread_id);
  if (thread === undefined) return "none";

  return owners.some((owner) => uuidSpelled(owner) === thread) ? "own" : "other";
}

/**
 * Whether `line` is a settings event Codex decodes once the writer has supplied its cwd and provider, whatever
 * thread it names: the startup backfill then reads the thread's provider off it (GAPS `model-provider`).
 */
export function recordsProvider(line: ContextLine, laid: LaidSettings): boolean {
  return recordOf(line, laid) !== undefined;
}

/**
 * The settings event a context line is, decoded as the writer lays it, with its owner; nothing for any other line,
 * or for one Codex's deserialize fails, which its loaders skip whole.
 */
export function settingsLineOf(
  line: ContextLine,
  owners: readonly string[],
  laid: LaidSettings,
): SettingsLine | undefined {
  const record = recordOf(line, laid);
  if (record === undefined) return undefined;

  return { record, owner: ownerOf(line.payload as unknown as JsonObject, owners) };
}

/**
 * The cwd a thread resumes under: the newest `thread_settings_applied` event among the lines Codex loads on resume
 * that names the thread itself and decodes as the rollout spells it gives its cwd, as the deserialize absolutizes
 * it; else the header gives its own, as spelled (`PathBuf`). A line Codex skips, one of another thread, or one
 * naming none is passed over (`resumed_thread_settings` in the history crate and the app server's `history_cwd`:
 * only a snapshot the thread owns restores its cwd).
 */
export function resumedCwd(
  meta: { readonly id: string; readonly cwd: string; readonly history_mode?: string },
  lines: readonly BodyLine[],
): string {
  const loaded = loadedOnResume(
    lines,
    (line) => line.type === "compacted",
    meta.history_mode === PAGINATED,
  );
  for (const line of loaded.toReversed()) {
    const snapshot = settingsOf(line);
    if (snapshot === undefined) continue;
    if (ownerOf(line.payload as unknown as JsonObject, [meta.id]) === "own") {
      return absolutized(snapshot.cwd);
    }
  }

  return meta.cwd;
}
