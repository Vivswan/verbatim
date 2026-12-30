// The retained-record census: every object the reader emits under its namespace in the full fixture (each record
// and each object beneath it, in the session's and the sidechain's headers, steps, calls, and parts, and the
// headers' harness), three mutations at each, and the one question of the walk's first pass: named by the object's
// path or one above it
// (an extra key by its own path too), else it must come back on read as planted, key by key and nothing beside
// what the pristine object held, since the store's own rows, their usage and meta, and a part's extras are carried
// as read. Anything else is a silent drop. One pass at every mutation.
import { expect, setDefaultTimeout, test } from "bun:test";
import { isDeepStrictEqual } from "node:util";
import { getInUnsafe, setInUnsafe } from "@thi.ng/paths";
import type { AtifTrajectory, Step } from "../../../../src/atif/document/records.ts";
import { VERBATIM_EXTENSION_NAMESPACE } from "../../../../src/atif/document/records.ts";
import { readSession } from "../../../../src/harnesses/claude-code/session/read.ts";
import { unsupportedFields } from "../../../../src/harnesses/claude-code/session/unsupported.ts";
import schema from "../../../../src/harnesses/claude-code/store/record.schema.json" with {
  type: "json",
};
import { type FieldKey, fieldKeys, fieldPath } from "../../../../src/harnesses/contract/paths.ts";
import type { SessionDocument } from "../../../../src/harnesses/contract/records.ts";
import { isJsonObject, type JsonObject, type JsonValue } from "../../../../src/shared/json.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { covered, objectPaths, RECORD_MUTATIONS, replacedAt } from "../../census/record-census.ts";
import { schemaObjects, uncoveredObjects } from "../../census/schema-objects.ts";
import { expectOnePass } from "../../contract/one-pass.ts";
import {
  FORKED_SESSION,
  FULL_SESSION,
  OWN_ROWS_SESSION,
  profile,
  SEVERAL_BLOCK_SESSION,
  UNLINKED_SESSION,
  WORKSPACE,
  withScratch,
  writeChecked,
} from "../harness/fixtures.ts";

// Each census writes a session home for every mutation the walk lets stand and reads it back, so the file runs under
// the store cap.
setDefaultTimeout(STORE_CAP);

const NS = VERBATIM_EXTENSION_NAMESPACE;
const EXTRA_KEY = RECORD_MUTATIONS[0]?.[0];
// The schema's objects every record is held to, by the definition of its kind; a part's whole payload is one. The
// `sideRow` branches for `atis-latch` and `mode` have no properties node of their own (the kind enum alone), so
// the helper lists no node for them; the fixture carries one row of each so the census walks their objects.
const SCHEMA_ID = schema.$id;
const OBJECTS = schemaObjects({
  documents: { [SCHEMA_ID]: schema as unknown as JsonObject },
  roots: [
    "trajectoryRecord",
    "responseRecord",
    "compactionRecord",
    "personRecord",
    "resultRecord",
    "rowTail",
    "partRecord",
  ].map((name) => `${SCHEMA_ID}#/$defs/${name}`),
});
// The usage counts the step itself holds, which the writer puts back into a carried usage object.
const USAGE_COUNTS = [
  "input_tokens",
  "output_tokens",
  "cache_read_input_tokens",
  "cache_creation_input_tokens",
  "thinking_tokens",
];

/**
 * One retained object of the fixture's namespace: where it sits in the document, as keys and as the grammar spells
 * it, and the schema definition it is held to (none for a header's harness, which the walk judges by value).
 */
interface Holder {
  readonly label: string;
  readonly keys: readonly FieldKey[];
  readonly path: string;
  readonly value: JsonValue;
  readonly root?: string;
}

function rootOf(name: string): string {
  return `${SCHEMA_ID}#/$defs/${name}`;
}

// The definition a step's record is held to, by the step's source and compaction (retained.ts recordKindOf).
function stepRoot(step: Step): string {
  if (step.source === "agent") return rootOf("responseRecord");

  return rootOf(
    step.source === "system" && step.compaction !== undefined ? "compactionRecord" : "personRecord",
  );
}

