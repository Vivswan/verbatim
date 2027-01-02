// The reader's view of a repository's files, held against git: a linked worktree's reads reach the common
// directory where git keeps the file, and the index's entries through the library's manager carry the stages and
// flags git's own listing shows, which the status matrix does not tell (an unmerged path there reads as a content
// change, an intent-to-add or an assume-unchanged flag as nothing).
import { expect, setDefaultTimeout, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempDisposableSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import git from "isomorphic-git";
import { indexEntriesOf, ObjectStoreError, repositoryFs } from "../../src/git/layout.ts";
import { type Repository, repositoryAt } from "../../src/git/repository.ts";
import { CHILD_CAP } from "../helpers/host/constants.ts";
import { scratchRepositories } from "../helpers/host/git.ts";

setDefaultTimeout(CHILD_CAP);

// `git ls-files --stage` as rows of mode, oid, stage, and path.
function listedStages(tree: string, env: Readonly<Record<string, string | undefined>>): string[][] {
  return execFileSync("git", ["ls-files", "--stage"], { cwd: tree, env, encoding: "utf8" })
    .trimEnd()
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => {
      const [fields, path] = line.split("\t") as [string, string];

      return [...fields.split(" "), path];
    });
}

function found(tree: string): Repository {
  const repository = repositoryAt(tree);
  if (repository === undefined) throw new Error(`no repository at ${tree}`);

  return repository;
}

// The reader's index entries in `git ls-files --stage`'s rows.
async function stagesOf(repository: Repository): Promise<string[][]> {
  return (await indexEntriesOf(repository)).map((entry) => [
    entry.mode.toString(8),
    entry.oid,
    String(entry.stage),
    entry.path,
  ]);
}

test("a linked worktree's HEAD and index are its own while its refs and objects are the common directory's: the library resolves the worktree's branch, its commit, and its staged entries through the placed reads", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-git-layout-"));
  const { repository, linked, env, git: run } = scratchRepositories(scratch.path);
  run("-C", linked, "checkout", "-q", "-b", "side");
  writeFileSync(join(linked, "side.txt"), "side\n");
  run("-C", linked, "add", "side.txt");
  run(
    "-C",
    linked,
    "-c",
    "user.name=example",
    "-c",
    "user.email=example-user@example.com",
    "commit",
    "-q",
    "-m",
    "side",
  );
  // Staged in the worktree and not committed: an entry its own index holds and the main checkout's does not.
  writeFileSync(join(linked, "staged.txt"), "staged\n");
  run("-C", linked, "add", "staged.txt");
  const worktree = found(linked);
  expect(worktree.own).not.toBe(worktree.common);

  const fs = repositoryFs(worktree);
  const head = await git.resolveRef({ fs, gitdir: worktree.own, ref: "HEAD" });
  expect(head).toBe(
    execFileSync("git", ["rev-parse", "HEAD"], { cwd: linked, env, encoding: "utf8" }).trim(),
  );
  expect(await git.currentBranch({ fs, gitdir: worktree.own })).toBe("side");
  const main = found(repository);
  expect(await git.currentBranch({ fs: repositoryFs(main), gitdir: main.own })).toBe(
    execFileSync("git", ["branch", "--show-current"], {
      cwd: repository,
      env,
      encoding: "utf8",
    }).trim(),
  );
  const commit = await git.readCommit({ fs, gitdir: worktree.own, oid: head });
  expect(commit.commit.message.trim()).toBe("side");
  expect(listedStages(linked, env)).not.toEqual(listedStages(repository, env));
  expect(await stagesOf(worktree)).toEqual(listedStages(linked, env));
  expect(await stagesOf(main)).toEqual(listedStages(repository, env));
});

