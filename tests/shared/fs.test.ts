// Absence is ENOENT alone: a home that is a file, read as an unwritten session, would let a broken store pass as
// none yet and the probe start a session over it. The kernel is the oracle for where a path under a root lands:
// over a corpus of links, dots, and slashes, realInside must agree with realpath or a create, and be nothing
// where the kernel refuses a name.
import { expect, test } from "bun:test";
import {
  chmodSync,
  closeSync,
  mkdirSync,
  mkdtempDisposableSync,
  openSync,
  realpathSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, posix, sep, win32 } from "node:path";
import {
  ancestorsOf,
  freshDirectory,
  hasLastComponent,
  isDirectorySync,
  isFile,
  isFileSync,
  isMissing,
  isPresent,
  linkHolders,
  realInside,
  repositoryDirectories,
  within,
} from "../../src/shared/fs.ts";
import {
  byteNamesTaken,
  listed,
  needsByteNames,
  SPELLINGS,
  spelledDirectory,
} from "../helpers/host/fs.ts";

const BYTE_NAMES = byteNamesTaken();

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

// `{root}` and `{ws}` stand for the corpus root and the workspace, so absolute paths can be asked too.
const ASKED: readonly string[] = [
  "regular.txt",
  "./regular.txt",
  "dir",
  "dir/",
  "dir/inner.txt",
  "dir/./inner.txt",
  "dir//inner.txt",
  "dir/..",
  "regular.txt/",
  "regular.txt/../regular.txt",
  "regular.txt/missing.txt",
  "missing.txt",
  "missing/",
  "missing/../regular.txt",
  "dir/missing.txt",
  "sub/dirlink/../secret.txt",
  "sub/dirlink/../missing-outside.txt",
  "sub/dirlink/../back/inner.txt",
  "sub/via-target",
  "sub/back-link",
  "sub/secret.txt",
  "tolink/../regular.txt",
  "tolink/inner.txt",
  "link-out",
  "loop1",
  "loop1/missing.txt",
  "dangling-in",
  "dangling-out",
  "abs-root/outside/secret.txt",
  "abs-root/ws/regular.txt",
  "../outside/secret.txt",
  "{root}/outside/secret.txt",
  "{ws}/regular.txt",
  "{ws}",
  ".",
  "..",
  "/../../{ws}/regular.txt",
  "filelink/",
  "tolink/",
  "rel-to-abs/ws/regular.txt",
  "bad\0name.txt",
];

// Chains of links to regular.txt, by length; the kernel's limit is where the walk's must be. Under a link to the
// workspace the kernel counts that link as a hop too, so these run under the workspace itself.
const CHAINS: readonly number[] = [39, 40, 41];

// The corpus: a workspace with a decoy, a sibling directory outside it, and every kind of link between them.
function corpus(root: string): string {
  const ws = join(root, "ws");
  const outside = join(root, "outside");
  for (const dir of [ws, join(ws, "dir"), join(ws, "sub"), outside, join(outside, "inner")]) {
    mkdirSync(dir);
  }
  writeFileSync(join(ws, "regular.txt"), "regular\n");
  writeFileSync(join(ws, "dir", "inner.txt"), "inner\n");
  writeFileSync(join(ws, "sub", "secret.txt"), "decoy\n");
  writeFileSync(join(outside, "secret.txt"), "secret\n");
  symlinkSync("../../outside/inner", join(ws, "sub", "dirlink"));
  symlinkSync("dirlink/../secret.txt", join(ws, "sub", "via-target"));
  symlinkSync("dirlink/../../ws/regular.txt", join(ws, "sub", "back-link"));
  symlinkSync("../ws/dir", join(outside, "back"));
  symlinkSync("dir", join(ws, "tolink"));
  symlinkSync(join(outside, "secret.txt"), join(ws, "link-out"));
  symlinkSync("loop2", join(ws, "loop1"));
  symlinkSync("loop1", join(ws, "loop2"));
  symlinkSync("missing-in.txt", join(ws, "dangling-in"));
  symlinkSync(join(root, "missing-out.txt"), join(ws, "dangling-out"));
  symlinkSync(root, join(ws, "abs-root"));
  symlinkSync(ws, join(root, "wslink"));
  symlinkSync("regular.txt", join(ws, "filelink"));
  symlinkSync("abs-root", join(ws, "rel-to-abs"));
  symlinkSync("regular.txt", join(ws, "hop-1"));
  for (let length = 2; length <= Math.max(...CHAINS); length += 1) {
    symlinkSync(`hop-${length - 1}`, join(ws, `hop-${length}`));
  }

  return ws;
}

