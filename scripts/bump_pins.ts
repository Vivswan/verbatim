// The nightly's pin bump. The artifacts under the first argument are one folder per job of the release tier at the
// newest release, each holding one file named for the job's harness with the version the job was green at, empty
// where it was not.
//
// A harness resolves when every job its pin names (its own and one per family member, under the family's route) reported, and every one
// was green at one version.
//
// Under the repository root, the second argument, each resolved version moves the harness's pin, its plug-in's
// verified-version.json, its README.md version cell, the verified-version row of its page (gaps/<name>.md), and its
// authored fixture profiles together.
//
// Every edit is computed before one file is written, so a place without its line fails the bump whole, and each
// file is written as biome's formatter has it, since `biome ci` judges the bump's pull request. The moved pins go
// to stdout as `name@version`, comma separated, for the step's output.
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, join, relative } from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import { union, uniq } from "es-toolkit";
import { applyEdits, modify } from "jsonc-parser";
import type { InlineCode, List, ListItem } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { toString as textOf } from "mdast-util-to-string";
import { lineOf } from "../src/harnesses/contract/harness/behavior.ts";
import { printHarnessRef } from "../src/harnesses/contract/records/records.ts";
import type { Span } from "../src/request/records.ts";
import { messageOf } from "../src/shared/error.ts";
import { isPresent } from "../src/shared/fs.ts";
import { authoredProfilePaths } from "../tests/helpers/repo/authored.ts";
import { gapsPagePath, verifiedVersion } from "../tests/helpers/repo/gaps_rows.ts";
import {
  allMembers,
  cellsOf,
  type Family,
  type Pin,
  pinOf,
  pinsOf,
  printPins,
} from "../tests/helpers/repo/pins.ts";
import { listedVersion } from "../tests/helpers/repo/readme.ts";
import { biomeFormatted } from "./biome.ts";

const USAGE = "usage: bun run pins:bump <artifact directory> <repository root>";
// The places under the root that name a harness's version, by their paths from it, which also pick the formatter's
// rules for each; a plug-in's data file sits in its harness folder, its fixture profiles in its fixture folder, and
// its gaps page where gapsPagePath puts it.
const PINS_PATH = "tests/e2e/release/pins.json";
const README_PATH = "README.md";
const HARNESSES_PATH = "src/harnesses";
const VERIFIED_FILE = "verified-version.json";
// The gaps page's row the census reads the version from (tests/helpers/repo/gaps_rows.ts): under the harness's `##`
// heading and `### settled`, the kind, then the version as the one code span.
const VERIFIED_KIND = "verified-version";
const SETTLED_LIST = "settled";
const HARNESS_LEVEL = 2;
const LIST_LEVEL = 3;
// The README.md cell the census reads the version from, and the span it reads it at, both through the census's
// own reader (tests/helpers/repo/readme.ts listedVersion).
const VERSION_COLUMN = "version";
// Where an authored fixture profile names its version.
const PROFILE_VERSION_PATH = ["harness", "version"];

/** A plug-in's data file: the one version its shapes were measured at. */
interface VerifiedFile {
  readonly version: string;
}

/** What the jobs' artifacts say of one harness: the version each job was green at, an empty string where it was not. */
type Readings = Map<string, string[]>;

/** The pins after the bump, and those that moved, in the pins' order. */
interface Merged {
  readonly pins: Pin[];
  readonly moved: Pin[];
}

/** A file the bump writes: its path, and its text as the formatter has it. */
interface Write {
  readonly file: string;
  readonly text: string;
}

const validateVerified = new Ajv2020({ allErrors: false }).compile<VerifiedFile>({
  type: "object",
  required: ["version"],
  additionalProperties: false,
  properties: { version: { type: "string" } },
});

function fail(message: string): never {
  process.stderr.write(`bump_pins: ${message}\n`);
  process.exit(1);
}

// A file's text, a path that cannot be read failing by name.
function read(path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    fail(`${path}: ${messageOf(error)}`);
  }
}

