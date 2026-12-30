// The nightly's pin bump. The artifacts under the first argument are one file per harness green at its newest
// release, named for the harness and holding the version; under the repository root, the second argument, each
// resolved version moves the harness's pin, its plug-in's verified-version.json, and its GAPS.md verified-version
// row together. Every edit is computed before one file is written, so a place without its line fails the bump
// whole, and each file is written as biome's formatter has it, since `biome ci` judges the bump's pull request.
// The moved pins go to stdout as `name@version`, comma separated, for the step's output.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import type { InlineCode, List, ListItem } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { toString as textOf } from "mdast-util-to-string";
import { printHarnessRef } from "../src/harnesses/contract/records.ts";
import { messageOf } from "../src/shared/error.ts";
import { isPresent } from "../src/shared/fs.ts";
import { verifiedVersion } from "../tests/helpers/repo/gaps_rows.ts";
import { type Pin, pinOf, pinsOf, printPins } from "../tests/helpers/repo/pins.ts";
import { biomeFormatted } from "./biome.ts";

const USAGE = "usage: bun run pins:bump <artifact directory> <repository root>";
// The places under the root that name a harness's version, by their paths from it, which also pick the formatter's
// rules for each; a plug-in's data file sits in its harness folder.
const PINS_PATH = "tests/e2e/gate/pins.json";
const GAPS_PATH = "GAPS.md";
const HARNESSES_PATH = "src/harnesses";
const VERIFIED_FILE = "verified-version.json";
// The GAPS.md row the census reads the version from (tests/helpers/repo/gaps_rows.ts): under the harness's `##`
// heading and `### settled`, the kind, then the version as the one code span.
const VERIFIED_KIND = "verified-version";
const SETTLED_LIST = "settled";
const HARNESS_LEVEL = 2;
const LIST_LEVEL = 3;

/** A plug-in's data file: the one version its shapes were measured at. */
interface VerifiedFile {
  readonly version: string;
}

/** The pins after the bump, and those that moved or were appended, in the pins' order. */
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

// The versions the artifacts carry: a file per harness, its content the version, in name order so the pins file and
// the moved list read the same on every runner. An empty file carries none, and a directory that is not there (no
// harness was green) carries none either; a path that is there and is no directory fails as the read of it does.
function resolvedIn(directory: string): [string, string][] {
  if (!isPresent(directory)) return [];

  return readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((entry): [string, string] => [
      entry.name,
      readFileSync(join(directory, entry.name), "utf8").trim(),
    ])
    .filter(([, version]) => version !== "");
}

// A moved pin held to the pins file's own rule before it is written: the reference grammar, and a plug-in's name.
function checked(name: string, version: string, models: readonly string[]): Pin {
  try {
    return pinOf(name, version, models);
  } catch (error) {
    fail(messageOf(error));
  }
}

// The pins with each resolved version in place, its models kept, and a harness not yet pinned appended with none.
function merged(before: readonly Pin[], resolved: readonly [string, string][]): Merged {
  const versions = new Map(resolved);
  const known = new Set(before.map((pin) => pin.plugin.name));
  const moved: Pin[] = [];
  const pins = before.map((pin) => {
    const version = versions.get(pin.plugin.name);
    if (version === undefined || version === pin.version) return pin;

    const after = checked(pin.plugin.name, version, pin.models);
    moved.push(after);

    return after;
  });
  for (const [name, version] of resolved) {
    if (known.has(name)) continue;

    const after = checked(name, version, []);
    moved.push(after);
    pins.push(after);
  }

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
  const verified = pin.plugin.verifiedVersion;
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
function rowSpan(item: ListItem): [start: number, end: number] | undefined {
  const [paragraph] = item.children;
  if (paragraph?.type !== "paragraph") return undefined;

  const [opening, ...rest] = paragraph.children;
  if (opening?.type !== "inlineCode" || opening.value !== VERIFIED_KIND) return undefined;

  const version = rest.find((child): child is InlineCode => child.type === "inlineCode");
  const start = version?.position?.start.offset;
  const end = version?.position?.end.offset;
  if (start === undefined || end === undefined) return undefined;

  return [start, end];
}

// The spans of the version in each verified-version row under the harness's settled list.
function versionSpans(page: string, name: string): [start: number, end: number][] {
  return settledLists(page, name).flatMap((list) =>
    list.children.flatMap((item) => {
      const span = rowSpan(item);

      return span === undefined ? [] : [span];
    }),
  );
}

// The page with the harness's row moved, held to the census's reading on both sides: the census reads one row with
// one version, the registry's, the tree places one span spelling that version, and the census reads the moved
// version back. A disagreement anywhere fails by name, so the row moves exactly where the census reads it, or not
// at all.
function rowMoved(page: string, pin: Pin): string {
  const name = pin.plugin.name;
  const verified = pin.plugin.verifiedVersion;
  const before = verifiedVersion(page, name);
  if (before.failure !== undefined) fail(before.failure);
  if (before.version !== verified) {
    fail(
      `${GAPS_PATH}: ## ${name}'s \`${VERIFIED_KIND}\` row names ${before.version}, not the ${verified} the registry has`,
    );
  }

  const spans = versionSpans(page, name);
  const [span, ...more] = spans;
  if (span === undefined || more.length > 0) {
    fail(
      `${GAPS_PATH}: ## ${name} places ${spans.length} \`${VERIFIED_KIND}\` spans, not the one the census reads`,
    );
  }

  const [start, end] = span;
  const spelled = page.slice(start, end);
  if (spelled !== `\`${before.version}\``) {
    fail(
      `${GAPS_PATH}: ## ${name}'s \`${VERIFIED_KIND}\` span reads ${spelled}, not the ${before.version} the census reads`,
    );
  }

  const moved = `${page.slice(0, start)}\`${pin.version}\`${page.slice(end)}`;
  const after = verifiedVersion(moved, name);
  if (after.version !== pin.version) {
    fail(
      `${GAPS_PATH}: ## ${name}'s \`${VERIFIED_KIND}\` row reads ${after.version ?? after.failure} after the move, not ${pin.version}`,
    );
  }

  return moved;
}

// The text as biome's formatter has it for the file at `path` under the root.
function formatted(path: string, text: string): string {
  try {
    return biomeFormatted(path, text);
  } catch (error) {
    fail(messageOf(error));
  }
}

// Every file the moved pins change, computed whole before one is written: each moved plug-in's data file, the page
// with every row moved, and the pins file.
function writes(root: string, pins: readonly Pin[], moved: readonly Pin[]): Write[] {
  const files = moved.map((pin) => {
    const path = `${HARNESSES_PATH}/${pin.plugin.name}/harness/${VERIFIED_FILE}`;
    const file = join(root, path);

    return { file, text: formatted(path, fileMoved(read(file), path, pin)) };
  });
  const page = moved.reduce((text, pin) => rowMoved(text, pin), read(join(root, GAPS_PATH)));

  return [
    ...files,
    { file: join(root, GAPS_PATH), text: formatted(GAPS_PATH, page) },
    { file: join(root, PINS_PATH), text: formatted(PINS_PATH, printPins(pins)) },
  ];
}

const [directory, root, ...extra] = process.argv.slice(2);
if (directory === undefined || root === undefined || extra.length > 0) fail(USAGE);

const { pins, moved } = merged(pinned(join(root, PINS_PATH)), resolvedIn(directory));
if (moved.length > 0) {
  for (const { file, text } of writes(root, pins, moved)) writeFileSync(file, text);
}

process.stdout.write(
  `${moved.map((pin) => printHarnessRef({ name: pin.plugin.name, version: pin.version })).join(", ")}\n`,
);
