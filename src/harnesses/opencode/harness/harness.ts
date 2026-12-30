// The OpenCode plug-in as the registry lists it: the five names assembled under the one name the CLI uses.

import type { Harness } from "../../contract/records.ts";
import { launch } from "../launch/launch.ts";
import { PROBE } from "../launch/probe.ts";
import { deriveRequest, placementPaths, slotSite, unstableSpan } from "../request/request.ts";
import { exemplars } from "../session/exemplars.ts";
import { files, lay, pick } from "../session/locate.ts";
import { readSession } from "../session/read.ts";
import { walk } from "../session/unsupported.ts";
import { admit, mint, write } from "../session/write.ts";
import { HARNESS_NAME, OPENCODE_VERSION } from "./records.ts";

/** OpenCode: Messages dialect, one SQLite store under the home, headless through `run` and `serve`. */
export const harness: Harness = {
  name: HARNESS_NAME,
  verifiedVersion: OPENCODE_VERSION,
  dialect: "anthropic",
  launch,
  session: { mint, pick, read: readSession, files, lay, walk, admit, write, exemplars },
  probe: PROBE,
  slots: [
    "cwd",
    "home",
    "model",
    "date",
    "os",
    "os-version",
    "shell",
    "git",
    "token-budget",
    "timezone",
  ],
  placementPaths,
  slotSite,
  unstableSpan,
  deriveRequest,
};
