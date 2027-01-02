// The plug-in boundary and the documents every plug-in keeps, nine concerns checked in one place, each against a
// root or texts, so a control plants the drift beside a mention that must not count:
//   1. a harness name under src/ sits in its own folder and the registry alone, prose included; a name matches at
//      its own word boundaries (`codeX` is not codex, `launchAntiGravity` is antigravity), a URL in a comment and
//      a gaps page cited by its path in a comment (gaps/<name>.md) are citations, not names, where the same path
//      in code counts, and a reserved documentation domain (example.com, RFC 2606) standing whole is no name
//   2. an unwritten session in an empty home reads as none yet, with no files and no throw; only absence is none yet
//   3. README's row, the harness page and the pin list the shipped plug-ins; the example has a page alone
//   4. README's models cell and the page's gated-models row list exactly the pins' strings
//   5. a pin's version, README's cell, the page's verified-version row and the authored fixture profiles name the
//      version the plug-in is verified at, which the nightly's bump moves together
//   6. each plug-in's wire paths sit inside the grammar and the live roots, a kind once, the launcher pattern
//      global, and the page's owner rows name the declared classes
//   7. every plug-in's page carries one continuous-history row, under settled where its derive composes that
//      history and under unverified where it refuses
//   8. env() takes each key-header form `keyHeaders` declares and refuses the rest; the page's key-header row
//      names every variable it fills
//   9. the versions a plug-in reads: its line and the behaviors declared on it (the block at the end)

import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { sortBy, unionBy, uniq, uniqBy } from "es-toolkit";
import { compare, gt, inc, lt, Range, SemVer, satisfies, truncate } from "semver";
import { SKIP, visit } from "tree-visit";
import type { Node } from "typescript/ast";
import { isJSDocNodeKind } from "typescript/ast/is";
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
import { leafCoverage, spanNamer } from "../../../../src/profile/measure/unstable.ts";
import type { LiveRequest, UnstableMessage } from "../../../../src/profile/store/records.ts";
import { memberNameOf, PROBE_MODEL } from "../../../../src/profile/store/records.ts";
import { profileMalformation } from "../../../../src/profile/store/store.ts";
import { type DialectName, KEY_HEADERS, type KeyHeader } from "../../../../src/request/records.ts";
import { messageOf } from "../../../../src/shared/error.ts";
import { pathsUnder } from "../../../../src/shared/fs.ts";
import { documentRead } from "../../../helpers/atif/stream.ts";
import { fenceStart, placedAt } from "../../../helpers/contract/placement.ts";
import { CHILD_CAP } from "../../../helpers/host/constants.ts";
import { REAL_ENDPOINT } from "../../../helpers/launch/endpoints.ts";
import { authoredProfilePaths, FIXTURES_PATH } from "../../../helpers/repo/authored.ts";
import {
  gapsPage,
  gapsPagePath,
  gapsPagesUnder,
  gatedModels,
  rowKindsUnder,
  rowsUnder,
  settledRowOf,
  settledRows,
  settledSpans,
  type VersionReading,
  verifiedVersion,
} from "../../../helpers/repo/gaps_rows.ts";
import { type ModelsReading, type Pin, pinnedModels, pinsOf } from "../../../helpers/repo/pins.ts";
import { harnessTable, listedModels, listedVersion } from "../../../helpers/repo/readme.ts";
import { exampleProfile, sessionWith } from "../../example/harness/fixtures.ts";

