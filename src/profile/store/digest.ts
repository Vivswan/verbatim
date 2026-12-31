// The digests a profile is built under, the probe digest of what the build read of the plug-in beside the rules
// digest of its derive's and its build's sources, and the stored profile under a key as the keep rule reads it:
// absent, standing, stale by a digest that moved, or unreadable by its shape.

import { createHash } from "node:crypto";
import stableStringify from "json-stable-stringify";
import type { Harness as Plugin } from "../../harnesses/contract/harness/harness.ts";
import { rulesDigest } from "../../harnesses/contract/harness/rules.ts";
import type { Placement } from "../../harnesses/contract/records/records.ts";
import type { History } from "../../request/records.ts";
import { type SlotDeclaration, slotIdentity } from "../measure/slots.ts";
import { SUITE_TRAJECTORIES } from "../probe/suite/trajectories.ts";
import {
  type CacheRoot,
  type ChangedDigests,
  DIGEST_KINDS,
  type Profile,
  type ProfileKey,
} from "./records.ts";
import { storedProfile, UnreadableProfileError } from "./store.ts";

// The placement a suite's files are read at for the digest: any fixed one, so a changed file changes the digest,
// with no tree on disk (the empty path exists nowhere), so a file whose path follows the tree's own repository
// reads none and the digest is the definitions' alone on every host.
const DIGEST_PLACEMENT: Placement = {
  home: "/home",
  userHome: "/user-home",
  workspace: "/workspace",
  tree: "",
};

/**
 * What the digests read of a plug-in: its name, for the sources its derive follows; its suites and dialect under the
 * model, its own suite members, the leaves its grammar declares, its slot declaration and rules, its declared
 * providers, and whether it derives the continuous history.
 */
type Digested = Pick<
  Plugin,
  | "name"
  | "probe"
  | "dialect"
  | "unstableSpan"
  | "owned"
  | "providers"
  | "suite"
  | "continuousHistory"
  | "settings"
> &
  SlotDeclaration;

/**
 * The digest a profile is built under: the plug-in's probe suites and dialect under the model, the suites' files laid at a fixed placement and the
 * repository each makes of its workspace, the suite trajectories, the plug-in's own members, the slot rules' identity, the leaves the grammar's rules declare,
 * each under its rule's grammar (a declaration, or the rule it sits on, moves what every comparison of the profile
 * reads), the messages the grammar declares the harness adds on its own timing, each under its role and grammar
 * (the same reason: a declaration moves what every comparison lifts), the leaves the launcher owns under their
 * token's grammar (a declaration removed or narrowed moves the verdict), the declared providers (a provider whose
 * compaction policy moved has its profile rebuilt), and the histories the build measures (the continuous one where
 * the plug-in derives it). A stored profile under another digest is unproven and is rebuilt on first use.
 */
export function probeDigest(plugin: Digested, model: string, provider?: string): string {
  const hash = createHash("sha256");
  const probe = plugin.probe(model).map((suite) => ({
    name: suite.name,
    steps: suite.steps,
    files: suite.files(DIGEST_PLACEMENT),
    repository: suite.repository ?? null,
  }));
  const histories: History[] = plugin.continuousHistory.derived
    ? ["resumed", "continuous"]
    : ["resumed"];
  hash.update(
    stableStringify({
      probe,
      provider: provider ?? null,
      dialect: plugin.dialect(model, provider),
      suite: SUITE_TRAJECTORIES,
      members: plugin.suite ?? {},
      slots: slotIdentity(plugin),
      leaves: plugin.unstableSpan.leaves,
      messages: plugin.unstableSpan.messages.map((message) => ({
        kind: message.kind,
        role: message.role,
        grammar: String(message.pattern),
        history: message.history,
      })),
      settings:
        plugin.settings === undefined
          ? null
          : { files: plugin.settings.files, marker: plugin.settings.marker },
      launcher: plugin.owned.flatMap((entry) =>
        entry.owner === "launcher"
          ? [{ kind: entry.kind, paths: entry.paths, grammar: String(entry.pattern) }]
          : [],
      ),
      providers: plugin.providers ?? [],
      histories,
    }) ?? "{}",
  );

  return `sha256:${hash.digest("hex")}`;
}

/**
 * The digests a stored profile was built under that differ from the plug-in's now, so its verdicts no longer stand:
 * the probe digest, the rules digest, or both, in DIGEST_KINDS order; nothing when the profile is current.
 */
async function staleDigests(
  profile: Profile,
  plugin: Digested,
): Promise<ChangedDigests | undefined> {
  const now = {
    probe: probeDigest(plugin, profile.model, profile.provider),
    rules: await rulesDigest(plugin.name),
  };
  const stored = { probe: profile.probe_digest, rules: profile.rules_digest };
  const [first, ...rest] = DIGEST_KINDS.filter((kind) => stored[kind] !== now[kind]);

  return first === undefined ? undefined : [first, ...rest];
}

/** What the cache holds under a key as the keep rule reads it: nothing; a profile that stands; a readable profile built under digests that moved; or a file the current build does not read as the key's profile, stale by its shape. */
type StoredState =
  | { readonly state: "absent" }
  | { readonly state: "standing"; readonly profile: Profile }
  | { readonly state: "stale"; readonly changed: ChangedDigests; readonly profile: Profile }
  | { readonly state: "unreadable"; readonly changed: readonly ["shape"] };

/**
 * The stored profile under `key` as the keep rule reads it: absent where none is stored; standing where it was built
 * under the plug-in's digests as they are now; stale with the digests that moved; unreadable, stale by its shape,
 * where the file is no profile the current build reads (an older build's shape, or another key's).
 */
export async function storedState(
  root: CacheRoot,
  key: ProfileKey,
  plugin: Digested,
): Promise<StoredState> {
  let profile: Profile | undefined;
  try {
    profile = await storedProfile(root, key);
  } catch (error) {
    if (error instanceof UnreadableProfileError) return { state: "unreadable", changed: ["shape"] };
    throw error;
  }

  if (profile === undefined) return { state: "absent" };

  const changed = await staleDigests(profile, plugin);

  return changed === undefined
    ? { state: "standing", profile }
    : { state: "stale", changed, profile };
}
