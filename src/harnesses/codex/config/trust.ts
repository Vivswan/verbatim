// The project trust root as Codex resolves it (`resolve_root` in `git-utils/src/trust.rs`), the paths it looks
// the active project up by (`get_active_project`): the cwd and the trust root, as the harness names them; a linked
// worktree's root is its main repository's; and the project layers that trust gates (`discover_project_layers` in
// config/src/loader/mod.rs), loaded as the settings read them beside the home's config.toml, for the tables naming
// a run outside the process, and for the hooks file beside them. The repository is discovered from the supplied
// tree, whose files the harness has at the workspace, and every path git metadata names is read in the harness's
// coordinates.
import { existsSync, lstatSync, readFileSync, realpathSync, type Stats, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { omit, trimStart } from "es-toolkit";
import { directoryStandsAt, isFileSync, repositoryDirectories } from "../../../shared/fs.ts";
import { fieldPath, isJsonObject } from "../../../shared/json.ts";
import {
  ancestorDirectories,
  errorCode,
  GIT_MARKER,
  isMissing,
  rebased,
  within,
} from "../../../shared/paths.ts";
import type { ExternalRun } from "../../contract/harness/harness.ts";
import { claimedHostPath, laidPath, type Placement } from "../../contract/records/records.ts";
import {
  fencedView,
  isStanding,
  type ResolvedPath,
  realOrSpelled,
  resolvePath,
  type View,
} from "../../contract/view/resolve.ts";
import { strictText, unreadable, utf8Text, walkedOrNothing } from "../harness/files.ts";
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

// A path with its symlinks resolved, nothing when it cannot be resolved (the walk passes such a directory over).
export function resolvedPath(path: string): string | undefined {
  try {
    return realpathSync(path);
  } catch {
    return undefined;
  }
}

// What a path is on this host without following a link at it; nothing where there is nothing.
function entryOf(path: string): Stats | undefined {
  try {
    return lstatSync(path);
  } catch {
    return undefined;
  }
}

// A git metadata file read as the walk reads it (`read_metadata_file`): a regular file, no link, under the size cap.
function gitMetadata(path: string): string | undefined {
  const entry = entryOf(path);
  if (entry === undefined || !entry.isFile() || entry.size > GIT_METADATA_BYTES) return undefined;

  return readFileSync(path, "utf8").trim();
}

// A path git metadata names, resolved beside the file that names it in the harness's coordinates (a relative
// target walks from the claimed path, never from the laid tree's place on this host) and laid where that falls.
function namedBeside(placement: Placement, file: string, target: string): string {
  return laidPath(placement, resolve(dirname(claimedHostPath(placement, file)), target));
}

// The directory a `.git` file names (`read_gitdir_file`): its text opens with `gitdir:`, the rest, trimmed and not
// empty, resolved beside the file. src/git/repository.ts's `gitfileOf` reads as git does, `gitdir: ` with the space
// and no trim, so `gitdir:/x` names a target to Codex and no gitfile to git.
function gitDirOf(placement: Placement, dotGit: string): string | undefined {
  const text = gitMetadata(dotGit);
  if (text === undefined || !text.startsWith(GITDIR_PREFIX)) return undefined;

  const target = text.slice(GITDIR_PREFIX.length).trim();

  return target === "" ? undefined : namedBeside(placement, dotGit, target);
}

/**
 * The nearest ancestor of the tree holding a `.git` that is not a directory, or a directory with a `HEAD`, as the
 * walk settles on one (a `.git` directory without `HEAD` is passed over), where Codex finds its project root and
 * the repository it keys its workspaces object by; a laid tree's ancestors on this host are not the fence's, so
 * above the tree the walk goes on only where the tree is the workspace itself.
 */
export function checkoutOf(placement: Placement): string | undefined {
  const { tree, workspace } = placement;
  const start = directoryStandsAt(tree) ? tree : dirname(tree);
  for (let base = start; ; ) {
    const candidate = repositoryDirectories(base)[0];
    if (candidate === undefined || !existsSync(join(candidate, ".git"))) return undefined;
    if (!within(tree, candidate) && tree !== workspace) return undefined;

    const dotGit = join(candidate, ".git");
    if (!directoryStandsAt(dotGit) || existsSync(join(dotGit, "HEAD"))) return candidate;
    if (dirname(candidate) === candidate) return undefined;
    base = dirname(candidate);
  }
}

// The main repository root a linked worktree's checkout belongs to: the `.git` file's gitdir, a directory and no
// link, under `<common>/worktrees/<name>`, whose own `gitdir` names this checkout and whose `commondir` names the
// common directory, which the main root's `.git` owns; nothing where any link in that chain is missing or points
// elsewhere, so a substituted `.git` never turns an unrelated checkout into the registered one.
function mainRootOf(placement: Placement, checkout: string): string | undefined {
  const gitDir = gitDirOf(placement, join(checkout, ".git"));
  const canonical = gitDir === undefined ? undefined : resolvedPath(gitDir);
  if (gitDir === undefined || canonical === undefined || !entryOf(gitDir)?.isDirectory()) {
    return undefined;
  }

  const worktrees = dirname(canonical);
  if (basename(worktrees) !== "worktrees") return undefined;

  const common = dirname(worktrees);
  const registered = gitMetadata(join(canonical, "gitdir"));
  const commondir = gitMetadata(join(canonical, "commondir"));
  if (!registered || !commondir) return undefined;

  const worktreeDotGit = namedBeside(placement, join(canonical, "gitdir"), registered);
  if (basename(worktreeDotGit) !== ".git") return undefined;
  if (resolvedPath(dirname(worktreeDotGit)) !== resolvedPath(checkout)) return undefined;
  if (resolvedPath(namedBeside(placement, join(canonical, "commondir"), commondir)) !== common) {
    return undefined;
  }

  const mainRoot = dirname(dirname(dirname(gitDir)));
  const mainDotGit = join(mainRoot, ".git");
  const mainGitDir = entryOf(mainDotGit)?.isDirectory()
    ? mainDotGit
    : gitDirOf(placement, mainDotGit);

  return mainGitDir !== undefined && resolvedPath(mainGitDir) === common ? mainRoot : undefined;
}

/** What a marker lookup found at a path: the entry standing there, nothing (`NotFound`), or a lookup that failed otherwise (under a file, denied, a loop). */
type Probe =
  | { readonly kind: "stands"; readonly entry: Stats }
  | { readonly kind: "missing" }
  | { readonly kind: "failed" };

// A marker looked up at `path`, as a metadata read tells it.
function probe(path: string): Probe {
  try {
    return { kind: "stands", entry: statSync(path) };
  } catch (error) {
    return { kind: isMissing(error) ? "missing" : "failed" };
  }
}

// The path `marker` names under `directory`, as `AbsolutePathBuf::join` resolves one for the layer and skills
// walks: `~` or `~/rest` against the user home (`maybe_expand_home_directory`, the separators after it stripped), an
// absolute marker as given, a relative one against the directory, `.`, `..` and separators normalized, no link
// followed; the AGENTS.md walk joins through `PathUri::join`, which expands no `~`, so it passes no home. The path
// is spelled in the harness's coordinates (the directory as the harness names it) and looked up, once mapped, where
// the tree holds it.
//
// untildify expands `~` against os.homedir(), the running user's, never the placement's user home.
function markerPath(
  placement: Placement,
  directory: string,
  marker: string,
  home: string | undefined,
): string {
  const path =
    home !== undefined && (marker === "~" || marker.startsWith("~/"))
      ? resolve(home, trimStart(marker.slice(1), "/"))
      : resolve(claimedHostPath(placement, directory), marker);

  return laidPath(placement, path);
}

// The directories from the project root down to the placement's tree: each ancestor from the tree up, each marker
// at the path it names there, the first probe `ends` ends the walk at that ancestor as the root; the tree alone
// when none does, or with no markers.
function fromRoot(
  placement: Placement,
  markers: readonly string[],
  home: string | undefined,
  ends: (found: Probe, path: string, marker: string) => boolean,
): string[] {
  const { tree } = placement;
  const climbed = ancestorDirectories(tree);
  const at = climbed.findIndex((directory) =>
    markers.some((marker) => {
      const path = markerPath(placement, directory, marker, home);

      return ends(probe(path), path, marker);
    }),
  );

  return at === -1 ? [resolve(tree)] : climbed.slice(0, at + 1).reverse();
}

// The config loader's walk (`discover_project_root`): a marker standing is the root, a `.git` directory only with a
// `HEAD` inside; a lookup that fails is an absence.
function layerDirectories(placement: Placement, markers: readonly string[]): string[] {
  return fromRoot(
    placement,
    markers,
    placement.userHome,
    (found, path, marker) =>
      found.kind === "stands" &&
      (marker !== GIT_MARKER.name || !found.entry.isDirectory() || existsSync(join(path, "HEAD"))),
  );
}

/** The AGENTS.md walk (agents_md.rs, `FindUpErrorPolicy::Ignore`): a marker standing is the root; a lookup that fails is an absence. */
export function instructionDirectories(placement: Placement, markers: readonly string[]): string[] {
  return fromRoot(placement, markers, undefined, (found) => found.kind === "stands");
}

/**
 * The skills walk (ext/skills/src/host_roots.rs): a marker standing is the root, and a lookup that fails otherwise
 * than by absence ends the walk at its directory too, since an inconclusive nearer marker must not expose a parent
 * repository's skills.
 */
export function skillProjectDirectories(
  placement: Placement,
  markers: readonly string[],
): string[] {
  return fromRoot(placement, markers, placement.userHome, (found) => found.kind !== "missing");
}

/** A linked worktree's checkout and the main checkout that stands in for its hooks. */
interface LinkedCheckout {
  readonly checkout: string;
  readonly main: string;
}

/**
 * The checkout a placement's tree sits in, resolved once per derive (`resolve_root`): none; a checkout whose `.git`
 * is a directory (a link to one included), trusted by its own root; or a linked worktree whose `.git` is a regular
 * file the walk follows, trusted by its main repository's root, which stands in for its hooks.
 */
export type CheckoutTrust =
  | { readonly kind: "none" }
  | { readonly kind: "checkout"; readonly root: string }
  | ({ readonly kind: "linked" } & LinkedCheckout);

/** The checkout trust of `placement`, read once (`checkoutOf`, `mainRootOf`) and passed to every lookup of a derive; a `.git` file whose registration names this checkout as its own main is an ordinary checkout. */
export function checkoutTrustOf(placement: Placement): CheckoutTrust {
  const checkout = checkoutOf(placement);
  if (checkout === undefined) return { kind: "none" };

  const dotGit = join(checkout, ".git");
  if (directoryStandsAt(dotGit)) return { kind: "checkout", root: checkout };

  const main = entryOf(dotGit)?.isFile() ? mainRootOf(placement, checkout) : undefined;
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
function hooksFolderOverride(linked: LinkedCheckout, directory: string): string | undefined {
  if (!within(linked.checkout, directory)) return undefined;

  return join(linked.main, relative(linked.checkout, directory), ".codex");
}

// A path's trust keys as Codex spells them (`from_native_path`: the canonical spelling, the given one where the
// file system cannot canonicalize it): the harness's own spelling canonicalized first, then as given where it
// differs. Under the fence the tree stands at the claim, so Codex canonicalizes a claimed path there; on this host
// a claim stands nowhere, so its lexical form (`resolve`: separators and dot segments gone) stands in for the
// fence's canonical one.
function trustKeys(placement: Placement, path: string): string[] {
  const named = claimedHostPath(placement, path);
  const canonical = resolvedPath(named) ?? resolve(named);

  return [...new Set([canonical, named])];
}

// The paths Codex decides a project layer's trust by (`decision_for_dir` in config/src/loader/mod.rs): the layer's
// own `directory`, the project root the root markers found (`projectRoot`), then the checkout's trust root (`root`,
// of the `CheckoutTrust` read once per derive), each by its canonical spelling and then its given one, the first the
// `projects` table keys with a level deciding.
function layerTrustLookup(
  placement: Placement,
  directory: string,
  projectRoot: string,
  root: string | undefined,
): string[] {
  return [
    ...new Set([
      ...trustKeys(placement, directory),
      ...trustKeys(placement, projectRoot),
      ...(root === undefined ? [] : trustKeys(placement, root)),
    ]),
  ];
}

/**
 * The paths Codex looks the active project up by (`get_active_project` calls `from_native_path` for the cwd and
 * the trust root, which builds the lookup through `ProjectTrustLookup::from_paths`): the cwd's keys, then the trust
 * root's, each path by its canonical spelling before its given one (`trustKeys`).
 */
export function trustLookup(placement: Placement, trust: CheckoutTrust): string[] {
  const root = trustRootOf(trust);

  return [
    ...new Set([
      ...trustKeys(placement, placement.tree),
      ...(root === undefined ? [] : trustKeys(placement, root)),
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
// followed as at the folder, a regular file alone, the bytes as UTF-8): walked in `view`, read where the file the
// walk reaches stands on this host. Nothing where the walk finds no file, which the loader records as an empty
// layer (`NotFound` alone; a dangling link opens as nothing), a name under a file counting as absent for the main
// checkout's file alone; a directory at the name, a file that is not regular (`open_regular_file`,
// utils/path-utils/src/regular_file.rs), a walk no one opens, and a file that cannot be read are raised under the
// harness's name, since Codex stops before any turn on them.
function layerText(view: View, source: LayerSource): string | undefined {
  const named = join(source.folder, source.name);
  let placed: ResolvedPath;
  try {
    placed = resolvePath(named, view);
  } catch (error) {
    // A lookup this host refuses (a directory this user may not search) is a read that fails otherwise than by
    // absence, which stops Codex.
    const code = errorCode(error);
    if (code === undefined) throw error;

    throw unreadable(named, code, error);
  }
  if (placed.kind === "file" && placed.hostPath !== undefined) {
    if (!isFileSync(placed.hostPath)) throw unreadable(named, "not a regular file");

    return strictText(placed.hostPath, named, () => false);
  }
  if (placed.kind === "missing" || placed.kind === "dangling") {
    if (placed.code === "ENOENT" || source.underFileIsAbsent) return undefined;

    throw unreadable(named, placed.code);
  }

  throw unreadable(named, placed.kind === "unopenable" ? placed.code : "EISDIR");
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

// The canonical path of a place the kernel walked in the placement's view, as the harness canonicalizes it
// (`dunce::canonicalize`): the host backing where the claim is the tree's own directory on this host, the view's
// path where the claim stands for the tree (a link out of the claim landing where the host has it); nothing for a
// place that does not stand, or that the fence makes fresh. The walk, not realpath, since a `..` after a link steps
// out of the link's target as the kernel does.
function canonicalOf(placement: Placement, placed: ResolvedPath | undefined): string | undefined {
  if (placed === undefined || !isStanding(placed) || placed.hostPath === undefined)
    return undefined;

  return realOrSpelled(resolve(placement.workspace)) === realOrSpelled(resolve(placement.tree))
    ? placed.hostPath
    : placed.path;
}

// Whether a layer folder is the harness home itself, which `discover_project_layers` passes over
// (config/src/loader/mod.rs: the folder's spelling equal to the home's, or its canonical path equal to the home's
// canonical one, the home as spelled where it cannot be canonicalized): `spelled` as the harness names the folder,
// `canonical` as `canonicalOf` has it, the home walked in the same view, each without a trailing separator.
function isHarnessHome(
  placement: Placement,
  view: View,
  spelled: string,
  canonical: string,
): boolean {
  const home = resolve(placement.home);

  return (
    spelled === home || canonical === (canonicalOf(placement, walkedOrNothing(home, view)) ?? home)
  );
}

// The `.codex` folder of the project layer under `directory`, as Codex spells it (the directory's `.codex`,
// `dot_codex_abs`, whatever it links to; under the tree, which the fence binds at the claim, the claimed spelling),
// where one stands for the harness and is not the harness home itself; nothing otherwise, nothing for a folder the
// fence makes fresh, which holds no file, and nothing for one whose lookup this host refuses, which Codex discards
// (`discover_project_layers` keeps a directory its metadata lookup reached alone). The folder is placed as the kernel
// walks its name in `view`: a link whose target stands under the claim alone counts, as it does for the binary, and
// the home is passed over by the folder's spelling or its canonical path (`isHarnessHome`).
function layerFolderOf(placement: Placement, view: View, directory: string): string | undefined {
  const named = rebased(
    join(directory, PROJECT_LAYER_DIR),
    resolve(placement.tree),
    resolve(placement.workspace),
  );
  const placed = walkedOrNothing(named, view);
  if (placed?.kind !== "directory") return undefined;
  const canonical = canonicalOf(placement, placed);
  if (canonical === undefined) return undefined;

  return isHarnessHome(placement, view, named, canonical) ? undefined : named;
}

/**
 * The directories of the project layers Codex loads (`discover_project_layers`): those from the project root down to
 * the workspace whose `.codex` folder stands for the harness and is not the harness home itself, nearest the
 * workspace first as `all_layers_high_to_low` orders them. The skills loader takes each folder's `skills` as a
 * repository-scope root (`roots_from_layer_stack`, ext/skills/src/host_roots.rs) whatever the `projects` table says
 * of the project.
 */
export function projectLayerDirectories(
  placement: Placement,
  markers: readonly string[],
): string[] {
  const view = fencedView(placement.workspace, placement.tree);

  return layerDirectories(placement, markers)
    .toReversed()
    .filter((directory) => layerFolderOf(placement, view, directory) !== undefined);
}

// The layer under `directory` as Codex loads it where the directory holds a project layer folder (`layerFolderOf`,
// its file read through the folder's placement): its file parsed and the denylist stripped, then, in a linked
// worktree whose file was read, the main checkout's `.codex/config.toml` `hooks` table in place of the layer's own,
// removed where the main checkout has none (`merge_root_checkout_project_hooks`; a main file that is absent, under
// a file, or, untrusted, not TOML is an empty table); nothing for a directory without the folder. Every file is
// named by its claimed path.
function layerOf(
  placement: Placement,
  view: View,
  directory: string,
  trusted: boolean,
  linked: LinkedCheckout | undefined,
): Layer | undefined {
  const folder = layerFolderOf(placement, view, directory);
  if (folder === undefined) return undefined;

  const named = join(folder, CONFIG_FILE);
  const own = layerFile(view, { folder, name: CONFIG_FILE, underFileIsAbsent: false }, trusted);
  if (own === undefined) return { table: {}, fileOf: () => named, hooksFolder: folder };

  const sanitized: Record<string, unknown> = omit(own, PROJECT_LAYER_DENYLIST);
  const override = linked === undefined ? undefined : hooksFolderOverride(linked, directory);
  if (override === undefined) return { table: sanitized, fileOf: () => named, hooksFolder: folder };

  const mainFolder = claimedHostPath(placement, override);
  const mainNamed = join(mainFolder, CONFIG_FILE);
  const { [HOOKS_KEY]: _hooks, ...table } = sanitized;
  const main =
    layerFile(view, { folder: mainFolder, name: CONFIG_FILE, underFileIsAbsent: true }, trusted) ??
    {};
  const merged = main[HOOKS_KEY] === undefined ? table : { ...table, [HOOKS_KEY]: main[HOOKS_KEY] };

  return {
    table: merged,
    fileOf: (key) => (key === HOOKS_KEY ? mainNamed : named),
    hooksFolder: mainFolder,
  };
}

/** The hooks file beside a config.toml, as the hooks page places it. */
export function hooksFileBeside(configDirectory: string): string {
  return join(configDirectory, HOOKS_FILE);
}

// The events of the hooks file at `path`: the `hooks` member of the object it holds, or the second item of a list
// (serde takes a struct as a list of its fields too); nothing where the file is missing, or where Codex discards
// it for certain (`load_hooks_json`, discovery.rs): not a file it can read, not UTF-8 (`fs::read_to_string`), not
// JSON. Every other text is read as given, a lone surrogate or a duplicate key included.
function hookEventsOf(path: string): unknown {
  // Codex reads the file only where its metadata says a regular file (`discovery.rs`): a FIFO, a device or a
  // directory at the name is no hooks file, a lookup or read that fails is none, and so are bytes not UTF-8.
  const text = utf8Text(path);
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
 * The run a hooks file at `path` names, as the derive refuses it under the name `named`: its first event holding
 * an entry (`firstEvent`); nothing for a missing file, one whose events hold none, or one Codex discards for
 * certain (`hookEventsOf`).
 */
export function hooksFileRun(path: string, named: string): ExternalRun | undefined {
  const event = firstEvent(hookEventsOf(path));
  if (event === undefined) return undefined;

  return {
    kind: "hook",
    file: named,
    key: fieldPath(HOOKS_KEY, event),
    effect: HOOKS_FILE_EFFECT,
    row: SETTINGS_ROW,
  };
}

/**
 * The trusted project layers Codex loads as a stack, the project root's first (`discover_project_layers` in
 * config/src/loader/mod.rs): the layer of each directory from the project root (`layerDirectories`) down to the
 * workspace, loaded as `layerOf` loads it where the `projects` table trusts its directory, the project root, or the
 * checkout's trust root (`decision_for_dir`), as the fence does too since it lays the tree. A layer the table does
 * not trust is read and disabled, its parse error suppressed, so neither side applies it.
 *
 * @throws {Error} a layer's file cannot be read or is not UTF-8 (Codex stops before any turn), or a trusted layer's
 *   is not TOML
 */
export function trustedLayers(
  discovery: HomeDiscovery,
  placement: Placement,
  trust: CheckoutTrust,
): LayerStack<Layer> {
  const directories = layerDirectories(placement, discovery.rootMarkers);
  const projectRoot = directories[0] ?? placement.tree;
  const root = trustRootOf(trust);
  const linked = trust.kind === "linked" ? trust : undefined;
  const view = fencedView(placement.workspace, placement.tree);

  return layerStack(
    directories.flatMap((directory) => {
      const lookup = layerTrustLookup(placement, directory, projectRoot, root);
      const trusted = layerTrust(discovery.projects, lookup) === "trusted";
      const layer = layerOf(placement, view, directory, trusted, linked);

      return layer !== undefined && trusted ? [layer] : [];
    }),
  );
}

/**
 * What the trusted project layers name that Codex would start outside the process: the first run table of the
 * layers' fold (the file named is the highest layer's setting the table), else the hooks file beside each layer
 * (`hooksFileRun`), the project root's first; nothing where none names one.
 */
export function projectLayerRun(
  stack: LayerStack<Layer>,
  placement: Placement,
): ExternalRun | undefined {
  if (stack.merged === undefined) return undefined;

  const run = externalRunOf(stack.merged.table, stack.merged.fileOf);
  if (run !== undefined) return run;

  const view = fencedView(placement.workspace, placement.tree);
  for (const layer of stack.layers) {
    // The hooks file too is opened by its complete name; one the walk finds no file at, or whose lookup this host
    // refuses, is none (`discovery.rs` passes a metadata or read failure over).
    const hooksNamed = hooksFileBeside(layer.hooksFolder);
    const hooksPlaced = walkedOrNothing(hooksNamed, view);
    const hooks =
      hooksPlaced?.kind === "file" && hooksPlaced.hostPath !== undefined
        ? hooksFileRun(hooksPlaced.hostPath, hooksNamed)
        : undefined;
    if (hooks !== undefined) return hooks;
  }

  return undefined;
}
