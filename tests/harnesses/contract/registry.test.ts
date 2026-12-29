// A harness name outside its own folder and the registry is a leak of the plug-in boundary: the sandbox, the
// profile, or the CLI would be special-casing one harness, and adding a harness would take more than one folder and
// one registry line. Registered plug-ins join the checked set by themselves; the static list is for names not yet
// registered and for aliases. Prose counts too: a comment under src/ avoids every registered name, the example
// plug-in's included. A name is matched at its own word boundaries only, so `codeX` is not codex while
// `launchAntiGravity` is antigravity. The guard takes a root, so the planted case runs against a scratch tree.
// The second concern is the contract line every plug-in must keep: an unwritten session in an empty home reads
// as none yet, with no files, without a throw, since the probe reads the session before its first turn; and only
// absence is none yet, so a home that cannot be a store refuses rather than passing as unwritten.
// The third concern is the three places outside the registry that list the shipped plug-ins, which nothing else
// ties to it: a plug-in registered without its README row or its GAPS.md section ships undocumented, and one
// without its pin runs outside the release gate. The example is the template and sits in none of them. The check
// takes the three texts, so the control plants each omission beside a mention that must not count.
import { expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempDisposableSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { HARNESSES } from "../../../src/harnesses/contract/registry.ts";
import { harness as example } from "../../../src/harnesses/example/harness/harness.ts";
import { pinsOf } from "../../e2e/helpers/pins.ts";
import { rowKindsUnder } from "../../helpers/gaps_rows.ts";
import { pathsUnder } from "../../helpers/paths_under.ts";
import { exampleProfile, sessionWith } from "../example/harness/fixtures.ts";

const REPO_ROOT = resolve(import.meta.dir, "../../..");
const SRC = join(REPO_ROOT, "src");
const REGISTRY = "harnesses/contract/registry.ts";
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
const SHIPPED = HARNESSES.filter((harness) => harness !== example).map((harness) => harness.name);
const README_SECTION = "Harnesses";
const SECTION_LEVEL = 2;
const PINS_FILE = "tests/e2e/gate/pins.json";

/** The three documents that list the shipped plug-ins, as their text. */
interface Documents {
  readonly readme: string;
  readonly gaps: string;
  readonly pins: string;
}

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

// The first cell of each row of the first table under the README's `## Harnesses` heading, as bun's markdown parser
// reads the page, so a name in prose, in a later table, or on a line the parser takes for no row counts for nothing.
// The callbacks fire after their children: a row's first cell is the first `td` since the last `tr`, and the cells
// of the first table arrive before any `table` has.
function readmeRows(readme: string): Set<string> {
  const rows = new Set<string>();
  let inside = false;
  let tables = 0;
  let first = true;
  Bun.markdown.render(readme, {
    heading: (children, { level }) => {
      inside = level === SECTION_LEVEL && children === README_SECTION;
      tables = 0;
      return "";
    },
    table: () => {
      tables += 1;
      return "";
    },
    tr: () => {
      first = true;
      return "";
    },
    td: (children) => {
      if (inside && tables === 0 && first) rows.add(children);
      first = false;
      return "";
    },
  });

  return rows;
}

/** What each of `names` lacks in the three places, one line per omission, in the names' order. */
function unlisted(names: readonly string[], documents: Documents): string[] {
  const rows = readmeRows(documents.readme);
  const pinned = new Set(pinsOf(documents.pins).map(([plugin]) => plugin.name));
  const places: readonly [place: string, has: (name: string) => boolean][] = [
    ["its row in README.md's harness table", (name) => rows.has(name)],
    ["its ## section in GAPS.md", (name) => rowKindsUnder(documents.gaps, name) !== undefined],
    [`its pin in ${PINS_FILE}`, (name) => pinned.has(name)],
  ];

  const findings: string[] = [];
  for (const name of names) {
    for (const [place, has] of places) {
      if (!has(name)) findings.push(`${name} lacks ${place}`);
    }
  }

  return findings;
}

function documentsUnder(root: string): Documents {
  return {
    readme: readFileSync(join(root, "README.md"), "utf8"),
    gaps: readFileSync(join(root, "GAPS.md"), "utf8"),
    pins: readFileSync(join(root, PINS_FILE), "utf8"),
  };
}

test("no harness name appears under src/ outside its own folder and the registry", () => {
  expect(mentionsOutsideOwnFolder(SRC)).toEqual([]);
});

test("every spelling is seen, a cross-harness mention included; unrelated names, data files, and allowed places pass", () => {
  const root = mkdtempSync(join(tmpdir(), "verbatim-registry-guard-"));
  try {
    mkdirSync(join(root, "sandbox"));
    mkdirSync(join(root, "harnesses", "codex"), { recursive: true });
    mkdirSync(join(root, "harnesses", "contract"));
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

test.each(HARNESSES.map((plugin) => [plugin.name, plugin] as const))(
  "%s mints a fresh id, and says none yet, with no files, for it in an empty home",
  async (_name, plugin) => {
    using home = mkdtempDisposableSync(join(tmpdir(), "verbatim-registry-none-yet-"));
    const id = plugin.session.mint();

    expect(id).not.toBe("");
    expect(plugin.session.mint()).not.toBe(id);
    expect(await plugin.session.read(home.path, id)).toBeUndefined();
    expect(plugin.session.files(home.path, id)).toEqual([]);
  },
);

test.each(HARNESSES.map((plugin) => [plugin.name, plugin] as const))(
  "%s: a home that is a file is not none yet; read, files, and pick raise ENOTDIR instead of answering absence",
  async (_name, plugin) => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-registry-file-home-"));
    const home = join(scratch.path, "home");
    writeFileSync(home, "not a directory");
    const id = plugin.session.mint();

    await expect(plugin.session.read(home, id)).rejects.toMatchObject({ code: "ENOTDIR" });
    expect(() => plugin.session.files(home, id)).toThrow(
      expect.objectContaining({ code: "ENOTDIR" }),
    );
    expect(() => plugin.session.pick(home)).toThrow(expect.objectContaining({ code: "ENOTDIR" }));
  },
);

test("the control for none yet: a session the example wrote reads back and names its file", async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "verbatim-registry-written-"));
  const target = { home: join(root.path, "home"), workspace: join(root.path, "workspace") };
  const written = await example.session.write(sessionWith([]), exampleProfile(), target);

  expect(await example.session.read(target.home, written.sessionId)).toBeDefined();
  expect(example.session.files(target.home, written.sessionId)).toEqual(written.paths);
});

