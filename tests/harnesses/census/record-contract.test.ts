// withoutNamespace reads where the ATIF schema puts an extensions map, since a walk that read every key named
// extensions as one erased the `extensions` a tool's own arguments carried (a review's probe caught it).
import { expect, setDefaultTimeout, test } from "bun:test";
import { type Step, VERBATIM_EXTENSION_NAMESPACE } from "../../../src/atif/document/records.ts";
import { STORE_CAP } from "../../helpers/host/constants.ts";
import { withoutNamespace } from "./record-contract.ts";

setDefaultTimeout(STORE_CAP);

test("withoutNamespace drops verbatim's namespace where the schema has an extensions map, keeps the other namespaces, and leaves a tool's own extensions key alone, verbatim's name under it included", () => {
  const step: Step = {
    source: "agent",
    start_time: "2026-01-01T00:00:00Z",
    extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { record: { a: 1 } }, other: { kept: true } },
    actions: [
      {
        action_id: "call_1",
        name: "shell",
        arguments: { extensions: {}, command: "ls" },
        extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { record: {} } },
      },
      {
        action_id: "call_2",
        name: "shell",
        arguments: { extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { own: true } }, command: "ls" },
      },
    ],
  };

  expect(withoutNamespace(step, ["steps", 0])).toEqual({
    source: "agent",
    start_time: "2026-01-01T00:00:00Z",
    extensions: { other: { kept: true } },
    actions: [
      { action_id: "call_1", name: "shell", arguments: { extensions: {}, command: "ls" } },
      {
        action_id: "call_2",
        name: "shell",
        arguments: { extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { own: true } }, command: "ls" },
      },
    ],
  });
  expect(step).toHaveProperty(["actions", 0, "extensions"]);
});
