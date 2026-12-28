// The JSON descriptor is the only description of agy's store, so a rebuild from a moved pin or an edited entry
// would change what every step encodes to, silently. These pin the wire bytes of each step kind the plug-in writes
// against the field numbers two independent recoveries agree on, through the codec alone.
import { expect, test } from "bun:test";
import {
  enumNumber,
  STEP,
  STEP_METADATA,
} from "../../../../src/harnesses/antigravity/session/schema.ts";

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
