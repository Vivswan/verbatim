// Absence is ENOENT alone: a home that is a file, read as an unwritten session, would let a broken store pass as
// none yet and the probe start a session over it. The kernel is the oracle for where a path under a root lands:
// over a corpus of links, dots, and slashes, realInside must agree with realpath or a create, and be nothing
// where the kernel refuses a name.
import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import {
  chmodSync,
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempDisposableSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, posix, relative, resolve, sep, win32 } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  ancestorDirectories,
  claimedDirectory,
  copySqlite,
  errorCode,
  freshDirectory,
  GIT_MARKER,
  hasLastComponent,
  isDirectorySync,
  isFile,
  isFileSync,
  isMissing,
  isPresent,
  linkHolders,
  madeDirectory,
  type RepositoryMarker,
  realInside,
  repositoryDirectories,
  repositoryRoot,
  unmade,
  within,
} from "../../src/shared/fs.ts";
import { CHILD_CAP } from "../helpers/host/constants.ts";
import {
  byteNamesTaken,
  listed,
  lockedDirectory,
  needsByteNames,
  SPELLINGS,
  spelledDirectory,
} from "../helpers/host/fs.ts";

setDefaultTimeout(CHILD_CAP);

const BYTE_NAMES = byteNamesTaken();
const REPO_ROOT = resolve(import.meta.dir, "..", "..");
const FS_MODULE = import.meta.resolve("../../src/shared/fs.ts");
// What node may read to load the module: the module, the manifest that types it, and its one package. A temp
// directory inside the checkout would gain nothing from these.
const MODULE_GRANTS = [
  join(REPO_ROOT, "src", "shared", "fs.ts"),
  join(REPO_ROOT, "package.json"),
  join(REPO_ROOT, "node_modules", "empathic"),
].map((path) => `--allow-fs-read=${path}`);
// Run under node with its permission model on: the module at argv[1] prints the root of argv[2] under a `.git`
// entry or a `.jj` directory, or `none`.
const ROOT_UNDER_NODE = `
  const { repositoryRoot } = await import(process.argv[1]);
  const markers = [{ name: ".git" }, { name: ".jj", directory: true }];
  process.stdout.write(repositoryRoot(process.argv[2], markers) ?? "none");
`;

