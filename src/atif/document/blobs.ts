// Media and offloaded text by SHA-256 digest: a blobs/ tree beside a .atif.jsonl, or the .atif.tar.zst archive
// with atif.jsonl as its first entry. An archive comes from anyone, so every entry is held to the spec's security
// rules before its bytes are used, and every blob's bytes are checked against the digest that names them.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { create, entriesSync, WriteEntry } from "tar";
import { messageOf } from "../../shared/error.ts";
import { beside } from "../../shared/fs.ts";
import { AtifError, type Sha256Urn, type SizedLines } from "./records.ts";
import { utf8Lines } from "./util.ts";

const DIGEST = /^urn:sha256:([0-9a-f]{64})$/;
const BLOB_ENTRY = /^blobs\/sha256\/([0-9a-f]{2})\/([0-9a-f]{64})$/;
const LAYOUT_DIRECTORY = /^blobs\/(?:sha256\/(?:[0-9a-f]{2}\/)?)?$/;
const DOCUMENT_ENTRY = "atif.jsonl";
const EVENTS_ENTRY = "atif-e.jsonl";
// The document is decoded with its byte order mark kept, so the reader warns about it as it does for a file.
const UTF8 = new TextDecoder("utf-8", { ignoreBOM: true });
const ZSTD_MAGIC = [0x28, 0xb5, 0x2f, 0xfd];
// One fixed mtime and mode: the same document and blobs give the same archive bytes on every run.
const ARCHIVE_MTIME = new Date("1980-01-01T00:00:00Z");
const ENTRY_MODE = 0o644;

/** How many leading bytes isArchive reads: the Zstandard frame magic. */
export const ARCHIVE_MAGIC_BYTES = ZSTD_MAGIC.length;

/** Blobs in memory, keyed by the digest of their bytes. */
export type Blobs = ReadonlyMap<Sha256Urn, Uint8Array>;

/** Where a reader gets the bytes a digest names. */
export interface BlobStore {
  /**
   * The bytes a digest names.
   *
   * @returns the bytes, or undefined when the store has no such blob
   * @throws {AtifError} the stored bytes do not hash to the digest
   */
  get(digest: Sha256Urn): Uint8Array | undefined;
}

/** What a .atif.tar.zst archive holds. */
export interface AtifArchive {
  /** The atif.jsonl entry, decoded as UTF-8. */
  readonly text: string;

  /** The atif-e.jsonl entry, decoded as UTF-8, when the archive carries the event stream beside the document. */
  readonly events?: string;

  /** The blob entries, by digest. */
  readonly blobs: BlobStore;
}

/** What readArchive reads off a tar entry. */
interface ArchiveEntry {
  readonly path: string;
  readonly type: string;
  bytes(): Uint8Array;
}

