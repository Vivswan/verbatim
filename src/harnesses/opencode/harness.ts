// The OpenCode plug-in as the registry lists it: the five names assembled under the one name the CLI uses.

import type { Harness } from "../records.ts";
import { launch } from "./launch.ts";
import { PROBE } from "./probe.ts";
import { HARNESS_NAME } from "./records.ts";
import { deriveRequest, placementPaths, slotSite, unstableSpan } from "./request.ts";
import { exemplars } from "./session/exemplars.ts";
import { files, pick } from "./session/locate.ts";
import { readSession } from "./session/read.ts";
import { mint, write } from "./session/write.ts";

/** OpenCode: Messages dialect, one SQLite store under the home, headless through `run` and `serve`. */
export const harness: Harness = {
  name: HARNESS_NAME,
  dialect: "anthropic",
  launch,
  session: { mint, pick, read: readSession, files, write, exemplars },
  probe: PROBE,
  placementPaths,
  slotSite,
  unstableSpan,
  deriveRequest,
};
