// The fidelity suite is one set of trajectories for every harness, so each store meets fields it has no home for.
// What each plug-in the registry ships refuses per member is pinned here through the store's walk slot, as the
// file `to` reads it (hydrated); the release tier drops these paths and round-trips the rest, and the member
// less them must write. The table is a snapshot against the writers' tables: a change to either moves it.

import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { difference } from "es-toolkit";
import {
  type AtifTrajectory,
  V1_EXTENSION_NAMESPACE,
} from "../../../../src/atif/document/records.ts";
import { HARNESSES } from "../../../../src/harnesses/contract/harness/registry.ts";
import { profileSlots, rendererOf } from "../../../../src/profile/measure/slots.ts";
import { SUITE_TRAJECTORIES } from "../../../../src/profile/probe/suite/trajectories.ts";
import { underModel } from "../../../../src/profile/probe/suite/util.ts";
import { PROBE_MODEL } from "../../../../src/profile/store/records.ts";
import { fixtureDocument } from "../../../helpers/atif/text.ts";
import { asWritten } from "../../../helpers/contract/derived.ts";
import { expectOnePass } from "../../../helpers/contract/one-pass.ts";
import { placedAt } from "../../../helpers/contract/placement.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { fixtureProfile } from "../../../helpers/profile/fixtures.ts";

setDefaultTimeout(STORE_CAP);

const WORKSPACE = "/home/example/project";

/** The placement a walk is given where nothing is written: the walks read the workspace alone. */
const PLACEMENT = placedAt("/home/example/.harness", WORKSPACE);

/** Every plug-in the registry ships, by name, so one added there is measured here or fails here. */
const SHIPPED = HARNESSES.map((harness) => [harness.name, harness] as const);

/** What each store cannot carry of each member, by the paths `to` names and the release tier drops. */
const DROPPED: Readonly<Record<string, Record<string, string[]>>> = {
  // The example's file holds the document whole but a compaction's count, and every namespace with it.
  example: {
    fresh: [],
    long: [],
    "after-compaction": ["steps[7].compaction.tokens_before"],
    "with-image": [],
    "with-subagent": [],
  },
  // A response's last item spells its stop reason, so the suite's `completed` and `tools` are carried and the status
  // derives as declared; a failing call's error has no field, and its flag says what the output text does not; a
  // compaction line holds the summary alone; a child thread is another rollout.
  codex: {
    fresh: [],
    long: ["steps[4].actions[0].error", "steps[4].actions[0].errored"],
    "after-compaction": [
      "steps[4].actions[0].error",
      "steps[4].actions[0].errored",
      "steps[7].content",
      "steps[7].compaction.trigger",
      "steps[7].compaction.boundary",
      "steps[7].compaction.tokens_before",
    ],
    "with-image": [],
    "with-subagent": ["steps[1].actions[0].canonical", "trajectories[1]"],
  },
  // A person's row carries its start alone; a result row has no error field; a boundary row writes the trigger and
  // both token counts, so a compaction short of one has no row, and without it the file derives another rollup; an
  // image result by URL names no blob, so it has no block; the sidechain itself is carried.
  "claude-code": {
    fresh: ["steps[0].end_time"],
    long: ["steps[0].end_time", "steps[4].actions[0].error"],
    "after-compaction": [
      "steps[0].end_time",
      "steps[4].actions[0].error",
      "steps[7]",
      "steps[8].end_time",
      "final_metrics",
    ],
    "with-image": ["steps[0].end_time", "steps[1].actions[0].output"],
    "with-subagent": [
      "steps[0].end_time",
      "steps[1].actions[0].canonical",
      "trajectories[1].steps[0].end_time",
    ],
  },
  // The suite's `completed` and `tools` spell as agy's enum names and the status derives as declared; an error
  // code must be a decimal; a checkpoint holds the summary alone; a tool output holds text alone, so one of an
  // image alone goes whole; one conversation. The agent's model goes on the model steps.
  antigravity: {
    fresh: [],
    long: ["steps[4].actions[0].error.code"],
    "after-compaction": [
      "steps[4].actions[0].error.code",
      "steps[7].content",
      "steps[7].compaction.trigger",
      "steps[7].compaction.boundary",
      "steps[7].compaction.tokens_before",
    ],
    "with-image": ["steps[1].actions[0].output"],
    "with-subagent": ["steps[1].actions[0].canonical", "trajectories[1]"],
  },
  // A user row and a compaction row carry one time; the finish spells the suite's `completed` and `tools`, and the
  // status derives as declared; a compaction row holds no text and no boundary; a call whose result is an image
  // alone goes with its marker; a child session carries its parent id and nothing else of the link.
  opencode: {
    fresh: ["steps[0].end_time"],
    long: ["steps[0].end_time"],
    "after-compaction": [
      "steps[0].end_time",
      "steps[7].end_time",
      "steps[7].content",
      "steps[7].compaction.boundary",
      "steps[7].compaction.tokens_before",
      "steps[7].compaction.trigger",
      "steps[8].end_time",
    ],
    "with-image": ["steps[0].end_time", "steps[1].content[1]", "steps[1].actions"],
    "with-subagent": [
      "steps[0].end_time",
      "steps[1].actions[0].canonical",
      "trajectories[1].parent_reason",
      "trajectories[1].parent_action_id",
      "trajectories[1].parent_step_id",
      "trajectories[1].steps[0].end_time",
    ],
  },
};

