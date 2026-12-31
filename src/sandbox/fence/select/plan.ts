// The root plan: how a fence shows the laid tree at the path a run claims, decided once from paths alone and rendered
// by each backend in its own words. The claim's top-level entry is made fresh inside the fence, so every ancestor of
// the claim is new and no mount point is ever made on this host; what the run needs under that entry is bound back
// at its own path; the tree is bound at the claim. The bundle, the package root verbatim runs from, is no needed
// tree: a backend binds it from the mounts at a path of its own under the temp root. A claim the plan cannot hold
// is refused with the reason.

import { realpathSync, statSync } from "node:fs";
import { delimiter, isAbsolute, join, resolve, sep } from "node:path";
import which from "which";
import type { Fence } from "../../../profile/store/records.ts";
import { linkHolders, within } from "../../../shared/fs.ts";
import { BINDINGS, type Binding, type FenceMounts, type Rebind, type RootPlan } from "./records.ts";

// What a harness launcher finds its interpreter by: `env node` through PATH, as an npm shim does.
const LAUNCHER_INTERPRETER = "node";

const STAGE_DIR = "stage";
// The entries of the host's root a fresh tmpfs would hide the system behind: the programs and libraries the fence's
// own tools and the interpreter need, the configuration, and the kernel's views.
const SYSTEM_ENTRIES: ReadonlySet<string> = new Set([
  "bin",
  "sbin",
  "etc",
  "proc",
  "dev",
  "sys",
  "run",
  "usr",
]);
const LIB_ENTRY = /^lib(32|64|x32)?$/;
/** The control characters, C0 and C1, and the line separators: a NUL cannot reach a spawn, and no cwd a harness prints on one line holds the rest. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: the control characters are what is refused
export const CONTROL_CHARACTER = /[\x00-\x1f\x7f-\x9f\u2028\u2029]/g;

/**
 * What a plan is made from: the claim, the laid tree, the temp root it sits under, the trees the run needs where
 * they are (a claim over or under one is refused), and what a launcher's lookup passes through, each bound from its
 * real place at the path the lookup names, kept unless the claim holds that path or that path holds the claim,
 * where the laid tree stands in its place.
 */
export interface PlanInput {
  readonly at: string;
  readonly tree: string;
  readonly root: string;
  readonly needed: readonly string[];
  readonly searched: readonly Rebind[];
}

/** The trees a fence's run needs where they are, and what its launcher's lookup passes through. */
export interface Trees {
  readonly needed: string[];
  readonly searched: Rebind[];
}

/** A claim no plan holds, and why. */
export interface PlanRefusal {
  readonly refused: string;
}

// A PATH entry as a rebind: the real directory it is, as the kernel walks it, bound at the entry's own spelling
// (a link's absolute text would be walked from the fresh root inside the fence and reach nothing there); nothing
// where no directory stands (an entry under a file, one that cannot be read).
function searchedDirectory(entry: string): Rebind | undefined {
  try {
    const from = realpathSync.native(entry);

    return statSync(from).isDirectory() ? { from, at: resolve(entry) } : undefined;
  } catch {
    return undefined;
  }
}

function itself(path: string): Rebind {
  return { from: path, at: path };
}

// What a launcher's lookup passes through: each PATH entry, and for the node the real directories hold, the
// directories its links pass through and its real path, both as the kernel walks them. A harness launcher looks
// its interpreter up through PATH (an npm shim's `env node`), so all of that stays where the launcher looks. A node
// whose link reaches nothing brings no tree.
function searchedTrees(): Rebind[] {
  const directories = (process.env.PATH ?? "")
    .split(delimiter)
    .filter((entry) => isAbsolute(entry))
    .flatMap((entry) => searchedDirectory(entry) ?? []);
  const node = which.sync(LAUNCHER_INTERPRETER, {
    nothrow: true,
    path: directories.map((directory) => directory.from).join(delimiter),
  });
  if (node === null) return directories;

  try {
    return [...directories, ...linkHolders(node).map(itself), itself(realpathSync.native(node))];
  } catch {
    return directories;
  }
}

function once(paths: readonly string[]): string[] {
  return [...new Set(paths)].filter((path) => path !== sep);
}

// Rebinds by their path, each once, none at the root, none under another's path: a tree under another is bound
// with it, never on its own, so a file is never made where its directory already stands.
function onceAt(rebinds: readonly Rebind[]): Rebind[] {
  const byPath = new Map<string, Rebind>();
  for (const rebind of rebinds) {
    if (rebind.at !== sep && !byPath.has(rebind.at)) byPath.set(rebind.at, rebind);
  }
  const paths = [...byPath.keys()];

  return paths
    .filter((path) => !paths.some((other) => other !== path && within(other, path)))
    .map((path) => byPath.get(path) as Rebind);
}

/**
 * The trees a run through `fence` needs where they are, and the directories its launcher searches, each once. A
 * fence binding over the host's tree needs its mounts, the interpreter running verbatim, and what PATH finds; one
 * binding into an image of its own needs its mounts alone, its PATH being the image's. The root holds every claim
 * and is never rebound, so it is no tree here, whatever named it (a link at the top of the host, a merged `/bin`,
 * has it for its holder).
 */
export function treesFor(fence: Fence, mounts: FenceMounts): Trees {
  const binding: Binding = BINDINGS[fence];
  const mounted = [...mounts.writable, ...mounts.readOnly];
  if (binding !== "host") return { needed: once(mounted), searched: [] };

  return {
    needed: once([...mounted, realpathSync(process.execPath)]),
    searched: onceAt(searchedTrees()),
  };
}

/** Text as a one-line notice spells it: a control character (one a plan refuses in a claim, one a host path may hold) shown as its `\\u` escape. */
export function onOneLine(text: string): string {
  return text.replace(
    CONTROL_CHARACTER,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

/**
 * The plan for `at`, or the refusal: a control character, a relative or unnormalized spelling (a `..` would walk
 * out of the fresh entry into the host's tree), the root, a system entry, or a claim over or under a needed tree. A
 * searched path the claim holds, or that holds the claim, is left out: the laid tree stands at the claim (an
 * `npm run` puts the project's own `node_modules/.bin` on PATH). Every path is read normalized, so a trailing
 * separator hides nothing.
 */
export function planFor({ at, tree, root, needed, searched }: PlanInput): RootPlan | PlanRefusal {
  if (at.search(CONTROL_CHARACTER) !== -1) return { refused: "it holds a control character" };
  if (!isAbsolute(at)) return { refused: "it is not an absolute path" };
  if (resolve(at) !== at) return { refused: "it is not a normalized path" };
  if (at === sep) return { refused: "it is the root" };

  const name = at.split(sep)[1] ?? "";
  const entry = `${sep}${name}`;
  if (SYSTEM_ENTRIES.has(name) || LIB_ENTRY.test(name)) {
    return { refused: `its top-level entry ${entry} is one the host's root provides` };
  }

  const kept = once(needed.map((path) => resolve(path)));
  for (const path of kept) {
    if (within(at, path)) return { refused: `it covers ${path}` };
    if (within(path, at)) return { refused: `it is inside ${path}` };
  }

  const aside = searched
    .map((rebind) => ({ from: rebind.from, at: resolve(rebind.at) }))
    .filter((rebind) => !within(at, rebind.at) && !within(rebind.at, at));
  const rebind = onceAt([...kept.map(itself), ...aside]).filter((each) => within(entry, each.at));

  return { tree, entry, rebind, scratch: join(root, STAGE_DIR) };
}
