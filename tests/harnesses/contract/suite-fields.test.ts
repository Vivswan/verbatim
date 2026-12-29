// The fidelity suite is one set of trajectories for every harness, so each store meets fields it has no home for.
// What each plug-in the registry ships refuses per member is pinned here through the store's walk slot, as the
// file `to` reads it (hydrated); the end-to-end tier drops these paths and round-trips the rest, and the member
// less them must write. The table is a snapshot against the writers' tables: a change to either moves it.
import { expect, test } from "bun:test";
import { mkdtempDisposableSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AtifTrajectory, V1_EXTENSION_NAMESPACE } from "../../../src/atif/document/records.ts";
import { readAtifFile } from "../../../src/atif/v2/read.ts";
import { HARNESSES } from "../../../src/harnesses/contract/registry.ts";
import { SUITE_TRAJECTORIES } from "../../../src/profile/probe/suite/trajectories.ts";
import type { Profile } from "../../../src/profile/store/records.ts";
import { profileFixture as antigravityProfile } from "../antigravity/harness/shared.ts";
import { profile as claudeCodeProfile } from "../claude-code/harness/fixtures.ts";
import { exampleProfile } from "../example/harness/fixtures.ts";
import { fixture as opencodeFixture } from "../opencode/harness/store.ts";
import { asWritten } from "./derived.ts";
import { expectOnePass } from "./one-pass.ts";

const WORKSPACE = "/home/example/project";
const CODEX_PROFILE = JSON.parse(
  readFileSync(join(import.meta.dir, "../../fixtures/sessions/codex/profile.json"), "utf8"),
) as Profile;

/** The placement a walk is given where nothing is written: the walks read the workspace alone. */
const PLACEMENT = { home: "/home/example/.harness", workspace: WORKSPACE };

/** Each plug-in's fixture profile for the write that follows its walk, by the plug-in's name. */
const PROFILES: Readonly<Record<string, () => Profile | Promise<Profile>>> = {
  example: () => exampleProfile(),
  codex: () => CODEX_PROFILE,
  "claude-code": () => claudeCodeProfile(),
  antigravity: () => antigravityProfile(),
  opencode: () => opencodeFixture<Profile>("profile.json"),
};

/** Every plug-in the registry ships, by name, so one added there is measured here or fails here. */
const SHIPPED = HARNESSES.map((harness) => [harness.name, harness] as const);

