// The archive rules the spec's Security Considerations set for every reader of a .atif.tar.zst: the entries that
// are refused, the layout that is accepted, and the same bytes out of the same input every time.
import { expect, setDefaultTimeout, test } from "bun:test";
import { buffer } from "node:stream/consumers";
import { createSync, entriesSync, WriteEntry } from "tar";
import {
  blobPath,
  readArchive,
  sha256Urn,
  writeArchive,
} from "../../../src/atif/document/blobs.ts";
import type { AtifText } from "../../../src/atif/document/records.ts";
import { refusal } from "../../helpers/atif/refusal.ts";
import { STORE_CAP } from "../../helpers/host/constants.ts";

setDefaultTimeout(STORE_CAP);

const TEXT =
  '{"type":"meta","meta":{"schema_version":"ATIF-v2.0","document_type":"trajectories"}}\n';
const BLOB = new TextEncoder().encode("blob bytes");
const OTHER = new TextEncoder().encode("other blob bytes");
const BLOB_PATH = blobPath(sha256Urn(BLOB));
const OTHER_PATH = blobPath(sha256Urn(OTHER));
const DOCUMENT = new WriteEntry({ path: "atif.jsonl" }, TEXT);
const UNSAFE: readonly [name: string, entries: WriteEntry[], rule: string, reason: RegExp][] = [
  [
    "a parent segment",
    [DOCUMENT, new WriteEntry({ path: "blobs/../escape" }, "x")],
    "unsafe-archive-entry",
    /parent/,
  ],
  [
    "an absolute path",
    [DOCUMENT, new WriteEntry({ path: "/etc/atif" }, "x")],
    "unsafe-archive-entry",
    /absolute path/,
  ],
  [
    "a symbolic link",
    [
      DOCUMENT,
      new WriteEntry({ path: "blobs/link", type: "SymbolicLink", linkpath: "/etc/passwd" }),
    ],
    "unsafe-archive-entry",
    /SymbolicLink/,
  ],
  [
    "a hard link",
    [DOCUMENT, new WriteEntry({ path: "blobs/hard", type: "Link", linkpath: "atif.jsonl" })],
    "unsafe-archive-entry",
    /Link/,
  ],
  [
    "a device node",
    [DOCUMENT, new WriteEntry({ path: "blobs/dev", type: "CharacterDevice" })],
    "unsafe-archive-entry",
    /CharacterDevice/,
  ],
  [
    "a document that is not the first entry",
    [new WriteEntry({ path: BLOB_PATH }, BLOB), DOCUMENT],
    "unsafe-archive-entry",
    /first/,
  ],
  [
    "a file outside the layout",
    [DOCUMENT, new WriteEntry({ path: "notes.txt" }, "x")],
    "unsafe-archive-entry",
    /outside/,
  ],
  [
    "a blob entry that repeats",
    [
      DOCUMENT,
      new WriteEntry({ path: BLOB_PATH }, BLOB),
      new WriteEntry({ path: BLOB_PATH }, BLOB),
    ],
    "unsafe-archive-entry",
    /repeats/,
  ],
  [
    "a layout directory that repeats",
    [
      DOCUMENT,
      new WriteEntry({ path: "blobs/", type: "Directory" }),
      new WriteEntry({ path: "blobs/", type: "Directory" }),
    ],
    "unsafe-archive-entry",
    /repeats/,
  ],
  [
    "a document entry that is a directory",
    [new WriteEntry({ path: "atif.jsonl", type: "Directory" }), DOCUMENT],
    "unsafe-archive-entry",
    /Directory/,
  ],
  [
    "a blob whose bytes do not hash to its name",
    [DOCUMENT, new WriteEntry({ path: BLOB_PATH }, "other bytes")],
    "blob-digest-mismatch",
    /hashes to/,
  ],
];

/** A one-line document as the writer would give it. */
function textOf(line: string): AtifText {
  return {
    byteLength: Buffer.byteLength(line),
    *[Symbol.iterator]() {
      yield line;
    },
  };
}

function tar(entries: WriteEntry[]): Uint8Array {
  const chunks = createSync({ preservePaths: true }, entries);
  if (chunks === undefined) throw new Error("no archive");

  return Buffer.concat([...chunks]);
}

// The two blobs go in with the later path first, so an archive that kept insertion order would fail here.
test("an archive carries atif.jsonl first, then the blobs by path, and the same input gives the same bytes", async () => {
  const [first, second] = [BLOB_PATH, OTHER_PATH].sort() as [string, string];
  const later = first === BLOB_PATH ? OTHER : BLOB;
  const earlier = first === BLOB_PATH ? BLOB : OTHER;
  const blobs = new Map([
    [sha256Urn(later), later],
    [sha256Urn(earlier), earlier],
  ]);
  const bytes = await buffer(writeArchive(textOf(TEXT), blobs));
  const archive = readArchive(bytes);

  expect(await buffer(writeArchive(textOf(TEXT), blobs))).toEqual(bytes);
  expect([...entriesSync(bytes)].map((entry) => entry.path)).toEqual(["atif.jsonl", first, second]);
  expect(archive.text).toBe(TEXT);
  expect([archive.blobs.get(sha256Urn(BLOB)), archive.blobs.get(sha256Urn(OTHER))]).toEqual([
    BLOB,
    OTHER,
  ]);
});

test.each(UNSAFE)("an archive with %s is refused", (_name, entries, rule, reason) => {
  const error = refusal(() => readArchive(tar(entries)));

  expect([error.rule, error.message]).toEqual([rule, expect.stringMatching(reason)]);
});

// The spec's archive layout allows the event stream beside the document; it is kept for a reader of events.
test("an archive may carry one atif-e.jsonl beside atif.jsonl, kept as text; a second one repeats", () => {
  const events = '{"type":"meta","meta":{"schema_version":"ATIF-v2.0","document_type":"events"}}\n';
  const stream = (): WriteEntry => new WriteEntry({ path: "atif-e.jsonl" }, events);

  const withEvents = readArchive(tar([DOCUMENT, stream()]));

  expect([withEvents.text, withEvents.events]).toEqual([TEXT, events]);
  expect(readArchive(tar([DOCUMENT])).events).toBeUndefined();
  expect(refusal(() => readArchive(tar([DOCUMENT, stream(), stream()]))).message).toMatch(
    /repeats/,
  );
});
