// The rules and skills agy reads for a conversation, found the way agy finds them (measured inside the fence on
// 1.6.5 and 1.6.6 with a file at every standard location, under one directory and under three; on 1.6.7 with the
// rule and skill manifests and the repository's personal folder): the rule files of the home, then those of each
// scope in agy's interleaving, each rendered in agy's block; the skills of the home's roots, the personal folder,
// each directory from the repository root down to the workspace, and the manifests' entries, one listing line each.
// A workspace outside any repository is its own root. Every path is agy's own spelling, looked up in the view a
// fenced run reads (discovery.ts's `Reader`), the home's in this host's own; the folders, the markers, the personal
// folder and the manifest reader are discovery.ts's, shared with the external-run reader.

import { basename, dirname, resolve } from "node:path";
import { sortBy, uniqBy } from "es-toolkit";
import { rsort, valid } from "semver";
import { parse as parseYaml } from "yaml";
import { messageOf } from "../../../shared/error.ts";
import { isJsonObject } from "../../../shared/json.ts";
import {
  holdsIn,
  identityOf,
  readTextAt,
  type View,
  viewOf,
} from "../../contract/placement/view.ts";
import type { HomePath, Placement, ReadPath } from "../../contract/records/records.ts";
import {
  type AgentsFolder,
  type Discovered,
  declared,
  discoveredOf,
  foldersIn,
  homeReaderOf,
  isDirectoryAt,
  isFileAt,
  linkedAt,
  type Manifest,
  type ManifestEntry,
  manifestIn,
  namesUnder,
  placedAt,
  placedUnder,
  type Reader,
  type ReadMode,
  RULES_MANIFEST,
  readerOf,
  resolvedEntry,
  SKILLS_MANIFEST,
  standing,
  under,
} from "./discovery.ts";

/** The rule files a directory holds at its top, in the order agy lists them. */
export const RULE_FILES: readonly string[] = ["AGENTS.md", "GEMINI.md"];

// A directory's rule files under `.agents`, and its rule folders in listing order, the legacy `.agent` spelling first.
const DOT_AGENTS_RULE_FILES = [".agents/AGENTS.md", ".agents/GEMINI.md"];
const SCOPED_RULE_DIRS = [".agent/rules", ".agents/rules"];

// The home's rule files, listed first under one tag, and its rule folder, listed after every directory's.
const GLOBAL_RULE_FILES = [
  ".gemini/AGENTS.md",
  ".gemini/GEMINI.md",
  ".gemini/config/AGENTS.md",
  ".gemini/config/GEMINI.md",
];
const GLOBAL_RULE_DIR = ".gemini/config/rules";
const GLOBAL_RULE_TAG = "user_global";

// The skill roots by precedence when two skills share a name: the CLI's own roots under the home, the personal
// folder's, the directories from the repository root down to the workspace, the legacy `.agent` folder first in
// each and the manifests' entries after the folders, then the shared personal roots (measured with a name shared by
// every pair of ten roots on 1.6.5 and 1.6.6, the personal folder and the manifests on 1.6.7).
const CLI_SKILL_ROOTS = [".gemini/antigravity-cli/skills", ".gemini/skills"];
const SCOPED_SKILL_ROOTS = [".agent/skills", ".agents/skills"];
const PERSONAL_SKILL_ROOTS = [".gemini/config/skills", ".agents/skills"];

const SKILL_FILE = "SKILL.md";
// The channel entry a versioned package may hold beside its version folders (the skills page).
const STABLE_CHANNEL = "stable";
const RULE_SUFFIX = ".md";
const FRONTMATTER = /^---\r?\n(?<head>[\s\S]*?)\r?\n---(?:\r?\n|$)/;
const ALWAYS_ON = "always_on";
const MODEL_DECISION = "model_decision";

// A rule file is cut to the whole lines that fit in 24,000 bytes, the rest counted in a marker line (measured).
const RULE_BYTE_CAP = 24_000;

const RULES_PREAMBLE =
  "The following are user-defined rules that you MUST ALWAYS FOLLOW WITHOUT ANY EXCEPTION. These rules take precedence over any other instructions.\n" +
  "Review them carefully and always take them into account when you generate responses and code:\n";
const CONDITIONAL_PREAMBLE =
  "The following are conditional rules, formatted as: - [absolute path]: [description].\n" +
  "The description provides conditions under which the rule applies. If you believe a rule should apply, view the file for further instructions.\n";

/** What agy reads under its home for a request: its rule files and folder, and its skill roots. */
export const HOME_PATHS: readonly HomePath[] = [
  ...GLOBAL_RULE_FILES.map((path): HomePath => ({ root: "home", path, kind: "instruction file" })),
  { root: "home", path: GLOBAL_RULE_DIR, kind: "rule root" },
  ...[...CLI_SKILL_ROOTS, ...PERSONAL_SKILL_ROOTS].map(
    (path): HomePath => ({ root: "home", path, kind: "skill root" }),
  ),
];

/** What agy reads in each directory it walks, relative to it, the rules' and skills' side: its top rule files, its `.agents` rule files, its rule folders, and its skill roots; the manifests and the run files are config.ts's. */
export const SCOPE_PATHS: readonly ReadPath[] = [
  ...[...RULE_FILES, ...DOT_AGENTS_RULE_FILES].map(
    (path): ReadPath => ({ path, kind: "instruction file" }),
  ),
  ...SCOPED_RULE_DIRS.map((path): ReadPath => ({ path, kind: "rule root" })),
  ...SCOPED_SKILL_ROOTS.map((path): ReadPath => ({ path, kind: "skill root" })),
];

