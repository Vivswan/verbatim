// The one fact about the reserved extension namespace nothing else enforces: the spec's own namespace grammar
// accepts it, so a document carrying it writes, reads back, and the accessor returns what the harness stored.
import { expect, setDefaultTimeout, test } from "bun:test";
import {
  type AtifTrajectory,
  VERBATIM_EXTENSION_NAMESPACE,
  verbatimExtension,
} from "../../../src/atif/document/records.ts";
import { parseAtifV2 } from "../../../src/atif/v2/read.ts";
import { atifText } from "../../helpers/atif/text.ts";
import { STORE_CAP } from "../../helpers/host/constants.ts";

setDefaultTimeout(STORE_CAP);

const HARNESS = { harness: { name: "example-harness", version: "1.2.3" } };
const DOCUMENT: AtifTrajectory = {
  meta: { schema_version: "ATIF-v2.0", document_type: "trajectories" },
  sessions: [],
  trajectories: [
    {
      type: "trajectory",
      trajectory_id: "run-1",
      trajectory: {
        agent: { name: "example-agent" },
        extensions: { [VERBATIM_EXTENSION_NAMESPACE]: HARNESS },
      },
      steps: [{ source: "user", content: [{ type: "text", text: "hi" }] }],
    },
  ],
  extensions: [],
};

test("the reserved namespace passes the spec's grammar and the accessor reads the payload back", () => {
  const { document } = parseAtifV2(atifText(DOCUMENT));
  const trajectory = document.trajectories[0]?.trajectory;

  expect(
    trajectory === undefined ? undefined : verbatimExtension("trajectory", trajectory),
  ).toEqual(HARNESS);
  expect(verbatimExtension("step", { extensions: {} })).toBe(undefined);
});
