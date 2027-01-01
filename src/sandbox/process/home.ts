// The temp tree a run lives in: a temp root holding the user home, the harness home the plug-in lays under it, the
// user home's config dir, the workspace's tree, with the placement files laid in, and the harness's own temp
// directory; and a runtime directory beside the root, short because a Unix socket path under it has 108 bytes on
// Linux. The workspace the plug-in is told is the path the run claims, which the fence shows the tree at, so a
// path derived from it (a memory file under its slug) is laid for that path. Disposed whole, and removed too when
// laying fails.
//
// The root holds an owner marker, this process's pid and start time, and every open removes the sibling roots whose
// owner is gone, since an uncatchable stop (SIGKILL, a crash) reaches no handler of the temp module. No library
// owns a directory this way: proper-lockfile's staleness is an mtime heartbeat, which reads a stopped but living
// owner as gone, and pidusage reads a pid's liveness without owning anything.

import { createReadStream, createWriteStream, existsSync, readFileSync } from "node:fs";
import { chmod, mkdir, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import type { Placement } from "../../harnesses/contract/records/records.ts";
import { isMissing, isUnreached, within } from "../../shared/fs.ts";
import { isRunning, type TempRoot, tempRoot, tempRootUnder } from "../../shared/temp.ts";
import {
  type HomeLayout,
  type Laid,
  type RootOwner,
  rootOwnerFile,
  type SandboxPaths,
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

/** The owner marker's name under a sandbox root. */
export const OWNER_FILE = "owner.json";

/** An open temp tree: its paths, and a dispose that removes it whole, the runtime directory with it. */
export interface SandboxHome extends AsyncDisposable {
  readonly paths: SandboxPaths;
}

/** Where a sandbox's runtime directory goes: the user's runtime directory, else `/tmp`; nothing where neither stands, and the OS temp directory takes it. */
export function runtimeParent(): string | undefined {
  const runtime = process.env[RUNTIME_PARENT_VARIABLE];
  if (runtime !== undefined && isAbsolute(runtime)) return runtime;

  return existsSync(RUNTIME_PARENT_FALLBACK) ? RUNTIME_PARENT_FALLBACK : undefined;
}

/** A runtime directory of the sandbox's kind under the runtime parent, owned until disposed: the sandbox's own, or the pick's stand-in for it. */
export function runtimeRoot(): TempRoot {
  const parent = runtimeParent();

  return parent === undefined ? tempRoot(RUNTIME_PREFIX) : tempRootUnder(parent, RUNTIME_PREFIX);
}

/** The placement a sandbox's paths make: its three roots and the tree, and nothing of the sandbox's own. */
export function sandboxPlacement(paths: SandboxPaths): Placement {
  const { home, userHome, workspace, tree, mounts } = paths;

  return { home, userHome, workspace, tree, ...(mounts === undefined ? {} : { mounts }) };
}

// The default harness home is the plug-in's own under the user home; one placed anywhere else would be written outside
// the tree the sandbox removes. A home apart sits beside the user home, where nothing laid under it can land.
function pathsUnder(
  root: string,
  runtimeDir: string,
  layout: HomeLayout,
  homeUnder: (userHome: string) => string,
  claim: string | undefined,
): SandboxPaths {
  const userHome = join(root, USER_HOME_DIR);
  const home = layout === "apart" ? join(root, APART_HOME_DIR) : resolve(homeUnder(userHome));
  if (!within(userHome, home) && layout === "default") {
    throw new Error(`the harness home ${home} is not under the sandbox's user home ${userHome}`);
  }

  const tree = join(root, WORKSPACE_DIR);

  return {
    root,
    userHome,
    home,
    configDir: join(userHome, CONFIG_DIR),
    tempDir: join(root, TEMP_DIR),
    runtimeDir,
    workspace: claim ?? tree,
    tree,
  };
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

/** Claim `root` for this process: its owner marker written, naming this pid and its start time, for the next open's sweep. */
export async function claimRoot(root: string): Promise<void> {
  const owner: RootOwner = { pid: process.pid, start: startOf(process.pid) };
  await writeFile(join(root, OWNER_FILE), rootOwnerFile.write(owner));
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

// The roots beside `root` whose owner is gone, each removed and named once on stderr; one whose owner runs, `root`
// itself among them once claimed, and one without a marker, stay.
async function sweepStale(root: string): Promise<void> {
  const parent = dirname(root);
  for (const name of await readdir(parent)) {
    if (!name.startsWith(ROOT_PREFIX)) continue;

    const sibling = join(parent, name);
    const owner = await ownerOf(sibling);
    if (owner === undefined || !isGone(owner)) continue;

    await rm(sibling, { recursive: true, force: true });
    process.stderr.write(`sandbox root ${sibling} removed: its owner, pid ${owner.pid}, is gone\n`);
  }
}

/**
 * Make the temp tree with the placement files in place, claimed for this process, the sibling roots whose owner is
 * gone removed on the way.
 *
 * @param layout - whether the harness home is the plug-in's default under the user home or a directory apart
 * @param homeUnder - the plug-in's rule for the harness home under an user home
 * @param files - the entries to lay, given the placement as the run has it; read twice, the workspace's entries laid
 *   first and the homes' read again once the workspace stands, since a home path may follow what the laid tree says
 *   (a memory file under the tree's own project root)
 * @param claim - the path the run claims as the workspace, which the fence shows the tree at; absent, the tree itself
 * @throws {Error} a default harness home is not under the user home, a placement file's path escapes its root, a
 *   copy's source is gone since the walk listed it, the tree, its marker, or the runtime directory could not be
 *   made, or a root an earlier run left could not be removed; nothing is left behind
 */
export async function makeHome(
  layout: HomeLayout,
  homeUnder: (userHome: string) => string,
  files: (placement: Placement) => readonly Laid[],
  claim?: string,
): Promise<SandboxHome> {
  await using stack = new AsyncDisposableStack();
  const root = stack.use(tempRoot(ROOT_PREFIX));
  await claimRoot(root.path);
  await sweepStale(root.path);
  const runtime = stack.use(runtimeRoot());

  const paths = pathsUnder(root.path, runtime.path, layout, homeUnder, claim);
  await mkdir(paths.configDir, { recursive: true });
  await mkdir(paths.home, { recursive: true });
  await mkdir(paths.tree, { recursive: true });
  await mkdir(paths.tempDir);
  const placement = sandboxPlacement(paths);
  const underWorkspace = (entry: Laid): boolean => entry.root === "workspace";
  await lay(paths, files(placement).filter(underWorkspace));
  await lay(
    paths,
    files(placement).filter((entry) => !underWorkspace(entry)),
  );

  const kept = stack.move();

  return { paths, [Symbol.asyncDispose]: () => kept.disposeAsync() };
}
