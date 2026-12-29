// The temp tree is what keeps a probe off the developer's own home. A placement file landing under the wrong root,
// a harness home the plug-in puts outside the OS home, a path that climbs out of its root being written, or a root
// left behind after a failure or a dispose would each pass unnoticed by a probe that still ran.
import { expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, sep } from "node:path";
import type { ProbeFile } from "../../../src/profile/probe/runner/records.ts";
import { makeHome } from "../../../src/sandbox/process/home.ts";
import { tmpdirScope } from "./fixtures.ts";

const FILES: readonly ProbeFile[] = [
  { root: "workspace", path: "AGENTS.md", text: "Keep answers short.\n" },
  { root: "home", path: "config.toml", text: 'model = "probe"\n' },
  { root: "osHome", path: ".config/example/memory.md", text: "The user prefers tea.\n" },
  { root: "osHome", path: ".example/skills/greet/SKILL.md", text: "Say hello warmly.\n" },
];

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

test("a placement path that climbs out of its root is refused and nothing is left behind", async () => {
  using tmp = tmpdirScope("verbatim-home-test-");
  const escaping: ProbeFile = { root: "workspace", path: "../outside.md", text: "x" };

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
// under the OS home's default tree lands on the named home's file, and the control shows that collision.
test("a harness home laid apart keeps its own files when the OS home's default tree holds the same names and more; the default layout, the control, lets the OS home's copy win", async () => {
  using tmp = tmpdirScope("verbatim-home-test-");
  const files: readonly ProbeFile[] = [
    { root: "home", path: "AGENTS.md", text: "custom\n" },
    { root: "osHome", path: ".harness/AGENTS.md", text: "default\n" },
    { root: "osHome", path: ".harness/skills/extra/SKILL.md", text: "extra\n" },
  ];

  const apart = await makeHome("apart", configDirUnder, () => files);
  expect(apart.home).not.toBe(configDirUnder(apart.osHome));
  expect(apart.home.startsWith(apart.root + sep)).toBe(true);
  expect(readFileSync(join(apart.home, "AGENTS.md"), "utf8")).toBe("custom\n");
  expect(existsSync(join(apart.home, "skills"))).toBe(false);
  expect(readFileSync(join(apart.osHome, ".harness", "AGENTS.md"), "utf8")).toBe("default\n");
  await apart[Symbol.asyncDispose]();

  const shared = await makeHome("default", configDirUnder, () => files);
  expect(readFileSync(join(shared.home, "AGENTS.md"), "utf8")).toBe("default\n");
  expect(existsSync(join(shared.home, "skills", "extra", "SKILL.md"))).toBe(true);
  await shared[Symbol.asyncDispose]();
  expect(tmp.leftovers()).toEqual([]);
});
