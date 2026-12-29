// The temp tree a run lives in: a canonical mkdtemp root holding the OS home, the harness home the plug-in lays
// under it, the OS home's config dir, and the workspace, with the placement files laid in. Disposed whole, and
// removed too when laying fails.

import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { Placement } from "../../harnesses/contract/records.ts";
import type { ProbeFile } from "../../profile/probe/runner/records.ts";
import { within } from "../../shared/fs.ts";
import type { HomeLayout, SandboxPaths } from "./records.ts";
import { resolveInside } from "./util.ts";

const ROOT_PREFIX = "verbatim-sandbox-";
const OS_HOME_DIR = "home";
const APART_HOME_DIR = "harness-home";
const CONFIG_DIR = ".config";
const WORKSPACE_DIR = "workspace";

/** An open temp tree; dispose removes it whole. */
export interface SandboxHome extends SandboxPaths, AsyncDisposable {}

// The default harness home is the plug-in's own under the OS home; one placed anywhere else would be written outside
// the tree the sandbox removes. A home apart sits beside the OS home, where nothing laid under it can land.
function pathsUnder(
  root: string,
  layout: HomeLayout,
  homeUnder: (osHome: string) => string,
): SandboxPaths {
  const osHome = join(root, OS_HOME_DIR);
  const home = layout === "apart" ? join(root, APART_HOME_DIR) : resolve(homeUnder(osHome));
  if (!within(osHome, home) && layout === "default") {
    throw new Error(`the harness home ${home} is not under the sandbox's OS home ${osHome}`);
  }

  return {
    root,
    osHome,
    home,
    configDir: join(osHome, CONFIG_DIR),
    workspace: join(root, WORKSPACE_DIR),
  };
}

function targetOf(paths: SandboxPaths, file: ProbeFile): string {
  const target = resolveInside(paths[file.root], file.path);
  if (target === undefined) {
    throw new Error(`placement file ${JSON.stringify(file.path)} escapes its ${file.root}`);
  }

  return target;
}

async function lay(paths: SandboxPaths, files: readonly ProbeFile[]): Promise<void> {
  for (const file of files) {
    const target = targetOf(paths, file);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, file.text);
  }
}

/**
 * Make the temp tree with the placement files in place.
 *
 * @param layout - whether the harness home is the plug-in's default under the OS home or a directory apart
 * @param homeUnder - the plug-in's rule for the harness home under an OS home
 * @throws {Error} a default harness home is not under the OS home, a placement file's path escapes its root, or the
 *   tree could not be written; nothing is left behind
 */
export async function makeHome(
  layout: HomeLayout,
  homeUnder: (osHome: string) => string,
  files: (placement: Placement) => readonly ProbeFile[],
): Promise<SandboxHome> {
  const root = await realpath(await mkdtemp(join(tmpdir(), ROOT_PREFIX)));
  await using stack = new AsyncDisposableStack();
  stack.defer(() => rm(root, { recursive: true, force: true }));

  const paths = pathsUnder(root, layout, homeUnder);
  await mkdir(paths.configDir, { recursive: true });
  await mkdir(paths.home, { recursive: true });
  await mkdir(paths.workspace, { recursive: true });
  await lay(paths, files({ home: paths.home, osHome: paths.osHome, workspace: paths.workspace }));

  const kept = stack.move();

  return { ...paths, [Symbol.asyncDispose]: () => kept.disposeAsync() };
}
