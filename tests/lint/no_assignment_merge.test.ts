// A plugin that never fires, or one no longer wired, passes `biome ci` as quietly as a clean tree does, so each shape
// is linted through the installed biome under a scratch config that extends the repository's own.
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const REPO_ROOT = resolve(import.meta.dir, "..", "..");
const BIOME = join(REPO_ROOT, "node_modules", ".bin", "biome");
const MERGE = "export function merge(source: Record<string, number>): Record<string, number> {";
const COPY_EACH = "  for (const [key, value] of Object.entries(source)) target[key] = value;";
const OUTER = "export const target: Record<string, number> = {};";
const SOURCE = "Record<string, number>";

// The planted files, hand-written, one per shape and one per row of the plugin's binding table, each named by its
// file; a diagnostic is "<severity>@<line>".
const PLANTED: Record<string, { source: string[]; diagnostics: string[] }> = {
  "src/assign_literal.ts": {
    source: ["const source = { a: 1 };", "export const merged = Object.assign({}, source);"],
    diagnostics: ["error@2"],
  },
  "src/assign_declared.ts": {
    source: [
      MERGE,
      "  const target: Record<string, number> = {};",
      "  Object.assign(target, source);",
      "  return target;",
      "}",
    ],
    diagnostics: ["error@3"],
  },
  "src/element_declared.ts": {
    source: [
      MERGE,
      "  const target: Record<string, number> = {};",
      COPY_EACH,
      "  return target;",
      "}",
    ],
    diagnostics: ["warning@3"],
  },
  "src/exported_literal.ts": {
    source: [OUTER, "Object.assign(target, { a: 1 });", 'target["b"] = 2;'],
    diagnostics: ["error@2", "warning@3"],
  },
  "src/asserted_literal.ts": {
    source: [
      MERGE,
      "  const target = {} as Record<string, number>;",
      COPY_EACH,
      "  const chained = {} satisfies object as Record<string, number>;",
      '  chained["a"] = 1;',
      "  return Object.assign({} satisfies Record<string, number>, target, chained);",
      "}",
    ],
    diagnostics: ["warning@3", "warning@5", "error@6"],
  },
  "src/proto_not_null.ts": {
    source: [
      "const source = { a: 1 };",
      "export const inherits = Object.assign({ __proto__: {} }, source);",
      "export const nested = Object.assign({ inner: { __proto__: null } }, source);",
    ],
    diagnostics: ["error@2", "error@3"],
  },
  "src/from_entries.ts": {
    source: [MERGE, "  return Object.fromEntries(Object.entries(source));", "}"],
    diagnostics: [],
  },
  "src/null_prototype.ts": {
    source: [
      MERGE,
      "  const target: Record<string, number> = Object.create(null);",
      COPY_EACH,
      "  return target;",
      "}",
    ],
    diagnostics: [],
  },
  "src/null_prototype_literal.ts": {
    source: [
      MERGE,
      '  const target: Record<string, number> = { "__proto__": null };',
      COPY_EACH,
      "  return target;",
      "}",
    ],
    diagnostics: [],
  },
  "src/sibling_scope.ts": {
    source: [
      "export function empty(): Record<string, number> {",
      "  const target: Record<string, number> = {};",
      "  return target;",
      "}",
      MERGE,
      "  const target: Record<string, number> = Object.create(null);",
      "  Object.assign(target, source);",
      COPY_EACH,
      "  return target;",
      "}",
    ],
    diagnostics: [],
  },
  "src/destructured_local.ts": {
    source: [
      OUTER,
      `export function unpack(box: { target: ${SOURCE} }, source: ${SOURCE}): void {`,
      "  const { target } = box;",
      "  Object.assign(target, source);",
      COPY_EACH,
      "}",
      `export function fresh(source: ${SOURCE}): void {`,
      "  const { target } = { target: Object.create(null) as Record<string, number> };",
      "  Object.assign(target, source);",
      "}",
    ],
    diagnostics: [],
  },
  "src/destructuring_default.ts": {
    source: [
      OUTER,
      `export function render(opts: { format?: (value: string) => string }, source: ${SOURCE}): void {`,
      "  const { format = (target) => target.trim() } = opts;",
      "  Object.assign(target, source);",
      '  format("x");',
      "}",
      `export function run({ fn = (target: string) => target }: { fn?: (value: string) => string }, source: ${SOURCE}): void {`,
      "  Object.assign(target, source);",
      '  fn("x");',
      "}",
    ],
    diagnostics: ["error@4", "error@8"],
  },
  "src/parameter_shadow.ts": {
    source: [
      OUTER,
      `export function safe(target: ${SOURCE}, source: ${SOURCE}): void {`,
      "  Object.assign(target, source);",
      COPY_EACH,
      "}",
      `export const put = (target: ${SOURCE}, key: string): void => {`,
      "  target[key] = 1;",
      "};",
      `export function seeded(bag: ${SOURCE} = {}, key = "a"): void {`,
      "  bag[key] = 1;",
      "}",
    ],
    diagnostics: ["warning@10"],
  },
  "src/callback_type_parameter.ts": {
    source: [
      OUTER,
      `export function merge(fn: (target: string) => void, source: ${SOURCE}): void {`,
      "  Object.assign(target, source);",
      '  fn("done");',
      "}",
      `export function other(fn: (name: string) => void, source: ${SOURCE}): void {`,
      "  Object.assign(target, source);",
      '  fn("done");',
      "}",
    ],
    diagnostics: ["error@3", "error@7"],
  },
  "src/property_parameter.ts": {
    source: [
      OUTER,
      "export class Seeded {",
      `  constructor(public bag: ${SOURCE} = {}) {`,
      '    bag["a"] = 1;',
      "  }",
      "}",
      "export class Given {",
      `  constructor(private target: ${SOURCE}) {`,
      '    target["a"] = 1;',
      "  }",
      "}",
    ],
    diagnostics: ["warning@4"],
  },
  "src/rest_and_catch.ts": {
    source: [
      OUTER,
      `export function rest(...target: ${SOURCE}[]): void {`,
      "  target[0] = { a: 1 };",
      "}",
      `export function caught(source: ${SOURCE}): void {`,
      "  try {",
      "    throw source;",
      "  } catch (target) {",
      "    Object.assign(target, source);",
      "  }",
      "}",
    ],
    diagnostics: [],
  },
  "src/loop_binding.ts": {
    source: [
      OUTER,
      `export function each(list: ${SOURCE}[], source: ${SOURCE}): void {`,
      "  for (const target of list) Object.assign(target, source);",
      "}",
    ],
    diagnostics: [],
  },
  "src/declaration_name.ts": {
    source: [
      OUTER,
      `export function host(source: ${SOURCE}): void {`,
      "  function target(): void {}",
      "  Object.assign(target, source);",
      "}",
    ],
    diagnostics: [],
  },
  "src/expression_name.ts": {
    source: [
      OUTER,
      `export const fn = function target(source: ${SOURCE}): void {`,
      "  Object.assign(target, source);",
      "};",
    ],
    diagnostics: [],
  },
  "src/import_binding.ts": {
    source: [
      'import { target } from "./exported_literal.ts";',
      "Object.assign(target, { a: 1 });",
      'target["b"] = 2;',
    ],
    diagnostics: [],
  },
  "src/static_block.ts": {
    source: [
      "export class Registry {",
      "  static {",
      `    const target: ${SOURCE} = {};`,
      "    Object.assign(target, { a: 1 });",
      "  }",
      "}",
    ],
    diagnostics: ["error@4"],
  },
  "src/switch_clause.ts": {
    source: [
      `export function pick(kind: number, source: ${SOURCE}): ${SOURCE} {`,
      "  switch (kind) {",
      "    case 1:",
      `      const target: ${SOURCE} = {};`,
      "      Object.assign(target, source);",
      "      return target;",
      "    default:",
      "      return source;",
      "  }",
      "}",
    ],
    diagnostics: ["error@5"],
  },
  "tests/outside_src.ts": {
    source: ["const source = { a: 1 };", "export const merged = Object.assign({}, source);"],
    diagnostics: [],
  },
};

