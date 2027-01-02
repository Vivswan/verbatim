// The temp tree a run lives in: a temp root holding the user home, the harness home the plug-in lays under it, the
// user home's config dir, the workspace's tree when the workspace is the sandbox's own, with the placement files
// laid in, and the harness's own temp directory; and a runtime directory beside the root, short because a Unix
// socket path under it has 108 bytes on Linux. A caller's directory is the tree as it stands: nothing is made or
// laid there, the fence shows it at the claim under an upper of the run's own, and the root goes without touching
// it. The workspace the plug-in is told is the path the run claims, which the fence shows the tree at, so a path
// derived from it (a memory file under its slug) is laid for that path. Disposed whole, and removed too when
// laying fails.
//
// The root and the runtime directory each hold an owner marker, this process's pid and start time, and every open
// removes the siblings of each whose owner is gone, since an uncatchable stop (SIGKILL, a crash) reaches no handler
// of the temp module. The runtime directory's marker sits inside it (its name stays short for the socket path)
// rather than as a line in the root's: the pick's stand-in has no root, and a runtime directory whose root is
// already gone would need its own marker anyway, so one marker and one sweep serve both. No library owns a
// directory this way: proper-lockfile's staleness is an mtime heartbeat, which reads a stopped but living owner as
// gone, and pidusage reads a pid's liveness without owning anything; a second directory of the same kind changes
// neither.