// Where the kernel places `text`: the real path when it resolves; else where a create through it lands, undone at
// once; else nothing. The text is never normalized here, so the kernel sees the dots and slashes as asked.
function kernelPlaces(text: string): string | undefined {
  try {
    return realpathSync.native(text);
  } catch {
    // Not a path that resolves as it is; the create below asks where it would land.
  }

  try {
    closeSync(openSync(text, "w"));
  } catch {
    return undefined;
  }

  const created = realpathSync.native(text);
  unlinkSync(created);

  return created;
}

for (const via of ["ws", "wslink"] as const) {
  test.each(ASKED)(
    `asked %j under the ${via} root, realInside places it as the kernel does`,
    (asked) => {
      using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-place-test-"));
      const ws = corpus(scratch.path);
      const root = via === "ws" ? ws : join(scratch.path, "wslink");
      const realWs = realpathSync.native(ws);
      const path = asked.replace("{root}", scratch.path).replace("{ws}", ws);
      const text = isAbsolute(path) ? path : `${root}${sep}${path}`;

      const kernel = kernelPlaces(text);
      const expected =
        kernel !== undefined && kernel !== realWs && within(realWs, kernel) ? kernel : undefined;

      expect(realInside(root, path)).toBe(expected);
    },
  );
}

test.each(CHAINS)("a chain of %i links resolves exactly when the kernel resolves it", (length) => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-place-test-"));
  const ws = corpus(scratch.path);
  const text = `${ws}${sep}hop-${length}`;

  expect(realInside(ws, `hop-${length}`)).toBe(kernelPlaces(text));
});

// The directories a lookup passes through links in are what a fresh entry must keep for the lookup to resolve: a
// link's target is walked before a `..` after it, as the kernel walks it, where a lexical join would name a
// directory that does not exist.
test("linkHolders names the real directory holding each link a lookup passes, walking a link's target before a dot-dot after it", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-util-test-"));
  const root = realpathSync(scratch.path);
  const bin = join(root, "bin");
  const deep = join(root, "deep", "dir");
  const real = join(root, "deep", "real", "node");
  mkdirSync(bin);
  mkdirSync(deep, { recursive: true });
  mkdirSync(dirname(real), { recursive: true });
  writeFileSync(real, "");
  symlinkSync(join("deep", "dir"), join(root, "lnk"));
  // The link's text is kept apart from `join`, which would collapse the `lnk/..` the walk must pass through.
  symlinkSync("../lnk/../real/node", join(bin, "node"));

  expect(linkHolders(join(bin, "node"))).toEqual([bin, root]);
  expect(linkHolders(real)).toEqual([]);
  expect(linkHolders(join(root, "missing", "node"))).toEqual([]);
});

// A directory a caller hands over to be filled is handed back as the kernel reaches it, so a path joined under it
// lands where the check looked: a linked directory then `..` names one directory to the kernel and another to a
// lexical join, and a name outside UTF-8 has no text a join carries, so it is refused by name before anything is
// copied into it. The plain spelling is the control; a spelling that needs a name outside UTF-8 runs where the file
// system takes one.
for (const spelling of SPELLINGS) {
  test.skipIf(needsByteNames(spelling) && !BYTE_NAMES)(
    `freshDirectory on a directory spelled ${spelling} hands back the kernel's directory, where a file joined under it lands and a second call refuses, or refuses a name outside UTF-8`,
    async () => {
      using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-fresh-"));
      const { spelled, physical, laid } = spelledDirectory(scratch.path, spelling);

      if (typeof physical !== "string") {
        await expect(freshDirectory(spelled, "a test fills it")).rejects.toThrow(
          "resolves to a name outside UTF-8",
        );
        expect(listed(scratch.path)).toEqual([...laid]);
        return;
      }

      const real = await freshDirectory(spelled, "a test fills it");
      writeFileSync(join(real, "file"), "");

      expect(real).toBe(realpathSync.native(physical));
      expect(listed(physical)).toEqual(["file"]);
      expect(listed(scratch.path)).toEqual([...laid]);
      await expect(freshDirectory(spelled, "a test fills it")).rejects.toThrow(
        `${spelled} is not empty; a test fills it`,
      );
    },
  );
}
