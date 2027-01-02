// The kernel is the oracle for where a path lands: over a corpus of links, dots, and slashes, realInside must agree
// with realpath or a create, and be nothing where the kernel refuses a name; resolvePath over the host view must
// answer as realpath does, and over a fenced view as the fence's kernel would, each geometry a row with its control.
import { expect, setDefaultTimeout, test } from "bun:test";
import {
  chmodSync,
  closeSync,
  mkdirSync,
  mkdtempDisposableSync,
  openSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, sep } from "node:path";
import { boundContexts } from "@zenfs/core/context.js";
import { caches } from "@zenfs/core/vfs/vcache.js";
import {
  fencedView,
  HOST_VIEW,
  isStanding,
  linkHolders,
  namesIn,
  realInside,
  resolvePath,
} from "../../../../src/harnesses/contract/view/resolve.ts";
import { within } from "../../../../src/shared/paths.ts";
import { CHILD_CAP } from "../../../helpers/host/constants.ts";

setDefaultTimeout(CHILD_CAP);

// A halt that refuses the root stops the walk before any name, at the root, which zenfs meets as it binds the
// context; and a resolution, ended or halted there, leaves nothing of zenfs's behind: no bound context, no cache
// of a backend.
test("a halt at the root halts before any name, and a resolution leaves no context or cache behind", () => {
  const before = [boundContexts.size, caches.size];

  expect(resolvePath("/tmp", HOST_VIEW, () => true)).toMatchObject({
    kind: "halted",
    path: "/",
    rest: ["tmp"],
  });
  expect(resolvePath("/tmp", HOST_VIEW)).toMatchObject({ kind: "directory", path: "/tmp" });
  expect([boundContexts.size, caches.size]).toEqual(before);
  // zenfs's entry's own global was never hung on globalThis: the module imports zenfs by its modules' paths.
  expect(Object.hasOwn(globalThis, "__zenfs__")).toBe(false);
});

// A `..` departs from every link that landed the walk in the directory it leaves, whenever it landed there: after
// a `.`, after a detour into a child and back, and from a link whose text ended in another link, which landed
// wherever that one led.
test("a dot-dot departs from each link that landed the walk in the directory it leaves, after a dot or a detour", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-place-test-"));
  const real = realpathSync(scratch.path);
  const target = join(real, "deep", "target");
  mkdirSync(join(target, "child"), { recursive: true });
  writeFileSync(join(real, "deep", "marker"), "");
  symlinkSync(target, join(real, "mid"));
  const departedOf = (spelled: string): string[] => {
    const placed = resolvePath(spelled, HOST_VIEW);
    expect(placed).toMatchObject({ kind: "file", path: join(real, "deep", "marker") });
    expect(realpathSync.native(spelled)).toBe(join(real, "deep", "marker"));

    return placed.departed.map((link) => link.path);
  };

  expect(departedOf(`${real}/mid/../marker`)).toEqual([join(real, "mid")]);
  expect(departedOf(`${real}/mid/./../marker`)).toEqual([join(real, "mid")]);
  expect(departedOf(`${real}/mid/child/../../marker`)).toEqual([join(real, "mid")]);
  // A climb on the path's own names before the link is followed departs from nothing.
  expect(
    resolvePath(`${real}/deep/target/../../mid/child`, HOST_VIEW).departed.map((link) => link.path),
  ).toEqual([]);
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

// An absolute spelling outside a root whose link leads into it is placed by realInside as the kernel places it.
// The kernel refuses a `..` out of a directory this user cannot search before it reads anything after it:
// `closed1/../closed2/x` is EACCES at `closed1`, with or without a halt under `closed2`; a name under a closed
// directory is refused with this host's own error, its words and syscall kept where zenfs rewrites them.
test("a link into the root from outside, and a dot-dot out of a closed directory answer as the kernel does", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-place-test-"));
  const real = realpathSync(scratch.path);
  const ws = join(real, "ws");
  mkdirSync(ws);
  writeFileSync(join(ws, "regular.txt"), "");
  symlinkSync(join(ws, "regular.txt"), join(real, "outer-link"));
  expect(realInside(ws, join(real, "outer-link"))).toBe(join(ws, "regular.txt"));

  const closed1 = join(real, "closed1");
  const closed2 = join(real, "closed2");
  mkdirSync(closed1);
  mkdirSync(join(closed2, "x"), { recursive: true });
  chmodSync(closed1, 0o000);
  chmodSync(closed2, 0o000);
  try {
    let denied = false;
    try {
      statSync(join(closed2, "x"));
    } catch (error) {
      denied = (error as NodeJS.ErrnoException).code === "EACCES";
    }
    if (denied) {
      // The kernel's error names the spelling whole; the walk's names the directory it refused.
      const refusedAtFirst = expect.objectContaining({ code: "EACCES", path: closed1 });
      expect(() => realpathSync.native(`${closed1}/../closed2/x`)).toThrow(
        expect.objectContaining({ code: "EACCES" }),
      );
      expect(() => resolvePath(`${closed1}/../closed2/x`, HOST_VIEW)).toThrow(refusedAtFirst);
      expect(() =>
        resolvePath(`${closed1}/../closed2/x`, HOST_VIEW, (path) => within(closed2, path)),
      ).toThrow(refusedAtFirst);
      expect(() => resolvePath(join(closed2, "x"), HOST_VIEW)).toThrow(
        expect.objectContaining({ code: "EACCES", syscall: "lstat", path: join(closed2, "x") }),
      );
    } else {
      console.log("skip: this process reads through a mode-000 directory, so no walk is refused");
    }
  } finally {
    chmodSync(closed1, 0o700);
    chmodSync(closed2, 0o700);
  }
});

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

