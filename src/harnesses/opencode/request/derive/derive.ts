// The next-turn request derived from a trajectory: the probe's live request cloned from the profile as built, its
// slots filled here and its structure cut in the marked text, with only what varies by the placement's files and
// the trajectory recomputed by rule. The skill listing and the instruction sections take the placement's files, the messages come from the
// trajectory the way the store renders them, in the neutral parts the model's dialect renders, and under the
// Messages dialect the last block carries the cache mark the harness puts there. A compaction, asked for or due at
// the turn, follows 2.7.0's own rules (compaction.ts, recent-text.ts): the prompt measured by the last counted
// response, the ceiling, the fit beside the summary prompt, and the kept tail. The body wire.ts compiles is parsed
// back by the model's dialect into the neutral form, and each message is named by the built message it renders.

import { dirname } from "node:path";
import type { TrajectoryWithSteps } from "../../../../atif/document/records.ts";
import { type FilledProfile, fillProfile } from "../../../../profile/measure/slots.ts";
import type { SlotValues } from "../../../../profile/store/records.ts";
import { DIALECTS } from "../../../../request/dialects.ts";
import {
  type Request,
  type History as TurnHistory,
  withOrigins,
} from "../../../../request/records.ts";
import { osTempDir } from "../../../../shared/temp.ts";
import type { RequestProfiles } from "../../../contract/harness/harness.ts";
import type {
  HomePath,
  Placement,
  SessionDocument,
  Turn,
} from "../../../contract/records/records.ts";
import { discoveryOf, HOME_PATHS, type ProjectRoot } from "../../discovery/discovery.ts";
import { CONFIG_PATH, configurationReferences } from "../../harness/provider.ts";
import { HARNESS_NAME } from "../../harness/records.ts";
import { runEnvironmentOf } from "../../launch/launch.ts";
import type { StoreSite } from "../../session/output.ts";
import { GIT_CONFIGURATION_PATHS } from "../../session/project.ts";
import { databasePath } from "../../session/util.ts";
import { admitted, sessionIdOf, writtenProjectId } from "../../session/write.ts";
import { refuseContinuousCompaction, turnHistory } from "../history/compaction.ts";
import { anchorMatches, renderHistory, settledFromOf, sizingOf } from "../history/history.ts";
import type { RowDefaults } from "../history/render.ts";
import { layoutOrigins } from "../wire/layout.ts";
import { cacheAffinityOf, compile, headOf, routeOf, sessionIdsOf } from "../wire/wire.ts";
import {
  agentOf,
  cloneLive,
  compiledUnder,
  entryUnder,
  type Identity,
  movedFor,
  namedForEntry,
  requestRoot,
} from "./entry.ts";
import { dateNotice, instructionEpochOf } from "./epoch.ts";
import {
  policyOf,
  type Regenerated,
  refuseOtherAgent,
  refuseUnbuiltDenies,
  sessionRules,
} from "./prompt.ts";
import { slotSite, valuesOf } from "./slots.ts";

// The store a live run writes the session into: the placement's home, the session under the id the writer gives it
// and the project under the id it resolves, where a cut result's whole output sits and its row's note names it.
function storeSiteOf(
  placement: Placement,
  root: TrajectoryWithSteps,
  project: ProjectRoot,
): StoreSite {
  return {
    dataDir: dirname(databasePath(placement.home)),
    sessionId: sessionIdOf(root),
    projectId: writtenProjectId(root, project, placement.workspace),
  };
}

/**
 * The request OpenCode would send for the next turn of a session document.
 * @param profiles - `own` as built, its slots marked; the derive fills it for the request
 * @param placement - the user home and workspace whose instruction files and skills the request quotes
 * @param slots - every value for the request, the caller's fixed ones among them; `model` stands in for the trajectory's
 * @returns the request in the neutral shape, its messages in the parts the model's dialect renders
 * @throws {UnsupportedFieldsError} the document carries a field the store has no home for, every one named by its
 *   path (the walk admits the document first, as the writer does)
 * @throws {UnwritableDocumentError} what the document gives no request for past the walk, spelled by path as the
 *   writer does: no trajectory, no root or slot model, a permission column the harness cannot decode, an unmeasured
 *   compaction
 * @throws {Error} no live request of the turn's kind
 */
