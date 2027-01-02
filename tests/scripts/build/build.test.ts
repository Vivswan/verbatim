// npm ships dist/ alone, and a program running from it resolves a shipped script at dist/<path under src>.js, so a
// published package whose dist/ lacks a script has no executable to run; the library entry and its one declaration
// file ship beside them, at the paths package.json's exports map names. Its dependencies are the packages the bundles
// leave to run time and the declaration file leaves to the consumer's type checker, so the build refuses a list that
// differs from the outputs' imports. Each program starts under node, the runtime the package ships for; a start under
// bun, the test runner, proves nothing about it.
import { aroundAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempDisposableSync,
  readFileSync,
  realpathSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, posix, relative, resolve } from "node:path";
import {
  type AssignmentExpression,
  type AssignmentPattern,
  type Expression,
  type ForInStatement,
  type ForOfStatement,
  type MemberExpression,
  type Node,
  type ObjectPattern,
  type Options,
  type Pattern,
  type PrivateIdentifier,
  type Property,
  parse,
  type UnaryExpression,
  type VariableDeclarator,
} from "acorn";
import detect, { type Reference } from "acorn-globals";
import { type ESTree, parseSync, Visitor } from "rolldown/utils";
import manifest from "../../../package.json" with { type: "json" };
import { declarationImports, dependencyDrift, externalImports } from "../../../scripts/build.ts";
import { GIT_WORKER_SCRIPT } from "../../../src/git/sync.ts";
import { HARNESSES } from "../../../src/harnesses/contract/harness/registry.ts";
import { rulesDigest } from "../../../src/harnesses/contract/harness/rules.ts";
import { EXAMPLE_SCRIPT, EXAMPLE_VERSION } from "../../../src/harnesses/example/harness/records.ts";
import { parseNetworkCheck } from "../../../src/sandbox/fence/control/network.ts";
import { CONTROL_FAILED } from "../../../src/sandbox/fence/select/records.ts";
import {
  type Collected,
  runCollected,
  runCollectedSync,
  SANDBOX_SCRIPTS,
} from "../../../src/sandbox/process/util.ts";
import { pathsUnder } from "../../../src/shared/fs.ts";
import { SHIPPED_RUNTIME } from "../../helpers/host/child.ts";
import { CHILD_CAP } from "../../helpers/host/constants.ts";
import { BUILD, buildPackage, PACKAGE_BUILD_CAP } from "../../helpers/repo/build.ts";

setDefaultTimeout(CHILD_CAP);

const REPO_ROOT = resolve(import.meta.dir, "..", "..", "..");
const TSC = join(REPO_ROOT, "node_modules", ".bin", "tsc");
const SHEBANG = "#!/usr/bin/env node\n";
const VERSION = "0.0.0-built";
const EXECUTABLE = 0o111;
// Every script the sandbox resolves, then the programs the build must emit: derived here from the resolvers, never
// read from the build's own list in scripts/bundle_entries.ts, so a script that list lacks fails the emitted-files case.
const SCRIPTS = [...Object.values(SANDBOX_SCRIPTS), GIT_WORKER_SCRIPT, EXAMPLE_SCRIPT];
const PROGRAMS = ["cli.js", ...SCRIPTS.map((name) => `${name}.js`)];
// A file under the root the programs start in, holding a JSON object that is no program's input, by its name
// relative to that root: the old programs ran on it (the inner one to an unknown harness, the command one to a type
// error) where the codecs refuse it by name and write no result file, the one `answerFiles` gives a run's outcome.
const FOREIGN_INPUT = "foreign.json";
const PARSE: Options = { ecmaVersion: "latest", sourceType: "module", allowHashBang: true };
const BUN = "Bun";
const GLOBAL_THIS = "globalThis";
// Every name the entry exports, type exports and renames included, so the consumer names each one and a name the
// rollup lost reads red.
const ENTRY = join(REPO_ROOT, "src", "api", "entry", "index.ts");
const EXPORTED = parseSync(ENTRY, readFileSync(ENTRY, "utf8"))
  .module.staticExports.flatMap((statement) => statement.entries)
  .flatMap((entry) => entry.exportName.name ?? []);
