// The retained-record census: every object kind the reader's contract declares (the interfaces of records.ts,
// listed below by their keys under the record root), each reached by an object of the fixture conversations or by
// a hand-authored instance planted where the fixtures lack one, under the shared three mutations, and the two
// outcomes the ruling allows: named on pass one at the object's path or above it (the schema, the wire, or the
// emptied-message rule where the step or the header would render anew), or carried back as planted (an emptied
// message where nothing surfaces in the ATIF, on a step unchanged since read). The schema itself, built from the
// proto, declares 877 object nodes (agy's whole closure of 819 messages, the two records the schema adds, and
// the row, table and map objects), copied as read under its shape and never dereferenced; no proto message has a
// required field, so each is valid empty, while the record, row and table wrappers the schema adds require
// theirs. The census is of the 41 kinds the reader or writer dereferences (31 under a step record, 10 under the
// header's), all reached.
// The tally is pinned, so a schema that opens or a rule that moves shows here.
import { expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";
import { getInUnsafe } from "@thi.ng/paths";
import type { AtifTrajectory, TrajectoryWithSteps } from "../../../../src/atif/document/records.ts";
import { VERBATIM_EXTENSION_NAMESPACE } from "../../../../src/atif/document/records.ts";
import { readTrajectory } from "../../../../src/harnesses/antigravity/session/read.ts";
import { unsupportedFields } from "../../../../src/harnesses/antigravity/session/unsupported.ts";
import { writeTrajectory } from "../../../../src/harnesses/antigravity/session/write.ts";
import { type FieldKey, fieldPath } from "../../../../src/harnesses/contract/paths.ts";
import type { Profile } from "../../../../src/profile/store/records.ts";
import { isJsonObject, type JsonObject, type JsonValue } from "../../../../src/shared/json.ts";
import { buildFixture } from "../../../fixtures/sessions/antigravity/build.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { covered, objectPaths, RECORD_MUTATIONS, replacedAt } from "../../census/record-census.ts";
import { expectOnePass } from "../../contract/one-pass.ts";
import { FIXTURES, fixtureDb, profileFixture, withScratch } from "../harness/shared.ts";

// Every case builds and reads a fixture database, so the file runs under the store cap.
setDefaultTimeout(STORE_CAP);

/** The property an unknown-key mutation plants on `object`, none for the mutations that replace it. */
function plantedBy(
  mutate: (object: Record<string, JsonValue>) => JsonValue,
  object: JsonValue | undefined,
): FieldKey | undefined {
  if (!isJsonObject(object)) return undefined;
  const result = mutate(object);
  if (!isJsonObject(result)) return undefined;

  return Object.keys(result).find((key) => !Object.hasOwn(object, key));
}

const WORKSPACE = "/home/user/project";
const RECORD: readonly FieldKey[] = ["extensions", VERBATIM_EXTENSION_NAMESPACE, "record"];
const SHAPES = join(FIXTURES, "conversation-shapes.json");

/**
 * The object kinds the reader's contract declares, by their keys under the record root (a list's elements as `[]`):
 * the step record's from StoredStep down, the header record's from Conversation less its steps; the census must
 * reach every one.
 */
const READER_OBJECTS: Readonly<Record<"step" | "header", readonly string[]>> = {
  step: [
    "",
    "columns",
    "payload",
    "payload.metadata",
    "payload.metadata.created_at",
    "payload.metadata.completed_at",
    "payload.metadata.tool_call",
    "payload.metadata.model_usage",
    "payload.metadata.model_info",
    "payload.metadata.source_trajectory_step_info",
    "payload.error",
    "payload.user_input",
    "payload.user_input.items[]",
    "payload.user_input.media[]",
    "payload.user_input.artifact_comments[]",
    "payload.user_input.file_diff_comments[]",
    "payload.user_input.file_comments[]",
    "payload.user_input.user_config",
    "payload.user_input.last_user_config",
    "payload.planner_response",
    "payload.planner_response.tool_calls[]",
    "payload.generic",
    "payload.generic.args",
    "payload.generic.result",
    "payload.system_message",
    "payload.error_message",
    "payload.error_message.error",
    "payload.checkpoint",
    "payload.checkpoint.captured_user_requests[]",
    "payload.checkpoint.captured_user_requests[].media[]",
    "payload.task_details",
  ],
  header: [
    "",
    "trajectory",
    "metadata",
    "metadata.created_at",
    "metadata.workspaces[]",
    "tables",
    "tables.gen_metadata[]",
    "tables.executor_metadata[]",
    "tables.parent_references[]",
    "tables.battle_mode_infos[]",
  ],
};

/**
 * Hand-authored instances of the kinds no fixture holds, planted on the fixture conversation's records before the
 * census: a workspace entry (its folder URI the placement's, which the writer restamps), the three side tables the
 * fixtures leave empty, a model_info on the model's first step (ModelInfo's max_tokens, an int32), the background
 * task a command's result step keeps on the first call's result, and the last configuration a user step compares
 * its own with on the first user step (the same as its own, the pair agy writes a conversation's later steps with).
 */
const PLANTED_HEADER: JsonObject = {
  metadata: { workspaces: [{ workspace_folder_absolute_uri: "file:///home/user/project" }] },
  tables: {
    executor_metadata: [{ idx: 0, data: "AA==" }],
    parent_references: [{ idx: 0, data: "AQ==" }],
    battle_mode_infos: [{ idx: 0, data: "Ag==" }],
  },
};
const PLANTED_MODEL_INFO: JsonObject = { max_tokens: 4096 };
const PLANTED_LAST_CONFIG: JsonObject = {
  planner_config: { plan_model: "MODEL_PLACEHOLDER_M341" },
};
const PLANTED_TASK_DETAILS: JsonObject = {
  id: "c0c0c0c0-c0c0-4c0c-8c0c-c0c0c0c0c0c0/task-2",
  log_uri:
    "file:///home/user/.gemini/antigravity-cli/brain/c0c0c0c0-c0c0-4c0c-8c0c-c0c0c0c0c0c0/.system_generated/tasks/task-2.log",
};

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
 * where not), with the step's position there (`step-identity`), and the first workspace entry's folder URI, the
 * first workspace URI's twin (`header-fields`).
 */
