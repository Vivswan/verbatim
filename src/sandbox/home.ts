// The temp tree a run lives in: a canonical mkdtemp root holding the home, its config dir, and the workspace, with
// the placement files laid in. Disposed whole, and removed too when laying fails.

import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Placement } from "../harnesses/records.ts";
import type { ProbeFile } from "../profile/probe/records.ts";
import type { SandboxPaths } from "./records.ts";
import { resolveInside } from "./util.ts";

const ROOT_PREFIX = "verbatim-sandbox-";
const HOME_DIR = "home";
const CONFIG_DIR = ".config";
const WORKSPACE_DIR = "workspace";

/** An open temp tree; dispose removes it whole. */
export interface SandboxHome extends SandboxPaths, AsyncDisposable {}

function pathsUnder(root: string): SandboxPaths {
  const home = join(root, HOME_DIR);

  return { root, home, configDir: join(home, CONFIG_DIR), workspace: join(root, WORKSPACE_DIR) };
}

function targetOf(paths: SandboxPaths, file: ProbeFile): string {
  const base = file.root === "home" ? paths.home : paths.workspace;
  const target = resolveInside(base, file.path);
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
 * @throws {Error} a placement file's path escapes its root, or the tree could not be written; nothing is left behind
 */
export async function makeHome(
  files: (placement: Placement) => readonly ProbeFile[],
): Promise<SandboxHome> {
  const root = await realpath(await mkdtemp(join(tmpdir(), ROOT_PREFIX)));
  await using stack = new AsyncDisposableStack();
  stack.defer(() => rm(root, { recursive: true, force: true }));

  const paths = pathsUnder(root);
  await mkdir(paths.configDir, { recursive: true });
  await mkdir(paths.workspace, { recursive: true });
  await lay(paths, files({ home: paths.home, workspace: paths.workspace }));

  const kept = stack.move();

  return { ...paths, [Symbol.asyncDispose]: () => kept.disposeAsync() };
}
