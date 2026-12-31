// A harness name outside its own folder and the registry is a leak of the plug-in boundary: the sandbox, the
// profile, or the CLI would be special-casing one harness, and adding a harness would take more than one folder and
// one registry line. Registered plug-ins join the checked set by themselves; the static list is for names not yet
// registered and for aliases. Prose counts too: a comment under src/ avoids every registered name, the example
// plug-in's included, a gaps page cited by its path (gaps/<name>.md) aside. A name is matched at its own word
// boundaries only, so `codeX` is not codex while `launchAntiGravity` is antigravity. The guard takes a root, so the
// planted case runs against a scratch tree.
// The second concern is the contract line every plug-in must keep: an unwritten session in an empty home reads
// as none yet, with no files, without a throw, since the probe reads the session before its first turn; and only
// absence is none yet, so a home that cannot be a store refuses rather than passing as unwritten.
// The third concern is the three places outside the registry that list the shipped plug-ins, which nothing else
// ties to it: a plug-in registered without its README row or its gaps page ships undocumented, and one
// without its pin runs outside the release gate. The example is the template, with a gaps page but no README row
// or pin, so the census leaves it out. The check takes the three texts, so the control plants each omission beside
// a mention that must not count.
// The fourth is the model strings the same three places name per pinned harness: README's models cell and the
// harness page's gated-models row must list exactly the pins', else a page claims a string no run proves or hides one.
// The fifth is the version: a pin's version, README's version cell, the harness page's verified-version row, and the
// authored fixture profiles must name the version the plug-in's record is verified at, the one home, which the
// nightly's bump moves with the pin; a pin behind it would run the release tier at a version the plug-in no longer
// claims, a cell or a row behind it would state one it no longer holds, and a fixture profile behind it plants a
// cache that `to <name>@<verified>` finds empty (the nightly's bump of two pins reddened the large-session test
// that way).
// The sixth is each plug-in's declaration of the wire paths the home and the launcher own: a path outside the
// grammar or the live request's roots, a kind twice, or a launcher pattern without the global flag would misclass
// a check's differences, and the page's home-owned and launcher-owned rows must name each owner's declared classes.
// The seventh is the key's header form: a plug-in's env() takes each form its `keyHeaders` declares and refuses the
// rest by name, so a field run never has the harness send one form while the post sends another; and each
// harness's gaps page key-header row names every variable env() fills with the key, so the page says where it goes.

