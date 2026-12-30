// The Claude Code plug-in as the registry lists it, assembled from the five names.

import type { Harness } from "../../contract/records.ts";
import {
  binary,
  compact,
  env,
  fetchBinary,
  latest,
  resume,
  seed,
  tokensBeforeCompact,
} from "../launch/launch.ts";
import { probe } from "../launch/probe.ts";
import { deriveRequest, placementPaths, slotSite } from "../request/derive.ts";
import { unstableSpan } from "../request/unstable.ts";
import { catalogGaps, exemplars } from "../session/exemplars.ts";
import { files, mint, pick } from "../session/locate.ts";
import { readById } from "../session/read.ts";
import { walk } from "../session/unsupported.ts";
import { writeSession } from "../session/write.ts";
import { HARNESS_NAME, homeUnder, STORE_VERSION } from "./records.ts";

/** The plug-in; the registry's one entry for this harness. */
export const harness: Harness = {
  name: HARNESS_NAME,
  verifiedVersion: STORE_VERSION,
  dialect: "anthropic",
  launch: {
    binary,
    latest,
    fetch: fetchBinary,
    homeUnder,
    seed,
    env,
    resume,
    compact,
    tokensBeforeCompact,
  },
  session: {
    mint,
    pick,
    read: readById,
    files,
    walk,
    write: async (document, profile, target) => writeSession(document, profile, target),
    exemplars,
    unverified: catalogGaps,
  },
  probe,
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
