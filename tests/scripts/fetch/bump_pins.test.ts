// The nightly's pin bump joins the artifacts the release gate uploads at latest (one file per green harness, named
// for it, holding the version) with the three places under the repository root that name a harness's version: the
// pins file, the plug-in's verified-version.json, and its GAPS.md verified-version row. Every edit is computed
// before one is written, so a place without its line leaves every file as laid, byte for byte. Each page laid here
// carries the row's spans in a prose item and inside a fence, neither a row to the census, and both must move
// nothing. The last test runs the bump over a scratch copy of the repository's own three places, each pin moved to a
// version derived from its own, so the shapes it moves are the ones the tree has and no real bump collides with it.
import { expect, test } from "bun:test";
import {
  copyFileSync,
  mkdirSync,
  mkdtempDisposableSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { Harness } from "../../../src/harnesses/contract/records.ts";
import { harnessNamed } from "../../../src/harnesses/contract/registry.ts";
import { verifiedVersion } from "../../helpers/repo/gaps_rows.ts";
import { pinsOf } from "../../helpers/repo/pins.ts";

const REPO_ROOT = resolve(import.meta.dir, "..", "..", "..");
const SCRIPT = join(REPO_ROOT, "scripts", "bump_pins.ts");
const PINS_PATH = "tests/e2e/gate/pins.json";
const GAPS_PATH = "GAPS.md";
// The plug-ins the cases pin or append, each laid into the scratch root with its data file and its section.
const LAID = ["opencode", "example", "codex"].map(harnessNamed);
const OPENCODE = harnessNamed("opencode");
// The version a control moves a plug-in to, derived from its own, so a real bump never lands on it.
const movedFrom = (version: string): string => `${version}-moved`;
const PINNED = [
  "{",
  '  "opencode": { "version": "2.6.7", "models": ["claude-opus-5"] },',
  '  "example": { "version": "1.0.0", "models": [] }',
  "}",
  "",
].join("\n");
const SHORT = '{\n  "example": { "version": "1.0.0", "models": [] }\n}\n';
const WIDE_MODELS =
  '["claude-sonnet-4-5", "claude-opus-5", "claude-haiku-4-5", "claude-opus-4-5-20251101"]';
const CASES: readonly [
  name: string,
  pinned: string,
  artifacts: Readonly<Record<string, string>>,
  moved: string,
  written: string,
  versions: Readonly<Record<string, string>>,
][] = [
  [
    "a pin that moved is written to the three places with its models kept and reported, and one that did not is neither",
    PINNED,
    { opencode: "2.6.8\n", example: "1.0.0\n" },
    "opencode@2.6.8",
    [
      "{",
      '  "opencode": { "version": "2.6.8", "models": ["claude-opus-5"] },',
      '  "example": { "version": "1.0.0", "models": [] }',
      "}",
      "",
    ].join("\n"),
    { opencode: "2.6.8" },
  ],
  ["an empty artifact directory moves nothing", PINNED, {}, "", PINNED, {}],
  ["an empty version file moves nothing", PINNED, { opencode: "\n" }, "", PINNED, {}],
  [
    "a harness not yet pinned is appended after the pinned ones, with no models, its two other places moved too",
    PINNED,
    { codex: "0.180.0" },
    "codex@0.180.0",
    [
      "{",
      '  "opencode": { "version": "2.6.7", "models": ["claude-opus-5"] },',
      '  "example": { "version": "1.0.0", "models": [] },',
      '  "codex": { "version": "0.180.0", "models": [] }',
      "}",
      "",
    ].join("\n"),
    { codex: "0.180.0" },
  ],
  [
    "a harness whose line runs past the formatter's width is written broken as biome ci wants it",
    `{\n  "opencode": { "version": "2.6.7", "models": ${WIDE_MODELS} }\n}\n`,
    { opencode: "2.6.8" },
    "opencode@2.6.8",
    [
      "{",
      '  "opencode": {',
      '    "version": "2.6.8",',
      `    "models": ${WIDE_MODELS}`,
      "  }",
      "}",
      "",
    ].join("\n"),
    { opencode: "2.6.8" },
  ],
  [
    "a file of one short pin stays one line per harness, since the printer's newline after the brace keeps it expanded where biome folds a one-line file that fits",
    SHORT,
    { example: "1.1.0" },
    "example@1.1.0",
    '{\n  "example": { "version": "1.1.0", "models": [] }\n}\n',
    { example: "1.1.0" },
  ],
];

/** What a plug-in's two other places name under a root: its data file parsed whole, and its GAPS.md row's version as the registry census reads it. */
interface Named {
  readonly data: unknown;
  readonly gaps: string | undefined;
}

/** The three files of one plug-in's scratch tree as text, for the byte-identical controls. */
interface Laid {
  readonly pins: string;
  readonly page: string;
  readonly data: string;
}

// The row of a plug-in's page, at the version the registry has, so the scratch page says what the imported plug-in does.
function rowOf(plugin: Harness): string {
  return `- \`verified-version\` \`${plugin.verifiedVersion}\`, the version the record is verified at`;
}

// The data file as the template has it, at the version the registry has.
function dataOf(plugin: Harness): string {
  return `{ "version": "${plugin.verifiedVersion}" }\n`;
}

// A page of one settled list per plug-in: the row the bump moves beside one it must leave, a prose item mentioning
// the row's spans, and the row's syntax inside a fence, the last two no rows to the census.
function gapsOf(plugins: readonly Harness[]): string {
  return [
    "# Gaps",
    "",
    ...plugins.flatMap((plugin) => [
      `## ${plugin.name}`,
      "",
      "### settled",
      "",
      rowOf(plugin),
      "- see `verified-version` `0.0.0` above: a mention in prose, opening with no code span, which is no row",
      "- `store-version` a row naming no version",
      "",
      "```text",
      "- `verified-version` `0.0.0`, an example inside a fence",
      "```",
      "",
    ]),
  ].join("\n");
}

function dataPath(root: string, plugin: Harness): string {
  return join(root, "src", "harnesses", plugin.name, "harness", "verified-version.json");
}

function writeUnder(file: string, text: string): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
}