// The tree stands at its own path inside the fence too (the lower's read-only bind, the rebound root holding the
// sandbox's own tree), so a link in it back to its own host path resolves there even under a fresh entry, where this
// host's directories otherwise stand nowhere (its input: a checkout's `.agents -> <checkout>/config`, the checkout
// and the claim under one entry); a tree that holds the claim has no place of its own, so its file is missing at its
// host path under the fresh entry and stands through the claim alone.
test("a link in the tree back to the tree's own host path resolves there under a fresh entry, as the fence binds the tree at its path", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-place-test-"));
  const real = realpathSync(scratch.path);
  const tree = join(real, "checkout");
  const work = join(real, "work");
  const rule = join(tree, "config", "rule.md");
  mkdirSync(join(tree, "config"), { recursive: true });
  writeFileSync(rule, "rule");
  symlinkSync(join(tree, "config"), join(tree, ".agents"));
  const entry = `${sep}${real.split(sep)[1] ?? ""}`;
  const view = fencedView(work, tree, [], entry);

  expect(resolvePath(join(work, ".agents", "rule.md"), view)).toMatchObject({
    kind: "file",
    layer: "host",
    path: rule,
    hostPath: rule,
  });
  expect(namesIn(real, view)?.sort()).toEqual(["checkout", "work"]);
  const nested = join(tree, "sub");
  const under = fencedView(nested, tree, [], entry);
  expect(resolvePath(rule, under)).toMatchObject({ kind: "missing" });
  expect(resolvePath(join(nested, "config", "rule.md"), under)).toMatchObject({
    kind: "file",
    hostPath: rule,
  });
});

