// An external fact: how Claude Code answers the environment piece's "Is a git repository" line (GAPS `git`): a
// `.git` directory or file at the cwd or a directory above it, nothing read of it and no git run, so a linked
// worktree whose main checkout the fence hides reads true where git's own discovery finds no work tree. The
// cases are hand-authored over the host's git.

import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempDisposableSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { harness as claudeCode } from "../../../../src/harnesses/claude-code/harness/harness.ts";
import { rulesOf } from "../../../../src/profile/measure/slots.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { scratchRepositories } from "../../../helpers/host/git.ts";

setDefaultTimeout(STORE_CAP);

const INPUTS = {
  home: "/tmp/probe/home",
  temp: "/tmp/probe/temp",
  model: "probe-model",
  date: "2026-01-02",
};

test(
  [
    "the git slot reads the `.git` entry as the harness stats it: true at a checkout, below it, at a linked",
    "worktree, at a gitfile naming a git directory that is not there, and at an empty `.git` directory; false",
    "at a plain directory and a dangling `.git` link; none for a missing tree or no git on PATH",
  ].join(" "),
  () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-claude-code-git-"));
    const { repository, linked, plain, withoutGit, env } = scratchRepositories(scratch.path);
    // The fence's view of a linked worktree: its gitfile stands, the main checkout's git directory does not.
    const hidden = join(scratch.path, "hidden");
    const emptyGit = join(scratch.path, "empty-git");
    const dangling = join(scratch.path, "dangling");
    mkdirSync(hidden);
    writeFileSync(
      join(hidden, ".git"),
      `gitdir: ${join(repository, ".git", "worktrees", "gone")}\n`,
    );
    mkdirSync(join(emptyGit, ".git"), { recursive: true });
    mkdirSync(dangling);
    symlinkSync(join(scratch.path, "nowhere"), join(dangling, ".git"));
    const rule = rulesOf(claudeCode).git;
    const read = (tree: string, path = env.PATH): string | undefined =>
      rule.value({ ...INPUTS, workspace: tree, tree, userHome: scratch.path, env: { PATH: path } });

    const cases = [
      ["checkout", repository, "true"],
      ["below the checkout", join(repository, "sub"), "true"],
      ["linked worktree", linked, "true"],
      ["linked worktree below", join(linked, "sub"), "true"],
      ["gitfile naming a directory that is not there", hidden, "true"],
      ["empty .git directory", emptyGit, "true"],
      ["plain directory", plain, "false"],
      ["directory holding no git", withoutGit, "false"],
      ["dangling .git link", dangling, "false"],
      ["missing tree", join(scratch.path, "missing"), undefined],
    ] as const;
    expect(cases.map(([name, tree]) => [name, read(tree)])).toEqual(
      cases.map(([name, , value]) => [name, value]),
    );

    // The line itself runs no git, but the git status reminder the true line draws at an opening is git's own
    // output, unmeasured without one, so a host without git has no value and a fill names the slot.
    expect(read(repository, withoutGit)).toBeUndefined();
  },
);
