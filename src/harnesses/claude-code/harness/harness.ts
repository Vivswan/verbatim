// The Claude Code plug-in as the registry lists it, assembled from the five names.

import { KEY_HEADERS } from "../../../request/records.ts";
import { GIT_MARKER } from "../../../shared/paths.ts";
import type { Harness } from "../../contract/harness/harness.ts";
import {
  binary,
  compact,
  configuredPaths,
  continuous,
  env,
  fetchBinary,
  fetchDigest,
  latest,
  providerBase,
  resume,
  seed,
  tokensBeforeCompact,
} from "../launch/launch.ts";
import { PROBE } from "../launch/probe.ts";
import { suite } from "../launch/suite.ts";
import {
  DECLARED_SLOTS,
  deriveRequest,
  historyOf,
  OWN_SLOT_RULES,
  placementPaths,
  readPaths,
  slotProse,
  slotSite,
} from "../request/derive.ts";
import { AGENT_ENTRYPOINT } from "../request/wire.ts";
import { exemplars } from "../session/exemplars.ts";
import { files, lay, mint, pick } from "../session/locate.ts";
import { readById } from "../session/read.ts";
import { admit, writeSession } from "../session/write.ts";
import { relocatedRecords, respelledRecords } from "../walk/rows.ts";
import { walk } from "../walk/walk.ts";
import { line } from "./lines.ts";
import { HARNESS_NAME, homeUnder } from "./records.ts";
import { unstableSpan } from "./unstable.ts";

/** The plug-in; the registry's one entry for this harness. */
export const harness: Harness = {
  name: HARNESS_NAME,
  lines: line,
  dialect: () => "anthropic",
  launch: {
    binary,
    latest,
    fetch: fetchBinary,
    fetchDigest,
    homeUnder,
    seed,
    providerBase,
    env,
    configuredPaths,
    resume,
    compact,
    tokensBeforeCompact,
    probeWindow: undefined,
    compactionAsksAgain: false,
    keyHeaders: KEY_HEADERS,
  },
  session: {
    mint,
    pick,
    read: readById,
    files,
    lay,
    walk,
    relocate: relocatedRecords,
    respell: respelledRecords,
    admit,
    write: writeSession,
    exemplars,
  },
  probe: () => PROBE,
  repositoryMarkers: [GIT_MARKER],
  suite,
  slots: DECLARED_SLOTS,
  slotRules: OWN_SLOT_RULES,
  slotProse,
  placementPaths,
  readPaths,
  // The home owns the tool list its plugins and MCP servers extend and the user_id member whose device and account
  // ids the config file holds. A system block a caller's home also moves stays undeclared until the block is known.
  //
  // The launcher owns the entrypoint at its three sites: a headless run sends `sdk-cli` for the rows' `cli` (GAPS
  // launcher-owned), the one value the derive prints that no check can meet. The user-agent's token is the second
  // field of its first parenthetical alone, so a change in a later clause is drift.
  owned: [
    { owner: "home", kind: "tools", paths: ["body.tools"] },
    { owner: "home", kind: "settings", paths: ["body.metadata.user_id"] },
    {
      owner: "launcher",
      kind: "entrypoint",
      paths: ["body.metadata.user_id", "body.system[0].text", "headers.user-agent"],
      pattern: new RegExp(
        `"cc_entrypoint":"[^"]*"|cc_entrypoint=[^;]*;|${AGENT_ENTRYPOINT.source}`,
        "g",
      ),
    },
  ],
  slotSite,
  unstableSpan,
  continuousHistory: { derived: true, run: continuous, history: historyOf },
  namedModels: () => [],
  deriveRequest,
};
