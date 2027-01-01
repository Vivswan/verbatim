// The nightly's pin bump joins the artifacts the release gate uploads at latest (one folder per job, holding one
// file named for the job's harness with the version it was green at, empty where it was not) with the five places
// under the repository root that name a harness's version: the pins file, the plug-in's verified-version.json, its
// README.md version cell, its gaps page's verified-version row, and its authored fixture profiles. A harness moves when
// every job its pin names (its own and one per family member, under the family's route; a string in two families is two)
// reported green at one version; a missing job, a red one, two
// versions, or no pin at all hold it, named on stderr, and the green harnesses beside it move all the same. Every edit is computed before one is written, so a place without its line leaves
// every file as laid, byte for byte. Each GAPS page laid here carries the row's spans in a prose item and inside a
// fence, neither a row to the census, each README a second table and a cell spelling the version in prose, neither
// the cell, and each fixture folder a file that is no authored profile; all must move nothing. The last test runs
// the bump over a scratch copy of the repository's own five places, each pin moved to a version derived from its
// own, so the shapes it moves are the ones the tree has and no real bump collides with it.
import { expect, setDefaultTimeout, test } from "bun:test";
import {
  copyFileSync,
  mkdirSync,
  mkdtempDisposableSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { identity, range } from "es-toolkit";
import { REPO_ROOT } from "../../../scripts/bundle_entries.ts";
import type { Harness } from "../../../src/harnesses/contract/harness/harness.ts";
import { harnessNamed } from "../../../src/harnesses/contract/harness/registry.ts";
import { CLI_CAP } from "../../helpers/host/constants.ts";
import { authoredProfilePaths, FIXTURES_PATH } from "../../helpers/repo/authored.ts";
import { gapsPagePath, verifiedVersion } from "../../helpers/repo/gaps_rows.ts";
import { allMembers, cellsOf, pinsOf } from "../../helpers/repo/pins.ts";
import { listedVersion } from "../../helpers/repo/readme.ts";

// Every case runs the bump as a child, which formats each written file through biome, one process per file.
setDefaultTimeout(CLI_CAP);

const SCRIPT = join(REPO_ROOT, "scripts", "bump_pins.ts");
const PINS_PATH = "tests/e2e/release/pins.json";
const README_PATH = "README.md";
// The plug-ins the cases pin, each laid into the scratch root with its data file and its section.
const LAID = ["opencode", "example"].map(harnessNamed);
const OPENCODE = harnessNamed("opencode");

// The version a control moves a plug-in to: a release, the major raised by a thousand, so no real bump lands on it.
const movedFrom = (version: string): string =>
  version.replace(/^\d+/, (major) => String(Number(major) + 1000));

// A family short enough that a pin's line stays under the formatter's width; the wide case below breaks one.
const FAMILY = '"claude": { "members": ["opus"] }';
const PINNED = [
  "{",
  `  "opencode": { "version": "2.6.7", "models": { ${FAMILY} } },`,
  '  "example": { "version": "1.0.0", "models": {} }',
  "}",
  "",
].join("\n");
const SHORT = '{\n  "example": { "version": "1.0.0", "models": {} }\n}\n';
// The example's one string stands in a family under its own route and in one under the provider it declares, so
// it is two jobs beside the probe name's.
const ROUTED = [
  "{",
  '  "example": {',
  '    "version": "1.0.0",',
  '    "models": {',
  '      "own": { "members": ["example-string"] },',
  '      "routed": { "provider": "example-provider", "members": ["example-string"] }',
  "    }",
  "  }",
  "}",
  "",
].join("\n");
const WIDE_MODELS =
  '{ "claude": { "members": ["claude-sonnet-4-5", "claude-opus-5", "claude-haiku-4-5"] }, "gpt": { "members": ["gpt-5-codex", "gpt-5-mini"] } }';
// Every job green, as the artifacts arrive: a folder per job, a file per harness in it; opencode's pin names two
// jobs (its own and its one string), the example's one.
const GREEN = {
  "pin-opencode-0": { opencode: "2.6.8\n" },
  "pin-opencode-1": { opencode: "2.6.8\n" },
  "pin-example-2": { example: "1.0.0\n" },
};
// The line a pinned harness with no verdict at all gets, by its jobs under PINNED.
const UNREPORTED = {
  example: "bump_pins: example stays at its pin: 0 of 1 jobs reported\n",
  opencode: "bump_pins: opencode stays at its pin: 0 of 2 jobs reported\n",
};

/** The artifacts as the download lays them: a folder per job, each holding a file per harness with the version text. */
type Artifacts = Readonly<Record<string, Readonly<Record<string, string>>>>;

/** What a bump prints: the moved pins on stdout, and the harnesses it held on stderr. */
interface Printed {
  readonly moved: string;
  readonly stderr: string;
}

const CASES: readonly [
  name: string,
  pinned: string,
  artifacts: Artifacts,
  printed: Printed,
  written: string,
  versions: Readonly<Record<string, string>>,
][] = [
  [
    "a pin that moved is written to the five places with its families kept and reported, and one that did not is neither",
    PINNED,
    GREEN,
    { moved: "opencode@2.6.8", stderr: "" },
    [
      "{",
      `  "opencode": { "version": "2.6.8", "models": { ${FAMILY} } },`,
      '  "example": { "version": "1.0.0", "models": {} }',
      "}",
      "",
    ].join("\n"),
    { opencode: "2.6.8" },
  ],
  [
    "an empty artifact directory moves nothing, every pinned harness named as unreported",
    PINNED,
    {},
    { moved: "", stderr: `${UNREPORTED.example}${UNREPORTED.opencode}` },
    PINNED,
    {},
  ],
  [
    "a harness whose jobs were all red moves nothing, named on stderr",
    PINNED,
    { "pin-opencode-0": { opencode: "\n" }, "pin-opencode-1": { opencode: "\n" } },
    {
      moved: "",
      stderr: `${UNREPORTED.example}bump_pins: opencode stays at its pin: 0 of 2 jobs green at the newest release\n`,
    },
    PINNED,
    {},
  ],
  [
    "a harness with fewer jobs reported than its pin names (one never uploaded) stays, named on stderr",
    PINNED,
    { "pin-opencode-0": { opencode: "2.6.8\n" } },
    {
      moved: "",
      stderr: `${UNREPORTED.example}bump_pins: opencode stays at its pin: 1 of 2 jobs reported\n`,
    },
    PINNED,
    {},
  ],
  [
    "a harness no pin names moves nothing, named on stderr",
    PINNED,
    { "pin-codex-0": { codex: "0.180.0" }, "pin-nope-1": { nope: "1.0.0" } },
    {
      moved: "",
      stderr: `bump_pins: codex stays at its pin: no pin names its jobs\n${UNREPORTED.example}bump_pins: nope stays at its pin: no pin names its jobs\n${UNREPORTED.opencode}`,
    },
    PINNED,
    {},
  ],
  [
    "a harness with one red job among green ones stays, named on stderr, while a harness whose jobs were all green moves",
    PINNED,
    {
      "pin-opencode-0": { opencode: "2.6.8\n" },
      "pin-opencode-1": { opencode: "\n" },
      "pin-example-2": { example: "1.1.0\n" },
    },
    {
      moved: "example@1.1.0",
      stderr: "bump_pins: opencode stays at its pin: 1 of 2 jobs green at the newest release\n",
    },
    [
      "{",
      `  "opencode": { "version": "2.6.7", "models": { ${FAMILY} } },`,
      '  "example": { "version": "1.1.0", "models": {} }',
      "}",
      "",
    ].join("\n"),
    { example: "1.1.0" },
  ],
  [
    "a harness whose jobs were green at two versions stays, both named on stderr",
    PINNED,
    { "pin-opencode-0": { opencode: "2.6.8\n" }, "pin-opencode-1": { opencode: "2.6.9\n" } },
    {
      moved: "",
      stderr: `${UNREPORTED.example}bump_pins: opencode stays at its pin: its jobs green at 2.6.8 and 2.6.9\n`,
    },
    PINNED,
    {},
  ],
  [
    "a pin with a string under two routes names a job per member and route, so its one string is three jobs, and two green of them hold it",
    ROUTED,
    { "pin-example-0": { example: "1.1.0" }, "pin-example-1": { example: "1.1.0" } },
    { moved: "", stderr: "bump_pins: example stays at its pin: 2 of 3 jobs reported\n" },
    ROUTED,
    {},
  ],
  [
    "a harness whose line runs past the formatter's width is written broken as biome ci wants it",
    `{\n  "opencode": { "version": "2.6.7", "models": ${WIDE_MODELS} }\n}\n`,
    {
      "pin-opencode-0": { opencode: "2.6.8" },
      "pin-opencode-1": { opencode: "2.6.8" },
      "pin-opencode-2": { opencode: "2.6.8" },
      "pin-opencode-3": { opencode: "2.6.8" },
      "pin-opencode-4": { opencode: "2.6.8" },
      "pin-opencode-5": { opencode: "2.6.8" },
    },
    { moved: "opencode@2.6.8", stderr: "" },
    [
      "{",
      '  "opencode": {',
      '    "version": "2.6.8",',
      '    "models": {',
      '      "claude": { "members": ["claude-sonnet-4-5", "claude-opus-5", "claude-haiku-4-5"] },',
      '      "gpt": { "members": ["gpt-5-codex", "gpt-5-mini"] }',
      "    }",
      "  }",
      "}",
      "",
    ].join("\n"),
    { opencode: "2.6.8" },
  ],
  [
    "a file of one short pin stays one line per harness, since the printer's newline after the brace keeps it expanded where biome folds a one-line file that fits",
    SHORT,
    { "pin-example-0": { example: "1.1.0" } },
    { moved: "example@1.1.0", stderr: "" },
    '{\n  "example": { "version": "1.1.0", "models": {} }\n}\n',
    { example: "1.1.0" },
  ],
];

/** What a plug-in's four other places name under a root: its data file parsed whole, its README.md cell's and its gaps page row's version as the registry census reads them, and each authored fixture profile's version by its file name. */
interface Named {
  readonly data: unknown;
  readonly readme: string | undefined;
  readonly gaps: string | undefined;
  readonly profiles: Readonly<Record<string, unknown>>;
}

/** The files of one plug-in's scratch tree as text, for the byte-identical controls. */
interface Laid {
  readonly pins: string;
  readonly readme: string;
  readonly page: string;
  readonly data: string;
  readonly profiles: Readonly<Record<string, string>>;
}

// The row of a plug-in's page, at the version the registry has, so the scratch page says what the imported plug-in does.
function rowOf(plugin: Harness): string {
  return `- \`verified-version\` \`${plugin.lines.current}\`, the version the record is verified at`;
}

// The data file as the template has it, at the version the registry has.
function dataOf(plugin: Harness): string {
  return `{ "version": "${plugin.lines.current}" }\n`;
}

// The README row of a plug-in, its version cell at the version the registry has, beside a cell that spells the
// version in prose and is no version cell; the example's name is spelled bare, which names its row all the same,
// to the census and the bump alike.
function readmeRowOf(plugin: Harness): string {
  const name = plugin.name === "example" ? plugin.name : `\`${plugin.name}\``;

  return `| ${name} | \`${plugin.lines.current}\` | at ${plugin.lines.current} |`;
}

// A README of one harness table under its heading: a row per plug-in, then a second table naming the versions
// again, which is no harness table to the census and must move nothing.
function readmeOf(plugins: readonly Harness[]): string {
  return [
    "# A tool",
    "",
    "## Harnesses",
    "",
    "| Harness | `version` (verified) | `request` (next turn) |",
    "| ------- | -------------------- | --------------------- |",
    ...plugins.map(readmeRowOf),
    "",
    "| Binary | Version |",
    "| ------ | ------- |",
    ...plugins.map((plugin) => `| \`${plugin.name}\` | \`${plugin.lines.current}\` |`),
    "",
  ].join("\n");
}

// A plug-in's page of one settled list: the row the bump moves beside one it must leave, a prose item mentioning
// the row's spans, and the row's syntax inside a fence, the last two no rows to the census.
function gapsOf(plugin: Harness): string {
  return [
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
  ].join("\n");
}

function dataPath(root: string, plugin: Harness): string {
  return join(root, "src", "harnesses", plugin.name, "harness", "verified-version.json");
}

// An authored fixture profile at the version the registry has, formatted as the fixtures are, with a field after
// the version that the move must keep byte for byte.
function profileOf(plugin: Harness): string {
  return `{\n  "harness": {\n    "name": "${plugin.name}",\n    "version": "${plugin.lines.current}"\n  },\n  "model": "probe-model"\n}\n`;
}

// A plug-in's fixture folder: two authored profiles, and a request file naming a version that is no profile's.
function fixtureFiles(plugin: Harness): Readonly<Record<string, string>> {
  return {
    "profile.json": profileOf(plugin),
    "profile-lite.json": profileOf(plugin),
    "request.json": `{ "harness": { "name": "${plugin.name}", "version": "${plugin.lines.current}" } }\n`,
  };
}

function fixtureFolder(root: string, plugin: Harness): string {
  return join(root, FIXTURES_PATH, plugin.name);
}

function writeUnder(file: string, text: string): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
}