/** The content digest of `bytes` as the spec writes it. */
export function sha256Urn(bytes: Uint8Array): Sha256Urn {
  return `urn:sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

function hexOf(digest: string): string {
  const match = DIGEST.exec(digest);
  if (match === null) {
    throw new AtifError("invalid-sha256-urn", `"${digest}" is not a urn:sha256 digest`);
  }

  return match[1] as string;
}

/** The path of a blob under its root: blobs/sha256/<first two hex>/<64 hex>. */
export function blobPath(digest: Sha256Urn): string {
  const hex = hexOf(digest);

  return `blobs/sha256/${hex.slice(0, 2)}/${hex}`;
}

function verified(bytes: Uint8Array, digest: Sha256Urn, where: string): Uint8Array {
  const actual = sha256Urn(bytes);
  if (actual !== digest) {
    throw new AtifError(
      "blob-digest-mismatch",
      `${where} hashes to ${actual}, not the ${digest} that names it`,
    );
  }

  return bytes;
}

/** The store over the blobs/ tree beside the .atif.jsonl at `path`, placed as the document is spelled. */
export function openBlobDirectory(path: string): BlobStore {
  return {
    get(digest) {
      const file = beside(path, blobPath(digest));
      if (!existsSync(file)) return undefined;

      return verified(readFileSync(file), digest, file);
    },
  };
}

/** The store over blobs held in memory, each verified against the digest that names it as a stored one is. */
export function blobStoreOf(blobs: Blobs): BlobStore {
  return {
    get(digest) {
      const bytes = blobs.get(digest);
      if (bytes === undefined) return undefined;

      return verified(bytes, digest, "the blob given");
    },
  };
}

/**
 * Stores `blobs` in the blobs/ tree beside the .atif.jsonl at `path`, each at its content-addressed path; nothing is
 * written until every digest holds.
 */
export function writeBlobDirectory(path: string, blobs: Blobs): void {
  for (const [digest, bytes] of blobs) verified(bytes, digest, "the blob to store");

  for (const [digest, bytes] of blobs) {
    const file = beside(path, blobPath(digest));
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, bytes);
  }
}

/** True when `bytes` start with the Zstandard frame magic, so the file is an archive whatever its name. */
export function isArchive(bytes: Uint8Array): boolean {
  return ZSTD_MAGIC.every((byte, index) => bytes[index] === byte);
}

function refuseEntry(path: string, reason: string): never {
  throw new AtifError("unsafe-archive-entry", `archive entry "${path}" ${reason}`);
}

// The spec's reader rules: no leading /, no .. segment, no link, no device. Beyond them, a trajectories archive
// holds the document, at most one events stream, blob files, and the directories that lead to them; anything
// else is refused, not skipped.
function checkEntry(path: string, type: string, index: number): void {
  if (path.startsWith("/")) refuseEntry(path, "is an absolute path");
  if (path.split("/").includes("..")) refuseEntry(path, "has a parent-directory segment");
  if (type !== "File" && type !== "Directory") refuseEntry(path, `is a ${type}, not a file`);
  if (index === 0 && path !== DOCUMENT_ENTRY)
    refuseEntry(path, `is first; ${DOCUMENT_ENTRY} must be`);

  const known =
    (type === "File" &&
      (path === DOCUMENT_ENTRY || path === EVENTS_ENTRY || BLOB_ENTRY.test(path))) ||
    (type === "Directory" && LAYOUT_DIRECTORY.test(path));
  if (!known) {
    refuseEntry(
      path,
      `is a ${type} outside the atif.jsonl, atif-e.jsonl, plus blobs/sha256 layout`,
    );
  }
}

/** Stores a blob entry's bytes under the digest its path names, once they are shown to hash to it. */
function takeBlob(entry: ArchiveEntry, blobs: Map<Sha256Urn, Uint8Array>): void {
  const match = BLOB_ENTRY.exec(entry.path);
  if (match === null) return;

  const [, prefix, hex] = match as unknown as [string, string, string];
  if (!hex.startsWith(prefix)) refuseEntry(entry.path, "sits under the wrong two-hex directory");
  const digest: Sha256Urn = `urn:sha256:${hex}`;
  blobs.set(digest, verified(entry.bytes(), digest, `archive entry "${entry.path}"`));
}

/**
 * Opens a .atif.tar.zst archive held in memory.
 *
 * @throws {AtifError} an entry breaks the spec's archive rules, a blob does not match its path, or the archive
 *   is not readable
 */
export function readArchive(bytes: Uint8Array): AtifArchive {
  const blobs = new Map<Sha256Urn, Uint8Array>();
  const seen = new Set<string>();
  let text: string | undefined;
  let events: string | undefined;

  try {
    for (const entry of entriesSync(bytes, { strict: true })) {
      checkEntry(entry.path, entry.type, seen.size);
      if (seen.has(entry.path)) refuseEntry(entry.path, "repeats");
      seen.add(entry.path);

      if (entry.path === DOCUMENT_ENTRY) text = UTF8.decode(entry.bytes());
      else if (entry.path === EVENTS_ENTRY) events = UTF8.decode(entry.bytes());
      else takeBlob(entry, blobs);
    }
  } catch (error) {
    if (error instanceof AtifError) throw error;
    const reason = messageOf(error);
    throw new AtifError("invalid-document-framing", `the archive could not be read: ${reason}`);
  }

  if (text === undefined) {
    throw new AtifError("invalid-document-framing", `the archive has no ${DOCUMENT_ENTRY} entry`);
  }

  const store: BlobStore = { get: (digest) => blobs.get(digest) };

  return events === undefined ? { text, blobs: store } : { text, events, blobs: store };
}

function byPath(a: { readonly path: string }, b: { readonly path: string }): number {
  if (a.path < b.path) return -1;
  if (a.path > b.path) return 1;

  return 0;
}

/**
 * A .atif.tar.zst archive holding `text` as atif.jsonl first, then `blobs` in path order, as a stream of its bytes;
 * the document entry is sized by the text's byte count and its lines are spelled again as tar reads them.
 *
 * @throws {AtifError} a blob does not hash to its digest; thrown before the stream exists
 */
export function writeArchive(text: SizedLines, blobs: Blobs): ReadableStream<Uint8Array> {
  const document = new WriteEntry(
    { path: DOCUMENT_ENTRY, mode: ENTRY_MODE, size: text.byteLength },
    utf8Lines(text),
  );
  const paths = [...blobs.keys()].map((digest) => ({ digest, path: blobPath(digest) }));
  paths.sort(byPath);
  const entries = paths.map(({ digest, path }) => {
    const bytes = verified(blobs.get(digest) as Uint8Array, digest, "the blob to archive");

    return new WriteEntry({ path, mode: ENTRY_MODE }, bytes);
  });

  return create({ zstd: true, portable: true, mtime: ARCHIVE_MTIME }, [document, ...entries]);
}