// The scratch tree: the artifacts, one file per harness, and a repository root holding the three places for every
// laid plug-in. Returns the two paths the bump takes.
function laid(
  scratch: string,
  artifacts: Readonly<Record<string, string>>,
  pinned: string = PINNED,
): [directory: string, root: string] {
  const directory = join(scratch, "artifacts");
  const root = join(scratch, "repo");
  mkdirSync(directory);
  for (const [name, version] of Object.entries(artifacts)) {
    writeFileSync(join(directory, name), version);
  }
  writeUnder(join(root, PINS_PATH), pinned);
  writeUnder(join(root, GAPS_PATH), gapsOf(LAID));
  for (const plugin of LAID) writeUnder(dataPath(root, plugin), dataOf(plugin));

  return [directory, root];
}

function bump(
  directory: string,
  root: string,
): { code: number | null; stdout: string; stderr: string } {
  const child = Bun.spawnSync([process.execPath, SCRIPT, directory, root], {
    stdout: "pipe",
    stderr: "pipe",
  });

  return {
    code: child.exitCode,
    stdout: child.stdout.toString(),
    stderr: child.stderr.toString(),
  };
}

function named(root: string, plugin: Harness): Named {
  return {
    data: JSON.parse(readFileSync(dataPath(root, plugin), "utf8")),
    gaps: verifiedVersion(readFileSync(join(root, GAPS_PATH), "utf8"), plugin.name).version,
  };
}

