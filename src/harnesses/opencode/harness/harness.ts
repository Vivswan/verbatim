// The OpenCode plug-in as the registry lists it: the five names assembled under the one name the CLI uses.

import { attempt } from "es-toolkit";
import { rootTrajectory } from "../../../atif/document/model.ts";
import { verbatimExtension } from "../../../atif/document/records.ts";
import { RECORDER_KEY } from "../../../sandbox/process/environment.ts";
import { messageOf } from "../../../shared/error.ts";
import { osTempDir } from "../../../shared/temp.ts";
import { type Harness, refusedProvider } from "../../contract/harness/harness.ts";
import { hostView } from "../../contract/placement/view.ts";
import type { SessionDocument } from "../../contract/records/records.ts";
import { streamingRead } from "../../contract/records/stream.ts";
import { projectConfigurationsOf, REPOSITORY_MARKERS } from "../discovery/discovery.ts";
import { launchVariables, runEnvironmentOf, startEnvironment } from "../launch/environment.ts";
import { continuous, launch } from "../launch/launch.ts";
import {
  configurationUnder,
  placementPaths,
  preparedPlacement,
  readPaths,
} from "../launch/placement.ts";
import { probe } from "../launch/probe.ts";
import { SUITE } from "../launch/suite.ts";
import { deriveRequest } from "../request/derive/derive.ts";
import { instructionEpochOf, withoutDateNotice } from "../request/derive/epoch.ts";
import { slotSite } from "../request/derive/slots.ts";
import { unstableSpan } from "../request/wire/unstable.ts";
import { dialectOf, languageModelOf } from "../request/wire/wire.ts";
import { exemplars } from "../session/exemplars.ts";
import { files, lay, pick } from "../session/locate.ts";
import { readSession } from "../session/read.ts";
import { admit, mint, underProviders, write } from "../session/write.ts";
import { walk } from "../walk/walk.ts";
import { line } from "./lines.ts";
import {
  configurationOf,
  OWN_PROVIDER,
  providerEntryOf,
  refuseProjectOverrides,
  resolveSelection,
  selectionOf,
  servedUnder,
} from "./provider.ts";
import {
  HARNESS_NAME,
  isProviderId,
  NO_PROVIDER_ID,
  notReferenceRequested,
  requestSpelling,
  unservedRequested,
} from "./records.ts";

// A document this store was read into carries the session row's record on its root trajectory (session/read.ts);
// a hand-authored one, or one marked with the harness's name alone, carries none.
function readFromStore(document: SessionDocument): boolean {
  return (
    verbatimExtension("trajectory", rootTrajectory(document.trajectory).trajectory)?.record !==
    undefined
  );
}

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
    // The epoch's day on the date line (GAPS `instruction-epoch`), where the store holds an epoch for the session.
    pinned: (home, id) => {
      const { initial } = instructionEpochOf(home, id);

      return initial === undefined ? {} : { date: initial };
    },
  },
  // What a fenced build runs: the catalog's entry, since a build lays no caller configuration; what a run under an
  // entry the caller configured speaks: that entry's package, read from the configuration under the user home, its
  // tokens substituted under the environment the harness starts from (the run's start over the launch's variables,
  // the key the recorder's, which every fenced run launches under).
  dialect: (model, provider, run) =>
    dialectOf(
      languageModelOf(
        providerEntryOf(
          provider ?? OWN_PROVIDER,
          model,
          run === undefined
            ? undefined
            : // A run's own configuration inside the fence's program (sandbox/process/inside.ts), its files
              // standing where the run reads them: no host claim, so the host view.
              configurationOf(
                run.userHome,
                startEnvironment(run, launchVariables({ ...run, key: RECORDER_KEY })),
                hostView(),
              ),
        ),
      ),
    ),
  probe,
  suite: SUITE,
  repositoryMarkers: REPOSITORY_MARKERS,
  // The entries the release tier's pins route strings under beside the launcher's own (tests/e2e/release/pins.json,
  // each family's `provider`): a profile is built under each on first use, as `--provider` names it.
  providers: [
    { id: "openai", compaction: "local" },
    { id: "github-copilot", compaction: "local" },
  ],
  ownProvider: OWN_PROVIDER,
  // A configured entry is served by the catalog identity speaking its package (provider.ts servedUnder); a catalog
  // row is its own. Every refusal of the provider or its entry is built from the root's source (the contract's
  // refusedProvider); the model is the request's as settled, none where the document names none, its selection the
  // model string past a spelled provider (requestSpelling), which `underProviders` made the root's.
  profileProvider(root, placement, model) {
    if (!isProviderId(root.provider)) {
      throw refusedProvider(
        HARNESS_NAME,
        root.source,
        `${JSON.stringify(root.provider)} ${NO_PROVIDER_ID}`,
      );
    }

    if (model === undefined) return root.provider;
    const { model: spelled } = requestSpelling(model);
    // A settled name that is no reference tail is its own refusal, before the entry's resolution names the provider.
    const [, selection] = attempt(() => selectionOf(root.provider, spelled));
    if (selection === null) throw notReferenceRequested(model);

    const configuration = configurationUnder(preparedPlacement(placement, osTempDir()));
    // The entry resolves the selection once: one it serves no request from is the settled model's own spelling,
    // refused as the request settled it; no such entry, or no identity speaking for it, is the entry's.
    const resolution = resolveSelection(root.provider, selection, configuration);
    if (resolution.kind === "unserved") {
      throw unservedRequested(model, root.provider, resolution.why);
    }

    if (resolution.kind === "missing")
      throw refusedProvider(HARNESS_NAME, root.source, resolution.why);

    try {
      return servedUnder(root.provider, spelled, resolution.selected, configuration);
    } catch (error) {
      throw refusedProvider(HARNESS_NAME, root.source, messageOf(error));
    }
  },
  // A project configuration the harness drops as malformed is said as the harness's warning says it, with the
  // syntax errors at their offsets the warning leaves out; one that refuses throws here as the derive throws.
  placementNotices: (placement) =>
    refuseProjectOverrides(
      projectConfigurationsOf(placement, runEnvironmentOf(placement, osTempDir())),
    ).map(
      (dropped) =>
        `the project configuration ${dropped.path} is not JSONC (${dropped.errors}); the harness drops it with a warning and runs on without its keys, and so does the derive`,
    ),
  slots: ["cwd", "home", "model", "date", "os", "shell", "git", "temp"],
  placementPaths,
  readPaths,
  // The config's MCP servers and tool switches change the tool list; the skills listing and instruction sections
  // share their system block with the prompt, undeclared.
  owned: [{ owner: "home", kind: "tools", paths: ["body.tools"] }],
  slotSite,
  // The date notice a turn on a later day than its epoch's drew, lifted from a captured request (GAPS `instruction-epoch`).
  withoutNotices: withoutDateNotice,
  unstableSpan,
  // One `serve` fed every turn over its prompt route sends each later turn as a resume of the written session
  // does, the instructions and the skill listing riding in every request's system prompt (GAPS
  // `continuous-history`, measured on 2.7.0 in the fence). A session this store wrote is met by its rows, so it
  // composes under the resumed history whatever was asked, as the contract reads a written session.
  continuousHistory: {
    derived: true,
    run: continuous,
    history: (document, asked) => (readFromStore(document) ? "resumed" : asked),
  },
  namedModels: () => [],
  deriveRequest,
};
