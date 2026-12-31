// The placement's files as Codex renders them into the turn's blocks: the skills listing (each root as Codex walks
// it, each SKILL.md as its parser accepts it, the rows in Codex's order and checked against its budget) and the
// AGENTS.md text (the home's override or plain file, then the project documents from the repository root down to
// the workspace under Codex's byte budget). The exemplar of each injected block, read off the profile's live
// request, is the text the derivation recomputes only where the files decide.

import { type Dirent, readdirSync, statSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { uniqBy } from "es-toolkit";
import {
  type Document,
  isAlias,
  isMap,
  isScalar,
  parseDocument,
  parse as parseYaml,
  visit,
  type YAMLMap,
} from "yaml";
import type { Profile } from "../../../profile/store/records.ts";
import { type RepositoryMarker, repositoryDirectories, within } from "../../../shared/fs.ts";
import type { JsonObject, JsonValue } from "../../../shared/json.ts";
import { byUtf8Bytes, isJsonObject } from "../../../shared/json.ts";
import { claimedPath, type Placement } from "../../contract/records.ts";
import {
  injectedOpening,
  SKILLS_INSTRUCTIONS_CLOSE,
  SKILLS_INSTRUCTIONS_OPEN,
} from "../harness/blocks.ts";
import type { InjectedKind } from "../harness/records.ts";
import { isUserInstructionsText } from "../resumed/replay.ts";
import { retainsFragment } from "../resumed/updates.ts";
import { fileBytes, fileText, isAbsent } from "./files.ts";
import { checkListing, type ListingBudget } from "./listing.ts";
import type { OriginatedItem } from "./passthrough.ts";
import { resolvedPath } from "./trust.ts";

const SKILL_FILE = "SKILL.md";

const SKILL_INTERFACE = join("agents", "openai.yaml");

const SYSTEM_SKILLS = join("skills", ".system");

export const USER_SKILLS = "skills";

export const AGENTS_SKILLS = join(".agents", "skills");

const FRONTMATTER_FENCE = "---";

const MAX_SKILL_NAME = 64;

const UNNAMED_SKILL = "skill";

// A host root: six levels deep through symlinks; the system root: one level, direct children (`loader/discovery.rs`).
const HOST_WALK: Walk = { depth: 6, followLinks: true, directChildren: false };

const SYSTEM_WALK: Walk = { depth: 1, followLinks: false, directChildren: true };

// The listing's rank by scope: system, project, user roots (`render.rs`); the admin root between them is not modelled.
const SYSTEM_RANK = 0;

const REPO_RANK = 2;

const USER_RANK = 3;

// Both the home and a project directory are read for the override before the plain file (`codex-home/src/instructions`,
// `agents_md.rs`).
export const AGENTS_FILES = ["AGENTS.override.md", "AGENTS.md"];

const PROJECT_DOC_SEPARATOR = "\n\n--- project-doc ---\n\n";

const DOC_SEPARATOR = "\n\n";

const AGENTS_REPLACED =
  "These AGENTS.md instructions replace all previously provided AGENTS.md instructions.";

const AGENTS_REMOVED = "The previously provided AGENTS.md instructions no longer apply.";

const SKILLS_HEADING = "## Skills";

const ROOTS_HEADING = "### Skill roots";

const LIST_HEADING = "### Available skills";

const SKILL_ENTRY = /^- (?<name>.+?): \(file: (?<root>r\d+)\/(?<directory>.+)\/SKILL\.md\)$/;

const SKILL_ROOT = /^- `(?<alias>r\d+)` = `(?<path>.*)`$/;

/**
 * One skill as the listing names it: under the directory that holds its SKILL.md, relative to its root, and the
 * SKILL.md's path with symlinks resolved, by which Codex tells one skill reached twice.
 */
interface Skill {
  readonly name: string;
  readonly directory: string;
  readonly canonical: string;
}

/** One root of the skill roots table: its real path on this host, the path the table names it by, its rank in the listing, and the skills listed under it. */
interface SkillRoot {
  readonly path: string;
  readonly named: string;
  readonly rank: number;
  readonly skills: readonly Skill[];
}

/** How Codex walks a skill root: how many directories below it, through directory symlinks or not, and whether
 * only a SKILL.md one level down counts. */
interface Walk {
  readonly depth: number;
  readonly followLinks: boolean;
  readonly directChildren: boolean;
}

/**
 * What the model last saw of the AGENTS.md text, as Codex's own section keeps it: the snapshot's text and
 * directory; unknown when only the history holds a block; absent when it saw none.
 */
type PreviousAgents =
  | { readonly kind: "absent" }
  | { readonly kind: "unknown" }
  | { readonly kind: "known"; readonly text?: string; readonly directory?: string };

/** A `key: value` line of the frontmatter split as Codex's repair reads it. */
interface KeyedLine {
  readonly key: string;
  readonly leading: string;
  readonly scalar: string;
  readonly comment: string;
}

/** The frontmatter fields Codex's deserializer reads, each as its text. */
interface Frontmatter {
  readonly name: string;
  readonly description: string;
}

/** One directory the walk reads, with its depth below the root. */
interface Level {
  readonly directory: string;
  readonly depth: number;
  readonly entries: readonly Dirent[];
}

/** One walk in progress: the root, the walk's limits, the directories reached, and the levels still to read. */
interface Scan {
  readonly root: string;
  readonly walk: Walk;
  readonly visited: Set<string>;
  readonly queue: Level[];
}

export function textParts(item: JsonValue): string[] {
  if (!isJsonObject(item) || item.type !== "message" || !Array.isArray(item.content)) return [];

  return item.content.flatMap((part) =>
    isJsonObject(part) && typeof part.text === "string" ? [part.text] : [],
  );
}

// The live request carries the block of each kind the probe's first turn injected; it is the exemplar of the
// block's text, filled by the profile for this placement, and the derivation recomputes only what the files decide.
export function findExemplarBlock(
  profile: Profile,
  kind: Exclude<InjectedKind, "base_instructions" | "developer_instructions">,
): string | undefined {
  const opening = injectedOpening(kind);
  const input = Array.isArray(profile.request.turn.body.input)
    ? profile.request.turn.body.input
    : [];

  return input.flatMap(textParts).find((text) => text.startsWith(opening));
}

export function exemplarBlock(
  profile: Profile,
  kind: Exclude<InjectedKind, "base_instructions" | "developer_instructions">,
): string {
  const found = findExemplarBlock(profile, kind);
  if (found === undefined) {
    throw new Error(
      `the profile of ${profile.harness.name}@${profile.harness.version} holds no ${kind} block to derive from`,
    );
  }

  return found;
}

// The frontmatter is the lines between a first line `---` and the next; a file without both has none
// (`skills/src/parser.rs`).
function frontmatterOf(text: string): string | undefined {
  const [first, ...rest] = text.split(/\r?\n/);
  if (first?.trim() !== FRONTMATTER_FENCE) return undefined;

  const lines: string[] = [];
  for (const line of rest) {
    if (line.trim() === FRONTMATTER_FENCE) return lines.length === 0 ? undefined : lines.join("\n");

    lines.push(line);
  }

  return undefined;
}

function parsesAsYaml(text: string): boolean {
  try {
    parseYaml(text);
    return true;
  } catch {
    return false;
  }
}

// The scalar of a `key: value` line and the comment after it: `#` opens a comment at the start or after a space.
function splitComment(value: string): [string, string] {
  for (let index = 0; index < value.length; index += 1) {
    if (value[index] !== "#" || (index > 0 && !/\s/.test(value[index - 1] ?? ""))) continue;

    const end = value.slice(0, index).trimEnd().length;

    return [value.slice(0, end), value.slice(end)];
  }

  return [value, ""];
}

// A line split at its first colon into the key, the whitespace after the colon, the scalar without its trailing
// comment, and that comment; nothing for a line without a key, or whose colon is not followed by whitespace.
function keyedLine(line: string): KeyedLine | undefined {
  const colon = line.indexOf(":");
  if (colon === -1) return undefined;

  const key = line.slice(0, colon);
  const value = line.slice(colon + 1);
  if (key.trim() === "" || !(value === "" || /^\s/.test(value))) return undefined;

  const trimmedStart = value.trimStart();
  const [scalar, comment] = splitComment(trimmedStart);

  return {
    key,
    leading: value.slice(0, value.length - trimmedStart.length),
    scalar: scalar.trimEnd(),
    comment,
  };
}

// Whether the repair quotes a scalar: one that holds `: ` or opens like a flow value without being one; a quoted
// one is left.
function needsQuoting(scalar: string): boolean {
  const first = scalar[0];
  if (first === undefined || first === "'" || first === '"') return false;

  return /:\s/.test(scalar) || ("[{@`".includes(first) && !parsesAsYaml(scalar));
}

// Codex's repair of frontmatter its deserializer refuses: a scalar at any indentation that needs quoting is
// quoted, lines inside a block scalar are left; a text the repair does not change stays refused.
function repairedFrontmatter(frontmatter: string): string | undefined {
  let changed = false;
  let blockIndent: number | undefined;
  const lines = frontmatter.split("\n").map((line) => {
    const indent = line.length - line.trimStart().length;
    if (blockIndent !== undefined && (line.trim() === "" || indent > blockIndent)) return line;

    blockIndent = undefined;
    const keyed = keyedLine(line);
    if (keyed === undefined) return line;
    if (keyed.scalar[0] === "|" || keyed.scalar[0] === ">") {
      blockIndent = indent;
      return line;
    }
    if (!needsQuoting(keyed.scalar)) return line;

    changed = true;

    return `${keyed.key}:${keyed.leading}'${keyed.scalar.replaceAll("'", "''")}'${keyed.comment}`;
  });

  return changed ? lines.join("\n") : undefined;
}

// Codex's deserializer fails on an alias to no anchor anywhere in the text; the yaml library parses one without
// an error and resolves it to nothing, which would pass for an absent field.
function hasUnresolvedAlias(document: Document): boolean {
  let found = false;
  visit(document, {
    Alias: (_key, node) => {
      if (node.resolve(document) !== undefined) return undefined;

      found = true;
      return visit.BREAK;
    },
  });

  return found;
}

// A field's node, an alias followed to its anchor, as the deserializer reads it; absent is `undefined`.
function fieldNode(holder: Document | YAMLMap, key: string, document: Document): unknown {
  const node: unknown = holder.get(key, true);

  return isAlias(node) ? node.resolve(document) : node;
}

// A string field as Codex's deserializer reads it: a quoted scalar's value, a plain scalar's own text (`007`
// stays `007`), nothing for a null, absent, or empty field; a mapping or a sequence is no string.
function scalarText(node: unknown): string | undefined {
  if (node === undefined) return "";
  if (!isScalar(node)) return undefined;
  if (node.value === null) return "";
  if (typeof node.value === "string") return node.value;

  return node.type === "PLAIN" ? (node.source ?? String(node.value)) : String(node.value);
}

// A field as one line: its words joined by one space.
function singleLine(text: string): string {
  return text.split(/\s+/).filter(Boolean).join(" ");
}

// Codex reads `metadata` into a mapping with an optional `short-description` string; the key may be absent, but
// any other shape, a null among them, is a parse error, so the skill is refused.
function metadataFits(document: Document): boolean {
  const metadata = fieldNode(document, "metadata", document);
  if (metadata === undefined) return true;
  if (!isMap(metadata)) return false;

  return scalarText(fieldNode(metadata, "short-description", document)) !== undefined;
}

// The fields as Codex's deserializer reads them: nothing when YAML refuses the text, an alias has no anchor, the
// top level is no mapping, a field is no string, or `metadata` is no mapping with an optional `short-description`
// string.
function deserialized(frontmatter: string): Frontmatter | undefined {
  const document = parseDocument(frontmatter);
  if (document.errors.length > 0 || !isMap(document.contents) || hasUnresolvedAlias(document)) {
    return undefined;
  }

  const name = scalarText(fieldNode(document, "name", document));
  const description = scalarText(fieldNode(document, "description", document));
  if (name === undefined || description === undefined || !metadataFits(document)) return undefined;

  return { name, description };
}

// The fields as written, else after the repair: Codex repairs whenever deserializing the text fails, for any
// reason, and keeps the file only when the repaired text deserializes.
function parsedFrontmatter(frontmatter: string): Frontmatter | undefined {
  const asWritten = deserialized(frontmatter);
  if (asWritten !== undefined) return asWritten;

  const repaired = repairedFrontmatter(frontmatter);

  return repaired === undefined ? undefined : deserialized(repaired);
}

// A SKILL.md as Codex's parser accepts it (`skills/src/parser.rs`): frontmatter present and deserializable (after
// the repair), a non-empty description, a name of at most 64 characters (code points) that falls back to the
// directory's name; anything else is no skill.
function skillOf(
  text: string,
  directory: string,
  fallback: string,
): Omit<Skill, "canonical"> | undefined {
  const frontmatter = frontmatterOf(text);
  const fields = frontmatter === undefined ? undefined : parsedFrontmatter(frontmatter);
  if (fields === undefined || singleLine(fields.description) === "") return undefined;

  const name = singleLine(fields.name) === "" ? fallback : singleLine(fields.name);

  return [...name].length > MAX_SKILL_NAME ? undefined : { name, directory };
}

// A skill is listed unless its interface file turns implicit invocation off, which is how Codex hides three of
// the skills it installs under the system root; an interface file YAML refuses hides nothing, as measured.
function listed(directory: string): boolean {
  const text = fileText(join(directory, SKILL_INTERFACE));
  if (text === undefined) return true;

  let parsed: unknown;
  try {
    parsed = parseYaml(text);
  } catch {
    return true;
  }
  const policy = isJsonObject(parsed) && isJsonObject(parsed.policy) ? parsed.policy : undefined;

  return policy?.allow_implicit_invocation !== false;
}

// What a directory entry is to the walk: a directory, through a symlink when the walk follows them, or a file
// that is no symlink; anything else (a file symlink, a socket, a dangling link) is passed over.
function entryKind(
  entry: Dirent,
  path: string,
  followLinks: boolean,
): "directory" | "file" | undefined {
  if (entry.isSymbolicLink()) {
    const target = followLinks ? statSync(path, { throwIfNoEntry: false }) : undefined;

    return target?.isDirectory() ? "directory" : undefined;
  }
  if (entry.isDirectory()) return "directory";

  return entry.isFile() ? "file" : undefined;
}

// A directory's entries in byte order of their names, the order the walk reads them in.
function sortedEntries(directory: string): Dirent[] {
  return readdirSync(directory, { withFileTypes: true }).toSorted((a, b) =>
    byUtf8Bytes(a.name, b.name),
  );
}

// The level the walk enters through a directory entry: nothing for one past the walk's depth, a hidden one, one
// reached before (through a symlink), or one the walk cannot read (a warning on Codex's side).
function entered(scan: Scan, path: string, name: string, depth: number): Level | undefined {
  if (depth >= scan.walk.depth || name.startsWith(".")) return undefined;

  const identity = scan.walk.followLinks ? resolvedPath(path) : path;
  if (identity === undefined || scan.visited.has(identity)) return undefined;

  scan.visited.add(identity);
  try {
    return { directory: path, depth: depth + 1, entries: sortedEntries(path) };
  } catch {
    // Codex logs the directory as a scan warning and goes on, so the listing omits it.
    return undefined;
  }
}

// The skill directories one level holds, relative to the root, its directories queued for the levels below.
function skillsAt(scan: Scan, level: Level): string[] {
  const found: string[] = [];
  for (const entry of level.entries) {
    const path = join(level.directory, entry.name);
    const kind = entryKind(entry, path, scan.walk.followLinks);
    if (
      kind === "file" &&
      entry.name === SKILL_FILE &&
      (!scan.walk.directChildren || level.depth === 1)
    ) {
      found.push(relative(scan.root, level.directory));
    }
    const next = kind === "directory" ? entered(scan, path, entry.name, level.depth) : undefined;
    if (next !== undefined) scan.queue.push(next);
  }

  return found;
}

// The directories under a root that hold a SKILL.md, relative to the root, as Codex's walk finds them
// (`loader/discovery.rs`, the walk in `exec-server`): breadth first to the walk's depth, a hidden directory
// listed but not entered, a directory reached once; under a direct-children walk only a SKILL.md one level down
// counts. Nothing at all for a root that is not a directory.
function skillDirectories(root: string, walk: Walk): string[] | undefined {
  let entries: Dirent[];
  try {
    entries = sortedEntries(root);
  } catch (error) {
    if (isAbsent(error)) return undefined;

    throw error;
  }

  const scan: Scan = {
    root,
    walk,
    visited: new Set([root]),
    queue: [{ directory: root, depth: 0, entries }],
  };
  const found: string[] = [];
  for (let level = scan.queue.shift(); level !== undefined; level = scan.queue.shift()) {
    found.push(...skillsAt(scan, level));
  }

  return found;
}

// The skills a canonical root lists, each named by its SKILL.md's resolved directory as one line when its
// frontmatter names none (Codex canonicalizes the path before naming, and a nameless directory gives `skill`);
// nothing at all for a root that is not a directory.
function skillsUnder(root: string, walk: Walk): Skill[] | undefined {
  return skillDirectories(root, walk)?.flatMap((directory) => {
    const absolute = join(root, directory);
    const file = join(absolute, SKILL_FILE);
    const canonical = resolvedPath(file) ?? file;
    const text = fileText(file);
    const fallback = singleLine(basename(dirname(canonical))) || UNNAMED_SKILL;
    const skill = text === undefined ? undefined : skillOf(text, directory, fallback);

    return skill !== undefined && listed(absolute) ? [{ ...skill, canonical }] : [];
  });
}

// The system root's entries as the exemplar lists them, for a home Codex has not run in yet: it installs those
// skills on its first run, so a derivation for such a home lists what the probe's run installed.
function exemplarSystemSkills(exemplar: string): Skill[] {
  const lines = exemplar.split("\n");
  const systemAlias = lines
    .map((line) => SKILL_ROOT.exec(line)?.groups)
    .find((root) => root?.path?.endsWith(`/${SYSTEM_SKILLS}`) === true)?.alias;

  return lines.flatMap((line): Skill[] => {
    const entry = SKILL_ENTRY.exec(line)?.groups;
    const { name, directory, root } = entry ?? {};
    if (name === undefined || directory === undefined || root !== systemAlias) return [];

    return [{ name, directory, canonical: "" }];
  });
}

// Codex's roots in its order (`host_roots.rs`), each with its symlinks resolved as Codex canonicalizes it: the
// home's own `skills`, the OS home's `.agents/skills` (by HOME, not CODEX_HOME: measured with the two apart), the
// system root it installs under the home, then `.agents/skills` from the project root down to the workspace, each
// path once; a skill reached under two roots is listed under the first (`host_merge.rs`), and a root with no skill
// to list has no alias. The system root of a home Codex has not run in lists what it installs on its first run.
function skillRoots(
  placement: Placement,
  exemplar: string,
  markers: readonly string[],
): SkillRoot[] {
  const canonical = (configured: string): string => resolvedPath(configured) ?? configured;
  const host = (path: string, rank: number, named = path): SkillRoot => ({
    path,
    named,
    rank,
    skills: skillsUnder(path, HOST_WALK) ?? [],
  });
  // A repository root is named as the harness names it at the workspace: the tree is laid with a copy of what a
  // link out of it reaches, so a root the link leads out of the tree is named by its own spelling under it.
  const repository = (directory: string): SkillRoot => {
    const configured = join(directory, AGENTS_SKILLS);
    const real = canonical(configured);
    const spelled = within(placement.tree, real) ? real : configured;

    return host(real, REPO_RANK, claimedPath(placement, spelled));
  };
  const system = canonical(join(placement.home, SYSTEM_SKILLS));
  const roots: SkillRoot[] = [
    host(canonical(join(placement.home, USER_SKILLS)), USER_RANK),
    host(canonical(join(placement.osHome, AGENTS_SKILLS)), USER_RANK),
    {
      path: system,
      named: system,
      rank: SYSTEM_RANK,
      skills: skillsUnder(system, SYSTEM_WALK) ?? exemplarSystemSkills(exemplar),
    },
    ...repositoryDirectories(placement.tree, rootMarkersOf(markers)).map(repository),
  ];
  const seen = new Set<string>();
  const once = uniqBy(roots, (root) => root.path).map((root) => ({
    ...root,
    skills: root.skills.filter((skill) => {
      if (skill.canonical !== "" && seen.has(skill.canonical)) return false;

      seen.add(skill.canonical);
      return true;
    }),
  }));

  return once.filter((root) => root.skills.length > 0);
}

/** What bounds the skills listing beside the files: Codex's token budget for it, and the project's trust. */
interface ListingBounds {
  /** The token budget, from `skillsBudget`. */
  readonly budget: ListingBudget;

  /** Whether the `projects` table marks the project untrusted, and the path of the config.toml that does. */
  readonly untrusted: boolean;
  readonly path: string;

  /** The project root markers, from `rootMarkers`. */
  readonly markers: readonly string[];
}

/**
 * The skills block for a placement: the exemplar's prose, the roots from the files in their order, the entries in
 * Codex's order (`render.rs` in the source): the system root's, the project roots', the user roots', by name
 * within a rank, by the SKILL.md's resolved path within a name; the listing checked against Codex's budget. An
 * untrusted project with a skill under its own root refuses by name: the source gates no skill root by trust, and
 * the fence cannot place the claimed path to measure it.
 */
export function skillsBlock(profile: Profile, placement: Placement, bounds: ListingBounds): string {
  const exemplar = exemplarBlock(profile, "skills_instructions");
  const lines = exemplar.split("\n");
  const intro = lines[lines.indexOf(SKILLS_HEADING) + 1];
  if (intro === undefined)
    throw new Error("the profile's skills block has no line after its heading");

  const roots = skillRoots(placement, exemplar, bounds.markers);
  const repository = roots.find((root) => root.rank === REPO_RANK);
  if (bounds.untrusted && repository !== undefined) {
    throw new Error(
      `${bounds.path} marks the project untrusted and ${repository.named} holds ${repository.skills.length} skill(s); whether Codex lists an untrusted project's skills is unmeasured, so trust the project or run Codex itself`,
    );
  }

  const entries = roots
    .flatMap((root, index) =>
      root.skills.map((skill) => {
        const file = skill.directory === "" ? SKILL_FILE : `${skill.directory}/${SKILL_FILE}`;

        return {
          rank: root.rank,
          name: skill.name,
          canonical: skill.canonical,
          aliased: `- ${skill.name}: (file: r${index}/${file})`,
          absolute: `- ${skill.name}: (file: ${root.named}/${file})`,
        };
      }),
    )
    .toSorted(
      (a, b) =>
        a.rank - b.rank || byUtf8Bytes(a.name, b.name) || byUtf8Bytes(a.canonical, b.canonical),
    );
  const table = roots.map((root, index) => `- \`r${index}\` = \`${root.named}\``);
  checkListing(intro, table, entries, bounds.budget);
  const body = [
    SKILLS_HEADING,
    intro,
    ROOTS_HEADING,
    ...table,
    LIST_HEADING,
    ...entries.map((entry) => entry.aliased),
  ];

  return `${SKILLS_INSTRUCTIONS_OPEN}\n${body.join("\n")}\n${SKILLS_INSTRUCTIONS_CLOSE}`;
}

// The first candidate name in a directory that is a regular file, as Codex selects a project document; a name
// that is absent or not a regular file is passed over, any other failure to look is raised.
function regularFile(directory: string, names: readonly string[]): string | undefined {
  for (const name of names) {
    const path = join(directory, name);
    try {
      if (statSync(path).isFile()) return path;
    } catch (error) {
      if (!isAbsent(error)) throw error;
    }
  }

  return undefined;
}

// Codex's root markers (`project_root_markers`) are entry names: a directory holding one, as a file or a directory,
// is the project root.
function rootMarkersOf(names: readonly string[]): RepositoryMarker[] {
  return names.map((name) => ({ name }));
}

// The project documents from the project root down to the workspace, the first candidate file of each directory,
// under the home's byte budget (`project_doc_max_bytes`, `agents_md.rs`), shared root first: a document past the
// remainder is cut at the byte (a cut character reads as U+FFFD, as Codex's lossy decode has it), and nothing is
// read once the budget is spent, a budget of zero reading none. The budget is a `usize`, so it stays a bigint
// until a document's own length bounds it.
function projectDocuments(workspace: string, budget: bigint, markers: readonly string[]): string[] {
  const documents: string[] = [];
  let remaining = budget;
  for (const directory of repositoryDirectories(workspace, rootMarkersOf(markers))) {
    if (remaining === 0n) break;

    const path = regularFile(directory, AGENTS_FILES);
    const bytes = path === undefined ? undefined : fileBytes(path);
    if (bytes === undefined) continue;

    const kept = bytes.subarray(0, remaining < bytes.length ? Number(remaining) : bytes.length);
    const text = kept.toString("utf8");
    if (text.trim() === "") continue;

    documents.push(text);
    remaining -= BigInt(kept.length);
  }

  return documents;
}

/** The AGENTS.md text a placement gives, and whether a project document is in it, which decides the block's heading. */
interface AgentsText {
  readonly text: string;
  readonly project: boolean;
}

// The home's instructions: the first of the override and the plain file that is a regular file with text left
// after a trim (`CodexHomeUserInstructionsProvider`); a blank one is passed over for the next.
function homeInstructions(home: string): string | undefined {
  for (const name of AGENTS_FILES) {
    const trimmed = fileText(join(home, name))?.trim();
    if (trimmed !== undefined && trimmed !== "") return trimmed;
  }

  return undefined;
}

// The home's instructions, then the project documents, the first of which the project-doc marker introduces;
// nothing for a placement without any.
function agentsText(
  placement: Placement,
  budget: bigint,
  markers: readonly string[],
): AgentsText | undefined {
  const documents = projectDocuments(placement.tree, budget, markers);
  let text = homeInstructions(placement.home);
  for (const [index, document] of documents.entries()) {
    if (text === undefined) {
      text = document;
      continue;
    }

    text += (index === 0 ? PROJECT_DOC_SEPARATOR : DOC_SEPARATOR) + document;
  }

  return text === undefined ? undefined : { text, project: documents.length > 0 };
}

// The block names the workspace while it carries instructions; the removal notice names none.
function agentsBlock(directory: string | undefined, text: string): string {
  const header =
    directory === undefined
      ? injectedOpening("agents_md")
      : `${injectedOpening("agents_md")} for ${directory}`;

  return `${header}\n\n<INSTRUCTIONS>\n${text}\n</INSTRUCTIONS>`;
}

// Codex keeps what the model last saw of the AGENTS.md text: the snapshot in the world state; without one, a
// block in the history means it saw some text it can no longer compare, and nothing means it saw none. A window
// Codex opens anew behind a written compaction saw none (measured: no notice, the history's block notwithstanding).
export function previousAgents(
  history: readonly OriginatedItem[],
  stored: JsonObject | undefined,
  opened: boolean,
): PreviousAgents {
  if (opened) return { kind: "absent" };

  const snapshot = stored?.agents_md;
  if (isJsonObject(snapshot)) {
    return {
      kind: "known",
      ...(typeof snapshot.text === "string" ? { text: snapshot.text } : {}),
      ...(typeof snapshot.directory === "string" ? { directory: snapshot.directory } : {}),
    };
  }

  return {
    kind: retainsFragment(history, "user", isUserInstructionsText) ? "unknown" : "absent",
  };
}

/** The AGENTS.md section's render for a turn: nothing, the text loaded (first or replaced), or the removal notice. */
export type AgentsDelta =
  | { readonly kind: "none" }
  | { readonly kind: "loaded"; readonly block: string }
  | { readonly kind: "removed"; readonly block: string };

// The AGENTS.md block Codex sends (`world_state/agents_md.rs`): none while the text and its directory stand; the
// text, announced as a replacement when the model had seen another; the removal notice when it had seen text and
// there is none. The heading names the workspace only when a project document is in the text
// (`single_project_cwd`); the home's instructions alone name none.
export function agentsDelta(
  previous: PreviousAgents,
  placement: Placement,
  budget: bigint,
  markers: readonly string[],
): AgentsDelta {
  const agents = agentsText(placement, budget, markers);
  const directory = agents?.project === true ? placement.workspace : undefined;
  if (
    previous.kind === "known" &&
    previous.text === agents?.text &&
    previous.directory === directory
  ) {
    return { kind: "none" };
  }

  const sawText =
    previous.kind === "unknown" || (previous.kind === "known" && previous.text !== undefined);
  if (agents === undefined) {
    return sawText
      ? { kind: "removed", block: agentsBlock(undefined, AGENTS_REMOVED) }
      : { kind: "none" };
  }

  const text = sawText ? `${AGENTS_REPLACED}\n\n${agents.text}` : agents.text;

  return { kind: "loaded", block: agentsBlock(directory, text) };
}