/** One skill as the prompt lists it: the frontmatter's name and description, and the SKILL.md path as agy names it. */
export interface Skill {
  readonly name: string;
  readonly path: string;
  readonly description: string;
}

/** Where skills are read: the folder as agy names it, and the reader whose view holds it (the placement's, or the home's). */
interface RootBase {
  readonly named: string;
  readonly reader: Reader;
}

/** A standard skill folder (`standard`), or a manifest entry's folder naming no skill alone: every folder under it holding a SKILL.md is a skill, the hidden names left out. */
interface FolderRoot extends RootBase {
  readonly kind: "folder";
  readonly standard: boolean;
  readonly hidden: readonly string[];
}

/** One folder a manifest entry names as a skill, its names keeping it: the folder's own SKILL.md, or a package's version folder's, the names the entry and the manifests hide passed over among its children. */
interface NamedRoot extends RootBase {
  readonly kind: "named";
  readonly hidden: readonly string[];
}

export type SkillRoot = FolderRoot | NamedRoot;

/** One rule as agy renders it: the tag of its block and the text inside, or a conditional rule's path and description. */
interface Rule {
  readonly tag: string;
  readonly text: string;
}

interface ConditionalRule {
  readonly path: string;
  readonly description: string;
}

/** What a group of rule files gives: the always-on rules as blocks, the model-decision rules for the conditional list. */
interface FolderRules {
  readonly always: Rule[];
  readonly conditional: ConditionalRule[];
}

/** A rule folder's file once read: its trigger and description from the frontmatter, its body without it. */
interface ModularRule {
  readonly trigger: string | undefined;
  readonly description: string;
  readonly body: string;
}

/** A rule file located: the path agy names it by, the reader it was located through (which reads its text), and its identity inside the fence (`identityOf`), by which one named twice goes once. */
interface Located {
  readonly named: string;
  readonly reader: Reader;
  readonly identity: string;
}

/** A manifest with the folder it was read from, which its relative entries resolve beside. */
type Held = Manifest & { readonly holder: AgentsFolder };

/**
 * One scope agy reads rules and skills from, in its order: each repository directory from the root down to the
 * workspace, then the home's config folder, then the repository's personal folder where its root config names one
 * (measured on 1.6.7: the personal folder's files follow the workspace's, the home's rule folder between them);
 * with its manifests of the kind asked for, each read once, and the reader its paths are looked up in.
 */
interface Scope {
  readonly kind: "directory" | "home" | "personal";
  readonly dir: string;
  readonly reader: Reader;
  readonly manifests: readonly Held[];
}

/** What a manifest's entries give: the flat files, and the nested items under an entry at a standard rule folder and under any other. */
interface ManifestFiles {
  readonly flat: readonly Located[];
  readonly nestedStandard: readonly Located[];
  readonly nestedOther: readonly Located[];
}

/** A scope's rules in the groups agy interleaves, each the files located: its top files, its `.agents` files, its rule folders' files, and its manifests' files (`ManifestFiles`). */
interface ScopeRules extends ManifestFiles {
  readonly kind: Scope["kind"];
  readonly dir: string;
  readonly top: readonly Located[];
  readonly dot: readonly Located[];
  readonly folders: readonly Located[];
}

/** A skill root a manifest entry names, with the path it stands in order by: the entry's, or a nested item's own. */
interface PlacedRoot {
  readonly at: string;
  readonly root: SkillRoot;
}

const NO_RULES: FolderRules = { always: [], conditional: [] };

// gray-matter's fence grammar admits a language after the `---`, and its engine is js-yaml, a second YAML parser
// beside the `yaml` the plug-in parses with.
// The fence here is a `---` line alone.
function frontmatterOf(
  path: string,
  text: string,
): { fields: Record<string, unknown>; body: string } {
  const match = FRONTMATTER.exec(text);
  if (match === null) return { fields: {}, body: text };

  let data: unknown;
  try {
    data = parseYaml(match.groups?.head ?? "");
  } catch (error) {
    throw new Error(`${path}: frontmatter is not YAML: ${messageOf(error)}`);
  }

  return { fields: isJsonObject(data) ? data : {}, body: text.slice(match[0].length) };
}

// The whole lines that fit the cap, then a marker counting what was cut; a file within the cap goes as it is.
function capped(text: string): string {
  const total = Buffer.byteLength(text);
  if (total <= RULE_BYTE_CAP) return text;

  const kept: string[] = [];
  let bytes = 0;
  for (const line of text.split("\n")) {
    const next = bytes + Buffer.byteLength(line) + (kept.length === 0 ? 0 : 1);
    if (next > RULE_BYTE_CAP) break;

    kept.push(line);
    bytes = next;
  }

  return `${kept.join("\n")}\n<truncated ${total - bytes} bytes>`;
}

// A located rule file's text, whole, cut to the cap.
function readRule(file: Located): string {
  return capped(readTextAt(file.reader.view, file.named));
}

// A rule file read for its trigger: one without a trigger agy recognizes is nothing (measured: a bare file, a
// `manual` and a `glob` rule left no trace).
function modularRule(file: Located): ModularRule {
  const { fields, body } = frontmatterOf(file.named, readTextAt(file.reader.view, file.named));

  return {
    trigger: typeof fields.trigger === "string" ? fields.trigger : undefined,
    description: typeof fields.description === "string" ? fields.description : "",
    body: capped(body),
  };
}

// A rule file's name or relative path without its `.md`, the spelling a manifest may list it by either way.
function stem(name: string): string {
  return name.endsWith(RULE_SUFFIX) ? name.slice(0, -RULE_SUFFIX.length) : name;
}