test.each(SHIPPED)(
  "%s: each suite member refuses exactly the pinned paths and writes once they are dropped",
  async (name, harness) => {
    const dropped = DROPPED[name];
    const profile = fixtureProfile(harness);
    expect(dropped, `${name}: no DROPPED table; pin what its walk names`).toBeDefined();
    if (dropped === undefined) return;

    const { walk, write } = harness.session;
    // One pass of the slot, folded and reduced as the writer's refusal is (expectOnePass), per member.
    const passes = SUITE_TRAJECTORIES.map((entry) => {
      const blobs = new Map();
      // The build writes each suite under the model and the plug-in's own identity (underModel), so does the census.
      const pass = expectOnePass(
        (trajectory) => walk({ trajectory, blobs }, PLACEMENT),
        asWritten(underModel(entry.trajectory, PROBE_MODEL, harness.ownProvider)),
        `${name} ${entry.name}`,
      );

      return [entry.name, pass] as const;
    });

    expect(Object.fromEntries(passes.map(([member, pass]) => [member, pass.paths]))).toEqual(
      dropped,
    );

    using dir = mkdtempDisposableSync(join(tmpdir(), "verbatim-suite-fields-"));
    for (const [member, pass] of passes) {
      const target = placedAt(join(dir.path, member), WORKSPACE);
      await write(
        { trajectory: pass.reduced, blobs: new Map() },
        profile,
        target,
        async () => new Map(),
      );
    }
  },
);

// The nightly provider step feeds say-hello to `request --live --drop-unsupported` and posts what the harness
// sends, on the premise that every store writes it whole but for the agent's provider, which the stores holding
// every model under one take and antigravity, with no home for it, drops alone, the request then made from the
// document less that field. text-turn, the fixture it replaced, is the control: its v1 migration namespace is foreign to the
// four stores' walks. The example's file keeps every namespace, the v1 one included, so its own walk suite holds
// both fixtures.
test.each(SHIPPED.filter(([name]) => name !== "example"))(
  "%s takes the provider step's fixture whole, antigravity less the agent's provider; the one it replaced loses its v1 namespace",
  (name, harness) => {
    const paths = (document: AtifTrajectory) =>
      harness.session
        .walk({ trajectory: document, blobs: new Map() }, PLACEMENT)
        .map((field) => field.path);
    // The control's agent names its provider as say-hello's does, since the opencode walk resolves one before it
    // names anything; the fixture itself stays as the eight suites that pin its paths read it.
    const control = fixtureDocument("text-turn");
    const [first, ...rest] = control.trajectories;
    if (first === undefined) throw new Error("text-turn has no trajectory");
    const refused = paths({
      ...control,
      trajectories: [
        {
          ...first,
          trajectory: {
            ...first.trajectory,
            agent: {
              ...first.trajectory.agent,
              model: { ...first.trajectory.agent.model, provider: "anthropic" },
            },
          },
        },
        ...rest,
      ],
    });

    expect(paths(fixtureDocument("say-hello"))).toEqual(
      name === "antigravity" ? ["agent.model.provider"] : [],
    );
    expect(refused.some((path) => path.includes(V1_EXTENSION_NAMESPACE))).toBe(true);
  },
);

// The declaration is what the measurement searches for and the digest covers: a slot the fixture profile marks that
// the plug-in does not declare would be refused at fill, and a name or word slot declared with a bare site would
// mark a literal its value equals, which the renderer refuses by slot.
test.each(SHIPPED)(
  "%s declares every slot its fixture profile marks, each name and word slot at a labelled or wire-leaf site",
  (_name, plugin) => {
    const profile = fixtureProfile(plugin);

    expect(difference(profileSlots(profile), plugin.slots)).toEqual([]);
    expect(() => rendererOf(plugin)).not.toThrow();
  },
);