// The scratch tree: the artifacts, a folder per job with a file per harness, and a repository root holding the five
// places for every laid plug-in. Returns the two paths the bump takes.
function laid(
  scratch: string,
  artifacts: Artifacts,
  pinned: string = PINNED,
): [directory: string, root: string] {
  const directory = join(scratch, "artifacts");
  const root = join(scratch, "repo");
  mkdirSync(directory);
  for (const [folder, files] of Object.entries(artifacts)) {
    mkdirSync(join(directory, folder));
    for (const [name, version] of Object.entries(files)) {
      writeFileSync(join(directory, folder, name), version);
    }
  }
  writeUnder(join(root, PINS_PATH), pinned);
  writeUnder(join(root, README_PATH), readmeOf(LAID));
  for (const plugin of LAID) {
    writeUnder(join(root, gapsPagePath(plugin.name)), gapsOf(plugin));
    writeUnder(dataPath(root, plugin), dataOf(plugin));
    for (const [name, text] of Object.entries(fixtureFiles(plugin))) {
      writeUnder(join(fixtureFolder(root, plugin), name), text);
    }
  }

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

// Each file of a plug-in's fixture folder as text, by name.
function fixtureTexts(root: string, plugin: Harness): Record<string, string> {
  return Object.fromEntries(
    Object.keys(fixtureFiles(plugin)).map((name) => [
      name,
      readFileSync(join(fixtureFolder(root, plugin), name), "utf8"),
    ]),
  );
}

function named(root: string, plugin: Harness): Named {
  return {
    data: JSON.parse(readFileSync(dataPath(root, plugin), "utf8")),
    readme: listedVersion(readFileSync(join(root, README_PATH), "utf8"), plugin.name).version,
    gaps: verifiedVersion(readFileSync(join(root, gapsPagePath(plugin.name)), "utf8"), plugin.name)
      .version,
    profiles: Object.fromEntries(
      authoredProfilePaths(root, plugin.name).map((file) => [
        basename(file),
        (JSON.parse(readFileSync(file, "utf8")) as { harness: { version: unknown } }).harness
          .version,
      ]),
    ),
  };
}

function laidTexts(root: string, plugin: Harness): Laid {
  return {
    pins: readFileSync(join(root, PINS_PATH), "utf8"),
    readme: readFileSync(join(root, README_PATH), "utf8"),
    page: readFileSync(join(root, gapsPagePath(plugin.name)), "utf8"),
    data: readFileSync(dataPath(root, plugin), "utf8"),
    profiles: fixtureTexts(root, plugin),
  };
}

// A table row's cells as the formatter pads them: each cell's text, then spaces to its column's width.
function cells(...texts: string[]): RegExp {
  return new RegExp(`\\| ${texts.map((text) => RegExp.escape(text)).join(" +\\| ")} +\\|`);
}

// What every laid plug-in's four other places name: the versions given, else the plug-in's own, as laid; the second
// table's cells and the request file, which are no version cell and no profile, as laid (the formatter pads the
// tables' columns); and a moved profile's other bytes as laid.
function expectNamed(root: string, versions: Readonly<Record<string, string>>): void {
  const readme = readFileSync(join(root, README_PATH), "utf8");
  for (const plugin of LAID) {
    const version = versions[plugin.name] ?? plugin.lines.current;

    expect(named(root, plugin), plugin.name).toEqual({
      data: { version },
      readme: version,
      gaps: version,
      profiles: { "profile.json": version, "profile-lite.json": version },
    });
    expect(readme).toMatch(cells(`at ${plugin.lines.current}`));
    expect(readme).toMatch(cells(`\`${plugin.name}\``, `\`${plugin.lines.current}\``));
    expect(readme).toMatch(
      cells(readmeRowOf(plugin).split(" | ")[0]?.slice(2) ?? "", `\`${version}\``),
    );
    const texts = fixtureTexts(root, plugin);
    expect(texts["request.json"]).toBe(fixtureFiles(plugin)["request.json"]);
    expect(texts["profile.json"]).toBe(profileOf(plugin).replace(plugin.lines.current, version));
  }
}

test.each(CASES)("%s", (_name, pinned, artifacts, printed, written, versions) => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-bump-pins-"));
  const [directory, root] = laid(scratch.path, artifacts, pinned);

  const outcome = bump(directory, root);

  expect(outcome).toEqual({ code: 0, stdout: `${printed.moved}\n`, stderr: printed.stderr });
  expect(readFileSync(join(root, PINS_PATH), "utf8")).toBe(written);
  expectNamed(root, versions);
});