import { expect, test } from "bun:test";
import { mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { sortBy, unionBy, uniqBy } from "es-toolkit";
import { compare, gt, inc, lt, Range, SemVer, satisfies, truncate } from "semver";
import { type Node, SyntaxKind } from "typescript/ast";
import { getLeadingCommentRanges, getTrailingCommentRanges } from "typescript/ast/scanner";
import { API } from "typescript/async";
import {
  type Behavior,
  behavior,
  type Line,
  lineOf,
} from "../../../../src/harnesses/contract/harness/behavior.ts";
import type { Harness } from "../../../../src/harnesses/contract/harness/harness.ts";
import { HARNESSES, harnessNamed } from "../../../../src/harnesses/contract/harness/registry.ts";
import type { Owned } from "../../../../src/harnesses/contract/records/records.ts";
import { harness as example } from "../../../../src/harnesses/example/harness/harness.ts";
import { leafCoverage } from "../../../../src/profile/measure/unstable.ts";
import type { LiveRequest } from "../../../../src/profile/store/records.ts";
import { memberNameOf } from "../../../../src/profile/store/records.ts";
import { KEY_HEADERS, type KeyHeader } from "../../../../src/request/records.ts";
import { messageOf } from "../../../../src/shared/error.ts";
import { pathsUnder } from "../../../../src/shared/fs.ts";
import { documentRead } from "../../../helpers/atif/stream.ts";
import { REAL_ENDPOINT } from "../../../helpers/launch/endpoints.ts";
import { authoredProfilePaths } from "../../../helpers/profile/fixtures.ts";
import {
  gapRows,
  gapsPage,
  gapsPagePath,
  gapsPagesUnder,
  gatedModels,
  rowKindsUnder,
  settledRowOf,
  settledRows,
  settledSpans,
  type VersionReading,
  verifiedVersion,
} from "../../../helpers/repo/gaps_rows.ts";

import { type ModelsReading, type Pin, pinnedModels, pinsOf } from "../../../helpers/repo/pins.ts";
import { harnessTable, listedModels, listedVersion } from "../../../helpers/repo/readme.ts";
import { exampleProfile, sessionWith } from "../../example/harness/fixtures.ts";

const REPO_ROOT = resolve(import.meta.dir, "../../../..");
const SRC = join(REPO_ROOT, "src");
const REGISTRY = "harnesses/contract/harness/registry.ts";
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
const NAMES = unionBy(
  STATIC_NAMES,
  HARNESSES.map((harness) => ({
    name: harness.name,
    words: harness.name.split("-"),
    folder: harness.name,
  })),
  (entry) => entry.name,
);
const SHIPPED = HARNESSES.filter((harness) => harness !== example).map((harness) => harness.name);
const PINS_FILE = "tests/e2e/release/pins.json";
// The owners whose rows the settled list holds, each under `<owner>-owned`.
const OWNERS: readonly Owned["owner"][] = ["home", "launcher"];
// Where a wire leaf's path starts: the live request's own keys, which every declared path must open with.
const WIRE_ROOTS: readonly (keyof LiveRequest)[] = ["body", "headers", "query"];
// A registered plug-in's page cited by its path inside a comment is a citation, not a name (gaps/<name>.md; an alias
// such as agy has no page); the same path in code, inside a longer path (notgaps/codex.md, old.gaps/codex.md,
// gaps/codex.md-old, gaps/other-codex.md) or as the prefix of a longer name (gaps/codex.md.ts, gaps/codex.md._bak, in
// either case: the scan reads the source as written) counts. TypeScript's parser tells a comment from a string,
// template or regular expression holding the same characters.
const PAGE_CITATION = new RegExp(
  `(?<![a-zA-Z0-9_./-])gaps/(?:${HARNESSES.map(({ name }) => name).join("|")})\\.md(?![a-zA-Z0-9_/-]|\\.[a-zA-Z0-9_~])`,
  "g",
);

/** The three places that list the shipped plug-ins, as their text: the README, the gaps pages by harness, and the pins. */
interface Documents {
  readonly readme: string;
  readonly gaps: ReadonlyMap<string, string>;
  readonly pins: string;
}

function wordsOf(text: string): string {
  return text.replace(CAMEL_BOUNDARY, "$1-$2").toLowerCase();
}

function patternFor(words: readonly string[]): RegExp {
  return new RegExp(`(?<![a-z])${words.join("[^a-z0-9]?")}(?![a-z])`);
}

// `source` with every page citation inside a comment blanked and every other byte kept: TypeScript's parser reads
// the file, and a comment is the trivia before a node's start or after its end, every node and token of the tree
// (getChildren lists the braces and keywords forEachChild skips, where a comment beside one would otherwise sit at
// no visited boundary), so a string, template or regular expression holding the same characters is never one. The
// parser is the installed typescript's own process, held by `api` for the whole scan.
async function withoutCitations(api: API, path: string, source: string): Promise<string> {
  await using retained = await api.createSourceFile(path, source);
  const found: [start: number, end: number][] = [];
  const visit = (node: Node): void => {
    // A JSDoc block is one comment; its inner tags are nodes whose boundaries sit inside it, where a `//` in the
    // text would read as a comment of its own.
    if (node.kind >= SyntaxKind.FirstJSDocNode && node.kind <= SyntaxKind.LastJSDocNode) return;
    for (const range of getLeadingCommentRanges(source, node.pos) ?? [])
      found.push([range.pos, range.end]);
    for (const range of getTrailingCommentRanges(source, node.end) ?? [])
      found.push([range.pos, range.end]);
    for (const child of node.getChildren()) visit(child);
  };
  visit(retained.sourceFile);

  // Two found ranges may overlap (one comment reached from two boundaries, or a range running into the next); a
  // range starting behind the cursor is dropped, so every byte is kept once.
  let kept = "";
  let cursor = 0;
  for (const [start, end] of sortBy(
    uniqBy(found, ([start]) => start),
    [([start]) => start],
  )) {
    if (start < cursor) continue;
    kept += source.slice(cursor, start) + source.slice(start, end).replaceAll(PAGE_CITATION, " ");
    cursor = end;
  }

  return kept + source.slice(cursor);
}

async function mentionsOutsideOwnFolder(root: string): Promise<string[]> {
  await using api = new API({ cwd: root });
  const findings: string[] = [];
  for (const path of pathsUnder(root, (entry) => entry.isFile() && entry.name.endsWith(".ts"))) {
    if (path === REGISTRY) continue;

    const text = wordsOf(await withoutCitations(api, path, readFileSync(join(root, path), "utf8")));
    for (const { name, words, folder } of NAMES) {
      if (path.startsWith(`harnesses/${folder}/`)) continue;
      if (patternFor(words).test(text)) findings.push(`${path} names ${name}`);
    }
  }

  return findings;
}

// A harness's gaps page among the documents, or an empty one where it has none, which every reader of the page names.
function pageOf(documents: Documents, name: string): string {
  return documents.gaps.get(name) ?? "";
}

/** What each of `names` lacks in the three places, one line per omission, in the names' order. */
function unlisted(names: readonly string[], documents: Documents): string[] {
  const rows = harnessTable(documents.readme)?.rows;
  const pinned = new Set(pinsOf(documents.pins).map((pin) => pin.plugin.name));
  const places: readonly [place: string, has: (name: string) => boolean][] = [
    ["its row in README.md's harness table", (name) => rows?.has(name) === true],
    ["its page under gaps/", (name) => rowKindsUnder(pageOf(documents, name), name) !== undefined],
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
  const pinned = pinnedModels(pin);
  if (read.failure !== undefined) return `${name}: ${read.failure}`;
  if (isDeepStrictEqual(read.models, pinned)) return undefined;

  return `${name}: ${page}'s ${place} lists ${listed(read.models)}; the pins list ${listed(pinned)}`;
}

/** Where README's models cell or the harness page's gated-models row of a pinned harness differs from its pin, one line each, in the pins' order. */
function modelsDisagreements(documents: Documents): string[] {
  return pinsOf(documents.pins).flatMap((pin) => {
    const name = pin.plugin.name;

    return [
      disagreement(pin, "README.md", "models cell", listedModels(documents.readme, name)),
      disagreement(
        pin,
        gapsPagePath(name),
        "gated-models row",
        gatedModels(pageOf(documents, name), name),
      ),
    ].filter((line) => line !== undefined);
  });
}

// What a page's reading of one harness's version holds against the plug-in's: the reading's own failure, or the
// version where it differs; nothing where they agree.
function versionLine(
  name: string,
  place: string,
  read: VersionReading,
  verified: string,
): string | undefined {
  if (read.failure !== undefined) return `${name}: ${read.failure}`;
  if (read.version === verified) return undefined;

  return `${name}: ${place} names ${read.version}; the plug-in is verified at ${verified}`;
}

// What the pins file, README.md, and the harness page say of one plug-in's version against the version its record is
// verified at: each reading's own failure, or each copy that differs with both values; nothing where the four agree.
function versionDisagreement(pin: Pin, documents: Documents): string[] {
  const { name } = pin.plugin;
  const verified = pin.plugin.lines.current;
  const lines: string[] = [];
  if (pin.version !== verified) {
    lines.push(`${name}: ${PINS_FILE} pins ${pin.version}; the plug-in is verified at ${verified}`);
  }

  return [
    ...lines,
    versionLine(name, "README.md's version cell", listedVersion(documents.readme, name), verified),
    versionLine(
      name,
      `${gapsPagePath(name)}'s verified-version row`,
      verifiedVersion(pageOf(documents, name), name),
      verified,
    ),
  ].filter((line) => line !== undefined);
}

/** Where a pin's version, README's version cell, or the harness page's verified-version row differs from the version the plug-in is verified at, one line each, in the pins' order. */
function versionDisagreements(documents: Documents): string[] {
  return pinsOf(documents.pins).flatMap((pin) => versionDisagreement(pin, documents));
}

// What a pinned harness's authored fixture profiles under `root` name against the plug-in's version: each file that
// differs with both values, by its path from the root, in name order; nothing where every one agrees.
function fixtureDisagreements(root: string, pins: readonly Pin[]): string[] {
  return pins.flatMap(({ plugin }) =>
    authoredProfilePaths(root, plugin.name).flatMap((file) => {
      const profile = JSON.parse(readFileSync(file, "utf8")) as { harness: { version: string } };
      const named = profile.harness.version;
      if (named === plugin.lines.current) return [];

      return [
        `${plugin.name}: ${relative(root, file)} names ${named}; the plug-in is verified at ${plugin.lines.current}`,
      ];
    }),
  );
}

function ownedRowKind(owner: Owned["owner"]): string {
  return `${owner}-owned`;
}

function declaredKinds(plugin: Harness, owner: Owned["owner"]): string[] {
  return plugin.owned.flatMap((entry) => (entry.owner === owner ? [entry.kind] : []));
}

// One owner's entries of a plug-in's declaration against themselves: a path the grammar refuses or one starting
// outside the live request, then a kind twice.
function declarationDisagreement(plugin: Harness, owner: Owned["owner"]): string[] {
  const name = plugin.name;
  const rowKind = ownedRowKind(owner);
  const paths = plugin.owned.flatMap((entry) => (entry.owner === owner ? entry.paths : []));
  try {
    leafCoverage(paths);
  } catch (error) {
    return [`${name}: ${messageOf(error)}`];
  }
  const outside = paths.find(
    (path) => !WIRE_ROOTS.some((root) => path === root || path.startsWith(`${root}.`)),
  );
  if (outside !== undefined) {
    return [
      `${name}: the ${rowKind} path ${JSON.stringify(outside)} starts outside the live request`,
    ];
  }

  const kinds = declaredKinds(plugin, owner);

  return new Set(kinds).size === kinds.length
    ? []
    : [`${name}: a ${rowKind} kind is declared twice`];
}

// A launcher entry's token pattern is searched with matchAll, which needs the global flag; one without it would
// throw inside the comparison instead of here.
function launcherPatternDisagreement(plugin: Harness): string[] {
  return plugin.owned.flatMap((entry) =>
    entry.owner === "launcher" && !entry.pattern.global
      ? [`${plugin.name}: the launcher-owned ${entry.kind} pattern lacks the global flag`]
      : [],
  );
}

// A launcher declaring no class has no row: any launcher-owned row in the page's settled list, a bare "none"
// included, claims a class no check sets aside.
function undeclaredRows(name: string, rowKind: string, page: string): string[] {
  const found = settledRows(page, name, rowKind);
  if (found.failure !== undefined) return [`${name}: ${found.failure}`];

  return found.rows.length === 0
    ? []
    : [
        `${name}: ${gapsPagePath(name)} has ${found.rows.length} - \`${rowKind}\` rows under ### settled, which the plug-in declares no class for`,
      ];
}

// One owner's row on the page against the plug-in's declared kinds: the one settled row whose spans are the kinds,
// which a launcher declaring no class has none of.
function rowDisagreement(plugin: Harness, owner: Owned["owner"], page: string): string[] {
  const name = plugin.name;
  const rowKind = ownedRowKind(owner);
  const kinds = declaredKinds(plugin, owner);
  if (owner === "launcher" && kinds.length === 0) return undeclaredRows(name, rowKind, page);

  const read = settledSpans(page, name, rowKind);
  if (read.failure !== undefined) return [`${name}: ${read.failure}`];
  if (isDeepStrictEqual(read.spans, kinds)) return [];

  return [
    `${name}: the ${rowKind} row lists ${listed(read.spans)}; the plug-in declares ${listed(kinds)}`,
  ];
}

/** Where a plug-in's owned declaration disagrees with itself or with its page's home-owned and launcher-owned rows, in the plug-ins' order: a declaration at odds with itself is named alone, a plug-in without a page once, else each owner's row. */
function ownedDisagreements(
  plugins: readonly Harness[],
  gaps: ReadonlyMap<string, string>,
): string[] {
  return plugins.flatMap((plugin) => {
    const own = [
      ...OWNERS.flatMap((owner) => declarationDisagreement(plugin, owner)),
      ...launcherPatternDisagreement(plugin),
    ];
    if (own.length > 0) return own;

    const page = gaps.get(plugin.name);
    if (page === undefined) return [`${plugin.name}: no ${gapsPagePath(plugin.name)}`];

    return OWNERS.flatMap((owner) => rowDisagreement(plugin, owner, page));
  });
}

function documentsUnder(root: string): Documents {
  return {
    readme: readFileSync(join(root, "README.md"), "utf8"),
    gaps: gapsPagesUnder(root),
    pins: readFileSync(join(root, PINS_FILE), "utf8"),
  };
}

test("no harness name appears under src/ outside its own folder and the registry", async () => {
  expect(await mentionsOutsideOwnFolder(SRC)).toEqual([]);
});

test("every spelling is seen, a page path in code or inside a longer path too; unrelated names, data files, allowed places and a page cited in a comment pass", async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "verbatim-registry-guard-"));
  // The planted files and the shape each pins. Counted: home.ts and run.ts, a name in code, bare and in camel
  // case; harnesses/codex/launch.ts, a cross-harness mention; pages.ts, the page path in a string; url.ts, in a URL
  // string; block.ts, a string holding a block comment; string.ts, a string holding a line comment; jsdoc.ts, a
  // string after a JSDoc tag line holding `//`; template.ts, a
  // template holding the path; regexstring.ts, the path in a template's text after a substitution holding a brace
  // in a regex; near-left.ts, near-right.ts, near-inner.ts, dotted.ts, prefix.ts, upper.ts and suffix.ts, longer
  // paths and names around the page path; alias.ts, an alias's page, which is none. Passing: fence.ts, spellings
  // that are no name; notes.ts, a page cited in a line and a block comment; regexbrace.ts, a citation after that
  // template; punct.ts, citations beside braces and brackets, which the parser exposes as tokens; decorator.ts, one
  // between a decorator and its class, reached through the class keyword; descriptor.json, a data file; the planted
  // registry at harnesses/contract/harness/registry.ts, which the scan exempts by path.

  mkdirSync(join(root.path, "sandbox"));
  mkdirSync(join(root.path, "harnesses", "codex"), { recursive: true });
  mkdirSync(join(root.path, dirname(REGISTRY)), { recursive: true });
  writeFileSync(join(root.path, "sandbox", "home.ts"), "const home = env.CODEX_HOME;\n");
  writeFileSync(
    join(root.path, "sandbox", "run.ts"),
    "const codexHome = home;\nfunction launchOpenCode(): void {}\nfunction launchAntiGravity(): void {}\n",
  );
  writeFileSync(
    join(root.path, "sandbox", "fence.ts"),
    "const codeX = 1;\nconst code_x = 2;\nconst code = { x: 3 };\nexport const sum = codeX + code_x + code.x;\n",
  );
  writeFileSync(
    join(root.path, "harnesses", "codex", "launch.ts"),
    "const home = env.CODEX_HOME; // unlike Claude Code's\n",
  );
  writeFileSync(
    join(root.path, "sandbox", "notes.ts"),
    "/* The rows: gaps/codex.md and gaps/claude-code.md. */\n// The slot rows sit in gaps/codex.md and gaps/claude-code.md.\nexport const noted = 1;\n",
  );
  writeFileSync(join(root.path, "sandbox", "pages.ts"), 'export const page = "gaps/codex.md";\n');
  writeFileSync(
    join(root.path, "sandbox", "block.ts"),
    'export const text = "a /* gaps/codex.md */ b";\n',
  );
  writeFileSync(
    join(root.path, "sandbox", "url.ts"),
    'export const url = "https://host.test/gaps/codex.md";\n',
  );
  writeFileSync(
    join(root.path, "sandbox", "dotted.ts"),
    "// old.gaps/codex.md is a longer path, not the page.\nexport const dotted = 1;\n",
  );
  writeFileSync(
    join(root.path, "sandbox", "near-left.ts"),
    "// notgaps/codex.md is a longer path, not the page.\nexport const left = 1;\n",
  );
  writeFileSync(
    join(root.path, "sandbox", "near-right.ts"),
    "// gaps/codex.md-old is a longer path, not the page.\nexport const right = 1;\n",
  );
  writeFileSync(
    join(root.path, "sandbox", "near-inner.ts"),
    "// gaps/other-codex.md is another page's path, not this one.\nexport const inner = 1;\n",
  );
  writeFileSync(
    join(root.path, "sandbox", "prefix.ts"),
    "// gaps/codex.md.ts is a module name, not the page.\nexport const prefixed = 1;\n",
  );
  writeFileSync(
    join(root.path, "sandbox", "upper.ts"),
    "// gaps/codex.md.TS is a module name, not the page.\nexport const upper = 1;\n",
  );
  writeFileSync(
    join(root.path, "sandbox", "string.ts"),
    'export const text = "see // gaps/codex.md";\n',
  );
  writeFileSync(join(root.path, "sandbox", "template.ts"), "export const t = `gaps/codex.md`;\n");
  writeFileSync(
    join(root.path, "sandbox", "punct.ts"),
    [
      "export const x = { /* gaps/codex.md */ };",
      "export const y = [",
      "  // gaps/claude-code.md",
      "];",
      "function f(): void {",
      "  return;",
      "  // gaps/opencode.md",
      "}",
      "export const z = f;",
      "",
    ].join("\n"),
  );
  writeFileSync(
    join(root.path, "sandbox", "jsdoc.ts"),
    '/** @remarks // gaps/codex.md */\nexport const page = "gaps/codex.md";\n',
  );
  writeFileSync(
    join(root.path, "sandbox", "decorator.ts"),
    "function dec(target: unknown): void {}\n@dec\n// gaps/codex.md\nclass C {}\nexport const c = C;\n",
  );
  // `@` stands for the dollar sign, which biome lets no string literal spell before a brace.
  writeFileSync(
    join(root.path, "sandbox", "regexbrace.ts"),
    'export const a = `@{/[}]/.test("x")}`;\n// See gaps/codex.md.\nexport const b = 2;\n'.replace(
      "@",
      "$",
    ),
  );
  writeFileSync(
    join(root.path, "sandbox", "regexstring.ts"),
    'export const t = `@{/[}]/.test("x")} // gaps/codex.md`;\n'.replace("@", "$"),
  );
  writeFileSync(
    join(root.path, "sandbox", "suffix.ts"),
    "// gaps/codex.md._bak and gaps/claude-code.md.~1~ are copies, not the page.\nexport const suffix = 1;\n",
  );
  writeFileSync(
    join(root.path, "sandbox", "alias.ts"),
    "// gaps/agy.md is no page: the alias has none of its own.\nexport const alias = 1;\n",
  );
  writeFileSync(
    join(root.path, REGISTRY),
    'import { harness as codex } from "../../codex/harness.ts";\n',
  );
  writeFileSync(
    join(root.path, "harnesses", "codex", "descriptor.json"),
    '{"enum": "MODEL_CODEX_LEGACY", "note": "opencode and antigravity"}\n',
  );

  expect(await mentionsOutsideOwnFolder(root.path)).toEqual([
    "harnesses/codex/launch.ts names claude-code",
    "sandbox/alias.ts names agy",
    "sandbox/block.ts names codex",
    "sandbox/dotted.ts names codex",
    "sandbox/home.ts names codex",
    "sandbox/jsdoc.ts names codex",
    "sandbox/near-inner.ts names codex",
    "sandbox/near-left.ts names codex",
    "sandbox/near-right.ts names codex",
    "sandbox/pages.ts names codex",
    "sandbox/prefix.ts names codex",
    "sandbox/regexstring.ts names codex",
    "sandbox/run.ts names codex",
    "sandbox/run.ts names opencode",
    "sandbox/run.ts names antigravity",
    "sandbox/string.ts names codex",
    "sandbox/suffix.ts names claude-code",
    "sandbox/suffix.ts names codex",
    "sandbox/template.ts names codex",
    "sandbox/upper.ts names codex",
    "sandbox/url.ts names codex",
  ]);
});

