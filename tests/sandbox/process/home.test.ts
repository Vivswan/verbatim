// The temp tree is what keeps a probe off the developer's own home. Each would pass unnoticed by a probe that still
// ran: a placement file under the wrong root, a harness home outside the user home, a written path that climbs out
// of its root, a root or runtime directory left after a failure or a dispose, anything made or written in a caller's
// directory a run binds.
//
// Each home is scoped to a block that ends before the leftovers are read, so a failed read disposes it too.
import { expect, setDefaultTimeout, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import type { Placement } from "../../../src/harnesses/contract/records/records.ts";
import type { ProbeFile } from "../../../src/profile/probe/runner/records.ts";
import { laidText } from "../../../src/profile/probe/runner/run.ts";
import {
  copySession,
  makeHome,
  OWNER_FILE,
  RUNTIME_PREFIX,
} from "../../../src/sandbox/process/home.ts";
import type { Laid } from "../../../src/sandbox/process/records.ts";
import { pathsUnder } from "../../../src/shared/fs.ts";
import { CHILD_CAP } from "../../helpers/host/constants.ts";
import { tmpdirScope, withVariable } from "../../helpers/host/env.ts";

setDefaultTimeout(CHILD_CAP);

const REPO_ROOT = resolve(import.meta.dir, "..", "..", "..");
const HOME_MODULE = pathToFileURL(join(REPO_ROOT, "src", "sandbox", "process", "home.ts")).href;
// Run under node: the module at argv[1] lays one copy of the file at argv[2] into a scratch tree under TMPDIR and
// writes the laid bytes to stdout; the tree goes as the script ends.
const COPY_UNDER_NODE = `
  import { readFileSync } from "node:fs";
  import { join } from "node:path";
  const { makeHome } = await import(process.argv[1]);
  const from = process.argv[2];
  await using home = await makeHome("default", (userHome) => join(userHome, ".harness"), {
    kind: "laid",
    files: () => [{ kind: "copy", root: "workspace", path: "platform.txt", from, mode: 0o644 }],
  });
  process.stdout.write(readFileSync(join(home.paths.workspace, "platform.txt")));
`;

const TEXTS: readonly ProbeFile[] = [
  { root: "workspace", path: "AGENTS.md", text: "Keep answers short.\n" },
  { root: "home", path: "config.toml", text: 'model = "probe"\n' },
  { root: "userHome", path: ".config/example/memory.md", text: "The user prefers tea.\n" },
  { root: "userHome", path: ".example/skills/greet/SKILL.md", text: "Say hello warmly.\n" },
];
const FILES: readonly Laid[] = TEXTS.map(laidText);

// A plug-in whose harness home is its own directory under the user home, as a config-dir harness lays it.
function configDirUnder(userHome: string): string {
  return join(userHome, ".harness");
}

// The runtime directory is pointed into the scope through XDG_RUNTIME_DIR, so the scope's leftovers cover it too.
test("placement files land under the root each names, the harness home under the user home, the temp directory empty beside them, the runtime directory under the user's holding its marker alone, inside trees that dispose removes whole", async () => {
  using tmp = tmpdirScope("verbatim-home-test-");
  {
    await using home = await withVariable("XDG_RUNTIME_DIR", tmp.path, () =>
      makeHome("default", configDirUnder, { kind: "laid", files: () => FILES }),
    );

    expect(home.paths.root.startsWith(realpathSync(tmp.path) + sep)).toBe(true);
    expect(home.paths.home).toBe(join(home.paths.userHome, ".harness"));
    expect(home.paths.configDir).toBe(join(home.paths.userHome, ".config"));
    expect(home.paths.tempDir.startsWith(home.paths.root + sep)).toBe(true);
    expect(readdirSync(home.paths.tempDir)).toEqual([]);
    expect(dirname(home.paths.runtimeDir)).toBe(realpathSync(tmp.path));
    expect(basename(home.paths.runtimeDir).startsWith(RUNTIME_PREFIX)).toBe(true);
    expect(readdirSync(home.paths.runtimeDir)).toEqual([OWNER_FILE]);
    expect(existsSync(home.paths.workspace)).toBe(true);
    expect(readFileSync(join(home.paths.workspace, "AGENTS.md"), "utf8")).toBe(
      "Keep answers short.\n",
    );
    expect(readFileSync(join(home.paths.home, "config.toml"), "utf8")).toBe('model = "probe"\n');
    expect(readFileSync(join(home.paths.userHome, ".config/example/memory.md"), "utf8")).toBe(
      "The user prefers tea.\n",
    );
    expect(readFileSync(join(home.paths.userHome, ".example/skills/greet/SKILL.md"), "utf8")).toBe(
      "Say hello warmly.\n",
    );
    expect(existsSync(join(home.paths.home, ".example"))).toBe(false);

    writeFileSync(join(home.paths.workspace, "written-by-the-run.txt"), "x");
  }
  expect(tmp.leftovers()).toEqual([]);
});

// A linked worktree's memory file lands under its main checkout's slug only once the laid tree's own `.git` file
// stands, so the homes' entries are read after the workspace; read before, the empty tree named the sandbox
// workspace, where the harness never looks.
test("the homes' entries are read once the workspace stands, so a home path that follows the laid tree lands where the tree says", async () => {
  using tmp = tmpdirScope("verbatim-home-test-");
  const files = (placement: Placement): Laid[] => [
    laidText({ root: "workspace", path: "marker", text: "x\n" }),
    laidText({
      root: "home",
      path: existsSync(join(placement.tree, "marker")) ? "after-the-tree" : "before-the-tree",
      text: "memo\n",
    }),
  ];

  {
    await using home = await makeHome("default", configDirUnder, { kind: "laid", files: files });

    expect(existsSync(join(home.paths.home, "after-the-tree"))).toBe(true);
    expect(existsSync(join(home.paths.home, "before-the-tree"))).toBe(false);
  }
  expect(tmp.leftovers()).toEqual([]);
});

// A file written with no mode lost its executable bit, and one written as text lost bytes that are no UTF-8; a
// link is what a caller's tree has where a harness's own walk tells a link from a file. An empty directory is laid
// as its own entry, under parents nothing else lays too, since one made only by what lay under it went missing and
// a link to it dangled; a read-only file is laid writable by its owner. A copy carries the mode the walk gave it,
// not its source's nor the write's own, since the walk makes a read-only file writable by its owner and keeps an
// executable's bits. One copy is laid executable and one plain: a write that added or dropped bits would pass one
// of the two.
test("a laid file is written as its bytes with its mode, a laid copy as its source's bytes with the mode given, a laid link as the link, which a read follows, and a laid directory empty, nested under a home path or behind a link alike", async () => {
  using tmp = tmpdirScope("verbatim-home-test-");
  const blob = Buffer.from([0x89, 0x50, 0xff, 0xfe]);
  const source = join(tmp.path, "sources", "hook");
  mkdirSync(dirname(source));
  writeFileSync(source, "copied\n");
  chmodSync(source, 0o444);
  const laid: readonly Laid[] = [
    {
      kind: "file",
      root: "workspace",
      path: "bin/run",
      bytes: Buffer.from("#!/bin/sh\n"),
      mode: 0o755,
    },
    { kind: "file", root: "workspace", path: "blob.bin", bytes: blob, mode: 0o600 },
    {
      kind: "file",
      root: "workspace",
      path: "config.toml",
      bytes: Buffer.from("x\n"),
      mode: 0o644,
    },
    { kind: "copy", root: "workspace", path: "bin/hook", from: source, mode: 0o755 },
    { kind: "copy", root: "workspace", path: "docs/notes.md", from: source, mode: 0o644 },
    { kind: "link", root: "workspace", path: "CLAUDE.md", link: "AGENTS.md" },
    { kind: "link", root: "workspace", path: "alias", link: "empty" },
    { kind: "directory", root: "workspace", path: "empty" },
    { kind: "directory", root: "userHome", path: ".agents/skills" },
    laidText({ root: "workspace", path: "AGENTS.md", text: "rules\n" }),
  ];

  {
    await using home = await makeHome("default", configDirUnder, {
      kind: "laid",
      files: () => laid,
    });

    expect(statSync(join(home.paths.workspace, "bin", "run")).mode & 0o777).toBe(0o755);
    expect(readFileSync(join(home.paths.workspace, "blob.bin"))).toEqual(blob);
    expect(statSync(join(home.paths.workspace, "blob.bin")).mode & 0o777).toBe(0o600);
    expect(readFileSync(join(home.paths.workspace, "bin", "hook"), "utf8")).toBe("copied\n");
    expect(statSync(join(home.paths.workspace, "bin", "hook")).mode & 0o777).toBe(0o755);
    expect(readFileSync(join(home.paths.workspace, "docs", "notes.md"), "utf8")).toBe("copied\n");
    expect(statSync(join(home.paths.workspace, "docs", "notes.md")).mode & 0o777).toBe(0o644);
    expect(readlinkSync(join(home.paths.workspace, "CLAUDE.md"))).toBe("AGENTS.md");
    expect(readFileSync(join(home.paths.workspace, "CLAUDE.md"), "utf8")).toBe("rules\n");
    expect(readdirSync(join(home.paths.workspace, "empty"))).toEqual([]);
    expect(readlinkSync(join(home.paths.workspace, "alias"))).toBe("empty");
    expect(readdirSync(join(home.paths.workspace, "alias"))).toEqual([]);
    expect(readdirSync(join(home.paths.userHome, ".agents", "skills"))).toEqual([]);
  }
  expect(tmp.leftovers()).toEqual(["sources"]);
});

// A session copy is read back by the plug-in's own reader, so a link among the listed files arrives as its target's
// bytes, and a listing that names a file outside the home is refused before anything is written under the root.
test("a session copy lays a linked session file as its target's bytes, and refuses a listing with a file outside the home before any write", async () => {
  using tmp = tmpdirScope("verbatim-home-test-");
  const home = join(tmp.path, "home");
  const target = join(tmp.path, "elsewhere", "session.json");
  const link = join(home, "sessions", "s.json");
  mkdirSync(dirname(target), { recursive: true });
  mkdirSync(dirname(link), { recursive: true });
  writeFileSync(target, '{"id":"s"}\n');
  symlinkSync(target, link);

  const root = join(tmp.path, "turn-1");
  await copySession([link], home, root);
  const copied = join(root, "sessions", "s.json");
  expect(lstatSync(copied).isSymbolicLink()).toBe(false);
  expect(readFileSync(copied, "utf8")).toBe('{"id":"s"}\n');

  const other = join(tmp.path, "turn-2");
  await expect(copySession([link, target], home, other)).rejects.toThrow(
    `the session file ${target} is listed outside its home ${home}`,
  );
  expect(existsSync(other)).toBe(false);
});

// A copy's source gone between the walk and the lay is the tree changing under the run: refused by the path the
// walk named, never read around, and the temp tree goes with it, the runtime directory included.
test("a laid copy whose source is gone is refused by its path and nothing is left behind", async () => {
  using tmp = tmpdirScope("verbatim-home-test-");
  const gone = join(tmp.path, "gone.md");
  const laid: readonly Laid[] = [
    laidText({ root: "workspace", path: "AGENTS.md", text: "rules\n" }),
    { kind: "copy", root: "workspace", path: "gone.md", from: gone, mode: 0o644 },
  ];

  await expect(
    withVariable("XDG_RUNTIME_DIR", tmp.path, () =>
      makeHome("default", configDirUnder, { kind: "laid", files: () => laid }),
    ),
  ).rejects.toThrow(`${gone} is gone: the tree changed since the walk listed it`);
  expect(tmp.leftovers()).toEqual([]);
});

// The shipped runtime is node, whose copyFile moves what the source's size says and nothing of a file reporting
// zero (one under /proc), so a workspace link to such a file landed empty; bun's copy reads to the end, so the
// fact is measured under node, where the sandbox lays its tree. The child's runtime directory is pointed into the
// scope too, so the scope's leftovers cover it.
test("under node, a laid copy of a file whose size reads zero lands with the text its source gives", async () => {
  using tmp = tmpdirScope("verbatim-home-test-");
  const source = "/proc/version";
  const text = readFileSync(source);
  expect(text.byteLength).toBeGreaterThan(0);
  expect(statSync(source).size).toBe(0);

  const child = Bun.spawnSync(
    ["node", "--input-type=module", "-e", COPY_UNDER_NODE, HOME_MODULE, source],
    { env: { ...process.env, TMPDIR: tmp.path, XDG_RUNTIME_DIR: tmp.path } },
  );

  expect([child.exitCode, child.stderr.toString()]).toEqual([
    0,
    expect.not.stringContaining("Error"),
  ]);
  expect(child.stdout).toEqual(text);
  expect(tmp.leftovers()).toEqual([]);
});

test("a placement path that climbs out of its root is refused and nothing is left behind, the runtime directory included", async () => {
  using tmp = tmpdirScope("verbatim-home-test-");
  const escaping: Laid = laidText({ root: "workspace", path: "../outside.md", text: "x" });

  await expect(
    withVariable("XDG_RUNTIME_DIR", tmp.path, () =>
      makeHome("default", configDirUnder, { kind: "laid", files: () => [...FILES, escaping] }),
    ),
  ).rejects.toThrow("escapes its workspace");

  expect(tmp.leftovers()).toEqual([]);
});

// With no XDG_RUNTIME_DIR the runtime directory goes under /tmp, short enough for a socket path, and dispose removes it.
test("a harness home the plug-in puts outside the user home is refused and nothing is left behind; the user home itself is allowed, its runtime directory under /tmp when the user has none", async () => {
  using tmp = tmpdirScope("verbatim-home-test-");

  await expect(
    makeHome("default", () => join(tmp.path, "elsewhere"), { kind: "laid", files: () => [] }),
  ).rejects.toThrow("is not under the sandbox's user home");
  expect(tmp.leftovers()).toEqual([]);

  let runtimeDir = "";
  {
    await using same = await withVariable("XDG_RUNTIME_DIR", undefined, () =>
      makeHome("default", (userHome) => userHome, { kind: "laid", files: () => [] }),
    );

    expect(same.paths.home).toBe(same.paths.userHome);
    expect(dirname(same.paths.runtimeDir)).toBe(realpathSync("/tmp"));
    runtimeDir = same.paths.runtimeDir;
  }
  expect(existsSync(runtimeDir)).toBe(false);
  expect(tmp.leftovers()).toEqual([]);
});

// A caller who named a harness home has it apart from the user home; laid under the default tree instead, a file
// under the user home's default tree lands on the named home's file, and the control shows that collision: the later
// entry wins whatever kind each is, where a link over a file failed with EEXIST and a file over a link wrote
// through it into the link's target.
test("a harness home laid apart keeps its own files when the user home's default tree holds the same names and more; the default layout, the control, lets the user home's copy win, a link over a file and a file over a link included", async () => {
  using tmp = tmpdirScope("verbatim-home-test-");
  const files: readonly Laid[] = [
    laidText({ root: "home", path: "AGENTS.md", text: "custom\n" }),
    laidText({ root: "home", path: "NOTES.md", text: "custom notes\n" }),
    { kind: "link", root: "home", path: "CLAUDE.md", link: "AGENTS.md" },
    laidText({ root: "userHome", path: ".harness/AGENTS.md", text: "default\n" }),
    laidText({ root: "userHome", path: ".harness/skills/extra/SKILL.md", text: "extra\n" }),
    laidText({ root: "userHome", path: ".harness/CLAUDE.md", text: "default claude\n" }),
    { kind: "link", root: "userHome", path: ".harness/NOTES.md", link: "AGENTS.md" },
  ];

  {
    await using apart = await makeHome("apart", configDirUnder, {
      kind: "laid",
      files: () => files,
    });

    expect(apart.paths.home).not.toBe(configDirUnder(apart.paths.userHome));
    expect(apart.paths.home.startsWith(apart.paths.root + sep)).toBe(true);
    expect(readFileSync(join(apart.paths.home, "AGENTS.md"), "utf8")).toBe("custom\n");
    expect(readFileSync(join(apart.paths.home, "NOTES.md"), "utf8")).toBe("custom notes\n");
    expect(readlinkSync(join(apart.paths.home, "CLAUDE.md"))).toBe("AGENTS.md");
    expect(existsSync(join(apart.paths.home, "skills"))).toBe(false);
    expect(readFileSync(join(apart.paths.userHome, ".harness", "AGENTS.md"), "utf8")).toBe(
      "default\n",
    );
  }
  {
    await using shared = await makeHome("default", configDirUnder, {
      kind: "laid",
      files: () => files,
    });

    expect(readFileSync(join(shared.paths.home, "AGENTS.md"), "utf8")).toBe("default\n");
    expect(existsSync(join(shared.paths.home, "skills", "extra", "SKILL.md"))).toBe(true);
    expect(lstatSync(join(shared.paths.home, "CLAUDE.md")).isSymbolicLink()).toBe(false);
    expect(readFileSync(join(shared.paths.home, "CLAUDE.md"), "utf8")).toBe("default claude\n");
    expect(readlinkSync(join(shared.paths.home, "NOTES.md"))).toBe("AGENTS.md");
  }
  expect(tmp.leftovers()).toEqual([]);
});

// A run that claims a path has the plug-in told that path, so a file derived from it (a memory file under its slug)
// is laid for the cwd the harness will have, while the workspace's own files land in the tree under the root, which
// the fence shows at the claim; nothing is made at the claim on this host.
test("a claimed workspace: the plug-in is told the claim, the files land in the tree under the root, the paths say both, and the claim is untouched here", async () => {
  using tmp = tmpdirScope("verbatim-home-test-");
  const claim = join(tmp.path, "claimed", "project");
  const told: string[] = [];
  {
    await using home = await makeHome("default", configDirUnder, {
      kind: "laid",
      claim: claim,
      files: (placement) => {
        told.push(placement.workspace, placement.tree);
        return FILES;
      },
    });

    expect(home.paths.workspace).toBe(claim);
    expect(home.paths.tree).toBe(join(home.paths.root, "workspace"));
    // Told twice: once for the workspace's entries, once for the homes' after the workspace stands.
    expect(told).toEqual([claim, home.paths.tree, claim, home.paths.tree]);
    expect(readFileSync(join(home.paths.tree, "AGENTS.md"), "utf8")).toBe("Keep answers short.\n");
    expect(existsSync(claim)).toBe(false);
  }
  expect(tmp.leftovers()).toEqual([]);
});

// A caller's directory is the tree as it stands: the sandbox makes no tree of its own, lays the home paths alone,
// tells the plug-in the claim and the caller's directory, and leaves the directory as it was, at the make and at
// the dispose; a copy of it, or a file laid into it, would be the size and the writes the fence exists to avoid.
test("a bound workspace: the tree is the caller's directory as it stands, the plug-in is told the claim and that directory, the home paths alone are laid, and the directory is untouched by the make and the dispose", async () => {
  using tmp = tmpdirScope("verbatim-home-test-");
  const callers = join(tmp.path, "callers-project");
  mkdirSync(join(callers, "src"), { recursive: true });
  writeFileSync(join(callers, "src", "a.ts"), "a");
  const before = pathsUnder(callers, () => true);
  const claim = join(tmp.path, "claimed", "project");
  const told: string[] = [];
  {
    await using home = await withVariable("XDG_RUNTIME_DIR", tmp.path, () =>
      makeHome("default", configDirUnder, {
        kind: "bound",
        tree: callers,
        claim,
        files: (placement) => {
          told.push(placement.workspace, placement.tree);
          return [
            {
              kind: "file",
              root: "home",
              path: "config.toml",
              bytes: Buffer.from('model = "probe"\n'),
              mode: 0o644,
            },
          ];
        },
      }),
    );

    expect(home.paths.workspace).toBe(claim);
    expect(home.paths.tree).toBe(callers);
    // Told once: the tree stood before the sandbox did, so the homes' entries need no second reading.
    expect(told).toEqual([claim, callers]);
    expect(existsSync(join(home.paths.root, "workspace"))).toBe(false);
    expect(readFileSync(join(home.paths.home, "config.toml"), "utf8")).toBe('model = "probe"\n');
    expect(pathsUnder(callers, () => true)).toEqual(before);
    expect(existsSync(claim)).toBe(false);
  }
  expect(tmp.leftovers()).toEqual(["callers-project"]);
  expect(pathsUnder(callers, () => true)).toEqual(before);
});
