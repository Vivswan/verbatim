// The skill listing Claude Code puts in its system turn, computed from the placement as the harness computes it:
// the skills under the config directory first, then the workspace's, each root by name with letter case aside,
// each named by its SKILL.md frontmatter (or its folder) with the description beside it, then the skills the
// binary itself bundles. The bundled entries are the ones in the profile's cloned listing that no probe suite
// placed, since those are the version's own. Every rule here is what the 2.1.353 binary showed on a placement
// authored for it; the skills page states fewer of them.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { partitionWhen } from "@thi.ng/transducers";
import { uniqBy } from "es-toolkit";
import { isDirectorySync } from "../../../shared/fs.ts";
import type { Placement } from "../../contract/records.ts";
import { compareListedNames } from "../harness/records.ts";
import { PROBE } from "../launch/probe.ts";
import { isSetWord } from "../request/settings.ts";
import { FRONTMATTER, fieldsOf } from "./frontmatter.ts";

/** The personal skills directory under the config directory. */
export const CONFIG_SKILLS_DIR = "skills";

const WORKSPACE_SKILLS_DIR = join(".claude", "skills");
const SKILL_FILE = "SKILL.md";
const HEADER = "The following skills are available for use with the Skill tool:";
const ENTRY_PREFIX = "- ";
const ENTRY_SEPARATOR = ": ";
const SECTION_GAP = "\n\n";
const DISABLE_MODEL_INVOCATION = "disable-model-invocation";
const WHEN_TO_USE = "when_to_use";
const WHEN_TO_USE_JOINER = " - ";
const PATHS = "paths";
// A paths glob that matches everything leaves the skill listed; any other hides it until a matching file is touched.
const MATCH_ALL_GLOBS = new Set(["*", "**"]);
const GLOB_TAIL = "/**";
// The listing cuts the escaped description to the cap, the last character an ellipsis.
const DESCRIPTION_CAP = 1536;
const LISTING_TAIL = "\u2026";
// A description taken from the body is its first non-empty line without a heading mark, cut to the cap with dots.
const HEADING_MARK = /^#+\s+/;
const FALLBACK_CAP = 100;
const FALLBACK_TAIL = "...";
const LINE_BREAK = /\r?\n/g;
const SYNCED_FOLDER = "synced";
const RESERVED_FOLDER = "anthropic-skills";

// The probe's own skills, read from the suites by the hoisted function below; a cloned listing's other entries are
// the ones the binary bundles.
const PROBE_SKILL_NAMES = probeSkillNames();

/** One skill as the listing names it; `listed` is false where the harness keeps its description out of context. */
export interface Skill {
  readonly name: string;
  readonly description: string;
  readonly listed: boolean;
}

// The listing shows a description on one line, a block scalar's line breaks turned to spaces.
function oneLine(text: string): string {
  return text.replace(LINE_BREAK, " ").trim();
}

function firstLine(body: string): string {
  return (
    body
      .split("\n")
      .find((line) => line.trim() !== "")
      ?.trim() ?? ""
  );
}

// The body's first non-empty line stands in for a missing description, its heading mark gone and cut to the cap.
function fallbackDescription(body: string): string {
  const line = firstLine(body).replace(HEADING_MARK, "");

  return line.length > FALLBACK_CAP
    ? `${line.slice(0, FALLBACK_CAP - FALLBACK_TAIL.length)}${FALLBACK_TAIL}`
    : line;
}

// A skill with a paths glob that is not match-all stays out of the listing until a matching file is touched.
function globsOf(paths: unknown): string[] {
  if (Array.isArray(paths)) return paths.map(String);
  if (typeof paths !== "string") return [];

  return paths.split(",").map((pattern) => pattern.trim());
}

function isConditional(paths: unknown): boolean {
  const named = globsOf(paths).filter((pattern) => pattern !== "");

  return named.some((pattern) => {
    const bare = pattern.endsWith(GLOB_TAIL) ? pattern.slice(0, -GLOB_TAIL.length) : pattern;

    return !MATCH_ALL_GLOBS.has(bare);
  });
}

// The page's boolean forms; YAML 1.2, which the parser speaks, reads only true and false as booleans, and the
// string forms are the harness's on-words.
function isSet(value: unknown): boolean {
  if (value === true || value === 1) return true;

  return typeof value === "string" && isSetWord(value);
}

/**
 * The skill a SKILL.md text declares: frontmatter `name` or `fallback`, frontmatter `description` or the first
 * non-empty line of the body, `when_to_use` joined after a dash, as the harness reads them; unlisted where
 * `disable-model-invocation` is set or `paths` names a glob that is not match-all.
 */
export function skillOfText(text: string, fallback: string): Skill {
  const match = FRONTMATTER.exec(text);
  const fields = match === null ? {} : fieldsOf(match[1] ?? "");
  if (fields === undefined) return { name: fallback, description: "", listed: true };

  const body = match === null ? text : text.slice(match[0].length);
  const name = typeof fields.name === "string" ? fields.name : fallback;
  const own =
    typeof fields.description === "string"
      ? oneLine(fields.description)
      : fallbackDescription(body);
  const when = typeof fields[WHEN_TO_USE] === "string" ? oneLine(fields[WHEN_TO_USE]) : "";
  const description = [own, when].filter((part) => part !== "").join(WHEN_TO_USE_JOINER);
  const listed = !isSet(fields[DISABLE_MODEL_INVOCATION]) && !isConditional(fields[PATHS]);

  return { name, description, listed };
}