interface BiomeReport {
  diagnostics: {
    category: string;
    severity: string;
    message: string;
    location: { path: string; start: { line: number } };
  }[];
}

function byLine(a: string, b: string): number {
  return Number(a.split("@")[1]) - Number(b.split("@")[1]);
}

/** Plant the table in a scratch tree that extends the repository's biome.json, lint it once, and return the
 *  plugin diagnostics per path: every planted path, and any other path biome reported one on. */
function lintPlanted(): Record<string, string[]> {
  const scratch = mkdtempSync(join(tmpdir(), "verbatim-merge-guard-"));
  try {
    for (const [path, { source }] of Object.entries(PLANTED)) {
      mkdirSync(dirname(join(scratch, path)), { recursive: true });
      writeFileSync(join(scratch, path), `${source.join("\n")}\n`);
    }
    // vcs is off in the scratch layer alone: the tree is no git checkout, and biome would refuse to start without
    // the ignore file the repository's layer asks for.
    writeFileSync(
      join(scratch, "biome.json"),
      JSON.stringify({ extends: [join(REPO_ROOT, "biome.json")], vcs: { enabled: false } }),
    );

    const run = Bun.spawnSync(
      ["bun", BIOME, "lint", "--max-diagnostics=200", "--reporter=json", "."],
      {
        cwd: scratch,
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    // 1 is biome's "the lint found errors", which is the point; anything else is a broken run.
    if (run.exitCode !== 0 && run.exitCode !== 1) {
      throw new Error(
        `biome lint exited ${run.exitCode}: ${run.stderr.toString()}${run.stdout.toString()}`,
      );
    }

    const report = JSON.parse(run.stdout.toString()) as BiomeReport;
    const found = new Map<string, string[]>(Object.keys(PLANTED).map((path) => [path, []]));
    for (const diagnostic of report.diagnostics) {
      if (diagnostic.category !== "plugin") continue;
      // The message is read by whoever hits the rule: it must point at both repairs, whatever its wording.
      expect(diagnostic.message).toContain("Object.fromEntries");
      expect(diagnostic.message).toContain("Object.create(null)");
      const { path, start } = diagnostic.location;
      found.set(path, [...(found.get(path) ?? []), `${diagnostic.severity}@${start.line}`]);
    }

    // biome orders diagnostics by severity; the table reads in source order.
    return Object.fromEntries([...found].map(([path, list]) => [path, list.sort(byLine)]));
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

test("biome refuses Object.assign and element assignment into a plain object under src/, and nothing else", () => {
  const expected = Object.fromEntries(
    Object.entries(PLANTED).map(([path, { diagnostics }]) => [path, diagnostics]),
  );

  expect(lintPlanted()).toEqual(expected);
});
