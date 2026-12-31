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
  rmSync,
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
  fencedView,
  freshDirectory,
  GIT_MARKER,
  HOST_VIEW,
  hasLastComponent,
  isDirectorySync,
  isFile,
  isFileSync,
  isMissing,
  isPresent,
  isStanding,
  linkHolders,
  madeDirectory,
  type RepositoryMarker,
  realInside,
  repositoryDirectories,
  repositoryRoot,
  resolvePath,
  unmade,
  type View,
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

// The kernel is the oracle for the host view too: resolvePath lands where realpath lands and stops with the code
// realpath fails with, over every row of the corpus (node refuses a NUL byte before the kernel sees it, EINVAL here).
test.each(ASKED)(
  "asked %j under the ws root, resolvePath over the host view answers as the kernel does",
  (asked) => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-place-test-"));
    const ws = corpus(scratch.path);
    const path = asked.replace("{root}", scratch.path).replace("{ws}", ws);
    const text = isAbsolute(path) ? path : `${ws}${sep}${path}`;
    let kernel = "";
    try {
      kernel = realpathSync.native(text);
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      kernel = code === "ERR_INVALID_ARG_VALUE" ? "EINVAL" : (code ?? "");
    }

    const placed = resolvePath(text, HOST_VIEW);
    const answer = isStanding(placed) ? placed.path : placed.kind;
    expect("code" in placed ? placed.code : answer).toBe(kernel);
  },
);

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

