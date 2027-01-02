// The project trust root as Codex resolves it (`resolve_root` in `git-utils/src/trust.rs`), the paths it looks
// the active project up by (`get_active_project`): the cwd and the trust root, as the harness names them; a linked
// worktree's root is its main repository's; and the project layers that trust gates (`discover_project_layers` in
// config/src/loader/mod.rs), read for the tables naming a run outside the process and for the hooks file beside
// them, read for a configured hook. Every read goes through the placement's view, where the tree stands at the
// workspace and the directories above it are the host's (or the fence's), so every path git metadata names is read
// in the harness's coordinates and what the walk reaches above the workspace is what a fenced run sees.
import { basename, dirname, join, relative, resolve } from "node:path";
import { omit, trimStart } from "es-toolkit";
import { messageOf } from "../../../shared/error.ts";
import { fieldPath, isJsonObject } from "../../../shared/json.ts";
import {
  ancestorDirectories,
  errorCode,
  GIT_MARKER,
  isMissing,
  isUnderFile,
} from "../../../shared/paths.ts";
import type { ExternalRun } from "../../contract/harness/harness.ts";
import {
  type Entry,
  type EntryKind,
  existsAt,
  FRESH,
  holdsIn,
  isDirectoryAt,
  kindOfEntry,
  lstatOf,
  readTextAt,
  repositoryDirectoriesIn,
  resolveIn,
  statOf,
  type View,
} from "../../contract/placement/view.ts";
import { strictText, unreadable, utf8Text } from "../harness/files.ts";
import { CONFIG_FILE, type ProjectLayer, parsedConfig } from "./file.ts";
import { type LayerStack, layerStack } from "./layers.ts";
import {
  externalRunOf,
  type HomeDiscovery,
  type ProjectsTable,
  SETTINGS_ROW,
  type TrustLevel,
} from "./settings.ts";

// The most a `.git` file, a worktree's `gitdir` or `commondir` may hold for the trust root walk to read it
// (`MAX_GIT_METADATA_FILE_BYTES` in `git-utils/src/trust.rs`).
const GIT_METADATA_BYTES = 64 * 1024;

// The line a `.git` file must open with for the walk to follow it (`read_gitdir_file`: `strip_prefix`, any other text
// leaving no root).
const GITDIR_PREFIX = "gitdir:";

// The project layer's folder under a directory Codex walks (`discover_project_layers`, config/src/loader/mod.rs):
// a directory without the folder has no layer.
/** The folder a project layer keeps its config.toml, hooks and skills under. */
export const PROJECT_LAYER_DIR = ".codex";

// The `hooks` key: config.toml's table, which the main checkout's folder stands in for in a linked worktree
// (`merge_root_checkout_project_hooks`), and the hooks file's map of events.
const HOOKS_KEY = "hooks";

// The keys a project layer never sets, stripped whatever its trust (`PROJECT_LOCAL_CONFIG_DENYLIST`, applied by
// `sanitize_project_config` in config/src/loader/mod.rs): where credentials go and what runs locally stay the
// user's. The loader strips a few `features` sub-keys there too, which a layer's `features` table never reaches,
// refused by name as unmeasured (settings.ts).
const PROJECT_LAYER_DENYLIST = [
  "openai_base_url",
  "chatgpt_base_url",
  "apps_mcp_product_sku",
  "responses_api_metadata",
  "model_provider",
  "model_providers",
  "notify",
  "profile",
  "profiles",
  "experimental_realtime_webrtc_call_base_url",
  "experimental_realtime_ws_base_url",
  "otel",
];

// The hooks file the hooks page names beside config.toml (`$CODEX_HOME/hooks.json`, a trusted project's
// `.codex/hooks.json`, a linked worktree's from the main checkout): its map of events, each a list of hook groups,
// which Codex may run once reviewed and trusted.
const HOOKS_FILE = "hooks.json";
const HOOKS_FILE_EFFECT =
  "a hooks file naming a hook Codex may run once reviewed and trusted (the hooks page)";

