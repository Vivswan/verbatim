// `readings` through the library: the list is relative to the two directories the caller names, the harness home
// placed where the plug-in keeps it by default under the user home, a location outside both absolute under its
// own home, a path the placement's own configuration names listed as that configuration stands, the directories
// resolved as a request resolves its roots, and a workspace inside a repository refused as a request refuses it. A
// caller laying placements reads nothing else of the contract, so a drift in any of these shows here first.
import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempDisposableSync, realpathSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { attempt } from "es-toolkit";
import { type Reading, readings, resolveHarness } from "../../../src/api/entry/index.ts";
import { STORE_CAP } from "../../helpers/host/constants.ts";
import { layUnder } from "../../helpers/host/fs.ts";

setDefaultTimeout(STORE_CAP);

test("the harness home's paths are spelled under the user home, the workspace's under the workspace, an ancestor's elsewhere and absolute, and a file config.toml names is listed as the configuration stands", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-api-readings-"));
  const root = realpathSync(scratch.path);
  const workspace = join(root, "project");
  const userHome = join(root, "home");
  mkdirSync(workspace);
  mkdirSync(userHome);

  const claudeCode = readings({
    harness: await resolveHarness({ harness: { name: "claude-code" } }),
    workspace,
    userHome,
  });
  expect(claudeCode).toContainEqual({ home: "user", path: ".claude/skills", kind: "skill root" });
  expect(claudeCode).toContainEqual({
    home: "workspace",
    path: "CLAUDE.md",
    kind: "instruction file",
  });
  // The ancestors' instruction files lie outside both directories here, so they are listed elsewhere, absolute.
  expect(claudeCode).toContainEqual({
    home: "elsewhere",
    path: join(root, "CLAUDE.md"),
    kind: "instruction file",
  });
  expect(
    claudeCode.every((reading) =>
      reading.home === "elsewhere" ? isAbsolute(reading.path) : !reading.path.startsWith(".."),
    ),
  ).toBe(true);

  const codex = await resolveHarness({ harness: { name: "codex" } });
  const bare = readings({ harness: codex, workspace, userHome });
  layUnder(userHome, {
    ".codex/config.toml": 'experimental_compact_prompt_file = "~/prompts/compact.md"\n',
  });
  const configured = readings({ harness: codex, workspace, userHome });
  const named: Reading = { home: "user", path: "prompts/compact.md", kind: "config file" };
  expect(bare).not.toContainEqual(named);
  expect(configured).toContainEqual(named);
});

test("a {file:} token of opencode's user configuration is listed at its file as a config file, beside the home entry that lays the same file under another kind, and one naming no file is listed as probed", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-api-readings-"));
  const root = realpathSync(scratch.path);
  const workspace = join(root, "project");
  const userHome = join(root, "home");
  mkdirSync(workspace);
  mkdirSync(userHome);
  const harness = await resolveHarness({ harness: { name: "opencode" } });
  const instructions: Reading = {
    home: "user",
    path: ".config/opencode/AGENTS.md",
    kind: "instruction file",
  };
  const configured: Reading = { ...instructions, kind: "config file" };
  const missing: Reading = {
    home: "user",
    path: ".config/opencode/missing.txt",
    kind: "config file",
  };

  const bare = readings({ harness, workspace, userHome });
  expect(bare).toContainEqual(instructions);
  expect(bare).not.toContainEqual(configured);
  expect(bare).not.toContainEqual(missing);

  layUnder(userHome, {
    ".config/opencode/AGENTS.md": "Answer briefly.\n",
    ".config/opencode/opencode.json":
      '{ "$schema": {file:AGENTS.md}, "theme": {file:missing.txt} }\n',
  });
  const named = readings({ harness, workspace, userHome });
  expect(named).toContainEqual(instructions);
  expect(named).toContainEqual(configured);
  expect(named).toContainEqual(missing);
});

test("a workspace spelled through a link is resolved as a request resolves it: the memory file's slug is the real directory's", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-api-readings-"));
  const root = realpathSync(scratch.path);
  const workspace = join(root, "project");
  const alias = join(root, "alias");
  const userHome = join(root, "home");
  mkdirSync(workspace);
  mkdirSync(userHome);
  symlinkSync(workspace, alias);
  const harness = await resolveHarness({ harness: { name: "claude-code" } });

  const memoryOf = (at: string): string | undefined =>
    readings({ harness, workspace: at, userHome }).find((reading) => reading.kind === "memory file")
      ?.path;

  expect(memoryOf(alias)).toBe(memoryOf(workspace));
  expect(memoryOf(workspace)).not.toContain("alias");
});

test("a workspace inside a repository is refused by name, as a request refuses it, since the derive reads it nowhere", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-api-readings-"));
  const root = realpathSync(scratch.path);
  const workspace = join(root, "checkout", "inner");
  const userHome = join(root, "home");
  mkdirSync(join(root, "checkout", ".git"), { recursive: true });
  mkdirSync(workspace);
  mkdirSync(userHome);
  const harness = await resolveHarness({ harness: { name: "example" } });

  const [refused] = attempt(() => readings({ harness, workspace, userHome }));
  expect(refused).toBeInstanceOf(Error);
  expect((refused as Error).message).toContain("is inside the repository at");
});
