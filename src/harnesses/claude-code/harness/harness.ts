// The Claude Code plug-in as the registry lists it, assembled from the five names.

import { KEY_HEADERS } from "../../../request/records.ts";
import type { Harness } from "../../contract/harness.ts";
import {
  binary,
  compact,
  continuous,
  env,
  fetchBinary,
  latest,
  providerBase,
  resume,
  seed,
  tokensBeforeCompact,
} from "../launch/launch.ts";
import { PROBE } from "../launch/probe.ts";
import { shellRule } from "../launch/shell.ts";
import { suite } from "../launch/suite.ts";
import { deriveRequest, historyOf, placementPaths, slotSite } from "../request/derive.ts";
import { exemplars } from "../session/exemplars.ts";
import { files, lay, mint, pick } from "../session/locate.ts";
import { readById } from "../session/read.ts";
import { admit, writeSession } from "../session/write.ts";
import { walk } from "../walk/walk.ts";
import { line } from "./lines.ts";
import { HARNESS_NAME, homeUnder, STORE_VERSION } from "./records.ts";
import { unstableSpan } from "./unstable.ts";

/** The plug-in; the registry's one entry for this harness. */
export const harness: Harness = {
  name: HARNESS_NAME,
  verifiedVersion: STORE_VERSION,
  lines: line,
  dialect: () => "anthropic",
  launch: {
    binary,
    latest,
    fetch: fetchBinary,
    homeUnder,
    seed,
    providerBase,
    env,
    resume,
    compact,
    tokensBeforeCompact,
    probeWindow: undefined,
    keyHeaders: KEY_HEADERS,
  },
  session: {
    mint,
    pick,
    read: readById,
    files,
    lay,
    walk,
    admit,
    write: writeSession,
    exemplars,
  },
  probe: () => PROBE,
  suite,
  slots: [
    "cwd",
    "home",
    "project",
    "model",
    "date",
    "os",
    "os-version",
    "shell",
    "git",
    "token-budget",
  ],
  slotRules: { shell: shellRule },
  placementPaths,
  // The list the home's plugins and MCP servers extend, and the user_id metadata whose device and account ids the
  // config file holds; a system block a real home also moves stays undeclared until the block is known. The
  // launcher hands a resume the rows' entrypoint, which a headless run sends at both sites but for `cli`, rewritten
  // to `sdk-cli` (GAPS launcher-owned): the one value the derive prints that no check can meet.
  owned: [
    { owner: "home", kind: "tools", paths: ["body.tools"] },
    { owner: "home", kind: "settings", paths: ["body.metadata.user_id"] },
    {
      owner: "launcher",
      kind: "entrypoint",
      paths: ["body.metadata.user_id", "body.system[0].text"],
      pattern: /"cc_entrypoint":"[^"]*"|cc_entrypoint=[^;]*;/g,
    },
  ],
  slotSite,
  unstableSpan,
  continuousHistory: { derived: true, run: continuous, history: historyOf },
  deriveRequest,
};