test("a missing path is absent, a present one present, and a path under a file raises its lookup; a regular file is a file, a directory, a missing path, or a path under a file is not; absence is ENOENT alone", async () => {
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
  expect(await isFile(join(file, "below"))).toBe(false);
  expect(isFileSync(file)).toBe(true);
  expect(isFileSync(scratch.path)).toBe(false);
  expect(isFileSync(join(scratch.path, "missing"))).toBe(false);
  expect(isFileSync(join(file, "below"))).toBe(false);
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
// marker, so the hidden case runs only where the lookup is denied. The ancestor chain ends at the stop, inclusive,
// or at the filesystem root, and a stop off the chain is refused where the library's walk would run to the root.
test("repositoryDirectories reads a permission-hidden marker as none, and ancestorDirectories walks to the stop or to the root and refuses a stop off the chain", () => {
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
      denied = errorCode(error) === "EACCES";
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

  expect(ancestorDirectories(workspace, repo)).toEqual([workspace, repo]);
  const unstopped = ancestorDirectories(workspace);
  expect(unstopped[0]).toBe(workspace);
  expect(unstopped.at(-1)).toBe(sep);
  expect(() => ancestorDirectories(repo, workspace)).toThrow(
    `${workspace} is not ${repo} or a directory above it`,
  );
});

// The nearest across markers is this module's rule, where the library checks one name at a time, so a `.git` file
// under a `.jj` root wins. A marker spelled as a relative path marks the directory it is joined under, as a
// harness's configured root markers may be spelled.
test("repositoryRoot is the nearest directory holding a marker of its kind, a .git file included and a .jj file not, a marker spelled as a path under its root, resolved from a relative start, and nothing for a marker named nowhere", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-fs-test-"));
  const markers: readonly RepositoryMarker[] = [GIT_MARKER, { name: ".jj", directory: true }];
  const jj = join(scratch.path, "jj");
  const submodule = join(jj, "submodule");
  const source = join(submodule, "src");
  const plain = join(scratch.path, "plain");
  const jjFile = join(scratch.path, "jj-file", "deep");
  mkdirSync(join(scratch.path, ".git"));
  mkdirSync(join(jj, ".jj"), { recursive: true });
  mkdirSync(source, { recursive: true });
  writeFileSync(join(submodule, ".git"), "gitdir: ../.git/modules/submodule\n");
  mkdirSync(join(plain, "nested"), { recursive: true });
  writeFileSync(join(plain, "nested", "marker"), "");
  mkdirSync(jjFile, { recursive: true });
  writeFileSync(join(scratch.path, "jj-file", ".jj"), "");

  expect(repositoryRoot(source, markers)).toBe(submodule);
  expect(repositoryRoot(source)).toBe(submodule);
  expect(repositoryRoot(jj, markers)).toBe(jj);
  expect(repositoryRoot(jj)).toBe(scratch.path);
  expect(repositoryRoot(jjFile, markers)).toBe(scratch.path);
  expect(repositoryRoot(join(plain, "nested"), [{ name: join("nested", "marker") }])).toBe(plain);
  expect(repositoryRoot(relative(process.cwd(), plain))).toBe(scratch.path);
  expect(repositoryRoot(plain, [{ name: "verbatim-marker-named-nowhere" }])).toBeUndefined();
  expect(repositoryDirectories(source, markers)).toEqual([submodule, source]);
});

// Node's permission model refuses a read outside the allowed paths with a throw, existsSync's included (measured on
// node 24), where the kernel's mode refuses with EACCES; a marker there is none the same way, so the root is the
// nearest marker the process may read and no denial reaches the caller.
test("under node's permission model, a marker on a path the model denies is none, and the nearest readable marker is the root", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-fs-test-"));
  const workspace = join(scratch.path, "repo", "workspace");
  mkdirSync(join(scratch.path, ".git"));
  mkdirSync(join(scratch.path, "repo", ".git"), { recursive: true });
  mkdirSync(join(scratch.path, "repo", ".jj"));
  mkdirSync(workspace);

  const run = Bun.spawnSync(
    [
      "node",
      "--permission",
      ...MODULE_GRANTS,
      `--allow-fs-read=${join(scratch.path, ".git")}`,
      "--input-type=module",
      "-e",
      ROOT_UNDER_NODE,
      FS_MODULE,
      workspace,
    ],
    { stdout: "pipe", stderr: "pipe" },
  );

  expect([run.exitCode, run.stderr.toString(), run.stdout.toString()]).toEqual([
    0,
    "",
    scratch.path,
  ]);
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

// The spelling is made as the kernel's mkdir makes it and resolved once it stands; what the call made comes back
// for a caller whose write is refused, each name, since Node's recursive mkdir reports only its first and
// `missing/../home` makes two. The plain spelling is the control; a name outside UTF-8 is refused with nothing
// left behind, the made name included.
for (const spelling of SPELLINGS) {
  test.skipIf(needsByteNames(spelling) && !BYTE_NAMES)(
    `madeDirectory under a directory spelled ${spelling} makes the home where the kernel reaches, names what it made, and unmade takes it back, or refuses a name outside UTF-8 leaving nothing`,
    () => {
      using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-made-"));
      const { spelled, physical, laid } = spelledDirectory(scratch.path, spelling);
      const home = `${spelled}/home`;

      if (typeof physical !== "string") {
        expect(() => madeDirectory(home, "a test makes it")).toThrow(
          "resolves to a name outside UTF-8",
        );
        expect(listed(scratch.path)).toEqual([...laid]);
        expect(listed(physical)).toEqual([]);
        return;
      }

      const made = madeDirectory(home, "a test makes it");

      expect(made.real).toBe(join(realpathSync.native(physical), "home"));
      expect(made.made.map(String)).toEqual([join(realpathSync.native(physical), "home")]);
      expect(listed(physical)).toEqual(["home"]);
      unmade(made.made);
      expect(listed(physical)).toEqual([]);
      expect(listed(scratch.path)).toEqual([...laid]);
    },
  );
}

// The inputs a review measured a predicting walk wrong on, each the kernel's answer here: "" is ENOENT; a dot, a
// separator or a name after a regular file is ENOTDIR; a name under a dangling link is ENOENT; a link into a name
// the same spelling makes is valid once it is made; a refusal takes back every made name, the one outside the
// first included.
test("madeDirectory answers as the kernel's mkdir does on the inputs a walk predicted wrong, and unmade takes back every name it made", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-made-"));
  const root = realpathSync.native(scratch.path);
  const file = join(root, "file");
  writeFileSync(file, "");
  symlinkSync(join(root, "new"), join(root, "alias"));
  symlinkSync(join(root, "nowhere"), join(root, "dangling"));

  expect(() => madeDirectory("", "a test makes it")).toThrow(
    expect.objectContaining({ code: "ENOENT" }),
  );
  for (const under of [`${file}/.`, `${file}/`, `${file}/sub`]) {
    expect(() => madeDirectory(under, "a test makes it")).toThrow(
      expect.objectContaining({ code: "ENOTDIR" }),
    );
  }
  expect(() => madeDirectory(`${root}/dangling/home`, "a test makes it")).toThrow(
    expect.objectContaining({ code: "ENOENT" }),
  );
  expect(listed(root)).toEqual(["alias", "dangling", "file"]);

  const linked = madeDirectory(`${root}/new/../alias/home`, "a test makes it");
  expect(linked.real).toBe(join(root, "new", "home"));
  expect(linked.made.map(String)).toEqual([`${root}/new`, `${root}/new/home`]);
  expect(listed(join(root, "new"))).toEqual(["home"]);
  unmade(linked.made);
  expect(listed(root)).toEqual(["alias", "dangling", "file"]);

  const climbed = madeDirectory(`${root}/missing/../home`, "a test makes it");
  expect(climbed.real).toBe(join(root, "home"));
  expect(climbed.made.map(String)).toEqual([`${root}/missing`, `${root}/home`]);
  expect(listed(root)).toEqual(["alias", "dangling", "file", "home", "missing"]);
  unmade(climbed.made);
  expect(listed(root)).toEqual(["alias", "dangling", "file"]);
});

// Each made directory comes back by its physical path, read right after its mkdir while the cwd that made it still
// applies, never by a spelling the undo reads against a later cwd: a relative home, or one through `/proc/self/cwd`,
// with the cwd moved before the undo would take back the new cwd's directory instead.
test("madeDirectory names a relative home it made by its physical path, so unmade after a cwd change takes back the right directory", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-made-"));
  const root = realpathSync.native(scratch.path);
  mkdirSync(join(root, "a"));
  mkdirSync(join(root, "b", "home", "keep"), { recursive: true });
  const before = process.cwd();
  process.chdir(join(root, "a"));
  try {
    const made = madeDirectory("missing/../home", "a test makes it");
    process.chdir(join(root, "b"));

    expect(made.real).toBe(join(root, "a", "home"));
    expect(made.made.map(String)).toEqual([`${root}/a/missing`, `${root}/a/home`]);
    unmade(made.made);
  } finally {
    process.chdir(before);
  }

  expect(listed(join(root, "a"))).toEqual([]);
  expect(listed(join(root, "b", "home"))).toEqual(["keep"]);
});

