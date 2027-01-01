// The JSON descriptor is the only description of agy's store, so a rebuild from a moved pin or an edited entry
// would change what every step encodes to, silently. These pin the wire bytes of each step kind the plug-in writes
// against the field numbers two independent recoveries agree on, through the codec alone, and the limits of the
// proto behind what the fidelity suite loses (the `suite` row of GAPS.md), so a rebuild that gains a field for one
// of them fails here and reopens the row.
import { expect, setDefaultTimeout, test } from "bun:test";
import protobuf from "protobufjs";
import descriptor from "../../../../src/harnesses/antigravity/store/descriptor.json" with {
  type: "json",
};
import {
  enumNumber,
  protoRoot,
  STEP,
  STEP_METADATA,
} from "../../../../src/harnesses/antigravity/store/schema.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { atifFields } from "../../census/atif-schema.ts";

setDefaultTimeout(STORE_CAP);

// The messages the `suite` row's limits sit on, and the ATIF path prefix of a compaction's keys.
const ERROR_DETAILS = "exa.cortex_pb.CortexErrorDetails";
const CHECKPOINT = "exa.cortex_pb.CortexStepCheckpoint";
const TRAJECTORY_METADATA = "exa.cortex_pb.CortexTrajectoryMetadata";
const TOOL_CALL = "exa.codeium_common_pb.ChatToolCall";
const STEP_RESULT = "exa.cortex_pb.GenericStepResult";
const COMPACTION_PATH = "step.compaction.";

// A field number past every number the recovered messages use, for the planted root.
const PLANTED_FIELD = 9000;

function hex(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("hex");
}

test("a name outside the enum refuses instead of encoding as zero", () => {
  expect(() => enumNumber("exa.cortex_pb.CortexStepType", "CORTEX_STEP_TYPE_NOPE")).toThrow(
    "CORTEX_STEP_TYPE_NOPE",
  );
});

// Step: type = 1, status = 4, metadata = 5 (created_at = 1), user_input = 19 (user_response = 2).
test("a user step encodes to the recovered field numbers", () => {
  const bytes = STEP.encode({
    type: "CORTEX_STEP_TYPE_USER_INPUT",
    status: "CORTEX_STEP_STATUS_DONE",
    metadata: { created_at: { seconds: "1" } },
    user_input: { user_response: "hi" },
  });

  expect(hex(bytes)).toBe("080e20032a040a0208019a010412026869");
});

// planner_response = 20: response = 1, message_id = 6, tool_calls = 7 (ChatToolCall id = 1, name = 2, arguments_json = 3).
test("a model step with a tool call encodes to the recovered field numbers", () => {
  const bytes = STEP.encode({
    type: "CORTEX_STEP_TYPE_PLANNER_RESPONSE",
    status: "CORTEX_STEP_STATUS_DONE",
    planner_response: {
      response: "ok",
      message_id: "m",
      tool_calls: [{ id: "c", name: "f", arguments_json: "{}" }],
    },
  });

  expect(hex(bytes)).toBe("080f2003a201130a026f6b32016d3a0a0a01631201661a027b7d");
});

// generic = 140: args = 1 (map entries key = 1, value = 2), result = 2 (result = 1); metadata tool_call = 4.
test("a tool step encodes to the recovered field numbers", () => {
  const bytes = STEP.encode({
    type: "CORTEX_STEP_TYPE_GENERIC",
    status: "CORTEX_STEP_STATUS_ERROR",
    metadata: { tool_call: { id: "c", name: "f", arguments_json: "{}" } },
    generic: { args: { k: "v" }, result: { result: "r" } },
  });

  expect(hex(bytes)).toBe("08840120072a0c220a0a01631201661a027b7de2080d0a060a016b12017612030a0172");
});

test("the metadata column codec and the payload's metadata field agree byte for byte", () => {
  const metadata = { created_at: { seconds: "7", nanos: 5 }, source: "CORTEX_STEP_SOURCE_MODEL" };
  const column = STEP_METADATA.encode(metadata);
  const inPayload = STEP.encode({
    type: "CORTEX_STEP_TYPE_GENERIC",
    status: "CORTEX_STEP_STATUS_DONE",
    metadata,
  });

  expect(hex(inPayload)).toBe(
    `0884012003${"2a"}${column.length.toString(16).padStart(2, "0")}${hex(column)}`,
  );
});

