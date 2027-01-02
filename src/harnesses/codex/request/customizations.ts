// The placement's files as Codex renders them into the turn's blocks: the skills listing and the AGENTS.md text.
// The skills, permissions, environment and tools blocks clone an exemplar off the profile's live request; the
// AGENTS.md block is built from the files alone. An exemplar's place is found in the marked input, where every
// literal stands, and the fill rewrites each string in place, so the place holds in the filled input. The skills
// exemplar is cut marked, so a path spelling a line break adds no entry.

// Both the home and a project directory are read for the override before the plain file (`codex-home/src/instructions`,
// `agents_md.rs`).

import { basename, join, posix, relative, sep } from "node:path";
import { Option, Schema } from "effect";
import { countBy, maxBy, trimEnd, uniq, uniqBy } from "es-toolkit";
import {
  CST,
  type Document,
  isAlias,
  isMap,
  isPair,
  isScalar,
  isSeq,
  type Node,
  type Pair,
  parseDocument,
  parse as parseYaml,
  type Scalar,
  visit,
  type YAMLMap,
} from "yaml";
import {
  type FilledProfile,
  fillText,
  type SlotRenderer,
  type SlotRules,
} from "../../../profile/measure/slots.ts";
import type { Profile, SlotValues } from "../../../profile/store/records.ts";
import { readEntrySync } from "../../../sandbox/process/placement.ts";
import {
  type LaidView,
  type ViewKind,
  viewCanonical,
  viewEntries,
  viewFile,
  viewKind,
  viewMkdir,
  viewOf,
  viewRemove,
  viewWrite,
} from "../../../sandbox/view/view.ts";
import {
  byUtf8Bytes,
  type FieldKey,
  fieldPath,
  isJsonObject,
  type JsonObject,
  type JsonValue,
} from "../../../shared/json.ts";
import { asciiFolded, errorCode, within } from "../../../shared/paths.ts";
import {
  homeViewOf,
  hostView,
  identityOf,
  isDirectoryAt,
  isFileAt,
  isLaidIdentity,
  type ListedEntry,
  laidIdentityOf,
  readdirAt,
  resolveIn,
  type View,
} from "../../contract/placement/view.ts";
import {
  type HomePath,
  type Placement,
  type ReadPath,
  spelledUnder,
} from "../../contract/records/records.ts";
import { CONFIG_FILE } from "../config/file.ts";
import {
  hooksFileBeside,
  instructionDirectories,
  PROJECT_LAYER_DIR,
  projectLayerDirectories,
  skillProjectDirectories,
} from "../config/trust.ts";
import {
  injectedOpening,
  SKILLS_INSTRUCTIONS_CLOSE,
  SKILLS_INSTRUCTIONS_OPEN,
} from "../harness/blocks.ts";
import { fileBytes, fileText, isAbsent, utf8Text } from "../harness/files.ts";
import type { InjectedKind } from "../harness/records.ts";
import { isUserInstructionsText } from "../resumed/replay.ts";
import { retainsFragment } from "../resumed/updates.ts";
import { exemplarOf } from "../store/items.ts";
import { trimWhiteSpace } from "../store/util.ts";
import { checkListing, type ListingBudget } from "./listing.ts";
import type { OriginatedItem } from "./wire.ts";

// The two names as a directory is read for them: the override first, the plain file where it is absent.
const AGENTS_PATHS: readonly ReadPath[] = [
  { path: "AGENTS.override.md", kind: "instruction file" },
  { path: "AGENTS.md", kind: "instruction fallback" },
];
const AGENTS_FILES = AGENTS_PATHS.map((entry) => entry.path);

const PROJECT_DOC_SEPARATOR = "\n\n--- project-doc ---\n\n";

const DOC_SEPARATOR = "\n\n";

const AGENTS_REPLACED =
  "These AGENTS.md instructions replace all previously provided AGENTS.md instructions.";

const AGENTS_REMOVED = "The previously provided AGENTS.md instructions no longer apply.";

const SKILLS_HEADING = "## Skills";

const ROOTS_HEADING = "### Skill roots";

const LIST_HEADING = "### Available skills";

const USAGE_HEADING = "### How to use skills";

/**
 * What the model last saw of the AGENTS.md text, as Codex's own section keeps it: the snapshot's text and
 * directory; unknown when only the history holds a block; absent when it saw none.
 */
type PreviousAgents =
  | { readonly kind: "absent" }
  | { readonly kind: "unknown" }
  | { readonly kind: "known"; readonly text?: string; readonly directory?: string };

export function textParts(item: JsonValue): string[] {
  if (!isJsonObject(item) || item.type !== "message" || !Array.isArray(item.content)) return [];

  return item.content.flatMap((part) =>
    isJsonObject(part) && typeof part.text === "string" ? [part.text] : [],
  );
}

/** Where an input carries a text: the item and the part of its content. */
interface InputPlace {
  readonly item: number;
  readonly part: number;
}

function inputItems(profile: Profile): JsonValue[] {
  return Array.isArray(profile.request.turn.body.input) ? profile.request.turn.body.input : [];
}

// The live request carries the block of each kind the probe's first turn injected; it is the exemplar of the
// block's prose and layout. Found in the marked input, where every literal the probe printed (an item's type, the
// block's opening) stands as printed: the build marks a name slot at its declared sites alone, and a path is the
// sandbox's own.
function findExemplarPlace(
  marked: Profile,
  kind: Exclude<InjectedKind, "base_instructions" | "developer_instructions">,
): InputPlace | undefined {
  const opening = injectedOpening(kind);
  for (const [item, entry] of inputItems(marked).entries()) {
    if (!isJsonObject(entry) || entry.type !== "message" || !Array.isArray(entry.content)) continue;
    const part = entry.content.findIndex(
      (candidate) =>
        isJsonObject(candidate) &&
        typeof candidate.text === "string" &&
        candidate.text.startsWith(opening),
    );
    if (part !== -1) return { item, part };
  }

  return undefined;
}

function exemplarPlace(
  profiles: FilledProfile,
  kind: Exclude<InjectedKind, "base_instructions" | "developer_instructions">,
): InputPlace {
  const place = findExemplarPlace(profiles.marked, kind);
  if (place === undefined) {
    const { name, version } = profiles.marked.harness;
    throw new Error(`the profile of ${name}@${version} holds no ${kind} block to derive from`);
  }

  return place;
}

/** The filled block of `kind` where the live body carries one, nothing otherwise. */
export function findExemplarBlock(
  profiles: FilledProfile,
  kind: Exclude<InjectedKind, "base_instructions" | "developer_instructions">,
): string | undefined {
  const place = findExemplarPlace(profiles.marked, kind);

  return place === undefined ? undefined : inputText(profiles.filled, place);
}