test("an artifact directory that is not there moves nothing, and a path that is there and is no directory fails instead of passing as nothing green", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-bump-pins-"));
  const [, root] = laid(scratch.path, {});
  const before = laidTexts(root, OPENCODE);

  const absent = bump(join(scratch.path, "absent"), root);
  const notDirectory = bump(join(root, PINS_PATH), root);

  expect(absent).toEqual({
    code: 0,
    stdout: "\n",
    stderr: `${UNREPORTED.example}${UNREPORTED.opencode}`,
  });
  expect(notDirectory.code).not.toBe(0);
  expect(notDirectory.stdout).toBe("");
  expect(laidTexts(root, OPENCODE)).toEqual(before);
});

// Refusals on the way in, each by name, every file left as laid: a version outside the reference grammar, a
// prerelease, which the registry's next lineOf would refuse, and a pins file naming no plug-in, refused under its
// path by the tiers' own parser.
const REFUSED: readonly [
  name: string,
  artifacts: Artifacts,
  pinned: string,
  stderr: (root: string) => RegExp | string,
][] = [
  [
    "a version outside the reference grammar",
    {
      "pin-opencode-0": { opencode: "2.6 beta" },
      "pin-opencode-1": { opencode: "2.6 beta" },
      "pin-example-2": { example: "1.0.0" },
    },
    PINNED,
    () => /malformed harness reference "opencode@2.6 beta"/,
  ],
  [
    "a prerelease, which the registry's next lineOf refuses",
    {
      "pin-opencode-0": { opencode: `${OPENCODE.lines.current}-rc.1` },
      "pin-opencode-1": { opencode: `${OPENCODE.lines.current}-rc.1` },
      "pin-example-2": { example: "1.0.0" },
    },
    PINNED,
    () =>
      `bump_pins: opencode: the line's current ${OPENCODE.lines.current}-rc.1 is a prerelease; a line's floor and current are releases\n`,
  ],
  [
    "a pins file naming no plug-in",
    { "pin-opencode-0": { opencode: "2.6.8" } },
    '{\n  "nope": { "version": "1.0.0", "models": {} }\n}\n',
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
    const expected = stderr(root);
    if (typeof expected === "string") expect(outcome.stderr).toBe(expected);
    else expect(outcome.stderr).toMatch(expected);
    expect(laidTexts(root, OPENCODE)).toEqual(before);
  },
);