test(
  [
    "the index entries are git's own listing: paths, modes, oids, the stages of an unmerged path, and",
    "the intent-to-add, assume-unchanged, and skip-worktree flags; a split index and one of the fourth",
    "version are refused by name, a shared index file left behind is not, one written under index.skipHash is",
  ].join(" "),
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-git-index-"));
    const { repository, env, git: run } = scratchRepositories(scratch.path);
    const identity = ["-c", "user.name=example", "-c", "user.email=example-user@example.com"];
    writeFileSync(join(repository, "f.txt"), "base\n");
    writeFileSync(join(repository, "run.sh"), "echo\n");
    chmodSync(join(repository, "run.sh"), 0o755);
    run("-C", repository, "add", ".");
    run("-C", repository, ...identity, "commit", "-q", "-m", "base");
    const read = (): Promise<string[][]> => stagesOf(found(repository));
    expect(await read()).toEqual(listedStages(repository, env));

    writeFileSync(join(repository, "promised.txt"), "later\n");
    run("-C", repository, "add", "-N", "promised.txt");
    run("-C", repository, "update-index", "--assume-unchanged", "f.txt");
    run("-C", repository, "update-index", "--skip-worktree", "run.sh");
    const flagged = await indexEntriesOf(found(repository));
    expect(
      flagged.map((entry) => [
        entry.path,
        entry.intentToAdd,
        entry.assumeValid,
        entry.skipWorktree,
      ]),
    ).toEqual([
      ["f.txt", false, true, false],
      ["promised.txt", true, false, false],
      ["run.sh", false, false, true],
    ]);
    run("-C", repository, "update-index", "--no-assume-unchanged", "f.txt");
    run("-C", repository, "update-index", "--no-skip-worktree", "run.sh");
    run("-C", repository, "rm", "-q", "--cached", "promised.txt");

    const branch = execFileSync("git", ["branch", "--show-current"], {
      cwd: repository,
      env,
      encoding: "utf8",
    }).trim();
    run("-C", repository, "checkout", "-q", "-b", "other");
    writeFileSync(join(repository, "f.txt"), "theirs\n");
    run("-C", repository, ...identity, "commit", "-q", "-am", "theirs");
    run("-C", repository, "checkout", "-q", branch);
    writeFileSync(join(repository, "f.txt"), "ours\n");
    run("-C", repository, ...identity, "commit", "-q", "-am", "ours");
    expect(() => run("-C", repository, ...identity, "merge", "other")).toThrow();
    expect(await read()).toEqual(listedStages(repository, env));
    expect((await read()).filter((row) => row[2] !== "0").length).toBe(3);

    run("-C", repository, "merge", "--abort");
    run("-C", repository, "update-index", "--split-index");
    await expect(indexEntriesOf(found(repository))).rejects.toThrow(/link extension/);
    // git leaves the shared file behind and reads the index whole again; so does the reader.
    run("-C", repository, "update-index", "--no-split-index");
    expect(
      readdirSync(join(repository, ".git")).some((name) => name.startsWith("sharedindex.")),
    ).toBe(true);
    expect(await read()).toEqual(listedStages(repository, env));
    run("-C", repository, "update-index", "--index-version", "4");
    await expect(indexEntriesOf(found(repository))).rejects.toThrow(ObjectStoreError);
    await expect(indexEntriesOf(found(repository))).rejects.toThrow(/Unsupported dircache version/);
    run("-C", repository, "update-index", "--index-version", "2");
    expect(await read()).toEqual(listedStages(repository, env));

    // index.skipHash writes no checksum, which the library requires: refused by its name.
    run("-C", repository, "config", "index.skipHash", "true");
    writeFileSync(join(repository, "f.txt"), "skip\n");
    run("-C", repository, "add", "f.txt");
    await expect(indexEntriesOf(found(repository))).rejects.toThrow(/index\.skipHash/);
    run("-C", repository, "config", "index.skipHash", "false");
    run("-C", repository, "update-index", "--force-write-index");
    expect(await read()).toEqual(listedStages(repository, env));

    const fresh = join(scratch.path, "fresh");
    execFileSync("git", ["init", "-q", fresh], { env });
    expect(await indexEntriesOf(found(fresh))).toEqual([]);
  },
);
