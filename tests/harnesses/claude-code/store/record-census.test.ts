// The retained-record census: every object a retained record of the full fixture holds (the record itself and each
// object beneath it, in the session's and the sidechain's headers, steps, calls, and parts), three mutations at
// each, and the one question of the walk's first pass: a mutation is named by the object's path or one above it
// (an extra key by its own path too), else it must come back on read as planted, key by key and nothing beside
// what the pristine object held, since the store's own rows, their usage and meta, and a part's extras are carried
// as read. Anything else is a silent drop. One pass at every mutation.
import { expect, test } from "bun:test";
import { isDeepStrictEqual } from "node:util";
import { getInUnsafe, setInUnsafe } from "@thi.ng/paths";
import { rootTrajectory } from "../../../../src/atif/document/model.ts";
import type { AtifTrajectory, Step } from "../../../../src/atif/document/records.ts";
import { VERBATIM_EXTENSION_NAMESPACE } from "../../../../src/atif/document/records.ts";
import { readSession } from "../../../../src/harnesses/claude-code/session/read.ts";
import { unsupportedFields } from "../../../../src/harnesses/claude-code/session/unsupported.ts";
import {
  type FieldKey,
  fieldKeys,
  fieldPath,
  type SessionDocument,
} from "../../../../src/harnesses/contract/records.ts";
import { isJsonObject, type JsonValue } from "../../../../src/shared/json.ts";
import { covered, objectPaths, RECORD_MUTATIONS, replacedAt } from "../../census/record-census.ts";
import { expectOnePass } from "../../contract/one-pass.ts";
import {
  FULL_SESSION,
  profile,
  WORKSPACE,
  withScratch,
  writeChecked,
} from "../harness/fixtures.ts";

const NS = VERBATIM_EXTENSION_NAMESPACE;
const EXTRA_KEY = RECORD_MUTATIONS[0]?.[0];

/** One retained record of the fixture: where it sits in the document, as keys and as the grammar spells it. */
interface Holder {
  readonly label: string;
  readonly keys: readonly FieldKey[];
  readonly path: string;
  readonly value: JsonValue;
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
  const at = (label: string, keys: FieldKey[], grammar: FieldKey[]): Omit<Holder, "value"> => ({
    label,
    keys: [...stepKeys, ...keys, "extensions", NS],
    path: fieldPath(...stepPath, ...grammar, "extensions", NS),
  });
  const record = (holder: Omit<Holder, "value">): Omit<Holder, "value"> => ({
    ...holder,
    keys: [...holder.keys, "record"],
    path: `${holder.path}.record`,
  });

  return [
    record(at(`step ${k}.${i}`, [], [])),
    ...(step.content ?? []).map((_part, j) =>
      at(`part ${k}.${i}.${j}`, ["content", j], ["content", j]),
    ),
    ...(step.actions ?? []).flatMap((action, a) => [
      record(at(`call ${k}.${i}.${a}`, ["actions", a], ["actions", a])),
      ...(action.output ?? []).map((_part, j) =>
        at(`output ${k}.${i}.${a}.${j}`, ["actions", a, "output", j], ["actions", a, "output", j]),
      ),
    ]),
  ];
}

// Every retained record the reader emits, with its value: a trajectory's, and each of its steps' (stepHolders).
function holdersOf(document: AtifTrajectory): Holder[] {
  const sites = document.trajectories.flatMap((trajectory, k) => {
    const base: FieldKey[] = k === 0 ? [] : ["trajectories", k];
    const header: Omit<Holder, "value"> = {
      label: `trajectory ${k}`,
      keys: [k, "trajectory", "extensions", NS, "record"],
      path: fieldPath(...base, "extensions", NS, "record"),
    };

    return [header, ...trajectory.steps.flatMap((step, i) => stepHolders(step, k, i, base))];
  });

  return sites.flatMap((site) => {
    const value = getInUnsafe(document, ["trajectories", ...site.keys]) as JsonValue | undefined;

    return value === undefined ? [] : [{ ...site, value }];
  });
}

// Whether a planted value came back: an object by each of its keys, with nothing beside them the pristine object
// did not hold (a count the step itself holds rejoins it on write, a key the reader never emits must not go and
// none may appear); any other value as it was.
function backAsPlanted(kept: unknown, planted: unknown, pristine: unknown): boolean {
  if (!isJsonObject(planted)) return isDeepStrictEqual(kept, planted);
  if (!isJsonObject(kept)) return false;

  const own = isJsonObject(pristine) ? Object.keys(pristine) : [];

  return (
    Object.entries(planted).every(([key, value]) => isDeepStrictEqual(kept[key], value)) &&
    Object.keys(kept).every((key) => Object.hasOwn(planted, key) || own.includes(key))
  );
}

// The census of one holder: each object of its record under each mutation, the labels of the silent ones.
function silentAt(holder: Holder, read: SessionDocument, home: string): string[] {
  return objectPaths(holder.value).flatMap((keys) =>
    RECORD_MUTATIONS.flatMap(([mutation, mutate], attempt) => {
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
        unsupportedFields(reduced, rootTrajectory(reduced), WORKSPACE, document.blobs);
      const { paths, reduced } = expectOnePass(walk, document.trajectory, label);
      const target = [...fieldKeys(holder.path), ...keys];
      if (covered(paths, target, mutation === EXTRA_KEY ? "extra" : undefined)) return [];

      // Let stand, the object is the store's own, carried as read: written with whatever else the walk named
      // dropped, the mutation comes back where it was planted.
      const scratch = `${home}/${holder.label.replaceAll(/\W/g, "_")}-${fieldPath(...keys).replaceAll(/\W/g, "_")}-${attempt}`;
      const written = writeChecked({ ...document, trajectory: reduced }, profile(), {
        home: scratch,
        workspace: WORKSPACE,
      });
      const back = readSession(written.paths[0] ?? "").trajectory;
      const site = ["trajectories", ...holder.keys, ...keys];
      const planted = getInUnsafe(document.trajectory, site);

      return backAsPlanted(getInUnsafe(back, site), planted, getInUnsafe(read.trajectory, site))
        ? []
        : [`${label} (not back as planted)`];
    }),
  );
}

test("every object of every retained record is held: a mutation is named on pass one, or comes back as planted", async () => {
  const read = readSession(FULL_SESSION);
  const holders = holdersOf(read.trajectory);
  const census = holders.reduce((sum, holder) => sum + objectPaths(holder.value).length, 0);
  const silent = await withScratch((home) =>
    holders.flatMap((holder) => silentAt(holder, read, home)),
  );

  expect(silent).toEqual([]);
  expect([holders.length, census]).toEqual([41, 342]);
}, 60_000);
