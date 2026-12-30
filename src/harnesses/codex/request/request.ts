// The next-turn request codex-cli 0.179.0 sends on resume, derived without the binary. The profile's live
// request for that kind of turn is the base: its params and tools stay, and Codex sends no `instructions`, its
// base instructions being a developer item in `input`. `input` is recomputed: the window's prefix, then the
// rollout's items in file order (a compaction putting its replacement history in place of all before it), then
// what Codex injects at the turn because the world differs from the rollout's last `world_state` (the skills
// listing, the permissions, and the deferred tool namespaces as one developer item, the AGENTS.md text and the
// environment as one user item, each block only where its state changed, every block where the rollout kept no
// state), then the turn item with this turn's text. A compact turn is one more resumed turn under a fixed text,
// the compaction request only once the context Codex last counted reached its limit, else the plain turn.
//
// The prefix follows the route the profile's live body shows. On the plain route (a model name the binary's
// catalog has no row for, or a row without the Lite mark) it is the base item, rebuilt on every request under the
// id Codex derives from the thread id and the text. On the Responses Lite route the tools declaration
// (`additional_tools`) comes before the base item, and both are the window's: a window with no history yet mints
// them (v7) and Codex persists them, a window whose history holds the declaration sends the persisted pair as
// history, and a window without one (a rollout `to` wrote from another harness's trajectory) has Codex rebuild
// both per request under ids derived from their content. The ids Codex mints at the turn (the injected items',
// the turn item's, the turn's own in `client_metadata`) are UUIDv7, random on its side too: the build names them
// as the harness's own variation and the comparison lets the grammar below settle them; everything else follows
// a rule here.
//
// The built-in `openai` provider keeps Codex's own request shape (`is_openai` in `client.rs`), which the profile
// built under it shows and the derivation reads off its live body: every message, call and output carries
// `internal_chat_message_metadata_passthrough` (a stored item's as stored, a message without content kinds given
// `unknown` per part; a fresh item's minted here with the turn's id, its creation time, and the kind and provenance
// of each block), and the turn's reasoning effort closes the input as a `configuration_update` item for a model
// that takes effort updates, the stored ones sent at their places; the launcher's own provider sends none of it.

