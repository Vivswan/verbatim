// The root plan is the one place a fenced run decides how the laid tree shows at the claimed path. A plan that put
// a tmpfs over a directory the host's root provides, bound a tree the claim covers, or left a needed tree under the
// covered entry unbound would break the run inside the fence while the network control still passed. The bundle is
// the mounts' alone and no needed tree; the claim over the package root is pinned where the table is made.
import { expect, test } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  mkdtempDisposableSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import {
  onOneLine,
  type PlanInput,
  planFor,
  treesFor,
} from "../../../../src/sandbox/fence/select/plan.ts";
import type { Rebind } from "../../../../src/sandbox/fence/select/records.ts";
import { withVariable } from "../../../helpers/host/env.ts";

const ROOT = "/tmp/verbatim-sandbox-abc";
const TREE = `${ROOT}/workspace`;
const NEEDED = [ROOT, "/opt/harness", "/home/user/.cache/verbatim", "/home/user/.bun/bin/bun"];

// A plan over no searched directory, the case most of these pin.
function plan(input: Omit<PlanInput, "searched"> & { searched?: readonly Rebind[] }) {
  return planFor({ searched: [], ...input });
}

test("a claim under an entry holding needed trees: the entry fresh, those trees rebound in order, the tree at the claim, a scratch under the root", () => {
  expect(plan({ at: "/home/example/project", tree: TREE, root: ROOT, needed: NEEDED })).toEqual({
    tree: TREE,
    entry: "/home",
    rebind: [
      { from: "/home/user/.cache/verbatim", at: "/home/user/.cache/verbatim" },
      { from: "/home/user/.bun/bin/bun", at: "/home/user/.bun/bin/bun" },
    ],
    scratch: `${ROOT}/stage`,
  });
});

test("a claim under the temp directory's entry rebinds the root itself, so the run's own files stay reachable", () => {
  const at = "/tmp/verbatim-sandbox-old/workspace";

  expect(plan({ at, tree: TREE, root: ROOT, needed: NEEDED })).toMatchObject({
    entry: "/tmp",
    rebind: [{ from: ROOT, at: ROOT }],
  });
});

const REFUSED: readonly [name: string, at: string, reason: string][] = [
  ["the root itself", "/", "it is the root"],
  [
    "a path under a system entry",
    "/usr/local/project",
    "its top-level entry /usr is one the host's root provides",
  ],
  [
    "a path under a lib entry",
    "/lib64/project",
    "its top-level entry /lib64 is one the host's root provides",
  ],
  ["a claim covering a needed tree", "/opt", "it covers /opt/harness"],
  ["a claim inside a needed tree", `${ROOT}/home/project`, `it is inside ${ROOT}`],
  ["a relative path", "project", "it is not an absolute path"],
  [
    "a path with a dot-dot segment, which would walk out of the fresh entry",
    "/home/../tmp/project",
    "it is not a normalized path",
  ],
  ["a path with a trailing separator", "/home/example/project/", "it is not a normalized path"],
  ["a path holding a NUL byte", "/home/example/project\0x", "it holds a control character"],
  ["a path holding a line break", "/home/example/project\narchive", "it holds a control character"],
  ["a path holding a C1 control", "/home/example/project\u0085x", "it holds a control character"],
];

test.each(REFUSED)("%s is refused with the reason", (_name, at, reason) => {
  expect(plan({ at, tree: TREE, root: ROOT, needed: NEEDED })).toEqual({ refused: reason });
});

// A needed tree under another is bound with it: bound on its own after it, a file's mount point would be made over
// the file the first bind already exposed, which the running interpreter refuses to have truncated.
test("a needed tree under another needed tree, or named twice, is rebound once, by the tree that holds it", () => {
  const needed = [
    ROOT,
    "/home/user/.local/bin",
    "/home/user/.local/bin/node",
    "/home/user/.local/bin",
    "/home/user/.cache/verbatim",
  ];

  expect(plan({ at: "/home/example/project", tree: TREE, root: ROOT, needed })).toMatchObject({
    rebind: [
      { from: "/home/user/.local/bin", at: "/home/user/.local/bin" },
      { from: "/home/user/.cache/verbatim", at: "/home/user/.cache/verbatim" },
    ],
  });
});

test("text is spelled on one line: a control character shows as its escape", () => {
  expect(onOneLine("/home/example/project\narchive\u0085x")).toBe(
    "/home/example/project\\u000aarchive\\u0085x",
  );
  expect(onOneLine("/home/example/project")).toBe("/home/example/project");
});

