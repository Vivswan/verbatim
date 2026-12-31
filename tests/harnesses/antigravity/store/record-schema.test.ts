// The retained record's schema is generated from the proto descriptor the reader decodes by, so it says what the
// decoder emits; pinned here: the zero enum names the wire omits are no value, the fields the plug-in's own types
// name are fields of the proto (a type the records.ts interfaces drifted from would read nothing), every record
// the reader emits for both fixtures passes, a 64-bit count stays within the wire's range, and a fault names the
// field within the record.
import { expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";
import { Result } from "effect";
import type {
  TaskDetails,
  WorkspaceEntry,
} from "../../../../src/harnesses/antigravity/harness/records.ts";
import { STEP_STATUS } from "../../../../src/harnesses/antigravity/harness/records.ts";
import { readTrajectory } from "../../../../src/harnesses/antigravity/session/read.ts";
import {
  checkRecord,
  type RecordKind,
  recordSchema,
} from "../../../../src/harnesses/antigravity/store/record-schema.ts";
import type { JsonObject } from "../../../../src/shared/json.ts";
import { isJsonObject } from "../../../../src/shared/json.ts";
import { buildFixture } from "../../../fixtures/sessions/antigravity/build.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { FIXTURES, fixtureDb, withScratch } from "../harness/shared.ts";

// The cases that build and read a fixture database run under the store cap.
setDefaultTimeout(STORE_CAP);

// The fault a value draws against a record kind's schema, or nothing when it is a record: the Result's failure side.
function faultOf(kind: RecordKind, record: unknown): string | undefined {
  const checked = checkRecord(kind, record);

  return Result.isFailure(checked) ? checked.failure : undefined;
}

const VERBATIM = "com.github.vivswan.verbatim";

/** The field names each interface of src/harnesses/antigravity/harness/records.ts gives a proto message. */
const TYPED_FIELDS: Readonly<Record<string, readonly string[]>> = {
  "gemini_coder.Step": [
    "type",
    "status",
    "metadata",
    "error",
    "step",
    "user_input",
    "planner_response",
    "generic",
    "system_message",
    "error_message",
    "checkpoint",
    "task_details",
  ],
  "gemini_coder.TaskDetails": Object.keys({
    id: true,
    log_uri: true,
  } satisfies Record<keyof TaskDetails, true>),
  "exa.cortex_pb.CortexStepMetadata": [
    "created_at",
    "completed_at",
    "source",
    "tool_call",
    "model_usage",
    "model_info",
    "source_trajectory_step_info",
  ],
  "exa.cortex_pb.CortexTrajectoryMetadata": [
    "workspaces",
    "created_at",
    "root_conversation_id",
    "workspace_uris",
    "project_id",
  ],
  "exa.cortex_pb.CortexWorkspaceMetadata": Object.keys({
    workspace_folder_absolute_uri: true,
    git_root_absolute_uri: true,
    repository: true,
    branch_name: true,
  } satisfies Record<keyof WorkspaceEntry, true>),
  "google.protobuf.Timestamp": ["seconds", "nanos"],
};

function defs(): Record<string, JsonObject> {
  return recordSchema().$defs as Record<string, JsonObject>;
}

function properties(name: string): JsonObject {
  const message = defs()[name];
  if (!isJsonObject(message) || !isJsonObject(message.properties)) {
    throw new Error(`the schema has no message ${name}`);
  }

  return message.properties;
}

// Every record of a document: the header's, each step's, and each action's (a bare result folded into its call
// has none of its own).
function recordsOf(document: Awaited<ReturnType<typeof readTrajectory>>): {
  header: unknown;
  steps: unknown[];
} {
  const [trajectory] = document.trajectory.trajectories;
  if (trajectory === undefined) throw new Error("the fixture has no trajectory");

  const recordOf = (owner: { extensions?: Record<string, unknown> }) => {
    const own = owner.extensions?.[VERBATIM];

    return isJsonObject(own) ? own.record : undefined;
  };

  return {
    header: recordOf(trajectory.trajectory),
    steps: trajectory.steps
      .flatMap((step) => [
        recordOf(step),
        ...(step.actions ?? []).map((action) => recordOf(action)),
      ])
      .filter((record) => record !== undefined),
  };
}

test("the fields the plug-in's types name are fields of the proto messages, and every enum value the schema admits is a name the wire sends", () => {
  for (const [message, fields] of Object.entries(TYPED_FIELDS)) {
    const named = Object.keys(properties(message));
    expect(
      fields.filter((field) => !named.includes(field)),
      message,
    ).toEqual([]);
  }
  const zeros = Object.values(defs()).flatMap((message) =>
    Object.entries(isJsonObject(message.properties) ? message.properties : {}).flatMap(
      ([field, node]) =>
        isJsonObject(node) && Array.isArray(node.enum)
          ? node.enum.filter((name) => String(name).endsWith("_UNSPECIFIED")).map(() => field)
          : [],
    ),
  );
  expect(zeros).toEqual([]);
  expect(properties("gemini_coder.Step").status).toEqual({
    type: "string",
    enum: expect.arrayContaining(Object.values(STEP_STATUS)),
  });
});

test("every record the reader emits for both fixtures passes the schema, and a fault names the field within the record", async () => {
  await withScratch(async (dir) => {
    const shapes = join(dir, "shapes.db");
    buildFixture(join(FIXTURES, "conversation-shapes.json"), shapes);
    for (const path of [fixtureDb(dir), shapes]) {
      const { header, steps } = recordsOf(await readTrajectory(path));
      expect(faultOf("header", header), path).toBeUndefined();
      expect(steps.length, path).toBeGreaterThan(0);
      for (const record of steps) expect(faultOf("step", record), path).toBeUndefined();
    }
    const { header, steps } = recordsOf(await readTrajectory(shapes));
    const record = structuredClone(steps[0]) as Record<string, Record<string, unknown>>;
    (record.payload as Record<string, unknown>).status = "CORTEX_STEP_STATUS_UNSPECIFIED";
    expect(faultOf("step", record)).toBe(
      "record/payload/status: must be equal to one of the allowed values",
    );
    (record.payload as Record<string, unknown>).status = "CORTEX_STEP_STATUS_DONE";
    (record.columns as Record<string, unknown>).idx = -0;
    expect(faultOf("step", record)).toBe(
      "record/columns/idx: is no number the store gives back as given",
    );
    const head = structuredClone(header) as Record<string, Record<string, unknown>>;
    (head.metadata as Record<string, unknown>).bogus = 1;
    expect(faultOf("header", head)).toBe(
      "record/metadata/bogus: must NOT have additional properties",
    );
    expect(faultOf("step", "nope")).toBe("record: must be object");
  });
});

test("a 64-bit count is held to the wire's range: the last value in range passes, the first past it names the field", async () => {
  await withScratch(async (dir) => {
    const { header, steps } = recordsOf(await readTrajectory(fixtureDb(dir)));
    const head = structuredClone(header) as Record<string, Record<string, unknown>>;
    const stamp = (head.metadata as Record<string, unknown>).created_at as Record<string, unknown>;
    stamp.seconds = "9223372036854775807";
    expect(faultOf("header", head)).toBeUndefined();
    stamp.seconds = "-9223372036854775808";
    expect(faultOf("header", head)).toBeUndefined();
    stamp.seconds = "9223372036854775808";
    expect(faultOf("header", head)).toBe(
      'record/metadata/created_at/seconds: must match format "int64"',
    );
    stamp.seconds = "-9223372036854775809";
    expect(faultOf("header", head)).toBe(
      'record/metadata/created_at/seconds: must match format "int64"',
    );
    // A negative zero is no value of a 64-bit integer, so the schema refuses it, not the wire behind it.
    stamp.seconds = "-0";
    expect(faultOf("header", head)).toBe(
      'record/metadata/created_at/seconds: must match pattern "^(0|-?[1-9][0-9]*)$"',
    );

    const counted = steps.find((record) => {
      const payload = (record as Record<string, unknown>).payload;

      return (
        isJsonObject(payload) && isJsonObject(payload.metadata) && "model_usage" in payload.metadata
      );
    });
    const record = structuredClone(counted) as Record<string, Record<string, unknown>>;
    const payload = record.payload as Record<string, unknown>;
    const usage = (payload.metadata as Record<string, unknown>).model_usage as Record<
      string,
      unknown
    >;
    usage.input_tokens = "18446744073709551615";
    expect(faultOf("step", record)).toBeUndefined();
    usage.input_tokens = "18446744073709551616";
    expect(faultOf("step", record)).toBe(
      'record/payload/metadata/model_usage/input_tokens: must match format "uint64"',
    );
    usage.input_tokens = "-1";
    expect(faultOf("step", record)).toBe(
      'record/payload/metadata/model_usage/input_tokens: must match pattern "^(0|[1-9][0-9]*)$"',
    );
  });
});
