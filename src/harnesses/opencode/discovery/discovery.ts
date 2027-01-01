// Where OpenCode looks for skills and instruction files, read as the harness reads it: its own discovery, scanner
// and parser (config/discovery.ts, config/plugin/skill-scan.ts, config/plugin/skill-file.ts at 2.7.0) and its
// instruction reads, transcribed from session/instructions.ts, run over a view of the tree the harness sees; the two
// skill plug-in families of config/plugin/skill.ts and the instruction walk of config/plugin/instruction.ts are
// driven over them as those files drive them. The derive lists what the walks find, the launch declares the skill
// roots above the workspace for the fence to show where they stand, and the probe refuses a workspace with one
// above it, so the three read one walk.
//
// The view is one mount table over a base, read through the kernel's own walk (./walk.ts). A sandbox's
// placement carries the table the fence applied (the plan's blanked entry and its binds, or an image's blank root
// and its mounts, with the laid tree at the claim), so a derive there reads what the fenced harness reads by
// construction. This host's own placement has the degenerate table: the host as it is, with the tree bound at the
// claim's own name under where the kernel puts its parent, or no bind at all where the tree already stands there.
// Every name is looked up inside its directory as the kernel looks it up, a bind's own place answering before any
// link there is read and a name above a bind standing as a directory; a host path is spelled to the kernel through
// a short anchor, so what the harness reaches through a short spelling is never lost to the length of its real
// one, and a name is carried byte for byte between the kernel's answers (a link's target, a directory's entry),
// spelled to the harness as node spells it; bytes are decoded as the harness's own file system decodes them.

import {
  closeSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  type Stats,
  statSync,
} from "node:fs";
import { devNull } from "node:os";
import { basename, dirname, isAbsolute, join, posix, relative, resolve, sep } from "node:path";
import { ConfigDiscovery } from "@opencode/core/config/discovery";
import { SkillFile } from "@opencode/core/config/plugin/skill-file";
import { SkillScan } from "@opencode/core/config/plugin/skill-scan";
import { substitute } from "@opencode/core/config/variable";
import { InstructionDiscovery } from "@opencode/core/instruction-discovery";
import { Location } from "@opencode/core/location";
import { cachedID, Project } from "@opencode/core/project";
import type { SessionInstructions } from "@opencode/core/session/instructions";
import { Failed, type FileInfo, NotFound, WrongKind } from "@opencode/schema/environment";
import { AbsolutePath } from "@opencode/schema/schema";
import { FSUtil } from "@opencode/util/fs-util";
import { Global } from "@opencode/util/global";
import { containsDirectory } from "@opencode/util/path";
import { ByteSize, Effect, FileSystem, Layer, Logger, Option, Result } from "effect";
import { type PlatformError, type SystemErrorTag, systemError } from "effect/PlatformError";
import {
  type ClaimedRepository,
  type ConfigEntry,
  ConfigError,
  type GitConfiguration,
  refuseUnenumerated,
  remoteUrls,
  rewritesOf,
  rewrittenUrl,
} from "../../../git/config.ts";
import {
  gitfilePath,
  mainWorkTreeOf,
  type Repository,
  repositoryReading,
  rootedRepositoryAt,
} from "../../../git/repository.ts";
import { runCollectedSync } from "../../../sandbox/process/util.ts";
import {
  ancestorDirectories,
  errorCode,
  GIT_MARKER,
  type RepositoryMarker,
  rebased,
  within,
} from "../../../shared/fs.ts";
import type { Placement, PlacementMounts, Rebind } from "../../contract/records/records.ts";
import {
  errnoError,
  hostStep,
  joinName,
  lastName,
  parentOf,
  pastNameLimit,
  pathBytes,
  pathText,
  type StepEntry,
  type StepLookup,
  spelledPath,
  type WalkKind,
  type WalkOutcome,
  walkPath,
  withHostAnchor,
} from "./walk.ts";

// Where 2.7.0 looks under the user home and up from the workspace (config/discovery.ts, config/plugin/skill.ts,
// config/plugin/instruction.ts): the XDG config directory, the two compatibility trees, and the project folder; the
// harness home holds the store alone.
const CONFIG_DIR = join(".config", "opencode");
const CLAUDE_DIR = ".claude";
const COMPATIBILITY_SKILLS = "skills";
const SKILL_FOLDERS = ["skill", "skills"] as const;
// The harness's discovery over the view, the system layer off: the config directory and the `.opencode` folders are
// what the derive models, as it did.
const DISCOVERY = ConfigDiscovery.discover({ system: false });
// The Mercurial marker the harness's project resolve walks up to beside `.git` (project.ts resolve).
const HG_MARKER: RepositoryMarker = { name: ".hg" };
const ID_FILE = "opencode";
// The remote the harness's id reads (project.ts gitDiscover).
const ORIGIN = "origin";

/** What marks the repository root the harness's project resolve walks up to from its working directory: a `.git` entry (a directory, or a linked worktree's file) or a `.hg` entry of any kind, the first found upward (project.ts resolve). */
export const REPOSITORY_MARKERS: readonly RepositoryMarker[] = [GIT_MARKER, HG_MARKER];
// The global instruction files under the user home, the first readable quoted (config/plugin/instruction.ts), and the
// home's own skill roots, which the two families read as the home's.
const GLOBAL_INSTRUCTIONS = [join(CONFIG_DIR, "AGENTS.md"), join(CLAUDE_DIR, "CLAUDE.md")] as const;
const HOME_SKILL_ROOTS = [
  join(CLAUDE_DIR, COMPATIBILITY_SKILLS),
  join(".agents", COMPATIBILITY_SKILLS),
  ...SKILL_FOLDERS.map((folder) => join(CONFIG_DIR, folder)),
] as const;

/** What the derive reads under the user home, which the live placement lays there: the global instruction files and the home's skill roots. */
export const HOME_PATHS: readonly string[] = [...GLOBAL_INSTRUCTIONS, ...HOME_SKILL_ROOTS];

// What the view's errors name themselves as, and the mode a directory the fence makes fresh reports.
const MODULE = "FileSystem";
const FRESH_MODE = 0o755;
// The reason the harness's file system gives each code node reports, as effect's node platform maps them
// (platform-node-shared handleErrnoException), so what the harness's utilities fall back on or fail on is the same.
const REASONS: ReadonlyMap<string, SystemErrorTag> = new Map([
  ["ENOENT", "NotFound"],
  ["EACCES", "PermissionDenied"],
  ["EPERM", "PermissionDenied"],
  ["EEXIST", "AlreadyExists"],
  ["EISDIR", "BadResource"],
  ["ENOTDIR", "BadResource"],
  ["ELOOP", "BadResource"],
  ["EBUSY", "Busy"],
]);
// The codes a place of the view cannot be settled under: a missing name, a denied one, a loop, a name too long.
const UNRESOLVED = new Set(["ENOENT", "ENOTDIR", "EACCES", "EPERM", "ELOOP", "ENAMETOOLONG"]);
// The harness's cap on one instruction file (session/instructions.ts MAX_BYTES), the chunk a read takes at a time,
// the marker of a walk a read left unavailable, and the decoder of a file's bytes, which strips a byte order mark
// as the harness's own file system does.
const MAX_BYTES = 512 * 1024;
const CHUNK = 64 * 1024;
const UNAVAILABLE = Symbol("the instruction walk is unavailable");
const DECODER = new TextDecoder();
// This host's files, for a file token of the user home's configuration: the user home stands on this host where the
// fence mounts it, and the one read the substitution makes is the file's bytes (FSUtil readFileString).
const HOST_FILES: FileSystem.FileSystem = FileSystem.make(
  FileSystem.makeNoop({
    readFile: (path) =>
      Effect.try({
        try: () => new Uint8Array(readFileSync(path)),
        catch: (cause) => platformError("readFile", path, cause),
      }),
  }),
);
// A directory the fence makes fresh: a name above a bind where the base shows nothing, or something else.
const FRESH = Symbol("a directory the fence makes fresh");

/** One skill as the listing names it; `advertised` is whether the harness lists it (built-in ones always are). */
export interface Skill {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly advertised: boolean;
}

/**
 * A child process run on this host for what the fenced harness asks its version control at a directory of the
 * view: the host directory to run in, and the environment naming the repository's host places and the home's.
 */
export interface HostCommand {
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
}