function inputText(profile: Profile, place: InputPlace): string {
  const entry = inputItems(profile)[place.item];
  const part =
    isJsonObject(entry) && Array.isArray(entry.content) ? entry.content[place.part] : undefined;
  if (!isJsonObject(part) || typeof part.text !== "string") {
    throw new Error(
      `the profile's input carries no text at item ${place.item}, part ${place.part}`,
    );
  }

  return part.text;
}

/** The filled block of `kind`, read as the request sends it. */
export function exemplarBlock(
  profiles: FilledProfile,
  kind: Exclude<InjectedKind, "base_instructions" | "developer_instructions">,
): string {
  return inputText(profiles.filled, exemplarPlace(profiles, kind));
}

// The marked block of `kind`, where a derive cuts lines and tags, since no path value can spell one there.
function markedExemplar(
  profiles: FilledProfile,
  kind: Exclude<InjectedKind, "base_instructions" | "developer_instructions">,
): string {
  return inputText(profiles.marked, exemplarPlace(profiles, kind));
}

/** What fills a marked exemplar line as the profile is filled: the turn's slot values, the plug-in's site renderer and its slot rules. */
export interface SlotFilling {
  readonly slots: SlotValues;
  readonly render: SlotRenderer;
  readonly rules: SlotRules;
}

/** What bounds the skills listing beside the files: Codex's token budget for it, and the project root markers. */
interface ListingBounds {
  /** The token budget, from `skillsBudget`. */
  readonly budget: ListingBudget;

  /** The project root markers, from `rootMarkers`. */
  readonly markers: readonly string[];
}

// The section Codex closes the listing on for a model whose catalog row sets `include_skills_usage_instructions`
// (`from_skill_lines`, `ext/skills/src/fragments.rs`; `gpt-5.5` alone at the tag), copied from the exemplar as it
// stands, since the text names no path.
function usageSection(lines: readonly string[]): string[] {
  const heading = lines.indexOf(USAGE_HEADING);

  return heading === -1 ? [] : lines.slice(heading, -1);
}

// Codex shows a root and a skill's path with every backslash a forward slash (`provider/host.rs`).
function shownPath(path: string): string {
  return path.replaceAll("\\", "/");
}

/** The listing's alias plan: the listed skills in alias order, the alias roots in order, and a skill path's alias and the rest of it under that root, given the root that found the skill. */
interface AliasPlan {
  readonly listed: readonly { root: SkillRoot; skill: Skill }[];
  readonly roots: readonly string[];
  shorten(path: string, root: SkillRoot): [number, string];
}

/** One alias root: the path Codex shows for it, and whether the fence lays it (a home entry under the sandbox's root) or binds it (the tree's, this host's), by which two roots of one spelling are told. */
interface AliasRoot {
  readonly named: string;
  readonly laid: boolean;
}

// A plugin marketplace's layout (`host_aliases.rs`): the deepest directory under a `plugins/cache` on the way to a
// path is the marketplace, and the two names below it the plugin and its version; the path is read by its names, an
// empty one (a doubled slash) no name, as Rust's `Path` walks its components.
function marketplaceDepth(names: readonly string[]): number | undefined {
  for (let depth = names.length - 1; depth >= 2; depth -= 1) {
    if (names[depth - 1] === "cache" && names[depth - 2] === "plugins") return depth;
  }

  return undefined;
}

function pathNames(path: string): { readonly lead: string; readonly names: string[] } {
  return { lead: path.startsWith("/") ? "/" : "", names: path.split("/").filter(Boolean) };
}

function marketplaceOf(path: string): string | undefined {
  const { lead, names } = pathNames(path);
  const depth = marketplaceDepth(names);

  return depth === undefined ? undefined : lead + names.slice(0, depth + 1).join("/");
}

function pluginVersionOf(path: string): string | undefined {
  const { lead, names } = pathNames(path);
  const depth = marketplaceDepth(names);
  if (depth === undefined || names.length < depth + 3) return undefined;

  return lead + names.slice(0, depth + 3).join("/");
}

// The aliases (`render_dedup.rs`, `host_aliases.rs`, `aliases.rs`): the listed skills in the order a root with any
// skill first reaches their canonical roots, hidden skills counted; each skill's alias root is its canonical root, or
// the marketplace directory above it where the root sits under `plugins/cache/<marketplace>/<plugin>/<version>` and
// is that version's one listed skill; one alias per distinct alias root in that order, two roots of one spelling
// distinct where the fence lays one and binds the other (a home entry and the tree's directory at the same
// spelling); a path is shortened by the longest alias root that prefixes it, which may be another root than the one
// that found the skill, and among aliases of that one spelling by the alias of the root that found it.
function aliasPlanOf(roots: readonly SkillRoot[]): AliasPlan {
  const keyOf = (alias: AliasRoot): string => `${alias.laid ? "laid" : "bound"} ${alias.named}`;
  const rootOf = (root: SkillRoot): AliasRoot => ({
    named: shownPath(root.named),
    laid: isLaidIdentity(root.identity),
  });
  const ordered = uniq(roots.map((root) => keyOf(rootOf(root))));
  const listed = roots
    .flatMap((root) =>
      root.skills.filter((skill) => skill.listed).map((skill) => ({ root, skill })),
    )
    .toSorted(
      (a, b) => ordered.indexOf(keyOf(rootOf(a.root))) - ordered.indexOf(keyOf(rootOf(b.root))),
    );
  const versions = countBy(listed, ({ root }) => pluginVersionOf(shownPath(root.named)) ?? "");
  const aliasOf = (root: SkillRoot): AliasRoot => {
    const own = rootOf(root);
    const version = pluginVersionOf(own.named);

    return version !== undefined && versions[version] === 1
      ? { ...own, named: marketplaceOf(own.named) ?? own.named }
      : own;
  };
  const aliased = uniqBy(
    listed.map(({ root }) => aliasOf(root)),
    keyOf,
  );

  return {
    listed,
    roots: aliased.map((alias) => alias.named),
    shorten(path, root) {
      // The root's spelling less any trailing slash, as `root_for_locator` strips it.
      const base = (named: string): string => trimEnd(named, "/");
      const holding = aliased.filter((alias) => path.startsWith(`${base(alias.named)}/`));
      const longest = maxBy(holding, (alias) => base(alias.named).length);
      if (longest === undefined) return [0, path];
      const own = aliasOf(root);
      const chosen =
        holding.find((alias) => alias.named === longest.named && alias.laid === own.laid) ??
        longest;

      return [aliased.indexOf(chosen), path.slice(base(chosen.named).length + 1)];
    },
  };
}

/**
 * The skills block for a placement: the exemplar's prose, the roots from the files in their order, the entries in
 * Codex's order (`render.rs` in the source): the system root's, the project roots', the user roots', by name
 * within a rank, by the SKILL.md's resolved path within a name; the listing checked against Codex's budget; the
 * usage section where the exemplar closes on one; nothing where no skill is listed, since Codex renders no fragment
 * for a catalog without an entry (`PreparedSkillCatalog::render`, `render_dedup.rs`). Trust gates no root: a project
 * the `projects` table marks untrusted listed its `.codex/skills` and `.agents/skills` skills alike (measured at
 * 0.180.0).
 */
