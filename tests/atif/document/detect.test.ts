// The spec's format detection is an external fact: it decides which reader a file gets, and nothing else in the
// repository would notice a v1 document routed into the v2 reader. Every fixture is classified, plus the
// minified v1 form, which no fixture is stored as.
import { expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { type AtifFormat, detectAtifFormat } from "../../../src/atif/document/detect.ts";
import { STORE_CAP } from "../../helpers/host/constants.ts";

setDefaultTimeout(STORE_CAP);

const FIXTURES = join(import.meta.dir, "..", "..", "fixtures", "atif");
const EXPECTED: Readonly<Record<string, AtifFormat>> = {
  "compaction-step.atif.jsonl": "v2-trajectories",
  "compaction-step.v1.json": "v1-document",
  "events.atif-e.jsonl": "v2-events",
  "headerless-events.atif-e.jsonl": "v2-events-headerless",
  "image-by-digest.atif.jsonl": "v2-trajectories",
  "subagent-trajectory.atif.jsonl": "v2-trajectories",
  "subagent-trajectory.v1.json": "v1-document",
  "text-turn.atif.jsonl": "v2-trajectories",
  "text-turn.v1.json": "v1-document",
  "say-hello.atif.jsonl": "v2-trajectories",
  "tool-action.atif.jsonl": "v2-trajectories",
  "tool-action.v1.json": "v1-document",
  "truncated-text.atif.jsonl": "v2-trajectories",
};

function fixture(name: string): string {
  return readFileSync(join(FIXTURES, name), "utf8");
}

test("every fixture file is classified as the table says, and every fixture is in the table", () => {
  const files = readdirSync(FIXTURES).filter((name) => statSync(join(FIXTURES, name)).isFile());
  const classified = Object.fromEntries(
    files.map((name) => [name, detectAtifFormat(fixture(name))]),
  );

  expect(classified).toEqual(EXPECTED);
});

test("a one-line v1 document is told from a pretty-printed one, with or without a byte order mark", () => {
  const minified = JSON.stringify(JSON.parse(fixture("text-turn.v1.json")));

  expect(detectAtifFormat(minified)).toBe("v1-minified");
  expect(detectAtifFormat(`\uFEFF${minified}`)).toBe("v1-minified");
  expect(detectAtifFormat(`\uFEFF${fixture("text-turn.atif.jsonl")}`)).toBe("v2-trajectories");
});
