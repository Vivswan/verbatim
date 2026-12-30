// Reading a session file: the home note, the ATIF text, and the blobs beside it, the text parsed through the ATIF
// reader so a document that would not validate is refused here, by rule and line, not downstream, and given back in
// the file's shape (a compaction without its count), the one the serializer writes. The text is kept as the ATIF
// writer emitted it, never reparsed and reprinted, so its number spelling survives.

import { readFile } from "node:fs/promises";
import { type Blobs, sha256Urn } from "../../../atif/document/blobs.ts";
import type { Sha256Urn } from "../../../atif/document/records.ts";
import { parseAtifV2 } from "../../../atif/v2/read.ts";
import { messageOf } from "../../../shared/error.ts";
import { isPresent } from "../../../shared/fs.ts";
import { isJsonObject } from "../../../shared/json.ts";
import type { SessionDocument } from "../../contract/records.ts";
import { type SessionFile, storedTrajectory } from "../harness/records.ts";
import { locate } from "./locate.ts";

const DIGEST_PREFIX = "urn:sha256:";

/** A session file as it sits on disk: the home note, the ATIF document's NDJSON text, and its blobs as base64. */
export interface SessionText {
  readonly home: string;
  readonly atif: string;
  readonly blobs: Readonly<Record<string, string>>;
}

function isBlobTable(value: unknown): value is Readonly<Record<string, string>> {
  return (
    isJsonObject(value) &&
    Object.entries(value).every(
      ([digest, text]) => digest.startsWith(DIGEST_PREFIX) && typeof text === "string",
    )
  );
}

/**
 * Split the text of a session file into its parts.
 *
 * @throws {Error} the text is not a session file: not JSON, no home note, no ATIF text, or blobs not keyed by digest
 */
export function splitSessionFile(text: string, path: string): SessionText {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    const detail = messageOf(error);
    throw new Error(`${path} is not an example session file: ${detail}`);
  }

  if (!isJsonObject(value) || typeof value.home !== "string" || typeof value.atif !== "string") {
    throw new Error(`${path} is not an example session file`);
  }

  if (!isBlobTable(value.blobs)) throw new Error(`${path} is not an example session file`);

  return { home: value.home, atif: value.atif, blobs: value.blobs };
}

// Each stored blob must hash to the digest it sits under, as the ATIF module's own layouts require.
function blobsOf(table: Readonly<Record<string, string>>, path: string): Blobs {
  return new Map(
    Object.entries(table).map(([digest, text]) => {
      const bytes = new Uint8Array(Buffer.from(text, "base64"));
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
 * @throws {Error} the text is not a session file, or a blob does not hash to its digest
 * @throws {AtifError} the ATIF text is not a valid document
 */
export function parseSessionFile(text: string, path: string): SessionFile {
  const { home, atif, blobs } = splitSessionFile(text, path);
  const trajectory = storedTrajectory(parseAtifV2(atif).document);
  // The store is the document itself, so the versions it was written by are its trajectories' agent versions.
  const versions = trajectory.trajectories.flatMap(({ trajectory: header }) =>
    header.agent.version === undefined ? [] : [header.agent.version],
  );
  const document: SessionDocument = {
    trajectory,
    blobs: blobsOf(blobs, path),
    writtenBy: [...new Set(versions)],
  };

  return { home, document };
}

/**
 * The document a session file holds, with its blobs.
 *
 * @throws {Error} the file is unreadable or not a session file, or a blob does not hash to its digest
 * @throws {AtifError} the ATIF text is not a valid document
 */
export async function read(path: string): Promise<SessionDocument> {
  return parseSessionFile(await readFile(path, "utf8"), path).document;
}

/**
 * The session under `home` with `id`, or nothing when the harness has not written its file yet.
 *
 * @throws {Error} the id is not one path segment, the file is not a session file, or a blob does not hash to
 *   its digest
 * @throws {AtifError} the ATIF text is not a valid document
 */
export async function readSession(home: string, id: string): Promise<SessionDocument | undefined> {
  const path = locate(home, id);

  return isPresent(path) ? read(path) : undefined;
}
