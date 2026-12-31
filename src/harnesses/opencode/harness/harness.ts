// The OpenCode plug-in as the registry lists it: the five names assembled under the one name the CLI uses.

import type { Harness } from "../../contract/records.ts";
import { launch } from "../launch/launch.ts";
import { probe } from "../launch/probe.ts";
import { deriveRequest, placementPaths, slotSite } from "../request/derive.ts";
import { unstableSpan } from "../request/unstable.ts";
import { exemplars } from "../session/exemplars.ts";
import { files, lay, pick } from "../session/locate.ts";
import { readSession } from "../session/read.ts";
import { admit, mint, write } from "../session/write.ts";
import { walk } from "../walk/walk.ts";
import { HARNESS_NAME, OPENCODE_VERSION, wireOf } from "./records.ts";

/** OpenCode: the dialect its model's family speaks, one SQLite store under the home, headless through `run` and `serve`. */
export const harness: Harness = {
  name: HARNESS_NAME,
  verifiedVersion: OPENCODE_VERSION,
  launch,
  session: { mint, pick, read: readSession, files, lay, walk, admit, write, exemplars },
  dialect: (model) => wireOf(model).dialect,
  probe,
  slots: ["cwd", "home", "model", "date", "os", "shell", "git", "temp"],
  placementPaths,
  // The config's MCP servers and tool switches change the tool list; the skills listing and instruction sections
  // share their system block with the prompt, undeclared.
  homeOwned: [{ kind: "tools", paths: ["body.tools"] }],
  slotSite,
  unstableSpan,
  deriveRequest,
};
