// The OpenCode plug-in as the registry lists it: the five names assembled under the one name the CLI uses.

import type { Harness } from "../records.ts";
import { launch } from "./launch.ts";
import { PROBE } from "./probe.ts";
import { HARNESS_NAME } from "./records.ts";
import { deriveRequest, slotText } from "./request.ts";
import { exemplars } from "./session/exemplars.ts";
import { locate } from "./session/locate.ts";
import { read } from "./session/read.ts";
import { write } from "./session/write.ts";

/** OpenCode: Messages dialect, one SQLite store under the home, headless through `run` and `serve`. */
export const harness: Harness = {
  name: HARNESS_NAME,
  dialect: "anthropic",
  launch,
  session: { locate, read, write, exemplars },
  probe: PROBE,
  slotText,
  deriveRequest,
};
