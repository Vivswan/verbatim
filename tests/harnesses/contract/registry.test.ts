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
// The fourth is the model strings the same three places name per pinned harness: README's models cell and
// GAPS.md's gated-models row must list exactly the pins', else a page claims a string no run proves or hides one.
// The fifth is the version: a pin's version and GAPS.md's verified-version row must name the version the plug-in's
// record is verified at, the one home, which the nightly's bump moves with the pin; a pin behind it would run the
// release tier at a version the plug-in no longer claims, and a row behind it would state one it no longer holds.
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
import { isDeepStrictEqual } from "node:util";
import { HARNESSES, harnessNamed } from "../../../src/harnesses/contract/registry.ts";
import { harness as example } from "../../../src/harnesses/example/harness/harness.ts";
import { pathsUnder } from "../../helpers/host/fs.ts";
import { gatedModels, rowKindsUnder, verifiedVersion } from "../../helpers/repo/gaps_rows.ts";
import { type ModelsReading, type Pin, pinsOf } from "../../helpers/repo/pins.ts";
import { harnessTable, listedModels } from "../../helpers/repo/readme.ts";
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

/** What each of `names` lacks in the three places, one line per omission, in the names' order. */
function unlisted(names: readonly string[], documents: Documents): string[] {
  const rows = harnessTable(documents.readme)?.rows;
  const pinned = new Set(pinsOf(documents.pins).map((pin) => pin.plugin.name));
  const places: readonly [place: string, has: (name: string) => boolean][] = [
    ["its row in README.md's harness table", (name) => rows?.has(name) === true],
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

function listed(models: readonly string[]): string {
  return models.length === 0 ? "none" : models.join(", ");
}

// What a page's reading of one harness's strings holds against its pin: the reading's own failure, or the two lists
// where they differ; nothing where they agree.
function disagreement(
  pin: Pin,
  page: string,
  place: string,
  read: ModelsReading,
): string | undefined {
  const name = pin.plugin.name;
  if (read.failure !== undefined) return `${name}: ${read.failure}`;
  if (isDeepStrictEqual(read.models, pin.models)) return undefined;

  return `${name}: ${page}'s ${place} lists ${listed(read.models)}; the pins list ${listed(pin.models)}`;
}

/** Where README's models cell or GAPS.md's gated-models row of a pinned harness differs from its pin, one line each, in the pins' order. */
function modelsDisagreements(documents: Documents): string[] {
  return pinsOf(documents.pins).flatMap((pin) => {
    const name = pin.plugin.name;

    return [
      disagreement(pin, "README.md", "models cell", listedModels(documents.readme, name)),
      disagreement(pin, "GAPS.md", "gated-models row", gatedModels(documents.gaps, name)),
    ].filter((line) => line !== undefined);
  });
}

// What the pins file and GAPS.md say of one plug-in's version against the version its record is verified at: the
// row's own failure, or each copy that differs with both values; nothing where the three agree.
function versionDisagreement(pin: Pin, gaps: string): string[] {
  const { name, verifiedVersion: verified } = pin.plugin;
  const claim = `the plug-in is verified at ${verified}`;
  const read = verifiedVersion(gaps, name);
  const lines: string[] = [];
  if (pin.version !== verified) lines.push(`${name}: ${PINS_FILE} pins ${pin.version}; ${claim}`);
  if (read.failure !== undefined) {
    lines.push(`${name}: ${read.failure}`);
  } else if (read.version !== verified) {
    lines.push(`${name}: GAPS.md's verified-version row names ${read.version}; ${claim}`);
  }

  return lines;
}

/** Where a pin's version or GAPS.md's verified-version row differs from the version the plug-in is verified at, one line each, in the pins' order. */
function versionDisagreements(documents: Documents): string[] {
  return pinsOf(documents.pins).flatMap((pin) => versionDisagreement(pin, documents.gaps));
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

test("the control for none yet: a session the example wrote reads back and names its file, and laid into another home it is the session that home means", async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "verbatim-registry-written-"));
  const target = { home: join(root.path, "home"), workspace: join(root.path, "workspace") };
  const written = await example.session.write(sessionWith([]), exampleProfile(), target);
  const laid = join(root.path, "laid");

  expect(await example.session.read(target.home, written.sessionId)).toBeDefined();
  expect(example.session.files(target.home, written.sessionId)).toEqual(written.paths);

  await example.session.lay(written.paths[0] ?? "", laid);
  expect(example.session.pick(laid)).toBe(written.sessionId);
  expect(await example.session.read(laid, written.sessionId)).toEqual(
    await example.session.read(target.home, written.sessionId),
  );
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
    pins: '{ "opencode": { "version": "1.0.0", "models": [] }, "claude-code": { "version": "2.0.0", "models": [] } }',
  };

  expect(unlisted(["opencode", "claude-code", "codex"], documents)).toEqual([
    "claude-code lacks its row in README.md's harness table",
    "codex lacks its ## section in GAPS.md",
    `codex lacks its pin in ${PINS_FILE}`,
  ]);
});

