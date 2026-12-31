// Writing a session file: the document as the ATIF writer serializes it, kept as that text, its blobs beside it as
// base64 by digest, and the home it was written under, named by the session id the document carries. The writer
// validates on the way out, so a session the reader would refuse is never written. The file's compaction record
// has no count: the script never measures one, so the serializer leaves `tokens_before` out, and the writer refuses
// it rather than lose it, the template's specimen of the contract every store fills.

import { constants } from "node:buffer";
import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import writeFileAtomic from "write-file-atomic";
import { sha256Urn } from "../../../atif/document/blobs.ts";
import { rootTrajectory, UnwritableDocumentError } from "../../../atif/document/model.ts";
import type { AtifTrajectory } from "../../../atif/document/records.ts";
import { writeAtifV2 } from "../../../atif/v2/write.ts";
import type { Profile } from "../../../profile/store/records.ts";
import { fieldPath, trajectoryKeys } from "../../contract/paths.ts";
import {
  admitByWalk,
  type Placement,
  type SessionDocument,
  type SessionFiles,
  type SessionTarget,
  type SessionWalk,
} from "../../contract/records.ts";
import { refuseField, type UnsupportedField } from "../../contract/walk.ts";

import {
  EXAMPLE_NAME,
  SESSION_ID_GRAMMAR,
  type SessionFile,
  storedTrajectory,
} from "../harness/records.ts";
import { locate } from "./locate.ts";

const NO_COUNT = "the example's compaction holds what replaced the history, never a count";

/** Every field of the document the example's file has no place for: a compaction's `tokens_before`, by its path. */
export function unsupportedFields(document: AtifTrajectory): UnsupportedField[] {
  const out: UnsupportedField[] = [];
  for (const [index, record] of document.trajectories.entries()) {
    const at = trajectoryKeys(document, index);
    for (const [position, step] of record.steps.entries()) {
      if (step.compaction?.tokens_before === undefined) continue;

      refuseField(out, [...at, "steps", position, "compaction", "tokens_before"], NO_COUNT);
    }
  }

  return out;
}

/** The store's walk: this plug-in's rules over the document alone. */
export const walk: SessionWalk = (document) => unsupportedFields(document.trajectory);

/** An id a document spells for its session, and the path of the field that spelled it. */
interface SpelledId {
  readonly path: string;
  readonly id: string;
}

// The field a document's session goes by: its first session record's id, else its root trajectory's id; the root
// is asked for first, since a document with no trajectory has nothing to write whatever its session records say.
function spelledId(trajectory: AtifTrajectory): SpelledId {
  const root = rootTrajectory(trajectory);
  const session = trajectory.sessions[0];
  if (session !== undefined) {
    return { path: fieldPath("sessions", 0, "session_id"), id: session.session_id };
  }

  return { path: "trajectory_id", id: root.trajectory_id };
}

/**
 * The id a document's session goes by, which the store names the session's file by. The ATIF schema lets an id be
 * any string; one that is not one path segment of plain characters is refused by the field that spelled it, as a
 * document no drop makes writable.
 *
 * @throws {UnwritableDocumentError} the document holds no trajectory, or its session id is not one path segment
 */
export function sessionIdOf(trajectory: AtifTrajectory): string {
  const { path, id } = spelledId(trajectory);
  if (!SESSION_ID_GRAMMAR.test(id)) {
    throw new UnwritableDocumentError(
      `the session id ${JSON.stringify(id)} is not one path segment of plain characters; the store names the session's file by it`,
      { harness: EXAMPLE_NAME, path },
    );
  }

  return id;
}

/**
 * Serialize a session file: the document as the file spells it, a compaction's count left out.
 *
 * @throws {Error} a blob does not hash to the digest it sits under, or a blob's base64 or the file's one string
 *   would pass the runtime's string limit, named with the limit
 * @throws {AtifError} the document would not read back as valid ATIF
 */
export function renderSessionFile(file: SessionFile): string {
  const blobs = Object.fromEntries(
    [...file.document.blobs].map(([digest, bytes]) => {
      if (sha256Urn(bytes) !== digest)
        throw new Error(`blob ${digest} does not hash to its digest`);

      // base64 spells four characters per three bytes; past the runtime's string limit the conversion fails on
      // its own error, which is no RangeError, so the size refuses first.
      const spelled = Math.ceil(bytes.byteLength / 3) * 4;
      if (spelled > constants.MAX_STRING_LENGTH) {
        throw new Error(
          `${EXAMPLE_NAME} refuses blob ${digest}: its base64 is ${spelled} characters, and the runtime builds no string past 0x${constants.MAX_STRING_LENGTH.toString(16)}`,
        );
      }

      return [digest, Buffer.from(bytes).toString("base64")];
    }),
  );
  // The file holds the text as one JSON string, so the writer's lines are joined and the file is spelled whole: a
  // session past the runtime's string limit is the format's own refusal, named here, where the engine raises it.
  try {
    const atif = [...writeAtifV2(storedTrajectory(file.document.trajectory))].join("");

    return `${JSON.stringify({ home: file.home, atif, blobs }, null, 2)}\n`;
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;

    throw new Error(
      `${EXAMPLE_NAME} refuses the document: its file holds the session as one JSON string, and the runtime builds none past 0x${constants.MAX_STRING_LENGTH.toString(16)} characters (${error.message})`,
    );
  }
}

// The admission `write` opens with: the store's refusal, then the id the file is named by, which the write uses.
function admitted(document: SessionDocument, target: SessionTarget): string {
  admitByWalk(EXAMPLE_NAME, walk, document, target);

  return sessionIdOf(document.trajectory);
}

/**
 * Admit the document for `write`, nothing created: the admission `write` opens with, its id left to the writer.
 *
 * @throws {UnsupportedFieldsError} a compaction step carries `tokens_before`, every such step at once by its path
 * @throws {UnwritableDocumentError} the document holds no trajectory, or its session id is not one path segment
 */
export function admit(document: SessionDocument, _profile: Profile, target: SessionTarget): void {
  admitted(document, target);
}

/**
 * Write the document as a session under the target home.
 *
 * @throws as `admit`, before anything is written
 * @throws {Error} a wrong blob digest, a one-string file past the runtime's string limit, or a failed write
 * @throws {AtifError} the document would not read back as valid ATIF
 */
export async function write(
  document: SessionDocument,
  _profile: Profile,
  target: Placement,
): Promise<SessionFiles> {
  const sessionId = admitted(document, target);
  const path = locate(target.home, sessionId);
  const text = renderSessionFile({ home: target.home, document });
  await mkdir(dirname(path), { recursive: true });
  await writeFileAtomic(path, text);

  return { sessionId, paths: [path] };
}