// The controls for the whole-or-nothing write, each failing by name with every file as laid, the pins file and the
// pages included, whose edits the bump could compute: a data file naming another version than the registry has or
// off its shape; a README whose cell names another version, or whose table lacks the row, the column, or is missing;
// a page whose row names another version, or whose section lacks the row, holds it twice, holds it under another
// list, or is missing.
const BROKEN: readonly [
  name: string,
  data: (text: string) => string,
  profile: (text: string) => string,
  readme: (text: string) => string,
  gaps: (text: string) => string,
  message: string | RegExp,
][] = [
  [
    "a data file naming another version than the registry has",
    () => '{ "version": "0.0.1" }\n',
    identity,
    identity,
    identity,
    `src/harnesses/opencode/harness/verified-version.json names "0.0.1", not the "${OPENCODE.lines.current}" the registry has`,
  ],
  [
    "a data file off its shape",
    () => '{ "version": 1 }\n',
    identity,
    identity,
    identity,
    "src/harnesses/opencode/harness/verified-version.json: not an object of one string version at /version: must be string",
  ],
  [
    "a fixture profile naming another version than the registry has",
    identity,
    (text) => text.replace(`"version": "${OPENCODE.lines.current}"`, '"version": "0.0.1"'),
    identity,
    identity,
    `tests/fixtures/sessions/opencode/profile-lite.json names "0.0.1", not the "${OPENCODE.lines.current}" the registry has`,
  ],
  [
    "a fixture profile that is no JSON",
    identity,
    () => "{\n",
    identity,
    identity,
    /tests\/fixtures\/sessions\/opencode\/profile-lite\.json: .*(JSON|parse|Expected)/i,
  ],
  [
    "a table whose cell names another version than the registry has",
    identity,
    identity,
    (text) =>
      text.replace(
        readmeRowOf(OPENCODE),
        readmeRowOf(OPENCODE).replace(`\`${OPENCODE.lines.current}\``, "`0.0.1`"),
      ),
    identity,
    `README.md: opencode's \`version\` cell names 0.0.1, not the ${OPENCODE.lines.current} the registry has`,
  ],
  [
    "a table without the row",
    identity,
    identity,
    (text) =>
      text.replace(
        readmeRowOf(OPENCODE),
        readmeRowOf(OPENCODE).replace("`opencode`", "`open-code`"),
      ),
    identity,
    "README.md's harness table has no row for opencode",
  ],
  [
    "a table without the column",
    identity,
    identity,
    (text) => text.replace("`version` (verified)", "version (verified)"),
    identity,
    "README.md's harness table has no `version` column",
  ],
  [
    "a README without the table",
    identity,
    identity,
    (text) => text.replace("## Harnesses", "## Harness"),
    identity,
    "README.md has no table under ## Harnesses",
  ],
  [
    "a section whose row names another version than the registry has",
    identity,
    identity,
    identity,
    (text) =>
      text.replace(rowOf(OPENCODE), rowOf(OPENCODE).replace(OPENCODE.lines.current, "0.0.1")),
    `${gapsPagePath(OPENCODE.name)}: opencode's \`verified-version\` row names 0.0.1, not the ${OPENCODE.lines.current} the registry has`,
  ],
  [
    "a section without the row",
    identity,
    identity,
    identity,
    (text) =>
      text.replace(rowOf(OPENCODE), rowOf(OPENCODE).replace("verified-version", "verified")),
    "gaps/opencode.md has 0 - `verified-version` rows under ### settled, not one",
  ],
  [
    "a section with the row twice",
    identity,
    identity,
    identity,
    (text) => text.replace("- `store-version` a row naming no version", rowOf(OPENCODE)),
    "gaps/opencode.md has 2 - `verified-version` rows under ### settled, not one",
  ],
  [
    "a section holding the row under another list",
    identity,
    identity,
    identity,
    (text) => text.replace("## opencode\n\n### settled", "## opencode\n\n### open"),
    "gaps/opencode.md has 0 - `verified-version` rows under ### settled, not one",
  ],
  [
    "a page without the section",
    identity,
    identity,
    identity,
    (text) => text.replace("## opencode", "## open-code"),
    "gaps/opencode.md has no ## opencode section",
  ],
];

