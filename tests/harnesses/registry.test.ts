// A harness name outside its own folder and the registry is a leak of the plug-in boundary: the sandbox, the
// profile, or the CLI would be special-casing one harness, and adding a harness would take more than one folder and
// one registry line. Registered plug-ins join the checked set by themselves; the static list is for names not yet
// registered and for aliases. Prose counts too: a comment under src/ avoids every registered name, the example
// plug-in's included. A name is matched at its own word boundaries only, so `codeX` is not codex while
// `launchAntiGravity` is antigravity. The guard takes a root, so the planted case runs against a scratch tree.
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { HARNESSES } from "../../src/harnesses/registry.ts";
import { pathsUnder } from "../shared/paths_under.ts";

const SRC = resolve(import.meta.dir, "../../src");
const REGISTRY = "harnesses/registry.ts";
const CAMEL_BOUNDARY = /([a-z0-9])([A-Z])/g;
const STATIC_NAMES: readonly {
  readonly name: string;
  readonly words: readonly string[];
  readonly folder: string;
}[] = [
  { name: "claude-code", words: ["claude", "code"], folder: "claude-code" },
  { name: "codex", words: ["codex"], folder: "codex" },
  { name: "opencode", words: ["open", "code"], folder: "opencode" },
  { name: "antigravity", words: ["anti", "gravity"], folder: "antigravity" },
  { name: "agy", words: ["agy"], folder: "antigravity" },
];
const NAMES = [
  ...STATIC_NAMES,
  ...HARNESSES.map((harness) => ({
    name: harness.name,
    words: harness.name.split("-"),
    folder: harness.name,
  })).filter((entry) => STATIC_NAMES.every((known) => known.name !== entry.name)),
];

function wordsOf(text: string): string {
  return text.replace(CAMEL_BOUNDARY, "$1-$2").toLowerCase();
}

function patternFor(words: readonly string[]): RegExp {
  return new RegExp(`(?<![a-z])${words.join("[^a-z0-9]?")}(?![a-z])`);
}

function mentionsOutsideOwnFolder(root: string): string[] {
  const findings: string[] = [];
  for (const path of pathsUnder(root, (entry) => entry.isFile() && entry.name.endsWith(".ts"))) {
    if (path === REGISTRY) continue;

    const text = wordsOf(readFileSync(join(root, path), "utf8"));
    for (const { name, words, folder } of NAMES) {
      if (path.startsWith(`harnesses/${folder}/`)) continue;
      if (patternFor(words).test(text)) findings.push(`${path} names ${name}`);
    }
  }

  return findings;
}

test("no harness name appears under src/ outside its own folder and the registry", () => {
  expect(mentionsOutsideOwnFolder(SRC)).toEqual([]);
});

test("every spelling is seen, a cross-harness mention included; unrelated names, data files, and allowed places pass", () => {
  const root = mkdtempSync(join(tmpdir(), "verbatim-registry-guard-"));
  try {
    mkdirSync(join(root, "sandbox"));
    mkdirSync(join(root, "harnesses", "codex"), { recursive: true });
    writeFileSync(join(root, "sandbox", "home.ts"), "const home = env.CODEX_HOME;\n");
    writeFileSync(
      join(root, "sandbox", "run.ts"),
      "const codexHome = home;\nfunction launchOpenCode(): void {}\nfunction launchAntiGravity(): void {}\n",
    );
    writeFileSync(
      join(root, "sandbox", "fence.ts"),
      "const codeX = 1;\nconst code_x = 2;\nconst code = { x: 3 };\nexport const sum = codeX + code_x + code.x;\n",
    );
    writeFileSync(
      join(root, "harnesses", "codex", "launch.ts"),
      "const home = env.CODEX_HOME; // unlike Claude Code's\n",
    );
    writeFileSync(join(root, REGISTRY), 'import { harness as codex } from "./codex/harness.ts";\n');
    writeFileSync(
      join(root, "harnesses", "codex", "descriptor.json"),
      '{"enum": "MODEL_CODEX_LEGACY", "note": "opencode and antigravity"}\n',
    );

    expect(mentionsOutsideOwnFolder(root)).toEqual([
      "harnesses/codex/launch.ts names claude-code",
      "sandbox/home.ts names codex",
      "sandbox/run.ts names codex",
      "sandbox/run.ts names opencode",
      "sandbox/run.ts names antigravity",
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("no two registered plug-ins share a name, or the CLI would pick one silently", () => {
  const names = HARNESSES.map((harness) => harness.name);

  expect(new Set(names).size).toBe(names.length);
});