// The resolver's table, one row per geometry of a lookup across this host, the fence's fresh directories and the
// laid tree: where the fenced harness's lookup lands, and what stands there, each link read before it is followed
// and the walk ended at the first name it cannot take. The scratch trees are hand-laid; the claims sit under the
// scratch, their parent a directory, a link, nothing, or a directory closed to this user.
test("resolvePath places each geometry of a fenced lookup: the laid tree under the workspace, fresh directories at its ancestors, this host elsewhere, and a halt before a refused name", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-place-test-"));
  const real = realpathSync(scratch.path);
  const work = join(real, "work");
  const tree = join(real, "tree");
  const home = join(real, "home");
  const closed = join(real, "closed");
  const beside = join(real, "beside");
  const view = fencedView(work, tree);
  for (const directory of [
    join(work, "docs"),
    join(tree, "docs"),
    join(tree, ".cfg", "docs"),
    join(tree, "a"),
    join(tree, "b"),
    home,
    join(closed, "sub"),
    beside,
    join(real, "actual", "project"),
    join(real, "actual", "other"),
  ]) {
    mkdirSync(directory, { recursive: true });
  }
  writeFileSync(join(work, "docs", "prompt.md"), "host");
  writeFileSync(join(tree, "docs", "prompt.md"), "laid");
  writeFileSync(join(tree, "f"), "");
  writeFileSync(join(tree, "x"), "laid");
  writeFileSync(join(real, "own.md"), "");
  writeFileSync(join(real, "actual", "project", "x"), "host");
  // A link's text is spelled literally, never joined: a join would collapse the dots before the kernel sees them.
  const link = (at: string, target: string): string => {
    symlinkSync(target, at);
    return at;
  };
  const hostLink = (name: string, target: string) => ({
    path: join(real, name),
    layer: "host" as const,
    hostPath: join(real, name),
    target,
  });
  const laid = (under: string) => ({ layer: "laid" as const, hostPath: join(tree, under) });
  // The host directories a walk from the root enters down to `directory`, the root left out.
  const hostTrailOf = (directory: string) =>
    directory
      .split(sep)
      .slice(1)
      .map((_, index, names) => {
        const path = `${sep}${names.slice(0, index + 1).join(sep)}`;
        return { path, layer: "host" as const, hostPath: path };
      });

  // Spelled under the workspace: the laid tree's at the same place, a nested home's path included; a name the tree
  // lacks before a `..` ends the walk there, as the kernel's would.
  expect(resolvePath(join(work, "docs"), view)).toEqual({
    path: join(work, "docs"),
    ...laid("docs"),
    kind: "directory",
    links: [],
    passed: [
      ...hostTrailOf(real),
      { path: work, layer: "laid", hostPath: tree },
      { path: join(work, "docs"), ...laid("docs") },
    ],
    climbed: [],
    rest: [],
  });
  expect(resolvePath(join(work, ".cfg", "docs"), view)).toMatchObject({
    kind: "directory",
    ...laid(join(".cfg", "docs")),
  });
  expect(resolvePath(`${work}/gone/../docs`, view)).toMatchObject({
    kind: "missing",
    code: "ENOENT",
    path: join(work, "gone"),
    ...laid("gone"),
    rest: ["..", "docs"],
  });
  // Outside the workspace, reaching nothing of it: this host's, as it stands.
  expect(resolvePath(join(real, "elsewhere"), view)).toMatchObject({
    kind: "missing",
    layer: "host",
    hostPath: join(real, "elsewhere"),
  });
  expect(resolvePath(link(join(real, "aside"), join(real, "own.md")), view)).toMatchObject({
    path: join(real, "own.md"),
    layer: "host",
    hostPath: join(real, "own.md"),
    kind: "file",
    links: [hostLink("aside", join(real, "own.md"))],
    rest: [],
  });
  // A host link into the workspace, absolute or relative to the link's directory: the laid tree's at the place the
  // rest of the lookup names, the same with the claim gone from this host; the link's own target missing in the
  // tree dangles, where a child missing after a target the tree holds is a missing path.
  const into = link(join(real, "into"), join(work, "docs", "prompt.md"));
  expect(resolvePath(into, view)).toMatchObject({
    path: join(work, "docs", "prompt.md"),
    ...laid(join("docs", "prompt.md")),
    kind: "file",
    links: [hostLink("into", join(work, "docs", "prompt.md"))],
    rest: [],
  });
  expect(resolvePath(link(join(real, "rel"), join("work", "docs")), view)).toMatchObject({
    kind: "directory",
    ...laid("docs"),
  });
  const docsLink = link(join(real, "docs-link"), join(work, "docs"));
  expect(resolvePath(join(docsLink, "missing"), view)).toMatchObject({
    kind: "missing",
    code: "ENOENT",
    path: join(work, "docs", "missing"),
    ...laid(join("docs", "missing")),
  });
  const goneLink = link(join(real, "gone-link"), join(work, "gone"));
  expect(resolvePath(goneLink, view)).toMatchObject({
    kind: "dangling",
    code: "ENOENT",
    path: join(work, "gone"),
    ...laid("gone"),
    link: hostLink("gone-link", join(work, "gone")),
  });
  rmSync(work, { recursive: true });
  expect(resolvePath(into, view)).toMatchObject({
    kind: "file",
    ...laid(join("docs", "prompt.md")),
  });
  // A link reaching the tree through another link, whose own target the tree lacks: the outer link dangles, its
  // frame still open when the name is missing, where the same missing name on the path's own names is a missing
  // path; made in the tree, both stand.
  const mid = link(join(home, "mid"), join(work, "docs"));
  const outer = link(join(home, "outer"), join(mid, "gone"));
  const midLink = { path: mid, layer: "host" as const, hostPath: mid, target: join(work, "docs") };
  const outerLink = {
    path: outer,
    layer: "host" as const,
    hostPath: outer,
    target: join(mid, "gone"),
  };
  expect(resolvePath(outer, view)).toMatchObject({
    path: join(work, "docs", "gone"),
    ...laid(join("docs", "gone")),
    kind: "dangling",
    code: "ENOENT",
    link: outerLink,
    links: [outerLink, midLink],
    rest: [],
  });
  expect(resolvePath(join(mid, "gone"), view)).toMatchObject({
    kind: "missing",
    code: "ENOENT",
    path: join(work, "docs", "gone"),
    links: [midLink],
  });
  mkdirSync(join(tree, "docs", "gone"));
  expect(resolvePath(outer, view)).toMatchObject({
    kind: "directory",
    ...laid(join("docs", "gone")),
  });
  expect(resolvePath(join(mid, "gone"), view)).toMatchObject({ kind: "directory" });
  // A name missing before a `..` on a link's way ends the walk there, the link dangling, the `..` never taken;
  // with the directory made, the same link reaches the tree.
  const ref = link(join(home, "ref"), `${home}/missing/../../work/docs`);
  expect(resolvePath(ref, view)).toMatchObject({
    kind: "dangling",
    code: "ENOENT",
    path: join(home, "missing"),
    layer: "host",
    rest: ["..", "..", "work", "docs"],
  });
  mkdirSync(join(home, "missing"));
  expect(resolvePath(ref, view)).toMatchObject({ kind: "directory", ...laid("docs") });
  // A `.` or `..` after a link enters the workspace is walked in the tree, in view coordinates: `..` above the
  // workspace is its parent on this host; a name the tree lacks before a `..` ends the walk there.
  for (const [name, target] of [
    ["dot", `${work}/./docs`],
    ["dotdot", `${work}/../work/docs`],
    ["after", `${work}/docs/.`],
  ] as const) {
    expect(resolvePath(link(join(real, name), target), view)).toMatchObject({
      kind: "directory",
      ...laid("docs"),
    });
  }
  const missingDotdot = link(join(real, "missing-dotdot"), `${work}/missing/../docs`);
  expect(resolvePath(missingDotdot, view)).toMatchObject({
    kind: "dangling",
    code: "ENOENT",
    path: join(work, "missing"),
    ...laid("missing"),
    rest: ["..", "docs"],
  });
  mkdirSync(join(tree, "missing"));
  expect(resolvePath(missingDotdot, view)).toMatchObject({ kind: "directory", ...laid("docs") });
  const climbing = link(join(real, "climbing"), `${work}/docs/../../beside`);
  expect(resolvePath(climbing, view)).toMatchObject({
    kind: "directory",
    path: beside,
    layer: "host",
    hostPath: beside,
  });
  // A link inside the laid tree is read as the placement lays it, its target walked on this host from the link's
  // own directory: one reaching into the tree is the same link, spelled to its target's place in the view; one
  // reaching outside, by an absolute text or by climbing out of the workspace, is the copy of what it reaches, a
  // file or a directory laid at the link's place (its parent the link's directory, in the view); one reaching
  // nothing is nothing laid, where this host has a dangling link.
  link(join(tree, "a", "l"), join("..", "b"));
  link(join(tree, "abs"), join(real, "own.md"));
  link(join(tree, "up"), join("..", "beside"));
  link(join(tree, "nowhere"), "missing-target");
  const viaLink = resolvePath(join(work, "a", "l"), view);
  expect(viaLink).toMatchObject({
    path: join(work, "b"),
    ...laid("b"),
    kind: "directory",
    links: [{ path: join(work, "a", "l"), ...laid(join("a", "l")), target: join(work, "b") }],
    rest: [],
  });
  // The directories entered, in order: down to the link, then down again from the root for its absolute target.
  const down = [...hostTrailOf(real).map((place) => place.path), work];
  expect(viaLink.passed.map((place) => place.path)).toEqual([
    ...down,
    join(work, "a"),
    ...down,
    join(work, "b"),
  ]);
  expect(resolvePath(join(work, "abs"), view)).toMatchObject({
    kind: "file",
    path: join(work, "abs"),
    layer: "laid",
    hostPath: join(real, "own.md"),
  });
  expect(resolvePath(join(work, "up"), view)).toMatchObject({
    kind: "directory",
    path: join(work, "up"),
    layer: "laid",
    hostPath: beside,
  });
  // Spelled literally: a join would collapse the `..` before the walk sees it.
  expect(resolvePath(`${work}/up/..`, view)).toMatchObject({
    kind: "directory",
    path: work,
    climbed: [{ path: join(work, "up"), layer: "laid", hostPath: beside }],
  });
  expect(resolvePath(join(work, "nowhere"), view)).toMatchObject({
    kind: "missing",
    code: "ENOENT",
    path: join(work, "nowhere"),
    ...laid("nowhere"),
  });
  expect(() => realpathSync.native(join(tree, "nowhere"))).toThrow(
    expect.objectContaining({ code: "ENOENT" }),
  );
  rmSync(beside, { recursive: true });
  expect(resolvePath(climbing, view)).toMatchObject({
    kind: "dangling",
    path: beside,
    layer: "host",
  });
  expect(resolvePath(join(work, "up"), view)).toMatchObject({ kind: "missing", layer: "laid" });
  // The placement's walk of a link in the tree counts every hop toward the kernel's limit, and lays nothing for a
  // link the kernel refuses (a chain of 41) or one reaching what is never laid (a fifo); a chain of 40 is laid.
  link(join(tree, "hop-1"), "f");
  for (let length = 2; length <= 41; length += 1) {
    link(join(tree, `hop-${length}`), `hop-${length - 1}`);
  }
  expect(realpathSync.native(join(tree, "hop-40"))).toBe(join(tree, "f"));
  expect(() => realpathSync.native(join(tree, "hop-41"))).toThrow(
    expect.objectContaining({ code: "ELOOP" }),
  );
  expect(resolvePath(join(work, "hop-40"), view)).toMatchObject({ kind: "file", ...laid("f") });
  expect(resolvePath(join(work, "hop-41"), view)).toMatchObject({
    kind: "missing",
    path: join(work, "hop-41"),
    ...laid("hop-41"),
  });
  const pipe = join(real, "pipe");
  expect(Bun.spawnSync(["mkfifo", pipe]).exitCode).toBe(0);
  expect(statSync(pipe).isFIFO()).toBe(true);
  link(join(tree, "to-pipe"), pipe);
  expect(resolvePath(join(work, "to-pipe"), view)).toMatchObject({
    kind: "missing",
    layer: "laid",
  });
  expect(resolvePath(pipe, HOST_VIEW)).toMatchObject({ kind: "file", layer: "host" });
  // A trailing separator asks a directory of what stands before it, in the walk itself: over a file in the tree it
  // is the kernel's ENOTDIR (a link dangling, a path missing); over a directory it is that directory.
  expect(resolvePath(link(join(real, "file-slash"), `${join(work, "f")}/`), view)).toMatchObject({
    kind: "dangling",
    code: "ENOTDIR",
    path: join(work, "f"),
    ...laid("f"),
    rest: [""],
  });
  expect(resolvePath(`${join(work, "f")}/`, view)).toMatchObject({
    kind: "missing",
    code: "ENOTDIR",
    path: join(work, "f"),
  });
  expect(resolvePath(link(join(real, "dir-slash"), `${join(work, "docs")}/`), view)).toMatchObject({
    kind: "directory",
    ...laid("docs"),
  });
  // The caller's halt ends the walk before the name under a refused path is read, wherever the walk meets it: on
  // the path's own names, or on the target of a link in the tree reached through a trailing separator; the closed
  // directory stands in for a tree the reader must never look up, the unhalted walk meeting its refusal.
  expect(
    resolvePath(link(join(real, "net-link"), "/net/srv"), view, (path) => within("/net", path)),
  ).toMatchObject({
    path: "/net",
    kind: "halted",
    links: [hostLink("net-link", "/net/srv")],
    rest: ["srv"],
  });
  link(join(tree, "link"), join(closed, "sub"));
  const slashed = link(join(real, "slashed"), `${join(work, "link")}/`);
  const underClosed = (path: string): boolean => within(closed, path);
  chmodSync(closed, 0o000);
  try {
    expect(resolvePath(slashed, view, underClosed)).toMatchObject({
      kind: "halted",
      path: closed,
      rest: ["sub", ""],
    });
    let denied = false;
    try {
      resolvePath(slashed, view);
    } catch (error) {
      denied = (error as NodeJS.ErrnoException).code === "EACCES";
    }
    if (!denied)
      console.log("skip: this process reads through a mode-000 directory, so no walk is refused");
    // The claim's parent closed to this user: the fence makes a fresh directory there, so the claim is the laid
    // tree's, never looked up on this host, a link into it is read from the tree, and a sibling under the closed
    // directory is missing in the fresh one, where this host refuses the lookup; a user the mode does not stop has
    // the host's directory there, its siblings the host's.
    const shut = fencedView(join(closed, "work"), tree);
    const intoClosed = link(join(real, "into-closed"), join(closed, "work", "docs", "prompt.md"));
    expect(resolvePath(intoClosed, shut)).toMatchObject({
      kind: "file",
      path: join(closed, "work", "docs", "prompt.md"),
      ...laid(join("docs", "prompt.md")),
    });
    expect(resolvePath(join(closed, "work"), shut)).toMatchObject({
      kind: "directory",
      layer: "laid",
      hostPath: tree,
    });
    expect(resolvePath(closed, shut)).toMatchObject({
      kind: "directory",
      layer: denied ? "fresh" : "host",
    });
    expect(resolvePath(join(closed, "other"), shut)).toMatchObject({
      kind: "missing",
      path: join(closed, "other"),
      layer: denied ? "fresh" : "host",
    });
    // A `.` or `..` is a lookup in the directory it follows, which the kernel refuses where this user may not
    // search it, on the path's own names and in a link's text alike; a trailing separator alone asks a directory
    // of it and is refused by nothing. Spelled literally: a join would collapse the dots before the walk sees them.
    const dotted = link(join(real, "closed-dotted"), `${closed}/../sub-of-real`);
    if (denied) {
      for (const text of [`${closed}/.`, `${closed}/..`, dotted]) {
        expect(() => realpathSync.native(text)).toThrow(
          expect.objectContaining({ code: "EACCES" }),
        );
        expect(() => resolvePath(text, HOST_VIEW)).toThrow(
          expect.objectContaining({ code: "EACCES" }),
        );
      }
    }
    expect(resolvePath(`${closed}/`, HOST_VIEW)).toMatchObject({ kind: "directory", path: closed });
  } finally {
    chmodSync(closed, 0o700);
  }
  expect(resolvePath(`${closed}/..`, HOST_VIEW)).toMatchObject({ kind: "directory", path: real });
  expect(resolvePath(slashed, view)).toMatchObject({
    kind: "directory",
    path: join(work, "link"),
    layer: "laid",
    hostPath: join(closed, "sub"),
  });
  // A host link at an ancestor of the claim (a session directory linked to its real place): inside the fence a
  // fresh directory stands there, holding the claim's next name alone, so a lookup through it reaches the laid
  // tree, never the host's place behind the link, and a sibling under it is missing in the fresh directory, where
  // this host would find it behind the link.
  const session = link(join(real, "session"), join(real, "actual"));
  const above = fencedView(join(session, "project"), tree);
  expect(
    resolvePath(link(join(real, "via-session"), join(session, "project", "x")), above),
  ).toMatchObject({
    kind: "file",
    path: join(session, "project", "x"),
    ...laid("x"),
  });
  expect(resolvePath(session, above)).toMatchObject({
    path: session,
    layer: "fresh",
    kind: "directory",
    links: [],
    rest: [],
  });
  expect(resolvePath(join(session, "other", "missing"), above)).toMatchObject({
    path: join(session, "other"),
    layer: "fresh",
    kind: "missing",
    code: "ENOENT",
    links: [],
    rest: ["missing"],
  });
  expect(realpathSync.native(join(session, "other"))).toBe(join(real, "actual", "other"));
  expect(resolvePath(join(real, "actual", "project", "x"), above)).toMatchObject({
    kind: "file",
    layer: "host",
    hostPath: join(real, "actual", "project", "x"),
  });
  // The claim's ancestor absent from this host: a fresh directory stands there too, the claim the laid tree's.
  const unplaced = fencedView(join(real, "gone-parent", "project"), tree);
  expect(
    resolvePath(link(join(real, "into-gone"), join(real, "gone-parent", "project", "x")), unplaced),
  ).toMatchObject({ kind: "file", ...laid("x") });
  expect(resolvePath(join(real, "gone-parent"), unplaced)).toMatchObject({
    kind: "directory",
    layer: "fresh",
  });
  expect(resolvePath(join(real, "gone-parent", "project"), unplaced)).toMatchObject({
    kind: "directory",
    layer: "laid",
    hostPath: tree,
  });
  // What the kernel never opens: a loop of links past its hop limit, a name too long for it.
  link(join(real, "loop-a"), join(real, "loop-b"));
  link(join(real, "loop-b"), join(real, "loop-a"));
  expect(resolvePath(join(real, "loop-a"), view)).toMatchObject({
    kind: "unopenable",
    code: "ELOOP",
  });
  expect(resolvePath(join(real, "n".repeat(300)), view)).toMatchObject({
    kind: "unopenable",
    code: "ENAMETOOLONG",
  });
});

