// The retained-record census (tests/harnesses/census/record-census.ts) over opencode's records: every object the fixture's
// and the foreign document's retained records hold (the message and session records, the part and call records,
// the header's record and harness), each given an extra key, an empty map in its place, and a value of another
// type, and the walk's first pass must name the mutation by the object's path, one above it, or the planted key's
// own, nothing on a second pass. The objects 2.6.7 leaves free are the exception, each with the mutations that are
// values there: the walk names nothing, and the record reads back with the planted value. Where the ATIF field
// is the truth (a call's input, the baseline its arguments are judged by; a data part's record, a copy of its
// data), a planted value is named or comes back as the store's own, the ATIF field's.
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { getInUnsafe } from "@thi.ng/paths";
import {
  type AtifTrajectory,
  VERBATIM_EXTENSION_NAMESPACE,
} from "../../../../src/atif/document/records.ts";
import {
  type FieldKey,
  fieldPath,
  type SessionDocument,
  trajectoryKeys,
} from "../../../../src/harnesses/contract/records.ts";
import { locate } from "../../../../src/harnesses/opencode/session/locate.ts";
import { read } from "../../../../src/harnesses/opencode/session/read.ts";
import { unsupportedFields } from "../../../../src/harnesses/opencode/session/unsupported.ts";
import { write } from "../../../../src/harnesses/opencode/session/write.ts";
import type { Profile } from "../../../../src/profile/store/records.ts";
import { isJsonObject, type JsonValue } from "../../../../src/shared/json.ts";
import { covered, objectPaths, RECORD_MUTATIONS, replacedAt } from "../../census/record-census.ts";
import { expectOnePass } from "../../contract/one-pass.ts";
import { foreignDocument, WORKSPACE } from "../harness/foreign.ts";
import { fixture, fixtureDocument } from "../harness/store.ts";

const PROFILE = fixture<Profile>("profile.json");
const EXTRA = "an extra key";
const EMPTY = "an empty map in place of the object";
const ANOTHER = "a value of another type in place of the object";
// The objects 2.6.7 leaves free, by the key they sit under, with the mutations that are values there: a row's
// metadata and native replay data (records of anything), a durable call's data (any JSON), and a snapshot whose
// keys are each optional.
const FREE: Readonly<Record<string, readonly string[]>> = {
  metadata: [EXTRA, EMPTY],
  native: [EXTRA, EMPTY],
  data: [EXTRA, EMPTY, ANOTHER],
  snapshot: [EMPTY],
};
// The object whose planted value is named or comes back as the store's own: a call's input, the baseline the
// action's arguments are judged by, so a planted input is a changed call, written from the arguments.
const OWN_ON_READ_BACK = "input";

// One retained value and where it sits: the document keys to it, the grammar's keys to its owner, and whether
// the record follows an ATIF field whole (a data part's record is a copy of its data).
interface Retained {
  readonly label: string;
  readonly keys: readonly FieldKey[];
  readonly root: readonly FieldKey[];
  readonly value: JsonValue;
  readonly followsData: boolean;
}

function payloadOf(
  owner: { extensions?: Record<string, unknown> } | undefined,
): Record<string, JsonValue> {
  const payload = owner?.extensions?.[VERBATIM_EXTENSION_NAMESPACE];

  return isJsonObject(payload) ? payload : {};
}

// Every retained value of a document: the header's harness and record, each step's record, each part's and each
// call's.
function retainedOf(document: AtifTrajectory): Retained[] {
  const found: Retained[] = [];
  const note = (
    label: string,
    at: readonly FieldKey[],
    root: readonly FieldKey[],
    owner: { extensions?: Record<string, unknown> } | undefined,
    keys: readonly string[] = ["record"],
    followsData = false,
  ): void => {
    const payload = payloadOf(owner);
    for (const key of keys) {
      const value = payload[key];
      if (value !== undefined) {
        found.push({
          label: `${label}.${key}`,
          keys: [...at, "extensions", VERBATIM_EXTENSION_NAMESPACE, key],
          root,
          value,
          followsData,
        });
      }
    }
  };
  for (const [index, entry] of document.trajectories.entries()) {
    const root = trajectoryKeys(document, index);
    const at: FieldKey[] = ["trajectories", index];
    note(`trajectories[${index}]`, [...at, "trajectory"], root, entry.trajectory, [
      "harness",
      "record",
    ]);
    for (const [position, step] of entry.steps.entries()) {
      const stepAt = [...at, "steps", position];
      const stepRoot = [...root, "steps", position];
      const stepLabel = fieldPath(...stepRoot);
      note(stepLabel, stepAt, stepRoot, step);
      for (const [part, content] of (step.content ?? []).entries()) {
        const partAt = [...stepAt, "content", part];
        const partRoot = [...stepRoot, "content", part];
        note(
          `${stepLabel}.content[${part}]`,
          partAt,
          partRoot,
          content,
          ["record"],
          content.type === "data",
        );
      }
      for (const [call, action] of (step.actions ?? []).entries()) {
        note(
          `${stepLabel}.actions[${call}]`,
          [...stepAt, "actions", call],
          [...stepRoot, "actions", call],
          action,
        );
      }
    }
  }

  return found;
}

