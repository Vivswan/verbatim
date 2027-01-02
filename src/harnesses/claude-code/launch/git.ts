// The walk is the marker walk the placement's refusal of a tree inside a repository takes (`repositoryRoot`, under
// this harness's `.git` marker), and it ends at the filesystem root as the harness's own walk does. Under a fence
// the directories above the claim are the fence's own, so the walk ends at the claim's root there: a linked
// worktree whose main checkout the fence does not show reads true while git inside the fence finds no work tree.

import { gitOnPath } from "../../../git/repository.ts";
import { isDirectorySync, repositoryRoot } from "../../../shared/fs.ts";
import type { SlotValueRule } from "../../contract/records/records.ts";

/**
 * The git slot's rule for this harness: whether a `.git` directory or file stands at the tree or a directory
 * above it, as true or false; none for a missing tree, or where no git stands on PATH, since the git status
 * reminder a true line draws at an opening is git's own output.
 */
export const gitRule: SlotValueRule = {
  note: "whether a `.git` directory or file stands at the workspace's files or a directory above them, as true or false, the entry itself unread and no git run, where a git stands on PATH",
  value: (inputs) => {
    if (!gitOnPath(inputs.env.PATH) || !isDirectorySync(inputs.tree)) return undefined;

    return String(repositoryRoot(inputs.tree) !== undefined);
  },
};