// Whether `names` list a rule file, by its name or by the relative path a nested item spells, with or without `.md`
// on either side (measured on 1.6.7 each way, in an entry's lists and manifest-wide).
function listed(names: readonly string[], name: string): boolean {
  const wanted = stem(name);

  return names.some((candidate) => stem(candidate) === wanted);
}

// Whether an entry keeps a rule file's name: not among its own or the manifests' excluded names, and among its
// `include_only` names where it lists any (measured on 1.6.7: `exclude` by name with or without `.md`, a
// manifest-wide `exclude` hiding the standard folder's file too; a name in both lists goes, as a plug-in's does).
function keptRule(entry: ManifestEntry, hidden: readonly string[], name: string): boolean {
  if (listed(entry.exclude, name) || listed(hidden, name)) return false;

  return entry.includeOnly === undefined || listed(entry.includeOnly, name);
}

// Whether an entry keeps a skill folder's name, matched whole: a folder has no `.md` to drop.
function keptSkill(entry: ManifestEntry, hidden: readonly string[], name: string): boolean {
  if (entry.exclude.includes(name) || hidden.includes(name)) return false;

  return entry.includeOnly === undefined || entry.includeOnly.includes(name);
}

// The nested items an entry's `include_only` names: those holding a separator, each a path under the entry, an
// absolute spelling joined under it like any other (as Go's path join does; unmeasured, so such an item names
// nothing that stands).
function nestedItems(entry: ManifestEntry): string[] {
  return (entry.includeOnly ?? []).filter((item) => item.includes("/"));
}

// The regular file standing at `spelling` in the reader's view, located; nothing for anything else there, a name
// that is itself a link included where `ownName` asks a listing's kind, which follows no link.
function locatedFile(reader: Reader, spelling: string, ownName = false): Located | undefined {
  const stood = standing(reader, spelling);
  if (stood?.kind !== "file" || (ownName && stood.linked && !reader.followsLinks)) return undefined;

  declared(reader, spelling);
  return { named: spelling, reader, identity: identityOf(reader.view, spelling) };
}

// The `.md` files of a rule folder, in name order, those `kept` refuses passed over before anything is asked of
// them (a hidden name is never looked up, so a hidden link into a folder closed to this user refuses nothing), each
// a regular file by its own name, as agy's listing reads them.
function ruleFilesIn(reader: Reader, dir: string, kept: (name: string) => boolean): Located[] {
  return namesUnder(reader, dir)
    .filter((name) => name.endsWith(RULE_SUFFIX) && kept(name))
    .flatMap((name) => locatedFile(reader, under(reader, dir, name), true) ?? []);
}

function ruleBlock(rule: Rule): string {
  return `<RULE[${rule.tag}]>\n${rule.text}\n</RULE[${rule.tag}]>\n`;
}

// A located rule file as agy renders it: where a manifest names it (`byManifest`) a top-level rule file's name
// (`AGENTS.md`, `GEMINI.md`) is always on whole, frontmatter kept (measured on 1.6.7 through an entry's folder
// holding every kind); any other file, and every file of a rule folder, goes by its trigger, the always-on ones as
// blocks with the frontmatter stripped, the model-decision ones into the conditional list, the rest nowhere.
function ruleOf(file: Located, byManifest: boolean): FolderRules {
  if (byManifest && RULE_FILES.includes(basename(file.named))) {
    return { always: [{ tag: file.named, text: readRule(file) }], conditional: [] };
  }

  const rule = modularRule(file);
  if (rule.trigger === ALWAYS_ON) {
    return { always: [{ tag: file.named, text: rule.body }], conditional: [] };
  }
  if (rule.trigger === MODEL_DECISION) {
    return { always: [], conditional: [{ path: file.named, description: rule.description }] };
  }

  return NO_RULES;
}

function rulesOf(files: readonly Located[], byManifest: boolean): FolderRules {
  const read = files.map((file) => ruleOf(file, byManifest));

  return {
    always: read.flatMap((rules) => rules.always),
    conditional: read.flatMap((rules) => rules.conditional),
  };
}

// The files of the rule folders under a directory.
function folderFiles(
  reader: Reader,
  dir: string,
  folders: readonly string[],
  hidden: readonly string[],
): Located[] {
  return folders.flatMap((folder) =>
    ruleFilesIn(reader, under(reader, dir, folder), (name) => !listed(hidden, name)),
  );
}

// The rule files among `files` a directory holds.
function presentFiles(reader: Reader, dir: string, files: readonly string[]): Located[] {
  return files.flatMap((file) => locatedFile(reader, under(reader, dir, file)) ?? []);
}

// The manifests of one kind a directory's customization folders hold, each refused where it inherits another,
// which the derive does not follow (the CLI 1.6.7 listed nothing through one either).
function manifestsIn(reader: Reader, holders: readonly AgentsFolder[], file: string): Held[] {
  return holders.flatMap((holder) => {
    const manifest = manifestIn(reader, holder, file);
    if (manifest === undefined) return [];
    if (manifest.inherits) {
      // The launch has declared the manifest; what the inherited one would add, agy reads inside the fence.
      if (reader.mode === "launch") return [];

      throw new Error(
        `${under(reader, holder.folder, file)} inherits another manifest, which the derive does not follow; run with --live`,
      );
    }

    return [{ ...manifest, holder }];
  });
}