// The kernel refuses a pathname as long as its limit before it reads a name, however the names are spelled: a
// walk that split the names first would read each short prefix and resolve what the kernel refuses.
test.each([
  ["/", 4095, "file"],
  ["/", 4096, "unopenable"],
  ["//", 4096, "unopenable"],
  ["/./", 4096, "unopenable"],
  ["/../d/", 4096, "unopenable"],
] as const)(
  "a pathname padded with %j to %i bytes resolves as the kernel does: %s",
  (filler, length, kind) => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-place-test-"));
    const real = realpathSync(scratch.path);
    const head = join(real, "d");
    mkdirSync(head);
    writeFileSync(join(head, "f"), "");
    // The filler repeated to the length, then separators to the exact count, and the name last.
    const room = length - head.length - "/f".length;
    const padding = `${filler.repeat(Math.floor(room / filler.length))}${"/".repeat(room % filler.length)}`;
    const spelled = `${head}${padding}/f`;
    expect(spelled.length).toBe(length);
    let kernel: string;
    try {
      kernel = realpathSync.native(spelled);
    } catch (error) {
      kernel = (error as NodeJS.ErrnoException).code ?? "";
    }

    const placed = resolvePath(spelled, HOST_VIEW);
    expect(placed.kind).toBe(kind);
    const answer = isStanding(placed) ? placed.path : placed.kind;
    expect("code" in placed ? placed.code : answer).toBe(kernel);
  },
);

