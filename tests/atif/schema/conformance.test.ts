// The spec's conformance suite at the pinned commit, run through the reader, the writer, and the v1 migration.
// It is the external fact every rule in src/atif answers to: a valid case reads and writes back unchanged, an
// invalid case is refused naming one of the rules the case expects, a migration case upgrades to its golden
// output, and the schema copies in src/atif/schema are the commit's. The cache is fetched, never checked in, and a
// missing cache fails here with the command that fills it.
import { expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  ATIF_SPEC_CACHE,
  ATIF_SPEC_COMMIT,
  FETCH_COMMAND,
} from "../../../scripts/fetch_atif_conformance.ts";
import { V1_EXTENSION_NAMESPACE } from "../../../src/atif/document/records.ts";
import { parseAtifV1 } from "../../../src/atif/v1/read.ts";
import { hydrate } from "../../../src/atif/v2/hydrate.ts";
import { parseAtifV2 } from "../../../src/atif/v2/read.ts";
import { writeAtifV2 } from "../../../src/atif/v2/write.ts";
import { isJsonObject, type JsonObject } from "../../../src/shared/json.ts";
import { refusal } from "../../helpers/atif/refusal.ts";

if (!existsSync(ATIF_SPEC_CACHE)) {
  throw new Error(
    `the ATIF conformance suite at ${ATIF_SPEC_COMMIT} is not cached under ${ATIF_SPEC_CACHE}; run: ${FETCH_COMMAND}`,
  );
}

const CONFORMANCE = join(ATIF_SPEC_CACHE, "conformance");
const SCHEMA_DIR = join(ATIF_SPEC_CACHE, "spec", "v2.0", "schema");
const SRC_ATIF = join(import.meta.dir, "..", "..", "..", "src", "atif", "schema");
const SCHEMA_FILES = [
  "atif-record.schema.json",
  "common-defs.schema.json",
  "canonical-actions.schema.json",
];
const RULES: ReadonlySet<string> = new Set(
  Object.keys(JSON.parse(readFileSync(join(CONFORMANCE, "rules.json"), "utf8")).rules),
);
// What the migration reference defines under com.harborframework.v1; a converter's other keys may differ.
const V1_SPEC_KEYS = new Set([
  "schema_version",
  "omitted_session_id",
  "omitted_trajectory_id",
  "llm_call_count",
  "message_was_string",
  "continued_trajectory_ref",
  "subagent_trajectory_ref",
  "extra",
  "tool_call_extra",
  "observation_extra",
]);
// Reader cases exercise the lenient events reader and forward compatibility, which verbatim does not implement:
// each is refused, and this table says how. A new case in the suite fails here until it is placed.
const READER_REFUSALS: Readonly<Record<string, string>> = {
  "headerless-events": "invalid-meta-header",
  "protojson-ints": "invalid-record-type",
  "repeated-meta": "invalid-record-type",
  "truncated-final-line": "invalid-record-type",
  "unknown-record-and-meta-field": "invalid-record-type",
};

interface Case {
  readonly id: string;
  readonly dir: string;
  readonly rules: readonly string[];
  readonly meta: JsonObject;
}

function cases(suite: string): Case[] {
  const root = join(CONFORMANCE, suite);

  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
    .map((name) => {
      const dir = join(root, name);
      const file = join(dir, "case.json");
      const meta: JsonObject = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
      const rules = Array.isArray(meta.rules) ? (meta.rules as string[]) : [];
      return { id: `${suite}/${name}`, dir, rules, meta };
    });
}

function input(kase: Case, file: string): string {
  return readFileSync(join(kase.dir, file), "utf8");
}

/** The extensions with the com.harborframework.v1 payload cut to the spec's keys, and dropped once nothing is left. */
function specExtensions(extensions: JsonObject): JsonObject {
  const v1 = extensions[V1_EXTENSION_NAMESPACE];
  if (!isJsonObject(v1)) return extensions;

  const kept = Object.fromEntries(Object.entries(v1).filter(([name]) => V1_SPEC_KEYS.has(name)));

  return Object.fromEntries(
    Object.entries(extensions).flatMap(([name, payload]) => {
      if (name !== V1_EXTENSION_NAMESPACE) return [[name, payload]];

      return Object.keys(kept).length === 0 ? [] : [[name, kept]];
    }),
  );
}