// The scopes of a placement, in agy's order, each with its manifests of the kind `file` names: the repository
// directories from the root down, the home (read in this host's own view), and the personal folder where the root
// names one that is no directory already walked (the external-run reader counts such a folder once too).
function scopesOf(
  placement: Placement,
  file: string,
  view: View,
  mode: ReadMode,
  discovered: Discovered = discoveredOf(readerOf(placement, view, mode)),
): Scope[] {
  const { reader, directories, root, personal } = discovered;
  const own =
    personal === undefined ||
    directories.some((dir) => identityOf(reader.view, dir) === identityOf(reader.view, personal));
  const scope = (kind: Scope["kind"], dir: string, holders: readonly AgentsFolder[]): Scope => ({
    kind,
    dir,
    reader,
    manifests: manifestsIn(reader, holders, file),
  });

  return [
    ...directories.map((dir) =>
      scope("directory", dir, foldersIn(reader, dir, dir === root ? undefined : dir, root)),
    ),
    {
      kind: "home",
      dir: resolve(placement.home),
      reader: homeReaderOf(placement, view, mode),
      manifests: [],
    },
    ...(own ? [] : [scope("personal", personal, foldersIn(reader, personal, undefined, root))]),
  ];
}

// The names every manifest hides, across the scopes: the discovery page hides them in every location.
function hiddenBy(scopes: readonly Scope[]): string[] {
  return scopes.flatMap((scope) => scope.manifests.flatMap((manifest) => manifest.exclude));
}

const NO_FILES: ManifestFiles = { flat: [], nestedStandard: [], nestedOther: [] };

// The flat files of a manifest in agy's order: grouped by folder in path order, each folder's in name order, by
// the paths agy names them.
function byName(files: readonly Located[]): Located[] {
  return sortBy(files, [(file) => dirname(file.named), (file) => basename(file.named)]);
}

// The nested items an entry's `include_only` names that its own `exclude` and the manifests' leave, each placed
// under the folder `at` as a rule file within the repository: the paths the derive probes under a folder entry.
function nestedPaths(
  reader: Reader,
  entry: ManifestEntry,
  at: string,
  root: string,
  hidden: readonly string[],
): string[] {
  const hiding = [...hidden, ...entry.exclude];

  return nestedItems(entry)
    .filter((item) => !listed(hiding, item) && !listed(hiding, basename(item)))
    .flatMap((item) => placedUnder(reader, at, `${stem(item)}${RULE_SUFFIX}`, root) ?? []);
}

// The rule files one manifest entry names at its resolved path `at`: a file is itself, as the entry's names keep
// it (measured on 1.6.7: a file entry excluded by its own name adds nothing); a folder gives its `.md` files one
// level down as the names keep them, a standard rule folder of any scope left to its own listing; the nested
// items `include_only` names stand apart, under a standard rule folder entry and under any other, one excluded by
// its relative path or its name, or reaching outside the repository `root`, left out (the names come cleaned as
// paths, `manifestIn`).
function entryRuleFiles(
  reader: Reader,
  entry: ManifestEntry,
  at: string,
  root: string,
  hidden: readonly string[],
  standard: ReadonlySet<string>,
): ManifestFiles {
  const file = locatedFile(reader, at);
  if (file !== undefined) {
    return { ...NO_FILES, flat: keptRule(entry, hidden, basename(at)) ? [file] : [] };
  }
  if (!isDirectoryAt(reader, at)) return NO_FILES;

  const atStandard = standard.has(identityOf(reader.view, at));
  const flat = atStandard ? [] : ruleFilesIn(reader, at, (name) => keptRule(entry, hidden, name));
  const nested = nestedPaths(reader, entry, at, root, hidden).flatMap(
    (path) => locatedFile(reader, path) ?? [],
  );

  return atStandard
    ? { flat, nestedStandard: nested, nestedOther: [] }
    : { flat, nestedStandard: [], nestedOther: nested };
}

/**
 * The rule files a scope's manifests name (measured on 1.6.7): an entry outside the repository contributes nothing;
 * a file entry is itself; a folder entry is its `.md` files one level down as its names keep them, the standard
 * rule folders of every scope left to their own listing; the flat files stand grouped by folder in path order, each
 * folder's in name order, and the nested files `include_only` names stand apart (`placementRules` places them).
 */
function manifestRules(
  scope: Scope,
  root: string,
  hidden: readonly string[],
  standard: ReadonlySet<string>,
): ManifestFiles {
  const found = scope.manifests.flatMap((manifest) =>
    manifest.entries.flatMap((entry) => {
      const at = resolvedEntry(scope.reader, entry.path, manifest.holder);

      return at === undefined
        ? []
        : [entryRuleFiles(scope.reader, entry, at, root, hidden, standard)];
    }),
  );

  return {
    flat: byName(found.flatMap((files) => files.flat)),
    nestedStandard: found.flatMap((files) => files.nestedStandard),
    nestedOther: found.flatMap((files) => files.nestedOther),
  };
}

// A scope's rules in their groups: a directory's and the personal folder's top files, `.agents` files, rule folders
// and manifests; the home's rule folder alone, its files standing first under one tag.
function scopeRules(
  scope: Scope,
  root: string,
  hidden: readonly string[],
  standard: ReadonlySet<string>,
): ScopeRules {
  // The home's paths keep their own names, a home that is the tree included (the placement contract).
  if (scope.kind === "home") {
    return {
      ...NO_FILES,
      kind: scope.kind,
      dir: scope.dir,
      top: [],
      dot: [],
      folders: folderFiles(scope.reader, scope.dir, [GLOBAL_RULE_DIR], hidden),
    };
  }

  return {
    ...manifestRules(scope, root, hidden, standard),
    kind: scope.kind,
    dir: scope.dir,
    top: presentFiles(scope.reader, scope.dir, RULE_FILES),
    dot: presentFiles(scope.reader, scope.dir, DOT_AGENTS_RULE_FILES),
    folders: folderFiles(scope.reader, scope.dir, SCOPED_RULE_DIRS, hidden),
  };
}

