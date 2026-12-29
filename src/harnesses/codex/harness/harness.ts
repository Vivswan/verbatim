// The Codex plug-in as the registry lists it: the six names joined under the one name the CLI uses.

import type { Harness } from "../../contract/records.ts";
import { launch } from "../launch/launch.ts";
import { PROBE } from "../launch/probe.ts";
import { deriveRequest, placementPaths, slotSite, unstableSpan } from "../request/request.ts";
import { exemplars } from "../session/exemplars.ts";
import { files, pick } from "../session/locate.ts";
import { readSession } from "../session/read.ts";
import { walk } from "../session/unsupported.ts";
import { mint, write } from "../session/write.ts";
import { HARNESS_NAME } from "./records.ts";

/** codex-cli, speaking the Responses dialect. */
export const harness: Harness = {
  name: HARNESS_NAME,
  dialect: "openai-responses",
  launch,
  session: { mint, pick, read: readSession, files, walk, write, exemplars },
  probe: PROBE,
  placementPaths,
  slotSite,
  unstableSpan,
  deriveRequest,
};
