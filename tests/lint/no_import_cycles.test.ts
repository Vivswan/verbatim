// biome's noImportCycles holds the contract's modules to one direction (biome.local.jsonc: an error under
// src/harnesses/contract/, type-only edges left out as the rule's default). A rule that stopped firing, or a scope
// that drifted, passes `biome ci` on a clean tree as quietly as the cycle it guards, so a runtime cycle is planted
// under the contract beside the two forms the rule must leave alone: the same cycle through type-only imports, and
// the same runtime cycle outside the scope.
import { expect, test } from "bun:test";
import { lintPlanted, namedErrors } from "../helpers/lint/biome.ts";

const CYCLE = "lint/suspicious/noImportCycles";
const CONTRACT = "src/harnesses/contract";
const OUTSIDE = "src/harnesses/example";

// Two modules under `folder` that import each other's functions: a cycle at runtime.
function runtimeCycle(folder: string): Record<string, string> {
  return {
    [`${folder}/planted_a.ts`]:
      'import { b } from "./planted_b.ts";\nexport function a(): number {\n  return b() + 1;\n}\n',
    [`${folder}/planted_b.ts`]:
      'import { a } from "./planted_a.ts";\nexport function b(): number {\n  return a() + 1;\n}\n',
  };
}

// Two modules under `folder` that import each other's types alone: no edge once the types are erased.
function typeCycle(folder: string): Record<string, string> {
  return {
    [`${folder}/typed_a.ts`]: 'import type { B } from "./typed_b.ts";\nexport type A = B | 1;\n',
    [`${folder}/typed_b.ts`]: 'import type { A } from "./typed_a.ts";\nexport type B = A | 2;\n',
  };
}

test("biome names a runtime import cycle under the contract at both ends, and neither a type-only cycle there nor a runtime cycle outside it", () => {
  const diagnostics = lintPlanted(
    { ...runtimeCycle(CONTRACT), ...typeCycle(CONTRACT), ...runtimeCycle(OUTSIDE) },
    "verbatim-cycle-guard-",
  );

  expect(namedErrors(diagnostics, [CYCLE])).toEqual([
    `${CONTRACT}/planted_a.ts:${CYCLE}@1`,
    `${CONTRACT}/planted_b.ts:${CYCLE}@1`,
  ]);
});
