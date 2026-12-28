// The Claude Code plug-in as the registry lists it, assembled from the five names.

import type { Harness } from "../records.ts";
import { binary, compact, env, fetchBinary, resume, seed } from "./launch.ts";
import { probe } from "./probe.ts";
import { HARNESS_NAME } from "./records.ts";
import { deriveRequest } from "./request/derive.ts";
import { exemplarsOf } from "./session/exemplars.ts";
import { locateSession } from "./session/locate.ts";
import { readSession } from "./session/read.ts";
import { writeSession } from "./session/write.ts";

/** The plug-in; the registry's one entry for this harness. */
export const harness: Harness = {
  name: HARNESS_NAME,
  dialect: "anthropic",
  launch: { binary, fetch: fetchBinary, seed, env, resume, compact },
  session: {
    locate: locateSession,
    read: async (path) => readSession(path),
    write: async (document, profile, target) => writeSession(document, profile, target),
    exemplars: exemplarsOf,
  },
  probe,
  deriveRequest,
};
