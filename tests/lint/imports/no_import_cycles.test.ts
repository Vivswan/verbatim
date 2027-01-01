// A rule that stopped firing passes `biome ci` on a clean tree as quietly as the cycle it guards, so cycles are
// planted under each guarded folder and biome's diagnostics read back (biome.local.jsonc: suspicious/noImportCycles
// at error under src/harnesses/contract/ and src/harnesses/claude-code/, type-only edges counted). The plants sit
// one folder down, where every module of a plug-in lives, so a scope cut to one level shows; a type-only cycle with
// one end outside the scope shows the search following an import out of it, named at the guarded end alone.
import { expect, setDefaultTimeout, test } from "bun:test";
import { CHILD_CAP } from "../../helpers/host/constants.ts";
import { byLine, lintPlanted, namedErrors } from "../../helpers/lint/biome.ts";

setDefaultTimeout(CHILD_CAP);

const CYCLE = "lint/suspicious/noImportCycles";
const GUARDED = ["src/harnesses/contract", "src/harnesses/claude-code"];
const OUTSIDE = "src/harnesses/example";

// Two modules under `folder` that import each other's functions: a cycle at runtime.
function runtimeCycle(folder: string): Record<string, string> {
  return {
    [`${folder}/planted/planted_a.ts`]:
      'import { b } from "./planted_b.ts";\nexport function a(): number {\n  return b() + 1;\n}\n',
    [`${folder}/planted/planted_b.ts`]:
      'import { a } from "./planted_a.ts";\nexport function b(): number {\n  return a() + 1;\n}\n',
  };
}

// Two modules under `folder` that import each other's types alone: an edge the compiler erases, and a dependency a
// reader follows, which the rule names with type edges counted.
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

// A type-only cycle with one end under the contract and the other outside the scope.
function crossingTypeCycle(): Record<string, string> {
  return {
    "src/harnesses/contract/planted/crossed_a.ts":
      'import type { D } from "../../example/planted/crossed_b.ts";\nexport interface C {\n  readonly d?: D;\n}\n',
    [`${OUTSIDE}/planted/crossed_b.ts`]:
      'import type { C } from "../../contract/planted/crossed_a.ts";\nexport interface D {\n  readonly c?: C;\n}\n',
  };
}

// What the rule names under a guarded folder: the runtime pair and the type-only pair, each at both ends.
function named(folder: string): string[] {
  return ["planted_a", "planted_b", "typed_a", "typed_b"].map(
    (name) => `${folder}/planted/${name}.ts:${CYCLE}@1`,
  );
}

test("biome names a runtime import cycle and a type-only one under each guarded folder at both ends, a type-only cycle crossing the scope's edge at the guarded end alone, and no error outside the scope", () => {
  const folders = [...GUARDED, OUTSIDE];
  const planted = {
    ...Object.fromEntries(folders.flatMap((folder) => Object.entries(cycles(folder)))),
    ...crossingTypeCycle(),
  };

  expect(namedErrors(lintPlanted(planted, "verbatim-cycle-guard-"), [CYCLE])).toEqual(
    [...GUARDED.flatMap(named), `src/harnesses/contract/planted/crossed_a.ts:${CYCLE}@1`].sort(
      byLine,
    ),
  );
});