test("every shipped plug-in has its row in the README's harness table, its section in GAPS.md, and its pin", () => {
  expect(unlisted(SHIPPED, documentsUnder(REPO_ROOT))).toEqual([]);
});

// Hand-written pages over registered names, since the gate's pin reader resolves each pin to its plug-in. Every
// mention outside the three places is a decoy for the omission beside it.
test("the controls: each omission is named, and a mention outside the three places counts for nothing", () => {
  const documents: Documents = {
    readme: [
      "# A tool",
      "",
      "`opencode`, `claude-code`, and `codex` convert sessions.",
      "",
      "## Harnesses",
      "",
      "| Harness    | `to` | `from` |",
      "| ---------- | ---- | ------ |",
      "| `opencode` | yes  | yes    |",
      "| `codex`    | yes  | yes    |",
      "",
      "| `claude-code` | yes | yes |",
      "",
      "| Binary        | Version |",
      "| ------------- | ------- |",
      "| `claude-code` | 2.0.0   |",
      "",
    ].join("\n"),
    gaps: [
      "# Gaps",
      "",
      "## opencode",
      "",
      "### slots",
      "",
      "- `cwd` the workspace path",
      "",
      "## claude-code",
      "",
      "### codex",
      "",
      "- `model` the model id",
      "",
    ].join("\n"),
    pins: '{ "opencode": "1.0.0", "claude-code": "2.0.0" }',
  };

  expect(unlisted(["opencode", "claude-code", "codex"], documents)).toEqual([
    "claude-code lacks its row in README.md's harness table",
    "codex lacks its ## section in GAPS.md",
    `codex lacks its pin in ${PINS_FILE}`,
  ]);
});