// The events a hooks file names (the hooks page; `HookEventsToml`, protocol/src/hooks.rs), each a list of entries;
// a key naming none is no event. The file is read for a configured hook alone, never held to the shape Codex
// deserializes: the derive never says Codex discards a file it would load, and a file Codex would discard refuses
// by name instead, which a --live run leaves to it (GAPS request-settings).
const HOOK_EVENT_NAMES: readonly string[] = [
  "PreModelRequest",
  "PostModelRequest",
  "PreToolUse",
  "PermissionRequest",
  "PostToolUse",
  "PreCompact",
  "PostCompact",
  "SessionStart",
  "SessionEnd",
  "UserPromptSubmit",
  "SubagentStart",
  "SubagentStop",
  "Stop",
  "Interrupt",
];

// What stands at a path of the view, a link at its end not followed: its kind and size; nothing where nothing does.
interface Standing {
  readonly kind: EntryKind;
  readonly size: number;
}

// A path of the view with its symlinks resolved, nothing when the view cannot resolve it (the walk passes such a
// directory over).
function resolvedPath(view: View, path: string): string | undefined {
  try {
    return resolveIn(view, path).real;
  } catch {
    return undefined;
  }
}

// What stands at `path` of the view without following a link at it; nothing where there is nothing (a directory
// the fence makes fresh stands as one).
function entryOf(view: View, path: string): Standing | undefined {
  try {
    const found = lstatOf(view, path);

    return found === FRESH
      ? { kind: "directory", size: 0 }
      : { kind: kindOfEntry(found.stats), size: found.stats.size };
  } catch {
    return undefined;
  }
}

// Whether a directory the process can reach stands at `path` of the view, as the walk asks: a lookup that fails for
// any reason is none.
function directoryStandsAt(view: View, path: string): boolean {
  try {
    return isDirectoryAt(view, path);
  } catch {
    return false;
  }
}

// A git metadata file read as the walk reads it (`read_metadata_file`): a regular file, no link, under the size cap.
function gitMetadata(view: View, path: string): string | undefined {
  const entry = entryOf(view, path);
  if (entry === undefined || entry.kind !== "file" || entry.size > GIT_METADATA_BYTES) {
    return undefined;
  }

  return readTextAt(view, path).trim();
}

// A path git metadata names, resolved beside the file that names it in the harness's coordinates, which the view's
// paths are.
function namedBeside(file: string, target: string): string {
  return resolve(dirname(file), target);
}

// The directory a `.git` file names (`read_gitdir_file`): its text opens with `gitdir:`, the rest, trimmed and not
// empty, resolved beside the file. src/git/repository.ts's `gitfileOf` reads as git does, `gitdir: ` with the space
// and no trim, so `gitdir:/x` names a target to Codex and no gitfile to git.
function gitDirOf(view: View, dotGit: string): string | undefined {
  const text = gitMetadata(view, dotGit);
  if (text === undefined || !text.startsWith(GITDIR_PREFIX)) return undefined;

  const target = text.slice(GITDIR_PREFIX.length).trim();

  return target === "" ? undefined : namedBeside(dotGit, target);
}

/**
 * The nearest ancestor of the claim holding a `.git` that is not a directory, or a directory with a `HEAD`, as the
 * walk settles on one (a `.git` directory without `HEAD` is passed over), over the view: where Codex finds its
 * project root and the repository it keys its workspaces object by; a fence's fresh entry holds no marker above the
 * workspace, where this host's own placement holds its ancestors as they are.
 */
export function checkoutOf(view: View): string | undefined {
  const start = directoryStandsAt(view, view.claim) ? view.claim : dirname(view.claim);
  for (let base = start; ; ) {
    const candidate = repositoryDirectoriesIn(view, base, [GIT_MARKER])[0];
    if (candidate === undefined || !existsAt(view, join(candidate, ".git"))) return undefined;

    const dotGit = join(candidate, ".git");
    if (!directoryStandsAt(view, dotGit) || existsAt(view, join(dotGit, "HEAD"))) return candidate;
    if (dirname(candidate) === candidate) return undefined;
    base = dirname(candidate);
  }
}

