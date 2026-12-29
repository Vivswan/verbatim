// The retained-record census: every object a retained record of the fixtures holds (the rollout record, each
// step's, each part's and each call's, and every object beneath them, lists walked by element), three mutations
// at each that no reader gives back as given, and the one question of the walk's first pass: a mutation is named
// by the object's path or one above it (an extra key by its own path too), else it must come back on read as
// given, since a kept item and its elements, a context line's payload, the session_meta payload, and the opaque
// objects inside them (a sandbox policy, a world state, a passthrough, a retained source) are carried as read.
// Anything else is a silent drop. One pass at every mutation.
import { expect, test } from "bun:test";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { getInUnsafe, setInUnsafe } from "@thi.ng/paths";
import { rootTrajectory } from "../../../../src/atif/document/model.ts";
import type { AtifTrajectory } from "../../../../src/atif/document/records.ts";
import { VERBATIM_EXTENSION_NAMESPACE } from "../../../../src/atif/document/records.ts";
import { read } from "../../../../src/harnesses/codex/session/read.ts";
import { unsupportedFields } from "../../../../src/harnesses/codex/session/unsupported.ts";
import { isKeptRecord } from "../../../../src/harnesses/codex/session/util.ts";
import {
  type FieldKey,
  fieldKeys,
  fieldPath,
  type SessionDocument,
} from "../../../../src/harnesses/contract/records.ts";
import { isJsonObject, type JsonValue } from "../../../../src/shared/json.ts";
import { covered, objectPaths, RECORD_MUTATIONS, replacedAt } from "../../census/record-census.ts";
import { expectOnePass } from "../../contract/one-pass.ts";
import { FIXTURES, stepsOf, withHome, writeInto } from "../harness/fixtures.ts";

const NS = VERBATIM_EXTENSION_NAMESPACE;
const EXTRA_KEY = RECORD_MUTATIONS[0]?.[0];

/** One retained record of a fixture: where it sits under the document's trajectory, as keys and as the grammar spells it. */
interface Holder {
  readonly label: string;
  readonly keys: readonly FieldKey[];
  readonly path: string;
  readonly value: JsonValue;
}

// The index of the root's rollout record in a document's extension records.
function keptRecordIndex(trajectory: AtifTrajectory): number {
  const id = rootTrajectory(trajectory).trajectory_id;

  return trajectory.extensions.findIndex((record) => isKeptRecord(record, id));
}

// Every retained record the reader emits, with its value: the rollout record, and each step's record, its parts'
// (an output part keeps none), and its calls'.
function holdersOf(document: SessionDocument): Holder[] {
  const kept = keptRecordIndex(document.trajectory);
  const sites: Omit<Holder, "value">[] = [
    {
      label: "rollout record",
      keys: ["extensions", kept, "extension", "data"],
      path: fieldPath("extensions", kept, "extension", "data"),
    },
  ];
  const at = (label: string, keys: readonly FieldKey[]): Omit<Holder, "value"> => ({
    label,
    keys: ["trajectories", 0, "steps", ...keys, "extensions", NS],
    path: fieldPath("steps", ...keys, "extensions", NS),
  });
  for (const [i, step] of stepsOf(document).entries()) {
    sites.push(at(`step ${i}`, [i]));
    for (const j of (step.content ?? []).keys())
      sites.push(at(`part ${i}.${j}`, [i, "content", j]));
    for (const a of (step.actions ?? []).keys())
      sites.push(at(`call ${i}.${a}`, [i, "actions", a]));
  }

  return sites.flatMap((site) => {
    const value = getInUnsafe(document.trajectory, site.keys) as JsonValue | undefined;

    return value === undefined ? [] : [{ ...site, value }];
  });
}

/** The keys of an item line's metadata, and of a history metadata entry, the final pass settles, whatever they said. */
const SETTLED_HISTORY_KEYS = ["history_sequence", "sampled_through_sequence", "client_authored"];

// A value as the read back shows it, less the keys the writer settles there: an item line's and a history
// metadata entry's sequence numbers and authorship are the final pass's (numberHistory), not their own.
function unsettled(value: unknown, keys: readonly FieldKey[]): unknown {
  const metadata =
    keys.includes("replacement_history_metadata") ||
    (keys.at(-1) === "metadata" && keys.includes("line"));
  if (!metadata || !isJsonObject(value)) return value;

  return Object.fromEntries(
    Object.entries(value).filter(([key]) => !SETTLED_HISTORY_KEYS.includes(key)),
  );
}

