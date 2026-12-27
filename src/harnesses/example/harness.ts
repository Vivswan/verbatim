// The example plug-in as the registry lists it: the six names assembled into one Harness.

import type { Harness } from "../records.ts";
import { launch } from "./launch.ts";
import { probe } from "./probe.ts";
import { EXAMPLE_NAME } from "./records.ts";
import { deriveRequest } from "./request.ts";
import { exemplars } from "./session/exemplars.ts";
import { locate } from "./session/locate.ts";
import { read } from "./session/read.ts";
import { write } from "./session/write.ts";

/** The example harness. */
export const harness: Harness = {
  name: EXAMPLE_NAME,
  dialect: "anthropic",
  launch,
  session: { locate, read, write, exemplars },
  probe,
  deriveRequest,
};