// A link's text is bytes the kernel follows as they are; a text outside UTF-8 has no path string, so the walk names
// it as what it cannot open rather than read a lossy twin (the kernel resolves it, the control).
test.skipIf(!BYTE_NAMES)(
  "a link whose text is outside UTF-8 is a name no walk opens, where the kernel follows its bytes",
  () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-place-test-"));
    const real = realpathSync(scratch.path);
    const target = Buffer.concat([
      Buffer.from(`${real}/`),
      Buffer.from([0xff]),
      Buffer.from("-file"),
    ]);
    writeFileSync(target, "");
    symlinkSync(target, join(real, "to-bytes"));
    expect(realpathSync.native(join(real, "to-bytes"), { encoding: "buffer" }).equals(target)).toBe(
      true,
    );
    expect(resolvePath(join(real, "to-bytes"), HOST_VIEW)).toMatchObject({
      kind: "unopenable",
      code: "EILSEQ",
      path: join(real, "to-bytes"),
    });
  },
);

// A link with no text, which Linux never makes but a view may hold, dangles: the name is the link's own, its frame
// open when nothing stands to follow.
test("a link with no text dangles, attributed to itself", () => {
  const empty: View = {
    root: { path: sep, layer: "host", hostPath: sep },
    entry: (_parent, path) =>
      path === "/empty"
        ? { path, layer: "host", hostPath: path, kind: "symlink", target: "" }
        : { path, layer: "host", hostPath: path, kind: "missing" },
  };

  expect(resolvePath("/empty", empty)).toMatchObject({
    kind: "dangling",
    code: "ENOENT",
    path: "/empty",
    link: { path: "/empty", target: "" },
    rest: [],
  });
  expect(resolvePath("/empty/under", empty)).toMatchObject({ kind: "dangling", rest: ["under"] });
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