// The keys an ATIF compaction may carry, none of which agy's checkpoint has a field for (its summary is
// `session_summary`, the plug-in's mapping).
function compactionKeys(): string[] {
  return atifFields()
    .filter((field) => field.path.startsWith(COMPACTION_PATH))
    .map((field) => field.path.slice(COMPACTION_PATH.length));
}

/**
 * The limits of agy's proto the `suite` row of GAPS.md states, each as the line a root that no longer has it
 * would draw; empty on the recovered descriptor. The stop reasons are not here: the walk looks the suite's words
 * up in the enum itself, so an enum that gained one moves the paths suite-fields.test.ts pins.
 */
function protoLimits(root: protobuf.Root): string[] {
  const findings: string[] = [];
  const errorCode = root.lookupType(ERROR_DETAILS).fields.error_code;
  if (errorCode?.type !== "uint32") {
    findings.push(`${ERROR_DETAILS}.error_code is ${errorCode?.type ?? "absent"}`);
  }

  const checkpoint = root.lookupType(CHECKPOINT).fields;
  for (const key of compactionKeys()) {
    if (Object.hasOwn(checkpoint, key)) findings.push(`${CHECKPOINT} has a field ${key}`);
  }

  // A model of the conversation's own: the ones nested under static_config (agent_config.model,
  // builtin_agent.model) configure a custom agent, not the conversation.
  const metadata = root.lookupType(TRAJECTORY_METADATA).fields;
  for (const name of Object.keys(metadata)) {
    if (name.startsWith("model")) findings.push(`${TRAJECTORY_METADATA} has a field ${name}`);
  }
  if (metadata.parent_conversation_id?.type !== "string") {
    findings.push(`${TRAJECTORY_METADATA} lacks parent_conversation_id`);
  }

  if (Object.hasOwn(root.lookupType(TOOL_CALL).fields, "canonical")) {
    findings.push(`${TOOL_CALL} has a field canonical`);
  }

  const media = root.lookupType(STEP_RESULT).fields.media;
  if (media?.type !== "exa.codeium_common_pb.Media" || !media.repeated) {
    findings.push(`${STEP_RESULT} lacks repeated media`);
  }

  return findings;
}

// A field the planted root undoes, named when a rebuilt descriptor no longer has it.
function fieldOf(type: protobuf.Type, name: string): protobuf.Field {
  const field = type.fields[name];
  if (field === undefined) throw new Error(`${type.fullName} has no field ${name}`);

  return field;
}

// A root with every limit undone: a string error code, a checkpoint trigger, a model on the metadata, a canonical
// call, and the two fields the proto does carry removed.
function plantedRoot(): protobuf.Root {
  const root = protobuf.Root.fromJSON(descriptor as protobuf.INamespace);
  const errorDetails = root.lookupType(ERROR_DETAILS);
  const errorCode = fieldOf(errorDetails, "error_code");
  errorDetails.remove(errorCode);
  errorDetails.add(new protobuf.Field("error_code", errorCode.id, "string"));
  root.lookupType(CHECKPOINT).add(new protobuf.Field("trigger", PLANTED_FIELD, "string"));
  const metadata = root.lookupType(TRAJECTORY_METADATA);
  metadata.add(new protobuf.Field("model", PLANTED_FIELD, "string"));
  metadata.remove(fieldOf(metadata, "parent_conversation_id"));
  root.lookupType(TOOL_CALL).add(new protobuf.Field("canonical", PLANTED_FIELD, "string"));
  const result = root.lookupType(STEP_RESULT);
  result.remove(fieldOf(result, "media"));

  return root;
}

test("the proto limits behind the suite's pinned refusals hold on the recovered descriptor, and the planted root names each", () => {
  expect(protoLimits(protoRoot())).toEqual([]);
  expect(protoLimits(plantedRoot())).toEqual([
    `${ERROR_DETAILS}.error_code is string`,
    `${CHECKPOINT} has a field trigger`,
    `${TRAJECTORY_METADATA} has a field model`,
    `${TRAJECTORY_METADATA} lacks parent_conversation_id`,
    `${TOOL_CALL} has a field canonical`,
    `${STEP_RESULT} lacks repeated media`,
  ]);
});