// A consumer of the shipped declaration file through the exports map's types path, as the map spells it, on the
// ES2025 lib with Node's types alone, the file checked.
const CONSUMER = [
  `import type { ${EXPORTED.join(", ")} } from "${manifest.exports["."].types}";`,
  "",
  'export const literal: NumberLiteral["rawJSON"] | undefined = undefined;',
  "export const value: JsonValue = 1;",
  "",
].join("\n");
const CONSUMER_TSCONFIG = {
  compilerOptions: {
    strict: true,
    noEmit: true,
    target: "es2025",
    lib: ["ES2025"],
    module: "esnext",
    moduleResolution: "bundler",
    types: ["node"],
    skipLibCheck: false,
  },
  files: ["consumer.ts"],
};
// An output as bun writes one: the program banner, builtins in both spellings, packages (one reached by two paths
// under its name), a builtin and a package required through bun's createRequire binding, a string that merely holds
// a require (ajv's `equal.code`, which only its standalone generator emits), and a dynamic import.
const OUTPUT = [
  "#!/usr/bin/env node",
  'import { createRequire } from "node:module";',
  'import { readFileSync } from "fs";',
  'import which from "which";',
  'import { other } from "@scope/pkg/other";',
  'import { paths } from "@scope/pkg/sub";',
  "var __require = /* @__PURE__ */ createRequire(import.meta.url);",
  "var equal = { code: 'require(\"ajv/dist/runtime/equal\").default' };",
  'var fs = __require(/* webpackIgnore: true */ "fs");',
  'var tar = __require("tar");',
  'var lazy = () => import("yaml");',
  "export { equal, fs, lazy, other, paths, readFileSync, tar, which };",
  "",
].join("\n");
// A rolled declaration as the plugin writes one. Each form names a different package, so a form the reading misses
// reads as a missing name. The inline import types are the one form the chunk's own import list leaves out.
const DECLARATION = [
  'import { Stats } from "node:fs";',
  'import type { Options } from "csv-parse";',
  'export type * from "smol-toml";',
  'export type { Change } from "diff";',
  'export declare function parsed(): import("yaml").Document.Parsed<string>;',
  'export declare function lines(): import("js-jsonl").Reader;',
  "export interface Reading {",
  "  readonly stats: Stats;",
  "  readonly options: Options;",
  '  readonly inner: import("./inner.js").Inner;',
  "}",
  "",
].join("\n");

// Whether a member's name, or a pattern's key, is `Bun`: an identifier outside brackets, or the string anywhere.
function namesBun(key: Expression | PrivateIdentifier, computed: boolean): boolean {
  if (key.type === "Literal") return key.value === BUN;

  return !computed && key.type === "Identifier" && key.name === BUN;
}

// How many properties a destructuring pattern takes under the name Bun.
function keysNamedBun(pattern: Pattern): number {
  if (pattern.type !== "ObjectPattern") return 0;

  return (pattern as ObjectPattern).properties.filter(
    (property) => property.type === "Property" && namesBun(property.key, property.computed),
  ).length;
}

// A `typeof` check on the global, bare or off globalThis, is a library asking which runtime it is under, not a read
// of the global; `ancestors` are the operand's, the nearest last, an optional chain's wrapper looked through.
function isTypeofOperand(ancestors: readonly Node[]): boolean {
  const parent = ancestors.findLast((node) => node.type !== "ChainExpression");

  return parent?.type === "UnaryExpression" && (parent as UnaryExpression).operator === "typeof";
}

/** What one ancestor makes of the node below it: written outright, read, or passed through on the way up a pattern. */
type Standing = "written" | "read" | "through";