// The pins file as the tiers read it; one outside its grammar is refused under its path.
function pinned(path: string): Pin[] {
  try {
    return pinsOf(read(path));
  } catch (error) {
    fail(`${path}: ${messageOf(error)}`);
  }
}

// Each harness's readings across the job folders, `<folder>/<harness>` each: the version or nothing. A directory
// that is not there (no job ran at latest) holds none; a path that is there and is no directory fails by name.
function readingsIn(directory: string): Readings {
  const readings: Readings = new Map();
  if (!isPresent(directory)) return readings;
  if (!statSync(directory).isDirectory()) fail(`${directory} is not a directory`);

  for (const path of new Bun.Glob("*/*").scanSync({ cwd: directory, onlyFiles: true })) {
    readings
      .getOrInsert(basename(path), [])
      .push(readFileSync(join(directory, path), "utf8").trim());
  }

  return readings;
}

// Why a harness stays at its pin: a job that never reported, a red one, or two versions among the green; nothing
// when every job the pin names was green at one version.
function held(expected: number, versions: readonly string[]): string | undefined {
  const green = versions.filter((version) => version !== "");
  const distinct = uniq(green).sort((a, b) => a.localeCompare(b));
  if (versions.length !== expected) return `${versions.length} of ${expected} jobs reported`;
  if (green.length < versions.length) {
    return `${green.length} of ${versions.length} jobs green at the newest release`;
  }
  if (distinct.length !== 1) return `its jobs green at ${distinct.join(" and ")}`;

  return undefined;
}

// The versions the artifacts resolve, in name order so the pins file and the moved list read the same on every
// runner: a pinned harness whose every job (its catalog cells: its own and one per family member and route) was green at
// one version. A harness no pin names has no jobs to compare with, a pinned one with no verdict at all reported
// none, and a red, missing, or disagreeing job holds the pin, each named on stderr, since a green job alone must not
// move a pin another job of the same harness holds.
function resolvedIn(directory: string, pins: readonly Pin[]): [string, string][] {
  const expected = new Map(pins.map((pin) => [pin.plugin.name, cellsOf(pin, allMembers).length]));
  const readings = readingsIn(directory);
  const names = union([...expected.keys()], [...readings.keys()]).sort((a, b) =>
    a.localeCompare(b),
  );
  const resolved: [string, string][] = [];
  for (const name of names) {
    const jobs = expected.get(name);
    const versions = readings.get(name) ?? [];
    const why = jobs === undefined ? "no pin names its jobs" : held(jobs, versions);
    if (why === undefined) {
      resolved.push([name, versions[0] ?? ""]);
      continue;
    }

    process.stderr.write(`bump_pins: ${name} stays at its pin: ${why}\n`);
  }

  return resolved;
}

// A moved pin holds to the pins grammar and the registry's next lineOf before any write.
function checked(name: string, version: string, families: readonly Family[]): Pin {
  let pin: Pin;
  try {
    pin = pinOf(name, version, families);
  } catch (error) {
    fail(messageOf(error));
  }

  try {
    lineOf(pin.plugin.lines.floor, version);
  } catch (error) {
    fail(`${name}: ${messageOf(error)}`);
  }

  return pin;
}

// The pins with each resolved version in place, its families kept.
function merged(before: readonly Pin[], resolved: readonly [string, string][]): Merged {
  const versions = new Map(resolved);
  const moved: Pin[] = [];
  const pins = before.map((pin) => {
    const version = versions.get(pin.plugin.name);
    if (version === undefined || version === pin.version) return pin;

    const after = checked(pin.plugin.name, version, pin.families);
    moved.push(after);

    return after;
  });

  return { pins, moved };
}

// The data file's content, held to its shape; one off it fails at its path.
function verifiedIn(text: string, path: string): VerifiedFile {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    fail(`${path}: ${messageOf(error)}`);
  }
  if (validateVerified(parsed)) return parsed;

  const [first] = validateVerified.errors ?? [];
  const where = first?.instancePath ? ` at ${first.instancePath}` : "";

  fail(`${path}: not an object of one string version${where}: ${first?.message ?? "schema"}`);
}

