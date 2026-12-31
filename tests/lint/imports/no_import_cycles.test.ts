// A rule that stopped firing passes `biome ci` on a clean tree as quietly as the cycle it guards, so cycles are
// planted under each guarded folder and biome's diagnostics read back (biome.local.jsonc: suspicious/noImportCycles
// at error under src/harnesses/contract/ at the rule's default and under src/harnesses/claude-code/ with type-only
// edges counted). The plants sit one folder down, where every module of a plug-in lives, so a scope cut to one
// level shows.
import { expect, test } from "bun:test";
import { byLine, lintPlanted, namedErrors } from "../../helpers/lint/biome.ts";

const CYCLE = "lint/suspicious/noImportCycles";
const OUTSIDE = "src/harnesses/example";

// A guarded folder, and whether its entry counts type-only edges.
interface Guarded {
  readonly folder: string;
  readonly typesCounted: boolean;
}

const GUARDED: readonly Guarded[] = [
  { folder: "src/harnesses/contract", typesCounted: false },
  { folder: "src/harnesses/claude-code", typesCounted: true },
];

// Two modules under `folder` that import each other's functions: a cycle at runtime.
function runtimeCycle(folder: string): Record<string, string> {
  return {
    [`${folder}/planted/planted_a.ts`]:
      'import { b } from "./planted_b.ts";\nexport function a(): number {\n  return b() + 1;\n}\n',
    [`${folder}/planted/planted_b.ts`]:
      'import { a } from "./planted_a.ts";\nexport function b(): number {\n  return a() + 1;\n}\n',
  };
}

// Two modules under `folder` that import each other's types alone: an edge the compiler erases.
function typeCycle(folder: string): Record<string, string> {
  return {
    [`${folder}/planted/typed_a.ts`]:
      'import type { B } from "./typed_b.ts";\nexport interface A {\n  readonly b?: B;\n}\n',
    [`${folder}/planted/typed_b.ts`]:
      'import type { A } from "./typed_a.ts";\nexport interface B {\n  readonly a?: A;\n}\n',
  };
}

function cycles(folder: string): Record<string, string> {
  return { ...runtimeCycle(folder), ...typeCycle(folder) };
}

// What the rule names under a guarded folder: the runtime pair, and the type-only pair where its entry counts type edges.
function named({ folder, typesCounted }: Guarded): string[] {
  const files = typesCounted
    ? ["planted_a", "planted_b", "typed_a", "typed_b"]
    : ["planted_a", "planted_b"];

  return files.map((name) => `${folder}/planted/${name}.ts:${CYCLE}@1`);
}

test("biome names a runtime import cycle under each guarded folder at both ends, a type-only one where the folder's entry counts type edges, and no error outside the scope", () => {
  const folders = [...GUARDED.map(({ folder }) => folder), OUTSIDE];
  const planted = Object.fromEntries(folders.flatMap((folder) => Object.entries(cycles(folder))));

  expect(namedErrors(lintPlanted(planted, "verbatim-cycle-guard-"), [CYCLE])).toEqual(
    GUARDED.flatMap(named).sort(byLine),
  );
});