// What each position makes of the node below it. Written: a plain `=` assignment's left side, a for-in or for-of
// head. Through, on the way up to one of those: an object pattern's property value or rest (never a computed key;
// acorn-globals walks both straight under the pattern), a property's value (never its key), an array pattern's
// element, a rest's argument, a default's left (never its right). Read: everything else, a member's object or
// computed name included, an update's operand (it reads the value before it writes), and `??=` with the compound
// forms.
function standingOf(parent: Node, child: Node): Standing {
  switch (parent.type) {
    case "AssignmentExpression": {
      const { left, operator } = parent as AssignmentExpression;

      return left === child && operator === "=" ? "written" : "read";
    }
    case "ForInStatement":
    case "ForOfStatement":
      return (parent as ForInStatement | ForOfStatement).left === child ? "written" : "read";
    case "ObjectPattern":
      return (parent as ObjectPattern).properties.some((property) =>
        property.type === "Property" ? property.value === child : property.argument === child,
      )
        ? "through"
        : "read";
    case "Property":
      return (parent as Property).value === child ? "through" : "read";
    case "ArrayPattern":
    case "RestElement":
      return "through";
    case "AssignmentPattern":
      return (parent as AssignmentPattern).left === child ? "through" : "read";
    default:
      return "read";
  }
}

// Whether `target` stands where it is written and not read (standingOf), its pattern links walked up to the
// statement that writes it; `ancestors` are the target's, the nearest last.
function isAssignmentTarget(target: Node, ancestors: readonly Node[]): boolean {
  let child = target;
  for (const parent of ancestors.toReversed()) {
    const standing = standingOf(parent, child);
    if (standing !== "through") return standing === "written";
    child = parent;
  }

  return false;
}

// How many times a free `globalThis` reads Bun where it stands: `globalThis.Bun` and `globalThis["Bun"]` neither
// plainly assigned nor under `typeof`, and a property Bun destructured from it at a declaration, an assignment, or
// a default.
function globalThisReads(node: Reference): number {
  const parent = node.parents.at(-2);
  if (parent === undefined) return 0;
  if (parent.type === "MemberExpression") {
    const member = parent as MemberExpression;
    const above = node.parents.slice(0, -2);
    const reads =
      member.object === node &&
      namesBun(member.property, member.computed) &&
      !isTypeofOperand(above) &&
      !isAssignmentTarget(member, above);

    return reads ? 1 : 0;
  }
  if (parent.type === "VariableDeclarator") {
    const declarator = parent as VariableDeclarator;

    return declarator.init === node ? keysNamedBun(declarator.id) : 0;
  }
  if (parent.type === "AssignmentExpression" || parent.type === "AssignmentPattern") {
    const { left, right } = parent as AssignmentExpression | AssignmentPattern;

    return right === node && left.type === "ObjectPattern" ? keysNamedBun(left) : 0;
  }

  return 0;
}

/**
 * How many times the program `text` reads the Bun global: a reference acorn-globals reports as the free identifier
 * `Bun` that is no `typeof` operand, and a property `Bun` read or destructured off an identifier it reports as the
 * free `globalThis` (globalThisReads); a name inside a string, a property key, a declared binding and a shadowed
 * `globalThis` read nothing of it.
 */
function bunReads(text: string): number {
  const found = detect(parse(text, PARSE));
  const bun = found.find((entry) => entry.name === BUN)?.nodes ?? [];
  const globals = found.find((entry) => entry.name === GLOBAL_THIS)?.nodes ?? [];

  const references = bun.filter((node) => {
    const ancestors = node.parents.slice(0, -1);

    return !isTypeofOperand(ancestors) && !isAssignmentTarget(node, ancestors);
  });

  return references.length + globals.reduce((sum, node) => sum + globalThisReads(node), 0);
}

/** What a started program's answer must be, read inside the program's own case, with the root it started in. */
type Answer = (answer: Collected, root: string) => void;

/** One start of a built program: the script under dist/, its arguments, and what its answer must be. */
type Start = readonly [script: string, args: readonly string[], answer: Answer];

// The exit and stdout exactly, and one line of the stderr, whole: the program's own (a usage line, the worker's
// refusal) or the `Error: <message>` line node prints for the throw that ended it, above frames naming the scratch.
function answers(code: number, stdout: string, line: string): Answer {
  return (answer) => {
    expect({ code: answer.code, stdout: answer.stdout }).toEqual({ code, stdout });
    expect(answer.stderr.split("\n")).toContain(line);
  };
}