// The main repository root a linked worktree's checkout belongs to: the `.git` file's gitdir, a directory and no
// link, under `<common>/worktrees/<name>`, whose own `gitdir` names this checkout and whose `commondir` names the
// common directory, which the main root's `.git` owns; nothing where any link in that chain is missing or points
// elsewhere, so a substituted `.git` never turns an unrelated checkout into the registered one.
function mainRootOf(view: View, checkout: string): string | undefined {
  const gitDir = gitDirOf(view, join(checkout, ".git"));
  const canonical = gitDir === undefined ? undefined : resolvedPath(view, gitDir);
  if (
    gitDir === undefined ||
    canonical === undefined ||
    entryOf(view, gitDir)?.kind !== "directory"
  ) {
    return undefined;
  }

  const worktrees = dirname(canonical);
  if (basename(worktrees) !== "worktrees") return undefined;

  const common = dirname(worktrees);
  const registered = gitMetadata(view, join(canonical, "gitdir"));
  const commondir = gitMetadata(view, join(canonical, "commondir"));
  if (!registered || !commondir) return undefined;

  const worktreeDotGit = namedBeside(join(canonical, "gitdir"), registered);
  if (basename(worktreeDotGit) !== ".git") return undefined;
  if (resolvedPath(view, dirname(worktreeDotGit)) !== resolvedPath(view, checkout))
    return undefined;
  if (resolvedPath(view, namedBeside(join(canonical, "commondir"), commondir)) !== common) {
    return undefined;
  }

  // The main checkout's `.git` is read as `get_metadata` reads it, a link to a directory followed.
  const mainRoot = dirname(dirname(dirname(gitDir)));
  const mainDotGit = join(mainRoot, ".git");
  const mainGitDir = directoryStandsAt(view, mainDotGit) ? mainDotGit : gitDirOf(view, mainDotGit);

  return mainGitDir !== undefined && resolvedPath(view, mainGitDir) === common
    ? mainRoot
    : undefined;
}

// What a marker lookup found at a path: an entry standing there (a directory or not), nothing (`NotFound`), or a lookup that failed otherwise (under a file, denied, a loop).
type Probe =
  | { readonly kind: "stands"; readonly directory: boolean }
  | { readonly kind: "missing" }
  | { readonly kind: "failed" };

// A marker looked up at `path` of the view, links followed, as a metadata read tells it.
function probe(view: View, path: string): Probe {
  try {
    const found = statOf(view, path);

    return {
      kind: "stands",
      directory: kindOfEntry(found === FRESH ? FRESH : found.stats) === "directory",
    };
  } catch (error) {
    return { kind: isMissing(error) ? "missing" : "failed" };
  }
}

// The path `marker` names under `directory`, as `AbsolutePathBuf::join` resolves one for the layer and skills
// walks: `~` or `~/rest` against the user home (`maybe_expand_home_directory`, the separators after it stripped), an
// absolute marker as given, a relative one against the directory, `.`, `..` and separators normalized, no link
// followed; the AGENTS.md walk joins through `PathUri::join`, which expands no `~`, so it passes no home. The path
// is spelled in the harness's coordinates, which the view's are.
function markerPath(directory: string, marker: string, home: string | undefined): string {
  return home !== undefined && (marker === "~" || marker.startsWith("~/"))
    ? resolve(home, trimStart(marker.slice(1), "/"))
    : resolve(directory, marker);
}

// The directories from the project root down to the claim: each ancestor from the claim up, each marker at the
// path it names there, the first probe `ends` ends the walk at that ancestor as the root; the claim alone when none
// does, or with no markers.
function fromRoot(
  view: View,
  markers: readonly string[],
  home: string | undefined,
  ends: (found: Probe, path: string, marker: string) => boolean,
): string[] {
  const climbed = ancestorDirectories(view.claim);
  const at = climbed.findIndex((directory) =>
    markers.some((marker) => {
      const path = markerPath(directory, marker, home);

      return ends(probe(view, path), path, marker);
    }),
  );

  return at === -1 ? [view.claim] : climbed.slice(0, at + 1).reverse();
}

// The config loader's walk (`discover_project_root`): a marker standing is the root, a `.git` directory only with a
// `HEAD` inside; a lookup that fails is an absence.
function layerDirectories(view: View, markers: readonly string[]): string[] {
  return fromRoot(
    view,
    markers,
    view.userHome,
    (found, path, marker) =>
      found.kind === "stands" &&
      (marker !== GIT_MARKER.name || !found.directory || existsAt(view, join(path, "HEAD"))),
  );
}

