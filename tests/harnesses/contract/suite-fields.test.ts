// The fidelity suite is one set of trajectories for every harness, so each store meets fields it has no home for.
// What `to` refuses per member and per plug-in is pinned here, as the file `to` reads it (hydrated), since the
// end-to-end tier drops exactly these paths and round-trips the rest (each harness's GAPS `atif-fields` row names
// them under the record they sit on); the build, writing the in-memory members, settles the same paths less the
// derived header fields (`status`, `final_metrics`) the file alone declares; and the member less those paths must
// pass the walk and write, since a second refusal after dropping what the writer named is a defect of that writer.
// The table is a snapshot of the suite's members against the writers' tables: a change to either moves it.
import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AtifTrajectory, V1_EXTENSION_NAMESPACE } from "../../../src/atif/document/records.ts";
import { parseAtifV2, readAtifFile } from "../../../src/atif/v2/read.ts";
import { writeAtifV2 } from "../../../src/atif/v2/write.ts";
import { unsupportedFields as antigravityFields } from "../../../src/harnesses/antigravity/session/unsupported.ts";
import { writeTrajectory as writeAntigravity } from "../../../src/harnesses/antigravity/session/write.ts";
import { unsupportedFields as claudeCodeFields } from "../../../src/harnesses/claude-code/session/unsupported.ts";
import { writeSession as writeClaudeCode } from "../../../src/harnesses/claude-code/session/write.ts";
import { unsupportedFields as codexFields } from "../../../src/harnesses/codex/session/unsupported.ts";
import { write as writeCodex } from "../../../src/harnesses/codex/session/write.ts";
import {
  type SessionDocument,
  type SessionTarget,
  type UnsupportedField,
  withoutFields,
} from "../../../src/harnesses/contract/records.ts";
import { unsupportedFields as opencodeFields } from "../../../src/harnesses/opencode/session/unsupported.ts";
import { write as writeOpencode } from "../../../src/harnesses/opencode/session/write.ts";
import { SUITE_TRAJECTORIES } from "../../../src/profile/probe/suite/trajectories.ts";
import type { Profile } from "../../../src/profile/store/records.ts";
import { profileFixture as antigravityProfile } from "../antigravity/harness/shared.ts";
import { profile as claudeCodeProfile } from "../claude-code/harness/fixtures.ts";
import { fixture as opencodeFixture } from "../opencode/harness/store.ts";

const WORKSPACE = "/home/example/project";
const CODEX_PROFILE = JSON.parse(
  readFileSync(join(import.meta.dir, "../../fixtures/sessions/codex/profile.json"), "utf8"),
) as Profile;

/** A plug-in's walk, as its writer runs it before anything is created, and its writer with the fixture profile. */
interface Plugin {
  readonly validate: (document: AtifTrajectory) => UnsupportedField[];
  readonly write: (document: SessionDocument, target: SessionTarget) => Promise<unknown>;
}

const PLUGINS: Readonly<Record<string, Plugin>> = {
  codex: {
    validate: (document) => codexFields(document, new Map()),
    write: (document, placement) => writeCodex(document, CODEX_PROFILE, placement),
  },
  "claude-code": {
    validate: (document) => claudeCodeFields(document, WORKSPACE, new Map()),
    write: async (document, placement) => writeClaudeCode(document, claudeCodeProfile(), placement),
  },
  antigravity: {
    validate: antigravityFields,
    write: async (document, placement) =>
      writeAntigravity(document, await antigravityProfile(), placement),
  },
  opencode: {
    validate: (document) => opencodeFields(document, new Map()),
    write: (document, placement) =>
      writeOpencode(document, opencodeFixture<Profile>("profile.json"), placement),
  },
};

/** What each store cannot carry of each member, by the paths `to` names and the end-to-end tier drops. */
const DROPPED: Readonly<Record<string, Record<string, string[]>>> = {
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
    "with-image": ["steps[0].end_time", "steps[1].actions[0].output[0]"],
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

/** A suite member as `to` reads it: written as a file by the ATIF layer and parsed back, derivations filled. */
function asWritten(document: AtifTrajectory): AtifTrajectory {
  return parseAtifV2(writeAtifV2(document)).document;
}

test.each(Object.entries(PLUGINS))(
  "%s: each suite member refuses exactly the pinned paths and writes once they are dropped",
  async (harness, plugin) => {
    const written = SUITE_TRAJECTORIES.map(
      (entry) => [entry.name, asWritten(entry.trajectory)] as const,
    );
    const measured = Object.fromEntries(
      written.map(([name, document]) => [
        name,
        plugin.validate(document).map((field) => field.path),
      ]),
    );

    expect(measured).toEqual(DROPPED[harness] ?? {});

    const dir = mkdtempSync(join(tmpdir(), "verbatim-suite-fields-"));
    try {
      for (const [name, document] of written) {
        const reduced = withoutFields(document, measured[name] ?? []);
        expect(plugin.validate(reduced), `${harness} ${name}: refused again`).toEqual([]);
        await plugin.write(
          { trajectory: reduced, blobs: new Map() },
          { home: join(dir, name), workspace: WORKSPACE },
        );
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test.each(Object.entries(PLUGINS))(
  "%s takes the provider step's fixture whole, and refuses the namespace of the one it replaced",
  (_harness, plugin) => {
    const refused = plugin.validate(fixtureDocument("text-turn")).map((field) => field.path);

    expect(plugin.validate(fixtureDocument("say-hello"))).toEqual([]);
    expect(refused.some((path) => path.includes(V1_EXTENSION_NAMESPACE))).toBe(true);
  },
);