// The exit, stdout and stderr exactly, the stderr empty: node's module-type warning and the program's own text alike
// would show.
function answersQuietly(code: number, stdout: string): Answer {
  return (answer) => expect(answer).toEqual({ code, stdout, stderr: "" });
}

// The refusal of a file that is not `script`'s input: its `Error:` line naming the file, and no `result` under the
// root.
function refusesInput(script: string, result: string): Answer {
  const refused = answers(1, "", `Error: ${FOREIGN_INPUT} is not the input ${script} takes`);

  return (answer, root) => {
    refused(answer, root);
    expect(existsSync(join(root, result))).toBe(false);
  };
}

// A sandbox program's start on the foreign input, its result file named after the program, so a file one program
// left never fails the other's case.
function refusingStart(script: string): Start {
  const result = `${basename(script)}.result.json`;

  return [`${script}.js`, [FOREIGN_INPUT, result], refusesInput(script, result)];
}

// The name an object property sits under as the parser reads it, a quoted or bare key alike; none for a computed key
// or one that is no name.
function propertyName(
  property: ESTree.ObjectProperty | ESTree.ObjectMethodProperty,
): string | undefined {
  if (property.computed) return undefined;
  if (property.key.type === "Identifier") return property.key.name;
  if (property.key.type === "Literal" && typeof property.key.value === "string") {
    return property.key.value;
  }

  return undefined;
}

// The string values of the JavaScript `text`'s object properties, by the property's name as the parser reads it: a
// string that merely holds a property's text counts under no name. Text the parser cannot read is refused.
function stringProperties(text: string): Map<string, string[]> {
  const { program, errors } = parseSync("output.js", text);
  if (errors.length > 0) {
    throw new Error(
      `the output does not parse:\n${errors.map((error) => error.message).join("\n")}`,
    );
  }

  const values = new Map<string, string[]>();
  new Visitor({
    ObjectExpression(node) {
      for (const property of node.properties) {
        if (property.type !== "Property") continue;
        const name = propertyName(property);
        if (name === undefined || property.value.type !== "Literal") continue;
        if (typeof property.value.value !== "string") continue;
        values.getOrInsert(name, []).push(property.value.value);
      }
    },
  }).visit(program);

  return values;
}

// A network check on stdout in the shape the fence reads; what it reports is this host's and is not read.
function printsNetworkCheck(check: Collected): void {
  expect(check.code).toBe(0);
  expect(parseNetworkCheck(JSON.parse(check.stdout))).toBeDefined();
}

// Every start the package's cases make, one case each, and the one list the census reads, so a program started
// nowhere reads red there. The two sandbox programs each name themselves in their usage line, so a bundle that
// inlined the other's main would answer wrongly. The table sits below the answers it names, not in the constants block.
const STARTS: readonly Start[] = [
  ["cli.js", ["--version"], answersQuietly(0, `verbatim ${VERSION}\n`)],
  [`${EXAMPLE_SCRIPT}.js`, ["--version"], answersQuietly(0, `${EXAMPLE_VERSION}\n`)],
  [
    `${SANDBOX_SCRIPTS.inside}.js`,
    [],
    answers(1, "", `Error: usage: ${SANDBOX_SCRIPTS.inside} <input.json> <result.json>`),
  ],
  [
    `${SANDBOX_SCRIPTS.command}.js`,
    [],
    answers(1, "", `Error: usage: ${SANDBOX_SCRIPTS.command} <input.json> <result.json>`),
  ],
  // The placement control fails with the control's own exit, which the fence pick tells from the interpreter's 1.
  [`${SANDBOX_SCRIPTS.place}.js`, [], answers(CONTROL_FAILED, "", "usage: place <marker-file>")],
  refusingStart(SANDBOX_SCRIPTS.inside),
  refusingStart(SANDBOX_SCRIPTS.command),
  [
    `${GIT_WORKER_SCRIPT}.js`,
    [],
    answers(1, "", "git/worker is the git reader's worker thread, started by the derive alone"),
  ],
  [`${SANDBOX_SCRIPTS.check}.js`, [], printsNetworkCheck],
];

