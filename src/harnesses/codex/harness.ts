// The Codex plug-in as the registry lists it: the six names joined under the one name the CLI uses.

import type { Harness } from "../records.ts";
import { launch } from "./launch.ts";
import { PROBE } from "./probe.ts";
import { deriveRequest } from "./request.ts";
import { exemplars } from "./session/exemplars.ts";
import { locate } from "./session/locate.ts";
import { read } from "./session/read.ts";
import { write } from "./session/write.ts";

/** codex-cli, speaking the Responses dialect. */
export const harness: Harness = {
  name: "codex",
  dialect: "openai-responses",
  launch,
  session: { locate, read, write, exemplars },
  probe: PROBE,
  deriveRequest,
};