// The plug-in's data file with its version moved; one naming another version than the registry imported from it
// is not this checkout's, and fails by name.
function fileMoved(text: string, path: string, pin: Pin): string {
  const { version } = verifiedIn(text, path);
  const verified = pin.plugin.lines.current;
  if (version !== verified) {
    fail(
      `${path} names ${JSON.stringify(version)}, not the ${JSON.stringify(verified)} the registry has`,
    );
  }

  return JSON.stringify({ version: pin.version });
}

// The lists under the harness's `## <name>` heading and its `### settled` heading, as the page's syntax tree has
// them; any heading ends the list before it, and a fence or a quote is no list.
function settledLists(page: string, name: string): List[] {
  const lists: List[] = [];
  let inSection = false;
  let inSettled = false;
  for (const node of fromMarkdown(page).children) {
    if (node.type === "heading") {
      if (node.depth <= HARNESS_LEVEL) {
        inSection = node.depth === HARNESS_LEVEL && textOf(node) === name;
      }
      inSettled = inSection && node.depth === LIST_LEVEL && textOf(node) === SETTLED_LIST;
    } else if (inSettled && node.type === "list") {
      lists.push(node);
    }
  }

  return lists;
}

// The span of the version in a verified-version row, backticks included: the first code span after the opening
// one, which names the kind as the census reads a row; an item opening otherwise is no row and has none.
function rowSpan(item: ListItem): Span | undefined {
  const [paragraph] = item.children;
  if (paragraph?.type !== "paragraph") return undefined;

  const [opening, ...rest] = paragraph.children;
  if (opening?.type !== "inlineCode" || opening.value !== VERIFIED_KIND) return undefined;

  const version = rest.find((child): child is InlineCode => child.type === "inlineCode");
  const start = version?.position?.start.offset;
  const end = version?.position?.end.offset;
  if (start === undefined || end === undefined) return undefined;

  return { start, end };
}

// The spans of the version in each verified-version row under the harness's settled list.
function versionSpans(page: string, name: string): Span[] {
  return settledLists(page, name).flatMap((list) =>
    list.children.flatMap((item) => {
      const span = rowSpan(item);

      return span === undefined ? [] : [span];
    }),
  );
}

/** What a page names as a plug-in's version, read the census's way: the version and the spans the page places it at; or why none could be read. */
type PlaceReading =
  | {
      readonly version: string;
      readonly spans: readonly Span[];
      readonly failure?: never;
    }
  | { readonly version?: never; readonly spans?: never; readonly failure: string };

/** Where a page names a plug-in's version: what the census calls the row or cell, and one reading of both the version and its spans. */
interface VersionPlace {
  readonly what: string;
  readonly read: (page: string, name: string) => PlaceReading;
}

// The gaps page's row: the census reads the version from the row's spans, the tree places them.
const GAPS_ROW: VersionPlace = {
  what: `\`${VERIFIED_KIND}\` row`,
  read: (page, name) => {
    const read = verifiedVersion(page, name);

    return read.failure === undefined
      ? { version: read.version, spans: versionSpans(page, name) }
      : { failure: read.failure };
  },
};

// The README.md cell: the census's reader gives the version with its one span in the same parse.
const README_CELL: VersionPlace = {
  what: `\`${VERSION_COLUMN}\` cell`,
  read: (page, name) => {
    const read = listedVersion(page, name);

    return read.failure === undefined
      ? { version: read.version, spans: [read.span] }
      : { failure: read.failure };
  },
};