// A step's retained records: its own, its parts' payloads, its calls', and the calls' output parts' payloads.
function stepHolders(
  step: Step,
  k: number,
  i: number,
  base: readonly FieldKey[],
): Omit<Holder, "value">[] {
  const stepKeys: FieldKey[] = [k, "steps", i];
  const stepPath: FieldKey[] = [...base, "steps", i];
  const at = (
    label: string,
    keys: FieldKey[],
    grammar: FieldKey[],
    root: string,
  ): Omit<Holder, "value"> => ({
    label,
    keys: [...stepKeys, ...keys, "extensions", NS],
    path: fieldPath(...stepPath, ...grammar, "extensions", NS),
    root,
  });
  const under = (key: "record" | "tail", holder: Omit<Holder, "value">): Omit<Holder, "value"> => ({
    ...holder,
    keys: [...holder.keys, key],
    path: `${holder.path}.${key}`,
  });
  const record = (holder: Omit<Holder, "value">) => under("record", holder);
  const part = rootOf("partRecord");

  return [
    record(at(`step ${k}.${i}`, [], [], stepRoot(step))),
    under("tail", at(`tail ${k}.${i}`, [], [], rootOf("rowTail"))),
    ...(step.content ?? []).map((_part, j) =>
      at(`part ${k}.${i}.${j}`, ["content", j], ["content", j], part),
    ),
    ...(step.actions ?? []).flatMap((action, a) => [
      record(at(`call ${k}.${i}.${a}`, ["actions", a], ["actions", a], rootOf("resultRecord"))),
      ...(action.output ?? []).map((_part, j) =>
        at(
          `output ${k}.${i}.${a}.${j}`,
          ["actions", a, "output", j],
          ["actions", a, "output", j],
          part,
        ),
      ),
    ]),
  ];
}

// Every object the reader emits under its namespace, with its value: a trajectory's record and its harness, and
// each of its steps' records (stepHolders).
function holdersOf(document: AtifTrajectory): Holder[] {
  const sites = document.trajectories.flatMap((trajectory, k) => {
    const base: FieldKey[] = k === 0 ? [] : ["trajectories", k];
    const header: Omit<Holder, "value"> = {
      label: `trajectory ${k}`,
      keys: [k, "trajectory", "extensions", NS, "record"],
      path: fieldPath(...base, "extensions", NS, "record"),
      root: rootOf("trajectoryRecord"),
    };
    const harness: Omit<Holder, "value"> = {
      label: `harness ${k}`,
      keys: [k, "trajectory", "extensions", NS, "harness"],
      path: fieldPath(...base, "extensions", NS, "harness"),
    };

    return [
      header,
      harness,
      ...trajectory.steps.flatMap((step, i) => stepHolders(step, k, i, base)),
    ];
  });

  return sites.flatMap((site) => {
    const value = getInUnsafe(document, ["trajectories", ...site.keys]) as JsonValue | undefined;

    return value === undefined ? [] : [{ ...site, value }];
  });
}

// Whether a planted value came back: an object by each of its keys, with nothing beside them but a usage count
// the pristine object held, which the step itself carries and the writer puts back (USAGE_COUNTS); any other value
// as it was.
function backAsPlanted(kept: unknown, planted: unknown, pristine: unknown): boolean {
  if (!isJsonObject(planted)) return isDeepStrictEqual(kept, planted);
  if (!isJsonObject(kept)) return false;

  const counts = isJsonObject(pristine)
    ? Object.keys(pristine).filter((key) => USAGE_COUNTS.includes(key))
    : [];

  return (
    Object.entries(planted).every(([key, value]) => isDeepStrictEqual(kept[key], value)) &&
    Object.keys(kept).every((key) => Object.hasOwn(planted, key) || counts.includes(key))
  );
}

// The census of one holder: each object of its record under each mutation, the labels of the silent ones.
async function silentAt(holder: Holder, read: SessionDocument, home: string): Promise<string[]> {
  const silent: string[] = [];
  for (const keys of objectPaths(holder.value)) {
    for (const [attempt, [mutation, mutate]] of RECORD_MUTATIONS.entries()) {
      const label = `${holder.label} ${fieldPath(...keys) || "(record)"}: ${mutation}`;
      const value = replacedAt(holder.value, keys, mutate);
      const document = {
        ...read,
        trajectory: setInUnsafe(
          read.trajectory,
          ["trajectories", ...holder.keys],
          value,
        ) as AtifTrajectory,
      };
      const walk = (reduced: AtifTrajectory) =>
        unsupportedFields(reduced, WORKSPACE, document.blobs);
      const { paths, reduced } = expectOnePass(walk, document.trajectory, label);
      const target = [...fieldKeys(holder.path), ...keys];
      if (covered(paths, target, mutation === EXTRA_KEY ? "extra" : undefined)) continue;

      // Let stand, the object is the store's own, carried as read: written with whatever else the walk named
      // dropped, the mutation comes back where it was planted.
      const scratch = `${home}/${holder.label.replaceAll(/\W/g, "_")}-${fieldPath(...keys).replaceAll(/\W/g, "_")}-${attempt}`;
      const written = await writeChecked({ ...document, trajectory: reduced }, profile(), {
        home: scratch,
        osHome: scratch,
        workspace: WORKSPACE,
        tree: WORKSPACE,
      });
      const back = (await readSession(written.paths[0] ?? "")).trajectory;
      const site = ["trajectories", ...holder.keys, ...keys];
      const planted = getInUnsafe(document.trajectory, site);

      if (!backAsPlanted(getInUnsafe(back, site), planted, getInUnsafe(read.trajectory, site))) {
        silent.push(`${label} (not back as planted)`);
      }
    }
  }

  return silent;
}