// A plug-in's own suite members are named at registration, so an empty name fails here and never after a live turn.
test("every registered plug-in's suite names each member, as the profile's members maps key them", () => {
  for (const plugin of HARNESSES) {
    for (const name of Object.keys(plugin.suite ?? {})) {
      expect(() => memberNameOf(name, `${plugin.name}'s suite`)).not.toThrow();
    }
  }
  expect(() => memberNameOf("", "the example's suite")).toThrow(
    "the example's suite names a member without a name",
  );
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
  const target = {
    home: join(root.path, "home"),
    userHome: join(root.path, "home"),
    workspace: join(root.path, "workspace"),
    tree: join(root.path, "workspace"),
  };
  const written = await example.session.write(
    sessionWith([]),
    exampleProfile(),
    target,
    async () => new Map(),
  );
  const laid = join(root.path, "laid");

  expect(await example.session.read(target.home, written.sessionId)).toBeDefined();
  expect(example.session.files(target.home, written.sessionId)).toEqual(written.paths);

  await example.session.lay(written.paths[0] ?? "", laid);
  expect(example.session.pick(laid)).toBe(written.sessionId);
  expect(await documentRead(example.session, laid, written.sessionId)).toEqual(
    await documentRead(example.session, target.home, written.sessionId),
  );
});