import {
  createReadStream,
  createWriteStream,
  existsSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { chmod, mkdir, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { copy } from "fs-extra/esm";
import type { Placement } from "../../harnesses/contract/records/records.ts";
import { isMissing, isUnreached, rebased, within } from "../../shared/paths.ts";
import {
  isRunning,
  type TempRoot,
  tempParent,
  tempRoot,
  tempRootUnder,
} from "../../shared/temp.ts";
import {
  type HomeLayout,
  type Laid,
  type RootKind,
  type RootOwner,
  rootOwnerFile,
  type SandboxPaths,
  type SandboxWorkspace,
} from "./records.ts";
import { listedThenMissing } from "./util.ts";

const ROOT_PREFIX = "verbatim-sandbox-";
const USER_HOME_DIR = "home";
const APART_HOME_DIR = "harness-home";
const CONFIG_DIR = ".config";
const WORKSPACE_DIR = "workspace";
const TEMP_DIR = "tmp";
const RUNTIME_PARENT_VARIABLE = "XDG_RUNTIME_DIR";
const RUNTIME_PARENT_FALLBACK = "/tmp";
const START_FIELD = 19;

/** The prefix of a sandbox's runtime directory, short so a socket path under it fits; the release tier watches its parent for one left behind. */
export const RUNTIME_PREFIX = "vs-";

/** The owner marker's name under a sandbox root and under a runtime directory. */
export const OWNER_FILE = "owner.json";

// The two kinds of temp root a sandbox owns, which the sweep tells a sibling of each by.
const SANDBOX_ROOT: RootKind = { prefix: ROOT_PREFIX, noun: "sandbox root" };
const SANDBOX_RUNTIME: RootKind = { prefix: RUNTIME_PREFIX, noun: "sandbox runtime directory" };

/** An open temp tree: its paths, and a dispose that removes it whole, the runtime directory with it. */
export interface SandboxHome extends AsyncDisposable {
  readonly paths: SandboxPaths;
}

// xdg-basedir's xdgRuntime is the library for the user's runtime directory, refused on one input: a relative
// XDG_RUNTIME_DIR, which it hands on as read where this refuses it. It also reads process.env at its load, so no
// test can hand it an environment.
/** Where a sandbox's runtime directory goes: the user's runtime directory, else `/tmp`; nothing where neither stands, and the OS temp directory takes it. */
export function runtimeParent(): string | undefined {
  const runtime = process.env[RUNTIME_PARENT_VARIABLE];
  if (runtime !== undefined && isAbsolute(runtime)) return runtime;

  return existsSync(RUNTIME_PARENT_FALLBACK) ? RUNTIME_PARENT_FALLBACK : undefined;
}

/** The placement a sandbox's paths make: its three roots and the tree, and nothing of the sandbox's own. */
export function sandboxPlacement(paths: SandboxPaths): Placement {
  const { home, userHome, workspace, tree, mounts } = paths;

  return { home, userHome, workspace, tree, ...(mounts === undefined ? {} : { mounts }) };
}

/**
 * The session's `files` under `home`, as the plug-in lists them, copied under `root` at their paths under `home`, so
 * the plug-in's own reader reads the session there as it stood; the copies' paths, in the files' order. A parent a
 * copy needs is made, and a link is copied as its target's bytes, since the target may sit outside the home the
 * fence shows.
 *
 * @throws {Error} a listed file is outside `home`, refused before anything is written
 */
export async function copySession(
  files: readonly string[],
  home: string,
  root: string,
): Promise<string[]> {
  const outside = files.find((file) => !within(home, file));
  if (outside !== undefined) {
    throw new Error(`the session file ${outside} is listed outside its home ${home}`);
  }

  const copies: string[] = [];
  for (const file of files) {
    const target = rebased(file, home, root);
    await copy(file, target, { dereference: true });
    copies.push(target);
  }

  return copies;
}

/** The homes a sandbox lays under its root, with the config and temp directories beside them: what a fenced run's HOME, XDG_CONFIG_HOME and temp variables name. */
export type LaidHomes = Pick<SandboxPaths, "userHome" | "home" | "configDir" | "tempDir">;

// The default harness home is the plug-in's own under the user home; one placed anywhere else would be written outside
// the tree the sandbox removes. A home apart sits beside the user home, where nothing laid under it can land.
function homesUnder(
  root: string,
  layout: HomeLayout,
  homeUnder: (userHome: string) => string,
): LaidHomes {
  const userHome = join(root, USER_HOME_DIR);
  const home = layout === "apart" ? join(root, APART_HOME_DIR) : resolve(homeUnder(userHome));
  if (!within(userHome, home) && layout === "default") {
    throw new Error(`the harness home ${home} is not under the sandbox's user home ${userHome}`);
  }

  return { userHome, home, configDir: join(userHome, CONFIG_DIR), tempDir: join(root, TEMP_DIR) };
}

// The homes under the root (`homesUnder`), and the tree: the sandbox's own under the root, or the caller's directory
// as given.
function pathsUnder(
  root: string,
  runtimeDir: string,
  layout: HomeLayout,
  homeUnder: (userHome: string) => string,
  workspace: SandboxWorkspace,
): SandboxPaths {
  const own = join(root, WORKSPACE_DIR);

  return {
    root,
    ...homesUnder(root, layout, homeUnder),
    runtimeDir,
    workspace: workspace.claim ?? own,
    tree: workspace.kind === "bound" ? workspace.tree : own,
  };
}

/**
 * The homes a sandbox of `layout` lays, as `makeHome` lays them under the root it makes next, here named by the
 * root's prefix alone under the temp parent, nothing made: where a fenced run finds its user home, its harness home
 * (`homeUnder` the user home, or apart), its config directory and its temp directory, at the depth the run inside
 * finds them, so a derive resolving a path against the fenced homes lands where the run will.
 */
export function laidHomes(layout: HomeLayout, homeUnder: (userHome: string) => string): LaidHomes {
  return homesUnder(join(tempParent(), ROOT_PREFIX), layout, homeUnder);
}

// The workspace's files are laid at the tree, whatever path the run claims for it.
function targetOf(paths: SandboxPaths, entry: Laid): string {
  const base = entry.root === "workspace" ? paths.tree : paths[entry.root];
  const target = resolve(base, entry.path);
  if (target === base || !within(base, target)) {
    throw new Error(`placement path ${JSON.stringify(entry.path)} escapes its ${entry.root}`);
  }

  return target;
}

// The source's bytes at `target`, read through a link on the way and to the end: node's copyFile moves what the
// source's size says, and a file the kernel reports at size zero (one under /proc) holds text. A source missing
// since the walk listed it is refused by that path, never passed over.
async function copyFrom(from: string, target: string): Promise<void> {
  try {
    await pipeline(createReadStream(from), createWriteStream(target));
  } catch (error) {
    if (isMissing(error)) throw listedThenMissing(error, from);

    throw error;
  }
}

// A later entry at a path replaces a file or a link laid there before, whatever kind each is, so the last one laid
// wins as the layout orders them; a link is made as given and never followed here; a file gets its mode after the
// write, since the umask would take bits from one written with it, and a copy its own, not its source's.
async function lay(paths: SandboxPaths, entries: readonly Laid[]): Promise<void> {
  for (const entry of entries) {
    const target = targetOf(paths, entry);
    if (entry.kind === "directory") {
      await mkdir(target, { recursive: true });
      continue;
    }

    await mkdir(dirname(target), { recursive: true });
    await rm(target, { force: true });
    if (entry.kind === "link") {
      await symlink(entry.link, target);
      continue;
    }

    if (entry.kind === "copy") {
      await copyFrom(entry.from, target);
    } else {
      await writeFile(target, entry.bytes);
    }
    await chmod(target, entry.mode);
  }
}

// The start time procfs gives `pid`, in clock ticks since boot: the 22nd field of /proc/<pid>/stat, counted past
// the command's closing paren since the command may hold spaces; null where procfs gives none (no procfs, or the
// pid gone).
function startOf(pid: number): number | null {
  let stat: string;
  try {
    stat = readFileSync(`/proc/${pid}/stat`, "utf8");
  } catch {
    return null;
  }

  const start = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[START_FIELD]);

  return Number.isInteger(start) ? start : null;
}

/** Claim the temp root at `root` for this process: its owner marker written, naming this pid and its start time, for the next open's sweep. */
export function claimRoot(root: string): void {
  const owner: RootOwner = { pid: process.pid, start: startOf(process.pid) };
  writeFileSync(join(root, OWNER_FILE), rootOwnerFile.write(owner));
}

/** A runtime directory of the sandbox's kind under the runtime parent, claimed for this process and owned until disposed: the sandbox's own, or the pick's stand-in for it. */
export function runtimeRoot(): TempRoot {
  const parent = runtimeParent();
  const runtime =
    parent === undefined ? tempRoot(RUNTIME_PREFIX) : tempRootUnder(parent, RUNTIME_PREFIX);
  claimRoot(runtime.path);

  return runtime;
}

// The owner a root's marker names; none for a root without one (an older shape, or a run mid-creation), or with a
// file there that is no marker.
async function ownerOf(root: string): Promise<RootOwner | undefined> {
  try {
    return rootOwnerFile.read(await readFile(join(root, OWNER_FILE), "utf8"));
  } catch (error) {
    if (isUnreached(error)) return undefined;

    throw error;
  }
}

// Whether the owner is gone: no process has the pid, or one started since has it; a marker with no start time
// (procfs gave none at the claim) leaves liveness alone to tell.
function isGone(owner: RootOwner): boolean {
  if (!isRunning(owner.pid)) return true;

  return owner.start !== null && startOf(owner.pid) !== owner.start;
}

// The temp roots of `kind` beside `root` whose owner is gone, each removed and named once on stderr; one whose
// owner runs, `root` itself among them once claimed, and one without a marker, stay.
async function sweepStale(root: string, kind: RootKind): Promise<void> {
  const parent = dirname(root);
  for (const name of await readdir(parent)) {
    if (!name.startsWith(kind.prefix)) continue;

    const sibling = join(parent, name);
    const owner = await ownerOf(sibling);
    if (owner === undefined || !isGone(owner)) continue;

    await rm(sibling, { recursive: true, force: true });
    process.stderr.write(`${kind.noun} ${sibling} removed: its owner, pid ${owner.pid}, is gone\n`);
  }
}

/**
 * Make the temp tree with the placement files in place, its root and runtime directory claimed for this process, the
 * sibling roots and runtime directories whose owner is gone removed on the way.
 *
 * @param layout - whether the harness home is the plug-in's default under the user home or a directory apart
 * @param homeUnder - the plug-in's rule for the harness home under an user home
 * @param workspace - the sandbox's own tree, made and laid, or a caller's directory, left as it stands; each with
 *   the entries to lay, given the placement as the run has it: a laid tree's read twice, its own entries laid first
 *   and the homes' read again once it stands, since a home path may follow what the tree says (a memory file under
 *   the tree's own project root); a bound tree's once, since it stood before
 * @throws {Error} a default harness home is not under the user home, a placement file's path escapes its root, a
 *   copy's source is gone since the walk listed it, the tree, the runtime directory, or a marker could not be made,
 *   or a root or runtime directory an earlier run left could not be removed; nothing is left behind
 */
export async function makeHome(
  layout: HomeLayout,
  homeUnder: (userHome: string) => string,
  workspace: SandboxWorkspace,
): Promise<SandboxHome> {
  await using stack = new AsyncDisposableStack();
  const root = stack.use(tempRoot(ROOT_PREFIX));
  claimRoot(root.path);
  await sweepStale(root.path, SANDBOX_ROOT);
  const runtime = stack.use(runtimeRoot());
  await sweepStale(runtime.path, SANDBOX_RUNTIME);

  const paths = pathsUnder(root.path, runtime.path, layout, homeUnder, workspace);
  await mkdir(paths.configDir, { recursive: true });
  await mkdir(paths.home, { recursive: true });
  if (workspace.kind === "laid") await mkdir(paths.tree, { recursive: true });
  await mkdir(paths.tempDir);
  const placement = sandboxPlacement(paths);
  const underWorkspace = (entry: Laid): boolean => entry.root === "workspace";
  const entries = workspace.files(placement);
  await lay(paths, entries.filter(underWorkspace));
  // The homes' entries are read again once a laid workspace stands, since a home path may follow what the tree
  // says; a bound tree stood before the sandbox did, so its one reading holds.
  const homes = workspace.kind === "bound" ? entries : workspace.files(placement);
  await lay(
    paths,
    homes.filter((entry) => !underWorkspace(entry)),
  );

  const kept = stack.move();

  return { paths, [Symbol.asyncDispose]: () => kept.disposeAsync() };
}