// A listing inside the fence holds the layer's own entries and the next name toward each mount below: a fresh
// directory the claim's next name alone, a host-backed ancestor its own entries with the fresh entry's name beside
// them, the tree's root its own entries; nothing where no directory stands. A home laid apart under the claim is
// this host's at its own path, listed among the claim's names and read there, where the same view without it
// shows the tree's; one at the claim or outside it changes nothing.
test("namesIn lists a directory as the fence shows it, and a home laid apart under the claim is this host's there", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-place-test-"));
  const real = realpathSync(scratch.path);
  const tree = join(real, "tree");
  const claim = join(real, "gone", "deep", "work");
  mkdirSync(join(tree, "a"), { recursive: true });
  mkdirSync(join(tree, "b"), { recursive: true });
  mkdirSync(join(real, "sibling"), { recursive: true });
  writeFileSync(join(tree, "f"), "");
  const view = fencedView(claim, tree);

  expect(namesIn(real, view)?.sort()).toEqual(["gone", "sibling", "tree"]);
  expect(() => statSync(join(real, "gone"))).toThrow();
  expect(namesIn(join(real, "gone"), view)).toEqual(["deep"]);
  expect(namesIn(join(real, "gone", "deep"), view)).toEqual(["work"]);
  expect(namesIn(claim, view)?.sort()).toEqual(["a", "b", "f"]);
  expect(namesIn(join(claim, "f"), view)).toBeUndefined();
  expect(namesIn(join(claim, "missing"), view)).toBeUndefined();
  expect(namesIn(join(real, "gone", "other"), view)).toBeUndefined();

  const work = join(real, "work");
  const home = join(work, "home");
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, "x"), "host");
  writeFileSync(join(work, "hostonly"), "");
  const apart = fencedView(work, tree, [home]);
  expect(namesIn(work, apart)?.sort()).toEqual(["a", "b", "f", "home"]);
  expect(namesIn(home, apart)).toEqual(["x"]);
  expect(resolvePath(join(home, "x"), apart)).toMatchObject({
    kind: "file",
    layer: "host",
    hostPath: join(home, "x"),
  });
  expect(resolvePath(join(work, "f"), apart)).toMatchObject({
    kind: "file",
    layer: "tree",
    hostPath: join(tree, "f"),
  });
  expect(resolvePath(join(home, "x"), fencedView(work, tree))).toMatchObject({
    kind: "missing",
    layer: "tree",
  });
  expect(namesIn(work, fencedView(work, tree, [work, real]))?.sort()).toEqual(["a", "b", "f"]);
  // A home apart that stands nowhere on this host is no mount; one below a directory the tree lacks reaches through
  // a fresh chain, and below one the tree holds, the tree's entries stand beside it.
  expect(namesIn(work, fencedView(work, tree, [join(work, "ghost")]))?.sort()).toEqual([
    "a",
    "b",
    "f",
  ]);
  const deep = join(work, "people", "alex");
  mkdirSync(deep, { recursive: true });
  writeFileSync(join(deep, "y"), "host");
  const below = fencedView(work, tree, [deep]);
  expect(namesIn(work, below)?.sort()).toEqual(["a", "b", "f", "people"]);
  expect(namesIn(join(work, "people"), below)).toEqual(["alex"]);
  expect(resolvePath(join(deep, "y"), below)).toMatchObject({
    kind: "file",
    layer: "host",
    hostPath: join(deep, "y"),
  });
  expect(resolvePath(join(work, "people", "other"), below)).toMatchObject({ kind: "missing" });
  mkdirSync(join(tree, "people", "other"), { recursive: true });
  expect(namesIn(join(work, "people"), fencedView(work, tree, [deep]))?.sort()).toEqual([
    "alex",
    "other",
  ]);
  // Two homes under one directory the tree lacks share its fresh chain, and a home under another is that one's.
  const other = join(work, "homes", "b", "user");
  const inner = join(deep, "sub", "inner");
  for (const directory of [join(work, "homes", "a", "home"), other, inner]) {
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, "z"), "host");
  }
  const shared = fencedView(work, tree, [join(work, "homes", "a", "home"), other, deep, inner]);
  expect(namesIn(join(work, "homes"), shared)?.sort()).toEqual(["a", "b"]);
  for (const file of [join(work, "homes", "a", "home", "z"), join(other, "z"), join(inner, "z")]) {
    expect(resolvePath(file, shared), file).toMatchObject({
      kind: "file",
      layer: "host",
      hostPath: file,
    });
  }
  expect(namesIn(join(deep, "sub"), shared)).toEqual(["inner"]);
  // A home apart that is itself a link is its real directory there, never followed into the tree.
  mkdirSync(join(work, "real-home"), { recursive: true });
  writeFileSync(join(work, "real-home", "w"), "host");
  mkdirSync(join(tree, "real-home"), { recursive: true });
  writeFileSync(join(tree, "real-home", "w"), "laid");
  symlinkSync("real-home", join(work, "link-home"));
  expect(
    resolvePath(join(work, "link-home", "w"), fencedView(work, tree, [join(work, "link-home")])),
  ).toMatchObject({
    kind: "file",
    layer: "host",
    hostPath: join(work, "real-home", "w"),
  });
  // The tree's layer names a link by its own name, unfollowed, and its lookup walks the link's text as the kernel
  // does inside the fence: a dangling link dangles, one to a device reaches the device on this host, one to a
  // regular file reaches the file.
  writeFileSync(join(tree, "real.md"), "");
  symlinkSync("missing", join(tree, "dangling"));
  symlinkSync("/dev/null", join(tree, "dev"));
  symlinkSync("real.md", join(tree, "linked.md"));
  expect(namesIn(claim, view)?.sort()).toEqual([
    "a",
    "b",
    "dangling",
    "dev",
    "f",
    "linked.md",
    "people",
    "real-home",
    "real.md",
  ]);
  expect(resolvePath(join(claim, "dangling"), view)).toMatchObject({
    kind: "dangling",
    code: "ENOENT",
  });
  expect(resolvePath(join(claim, "dev"), view)).toMatchObject({
    kind: "file",
    layer: "host",
    hostPath: "/dev/null",
  });
  expect(resolvePath(join(claim, "linked.md"), view)).toMatchObject({
    kind: "file",
    hostPath: join(tree, "real.md"),
  });
});

