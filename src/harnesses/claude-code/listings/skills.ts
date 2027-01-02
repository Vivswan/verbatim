// The skill listing Claude Code puts in its system turn, computed from the placement as the harness computes it:
// the skills under the config directory first, then the project roots' from the repository root down to the
// workspace, each root by folder with letter case aside,
// each entry its folder, the SKILL.md frontmatter name after it in parentheses where that differs, is accepted and
// no earlier entry claimed it, with the description beside it, then the skills the binary itself bundles. The
// bundled entries are the ones in the profile's cloned listing that no probe suite placed, since those are the
// version's own; their names are claimed first, and a placement folder named as one takes its place. Each rule
// names the binary it was measured on where that matters; the skills page states fewer of them (GAPS `skills`).

import { join } from "node:path";
import { partitionWhen } from "@thi.ng/transducers";
import { uniqBy } from "es-toolkit";
import { firstLine } from "../../../sandbox/process/util.ts";
import { GIT_MARKER } from "../../../shared/paths.ts";
import {
  homeViewOf,
  identityOf,
  isDirectoryAt,
  isFileAt,
  readdirAt,
  readTextAt,
  repositoryDirectoriesIn,
  type View,
} from "../../contract/placement/view.ts";
import type { Placement, ReadPath } from "../../contract/records/records.ts";
import { compareListedNames } from "../harness/records.ts";
import { PROBE } from "../launch/probe.ts";
import { isSetWord } from "../request/settings.ts";
import { FRONTMATTER, fieldsOf } from "./frontmatter.ts";

/** The personal skills directory under the config directory. */
export const CONFIG_SKILLS_DIR = "skills";

const WORKSPACE_SKILLS_DIR = join(".claude", "skills");
/** The project skills root under the workspace, as the derive reads it. */
export const WORKSPACE_SKILLS_PATH: ReadPath = { path: WORKSPACE_SKILLS_DIR, kind: "skill root" };
const SKILL_FILE = "SKILL.md";
/** The heading the listing opens with, the line a skills piece is known by wherever the harness sends one. */
export const SKILLS_HEADER = "The following skills are available for use with the Skill tool:";
const ENTRY_PREFIX = "- ";
const ENTRY_SEPARATOR = ": ";
const SECTION_GAP = "\n\n";
const DISABLE_MODEL_INVOCATION = "disable-model-invocation";
const WHEN_TO_USE = "when_to_use";
const WHEN_TO_USE_JOINER = " - ";
const PATHS = "paths";
const GLOB_TAIL = "/**";
const LISTING_TAIL = "\u2026";
const NAME_OPEN = " (";
const NAME_CLOSE = ")";
const FALLBACK_CAP = 100;
const FALLBACK_TAIL = "...";
const LINE_BREAK = /\r?\n/g;
const SYNCED_FOLDER = "synced";
const RESERVED_FOLDER = "anthropic-skills";

// A paths glob that matches everything leaves the skill listed; any other hides it until a matching file is touched.
const MATCH_ALL_GLOBS = new Set(["*", "**"]);

// The listing cuts the escaped description to the cap, the last character an ellipsis.
const DESCRIPTION_CAP = 1536;

// A description taken from the body is its first non-empty line without a heading mark, cut to the cap with dots.
const HEADING_MARK = /^#+\s+/;

// A shown name's characters: the kept and dropped sets measured, any other read as dropping the name (GAPS `skills`).
const ACCEPTED_NAME = /^[\p{L}\p{N}_.:-]+$/u;

// The errors page's cap on a name: a frontmatter name past it is dropped, a folder past it skipped (GAPS `skills`).
const NAME_CAP = 256;

// A folder the skills page's name rule refuses (GAPS `skills`: the characters measured, and those on the page's word).
const REFUSED_FOLDER = /[<>\p{Cc}\p{Cf}\p{Co}\p{Cn}]|[^\S ]|^ | $| {2}/u;

// The probe's own skills, read from the suites by the hoisted function below; a cloned listing's other entries are
// the ones the binary bundles.
const PROBE_SKILL_NAMES = probeSkillNames();

