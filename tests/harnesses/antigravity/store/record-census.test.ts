// The retained-record census: every object kind the reader's contract declares (the interfaces of records.ts,
// listed below by their keys under the record root), each reached by an object of the fixture conversations or by
// a hand-authored instance planted where the fixtures lack one, under the shared three mutations.
//
// The two outcomes the ruling allows: named on pass one at the object's path or above it (the schema, the wire, or
// the emptied-message rule where the step or the header would render anew), or carried back as planted (an emptied
// message where nothing surfaces in the ATIF, on a step unchanged since read).
//
// The schema itself, built from the proto, declares 877 object nodes (agy's whole closure of 819 messages, the two
// records the schema adds, and the row, table and map objects), copied as read under its shape and never
// dereferenced. No proto message has a required field, so each is valid empty, while the record, row and table
// wrappers the schema adds require theirs.
//
// The census is of the 43 kinds the reader or writer dereferences (33 under a step record, 10 under the header's),
// all reached.
import { expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";
import type { AtifTrajectory, TrajectoryWithSteps } from "../../../../src/atif/document/records.ts";
import { VERBATIM_EXTENSION_NAMESPACE } from "../../../../src/atif/document/records.ts";
import { readTrajectory } from "../../../../src/harnesses/antigravity/session/read.ts";
import { writeTrajectory } from "../../../../src/harnesses/antigravity/session/write.ts";
import { unsupportedFields } from "../../../../src/harnesses/antigravity/walk/walk.ts";
import type { SessionDocument } from "../../../../src/harnesses/contract/records/records.ts";
import { documentKeys, rootIndex } from "../../../../src/harnesses/contract/walk/paths.ts";
import type { Profile } from "../../../../src/profile/store/records.ts";
import {
  type FieldKey,
  fieldPath,
  isJsonObject,
  type JsonObject,
  type JsonValue,
} from "../../../../src/shared/json.ts";
import { buildFixture } from "../../../fixtures/sessions/antigravity/build.ts";
import { expectOnePass } from "../../../helpers/contract/one-pass.ts";
import { placedAt } from "../../../helpers/contract/placement.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { covered, objectEntries, RECORD_MUTATIONS } from "../../census/record-census.ts";
import { at, planted } from "../../census/record-contract.ts";
import { FIXTURES, fixtureDb, profileFixture, withScratch } from "../harness/shared.ts";

// Every case builds and reads a fixture database, so the file runs under the store cap.
setDefaultTimeout(STORE_CAP);

// The one mutation that plants a key, by its name in the shared list, and the key it plants.
const EXTRA_KEY = RECORD_MUTATIONS[0]?.[0];
const PLANTED_KEY = "extra";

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
    "payload.generic.result.media[]",
    "payload.generic.result.media[].intrinsic_metadata",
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
 * task a command's result step keeps on the first call's result with an image the result carries, and the last configuration a user step compares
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
// An image a result step carries, as agy stores one read under a catalog id (GAPS `media`), planted on the first
// call's result beside its task details.
const PLANTED_MEDIA: JsonObject[] = [
  {
    mime_type: "image/png",
    display_name: "pic.png",
    source_uri: "file:///home/user/project/pic.png",
    uri: "/home/user/.gemini/antigravity-cli/brain/c0c0c0c0-c0c0-4c0c-8c0c-c0c0c0c0c0c0/.tempmediaStorage/media_1.png",
    media_resolution: "MEDIA_RESOLUTION_HIGH",
    intrinsic_metadata: { size_bytes: "70", width_px: 1, height_px: 1 },
  },
];
const PLANTED_TASK_DETAILS: JsonObject = {
  id: "c0c0c0c0-c0c0-4c0c-8c0c-c0c0c0c0c0c0/task-2",
  log_uri:
    "file:///home/user/.gemini/antigravity-cli/brain/c0c0c0c0-c0c0-4c0c-8c0c-c0c0c0c0c0c0/.system_generated/tasks/task-2.log",
};

/** A retained record of the document: the grammar's keys of its holder under the root trajectory (the header's bare), and its value. */
interface Retained {
  readonly owner: readonly FieldKey[];
  readonly record: JsonValue;
}

/** The document keys of the retained record at `owner`. */
function recordKeys(document: AtifTrajectory, owner: readonly FieldKey[]): FieldKey[] {
  return documentKeys(document, fieldPath(...owner, ...RECORD));
}

function retainedOf(session: SessionDocument): Retained[] {
  const document = session.trajectory;
  const root = document.trajectories[rootIndex(document)] as TrajectoryWithSteps;
  const owners: (readonly FieldKey[])[] = [
    [],
    ...root.steps.flatMap((step, index) => [
      ["steps", index],
      ...(step.actions ?? []).map((_action, at) => ["steps", index, "actions", at]),
    ]),
  ];

  return owners.flatMap((owner) => {
    const record = at(session, recordKeys(document, owner)) as JsonValue | undefined;

    return record === undefined ? [] : [{ owner, record }];
  });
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

/** One mutation's fate: named at the object or above it on pass one, or carried back as planted. */
interface Case {
  readonly session: SessionDocument;
  readonly profile: Profile;
  /** The grammar's keys of the record's holder under the root trajectory. */
  readonly owner: readonly FieldKey[];
  /** The keys of the mutated object under the record. */
  readonly keys: readonly FieldKey[];
  /** The mutation's result, planted in the object's place. */
  readonly mutated: JsonValue;
  readonly label: string;
  readonly home: string;
  /** The key the mutation planted, none for the two that replace the object. */
  readonly planted: FieldKey | undefined;
}

async function expectNamedOrCarried(given: Case): Promise<void> {
  const { session, profile, owner, keys, mutated, label, home, planted: plantedKey } = given;
  const document = planted(session, [...recordKeys(session.trajectory, owner), ...keys], mutated);
  const { paths: named, reduced } = expectOnePass(unsupportedFields, document.trajectory, label);
  // The planted key is a property the mutation put on the object, so a refusal of it alone counts as named.
  const own =
    plantedKey === undefined || (isJsonObject(mutated) && Object.hasOwn(mutated, plantedKey));
  expect([label, own]).toEqual([label, true]);
  if (covered(named, [...owner, ...RECORD, ...keys], plantedKey)) return;

  expect(named, label).toEqual([]);
  const out = await writeTrajectory(
    { ...session, trajectory: reduced },
    profile,
    placedAt(home, WORKSPACE),
  );
  const back = await readTrajectory(out.paths[0] as string);
  const carried = at(back, [...recordKeys(back.trajectory, owner), ...keys]) as
    | JsonValue
    | undefined;
  expect([label, asPlanted(carried, mutated)]).toEqual([label, mutated]);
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
function withInstances(session: SessionDocument): SessionDocument {
  const keys = {
    header: recordKeys(session.trajectory, []),
    user: recordKeys(session.trajectory, ["steps", 0]),
    step: recordKeys(session.trajectory, ["steps", 1]),
    result: recordKeys(session.trajectory, ["steps", 1, "actions", 0]),
  };
  const header = at(session, keys.header);
  const user = at(session, keys.user);
  const step = at(session, keys.step);
  const result = at(session, keys.result);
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
  const withHeader = planted(session, keys.header, {
    ...header,
    metadata: { ...metadata, ...(PLANTED_HEADER.metadata as JsonObject) },
    tables: { ...tables, ...(PLANTED_HEADER.tables as JsonObject) },
  });

  const withUser = planted(withHeader, keys.user, {
    ...user,
    payload: {
      ...userPayload,
      user_input: { ...userInput, last_user_config: PLANTED_LAST_CONFIG },
    },
  });
  const withStep = planted(withUser, keys.step, {
    ...step,
    payload: {
      ...(step.payload as JsonObject),
      metadata: { ...stepMetadata, model_info: PLANTED_MODEL_INFO },
    },
  });

  const resultPayload = isJsonObject(result.payload) ? result.payload : {};
  const generic = isJsonObject(resultPayload.generic) ? resultPayload.generic : {};
  const outcome = isJsonObject(generic.result) ? generic.result : {};

  return planted(withStep, keys.result, {
    ...result,
    payload: {
      ...resultPayload,
      task_details: PLANTED_TASK_DETAILS,
      generic: { ...generic, result: { ...outcome, media: PLANTED_MEDIA } },
    },
  });
}

/** One planting: a record's object under one mutation, with the session it sits in. */
interface Planting {
  readonly session: SessionDocument;
  readonly owner: readonly FieldKey[];
  readonly keys: readonly FieldKey[];
  readonly object: Record<string, JsonValue>;
  readonly name: string;
  readonly mutate: (object: Record<string, JsonValue>) => JsonValue;
}

function plantingsOf(session: SessionDocument): Planting[] {
  return retainedOf(session).flatMap(({ owner, record }) =>
    objectEntries(record).flatMap(({ keys, object }) =>
      RECORD_MUTATIONS.map(([name, mutate]) => ({ session, owner, keys, object, name, mutate })),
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
      ...plantingsOf(withInstances(conversation)),
      ...plantingsOf(await readTrajectory(shapesDb)),
    ];
    const reached: Record<"step" | "header", Set<string>> = { step: new Set(), header: new Set() };
    for (const [index, { session, owner, keys, object, name, mutate }] of plantings.entries()) {
      reached[owner.length === 0 ? "header" : "step"].add(kindOf(keys));
      await expectNamedOrCarried({
        session,
        profile,
        owner,
        keys,
        mutated: mutate(object),
        label: `${fieldPath(...owner, ...RECORD, ...keys)}: ${name}`,
        home: join(dir, `written-${index}`),
        planted: name === EXTRA_KEY ? PLANTED_KEY : undefined,
      });
    }
    // Every declared kind reached, by a fixture's object or a planted one.
    for (const kind of ["step", "header"] as const) {
      const missing = READER_OBJECTS[kind].filter((object) => !reached[kind].has(object));
      expect([kind, missing]).toEqual([kind, []]);
    }
  });
});

// The header's harness mark under the same three mutations: a key past the reader's own is named by its path, the
// name and version kept; an emptied mark (its keys missing) and a non-object mark go whole.
test.each(RECORD_MUTATIONS)(
  "the header's harness mark with %s is named on pass one",
  (name, mutate) => {
    return withScratch(async (dir) => {
      const session = await readTrajectory(fixtureDb(dir));
      const keys = ["extensions", VERBATIM_EXTENSION_NAMESPACE, "harness"];
      const site = documentKeys(session.trajectory, fieldPath(...keys));
      const mark = at(session, site);
      if (!isJsonObject(mark)) throw new Error("the fixture has no harness mark");
      // The key the mutation planted, none for the two that replace the mark.
      const plantedKey = name === EXTRA_KEY ? PLANTED_KEY : undefined;
      const { trajectory } = planted(session, site, mutate(mark));
      const named = unsupportedFields(trajectory).map((field) => field.path);
      expect([name, covered(named, keys, plantedKey), named]).toEqual([name, true, named]);
      expectOnePass(unsupportedFields, trajectory, `harness ${name}`);
    });
  },
);
