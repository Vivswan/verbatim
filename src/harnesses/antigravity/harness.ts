// The plug-in as the registry lists it: the six parts gathered into one Harness value.

import type { Harness } from "../records.ts";
import { launch } from "./launch.ts";
import { PROBE } from "./probe.ts";
import { HARNESS_NAME } from "./records.ts";
import { deriveRequest, slotText } from "./request.ts";
import { exemplars } from "./session/exemplars.ts";
import { locate } from "./session/locate.ts";
import { readTrajectory } from "./session/read.ts";
import { writeTrajectory } from "./session/write.ts";

/** The antigravity plug-in. */
export const harness: Harness = {
  name: HARNESS_NAME,
  dialect: "openai-chat",
  launch,
  session: { locate, read: readTrajectory, write: writeTrajectory, exemplars },
  probe: PROBE,
  slotText,
  deriveRequest,
};