/** The AGENTS.md walk (agents_md.rs, `FindUpErrorPolicy::Ignore`) over the view: a marker standing is the root; a lookup that fails is an absence. */
export function instructionDirectories(view: View, markers: readonly string[]): string[] {
  return fromRoot(view, markers, undefined, (found) => found.kind === "stands");
}

/**
 * The skills walk (ext/skills/src/host_roots.rs) over the view: a marker standing is the root, and a lookup that
 * fails otherwise than by absence ends the walk at its directory too, since an inconclusive nearer marker must not
 * expose a parent repository's skills.
 */
export function skillProjectDirectories(view: View, markers: readonly string[]): string[] {
  return fromRoot(view, markers, view.userHome, (found) => found.kind !== "missing");
}

// A linked worktree's checkout and the main checkout that stands in for its hooks.
interface LinkedCheckout {
  readonly checkout: string;
  readonly main: string;
}

/**
 * The checkout the claim sits in, resolved once per derive (`resolve_root`): none; a checkout whose `.git` is a
 * directory (a link to one included), trusted by its own root; or a linked worktree whose `.git` is a regular file
 * the walk follows, trusted by its main repository's root, which stands in for its hooks.
 */
export type CheckoutTrust =
  | { readonly kind: "none" }
  | { readonly kind: "checkout"; readonly root: string }
  | ({ readonly kind: "linked" } & LinkedCheckout);

/** The checkout trust over `view`, read once (`checkoutOf`, `mainRootOf`) and passed to every lookup of a derive; a `.git` file whose registration names this checkout as the main one is the checkout's own root. */
export function checkoutTrustOf(view: View): CheckoutTrust {
  const checkout = checkoutOf(view);
  if (checkout === undefined) return { kind: "none" };

  const dotGit = join(checkout, ".git");
  if (directoryStandsAt(view, dotGit)) return { kind: "checkout", root: checkout };

  const main = entryOf(view, dotGit)?.kind === "file" ? mainRootOf(view, checkout) : undefined;
  if (main === undefined) return { kind: "none" };

  return resolve(main) === resolve(checkout)
    ? { kind: "checkout", root: main }
    : { kind: "linked", checkout, main };
}

// The root Codex trusts by, out of the checkout trust: none outside a repository.
function trustRootOf(trust: CheckoutTrust): string | undefined {
  if (trust.kind === "none") return undefined;

  return trust.kind === "checkout" ? trust.root : trust.main;
}

// The `.codex` folder of the main checkout that stands in for the linked worktree's at `directory`
// (`root_checkout_hooks_folder_for_dir`): the main repository root, then the directory's place under the checkout,
// then `.codex`; nothing for a directory outside the checkout.
function hooksFolderOverride(
  view: View,
  linked: LinkedCheckout,
  directory: string,
): string | undefined {
  if (!holdsIn(view, linked.checkout, directory)) return undefined;

  return join(linked.main, relative(linked.checkout, directory), ".codex");
}

// A path's trust keys as Codex spells them (`from_native_path`: the canonical spelling, the given one where the
// file system cannot canonicalize it): the path canonical through the view, where the tree stands at the claim as
// it does under the fence, then as given where it differs; its lexical form (`resolve`: separators and dot segments
// gone) stands in where the view cannot settle it.
function trustKeys(view: View, path: string): string[] {
  const canonical = resolvedPath(view, path) ?? resolve(path);

  return [...new Set([canonical, path])];
}

// The paths Codex decides a project layer's trust by (`decision_for_dir` in config/src/loader/mod.rs): the layer's
// own `directory`, the project root the root markers found (`projectRoot`), then the checkout's trust root (`root`,
// of the `CheckoutTrust` read once per derive), each by its canonical spelling and then its given one, the first the
// `projects` table keys with a level deciding.
function layerTrustLookup(
  view: View,
  directory: string,
  projectRoot: string,
  root: string | undefined,
): string[] {
  return [
    ...new Set([
      ...trustKeys(view, directory),
      ...trustKeys(view, projectRoot),
      ...(root === undefined ? [] : trustKeys(view, root)),
    ]),
  ];
}