// The entry the fence remakes for a claimed run: under it this host's directories stand nowhere but the claim's
// chain, the claim and a home apart, a listing of the chain holding the next names alone, and a link from outside
// into it dangles as it does inside the fence; without the entry the same directories are this host's, the plan's
// own reading.
test("a fresh entry hides this host's directories under it but the claim's chain, the claim and a home apart, a link from outside into it dangling", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-place-test-"));
  const real = realpathSync(scratch.path);
  const entry = join(real, "entry");
  const claim = join(entry, "team", "work");
  const tree = join(real, "tree");
  const home = join(entry, "homes", "alex");
  mkdirSync(join(entry, "team", "sibling"), { recursive: true });
  mkdirSync(home, { recursive: true });
  mkdirSync(tree, { recursive: true });
  writeFileSync(join(entry, "team", "sibling", "AGENTS.md"), "");
  writeFileSync(join(home, "h"), "");
  writeFileSync(join(tree, "f"), "");
  symlinkSync(join(entry, "team", "sibling"), join(real, "outside"));
  const view = fencedView(claim, tree, [home], entry);

  expect(resolvePath(join(entry, "team", "sibling", "AGENTS.md"), view)).toMatchObject({
    kind: "missing",
    layer: "fresh",
  });
  expect(resolvePath(join(real, "outside", "AGENTS.md"), view)).toMatchObject({ kind: "dangling" });
  expect(namesIn(join(entry, "team"), view)).toEqual(["work"]);
  expect(namesIn(entry, view)?.sort()).toEqual(["homes", "team"]);
  expect(resolvePath(join(entry, "team"), view)).toMatchObject({
    kind: "directory",
    layer: "fresh",
  });
  expect(resolvePath(join(claim, "f"), view)).toMatchObject({ kind: "file", layer: "tree" });
  expect(resolvePath(join(home, "h"), view)).toMatchObject({ kind: "file", layer: "host" });
  expect(
    resolvePath(join(entry, "team", "sibling", "AGENTS.md"), fencedView(claim, tree)),
  ).toMatchObject({
    kind: "file",
    layer: "host",
  });
  // A home above the claim is no mount: the claim's chain stays fresh, this host's directory there (a marker
  // included) standing nowhere, and the claim itself the tree's.
  const above = join(entry, "homes", "chris");
  const under = join(above, "projects", "work");
  mkdirSync(join(above, "projects", ".git"), { recursive: true });
  const inside = fencedView(under, tree, [above], entry);
  expect(resolvePath(join(under, "f"), inside)).toMatchObject({ kind: "file", layer: "tree" });
  expect(resolvePath(join(above, "projects"), inside)).toMatchObject({
    kind: "directory",
    layer: "fresh",
  });
  expect(resolvePath(join(above, "projects", ".git"), inside)).toMatchObject({ kind: "missing" });
  expect(namesIn(above, inside)).toEqual(["projects"]);
  // The root is no entry to remake, and an entry under a directory this host lacks starts the chain above itself.
  expect(resolvePath(join(claim, "f"), fencedView(claim, tree, [], sep))).toMatchObject({
    kind: "file",
    layer: "tree",
  });
  const gone = join(real, "gone", "entry", "work");
  expect(
    resolvePath(join(gone, "f"), fencedView(gone, tree, [], join(real, "gone", "entry"))),
  ).toMatchObject({
    kind: "file",
    layer: "tree",
  });
  expect(
    namesIn(join(real, "gone"), fencedView(gone, tree, [], join(real, "gone", "entry"))),
  ).toEqual(["entry"]);
});

