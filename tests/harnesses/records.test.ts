// A printed reference is the file name a profile is cached under. A parse that let a path separator or a second "@"
// through, or a print that spelled a ref differently from the input, would scatter the cache under names no later
// lookup finds. The grammar's accepted and refused forms, as one case table each.
import { expect, test } from "bun:test";
import { parseHarnessRef, printHarnessRef } from "../../src/harnesses/records.ts";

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
