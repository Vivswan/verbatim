// The plug-in as the registry lists it: the six parts gathered into one Harness value.

import type { Harness } from "../../contract/harness/harness.ts";
import { streamingRead } from "../../contract/records/stream.ts";
import { launch } from "../launch/launch.ts";
import { PROBE } from "../launch/probe.ts";
import { REPOSITORY_MARKERS } from "../request/customizations.ts";
import { deriveRequest, placementPaths, slotSite } from "../request/derive.ts";
import { unstableSpan } from "../request/unstable.ts";
import { exemplars } from "../session/exemplars.ts";
import { files, lay, pick } from "../session/locate.ts";
import { readSession } from "../session/read.ts";
import { admit, mint, writeTrajectory } from "../session/write.ts";
import { walk } from "../walk/walk.ts";
import { line } from "./lines.ts";
import { HARNESS_NAME } from "./records.ts";

/** The antigravity plug-in. */
export const harness: Harness = {
  name: HARNESS_NAME,
  lines: line,
  dialect: () => "openai-chat",
  launch,
  session: {
    mint,
    pick,
    read: streamingRead(readSession),
    files,
    lay,
    walk,
    admit,
    write: writeTrajectory,
    exemplars,
  },
  probe: () => PROBE,
  repositoryMarkers: REPOSITORY_MARKERS,
  // No git state: agy writes none into a request, and two tool descriptions spell the word `false` as prose.
  slots: ["cwd", "home", "model", "os", "shell"],
  placementPaths,
  // Where a tool the home configures would land; the prompt's skills list and rules share one message with the
  // prompt, undeclared.
  owned: [{ owner: "home", kind: "tools", paths: ["body.tools"] }],
  slotSite,
  unstableSpan,
  // A resumed turn carries the server-restart notice and the resume's framing of the first turn; what one process
  // from the first step sends is unmeasured against the probe's turn-N captures (GAPS `continuous-history`).
  continuousHistory: {
    derived: false,
    why: "no build has driven one continuous process of this harness, so what its later turns carry is unmeasured; a resumed turn carries the server-restart notice and the resume's framing of the first turn (GAPS continuous-history)",
  },
  namedModels: () => [],
  deriveRequest,
};