// The folders the skills page says do not load as skills: `synced`, in any case, and the reserved `anthropic-skills`.
function isReservedFolder(name: string): boolean {
  return (
    name.toLowerCase() === SYNCED_FOLDER ||
    name === RESERVED_FOLDER ||
    name.startsWith(`${RESERVED_FOLDER}:`)
  );
}

// A regular file at the folder's path lists nothing, as a missing folder does.
function skillsIn(root: string): Skill[] {
  if (!isDirectorySync(root)) return [];

  const skills: Skill[] = [];
  for (const name of readdirSync(root)) {
    const file = join(root, name, SKILL_FILE);
    if (isReservedFolder(name)) continue;
    if (statSync(join(root, name), { throwIfNoEntry: false })?.isDirectory() !== true) continue;
    if (!existsSync(file)) continue;

    const skill = skillOfText(readFileSync(file, "utf8"), name);
    if (skill.listed) skills.push(skill);
  }

  return skills.sort((a, b) => compareListedNames(a.name, b.name));
}

/** The skills the placement holds as the harness lists them: the config directory's, then the workspace's, each root by name with letter case aside, a name listed once under its first root. */
export function placementSkills(placement: Placement): Skill[] {
  return uniqBy(
    [
      ...skillsIn(join(placement.home, CONFIG_SKILLS_DIR)),
      ...skillsIn(join(placement.tree, WORKSPACE_SKILLS_DIR)),
    ],
    (skill) => skill.name,
  );
}

// The listing shows angle brackets as entities, then cuts the text at the cap with an ellipsis as its last character.
function entryOf(skill: Skill): string {
  const escaped = skill.description.replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const shown =
    escaped.length > DESCRIPTION_CAP
      ? `${escaped.slice(0, DESCRIPTION_CAP - LISTING_TAIL.length)}${LISTING_TAIL}`
      : escaped;

  return `${ENTRY_PREFIX}${skill.name}${ENTRY_SEPARATOR}${shown}`;
}

/** The skill an entry of the listing names: the text between its dash and the colon-space before its description, so a plugin's `plugin:skill` keeps its colon. */
export function nameOfEntry(line: string): string {
  const separator = line.indexOf(ENTRY_SEPARATOR);

  return line.slice(ENTRY_PREFIX.length, separator === -1 ? undefined : separator);
}

function probeSkillNames(): Set<string> {
  const names = new Set<string>();
  const placement: Placement = { home: "", userHome: "", workspace: "", tree: "" };
  for (const suite of PROBE) {
    for (const file of suite.files(placement)) {
      if (!file.path.endsWith(SKILL_FILE)) continue;

      const folder = file.path.split("/").at(-2) ?? "";
      names.add(skillOfText(file.text, folder).name);
    }
  }

  return names;
}

/** The entries of a listing's lines, a `skill_listing` row's content among them: each runs from its dash to the next dash, so a description over several lines stays with its skill. */
export function entriesOf(lines: readonly string[]): string[] {
  return [...partitionWhen((line: string) => line.startsWith(ENTRY_PREFIX), lines)].map((entry) =>
    entry.join("\n"),
  );
}

/** Where a system turn's text holds its skill listing: the offset of the header, the listing's lines, and the text after the listing's section. */
interface ListingSection {
  readonly start: number;
  readonly lines: readonly string[];
  readonly after: string;
}

function listingSectionOf(text: string): ListingSection | undefined {
  const start = text.indexOf(HEADER);
  if (start === -1) return undefined;

  const body = start + HEADER.length + SECTION_GAP.length;
  const lines = text.slice(body).split("\n");
  const count = lines.indexOf("");

  return {
    start,
    lines: count === -1 ? lines : lines.slice(0, count),
    after: count === -1 ? "" : lines.slice(count + 1).join("\n"),
  };
}

/**
 * The entries the skill listing holds for `placement`: the placement's skills as the harness lists them, then the
 * bundled entries the profile's `text` lists, the probe's own and those named in `hidden` left out (the harness
 * hides a bundled skill with the feature it documents), a bundled one under a placement skill's name too (the skills
 * page gives the custom skill precedence); none where `text` carries no listing.
 */
export function listingEntries(
  text: string,
  placement: Placement,
  hidden: readonly string[] = [],
): string[] {
  const section = listingSectionOf(text);
  if (section === undefined) return [];

  const bundled = entriesOf(section.lines).filter((entry) => {
    const name = nameOfEntry(entry);

    return !PROBE_SKILL_NAMES.has(name) && !hidden.includes(name);
  });

  return uniqBy([...placementSkills(placement).map(entryOf), ...bundled], nameOfEntry);
}

/**
 * `text`, a system turn cloned from the profile, with its skill listing recomputed for `placement`
 * (`listingEntries`), or holding `entries` where given (a continuing turn's added skills, computed once by the
 * caller); text without a listing is returned as it is.
 */
export function withSkillListing(
  text: string,
  placement: Placement,
  hidden: readonly string[] = [],
  entries?: readonly string[],
): string {
  const section = listingSectionOf(text);
  if (section === undefined) return text;

  const listed = entries ?? listingEntries(text, placement, hidden);
  const before = text.slice(0, section.start).replace(/\n\n$/, "");
  const listing = listed.length === 0 ? "" : `${HEADER}${SECTION_GAP}${listed.join("\n")}`;

  return [before, listing, section.after].filter((part) => part !== "").join(SECTION_GAP);
}
