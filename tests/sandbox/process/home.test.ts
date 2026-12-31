// The temp tree is what keeps a probe off the developer's own home. A placement file landing under the wrong root,
// a harness home the plug-in puts outside the OS home, a path that climbs out of its root being written, or a root
// left behind after a failure or a dispose would each pass unnoticed by a probe that still ran.
import { expect, test } from "bun:test";
import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join, sep } from "node:path";
import { laidText, type ProbeFile } from "../../../src/profile/probe/runner/records.ts";
import { makeHome } from "../../../src/sandbox/process/home.ts";
import type { Laid } from "../../../src/sandbox/process/records.ts";
import { tmpdirScope } from "../../helpers/host/env.ts";

const TEXTS: readonly ProbeFile[] = [
  { root: "workspace", path: "AGENTS.md", text: "Keep answers short.\n" },
  { root: "home", path: "config.toml", text: 'model = "probe"\n' },
  { root: "osHome", path: ".config/example/memory.md", text: "The user prefers tea.\n" },
  { root: "osHome", path: ".example/skills/greet/SKILL.md", text: "Say hello warmly.\n" },
];
const FILES: readonly Laid[] = TEXTS.map(laidText);

// A plug-in whose harness home is its own directory under the OS home, as a config-dir harness lays it.
function configDirUnder(osHome: string): string {
  return join(osHome, ".harness");
}

test("placement files land under the root each names, the harness home under the OS home, inside a tree that dispose removes whole", async () => {
  using tmp = tmpdirScope("verbatim-home-test-");
  const home = await makeHome("default", configDirUnder, () => FILES);

  expect(home.root.startsWith(tmp.path + sep)).toBe(true);
  expect(home.home).toBe(join(home.osHome, ".harness"));
  expect(home.configDir).toBe(join(home.osHome, ".config"));
  expect(existsSync(home.workspace)).toBe(true);
  expect(readFileSync(join(home.workspace, "AGENTS.md"), "utf8")).toBe("Keep answers short.\n");
  expect(readFileSync(join(home.home, "config.toml"), "utf8")).toBe('model = "probe"\n');
  expect(readFileSync(join(home.osHome, ".config/example/memory.md"), "utf8")).toBe(
    "The user prefers tea.\n",
  );
  expect(readFileSync(join(home.osHome, ".example/skills/greet/SKILL.md"), "utf8")).toBe(
    "Say hello warmly.\n",
  );
  expect(existsSync(join(home.home, ".example"))).toBe(false);

  writeFileSync(join(home.workspace, "written-by-the-run.txt"), "x");
  await home[Symbol.asyncDispose]();

  expect(tmp.leftovers()).toEqual([]);
});

// A file written with no mode lost its executable bit, and one written as text lost bytes that are no UTF-8; a
// link is what a caller's tree has where a harness's own walk tells a link from a file. An empty directory is laid
// as its own entry, under parents nothing else lays too, since one made only by what lay under it went missing and
// a link to it dangled; a read-only file is laid writable by its owner.
test("a laid file is written as its bytes with its mode, a laid link as the link, which a read follows, and a laid directory empty, nested under a home path or behind a link alike", async () => {
  using tmp = tmpdirScope("verbatim-home-test-");
  const blob = Buffer.from([0x89, 0x50, 0xff, 0xfe]);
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
    { kind: "link", root: "workspace", path: "CLAUDE.md", link: "AGENTS.md" },
    { kind: "link", root: "workspace", path: "alias", link: "empty" },
    { kind: "directory", root: "workspace", path: "empty" },
    { kind: "directory", root: "osHome", path: ".agents/skills" },
    laidText({ root: "workspace", path: "AGENTS.md", text: "rules\n" }),
  ];

  const home = await makeHome("default", configDirUnder, () => laid);

  expect(statSync(join(home.workspace, "bin", "run")).mode & 0o777).toBe(0o755);
  expect(readFileSync(join(home.workspace, "blob.bin"))).toEqual(blob);
  expect(statSync(join(home.workspace, "blob.bin")).mode & 0o777).toBe(0o600);
  expect(statSync(join(home.workspace, "config.toml")).mode & 0o777).toBe(0o644);
  expect(readlinkSync(join(home.workspace, "CLAUDE.md"))).toBe("AGENTS.md");
  expect(readFileSync(join(home.workspace, "CLAUDE.md"), "utf8")).toBe("rules\n");
  expect(readdirSync(join(home.workspace, "empty"))).toEqual([]);
  expect(statSync(join(home.workspace, "alias")).isDirectory()).toBe(true);
  expect(readdirSync(join(home.osHome, ".agents", "skills"))).toEqual([]);
  await home[Symbol.asyncDispose]();
  expect(tmp.leftovers()).toEqual([]);
});