// The rule folders the scopes list themselves, by their identities inside the fence, which an entry naming one
// leaves alone.
function standardFolders(scopes: readonly Scope[]): Set<string> {
  return new Set(
    scopes.flatMap((scope) =>
      (scope.kind === "home" ? [GLOBAL_RULE_DIR] : SCOPED_RULE_DIRS).map((folder) =>
        identityOf(scope.reader.view, resolve(scope.dir, folder)),
      ),
    ),
  );
}

// The flat files each scope emits: a directory's own, with the personal manifest's files the directory holds
// (the deepest directory holding a file takes it, sorted among the directory's own); the personal folder's those
// under the personal folder itself (measured on 1.6.7 under one directory and under two). A file is held by the
// spelling agy gives it, resolved for the lookup alone, so one under a home inside the claimed workspace
// is the workspace's, whatever separators the claim carries; the deepest holder takes it, a workspace inside the
// personal folder included.
function flatFiles(
  rules: readonly ScopeRules[],
  personal: ScopeRules | undefined,
): Map<ScopeRules, readonly Located[]> {
  const holders = rules.filter((scope) => scope.kind === "directory" || scope === personal);
  const spelled = (scope: ScopeRules): string => resolve(scope.dir);
  // The deepest scope holding the file inside the fence takes it, the personal folder no sooner than a directory
  // under it.
  const holderOf = (file: Located): ScopeRules | undefined =>
    holders
      .filter((scope) => holdsIn(file.reader.view, scope.dir, file.named))
      .sort((a, b) => spelled(b).length - spelled(a).length)[0];
  const moved = new Map<ScopeRules, Located[]>();
  for (const file of personal?.flat ?? []) {
    const holder = holderOf(file);
    if (holder !== undefined) moved.set(holder, [...(moved.get(holder) ?? []), file]);
  }

  return new Map(
    rules.map((scope) => [
      scope,
      scope === personal
        ? (moved.get(scope) ?? [])
        : byName([...scope.flat, ...(moved.get(scope) ?? [])]),
    ]),
  );
}

/** The scopes an emission is built from: the root directory, the directories below it down to the workspace, the personal folder and the home where they stand, every scope's rules, and the flat files each scope emits. */
interface EmissionScopes {
  readonly root: ScopeRules;
  readonly below: readonly ScopeRules[];
  readonly personal: ScopeRules | undefined;
  readonly home: ScopeRules;
  readonly rules: readonly ScopeRules[];
  readonly flat: ReadonlyMap<ScopeRules, readonly Located[]>;
}

/** One emission step: located files read where they are emitted, once each; a standard location's (`standard`) or a manifest's, a top-level rule file's name always on whole where a manifest names it (`byManifest`). */
interface Step {
  readonly files: readonly Located[];
  readonly byManifest: boolean;
  readonly standard: boolean;
}

const standardStep = (files: readonly Located[], byManifest: boolean): Step => ({
  files,
  byManifest,
  standard: true,
});
const manifestStep = (files: readonly Located[] | undefined): Step => ({
  files: files ?? [],
  byManifest: true,
  standard: false,
});

// The steps of a placement's rules in agy's order (the order `placementRules` names): the groups and the named
// files, each named file read once at its first step.
function emissionOrder(scopes: EmissionScopes): Step[] {
  const { root, below, personal, home, rules, flat } = scopes;
  const last = below.at(-1);
  const top = (scope: ScopeRules | undefined): Step => standardStep(scope?.top ?? [], true);
  const dot = (scope: ScopeRules | undefined): Step => standardStep(scope?.dot ?? [], true);
  const folders = (scope: ScopeRules | undefined): Step =>
    standardStep(scope?.folders ?? [], false);
  const steps: Step[] = [top(root), dot(root), manifestStep(flat.get(root))];
  for (const [index, scope] of below.entries()) {
    steps.push(top(scope), folders(index === 0 ? root : below[index - 1]));
    if (index === 0) steps.push(top(personal));
    steps.push(dot(scope), manifestStep(flat.get(scope)));
  }
  if (last === undefined) steps.push(folders(root), top(personal));
  else if (personal === undefined) steps.push(folders(last));
  steps.push(manifestStep(rules.flatMap((scope) => scope.nestedOther)), folders(home));
  steps.push(manifestStep(rules.flatMap((scope) => scope.nestedStandard)));
  if (personal !== undefined) {
    steps.push(dot(personal), manifestStep(flat.get(personal)), folders(last), folders(personal));
  }

  return steps;
}

