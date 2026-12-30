// The temp tree a run lives in: a temp root holding the OS home, the harness home the plug-in lays under it, the
// OS home's config dir, and the workspace's tree, with the placement files laid in. The workspace the plug-in is
// told is the path the run claims, which the fence shows the tree at, so a path derived from it (a memory file
// under its slug) is laid for that path. Disposed whole, and removed too when laying fails.

import { chmod, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import type { Placement } from "../../harnesses/contract/records.ts";
import { within } from "../../shared/fs.ts";
import { tempRoot } from "../../shared/temp.ts";
import type { HomeLayout, Laid, SandboxPaths } from "./records.ts";
import { resolveInside } from "./util.ts";

const ROOT_PREFIX = "verbatim-sandbox-";
const OS_HOME_DIR = "home";
const APART_HOME_DIR = "harness-home";
const CONFIG_DIR = ".config";
const WORKSPACE_DIR = "workspace";

/** An open temp tree; dispose removes it whole. */
export interface SandboxHome extends SandboxPaths, AsyncDisposable {}

/** The placement a sandbox's paths make: its three roots and the tree, and nothing of the sandbox's own. */
export function sandboxPlacement(paths: SandboxPaths): Placement {
  const { home, osHome, workspace, tree } = paths;

  return { home, osHome, workspace, tree };
}

// The default harness home is the plug-in's own under the OS home; one placed anywhere else would be written outside
// the tree the sandbox removes. A home apart sits beside the OS home, where nothing laid under it can land.
function pathsUnder(
  root: string,
  layout: HomeLayout,
  homeUnder: (osHome: string) => string,
  claim: string | undefined,
): SandboxPaths {
  const osHome = join(root, OS_HOME_DIR);
  const home = layout === "apart" ? join(root, APART_HOME_DIR) : resolve(homeUnder(osHome));
  if (!within(osHome, home) && layout === "default") {
    throw new Error(`the harness home ${home} is not under the sandbox's OS home ${osHome}`);
  }

  const tree = join(root, WORKSPACE_DIR);

  return {
    root,
    osHome,
    home,
    configDir: join(osHome, CONFIG_DIR),
    workspace: claim ?? tree,
    tree,
  };
}

// The workspace's files are laid at the tree, whatever path the run claims for it.
function targetOf(paths: SandboxPaths, entry: Laid): string {
  const base = entry.root === "workspace" ? paths.tree : paths[entry.root];
  const target = resolveInside(base, entry.path);
  if (target === undefined) {
    throw new Error(`placement path ${JSON.stringify(entry.path)} escapes its ${entry.root}`);
  }

  return target;
}

// A later entry at a path replaces a file or a link laid there before, whatever kind each is, so the last one laid
// wins as the layout orders them; a link is made as given and never followed here; a file gets its mode after the
// write, since the umask would take bits from one written with it.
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

    await writeFile(target, entry.bytes);
    await chmod(target, entry.mode);
  }
}

/**
 * Make the temp tree with the placement files in place.
 *
 * @param layout - whether the harness home is the plug-in's default under the OS home or a directory apart
 * @param homeUnder - the plug-in's rule for the harness home under an OS home
 * @param files - the entries to lay, given the placement as the run has it
 * @param claim - the path the run claims as the workspace, which the fence shows the tree at; absent, the tree itself
 * @throws {Error} a default harness home is not under the OS home, a placement file's path escapes its root, or the
 *   tree could not be written; nothing is left behind
 */
export async function makeHome(
  layout: HomeLayout,
  homeUnder: (osHome: string) => string,
  files: (placement: Placement) => readonly Laid[],
  claim?: string,
): Promise<SandboxHome> {
  await using stack = new AsyncDisposableStack();
  const root = stack.use(tempRoot(ROOT_PREFIX));

  const paths = pathsUnder(root.path, layout, homeUnder, claim);
  await mkdir(paths.configDir, { recursive: true });
  await mkdir(paths.home, { recursive: true });
  await mkdir(paths.tree, { recursive: true });
  await lay(paths, files(sandboxPlacement(paths)));

  const kept = stack.move();

  return { ...paths, [Symbol.asyncDispose]: () => kept.disposeAsync() };
}