test.skipIf(!existsSync("/proc/self/cwd"))(
  "madeDirectory on a home through /proc/self/cwd takes back the directory it made, not the one the link names after the cwd moved",
  () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-made-"));
    const root = realpathSync.native(scratch.path);
    mkdirSync(join(root, "a"));
    mkdirSync(join(root, "b", "home", "keep"), { recursive: true });
    const before = process.cwd();
    process.chdir(join(root, "a"));
    try {
      const made = madeDirectory("/proc/self/cwd/home", "a test makes it");
      process.chdir(join(root, "b"));

      expect(made.real).toBe(join(root, "a", "home"));
      unmade(made.made);
    } finally {
      process.chdir(before);
    }

    expect(listed(join(root, "a"))).toEqual([]);
    expect(listed(join(root, "b", "home"))).toEqual(["keep"]);
  },
);

// Node caches `process.cwd()` on the first read after a chdir and keeps it across a rename of the cwd, so the case
// runs under node with the cache warmed; bun reads the cwd fresh and passes the defective form too.
const RENAMED_CWD_PROBE = `
  const [root] = process.argv.slice(1);
  const { madeDirectory, unmade } = await import(${JSON.stringify(resolve(import.meta.dir, "../../src/shared/fs.ts"))});
  const { mkdirSync, renameSync } = await import("node:fs");
  process.chdir(root + "/a");
  process.cwd();
  renameSync(root + "/a", root + "/b");
  mkdirSync(root + "/a/home/keep", { recursive: true });
  const made = madeDirectory("home", "a probe makes it");
  unmade(made.made);
  process.stdout.write(made.real);
`;

test("madeDirectory under node, its cwd cache warmed, then the cwd renamed: the home made is taken back from the renamed directory, the directory now at the old name untouched", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-made-"));
  const root = realpathSync.native(scratch.path);
  mkdirSync(join(root, "a"));

  const child = Bun.spawnSync(["node", "--input-type=module", "-e", RENAMED_CWD_PROBE, root], {
    stdout: "pipe",
    stderr: "pipe",
  });

  expect(child.stderr.toString()).toBe("");
  expect(child.exitCode).toBe(0);
  expect(child.stdout.toString()).toBe(join(root, "b", "home"));
  expect(listed(join(root, "b"))).toEqual([]);
  expect(listed(join(root, "a", "home"))).toEqual(["keep"]);
});