// One build for the block's cases: the hook builds into a disposable scratch root, lays the foreign input beside
// dist and runs the cases, each reading of the output and each program start a case of its own. The controls below
// the block build into scratches of their own.
describe("the built package", () => {
  let root: string;
  let dist: string;

  aroundAll(async (runSuite) => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-build-test-"));
    root = scratch.path;
    dist = await buildPackage(root, VERSION);
    writeFileSync(join(root, FOREIGN_INPUT), "{}\n");
    await runSuite();
  }, PACKAGE_BUILD_CAP);

  // A built program started under the shipped runtime from the scratch root, where the foreign input sits by its name.
  function start(script: string, args: readonly string[]): Collected {
    const argv = [SHIPPED_RUNTIME, join(dist, script), ...args];

    return runCollectedSync(argv, { cwd: root, env: process.env });
  }

  test("the build emits the cli, every script the sandbox resolves, the library and its one declaration file where the exports map points, the programs executable under the shebang", () => {
    const built = pathsUnder(dist, (entry) => entry.isFile());
    const exported = manifest.exports["."];
    const mapped = [exported.default, exported.types].map((path) => posix.relative("dist", path));

    expect(built).toEqual([...PROGRAMS, ...mapped].sort());
    for (const file of PROGRAMS) {
      const path = join(dist, file);
      expect(statSync(path).mode & EXECUTABLE).toBe(EXECUTABLE);
      expect(readFileSync(path, "utf8").startsWith(SHEBANG)).toBe(true);
    }
    expect(readFileSync(join(dist, "index.js"), "utf8").startsWith(SHEBANG)).toBe(false);
    expect(statSync(join(dist, "index.js")).mode & EXECUTABLE).toBe(0);
  });

  // The bundle ships no sources, so the derive digests it reads are the build's stamp: each output holds each
  // registered plug-in's name as an object property whose value is the digest this checkout computes, wherever in
  // the output the object sits.
  test("the cli and the library carry each registered plug-in's derive digest as a property under the plug-in's name, as this checkout computes it, and read no Bun global", async () => {
    const digests = await Promise.all(
      HARNESSES.map(async (plugin) => [plugin.name, await rulesDigest(plugin.name)] as const),
    );
    for (const file of ["cli.js", "index.js"]) {
      const text = readFileSync(join(dist, file), "utf8");
      const properties = stringProperties(text);
      for (const [name, digest] of digests) {
        expect(properties.get(name)).toContain(digest);
      }
      // Both outputs ship for node 24, which has no Bun global, so neither may read it (bunReads); the programs
      // start under node below, the library is read here alone.
      expect(bunReads(text)).toBe(0);
    }
    // The reading's controls: a quoted key and a bare key read under the name; a key that merely ends in the name
    // reads under its own, and a string literal holding the property's text under none, so neither contributes a
    // value under alpha.
    expect(stringProperties('var d = {"alpha":"abcdef"};').get("alpha")).toEqual(["abcdef"]);
    expect(
      stringProperties('var d = {\n  beta: "012345",\n  alpha: "abcdef",\n};').get("alpha"),
    ).toEqual(["abcdef"]);
    expect(stringProperties('var d = {"old-alpha":"abcdef"};').get("alpha")).toBeUndefined();
    expect(stringProperties(`var s = '{"alpha":"abcdef"}';`).get("alpha")).toBeUndefined();
  });

  // The repository compiles against the esnext lib, so a declaration naming a type an older lib lacks (RawJSON,
  // es2026.json's) passes here and fails every consumer on ES2025; one such consumer compiles the shipped file, in a
  // scratch of its own that links the shared dist.
  test("the shipped declaration file compiles on ES2025 with Node's types alone, every name the entry exports reachable from it", () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-build-test-"));
    symlinkSync(join(REPO_ROOT, "node_modules"), join(scratch.path, "node_modules"));
    symlinkSync(dist, join(scratch.path, "dist"));
    writeFileSync(join(scratch.path, "consumer.ts"), CONSUMER);
    writeFileSync(join(scratch.path, "tsconfig.json"), JSON.stringify(CONSUMER_TSCONFIG));
    const tsc = runCollectedSync([TSC, "-p", join(scratch.path, "tsconfig.json")], {
      cwd: scratch.path,
      env: process.env,
    });

    expect(`${tsc.stdout}${tsc.stderr}`).toBe("");
    expect(tsc.code).toBe(0);
  });

  // An entry guard inlined into another program fires at that program's import, as the driver's once did; a program
  // handed a file that is not its input refuses it by name, through the codec the bundle carries, and writes no
  // result. One case per start, named by the program and its arguments.
  test.each(STARTS)("%s %j answers as the package will", (script, args, answer) => {
    answer(start(script, args), root);
  });
});