const IDENTITY_KEYS = new Set([
  "trajectory_id",
  "cascade_id",
  "step_index",
  "workspace_folder_absolute_uri",
]);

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
  readonly profile: Profile;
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
  // The planted key is a property the mutation put on the object, so a refusal of it alone counts as named.
  const object = getInUnsafe(mutated, keys) as JsonValue | undefined;
  const own =
    plantedKey === undefined || (isJsonObject(object) && Object.hasOwn(object, plantedKey));
  expect([label, own]).toEqual([label, true]);
  if (covered(named, [...owner, ...RECORD, ...keys], plantedKey)) return "named";

  expect(named, label).toEqual([]);
  const out = await writeTrajectory({ ...session, trajectory: reduced }, profile, {
    home,
    osHome: home,
    workspace: WORKSPACE,
    tree: WORKSPACE,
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

/** The kind a censused object is, by its keys under the record root, a list's elements as `[]`. */
function kindOf(keys: readonly FieldKey[]): string {
  const parts: string[] = [];
  for (const key of keys) {
    if (typeof key === "number") parts[parts.length - 1] = `${parts.at(-1) ?? ""}[]`;
    else parts.push(key);
  }

  return parts.join(".");
}

/** The fixture conversation with the hand-authored instances planted on its header record, its first user step, its first model step and that step's first result. */
function planted(document: AtifTrajectory): AtifTrajectory {
  const root = document.trajectories[0] as TrajectoryWithSteps;
  const header = recordOf(root.trajectory as Holder);
  const user = recordOf(root.steps[0] as Holder);
  const step = recordOf(root.steps[1] as Holder);
  const result = recordOf(root.steps[1]?.actions?.[0] as Holder);
  if (
    !isJsonObject(header) ||
    !isJsonObject(user) ||
    !isJsonObject(step) ||
    !isJsonObject(result)
  ) {
    throw new Error("the fixture has no records");
  }
  const userPayload = isJsonObject(user.payload) ? user.payload : {};
  const userInput = isJsonObject(userPayload.user_input) ? userPayload.user_input : {};
  const metadata = isJsonObject(header.metadata) ? header.metadata : {};
  const tables = isJsonObject(header.tables) ? header.tables : {};
  const stepMetadata =
    isJsonObject(step.payload) && isJsonObject(step.payload.metadata) ? step.payload.metadata : {};
  const withHeader = withRecord(document, [], {
    ...header,
    metadata: { ...metadata, ...(PLANTED_HEADER.metadata as JsonObject) },
    tables: { ...tables, ...(PLANTED_HEADER.tables as JsonObject) },
  });

  const withUser = withRecord(withHeader, ["steps", 0], {
    ...user,
    payload: {
      ...userPayload,
      user_input: { ...userInput, last_user_config: PLANTED_LAST_CONFIG },
    },
  });
  const withStep = withRecord(withUser, ["steps", 1], {
    ...step,
    payload: {
      ...(step.payload as JsonObject),
      metadata: { ...stepMetadata, model_info: PLANTED_MODEL_INFO },
    },
  });

  return withRecord(withStep, ["steps", 1, "actions", 0], {
    ...result,
    payload: { ...(result.payload as JsonObject), task_details: PLANTED_TASK_DETAILS },
  });
}

/** One planting: a record's object under one mutation, with the session it sits in. */
interface Planting {
  readonly session: Awaited<ReturnType<typeof readTrajectory>>;
  readonly owner: readonly FieldKey[];
  readonly keys: readonly FieldKey[];
  readonly record: JsonValue;
  readonly name: string;
  readonly mutate: (object: Record<string, JsonValue>) => JsonValue;
}

function plantingsOf(session: Awaited<ReturnType<typeof readTrajectory>>): Planting[] {
  const root = session.trajectory.trajectories[0] as TrajectoryWithSteps;

  return retainedOf(root).flatMap(({ owner, record }) =>
    objectPaths(record).flatMap((keys) =>
      RECORD_MUTATIONS.map(([name, mutate]) => ({ session, owner, keys, record, name, mutate })),
    ),
  );
}

test("every object kind the reader's contract declares is censused, each object under the three mutations named on pass one or carried back as planted", async () => {
  const profile = profileFixture();
  await withScratch(async (dir) => {
    const conversation = await readTrajectory(fixtureDb(dir));
    const shapesDb = join(dir, "shapes.db");
    buildFixture(SHAPES, shapesDb);
    const plantings = [
      ...plantingsOf({ ...conversation, trajectory: planted(conversation.trajectory) }),
      ...plantingsOf(await readTrajectory(shapesDb)),
    ];
    const tally: Record<Outcome, number> = { named: 0, carried: 0 };
    const reached: Record<"step" | "header", Set<string>> = { step: new Set(), header: new Set() };
    for (const [index, { session, owner, keys, record, name, mutate }] of plantings.entries()) {
      reached[owner.length === 0 ? "header" : "step"].add(kindOf(keys));
      const outcome = await outcomeOf({
        session,
        profile,
        owner,
        keys,
        mutated: replacedAt(record, keys, mutate),
        label: `${fieldPath(...owner, ...RECORD, ...keys)}: ${name}`,
        home: join(dir, `written-${index}`),
        planted: plantedBy(mutate, getInUnsafe(record, keys) as JsonValue | undefined),
      });
      tally[outcome] += 1;
    }
    // Every declared kind reached, by a fixture's object or a planted one.
    for (const kind of ["step", "header"] as const) {
      const missing = READER_OBJECTS[kind].filter((object) => !reached[kind].has(object));
      expect([kind, missing]).toEqual([kind, []]);
    }
    // 228 objects over both fixtures and the planted instances, three mutations each: the schema, the wire, and
    // the emptied-message rule name 634 at the record; 50 come back as planted, emptied messages where nothing
    // surfaces in the ATIF on a step or header unchanged since read, the restamped step info, the workspace entry,
    // the two media objects and the three comment lists among them.
    expect({ count: plantings.length, ...tally }).toEqual({ count: 684, named: 634, carried: 50 });
  });
});

// The header's harness mark under the same three mutations: a key past the reader's own is named by its path, the
// name and version kept; an emptied mark (its keys missing) and a non-object mark go whole.
test.each(RECORD_MUTATIONS)(
  "the header's harness mark with %s is named on pass one",
  (name, mutate) => {
    return withScratch(async (dir) => {
      const session = await readTrajectory(fixtureDb(dir));
      const document = structuredClone(session.trajectory);
      const header = (document.trajectories[0] as TrajectoryWithSteps).trajectory as Holder;
      const own = header.extensions?.[VERBATIM_EXTENSION_NAMESPACE];
      if (!isJsonObject(own) || !isJsonObject(own.harness))
        throw new Error("the fixture has no harness mark");
      const keys = ["extensions", VERBATIM_EXTENSION_NAMESPACE, "harness"];
      const mutated = mutate(own.harness);
      // The key the mutation planted, none for the two that replace the mark.
      const planted =
        isJsonObject(mutated) && !Object.hasOwn(own.harness, "extra") && "extra" in mutated
          ? "extra"
          : undefined;
      header.extensions = {
        ...header.extensions,
        [VERBATIM_EXTENSION_NAMESPACE]: { ...own, harness: mutated },
      };
      const named = unsupportedFields(document).map((field) => field.path);
      expect([name, covered(named, keys, planted), named]).toEqual([name, true, named]);
      expectOnePass(unsupportedFields, document, `harness ${name}`);
    });
  },
);
