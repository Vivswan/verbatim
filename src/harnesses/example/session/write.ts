// Writing a session file: the document as the ATIF writer serializes it, kept as that text, its blobs beside it as
// base64 by digest, and the home it was written under, named by the session id the document carries. The writer
// validates on the way out, so a session the reader would refuse is never written.

import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import writeFileAtomic from "write-file-atomic";
import { sha256Urn } from "../../../atif/blobs.ts";
import type { AtifTrajectory } from "../../../atif/records.ts";
import { writeAtifV2 } from "../../../atif/write.ts";
import type { Profile } from "../../../profile/records.ts";
import type { SessionDocument, SessionFiles, SessionTarget } from "../../records.ts";
import type { SessionFile } from "../records.ts";
import { locate } from "./locate.ts";

/**
 * The id a document's session goes by: its first session record's id, else its first trajectory's id.
 *
 * @throws {Error} the document has neither
 */
export function sessionIdOf(trajectory: AtifTrajectory): string {
  const id = trajectory.sessions[0]?.session_id ?? trajectory.trajectories[0]?.trajectory_id;
  if (id === undefined) throw new Error("the document names no session and no trajectory");

  return id;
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
 * @throws {Error} the document names no session, its id is not one path segment, a blob does not hash to its
 *   digest, or the file could not be written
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