// The rules of a placement in agy's order (measured on 1.6.5 and 1.6.6 with three directories, a file at every
// location in each; the manifests and the personal folder on 1.6.7, under one directory and under two): the home's
// files under one tag; the root's top files, `.agents` files and manifest files; for each directory below, its top
// files, the directory above's rule folders, the personal folder's top files after the root's, its `.agents` files
// and manifest files; the last directory's rule folders where no personal folder stands; a nested item under an
// entry at no standard rule folder; the home's rule folder; a nested item under a standard rule folder entry; the
// personal folder's `.agents` files and manifest files, the last directory's rule folders where it stands below the
// root, and the personal folder's rule folders. A file named twice goes where the first names it, one a scope
// lists on its own there alone. A personal folder under three or more directories is unmeasured and refuses.
function placementRules(placement: Placement, view: View, mode: ReadMode): FolderRules {
  const scopes = scopesOf(placement, RULES_MANIFEST, view, mode);
  const root = scopes[0]?.dir ?? placement.workspace;
  const hidden = hiddenBy(scopes);
  const standard = standardFolders(scopes);
  const rules = scopes.map((scope) => scopeRules(scope, root, hidden, standard));
  // The launch has reached every rule file the derive reads (each declared as it was located); what the derive
  // renders of them, or refuses, is the derive's alone.
  if (mode === "launch") return { always: [], conditional: [] };
  const [rootRules, ...below] = rules.filter((scope) => scope.kind === "directory");
  const personal = rules.find((scope) => scope.kind === "personal");
  const homeRules = rules.find((scope) => scope.kind === "home");
  const homeScope = scopes.find((scope) => scope.kind === "home");
  if (rootRules === undefined || homeRules === undefined || homeScope === undefined) {
    throw new Error("the placement walked no repository directory");
  }
  if (personal !== undefined && below.length > 1) {
    throw new Error(
      "a personal folder under three or more repository directories is unmeasured; run with --live",
    );
  }

  const steps = emissionOrder({
    root: rootRules,
    below,
    personal,
    home: homeRules,
    rules,
    flat: flatFiles(rules, personal),
  });
  const global = presentFiles(homeScope.reader, homeScope.dir, GLOBAL_RULE_FILES);
  const always: Rule[] = global.map((file) => ({ tag: GLOBAL_RULE_TAG, text: readRule(file) }));
  const conditional: ConditionalRule[] = [];
  // A standard location's file is reserved for that location, a manifest naming it adding it nowhere, the home's
  // files under their one tag included; a file two locations share (a personal folder at a standard folder) goes
  // once, at the first; each file as the fenced run tells it from every other (`identityOf`: resolved in its view,
  // a home file linked out of the homes the fence's copy).
  const key = (file: Located): string => file.identity;
  const reserved = new Set([
    ...global.map(key),
    ...rules.flatMap((scope) => [...scope.top, ...scope.dot, ...scope.folders].map(key)),
  ]);
  const emitted = new Set<string>(global.map(key));
  for (const step of steps) {
    const fresh: Located[] = [];
    for (const file of step.files) {
      if (emitted.has(key(file)) || (!step.standard && reserved.has(key(file)))) continue;

      emitted.add(key(file));
      fresh.push(file);
    }
    const group = rulesOf(fresh, step.byManifest);
    always.push(...group.always);
    conditional.push(...group.conditional);
  }

  return { always, conditional };
}

/**
 * The `user_rules` block agy puts after its skills block, or none when the placement holds no rule: the home's
 * files under one tag, each scope's files in agy's order (`placementRules`), then the model-decision rules as a
 * conditional list.
 *
 * @throws {Error} a rules manifest inherits another, or a rules manifest or the repository's config holds a shape
 *   the discovery page does not give
 */
export function rulesBlock(
  placement: Placement,
  view: View = viewOf(placement, HOME_PATHS),
): string | undefined {
  const rules = placementRules(placement, view, "derive");
  if (rules.always.length === 0 && rules.conditional.length === 0) return undefined;

  const listed = rules.conditional.map((rule) => `- file://${rule.path}: ${rule.description}\n`);
  const tail = listed.length === 0 ? "" : `${CONDITIONAL_PREAMBLE}${listed.join("")}\n`;
  const blocks = rules.always.map(ruleBlock).join("");

  return `<user_rules>\n${RULES_PREAMBLE}${blocks}${tail}</user_rules>\n`;
}

// A skill's name and description are its SKILL.md frontmatter, read where this host holds the file; a missing name
// falls back to the folder, a missing description is listed empty (measured).
function skillOf(dir: string, reader: Reader, namedPath: string): Skill {
  // The launch has reached the file; a frontmatter agy refuses is left to the binary, never rendered here.
  const fields: Record<string, unknown> =
    reader.mode === "launch"
      ? {}
      : frontmatterOf(namedPath, readTextAt(reader.view, namedPath)).fields;

  return {
    name: typeof fields.name === "string" ? fields.name : dir,
    path: namedPath,
    description: typeof fields.description === "string" ? fields.description : "",
  };
}

// The folders one level under `folder` holding a SKILL.md, in name order, each a directory by its own name, as
// agy's listing reads them, a name among `hiding` passed over before anything is asked of it.
function skillFolders(reader: Reader, folder: string, hiding: readonly string[] = []): string[] {
  return namesUnder(reader, folder).filter((name) => {
    if (hiding.includes(name)) return false;

    const stood = standing(reader, under(reader, folder, name));
    if (stood?.kind !== "directory" || (stood.linked && !reader.followsLinks)) return false;

    declared(reader, under(reader, folder, name));
    return isFileAt(reader, under(reader, folder, name, SKILL_FILE));
  });
}

// The version folders among a package's skill folders: those named by a SemVer, a `v` prefix counted (measured).
function versionsAmong(folders: readonly string[]): string[] {
  return folders.filter((name) => valid(name) !== null);
}

// The version folder a package lists where a manifest names it (measured on 1.6.7 with two and three versions, a
// `v` prefix, nine link targets and the other `stable` shapes named here; a package no manifest names lists
// nothing, whatever it holds): the highest SemVer among its version folders; beside a `stable` link to a directory,
// the first version folder in name order, whatever the link names; a dangling link or a `stable` file changes
// nothing; a `stable` directory lists nothing. A link to a file is unmeasured and refuses by name. A channel among
// the `hiding` names is passed over before anything is asked of it, the highest version standing.
function versionOf(
  reader: Reader,
  versions: readonly string[],
  folder: string,
  hiding: readonly string[],
): string | undefined {
  if (versions.length === 0) return undefined;

  const highest = rsort([...versions])[0];
  if (hiding.includes(STABLE_CHANNEL)) return highest;

  const stable = under(reader, folder, STABLE_CHANNEL);
  const channel = placedAt(reader, stable);
  if (channel === "missing") return highest;

  const linked = linkedAt(reader, stable);
  if (channel === "file" && !linked) return highest;
  if (channel === "directory") return linked ? versions[0] : undefined;
  if (reader.mode === "launch") return highest;

  throw new Error(
    `${stable} is neither a directory, a file, nor a link to a directory, and which version agy then lists is unmeasured; run with --live`,
  );
}

