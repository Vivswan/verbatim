// The next-turn request codex-cli 0.179.0 sends on resume, derived without the binary. The profile's live
// request for that kind of turn is the base: its params and tools stay, and Codex sends no `instructions`, its
// base instructions being the first developer item. `input` is recomputed: the base item, rebuilt with the id
// Codex derives from the thread id and the text, then the rollout's items in file order (a compaction putting
// its replacement history in place of all before it), then what Codex injects at the turn because the world
// differs from the rollout's last `world_state` (the skills listing and the permissions as one developer item,
// the AGENTS.md text and the environment as one user item, each block only where its state changed, every block
// where the rollout kept no state), then the turn item with this turn's text. A compact turn is one more resumed
// turn under a fixed text, the compaction request only once the context Codex last counted reached its limit,
// else the plain turn. The ids Codex mints at the turn
// (the injected items', the turn item's, the turn's own in `client_metadata`) are UUIDv7, random on its side too:
// the build names them as the harness's own variation and the comparison lets the grammar below settle them;
// everything else follows a rule here.

import { randomUUID } from "node:crypto";
import { type Dirent, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { parse as parseToml, TomlError } from "smol-toml";
import { v5, v7 } from "uuid";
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
import { modelOf, rootTrajectory, stepIdAt } from "../../../atif/document/model.ts";
import type { Step, TrajectoryWithSteps } from "../../../atif/document/records.ts";
import { spanNamer, type UnstableRule } from "../../../profile/measure/unstable.ts";
import type { Profile, SlotName, SlotSite, SlotValues } from "../../../profile/store/records.ts";
import { openaiResponses } from "../../../request/openai-responses.ts";
import {
  type Origin,
  type PartOrigin,
  type Request,
  withOrigins,
} from "../../../request/records.ts";
import { repositoryDirectories, within } from "../../../shared/fs.ts";
import type { JsonObject, JsonValue } from "../../../shared/json.ts";
import { isJsonObject, parsedObject } from "../../../shared/json.ts";
import {
  claimedPath,
  type HomePath,
  type Placement,
  type SessionDocument,
  type Turn,
} from "../../contract/records.ts";
import { BASE_INSTRUCTIONS, injectedOpening } from "../harness/blocks.ts";
import {
  AUTO_COMPACT_TOKEN_LIMIT,
  COMPACTION_TURN_TEXT,
  type CompactionExtension,
  type InjectedKind,
  PASSTHROUGH_KEY,
  type StepExtension,
} from "../harness/records.ts";
import { admittedBase, baseInstructionsOf } from "../session/assignments.ts";
import { type BuiltItem, exemplarOf, ItemBuilder, retainedAcross } from "../store/items.ts";
import { injectedKinds } from "../store/plan.ts";
import { extensionOf, keptExtension, threadIdOf, usageOf } from "../store/util.ts";

// What Codex mints anew at every turn, told from what it derives: the turn's id, the injected items' ids, and a new
// context window's id are UUIDv7 (`thread-context-ids`), where the base item's and the thread's are v5; the turn's
// start rides as a millisecond count inside the turn metadata string.
const UNSTABLE_RULES: readonly UnstableRule[] = [
  {
    pattern:
      /(?<![0-9a-f])[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}(?![0-9a-f])/g,
    kind: "minted-id",
  },
  { pattern: /(?<="turn_started_at_unix_ms":)\d+/g, kind: "turn-start" },
];
const MESSAGE_ID = "msg";

// The item kinds that name a call by `call_id`: the call itself and its output, in both of Codex's tool shapes.
const CALL_ITEM_TYPES: ReadonlySet<string> = new Set([
  "function_call",
  "custom_tool_call",
  "function_call_output",
  "custom_tool_call_output",
]);

// The OID namespace under which Codex derives the ids of the items it rebuilds on every request (`thread-context-ids`).
const NAMESPACE_OID = "6ba7b812-9dad-11d1-80b4-00c04fd430c8";

const SKILL_FILE = "SKILL.md";
const SKILL_INTERFACE = join("agents", "openai.yaml");
const SYSTEM_SKILLS = join("skills", ".system");
const USER_SKILLS = "skills";
const AGENTS_SKILLS = join(".agents", "skills");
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
const AGENTS_FILES = ["AGENTS.override.md", "AGENTS.md"];

// Codex's default `project_doc_max_bytes`, shared root first and cut at the byte (`agents_md.rs`).
const PROJECT_DOC_BUDGET = 32_768;

const PROJECT_DOC_SEPARATOR = "\n\n--- project-doc ---\n\n";
const DOC_SEPARATOR = "\n\n";
const AGENTS_REPLACED =
  "These AGENTS.md instructions replace all previously provided AGENTS.md instructions.";
const AGENTS_REMOVED = "The previously provided AGENTS.md instructions no longer apply.";
const INSTALLATION_FILE = "installation_id";
const CONFIG_FILE = "config.toml";
const TOKEN_COUNT = "token_count";

// The key at the top level of config.toml, as the launcher writes it; a profile's or a project's layer is not read.
const AUTO_COMPACT_KEY = "model_auto_compact_token_limit";
const SKILLS_HEADING = "## Skills";
const ROOTS_HEADING = "### Skill roots";
const LIST_HEADING = "### Available skills";
const SKILLS_OPEN = injectedOpening("skills_instructions");
const SKILLS_CLOSE = "</skills_instructions>";
const SKILL_ENTRY = /^- (?<name>.+?): \(file: (?<root>r\d+)\/(?<directory>.+)\/SKILL\.md\)$/;
const SKILL_ROOT = /^- `(?<alias>r\d+)` = `(?<path>.*)`$/;

// What re-sends the environment block (`environment.rs`): the cwd and the shell under the local environment, the
// date and the zone at the top.
const ENVIRONMENT_TRIGGERS = ["cwd", "shell", "current_date", "timezone"];

const TURN_METADATA = "x-codex-turn-metadata";
const WINDOW_KEY = "x-codex-window-id";
const INSTALLATION_KEY = "x-codex-installation-id";
const THREAD_KEYS = ["thread_id", "session_id"];
const TURN_KEYS = ["turn_id", "root_turn_id"];

// Absent, or a directory where a file is read: Codex lists no skill for a SKILL.md that is a directory.
const ABSENT_CODES: ReadonlySet<string> = new Set(["ENOENT", "ENOTDIR", "EISDIR"]);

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

/** One block Codex injects at a turn: its text and its kind. */
interface Block {
  readonly kind: InjectedKind;
  readonly text: string;
}

/** The blocks Codex injects at a turn: the developer sections, the AGENTS.md block and whether it is the removal notice, the environment block, and whether the rollout kept no world at all. */
interface Delta {
  readonly developer: readonly Block[];
  readonly agents: Block | undefined;
  readonly removal: boolean;
  readonly environment: Block | undefined;
  readonly initial: boolean;
}

/** An item of the request with what it was rendered from and, at each part's index, the origin a part of its message has of its own. */
interface OriginatedItem {
  readonly item: JsonObject;
  readonly origin: Origin;
  readonly parts: readonly (Origin | undefined)[];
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

function isAbsent(error: unknown): boolean {
  return ABSENT_CODES.has(String((error as NodeJS.ErrnoException).code));
}

// A file that is not there is nothing; any other failure to read it is raised, as Codex raises it.
function fileBytes(path: string): Buffer | undefined {
  try {
    return readFileSync(path);
  } catch (error) {
    if (isAbsent(error)) return undefined;

    throw error;
  }
}

function fileText(path: string): string | undefined {
  return fileBytes(path)?.toString("utf8");
}

function tagValue(text: string, tag: string): string | undefined {
  return new RegExp(`<${tag}>(?<value>[\\s\\S]*?)</${tag}>`).exec(text)?.groups?.value;
}

function textParts(item: JsonValue): string[] {
  if (!isJsonObject(item) || item.type !== "message" || !Array.isArray(item.content)) return [];

  return item.content.flatMap((part) =>
    isJsonObject(part) && typeof part.text === "string" ? [part.text] : [],
  );
}

// The live request carries the block of each kind the probe's first turn injected; it is the exemplar of the
// block's text, filled by the profile for this placement, and the derivation recomputes only what the files decide.
function exemplarBlock(profile: Profile, kind: Exclude<InjectedKind, "base_instructions">): string {
  const opening = injectedOpening(kind);
  const input = Array.isArray(profile.request.turn.input) ? profile.request.turn.input : [];
  const found = input.flatMap(textParts).find((text) => text.startsWith(opening));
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

// UTF-8 byte order, as Codex compares the names and the paths.
function byBytes(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a), Buffer.from(b));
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

// A path with its symlinks resolved, nothing when it cannot be resolved (the walk passes such a directory over).
function resolvedPath(path: string): string | undefined {
  try {
    return realpathSync(path);
  } catch {
    return undefined;
  }
}

// A directory's entries in byte order of their names, the order the walk reads them in.
function sortedEntries(directory: string): Dirent[] {
  return readdirSync(directory, { withFileTypes: true }).toSorted((a, b) =>
    byBytes(a.name, b.name),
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
function skillRoots(placement: Placement, exemplar: string): SkillRoot[] {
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
    ...repositoryDirectories(placement.tree).map(repository),
  ];
  const seen = new Set<string>();
  const once = roots
    .filter((root, index) => roots.findIndex((other) => other.path === root.path) === index)
    .map((root) => ({
      ...root,
      skills: root.skills.filter((skill) => {
        if (skill.canonical !== "" && seen.has(skill.canonical)) return false;

        seen.add(skill.canonical);
        return true;
      }),
    }));

  return once.filter((root) => root.skills.length > 0);
}

/**
 * The skills block for a placement: the exemplar's prose, the roots from the files in their order, the entries in
 * Codex's order (`render.rs` in the source): the system root's, the project roots', the user roots', by name
 * within a rank, by the SKILL.md's resolved path within a name.
 */
function skillsBlock(profile: Profile, placement: Placement): string {
  const exemplar = exemplarBlock(profile, "skills_instructions");
  const lines = exemplar.split("\n");
  const intro = lines[lines.indexOf(SKILLS_HEADING) + 1];
  if (intro === undefined)
    throw new Error("the profile's skills block has no line after its heading");

  const roots = skillRoots(placement, exemplar);
  const entries = roots
    .flatMap((root, index) =>
      root.skills.map((skill) => {
        const file = skill.directory === "" ? SKILL_FILE : `${skill.directory}/${SKILL_FILE}`;

        return {
          rank: root.rank,
          name: skill.name,
          canonical: skill.canonical,
          line: `- ${skill.name}: (file: r${index}/${file})`,
        };
      }),
    )
    .toSorted(
      (a, b) => a.rank - b.rank || byBytes(a.name, b.name) || byBytes(a.canonical, b.canonical),
    );
  const body = [
    SKILLS_HEADING,
    intro,
    ROOTS_HEADING,
    ...roots.map((root, index) => `- \`r${index}\` = \`${root.named}\``),
    LIST_HEADING,
    ...entries.map((entry) => entry.line),
  ];

  return `${SKILLS_OPEN}\n${body.join("\n")}\n${SKILLS_CLOSE}`;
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

// The project documents from the project root down to the workspace, the first candidate file of each directory,
// under one byte budget: a document past the remainder is cut at the byte (a cut character reads as U+FFFD, as
// Codex's lossy decode has it), and nothing is read once the budget is spent.
function projectDocuments(workspace: string): string[] {
  const documents: string[] = [];
  let remaining = PROJECT_DOC_BUDGET;
  for (const directory of repositoryDirectories(workspace)) {
    if (remaining === 0) break;

    const path = regularFile(directory, AGENTS_FILES);
    const bytes = path === undefined ? undefined : fileBytes(path);
    if (bytes === undefined) continue;

    const kept = bytes.subarray(0, remaining);
    const text = kept.toString("utf8");
    if (text.trim() === "") continue;

    documents.push(text);
    remaining -= kept.length;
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
function agentsText(placement: Placement): AgentsText | undefined {
  const documents = projectDocuments(placement.tree);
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
// block in the history means it saw some text it can no longer compare, and nothing means it saw none.
function previousAgents(
  trajectory: TrajectoryWithSteps,
  stored: JsonObject | undefined,
): PreviousAgents {
  const snapshot = stored?.agents_md;
  if (isJsonObject(snapshot)) {
    return {
      kind: "known",
      ...(typeof snapshot.text === "string" ? { text: snapshot.text } : {}),
      ...(typeof snapshot.directory === "string" ? { directory: snapshot.directory } : {}),
    };
  }

  const inHistory = trajectory.steps.some((step) => injectedKinds(step).includes("agents_md"));

  return { kind: inHistory ? "unknown" : "absent" };
}

/** The AGENTS.md block a turn carries, if any, and whether it is the removal notice, which rides apart. */
interface AgentsDelta {
  readonly block: string | undefined;
  readonly removal: boolean;
}

// The AGENTS.md block Codex sends (`world_state/agents_md.rs`): none while the text and its directory stand; the
// text, announced as a replacement when the model had seen another; the removal notice when it had seen text and
// there is none. The heading names the workspace only when a project document is in the text
// (`single_project_cwd`); the home's instructions alone name none.
function agentsDelta(previous: PreviousAgents, placement: Placement): AgentsDelta {
  const agents = agentsText(placement);
  const directory = agents?.project === true ? placement.workspace : undefined;
  if (
    previous.kind === "known" &&
    previous.text === agents?.text &&
    previous.directory === directory
  ) {
    return { block: undefined, removal: false };
  }

  const sawText =
    previous.kind === "unknown" || (previous.kind === "known" && previous.text !== undefined);
  if (agents === undefined) {
    return { block: sawText ? agentsBlock(undefined, AGENTS_REMOVED) : undefined, removal: true };
  }

  const text = sawText ? `${AGENTS_REPLACED}\n\n${agents.text}` : agents.text;

  return { block: agentsBlock(directory, text), removal: false };
}

// The environment block Codex sends: the filled exemplar, when the rollout kept no environment or one of the
// triggers moved since; the stored values sit beside the cwd under `environments.local`.
function environmentDelta(stored: JsonObject | undefined, block: string): string | undefined {
  const was = stored?.environments;
  if (!isJsonObject(was)) return block;

  const local =
    isJsonObject(was.environments) && isJsonObject(was.environments.local)
      ? was.environments.local
      : {};
  const same = ENVIRONMENT_TRIGGERS.every(
    (tag) => (tag === "shell" || tag === "cwd" ? local[tag] : was[tag]) === tagValue(block, tag),
  );

  return same ? undefined : block;
}

function permissionsState(profile: Profile): JsonValue | undefined {
  const payload = profile.exemplars.world_state?.payload;
  const state = isJsonObject(payload) && isJsonObject(payload.state) ? payload.state : undefined;

  return state?.permissions;
}

// The world the rollout last recorded: its world_state lines in order, a full one replacing what came before and
// a partial one laid over it; none for a trajectory no Codex session wrote.
function storedWorld(document: SessionDocument, trajectoryId: string): JsonObject | undefined {
  const lines = keptExtension(document, trajectoryId)?.rollout.lines ?? [];
  let world: JsonObject | undefined;
  for (const line of lines) {
    if (line.type !== "world_state") continue;

    world = line.payload.full ? { ...line.payload.state } : { ...world, ...line.payload.state };
  }

  return world;
}

/** What Codex injects at this turn: each block whose state differs from the stored world, every block without one. */
function deltaBlocks(
  document: SessionDocument,
  trajectory: TrajectoryWithSteps,
  profile: Profile,
  placement: Placement,
): Delta {
  const stored = storedWorld(document, trajectory.trajectory_id);
  const skills = skillsBlock(profile, placement);
  // The skills state holds a flag beside its body; the body is the text the block carries, so it decides.
  const storedBody = isJsonObject(stored?.host_skills) ? stored.host_skills.body : undefined;
  const permissions = permissionsState(profile);
  const samePermissions =
    stored !== undefined &&
    permissions !== undefined &&
    isDeepStrictEqual(stored.permissions, permissions);
  const developer: Block[] = [
    ...(storedBody === skills.slice(SKILLS_OPEN.length, -SKILLS_CLOSE.length)
      ? []
      : [{ kind: "skills_instructions" as const, text: skills }]),
    ...(samePermissions
      ? []
      : [
          {
            kind: "permissions_instructions" as const,
            text: exemplarBlock(profile, "permissions_instructions"),
          },
        ]),
  ];
  const agents = agentsDelta(previousAgents(trajectory, stored), placement);
  const environment = environmentDelta(stored, exemplarBlock(profile, "environment_context"));

  return {
    developer,
    agents: agents.block === undefined ? undefined : { kind: "agents_md", text: agents.block },
    removal: agents.block !== undefined && agents.removal,
    environment:
      environment === undefined ? undefined : { kind: "environment_context", text: environment },
    initial: stored === undefined,
  };
}

// The items the blocks ride in (`world_state/mod.rs`): the first context groups the developer sections before the
// user ones, and a later turn that loads AGENTS.md text defers it and the environment behind the developer
// sections the same way, so one user item follows the developer item. A removal notice, as the probe measured it
// on a session moved to another workspace, comes first as a user item of its own, then the developer item, then
// the environment in another user item.
function injectedItems(profile: Profile, delta: Delta): OriginatedItem[] {
  const developer = injectedItem(profile, "developer", delta.developer);
  const agents = delta.agents === undefined ? [] : [delta.agents];
  const environment = delta.environment === undefined ? [] : [delta.environment];
  if (delta.removal && !delta.initial) {
    return [
      ...injectedItem(profile, "user", agents),
      ...developer,
      ...injectedItem(profile, "user", environment),
    ];
  }

  return [...developer, ...injectedItem(profile, "user", [...agents, ...environment])];
}

function withoutPassthrough(item: object): JsonObject {
  return Object.fromEntries(
    Object.entries(item).filter(([key]) => key !== PASSTHROUGH_KEY),
  ) as JsonObject;
}

// An injected item takes the exemplar's keys without the passthrough, as the live ones have them, under an id
// minted as Codex mints it at the turn; it is the blocks it carries, each part naming its own kind.
function injectedItem(
  profile: Profile,
  role: "developer" | "user",
  blocks: readonly Block[],
): OriginatedItem[] {
  if (blocks.length === 0) return [];

  const payload = exemplarOf(profile, `response_item.message.${role}`).payload;
  if (!isJsonObject(payload))
    throw new Error(`exemplar "response_item.message.${role}" has no payload`);

  const parts = blocks.map((block): Origin => ({ from: "injected", kind: block.kind }));

  return [
    {
      item: {
        ...withoutPassthrough(payload),
        id: `${MESSAGE_ID}_${v7()}`,
        content: blocks.map((block) => ({ type: "input_text", text: block.text })),
      },
      origin: { from: "injected", kind: blocks.map((block) => block.kind).join(", ") },
      parts,
    },
  ];
}

// The stored base item is not sent: Codex rebuilds it on every turn from the base text alone. A base step that
// carries any other part has no derived form, since what Codex sends for those parts is unverified at this
// version, so it is refused by name.
function isBaseStep(step: Step): boolean {
  const parts = step.content ?? [];
  // A base mark the admission refuses (a reply's, a retained line's) makes no base step (admittedBase).
  const base = admittedBase(step) !== undefined;
  if (base && parts.length > 1) {
    throw new Error(
      "the base instructions step carries parts past the base text; Codex rebuilds the base item on every turn and what it sends for the rest is unverified at this version, so use --live",
    );
  }

  return base;
}

// The base item is the live one with the trajectory's text when it has one, under the id Codex derives for the
// thread: the v5 UUID of the text under the v5 UUID of the thread id in the OID namespace (`thread-context-ids`).
function baseItem(
  liveInput: readonly JsonValue[],
  threadId: string,
  text: string | undefined,
): JsonObject {
  const [first] = liveInput;
  if (!isJsonObject(first))
    throw new Error("the live request has no base developer item first in input");

  const sent = text ?? textParts(first)[0] ?? "";

  return {
    ...first,
    id: `${MESSAGE_ID}_${v5(sent, v5(threadId, NAMESPACE_OID))}`,
    content: [{ type: "input_text", text: sent }],
  };
}

// The live turn item stands, text swapped for this turn's; the compaction prompt is the live item as it is.
function turnItem(turn: Turn, liveInput: readonly JsonValue[]): JsonObject {
  const last = liveInput.at(-1);
  if (!isJsonObject(last)) throw new Error("the live request has no turn item last in input");

  if (turn.type === "compact") return last;

  const item: Record<string, JsonValue> = {
    ...last,
    content: [{ type: "input_text", text: turn.text }],
  };
  if (last.id !== undefined) item.id = `${MESSAGE_ID}_${v7()}`;

  return item;
}

function liveBody(profile: Profile, turn: Turn): JsonObject {
  const body = turn.type === "compact" ? profile.request.compact : profile.request.turn;
  if (body === null) {
    throw new Error(
      `the profile of ${profile.harness.name}@${profile.harness.version} holds no live compaction request; use --live`,
    );
  }

  return body;
}

// What an item of a step renders: a call or an output the action it names, anything else the step whole.
function itemOrigin(item: JsonObject, stepId: number): Origin {
  if (CALL_ITEM_TYPES.has(String(item.type)) && typeof item.call_id === "string") {
    return { from: "action", step: stepId, action: item.call_id };
  }

  return { from: "step", step: stepId };
}

/** The step id of each step of the trajectory, read once for the whole walk. */
type StepIds = ReadonlyMap<Step, number>;

function stepIdsOf(trajectory: TrajectoryWithSteps): StepIds {
  return new Map(trajectory.steps.map((step, index) => [step, stepIdAt(trajectory, index)]));
}

function stepIdOf(ids: StepIds, step: Step): number {
  const id = ids.get(step);
  if (id === undefined) throw new Error("a step outside the trajectory was asked for its id");

  return id;
}

// The origin of each block of a stored step's message item at its own index, by the one rule the writer reads
// the blocks by, whatever the step's source: a block the harness put in names its kind, as a fresh block does;
// an ordinary block names nothing and takes its message's place.
function storedPartOrigins(step: Step): (Origin | undefined)[] {
  const rendered = (step.content ?? []).map(
    (part) => part.type === "text" || part.type === "image",
  );

  return injectedKinds(step)
    .filter((_kind, index) => rendered[index])
    .map((kind): Origin | undefined =>
      kind === undefined ? undefined : { from: "injected", kind },
    );
}

// A step's built items, each with the step it renders; the message item of a step the harness wrote carries the
// kind of each block, as a fresh item does.
function originatedItems(ids: StepIds, step: Step, items: readonly BuiltItem[]): OriginatedItem[] {
  const stepId = stepIdOf(ids, step);
  const blocks = storedPartOrigins(step);
  const message = items.findIndex(({ item }) => item.type === "message");

  return items.map(({ item }, index) => ({
    item: withoutPassthrough(item),
    origin: itemOrigin(item, stepId),
    parts: index === message ? blocks : [],
  }));
}

// A step's items, then the outputs of its calls.
function stepItems(ids: StepIds, step: Step, builder: ItemBuilder): OriginatedItem[] {
  const built = builder.items(step);

  return originatedItems(ids, step, [...built.items, ...built.outputs]);
}

// The replacement history's items with the steps and blocks they render: the retained steps' items in order, then
// the summary, the compaction's own; a kept history stands item for item with the rebuilt one, so the places hold.
function historyOf(
  ids: StepIds,
  compaction: Step,
  since: readonly Step[],
  builder: ItemBuilder,
): OriginatedItem[] {
  const summary: Origin = { from: "step", step: stepIdOf(ids, compaction) };
  const retained = retainedAcross(since).flatMap((step) =>
    originatedItems(ids, step, builder.items(step).items),
  );
  const items = builder.history(compaction, since).items;
  if (items.length !== retained.length + 1) {
    throw new Error(
      `the replacement history holds ${items.length} items for ${retained.length} retained and one summary`,
    );
  }

  return items.map((item, index) => ({
    item: withoutPassthrough(item),
    origin: retained[index]?.origin ?? summary,
    parts: retained[index]?.parts ?? [],
  }));
}

// The rollout's items after the base: at each compaction its replacement history in place of all before it.
function historyItems(trajectory: TrajectoryWithSteps, builder: ItemBuilder): OriginatedItem[] {
  const ids = stepIdsOf(trajectory);
  let items: OriginatedItem[] = [];
  let since: Step[] = [];
  for (const step of trajectory.steps) {
    if (step.compaction !== undefined) {
      items = historyOf(ids, step, since, builder);
      since = [...retainedAcross(since), step];
      continue;
    }

    if (isBaseStep(step)) continue;

    items.push(...stepItems(ids, step, builder));
    since.push(step);
  }

  return items;
}

// The object with each key it has that `values` names set to that value; a key it lacks is not added.
function replacing(object: JsonObject, values: Readonly<Record<string, JsonValue>>): JsonObject {
  return Object.fromEntries(
    Object.entries(object).map(([key, value]) => [key, key in values ? values[key] : value]),
  ) as JsonObject;
}

// The count of the last kept token_count event, which the kept lines hold after the last kept record; nothing
// where the rollout kept none.
function keptCount(document: SessionDocument, trajectoryId: string): number | undefined {
  const lines = keptExtension(document, trajectoryId)?.rollout.lines ?? [];
  const last = lines.findLast(
    (line) => line.type === "event_msg" && line.payload.type === TOKEN_COUNT,
  );
  const payload = last === undefined ? {} : (last.payload as unknown as JsonObject);
  const usage =
    isJsonObject(payload.info) && isJsonObject(payload.info.last_token_usage)
      ? payload.info.last_token_usage
      : {};

  return typeof usage.total_tokens === "number" ? usage.total_tokens : undefined;
}

// The context Codex counts at the turn: the last token_count event the written rollout holds, which the resume
// seeds its token info from (`last_token_info_from_rollout`). A fresh last response writes its own event, so its
// usage decides; a kept one leaves the kept event after it standing (after Codex's own compaction, the summary
// call's); a trajectory with no response counts zero.
function countedContext(document: SessionDocument, trajectory: TrajectoryWithSteps): number {
  const last = trajectory.steps.findLast(
    (step) => step.source === "agent" && step.metrics !== undefined,
  );
  if (last === undefined) return keptCount(document, trajectory.trajectory_id) ?? 0;

  const kept = extensionOf<StepExtension>(last)?.usage !== undefined;

  return (
    (kept ? keptCount(document, trajectory.trajectory_id) : undefined) ?? usageOf(last).total_tokens
  );
}

// config.toml as TOML; a file Codex itself could not load is refused by its path and the parse position alone,
// since the parser quotes the file's lines in its message and a config.toml can hold private values.
function configOf(path: string, text: string): Record<string, unknown> {
  try {
    return parseToml(text);
  } catch (error) {
    const position = error instanceof TomlError ? `:${error.line}:${error.column}` : "";
    throw new Error(`${path}${position} is not TOML`);
  }
}

// config.toml's own `model_auto_compact_token_limit`; the launcher's where the home has no config.toml, since the
// only Codex such a home has run is the launcher's, whose config sets it; a config.toml without the key leaves the
// limit to the model's, from a catalog the derivation has no copy of.
function autoCompactLimit(home: string): number | undefined {
  const path = join(home, CONFIG_FILE);
  const text = fileText(path);
  if (text === undefined) return AUTO_COMPACT_TOKEN_LIMIT;

  const limit = configOf(path, text)[AUTO_COMPACT_KEY];
  if (limit === undefined) return undefined;
  if (typeof limit !== "number" || !Number.isInteger(limit) || limit <= 0) {
    throw new Error(
      `${path} sets ${AUTO_COMPACT_KEY} to ${JSON.stringify(limit)}; Codex reads a positive integer there`,
    );
  }

  return limit;
}

// Whether a compact turn compacts: Codex compacts at the start of a resumed turn once the context it last counted
// reaches the limit (`run_pre_sampling_compact`, `context_window_token_status`), else the turn runs plain.
function compactsNow(
  document: SessionDocument,
  trajectory: TrajectoryWithSteps,
  home: string,
): boolean {
  const limit = autoCompactLimit(home);
  if (limit === undefined) {
    throw new Error(
      `${join(home, CONFIG_FILE)} sets no model_auto_compact_token_limit; Codex takes the model's own limit from its catalog, which the derivation cannot read, so set the key or use --live`,
    );
  }

  return countedContext(document, trajectory) >= limit;
}

// The context window Codex is in: the newest compaction's, else the thread's first from session_meta, else one
// minted here as Codex mints one for a thread with neither (`restore_auto_compact_window`).
function contextWindowId(document: SessionDocument, trajectory: TrajectoryWithSteps): string {
  const compactions = trajectory.steps.flatMap(
    (step) => extensionOf<CompactionExtension>(step)?.compacted?.payload.window_id ?? [],
  );
  const newest = compactions.at(-1);
  if (newest !== undefined && newest !== "") return newest;

  const meta = keptExtension(document, trajectory.trajectory_id)?.rollout.meta.payload as
    | JsonObject
    | undefined;
  const first = isJsonObject(meta?.context_window) ? meta.context_window.window_id : undefined;

  return typeof first === "string" && first !== "" ? first : v7();
}

// The thread's own keys follow the thread, the window key the compactions so far, the installation key the id
// Codex wrote into the home (a fresh one where it has not run yet); the turn's own ids are minted here as Codex
// mints them there, and the turn metadata string is the live one with the same keys replaced.
function clientMetadata(
  live: JsonObject,
  threadId: string,
  home: string,
  model: string,
  windows: number,
  contextWindow: string,
): JsonObject {
  const installation = fileText(join(home, INSTALLATION_FILE))?.trim() || randomUUID();
  const turnId = v7();
  const window = `${threadId}:${windows}`;
  const derived: Record<string, JsonValue> = {
    ...Object.fromEntries(THREAD_KEYS.map((key) => [key, threadId])),
    ...Object.fromEntries(TURN_KEYS.map((key) => [key, turnId])),
    [WINDOW_KEY]: window,
    [INSTALLATION_KEY]: installation,
  };
  const metadata = replacing(live, derived);
  const turnMetadata =
    typeof live[TURN_METADATA] === "string" ? parsedObject(live[TURN_METADATA]) : undefined;
  if (turnMetadata === undefined) return metadata;

  const inner: Record<string, JsonValue> = {
    ...Object.fromEntries(THREAD_KEYS.map((key) => [key, threadId])),
    ...Object.fromEntries(TURN_KEYS.map((key) => [key, turnId])),
    installation_id: installation,
    window_id: window,
    window_number: windows,
    context_window_id: contextWindow,
    turn_started_at_unix_ms: Date.now(),
    model,
  };

  return { ...metadata, [TURN_METADATA]: JSON.stringify(replacing(turnMetadata, inner)) };
}

/**
 * The request Codex would send for `turn` on the document's root trajectory, parsed into the neutral form; the
 * placement's files decide the skills listing and the AGENTS.md text, the profile's filled blocks the rest.
 *
 * @param slots - the caller's fixed slot values; `model` defaults to the trajectory's, then the last kept turn
 * context's (the model in effect when the trajectory names none), then the live request's
 * @throws {Error} the profile holds no live request of the turn's kind, lacks a block or an exemplar a step
 * needs, a step has no Codex form, a compact turn finds no auto-compaction limit in the home's config.toml, or a
 * placement file cannot be read for a reason other than its absence
 */
export function deriveRequest(
  document: SessionDocument,
  profile: Profile,
  turn: Turn,
  placement: Placement,
  slots: SlotValues,
): Request {
  const trajectory = rootTrajectory(document.trajectory);
  const asked: Turn =
    turn.type === "compact" && !compactsNow(document, trajectory, placement.home)
      ? { type: "user", text: COMPACTION_TURN_TEXT }
      : turn;
  const wire = structuredClone(liveBody(profile, asked));
  const liveInput = Array.isArray(wire.input) ? wire.input : [];
  const threadId = threadIdOf(trajectory.trajectory_id);
  const builder = new ItemBuilder(profile, document.blobs, {
    id: threadId,
    steps: trajectory.steps,
    context: keptExtension(document, trajectory.trajectory_id)?.rollout.lines ?? [],
  });
  const history = historyItems(trajectory, builder);
  // A compaction that fires before the turn runs before the context updates are recorded (`run_pre_sampling_compact`
  // in `turn.rs`), so its request carries the history and the prompt alone.
  const injected =
    asked.type === "compact"
      ? []
      : injectedItems(profile, deltaBlocks(document, trajectory, profile, placement));
  const windows = trajectory.steps.filter((step) => step.compaction !== undefined).length;
  const readModel = keptExtension(document, trajectory.trajectory_id)?.rollout.lines.findLast(
    (entry) => entry.type === "turn_context",
  )?.payload.model;
  const model =
    slots.model ?? modelOf(document.trajectory) ?? readModel ?? String(wire.model ?? "");
  const input: OriginatedItem[] = [
    {
      item: baseItem(liveInput, threadId, baseInstructionsOf(trajectory)),
      origin: { from: "injected", kind: BASE_INSTRUCTIONS },
      parts: [],
    },
    ...history,
    ...injected,
    { item: turnItem(asked, liveInput), origin: { from: "turn" }, parts: [] },
  ];
  const body: Record<string, JsonValue> = {
    ...wire,
    model,
    input: input.map((entry) => entry.item),
  };
  if (wire.prompt_cache_key !== undefined) body.prompt_cache_key = threadId;
  if (isJsonObject(wire.client_metadata)) {
    body.client_metadata = clientMetadata(
      wire.client_metadata,
      threadId,
      placement.home,
      model,
      windows,
      contextWindowId(document, trajectory),
    );
  }

  return withOrigins(openaiResponses.parse(body, profile.harness), {
    system: [],
    messages: input.map((entry) => entry.origin),
    parts: input.flatMap((entry, message) =>
      entry.parts.flatMap((origin, part): PartOrigin[] =>
        origin === undefined ? [] : [{ message, part, origin }],
      ),
    ),
  });
}

/** Where Codex prints a slot: nowhere for git state and a token budget at this version (`environment.rs` writes neither), so a literal `false` or a count in its prose is never marked as one; every other value wherever it stands. */
export function slotSite(name: SlotName, value: string): readonly SlotSite[] {
  if (name === "git" || name === "token-budget") return [];

  return [{ before: "", text: value }];
}

/**
 * What Codex reads under the homes for a request: its own skills (the system root under them), its AGENTS.md, its
 * installation id, and its config.toml under the harness home, and the `.agents/skills` host root under the OS home.
 */
export function placementPaths(): readonly HomePath[] {
  return [
    { root: "home", path: USER_SKILLS },
    ...AGENTS_FILES.map((path) => ({ root: "home", path }) as const),
    { root: "home", path: INSTALLATION_FILE },
    { root: "home", path: CONFIG_FILE },
    { root: "osHome", path: AGENTS_SKILLS },
  ];
}

/** What varies where the two probe runs disagreed, by the token around the span: a UUIDv7 is `minted-id`, the turn's millisecond start `turn-start`; anything else is nobody's. */
export const unstableSpan = spanNamer(UNSTABLE_RULES);