/** What each store cannot carry of each member, by the paths `to` names and the end-to-end tier drops. */
const DROPPED: Readonly<Record<string, Record<string, string[]>>> = {
  // The example's file holds the document whole but a compaction's count, and every namespace with it.
  example: {
    fresh: [],
    long: [],
    "after-compaction": ["steps[7].compaction.tokens_before"],
    "with-image": [],
    "with-subagent": [],
  },
  // No line has a field for a stop reason, and without the last one the file derives another status; a failing
  // call's error has no field, and its flag says what the output text does not; a compaction line holds the
  // summary alone; a child thread is another rollout.
  codex: {
    fresh: ["steps[1].stop_reason", "status"],
    long: [
      "steps[1].stop_reason",
      "steps[2].stop_reason",
      "steps[3].stop_reason",
      "steps[4].stop_reason",
      "steps[4].actions[0].error",
      "steps[4].actions[0].errored",
      "steps[5].stop_reason",
      "steps[6].stop_reason",
      "status",
    ],
    "after-compaction": [
      "steps[1].stop_reason",
      "steps[2].stop_reason",
      "steps[3].stop_reason",
      "steps[4].stop_reason",
      "steps[4].actions[0].error",
      "steps[4].actions[0].errored",
      "steps[5].stop_reason",
      "steps[6].stop_reason",
      "steps[7].content",
      "steps[7].compaction.trigger",
      "steps[7].compaction.boundary",
      "steps[7].compaction.tokens_before",
      "steps[9].stop_reason",
      "status",
    ],
    "with-image": ["steps[1].stop_reason", "steps[2].stop_reason", "status"],
    "with-subagent": [
      "steps[1].stop_reason",
      "steps[1].actions[0].canonical",
      "steps[2].stop_reason",
      "trajectories[1]",
      "status",
    ],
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
  // The agent's model has no home; `completed` and `tool_use` are outside agy's stop reasons, and without the last
  // one the file derives another status; an error code must be a decimal; a checkpoint holds the summary alone; a
  // tool output holds text alone, so one of an image alone goes whole; one conversation.
  antigravity: {
    fresh: ["agent.model", "steps[1].stop_reason", "status"],
    long: [
      "agent.model",
      "steps[1].stop_reason",
      "steps[2].stop_reason",
      "steps[3].stop_reason",
      "steps[4].actions[0].error.code",
      "steps[4].stop_reason",
      "steps[5].stop_reason",
      "steps[6].stop_reason",
      "status",
    ],
    "after-compaction": [
      "agent.model",
      "steps[1].stop_reason",
      "steps[2].stop_reason",
      "steps[3].stop_reason",
      "steps[4].actions[0].error.code",
      "steps[4].stop_reason",
      "steps[5].stop_reason",
      "steps[6].stop_reason",
      "steps[7].content",
      "steps[7].compaction.trigger",
      "steps[7].compaction.boundary",
      "steps[7].compaction.tokens_before",
      "steps[9].stop_reason",
      "status",
    ],
    "with-image": [
      "agent.model",
      "steps[1].actions[0].output",
      "steps[1].stop_reason",
      "steps[2].stop_reason",
      "status",
    ],
    "with-subagent": [
      "agent.model",
      "steps[1].actions[0].canonical",
      "steps[1].stop_reason",
      "steps[2].stop_reason",
      "trajectories[1]",
      "status",
    ],
  },
  // A user row and a compaction row carry one time; the store's finishes and compaction reasons are its own words,
  // so `completed`, `tool_use`, and `compaction` go, and the status derived from the last stop reason with them; a
  // compaction row holds no text and no boundary; a call whose result is an image alone goes with its marker; a
  // child session carries its parent id and nothing else of the link.
  opencode: {
    fresh: ["steps[0].end_time", "steps[1].stop_reason", "status"],
    long: [
      "steps[0].end_time",
      "steps[1].stop_reason",
      "steps[2].stop_reason",
      "steps[3].stop_reason",
      "steps[4].stop_reason",
      "steps[5].stop_reason",
      "steps[6].stop_reason",
      "status",
    ],
    "after-compaction": [
      "steps[0].end_time",
      "steps[1].stop_reason",
      "steps[2].stop_reason",
      "steps[3].stop_reason",
      "steps[4].stop_reason",
      "steps[5].stop_reason",
      "steps[6].stop_reason",
      "steps[7].end_time",
      "steps[7].content",
      "steps[7].compaction.boundary",
      "steps[7].compaction.tokens_before",
      "steps[7].compaction.trigger",
      "steps[8].end_time",
      "steps[9].stop_reason",
      "status",
    ],
    "with-image": [
      "steps[0].end_time",
      "steps[1].stop_reason",
      "steps[1].content[1]",
      "steps[1].actions",
      "steps[2].stop_reason",
      "status",
    ],
    "with-subagent": [
      "steps[0].end_time",
      "steps[1].stop_reason",
      "steps[1].actions[0].canonical",
      "steps[2].stop_reason",
      "trajectories[1].parent_reason",
      "trajectories[1].parent_action_id",
      "trajectories[1].parent_step_id",
      "trajectories[1].steps[0].end_time",
      "trajectories[1].steps[1].stop_reason",
      "status",
      "trajectories[1].status",
    ],
  },
};

// The nightly provider step feeds say-hello to `request --live` and posts what the harness sends, on the premise that
// every store writes it as it is, so the request is made from the document whole. text-turn, the fixture it
// replaced, is the control: its v1 migration namespace is foreign to every walk.
const FIXTURES = join(import.meta.dir, "../../fixtures/atif");

function fixtureDocument(name: string): AtifTrajectory {
  return readAtifFile(join(FIXTURES, `${name}.atif.jsonl`)).document;
}

test.each(SHIPPED)(
  "%s: each suite member refuses exactly the pinned paths and writes once they are dropped",
  async (name, harness) => {
    const dropped = DROPPED[name];
    const profile = PROFILES[name];
    expect(dropped, `${name}: no DROPPED table; pin what its walk names`).toBeDefined();
    expect(profile, `${name}: no fixture profile to write with`).toBeDefined();
    if (dropped === undefined || profile === undefined) return;

    const { walk, write } = harness.session;
    // One pass of the slot, folded and reduced as the writer's refusal is (expectOnePass), per member.
    const passes = SUITE_TRAJECTORIES.map((entry) => {
      const blobs = new Map();
      const pass = expectOnePass(
        (trajectory) => walk({ trajectory, blobs }, PLACEMENT),
        asWritten(entry.trajectory),
        `${name} ${entry.name}`,
      );

      return [entry.name, pass] as const;
    });

    expect(Object.fromEntries(passes.map(([member, pass]) => [member, pass.paths]))).toEqual(
      dropped,
    );

    using dir = mkdtempDisposableSync(join(tmpdir(), "verbatim-suite-fields-"));
    for (const [member, pass] of passes) {
      const target = { home: join(dir.path, member), workspace: WORKSPACE };
      await write({ trajectory: pass.reduced, blobs: new Map() }, await profile(), target);
    }
  },
);

// The example's file keeps every namespace, the v1 one included, so it alone takes the control whole too.
test.each(SHIPPED)(
  "%s takes the provider step's fixture whole; the one it replaced loses its v1 namespace, or nothing in the example's file",
  (name, harness) => {
    const paths = (document: AtifTrajectory) =>
      harness.session
        .walk({ trajectory: document, blobs: new Map() }, PLACEMENT)
        .map((field) => field.path);
    const refused = paths(fixtureDocument("text-turn"));

    expect(paths(fixtureDocument("say-hello"))).toEqual([]);
    if (name === "example") expect(refused).toEqual([]);
    else expect(refused.some((path) => path.includes(V1_EXTENSION_NAMESPACE))).toBe(true);
  },
);
