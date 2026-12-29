// Writing a session file: the document as the ATIF writer serializes it, kept as that text, its blobs beside it as
// base64 by digest, and the home it was written under, named by the session id the document carries. The writer
// validates on the way out, so a session the reader would refuse is never written.

import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import writeFileAtomic from "write-file-atomic";
import { sha256Urn } from "../../../atif/document/blobs.ts";
import { rootTrajectory } from "../../../atif/document/model.ts";
import type { AtifTrajectory } from "../../../atif/document/records.ts";
import { writeAtifV2 } from "../../../atif/v2/write.ts";
import type { Profile } from "../../../profile/store/records.ts";
import type { SessionDocument, SessionFiles, SessionTarget } from "../../contract/records.ts";
import type { SessionFile } from "../harness/records.ts";
import { locate } from "./locate.ts";

/**
 * The id a document's session goes by: its first session record's id, else its root trajectory's id; the root is
 * asked for first, since a document with no trajectory has nothing to write whatever its session records say.
 *
 * @throws {UnwritableDocumentError} the document holds no trajectory
 */
export function sessionIdOf(trajectory: AtifTrajectory): string {
  const root = rootTrajectory(trajectory);

  return trajectory.sessions[0]?.session_id ?? root.trajectory_id;
}

/**
 * Serialize a session file.
 *
 * @throws {Error} a blob does not hash to the digest it sits under
 * @throws {AtifError} the document would not read back as valid ATIF
 */
export function renderSessionFile(file: SessionFile): string {
  const blobs = Object.fromEntries(
    [...file.document.blobs].map(([digest, bytes]) => {
      if (sha256Urn(bytes) !== digest)
        throw new Error(`blob ${digest} does not hash to its digest`);

      return [digest, Buffer.from(bytes).toString("base64")];
    }),
  );
  const atif = writeAtifV2(file.document.trajectory);

  return `${JSON.stringify({ home: file.home, atif, blobs }, null, 2)}\n`;
}

/**
 * Write the document as a session under the target home.
 *
 * @throws {UnwritableDocumentError} the document holds no trajectory
 * @throws {Error} the session id is not one path segment, a blob does not hash to its digest, or the file could
 *   not be written
 * @throws {AtifError} the document would not read back as valid ATIF
 */
export async function write(
  document: SessionDocument,
  _profile: Profile,
  target: SessionTarget,
): Promise<SessionFiles> {
  const sessionId = sessionIdOf(document.trajectory);
  const path = locate(target.home, sessionId);
  await mkdir(dirname(path), { recursive: true });
  await writeFileAtomic(path, renderSessionFile({ home: target.home, document }));

  return { sessionId, paths: [path] };
}
