// The Codex plug-in as the registry lists it: the six names joined under the one name the CLI uses.

import type { Harness } from "../../contract/harness/harness.ts";
import { streamingRead } from "../../contract/records/stream.ts";
import { launch } from "../launch/launch.ts";
import { PROBE } from "../launch/probe.ts";
import { zoneRule } from "../launch/zone.ts";
import { deriveRequest, placementPaths, slotProse, slotSite } from "../request/derive.ts";
import { unstableSpan } from "../request/unstable.ts";
import { exemplars } from "../session/exemplars.ts";
import { files, lay, pick } from "../session/locate.ts";
import { readSession } from "../session/read.ts";
import { admit, mint, write } from "../session/write.ts";
import { walk } from "../walk/walk.ts";
import { line } from "./lines.ts";
import { HARNESS_NAME, OPENAI_PROVIDER } from "./records.ts";

/** codex-cli, speaking the Responses dialect. */
export const harness: Harness = {
  name: HARNESS_NAME,
  lines: line,
  dialect: () => "openai-responses",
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
  // The built-in provider keeps Codex's own request shape (`is_openai` in `client.rs`), so a profile is built under
  // it; it compacts through the provider's route (`compact_remote_v2`), which the recorder cannot answer.
  providers: [{ id: OPENAI_PROVIDER, compaction: "remote" }],
  // No git line, platform, or token budget in the environment context at this version (`environment.rs` writes
  // none), so a literal `false`, `linux`, or a count in its prose is never marked as one.
  slots: ["cwd", "home", "model", "date", "shell", "timezone"],
  slotRules: { timezone: zoneRule },
  slotProse,
  placementPaths,
  slotSite,
  // The MCP servers config.toml names extend the tool list; the skills and AGENTS.md items sit at turn-dependent
  // input indices, undeclared.
  owned: [{ owner: "home", kind: "tools", paths: ["body.tools"] }],
  unstableSpan,
  // The turn injects every block (the skills, the permissions, the deferred namespaces, the AGENTS.md text, the
  // environment) for a rollout that kept no world_state, as one written from a trajectory has none; what a process
  // persisted of its first turn is composed from the rollout's lines alone (GAPS `continuous-history`).
  continuousHistory: {
    derived: false,
    why:
      "no build has driven one continuous process of this harness, so what it persists of its first turn and " +
      "sends at a later one is unmeasured; a rollout written from a trajectory kept no world_state, and the " +
      "resumed turn injects every block (GAPS continuous-history)",
  },
  deriveRequest,
};