// The skill of the folder `name` under a folder root: one holding a SKILL.md; nothing for any other folder, a
// package no manifest names included. The path is spelled under the root as agy names it.
function skillIn(root: FolderRoot, name: string): Skill | undefined {
  const file = under(root.reader, root.named, name, SKILL_FILE);

  return isFileAt(root.reader, file) ? skillOf(name, root.reader, file) : undefined;
}

// The skill of one folder a manifest names: its own SKILL.md, else its version folder's, other skill folders
// beside the versions left out (measured on 1.6.7 through `include_only` and a nested item); nothing for a missing
// folder. Its fallback name is the folder's as agy names it (the claim resolved for the name alone), a nameless
// version's its package's (measured), and its path is spelled under that name, never the laid tree's.
function namedSkill(root: NamedRoot): Skill | undefined {
  const { reader } = root;
  if (!isDirectoryAt(reader, root.named)) return undefined;

  const name = basename(resolve(root.named));
  const direct = under(reader, root.named, SKILL_FILE);
  if (isFileAt(reader, direct)) return skillOf(name, reader, direct);

  const version = versionOf(
    reader,
    versionsAmong(skillFolders(reader, root.named, root.hidden)),
    root.named,
    root.hidden,
  );
  if (version === undefined) return undefined;

  const file = under(reader, root.named, version, SKILL_FILE);

  return isFileAt(reader, file) ? skillOf(name, reader, file) : undefined;
}

// The skills of a root: the one a named root stands for, else those of the folders one level under it in name
// order, each a directory by its own name, the hidden names left out.
function skillsUnder(root: SkillRoot): Skill[] {
  if (root.kind === "named") {
    const skill = namedSkill(root);

    return skill === undefined ? [] : [skill];
  }

  return namesUnder(root.reader, root.named)
    .filter((name) => !root.hidden.includes(name))
    .flatMap((name) => {
      const stood = standing(root.reader, under(root.reader, root.named, name));
      if (stood?.kind !== "directory" || (stood.linked && !root.reader.followsLinks)) return [];

      declared(root.reader, under(root.reader, root.named, name));
      const skill = skillIn(root, name);

      return skill === undefined ? [] : [skill];
    });
}

// The skill roots one manifest entry names at its resolved path `at` (measured on 1.6.7): a folder holding a
// SKILL.md, or holding version folders alone, is one skill, as the entry's names keep its name as agy spells it;
// any other folder, one mixing version folders with other skill folders included, lists the skill folders under
// it, or, where `include_only` names any, the one folder each slash-free name selects, `.` and `..` none; a nested
// `include_only` item selects the one folder it names; one excluded by its relative path or its name, or reaching
// outside the repository `root`, selects nothing; each joined under the entry as agy joins it (`placedUnder`).
function entrySkillRoots(
  reader: Reader,
  entry: ManifestEntry,
  at: string,
  root: string,
  hidden: readonly string[],
): PlacedRoot[] {
  if (!isDirectoryAt(reader, at)) return [];

  const hiding = [...hidden, ...entry.exclude];
  const named = (folder: string, order: string): PlacedRoot => ({
    at: order,
    root: { kind: "named", named: folder, hidden: hiding, reader },
  });
  // The entry's own SKILL.md is read before its children, which an unreadable child would refuse.
  const own = (): PlacedRoot[] =>
    keptSkill(entry, hidden, basename(resolve(at))) ? [named(at, at)] : [];
  if (isFileAt(reader, under(reader, at, SKILL_FILE))) return own();

  // A package named as the entry alone is the package; with `include_only` the names select its version folders
  // as children (measured on 1.6.7: `["1.0.0"]` listed that version, the package's own name nothing), so the census
  // runs only without one, the hidden names passed over before anything is asked of them.
  if (entry.includeOnly === undefined) {
    const folders = skillFolders(reader, at, hiding);
    const versions = versionsAmong(folders);
    if (versions.length > 0 && versions.length === folders.length) return own();
  }

  const nested = nestedItems(entry)
    .filter((item) => !hiding.includes(item) && !hiding.includes(basename(item)))
    .flatMap((item) => placedUnder(reader, at, item, root) ?? [])
    .filter(
      (path) =>
        identityOf(reader.view, path) !== identityOf(reader.view, at) &&
        isDirectoryAt(reader, path),
    )
    .map((path) => named(path, path));
  if (entry.includeOnly === undefined) {
    const folder: FolderRoot = {
      kind: "folder",
      standard: false,
      named: at,
      hidden: hiding,
      reader,
    };

    return [{ at, root: folder }, ...nested];
  }

  const selected = entry.includeOnly
    .filter((name) => !name.includes("/"))
    .filter((name) => !hiding.includes(name))
    .sort()
    .flatMap((name) => {
      const path = placedUnder(reader, at, name, root);

      return path === undefined ? [] : [named(path, at)];
    });

  return [...selected, ...nested];
}

// The skill roots a scope's manifests name, in the order of the paths the entries resolve to, a nested item by its
// own (measured on 1.6.7; an entry outside the repository contributes nothing).
function manifestSkillRoots(scope: Scope, root: string, hidden: readonly string[]): SkillRoot[] {
  const roots = scope.manifests.flatMap((manifest) =>
    manifest.entries.flatMap((entry) => {
      const at = resolvedEntry(scope.reader, entry.path, manifest.holder);

      return at === undefined ? [] : entrySkillRoots(scope.reader, entry, at, root, hidden);
    }),
  );

  return sortBy(roots, [(entry) => entry.at]).map((entry) => entry.root);
}