test("every shipped plug-in has its row in the README's harness table, its page under gaps/, and its pin", () => {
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
    gaps: new Map([
      [
        "opencode",
        ["## opencode", "", "### slots", "", "- `cwd` the workspace path", ""].join("\n"),
      ],
      [
        "claude-code",
        ["## claude-code", "", "### codex", "", "- `model` the model id", ""].join("\n"),
      ],
    ]),
    pins: '{ "opencode": { "version": "1.0.0", "models": {} }, "claude-code": { "version": "2.0.0", "models": {} } }',
  };

  expect(unlisted(["opencode", "claude-code", "codex"], documents)).toEqual([
    "claude-code lacks its row in README.md's harness table",
    "codex lacks its page under gaps/",
    `codex lacks its pin in ${PINS_FILE}`,
  ]);
});

test("README's models cell and the harness page's gated-models row (gaps/<name>.md) of every pinned harness list the pins' strings, which the gate builds and judges beyond the probe name", () => {
  expect(modelsDisagreements(documentsUnder(REPO_ROOT))).toEqual([]);
});

// A planted page of one harness: its heading, then the lines of its settled list.
function settledPage(name: string, ...rows: string[]): [string, string] {
  return [name, [`## ${name}`, "", "### settled", "", ...rows, ""].join("\n")];
}

