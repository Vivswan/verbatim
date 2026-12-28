// A printed reference is the file name a profile is cached under. A parse that let a path separator or a second "@"
// through, or a print that spelled a ref differently from the input, would scatter the cache under names no later
// lookup finds. The grammar's accepted and refused forms, as one case table each.
import { expect, test } from "bun:test";
import {
  parseHarnessRef,
  pastLimit,
  printHarnessRef,
  underLimit,
  unlimited,
} from "../../src/harnesses/records.ts";

const ROUND_TRIPS = [
  ["claude-code", { name: "claude-code" }],
  ["claude-code@2.1.353", { name: "claude-code", version: "2.1.353" }],
  ["codex@latest", { name: "codex", version: "latest" }],
  ["example@0.1.0-rc.1+build.7", { name: "example", version: "0.1.0-rc.1+build.7" }],
] as const;
const MALFORMED = [
  "",
  "@2.1.353",
  "claude-code@",
  "Claude-Code",
  "claude code",
  "-code",
  "codex@1@2",
  "codex@../1",
  "codex/x@1",
  "codex@1 ",
  "codex@1\n",
  "codex@1..",
  "codex@1.",
];

test.each(ROUND_TRIPS)("%s parses to its parts and prints back byte-equal", (text, ref) => {
  expect(parseHarnessRef(text)).toEqual(ref);
  expect(printHarnessRef(parseHarnessRef(text))).toBe(text);
});

test.each(MALFORMED)("%j is refused rather than becoming a cache file name", (text) => {
  expect(() => parseHarnessRef(text)).toThrow("malformed harness reference");
});

// The reply before a compact step is one number a plug-in states beside the limit its env configures; a usage at
// or past the window for a harness compacted through its own command makes the harness compact inside the turn
// (two unscripted calls), and one under the limit for a harness compacted on overflow draws no compaction at all.
// Each case: the constructor call as written, and the number it gives or the words of its refusal.
const TOKEN_CASES: readonly [call: string, make: () => number, outcome: number | string][] = [
  ["underLimit(19_500, 20_000)", () => underLimit(19_500, 20_000), 19_500],
  ["underLimit(20_000, 20_000)", () => underLimit(20_000, 20_000), "needs it under the limit"],
  ["underLimit(95_000, 20_000)", () => underLimit(95_000, 20_000), "needs it under the limit"],
  ["pastLimit(95_000, 20_000)", () => pastLimit(95_000, 20_000), 95_000],
  ["pastLimit(20_000, 20_000)", () => pastLimit(20_000, 20_000), "needs it past the limit"],
  ["pastLimit(19_500, 20_000)", () => pastLimit(19_500, 20_000), "needs it past the limit"],
  ["unlimited(1200)", () => unlimited(1200), 1200],
  ["unlimited(0)", () => unlimited(0), "positive whole number"],
  ["unlimited(1.5)", () => unlimited(1.5), "positive whole number"],
];

test.each(TOKEN_CASES)("tokens before a compaction: %s", (_call, make, outcome) => {
  if (typeof outcome === "number") {
    expect(make()).toBe(outcome);
  } else {
    expect(make).toThrow(outcome);
  }
});