export function skillsBlock(
  profiles: FilledProfile,
  view: View,
  placement: Placement,
  filling: SlotFilling,
  bounds: ListingBounds,
): string | undefined {
  // The exemplar's lines are cut marked, where no root path spells a line break, and each read filled under the
  // plug-in's own rules, as the profile is, so a path marker in a line spells its value and a zone marker the root's.
  const lines = markedExemplar(profiles, "skills_instructions")
    .split("\n")
    .map((line) => fillText(line, filling.slots, filling.render, filling.rules));
  const intro = lines[lines.indexOf(SKILLS_HEADING) + 1];
  if (intro === undefined) {
    throw new Error("the profile's skills block has no line after its heading");
  }

  const roots = skillRoots(view, placement, systemRootOf(profiles.filled), bounds.markers);
  const plan = aliasPlanOf(roots);
  const entries = plan.listed
    .map(({ root, skill }) => {
      const file = shownPath(
        skill.directory === "" ? SKILL_FILE : `${skill.directory}/${SKILL_FILE}`,
      );
      const absolute = `${shownPath(root.named)}/${file}`;
      const [index, under] = plan.shorten(absolute, root);

      return {
        rank: root.rank,
        name: skill.name,
        canonical: skill.canonical,
        aliased: `- ${skill.name}: (file: r${index}/${under})`,
        absolute: `- ${skill.name}: (file: ${absolute})`,
      };
    })
    .toSorted(
      (a, b) =>
        a.rank - b.rank || byUtf8Bytes(a.name, b.name) || byUtf8Bytes(a.canonical, b.canonical),
    );
  if (entries.length === 0) return undefined;

  const table = plan.roots.map((named, index) => `- \`r${index}\` = \`${named}\``);
  // The rows alone are priced: Codex charges a host listing's usage section nothing (`aliased_metadata_overhead_cost`).
  checkListing(intro, table, entries, bounds.budget);
  const body = [
    SKILLS_HEADING,
    intro,
    ROOTS_HEADING,
    ...table,
    LIST_HEADING,
    ...entries.map((entry) => entry.aliased),
    ...usageSection(lines),
  ];

  return `${SKILLS_INSTRUCTIONS_OPEN}\n${body.join("\n")}\n${SKILLS_INSTRUCTIONS_CLOSE}`;
}

// The first candidate name in a directory that is a regular file, as Codex selects a project document, declared
// where it is one (`isFileAt`); a name that is absent or not a regular file is passed over.
function regularFile(view: View, directory: string, names: readonly string[]): string | undefined {
  return names.map((name) => join(directory, name)).find((path) => isFileAt(view, path));
}

