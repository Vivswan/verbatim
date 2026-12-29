// The skill listing Claude Code puts in its system turn, computed from the placement as the harness computes it:
// the skills under the config directory first, then the workspace's, each named by its SKILL.md frontmatter (or
// its folder) with the description beside it, then the skills the binary itself bundles. The bundled entries are
// the ones in the profile's cloned listing that no probe suite placed, since those are the version's own.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import type { Placement } from "../../contract/records.ts";
import { probe } from "../launch/probe.ts";

/** The personal skills directory under the config directory. */
export const CONFIG_SKILLS_DIR = "skills";

const WORKSPACE_SKILLS_DIR = join(".claude", "skills");
const SKILL_FILE = "SKILL.md";
const FRONTMATTER = /^---\r?\n(?:([\s\S]*?)\r?\n)?---(?:\r?\n|$)/;
const HEADER = "The following skills are available for use with the Skill tool:";
const ENTRY_PREFIX = "- ";
const SECTION_GAP = "\n\n";
const DISABLE_MODEL_INVOCATION = "disable-model-invocation";
const WHEN_TO_USE = "when_to_use";
const SET_WORDS = new Set(["true", "yes", "on", "1"]);
const DESCRIPTION_CAP = 1536;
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

// Malformed frontmatter loads the skill with no fields and no description, as the harness does; it never stops
// the listing. Undefined says malformed; an empty record says well-formed with nothing in it.
function fieldsOf(frontmatter: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = parse(frontmatter);

    return typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : {};
  } catch {
    return undefined;
  }
}

// The page's boolean forms; YAML 1.2, which the parser speaks, reads only true and false as booleans.
function isSet(value: unknown): boolean {
  if (value === true || value === 1) return true;

  return typeof value === "string" && SET_WORDS.has(value.toLowerCase());
}

function firstLine(body: string): string {
  return (
    body
      .split("\n")
      .find((line) => line.trim() !== "")
      ?.trim() ?? ""
  );
}

/**
 * The skill a SKILL.md text declares: frontmatter `name` or `fallback`, frontmatter `description` or the first
 * non-empty line of the body, as the harness reads them; unlisted where `disable-model-invocation` is set.
 */
export function skillOfText(text: string, fallback: string): Skill {
  const match = FRONTMATTER.exec(text);
  const fields = match === null ? {} : fieldsOf(match[1] ?? "");
  if (fields === undefined) return { name: fallback, description: "", listed: true };

  const body = match === null ? text : text.slice(match[0].length);
  const name = typeof fields.name === "string" ? fields.name : fallback;
  const own = typeof fields.description === "string" ? fields.description : firstLine(body);
  const when = typeof fields[WHEN_TO_USE] === "string" ? fields[WHEN_TO_USE] : undefined;
  const description = [own, when].filter((text) => text !== undefined && text !== "").join(" ");

  return { name, description, listed: !isSet(fields[DISABLE_MODEL_INVOCATION]) };
}

// The folders the skills page says do not load as skills: `synced`, in any case, and the reserved `anthropic-skills`.
function isReservedFolder(name: string): boolean {
  return (
    name.toLowerCase() === SYNCED_FOLDER ||
    name === RESERVED_FOLDER ||
    name.startsWith(`${RESERVED_FOLDER}:`)
  );
}

function skillsIn(root: string): Skill[] {
  if (!existsSync(root)) return [];

  const skills: Skill[] = [];
  for (const name of readdirSync(root).sort()) {
    const file = join(root, name, SKILL_FILE);
    if (isReservedFolder(name)) continue;
    if (statSync(join(root, name), { throwIfNoEntry: false })?.isDirectory() !== true) continue;
    if (!existsSync(file)) continue;

    const skill = skillOfText(readFileSync(file, "utf8"), name);
    if (skill.listed) skills.push(skill);
  }

  return skills;
}

/** The skills the placement holds as the harness lists them: the config directory's, then the workspace's, each in folder-name order. */
export function placementSkills(placement: Placement): Skill[] {
  return [
    ...skillsIn(join(placement.home, CONFIG_SKILLS_DIR)),
    ...skillsIn(join(placement.workspace, WORKSPACE_SKILLS_DIR)),
  ];
}

// The listing cuts the combined description at the page's cap and shows angle brackets as entities.
function entryOf(skill: Skill): string {
  const shown = skill.description
    .slice(0, DESCRIPTION_CAP)
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");

  return `${ENTRY_PREFIX}${skill.name}: ${shown}`;
}

function nameOfEntry(line: string): string {
  const colon = line.indexOf(":");

  return line.slice(ENTRY_PREFIX.length, colon === -1 ? undefined : colon);
}

function probeSkillNames(): Set<string> {
  const names = new Set<string>();
  const placement: Placement = { home: "", osHome: "", workspace: "" };
  for (const suite of probe) {
    for (const file of suite.files(placement)) {
      if (!file.path.endsWith(SKILL_FILE)) continue;

      const folder = file.path.split("/").at(-2) ?? "";
      names.add(skillOfText(file.text, folder).name);
    }
  }

  return names;
}

// An entry runs from its dash to the next dash: a description over several lines stays with its skill.
function entriesOf(lines: readonly string[]): string[] {
  const entries: string[] = [];
  for (const line of lines) {
    if (line.startsWith(ENTRY_PREFIX) || entries.length === 0) entries.push(line);
    else entries[entries.length - 1] += `\n${line}`;
  }

  return entries;
}

/**
 * `text`, a system turn cloned from the profile, with its skill listing recomputed for `placement`; text without a
 * listing is returned as it is.
 */
export function withSkillListing(text: string, placement: Placement): string {
  const start = text.indexOf(HEADER);
  if (start === -1) return text;

  const body = start + HEADER.length + SECTION_GAP.length;
  const lines = text.slice(body).split("\n");
  const count = lines.indexOf("");
  const section = count === -1 ? lines : lines.slice(0, count);
  const after = count === -1 ? "" : lines.slice(count + 1).join("\n");
  const bundled = entriesOf(section).filter((entry) => !PROBE_SKILL_NAMES.has(nameOfEntry(entry)));
  const entries = [...placementSkills(placement).map(entryOf), ...bundled];
  const before = text.slice(0, start).replace(/\n\n$/, "");
  const listing = entries.length === 0 ? "" : `${HEADER}${SECTION_GAP}${entries.join("\n")}`;

  return [before, listing, after].filter((part) => part !== "").join(SECTION_GAP);
}