// A program the build emits that no case starts would ship with its node start unproved: PROGRAMS derives from the
// resolvers and the cases from STARTS, so a script added to the resolvers reads red here until STARTS has its row.
test("every program the build emits has a case that starts it", () => {
  const started = new Set(STARTS.map(([script]) => script));

  expect([...started].sort()).toEqual([...PROGRAMS].sort());
});

// The Bun reader's controls: a read through the global, or through globalThis by member or by destructuring at a
// declaration, an assignment or a default, is found; a `typeof` or `in` check, another object's member or key, a
// declared binding, a shadowed globalThis, a plain assignment target and a string are not.
test("a read of the Bun global is a free Bun reference, or Bun read or destructured off the free globalThis; a typeof or in check, another object's key, a declared binding, a shadowed globalThis, an assignment target and a string are none", () => {
  const reads: readonly [string, number][] = [
    ["Bun.file(path);", 1],
    ["globalThis.Bun.file(path);", 1],
    ['globalThis["Bun"].file(path);', 1],
    ["globalThis.Bun ??= shim;", 1],
    ['const { Bun: runtime } = globalThis; runtime.file("example.txt");', 1],
    ['({ "Bun": runtime } = globalThis);', 1],
    ["function run({ Bun } = globalThis) { return Bun; }", 1],
    ["const x = { Bun };", 1],
    ["class Adapter extends Bun {}", 1],
    ['if (typeof Bun !== "undefined") run();', 0],
    ['if (typeof globalThis.Bun !== "undefined") run();', 0],
    ['if (typeof globalThis?.Bun !== "undefined") run();', 0],
    ["globalThis?.Bun.file(path);", 1],
    ['if ("Bun" in globalThis) run();', 0],
    ["foo.Bun.file(path);", 0],
    ["const modules = { Bun: { file() {} } };", 0],
    ["const { Bun } = { Bun: 1 };", 0],
    ["function shim(Bun = null) { return Bun; } shim();", 0],
    ["function shim(globalThis) { return globalThis.Bun; }", 0],
    ['supports("A Bun.Glob scan"); const name = "Bun.file(path)";', 0],
    // Each position a written node climbs through, its target side at 0 and its read side at 1.
    ["Bun = shim;", 0],
    ["Bun += 1;", 1],
    ["globalThis.Bun = {};", 0],
    ["Bun.file = open;", 1],
    ["shims[Bun] = open;", 1],
    ["Bun++;", 1],
    ["shims[Bun]++;", 1],
    ["for (Bun of shims) run();", 0],
    ["for (x of Bun) run();", 1],
    ["({ runtime: Bun } = shims);", 0],
    ["({ [Bun]: runtime } = shims);", 1],
    ["({ Bun: globalThis.Bun } = shims);", 0],
    ["({ [globalThis.Bun]: runtime } = shims);", 1],
    ["[Bun] = shims;", 0],
    ["[x = Bun] = shims;", 1],
    ["[...Bun] = shims;", 0],
    ["[...rest] = Bun;", 1],
    ["({ runtime: Bun = shim } = shims);", 0],
    ["({ runtime = Bun } = shims);", 1],
    ["for ({ [Bun]: runtime } of shims) run();", 1],
  ];
  expect(reads.map(([text]): [string, number] => [text, bunReads(text)])).toEqual([...reads]);
});

