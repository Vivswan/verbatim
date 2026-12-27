// One walk for every test that reads a tree: the entries under a root that pass a predicate, as sorted
// forward-slash paths relative to the root, so a test compares against the same literals on every OS.
import { type Dirent, readdirSync } from "node:fs";
import { join, relative, sep } from "node:path";

/** Paths under `root`, relative and forward-slashed, of the entries `keep` accepts, sorted. */
export function pathsUnder(root: string, keep: (entry: Dirent) => boolean): string[] {
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .filter(keep)
    .map((entry) => relative(root, join(entry.parentPath, entry.name)).split(sep).join("/"))
    .sort();
}