test("every object of every retained record is held: a mutation is named on pass one, or comes back as planted", async () => {
  const read = await readSession(FULL_SESSION);
  const holders = holdersOf(read.trajectory);
  const census = holders.reduce((sum, holder) => sum + objectPaths(holder.value).length, 0);
  const silent = await withScratch(async (home) => {
    const labels: string[] = [];
    for (const holder of holders) labels.push(...(await silentAt(holder, read, home)));

    return labels;
  });

  expect(silent).toEqual([]);
  expect([holders.length, census]).toEqual([46, 370]);
});

// The several-block home carries the one object the full fixture cannot: the `tail` of the turn read from a result
// row's trailing blocks, written beside no record (GAPS several-block-result-row). Its other records are outside
// this census: a several-block response renders one row per block and re-identifies the rows a result's source
// names (GAPS several-block-row), so a planted key there comes back on a record of another shape.
test("the tail of the several-block fixture's turn is held: a mutation is named on pass one, or comes back as planted", async () => {
  const read = await readSession(SEVERAL_BLOCK_SESSION);
  const tails = holdersOf(read.trajectory).filter((holder) => holder.label.startsWith("tail "));
  expect(tails.map((holder) => holder.value)).toEqual([
    { row: "00000000-0000-4000-8000-000000000406" },
  ]);
  const silent = await withScratch(async (home) => {
    const labels: string[] = [];
    for (const holder of tails) labels.push(...(await silentAt(holder, read, home)));

    return labels;
  });

  expect(silent).toEqual([]);
});

// The own-rows home carries the records the full fixture cannot: the harness's own assistant rows (GAPS
// synthetic-row) and attachment rows with the nested flag (attachment-meta), each a person-record shape of its
// own under the same holders.
test("every record of the own-rows fixture's harness steps is held: a mutation is named on pass one, or comes back as planted", async () => {
  const read = await readSession(OWN_ROWS_SESSION);
  const steps = read.trajectory.trajectories[0]?.steps ?? [];
  const own = holdersOf(read.trajectory).filter(
    (holder) =>
      holder.keys[0] === 0 &&
      holder.keys[1] === "steps" &&
      steps[Number(holder.keys[2])]?.source === "system",
  );
  expect(own.map((holder) => holder.label)).toEqual([
    "step 0.3",
    "part 0.3.0",
    "step 0.5",
    "part 0.5.0",
    "step 0.6",
    "step 0.7",
    "step 0.10",
    "part 0.10.0",
  ]);
  const silent = await withScratch(async (home) => {
    const labels: string[] = [];
    for (const holder of own) labels.push(...(await silentAt(holder, read, home)));

    return labels;
  });

  expect(silent).toEqual([]);
});

// The unlinked-sidechains home carries the sidechain records the full fixture cannot: a meta naming no call, on a
// sidechain naming no parent action (GAPS unlinked-sidechain), so the walk's and the writer's unlinked branches
// are inside the sweep: an emptied meta stays unlinked and comes back as planted, a key of another type is named.
test("every object of the unlinked-sidechains fixture's sidechain headers is held: a mutation is named on pass one, or comes back as planted", async () => {
  const read = await readSession(UNLINKED_SESSION);
  const headers = holdersOf(read.trajectory).filter(
    (holder) => holder.keys[0] !== 0 && holder.keys[1] === "trajectory",
  );
  expect(headers.map((holder) => holder.label)).toEqual([
    "trajectory 1",
    "harness 1",
    "trajectory 2",
    "harness 2",
  ]);
  const silent = await withScratch(async (home) => {
    const labels: string[] = [];
    for (const holder of headers) labels.push(...(await silentAt(holder, read, home)));

    return labels;
  });

  expect(silent).toEqual([]);
});

test("every object the schema declares is reached by some retained record of the four fixtures", async () => {
  const documents = [
    (await readSession(FULL_SESSION)).trajectory,
    (await readSession(SEVERAL_BLOCK_SESSION)).trajectory,
    (await readSession(OWN_ROWS_SESSION)).trajectory,
    (await readSession(FORKED_SESSION)).trajectory,
  ];
  const records = documents
    .flatMap(holdersOf)
    .flatMap((holder) => (holder.root === undefined ? [] : [[holder.root, holder.value] as const]));

  expect(uncoveredObjects(OBJECTS, records)).toEqual([]);
});