/**
 * The paths Codex looks the active project up by (`get_active_project` calls `from_native_path` for the cwd and
 * the trust root, which builds the lookup through `ProjectTrustLookup::from_paths`): the cwd's keys, then the trust
 * root's, each path by its canonical spelling before its given one (`trustKeys`).
 */
export function trustLookup(view: View, trust: CheckoutTrust): string[] {
  const root = trustRootOf(trust);

  return [
    ...new Set([
      ...trustKeys(view, view.claim),
      ...(root === undefined ? [] : trustKeys(view, root)),
    ]),
  ];
}

/**
 * The trust the `projects` table gives a project layer (`decision_for_dir`): the level of the first of `paths` the
 * table keys with one, an entry without `trust_level` deciding nothing, as the loader's trust map leaves it out
 * (`projects_trust` in config/src/loader/mod.rs); nothing where no path has a level.
 */
function layerTrust(
  projects: ProjectsTable | undefined,
  paths: readonly string[],
): TrustLevel | undefined {
  for (const path of paths) {
    const level = projects?.get(path);
    if (level !== undefined) return level;
  }

  return undefined;
}

/** One of the two files a layer is read from: its folder as the harness names it, its name there, and whether a name under a file is an absence there. */
interface LayerSource {
  readonly folder: string;
  readonly name: string;
  readonly underFileIsAbsent: boolean;
}

// A layer's file as the loader reads it (`read_file_text`: the file opened by its complete name, a link at it
// followed as at the folder, a regular file alone, the bytes as UTF-8): walked in the view, read where the file the
// walk reaches stands. Nothing where the walk finds no file, which the loader records as an empty layer (`NotFound`
// alone; a dangling link opens as nothing), a name under a file counting as absent for the main checkout's file
// alone; a directory at the name, a file that is not regular (`open_regular_file`,
// utils/path-utils/src/regular_file.rs), a walk this host refuses, and a file that cannot be read are raised under
// the harness's name, since Codex stops before any turn on them.
function layerText(view: View, source: LayerSource): string | undefined {
  const named = join(source.folder, source.name);
  let entry: Entry;
  try {
    entry = statOf(view, named);
  } catch (error) {
    if (isMissing(error) || (source.underFileIsAbsent && isUnderFile(error))) return undefined;

    throw unreadable(named, errorCode(error) ?? messageOf(error), error);
  }
  if (entry === FRESH || entry.stats.isDirectory()) throw unreadable(named, "EISDIR");
  if (!entry.stats.isFile()) throw unreadable(named, "not a regular file");

  return strictText(view, named, named, () => false);
}

// A layer's file parsed as the loader parses it: a missing file an empty table, a file that is not TOML raised
// under a trusted layer and nothing under an untrusted one, whose parse failure the loader suppresses.
function layerFile(
  view: View,
  source: LayerSource,
  trusted: boolean,
): Record<string, unknown> | undefined {
  const text = layerText(view, source);
  if (text === undefined) return {};

  try {
    return parsedConfig(join(source.folder, source.name), text);
  } catch (error) {
    if (trusted) throw error;

    return undefined;
  }
}

/**
 * A project layer as Codex loads it: its table and the file each key is named by (`ProjectLayer`, which the
 * settings merge reads), and the folder its hooks come from, as the harness names it (`hooks_config_folder`: the
 * main checkout's for a linked worktree, which its `hooks.json` is read from too).
 */
interface Layer extends ProjectLayer {
  readonly hooksFolder: string;
}

