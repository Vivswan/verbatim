// The last commits as `git log --no-show-signature --no-color --oneline --encoding=none -n 5` prints them (pretty.c,
// object-name.c): each id abbreviated as git's default abbreviation would, the subject the first paragraph of the
// stored message bytes joined by spaces, each line's end trimmed of git's own whitespace. A repository whose object
// store git would count otherwise (an alternate, a multi-pack index) or keeps under another format than sha1, whose
// history git would rewrite (a replacement ref, a grafts file), a message git would print in other bytes, or a
// decoration setting is named and left to a refusal.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import git, { Errors } from "isomorphic-git";
import {
  binarySpelled,
  type ConfigEntry,
  type GitConfiguration,
  integerOf,
  isKey,
  maybeBoolean,
} from "./config.ts";
import {
  ObjectStoreError,
  packEntryKept,
  refuseUnreadObjectFormat,
  refuseUnreadPackIndexes,
  repositoryFs,
} from "./layout.ts";
import { headOid, RefError, type Repository } from "./repository.ts";

const OBJECTS_DIR = "objects";
const PACK_DIR = join(OBJECTS_DIR, "pack");
// A loose object's file name in its fan-out directory: the object id's last 38 hex digits.
const LOOSE_OBJECT_NAME = /^[0-9a-f]{38}$/;
const ALTERNATES_FILE = join("objects", "info", "alternates");
const MULTI_PACK_INDEX = "multi-pack-index";
const REPLACE_REFS = "refs/replace";
const GRAFTS_FILE = join("info", "grafts");
// The largest value git_config_int accepts.
const LARGEST_INTEGER = 2 ** 31 - 1;
const PACK_INDEX_SUFFIX = ".idx";
// A pack index's second version opens with this signature and keeps its fan-out table after an eight-byte header;
// the first version keeps the table first. The table's last entry counts the pack's objects.
const PACK_INDEX_SIGNATURE = 0xff744f63;
const FANOUT_ENTRIES = 256;
const FANOUT_LAST_V1 = (FANOUT_ENTRIES - 1) * 4;
const FANOUT_LAST_V2 = 8 + FANOUT_LAST_V1;
// git's fallback abbreviation, the least it accepts as a setting, and the hash length a larger setting means.
const FALLBACK_ABBREV = 7;
const MINIMUM_ABBREV = 4;
const HASH_LENGTH = 40;
const AUTO_ABBREV = "auto";
// The words git_parse_maybe_bool_text reads as false, under which core.abbrev means the whole hash (`0` is an
// integer to it, out of range).
const FALSE_WORDS = new Set(["", "false", "no", "off"]);
// The decoration values under which `git log` prints no decoration into a pipe.
const UNDECORATED = new Set(["auto", "no", "false", "off", "0"]);
const REPLACEMENT_CHARACTER = "\uFFFD";
const ENCODING_HEADER = /^encoding /m;
// A commit object's headers end at the first blank line; the message is what follows.
const HEADERS_END = "\n\n";
// git's own isspace (the space, tab, line feed, carriage return): what is_blank_line strips from a line's end, a
// line of it alone blank; the vertical tab and form feed are no whitespace to git and stay.
const TRAILING_SPACE = /[ \t\r]+$/;
const BLANK_LINE = /^[ \t\r]*$/;

/** What the reading came to: the lines git would print, none on an unborn branch, or the state this reader cannot render as git would. */
export type HistoryOutcome =
  | { readonly kind: "lines"; readonly lines: readonly string[] }
  | { readonly kind: "refused"; readonly state: string };

/** A state the reader cannot render as git would. */
class HistoryRefusal extends Error {
  constructor(state: string) {
    super(state);
    this.name = "HistoryRefusal";
  }
}

// The position of the highest set bit of `count`, 0 for 0 (git's msb).
function highestBit(count: number): number {
  let bits = 0;
  let rest = count;
  while (rest > 1) {
    rest = Math.floor(rest / 2);
    bits += 1;
  }

  return bits;
}

// The objects a pack index counts: its fan-out table's last entry, placed by the index's version.
function packedObjects(indexFile: string): number {
  const bytes = readFileSync(indexFile);
  const second = bytes.readUInt32BE(0) === PACK_INDEX_SIGNATURE;

  return bytes.readUInt32BE(second ? FANOUT_LAST_V2 : FANOUT_LAST_V1);
}

/** Whether the repository names an alternate object store (objects/info/alternates), whose objects the library does not read and the abbreviation counts too. */
export function hasAlternates(repository: Repository): boolean {
  return existsSync(join(repository.common, ALTERNATES_FILE));
}

