// The fixture set's own invariant: every pinned neutral scenario is still exercised by at least two dialects, so
// a scenario cannot drift out of the cross-dialect check without this noticing.
import { expect, test } from "bun:test";
import { DIALECTS } from "../../src/request/dialects/dialects.ts";
import { fixtures, neutralScenarios } from "./fixtures.ts";

test("every pinned neutral scenario has a fixture in at least two dialects", () => {
  const coverage: [scenario: string, dialects: number][] = neutralScenarios().map((scenario) => [
    scenario,
    Object.keys(DIALECTS).filter((dialect) => fixtures(dialect).some(([name]) => name === scenario))
      .length,
  ]);

  expect(coverage.filter(([, count]) => count < 2)).toEqual([]);
});