// The `.codex` folder of the project layer under `directory`, as Codex spells it (the directory's `.codex`,
// `dot_codex_abs`, whatever it links to; under the bound tree, the claimed spelling), where a directory stands for
// the harness in the view, declared for the launch; nothing otherwise, nothing for one whose lookup this host
// refuses, which Codex discards (`discover_project_layers` keeps a directory its metadata lookup reached alone).
// `discover_project_layers` passes the folder that is `CODEX_HOME` over; the fence lays the harness home under the
// sandbox's root (home.ts), apart from every layer directory, so no folder of the walk is it there, and a caller's
// `CODEX_HOME` at a layer directory is a layer in the fenced run and here, where the real machine passes it over
// (GAPS `request-settings`).
function layerFolderOf(view: View, directory: string): string | undefined {
  const folder = join(directory, PROJECT_LAYER_DIR);
  try {
    return isDirectoryAt(view, folder) ? folder : undefined;
  } catch (error) {
    if (errorCode(error) !== undefined) return undefined;

    throw error;
  }
}

/**
 * The directories of the project layers Codex loads (`discover_project_layers`): those from the project root down to
 * the workspace whose `.codex` folder stands for the harness, nearest the workspace first as `all_layers_high_to_low`
 * orders them. The skills loader takes each folder's `skills` as a repository-scope root (`roots_from_layer_stack`,
 * ext/skills/src/host_roots.rs) whatever the `projects` table says of the project.
 */
export function projectLayerDirectories(view: View, markers: readonly string[]): string[] {
  return layerDirectories(view, markers)
    .toReversed()
    .filter((directory) => layerFolderOf(view, directory) !== undefined);
}

// The layer under `directory` as Codex loads it where the directory holds a project layer folder (`layerFolderOf`):
// its file parsed and the denylist stripped, then, in a linked worktree whose file was read, the main checkout's
// `.codex/config.toml` `hooks` table in place of the layer's own, removed where the main checkout has none
// (`merge_root_checkout_project_hooks`; a main file that is absent, under a file, or, untrusted, not TOML is an
// empty table); nothing for a directory without the folder. Every file is named by its path in the view, the
// claimed one under the tree.
function layerOf(
  view: View,
  directory: string,
  trusted: boolean,
  linked: LinkedCheckout | undefined,
): Layer | undefined {
  const folder = layerFolderOf(view, directory);
  if (folder === undefined) return undefined;

  const named = join(folder, CONFIG_FILE);
  const own = layerFile(view, { folder, name: CONFIG_FILE, underFileIsAbsent: false }, trusted);
  if (own === undefined) return { table: {}, fileOf: () => named, hooksFolder: folder };

  const sanitized: Record<string, unknown> = omit(own, PROJECT_LAYER_DENYLIST);
  const override = linked === undefined ? undefined : hooksFolderOverride(view, linked, directory);
  if (override === undefined) return { table: sanitized, fileOf: () => named, hooksFolder: folder };

  const mainNamed = join(override, CONFIG_FILE);
  const { [HOOKS_KEY]: _hooks, ...table } = sanitized;
  const main =
    layerFile(view, { folder: override, name: CONFIG_FILE, underFileIsAbsent: true }, trusted) ??
    {};
  const merged = main[HOOKS_KEY] === undefined ? table : { ...table, [HOOKS_KEY]: main[HOOKS_KEY] };

  return {
    table: merged,
    fileOf: (key) => (key === HOOKS_KEY ? mainNamed : named),
    hooksFolder: override,
  };
}

/** The hooks file beside a config.toml, as the hooks page places it. */
export function hooksFileBeside(configDirectory: string): string {
  return join(configDirectory, HOOKS_FILE);
}

// The events of the hooks file at `path` of the view: the `hooks` member of the object it holds, or the second item
// of a list (serde takes a struct as a list of its fields too); nothing where the file is missing, or where Codex
// discards it for certain (`load_hooks_json`, discovery.rs): not a regular file it can read (`utf8Text`: a FIFO, a
// device or a directory at the name is no hooks file, a lookup or read that fails is none), not UTF-8
// (`fs::read_to_string`), not JSON. Every other text is read as given, a lone surrogate or a duplicate key included.
function hookEventsOf(view: View, path: string): unknown {
  const text = utf8Text(view, path);
  if (text === undefined) return undefined;

  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (Array.isArray(value)) return value[1];

  return isJsonObject(value) ? value[HOOKS_KEY] : undefined;
}