test.each(BROKEN)(
  "%s fails by name, and every file is left as laid",
  (_name, data, profile, readme, gaps, message) => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-bump-pins-"));
    const [directory, root] = laid(scratch.path, {
      "pin-opencode-0": { opencode: movedFrom(OPENCODE.lines.current) },
      "pin-opencode-1": { opencode: movedFrom(OPENCODE.lines.current) },
      "pin-example-2": { example: "1.0.0" },
    });
    const page = join(root, gapsPagePath(OPENCODE.name));
    const table = join(root, README_PATH);
    const stem = join(fixtureFolder(root, OPENCODE), "profile-lite.json");
    writeFileSync(dataPath(root, OPENCODE), data(dataOf(OPENCODE)));
    writeFileSync(stem, profile(readFileSync(stem, "utf8")));
    writeFileSync(table, readme(readFileSync(table, "utf8")));
    writeFileSync(page, gaps(readFileSync(page, "utf8")));
    const before = laidTexts(root, OPENCODE);

    const outcome = bump(directory, root);

    // A parse failure's text is the runtime's; the refusal names the file and the failure, not its wording.
    expect([outcome.code, outcome.stdout]).toEqual([1, ""]);
    if (typeof message === "string") expect(outcome.stderr).toBe(`bump_pins: ${message}\n`);
    else expect(outcome.stderr).toMatch(new RegExp(`^bump_pins: ${message.source}`, message.flags));
    expect(laidTexts(root, OPENCODE)).toEqual(before);
  },
);

