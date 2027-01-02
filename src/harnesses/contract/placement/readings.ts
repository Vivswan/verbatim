// What a harness's derive reads for a request under a placement, as one list a caller holds a laid placement
// against: the plug-in's two lists joined (`readPaths`), each entry placed by where it lies (under the workspace or
// the user home, relative to it; elsewhere, absolute), a path the derive reads in two roles listed once per kind.
// The entries are the ones the sandbox lays a live run from and the derive reads beyond them; readings.test.ts
// holds each plug-in's lists to what its derive resolves.
import { statSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { uniqBy } from "es-toolkit";
import { checkRepository } from "../../../sandbox/process/placement.ts";
import { resolvedDirectory } from "../../../shared/fs.ts";
import { within } from "../../../shared/paths.ts";
import type { Harness } from "../harness/harness.ts";
import type { Placement, Reading, ReadPath, SessionTarget } from "../records/records.ts";

/** The two directories a caller lays placements in: the workspace a request claims, and the user home shared across requests. */
export type ReadingRoots = Pick<SessionTarget, "workspace" | "userHome">;

/** The placement `plugin`'s derive reads `roots` under, as spelled: the workspace as its own tree, the harness home at the plug-in's default place under the user home. */
export function spelledPlacement(plugin: Harness, roots: ReadingRoots): Placement {
  const workspace = resolve(roots.workspace);
  const userHome = resolve(roots.userHome);

  return { workspace, tree: workspace, userHome, home: plugin.launch.homeUnder(userHome) };
}

/**
 * The placement `plugin`'s derive reads `roots` under, each root a directory this host has, resolved as a request
 * resolves its roots (`resolvedDirectory`: the kernel's real path, so a workspace spelled through a link reads as
 * the request reads it), the harness home at the plug-in's default place under the user home.
 *
 * @throws {Error} a root is missing or is no directory; the workspace sits inside a repository, which no derive
 *   reads (`checkRepository`)
 */
export function placementOf(plugin: Harness, roots: ReadingRoots): Placement {
  const resolved = (name: keyof ReadingRoots): string => {
    const real = resolvedDirectory(roots[name], `name a ${name} whose resolved path is UTF-8`);
    if (!statSync(real).isDirectory())
      throw new Error(`the ${name} ${roots[name]} is not a directory`);

    return real;
  };
  const placement = spelledPlacement(plugin, {
    workspace: resolved("workspace"),
    userHome: resolved("userHome"),
  });
  checkRepository(plugin, placement.workspace);

  return placement;
}

// `path`, the plug-in's spelling under `root` (relative, or absolute where it names a location of its own), as a
// reading: under the workspace or the user home relative to it (`.` for the directory itself), elsewhere absolute.
// A relative path that leaves its root is the plug-in's defect, refused by name.
function placed(
  plugin: Harness,
  placement: Placement,
  root: string,
  { path, kind }: ReadPath,
): Reading {
  const place = isAbsolute(path) ? path : join(root, path);
  if (!isAbsolute(path) && !within(root, place)) {
    throw new Error(`${plugin.name} lists ${path} under ${root}, which it leaves`);
  }
  if (within(placement.workspace, place)) {
    return { home: "workspace", path: relative(placement.workspace, place) || ".", kind };
  }
  if (within(placement.userHome, place)) {
    return { home: "user", path: relative(placement.userHome, place) || ".", kind };
  }

  return { home: "elsewhere", path: place, kind };
}

/**
 * The paths `plugin`'s derive reads for a request under `placement`, each once per kind: what no home lays first,
 * in the order the plug-in lists it, then the homes' entries.
 *
 * @throws {Error} as `Harness.readPaths`; a plug-in lists a relative path that leaves its root
 */
export function readingsOf(plugin: Harness, placement: Placement): Reading[] {
  const { laid, unlaid } = plugin.readPaths(placement);
  const readings = [
    ...unlaid.map((entry) => placed(plugin, placement, placement.workspace, entry)),
    ...laid.map((entry) => placed(plugin, placement, placement[entry.root], entry)),
  ];

  return uniqBy(readings, (reading) => `${reading.home}:${reading.kind}:${reading.path}`);
}