// The document as the store gives it back, its records the reader's.
async function stored(document: SessionDocument): Promise<SessionDocument> {
  const home = mkdtempSync(join(tmpdir(), "verbatim-opencode-record-census-"));
  try {
    const files = await write(document, PROFILE, { home, workspace: WORKSPACE });

    return await read(locate(home, files.sessionId));
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

// The mutations that are values at an object: every one under a free object (its whole subtree is the store's
// own data), the free key's own list at the object itself, none elsewhere.
function valuesAt(under: readonly FieldKey[]): readonly string[] {
  if (under.slice(0, -1).some((key) => typeof key === "string" && key in FREE)) {
    return RECORD_MUTATIONS.map(([name]) => name);
  }

  return FREE[String(under.at(-1))] ?? [];
}

// One (object, mutation) pair's verdict: nothing, or the line naming what the walk left silent, named wrongly, or
// the store gave back changed. A mutation that is a value is written and read back: the record comes back with the
// planted value. Where the ATIF field is the truth, the mutation is named, or written and read back as the store's
// own: the object comes back as it was, the ATIF field's.
async function verdict(
  document: SessionDocument,
  retained: Retained,
  under: readonly FieldKey[],
  [name, mutate]: (typeof RECORD_MUTATIONS)[number],
): Promise<string | undefined> {
  const label = `${retained.label}${under.length === 0 ? "" : `.${fieldPath(...under)}`}: ${name}`;
  const trajectory = replacedAt(
    document.trajectory as unknown as JsonValue,
    [...retained.keys, ...under],
    mutate,
  ) as unknown as AtifTrajectory;
  const { paths } = expectOnePass(
    (reduced) => unsupportedFields(reduced, document.blobs),
    trajectory,
    label,
  );
  const payload = retained.keys.slice(retained.keys.indexOf("extensions"));
  const keys = [...retained.root, ...payload, ...under];
  const named = covered(paths, keys, name === EXTRA ? "extra" : undefined);
  const own = retained.followsData || under.includes(OWN_ON_READ_BACK);
  const value = valuesAt(under).includes(name);
  if (!value && !own) return named ? undefined : `${label}: silent, named ${JSON.stringify(paths)}`;
  if (value && paths.length > 0) return `${label}: a value, yet named ${JSON.stringify(paths)}`;
  if (own && named) return undefined;

  const back = await stored({ trajectory, blobs: document.blobs });
  const at = own ? [...retained.keys, ...under] : retained.keys;
  const expected = own ? getInUnsafe(document.trajectory, at) : getInUnsafe(trajectory, at);
  const actual = getInUnsafe(back.trajectory, at);

  return isDeepStrictEqual(actual, expected)
    ? undefined
    : `${label}: read back ${JSON.stringify(actual)}, not ${JSON.stringify(expected)}`;
}

// The census over one document: every (object, mutation) pair, with the objects counted and the lines the walk or
// the store got wrong.
async function census(
  document: SessionDocument,
): Promise<{ objects: number; cases: number; wrong: string[] }> {
  const wrong: string[] = [];
  let objects = 0;
  let cases = 0;
  for (const retained of retainedOf(document.trajectory)) {
    for (const under of objectPaths(retained.value)) {
      objects += 1;
      for (const mutation of RECORD_MUTATIONS) {
        cases += 1;
        const line = await verdict(document, retained, under, mutation);
        if (line !== undefined) wrong.push(line);
      }
    }
  }

  return { objects, cases, wrong };
}

// Each document's objects as measured, the floor of its census: the fixture's 24 retained values hold 92 objects
// (276 cases), the foreign document's 14 hold 54 (162 cases); a document that grows raises its count.
test.each([
  ["the fixture's", () => fixtureDocument(), 92],
  ["the foreign document's", () => stored(foreignDocument()), 54],
])(
  "every object of %s retained records, mutated, is named on the first pass or read back as the law says",
  async (_label, documentOf, measured) => {
    const { objects, cases, wrong } = await census(await documentOf());
    expect(wrong).toEqual([]);
    expect(objects).toBeGreaterThanOrEqual(measured);
    expect(cases).toBe(objects * RECORD_MUTATIONS.length);
  },
  120_000,
);