/**
 * A git repository as the harness's discovery reads it over the view (git.ts repo.discover), one of the modelled
 * states (`unmodelledGit`): the work tree's top as the view spells it (the `.git`'s own directory under
 * `core.bare`) and the main work tree's directory (the first `git worktree list` names, else the top), the id
 * cached under the common directory, the origin's URL as git reads it (its one `insteadOf` applied, or none), and
 * the command the harness's history reading runs as, pinned to the repository's host places.
 */
interface GitRepository {
  readonly top: string;
  readonly main: string;
  readonly cached: string | undefined;
  readonly origin: string | undefined;
  readonly commands: HostCommand;
}

/** A Mercurial repository as the view shows it: the id cached under `.hg`, and the command `hg` runs as in the root's host directory, none where the view holds the root apart from this host. */
export interface HgRepository {
  readonly cached: string | undefined;
  readonly command: HostCommand | undefined;
}

/**
 * The project the harness's resolve places the claim in over the view (project.ts resolve): its root directory as
 * the view spells it (the resolved claim when nothing is found above), and the version control behind it, git
 * where git reads a repository behind the `.git` found and the view shows what git names, Mercurial for a `.hg`,
 * none otherwise.
 */
export type ProjectRoot =
  | { readonly root: string; readonly vcs: undefined }
  | { readonly root: string; readonly vcs: "git"; readonly git: GitRepository }
  | { readonly root: string; readonly vcs: "hg"; readonly hg: HgRepository };

/**
 * A project configuration file the harness loads over the view: its path as the harness sees it, and its text as
 * the harness parses it, the file's `{env:}` and `{file:}` tokens substituted as the harness substitutes them before
 * the parse (config/variable.ts substitute, the package's own): a variable read from the environment the fenced run
 * starts from (the caller's, launch.ts runEnvironmentOf), an unset one the empty string; a file read relative to the
 * configuration's directory through the view, `~` the placement's user home, a missing or unreadable file the empty
 * string under the harness's warning; a file token on a comment line left as written, a variable substituted there
 * too.
 */
export interface ProjectConfiguration {
  readonly path: string;
  readonly text: string;
}

/** The discovery over one placement, read once for a request: the project the claim sits in, the project configuration files, the skills over the built-in ones, and the instruction block. */
export interface Discovered {
  readonly placement: Placement;
  readonly project: ProjectRoot;
  projectConfigurations(): readonly ProjectConfiguration[];
  skills(builtIn: readonly Skill[]): Map<string, Skill>;
  instructionBlock(): string;
}

/** What the harness's discovery found over the view. */
type Found = Effect.Success<typeof DISCOVERY>;

/** A skill as the harness's parser gives it. */
type ParsedSkill = Extract<SkillFile.ParseResult, { readonly _tag: "Parsed" }>["skill"];

/** The environment the harness's instruction reader reads through: its files, its path rules, and that it is there. */
type ReadingEnvironment = Parameters<typeof SessionInstructions.discoverUp>[0]["environment"];
// What the harness's walk up the directories yields: the files read, and whether a read left it unavailable.
type UpWalk = Effect.Success<ReturnType<typeof SessionInstructions.discoverUp>>;
// What one instruction read yields: the file, the unavailable marker, or nothing.
type Outcome = InstructionDiscovery.File | typeof UNAVAILABLE | undefined;

/** One read's range, as the reader asks for it. */
interface Range {
  readonly offset: number;
  readonly length: number;
}

/** The tree the harness sees over a placement: the claim, the project root the harness's resolve gives it over this tree, the user home its global paths hang from, and the mounts (the binds canonical on their host side, the longest spelling first). */
interface View {
  readonly claim: string;
  readonly project: string;
  readonly userHome: string;
  readonly mounts: PlacementMounts;
}

/** A view with the discovery's reading of it, the project the claim sits in, and the claim where the kernel puts it, so a request reads the discovery once. */
interface Viewed {
  readonly view: View;
  readonly found: Found;
  readonly project: ProjectRoot;
  readonly claimReal: string;
}

/** Where a path of the view stands: a host path to read; a directory above a bind, backed by the host's directory there, or fresh where the host has none; or nothing, under the blanked base. */
type Place =
  | { readonly kind: "host"; readonly host: string }
  | { readonly kind: "overlay"; readonly hostDir: string }
  | { readonly kind: "fresh" }
  | { readonly kind: "missing" };

/** What stands at a path of the view: the host's entry and where it was read, or a fresh directory. */
type Entry = { readonly stats: Stats; readonly host: string } | typeof FRESH;

/** One entry of a directory of the view: its name as the walk carries it (`pathText`) and what stands there, a link not followed. */
interface Listed {
  readonly name: string;
  readonly entry: Stats | typeof FRESH;
}

/** The roots a view is read at: the claimed workspace, the tree holding its files, the user home, and a sandbox placement's mounts. */
export type ViewRoots = Pick<Placement, "workspace" | "tree" | "userHome" | "mounts">;

// A path of the view resolved: its real path and what stands there.
interface Resolved {
  readonly real: string;
  readonly kind: WalkKind;
}

// The claim as the harness spells its working directory: absolute and normalized, as the fence's plan requires it
// (a `..`, a repeated separator or a trailing one would make the tree's files stand at another spelling).
function normalizedClaim(workspace: string): string {
  if (!isAbsolute(workspace) || resolve(workspace) !== workspace) {
    throw new Error(
      `the workspace ${workspace} is not a normalized absolute path, which the fence refuses too: name the workspace as the harness spells its working directory`,
    );
  }

  return workspace;
}

function isMissingCode(cause: unknown): boolean {
  const code = errorCode(cause);

  return code === "ENOENT" || code === "ENOTDIR";
}

function isUnresolved(cause: unknown): boolean {
  const code = errorCode(cause);

  return code !== undefined && UNRESOLVED.has(code);
}

// A path made absolute under the claim, the names kept as written for the walk to take (a `..` after a link is the
// kernel's to resolve, never collapsed here).
function absoluteUnder(claim: string, path: string): string {
  return isAbsolute(path) ? path : joinName(claim, path);
}

// The host's own lookups of a path's last name, spelled through a short anchor of its directory, each name handed
// to the kernel byte for byte.
function hostLstat(host: string): Stats {
  if (host === sep) return lstatSync(sep);

  return withHostAnchor(parentOf(host), (anchor) =>
    lstatSync(pathBytes(joinName(anchor, lastName(host)))),
  );
}

// The entries of the host directory `host`, each name byte for byte with what stands there (a link not followed),
// looked up under one anchor; one gone between the listing and its lookup is none.
function hostEntries(host: string): Listed[] {
  return withHostAnchor(host, (anchor) =>
    readdirSync(pathBytes(anchor), { encoding: "buffer" }).flatMap((name) => {
      const entry = lstatSync(pathBytes(joinName(anchor, pathText(name))), {
        throwIfNoEntry: false,
      });

      return entry === undefined ? [] : [{ name: pathText(name), entry }];
    }),
  );
}

function hostOpen(host: string): number {
  return withHostAnchor(parentOf(host), (anchor) =>
    openSync(pathBytes(joinName(anchor, lastName(host))), "r"),
  );
}

function hostBytes(host: string): Uint8Array {
  return withHostAnchor(parentOf(host), (anchor) =>
    readFileSync(pathBytes(joinName(anchor, lastName(host)))),
  );
}

// Where the kernel puts the host `path`, every link followed: its real path, else nothing where the walk ends
// short (a missing name, a dangling link, a loop, a name too long) or the kernel refuses it (`isUnresolved`).
function hostRealOf(path: string): Extract<WalkOutcome, { ok: true }> | undefined {
  try {
    const outcome = walkPath(path);

    return outcome.ok &&
      outcome.completed &&
      outcome.kind !== "missing" &&
      outcome.kind !== "dangling"
      ? outcome
      : undefined;
  } catch (cause) {
    if (isUnresolved(cause)) return undefined;

    throw cause;
  }
}

// The binds, one per spelling, the later one standing where two name one (as the fence mounts the later over the
// earlier), the longest spelling first so a path finds the nearest; each host side canonical through the kernel, a
// host the kernel cannot settle (a launch's view of a claim that stands nowhere here) its own spelling.
function bindsOf(binds: readonly Rebind[]): Rebind[] {
  const byAt = new Map<string, Rebind>();
  for (const { at, from } of binds) byAt.set(at, { at, from: canonicalOf(from) });

  return [...byAt.values()].sort((a, b) => b.at.length - a.at.length);
}