// The gate's controls in process; the build above is its positive case on the real bundles and the real list, and
// the planted manifest below its refusal.
test("the reading keeps an output's package specifiers, bun's require binding included, drops builtins and a string holding a require, refuses an output it cannot parse, and the drift names each package once by its output", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-build-test-"));
  const output = join(scratch.path, "cli.js");
  const broken = join(scratch.path, "broken.js");
  writeFileSync(output, OUTPUT);
  writeFileSync(broken, 'import { which } from "which";\nimport {\n');

  await expect(externalImports([output, broken])).rejects.toThrow("Failed to parse");
  const imports = await externalImports([output]);

  expect(imports).toEqual(["@scope/pkg/other", "@scope/pkg/sub", "tar", "which", "yaml"]);
  const shipped = { bundles: imports, declarations: ["js-jsonl", "yaml"] };

  expect(dependencyDrift(["@scope/pkg", "js-jsonl", "tar", "which", "yaml"], shipped)).toEqual([]);
  expect(dependencyDrift(["which"], shipped)).toEqual([
    "the bundles import @scope/pkg, which package.json's dependencies do not list",
    "the bundles import tar, which package.json's dependencies do not list",
    "the bundles import yaml, which package.json's dependencies do not list",
    "the declaration file imports js-jsonl, which package.json's dependencies do not list",
    "the declaration file imports yaml, which package.json's dependencies do not list",
  ]);
  expect(
    dependencyDrift(["@scope/pkg", "diff", "js-jsonl", "tar", "which", "yaml"], shipped),
  ).toEqual(["package.json's dependencies list diff, which the outputs inline or never import"]);
});

// The build's argv in a checkout whose manifest is planted and whose sources are this one's: a copy of the script
// beside a link to the real bundle list, since bun resolves a linked module by its real path.
//   bundle_entries.ts linked  -> REPO_ROOT, SRC, the adapters' paths and the declarations' tsconfig stay this checkout's
//   build.ts copied           -> `manifest` is the package.json laid beside the copy
//   a named output directory  -> this checkout's dist/ is never touched
function plantedManifest(root: string, dependencies: Readonly<Record<string, string>>): string[] {
  const scripts = join(root, "scripts");
  mkdirSync(scripts);
  copyFileSync(BUILD, join(scripts, "build.ts"));
  symlinkSync(join(REPO_ROOT, "scripts", "bundle_entries.ts"), join(scripts, "bundle_entries.ts"));
  symlinkSync(join(REPO_ROOT, "src"), join(root, "src"));
  symlinkSync(join(REPO_ROOT, "node_modules"), join(root, "node_modules"));
  writeFileSync(join(root, "package.json"), JSON.stringify({ ...manifest, dependencies }));

  return [process.execPath, join(scripts, "build.ts"), join(root, "out")];
}

// The gate on the real build: a manifest listing one dependency no output imports is refused by that name once the
// outputs are written, that refusal the build's only one, and the build exits 1.
test(
  "the build refuses a package.json dependency the outputs never import, naming it, and exits 1",
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-build-test-"));
    const argv = plantedManifest(scratch.path, {
      ...manifest.dependencies,
      "example-unused": "1.0.0",
    });

    const run = await runCollected(argv, { cwd: scratch.path, env: process.env });

    expect(run.code).toBe(1);
    expect(run.stderr.split("\n").filter((line) => line.startsWith("build: "))).toEqual([
      "build: package.json's dependencies list example-unused, which the outputs inline or never import",
    ]);
  },
  PACKAGE_BUILD_CAP,
);

test("the declaration reading keeps a package named by an import declaration, a re-export or an inline import type, drops builtins and relative modules, and refuses text it cannot parse", () => {
  expect(declarationImports(DECLARATION)).toEqual([
    "csv-parse",
    "diff",
    "js-jsonl",
    "smol-toml",
    "yaml",
  ]);
  expect(() => declarationImports("export declare function f(;;;")).toThrow("does not parse");
});

/**
 * The files under `root` that `entry` loads, relative to it and sorted: the script and its transitive imports as bun
 * resolves them. A package stays out (the scratch checkout links node_modules), and a type-only import, which bun
 * drops, is not loaded.
 *
 * @throws {Error} an import does not resolve
 */