// Hand-written pages over registered names: a string missing from a cell, one extra in a cell and a row, one
// misspelled in a row, and a section without the row, each named with both lists where there are two.
test("the controls: a missing, an extra, a misspelled, and an absent list are each named against the pins", () => {
  const documents: Documents = {
    readme: [
      "## Harnesses",
      "",
      "| Harness       | `request` (next turn)                           | `models` (gated)       |",
      "| ------------- | ----------------------------------------------- | ---------------------- |",
      "| `claude-code` | [`--live`; derived served](gaps/claude-code.md) | `claude-sonnet-4-5`    |",
      "| `codex`       | [`--live`; derived served](gaps/codex.md)       | probe name only        |",
      "| `opencode`    | [`--live`; derived served](gaps/opencode.md)    | `gpt-5`, `gpt-5-mini`  |",
      "| `antigravity` | [`--live`; derived served](gaps/antigravity.md) | probe name only        |",
      "",
    ].join("\n"),
    gaps: new Map([
      settledPage("claude-code", "- `gated-models` `claude-sonnet-4-5` and `claude-opus-5`"),
      settledPage("codex", "- `gated-models` `gpt-5`"),
      settledPage("opencode", "- `gated-models` `gpt-5-mimi`"),
      settledPage("antigravity", "- `billing` no gated-models row"),
    ]),
    pins: JSON.stringify({
      "claude-code": {
        version: "2.0.0",
        models: { claude: ["claude-sonnet-4-5", "claude-opus-5"] },
      },
      codex: { version: "1.0.0", models: {} },
      opencode: { version: "1.0.0", models: { gpt: ["gpt-5-mini"] } },
      antigravity: { version: "1.0.0", models: {} },
    }),
  };

  expect(modelsDisagreements(documents)).toEqual([
    "claude-code: README.md's models cell lists claude-sonnet-4-5; the pins list claude-sonnet-4-5, claude-opus-5",
    "codex: gaps/codex.md's gated-models row lists gpt-5; the pins list none",
    "opencode: README.md's models cell lists gpt-5, gpt-5-mini; the pins list gpt-5-mini",
    "opencode: gaps/opencode.md's gated-models row lists gpt-5-mimi; the pins list gpt-5-mini",
    "antigravity: gaps/antigravity.md has 0 - `gated-models` rows under ### settled, not one",
  ]);
});

test("every pin's version, README's version cell, and the harness page's verified-version row (gaps/<name>.md) name the version the plug-in's record is verified at, which the nightly's bump moves together", () => {
  expect(versionDisagreements(documentsUnder(REPO_ROOT))).toEqual([]);
});