// The first event holding an entry, whatever the entry's shape, by the name Codex reads it under (a map's key, in
// the file's order, or a list's position); none where every event's list is empty, which
// `HookEventsToml::is_empty` loads as nothing.
function firstEvent(events: unknown): string | undefined {
  const holds = (entries: unknown): boolean => Array.isArray(entries) && entries.length > 0;
  if (Array.isArray(events)) return HOOK_EVENT_NAMES.find((_, index) => holds(events[index]));
  if (!isJsonObject(events)) return undefined;

  return Object.keys(events).find((name) => HOOK_EVENT_NAMES.includes(name) && holds(events[name]));
}

/**
 * The run the hooks file at `path` of the view names, as the derive refuses it under that path: its first event
 * holding an entry (`firstEvent`); nothing for a missing file, one whose events hold none, or one Codex discards
 * for certain (`hookEventsOf`).
 */
export function hooksFileRun(view: View, path: string): ExternalRun | undefined {
  const event = firstEvent(hookEventsOf(view, path));
  if (event === undefined) return undefined;

  return {
    kind: "hook",
    file: path,
    key: fieldPath(HOOKS_KEY, event),
    effect: HOOKS_FILE_EFFECT,
    row: SETTINGS_ROW,
  };
}

/**
 * The files Codex's layer walk reads over the view, from the project root down to the claim: each layer
 * directory's `.codex/config.toml` and the hooks file beside it, and the main checkout's two for a linked worktree,
 * whatever the `projects` table trusts (Codex reads a layer before it decides its trust). A launch looks each up,
 * so what stands there is reached and declared, and a fenced run sees the layer where it stands.
 */
export function layerFiles(view: View, markers: readonly string[], trust: CheckoutTrust): string[] {
  const linked = trust.kind === "linked" ? trust : undefined;

  return layerDirectories(view, markers).flatMap((directory) => {
    const folder = join(directory, PROJECT_LAYER_DIR);
    const override =
      linked === undefined ? undefined : hooksFolderOverride(view, linked, directory);

    return [folder, ...(override === undefined ? [] : [override])].flatMap((dir) => [
      join(dir, CONFIG_FILE),
      hooksFileBeside(dir),
    ]);
  });
}

/**
 * The trusted project layers Codex loads as a stack, the project root's first (`discover_project_layers` in
 * config/src/loader/mod.rs): the layer of each directory from the project root (`layerDirectories`) down to the
 * workspace, loaded as `layerOf` loads it over the view where the `projects` table trusts its directory, the
 * project root, or the checkout's trust root (`decision_for_dir`), as the fence does too since it binds the tree at
 * the claim. A layer the table does not trust is read and disabled, its parse error suppressed, so neither side
 * applies it.
 *
 * @throws {Error} a layer's file cannot be read or is not UTF-8 (Codex stops before any turn), or a trusted layer's
 *   is not TOML
 */
export function trustedLayers(
  discovery: HomeDiscovery,
  view: View,
  trust: CheckoutTrust,
): LayerStack<Layer> {
  const directories = layerDirectories(view, discovery.rootMarkers);
  const projectRoot = directories[0] ?? view.claim;
  const root = trustRootOf(trust);
  const linked = trust.kind === "linked" ? trust : undefined;

  return layerStack(
    directories.flatMap((directory) => {
      const lookup = layerTrustLookup(view, directory, projectRoot, root);
      const trusted = layerTrust(discovery.projects, lookup) === "trusted";
      const layer = layerOf(view, directory, trusted, linked);

      return layer !== undefined && trusted ? [layer] : [];
    }),
  );
}

/**
 * What the trusted project layers name that Codex would start outside the process: the first run table of the
 * layers' fold (the file named is the highest layer's setting the table), else the hooks file beside each layer
 * (`hooksFileRun`, over the view), the project root's first; nothing where none names one.
 */
export function projectLayerRun(stack: LayerStack<Layer>, view: View): ExternalRun | undefined {
  if (stack.merged === undefined) return undefined;

  const run = externalRunOf(stack.merged.table, stack.merged.fileOf);
  if (run !== undefined) return run;

  for (const layer of stack.layers) {
    const hooks = hooksFileRun(view, hooksFileBeside(layer.hooksFolder));
    if (hooks !== undefined) return hooks;
  }

  return undefined;
}