setDefaultTimeout(CHILD_CAP);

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
// The page path a comment may cite, a registered plug-in's and whole; inside a longer path or name it is the name.
const PAGE_CITATION = new RegExp(
  `(?<![a-zA-Z0-9_./-])gaps/(?:${HARNESSES.map(({ name }) => name).join("|")})\\.md(?![a-zA-Z0-9_/~-]|\\.[a-zA-Z0-9_~])`,
  "g",
);
// A URL in a comment is a citation, blanked whole (a scheme, `://`, the token's non-whitespace rest), so the host it
// names is no plug-in's name: https://gateway.example.com/llm goes as one unit.
const URL_CITATION = /[A-Za-z][A-Za-z0-9+.-]*:\/\/\S+/g;
// The documentation domains RFC 2606 reserves (https://www.rfc-editor.org/rfc/rfc2606#section-3) name no plug-in.
// One is blanked as a whole token alone: nothing of a longer name before it (a letter, a digit, a dot, a hyphen, an
// underscore), and after it the end, whitespace, a URL delimiter, closing punctuation, or a sentence's period; so
// plugins.example.org, example.orgId, example.org._tag and ./example.com.ts stay names.
const RESERVED_EXAMPLE_DOMAIN =
  /(?<![A-Za-z0-9._-])example\.(?:com|net|org)(?=$|\s|[/?#:)\]"'`,;]|\.(?:\s|$))/gi;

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

// `source` with every URL and every page citation inside a comment blanked and every other byte kept. TypeScript's parser reads
// the file, so a string, template or regular expression holding the same characters is never a comment. The parser
// is the installed typescript's own process, held by `api` for the whole scan.
//
// A comment is the trivia before a node's start or after its end, over every node and token of the tree:
// getChildren lists the braces and keywords forEachChild skips, where a comment beside one would otherwise sit at
// no visited boundary.
async function withoutCitations(api: API, path: string, source: string): Promise<string> {
  await using retained = await api.createSourceFile(path, source);
  const found: [start: number, end: number][] = [];
  visit<Node>(retained.sourceFile, {
    // tree-visit types a node's children mutable, and the parser hands them read-only; the walk writes none.
    getChildren: (node) => [...node.getChildren()],
    onEnter: (node) => {
      // A JSDoc block is one comment; its inner tags are nodes whose boundaries sit inside it, where a `//` in the
      // text would read as a comment of its own.
      if (isJSDocNodeKind(node.kind)) return SKIP;
      for (const range of getLeadingCommentRanges(source, node.pos) ?? [])
        found.push([range.pos, range.end]);
      for (const range of getTrailingCommentRanges(source, node.end) ?? [])
        found.push([range.pos, range.end]);
    },
  });

  // Two found ranges may overlap (one comment reached from two boundaries, or a range running into the next); a
  // range starting behind the cursor is dropped, so every byte is kept once.
  let kept = "";
  let cursor = 0;
  for (const [start, end] of sortBy(
    uniqBy(found, ([start]) => start),
    [([start]) => start],
  )) {
    if (start < cursor) continue;
    kept +=
      source.slice(cursor, start) +
      source.slice(start, end).replaceAll(URL_CITATION, " ").replaceAll(PAGE_CITATION, " ");
    cursor = end;
  }

  return kept + source.slice(cursor);
}

async function mentionsOutsideOwnFolder(root: string): Promise<string[]> {
  await using api = new API({ cwd: root });
  const findings: string[] = [];
  for (const path of pathsUnder(root, (entry) => entry.isFile() && entry.name.endsWith(".ts"))) {
    if (path === REGISTRY) continue;

    const source = await withoutCitations(api, path, readFileSync(join(root, path), "utf8"));
    const text = wordsOf(source.replaceAll(RESERVED_EXAMPLE_DOMAIN, " "));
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

// A pinned harness's authored fixture profiles under `root`, each against the store's own reading (a fixture the
// store cannot read proves nothing of what a test plants or derives from it), then against the plug-in's name and
// version (the store reads a planted profile under a key naming both): one line per file that differs, by its path
// from the root, in name order; nothing where every one agrees.
function fixtureDisagreements(root: string, pins: readonly Pin[]): string[] {
  return pins.flatMap(({ plugin }) =>
    authoredProfilePaths(root, plugin.name).flatMap((file) => {
      const parsed = JSON.parse(readFileSync(file, "utf8")) as unknown;
      const why = profileMalformation(parsed);
      if (why !== undefined) return [`${plugin.name}: ${relative(root, file)} ${why}`];

      const { harness } = parsed as { harness: { name: string; version: string } };
      if (harness.name !== plugin.name) {
        return [
          `${plugin.name}: ${relative(root, file)} names the harness ${harness.name}; the folder is ${plugin.name}'s`,
        ];
      }
      if (harness.version === plugin.lines.current) return [];

      return [
        `${plugin.name}: ${relative(root, file)} names ${harness.version}; the plug-in is verified at ${plugin.lines.current}`,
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

test("every spelling is seen, a page path in code, a file name, a member access and a longer name around a reserved domain too; unrelated names, a cited URL, a whole reserved domain, data files, allowed places and a cited page pass", async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "verbatim-registry-guard-"));
  // Each planted file says in its own text what it pins. The expectation lists the counted ones; the rest pass: a
  // spelling that is no name, a page cited in a comment, a data file, and the planted registry, which the scan
  // exempts by path.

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
  // A brace in a regex inside a substitution would end the template for a scanner counting braces; the parser
  // reads on, so the comment after the template and the text inside it land where they are.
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
    join(root.path, "sandbox", "backup.ts"),
    "// gaps/codex.md~ is an editor's backup of the page, not the page.\nexport const backup = 1;\n",
  );
  writeFileSync(
    join(root.path, "sandbox", "alias.ts"),
    "// gaps/agy.md is no page: the alias has none of its own.\nexport const alias = 1;\n",
  );
  writeFileSync(
    join(root.path, "sandbox", "domain.ts"),
    '// The spec\'s validator takes https://example.com/?a[]=1; example.net and example.org are as free.\nexport const host = "example.com";\n',
  );
  writeFileSync(
    join(root.path, "sandbox", "gateway.ts"),
    "// The gateway serves https://gateway.example.com/llm to every plug-in.\nexport const gateway = 1;\n",
  );
  writeFileSync(
    join(root.path, "sandbox", "hooks.ts"),
    "// The hooks file is the example plug-in's, not this one's.\nexport const hooks = 1;\n",
  );
  writeFileSync(
    join(root.path, "sandbox", "subdomain.ts"),
    "// plugins.example.org is a longer host, not the reserved domain.\nexport const subdomain = 1;\n",
  );
  writeFileSync(
    join(root.path, "sandbox", "member.ts"),
    "// example.orgId is a member access, not the reserved domain.\nexport const member = 1;\n",
  );
  writeFileSync(
    join(root.path, "sandbox", "tag.ts"),
    "// example.org._tag is a longer name, not the reserved domain.\nexport const tag = 1;\n",
  );
  writeFileSync(
    join(root.path, "sandbox", "filename.ts"),
    "// ./example.com.ts is a module name, not the reserved domain.\nexport const filename = 1;\n",
  );
  writeFileSync(
    join(root.path, "sandbox", "copy.ts"),
    "// ./example.com._bak is a copy's name, not the reserved domain.\nexport const copy = 1;\n",
  );
  writeFileSync(
    join(root.path, "sandbox", "session.ts"),
    "// The session is read through codex.session.\nexport const session = 1;\n",
  );
  writeFileSync(join(root.path, "sandbox", "database.ts"), 'export const file = "opencode.db";\n');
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
    "sandbox/backup.ts names codex",
    "sandbox/block.ts names codex",
    "sandbox/copy.ts names example",
    "sandbox/database.ts names opencode",
    "sandbox/dotted.ts names codex",
    "sandbox/filename.ts names example",
    "sandbox/home.ts names codex",
    "sandbox/hooks.ts names example",
    "sandbox/jsdoc.ts names codex",
    "sandbox/member.ts names example",
    "sandbox/near-inner.ts names codex",
    "sandbox/near-left.ts names codex",
    "sandbox/near-right.ts names codex",
    "sandbox/pages.ts names codex",
    "sandbox/prefix.ts names codex",
    "sandbox/regexstring.ts names codex",
    "sandbox/run.ts names codex",
    "sandbox/run.ts names opencode",
    "sandbox/run.ts names antigravity",
    "sandbox/session.ts names codex",
    "sandbox/string.ts names codex",
    "sandbox/subdomain.ts names example",
    "sandbox/suffix.ts names claude-code",
    "sandbox/suffix.ts names codex",
    "sandbox/tag.ts names example",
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
  const target = placedAt(join(root.path, "home"), join(root.path, "workspace"));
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
        models: { claude: { members: ["claude-sonnet-4-5", "claude-opus-5"] } },
      },
      codex: { version: "1.0.0", models: {} },
      opencode: { version: "1.0.0", models: { gpt: { members: ["gpt-5-mini"] } } },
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

test("every authored fixture profile of a pinned harness is a profile the store reads and names its plug-in at the version the plug-in's record is verified at, so a cache planted from it serves the verified reference", () => {
  const pins = pinsOf(readFileSync(join(REPO_ROOT, PINS_FILE), "utf8"));

  expect(fixtureDisagreements(REPO_ROOT, pins)).toEqual([]);
});

// A scratch fixture tree over registered names: a profile at the plug-in's version, a stem at another, a stem
// naming another harness, a stem the store cannot read, a file that is no authored profile at another version
// (counting for nothing), and a plug-in with no folder (nothing to name). The profiles are the repository's
// authored one under another version or name, so that alone differs.
test("the controls: a stem at another version is named by its path, one naming another harness by that name, a stem the store cannot read by the store's reason, a file that is no profile and a plug-in without a folder count for nothing", () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "verbatim-registry-fixtures-"));
  const pins = pinsOf(
    JSON.stringify({
      codex: { version: "1.0.0", models: {} },
      opencode: { version: "1.0.0", models: {} },
    }),
  );
  const verified = harnessNamed("codex").lines.current;
  const authored = JSON.parse(
    readFileSync(join(REPO_ROOT, FIXTURES_PATH, "codex", "profile.json"), "utf8"),
  ) as { harness: { name: string; version: string } };
  const folder = join(root.path, "tests", "fixtures", "sessions", "codex");
  mkdirSync(folder, { recursive: true });
  writeFileSync(
    join(folder, "profile.json"),
    JSON.stringify({ ...authored, harness: { name: "codex", version: verified } }),
  );
  writeFileSync(
    join(folder, "profile-lite.json"),
    JSON.stringify({ ...authored, harness: { name: "codex", version: "0.0.1" } }),
  );
  writeFileSync(
    join(folder, "profile-foreign.json"),
    JSON.stringify({ ...authored, harness: { name: "opencode", version: verified } }),
  );
  writeFileSync(
    join(folder, "profile-bare.json"),
    JSON.stringify({ harness: { name: "codex", version: verified } }),
  );
  writeFileSync(
    join(folder, "request.json"),
    JSON.stringify({ harness: { name: "codex", version: "0.0.2" } }),
  );

  expect(fixtureDisagreements(root.path, pins)).toEqual([
    "codex: tests/fixtures/sessions/codex/profile-bare.json is not a profile: must have required property 'model'",
    "codex: tests/fixtures/sessions/codex/profile-foreign.json names the harness opencode; the folder is codex's",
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

// The row kind every plug-in's page carries once, where its derive's answer puts it.
const CONTINUOUS_HISTORY_KIND = "continuous-history";

// A page holding the row once under open and twice under settled, the control for the count over every list.
const SPREAD_HISTORY_GAPS = [
  "## alpha",
  "",
  "### open",
  "",
  "- `continuous-history` composed from the first step, in question",
  "",
  "### settled",
  "",
  "- `continuous-history` composed from the first step",
  "- `continuous-history` composed from the first step, said again",
  "",
].join("\n");

// How many continuous-history rows a page holds under each list that has one, in page order, on one line: counted
// as rows, so a row repeated under a list reads as two where a set of kinds reads as one, and a row under a second
// list shows beside the first.
function continuousHistoryCounts(markdown: string, harness: string): string {
  const counts = [...(rowsUnder(markdown, harness) ?? [])].flatMap(([list, rows]) => {
    const count = rows.filter((row) => row.kind === CONTINUOUS_HISTORY_KIND).length;

    return count === 0 ? [] : [`${count} under ${list}`];
  });

  return counts.length === 0 ? "none" : counts.join(", ");
}

// The wires whose body holds a `messages` list of `role` and `content` items, which the declared-message lift
// (compare.ts) walks; a message declared under another wire would be one no comparison reads.
const MESSAGE_WIRES: ReadonlySet<DialectName> = new Set(["anthropic", "openai-chat"]);

/**
 * Where a plug-in's declared messages (`unstableSpan.messages`) disagree with the comparison's reading or with its
 * page: a pattern without the global flag, which matchAll needs, a probe-model dialect whose body holds no messages
 * list, a missing page, and a kind with no row under the page's unstable list.
 */
function messageDisagreements(
  plugins: readonly Harness[],
  gaps: ReadonlyMap<string, string>,
): string[] {
  return plugins.flatMap((plugin) => {
    const { name } = plugin;
    const { messages } = plugin.unstableSpan;
    if (messages.length === 0) return [];

    const own = messages.flatMap((message) =>
      message.pattern.global
        ? []
        : [`${name}: the ${message.kind} message pattern lacks the global flag`],
    );
    const dialect = plugin.dialect(PROBE_MODEL);
    if (!MESSAGE_WIRES.has(dialect)) {
      own.push(
        `${name}: declares a message under the ${dialect} wire, whose body the lift does not read`,
      );
    }

    const page = gaps.get(name);
    if (page === undefined) return [...own, `${name}: no ${gapsPagePath(name)}`];

    const kinds = rowKindsUnder(page, name)?.get("unstable") ?? new Set<string>();

    return [
      ...own,
      ...messages.flatMap((message) =>
        kinds.has(message.kind)
          ? []
          : [
              `${name}: the ${message.kind} message has no row under ### unstable in ${gapsPagePath(name)}`,
            ],
      ),
    ];
  });
}

// A declared message is read with matchAll, under a body with a messages list, and named by its kind on the page:
// a pattern without the global flag would throw inside the comparison, a declaration under the responses wire
// would lift nothing, and a kind without its row would fail the release tier's page check, each first here.
test("every plug-in's declared messages are global patterns under a messages wire, each kind a row under its page's unstable list", () => {
  expect(messageDisagreements(HARNESSES, documentsUnder(REPO_ROOT).gaps)).toEqual([]);
});

test("the declared-message controls: a non-global pattern, a responses wire, a kind with no unstable row, and a missing page are each named; an agreeing declaration under either messages wire names nothing", () => {
  const listing: UnstableMessage = {
    kind: "listing",
    role: "system",
    pattern: /Listing/g,
    history: "continuous",
  };
  const declaring = (
    name: string,
    message: UnstableMessage,
    dialect: DialectName = "anthropic",
  ): Harness => ({
    ...example,
    name,
    dialect: () => dialect,
    unstableSpan: spanNamer([], [message]),
  });
  const page = (name: string, rows: string): string =>
    [`## ${name}`, "", "### unstable", "", rows, ""].join("\n");
  const plugins = [
    declaring("global", { ...listing, pattern: /Listing/ }),
    declaring("wired", listing, "openai-responses"),
    declaring("rowless", listing),
    declaring("pageless", listing),
    declaring("agreeing", listing),
    declaring("chat", listing, "openai-chat"),
  ];
  const gaps = new Map([
    ["global", page("global", "- `listing` the listing")],
    ["wired", page("wired", "- `listing` the listing")],
    ["rowless", page("rowless", "- `other` another row")],
    ["agreeing", page("agreeing", "- `listing` the listing")],
    ["chat", page("chat", "- `listing` the listing")],
  ]);

  expect(messageDisagreements(plugins, gaps)).toEqual([
    "global: the listing message pattern lacks the global flag",
    "wired: declares a message under the openai-responses wire, whose body the lift does not read",
    "rowless: the listing message has no row under ### unstable in gaps/rowless.md",
    "pageless: no gaps/pageless.md",
  ]);
});

// Every plug-in says how it meets the continuous history (the derived request's two histories): its page
// (gaps/<name>.md) carries one `continuous-history` row, under settled where its derive composes that history and under
// unverified where it refuses with its why; a plug-in that flips `continuousHistory` moves the row, and a new
// plug-in without the row fails here before the end-to-end tier builds it.
test("every plug-in's page (gaps/<name>.md) carries one continuous-history row, under settled where it derives the history and under unverified where it refuses", () => {
  const placed = HARNESSES.map(
    (plugin) => `${plugin.name}: ${continuousHistoryCounts(gapsPage(plugin.name), plugin.name)}`,
  );

  expect(placed).toEqual(
    HARNESSES.map(
      (plugin) =>
        `${plugin.name}: 1 under ${plugin.continuousHistory.derived ? "settled" : "unverified"}`,
    ),
  );
});

test("the control: a page holding the continuous-history row under open and twice under settled counts each list", () => {
  expect(continuousHistoryCounts(SPREAD_HISTORY_GAPS, "alpha")).toBe(
    "1 under open, 2 under settled",
  );
});

// The row kind whose variables env() fills with the key.
const KEY_HEADER_KIND = "key-header";

// A page whose one harness's row names the x-api-key variable and not the bearer one.
const [, PLANTED_GAPS] = settledPage(
  "alpha",
  "- `key-header` the key goes as `x-api-key` under `ALPHA_API_KEY`, and as a bearer token under a variable the row forgets",
);

// A page whose one harness's row names each form's variable under the other form.
const [, SWAPPED_GAPS] = settledPage(
  "alpha",
  "- `key-header` the key goes as `x-api-key` under `ALPHA_AUTH_TOKEN` and as `authorization` under `ALPHA_API_KEY`",
);

/** The variables env() fills with the key, under each form the plug-in declares. */
type KeyVariables = ReadonlyMap<KeyHeader, readonly string[]>;

// The variables a plug-in of the two planted pages fills, one per form.
const ALPHA_VARIABLES: KeyVariables = new Map([
  ["x-api-key", ["ALPHA_API_KEY"]],
  ["authorization", ["ALPHA_AUTH_TOKEN"]],
]);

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
    environment: fenceStart(userHome, join(userHome, "tmp")),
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

// The form a row's code span names: `x-api-key`, or `authorization` as the page spells it (`authorization`,
// `Authorization: Bearer`); any other span is none.
function formOf(span: string): KeyHeader | undefined {
  return KEY_HEADERS.find((form) => span.toLowerCase().startsWith(form));
}

// The spans a key-header row names under one form: those before the row's first form span (one variable serving
// every form, named once) and those after the form's own span up to the next form's ("as `x-api-key` under
// `ANTHROPIC_API_KEY`").
function spansUnder(spans: readonly string[], form: KeyHeader): string[] {
  const under: string[] = [];
  let current: KeyHeader | undefined;
  for (const span of spans) {
    const named = formOf(span);
    if (named !== undefined) {
      current = named;
    } else if (current === undefined || current === form) {
      under.push(span);
    }
  }

  return under;
}

// Where the harness's key-header row in `gaps` names no variable env() fills with the key under a form, one line
// each; a variable named under the other form alone is named here.
function keyHeaderRowGaps(gaps: string, harness: string, variables: KeyVariables): string[] {
  const row = settledRowOf(gaps, harness, KEY_HEADER_KIND);

  return [...variables].flatMap(([keyHeader, names]) => {
    const under = spansUnder(row.spans, keyHeader);

    return names
      .filter((name) => !under.includes(name))
      .map(
        (name) =>
          `${harness}: the key-header row names no ${name} under ${keyHeader}, which env() fills with the key under that form`,
      );
  });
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

test.each([
  [
    "forgets the bearer variable while naming the x-api-key one",
    PLANTED_GAPS,
    [
      "alpha: the key-header row names no ALPHA_AUTH_TOKEN under authorization, which env() fills with the key under that form",
    ],
  ],
  [
    "names each form's variable under the other form",
    SWAPPED_GAPS,
    [
      "alpha: the key-header row names no ALPHA_API_KEY under x-api-key, which env() fills with the key under that form",
      "alpha: the key-header row names no ALPHA_AUTH_TOKEN under authorization, which env() fills with the key under that form",
    ],
  ],
])(
  "the control: a key-header row that %s is named for each variable it misplaces",
  (_name, gaps, named) => {
    expect(keyHeaderRowGaps(gaps, "alpha", ALPHA_VARIABLES)).toEqual(named);
  },
);

// The versions a plug-in reads: its line and the behaviors declared on it. A behavior's rules are semver ranges, so
// a gap or an overlap between two rules shows at a version no author tried, and a rule left behind a raised floor
// is read by no store yet maintained forever.
//
// The coverage census asks every behavior through its own `for` at the floor, the current, the release of every
// comparator version a rule names, and the patch after each, which stands for the open interval after it.
//
// `<=v` closes at v, so the piece after v is a sample of its own. `for` reads a prerelease as its release, so no
// release lies between a boundary and its next patch.
//
// The dead-rules census lists each rule no sample selects, by behavior and rule name with its range: the list a
// floor raise deletes. Both take any line, so the controls plant each fault beside a line that passes.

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

  return uniq([floor, current, ...past].filter(inside)).sort(compare);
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