/** One skill as the listing names it: its folder, its accepted frontmatter name where it has one; `listed` is false where the harness keeps its description out of context. */
export interface Skill {
  readonly folder: string;
  readonly name: string | undefined;
  readonly description: string;
  readonly listed: boolean;
}

// The listing shows a description on one line, a block scalar's line breaks turned to spaces.
function oneLine(text: string): string {
  return text.replace(LINE_BREAK, " ").trim();
}

// The body's first non-empty line stands in for a missing description, its heading mark gone and cut to the cap.
function fallbackDescription(body: string): string {
  const line = firstLine(body).trim().replace(HEADING_MARK, "");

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

// The reserved name, bare or as a prefix, which the errors page says keeps a skill from loading under either the
// folder or the frontmatter (measured: a frontmatter name `anthropic-skills:demo` left its skill unlisted).
function isReservedName(name: string): boolean {
  return name === RESERVED_FOLDER || name.startsWith(`${RESERVED_FOLDER}:`);
}

/**
 * The skill a SKILL.md text under `folder` declares: the frontmatter `name` where it is a string the listing shows
 * (ACCEPTED_NAME, within NAME_CAP), frontmatter `description` or the first non-empty line of the body,
 * `when_to_use` joined after a dash, as the harness reads them; unlisted where `disable-model-invocation` is set,
 * `paths` names a glob that is not match-all, or the name is reserved.
 */
export function skillOfText(text: string, folder: string): Skill {
  const match = FRONTMATTER.exec(text);
  const fields = match === null ? {} : fieldsOf(match[1] ?? "");
  if (fields === undefined) return { folder, name: undefined, description: "", listed: true };

  const body = match === null ? text : text.slice(match[0].length);
  const name =
    typeof fields.name === "string" &&
    fields.name.length <= NAME_CAP &&
    ACCEPTED_NAME.test(fields.name)
      ? fields.name
      : undefined;
  const own =
    typeof fields.description === "string"
      ? oneLine(fields.description)
      : fallbackDescription(body);
  const when = typeof fields[WHEN_TO_USE] === "string" ? oneLine(fields[WHEN_TO_USE]) : "";
  const description = [own, when].filter((part) => part !== "").join(WHEN_TO_USE_JOINER);
  const listed =
    !isSet(fields[DISABLE_MODEL_INVOCATION]) &&
    !isConditional(fields[PATHS]) &&
    !(typeof fields.name === "string" && isReservedName(fields.name));

  return { folder, name, description, listed };
}

// The folders the skills page says do not load as skills: `synced`, in any case, and the reserved `anthropic-skills`.
function isReservedFolder(name: string): boolean {
  return name.toLowerCase() === SYNCED_FOLDER || isReservedName(name);
}

/** One skill a root holds, and the root that holds it. */
interface HeldSkill {
  readonly skill: Skill;
  readonly root: string;
}

// The skills one root holds over the view, in listing order (by folder with letter case aside): a folder the page
// reserves or refuses, one past the name cap, or one without a SKILL.md is none, as is one whose identity `seen`
// holds (a link to a folder listed already, as the harness lists a directory once: a fenced check at 2.1.358 where
// the target sorted first; a link sorting before its target is unmeasured); a regular file at the root's path holds
// none, as a missing root does. `identityOf` names a folder's identity, which `seen` then holds.
function skillsIn(
  view: View,
  root: string,
  seen: Set<string>,
  identityOf: (folder: string) => string,
): HeldSkill[] {
  if (!isDirectoryAt(view, root)) return [];

  const held: HeldSkill[] = [];
  const names = readdirAt(view, root)
    .map((entry) => entry.name)
    .sort(compareListedNames);
  for (const name of names) {
    const folder = join(root, name);
    const file = join(folder, SKILL_FILE);
    if (isReservedFolder(name) || REFUSED_FOLDER.test(name) || name.length > NAME_CAP) continue;
    if (!isDirectoryAt(view, folder) || !isFileAt(view, file)) continue;

    const identity = identityOf(folder);
    if (seen.has(identity)) continue;
    seen.add(identity);

    const skill = skillOfText(readTextAt(view, file), name);
    if (skill.listed) held.push({ skill, root });
  }

  return held;
}

// The config directory's skills, read as the home is (`homeViewOf`): the fence lays the directory as a copy, a link
// inside it kept (one folder with its target) and one out of it laid as what it reaches (a folder of its own), which
// is what its identities say (`identityOf`: a laid folder is never a bound one).
function configHeld(view: View, placement: Placement, seen: Set<string>): HeldSkill[] {
  const homes = homeViewOf(view, placement);
  const root = join(placement.home, CONFIG_SKILLS_DIR);

  return skillsIn(homes, root, seen, (folder) => identityOf(homes, folder));
}

// The project roots' skills, each root's `.claude/skills` from the repository root (the nearest directory holding
// a `.git` entry, a linked worktree's file included, so the walk stops at the worktree's root; the workspace alone
// outside a repository) down to the workspace, the skills page's walk, unverified above the workspace (GAPS
// `skills`); a folder by its identity inside the fence, so one two roots reach is loaded once, under the first.
function projectHeld(view: View, seen: Set<string>): HeldSkill[] {
  return repositoryDirectoriesIn(view, view.claim, [GIT_MARKER]).flatMap((directory) =>
    skillsIn(view, join(directory, WORKSPACE_SKILLS_DIR), seen, (folder) =>
      identityOf(view, folder),
    ),
  );
}

/**
 * The skills the placement holds as the harness lists them, read through its view: the config directory's, then the
 * project roots' from the repository root down to the workspace, each root by folder with letter case aside, a
 * folder listed once under its first root and a directory once wherever it is reached.
 *
 * @throws {Error} two project roots hold one folder name, which the skills page says the listing qualifies by
 *   directory, a form no capture measured (GAPS `skills`)
 */
export function placementSkills(view: View, placement: Placement): Skill[] {
  const seen = new Set<string>();
  const config = configHeld(view, placement, seen);
  const project = projectHeld(view, seen);
  const shared = project.find((held, index) =>
    project
      .slice(0, index)
      .some((other) => other.root !== held.root && other.skill.folder === held.skill.folder),
  );
  if (shared !== undefined) {
    throw new Error(
      `${shared.root} holds a skill folder named ${shared.skill.folder}, which a root above it holds too; the directory-qualified entry the skills page says the listing then carries is unmeasured (GAPS skills); run with --live`,
    );
  }

  return uniqBy(
    [...config, ...project].map((held) => held.skill),
    (skill) => skill.folder,
  );
}

/** The reads `placementSkills` makes over `view`, refusing nothing, so a launch declares what they reached (`reachedBinds`). */
export function skillReaches(view: View, placement: Placement): void {
  const seen = new Set<string>();
  configHeld(view, placement, seen);
  projectHeld(view, seen);
}

/** A skill under the label the listing shows it by. */
interface Labeled {
  readonly label: string;
  readonly skill: Skill;
}

// The skills in listing order under their labels: each its folder, the frontmatter name after it in parentheses
// where it differs from the folder and neither `claimed` nor an earlier skill holds it (two folders named `same`
// listed the second bare; a name equal to a bundled skill's listed bare, 2.1.358); a name equal to its own folder
// claims it too, and one equal to another folder is unmeasured.
function labeled(skills: readonly Skill[], claimed: Set<string>): Labeled[] {
  return skills.map((skill) => {
    const { folder, name } = skill;
    if (name === undefined || claimed.has(name)) return { label: folder, skill };
    claimed.add(name);

    return { label: name === folder ? folder : `${folder}${NAME_OPEN}${name}${NAME_CLOSE}`, skill };
  });
}

// The listing shows angle brackets as entities, then cuts the text at the cap with an ellipsis as its last character.
// html-entities' specialChars mode encodes `&`, `"` and `'` too, so `R&D` would list as `R&amp;D`.
function entryOf({ label, skill }: Labeled): string {
  const escaped = skill.description.replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const shown =
    escaped.length > DESCRIPTION_CAP
      ? `${escaped.slice(0, DESCRIPTION_CAP - LISTING_TAIL.length)}${LISTING_TAIL}`
      : escaped;

  return `${ENTRY_PREFIX}${label}${ENTRY_SEPARATOR}${shown}`;
}

/** The skill an entry of the listing names: the text between its dash and the colon-space before its description, so a plugin's `plugin:skill` keeps its colon. */
export function nameOfEntry(line: string): string {
  const separator = line.indexOf(ENTRY_SEPARATOR);

  return line.slice(ENTRY_PREFIX.length, separator === -1 ? undefined : separator);
}

// The probe's own skills' labels, each suite's placement labeled on its own, as each runs.
function probeSkillNames(): Set<string> {
  const names = new Set<string>();
  const placement: Placement = { home: "", userHome: "", workspace: "", tree: "" };
  for (const suite of PROBE) {
    const skills = suite
      .files(placement)
      .filter((file) => file.path.endsWith(SKILL_FILE))
      .map((file) => skillOfText(file.text, file.path.split("/").at(-2) ?? ""));
    for (const { label } of labeled(skills, new Set())) names.add(label);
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
  const start = text.indexOf(SKILLS_HEADER);
  if (start === -1) return undefined;

  const body = start + SKILLS_HEADER.length + SECTION_GAP.length;
  const lines = text.slice(body).split("\n");
  const count = lines.indexOf("");

  return {
    start,
    lines: count === -1 ? lines : lines.slice(0, count),
    after: count === -1 ? "" : lines.slice(count + 1).join("\n"),
  };
}

/** The skill listing's entries for a placement in the listing's order: the placement's skills as labeled, then the profile's bundled entries no placement folder claims. */
export interface ListingParts {
  readonly placed: readonly string[];
  readonly bundled: readonly string[];
}

/**
 * The entries the skill listing holds for `placement`, in their two groups: the placement's skills as the harness
 * lists them, then the bundled entries the profile's `text` lists, the probe's own and those named in `hidden` left
 * out (the harness hides a bundled skill with the feature it documents). The bundled names are claimed before the
 * placement's, and a placement folder named as a bundled skill takes its place (2.1.358: `init` holding
 * `custom-init` listed as `init (custom-init)` with no bundled `init`, `other` holding `simplify` listed bare beside
 * the bundled one; the skills page gives the custom skill precedence); both empty where `text` carries no listing.
 */
export function listingParts(
  text: string,
  view: View,
  placement: Placement,
  hidden: readonly string[] = [],
): ListingParts {
  const section = listingSectionOf(text);
  if (section === undefined) return { placed: [], bundled: [] };

  const bundled = entriesOf(section.lines).filter((entry) => {
    const name = nameOfEntry(entry);

    return !PROBE_SKILL_NAMES.has(name) && !hidden.includes(name);
  });
  const skills = placementSkills(view, placement);
  const folders = new Set(skills.map((skill) => skill.folder));
  const placed = labeled(skills, new Set(bundled.map(nameOfEntry))).map(entryOf);

  return { placed, bundled: bundled.filter((entry) => !folders.has(nameOfEntry(entry))) };
}

// The listing's entries as one list, the placement's first (`listingParts`).
function listingEntries(
  text: string,
  view: View,
  placement: Placement,
  hidden: readonly string[],
): string[] {
  const { placed, bundled } = listingParts(text, view, placement, hidden);

  return [...placed, ...bundled];
}

/**
 * `text`, a system turn cloned from the profile, with its skill listing recomputed for `placement`
 * (`listingEntries`), or holding `entries` where given (a continuing turn's added skills, computed once by the
 * caller); text without a listing is returned as it is.
 */
export function withSkillListing(
  text: string,
  view: View,
  placement: Placement,
  hidden: readonly string[] = [],
  entries?: readonly string[],
): string {
  const section = listingSectionOf(text);
  if (section === undefined) return text;

  const listed = entries ?? listingEntries(text, view, placement, hidden);
  const before = text.slice(0, section.start).replace(/\n\n$/, "");
  const listing = listed.length === 0 ? "" : `${SKILLS_HEADER}${SECTION_GAP}${listed.join("\n")}`;

  return [before, listing, section.after].filter((part) => part !== "").join(SECTION_GAP);
}