export function deriveRequest(
  given: SessionDocument,
  { own: profile, entry: requested }: RequestProfiles,
  turn: Turn,
  placement: Placement,
  slots: SlotValues,
  asked: TurnHistory = "resumed",
): Request {
  // The discovery over the placement once for the request: its view, its refusal and its walks serve the project
  // configuration's refusal, the skills, the instructions, the project; the user home's configuration and the project
  // files have their tokens substituted under the one fenced environment.
  const environment = runEnvironmentOf(placement, slots.temp ?? osTempDir());
  const discovered = discoveryOf(placement, environment);
  const { document, configuration, model } = requestRoot(given, slots, discovered, environment);
  // The walk admits the document first, as the writer does: the history is built from the root as admitted, the
  // providers resolved under the same configuration.
  const { root } = admitted(document, configuration);
  refuseContinuousCompaction(asked, turn, root.steps);
  const rules = sessionRules(root.entry.trajectory);
  const policy = policyOf(rules);
  // The project is the discovery's (builtins.ts, location.project.directory): its root over the view names the
  // workspace root line, the claim itself where nothing is found above it.
  const project = discovered.project;
  const epoch = instructionEpochOf(placement.store, sessionIdOf(root.entry));
  const values = valuesOf(slots, model, project, epoch);
  const filled = fillProfile(profile, values, slotSite);
  const profiles: FilledProfile = { marked: profile, filled };
  const harness = { name: HARNESS_NAME, version: filled.harness.version };
  const served = entryUnder(document, model, profile, configuration, requested);
  const { provider, under, built, entry, selection, languageModel, dialect } = served;
  // The identity block as the profile printed it and as the run prints it.
  const printed: Identity = { name: built.name, provider: under };
  const running: Identity = { name: entry.name, provider };
  const defaults: RowDefaults = { agent: agentOf(filled), pinned: provider };
  refuseOtherAgent(root.entry.trajectory, defaults.agent);
  const sizing = sizingOf(entry, languageModel, selection.id, provider);
  const store = storeSiteOf(placement, root.entry, project);
  const rendered = renderHistory({
    root,
    model: selection.id,
    key: sizing.replay.key,
    defaults,
    profile: filled,
    moved: movedFor(root, turn, selection, configuration),
    epochStart: epoch.start,
    site: store,
  });
  const site: Regenerated = { discovered, model, dialect, policy, slots: values, asked };
  const live = namedForEntry(cloneLive(profiles, turn.type, site, harness), printed, running);
  refuseUnbuiltDenies(policy, rules, live.marked.join("\n"));
  const { chosen, history, maxTokens } = turnHistory({
    history: rendered,
    rows: {
      steps: root.steps,
      profile: filled,
      settledFrom: settledFromOf(root.steps),
      site: store,
    },
    sizing,
    turn,
    live,
    compact: () => namedForEntry(cloneLive(profiles, "compact", site, harness), printed, running),
    matching: (from) => anchorMatches(root.steps, from, selection, defaults),
    profiles,
    slots: values,
    notice: dateNotice(epoch, turn, slots.date),
    asked,
  });
  const ids = sessionIdsOf(root.entry);
  const compiled = compile(
    chosen,
    languageModel,
    history,
    cacheAffinityOf(ids.affinity),
    maxTokens,
  );
  const sent = compiledUnder(entry, languageModel, compiled, chosen.kind);
  const head = headOf(chosen.head, ids, store.projectId, sent);
  const parsed = DIALECTS[dialect].parse(compiled.body, harness, head);

  return withOrigins(
    { ...parsed, model: entry.modelID },
    {
      system: (parsed.system ?? []).map(() => ({ from: "prompt" }) as const),
      messages: layoutOrigins(
        routeOf(dialect, languageModel, entry, sizing.replay.key, chosen),
        history,
        parsed.messages ?? [],
      ),
      parts: [],
    },
  );
}

/**
 * What OpenCode reads under the homes for a request: the user home's global instruction files, its skill roots, its
 * configuration with the files that configuration reads through `{file:}` tokens (configurationReferences), and the
 * git configuration the project id runs git under.
 */
export function placementPaths(placement: Placement): readonly HomePath[] {
  const references = configurationReferences(
    placement.userHome,
    runEnvironmentOf(placement, osTempDir()),
  );

  return [
    ...HOME_PATHS.map((path): HomePath => ({ root: "userHome", path })),
    { root: "userHome", path: CONFIG_PATH },
    ...references.map((path): HomePath => ({ root: "userHome", path })),
    ...GIT_CONFIGURATION_PATHS,
  ];
}