// The page at `path` with the harness's row or cell moved, held to the census's reading on both sides: the census
// reads one version, the registry's, the tree places one span spelling that version, and the census reads the moved
// version back. A disagreement anywhere fails by name, so the version moves exactly where the census reads it, or
// not at all.
function pageMoved(page: string, path: string, pin: Pin, place: VersionPlace): string {
  const name = pin.plugin.name;
  const verified = pin.plugin.lines.current;
  const before = place.read(page, name);
  if (before.failure !== undefined) fail(before.failure);
  if (before.version !== verified) {
    fail(
      `${path}: ${name}'s ${place.what} names ${before.version}, not the ${verified} the registry has`,
    );
  }

  const [span, ...more] = before.spans;
  if (span === undefined || more.length > 0) {
    fail(
      `${path}: ${name} places ${before.spans.length} ${place.what} spans, not the one the census reads`,
    );
  }

  const { start, end } = span;
  const spelled = page.slice(start, end);
  if (spelled !== `\`${before.version}\``) {
    fail(
      `${path}: ${name}'s ${place.what} span reads ${spelled}, not the ${before.version} the census reads`,
    );
  }

  const moved = `${page.slice(0, start)}\`${pin.version}\`${page.slice(end)}`;
  const after = place.read(moved, name);
  if (after.version !== pin.version) {
    fail(
      `${path}: ${name}'s ${place.what} reads ${after.version ?? after.failure} after the move, not ${pin.version}`,
    );
  }

  return moved;
}

// An authored fixture profile with its version moved, the one value edited in place and every other byte kept;
// one naming another version than the registry imported is not this checkout's, and fails by name.
function profileMoved(text: string, path: string, pin: Pin): string {
  const verified = pin.plugin.lines.current;
  let named: unknown;
  try {
    named = (JSON.parse(text) as { harness?: { version?: unknown } }).harness?.version;
  } catch (error) {
    fail(`${path}: ${messageOf(error)}`);
  }
  if (named !== verified) {
    fail(
      `${path} names ${JSON.stringify(named)}, not the ${JSON.stringify(verified)} the registry has`,
    );
  }

  return applyEdits(text, modify(text, PROFILE_VERSION_PATH, pin.version, {}));
}

// The text as biome's formatter has it for the file at `path` under the root.
function formatted(path: string, text: string): string {
  try {
    return biomeFormatted(path, text);
  } catch (error) {
    fail(messageOf(error));
  }
}

// Every file the moved pins change, computed whole before one is written: each moved plug-in's data file, authored
// fixture profiles, and gaps page with its row moved, the README with every cell moved, and the pins file.
function writes(root: string, pins: readonly Pin[], moved: readonly Pin[]): Write[] {
  const files = moved.map((pin) => {
    const path = `${HARNESSES_PATH}/${pin.plugin.name}/harness/${VERIFIED_FILE}`;
    const file = join(root, path);

    return { file, text: formatted(path, fileMoved(read(file), path, pin)) };
  });
  const profiles = moved.flatMap((pin) =>
    authoredProfilePaths(root, pin.plugin.name).map((file) => {
      const path = relative(root, file);

      return { file, text: formatted(path, profileMoved(read(file), path, pin)) };
    }),
  );
  const pages = moved.map((pin) => {
    const path = gapsPagePath(pin.plugin.name);
    const file = join(root, path);

    return { file, text: formatted(path, pageMoved(read(file), path, pin, GAPS_ROW)) };
  });
  const readme = moved.reduce(
    (text, pin) => pageMoved(text, README_PATH, pin, README_CELL),
    read(join(root, README_PATH)),
  );

  return [
    ...files,
    ...profiles,
    ...pages,
    { file: join(root, README_PATH), text: formatted(README_PATH, readme) },
    { file: join(root, PINS_PATH), text: formatted(PINS_PATH, printPins(pins)) },
  ];
}

const [directory, root, ...extra] = process.argv.slice(2);
if (directory === undefined || root === undefined || extra.length > 0) fail(USAGE);

const before = pinned(join(root, PINS_PATH));
const { pins, moved } = merged(before, resolvedIn(directory, before));
if (moved.length > 0) {
  for (const { file, text } of writes(root, pins, moved)) writeFileSync(file, text);
}

process.stdout.write(
  `${moved.map((pin) => printHarnessRef({ name: pin.plugin.name, version: pin.version })).join(", ")}\n`,
);
