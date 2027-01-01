// src/ runs under Node 24, where no Bun global stands. biome refuses a `bun` import under src/ and the node-floor
// typecheck refuses a bare `Bun`, but a read through a cast, `(globalThis as { Bun?: Host }).Bun`, passes both, and
// the bundle test's `\bBun\b` control cannot see a module the build stamps out. So every .ts file under src/ is
// parsed here and any identifier named Bun is refused, wherever it sits; a comment or a string is no identifier.
import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Node, SourceFile } from "typescript/ast";
import { isIdentifier } from "typescript/ast/is";
import { API } from "typescript/async";
import { pathsUnder } from "../../../src/shared/fs.ts";
import { CHILD_CAP } from "../../helpers/host/constants.ts";
import { layUnder } from "../../helpers/host/fs.ts";

// The parser is the installed typescript's own process; the control lays a tree.
setDefaultTimeout(CHILD_CAP);

// Three levels up: this file sits in tests/lint/calls/.
const REPO_ROOT = resolve(import.meta.dir, "..", "..", "..");

// The tree the census reads.
const SRC = join(REPO_ROOT, "src");

// The identifier refused wherever it sits: an expression, a member name, a type member.
const GLOBAL = "Bun";

/** The lines of `sourceFile` holding an identifier named Bun, each once, in source order. */
function bunLines(sourceFile: SourceFile): number[] {
  const lines = new Set<number>();
  function visit(node: Node): void {
    if (isIdentifier(node) && node.text === GLOBAL) {
      lines.add(sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1);
    }
    node.forEachChild(visit);
  }
  visit(sourceFile);

  return [...lines];
}

/** Every identifier named Bun in the .ts files under `root`, as `file:line` by path under `root`, in path order. */
async function bunIdentifiersUnder(root: string): Promise<string[]> {
  await using api = new API({ cwd: root });
  const found: string[] = [];
  for (const file of pathsUnder(root, (entry) => entry.isFile() && entry.name.endsWith(".ts"))) {
    await using retained = await api.createSourceFileFromFile(join(root, file));
    found.push(...bunLines(retained.sourceFile).map((line) => `${file}:${line}`));
  }

  return found;
}

test("no file under src/ holds an identifier named Bun", async () => {
  expect(await bunIdentifiersUnder(SRC)).toEqual([]);
});

// The identifiers: the member read, the read through globalThis, the cast the rules module once held (a type member
// and a member name on one line, named once), and the typeof guard. Beside them what passes: the name in a line
// comment, a block comment, a JSDoc link, a string, a template, and the names it prefixes.
test("the control: each planted Bun identifier is named by file and line, and no comment, string, or other name is", async () => {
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

  expect(await bunIdentifiersUnder(scratch.path)).toEqual([
    "shared/reads.ts:1",
    "shared/reads.ts:2",
    "shared/reads.ts:3",
    "shared/reads.ts:4",
  ]);
});
