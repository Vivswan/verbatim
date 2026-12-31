// ATIF as the operations take and give it: a file, or a document a caller holds in memory, read into one document
// with the blobs it names, and a document written as a file or serialized as one. The blob walk is here because the
// reader's store holds every blob beside the file, and only the ones the document names by digest travel with it.
import { Readable } from "node:stream";
import {
  type BlobStore,
  type Blobs,
  blobStoreOf,
  writeArchive,
} from "../../atif/document/blobs.ts";
import type {
  AtifTrajectory,
  BlobReference,
  ContentPart,
  MediaPart,
  Modifiable,
  Sha256Urn,
} from "../../atif/document/records.ts";
import { utf8Lines } from "../../atif/document/util.ts";
import { readAtifFile } from "../../atif/v2/read.ts";
import { serializeAtifStream, writeAtifStream } from "../../atif/v2/stage.ts";
import { readBack, writeAtifFile, writeAtifV2 } from "../../atif/v2/write.ts";
import type { SessionDocument, SessionStream } from "../../harnesses/contract/records/records.ts";
import { isSessionStream } from "../../harnesses/contract/records/stream.ts";

/** A session to write at a path, in memory or streamed: `.atif.tar.zst` holds the blobs inside; any other name gets a `blobs/` tree beside it. */
export interface WriteAtifOptions {
  readonly session: SessionDocument | SessionStream;
  readonly path: string;
}

/** A session to serialize, in memory or streamed: the ATIF v2 NDJSON, or with `archive` the `.atif.tar.zst` bytes holding the blobs too. */
export interface SerializeAtifOptions {
  readonly session: SessionDocument | SessionStream;
  readonly archive: boolean;
}

// Every record of a document that extends Modifiable, in one list: a truncation under any of their modified fields
// may name a blob. The list is the schema's: trajectory, agent, subagents, steps, their parts, actions, and the
// actions' output parts.
function modifiables(document: AtifTrajectory): Modifiable[] {
  const owners: Modifiable[] = [];
  for (const { trajectory, steps } of document.trajectories) {
    owners.push(trajectory, trajectory.agent, ...(trajectory.agent.subagents ?? []));
    for (const step of steps) {
      owners.push(step, ...(step.content ?? []));
      for (const action of step.actions ?? []) owners.push(action, ...(action.output ?? []));
    }
  }

  return owners;
}

function referenced(reference: BlobReference | undefined, out: Set<Sha256Urn>): void {
  if (reference?.digest !== undefined) out.add(reference.digest);
}

function isMedia(part: ContentPart): part is MediaPart {
  return (
    part.type === "image" ||
    part.type === "audio" ||
    part.type === "video" ||
    part.type === "document"
  );
}

// Every content part of a document: the steps' own and the actions' outputs.
function parts(document: AtifTrajectory): ContentPart[] {
  return document.trajectories.flatMap(({ steps }) =>
    steps.flatMap((step) => [
      ...(step.content ?? []),
      ...(step.actions ?? []).flatMap((action) => action.output ?? []),
    ]),
  );
}

/**
 * The digests the document names: a truncation's blob under any modified field of any Modifiable, a media part's
 * source, a skill's source, and an environment's VCS diff. Tool arguments and extension payloads are opaque JSON and
 * never read.
 */
export function documentBlobs(document: AtifTrajectory): Set<Sha256Urn> {
  const out = new Set<Sha256Urn>();
  for (const owner of modifiables(document)) {
    for (const field of Object.values(owner.modified_fields ?? {}))
      referenced(field.truncation?.blob, out);
  }
  for (const part of parts(document)) if (isMedia(part)) referenced(part.source, out);
  for (const { trajectory } of document.trajectories) {
    for (const skill of trajectory.agent.skills ?? []) referenced(skill.source, out);
    for (const environment of trajectory.environments ?? []) referenced(environment.vcs?.diff, out);
  }

  return out;
}

// The document with every blob it names by digest that `store` holds.
function withNamedBlobs(document: AtifTrajectory, store: BlobStore): SessionDocument {
  const blobs = new Map<Sha256Urn, Uint8Array>();
  for (const digest of documentBlobs(document)) {
    const bytes = store.get(digest);
    if (bytes !== undefined) blobs.set(digest, bytes);
  }

  return { trajectory: document, blobs: blobs satisfies Blobs };
}

/**
 * The document an operation reads: the ATIF file at a path, or a document in memory read back as a file written
 * from it reads (hydrated, every record through the reader), each with the blobs it names by digest that its
 * store holds, a blob beside the file or one given with the document, verified against its digest alike.
 *
 * @throws {AtifError} the first rule the file or the document breaks, or a blob that does not hash to its digest
 */
export async function sessionOf(atif: string | SessionDocument): Promise<SessionDocument> {
  if (typeof atif === "string") {
    const file = await readAtifFile(atif);

    return withNamedBlobs(file.document, file.blobs);
  }

  return withNamedBlobs(readBack(atif.trajectory).document, blobStoreOf(atif.blobs));
}

/**
 * Write the session as an ATIF v2 file, line by line; nothing is written unless the document and every blob check
 * out. A streamed session passes through a temp root, so one larger than the heap writes.
 *
 * @throws {AtifError} the document would not read back as valid ATIF, or a blob does not hash to its digest
 */
export async function writeAtif({ session, path }: WriteAtifOptions): Promise<void> {
  if (isSessionStream(session)) {
    await writeAtifStream(path, session);
    return;
  }

  await writeAtifFile(path, session.trajectory, session.blobs);
}

/**
 * The session as the bytes of an ATIF v2 file, given as they are spelled, so a document's text is never one
 * string; a document in memory and its blobs are read as the bytes are consumed and stay as given until the last,
 * and a streamed session is staged and checked whole before the first byte.
 *
 * @returns the NDJSON text as UTF-8 in pieces cut where the writer's reads fall, a line spanning pieces or a piece holding several, or the archive's bytes
 * @throws {AtifError} the document would not read back as valid ATIF, or, for the archive, a blob does not hash to
 * its digest; thrown before anything is given back; the text carries no blob and reads none
 */
export function serializeAtif({
  session,
  archive,
}: SerializeAtifOptions): AsyncIterable<Uint8Array> {
  if (isSessionStream(session)) return serializeAtifStream(session, archive);

  const text = writeAtifV2(session.trajectory);

  return archive ? writeArchive(text, session.blobs) : Readable.from(utf8Lines(text));
}