import { createHash } from "node:crypto";
import { type Dirent, readdirSync, statSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { partitionWhen } from "@thi.ng/transducers";
import { uniqBy } from "es-toolkit";
import { XMLParser } from "fast-xml-parser";
import { encode as encodeEntities } from "html-entities";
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
import type {
  Profile,
  SlotName,
  SlotSite,
  SlotSites,
  SlotValues,
} from "../../../profile/store/records.ts";
import { openaiResponses } from "../../../request/openai-responses.ts";
import {
  type Origin,
  type PartOrigin,
  type Request,
  withOrigins,
} from "../../../request/records.ts";
import { repositoryDirectories, within } from "../../../shared/fs.ts";
import type { JsonObject, JsonValue } from "../../../shared/json.ts";
import { isJsonObject } from "../../../shared/json.ts";
import {
  claimedPath,
  type HomePath,
  type Placement,
  type SessionDocument,
  type Turn,
} from "../../contract/records.ts";
import { BASE_INSTRUCTIONS, injectedOpening } from "../harness/blocks.ts";
import {
  type CompactionExtension,
  type InjectedKind,
  writtenProvider,
} from "../harness/records.ts";
import { launchedProvider } from "../launch/launch.ts";
import {
  byUtf8Bytes,
  type CatalogUpdate,
  catalogUpdates,
  namespacesListing,
  stringMap,
} from "../resumed/catalog.ts";
import {
  homeDifference,
  laidTable,
  refuseHomeDifference,
  refuseRestoredTools,
  restoredDynamicTools,
} from "../resumed/home.ts";
import {
  type Block,
  type ContextUpdate,
  catalogContext,
  DECLARATION_ID,
  DECLARATION_TYPE,
  type Fragment,
  mergeUpdates,
  sessionsBlock,
} from "../resumed/updates.ts";
import { baseInstructionsOf } from "../session/assignments.ts";
import {
  type BuiltItem,
  exemplarOf,
  ItemBuilder,
  isBaseFragmentItem,
  retainedAcross,
} from "../store/items.ts";
import {
  injectedKinds,
  isTurnContextLine,
  type Plan,
  type PlannedLine,
  planLines,
  writesTurnContext,
} from "../store/plan.ts";
import {
  extensionOf,
  foldWorld,
  keptExtension,
  laterHeaderOrdinals,
  threadIdOf,
  uuidSpelled,
} from "../store/util.ts";
import { fileBytes, fileText, isAbsent } from "./files.ts";
import { checkListing } from "./listing.ts";
import { clientMetadata, INSTALLATION_FILE, type TurnIds } from "./metadata.ts";
import {
  BLOCK_ATTRIBUTION,
  CONFIGURATION_UPDATE_TYPE,
  freshItem,
  harnessAuthored,
  latestAdjacentUpdates,
  MESSAGE_ID,
  type Minted,
  type OriginatedItem,
  sentItem,
  turnEntries,
  type WireShape,
  wireShape,
} from "./passthrough.ts";
import {
  askedTurn,
  CONFIG_FILE,
  type ConfiguredSettings,
  catalogWindow,
  configuredSettings,
  homeConfig,
  isUserTurn,
  projectTrust,
  resumeState,
  type SettingsRecord,
  type SettledRequest,
  settleRequest,
  skillsBudget,
} from "./settings.ts";
import { resolvedPath, trustLookup } from "./trust.ts";

// What Codex mints anew at every turn, told from what it derives: the turn's id, the injected items' ids, a new
// context window's id, and a new window's tools declaration and base item (`at_`, `msg_`) are UUIDv7
// (`thread-context-ids`), where the thread's id, the plain route's base item and a legacy window's pair are v5 by
// content; the turn's start rides as a millisecond count inside the turn metadata string, and under the built-in
// provider a fresh item's creation time as a number leaf of fractional seconds, the one bare number the body varies in.
// An item id is owned
// with the prefix Codex spells its kind under (`id_prefix` in protocol/src/models.rs at the tag), one rule per
// prefix so the kind must agree on both sides: the word diff keeps the prefix glued to the id's first segment,
// the timestamp's top 32 bits, so a derived id minted in another 65.536-second window than the live one differs.
const ITEM_ID_PREFIXES = [
  "at",
  "msg",
  "amsg",
  "rs",
  "lsh",
  "fc",
  "tsc",
  "fco",
  "ctc",
  "ctco",
  "tso",
  "ws",
  "ig",
  "cmp",
] as const;
const V7_ID = "[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}(?![0-9a-f])";
const MINTED_ID_KIND = "minted-id";
const UNSTABLE_RULES: readonly UnstableRule[] = [
  ...ITEM_ID_PREFIXES.map((prefix) => ({
    pattern: new RegExp(`(?<![0-9a-z_])${prefix}_${V7_ID}`, "g"),
    kind: MINTED_ID_KIND,
  })),
  { pattern: new RegExp(`(?<![0-9a-z_])${V7_ID}`, "g"), kind: MINTED_ID_KIND },
  { pattern: /(?<="turn_started_at_unix_ms":)\d+/g, kind: "turn-start" },
  { pattern: /^\d+(?:\.\d+)?$/g, kind: "create-time" },
];

// How Codex hashes a world-state fragment (`WorldStateHash::from_fragment` in `context/world_state/mod.rs`): a
// salt, then the role and the text, each as its byte count and its bytes, a CRLF folded to LF first.
const FRAGMENT_SALT = "codex-world-state-fragment-v1\0";
const FRAGMENT_ROLE = "developer";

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

const PROJECT_DOC_SEPARATOR = "\n\n--- project-doc ---\n\n";
const DOC_SEPARATOR = "\n\n";
const AGENTS_REPLACED =
  "These AGENTS.md instructions replace all previously provided AGENTS.md instructions.";
const AGENTS_REMOVED = "The previously provided AGENTS.md instructions no longer apply.";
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

// The tags Codex XML-escapes the workspace path inside (`push_xml_escaped_text` in `environment.rs` and
// `environment_context.rs`): the cwd line, and each root of the filesystem line; everywhere else the path is raw.
const XML_PATH_TAGS = ["<cwd>", "<root>"] as const;
const XML_FORM = "xml";
// The environment block's elements as Codex writes them, read back as written: no value coerced or trimmed, the
// five XML entities decoded.
const ENVIRONMENT_PARSER = new XMLParser({
  ignoreAttributes: true,
  parseTagValue: false,
  trimValues: false,
});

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

/** What Codex injects at a turn: the command sessions block, the developer sections, the AGENTS.md section's render, the environment block, the deferred namespaces block, and the tool catalog's updates. */
interface Delta {
  readonly developer: readonly Block[];
  readonly agents: AgentsDelta;
  readonly environment: Block | undefined;
  readonly tools: Block | undefined;
  readonly sessions: Block | undefined;
  readonly catalog: readonly CatalogUpdate[];
}

/** The window the turn runs in, as Codex opens it (`current_window_uses_incremental_tools`): no history yet, a history holding the tools declaration, or one without it. */
type Window = "new" | "incremental" | "legacy";

/** What the live body opens with: the tools declaration under the Responses Lite route and the base item after it, the base item alone on the plain route. */
interface Opening {
  readonly declaration: JsonObject | undefined;
  readonly base: JsonObject;
}

/** The window the turn runs in, as the prefix reads it: its kind, whether Codex opens it anew behind the history, and the thread it belongs to. */
interface WindowState {
  readonly kind: Window;
  readonly anew: boolean;
  readonly threadId: string;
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

// The environment block's elements by name, from one parse: each value whole, its entities decoded.
function environmentValues(block: string): Record<string, string> {
  const parsed: unknown = ENVIRONMENT_PARSER.parse(block);
  const context = isJsonObject(parsed) ? parsed.environment_context : undefined;

  return Object.fromEntries(
    Object.entries(isJsonObject(context) ? context : {}).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    ),
  );
}

function textParts(item: JsonValue): string[] {
  if (!isJsonObject(item) || item.type !== "message" || !Array.isArray(item.content)) return [];

  return item.content.flatMap((part) =>
    isJsonObject(part) && typeof part.text === "string" ? [part.text] : [],
  );
}

// The live request carries the block of each kind the probe's first turn injected; it is the exemplar of the
// block's text, filled by the profile for this placement, and the derivation recomputes only what the files decide.
function findExemplarBlock(
  profile: Profile,
  kind: Exclude<InjectedKind, "base_instructions">,
): string | undefined {
  const opening = injectedOpening(kind);
  const input = Array.isArray(profile.request.turn.input) ? profile.request.turn.input : [];

  return input.flatMap(textParts).find((text) => text.startsWith(opening));
}

function exemplarBlock(profile: Profile, kind: Exclude<InjectedKind, "base_instructions">): string {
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
  readonly budget: bigint;

  /** Whether the `projects` table marks the project untrusted, and the path of the config.toml that does. */
  readonly untrusted: boolean;
  readonly path: string;
}

/**
 * The skills block for a placement: the exemplar's prose, the roots from the files in their order, the entries in
 * Codex's order (`render.rs` in the source): the system root's, the project roots', the user roots', by name
 * within a rank, by the SKILL.md's resolved path within a name; the listing checked against Codex's budget. An
 * untrusted project with a skill under its own root refuses by name: the source gates no skill root by trust, and
 * the fence cannot place the claimed path to measure it.
 */
function skillsBlock(profile: Profile, placement: Placement, bounds: ListingBounds): string {
  const exemplar = exemplarBlock(profile, "skills_instructions");
  const lines = exemplar.split("\n");
  const intro = lines[lines.indexOf(SKILLS_HEADING) + 1];
  if (intro === undefined)
    throw new Error("the profile's skills block has no line after its heading");

  const roots = skillRoots(placement, exemplar);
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
// under the home's byte budget (`project_doc_max_bytes`, `agents_md.rs`), shared root first: a document past the
// remainder is cut at the byte (a cut character reads as U+FFFD, as Codex's lossy decode has it), and nothing is
// read once the budget is spent, a budget of zero reading none. The budget is a `usize`, so it stays a bigint
// until a document's own length bounds it.
function projectDocuments(workspace: string, budget: bigint): string[] {
  const documents: string[] = [];
  let remaining = budget;
  for (const directory of repositoryDirectories(workspace)) {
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
function agentsText(placement: Placement, budget: bigint): AgentsText | undefined {
  const documents = projectDocuments(placement.tree, budget);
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
function previousAgents(
  trajectory: TrajectoryWithSteps,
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

  const inHistory = trajectory.steps.some((step) => injectedKinds(step).includes("agents_md"));

  return { kind: inHistory ? "unknown" : "absent" };
}

/** The AGENTS.md section's render for a turn: nothing, the text loaded (first or replaced), or the removal notice. */
type AgentsDelta =
  | { readonly kind: "none" }
  | { readonly kind: "loaded"; readonly block: string }
  | { readonly kind: "removed"; readonly block: string };

// The AGENTS.md block Codex sends (`world_state/agents_md.rs`): none while the text and its directory stand; the
// text, announced as a replacement when the model had seen another; the removal notice when it had seen text and
// there is none. The heading names the workspace only when a project document is in the text
// (`single_project_cwd`); the home's instructions alone name none.
function agentsDelta(previous: PreviousAgents, placement: Placement, budget: bigint): AgentsDelta {
  const agents = agentsText(placement, budget);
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

// The environment block Codex sends: the filled exemplar, when the rollout kept no environment or one of the
// triggers moved since; the stored values sit beside the cwd under `environments.local`, raw, where the block
// spells them XML-escaped.
function environmentDelta(stored: JsonObject | undefined, block: string): string | undefined {
  const was = stored?.environments;
  if (!isJsonObject(was)) return block;

  const local =
    isJsonObject(was.environments) && isJsonObject(was.environments.local)
      ? was.environments.local
      : {};
  const spelled = environmentValues(block);
  const same = ENVIRONMENT_TRIGGERS.every(
    (tag) => (tag === "shell" || tag === "cwd" ? local[tag] : was[tag]) === spelled[tag],
  );

  return same ? undefined : block;
}

// The world the probe's first run recorded, as the profile keeps it: the state every block is compared against.
function profileWorld(profile: Profile): JsonObject {
  const payload = profile.exemplars.world_state?.payload;

  return isJsonObject(payload) && isJsonObject(payload.state) ? payload.state : {};
}

// The deferred tool namespaces block (`tools.rs`), rendered by the port on every turn: at a first one it must be
// the block the profile's live body carries, or the port does not hold for this profile.
function toolsDelta(stored: JsonObject | undefined, profile: Profile): Block | undefined {
  const known = stringMap(stored?.tools);
  const text = namespacesListing(known, stringMap(profileWorld(profile).tools) ?? {});
  if (known === undefined && text !== findExemplarBlock(profile, "tools")) {
    throw new Error(
      "the deferred namespaces listing the derivation renders from the profile's world differs from the block its live body carries, so the port of Codex's listing does not hold for this profile; use --live",
    );
  }

  return text === undefined ? undefined : { kind: "tools", text };
}

// The model a stored world names: the plain string of an ordinary window, the `model` key beside the
// instructions hash of an incremental one (`model.rs`, `ModelInstructionsSnapshot`).
function storedModel(stored: JsonObject | undefined): string | undefined {
  const model = stored?.model;
  if (typeof model === "string") return model;

  return isJsonObject(model) && typeof model.model === "string" ? model.model : undefined;
}

/** The turn the blocks are compared for: the lite route's incremental window or not, what the file holds behind the turn, the model asked for, and the live body's opening. */
interface ComparedTurn {
  readonly carried: boolean;
  readonly behind: Behind;
  readonly model: string;
  readonly opening: Opening;
}

/** The document the blocks are derived from, with the profile and the placement they are rendered under, the home's config.toml as read, and the history as sent. */
interface DerivedFrom {
  readonly document: SessionDocument;
  readonly trajectory: TrajectoryWithSteps;
  readonly profile: Profile;
  readonly placement: Placement;
  readonly configured: ConfiguredSettings;
  readonly history: readonly OriginatedItem[];
}

/** What the file holds after its last compaction: the world its latest full snapshot and later patches fold to, and whether Codex restores a turn reference. */
interface Behind {
  readonly world: JsonObject | undefined;
  readonly reference: boolean;
}

// The blocks of an ordinary turn, once the stored world is held to what the derivation can render. With no turn
// reference Codex opens the window anew and renders every block as at a first turn. With one but no snapshot the
// baseline is gone: the history's difference against none, which on an incremental window re-sends the catalog in
// items the derivation has no measured copy of. Otherwise an incremental window compares its stored catalog and
// its stored base hash, and renders what the catalog comparison draws.
function checkedDelta(
  stored: JsonObject | undefined,
  from: DerivedFrom,
  turn: ComparedTurn,
): Delta {
  const uncompared = { catalog: [] };
  if (!turn.behind.reference) {
    return { ...deltaBlocks(undefined, from, true), ...uncompared };
  }
  if (turn.carried && turn.behind.world === undefined) {
    throw new Error(
      "an incremental window with a turn reference and no world baseline; Codex re-sends its tools declaration and base instructions there in items the derivation has no measured copy of, so use --live",
    );
  }
  if (!turn.carried || turn.opening.declaration === undefined) {
    return { ...deltaBlocks(stored, from), ...uncompared };
  }

  checkStoredBase(
    stored,
    turn.model,
    incrementalInstructions(from.document, from.trajectory, turn.opening),
  );
  const world = profileWorld(from.profile);
  const catalog = catalogUpdates(
    turn.opening.declaration,
    world.top_level_tools,
    stored?.top_level_tools,
    new Set(Object.keys(stringMap(world.tools) ?? {})),
  );

  return { ...deltaBlocks(stored, from), catalog };
}

// The model the thread resumes under (`previous_turn_settings`, from the last turn context): the document's,
// which the writer puts on every turn context it writes and settles the kept one to; none for a thread written
// with no turn context, which Codex opens under the configured model.
function previousTurnModel(
  plan: Pick<Plan, "lines">,
  document: SessionDocument,
  readModel: string | undefined,
): string | undefined {
  return writesTurnContext(plan) ? (modelOf(document.trajectory) ?? readModel) : undefined;
}

// A call of the active history no output of its own kind answers: Codex normalizes the reconstructed history
// with an aborted output for it, a `function_call_output` or a `custom_tool_call_output` by the call's kind
// (`ensure_call_outputs_present` in `normalize.rs`, run by `normalize_history` in `history.rs`), which the
// derivation does not render, so the thread is served by the live path; a call a compaction dropped is gone with
// its turn.
function refuseDanglingCalls(history: readonly OriginatedItem[]): void {
  const called = new Set<string>();
  const answered = new Set<string>();
  for (const { item } of history) {
    const type = String(item.type);
    if (!CALL_ITEM_TYPES.has(type) || typeof item.call_id !== "string") continue;
    const output = type.endsWith("_output");
    (output ? answered : called).add(
      `${output ? type.slice(0, -"_output".length) : type}:${item.call_id}`,
    );
  }
  const dangling = [...called].filter((key) => !answered.has(key));
  if (dangling.length > 0) {
    throw new Error(
      `${dangling.length} call(s) have no recorded output of their kind; Codex inserts an aborted output for each on resume, which the derivation has no copy of, so use --live`,
    );
  }
}

// Codex's turn-start event (`EventMsg::TurnStarted`, `task_started` on the wire, `protocol.rs`), the boundary of a
// replay segment; its rollback event (`ThreadRolledBack`), which drops user turns the derivation keeps.
const TURN_STARTED = "task_started";
const THREAD_ROLLED_BACK = "thread_rolled_back";

function isFullSnapshot(line: PlannedLine): boolean {
  return line.kind === "context" && line.line.type === "world_state" && line.line.payload.full;
}

function isTurnStart(line: PlannedLine): boolean {
  return (
    line.kind === "context" &&
    line.line.type === "event_msg" &&
    line.line.payload.type === TURN_STARTED
  );
}

// The replay segments of the lines, newest first: each turn-start event opens one (`rollout_reconstruction.rs`
// finalizes the active segment at the next older `TurnStarted`), the lines before the first standing as one.
function segmentsOf(lines: readonly PlannedLine[]): PlannedLine[][] {
  return [...partitionWhen(isTurnStart, lines)].reverse();
}

// What the writer lays after the last compaction, read as Codex replays it (`rollout_reconstruction.rs`): the
// compaction's replacement history bounds the replay, so the lines after it are cut into segments at each
// turn-start event and finalized newest first; a segment holds a context baseline when it has a user turn
// boundary or a full snapshot, and the newest such segment restores the turn reference when it holds a turn
// context. Without the reference Codex opens the window anew: measured on the lite route, it re-sends the tools
// declaration and the base item under fresh ids behind the history, then every block as at a first turn. The
// world is the latest full snapshot of the suffix with the patches after it, the lines before dropped unread.
// A baseline segment without a turn context leaves Codex's reference unset rather than cleared, so an older
// segment's may stand: that state is refused by name (GAPS `reconstruction`), as is a rollback event after the
// last compaction, which drops user turns the derivation keeps.
function behindTheTurn(lines: readonly PlannedLine[], steps: readonly Step[]): Behind {
  const after = lines.slice(lines.findLastIndex((line) => line.kind === "compacted") + 1);
  if (
    after.some(
      (line) =>
        line.kind === "context" &&
        line.line.type === "event_msg" &&
        line.line.payload.type === THREAD_ROLLED_BACK,
    )
  ) {
    throw new Error(
      "the rollout holds a thread_rolled_back event after its last compaction; Codex drops the rolled-back turns on resume, which the derivation does not model, so use --live",
    );
  }
  const hasBaseline = (segment: readonly PlannedLine[]): boolean =>
    segment.some(isFullSnapshot) ||
    segment.some(
      (line) =>
        line.kind === "item" &&
        line.slot.kind === "message" &&
        isUserTurn(steps[line.step] ?? { source: "system" }),
    );
  const segments = segmentsOf(after);
  const newest = segments.findIndex(hasBaseline);
  const baseline = newest < 0 ? undefined : segments[newest];
  const reference = baseline?.some(isTurnContextLine) === true;
  if (
    baseline !== undefined &&
    !reference &&
    segments
      .slice(newest + 1)
      .some((segment) => hasBaseline(segment) && segment.some(isTurnContextLine))
  ) {
    throw new Error(
      "a newer context baseline holds no turn context while an older one does; which reference Codex restores there is unmeasured, so use --live",
    );
  }
  const latest = after.findLastIndex(isFullSnapshot);

  return {
    reference,
    world:
      latest < 0
        ? undefined
        : foldWorld(
            after.slice(latest).flatMap((line) => (line.kind === "context" ? [line.line] : [])),
          ),
  };
}

// The prefix items around the history: the window's at the front, and behind the history the fresh pair of a
// lite window Codex opens anew, which then takes no prefix at the front (measured, with and without a declaration
// in the history). A compaction request keeps the window's own prefix, Codex compacting before it publishes the
// fresh context, and takes no base item when the history holds the persisted base fragment or a tools declaration
// (`compact.rs` empties the prompt's base instructions at either, whatever the current profile's route, so
// `client.rs` prepends none).
function windowPrefix(
  opening: Opening,
  window: WindowState,
  text: Instructions,
  turn: Turn & { readonly history: readonly OriginatedItem[] },
  minted: Minted,
): { readonly front: OriginatedItem[]; readonly behind: OriginatedItem[] } {
  const { kind, anew, threadId } = window;
  if (turn.type === "compact") {
    const front = turn.history.some(
      (entry) => entry.baseFragment || entry.item.type === DECLARATION_TYPE,
    )
      ? []
      : prefixItems(opening, kind, threadId, text.inherited, turn, minted);

    return { front, behind: [] };
  }
  if (!anew || opening.declaration === undefined) {
    return {
      front: prefixItems(opening, kind, threadId, text.inherited, turn, minted),
      behind: [],
    };
  }

  return {
    front: [],
    behind: prefixItems(opening, "new", threadId, text.incremental, turn, minted),
  };
}

/** What Codex injects at this turn: each block whose state differs from the stored world, every block without one. */
function deltaBlocks(
  stored: JsonObject | undefined,
  from: DerivedFrom,
  opened = false,
): Omit<Delta, "catalog"> {
  const { trajectory, profile, placement, configured, history } = from;
  // A project the `projects` table marks untrusted loads no project document (`load_project_instructions` returns
  // before reading), whatever the budget.
  const untrusted = projectTrust(configured.projects, trustLookup(placement)) === "untrusted";
  const skills = skillsBlock(profile, placement, {
    budget: skillsBudget(configured, catalogWindow(profile)),
    untrusted,
    path: configured.path,
  });
  // The skills state holds a flag beside its body; the body is the text the block carries, so it decides.
  const storedBody = isJsonObject(stored?.host_skills) ? stored.host_skills.body : undefined;
  const permissions = profileWorld(profile).permissions;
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
  const agents = agentsDelta(
    previousAgents(trajectory, stored, opened),
    placement,
    untrusted ? 0n : configured.budget,
  );
  const environment = environmentDelta(stored, exemplarBlock(profile, "environment_context"));

  return {
    developer,
    agents,
    environment:
      environment === undefined ? undefined : { kind: "environment_context", text: environment },
    tools: toolsDelta(stored, profile),
    sessions: opened ? undefined : sessionsBlock(history, profile),
  };
}

// The blocks in the order Codex's sections render them (`session/world_state.rs`, in `add_section` order): the
// AGENTS.md section before the developer sections, the environment after them, the deferred namespaces last. A
// first context (a new window, or the pair reasserted behind a written compaction) renders the AGENTS.md text and
// the environment with the turn's input, behind every other section (the input step's sections, `sections()` in
// `context/world_state/mod.rs`; measured with and without AGENTS.md); any other turn, a legacy window behind a
// written compaction included (measured), moves them there only when AGENTS.md text is loaded and changed
// (`with_input`, `group_environment`), the removal notice keeping the order.
function fragmentsOf(delta: Delta, first: boolean): Fragment[] {
  const under = (role: Fragment["role"], blocks: readonly (Block | undefined)[]): Fragment[] =>
    blocks.flatMap((block) => (block === undefined ? [] : [{ role, block }]));
  const developer = under("developer", delta.developer);
  const tools = under("developer", [delta.tools]);
  const agents = under("user", [
    delta.agents.kind === "none" ? undefined : { kind: "agents_md", text: delta.agents.block },
  ]);
  const environment = under("user", [delta.environment]);

  return first || delta.agents.kind === "loaded"
    ? [...developer, ...tools, ...agents, ...environment]
    : [...agents, ...developer, ...environment, ...tools];
}

// The items the blocks ride in: the command sessions block first (its section renders before every other), then
// the tool catalog's updates, then the blocks in their order, each run of blocks under one role an item.
// Measured: the first context's developer item before its user item; on a session moved to another workspace
// the removal notice first, the developer item, then the environment in a user item of its own; the catalog's
// items before them all; the sessions block before the catalog's items.
function injectedItems(
  profile: Profile,
  delta: Delta,
  first: boolean,
  minted: Minted,
): OriginatedItem[] {
  const mergeable = (fragment: Fragment): ContextUpdate => ({ placement: "mergeable", fragment });
  // The sessions fragment's section renders before the catalog's, the blocks' sections after.
  const sessions =
    delta.sessions === undefined ? [] : [mergeable({ role: "developer", block: delta.sessions })];
  const blocks = fragmentsOf(delta, first).map(mergeable);
  const catalog = catalogContext(delta.catalog, minted);

  return mergeUpdates([...sessions, ...catalog, ...blocks]).flatMap((run) =>
    "item" in run ? [run.item] : injectedItem(profile, run.role, run.blocks, minted),
  );
}

// The passthrough a harness block carries under the built-in provider; a catalog block never reaches here under
// one, catalogContext having refused the turn.
function blockAttribution(
  kind: Block["kind"],
): (typeof BLOCK_ATTRIBUTION)[keyof typeof BLOCK_ATTRIBUTION] {
  if (!(kind in BLOCK_ATTRIBUTION)) {
    throw new Error(
      `the ${kind} block's passthrough under the built-in provider is unmeasured, so use --live`,
    );
  }

  return BLOCK_ATTRIBUTION[kind as keyof typeof BLOCK_ATTRIBUTION];
}

// An injected item takes the exemplar's keys, under an id minted as Codex mints it at the turn and the passthrough
// the provider's shape asks for; it is the blocks it carries, each part naming its own kind.
function injectedItem(
  profile: Profile,
  role: "developer" | "user",
  blocks: readonly Block[],
  minted: Minted,
): OriginatedItem[] {
  if (blocks.length === 0) return [];

  const payload = exemplarOf(profile, `response_item.message.${role}`).payload;
  if (!isJsonObject(payload))
    throw new Error(`exemplar "response_item.message.${role}" has no payload`);

  const parts = blocks.map((block): Origin => ({ from: "injected", kind: block.kind }));
  const item = freshItem(
    {
      ...payload,
      id: `${MESSAGE_ID}_${v7()}`,
      content: blocks.map((block) => ({ type: "input_text", text: block.text })),
    },
    minted,
    true,
    minted.shape.attributed ? blocks.map((block) => blockAttribution(block.kind)) : [],
  );

  return [
    {
      item,
      origin: { from: "injected", kind: blocks.map((block) => block.kind).join(", ") },
      parts,
      baseFragment: false,
    },
  ];
}

function openingOf(liveInput: readonly JsonValue[]): Opening {
  const [first, second] = liveInput;
  if (!isJsonObject(first))
    throw new Error("the live request has no base developer item first in input");
  if (first.type !== DECLARATION_TYPE) return { declaration: undefined, base: first };
  if (!isJsonObject(second)) {
    throw new Error(
      "the live request opens on the tools declaration with no base developer item after it",
    );
  }

  return { declaration: first, base: second };
}

// The prefix the window takes (`client.rs`, the world state's prefix items): on the plain route the base item,
// under the v5 UUID of its text under the v5 UUID of the thread id in the OID namespace (`thread-context-ids`);
// on the lite route the tools declaration before it, both minted at a new window (v7, and Codex persists them),
// both derived in a legacy window (the declaration's id from its tools' JSON, the base's from its text), and
// neither in an incremental window, whose history carries the persisted pair. A compaction request declares no
// tools (its prompt is `Default` in `compact.rs`), so a legacy window's carries the base alone; an empty base
// text makes no item on either path. Under the built-in provider the base item carries its kind and provenance,
// and a new lite window's, which Codex records before sending, the turn's stamp too; the plain route's is rebuilt
// per request and never recorded, so it carries no stamp.
function prefixItems(
  opening: Opening,
  window: Window,
  threadId: string,
  text: string,
  turn: Turn,
  minted: Minted,
): OriginatedItem[] {
  const namespace = v5(threadId, NAMESPACE_OID);
  const base = (id: string): OriginatedItem[] =>
    text === ""
      ? []
      : [
          {
            item: freshItem(
              { ...opening.base, id, content: [{ type: "input_text", text }] },
              minted,
              window === "new" && opening.declaration !== undefined,
              [BLOCK_ATTRIBUTION[BASE_INSTRUCTIONS]],
            ),
            origin: { from: "injected", kind: BASE_INSTRUCTIONS },
            parts: [],
            baseFragment: false,
          },
        ];
  if (opening.declaration === undefined || (window !== "incremental" && turn.type === "compact")) {
    return base(`${MESSAGE_ID}_${v5(text, namespace)}`);
  }
  if (window === "incremental") return [];

  const tools = JSON.stringify(opening.declaration.tools ?? []);
  const declared = window === "new" ? v7() : v5(tools, namespace);
  const own = window === "new" ? v7() : v5(text, namespace);

  return [
    {
      item: { ...opening.declaration, id: `${DECLARATION_ID}_${declared}` },
      origin: { from: "injected", kind: DECLARATION_TYPE },
      parts: [],
      baseFragment: false,
    },
    ...base(`${MESSAGE_ID}_${own}`),
  ];
}

function fragmentHash(text: string): string {
  const hash = createHash("sha1").update(FRAGMENT_SALT);
  for (const component of [FRAGMENT_ROLE, text.replaceAll("\r\n", "\n")]) {
    const bytes = Buffer.from(component, "utf8");
    const count = Buffer.alloc(8);
    count.writeBigUInt64BE(BigInt(bytes.length));
    hash.update(count).update(bytes);
  }

  return hash.digest("hex");
}

// The instructions the thread inherits (`get_prompt_base_instructions`, `session/mod.rs`): the text the writer
// puts in the header, the trajectory's own, else the current model's, which the profile's live base item carries
// (the writer then writes no header and Codex renders its own). An ordinary or legacy prefix carries this text.
function inheritedInstructions(trajectory: TrajectoryWithSteps, opening: Opening): string {
  return baseInstructionsOf(trajectory) ?? textParts(opening.base)[0] ?? "";
}

/** The thread's instructions as an ordinary or legacy prefix carries them, and as an incremental window renders and hashes them. */
interface Instructions {
  readonly inherited: string;
  readonly incremental: string;
}

function instructionsOf(
  document: SessionDocument,
  trajectory: TrajectoryWithSteps,
  opening: Opening,
): Instructions {
  return {
    inherited: inheritedInstructions(trajectory, opening),
    incremental: incrementalInstructions(document, trajectory, opening),
  };
}

// The instructions an incremental window renders and hashes (`world_state.rs`): the current model's own under the
// kept header's model provenance, else the inherited text (a header without a provenance counts as the model's
// only when its text equals the rendered instructions, `session.rs`, where the two readings agree). The pair of a
// window opened anew carries this text.
function incrementalInstructions(
  document: SessionDocument,
  trajectory: TrajectoryWithSteps,
  opening: Opening,
): string {
  const provenance = keptExtension(document, trajectory.trajectory_id)?.rollout.meta.payload
    .base_instructions?.provenance;

  return provenance?.type === "model"
    ? (textParts(opening.base)[0] ?? "")
    : inheritedInstructions(trajectory, opening);
}

// An incremental window compares its stored model and base hash (`model`) with the current ones (`model.rs`), and
// sends replacement instructions the derivation has no copy of where they moved, so a stored world that disagrees
// with this turn's is refused by name.
function checkStoredBase(
  stored: JsonObject | undefined,
  model: string,
  instructions: string,
): void {
  if (!isDeepStrictEqual(stored?.model, { model, instructions: fragmentHash(instructions) })) {
    throw new Error(
      "the stored world's model and base instructions hash differ from this turn's; Codex re-sends its instructions in an item the derivation has no copy of, so use --live",
    );
  }
}

// An ordinary window announces a model other than the one its turns ran under in a `<model_switch>` developer
// item (`model.rs`, `ModelSwitchInstructions`), which the derivation has no copy of, so the switch is refused by
// name. That model is the stored world's, else the previous turn's, which Codex restores from the newest surviving
// context baseline (`rollout_reconstruction.rs`): the last turn context's model as the writer writes it.
function checkStoredModel(
  stored: JsonObject | undefined,
  model: string,
  previousTurn: string | undefined,
): void {
  const previous = storedModel(stored) ?? previousTurn;
  if (previous !== undefined && previous !== model) {
    throw new Error(
      `the stored world names the model ${previous} and this turn ${model}; Codex announces the switch in a developer item the derivation has no copy of, so use --live`,
    );
  }
}

// The live body of the turn's kind. Under the built-in provider the compaction goes through the provider's own
// route (`compact_remote_v2`), which the recorder cannot answer, so the profile built there holds no compaction
// body and a fenced live run fails the turn before sampling: a thread past its limit refuses by name there.
function liveBody(profile: Profile, turn: Turn): JsonObject {
  const body = turn.type === "compact" ? profile.request.compact : profile.request.turn;
  if (body === null) {
    const ref = `${profile.harness.name}@${profile.harness.version}`;
    const route =
      profile.provider === undefined
        ? "use --live"
        : `under the provider ${profile.provider} Codex compacts through the provider's own route (compact_remote_v2), which the recorder cannot answer, so no fenced run measures it, --live included`;
    throw new Error(`the profile of ${ref} holds no live compaction request; ${route}`);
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

  return items.flatMap(({ item, line }, index) => {
    if (item.type === CONFIGURATION_UPDATE_TYPE && !harnessAuthored(line?.metadata)) {
      return [];
    }

    return [
      {
        item,
        origin: itemOrigin(item, stepId),
        parts: index === message ? blocks : [],
        baseFragment: isBaseFragmentItem(item),
      },
    ];
  });
}

// A step's items, then the outputs of its calls. A base step's go like any other's: Codex replays a stored base
// item beside the prefix it rebuilds (measured on 0.179.0 under the probe name, the text twice in the request).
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
  const { items, rebuilt } = builder.history(compaction, since);
  if (items.length !== retained.length + 1) {
    throw new Error(
      `the replacement history holds ${items.length} items for ${retained.length} retained and one summary`,
    );
  }

  // A kept history's effort update carries its flag in the history's own metadata list, at the same index.
  const metadata = rebuilt
    ? []
    : (extensionOf<CompactionExtension>(compaction)?.compacted?.payload
        .replacement_history_metadata ?? []);

  return items.flatMap((item, index) => {
    if (item.type === CONFIGURATION_UPDATE_TYPE && !harnessAuthored(metadata[index])) return [];

    return [
      {
        item,
        origin: retained[index]?.origin ?? summary,
        parts: retained[index]?.parts ?? [],
        baseFragment: isBaseFragmentItem(item),
      },
    ];
  });
}

// The rollout's items: at each compaction its replacement history in place of all before it; each as the provider
// receives it, a stored effort update among them only where the model takes effort updates
// (`build_responses_request_base` filters them out otherwise).
function historyItems(
  trajectory: TrajectoryWithSteps,
  builder: ItemBuilder,
  shape: WireShape,
): OriginatedItem[] {
  const ids = stepIdsOf(trajectory);
  let items: OriginatedItem[] = [];
  let since: Step[] = [];
  for (const step of trajectory.steps) {
    if (step.compaction !== undefined) {
      items = historyOf(ids, step, since, builder);
      since = [...retainedAcross(since), step];
      continue;
    }

    items.push(...stepItems(ids, step, builder));
    since.push(step);
  }

  return items
    .filter(
      (entry) => shape.effortUpdate !== undefined || entry.item.type !== CONFIGURATION_UPDATE_TYPE,
    )
    .map((entry) => ({ ...entry, item: sentItem(entry.item, shape) }));
}

// The window the turn opens (`current_window_uses_incremental_tools`): new with no step at all, incremental while
// the history holds the tools declaration, legacy otherwise.
function windowOf(trajectory: TrajectoryWithSteps, history: readonly OriginatedItem[]): Window {
  if (trajectory.steps.length === 0) return "new";

  return history.some((entry) => entry.item.type === DECLARATION_TYPE) ? "incremental" : "legacy";
}

// The context window Codex is in: the newest compaction's, else the thread's first from session_meta, else one
// minted here, as the reconstruction leaves a thread with neither no window id and the session mints one
// (rollout_reconstruction.rs); a stored id that is not a UUIDv7 is one Codex discards and mints over
// (`ContextWindowId::validated`, there).
function contextWindowId(document: SessionDocument, trajectory: TrajectoryWithSteps): string {
  const compactions = trajectory.steps.flatMap(
    (step) => extensionOf<CompactionExtension>(step)?.compacted?.payload.window_id ?? [],
  );
  const newest = compactions.at(-1);
  if (newest !== undefined) return validWindowId(newest);

  const meta = keptExtension(document, trajectory.trajectory_id)?.rollout.meta.payload as
    | JsonObject
    | undefined;

  return validWindowId(
    isJsonObject(meta?.context_window) ? meta.context_window.window_id : undefined,
  );
}

// The position of the version nibble in a hyphenated UUID (`xxxxxxxx-xxxx-Vxxx-...`), the one Codex reads.
const VERSION_NIBBLE = 14;

// A stored window id as Codex keeps one: a 128-bit value in any spelling whose version nibble is 7
// (`ContextWindowId::parse`: uuid-rs's `parse_str`, then `get_version_num() == 7`, the variant bits unread), in
// its hyphenated spelling; else a fresh one, an unstable span the check masks as it masks every minted id.
function validWindowId(stored: unknown): string {
  const spelled = typeof stored === "string" ? uuidSpelled(stored) : undefined;

  return spelled !== undefined && spelled[VERSION_NIBBLE] === "7" ? spelled : v7();
}

// The live body with this turn's input and model, the thread's cache key, and the metadata minted for the turn, an
// ordinary turn's effort among it: a compaction's carries none (`compaction_responses_metadata_for_window` applies
// no execution metadata; measured on the recorded pair), so the caller passes none for one.
function requestBody(
  wire: JsonObject,
  input: readonly OriginatedItem[],
  model: string,
  home: string,
  ids: TurnIds,
  effort: string | undefined,
): JsonObject {
  const body: Record<string, JsonValue> = {
    ...wire,
    model,
    input: input.map((entry) => entry.item),
  };
  if (wire.prompt_cache_key !== undefined) body.prompt_cache_key = ids.threadId;
  if (isJsonObject(wire.client_metadata)) {
    body.client_metadata = clientMetadata(wire.client_metadata, ids, home, model, effort);
  }

  return body;
}

/** The profile's live input of the turn's kind, and the body and items' shape as the thread's settings leave them. */
interface SettledLive {
  readonly liveInput: JsonValue[];
  readonly settled: SettledRequest;
}

// The live body of the turn's kind with the home's and the thread's settings rendered into it; the turn body
// decides the items' shape, since a compaction request keeps the stored effort updates by the same gate.
function settledLive(
  profile: Profile,
  asked: Turn,
  configured: ConfiguredSettings,
  record: SettingsRecord | undefined,
): SettledLive {
  const live = liveBody(profile, asked);
  const liveInput = Array.isArray(live.input) ? live.input : [];
  const turnInput = Array.isArray(profile.request.turn.input) ? profile.request.turn.input : [];
  const settled = settleRequest(
    configured,
    record,
    structuredClone(live),
    wireShape(liveInput, turnInput),
    profile.provider !== undefined,
  );

  return { liveInput, settled };
}

// The provider the launcher lays for the thread: the one the written thread resumes under (`writtenProvider`: the
// trajectory's provider on the header where it names one, that value on every settings event), under the
// launcher's rule on a built-in (`launchedProvider`); the kept header's own is rewritten, so it is not read.
function laidProvider(trajectory: TrajectoryWithSteps): string {
  return launchedProvider(writtenProvider(trajectory.trajectory));
}

// What the resumed home and thread bring that the fence's never did stops every turn kind, a compaction too: the
// dynamic tools the thread restores, and one of the launcher's own config.toml keys set away from the laid value.
function refuseUnmeasuredResume(
  trajectory: TrajectoryWithSteps,
  kept: ReturnType<typeof keptExtension>,
  profile: Profile,
  config: ReturnType<typeof homeConfig>,
  model: string,
): void {
  refuseRestoredTools(
    restoredDynamicTools(trajectory.steps, kept, profile, trajectory.trajectory_id),
  );
  refuseHomeDifference(homeDifference(config, laidTable(model, laidProvider(trajectory))));
}

/**
 * The request Codex would send for `turn` on the document's root trajectory, parsed into the neutral form; the
 * placement's files decide the skills listing and the AGENTS.md text, the profile's filled blocks the rest.
 *
 * @param slots - the caller's fixed slot values; `model` defaults to the trajectory's, then the last kept turn
 * context's (the model in effect when the trajectory names none), then the live request's
 * @throws {Error} the profile holds no live request of the turn's kind, lacks a block or an exemplar a step
 * needs, a step has no Codex form, the home's config.toml holds a value Codex's loader refuses or a key no fenced
 * run measured, a compact turn finds no threshold in config.toml nor a window in the profile, or a placement file
 * cannot be read for a reason other than its absence
 */
export function deriveRequest(
  document: SessionDocument,
  profile: Profile,
  turn: Turn,
  placement: Placement,
  slots: SlotValues,
): Request {
  const trajectory = rootTrajectory(document.trajectory);
  const config = homeConfig(placement.home);
  const configured = configuredSettings(config);
  const threadId = threadIdOf(trajectory.trajectory_id);
  const kept = keptExtension(document, trajectory.trajectory_id);
  const context = kept?.rollout.lines ?? [];
  const plan = planLines(trajectory.steps, context, laterHeaderOrdinals(kept));
  const recordedUnder = kept?.rollout.meta.payload.id;
  const resumed = resumeState(
    trajectory,
    plan.lines,
    typeof recordedUnder === "string" ? [threadId, recordedUnder] : [threadId],
    profile,
  );
  const asked = askedTurn(turn, resumed, configured);
  const { liveInput, settled } = settledLive(profile, asked, configured, resumed.record);
  // The turn's id and its creation time are minted once: the metadata and every fresh item's passthrough carry them.
  const minted: Minted = { shape: settled.shape, turnId: v7(), createTime: Date.now() / 1000 };
  const opening = openingOf(liveInput);
  const builder = new ItemBuilder(profile, document.blobs, {
    id: threadId,
    steps: trajectory.steps,
    context,
  });
  const history = historyItems(trajectory, builder, minted.shape);
  refuseDanglingCalls(history);
  const window = windowOf(trajectory, history);
  // An incremental window of the lite route carries the persisted pair as history and compares its stored
  // catalog; every other window takes the prefix.
  const carried = opening.declaration !== undefined && window === "incremental";
  const text = instructionsOf(document, trajectory, opening);
  const windows = trajectory.steps.filter((step) => step.compaction !== undefined).length;
  const readModel = context.findLast((entry) => entry.type === "turn_context")?.payload.model;
  const model =
    slots.model ?? modelOf(document.trajectory) ?? readModel ?? String(settled.wire.model ?? "");
  const behind = behindTheTurn(plan.lines, trajectory.steps);
  const stored = behind.world;
  refuseUnmeasuredResume(trajectory, kept, profile, config, model);
  // The model the thread resumes under is checked on every turn, since Codex restores the persisted one and a
  // `--model` naming another announces the switch.
  checkStoredModel(stored, model, previousTurnModel(plan, document, readModel));
  // A compaction that fires before the turn runs before the context updates are recorded (`run_pre_sampling_compact`
  // in `turn.rs`), so its request carries the history and the prompt alone, and no world is compared for it.
  const injected =
    asked.type === "compact"
      ? []
      : injectedItems(
          profile,
          checkedDelta(
            stored,
            { document, trajectory, profile, placement, configured, history },
            { carried, behind, model, opening },
          ),
          !behind.reference,
          minted,
        );
  const prefix = windowPrefix(
    opening,
    { kind: window, anew: !behind.reference, threadId },
    text,
    { ...asked, history },
    minted,
  );
  const input = latestAdjacentUpdates([
    ...prefix.front,
    ...history,
    ...prefix.behind,
    ...injected,
    ...turnEntries(asked, liveInput, minted),
  ]);
  const body = requestBody(
    settled.wire,
    input,
    model,
    placement.home,
    {
      threadId,
      turnId: minted.turnId,
      windows,
      contextWindow: contextWindowId(document, trajectory),
    },
    asked.type === "compact" ? undefined : settled.effort,
  );

  return originated(openaiResponses.parse(body, profile.harness), input);
}

// The parsed request with each message's origin and each part's, in input order.
function originated(parsed: Request, input: readonly OriginatedItem[]): Request {
  return withOrigins(parsed, {
    system: [],
    messages: input.map((entry) => entry.origin),
    parts: input.flatMap((entry, message) =>
      entry.parts.flatMap((origin, part): PartOrigin[] =>
        origin === undefined ? [] : [{ message, part, origin }],
      ),
    ),
  });
}

/**
 * Where Codex prints a slot: nowhere for git state and a token budget at this version (`environment.rs` writes
 * neither), so a literal `false` or a count in its prose is never marked as one; the workspace path XML-escaped
 * inside the `<cwd>` and `<root>` tags (the escaped sites first, so a plain path marks those sites by their form
 * too); every other value wherever it stands.
 */
export function slotSite(name: SlotName, value: string): SlotSites {
  const raw: SlotSite = { before: "", text: value };
  if (name !== "cwd") return [raw];

  const escaped = encodeEntities(value, { mode: "specialChars", level: "xml" });
  const [cwd, root] = XML_PATH_TAGS;

  return [
    { before: cwd, text: escaped, form: XML_FORM },
    { before: root, text: escaped, form: XML_FORM },
    raw,
  ];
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

/** What varies where the two probe runs disagreed, by the token around the span: a UUIDv7 is `minted-id`, the turn's millisecond start `turn-start`, a bare number leaf (a fresh item's creation time) `create-time`; anything else is nobody's. */
export const unstableSpan = spanNamer(UNSTABLE_RULES);