// The abbreviation length git starts from under core.abbrev auto (repo_approximate_object_count,
// find_unique_abbrev_r): from the count of packed objects (the indexes git keeps: regular files with a regular
// pack beside them), loose ones uncounted, never under the fallback; a repository with a multi-pack index counts
// otherwise and is refused.
function startingLength(repository: Repository): number {
  const objects = join(repository.common, "objects");
  let names: string[];
  try {
    names = readdirSync(join(repository.common, PACK_DIR));
  } catch {
    names = [];
  }
  if (names.includes(MULTI_PACK_INDEX)) {
    throw new HistoryRefusal(
      `${objects} holds a multi-pack index, whose object count the abbreviation reads from it`,
    );
  }

  const kept = names.filter((name) =>
    packEntryKept(join(repository.common, PACK_DIR), name, names),
  );
  const count = kept
    .filter((name) => name.endsWith(PACK_INDEX_SUFFIX))
    .reduce((sum, name) => sum + packedObjects(join(repository.common, PACK_DIR, name)), 0);
  const bits = highestBit(count) + 1;

  return Math.max(FALLBACK_ABBREV, Math.floor((bits + 1) / 2));
}

// One core.abbrev entry as git reads it: the automatic length under `auto`, the whole hash under a false word,
// else the setting's integer; refused where git refuses it (no value, no integer, below four, past git's int, a
// binary spelling the platform decides).
function abbreviationOf(entry: ConfigEntry, repository: Repository): number {
  if (entry.value.toLowerCase() === AUTO_ABBREV) return startingLength(repository);
  if (entry.bare) throw new HistoryRefusal("core.abbrev has no value, which git refuses");
  if (FALSE_WORDS.has(entry.value.toLowerCase())) return HASH_LENGTH;
  if (binarySpelled(entry.value)) {
    throw new HistoryRefusal(
      `core.abbrev is ${JSON.stringify(entry.value)}, a binary spelling the platform's C library decides`,
    );
  }

  const length = integerOf(entry.value, LARGEST_INTEGER);
  if (length === undefined || length < MINIMUM_ABBREV) {
    throw new HistoryRefusal(`core.abbrev is ${JSON.stringify(entry.value)}, which git refuses`);
  }

  return Math.min(length, HASH_LENGTH);
}

// The length git abbreviates to (git_default_core_config, measured at 2.56.1): every core.abbrev entry is read on
// the way to the last, so one git refuses anywhere refuses; the automatic length with none.
function abbreviationLength(repository: Repository, configuration: GitConfiguration): number {
  const entries = configuration.entries.filter((candidate) => isKey(candidate, "core.abbrev"));
  if (entries.length === 0) return startingLength(repository);
  const lengths = entries.map((entry) => abbreviationOf(entry, repository));

  return lengths[lengths.length - 1] as number;
}

// The shortest prefix of `oid` from `length` up that names one object (find_unique_abbrev).
async function abbreviated(
  fs: ReturnType<typeof repositoryFs>,
  repository: Repository,
  oid: string,
  length: number,
  cache: object,
): Promise<string> {
  // The library counts every entry of the loose-object directory that carries the prefix, git the objects alone:
  // an entry that is no object name there, and would be counted, is refused.
  const fanout = join(repository.common, OBJECTS_DIR, oid.slice(0, 2));
  let names: string[] = [];
  try {
    names = readdirSync(fanout);
  } catch {
    names = [];
  }
  const stray = names.find(
    (name) => !LOOSE_OBJECT_NAME.test(name) && name.startsWith(oid.slice(2, length)),
  );
  if (stray !== undefined) {
    throw new HistoryRefusal(
      `${join(fanout, stray)} is no object in the object store, which the abbreviation's count would take as one`,
    );
  }
  for (let at = length; at < HASH_LENGTH; at += 1) {
    const prefix = oid.slice(0, at);
    try {
      await git.expandOid({ fs, gitdir: repository.own, oid: prefix, cache });

      return prefix;
    } catch (error) {
      if (!(error instanceof Errors.AmbiguousError)) throw error;
    }
  }

  return oid;
}

// The subject as `%s` renders it (format_subject): the first paragraph after any leading blank lines, each line
// without its trailing whitespace in git's own sense of the word, joined by one space.
function subjectOf(message: string): string {
  const lines = message.split("\n");
  let from = 0;
  while (from < lines.length && BLANK_LINE.test(lines[from] as string)) from += 1;

  const subject: string[] = [];
  for (const line of lines.slice(from)) {
    if (BLANK_LINE.test(line)) break;
    subject.push(line.replace(TRAILING_SPACE, ""));
  }

  return subject.join(" ");
}

