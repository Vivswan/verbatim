// The temp tree is what keeps a probe off the developer's own home. A placement file landing under the wrong root,
// a path that climbs out of its root being written, or a root left behind after a failure or a dispose would
// each pass unnoticed by a probe that still ran.
import { expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, sep } from "node:path";
import type { ProbeFile } from "../../src/profile/probe/records.ts";
import { makeHome } from "../../src/sandbox/home.ts";
import { tmpdirScope } from "./fixtures.ts";

const FILES: readonly ProbeFile[] = [
  { root: "workspace", path: "AGENTS.md", text: "Keep answers short.\n" },
  { root: "home", path: ".config/example/memory.md", text: "The user prefers tea.\n" },
  { root: "home", path: ".example/skills/greet/SKILL.md", text: "Say hello warmly.\n" },
];

test("placement files land under the root each names, inside a tree that dispose removes whole", async () => {
  using tmp = tmpdirScope("verbatim-home-test-");
  const home = await makeHome(() => FILES);

  expect(home.root.startsWith(tmp.path + sep)).toBe(true);
  expect(home.configDir).toBe(join(home.home, ".config"));
  expect(existsSync(home.workspace)).toBe(true);
  expect(readFileSync(join(home.workspace, "AGENTS.md"), "utf8")).toBe("Keep answers short.\n");
  expect(readFileSync(join(home.home, ".config/example/memory.md"), "utf8")).toBe(
    "The user prefers tea.\n",
  );
  expect(readFileSync(join(home.home, ".example/skills/greet/SKILL.md"), "utf8")).toBe(
    "Say hello warmly.\n",
  );

  writeFileSync(join(home.workspace, "written-by-the-run.txt"), "x");
  await home[Symbol.asyncDispose]();

  expect(tmp.leftovers()).toEqual([]);
});

test("a placement path that climbs out of its root is refused and nothing is left behind", async () => {
  using tmp = tmpdirScope("verbatim-home-test-");
  const escaping: ProbeFile = { root: "workspace", path: "../outside.md", text: "x" };

  await expect(makeHome(() => [...FILES, escaping])).rejects.toThrow("escapes its workspace");

  expect(tmp.leftovers()).toEqual([]);
});
