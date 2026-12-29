// The placement a request runs in: three roots, the harness home, the OS home the harness reads `~/...` paths by,
// and the workspace, each the caller's when named and a temp directory otherwise; what a live run lays from it
// into the sandbox; and where the sandbox lays the harness home. The paths read under the homes are the plug-in's
// list alone, so nothing else under a caller's real home is ever opened.
import { mkdir, mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve, sep } from "node:path";
import {
  type HomeRoot,
  isDefaultLayout,
  type Placement,
  type Harness as Plugin,
} from "../harnesses/contract/records.ts";
import type { ProbeFile } from "../profile/probe/runner/records.ts";
import type { HomeLayout } from "../sandbox/process/records.ts";
import { within } from "../sandbox/process/util.ts";
import { isMissing } from "../shared/fs.ts";

const ROOT_NAMES: Readonly<Record<keyof Placement, string>> = {
  home: "harness home",
  osHome: "OS home",
  workspace: "workspace",
};

/** The roots a caller names for a request; the rest are made. */
export type GivenPlacement = Partial<Record<keyof Placement, string>>;

/** One file read under a plug-in's placement path: which entry of the list it came from, and where under that entry. */
interface ReadEntry {
  readonly index: number;
  readonly within: string;
  readonly text: string;
}

// Every regular file under `dir`, as placement files of `root` by their paths under it.
async function filesUnder(root: keyof Placement, dir: string): Promise<ProbeFile[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  const files: ProbeFile[] = [];

  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    files.push({
      root,
      path: relative(dir, path).split(sep).join("/"),
      text: await readFile(path, "utf8"),
    });
  }

  return files;
}

// What stands at a path: its stat, or nothing when the path or one of its parents is missing.
async function statOrNothing(path: string): Promise<Awaited<ReturnType<typeof stat>> | undefined> {
  try {
    return await stat(path);
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw error;
  }
}

async function readEntry(
  index: number,
  root: HomeRoot,
  base: string,
  path: string,
): Promise<ReadEntry[]> {
  const target = join(base, path);
  const info = await statOrNothing(target);
  if (info === undefined) return [];
  if (!info.isDirectory()) return [{ index, within: "", text: await readFile(target, "utf8") }];

  const files = await filesUnder(root, target);

  return files.map((file) => ({ index, within: file.path, text: file.text }));
}

// A caller's directory is read as it is: one that is missing or not a directory is refused by its root's name.
async function checkGiven(root: keyof Placement, dir: string): Promise<void> {
  const info = await statOrNothing(dir);
  if (info === undefined) throw new Error(`the ${ROOT_NAMES[root]} ${dir} does not exist`);
  if (!info.isDirectory()) throw new Error(`the ${ROOT_NAMES[root]} ${dir} is not a directory`);
}

/**
 * Where the sandbox lays a caller's harness home: the default layout when it is the plug-in's own place under the
 * caller's OS home, so the binary runs as a default install does, else apart from the OS home's default tree.
 */
export function layoutOf(plugin: Plugin, placement: Placement): HomeLayout {
  return isDefaultLayout(placement, plugin.launch.homeUnder) ? "default" : "apart";
}

/**
 * What a live run lays from a caller's placement, as a function of the sandbox's: the workspace whole, and under
 * the homes only the paths the plug-in reads, a file as it is and a directory whole, each read at the caller's
 * placement and laid at the same entry of the sandbox's, since a path the plug-in derives from the workspace (a
 * memory file under its slug) moves with it. A path that is not there lays nothing, and nothing else under a home
 * is opened.
 *
 * @throws {Error} the plug-in's list differs in shape between the two placements
 */
export async function placementLayout(
  plugin: Plugin,
  source: Placement,
): Promise<(destination: Placement) => ProbeFile[]> {
  const workspace = await filesUnder("workspace", source.workspace);
  const read: ReadEntry[] = [];
  for (const [index, { root, path }] of plugin.placementPaths(source).entries()) {
    read.push(...(await readEntry(index, root, source[root], path)));
  }

  return (destination) => {
    const laid = plugin.placementPaths(destination);
    const files = read.map(({ index, within, text }): ProbeFile => {
      const at = laid[index];
      if (at === undefined) {
        throw new Error(
          `${plugin.name} lists ${laid.length} placement paths for one placement and more for another`,
        );
      }

      return { root: at.root, path: within === "" ? at.path : `${at.path}/${within}`, text };
    });

    return [...workspace, ...files];
  };
}

/**
 * A placement for a request, every root resolved to an absolute path: each root the caller named, read as it is;
 * for the rest, an empty temp OS home or workspace that goes when disposed, and the harness home where the plug-in
 * lays it under the OS home. Only a directory under the temp root is made; the plug-in's default under a caller's
 * OS home is read as it is. The temp root's removal is registered the moment it exists, so a failure while laying it
 * out leaves nothing.
 *
 * @throws {Error} a directory the caller named is missing or not a directory
 */
export async function placementOf(
  plugin: Plugin,
  given: GivenPlacement,
): Promise<Placement & AsyncDisposable> {
  for (const root of Object.keys(ROOT_NAMES) as (keyof Placement)[]) {
    const dir = given[root];
    if (dir !== undefined) await checkGiven(root, dir);
  }

  await using stack = new AsyncDisposableStack();
  let scratch: string | undefined;
  if (given.osHome === undefined || given.workspace === undefined) {
    const made = await mkdtemp(join(tmpdir(), "verbatim-request-"));
    stack.defer(() => rm(made, { recursive: true, force: true }));
    scratch = made;
  }

  const osHome = resolve(given.osHome ?? join(scratch ?? "", "os-home"));
  const dirs: Placement = {
    osHome,
    home: resolve(given.home ?? plugin.launch.homeUnder(osHome)),
    workspace: resolve(given.workspace ?? join(scratch ?? "", "workspace")),
  };
  for (const dir of [dirs.osHome, dirs.home, dirs.workspace]) {
    if (scratch !== undefined && within(scratch, dir)) await mkdir(dir, { recursive: true });
  }

  const kept = stack.move();

  return { ...dirs, [Symbol.asyncDispose]: () => kept.disposeAsync() };
}