async function loadedBy(entry: string, root: string): Promise<string[]> {
  const result = await Bun.build({
    entrypoints: [entry],
    target: "bun",
    packages: "external",
    metafile: true,
    absPaths: ["metafile"],
    throw: false,
  });
  if (!result.success || result.metafile === undefined) {
    throw new Error(
      `${entry} does not load:\n${result.logs.map((log) => Bun.inspect(log)).join("\n")}`,
    );
  }

  const base = realpathSync(root);

  return Object.keys(result.metafile.inputs)
    .map((input) => relative(base, realpathSync(input)))
    .sort();
}

// A checkout holding what the build script loads and nothing else, so the repository's own dist/ never stands in
// for a test's; the list is derived, since a hand list missed each new source file until a run went red.
async function scratchCheckout(root: string): Promise<string> {
  for (const file of await loadedBy(BUILD, REPO_ROOT)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    copyFileSync(join(REPO_ROOT, file), join(root, file));
  }
  symlinkSync(join(REPO_ROOT, "node_modules"), join(root, "node_modules"));

  return join(root, "scripts", "build.ts");
}

test("the files a script loads are its transitive imports as bun resolves them, a package and a type-only import left out; an import that resolves to nothing is refused, never left out", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-build-test-"));
  const planted = {
    "a.ts": [
      'import { readFileSync } from "node:fs";',
      'import which from "which";',
      'import type { T } from "./typed.ts";',
      'import { b } from "./b.ts";',
      "console.log(readFileSync, which, b);",
      "export type { T };",
      "",
    ].join("\n"),
    "b.ts": 'export { c as b } from "./c.ts";\n',
    "c.ts": "export const c = 1;\n",
    "typed.ts": "export type T = number;\n",
  };
  for (const [file, text] of Object.entries(planted)) writeFileSync(join(scratch.path, file), text);
  const entry = join(scratch.path, "a.ts");

  expect(await loadedBy(entry, scratch.path)).toEqual(["a.ts", "b.ts", "c.ts"]);

  writeFileSync(join(scratch.path, "c.ts"), 'export { c } from "./missing.ts";\n');
  await expect(loadedBy(entry, scratch.path)).rejects.toThrow("missing.ts");
});

// Nothing but dist/ is ever removed, and dist/ only as a real directory: a file in its place is refused, and dist/
// named on the command line is a named directory like any other, refused unless absent or empty. The build above is
// the control: an absent scratch directory builds.
test("a file named dist is refused and kept", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-build-test-"));
  const build = await scratchCheckout(scratch.path);
  const dist = join(scratch.path, "dist");
  writeFileSync(dist, "");

  const run = Bun.spawnSync([process.execPath, build], { cwd: scratch.path, stderr: "pipe" });

  expect(run.exitCode).toBe(1);
  expect(run.stderr.toString()).toContain("is not a directory");
  expect(statSync(dist).isFile()).toBe(true);
});

test("dist/ named on the command line is refused while it holds anything, and what it holds stays", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-build-test-"));
  const build = await scratchCheckout(scratch.path);
  const kept = join(scratch.path, "dist", "kept.txt");
  mkdirSync(dirname(kept));
  writeFileSync(kept, "");

  const argv = [process.execPath, build, join(scratch.path, "dist")];
  const run = Bun.spawnSync(argv, { cwd: scratch.path, stderr: "pipe" });

  expect(run.exitCode).toBe(1);
  expect(run.stderr.toString()).toContain("is not empty");
  expect(existsSync(kept)).toBe(true);
});

test("a link named as the output directory is refused by name, a dangling one included", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-build-test-"));
  const dangling = join(scratch.path, "dangling");
  symlinkSync(join(scratch.path, "missing"), dangling);

  const run = Bun.spawnSync([process.execPath, BUILD, dangling], {
    cwd: REPO_ROOT,
    stderr: "pipe",
  });

  expect(run.exitCode).toBe(1);
  expect(run.stderr.toString()).toContain("is a link");
  expect(lstatSync(dangling).isSymbolicLink()).toBe(true);
});
