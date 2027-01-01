// Reading a session file: its version stamp, then, by the shape that version wrote, the home note, the ATIF text,
// and the blobs beside it, the text parsed through the ATIF reader so a document that would not validate is refused
// here, by rule and line, not downstream, and given back in the file's shape (a compaction without its count), the
// one the serializer writes. The text is kept as the ATIF writer emitted it, never reparsed and reprinted, so its
// number spelling survives.

import { readFile } from "node:fs/promises";
import { base64 } from "rfc4648";
import { type Blobs, sha256Urn } from "../../../atif/document/blobs.ts";
import type { Sha256Urn } from "../../../atif/document/records.ts";
import { parseAtifV2 } from "../../../atif/v2/read.ts";
import { messageOf } from "../../../shared/error.ts";
import { isPresent } from "../../../shared/fs.ts";
import { isJsonObject } from "../../../shared/json.ts";
import type { SessionDocument } from "../../contract/records/records.ts";
import { type SessionFile, storedTrajectory } from "../harness/records.ts";
import { type FileParts, type FileShape, fileShape } from "./file-shape.ts";
import { locate } from "./locate.ts";

/** A session file as it sits on disk: the version of the example that wrote it, and the parts that version's shape holds. */
export interface SessionText extends FileParts {
  readonly version: string;
}

/**
 * Split the text of a session file into its parts.
 *
 * @throws {Error} the text is not a session file: not JSON, no version stamp, or not the shape its version wrote;
 *   or its version is below the floor, named with the line
 */
export function splitSessionFile(text: string, path: string): SessionText {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    const detail = messageOf(error);
    throw new Error(`${path} is not an example session file: ${detail}`);
  }

  if (!isJsonObject(value) || typeof value.version !== "string") {
    throw new Error(`${path} is not an example session file: no version stamp`);
  }

  let shape: FileShape;
  try {
    shape = fileShape.for(value.version);
  } catch (error) {
    throw new Error(`${path}: ${messageOf(error)}`);
  }

  return { version: value.version, ...shape(value, path) };
}

// Each stored blob must hash to the digest it sits under, as the ATIF module's own layouts require; the decode is
// rfc4648's strict one, the writer's spelling.
function blobsOf(table: Readonly<Record<string, string>>, path: string): Blobs {
  return new Map(
    Object.entries(table).map(([digest, text]) => {
      const bytes = base64.parse(text);
      if (sha256Urn(bytes) !== digest) {
        throw new Error(`${path}: blob ${digest} does not hash to its digest`);
      }

      return [digest as Sha256Urn, bytes];
    }),
  );
}

/**
 * Parse the text of a session file.
 *
 * @throws {Error} the text is not a session file, its version is below the floor, or a blob does not hash to its
 *   digest
 * @throws {AtifError} the ATIF text is not a valid document
 */
export function parseSessionFile(text: string, path: string): SessionFile {
  const { version, home, atif, blobs } = splitSessionFile(text, path);
  const trajectory = storedTrajectory(parseAtifV2(atif).document);
  const document: SessionDocument = {
    trajectory,
    blobs: blobsOf(blobs, path),
    writtenBy: [version],
  };

  return { home, document };
}

/**
 * The document a session file holds, with its blobs.
 *
 * @throws {Error} the file is unreadable or not a session file, its version is below the floor, or a blob does not
 *   hash to its digest
 * @throws {AtifError} the ATIF text is not a valid document
 */
export async function read(path: string): Promise<SessionDocument> {
  return parseSessionFile(await readFile(path, "utf8"), path).document;
}

/**
 * The session under `home` with `id`, or nothing when the harness has not written its file yet.
 *
 * @throws {Error} the id is not one path segment, the file is not a session file, its version is below the floor,
 *   or a blob does not hash to its digest
 * @throws {AtifError} the ATIF text is not a valid document
 */
export async function readSession(home: string, id: string): Promise<SessionDocument | undefined> {
  const path = locate(home, id);

  return isPresent(path) ? read(path) : undefined;
}