// The holder's keys on the document read back: the rollout record at the index the reading gives it.
function keysOnReadBack(holder: Holder, back: SessionDocument): readonly FieldKey[] {
  return holder.keys[0] === "extensions"
    ? [holder.keys[0], keptRecordIndex(back.trajectory), ...holder.keys.slice(2)]
    : holder.keys;
}

// One mutation at one object of a holder's record: the label of a silent one, else nothing.
async function silentOne(
  holder: Holder,
  given: SessionDocument,
  home: string,
  keys: readonly FieldKey[],
  attempt: number,
): Promise<string | undefined> {
  const [mutation, mutate] = RECORD_MUTATIONS[attempt] as (typeof RECORD_MUTATIONS)[number];
  const label = `${holder.label} ${fieldPath(...keys) || "(record)"}: ${mutation}`;
  const value = replacedAt(holder.value, keys, mutate);
  const document: SessionDocument = {
    ...given,
    trajectory: setInUnsafe(given.trajectory, holder.keys, value) as AtifTrajectory,
  };
  const { paths } = expectOnePass(
    (reduced) => unsupportedFields(reduced, document.blobs),
    document.trajectory,
    label,
  );
  const target = [...fieldKeys(holder.path), ...keys];
  if (covered(paths, target, mutation === EXTRA_KEY ? "extra" : undefined)) return undefined;
  // The compaction's history is the steps' (GAPS compaction-retention): a kept history the steps no longer give
  // is rewritten from them, so a key planted inside it is not carried, and the walk cannot tell one from the
  // history the steps give without the writer's own build.
  if (mutation === EXTRA_KEY && keys.includes("replacement_history")) return undefined;

  // Let stand, the value is the reader's to carry: it comes back where it was, as given.
  const scratch = join(
    home,
    `${holder.label}-${fieldPath(...keys)}-${attempt}`.replaceAll(/\W/g, "_"),
  );
  const written = await writeInto(scratch, document);
  const back = await read(written.path);
  const at = [...keysOnReadBack(holder, back), ...keys];
  const carried =
    mutation === EXTRA_KEY
      ? getInUnsafe(back.trajectory, [...at, "extra"]) === 1
      : isDeepStrictEqual(unsettled(getInUnsafe(back.trajectory, at), keys), mutate({}));

  return carried ? undefined : `${label} (not as given on read back)`;
}

// The census of one holder: each object of its record under each mutation, the labels of the silent ones.
async function silentAt(holder: Holder, given: SessionDocument, home: string): Promise<string[]> {
  const silent: string[] = [];
  for (const keys of objectPaths(holder.value)) {
    for (const attempt of RECORD_MUTATIONS.keys()) {
      const label = await silentOne(holder, given, home, keys, attempt);
      if (label !== undefined) silent.push(label);
    }
  }

  return silent;
}

// The fixtures whose retained records between them hold every record shape, with the holders and the objects each
// census walks: a text turn (a usage record), tool calls (calls and their outputs), a reasoning item with a
// custom call and an image, and a compaction (the compacted line, its history and its usage record).
const ROLLOUTS: readonly (readonly [rollout: string, holders: number, objects: number])[] = [
  ["text-turn.jsonl", 13, 92],
  ["tool-calls.jsonl", 21, 148],
  ["reasoning-and-custom-tool.jsonl", 17, 92],
  ["compaction.jsonl", 18, 116],
];

test.each(ROLLOUTS)(
  "%s: every object of every retained record is held: a mutation is named on pass one, or it comes back as given",
  async (rollout, holderCount, objectCount) => {
    const document = await read(join(FIXTURES, rollout));
    const holders = holdersOf(document);
    const census = holders.reduce((sum, holder) => sum + objectPaths(holder.value).length, 0);
    const silent = await withHome(async (home) => {
      const found: string[] = [];
      for (const holder of holders) found.push(...(await silentAt(holder, document, home)));

      return found;
    });

    expect(silent).toEqual([]);
    expect([holders.length, census]).toEqual([holderCount, objectCount]);
  },
);