function laidTexts(root: string, plugin: Harness): Laid {
  return {
    pins: readFileSync(join(root, PINS_PATH), "utf8"),
    page: readFileSync(join(root, GAPS_PATH), "utf8"),
    data: readFileSync(dataPath(root, plugin), "utf8"),
  };
}

// What every laid plug-in's two places name: the versions given, else the plug-in's own, as laid.
function expectNamed(root: string, versions: Readonly<Record<string, string>>): void {
  for (const plugin of LAID) {
    const version = versions[plugin.name] ?? plugin.verifiedVersion;

    expect(named(root, plugin), plugin.name).toEqual({ data: { version }, gaps: version });
  }
}

test.each(CASES)("%s", (_name, pinned, artifacts, moved, written, versions) => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-bump-pins-"));
  const [directory, root] = laid(scratch.path, artifacts, pinned);

  const outcome = bump(directory, root);

  expect(outcome).toEqual({ code: 0, stdout: `${moved}\n`, stderr: "" });
  expect(readFileSync(join(root, PINS_PATH), "utf8")).toBe(written);
  expectNamed(root, versions);
});

test("an artifact directory that is not there moves nothing, and a path that is there and is no directory fails instead of passing as nothing green", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-bump-pins-"));
  const [, root] = laid(scratch.path, {});
  const before = laidTexts(root, OPENCODE);

  const absent = bump(join(scratch.path, "absent"), root);
  const notDirectory = bump(join(root, PINS_PATH), root);

  expect(absent).toEqual({ code: 0, stdout: "\n", stderr: "" });
  expect(notDirectory.code).not.toBe(0);
  expect(notDirectory.stdout).toBe("");
  expect(laidTexts(root, OPENCODE)).toEqual(before);
});

// Refusals on the way in, each by name, every file left as laid: a version outside the reference grammar, an
// artifact naming no plug-in, and a pins file naming none, refused under its path by the tiers' own parser.
const REFUSED: readonly [
  name: string,
  artifacts: Readonly<Record<string, string>>,
  pinned: string,
  stderr: (root: string) => RegExp | string,
][] = [
  [
    "a version outside the reference grammar",
    { opencode: "2.6 beta" },
    PINNED,
    () => /malformed harness reference "opencode@2.6 beta"/,
  ],
  ["an artifact naming no plug-in", { nope: "1.0.0" }, PINNED, () => /unknown harness "nope"/],
  [
    "a pins file naming no plug-in",
    { opencode: "2.6.8" },
    '{\n  "nope": { "version": "1.0.0", "models": [] }\n}\n',
    (root) =>
      `bump_pins: ${join(root, PINS_PATH)}: unknown harness "nope"; \`verbatim harnesses\` lists them\n`,
  ],
];

test.each(REFUSED)(
  "%s is refused by name, and every file is left as laid",
  (_name, artifacts, pinned, stderr) => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-bump-pins-"));
    const [directory, root] = laid(scratch.path, artifacts, pinned);
    const before = laidTexts(root, OPENCODE);

    const outcome = bump(directory, root);

    expect(outcome.code).toBe(1);
    expect(outcome.stdout).toBe("");
    expect(outcome.stderr).toMatch(stderr(root));
    expect(laidTexts(root, OPENCODE)).toEqual(before);
  },
);

