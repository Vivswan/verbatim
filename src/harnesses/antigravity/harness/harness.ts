// The plug-in as the registry lists it: the six parts gathered into one Harness value.

import type { Harness } from "../../contract/harness/harness.ts";
import { streamingRead } from "../../contract/records/stream.ts";
import { continuous, launch } from "../launch/launch.ts";
import { PROBE } from "../launch/probe.ts";
import { suite } from "../launch/suite.ts";
import { placementPaths, readPaths } from "../request/config.ts";
import { DECLARED_SLOTS, deriveRequest, OWN_SLOT_RULES, slotSite } from "../request/derive.ts";
import { REPOSITORY_MARKERS } from "../request/discovery.ts";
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
  suite,
  repositoryMarkers: REPOSITORY_MARKERS,
  slots: DECLARED_SLOTS,
  slotRules: OWN_SLOT_RULES,
  placementPaths,
  readPaths,
  // Where a tool the home configures would land; the prompt's skills list and rules share one message with the
  // prompt, undeclared.
  owned: [{ owner: "home", kind: "tools", paths: ["body.tools"] }],
  slotSite,
  unstableSpan,
  // One process fed every turn through stream-json sends each later turn without the server-restart notice a resume
  // adds, the rest alike (GAPS `continuous-history`); the store records no history, so the asked one stands.
  continuousHistory: { derived: true, run: continuous, history: (_document, asked) => asked },
  namedModels: () => [],
  deriveRequest,
};
