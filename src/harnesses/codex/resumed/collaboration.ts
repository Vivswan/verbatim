// The collaboration mode section of a resumed turn, as Codex renders it (`collaboration_mode.rs`,
// `step_settings.rs`, session/mod.rs): the derive renders none of its text, so each reading either sends nothing
// in Codex or refuses by name, the local CLI's own threads reading as the first rows do.
//   `include_collaboration_mode_instructions = false`                         -> no section
//   a kept turn context naming a `collaboration_mode` (the reference's makes
//     the mode active, the latest one is the selection's fallback; an older
//     one is a historical mode this reading does not place)                   -> refused: the asked model's catalog text
//   the thread's own settings record (its thread id named) selecting plan     -> refused: the same
//   that record saving developer instructions                                 -> refused: Codex may send them
//   no context reference (a window opened anew)                               -> nothing: the first context is the profile's
//   no retained <collaboration_mode> developer text                           -> nothing: Absent, no instructions
//   the text beside a stored snapshot hashing the empty mode's fragment       -> nothing: unchanged
//   the text beside any other snapshot (other hash, none, a plain string)     -> refused: re-emitted

import { isJsonObject, type JsonObject, type JsonValue } from "../../../shared/json.ts";
import type { CollaborationSelection } from "../request/settings.ts";
import type { OriginatedItem } from "../request/wire.ts";
import type { PlannedLine } from "../store/plan.ts";
import { matchesMarked } from "./replay.ts";
import { fragmentHash, retainsFragment } from "./updates.ts";

// The markers of the fragment (`COLLABORATION_MODE_OPEN_TAG`, protocol.rs); the empty mode's fragment is the
// markers around no text, as `render` writes it, whose hash an exec resume stores (measured on 0.180.0).
const COLLABORATION_MARKERS = ["<collaboration_mode>", "</collaboration_mode>"] as const;

/** What the section is judged on. */
export interface CollaborationSources {
  /** `include_collaboration_mode_instructions` as config.toml leaves it; off, Codex adds no section. */
  readonly enabled: boolean;

  /** The lines Codex loads on resume (store/util.ts `loadedOnResume`), in the writer's order, whose kept turn contexts may name a mode. */
  readonly lines: readonly PlannedLine[];

  /** The selection of the thread's own settings record (`ResumeState.selection`), none where no such record stands. */
  readonly selection: CollaborationSelection | undefined;

  /** The stored world the section's snapshot is read from. */
  readonly stored: JsonObject | undefined;

  /** Whether a context reference stands; without one the full render reads no snapshot. */
  readonly reference: boolean;

  /** The history as sent, where a retained `<collaboration_mode>` developer text makes the snapshot count. */
  readonly history: readonly OriginatedItem[];
}

// The mode a kept turn context names, where one does: the reference's reads as the active mode
// (`active_collaboration_mode`, step_settings.rs) and the latest context's is the selection's fallback
// (session/mod.rs, `persisted_collaboration_mode`, none where that context names none); an older context's is a
// historical mode this reading does not place, refused the same way; a context before the newest compaction of a
// paginated thread is out of Codex's sight, never among the lines. The local CLI's own turns name none.
function namedMode(lines: readonly PlannedLine[]): JsonValue | undefined {
  for (const planned of lines) {
    if (planned.kind !== "context" || planned.line.type !== "turn_context") continue;

    const mode = planned.line.payload.collaboration_mode;
    if (mode !== undefined && mode !== null) return mode;
  }

  return undefined;
}

// What a stored snapshot reads as beside a retained text, for the refusal (`render_diff`): none is Unknown, a
// plain string an older rollout's mode, an object other instructions.
function snapshotReading(section: unknown): string {
  if (section === undefined) return "is none, so the retained text alone stands for it";
  if (typeof section === "string") return `is the plain mode ${section}, an older rollout's`;

  const hash =
    isJsonObject(section) && typeof section.instructions === "string"
      ? section.instructions
      : "none";

  return `hashes instructions other than the empty mode's (${hash})`;
}

/**
 * Refuses by name the readings under which Codex renders the section's text (the table above); nothing otherwise.
 *
 * @throws {Error} an active or selected mode, saved developer instructions, or a retained text beside a snapshot
 *   that is not the empty mode's, each by its reading
 */
export function refuseCollaborationSection(sources: CollaborationSources): void {
  if (!sources.enabled) return;

  const named = namedMode(sources.lines);
  if (named !== undefined) {
    // The mode's name alone: the configuration beside it may carry developer instructions.
    const mode = isJsonObject(named) && typeof named.mode === "string" ? named.mode : "(unnamed)";
    throw new Error(
      `the thread's turn contexts name the collaboration mode ${mode}, which a resume may activate; Codex then renders the mode's instructions from the asked model's catalog, which no profile carries, so use --live`,
    );
  }
  const { selection } = sources;
  if (selection?.mode === "plan") {
    throw new Error(
      "the thread's own settings record (thread_settings_applied) selects the collaboration mode plan, which is active on its own; Codex renders the mode's instructions from the asked model's catalog, which no profile carries, so use --live",
    );
  }
  if (selection?.instructions !== undefined) {
    throw new Error(
      "the thread's own settings record (thread_settings_applied) saves collaboration mode developer instructions, which Codex sends in a <collaboration_mode> fragment where the asked model's catalog overrides none, unmeasured, so use --live",
    );
  }
  if (!sources.reference) return;

  const section = sources.stored?.collaboration_mode;
  if (
    isJsonObject(section) &&
    section.instructions === fragmentHash(COLLABORATION_MARKERS.join(""))
  ) {
    return;
  }
  const retained = retainsFragment(sources.history, "developer", (text) =>
    matchesMarked(text, COLLABORATION_MARKERS),
  );
  if (!retained) return;

  throw new Error(
    `the stored world's collaboration mode snapshot ${snapshotReading(section)}, beside a retained <collaboration_mode> text; Codex re-emits the mode's instructions there, which the derive renders no copy of, so use --live`,
  );
}