// A needed tree spelled with a trailing separator must still be seen to hold a claim under it, or the prelude's
// mkdir of the claim would write into the host directory bound back there.
test("a needed tree spelled with a trailing separator still refuses a claim inside it, and is rebound once with its plain spelling", () => {
  expect(
    plan({ at: "/home/user/bin/project", tree: TREE, root: ROOT, needed: ["/home/user/bin/"] }),
  ).toEqual({ refused: "it is inside /home/user/bin" });
  expect(
    plan({
      at: "/home/example/project",
      tree: TREE,
      root: ROOT,
      needed: ["/home/user/bin/", "/home/user/bin"],
    }),
  ).toMatchObject({ rebind: [{ from: "/home/user/bin", at: "/home/user/bin" }] });
});

// A link at the top of the host (a merged `/bin`) has the root for its holder; the root holds every claim and is
// never rebound, so it is no needed tree whatever named it.
test("the root named among the needed trees refuses no claim and is never rebound", () => {
  expect(
    plan({ at: "/home/example/project", tree: TREE, root: ROOT, needed: ["/", ROOT] }),
  ).toEqual({ tree: TREE, entry: "/home", rebind: [], scratch: `${ROOT}/stage` });
});

// A fence binding over the host's tree needs what PATH finds, since a harness launcher looks its interpreter up
// there (an npm shim's `env node`): each PATH directory from its real path at its own spelling (a link's absolute
// text would be walked from the fresh root inside the fence, so a linked entry is bound from its target at the
// link's path), each directory a link on the node's lookup passes through, and the node's real path; a PATH entry
// that is no directory on this host is nothing. A fence binding into its own image searches its own PATH and needs
// its mounts alone. The bundle is needed under neither: a backend binds it at its own path. The scratch is read by
// its real path, as the plan reads every directory.
test("the trees by fence: a host-binding fence searches PATH's directories from their real places and the node's lookup chain, an image-binding fence needs its mounts alone, and neither needs the bundle", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-plan-test-"));
  const root = realpathSync(scratch.path);
  const bin = join(root, "bin");
  const runtime = join(root, "runtime");
  const real = join(runtime, "versions", "v24", "bin", "node");
  const linked = join(root, "tools", "bin");
  const link = join(root, "link-to-bin");
  mkdirSync(bin);
  mkdirSync(dirname(real), { recursive: true });
  mkdirSync(linked, { recursive: true });
  writeFileSync(real, "");
  chmodSync(real, 0o755);
  symlinkSync(join("versions", "v24"), join(runtime, "current"));
  symlinkSync(join("..", "runtime", "current", "bin", "node"), join(bin, "node"));
  symlinkSync(linked, link);
  writeFileSync(join(root, "file"), "");

  const path = [bin, link, join(root, "file", "bin")].join(delimiter);
  await withVariable("PATH", path, async () => {
    const bundle = { from: "/home/user/verbatim", at: `${ROOT}/package` };
    const mounts = { writable: [ROOT], readOnly: ["/opt/harness"], bundle };

    expect(treesFor("unshare", mounts)).toEqual({
      needed: [ROOT, "/opt/harness", realpathSync(process.execPath)],
      // Each path once; the node's real path lies under the runtime directory a link passes through, so that
      // directory carries it.
      searched: [
        { from: bin, at: bin },
        { from: linked, at: link },
        { from: runtime, at: runtime },
      ],
    });
    expect(treesFor("container", mounts)).toEqual({
      needed: [ROOT, "/opt/harness"],
      searched: [],
    });
  });
});

// `npm run` puts the project's own `node_modules/.bin` on PATH: a searched path the claim holds is left out, the
// laid tree standing at the claim, and one that holds the claim too; a needed tree there is still refused. A PATH
// entry that is a link keeps its own path, bound from its target, so a lookup through it still resolves.
test("a searched path inside the claim, or holding it, is left out rather than refusing the claim; a needed tree there still refuses; a linked entry stays at its own path", () => {
  const at = "/home/example/project";
  const searched: Rebind[] = [
    { from: `${at}/node_modules/.bin`, at: `${at}/node_modules/.bin` },
    { from: "/home/example", at: "/home/example" },
    { from: "/opt/node/bin", at: "/home/example/bin" },
    { from: "/home/user/.local/bin", at: "/home/user/.local/bin" },
  ];

  expect(planFor({ at, tree: TREE, root: ROOT, needed: [ROOT], searched })).toEqual({
    tree: TREE,
    entry: "/home",
    rebind: [
      { from: "/opt/node/bin", at: "/home/example/bin" },
      { from: "/home/user/.local/bin", at: "/home/user/.local/bin" },
    ],
    scratch: `${ROOT}/stage`,
  });
  expect(
    planFor({ at, tree: TREE, root: ROOT, needed: [`${at}/node_modules/.bin`], searched: [] }),
  ).toEqual({ refused: `it covers ${at}/node_modules/.bin` });
});