test("the bump reaches the repository's own five places: a scratch copy of them, with every shipped pin moved to a version of its own, names it in each", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-bump-pins-"));
  const directory = join(scratch.path, "artifacts");
  const root = join(scratch.path, "repo");
  const pins = pinsOf(readFileSync(join(REPO_ROOT, PINS_PATH), "utf8"));
  mkdirSync(directory);
  for (const pin of pins) {
    const { plugin, version } = pin;
    for (const index of range(cellsOf(pin, allMembers).length)) {
      mkdirSync(join(directory, `pin-${plugin.name}-${index}`));
      writeFileSync(
        join(directory, `pin-${plugin.name}-${index}`, plugin.name),
        `${movedFrom(version)}\n`,
      );
    }
    mkdirSync(dirname(dataPath(root, plugin)), { recursive: true });
    copyFileSync(dataPath(REPO_ROOT, plugin), dataPath(root, plugin));
    mkdirSync(fixtureFolder(root, plugin), { recursive: true });
    for (const file of authoredProfilePaths(REPO_ROOT, plugin.name)) {
      copyFileSync(file, join(fixtureFolder(root, plugin), basename(file)));
    }
    mkdirSync(dirname(join(root, gapsPagePath(plugin.name))), { recursive: true });
    copyFileSync(join(REPO_ROOT, gapsPagePath(plugin.name)), join(root, gapsPagePath(plugin.name)));
  }
  mkdirSync(dirname(join(root, PINS_PATH)), { recursive: true });
  copyFileSync(join(REPO_ROOT, PINS_PATH), join(root, PINS_PATH));
  copyFileSync(join(REPO_ROOT, README_PATH), join(root, README_PATH));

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
    const { profiles, ...places } = named(root, plugin);

    expect(places, plugin.name).toEqual({
      data: { version: movedFrom(version) },
      readme: movedFrom(version),
      gaps: movedFrom(version),
    });
    expect(Object.keys(profiles).length, plugin.name).toBeGreaterThan(0);
    expect(new Set(Object.values(profiles)), plugin.name).toEqual(new Set([movedFrom(version)]));
  }
});