test("a placement path that climbs out of its root is refused and nothing is left behind", async () => {
  using tmp = tmpdirScope("verbatim-home-test-");
  const escaping: Laid = laidText({ root: "workspace", path: "../outside.md", text: "x" });

  await expect(makeHome("default", configDirUnder, () => [...FILES, escaping])).rejects.toThrow(
    "escapes its workspace",
  );

  expect(tmp.leftovers()).toEqual([]);
});

test("a harness home the plug-in puts outside the OS home is refused and nothing is left behind; the OS home itself is allowed", async () => {
  using tmp = tmpdirScope("verbatim-home-test-");

  await expect(
    makeHome(
      "default",
      () => join(tmp.path, "elsewhere"),
      () => [],
    ),
  ).rejects.toThrow("is not under the sandbox's OS home");
  expect(tmp.leftovers()).toEqual([]);

  const same = await makeHome(
    "default",
    (osHome) => osHome,
    () => [],
  );
  expect(same.home).toBe(same.osHome);
  await same[Symbol.asyncDispose]();
  expect(tmp.leftovers()).toEqual([]);
});

// A caller who named a harness home has it apart from the OS home; laid under the default tree instead, a file
// under the OS home's default tree lands on the named home's file, and the control shows that collision: the later
// entry wins whatever kind each is, where a link over a file failed with EEXIST and a file over a link wrote
// through it into the link's target.
test("a harness home laid apart keeps its own files when the OS home's default tree holds the same names and more; the default layout, the control, lets the OS home's copy win, a link over a file and a file over a link included", async () => {
  using tmp = tmpdirScope("verbatim-home-test-");
  const files: readonly Laid[] = [
    laidText({ root: "home", path: "AGENTS.md", text: "custom\n" }),
    laidText({ root: "home", path: "NOTES.md", text: "custom notes\n" }),
    { kind: "link", root: "home", path: "CLAUDE.md", link: "AGENTS.md" },
    laidText({ root: "osHome", path: ".harness/AGENTS.md", text: "default\n" }),
    laidText({ root: "osHome", path: ".harness/skills/extra/SKILL.md", text: "extra\n" }),
    laidText({ root: "osHome", path: ".harness/CLAUDE.md", text: "default claude\n" }),
    { kind: "link", root: "osHome", path: ".harness/NOTES.md", link: "AGENTS.md" },
  ];

  const apart = await makeHome("apart", configDirUnder, () => files);
  expect(apart.home).not.toBe(configDirUnder(apart.osHome));
  expect(apart.home.startsWith(apart.root + sep)).toBe(true);
  expect(readFileSync(join(apart.home, "AGENTS.md"), "utf8")).toBe("custom\n");
  expect(readFileSync(join(apart.home, "NOTES.md"), "utf8")).toBe("custom notes\n");
  expect(readlinkSync(join(apart.home, "CLAUDE.md"))).toBe("AGENTS.md");
  expect(existsSync(join(apart.home, "skills"))).toBe(false);
  expect(readFileSync(join(apart.osHome, ".harness", "AGENTS.md"), "utf8")).toBe("default\n");
  await apart[Symbol.asyncDispose]();

  const shared = await makeHome("default", configDirUnder, () => files);
  expect(readFileSync(join(shared.home, "AGENTS.md"), "utf8")).toBe("default\n");
  expect(existsSync(join(shared.home, "skills", "extra", "SKILL.md"))).toBe(true);
  expect(lstatSync(join(shared.home, "CLAUDE.md")).isSymbolicLink()).toBe(false);
  expect(readFileSync(join(shared.home, "CLAUDE.md"), "utf8")).toBe("default claude\n");
  expect(readlinkSync(join(shared.home, "NOTES.md"))).toBe("AGENTS.md");
  await shared[Symbol.asyncDispose]();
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
    await using home = await makeHome(
      "default",
      configDirUnder,
      (placement) => {
        told.push(placement.workspace, placement.tree);
        return FILES;
      },
      claim,
    );

    expect(home.workspace).toBe(claim);
    expect(home.tree).toBe(join(home.root, "workspace"));
    expect(told).toEqual([claim, home.tree]);
    expect(readFileSync(join(home.tree, "AGENTS.md"), "utf8")).toBe("Keep answers short.\n");
    expect(existsSync(claim)).toBe(false);
  }
  expect(tmp.leftovers()).toEqual([]);
});