function canonicalOf(path: string): string {
  return hostRealOf(path)?.real ?? resolve(path);
}

// Where the kernel puts the directory `dir` on this host: its names walked as far as they lead to directories, each
// link on the way followed, and the rest kept as spelled from where the walk stopped (a missing name, a file, a
// loop, a denied directory), as a fence makes that rest fresh.
function hostParentAt(dir: string): string {
  const names = dir.split(sep).filter((name) => name !== "");
  let real: string = sep;
  for (const [index, name] of names.entries()) {
    let outcome: ReturnType<typeof walkPath>;
    try {
      outcome = walkPath(joinName(real, name));
    } catch (cause) {
      if (isUnresolved(cause)) return [real, ...names.slice(index)].join(sep).replace(/^\/\//, sep);

      throw cause;
    }
    if (!outcome.ok || !outcome.completed || outcome.kind !== "directory") {
      return [real, ...names.slice(index)].join(sep).replace(/^\/\//, sep);
    }
    real = outcome.real;
  }

  return real;
}

// A name above a bind, where the base's directory stands behind it when the base has one there (a link to one
// included), else fresh: the fence makes the way down to a mount, and a missing name, a file, a loop or a denied
// directory on it on this host does not stand in the way.
function overlayOrFresh(host: string): Place {
  const real = hostRealOf(host);

  return real?.kind === "directory" ? { kind: "overlay", hostDir: real.real } : { kind: "fresh" };
}

function bindAt(view: View, path: string): Rebind | undefined {
  return view.mounts.binds.find((bind) => bind.at === path);
}

// Where the real `path` of the view stands: a bind answers for its own place and everything under it; above a bind
// the name is a directory; under the blanked base nothing else stands; the rest is this host.
function placeOf(view: View, path: string): Place {
  const { binds } = view.mounts;
  const above = binds.some((bind) => bind.at !== path && within(path, bind.at));
  const bind = binds.find((bind) => within(bind.at, path));
  if (bind !== undefined) {
    const host = rebased(path, bind.at, bind.from);

    return path === bind.at || !above ? { kind: "host", host } : overlayOrFresh(host);
  }

  const blanked =
    view.mounts.base === "image" || view.mounts.fresh.some((entry) => within(entry, path));
  if (above) return blanked ? { kind: "fresh" } : overlayOrFresh(path);

  return blanked ? { kind: "missing" } : { kind: "host", host: path };
}

// What the host holds at a bind's host side, as the fence mounts it: the entry its spelling leads to, every link
// followed, or nothing where this host has none (a launch's view of a claim that stands nowhere here).
function hostMounted(from: string): Stats | undefined {
  try {
    return withHostAnchor(parentOf(from), (anchor) =>
      statSync(pathBytes(joinName(anchor, lastName(from))), { throwIfNoEntry: false }),
    );
  } catch (cause) {
    if (isMissingCode(cause)) return undefined;

    throw cause;
  }
}

// What stands at a bind's own place: what the host holds at its host side, or a fresh directory where it has none.
function bindEntry(bind: Rebind): StepEntry {
  if (bind.from === sep) return "directory";

  const mounted = hostMounted(bind.from);

  return mounted === undefined || mounted.isDirectory() ? "directory" : "file";
}

// A `.` or `..` looked up inside the directory `dir` of the view where it stands: on the host where this host
// holds the directory (a bind's host side, or the host's directory behind a name above a bind, so a `..` out of a
// mount or through an overlaid directory checks that directory's own search bit), a fresh directory answering as one.
function dotStep(view: View, dir: string, name: string): StepEntry {
  const parent = placeOf(view, dir);
  if (parent.kind === "missing") return "missing";
  const parentHost = hostDirectoryOf(parent);

  return parentHost === undefined ? "directory" : hostStep(parentHost, name);
}

// A plain `name` looked up inside the directory `dir` of the view. Under a directory this host holds (a host
// directory, or the host's directory behind a name above a bind) that the table answers for (a bind's place, a
// fresh name, a blanked one) the host directory is looked up first, so one the process may not search refuses the
// name as the kernel would; under a directory the fence makes fresh a name past the component limit is one its
// tmpfs can never open; then the name's place answers: a bind's own entry at its place, the host's lookup inside
// the host directory elsewhere, which checks the search bit before the length itself.
function nameStep(view: View, dir: string, name: string): StepEntry {
  const parent = placeOf(view, dir);
  const candidate = joinName(dir, name);
  const bind = bindAt(view, candidate);
  const place = placeOf(view, candidate);
  const parentHost = hostDirectoryOf(parent);
  if (parentHost !== undefined && (bind !== undefined || place.kind !== "host")) {
    hostStep(parentHost, ".");
  }
  if (parentHost === undefined && pastNameLimit(name)) return "unopenable";
  if (place.kind === "missing") return "missing";
  if (place.kind !== "host") return "directory";
  if (bind !== undefined) return bindEntry(bind);
  if (parent.kind === "host") return hostStep(parent.host, name);
  if (parent.kind === "overlay") return hostStep(parent.hostDir, name);

  return hostStep(parentOf(place.host), lastName(place.host));
}

// The directory this host holds at a place of the view: a host directory, or the one behind a name above a bind;
// none where the fence makes the directory fresh or nothing stands.
function hostDirectoryOf(place: Place): string | undefined {
  if (place.kind === "host") return place.host;

  return place.kind === "overlay" ? place.hostDir : undefined;
}

// The view as the kernel walk reads it, one name inside one directory at a time.
function stepOf(view: View): StepLookup {
  return (dir: string, name: string): StepEntry =>
    name === "." || name === ".." ? dotStep(view, dir, name) : nameStep(view, dir, name);
}

/** Where a path of the view resolves: the real path reached and what stands there. */
// The `path` of the view as the kernel resolves it there, every link followed name by name, a link at the last
// name followed or, with `followFinal` false, standing as itself; a name left under a file is the kernel's ENOTDIR,
// which the harness's utilities fail on, a missing name its ENOENT, which they fall back on.
function resolveIn(view: View, path: string, followFinal = true): Resolved {
  const outcome = walkPath(path, stepOf(view), followFinal);
  if (!outcome.ok) {
    throw errnoError(outcome.reason === "loop" ? "ELOOP" : "ENAMETOOLONG", "realpath", path);
  }
  if (outcome.kind === "notdir") throw errnoError("ENOTDIR", "realpath", path);
  if (!outcome.completed || outcome.kind === "missing" || outcome.kind === "dangling") {
    throw errnoError("ENOENT", "realpath", path);
  }

  return { real: outcome.real, kind: outcome.kind };
}

// The `path` of the view resolved, else as spelled where the kernel cannot settle it.
function resolvedOf(view: View, path: string): string {
  try {
    return resolveIn(view, path).real;
  } catch (cause) {
    if (isUnresolved(cause)) return resolve(path);

    throw cause;
  }
}

// What stands at the real `path` of the view, a link there not followed.
function entryAt(view: View, path: string): Entry {
  const place = placeOf(view, path);
  if (place.kind === "fresh") return FRESH;
  if (place.kind === "missing") throw errnoError("ENOENT", "lstat", path);

  const host = place.kind === "overlay" ? place.hostDir : place.host;
  try {
    return { stats: hostLstat(host), host };
  } catch (cause) {
    if (isMissingCode(cause) && place.kind === "overlay") return FRESH;

    throw cause;
  }
}

// What stands at the `path` of the view, links followed.
function statOf(view: View, path: string): Entry {
  return entryAt(view, resolveIn(view, path).real);
}

// What stands at a bind's own place for a listing: what the host holds at its host side, or fresh where it has none.
function bindListed(bind: Rebind): Stats | typeof FRESH {
  return hostMounted(bind.from) ?? FRESH;
}

// The host's entries where the view shows a directory at `place`: a host directory's own, a directory above a
// bind the host's where it has one, else none.
function baseEntriesOf(place: Place): Listed[] {
  if (place.kind === "host") return hostEntries(place.host);
  if (place.kind !== "overlay") return [];

  try {
    return hostEntries(place.hostDir);
  } catch (cause) {
    if (isMissingCode(cause)) return [];

    throw cause;
  }
}

// The way down from `real` to each bind under it, over the host's entries: a bind's own entry stands for its name,
// and a fresh directory for a name on the way where the host has no directory, as the fence mounts them.
function withBindsUnder(view: View, real: string, byName: Map<string, Listed>): void {
  for (const bind of view.mounts.binds) {
    if (bind.at === real || !within(real, bind.at)) continue;

    const rest = real === sep ? bind.at.slice(1) : bind.at.slice(real.length + 1);
    const name = rest.split(sep)[0] ?? "";
    if (rest === name) {
      byName.set(name, { name, entry: bindListed(bind) });
      continue;
    }

    const current = byName.get(name)?.entry;
    if (current === undefined || current === FRESH || !current.isDirectory()) {
      byName.set(name, { name, entry: FRESH });
    }
  }
}

// The entries of the real directory `real` of the view: the host's where the view shows them, and under it the way
// down to each bind.
function listedAt(view: View, real: string): Listed[] {
  const place = placeOf(view, real);
  if (place.kind === "missing") throw errnoError("ENOENT", "scandir", real);

  const byName = new Map<string, Listed>(baseEntriesOf(place).map((item) => [item.name, item]));
  withBindsUnder(view, real, byName);

  return [...byName.values()];
}

function entriesOf(view: View, path: string): Listed[] {
  return listedAt(view, resolveIn(view, path).real);
}

// The host side of the file at `path` of the view, its links followed; a directory is refused as the kernel refuses
// reading one.
function hostFileOf(view: View, path: string): string {
  const found = entryAt(view, resolveIn(view, path).real);
  if (found === FRESH || found.stats.isDirectory()) throw errnoError("EISDIR", "read", path);

  return found.host;
}

// The entry named by node's `code`, or what a lookup that failed cannot tell (an I/O failure).
function platformError(method: string, path: string, cause: unknown): PlatformError {
  const code = errorCode(cause);

  return systemError({
    _tag: (code !== undefined && REASONS.get(code)) || "Unknown",
    module: MODULE,
    method,
    pathOrDescriptor: path,
    cause,
  });
}

// The kind of an entry, as the harness's file system names it.
function kindOf(entry: Stats | typeof FRESH): FileSystem.File.Type {
  if (entry === FRESH || entry.isDirectory()) return "Directory";
  if (entry.isFile()) return "File";
  if (entry.isSymbolicLink()) return "SymbolicLink";
  if (entry.isBlockDevice()) return "BlockDevice";
  if (entry.isCharacterDevice()) return "CharacterDevice";
  if (entry.isFIFO()) return "FIFO";

  return entry.isSocket() ? "Socket" : "Unknown";
}

function infoOf(entry: Entry): FileSystem.File.Info {
  if (entry === FRESH) {
    return {
      type: "Directory",
      mtime: Option.none(),
      atime: Option.none(),
      birthtime: Option.none(),
      dev: 0n,
      ino: Option.none(),
      mode: FRESH_MODE,
      nlink: Option.none(),
      uid: Option.none(),
      gid: Option.none(),
      rdev: Option.none(),
      size: ByteSize.bytes(0),
      blksize: Option.none(),
      blocks: Option.none(),
    };
  }

  const { stats } = entry;

  return {
    type: kindOf(stats),
    mtime: Option.some(stats.mtime),
    atime: Option.some(stats.atime),
    birthtime: Option.some(stats.birthtime),
    dev: BigInt(stats.dev),
    ino: Option.some(BigInt(stats.ino)),
    mode: stats.mode,
    nlink: Option.some(BigInt(stats.nlink)),
    uid: Option.some(stats.uid),
    gid: Option.some(stats.gid),
    rdev: Option.some(BigInt(stats.rdev)),
    size: ByteSize.bytes(stats.size),
    blksize: Option.some(ByteSize.bytes(stats.blksize)),
    blocks: Option.some(BigInt(stats.blocks)),
  };
}

// The reads the harness's discovery and scanner make, each over the view, synchronous and failing as the harness's
// own file system fails (effect's PlatformError), so what the harness skips on a failure is skipped here; effect's
// own constructor derives `exists` from `access` and `readFileString` from `readFile`, as it does for the harness's
// node platform (a missing path false, a byte order mark stripped, an undecodable byte replaced). A name goes back
// to the harness as node spells it.
function fileSystemOf(view: View): FileSystem.FileSystem {
  const sync =
    <A>(method: string, read: (path: string) => A) =>
    (path: string): Effect.Effect<A, PlatformError> =>
      Effect.try({
        try: () => read(absoluteUnder(view.claim, path)),
        catch: (cause) => platformError(method, path, cause),
      });
  const entries = (path: string): FileSystem.DirectoryEntry[] =>
    entriesOf(view, path).map((item) => ({
      name: spelledPath(item.name),
      type: kindOf(item.entry),
    }));

  return FileSystem.make(
    FileSystem.makeNoop({
      access: sync("access", (path) => {
        statOf(view, path);
      }),
      stat: sync("stat", (path) => infoOf(statOf(view, path))),
      realPath: sync("realPath", (path) => spelledPath(resolveIn(view, path).real)),
      readDirectory: sync("readDirectory", (path) => entries(path).map((entry) => entry.name)),
      readDirectoryEntries: sync("readDirectoryEntries", entries),
      readFile: sync("readFile", (path) => hostBytes(hostFileOf(view, path))),
    }),
  );
}

// The kind the harness's environment reports for an entry.
function fileKindOf(entry: Stats | typeof FRESH): FileInfo["type"] {
  if (entry === FRESH || entry.isDirectory()) return "directory";
  if (entry.isFile()) return "file";

  return entry.isSymbolicLink() ? "symlink" : "other";
}

function fileInfoOf(entry: Entry): FileInfo {
  return entry === FRESH
    ? { type: "directory", size: 0, mtimeMs: 0 }
    : { type: fileKindOf(entry.stats), size: entry.stats.size, mtimeMs: entry.stats.mtimeMs };
}

// A failure of the harness's environment at `path`: a missing file by its own name, anything else by the host's
// error as the harness's own driver passes it, so the instruction reads see a denied access by its code.
function environmentFailure(path: string, cause: unknown): NotFound | Failed {
  return isMissingCode(cause) ? new NotFound({ path }) : new Failed({ path, cause });
}

// The bytes of the file at `host` from `offset`, read until the end or `limit` bytes, whatever its size says (a
// file the kernel sizes at zero may still give bytes, which the harness's driver reads the same way).
function bytesOf(host: string, offset: number, limit: number): Uint8Array {
  const chunks: Uint8Array[] = [];
  let total = 0;
  const fd = hostOpen(host);
  try {
    while (total < limit) {
      const chunk = new Uint8Array(Math.min(CHUNK, limit - total));
      const count = readSync(fd, chunk, 0, chunk.length, offset + total);
      if (count === 0) break;

      chunks.push(chunk.subarray(0, count));
      total += count;
    }
  } finally {
    closeSync(fd);
  }

  return Buffer.concat(chunks, total);
}

// The bytes of the file at `path` of the view in `range`, as the harness's environment reads them: the file's size
// beside them, a path that is no file refused by its kind.
function readRange(
  view: View,
  path: string,
  range: Range | undefined,
): { info: FileInfo; bytes: Uint8Array } {
  const found = entryAt(view, resolveIn(view, path).real);
  if (found === FRESH || !found.stats.isFile()) {
    throw new WrongKind({ path, actual: fileKindOf(found === FRESH ? FRESH : found.stats) });
  }

  return {
    info: fileInfoOf(found),
    bytes: bytesOf(found.host, range?.offset ?? 0, range?.length ?? Number.POSITIVE_INFINITY),
  };
}

// The environment the harness's instruction reader reads through, over the view, as its own files contract reads
// (environment/files.ts): `read` and `list` follow a final link, `stat` reports the entry itself, each failing as
// the harness's environment fails; every write fails, since the derive runs nothing and writes nowhere.
function environmentOf(view: View): ReadingEnvironment {
  const failing = (path: string, cause: unknown): NotFound | WrongKind | Failed =>
    cause instanceof WrongKind ? cause : environmentFailure(path, cause);
  const refused = (path: string): Effect.Effect<never, Failed> =>
    Effect.fail(new Failed({ path, cause: new Error("the derive writes nowhere") }));

  return {
    available: true,
    path: posix,
    files: {
      read: (path, range) =>
        Effect.try({
          try: () => readRange(view, absoluteUnder(view.claim, path), range),
          catch: (cause) => failing(path, cause),
        }),
      stat: (path) =>
        Effect.try({
          try: () =>
            fileInfoOf(entryAt(view, resolveIn(view, absoluteUnder(view.claim, path), false).real)),
          catch: (cause) => environmentFailure(path, cause),
        }),
      list: (path) =>
        Effect.try({
          try: () => {
            const { real } = resolveIn(view, absoluteUnder(view.claim, path));
            const found = entryAt(view, real);
            if (found !== FRESH && !found.stats.isDirectory()) {
              throw new WrongKind({ path, actual: fileKindOf(found.stats) });
            }

            return listedAt(view, real).map((item) => ({
              name: spelledPath(item.name),
              type: fileKindOf(item.entry),
            }));
          },
          catch: (cause) => failing(path, cause),
        }),
      write: refused,
      remove: refused,
      mkdir: refused,
      append: refused,
      move: refused,
    },
  };
}

// The harness's instruction reads (session/instructions.ts), transcribed over the environment and typed by its
// signatures: importing that module loads the harness's config and provider graph (about 3 MB of bundle, and
// jsonc-parser's UMD entry, which a node start cannot resolve), so the three reads stand here. A file above the cap
// is dropped; a missing or denied one is skipped; another failure marks the walk unavailable, after which the harness
// quotes no instruction file at all.
function isAccessDenied(cause: unknown): boolean {
  return (
    cause !== null &&
    typeof cause === "object" &&
    "code" in cause &&
    (cause.code === "EPERM" || cause.code === "EACCES")
  );
}

function readOne(environment: ReadingEnvironment, target: string): Effect.Effect<Outcome> {
  if (!environment.available) return Effect.undefined;

  return Effect.result(environment.files.read(target, { offset: 0, length: MAX_BYTES + 1 })).pipe(
    Effect.map((file): Outcome => {
      if (Result.isFailure(file)) {
        return file.failure._tag === "Environment.Failed" && !isAccessDenied(file.failure.cause)
          ? UNAVAILABLE
          : undefined;
      }
      if (file.success.info.size > MAX_BYTES || file.success.bytes.byteLength > MAX_BYTES)
        return undefined;

      return new InstructionDiscovery.File({
        path: target,
        content: DECODER.decode(file.success.bytes),
      });
    }),
  );
}

// The first of `targets` that reads, in their order.
function readFirst(
  environment: ReadingEnvironment,
  targets: readonly string[],
): Effect.Effect<Outcome> {
  return Effect.forEach(targets, (target) => readOne(environment, target), {
    concurrency: "unbounded",
  }).pipe(Effect.map((outcomes) => outcomes.find((outcome) => outcome !== undefined)));
}

// One file per directory from `start` up to `stop` inclusive (the directories the shared walk upward names), the
// first of `names` that reads there.
function discoverUp(
  environment: ReadingEnvironment,
  start: string,
  stop: string,
  names: readonly string[],
): Effect.Effect<UpWalk> {
  return Effect.forEach(
    ancestorDirectories(start, stop),
    (dir) =>
      readFirst(
        environment,
        names.map((name) => environment.path.join(dir, name)),
      ),
    { concurrency: "unbounded" },
  ).pipe(
    Effect.map((outcomes) => ({
      files: outcomes.filter(
        (outcome): outcome is InstructionDiscovery.File =>
          outcome instanceof InstructionDiscovery.File,
      ),
      unavailable: outcomes.some((outcome) => outcome === UNAVAILABLE),
    })),
  );
}

// The harness's own services over the view: its file system utilities, its global paths with the placement's OS
// home and config directory, and a location at the claim in the project its resolve gives it (the root's directory,
// under the global id, since the derive reads the config directory and the `.opencode` folders alone).
function run<A, E>(
  view: View,
  program: Effect.Effect<A, E, FSUtil.Service | Global.Service | Location.Service>,
): A {
  const { userHome } = view;
  const directory = AbsolutePath.make(view.claim);
  const project = AbsolutePath.make(view.project);
  const location = new Location.Info({
    directory,
    project: { id: Project.ID.global, directory: project, canonical: project },
  });
  const utilities = FSUtil.layer.pipe(
    Layer.provide(Layer.succeed(FileSystem.FileSystem, fileSystemOf(view))),
  );

  return Effect.runSync(
    program.pipe(
      Effect.provide(utilities),
      Effect.provideService(
        Global.Service,
        Global.make({ home: userHome, config: join(userHome, CONFIG_DIR) }),
      ),
      Effect.provideService(Location.Service, location),
    ),
  );
}

// The skill folders the two families read as the home's own: the first compatibility root of each tree, which the
// discovery lists as the home's, and the config directory's (config/plugin/skill.ts).
function homeFoldersOf(found: Found): string[] {
  const global = found.global === undefined ? [] : [found.global];

  return [
    ...[found.claude[0], found.agents[0]]
      .filter((root): root is NonNullable<typeof root> => root !== undefined)
      .map((root) => join(root, COMPATIBILITY_SKILLS)),
    ...global.flatMap((directory) => SKILL_FOLDERS.map((folder) => join(directory, folder))),
  ];
}

// The skill folders the two families read above the workspace, as the harness spells them: the compatibility
// roots the discovery found beyond the home's own, and each project folder's `skill` and `skills`. The discovery
// has already dropped an entry that resolves to one of the home's.
function ancestorFoldersOf(found: Found): string[] {
  return [
    ...[...found.claude.slice(1), ...found.agents.slice(1)].map((root) =>
      join(root, COMPATIBILITY_SKILLS),
    ),
    ...found.project.flatMap((entry) => SKILL_FOLDERS.map((folder) => join(entry.path, folder))),
  ];
}

// The variables the package's substitution reads: `environment`, the one the fenced run starts from, and for a name
// it lacks the empty string, since the package falls back to this process's own variables for such a name
// (variable.ts replaceEnv) while the fenced harness has none of the caller's; every name this process has at the
// call, the package's home seam among them, is given the empty string under the fenced values.
function substitutionVariables(
  environment: Readonly<Record<string, string>>,
): Record<string, string> {
  return {
    ...Object.fromEntries(Object.keys(process.env).map((name) => [name, ""])),
    ...environment,
  };
}

// `read` run with the package's own home set to `home`: the package expands `~` in a file token through its
// Global.Path.home, which reads its test seam OPENCODE_TEST_HOME before the operating system's home and takes no
// input, so the seam names the placement's user home for the synchronous call and is restored after it, whatever
// the call does.
function withPackageHome<A>(home: string, read: () => A): A {
  const previous = process.env.OPENCODE_TEST_HOME;
  process.env.OPENCODE_TEST_HOME = home;
  try {
    return read();
  } finally {
    if (previous === undefined) delete process.env.OPENCODE_TEST_HOME;
    else process.env.OPENCODE_TEST_HOME = previous;
  }
}

// `text` of the configuration file at `path` with its `{env:}` and `{file:}` tokens substituted as the harness
// substitutes every configuration document before the parse (config.ts loadDocument, config/variable.ts substitute):
// a variable from `environment`, a name it lacks the empty string (substitutionVariables); a file read through
// `files` relative to the file's directory, `~` the user home `home` through the package's home seam
// (withPackageHome), a missing one the empty string under the harness's warning, kept out of this process's log;
// the package adds each file's resolved path to `references` where a set is given.
function substituted(
  files: FileSystem.FileSystem,
  home: string,
  path: string,
  text: string,
  environment: Readonly<Record<string, string>>,
  references?: Set<string>,
): string {
  return withPackageHome(home, () =>
    Effect.runSync(
      substitute({
        type: "path",
        path,
        text,
        env: substitutionVariables(environment),
        ...(references === undefined ? {} : { references }),
      }).pipe(
        Effect.provide(Logger.layer([])),
        Effect.provide(
          FSUtil.layer.pipe(Layer.provide(Layer.succeed(FileSystem.FileSystem, files))),
        ),
      ),
    ),
  );
}

/**
 * `text`, the user home's configuration file at `path`, with its tokens substituted as the harness substitutes it
 * before the parse, under `environment`, the one the fenced run starts from (launch.ts runEnvironmentOf): a file
 * token reads this host, where the user home stands, relative to the file's directory, `~` the user home `home`;
 * each file's resolved path is added to `references` where a set is given.
 */
export function substitutedConfiguration(
  home: string,
  path: string,
  text: string,
  environment: Readonly<Record<string, string>>,
  references?: Set<string>,
): string {
  return substituted(HOST_FILES, home, path, text, environment, references);
}

// The project configuration files the harness loads over the view, as config/discovery.ts finds them: the files
// named opencode.json or opencode.jsonc in the claim and in each directory above it (the discovery's `direct`, the
// home's own roots left out), and in each present `.opencode` directory of those (`project`); each read through the
// view where a file stands there, a missing one left to the harness, which loads none; each text substituted
// (substituted) over the view's files, the drop a missing reference leads to being the caller's notice.
function projectConfigurationsIn(
  view: View,
  found: Found,
  environment: Readonly<Record<string, string>>,
): ProjectConfiguration[] {
  const candidates = [
    ...found.direct,
    ...found.project
      .filter((entry) => entry.present)
      .flatMap((entry) => ConfigDiscovery.names.map((name) => join(entry.path, name))),
  ];

  return candidates.flatMap((path): ProjectConfiguration[] => {
    try {
      const entry = statOf(view, path);
      if (entry === FRESH || !entry.stats.isFile()) return [];

      const text = substituted(
        fileSystemOf(view),
        view.userHome,
        path,
        DECODER.decode(hostBytes(entry.host)),
        environment,
      );

      return [{ path, text }];
    } catch (cause) {
      if (isMissingCode(cause) || isUnresolved(cause)) return [];

      throw cause;
    }
  });
}

// Whether `folder` is the claim's own or under it, as spelled or where the kernel puts the claim: the tree's, read
// at the claim, never declared.
function insideClaim(view: View, claimReal: string, folder: string): boolean {
  return within(view.claim, folder) || within(claimReal, folder);
}

// A folder that, where the kernel puts it, holds the claim is refused, the home's own included: the harness scans
// that folder whole, where the fence shows the tree alone. A folder spelled outside the claim that stands at the
// claim or inside it through a link reads the tree there, as the fence binds the laid tree's copy for a link into
// the workspace.
function refuseHolding(view: View, claimReal: string, folders: readonly string[]): void {
  for (const folder of folders) {
    const resolved = resolvedOf(view, folder);
    if (resolved !== claimReal && within(resolved, claimReal)) {
      throw new Error(
        `the workspace ${view.claim} sits inside the skill root ${resolved}, which the harness scans whole and the fence does not carry: name a workspace outside every skill root above it`,
      );
    }
  }
}

// Where a directory the process can reach stands on this host for the `folder` of the view: its host side, or
// nothing for one that is missing, fresh, denied or no directory, which the harness's loaders skip too.
function directoryHostOf(view: View, folder: string): string | undefined {
  try {
    const found = entryAt(view, resolveIn(view, folder).real);

    return found !== FRESH && found.stats.isDirectory() ? found.host : undefined;
  } catch (cause) {
    if (isUnresolved(cause)) return undefined;

    throw cause;
  }
}

// The skill roots the harness reads above the claim over `viewed`, which a fence must show where they stand: the
// ancestor folders the discovery names, outside the claim, each standing on this host as a directory the process can
// reach, bound at its spelling from there.
function declaredRoots({ view, found, claimReal }: Viewed): Rebind[] {
  const declared = new Map<string, Rebind>();
  for (const folder of ancestorFoldersOf(found)) {
    if (insideClaim(view, claimReal, folder) || declared.has(folder)) continue;

    const from = directoryHostOf(view, folder);
    if (from !== undefined) declared.set(folder, { at: folder, from });
  }

  return [...declared.values()];
}

// The project the harness's resolve gives the claim over the view (project.ts resolve): the parent of the first
// `.git` or `.hg` found from the resolved claim upward (the walk is the harness's own `Project.root`, an entry of
// any kind counting), `.git` first in one directory; a `.git` as the repository layer reads it there
// (`gitRepositoryOf`); a `.hg` as it stands; the resolved claim itself under no version control where neither is
// found.
function projectOf(view: View): ProjectRoot {
  const { start, found } = markerOf(view);
  if (found === undefined) return { root: start, vcs: undefined };
  if (!existsOn(view, joinName(found, GIT_MARKER.name))) {
    const store = joinName(found, HG_MARKER.name);
    const host = directoryHostOf(view, found);

    return {
      root: found,
      vcs: "hg",
      hg: {
        cached: cachedID(textAt(view, joinName(store, ID_FILE)) ?? ""),
        command: host === undefined ? undefined : { cwd: host, env: homeEnvOf(view) },
      },
    };
  }

  const git = gitRepositoryOf(view, found);

  return { root: git.top, vcs: "git", git };
}

// The project root the launch takes: the project as the derive reads it, or, where the derive refuses a git state
// it does not model, the marker's directory (the resolved claim with none), as the harness's own `Project.root`
// walk gives it; the launch declares what this host has, and the live run reads the repository with git itself.
function projectOrMarker(view: View): ProjectRoot {
  try {
    return projectOf(view);
  } catch (cause) {
    if (!(cause instanceof GitUnmodelled)) throw cause;
    const { start, found } = markerOf(view);

    return { root: found ?? start, vcs: undefined };
  }
}

// The resolved claim and the harness's own marker walk from it (`Project.root`): the directory holding the first
// `.git` or `.hg` upward, or none.
function markerOf(view: View): { readonly start: string; readonly found: string | undefined } {
  return run(
    view,
    Effect.gen(function* () {
      const fs = yield* FSUtil.Service;
      const start = yield* fs.resolve(view.claim);
      const found = yield* Project.root(fs, AbsolutePath.make(start));

      return { start, found: found === undefined ? undefined : String(found) };
    }),
  );
}

/**
 * The git states the derive composes (GAPS git-modelled): the repository the repository layer reads from the files
 * as git reads them (src/git/repository.ts, at the marker directory's host place), with a work tree or bare, its
 * configuration under the layer's canonical table (src/git/config.ts), and every place git names shown by the
 * fence. Every other state refuses by name, pointing at the live run, which reads the repository with git itself:
 * a `.git` that is no git directory to git, a format git refuses, a key outside the table, an origin led by more
 * than one `insteadOf`, a work tree other than the tree where a fence shows the tree at the claim, and a git
 * directory, common directory or main work tree the fence shows nowhere. The input is the user's own repository
 * and is trusted: a state ordinary sessions never produce is no gap, and is held to nothing beyond the layer's
 * reading.
 */
export class GitUnmodelled extends Error {}

function unmodelledGit(file: string, state: string): GitUnmodelled {
  return new GitUnmodelled(
    `${file} ${state}, a git repository state the derive does not model (GAPS git-modelled); run with --live`,
  );
}

// The git repository the harness's discovery reads at the marker directory `found` of the view (git.ts
// repo.discover runs git there): the repository layer's reading of the `.git` at the host place behind it, a work
// tree or a bare directory (the directory itself the project then, as the harness falls back), each place git
// names shown by the fence; the configuration git runs under read from the files, a conditional include judged
// where the fenced harness sees the tree; the origin under its one rewrite; the id cached under the common
// directory; and the command the history reading runs as, pinned to the repository's host places.
function gitRepositoryOf(view: View, found: string): GitRepository {
  const dotGit = joinName(found, GIT_MARKER.name);
  const host = directoryHostOf(view, found);
  if (host === undefined) throw unmodelledGit(dotGit, "stands in a directory behind no host place");
  const named = gitfileTargetOf(view, dotGit);
  const rooted = rootedRepositoryAt(host, named?.host);
  if (rooted.kind === "none") throw unmodelledGit(dotGit, "is no git directory to git");
  if (rooted.kind === "refused") throw unmodelledGit(dotGit, rooted.state);
  const { repository } = rooted;
  // A fence showing the marker's directory from elsewhere shows the tree alone at the claim, so the work tree must
  // be that directory itself: git inside the fence resolves a configured work tree from the claim, not from here.
  if (host !== found && repository.top !== host) {
    throw unmodelledGit(
      dotGit,
      `places its work tree at ${repository.top}, not the tree the fence shows at ${found}`,
    );
  }
  // Each place git names, spelled as the fenced git reaches it and shown by the fence there: git's own directory at
  // the `.git` under the marker's directory, or where the gitfile's target stands in the view; the common directory
  // above it by as many names as on this host (a linked worktree's `commondir`), else at its own spelling; the main
  // work tree from the common directory's spelling, as git names it (`mainWorkTreeOf`).
  const own = shownAt(view, named?.at ?? dotGit, repository.own, "git's own directory");
  const common = shownAt(
    view,
    commonSpelledAbove(own, repository),
    repository.common,
    "the common directory",
  );
  const top = repository.top === host ? found : repository.top;
  const main =
    repository.own === repository.common
      ? top
      : shownAt(
          view,
          mainWorkTreeOf({ own, common, top }),
          mainWorkTreeOf(repository),
          "the main work tree",
        );
  const configFile = joinName(common, "config");
  const configuration = configurationOf(view, repository, configFile, {
    workTree: top,
    gitDirectory: own,
  });

  return {
    top,
    main,
    cached: cachedID(textAt(view, joinName(common, ID_FILE)) ?? ""),
    origin: originOf(configuration.entries, configFile),
    commands: {
      cwd: repository.top,
      env: { ...homeEnvOf(view), GIT_DIR: repository.own, GIT_COMMON_DIR: repository.common },
    },
  };
}

// The git directory a gitfile at `dotGit` names, where it stands in the view (the named path walked from the file's
// directory as the kernel the fenced harness runs under walks it: a relative one leaves the tree bound at the
// claim where this host's walk would leave the tree's own place, an absolute one reaches the bind at its own
// place) and at its host place; nothing for a `.git` directory, or a file that is no gitfile, which the layer
// reads on this host. A named path the view shows no directory at refuses.
function gitfileTargetOf(
  view: View,
  dotGit: string,
): { readonly at: string; readonly host: string } | undefined {
  let kind: WalkKind;
  try {
    kind = resolveIn(view, dotGit).kind;
  } catch (cause) {
    if (isUnresolved(cause)) return undefined;
    throw cause;
  }
  if (kind !== "file") return undefined;
  const named = gitfilePath(textAt(view, dotGit) ?? "");
  if (named === undefined) return undefined;
  const spelled = isAbsolute(named) ? named : `${parentOf(dotGit)}${sep}${named}`;
  const host = directoryHostOf(view, spelled);
  if (host === undefined) {
    throw unmodelledGit(dotGit, `names the git directory ${named}, which the fence shows nowhere`);
  }

  return { at: resolveIn(view, spelled).real, host };
}

// The common directory as the fenced git reaches it from git's own directory spelled `own`: `own` itself where the
// two are one; above it by as many names as this host's common directory stands above this host's own (a linked
// worktree's `commondir` names its way up); else the host's own spelling.
function commonSpelledAbove(own: string, repository: Repository): string {
  if (repository.common === repository.own) return own;
  if (!within(repository.common, repository.own)) return repository.common;
  const names = relative(repository.common, repository.own).split(sep).length;

  return own.split(sep).slice(0, -names).join(sep) || sep;
}

// The view directory `at` git reaches, held to the host place `host` git names: refused where the view shows no
// directory there, or another directory than that place, since the fenced harness would read another directory,
// or none, where git names this one.
function shownAt(view: View, at: string, host: string, what: string): string {
  const behind = directoryHostOf(view, at);
  if (behind === undefined || hostRealOf(behind)?.real !== host) {
    throw unmodelledGit(host, `is ${what}, which the fence shows nowhere`);
  }

  return at;
}

// The configuration the repository's git runs under, as the repository layer reads it for every derive
// (`repositoryReading`: the files behind the view's home and the repository's own, a conditional include judged
// where the fenced harness sees the tree, `claim`, where the view spells the repository's places otherwise than
// this host), every key then held to the layer's canonical table; a reading the layer refuses is refused by
// `configFile`, in the layer's words.
function configurationOf(
  view: View,
  repository: Repository,
  configFile: string,
  claim: ClaimedRepository,
): GitConfiguration {
  const userHome = directoryHostOf(view, view.userHome) ?? view.userHome;
  const asHost = claim.workTree === repository.top && claim.gitDirectory === repository.own;
  const reading = repositoryReading(repository, userHome, asHost ? undefined : claim);
  if (reading.kind === "refused") throw unmodelledGit(configFile, reading.state);
  try {
    refuseUnenumerated(reading.configuration.entries);
  } catch (cause) {
    if (cause instanceof ConfigError) throw unmodelledGit(configFile, cause.message);
    throw cause;
  }

  return reading.configuration;
}

// The origin's URL as the harness reads it (`git remote get-url origin`): the first `remote.origin.url` under the
// one `insteadOf` prefix leading it (`rewrittenUrl`; led by several, the reading is refused by `configFile`); none
// where no origin is named, which the harness's id then passes over.
function originOf(entries: readonly ConfigEntry[], configFile: string): string | undefined {
  const [url] = remoteUrls(entries).get(ORIGIN) ?? [];
  if (url === undefined) return undefined;
  const rewritten = rewrittenUrl(url, rewritesOf(entries));
  if (rewritten.led !== undefined) {
    throw unmodelledGit(
      configFile,
      `names an origin led by ${rewritten.led} insteadOf prefixes, where the derive composes one`,
    );
  }

  return rewritten.url;
}

// The bytes of the file the view holds at `path`, links followed, or nothing where it holds none the process can
// read.
function bytesAt(view: View, path: string): Uint8Array | undefined {
  try {
    return hostBytes(hostFileOf(view, path));
  } catch (cause) {
    if (errorCode(cause) !== undefined) return undefined;

    throw cause;
  }
}

// The text of the file the view holds at `path`, as the harness's own read decodes it, or nothing.
function textAt(view: View, path: string): string | undefined {
  const bytes = bytesAt(view, path);

  return bytes === undefined ? undefined : DECODER.decode(bytes);
}

// The environment a child process reads the harness's home through: PATH to find it, HOME and XDG_CONFIG_HOME at
// the host places behind the view's home (the launch names both), and with no host place behind the home (a
// directory the fence makes) the view's own spelling, the user-level configuration files at the null device, as
// the fenced harness finds none.
function homeEnvOf(view: View): Record<string, string> {
  const path = process.env.PATH ?? "";
  const home = directoryHostOf(view, view.userHome);
  if (home === undefined) return { PATH: path, HOME: view.userHome, GIT_CONFIG_GLOBAL: devNull };
  const config = join(view.userHome, ".config");

  return {
    PATH: path,
    HOME: home,
    XDG_CONFIG_HOME: directoryHostOf(view, config) ?? join(home, ".config"),
  };
}

/** What a command run as `command` exited with and printed on each stream, or nothing where it cannot run (not on PATH, no directory to run in). */
export function commandResult(
  argv: readonly string[],
  command: HostCommand,
): { readonly code: number; readonly stdout: string; readonly stderr: string } | undefined {
  try {
    const result = runCollectedSync(argv, { cwd: command.cwd, env: command.env });

    return { code: result.code, stdout: result.stdout, stderr: result.stderr };
  } catch {
    return undefined;
  }
}

// Whether something stands at the `path` of the view, as the project walk asks.
function existsOn(view: View, path: string): boolean {
  try {
    statOf(view, path);

    return true;
  } catch (cause) {
    if (isUnresolved(cause)) return false;

    throw cause;
  }
}

// Whether this host holds the directory `from` at `at` itself, not through a link there.
function holdsDirectly(at: string, from: string): boolean {
  try {
    return hostLstat(at).isDirectory() && hostRealOf(at)?.real === from;
  } catch (cause) {
    if (isUnresolved(cause)) return false;

    throw cause;
  }
}

// The mounts of a placement on this host: the host as it is, with the tree bound at the claim's own name under
// where the kernel puts its parent (a link at the claim's name covered by the bind, never followed onto its
// target), and no bind at all where the tree is the claim as it stands or the host holds it there itself.
function callerMounts(claim: string, tree: string): PlacementMounts {
  if (resolve(tree) === claim) return { base: "host", fresh: [], binds: [] };

  const at = joinName(hostParentAt(dirname(claim)), basename(claim));
  const from = canonicalOf(tree);

  return {
    base: "host",
    fresh: [],
    binds: at === from || holdsDirectly(at, from) ? [] : [{ at, from }],
  };
}

/** The roots a view is made of: the claimed workspace, the tree behind it, the user home, and a sandbox's mounts. */
// The view of a placement before the project root is known (the claim stands for it): a sandbox's placement
// carries the fence's own table, its bind at the claim read from the placement's tree, a laid tree's snapshot a
// check hands over after the turn or the caller's own directory a bound workspace reads after it (a tree that is
// the claim's own directory stands there too, against the fresh entry above it); this host's placement has the
// host as it is with the tree at the claim.
function viewOf(placement: ViewRoots): View {
  const claim = normalizedClaim(placement.workspace);
  const userHome = resolve(placement.userHome);
  const mounts = placement.mounts ?? callerMounts(claim, placement.tree);
  const binds =
    placement.mounts === undefined
      ? mounts.binds
      : [...mounts.binds.filter((bind) => bind.at !== claim), { at: claim, from: placement.tree }];

  return { claim, project: claim, userHome, mounts: { ...mounts, binds: bindsOf(binds) } };
}

// The view of a placement, and the discovery's reading of it. The discovery runs once over the view, and a skill
// root that holds the claim is refused by name before anything is read from it; one that stands at or inside the
// claim through a link reads the tree there.
function viewed(placement: Placement, lenient = false): Viewed {
  const bare = viewOf(placement);
  const project = lenient ? projectOrMarker(bare) : projectOf(bare);
  const view: View = { ...bare, project: project.root };
  const found = run(view, DISCOVERY);
  const claimReal = resolvedOf(view, view.claim);
  refuseHolding(view, claimReal, [...homeFoldersOf(found), ...ancestorFoldersOf(found)]);

  return { view, found, project, claimReal };
}

function skillOf(parsed: ParsedSkill): Skill {
  const { id, name, description, autoinvoke } = parsed;

  return {
    id,
    name,
    description: description ?? "",
    advertised: description !== undefined && autoinvoke !== false,
  };
}

// The skills under `root` as the harness's scanner and parser read them, into `skills`, a later one replacing an
// earlier of the same id; a file the read fails on, or an empty one, is skipped as both loaders skip it
// (config/plugin/skill.ts).
function collect(
  fs: FSUtil.Interface,
  root: string,
  skills: Map<string, Skill>,
): Effect.Effect<void, FSUtil.Error, FSUtil.Service> {
  return Effect.gen(function* () {
    for (const file of yield* SkillScan.scan(root)) {
      const content = yield* fs
        .readFileStringSafe(file)
        .pipe(Effect.orElseSucceed((): string | undefined => undefined));
      if (content === undefined || content === "") continue;

      const parsed = SkillFile.parse(root, file, content);
      if (parsed._tag === "Parsed") skills.set(parsed.skill.id, skillOf(parsed.skill));
    }
  });
}

// The skills over the built-in ones, as the harness lists them from what the discovery found over the view: the
// compatibility family (each root's `skills`, resolved first, a root that does not resolve skipped) and the config
// family (the config directory's and each project folder's `skill` then `skills`, as spelled, once each), a later
// root's skill replacing an earlier one's of the same id.
function skillsIn({ view, found }: Viewed, builtIn: readonly Skill[]): Map<string, Skill> {
  return run(
    view,
    Effect.gen(function* () {
      const fs = yield* FSUtil.Service;
      const skills = new Map(builtIn.map((skill) => [skill.id, skill]));
      for (const root of [...found.claude, ...found.agents]) {
        const resolved = yield* Effect.option(fs.realPath(join(root, COMPATIBILITY_SKILLS)));
        if (Option.isSome(resolved)) yield* collect(fs, resolved.value, skills);
      }

      const directories = [
        ...(found.global === undefined ? [] : [found.global]),
        ...found.project.map((entry) => entry.path),
      ];
      const folders = new Set(
        directories.flatMap((directory) => SKILL_FOLDERS.map((folder) => join(directory, folder))),
      );
      for (const folder of folders) yield* collect(fs, folder, skills);

      return skills;
    }),
  );
}

// The instruction block the harness quotes before the date line, as config/plugin/instruction.ts gathers the files
// over the view: the global group (the first readable of the config directory's AGENTS.md and the home's
// `.claude/CLAUDE.md`) and the project group (one file per directory from the claim up to the user home when that
// resolves to hold it, else to the project root), each group unavailable on any failure of its own, as the plug-in
// isolates them; each path once, as the instruction-discovery editor keys its files; rendered as
// instruction-discovery.ts renders them, empty when none or when a group is unavailable, after which the harness
// quotes none.
function instructionBlockIn(view: View): string {
  const files = run(
    view,
    Effect.gen(function* () {
      const fs = yield* FSUtil.Service;
      const global = yield* Global.Service;
      const location = yield* Location.Service;
      const environment = environmentOf(view);
      const isolated = <A>(
        source: Effect.Effect<A, unknown>,
      ): Effect.Effect<A | typeof UNAVAILABLE> =>
        source.pipe(Effect.catchCause(() => Effect.succeed(UNAVAILABLE)));

      const first = yield* isolated(
        Effect.gen(function* () {
          const home = yield* fs.resolve(global.home);

          return yield* readFirst(environment, [
            yield* fs.resolve(join(global.config, "AGENTS.md")),
            yield* fs.resolve(join(home, CLAUDE_DIR, "CLAUDE.md")),
          ]);
        }),
      );
      const project = yield* isolated(
        Effect.gen(function* () {
          const start = yield* fs.resolve(location.directory);
          const root = yield* fs.resolve(location.project.directory);
          const home = yield* fs.resolve(global.home);
          const stop = containsDirectory(home, start) ? home : root;

          return containsDirectory(root, start)
            ? yield* discoverUp(
                environment,
                start,
                stop,
                InstructionDiscovery.filenames({ claude: true }),
              )
            : { files: [], unavailable: false };
        }),
      );
      if (first === UNAVAILABLE || project === UNAVAILABLE || project.unavailable) return [];

      const byPath = new Map<string, InstructionDiscovery.File>();
      for (const file of [
        ...(first instanceof InstructionDiscovery.File ? [first] : []),
        ...project.files,
      ]) {
        byPath.set(file.path, file);
      }

      return [...byPath.values()];
    }),
  );

  return files.length === 0 ? "" : InstructionDiscovery.render(files);
}

/**
 * The discovery over `placement`, read once for a request: its view (the fence's own table on a sandbox's
 * placement, this host's on the caller's) and the harness's discovery over it, which refuses a claim inside a
 * scanned skill root by name; the skills, the project configuration files (their tokens substituted under
 * `environment`, the one the fenced run starts from, launch.ts runEnvironmentOf) and the instruction block read from
 * them.
 *
 * @throws {Error} the workspace is not a normalized absolute path, or a skill root holds it
 */
export function discoveryOf(
  placement: Placement,
  environment: Readonly<Record<string, string>>,
): Discovered {
  const seen = viewed(placement);

  return {
    placement,
    project: seen.project,
    projectConfigurations: () => projectConfigurationsIn(seen.view, seen.found, environment),
    skills: (builtIn) => skillsIn(seen, builtIn),
    instructionBlock: () => instructionBlockIn(seen.view),
  };
}

/**
 * The project configuration files the harness loads over `placement`'s view, for a caller that needs them alone (the
 * writer's refusal before a run, the plug-in's notices): what `discoveryOf` reads, over the view of the roots given,
 * under `environment`, the one the fenced run starts from (launch.ts runEnvironmentOf).
 *
 * @throws {Error} the workspace is not a normalized absolute path
 */
export function projectConfigurationsOf(
  placement: ViewRoots,
  environment: Readonly<Record<string, string>>,
): readonly ProjectConfiguration[] {
  const view = viewOf(placement);

  return projectConfigurationsIn(view, run(view, DISCOVERY), environment);
}

/**
 * The skill roots the harness reads above its working directory over `placement`'s view, which a fenced run must
 * see where they stand: the folders the harness's own discovery names outside the claim and beyond the home's own
 * (which the placement lays), each bound at its spelling from the directory the discovery reached behind it on
 * this host (through the view, so a root that resolves into the tree bound at the claim is the tree's directory).
 * A git state the derive does not model refuses nothing here: the launch declares what this host has and the live
 * run reads the repository with git itself, so the derive's refusal points at a run that runs.
 *
 * @throws {Error} the workspace is not a normalized absolute path, or a skill root holds it
 */
export function ancestorSkillRoots(placement: Placement): Rebind[] {
  return declaredRoots(viewed(placement, true));
}

/**
 * The project the harness's resolve places the claimed workspace in, over the view of `placement`: what
 * `discoveryOf` reads, for a caller that needs the project alone (the project id).
 *
 * @throws {Error} the workspace is not a normalized absolute path
 */
export function resolvedProject(placement: ViewRoots): ProjectRoot {
  return projectOf(viewOf(placement));
}