test.skipIf(!BYTE_NAMES)(
  "madeDirectory in a cwd named outside UTF-8 refuses the home by name and takes back the one it made there, the replacement-character sibling untouched",
  () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-made-"));
    const { spelled, physical } = spelledDirectory(scratch.path, "bytes through a link");
    const sibling = Buffer.from(physical).toString();
    mkdirSync(join(sibling, "home", "keep"), { recursive: true });
    const before = process.cwd();
    process.chdir(spelled);
    try {
      expect(() => madeDirectory("home", "a test makes it")).toThrow(
        "resolves to a name outside UTF-8",
      );
    } finally {
      process.chdir(before);
    }

    expect(listed(physical)).toEqual([]);
    expect(listed(join(sibling, "home"))).toEqual(["keep"]);
  },
);

// A directory refusing writes is the kernel's EACCES with nothing made; a process the mode does not stop makes it,
// so the case is skipped where the write is not denied.
const LOCKED = lockedDirectory();
afterAll(() => LOCKED[Symbol.dispose]());

test.skipIf(!LOCKED.denied)(
  "madeDirectory under a directory refusing writes is the kernel's EACCES with nothing made",
  () => {
    expect(() => madeDirectory(`${LOCKED.path}/missing/../../home`, "a test makes it")).toThrow(
      expect.objectContaining({ code: "EACCES" }),
    );
    expect(listed(LOCKED.root)).toEqual(["locked"]);
  },
);

// A workspace `to` claims is the kernel's directory where one stands at the spelling, a linked directory then `..`
// included, and the spelling where none does: a cwd of another machine, a regular file, a link to one, a name
// under a file. A name outside UTF-8 is refused by name. The plain spelling is the control.
for (const spelling of SPELLINGS) {
  test.skipIf(needsByteNames(spelling) && !BYTE_NAMES)(
    `claimedDirectory on a directory spelled ${spelling} is the kernel's directory, a spelling with no directory at it is kept, or a name outside UTF-8 refused`,
    () => {
      using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-claimed-"));
      const { spelled, physical } = spelledDirectory(scratch.path, spelling);

      if (typeof physical !== "string") {
        expect(() => claimedDirectory(spelled, "a test claims it")).toThrow(
          "resolves to a name outside UTF-8",
        );
        return;
      }

      const file = join(scratch.path, "file");
      writeFileSync(file, "");
      symlinkSync(file, join(scratch.path, "tofile"));

      expect(claimedDirectory(spelled, "a test claims it")).toBe(realpathSync.native(physical));
      for (const kept of [
        `${spelled}/elsewhere/`,
        file,
        join(scratch.path, "tofile"),
        `${file}/sub`,
      ]) {
        expect(claimedDirectory(kept, "a test claims it")).toBe(kept);
      }
      expect(listed(physical)).toEqual([]);
    },
  );
}

// SQLite in WAL mode keeps committed rows in the -wal until a checkpoint, so a copy of the database file alone
// reads as a store with no such table; the copy that carries the sidecars reads the rows.
test("copySqlite carries the -wal and -shm beside the file into a parent it makes, so uncheckpointed rows read from the copy, and refuses an occupied target", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-fs-sqlite-"));
  const source = join(scratch.path, "live.db");
  using writer = new DatabaseSync(source);
  writer.exec("PRAGMA journal_mode = WAL");
  writer.exec("CREATE TABLE rows (id INTEGER PRIMARY KEY)");
  writer.exec("INSERT INTO rows (id) VALUES (1), (2)");
  const copied = join(scratch.path, "copies", "deep", "live.db");
  const bare = join(scratch.path, "bare", "live.db");
  const taken = join(scratch.path, "taken", "live.db");
  mkdirSync(dirname(taken));
  writeFileSync(taken, "kept");

  copySqlite(source, copied);
  mkdirSync(dirname(bare), { recursive: true });
  copyFileSync(source, bare);

  expect(readdirSync(dirname(copied)).sort()).toEqual(["live.db", "live.db-shm", "live.db-wal"]);
  using reader = new DatabaseSync(copied, { readOnly: true });
  expect(reader.prepare("SELECT id FROM rows ORDER BY id").all()).toEqual([{ id: 1 }, { id: 2 }]);
  using bareReader = new DatabaseSync(bare, { readOnly: true });
  expect(() => bareReader.prepare("SELECT id FROM rows").all()).toThrow(/no such table/);
  expect(() => copySqlite(source, taken)).toThrow(/EEXIST/);
  expect(readFileSync(taken, "utf8")).toBe("kept");
});