// The project documents from the project root down to the workspace, the first candidate file of each directory,
// under the home's byte budget (`project_doc_max_bytes`, `agents_md.rs`), shared root first: a document past the
// remainder is cut at the byte (a cut character reads as U+FFFD, as Codex's lossy decode has it), and nothing is
// read once the budget is spent, a budget of zero reading none. The budget is a `usize`, so it stays a bigint
// until a document's own length bounds it.
function projectDocuments(view: View, budget: bigint, markers: readonly string[]): string[] {
  const documents: string[] = [];
  let remaining = budget;
  for (const directory of instructionDirectories(view, markers)) {
    if (remaining === 0n) break;

    const path = regularFile(view, directory, AGENTS_FILES);
    const bytes = path === undefined ? undefined : fileBytes(view, path);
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
function homeInstructions(view: View, home: string): string | undefined {
  for (const name of AGENTS_FILES) {
    const trimmed = fileText(view, join(home, name))?.trim();
    if (trimmed !== undefined && trimmed !== "") return trimmed;
  }

  return undefined;
}

/** The home's instructions, then the project documents, the first of which the project-doc marker introduces; nothing for a placement without any. */
export function agentsText(
  view: View,
  placement: Placement,
  budget: bigint,
  markers: readonly string[],
): AgentsText | undefined {
  const documents = projectDocuments(view, budget, markers);
  let text = homeInstructions(homeViewOf(view, placement), placement.home);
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
  view: View,
  placement: Placement,
  budget: bigint,
  markers: readonly string[],
): AgentsDelta {
  const agents = agentsText(view, placement, budget, markers);
  const directory = agents?.project === true ? view.claim : undefined;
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

// Codex's skill roots and skills as the fence lays them and Codex leaves them before discovery (`host_roots.rs`,
// `loader/discovery.rs`, `skills/src/parser.rs`, `install_system_skills` in `skills/src/lib.rs`): each root read as a
// view of what the fence lays, the home's `skills` with the system root installed as Codex installs it, the SKILL.md
// files walked and parsed as Codex parses them, every path named as the harness sees it inside the fence.
const SKILL_FILE = "SKILL.md";
const SKILL_INTERFACE = posix.join("agents", "openai.yaml");
const USER_SKILLS = "skills";
const SYSTEM_DIR = ".system";
const SYSTEM_SKILLS = join(USER_SKILLS, SYSTEM_DIR);
const SYSTEM_MARKER = ".codex-system-skills.marker";
const AGENTS_SKILLS = join(".agents", "skills");
const PROJECT_SKILLS = join(PROJECT_LAYER_DIR, USER_SKILLS);

/** The home's installation id file, read for the request's identity. */
export const INSTALLATION_FILE = "installation_id";

/**
 * The home paths every placement lays, the configured compaction prompt file apart (`configuredHomePaths`): the
 * home's skills, its AGENTS files, its installation id, its config.toml and the hooks file beside it (the hooks page
 * places it there), and the `.agents/skills` host root under the user home.
 */
export const HOME_PATHS: readonly HomePath[] = [
  { root: "home", path: USER_SKILLS, kind: "skill root" },
  ...AGENTS_PATHS.map((entry): HomePath => ({ root: "home", ...entry })),
  { root: "home", path: INSTALLATION_FILE, kind: "config file" },
  { root: "home", path: CONFIG_FILE, kind: "config file" },
  { root: "home", path: hooksFileBeside(""), kind: "hook file" },
  { root: "userHome", path: AGENTS_SKILLS, kind: "skill root" },
];

/** What Codex reads under the workspace for a request, the project root where the workspace is one: its AGENTS files, its project layer's config.toml, hooks file and skills, and its `.agents/skills` root. */
export const WORKSPACE_PATHS: readonly ReadPath[] = [
  ...AGENTS_PATHS,
  { path: join(PROJECT_LAYER_DIR, CONFIG_FILE), kind: "config file" },
  { path: hooksFileBeside(PROJECT_LAYER_DIR), kind: "hook file" },
  { path: PROJECT_SKILLS, kind: "skill root" },
  { path: AGENTS_SKILLS, kind: "skill root" },
];

/** The exemplar the build keeps the installed set under: what the probe measured in the built home's system root. */
export const INSTALLED_SKILLS_EXEMPLAR = "installed_skills";

/** The exemplar the build keeps the system root's marker under: the fingerprint of its embedded skills the probe's binary wrote (`install_system_skills`). */
export const SYSTEM_MARKER_EXEMPLAR = "system_marker";

// One skill Codex's install writes into the system root, as the probe measures it under the built home: its
// directory, the name its SKILL.md gives, and whether its interface file leaves implicit invocation on.
const InstalledSkillSchema = Schema.Struct({
  directory: Schema.String,
  name: Schema.String,
  listed: Schema.Boolean,
});
const InstalledSkillsSchema = Schema.Array(InstalledSkillSchema);
const decodeInstalledSkills = Schema.decodeUnknownOption(InstalledSkillsSchema);

/** One skill of the installed set, as the probe measured it. */
export type InstalledSkill = Schema.Schema.Type<typeof InstalledSkillSchema>;

/** A YAML document as a value, and what of it lies outside the grammar the derivation composes, each named. */
interface YamlValue {
  readonly value: unknown;
  readonly refused: readonly string[];
}

// A scalar's style, off the source token the parser keeps on the node: a quoted scalar holding an escape (a backslash
// in double quotes, a doubled quote in single quotes) or folded over a line break, or a block scalar.
function scalarOutside(scalar: Scalar): string | undefined {
  if (scalar.type === "BLOCK_LITERAL" || scalar.type === "BLOCK_FOLDED") return "a block scalar";

  const token = scalar.srcToken;
  const inner = token !== undefined && CST.isScalar(token) ? token.source.slice(1, -1) : "";
  const escaped =
    (scalar.type === "QUOTE_DOUBLE" && /[\\\n]/.test(inner)) ||
    (scalar.type === "QUOTE_SINGLE" && (inner.includes("''") || inner.includes("\n")));

  return escaped ? "an escape in a quoted scalar" : undefined;
}

// The secondary tag handle every document carries (YAML 1.2, 6.8.2.2); a `%TAG` line declares another.
const DEFAULT_TAG_HANDLE = "!!";

// Where a node sits, by the keys and entry numbers above it, in the field grammar the plug-in's refusals share
// (`dependencies.tools[0].oauth.callbackPort`). A node with nothing above it is the document.
function placeOf(path: readonly (Document | Node | Pair)[], node: Node): string {
  const chain = [...path, node];
  const keys = chain.flatMap((child, index): FieldKey[] => {
    const parent = chain[index - 1];
    if (isPair(parent) && child === parent.value && isScalar(parent.key)) {
      return [String(parent.key.value)];
    }

    return isSeq(parent) ? [parent.items.indexOf(child)] : [];
  });

  return keys.length === 0 ? "the document" : fieldPath(...keys);
}

// What lies outside the grammar, as the refusal says it.
function outside(what: string): string {
  return `holds ${what}, outside the interface grammar the derivation composes`;
}

// The grammar the derivation composes is the one the measured interface files use: block style, plain scalars and
// quoted scalars holding no escape, each carrying a value, read under the core schema as serde_yaml reads it (`no`
// stays text); a mapping's keys are plain strings, each once (the parser's own `DUPLICATE_KEY`, read off the raw
// document). A directive, a flow collection, an escape in a quoted scalar, a block scalar, an anchor, an alias, a
// tag, a bare mapping key, an empty scalar, or a key outside that shape lies outside the grammar and is named, to
// refuse by. A text the parser refuses otherwise is nothing, the failed file both parsers agree on.
function yamlValue(text: string): YamlValue | undefined {
  const document = parseDocument(text, {
    schema: "core",
    logLevel: "silent",
    keepSourceTokens: true,
  });
  if (document.errors.some((error) => error.code === "DUPLICATE_KEY")) {
    return { value: undefined, refused: [outside("a key given twice")] };
  }
  if (document.errors.length > 0) return undefined;

  const refused: string[] = [];
  const { yaml, tags } = document.directives;
  if (yaml.explicit === true || Object.keys(tags).some((handle) => handle !== DEFAULT_TAG_HANDLE)) {
    refused.push(outside("a directive"));
  }
  // A node's anchor, tag, and style, whatever its kind (the mapping and scalar visitors stand in for the node
  // visitor on theirs).
  const inspect = (_: unknown, node: Node): void => {
    if (node.anchor !== undefined) refused.push(outside(`an anchor ${node.anchor}`));
    if (node.tag !== undefined) refused.push(outside(`a tag ${node.tag}`));
    if ((isMap(node) || isSeq(node)) && node.flow === true)
      refused.push(outside("a flow collection"));
  };
  visit(document, {
    Alias: () => {
      refused.push(outside("an alias"));
    },
    Map: (key, map) => {
      inspect(key, map);
      for (const { key: name } of map.items) {
        if (!(isScalar(name) && name.type === "PLAIN" && typeof name.value === "string")) {
          refused.push(outside("a key that is no plain string"));
        }
      }
    },
    Pair: (_, pair) => {
      if (pair.value === null) refused.push(outside("a bare mapping key"));
    },
    Scalar: (key, scalar, path) => {
      inspect(key, scalar);
      // An empty scalar (an empty mapping value, an empty sequence entry) composes with no source token, where a
      // written `null` keeps its token; serde_yaml reads it by the field's type (an empty list, a None, a default;
      // de.rs 0.9.34, `deserialize_seq`, `deserialize_option`), and the derivation composes no types.
      if (scalar.value === null && scalar.srcToken === undefined) {
        refused.push(`leaves ${placeOf(path, scalar)} empty; write the value or drop the key`);
      } else {
        const style = scalarOutside(scalar);
        if (style !== undefined) refused.push(outside(style));
      }
    },
    Node: inspect,
  });

  return { value: refused.length === 0 ? document.toJS() : undefined, refused };
}

// The interface file as Codex deserializes it (`SkillMetadataFile`, skills/src/metadata.rs; `SkillInterfaceFile`,
// skills/src/interface.rs): a key read as an option may be absent or null; a list with a default may be absent,
// never null; an unknown key is passed over; a text field takes the number or boolean the parser typed, as
// serde_yaml reads a plain scalar as text; the OAuth port is a port under its camel-case name or its snake-case
// alias, never both (a duplicate to serde). The products are Codex's (`Product`, protocol.rs: `codex`, `chatgpt`,
// `atlas`, in lower or upper case), and a `codex exec` run is `codex` (`SessionSource::Exec`,
// `restriction_product`).
const Text = Schema.Union([Schema.String, Schema.Number, Schema.Boolean]);
const optionalText = Schema.optionalKey(Schema.NullOr(Text));
const optionalPort = Schema.optionalKey(Schema.NullOr(Schema.Port));
const OAuthSchema = Schema.Struct({
  callbackPort: optionalPort,
  callback_port: optionalPort,
}).check(Schema.makeFilter((oauth) => !("callbackPort" in oauth && "callback_port" in oauth)));
const DependencyToolSchema = Schema.Struct({
  type: optionalText,
  value: optionalText,
  description: optionalText,
  transport: optionalText,
  command: optionalText,
  url: optionalText,
  oauth: Schema.optionalKey(Schema.NullOr(OAuthSchema)),
});
const InterfaceSchema = Schema.Struct({
  display_name: optionalText,
  short_description: optionalText,
  icon_small: optionalText,
  icon_large: optionalText,
  brand_color: optionalText,
  default_prompt: optionalText,
});
const PolicySchema = Schema.Struct({
  allow_implicit_invocation: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
  products: Schema.optionalKey(
    Schema.Array(Schema.Literals(["codex", "chatgpt", "atlas", "CODEX", "CHATGPT", "ATLAS"])),
  ),
});
const InterfaceFileSchema = Schema.Struct({
  interface: Schema.optionalKey(Schema.NullOr(InterfaceSchema)),
  dependencies: Schema.optionalKey(
    Schema.NullOr(Schema.Struct({ tools: Schema.optionalKey(Schema.Array(DependencyToolSchema)) })),
  ),
  policy: Schema.optionalKey(Schema.NullOr(PolicySchema)),
});
const decodeInterfaceFile = Schema.decodeUnknownOption(InterfaceFileSchema);
const THIS_PRODUCT: ReadonlySet<string> = new Set(["codex", "CODEX"]);

// The files an installed system root holds in a view beside the measured marker: a SKILL.md under the measured
// name (a description is never listed, `omit_skill_descriptions` on by default), and the interface file that hides
// a skill.
const SYNTHETIC_DESCRIPTION = "installed";
const HIDDEN_INTERFACE = "policy:\n  allow_implicit_invocation: false\n";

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

/**
 * One skill as the walk finds it: under the directory that holds its SKILL.md, relative to its root, the SKILL.md's
 * path with symlinks resolved, by which Codex tells one skill reached twice, and whether its interface file leaves
 * it listed. Codex drops a skill not served to this product before the roots merge, keeps the first discovery of a
 * skill, and lists or hides it by that discovery's interface, so a hidden first discovery hides the skill wherever
 * else it is reached.
 */
interface Skill {
  readonly name: string;
  readonly directory: string;
  /** The SKILL.md's path as the harness names it, which orders two skills of one name. */
  readonly canonical: string;
  /** The SKILL.md's identity inside the fence (`identityOf`), by which one skill reached twice is told. */
  readonly identity: string;
  readonly listed: boolean;
}

/**
 * One skill root: the path it is configured at, the path the harness names it by inside the fence, its rank in the
 * listing, and the skills discovered under it that serve this product, hidden ones included (a hidden skill fixes
 * its root's place in the alias order).
 */
interface SkillRoot {
  readonly spelled: string;
  readonly named: string;
  /** The root's configured path as the fence shows it (a laid root's under the sandbox's root, marked), by which Codex takes the configured paths once each there. */
  readonly identity: string;
  readonly rank: number;
  readonly skills: readonly Skill[];
}

/** Whose walk it is: the derive's, which refuses a file it cannot read as Codex reads it (an interface file outside the grammar), or the launch's, which reaches the same files to declare them and refuses none of that. */
export type WalkMode = "derive" | "launch";

/** How Codex walks a skill root: how many directories below it, through directory symlinks or not, and whether
 * only a SKILL.md one level down counts. */
interface Walk {
  readonly depth: number;
  readonly followLinks: boolean;
  readonly directChildren: boolean;
}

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

/**
 * A skill root's file system as the harness meets it inside the fence, every path absolute as the harness names it:
 * a home's listed path held in memory as the fence lays it (`laidFs`), or the bound workspace and the host above
 * it, read through the placement's view (`boundFs`). Two libraries at one seam: the memory volume holds the home's
 * laid copy and Codex's install of the system skills, a write before the walk that no view over host bytes holds
 * (the system-root install rows of customizations.test.ts); the zenfs view holds everything the fence shows as it
 * stands; nothing is read through both.
 */
interface RootFs {
  /** Whether the fence lays this file system's paths under the sandbox's root (a home's listed path), so a configured path in it is never a bound one of the same spelling. */
  readonly laid: boolean;
  /** Whether a directory stands at `path`, through its links, one the fence makes fresh included. */
  readonly isDirectory: (path: string) => boolean;
  /** The path as the harness names it, through its links; nothing where it reaches nothing. */
  readonly canonical: (path: string) => string | undefined;
  /** The path's identity inside the fence (`identityOf`), by which one place reached twice is told; nothing where it reaches nothing. */
  readonly identity: (path: string) => string | undefined;
  /** The entries of the directory at `path`, through its links, each by its own kind, in byte order of their names; none where no directory stands there. */
  readonly entries: (path: string) => readonly (readonly [string, ViewKind])[];
  /** The text of the regular file at `path`, through its links; nothing where none stands. */
  readonly text: (path: string) => string | undefined;
}

/** One directory the walk reads in a root's file system: the path it was walked to through link names, the path the harness names it by, its identity inside the fence, and its depth below the root. */
interface ViewLevel {
  readonly walked: string;
  readonly canonical: string;
  readonly identity: string;
  readonly depth: number;
}

// The frontmatter is the lines between a first line `---` and the next; a file without both has none
// (`extract_frontmatter`, skills/src/parser.rs). A fence line is trimmed as Rust trims.
// gray-matter parses the block once, so `description: Build for AWS: ECS` (a colon-space in a plain value) is an
// error to it where Codex repairs the value quoted (repairedFrontmatter below).
function frontmatterOf(text: string): string | undefined {
  const [first, ...rest] = text.split(/\r?\n/);
  if (first === undefined || trimWhiteSpace(first) !== FRONTMATTER_FENCE) return undefined;

  const lines: string[] = [];
  for (const line of rest) {
    if (trimWhiteSpace(line) === FRONTMATTER_FENCE) {
      return lines.length === 0 ? undefined : lines.join("\n");
    }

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
  return text
    .split(/\p{White_Space}+/u)
    .filter(Boolean)
    .join(" ");
}

// Codex reads `metadata` into a mapping with an optional `short-description` string; the key may be absent or
// bare (an empty plain scalar is an empty mapping to serde_yaml), but any other shape, an explicit null among
// them, is a parse error, so the skill is refused.
function metadataFits(document: Document): boolean {
  const metadata = fieldNode(document, "metadata", document);
  if (metadata === undefined) return true;
  if (isScalar(metadata) && metadata.type === "PLAIN" && metadata.source === "") return true;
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
): Omit<Skill, "canonical" | "identity" | "listed"> | undefined {
  const frontmatter = frontmatterOf(text);
  const fields = frontmatter === undefined ? undefined : parsedFrontmatter(frontmatter);
  if (fields === undefined || singleLine(fields.description) === "") return undefined;

  const name = singleLine(fields.name) === "" ? fallback : singleLine(fields.name);

  return [...name].length > MAX_SKILL_NAME ? undefined : { name, directory };
}

/** What a skill's interface file says of it: whether it serves this product at all, and whether it is listed. */
interface Interface {
  readonly serves: boolean;
  readonly listed: boolean;
}

const SERVED_AND_LISTED: Interface = { serves: true, listed: true };

// The interface file as Codex reads it (`load_host_skill_metadata`, loader/metadata.rs): none, one that cannot be
// read, or one the parser refuses (a YAML error, a field off its type) is no interface and the skill is served and
// listed, as measured for a refused YAML; one outside the grammar the derivation composes is refused by name.
// `policy.products` names the products the skill serves, an empty or absent list every product, and a skill not
// served to this product is dropped before the roots merge (`host_merge.rs`); `policy.allow_implicit_invocation`
// false hides the skill from the listing, which is how Codex hides some of the skills it installs under the system
// root.
function interfaceOf(text: string | undefined, named: string, mode: WalkMode): Interface {
  if (text === undefined) return SERVED_AND_LISTED;

  const parsed = yamlValue(text);
  if (parsed === undefined) return SERVED_AND_LISTED;

  // What lies outside the grammar is refused by the file that holds it, never guessed; the launch has reached the
  // file, and what Codex makes of it is Codex's inside the fence.
  const [refusal] = parsed.refused;
  if (refusal !== undefined) {
    if (mode === "launch") return SERVED_AND_LISTED;

    throw new Error(`${named} ${refusal}; run with --live, under which Codex reads it`);
  }

  const file = decodeInterfaceFile(parsed.value);
  if (Option.isNone(file)) return SERVED_AND_LISTED;

  const policy = file.value.policy;
  const products = policy?.products ?? [];

  return {
    serves: products.length === 0 || products.some((product) => THIS_PRODUCT.has(product)),
    listed: policy?.allow_implicit_invocation !== false,
  };
}

/**
 * The installed set the probe measures under `home` after a build: each directory of the system root (as Codex's
 * system walk reads it: a hidden name pruned, a link no entry) holding a SKILL.md Codex's parser accepts, by the
 * name it gives, with whether its interface file leaves implicit invocation on, in directory order; none for a home
 * without a system root, no skill for a directory whose SKILL.md is not a regular, readable UTF-8 file, and the
 * default interface for one whose interface file is not (`utf8Text`).
 *
 * @throws {Error} the system root or an entry's metadata cannot be read for a reason other than its absence, or an
 *   interface file is written in a YAML form the parser refuses (`interfaceOf`)
 */
export function measureInstalledSkills(home: string): InstalledSkill[] {
  const system = join(home, SYSTEM_SKILLS);
  let listed: ListedEntry[];
  try {
    listed = readdirAt(hostView(), system);
  } catch (error) {
    if (isAbsent(error)) return [];
    throw error;
  }

  return listed
    .toSorted((a, b) => byUtf8Bytes(a.name, b.name))
    .flatMap(({ name: directory, kind }) => {
      if (directory.startsWith(".") || kind !== "directory") return [];

      const text = utf8Text(hostView(), join(system, directory, SKILL_FILE));
      const skill = text === undefined ? undefined : skillOf(text, directory, directory);
      if (skill === undefined) return [];

      const face = interfaceOf(
        utf8Text(hostView(), join(system, directory, SKILL_INTERFACE)),
        join(system, directory, SKILL_INTERFACE),
        "derive",
      );

      return face.serves ? [{ directory, name: skill.name, listed: face.listed }] : [];
    });
}

/** The system root's marker as the build's binary left it under `home`, trimmed as Codex reads it (`read_marker`); nothing where none stands or the file is blank. */
export function measureSystemMarker(home: string): string | undefined {
  const text = utf8Text(hostView(), join(home, SYSTEM_SKILLS, SYSTEM_MARKER));
  const marker = text === undefined ? "" : trimWhiteSpace(text);

  return marker === "" ? undefined : marker;
}

/** The system root as the build measured it: the installed set, and the marker Codex wrote over it. */
interface SystemRoot {
  readonly installed: readonly InstalledSkill[];
  readonly marker: string;
}

/**
 * The installed set and the marker a profile carries, as the probe measured them.
 *
 * @throws {Error} the profile holds no such exemplar, or one off its shape
 */
function systemRootOf(profile: Profile): SystemRoot {
  const decoded = decodeInstalledSkills(exemplarOf(profile, INSTALLED_SKILLS_EXEMPLAR).payload);
  if (Option.isNone(decoded)) {
    throw new Error(`the profile's ${INSTALLED_SKILLS_EXEMPLAR} exemplar is off its shape`);
  }
  const marker = exemplarOf(profile, SYSTEM_MARKER_EXEMPLAR).payload;
  if (typeof marker !== "string" || marker === "") {
    throw new Error(`the profile's ${SYSTEM_MARKER_EXEMPLAR} exemplar is off its shape`);
  }

  return { installed: [...decoded.value], marker };
}

// The text of the file at a path of the view, through its links: a copy's host file (nothing where it is gone or
// is not UTF-8, which the skills loader and `read_marker` pass over), a written file's text; nothing where no file
// stands there.
function viewText(view: LaidView, path: string): string | undefined {
  const file = viewFile(view, path);
  if (file === undefined) return undefined;

  return file.kind === "host" ? utf8Text(hostView(), file.from) : file.text;
}

// The home's `skills` view as Codex leaves it before discovery (`install_system_skills`, skills/src/lib.rs): `skills`
// is made where nothing stands, and a file there fails the install; a `.system` that resolves to a directory holding
// a file at the marker whose text, trimmed as Rust trims, is the fingerprint the build measured is kept (the
// `system-marker` row: a marker another version wrote has the root replaced), a file at `.system` fails the install,
// and anything else is removed (a link unlinked, never followed) and the installed set written under a fresh marker.
function withSystemInstall(view: LaidView, system: SystemRoot): LaidView {
  const skills = viewKind(view, "", true);
  if (skills === undefined) viewMkdir(view, "");
  else if (skills !== "directory") return view;

  const marker = viewText(view, posix.join(SYSTEM_DIR, SYSTEM_MARKER));
  const kept =
    viewKind(view, SYSTEM_DIR, true) === "directory" &&
    marker !== undefined &&
    trimWhiteSpace(marker) === system.marker;
  if (kept || viewKind(view, SYSTEM_DIR, false) === "file") return view;

  viewRemove(view, SYSTEM_DIR);
  viewMkdir(view, SYSTEM_DIR);
  viewWrite(view, posix.join(SYSTEM_DIR, SYSTEM_MARKER), `${system.marker}\n`);
  for (const skill of system.installed) {
    const directory = posix.join(SYSTEM_DIR, skill.directory);
    viewWrite(view, posix.join(directory, SKILL_FILE), syntheticSkill(skill.name));
    if (!skill.listed) viewWrite(view, posix.join(directory, SKILL_INTERFACE), HIDDEN_INTERFACE);
  }

  return view;
}

// The frontmatter an installed skill's synthetic SKILL.md carries: the measured name as a quoted scalar (a JSON
// string is a YAML double-quoted one), so a name the YAML would read otherwise, a comment mark or a null, reads whole.
function syntheticSkill(name: string): string {
  return `${FRONTMATTER_FENCE}\nname: ${JSON.stringify(name)}\ndescription: ${SYNTHETIC_DESCRIPTION}\n${FRONTMATTER_FENCE}\n`;
}

// A home's listed path as the fence lays it, held in memory: a path under the laid path is its own under the
// mount, and nothing stands outside it.
function laidFs(view: LaidView): RootFs {
  const under = (path: string): string | undefined =>
    within(view.named, path) ? relative(view.named, path).split(sep).join("/") : undefined;
  const canonical = (path: string): string | undefined => {
    const at = under(path);
    const reached = at === undefined ? undefined : viewCanonical(view, at);

    return reached === undefined ? undefined : spelledUnder(view.named, reached);
  };

  return {
    laid: true,
    isDirectory: (path) => {
      const at = under(path);

      return at !== undefined && viewKind(view, at, true) === "directory";
    },
    canonical,
    identity: (path) => {
      const at = under(path);
      const reached = at === undefined ? undefined : viewCanonical(view, at);

      return reached === undefined ? undefined : laidIdentityOf(view.named, reached);
    },
    entries: (path) => {
      const at = under(path);

      return at === undefined ? [] : viewEntries(view, at);
    },
    text: (path) => {
      const at = under(path);

      return at === undefined ? undefined : viewText(view, at);
    },
  };
}

// The bound workspace and the host above it, read through the placement's view: every path walked once, as the
// kernel walks it inside the fence (path_resolution(7), the contract's one resolver), every link followed wherever
// it leads, read at the host place the view has for it, and what a read reaches outside the tree declared for the
// launch, so a fenced run reads it too. A path that reaches nothing (a missing name, a name under a file, a dangling
// link, a loop past the hop limit) or lands in a directory the fence makes fresh with nothing of this host behind it
// is nothing, where Codex keeps the original path and its walk of the root is the empty discovery it logs a warning
// for; so is a path whose lookup this host refuses (a directory this user may not search), which Codex records and
// walks on from (`metadata.rs` takes the default interface, `host.rs` no skill), and a directory this user cannot
// list is an empty one (exec-server/src/local_file_system.rs; the walk's errors are warnings,
// ext/skills/src/loader/discovery.rs).
function boundFs(view: View): RootFs {
  const settled = <T>(read: () => T): T | undefined => {
    try {
      return read();
    } catch (cause) {
      if (errorCode(cause) !== undefined) return undefined;

      throw cause;
    }
  };

  return {
    laid: false,
    isDirectory: (path) => settled(() => isDirectoryAt(view, path)) ?? false,
    canonical: (path) => settled(() => resolveIn(view, path).real),
    identity: (path) => settled(() => identityOf(view, path)),
    entries: (path) =>
      settled(() =>
        readdirAt(view, path)
          .flatMap((entry): [string, ViewKind][] =>
            entry.kind === "other" ? [] : [[entry.name, entry.kind]],
          )
          .toSorted(([a], [b]) => byUtf8Bytes(a, b)),
      ) ?? [],
    text: (path) => utf8Text(view, path),
  };
}

// Whether the walk records a skill directory's interface directory (`discovery.rs`, `metadata_directory_parents`):
// an entry named `agents` in any ASCII case that is a directory, or a directory link under a walk that follows
// links (a linked directory is no entry of the system walk). Recorded, Codex probes `agents/openai.yaml` through
// its links; unrecorded, no interface stands.
function recordsInterface(
  fs: RootFs,
  level: ViewLevel,
  entries: readonly (readonly [string, ViewKind])[],
  walk: Walk,
): boolean {
  const interfaceDirectory = posix.dirname(SKILL_INTERFACE);

  return entries.some(([name, kind]) => {
    if (asciiFolded(name) !== interfaceDirectory) return false;
    if (kind === "directory") return true;

    return kind === "link" && walk.followLinks && fs.isDirectory(join(level.walked, name));
  });
}

// The skill a level's SKILL.md makes, by the path it was walked to under `start` (Codex's first discovery path,
// `host_merge.rs`) and the canonical path of the file; nothing where the file is gone, no skill as Codex parses it,
// or not served to this product by the interface file the walk records; listed as that file says.
function skillAt(
  fs: RootFs,
  level: ViewLevel,
  start: string,
  recorded: boolean,
  mode: WalkMode,
): Skill | undefined {
  const file = join(level.walked, SKILL_FILE);
  const text = fs.text(file);
  if (text === undefined) return undefined;

  const identity = fs.identity(file) ?? `${level.identity}/${SKILL_FILE}`;
  const canonical = join(level.canonical, SKILL_FILE);
  const directory = relative(start, level.walked);
  const fallback = singleLine(basename(level.canonical)) || UNNAMED_SKILL;
  const skill = skillOf(text, directory, fallback);
  if (skill === undefined) return undefined;
  const face = interfaceOf(
    recorded ? fs.text(join(level.walked, SKILL_INTERFACE)) : undefined,
    join(level.walked, SKILL_INTERFACE),
    mode,
  );
  if (!face.serves) return undefined;

  return { ...skill, canonical, identity, listed: face.listed };
}

// The directory an entry of `level` leads the walk into: a directory as it stands, a link followed where the walk
// follows links; nothing past the walk's depth, for a hidden name, a non-directory, or one reached before.
function enteredIn(
  fs: RootFs,
  level: ViewLevel,
  entry: readonly [string, ViewKind],
  walk: Walk,
  visited: Set<string>,
): ViewLevel | undefined {
  const [name, kind] = entry;
  if (kind === "link" && !walk.followLinks) return undefined;
  if (level.depth >= walk.depth || name.startsWith(".")) return undefined;

  const walked = join(level.walked, name);
  const identity = fs.identity(walked);
  if (identity === undefined || !fs.isDirectory(walked)) return undefined;
  if (visited.has(identity)) return undefined;

  visited.add(identity);
  return { walked, canonical: fs.canonical(walked) ?? walked, identity, depth: level.depth + 1 };
}

// A level holds a skill file where a regular file named SKILL.md stands in it (a link of that name is never one) and
// the walk reads one at its depth: anywhere below the root, or one level down alone.
function holdsSkillFile(
  entries: readonly (readonly [string, ViewKind])[],
  level: ViewLevel,
  walk: Walk,
): boolean {
  if (walk.directChildren && level.depth !== 1) return false;

  return entries.some(([name, kind]) => kind === "file" && name === SKILL_FILE);
}

// Codex's discovery (`loader/discovery.rs`) over a root's file system from `start`: breadth first to the walk's
// depth, a hidden directory listed but not entered, a directory reached once by its canonical path, a directory
// link followed where the walk follows links and a file link never a skill; under a direct-children walk only a
// SKILL.md one level down counts. Nothing for a start that is no directory.
//
// fdir (which takes an injected fs) and readdirp walk depth first and document no order of their entries, where
// Codex walks breadth first by sorted names; readdirp refuses a directory link that recurses (its 3.5 rule), where
// Codex lists the directory once and goes on.
function walkView(fs: RootFs, start: string, walk: Walk, mode: WalkMode): Skill[] {
  const identity = fs.identity(start);
  if (identity === undefined || !fs.isDirectory(start)) return [];

  const visited = new Set([identity]);
  const queue: ViewLevel[] = [
    { walked: start, canonical: fs.canonical(start) ?? start, identity, depth: 0 },
  ];
  const found: Skill[] = [];
  for (let level = queue.shift(); level !== undefined; level = queue.shift()) {
    const entries = fs.entries(level.walked);
    const skill = holdsSkillFile(entries, level, walk)
      ? skillAt(fs, level, start, recordsInterface(fs, level, entries, walk), mode)
      : undefined;
    if (skill !== undefined) found.push(skill);
    for (const entry of entries.filter(([, kind]) => kind !== "file")) {
      const next = enteredIn(fs, level, entry, walk, visited);
      if (next !== undefined) queue.push(next);
    }
  }

  return found;
}

// A root at `start` in a root's file system: configured at the start's own path, named by the canonical path the
// harness sees there (the start itself where it resolves to nothing), its configured path told as the fence shows
// it, its skills walked from it.
function rootOf(fs: RootFs, start: string, rank: number, walk: Walk, mode: WalkMode): SkillRoot {
  return {
    spelled: start,
    named: fs.canonical(start) ?? start,
    identity: fs.laid ? laidIdentityOf(start, "") : start,
    rank,
    skills: walkView(fs, start, walk, mode),
  };
}

/**
 * The repository-scope skill roots of the project, walked as Codex walks them (`HOST_WALK`) over the bound workspace
 * and the host above it through the placement's view (`boundFs`): each project layer's `.codex/skills`
 * (`projectLayerDirectories`, nearest the workspace first; measured: aliased first, under a project with no trust
 * decision and under one marked untrusted alike), then the `.agents/skills` roots from the project root (the nearest
 * directory holding one of `markers`, climbed from the claim through the view) down to the workspace, each with
 * its place in Codex's order (`host_roots.rs`: the layers' roots before the home's, the `.agents/skills` roots
 * after the system root). The one walk the derive lists skills by and the launch runs to declare what it reached: a
 * root above the claim where it stands, a directory a link under a root leads out to, the files read under it.
 */
export function projectSkillRoots(
  view: View,
  markers: readonly string[],
  mode: WalkMode = "derive",
): { readonly layers: SkillRoot[]; readonly agents: SkillRoot[] } {
  const bound = boundFs(view);

  return {
    layers: projectLayerDirectories(view, markers).map((directory) =>
      rootOf(bound, join(directory, PROJECT_SKILLS), REPO_RANK, HOST_WALK, mode),
    ),
    agents: skillProjectDirectories(view, markers).map((directory) =>
      rootOf(bound, join(directory, AGENTS_SKILLS), REPO_RANK, HOST_WALK, mode),
    ),
  };
}

// Codex's roots in its order (`host_roots.rs`): each project layer's `.codex/skills`, the home's own `skills`, the
// user home's `.agents/skills` (by HOME, not CODEX_HOME: measured with the two apart), the system root it installs
// under the home, then `.agents/skills` from the project root (the nearest directory holding one of `markers`,
// climbed from the claim through the view) down to the workspace, each path once by the name the harness sees. A
// home root is a listed path laid whole at its configured path. The workspace is bound at the claim as it stands,
// read through the placement's view: a repository root under it is spelled under the claim, where Codex
// canonicalizes it inside the fence; one above it is spelled as configured and stands as the host has it, which the
// launch binds where it stands, a link of its own followed, one into the workspace resolving through the claim's
// bind. A root with no skill to list has no alias.
function skillRoots(
  view: View,
  placement: Placement,
  system: SystemRoot,
  markers: readonly string[],
): SkillRoot[] {
  const userSkills = join(placement.home, USER_SKILLS);
  const home = laidFs(
    withSystemInstall(
      viewOf(userSkills, readEntrySync("home", placement.home, USER_SKILLS)),
      system,
    ),
  );
  const userAgents = join(placement.userHome, AGENTS_SKILLS);
  const userHome = laidFs(
    viewOf(userAgents, readEntrySync("userHome", placement.userHome, AGENTS_SKILLS)),
  );
  const project = projectSkillRoots(view, markers);
  const roots: SkillRoot[] = [
    ...project.layers,
    rootOf(home, userSkills, USER_RANK, HOST_WALK, "derive"),
    rootOf(userHome, userAgents, USER_RANK, HOST_WALK, "derive"),
    rootOf(home, join(userSkills, SYSTEM_DIR), SYSTEM_RANK, SYSTEM_WALK, "derive"),
    ...project.agents,
  ];
  // Codex's order (`host_roots.rs`, `host_merge.rs`): the configured paths once each, every root canonicalized and
  // walked by its own rules, a skill not served dropped, then a skill the first discovery of the path the harness
  // canonicalizes it to, carried with that discovery's verdict, so a hidden first discovery hides the skill wherever
  // else it is reached; the listing filters the hidden ones after. The configured paths and the skills are one or
  // two as the fence tells them (a laid home root stands under the sandbox's root, apart from a bound root of the
  // same spelling; a skill by `identityOf`). Two roots canonicalizing to one path both stand, the second carrying
  // what the first did not reach; a root with skills stands even where every one is hidden, since its place fixes
  // the alias order.
  const seen = new Set<string>();
  const once = uniqBy(roots, (root) => root.identity).map((root) => ({
    ...root,
    skills: root.skills.filter((skill) => {
      if (seen.has(skill.identity)) return false;

      seen.add(skill.identity);
      return true;
    }),
  }));

  return once.filter((root) => root.skills.length > 0);
}
