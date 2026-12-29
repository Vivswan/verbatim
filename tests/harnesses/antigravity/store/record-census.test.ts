// The retained-record census: every object a retained record of the fixture conversation holds (the header record
// with its side rows, each step's record, each action's record), under the shared three mutations, and the two
// outcomes the ruling allows: named on pass one at the object's path or above it (the schema, the wire, or the
// emptied-message rule where the step or the header would render anew), or carried back as planted (an emptied
// message where nothing surfaces in the ATIF, on a step unchanged since read). The tally is pinned, so a schema
// that opens or a rule that moves shows here.
import { expect, test } from "bun:test";
import { join } from "node:path";
import { getInUnsafe } from "@thi.ng/paths";
import type { AtifTrajectory, TrajectoryWithSteps } from "../../../../src/atif/document/records.ts";
import { VERBATIM_EXTENSION_NAMESPACE } from "../../../../src/atif/document/records.ts";
import { readTrajectory } from "../../../../src/harnesses/antigravity/session/read.ts";
import { unsupportedFields } from "../../../../src/harnesses/antigravity/session/unsupported.ts";
import { writeTrajectory } from "../../../../src/harnesses/antigravity/session/write.ts";
import { type FieldKey, fieldPath } from "../../../../src/harnesses/contract/records.ts";
import { isJsonObject, type JsonValue } from "../../../../src/shared/json.ts";
import { covered, objectPaths, RECORD_MUTATIONS, replacedAt } from "../../census/record-census.ts";
import { expectOnePass } from "../../contract/one-pass.ts";
import { fixtureDb, profileFixture, withScratch } from "../harness/shared.ts";

const EXTRA_KEY = RECORD_MUTATIONS[0]?.[0];

const WORKSPACE = "/home/user/project";
const RECORD: readonly FieldKey[] = ["extensions", VERBATIM_EXTENSION_NAMESPACE, "record"];

/** A holder of verbatim's namespace: the header, a step, or an action. */
interface Holder {
  extensions?: Record<string, JsonValue>;
}

/** A retained record of the document: the keys of its holder under the root trajectory, and its value. */
interface Retained {
  readonly owner: readonly FieldKey[];
  readonly record: JsonValue;
}

function recordOf(holder: Holder | undefined): JsonValue | undefined {
  const own = holder?.extensions?.[VERBATIM_EXTENSION_NAMESPACE];

  return isJsonObject(own) ? own.record : undefined;
}

function holderAt(root: TrajectoryWithSteps, owner: readonly FieldKey[]): Holder | undefined {
  const [, step, , action] = owner;
  if (step === undefined) return root.trajectory as Holder;
  const held = root.steps[step as number];

  return action === undefined ? (held as Holder) : (held?.actions?.[action as number] as Holder);
}

function retainedOf(root: TrajectoryWithSteps): Retained[] {
  const owners: (readonly FieldKey[])[] = [
    [],
    ...root.steps.flatMap((step, index) => [
      ["steps", index],
      ...(step.actions ?? []).map((_action, at) => ["steps", index, "actions", at]),
    ]),
  ];

  return owners.flatMap((owner) => {
    const record = recordOf(holderAt(root, owner));

    return record === undefined ? [] : [{ owner, record }];
  });
}

/** The document with the retained record at `owner` replaced by `record`, the rest shared. */
function withRecord(
  document: AtifTrajectory,
  owner: readonly FieldKey[],
  record: JsonValue,
): AtifTrajectory {
  const copy = structuredClone(document);
  const holder = holderAt(copy.trajectories[0] as TrajectoryWithSteps, owner);
  if (holder === undefined) throw new Error(`no holder at ${fieldPath(...owner)}`);
  const own = holder.extensions?.[VERBATIM_EXTENSION_NAMESPACE];
  holder.extensions = {
    ...holder.extensions,
    [VERBATIM_EXTENSION_NAMESPACE]: { ...(isJsonObject(own) ? own : {}), record },
  };

  return copy;
}