/**
 * The skill roots of a placement in precedence order: the CLI's roots under the home, the personal folder's,
 * each directory's from the repository root down to the workspace, the standard folders before the manifests'
 * entries in each, then the shared personal roots under the home; each with the path agy names it by.
 *
 * @throws {Error} a skills manifest inherits another, or a skills manifest or the repository's config holds a
 *   shape the discovery page does not give
 */
export function skillRoots(
  placement: Placement,
  view: View = viewOf(placement, HOME_PATHS),
  mode: ReadMode = "derive",
): SkillRoot[] {
  const scopes = scopesOf(placement, SKILLS_MANIFEST, view, mode);
  const root = scopes[0]?.dir ?? placement.workspace;
  const hidden = hiddenBy(scopes);
  const home = scopes.find((scope) => scope.kind === "home");
  if (home === undefined) throw new Error("the placement walked no home");

  const folder = (reader: Reader, named: string, hiding: readonly string[]): FolderRoot => ({
    kind: "folder",
    standard: true,
    named,
    hidden: hiding,
    reader,
  });
  // The home's roots keep their own names, a home that is the tree included (the placement contract).
  const ofHome = (path: string, hiding: readonly string[]): FolderRoot =>
    folder(home.reader, under(home.reader, home.dir, path), hiding);
  const scoped = (scope: Scope): SkillRoot[] => [
    ...SCOPED_SKILL_ROOTS.map((dir) =>
      folder(scope.reader, under(scope.reader, scope.dir, dir), hidden),
    ),
    ...manifestSkillRoots(scope, root, hidden),
  ];
  const personal = scopes.filter((scope) => scope.kind === "personal");
  const directories = scopes.filter((scope) => scope.kind === "directory");

  return [
    ...CLI_SKILL_ROOTS.map((path) => ofHome(path, [])),
    ...personal.flatMap(scoped),
    ...directories.flatMap(scoped),
    ...PERSONAL_SKILL_ROOTS.map((path) => ofHome(path, hidden)),
  ];
}

// What a rules manifest entry resolved to `at` has the derive probe (`entryRuleFiles`): the location itself, a rule
// file where a regular file stands there and a rule folder otherwise (probed whether or not anything stands), and,
// where a directory stands, the nested `include_only` items the excludes leave (`nestedPaths`), each a rule file.
function entryReadings(
  reader: Reader,
  entry: ManifestEntry,
  at: string,
  root: string,
  hidden: readonly string[],
): ReadPath[] {
  const stood = standing(reader, at)?.kind;
  const own: ReadPath =
    stood === "file" ? { path: at, kind: "instruction file" } : { path: at, kind: "rule root" };
  const nested =
    stood === "directory"
      ? nestedPaths(reader, entry, at, root, hidden).map(
          (path): ReadPath => ({ path, kind: "instruction file" }),
        )
      : [];

  return [own, ...nested];
}

/**
 * The locations the placement's rule and skill manifests name, as the derive follows them (`manifestRules`,
 * `manifestSkillRoots`) over the workspace `discovered` once: each rule entry's location and nested files, and
 * each skill entry's location with the skill roots it gives, by the path agy names it, a location probed whether
 * or not anything stands; an entry outside the repository contributes nothing.
 *
 * @throws as `skillRoots`
 */
export function manifestPaths(
  placement: Placement,
  view: View,
  discovered: Discovered,
): ReadPath[] {
  const ruleScopes = scopesOf(placement, RULES_MANIFEST, view, "derive", discovered);
  const ruleRoot = ruleScopes[0]?.dir ?? placement.workspace;
  const ruleHidden = hiddenBy(ruleScopes);
  const rules = ruleScopes.flatMap((scope) =>
    scope.manifests.flatMap((manifest) =>
      manifest.entries.flatMap((entry) => {
        const at = resolvedEntry(scope.reader, entry.path, manifest.holder);

        return at === undefined ? [] : entryReadings(scope.reader, entry, at, ruleRoot, ruleHidden);
      }),
    ),
  );
  const skillScopes = scopesOf(placement, SKILLS_MANIFEST, view, "derive", discovered);
  const root = skillScopes[0]?.dir ?? placement.workspace;
  const hidden = hiddenBy(skillScopes);
  const skills = skillScopes.flatMap((scope) => [
    ...scope.manifests.flatMap((manifest) =>
      manifest.entries.flatMap((entry): ReadPath[] => {
        const at = resolvedEntry(scope.reader, entry.path, manifest.holder);

        return at === undefined ? [] : [{ path: at, kind: "skill root" }];
      }),
    ),
    ...manifestSkillRoots(scope, root, hidden).map(
      (skillRoot): ReadPath => ({ path: skillRoot.named, kind: "skill root" }),
    ),
  ]);

  return [...rules, ...skills];
}

/** The skills under `roots`, one per name, the first root in precedence keeping a shared name. */
export function placementSkills(roots: readonly SkillRoot[]): Skill[] {
  return uniqBy(roots.flatMap(skillsUnder), (skill) => skill.name);
}

/**
 * The launch's reading of the placement's rules and skills over `view`: every rule file, skill root and skill file
 * the derive reads, located through the view and declared where it stands (`reachedBinds`), nothing rendered and
 * nothing the derive refuses refused (a frontmatter, an inherited manifest, an unmeasured channel: the binary's
 * inside the fence).
 */
export function customizationReaches(placement: Placement, view: View): void {
  placementRules(placement, view, "launch");
  placementSkills(skillRoots(placement, view, "launch"));
}