// Whether the repository holds a replacement ref, under which git walks another history than the objects spell.
async function replacesObjects(
  fs: ReturnType<typeof repositoryFs>,
  repository: Repository,
): Promise<boolean> {
  const refs = await git.listRefs({ fs, gitdir: repository.own, filepath: REPLACE_REFS });

  return refs.length > 0;
}

// The states under which git prints another log than the objects spell, each refused by name: a decoration
// setting, a replacement ref, a grafts file, an alternate object store (whose objects the library does not read).
async function refuseRewrites(
  fs: ReturnType<typeof repositoryFs>,
  repository: Repository,
  configuration: GitConfiguration,
): Promise<void> {
  // The setting decorates unless it spells auto, no, or a boolean git reads as false.
  const decorate = configuration.entries.findLast((entry) => isKey(entry, "log.decorate"));
  if (
    decorate !== undefined &&
    !UNDECORATED.has(decorate.value.toLowerCase()) &&
    maybeBoolean(decorate) !== false
  ) {
    throw new HistoryRefusal(
      `log.decorate is ${JSON.stringify(decorate.value)}, which decorates the log`,
    );
  }
  if (await replacesObjects(fs, repository)) {
    throw new HistoryRefusal(
      "the repository holds a replacement ref, under which git walks another history",
    );
  }
  if (existsSync(join(repository.common, GRAFTS_FILE))) {
    throw new HistoryRefusal(
      "the repository holds a grafts file, under which git walks another history",
    );
  }
  if (hasAlternates(repository)) {
    throw new HistoryRefusal(
      "the repository names an alternate object store, whose objects the library does not read",
    );
  }
}

// The lines, as `recentCommits` says; a refusal is thrown as a HistoryRefusal.
async function historyLines(
  repository: Repository,
  configuration: GitConfiguration,
  count: number,
): Promise<string[]> {
  refuseUnreadObjectFormat(repository);
  const fs = repositoryFs(repository);
  await refuseRewrites(fs, repository, configuration);
  refuseUnreadPackIndexes(repository);

  // HEAD's object is read here, not by the library, whose lookup of a name tries other namespaces too.
  const head = headOid(repository);
  if (head === undefined) return [];

  const length = abbreviationLength(repository, configuration);
  const cache = {};
  const commits = await git.log({ fs, gitdir: repository.own, ref: head, depth: count, cache });
  const lines: string[] = [];
  for (const entry of commits) {
    // The stored bytes: the library's parsed message drops every carriage return.
    const { object } = await git.readObject({
      fs,
      gitdir: repository.own,
      oid: entry.oid,
      format: "content",
      cache,
    });
    const stored = Buffer.from(object as Uint8Array).toString("utf8");
    // git prints the stored bytes; one outside UTF-8 this reader cannot carry.
    if (stored.includes(REPLACEMENT_CHARACTER)) {
      throw new HistoryRefusal(
        `commit ${entry.oid} holds bytes outside UTF-8, which git prints as stored and this reader cannot carry`,
      );
    }
    const seam = stored.indexOf(HEADERS_END);
    const headers = seam === -1 ? stored : stored.slice(0, seam);
    if (ENCODING_HEADER.test(headers)) {
      throw new HistoryRefusal(
        `commit ${entry.oid} declares an encoding, whose bytes git prints as stored and this reader decodes`,
      );
    }

    const short = await abbreviated(fs, repository, entry.oid, length, cache);
    lines.push(`${short} ${subjectOf(seam === -1 ? "" : stored.slice(seam + HEADERS_END.length))}`);
  }

  return lines;
}

/**
 * The last `count` commits of `repository`'s HEAD as `git log --oneline` prints them under `configuration`, none
 * on an unborn branch; refused where git would count objects, walk history, or render a message otherwise than
 * this reads.
 */
export async function recentCommits(
  repository: Repository,
  configuration: GitConfiguration,
  count: number,
): Promise<HistoryOutcome> {
  try {
    return { kind: "lines", lines: await historyLines(repository, configuration, count) };
  } catch (error) {
    if (
      error instanceof HistoryRefusal ||
      error instanceof ObjectStoreError ||
      error instanceof RefError
    ) {
      return { kind: "refused", state: error.message };
    }

    throw error;
  }
}