/** The record with converter-private keys dropped from every com.harborframework.v1 payload. */
function specKeysOnly(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(specKeysOnly);
  if (typeof value !== "object" || value === null) return value;

  return Object.fromEntries(
    Object.entries(value).flatMap(([key, item]) => {
      if (key !== "extensions" || !isJsonObject(item)) return [[key, specKeysOnly(item)]];

      const extensions = specExtensions(item);

      return Object.keys(extensions).length === 0 ? [] : [[key, specKeysOnly(extensions)]];
    }),
  );
}

function records(text: string): unknown[] {
  return text
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => specKeysOnly(JSON.parse(line)));
}

test.each(SCHEMA_FILES)("src/atif/schema/%s is the pinned commit's schema", (name) => {
  const shipped = JSON.parse(readFileSync(join(SRC_ATIF, name), "utf8"));
  const pinned = JSON.parse(readFileSync(join(SCHEMA_DIR, name), "utf8"));

  expect(shipped).toEqual(pinned);
});

test("the spec's example trajectories document reads, and writes back to itself from then on", () => {
  const text = readFileSync(
    join(ATIF_SPEC_CACHE, "spec", "v2.0", "examples", "session.atif.jsonl"),
    "utf8",
  );
  const written = writeAtifV2(parseAtifV2(text).document);

  expect(writeAtifV2(parseAtifV2(written).document)).toBe(written);
});

test.each(cases("v2/trajectories/valid"))(
  "$id reads, writes back to itself, and warns as expected",
  (kase) => {
    const read = parseAtifV2(input(kase, "input.atif.jsonl"));
    const written = writeAtifV2(read.document);
    const warned = new Set<string>(read.warnings.map((warning) => warning.rule));

    expect(writeAtifV2(parseAtifV2(written).document)).toBe(written);
    expect(kase.rules.filter((rule) => !warned.has(rule))).toEqual([]);
    if (kase.rules.length === 0) expect(read.warnings).toEqual([]);
  },
);

test.each(cases("v2/hydration"))("$id hydrates to its golden output", (kase) => {
  const read = parseAtifV2(input(kase, "input.atif.jsonl"));
  const hydrated = hydrate(read.document, { recompute: kase.meta.recompute === true });

  expect(records(writeAtifV2(hydrated))).toEqual(records(input(kase, "expected.atif.jsonl")));
});

test.each(cases("v2/trajectories/invalid"))("$id is refused naming one of its rules", (kase) => {
  const rule: string = refusal(() => parseAtifV2(input(kase, "input.atif.jsonl"))).rule;

  expect(kase.rules).toContain(rule);
  expect(RULES).toContain(rule);
});

test.each(cases("v2/reader"))("$id is refused as the table says", (kase) => {
  const name = kase.id.split("/").at(-1) as string;
  const file = existsSync(join(kase.dir, "input.atif.jsonl"))
    ? "input.atif.jsonl"
    : "input.atif-e.jsonl";
  const rule: string = refusal(() => parseAtifV2(input(kase, file))).rule;

  expect(rule).toBe(READER_REFUSALS[name] as string);
});

test.each(cases("v2/migration").filter((kase) => existsSync(join(kase.dir, "input.json"))))(
  "$id upgrades to its golden output and warns as expected",
  (kase) => {
    const refs = join(kase.dir, "refs");
    const read = parseAtifV1(input(kase, "input.json"), {
      resolve: (ref) =>
        existsSync(join(refs, ref)) ? readFileSync(join(refs, ref), "utf8") : undefined,
      trajectoryId: kase.meta.trajectory_id as string | undefined,
      parentTrajectoryId: kase.meta.parent_trajectory_id as string | undefined,
    });
    const warned = new Set<string>(read.warnings.map((warning) => warning.rule));

    expect(records(writeAtifV2(read.document))).toEqual(
      records(input(kase, "expected.atif.jsonl")),
    );
    expect(kase.rules.filter((rule) => !warned.has(rule))).toEqual([]);
    if (kase.rules.length === 0) expect(read.warnings).toEqual([]);
  },
);

test.each(cases("v1/valid"))("$id upgrades to a document the writer accepts", (kase) => {
  const read = parseAtifV1(input(kase, "input.json"));

  expect(parseAtifV2(writeAtifV2(read.document)).document.trajectories.length).toBeGreaterThan(0);
});

test.each(cases("v1/invalid"))("$id is refused naming one of its rules", (kase) => {
  const rule: string = refusal(() => parseAtifV1(input(kase, "input.json"))).rule;

  expect(kase.rules).toContain(rule);
  expect(RULES).toContain(rule);
});