/**
 * The keys the writer restamps in every record it writes, planted or not: the conversation's identity on the
 * trajectory row and in each step's source_trajectory_step_info (the document's ids where they are UUIDs, minted
 * where not), with the step's position there (`step-identity`).
 */
const IDENTITY_KEYS = new Set(["trajectory_id", "cascade_id", "step_index"]);

// The read-back object as the census compares it to the planted one: the writer's identity keys set aside where
// the planted object had none, since every record written gets them, mutated or not.
function asPlanted(
  back: JsonValue | undefined,
  planted: JsonValue | undefined,
): JsonValue | undefined {
  if (!isJsonObject(back) || !isJsonObject(planted)) return back;

  return Object.fromEntries(
    Object.entries(back).filter(([key]) => !IDENTITY_KEYS.has(key) || key in planted),
  );
}

type Outcome = "named" | "carried";

/** One mutation's fate: named at the object or above it on pass one, or carried back as planted. */
interface Case {
  readonly session: Awaited<ReturnType<typeof readTrajectory>>;
  readonly profile: Awaited<ReturnType<typeof profileFixture>>;
  readonly owner: readonly FieldKey[];
  readonly keys: readonly FieldKey[];
  readonly mutated: JsonValue;
  readonly label: string;
  readonly home: string;
  /** The key the mutation planted, none for the two that replace the object. */
  readonly planted: FieldKey | undefined;
}

async function outcomeOf(given: Case): Promise<Outcome> {
  const { session, profile, owner, keys, mutated, label, home, planted: plantedKey } = given;
  const document = withRecord(session.trajectory, owner, mutated);
  const named = unsupportedFields(document).map((field) => field.path);
  const { reduced } = expectOnePass(unsupportedFields, document, label);
  if (covered(named, [...owner, ...RECORD, ...keys], plantedKey)) return "named";

  expect(named, label).toEqual([]);
  const out = await writeTrajectory({ ...session, trajectory: reduced }, profile, {
    home,
    workspace: WORKSPACE,
  });
  const back = (await readTrajectory(out.paths[0] as string)).trajectory;
  const backRecord = recordOf(holderAt(back.trajectories[0] as TrajectoryWithSteps, owner));
  const planted = getInUnsafe(mutated, keys) as JsonValue | undefined;
  expect([
    label,
    asPlanted(getInUnsafe(backRecord, keys) as JsonValue | undefined, planted),
  ]).toEqual([label, planted]);

  return "carried";
}

test("every object of the fixture's retained records, under the three mutations, is named on pass one or carried back as planted", async () => {
  const profile = await profileFixture();
  await withScratch(async (dir) => {
    const session = await readTrajectory(fixtureDb(dir));
    const root = session.trajectory.trajectories[0] as TrajectoryWithSteps;
    const tally: Record<Outcome, number> = { named: 0, carried: 0 };
    let count = 0;
    for (const { owner, record } of retainedOf(root)) {
      for (const keys of objectPaths(record)) {
        for (const [name, mutate] of RECORD_MUTATIONS) {
          count += 1;
          const outcome = await outcomeOf({
            session,
            profile,
            owner,
            keys,
            mutated: replacedAt(record, keys, mutate),
            label: `${fieldPath(...owner, ...RECORD, ...keys)}: ${name}`,
            home: join(dir, `written-${count}`),
            planted: name === EXTRA_KEY ? "extra" : undefined,
          });
          tally[outcome] += 1;
        }
      }
    }
    // 126 objects, three mutations each: the schema or the wire names 298 at the record, the emptied-message rule
    // 60 more (the step or the header would render anew); the 20 left sit where nothing surfaces in the ATIF, the
    // step unchanged since read, and come back as planted (13 of them the step info the writer restamps).
    expect({ count, ...tally }).toEqual({ count: 378, named: 358, carried: 20 });
  });
});
