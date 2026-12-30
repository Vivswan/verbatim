// Absence is ENOENT alone: a home that is a file, read as an unwritten session, would let a broken store pass as
// none yet and the probe start a session over it.
import { expect, test } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  mkdtempDisposableSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, posix, sep, win32 } from "node:path";
import {
  ancestorsOf,
  hasLastComponent,
  isDirectorySync,
  isFile,
  isFileSync,
  isMissing,
  isPresent,
  repositoryDirectories,
} from "../../src/shared/fs.ts";

test("a missing path is absent, a present one present, and a path under a file is neither: its lookup is raised; a regular file is a file, a directory or a missing path is not", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-fs-test-"));
  const file = join(scratch.path, "file");
  writeFileSync(file, "");

  expect(isPresent(join(scratch.path, "missing"))).toBe(false);
  expect(isPresent(file)).toBe(true);
  expect(() => isPresent(join(file, "below"))).toThrow(
    expect.objectContaining({ code: "ENOTDIR" }),
  );
  expect(await isFile(file)).toBe(true);
  expect(await isFile(scratch.path)).toBe(false);
  expect(await isFile(join(scratch.path, "missing"))).toBe(false);
  await expect(isFile(join(file, "below"))).rejects.toThrow(
    expect.objectContaining({ code: "ENOTDIR" }),
  );
  expect(isFileSync(file)).toBe(true);
  expect(isFileSync(scratch.path)).toBe(false);
  expect(isFileSync(join(scratch.path, "missing"))).toBe(false);
  expect(() => isFileSync(join(file, "below"))).toThrow(
    expect.objectContaining({ code: "ENOTDIR" }),
  );
  expect(isMissing(Object.assign(new Error("gone"), { code: "ENOENT" }))).toBe(true);
  expect(isMissing(Object.assign(new Error("not a dir"), { code: "ENOTDIR" }))).toBe(false);
  expect(isMissing(Object.assign(new Error("denied"), { code: "EACCES" }))).toBe(false);
  expect(isMissing("ENOENT")).toBe(false);
});

// beside rests on parse and format keeping the directory as spelled, which nothing in node's own tests here
// enforces: a `..` after a linked directory must reach the kernel for it to walk, where join collapses it. The win32
// rows pin the same on a drive path, where a slice on `/` found no directory at all.
const PLATFORMS = { posix, win32 };

test.each([
  ["posix", "/a/linked/../out/run.atif.jsonl", "/a/linked/../out/blobs/x"],
  ["posix", "run.atif.jsonl", "blobs/x"],
  ["posix", "/run.atif.jsonl", "/blobs/x"],
  ["win32", "C:\\data\\runs\\run.atif.jsonl", "C:\\data\\runs\\blobs/x"],
  ["win32", "C:\\data\\linked\\..\\out\\run.atif.jsonl", "C:\\data\\linked\\..\\out\\blobs/x"],
] as const)(
  "%s: parse and format keep the directory of %s as spelled, so a sibling lands beside it",
  (platform, document, sibling) => {
    const path = PLATFORMS[platform];

    expect(path.format({ ...path.parse(document), base: "blobs/x" })).toBe(sibling);
  },
);

// The spellings the writer's own tests never reach: nothing and the root name no entry, and a name that begins with
// dots is a name, not a dot segment.
test("hasLastComponent reads an empty path and the root as no name, and a name of leading dots as a name", () => {
  expect(["", "/", "..x"].map(hasLastComponent)).toEqual([false, false, true]);
});

// The directory predicate's one case beyond absence: a file where a directory was asked for is no directory there,
// so a caller that takes a folder's contents takes none; any other failure is still raised.
test("a directory is a directory, a file or a missing path is not, and a path under a file is not either, while a refused lookup is raised", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-fs-dir-"));
  const file = join(scratch.path, "file");
  writeFileSync(file, "");

  expect(isDirectorySync(scratch.path)).toBe(true);
  expect(isDirectorySync(file)).toBe(false);
  expect(isDirectorySync(join(scratch.path, "missing"))).toBe(false);
  expect(isDirectorySync(join(file, "below"))).toBe(false);
  expect(() => isDirectorySync("\0")).toThrow();
});

// A marker a permission hides is no root, not a failure: a parent's `.git` symlink into a directory no one may
// traverse reads as no marker, and the walk goes on to the next root (a stat through the symlink raises EACCES,
// which the walk never does). The scratch root is a `.git` root of its own, so the walk never climbs past it
// whatever holds the temp directory; a process the mode does not stop (one with CAP_DAC_READ_SEARCH) sees the
// marker, so the hidden case runs only where the lookup is denied. The shared walk itself ends at the stop or at
// the filesystem root and says which.
test("repositoryDirectories reads a permission-hidden marker as none, and ancestorsOf walks to the stop or to the root", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-fs-test-"));
  const hidden = join(scratch.path, "hidden");
  const repo = join(scratch.path, "repo");
  const workspace = join(repo, "workspace");
  mkdirSync(join(scratch.path, ".git"));
  mkdirSync(join(hidden, "inner"), { recursive: true });
  writeFileSync(join(hidden, "inner", "gitfile"), "gitdir: nowhere\n");
  mkdirSync(workspace, { recursive: true });
  symlinkSync(join(hidden, "inner", "gitfile"), join(repo, ".git"));
  chmodSync(hidden, 0o000);
  try {
    let denied = false;
    try {
      statSync(join(repo, ".git"));
    } catch (error) {
      denied = (error as NodeJS.ErrnoException).code === "EACCES";
    }
    if (denied) expect(repositoryDirectories(workspace)).toEqual([scratch.path, repo, workspace]);
    else
      console.log(
        "skip: this process reads through a mode-000 directory, so no marker is hidden from it",
      );
  } finally {
    chmodSync(hidden, 0o700);
  }
  expect(repositoryDirectories(workspace)).toEqual([repo, workspace]);

  expect(ancestorsOf(workspace, (directory) => directory === repo)).toEqual({
    directories: [workspace, repo],
    stopped: true,
  });
  const unstopped = ancestorsOf(workspace, () => false);
  expect(unstopped.stopped).toBe(false);
  expect(unstopped.directories[0]).toBe(workspace);
  expect(unstopped.directories.at(-1)).toBe(sep);
});
