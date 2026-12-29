// The Codex plug-in as the registry lists it: the six names joined under the one name the CLI uses.

import type { Harness } from "../records.ts";
import { launch } from "./launch.ts";
import { PROBE } from "./probe.ts";
import { HARNESS_NAME } from "./records.ts";
import { deriveRequest, placementPaths, unstableSpan } from "./request.ts";
import { exemplars } from "./session/exemplars.ts";
import { files, pick } from "./session/locate.ts";
import { readSession } from "./session/read.ts";
import { mint, write } from "./session/write.ts";

/** codex-cli, speaking the Responses dialect. */
export const harness: Harness = {
  name: HARNESS_NAME,
  dialect: "openai-responses",
  launch,
  session: { mint, pick, read: readSession, files, write, exemplars },
  probe: PROBE,
  placementPaths,
  unstableSpan,
  deriveRequest,
};
