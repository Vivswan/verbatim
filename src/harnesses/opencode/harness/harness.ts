// The OpenCode plug-in as the registry lists it: the five names assembled under the one name the CLI uses.

import type { Harness } from "../../contract/harness/harness.ts";
import { streamingRead } from "../../contract/records/stream.ts";
import { REPOSITORY_MARKERS } from "../discovery/discovery.ts";
import { launch } from "../launch/launch.ts";
import { probe } from "../launch/probe.ts";
import { deriveRequest, placementPaths, slotSite } from "../request/derive.ts";
import { unstableSpan } from "../request/unstable.ts";
import { dialectOf, languageModelOf } from "../request/wire.ts";
import { exemplars } from "../session/exemplars.ts";
import { files, lay, pick } from "../session/locate.ts";
import { readSession } from "../session/read.ts";
import { admit, mint, underProviders, write } from "../session/write.ts";
import { walk } from "../walk/walk.ts";
import { line } from "./lines.ts";
import { OWN_PROVIDER, providerEntryOf } from "./provider.ts";
import { HARNESS_NAME } from "./records.ts";

/** OpenCode: the dialect its provider entry's package speaks, one SQLite store under the home, headless through `run` and `serve`. */
export const harness: Harness = {
  name: HARNESS_NAME,
  lines: line,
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
    underProviders,
  },
  // What a fenced build runs: the catalog's entry, since a build lays no caller configuration.
  dialect: (model, provider) =>
    dialectOf(languageModelOf(providerEntryOf(provider ?? OWN_PROVIDER, model))),
  probe,
  repositoryMarkers: REPOSITORY_MARKERS,
  // The entries the release tier's pins route strings under beside the launcher's own (tests/e2e/release/pins.json,
  // each family's `provider`): a profile is built under each on first use, as `--provider` names it.
  providers: [
    { id: "openai", compaction: "local" },
    { id: "github-copilot", compaction: "local" },
  ],
  ownProvider: OWN_PROVIDER,
  slots: ["cwd", "home", "model", "date", "os", "shell", "git", "temp"],
  placementPaths,
  // The config's MCP servers and tool switches change the tool list; the skills listing and instruction sections
  // share their system block with the prompt, undeclared.
  owned: [{ owner: "home", kind: "tools", paths: ["body.tools"] }],
  slotSite,
  unstableSpan,
  // The instructions and the skill listing ride in the system prompt of every request, so the two histories may
  // coincide; a derive from a trajectory without the store's records is unmeasured against the probe's turn-N
  // captures (GAPS `continuous-history`).
  continuousHistory: {
    derived: false,
    why:
      "no build has driven one continuous process of this harness, so what its later turns carry is " +
      "unmeasured; the instructions and the skill listing ride in the system prompt of every request, so the " +
      "two histories may coincide (GAPS continuous-history)",
  },
  namedModels: () => [],
  deriveRequest,
};