// Hand-written pages over registered names, each pin, cell, or row off the plug-in's version its own way: a pin
// behind the plug-in beside a cell and a row that agree (a bullet's span under the row counting for nothing), a
// cell and a row naming another version, a cell of two spans beside a row of two, and a table and a section without
// the row.
test("the controls: a pin, a cell, or a row at another version, a cell or a row of two spans, and an absent cell or row are each named against the plug-in", () => {
  const verified = (name: string): string => harnessNamed(name).lines.current;
  const other = (name: string): string => `${verified(name)}-other`;
  const documents: Documents = {
    readme: [
      "## Harnesses",
      "",
      "| Harness       | `version` (verified)                               |",
      "| ------------- | -------------------------------------------------- |",
      `| \`claude-code\` | \`${verified("claude-code")}\`                      |`,
      `| \`codex\`       | \`${other("codex")}\`                               |`,
      `| \`opencode\`    | \`${verified("opencode")}\`, \`${other("opencode")}\` |`,
      "",
    ].join("\n"),
    gaps: new Map([
      settledPage(
        "claude-code",
        `- \`verified-version\` \`${verified("claude-code")}\`, the version the record is verified at`,
        "  - a bullet whose span, `9.9.9`, is no span of the row's own",
      ),
      settledPage(
        "codex",
        `- \`verified-version\` \`${other("codex")}\`, the version the record is verified at`,
      ),
      settledPage(
        "opencode",
        `- \`verified-version\` \`${verified("opencode")}\` and \`${other("opencode")}\`, two versions`,
      ),
      settledPage("antigravity", "- `store-version` no verified-version row"),
    ]),
    pins: JSON.stringify({
      "claude-code": { version: other("claude-code"), models: {} },
      codex: { version: verified("codex"), models: {} },
      opencode: { version: verified("opencode"), models: {} },
      antigravity: { version: verified("antigravity"), models: {} },
    }),
  };

  expect(versionDisagreements(documents)).toEqual([
    `claude-code: ${PINS_FILE} pins ${other("claude-code")}; the plug-in is verified at ${verified("claude-code")}`,
    `codex: README.md's version cell names ${other("codex")}; the plug-in is verified at ${verified("codex")}`,
    `codex: gaps/codex.md's verified-version row names ${other("codex")}; the plug-in is verified at ${verified("codex")}`,
    `opencode: the version cell for opencode reads "\`${verified("opencode")}\`, \`${other("opencode")}\`"; the grammar is \`<version>\``,
    "opencode: gaps/opencode.md's `verified-version` row has 2 code spans past its kind, not one",
    "antigravity: README.md's harness table has no row for antigravity",
    "antigravity: gaps/antigravity.md has 0 - `verified-version` rows under ### settled, not one",
  ]);
});

test("every authored fixture profile of a pinned harness names the version the plug-in's record is verified at, so a cache planted from it serves the verified reference", () => {
  const pins = pinsOf(readFileSync(join(REPO_ROOT, PINS_FILE), "utf8"));

  expect(fixtureDisagreements(REPO_ROOT, pins)).toEqual([]);
});

// A scratch fixture tree over registered names: a profile at the plug-in's version, a stem at another, a file that
// is no authored profile at another (counting for nothing), and a plug-in with no folder (nothing to name).
test("the controls: a stem at another version is named by its path, a file that is no profile and a plug-in without a folder count for nothing", () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "verbatim-registry-fixtures-"));
  const pins = pinsOf(
    JSON.stringify({
      codex: { version: "1.0.0", models: {} },
      opencode: { version: "1.0.0", models: {} },
    }),
  );
  const verified = harnessNamed("codex").lines.current;
  const folder = join(root.path, "tests", "fixtures", "sessions", "codex");
  mkdirSync(folder, { recursive: true });
  writeFileSync(
    join(folder, "profile.json"),
    JSON.stringify({ harness: { name: "codex", version: verified } }),
  );
  writeFileSync(
    join(folder, "profile-lite.json"),
    JSON.stringify({ harness: { name: "codex", version: "0.0.1" } }),
  );
  writeFileSync(
    join(folder, "request.json"),
    JSON.stringify({ harness: { name: "codex", version: "0.0.2" } }),
  );

  expect(fixtureDisagreements(root.path, pins)).toEqual([
    `codex: tests/fixtures/sessions/codex/profile-lite.json names 0.0.1; the plug-in is verified at ${verified}`,
  ]);
});

test("every registered plug-in declares the wire paths its home and its launcher own in the pattern grammar, each kind once, each launcher pattern global, and its page's home-owned and launcher-owned rows list the declared classes", () => {
  expect(ownedDisagreements(HARNESSES, documentsUnder(REPO_ROOT).gaps)).toEqual([]);
});