// The controls for the whole-or-nothing write, each failing by name with every file as laid, the pins file and the
// page included, whose edits the bump could compute: a data file naming another version than the registry has or
// off its shape; a page whose row names another version, or whose section lacks the row, holds it twice, holds it
// under another list, or is missing.
const BROKEN: readonly [
  name: string,
  data: (text: string) => string,
  gaps: (text: string) => string,
  message: string,
][] = [
  [
    "a data file naming another version than the registry has",
    () => '{ "version": "0.0.1" }\n',
    (text) => text,
    `src/harnesses/opencode/harness/verified-version.json names "0.0.1", not the "${OPENCODE.verifiedVersion}" the registry has`,
  ],
  [
    "a data file off its shape",
    () => '{ "version": 1 }\n',
    (text) => text,
    "src/harnesses/opencode/harness/verified-version.json: not an object of one string version at /version: must be string",
  ],
  [
    "a section whose row names another version than the registry has",
    (text) => text,
    (text) =>
      text.replace(rowOf(OPENCODE), rowOf(OPENCODE).replace(OPENCODE.verifiedVersion, "0.0.1")),
    `GAPS.md: ## opencode's \`verified-version\` row names 0.0.1, not the ${OPENCODE.verifiedVersion} the registry has`,
  ],
  [
    "a section without the row",
    (text) => text,
    (text) =>
      text.replace(rowOf(OPENCODE), rowOf(OPENCODE).replace("verified-version", "verified")),
    "GAPS.md opencode has 0 - `verified-version` rows under ### settled, not one",
  ],
  [
    "a section with the row twice",
    (text) => text,
    (text) => text.replace("- `store-version` a row naming no version", rowOf(OPENCODE)),
    "GAPS.md opencode has 2 - `verified-version` rows under ### settled, not one",
  ],
  [
    "a section holding the row under another list",
    (text) => text,
    (text) => text.replace("## opencode\n\n### settled", "## opencode\n\n### open"),
    "GAPS.md opencode has 0 - `verified-version` rows under ### settled, not one",
  ],
  [
    "a page without the section",
    (text) => text,
    (text) => text.replace("## opencode", "## open-code"),
    "GAPS.md has no ## opencode section",
  ],
];

test.each(BROKEN)(
  "%s fails by name, and every file is left as laid",
  (_name, data, gaps, message) => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-bump-pins-"));
    const [directory, root] = laid(scratch.path, { opencode: movedFrom(OPENCODE.verifiedVersion) });
    const page = join(root, GAPS_PATH);
    writeFileSync(dataPath(root, OPENCODE), data(dataOf(OPENCODE)));
    writeFileSync(page, gaps(readFileSync(page, "utf8")));
    const before = laidTexts(root, OPENCODE);

    const outcome = bump(directory, root);

    expect(outcome).toEqual({ code: 1, stdout: "", stderr: `bump_pins: ${message}\n` });
    expect(laidTexts(root, OPENCODE)).toEqual(before);
  },
);

test("the bump reaches the repository's own three places: a scratch copy of them, with every shipped pin moved to a version of its own, names it in each", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-bump-pins-"));
  const directory = join(scratch.path, "artifacts");
  const root = join(scratch.path, "repo");
  const pins = pinsOf(readFileSync(join(REPO_ROOT, PINS_PATH), "utf8"));
  mkdirSync(directory);
  for (const { plugin, version } of pins) {
    writeFileSync(join(directory, plugin.name), `${movedFrom(version)}\n`);
    mkdirSync(dirname(dataPath(root, plugin)), { recursive: true });
    copyFileSync(dataPath(REPO_ROOT, plugin), dataPath(root, plugin));
  }
  mkdirSync(dirname(join(root, PINS_PATH)), { recursive: true });
  copyFileSync(join(REPO_ROOT, PINS_PATH), join(root, PINS_PATH));
  copyFileSync(join(REPO_ROOT, GAPS_PATH), join(root, GAPS_PATH));

  const outcome = bump(directory, root);

  expect(outcome).toEqual({
    code: 0,
    stdout: `${pins.map(({ plugin, version }) => `${plugin.name}@${movedFrom(version)}`).join(", ")}\n`,
    stderr: "",
  });
  expect(pinsOf(readFileSync(join(root, PINS_PATH), "utf8")).map((pin) => pin.version)).toEqual(
    pins.map(({ version }) => movedFrom(version)),
  );
  for (const { plugin, version } of pins) {
    expect(named(root, plugin), plugin.name).toEqual({
      data: { version: movedFrom(version) },
      gaps: movedFrom(version),
    });
  }
});
