// The git line's walk: whether a `.git` directory or file stands at the tree or a directory above it, the entry
// itself unread and no git run, as the harness walks for it. The walk runs through the placement's view, the claim's
// own chain above the tree (never this host's above a tree shown elsewhere), so the derive reads what the fenced run
// reads and the launch declares what the walk reached (`configuredPaths`); under the fence the directories above
// the claim are the fence's own unless a reach bound them, so a linked worktree whose main checkout the fence does
// not show reads true while git inside the fence finds no work tree. The walk ends at the filesystem root as the
// harness's own does.

import { join } from "node:path";
import { gitOnPath } from "../../../git/repository.ts";
import { ancestorDirectories } from "../../../shared/paths.ts";
import { existsAt, isDirectoryAt, type View, viewOf } from "../../contract/placement/view.ts";
import type { SlotValueRule } from "../../contract/records/records.ts";

const GIT_ENTRY = ".git";

/** Whether a `.git` entry, a directory or a file, stands at the claim or a directory above it in `view`; none where no directory stands at the claim. */
export function gitEntryAbove(view: View): boolean | undefined {
  if (!isDirectoryAt(view, view.claim)) return undefined;

  return ancestorDirectories(view.claim).some((directory) =>
    existsAt(view, join(directory, GIT_ENTRY)),
  );
}

/**
 * The git slot's rule for this harness: whether a `.git` directory or file stands at the tree or a directory
 * above it, as true or false; none for a missing tree, or where no git stands on PATH, since the git status
 * reminder a true line draws at an opening is git's own output.
 */
export const gitRule: SlotValueRule = {
  note: "whether a `.git` directory or file stands at the workspace's files or a directory above them, as true or false, the entry itself unread and no git run, where a git stands on PATH",
  value: (inputs) => {
    if (!gitOnPath(inputs.env.PATH)) return undefined;

    const stands = gitEntryAbove(viewOf(inputs));

    return stands === undefined ? undefined : String(stands);
  },
};
