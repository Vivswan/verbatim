// The kernel is the oracle for where a path under a root lands: over a corpus of links, dots, and slashes,
// realInside must agree with realpath or a create, and be nothing where the kernel refuses a name.
import { expect, test } from "bun:test";
import {
  closeSync,
  mkdirSync,
  mkdtempDisposableSync,
  openSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { EXAMPLE_SCRIPT } from "../../../src/harnesses/example/harness/records.ts";
import {
  linkHolders,
  realInside,
  runCollected,
  runCollectedSync,
  SANDBOX_SCRIPTS,
} from "../../../src/sandbox/process/util.ts";
import { within } from "../../../src/shared/fs.ts";

// The checkout, whose src/sandbox/process/util.ts is copied into each scratch tree and whose node_modules it imports from.
const REPO_ROOT = resolve(import.meta.dir, "..", "..", "..");

// The resolver's path under either tree.
const UTIL = join("sandbox", "process", "util.ts");
// The modules util.ts imports from outside its folder, copied beside it so a scratch tree resolves them.
const SHARED = [join("shared", "fs.ts"), join("shared", "temp.ts")];

// Each tree a shipped script may be read from, with the extension its copy carries there.
const TREES: readonly [tree: string, extension: string][] = [
  ["dist", ".js"],
  ["src", ".ts"],
];

// The names the sandbox resolves by, laid as empty stubs in each tree.
const SCRIPTS = [...Object.values(SANDBOX_SCRIPTS), EXAMPLE_SCRIPT];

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

// The sync entry point behind an async adapter, so one rejection assertion holds a throw from either.
const COLLECTORS = [
  { name: "runCollected", collect: runCollected },
  {
    name: "runCollectedSync",
    collect: async (argv: readonly string[], options: Parameters<typeof runCollectedSync>[1]) =>
      runCollectedSync(argv, options),
  },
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

// A checkout that keeps a stale build holds both trees; the resolver reads the one it runs in, so what the
// tests and a developer's run spawn is the source, and what the dist/ bundle spawns is its own build.
test("a checkout holding both trees resolves a shipped script from the tree this module runs in", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-shipped-test-"));
  const root = realpathSync(scratch.path);
  const modules = [UTIL, ...SHARED].map(
    (name) => [name, readFileSync(join(REPO_ROOT, "src", name))] as const,
  );
  writeFileSync(join(root, "package.json"), "{}\n");
  symlinkSync(join(REPO_ROOT, "node_modules"), join(root, "node_modules"));
  for (const [tree, extension] of TREES) {
    for (const name of SCRIPTS) {
      mkdirSync(dirname(join(root, tree, name)), { recursive: true });
      writeFileSync(join(root, tree, `${name}${extension}`), "");
    }
    for (const [name, text] of modules) {
      mkdirSync(dirname(join(root, tree, name)), { recursive: true });
      writeFileSync(join(root, tree, name), text);
    }
  }

  for (const [tree, extension] of TREES) {
    const module = await import(pathToFileURL(join(root, tree, UTIL)).href);
    const expected = SCRIPTS.map((name) => join(root, tree, `${name}${extension}`));

    expect(SCRIPTS.map((name) => module.findShippedScript(name))).toEqual(expected);
  }
});

test.each(COLLECTORS)(
  "$name: a command the timeout ends reads as -1, even one that exits 0 on the signal; one that ends in time keeps its code and streams; one that cannot start throws",
  async ({ collect }) => {
    const options = { cwd: tmpdir(), env: process.env };
    // Builtins alone: the tier's PATH holds no sleep.
    const trapped = await collect(["sh", "-c", 'trap "exit 0" TERM; while :; do :; done'], {
      ...options,
      timeout: 200,
    });
    const quick = await collect(["sh", "-c", "echo out; echo err >&2; exit 3"], {
      ...options,
      timeout: 5000,
    });

    expect(trapped.code).toBe(-1);
    expect(quick).toEqual({ code: 3, stdout: "out\n", stderr: "err\n" });
    await expect(collect(["verbatim-no-such-command"], options)).rejects.toThrow("ENOENT");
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