// The resolver's table, one row per geometry of a lookup across this host, the fence's fresh directories and the
// tree shown at the claim: where the fenced harness's lookup lands, and what stands there, each link read before it
// is followed and the walk ended at the first name it cannot take. The scratch trees are hand-laid; the claims sit
// under the scratch, their parent a directory, a link, nothing, or a directory closed to this user.
test("resolvePath places each geometry of a fenced lookup: the tree under the workspace, fresh directories at its ancestors, this host elsewhere, and a halt before a refused name", () => {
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
  writeFileSync(join(tree, "docs", "prompt.md"), "tree");
  writeFileSync(join(tree, "f"), "");
  writeFileSync(join(tree, "x"), "tree");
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
  const shown = (under: string) => ({ layer: "tree" as const, hostPath: join(tree, under) });
  // The host directories a walk from the root enters down to `directory`, the root left out.
  const hostTrailOf = (directory: string) =>
    directory
      .split(sep)
      .slice(1)
      .map((_, index, names) => {
        const path = `${sep}${names.slice(0, index + 1).join(sep)}`;
        return { path, layer: "host" as const, hostPath: path };
      });

  // Spelled under the workspace: the tree's at the same place, a nested home's path included; a name the tree
  // lacks before a `..` ends the walk there, as the kernel's would.
  expect(resolvePath(join(work, "docs"), view)).toEqual({
    path: join(work, "docs"),
    ...shown("docs"),
    kind: "directory",
    links: [],
    passed: [
      ...hostTrailOf(real),
      { path: work, layer: "tree", hostPath: tree },
      { path: join(work, "docs"), ...shown("docs") },
    ],
    departed: [],
    rest: [],
  });
  expect(resolvePath(join(work, ".cfg", "docs"), view)).toMatchObject({
    kind: "directory",
    ...shown(join(".cfg", "docs")),
  });
  expect(resolvePath(`${work}/gone/../docs`, view)).toMatchObject({
    kind: "missing",
    code: "ENOENT",
    path: join(work, "gone"),
    ...shown("gone"),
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
  // A host link into the workspace, absolute or relative to the link's directory: the tree's at the place the
  // rest of the lookup names, the same with the claim gone from this host; the link's own target missing in the
  // tree dangles, where a child missing after a target the tree holds is a missing path.
  const into = link(join(real, "into"), join(work, "docs", "prompt.md"));
  expect(resolvePath(into, view)).toMatchObject({
    path: join(work, "docs", "prompt.md"),
    ...shown(join("docs", "prompt.md")),
    kind: "file",
    links: [hostLink("into", join(work, "docs", "prompt.md"))],
    rest: [],
  });
  expect(resolvePath(link(join(real, "rel"), join("work", "docs")), view)).toMatchObject({
    kind: "directory",
    ...shown("docs"),
  });
  const docsLink = link(join(real, "docs-link"), join(work, "docs"));
  expect(resolvePath(join(docsLink, "missing"), view)).toMatchObject({
    kind: "missing",
    code: "ENOENT",
    path: join(work, "docs", "missing"),
    ...shown(join("docs", "missing")),
  });
  const goneLink = link(join(real, "gone-link"), join(work, "gone"));
  expect(resolvePath(goneLink, view)).toMatchObject({
    kind: "dangling",
    code: "ENOENT",
    path: join(work, "gone"),
    ...shown("gone"),
    link: hostLink("gone-link", join(work, "gone")),
  });
  rmSync(work, { recursive: true });
  expect(resolvePath(into, view)).toMatchObject({
    kind: "file",
    ...shown(join("docs", "prompt.md")),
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
    ...shown(join("docs", "gone")),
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
    ...shown(join("docs", "gone")),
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
  expect(resolvePath(ref, view)).toMatchObject({ kind: "directory", ...shown("docs") });
  // A `.` or `..` after a link enters the workspace is walked in the tree, in view coordinates: `..` above the
  // workspace is its parent on this host; a name the tree lacks before a `..` ends the walk there.
  for (const [name, target] of [
    ["dot", `${work}/./docs`],
    ["dotdot", `${work}/../work/docs`],
    ["after", `${work}/docs/.`],
  ] as const) {
    expect(resolvePath(link(join(real, name), target), view)).toMatchObject({
      kind: "directory",
      ...shown("docs"),
    });
  }
  const missingDotdot = link(join(real, "missing-dotdot"), `${work}/missing/../docs`);
  expect(resolvePath(missingDotdot, view)).toMatchObject({
    kind: "dangling",
    code: "ENOENT",
    path: join(work, "missing"),
    ...shown("missing"),
    rest: ["..", "docs"],
  });
  mkdirSync(join(tree, "missing"));
  expect(resolvePath(missingDotdot, view)).toMatchObject({ kind: "directory", ...shown("docs") });
  const climbing = link(join(real, "climbing"), `${work}/docs/../../beside`);
  expect(resolvePath(climbing, view)).toMatchObject({
    kind: "directory",
    path: beside,
    layer: "host",
    hostPath: beside,
  });
  // A link inside the tree is read as written and walked on from the claim's coordinates, as the kernel walks it
  // inside the fence: one reaching into the tree lands at its target's place in the view; one reaching out, by an
  // absolute text or by climbing out of the workspace, lands where its text leads on this host (`../beside` beside
  // the claim, never beside the tree); one climbing out and back under the workspace lands in the tree, the claim
  // covering the host's path; one reaching nothing dangles.
  link(join(tree, "a", "l"), join("..", "b"));
  link(join(tree, "abs"), join(real, "own.md"));
  link(join(tree, "up"), join("..", "beside"));
  link(join(tree, "side"), join("..", "work", "docs", "prompt.md"));
  link(join(tree, "nowhere"), "missing-target");
  const viaLink = resolvePath(join(work, "a", "l"), view);
  expect(viaLink).toMatchObject({
    path: join(work, "b"),
    ...shown("b"),
    kind: "directory",
    links: [{ path: join(work, "a", "l"), ...shown(join("a", "l")), target: join("..", "b") }],
    rest: [],
  });
  // The directories entered, in order: down to the link's directory, then its target from there.
  const down = [...hostTrailOf(real).map((place) => place.path), work];
  expect(viaLink.passed.map((place) => place.path)).toEqual([
    ...down,
    join(work, "a"),
    join(work, "b"),
  ]);
  expect(resolvePath(join(work, "abs"), view)).toMatchObject({
    kind: "file",
    path: join(real, "own.md"),
    layer: "host",
    hostPath: join(real, "own.md"),
    links: [{ path: join(work, "abs"), ...shown("abs"), target: join(real, "own.md") }],
  });
  expect(resolvePath(join(work, "up"), view)).toMatchObject({
    kind: "directory",
    path: beside,
    layer: "host",
    hostPath: beside,
  });
  expect(resolvePath(join(work, "side"), view)).toMatchObject({
    kind: "file",
    path: join(work, "docs", "prompt.md"),
    ...shown(join("docs", "prompt.md")),
  });
  // Spelled literally: a join would collapse the `..` before the walk sees it.
  // A `..` out of a link's target departs from it, a link in the tree and a host link alike.
  expect(resolvePath(`${work}/up/..`, view)).toMatchObject({
    kind: "directory",
    path: real,
    departed: [{ path: join(work, "up"), target: join("..", "beside") }],
  });
  link(join(real, "to-beside"), beside);
  expect(resolvePath(`${real}/to-beside/..`, view)).toMatchObject({
    kind: "directory",
    path: real,
    departed: [{ path: join(real, "to-beside"), target: beside }],
  });
  expect(resolvePath(join(work, "nowhere"), view)).toMatchObject({
    kind: "dangling",
    code: "ENOENT",
    path: join(work, "missing-target"),
    ...shown("missing-target"),
    link: { path: join(work, "nowhere"), ...shown("nowhere"), target: "missing-target" },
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
  expect(resolvePath(join(work, "up"), view)).toMatchObject({
    kind: "dangling",
    path: beside,
    layer: "host",
  });
  // A trailing separator asks a directory of what stands before it, in the walk itself: over a file in the tree it
  // is the kernel's ENOTDIR (a link dangling, a path missing); over a directory it is that directory.
  expect(resolvePath(link(join(real, "file-slash"), `${join(work, "f")}/`), view)).toMatchObject({
    kind: "dangling",
    code: "ENOTDIR",
    path: join(work, "f"),
    ...shown("f"),
    rest: [""],
  });
  expect(resolvePath(`${join(work, "f")}/`, view)).toMatchObject({
    kind: "missing",
    code: "ENOTDIR",
    path: join(work, "f"),
  });
  expect(resolvePath(link(join(real, "dir-slash"), `${join(work, "docs")}/`), view)).toMatchObject({
    kind: "directory",
    ...shown("docs"),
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
    // The claim's parent closed to this user: the fence makes a fresh directory there, so the claim is the shown
    // tree's, never looked up on this host, a link into it is read from the tree, and a sibling under the closed
    // directory is missing in the fresh one, where this host refuses the lookup; a user the mode does not stop has
    // the host's directory there, its siblings the host's.
    const shut = fencedView(join(closed, "work"), tree);
    const intoClosed = link(join(real, "into-closed"), join(closed, "work", "docs", "prompt.md"));
    expect(resolvePath(intoClosed, shut)).toMatchObject({
      kind: "file",
      path: join(closed, "work", "docs", "prompt.md"),
      ...shown(join("docs", "prompt.md")),
    });
    expect(resolvePath(join(closed, "work"), shut)).toMatchObject({
      kind: "directory",
      layer: "tree",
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
    path: join(closed, "sub"),
    layer: "host",
    hostPath: join(closed, "sub"),
  });
  // A host link at an ancestor of the claim (a session directory linked to its real place): inside the fence a
  // fresh directory stands there, holding the claim's next name alone, so a lookup through it reaches the shown
  // tree, never the host's place behind the link, and a sibling under it is missing in the fresh directory, where
  // this host would find it behind the link.
  const session = link(join(real, "session"), join(real, "actual"));
  const above = fencedView(join(session, "project"), tree);
  expect(
    resolvePath(link(join(real, "via-session"), join(session, "project", "x")), above),
  ).toMatchObject({
    kind: "file",
    path: join(session, "project", "x"),
    ...shown("x"),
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
  // The claim's ancestor absent from this host: a fresh directory stands there too, the claim the tree's.
  const unplaced = fencedView(join(real, "gone-parent", "project"), tree);
  expect(
    resolvePath(link(join(real, "into-gone"), join(real, "gone-parent", "project", "x")), unplaced),
  ).toMatchObject({ kind: "file", ...shown("x") });
  expect(resolvePath(join(real, "gone-parent"), unplaced)).toMatchObject({
    kind: "directory",
    layer: "fresh",
  });
  expect(resolvePath(join(real, "gone-parent", "project"), unplaced)).toMatchObject({
    kind: "directory",
    layer: "tree",
    hostPath: tree,
  });
});