test("README's models cell and GAPS.md's gated-models row of every pinned harness list the pins' strings, which the gate builds and judges beyond the probe name", () => {
  expect(modelsDisagreements(documentsUnder(REPO_ROOT))).toEqual([]);
});

// Hand-written pages over registered names: a string missing from a cell, one extra in a cell and a row, one
// misspelled in a row, and a section without the row, each named with both lists where there are two.
test("the controls: a missing, an extra, a misspelled, and an absent list are each named against the pins", () => {
  const documents: Documents = {
    readme: [
      "## Harnesses",
      "",
      "| Harness       | `request` (next turn)                           | `models` (gated)       |",
      "| ------------- | ----------------------------------------------- | ---------------------- |",
      "| `claude-code` | [`--live`; derived served](GAPS.md#claude-code) | `claude-sonnet-4-5`    |",
      "| `codex`       | [`--live`; derived served](GAPS.md#codex)       | probe name only        |",
      "| `opencode`    | [`--live`; derived served](GAPS.md#opencode)    | `gpt-5`, `gpt-5-mini`  |",
      "| `antigravity` | [`--live`; derived served](GAPS.md#antigravity) | probe name only        |",
      "",
    ].join("\n"),
    gaps: [
      "## claude-code",
      "",
      "### settled",
      "",
      "- `gated-models` `claude-sonnet-4-5` and `claude-opus-5`",
      "",
      "## codex",
      "",
      "### settled",
      "",
      "- `gated-models` `gpt-5`",
      "",
      "## opencode",
      "",
      "### settled",
      "",
      "- `gated-models` `gpt-5-mimi`",
      "",
      "## antigravity",
      "",
      "### settled",
      "",
      "- `billing` no gated-models row",
      "",
    ].join("\n"),
    pins: JSON.stringify({
      "claude-code": { version: "2.0.0", models: ["claude-sonnet-4-5", "claude-opus-5"] },
      codex: { version: "1.0.0", models: [] },
      opencode: { version: "1.0.0", models: ["gpt-5-mini"] },
      antigravity: { version: "1.0.0", models: [] },
    }),
  };

  expect(modelsDisagreements(documents)).toEqual([
    "claude-code: README.md's models cell lists claude-sonnet-4-5; the pins list claude-sonnet-4-5, claude-opus-5",
    "codex: GAPS.md's gated-models row lists gpt-5; the pins list none",
    "opencode: README.md's models cell lists gpt-5, gpt-5-mini; the pins list gpt-5-mini",
    "opencode: GAPS.md's gated-models row lists gpt-5-mimi; the pins list gpt-5-mini",
    "antigravity: GAPS.md antigravity has 0 - `gated-models` rows under ### settled, not one",
  ]);
});

test("every pin's version and GAPS.md's verified-version row name the version the plug-in's record is verified at, which the nightly's bump moves together", () => {
  expect(versionDisagreements(documentsUnder(REPO_ROOT))).toEqual([]);
});

// Hand-written pages over registered names, each pin or row off the plug-in's version its own way: a pin behind
// the plug-in beside a row that agrees (a bullet's span under it counting for nothing), a row naming another
// version, a row of two spans, and a section without the row.
test("the controls: a pin at another version, a row at another version, a row of two spans, and an absent row are each named against the plug-in", () => {
  const verified = (name: string): string => harnessNamed(name).verifiedVersion;
  const other = (name: string): string => `${verified(name)}-other`;
  const documents: Documents = {
    readme: "",
    gaps: [
      "## claude-code",
      "",
      "### settled",
      "",
      `- \`verified-version\` \`${verified("claude-code")}\`, the version the record is verified at`,
      "  - a bullet whose span, `9.9.9`, is no span of the row's own",
      "",
      "## codex",
      "",
      "### settled",
      "",
      `- \`verified-version\` \`${other("codex")}\`, the version the record is verified at`,
      "",
      "## opencode",
      "",
      "### settled",
      "",
      `- \`verified-version\` \`${verified("opencode")}\` and \`${other("opencode")}\`, two versions`,
      "",
      "## antigravity",
      "",
      "### settled",
      "",
      "- `store-version` no verified-version row",
      "",
    ].join("\n"),
    pins: JSON.stringify({
      "claude-code": { version: other("claude-code"), models: [] },
      codex: { version: verified("codex"), models: [] },
      opencode: { version: verified("opencode"), models: [] },
      antigravity: { version: verified("antigravity"), models: [] },
    }),
  };

  expect(versionDisagreements(documents)).toEqual([
    `claude-code: ${PINS_FILE} pins ${other("claude-code")}; the plug-in is verified at ${verified("claude-code")}`,
    `codex: GAPS.md's verified-version row names ${other("codex")}; the plug-in is verified at ${verified("codex")}`,
    "opencode: GAPS.md opencode's `verified-version` row has 2 code spans past its kind, not one",
    "antigravity: GAPS.md antigravity has 0 - `verified-version` rows under ### settled, not one",
  ]);
});