// Hand-written plug-ins over the example and hand-written pages: a path outside the grammar, one starting outside
// the live request, a kind twice, a row listing another class, a row listing one class fewer, a page without the
// row, a plug-in without a page, a launcher row with no launcher entry (a class named, or a bare "none"), and a
// launcher pattern without the global flag, each named; the ones that agree name nothing, a bullet's spans not read
// as classes, and the launcher row absent where the plug-in declares no launcher class.
test("the controls: a malformed path, a path outside the live request, a repeated kind, a row that disagrees, a missing row, a missing page, a launcher row with no declaration, and a pattern without the global flag are each named", () => {
  const declaring = (name: string, owned: Harness["owned"]): Harness => ({
    ...example,
    name,
    owned,
  });
  const tools: Owned = { owner: "home", kind: "tools", paths: ["body.tools"] };
  const entrypoint: Owned = {
    owner: "launcher",
    kind: "entrypoint",
    paths: ["body.metadata.user_id"],
    pattern: /"cc_entrypoint":"[^"]*"/g,
  };
  const plugins = [
    declaring("malformed", [{ ...tools, paths: ["body.tools["] }]),
    declaring("bodyless", [{ ...tools, paths: ["tools"] }]),
    declaring("repeated", [tools, { ...tools, paths: ["body.tools[*].name"] }]),
    declaring("other", [tools]),
    declaring("fewer", [
      tools,
      { owner: "home", kind: "settings", paths: ["body.metadata.user_id"] },
    ]),
    declaring("rowless", [tools]),
    declaring("pageless", [tools]),
    declaring("agreeing", [tools]),
    declaring("launching", [tools, entrypoint]),
    declaring("undeclared", [tools]),
    declaring("bare", [tools]),
    declaring("global", [tools, { ...entrypoint, pattern: /"cc_entrypoint":"[^"]*"/ }]),
  ];
  const page = (name: string, rows: string): string =>
    [`## ${name}`, "", "### settled", "", rows, ""].join("\n");
  const gaps = new Map([
    ["other", page("other", "- `home-owned` `memory`: the wrong class")],
    ["fewer", page("fewer", "- `home-owned` `tools`: one class short")],
    ["rowless", page("rowless", "- `gated-models` none beyond the probe name")],
    [
      "agreeing",
      page(
        "agreeing",
        "- `home-owned` `tools`: the tool list\n  - `tools` covers the list whole, a `metadata` span here counting for nothing",
      ),
    ],
    [
      "launching",
      page(
        "launching",
        "- `home-owned` `tools`: the tool list\n- `launcher-owned` `entrypoint`: the headless flag's value",
      ),
    ],
    [
      "undeclared",
      page(
        "undeclared",
        "- `home-owned` `tools`: the tool list\n- `launcher-owned` `entrypoint`: a class the plug-in does not declare",
      ),
    ],
    [
      "bare",
      page(
        "bare",
        "- `home-owned` `tools`: the tool list\n- `launcher-owned` none: a row where the plug-in declares no class",
      ),
    ],
    [
      "global",
      page(
        "global",
        "- `home-owned` `tools`: the tool list\n- `launcher-owned` `entrypoint`: the headless flag's value",
      ),
    ],
  ]);

  expect(ownedDisagreements(plugins, gaps)).toEqual([
    'malformed: malformed leaf pattern "body.tools["',
    'bodyless: the home-owned path "tools" starts outside the live request',
    "repeated: a home-owned kind is declared twice",
    "other: the home-owned row lists memory; the plug-in declares tools",
    "fewer: the home-owned row lists tools; the plug-in declares tools, settings",
    "rowless: gaps/rowless.md has 0 - `home-owned` rows under ### settled, not one",
    "pageless: no gaps/pageless.md",
    "undeclared: gaps/undeclared.md has 1 - `launcher-owned` rows under ### settled, which the plug-in declares no class for",
    "bare: gaps/bare.md has 1 - `launcher-owned` rows under ### settled, which the plug-in declares no class for",
    "global: the launcher-owned entrypoint pattern lacks the global flag",
  ]);
});

// Every plug-in says how it meets the continuous history (the derived request's two histories): its page
// (gaps/<name>.md) carries one `continuous-history` row, under settled where its derive composes that history and under
// unverified where it refuses with its why; a plug-in that flips `continuousHistory` moves the row, and a new
// plug-in without the row fails here before the end-to-end tier builds it.
test("every plug-in's page (gaps/<name>.md) carries one continuous-history row, under settled where it derives the history and under unverified where it refuses", () => {
  const placed = HARNESSES.map((plugin) => {
    const own = plugin.continuousHistory.derived ? "settled" : "unverified";
    const other = plugin.continuousHistory.derived ? "unverified" : "settled";
    const where = [own, other].filter((list) =>
      gapRows(plugin.name, list).has("continuous-history"),
    );

    return `${plugin.name}: under ${where.join(" and ") || "no list"}`;
  });

  expect(placed).toEqual(
    HARNESSES.map(
      (plugin) =>
        `${plugin.name}: under ${plugin.continuousHistory.derived ? "settled" : "unverified"}`,
    ),
  );
});

const KEY_HEADER_KIND = "key-header";
// A page whose one harness's row names the x-api-key variable and not the bearer one.
const PLANTED_GAPS = [
  "## alpha",
  "",
  "### settled",
  "",
  "- `key-header` the key goes as `x-api-key` under `ALPHA_API_KEY`, and as a bearer token under a variable the row forgets",
  "",
].join("\n");

/** The variables env() fills with the key, under each form the plug-in declares. */
type KeyVariables = ReadonlyMap<KeyHeader, readonly string[]>;

// The variables env() fills with the key under `keyHeader`, for a plug-in that declares that form.
async function keyVariables(
  plugin: Harness,
  userHome: string,
  keyHeader: KeyHeader,
): Promise<string[]> {
  const env = await plugin.launch.env({
    home: plugin.launch.homeUnder(userHome),
    userHome,
    workspace: join(userHome, "ws"),
    tempDir: join(userHome, "tmp"),
    runtimeDir: "/tmp/example-runtime",
    endpoint: { ...REAL_ENDPOINT, keyHeader },
    window: undefined,
    model: "probe-model",
    sessionId: "e0e0e0e0-e0e0-4e0e-8e0e-e0e0e0e0e0e0",
  });

  return Object.entries(env)
    .filter(([, value]) => value === REAL_ENDPOINT.key)
    .map(([name]) => name);
}

// The variables env() fills with the key under each form the plug-in declares.
async function declaredKeyVariables(plugin: Harness, userHome: string): Promise<KeyVariables> {
  const entries: [KeyHeader, string[]][] = [];
  for (const keyHeader of plugin.launch.keyHeaders) {
    entries.push([keyHeader, await keyVariables(plugin, userHome, keyHeader)]);
  }

  return new Map(entries);
}

// Where the harness's key-header row in `gaps` names no variable env() fills with the key, one line each.
function keyHeaderRowGaps(gaps: string, harness: string, variables: KeyVariables): string[] {
  const row = settledRowOf(gaps, harness, KEY_HEADER_KIND);

  return [...variables].flatMap(([keyHeader, names]) =>
    names
      .filter((name) => !row.spans.includes(name))
      .map(
        (name) =>
          `${harness}: the key-header row names no ${name}, which env() fills with the key under ${keyHeader}`,
      ),
  );
}

test.each(HARNESSES.map((plugin) => [plugin.name, plugin] as const))(
  "%s's env() fills a variable with the key under each header form it declares, and refuses each it does not by name",
  async (_name, plugin) => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-registry-env-"));
    const declared = plugin.launch.keyHeaders;

    for (const keyHeader of KEY_HEADERS) {
      if (declared.includes(keyHeader)) {
        expect(await keyVariables(plugin, scratch.path, keyHeader), keyHeader).not.toEqual([]);
      } else {
        await expect(keyVariables(plugin, scratch.path, keyHeader), keyHeader).rejects.toThrow(
          keyHeader,
        );
      }
    }
  },
);

test.each(HARNESSES.map((plugin) => [plugin.name, plugin] as const))(
  "%s's gaps page key-header row names every variable its env() fills with the key, under each form it declares",
  async (_name, plugin) => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-registry-env-"));
    const page = gapsPage(plugin.name);

    expect(
      keyHeaderRowGaps(page, plugin.name, await declaredKeyVariables(plugin, scratch.path)),
    ).toEqual([]);
  },
);

test("the control: a key-header row that forgets the bearer variable while naming the x-api-key one is named for the one it forgets", () => {
  const variables: KeyVariables = new Map([
    ["x-api-key", ["ALPHA_API_KEY"]],
    ["authorization", ["ALPHA_AUTH_TOKEN"]],
  ]);

  expect(keyHeaderRowGaps(PLANTED_GAPS, "alpha", variables)).toEqual([
    "alpha: the key-header row names no ALPHA_AUTH_TOKEN, which env() fills with the key under authorization",
  ]);
});

