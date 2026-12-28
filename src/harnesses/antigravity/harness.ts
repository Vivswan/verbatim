// The plug-in as the registry lists it: the six parts gathered into one Harness value.

import type { Harness } from "../records.ts";
import { launch } from "./launch.ts";
import { PROBE } from "./probe.ts";
import { HARNESS_NAME } from "./records.ts";
import { deriveRequest, placementPaths, slotSite, unstableSpan } from "./request.ts";
import { exemplars } from "./session/exemplars.ts";
import { files, pick } from "./session/locate.ts";
import { readSession } from "./session/read.ts";
import { mint, writeTrajectory } from "./session/write.ts";

/** The antigravity plug-in. */
export const harness: Harness = {
  name: HARNESS_NAME,
  dialect: "openai-chat",
  launch,
  session: { mint, pick, read: readSession, files, write: writeTrajectory, exemplars },
  probe: PROBE,
  placementPaths,
  slotSite,
  unstableSpan,
  deriveRequest,
};
