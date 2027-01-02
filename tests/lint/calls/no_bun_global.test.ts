// src/ runs under Node 24, where no Bun global stands. biome refuses a `bun` import under src/ and the node-floor
// typecheck refuses a bare `Bun`, but a read through a cast, `(globalThis as { Bun?: Host }).Bun`, passes both, and
// the bundle test's `\bBun\b` control cannot see a module the build stamps out. So every .ts file under src/ is
// parsed here and any identifier named Bun is refused, wherever it sits; a comment or a string is no identifier.
import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { getLineInfo } from "acorn";
import { Visitor } from "rolldown/utils";
import { pathsUnder } from "../../../src/shared/fs.ts";
import { STORE_CAP } from "../../helpers/host/constants.ts";
import { layUnder } from "../../helpers/host/fs.ts";
import { syntaxOf } from "../../helpers/lint/syntax.ts";

// The parser runs in this process over the tree; the control lays a tree.
setDefaultTimeout(STORE_CAP);

// Three levels up: this file sits in tests/lint/calls/.
const REPO_ROOT = resolve(import.meta.dir, "..", "..", "..");

// The tree the census reads.
const SRC = join(REPO_ROOT, "src");

// The identifier refused wherever it sits: an expression, a member name, a type member.
const GLOBAL = "Bun";

/** The lines of the module at `path` holding an identifier named Bun, each once, in source order. */
function bunLines(path: string): number[] {
  const { program, source } = syntaxOf(path);
  const lines = new Set<number>();
  new Visitor({
    Identifier(node) {
      if (node.name === GLOBAL) lines.add(getLineInfo(source, node.start).line);
    },
  }).visit(program);

  return [...lines];
}

/** Every identifier named Bun in the .ts files under `root`, as `file:line` by path under `root`, in path order. */
function bunIdentifiersUnder(root: string): string[] {
  return pathsUnder(root, (entry) => entry.isFile() && entry.name.endsWith(".ts")).flatMap((file) =>
    bunLines(join(root, file)).map((line) => `${file}:${line}`),
  );
}

test("no file under src/ holds an identifier named Bun", () => {
  expect(bunIdentifiersUnder(SRC)).toEqual([]);
});

// The identifiers: the member read, the read through globalThis, the cast the rules module once held (a type member
// and a member name on one line, named once), and the typeof guard. Beside them what passes: the name in a line
// comment, a block comment, a JSDoc link, a string, a template, and the names it prefixes.
test("the control: each planted Bun identifier is named by file and line, and no comment, string, or other name is", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-bun-global-"));
  layUnder(scratch.path, {
    "shared/reads.ts": [
      "const home = Bun.env.HOME;",
      "const host = globalThis.Bun;",
      "const cast = (globalThis as { Bun?: { version: string } }).Bun;",
      'const there = typeof Bun !== "undefined";',
      "export { cast, home, host, there };",
    ].join("\n"),
    "shared/none.ts": [
      "// Bun 1.5 raises nothing here",
      "/* Bun.env in a block comment */",
      "/** Runs under {@link Bun} alone. */",
      'const bun = "Bun.env";',
      "const quoted = `Bun.env`;",
      "const Bunny = { Bundle: bun }.Bundle;",
      "export { Bunny, quoted };",
    ].join("\n"),
  });

  expect(bunIdentifiersUnder(scratch.path)).toEqual([
    "shared/reads.ts:1",
    "shared/reads.ts:2",
    "shared/reads.ts:3",
    "shared/reads.ts:4",
  ]);
});