// The eighth concern is the versions a plug-in reads: its line and the behaviors declared on it. A behavior's rules
// are semver ranges, so a gap or an overlap between two rules shows at a version no author tried, and a rule left
// behind a raised floor is read by no store yet maintained forever. The coverage census asks every behavior through
// its own `for` at the floor, the current, the release of every comparator version a rule names, and the patch
// after each, which stands for the open interval after it (`<=v` closes at v, so the piece after v is a sample of
// its own; `for` reads a prerelease as its release, so no release lies between a boundary and its next patch); the
// dead-rules census lists each rule no sample selects, by behavior and rule name with its range, the list a floor
// raise deletes. Both take any line, so the controls plant each fault beside a line that passes.

// The release of every comparator version a behavior's ranges name (`>=0.172.0 <0.179.0 || 0.180.x` names
// 0.172.0, 0.179.0, 0.180.0, and 0.181.0, the last from the x-range's `<0.181.0-0`); a bare `*` names none.
function boundaries(behavior: Behavior<unknown>): string[] {
  return behavior.rules.flatMap((rule) =>
    new Range(rule.range).set
      .flat()
      .flatMap((comparator) =>
        comparator.semver instanceof SemVer
          ? [truncate(comparator.semver.version, "patch") ?? ""]
          : [],
      ),
  );
}

// The versions a behavior is asked at: the line's two ends, every boundary inside it, and the patch after each
// boundary, in version order.
function samples(behavior: Behavior<unknown>): string[] {
  const { floor, current } = behavior.line;
  const inside = (version: string): boolean => !lt(version, floor) && !gt(version, current);
  const past = boundaries(behavior).flatMap((boundary) => [
    boundary,
    inc(boundary, "patch") ?? boundary,
  ]);

  return [...new Set([floor, current, ...past].filter(inside))].sort(compare);
}

/** Where a plug-in's behaviors fail to resolve to one rule inside its line, one line each: the sampled version with the behavior's own refusal. */
function coverageFaults(name: string, line: Line): string[] {
  return line.behaviors.flatMap((behavior) =>
    samples(behavior).flatMap((version) => {
      try {
        behavior.for(version);

        return [];
      } catch (error) {
        return [`${name} ${messageOf(error)}`];
      }
    }),
  );
}

/** The rules of a plug-in no version of its line selects, by behavior and rule name with the declared range: what a floor raise deletes, with their fixtures and gaps rows. */
function deadRules(name: string, line: Line): string[] {
  return line.behaviors.flatMap((behavior) => {
    const versions = samples(behavior);

    return behavior.rules.flatMap((rule) =>
      versions.some((version) => satisfies(version, rule.range))
        ? []
        : [
            `${name} ${behavior.name} ${rule.name} (${rule.range}): no version from ${line.floor} through ${line.current} holds it`,
          ],
    );
  });
}

test("every registered plug-in's behaviors resolve to one rule at every version of its line, the boundaries and the point past each sampled", () => {
  expect(HARNESSES.flatMap((plugin) => coverageFaults(plugin.name, plugin.lines))).toEqual([]);
});

// Hand-authored lines: a gap between two rules, which no boundary shows and the patch past the first rule's end
// does; an overlap at a boundary; and beside them a line whose three rules meet exactly, x-ranges included, which
// passes.
test("the controls: a gap past a rule's end and an overlap at a boundary are each named with the behavior's own refusal; rules that meet pass", () => {
  const line = lineOf("0.172.0", "0.180.0");
  behavior(line, "window", [
    { name: "legacy", range: ">=0.172.0 <=0.175.0", rule: 1 },
    { name: "incremental", range: ">=0.179.0", rule: 2 },
  ]);
  behavior(line, "result-row", [
    { name: "two-rows", range: "<=0.179.0", rule: 1 },
    { name: "one-row", range: ">=0.179.0", rule: 2 },
  ]);
  const meeting = lineOf("0.172.0", "0.180.0");
  behavior(meeting, "catalog", [
    { name: "first", range: "<0.175.0", rule: 1 },
    { name: "second", range: "0.175.x || 0.176.x", rule: 2 },
    { name: "third", range: ">=0.177.0", rule: 3 },
  ]);

  expect(coverageFaults("planted", line)).toEqual([
    "planted window: no rule holds at 0.175.1; this plug-in reads 0.172.0 through 0.180.0",
    "planted result-row: two-rows, one-row hold together at 0.179.0; this plug-in reads 0.172.0 through 0.180.0",
  ]);
  expect(coverageFaults("planted", meeting)).toEqual([]);
});

test("no registered plug-in keeps a rule no version of its line selects, which a floor raise would have deleted", () => {
  expect(HARNESSES.flatMap((plugin) => deadRules(plugin.name, plugin.lines))).toEqual([]);
});

// A hand-authored line after a floor raise from 0.172.0 to 0.179.0: the older rule ends below the new floor, a rule
// closing at the floor itself still holds there, a rule opening past the current is listed, and so is one whose two
// ranges surround the line, which no end comparison shows.
test("the control: a rule ending below the floor, one opening past the current, and one surrounding the line are listed by behavior and rule name with the range; one closing at the floor stays", () => {
  const line = lineOf("0.179.0", "0.180.0");
  behavior(line, "result-row", [
    { name: "two-rows", range: ">=0.172.0 <0.179.0", rule: 1 },
    { name: "one-row", range: ">=0.179.0", rule: 2 },
  ]);
  behavior(line, "window", [
    { name: "legacy", range: "<=0.179.0", rule: 1 },
    { name: "incremental", range: ">0.179.0 <0.181.0", rule: 2 },
    { name: "next", range: ">=0.181.0", rule: 3 },
  ]);
  behavior(line, "reasoning", [
    { name: "inside", range: ">=0.179.0 <=0.180.0", rule: 1 },
    { name: "outside", range: "<0.179.0 || >0.180.0", rule: 2 },
  ]);

  expect(deadRules("planted", line)).toEqual([
    "planted result-row two-rows (>=0.172.0 <0.179.0): no version from 0.179.0 through 0.180.0 holds it",
    "planted window next (>=0.181.0): no version from 0.179.0 through 0.180.0 holds it",
    "planted reasoning outside (<0.179.0 || >0.180.0): no version from 0.179.0 through 0.180.0 holds it",
  ]);
});
