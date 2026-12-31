// The example plug-in as the registry lists it: the six names assembled into one Harness.

import { GIT_MARKER } from "../../../shared/fs.ts";
import type { Harness } from "../../contract/harness/harness.ts";
import { streamingRead } from "../../contract/records/stream.ts";
import { continuous, launch } from "../launch/launch.ts";
import { PROBE } from "../launch/probe.ts";
import { settings } from "../launch/settings.ts";
import { deriveRequest, placementPaths, slotSite, unstableSpan } from "../request/request.ts";
import { exemplars } from "../session/exemplars.ts";
import { files, lay, mint, pick } from "../session/locate.ts";
import { readSession } from "../session/read.ts";
import { admit, write } from "../session/write.ts";
import { walk } from "../walk/walk.ts";
import { line } from "./lines.ts";
import { EXAMPLE_NAME } from "./records.ts";

/** The example harness. */
export const harness: Harness = {
  name: EXAMPLE_NAME,
  lines: line,
  dialect: () => "anthropic",
  launch,
  session: {
    mint,
    pick,
    read: streamingRead(readSession),
    files,
    lay,
    walk,
    admit,
    write,
    exemplars,
  },
  probe: () => PROBE,
  repositoryMarkers: [GIT_MARKER],
  settings,
  // The example sends one shape under either identity; the declaration shows the field, and the profile commands
  // and `request` have a declared provider to run under in the unit tier.
  providers: [{ id: "example-provider", compaction: "local" }],
  slots: ["cwd", "home", "model", "date"],
  placementPaths,
  slotSite,
  // The home's tools file extends the live tool list and the derive clones the profile's, so the list is the home's;
  // the script's headless run sends nothing a terminal's would not, so the launcher owns no leaf.
  owned: [{ owner: "home", kind: "tools", paths: ["body.tools"] }],
  unstableSpan,
  // The script frames nothing per turn (the history, then the turn; the prompt per request), so the two histories
  // coincide and the build holds the one derive to the probe's turn-N captures under both.
  continuousHistory: { derived: true, run: continuous, history: (_document, asked) => asked },
  namedModels: () => [],
  deriveRequest,
};
