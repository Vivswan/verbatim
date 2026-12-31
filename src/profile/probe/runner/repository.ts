// A probe suite's repository, made in its laid workspace from the suite's own hand-written files before the harness
// starts: the commits in order, each from the files it names under a fixed probe identity and clock, so every
// run writes the same objects; the paths staged after the last commit; and the remote's refs as a fetch would leave
// them. The suite's files stand laid already, so a file a commit wrote is laid again as the suite spells it, and
// the work tree shows the suite's own state over the history. Nothing is recorded: the shas follow from the texts.

import * as fs from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import git from "isomorphic-git";
import type { ProbeFile, ProbeRepository } from "./records.ts";

// The identity and clock every commit carries: a probe name, and one second per commit from a fixed instant,
// in UTC, so the objects' ids are the same in every sandbox.
const AUTHOR = { name: "Probe Committer", email: "probe-committer@probe.invalid" };
const FIRST_COMMIT_SECONDS = Date.UTC(2026, 0, 2, 9, 0, 0) / 1000;
const REMOTE = "origin";
const REMOTE_HEAD = `refs/remotes/${REMOTE}/HEAD`;

// Write `text` at `path` under `tree`, its directories made.
async function laid(tree: string, path: string, text: string): Promise<void> {
  const target = join(tree, path);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, text);
}

/**
 * Make `repository` in the workspace laid at `tree`: the commits, the staged paths, and the remote's refs; then
 * the suite's workspace `files` laid again where a commit wrote them, so the work tree is the suite's own.
 *
 * @throws {Error} the library refuses a step (a path a commit names outside the tree, a ref that cannot be written)
 */
export async function materializeRepository(
  tree: string,
  repository: ProbeRepository,
  files: readonly ProbeFile[],
): Promise<void> {
  const options = { fs, dir: tree, cache: {} };
  let tip: string | undefined;
  for (const [index, commit] of repository.commits.entries()) {
    const paths = Object.keys(commit.files);
    for (const path of paths) await laid(tree, path, commit.files[path] as string);
    await git.add({ ...options, filepath: paths });

    const stamp = { ...AUTHOR, timestamp: FIRST_COMMIT_SECONDS + index, timezoneOffset: 0 };
    tip = await git.commit({
      ...options,
      message: commit.subject,
      author: stamp,
      committer: stamp,
      ref: `refs/heads/${repository.branch}`,
    });
  }

  const written = new Set(repository.commits.flatMap((commit) => Object.keys(commit.files)));
  for (const file of files) {
    if (file.root === "workspace" && written.has(file.path)) await laid(tree, file.path, file.text);
  }
  if (repository.staged.length > 0) await git.add({ ...options, filepath: [...repository.staged] });

  if (repository.remoteHead === undefined || tip === undefined) return;
  const remoteBranch = `refs/remotes/${REMOTE}/${repository.remoteHead}`;
  await git.writeRef({ ...options, ref: remoteBranch, value: tip, force: true });
  await git.writeRef({
    ...options,
    ref: REMOTE_HEAD,
    value: remoteBranch,
    symbolic: true,
    force: true,
  });
}
