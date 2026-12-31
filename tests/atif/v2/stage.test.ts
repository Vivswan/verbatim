// The staged writer and the whole writer are two ways to spell one file: a document streamed through the first
// must give the bytes the second gives it, jsonl and archive, and refuse what the second refuses at the same line,
// or `from` on a store that streams writes another file than `from` on one that reads whole. Nothing else holds the
// two together: the step records are spelled before the headers exist, and the headers from summaries.
import { expect, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { buffer } from "node:stream/consumers";
import { blobPath } from "../../../src/atif/document/blobs.ts";
import type {
  AtifTrajectory,
  ContentPart,
  RuleSlug,
  Step,
  Trajectory,
} from "../../../src/atif/document/records.ts";
import { serializeAtifStream, writeAtifStream } from "../../../src/atif/v2/stage.ts";
import { writeAtifFile, writeAtifV2 } from "../../../src/atif/v2/write.ts";
import { readSession } from "../../../src/harnesses/claude-code/session/read.ts";
import type {
  SessionDocument,
  SessionStream,
} from "../../../src/harnesses/contract/records/records.ts";
import { sessionDocumentOf, streamOf } from "../../../src/harnesses/contract/records/stream.ts";
import { FULL_SESSION } from "../../harnesses/claude-code/harness/fixtures.ts";
import { deltaGrandchild } from "../../helpers/atif/lineage.ts";
import { refusal, rejection } from "../../helpers/atif/refusal.ts";
import { atifText } from "../../helpers/atif/text.ts";
import { tmpdirScope } from "../../helpers/host/env.ts";

const META = { schema_version: "ATIF-v2.0", document_type: "trajectories" } as const;
const AGENT_STEP: Step = {
  source: "agent",
  start_time: "2026-03-04T09:00:01Z",
  end_time: "2026-03-04T09:00:04Z",
  content: [
    { type: "text", text: "Running it." },
    { type: "action", action_id: "call-1" },
  ],
  actions: [
    {
      action_id: "call-1",
      name: "shell",
      arguments: { command: "bun test" },
      output: [{ type: "text", text: "1 pass" }],
      end_time: "2026-03-04T09:00:04Z",
    },
  ],
  stop_reason: "completed",
  metrics: { input_tokens: 100, output_tokens: 10, cache_read_tokens: 40, cost_usd: 0.5 },
};
const CHILD_STEP: Step = {
  source: "agent",
  start_time: "2026-03-04T09:00:02Z",
  end_time: "2026-03-04T09:00:03Z",
  content: [{ type: "text", text: "Checked the log." }],
  stop_reason: "completed",
  metrics: { input_tokens: 20, output_tokens: 5, cost_usd: 0.25 },
};
// A document of every record kind a stream carries: two sessions, a root with a user step and a metered response,
// a subagent child of its call, a trajectory of a second session, and an extension record on the root.
const EVERY_KIND: AtifTrajectory = {
  meta: { ...META, create_time: "2026-03-04T09:00:00Z" },
  sessions: [
    { type: "session", session_id: "s1", session: { title: "A session" } },
    { type: "session", session_id: "s2", session: {} },
  ],
  trajectories: [
    {
      type: "trajectory",
      session_id: "s1",
      trajectory_id: "root",
      trajectory: { agent: { name: "example-agent", model: { name: "example-model" } } },
      steps: [
        {
          source: "user",
          start_time: "2026-03-04T09:00:00Z",
          content: [{ type: "text", text: "Fix the failing test." }],
        },
        AGENT_STEP,
      ],
    },
    {
      type: "trajectory",
      session_id: "s1",
      trajectory_id: "helper",
      trajectory: {
        parent_trajectory_id: "root",
        parent_reason: "subagent",
        parent_action_id: "call-1",
        agent: { name: "helper-agent" },
      },
      steps: [CHILD_STEP],
    },
    {
      type: "trajectory",
      session_id: "s2",
      trajectory_id: "other",
      trajectory: { agent: { name: "other-agent" } },
      steps: [{ source: "user", start_time: "2026-03-04T10:00:00Z" }],
    },
  ],
  extensions: [
    {
      type: "extension",
      trajectory_id: "root",
      extension: { namespace: "com.example.note", data: { kept: true } },
    },
  ],
};

// The document with the third trajectory's steps replaced.
function withOtherSteps(steps: readonly Step[]): AtifTrajectory {
  return {
    ...EVERY_KIND,
    trajectories: EVERY_KIND.trajectories.map((entry, index) =>
      index === 2 ? { ...entry, steps } : entry,
    ),
  };
}

async function stagedBytes(session: SessionDocument, archive: boolean): Promise<Buffer> {
  return buffer(Readable.from(serializeAtifStream(streamOf(session), archive)));
}

// The NDJSON byte stream's chunks, each decoded: one per line, as serializeAtifStream frames them.
async function stagedChunks(session: SessionDocument): Promise<string[]> {
  const chunks = await Array.fromAsync(serializeAtifStream(streamOf(session), false));

  return chunks.map((chunk) => Buffer.from(chunk).toString("utf8"));
}

const FULL = await readSession(FULL_SESSION);
const DOCUMENTS: readonly (readonly [name: string, session: SessionDocument])[] = [
  ["every record kind", { trajectory: EVERY_KIND, blobs: new Map() }],
  ["a Delta grandchild", { trajectory: deltaGrandchild(), blobs: new Map() }],
  ["the full claude-code fixture with its image", FULL],
];

// Each writer gets a directory of its own, so the staged writer's blobs are the ones it wrote; the temp directory
// is the test's, so a root the staged writer left behind would be the one name in it.
test.each(DOCUMENTS)(
  "%s streamed to the writer gives the whole writer's bytes, to a file, an archive, and a byte stream, and leaves no temp root",
  async (_name, session) => {
    using tmp = tmpdirScope("verbatim-atif-stage-");
    const whole = join(tmp.path, "whole");
    const staged = join(tmp.path, "staged");
    mkdirSync(whole);
    mkdirSync(staged);

    await writeAtifFile(join(whole, "run.atif.jsonl"), session.trajectory, session.blobs);
    await writeAtifStream(join(staged, "run.atif.jsonl"), streamOf(session));
    await writeAtifFile(join(whole, "run.atif.tar.zst"), session.trajectory, session.blobs);
    await writeAtifStream(join(staged, "run.atif.tar.zst"), streamOf(session));

    const text = atifText(session.trajectory);
    expect(readFileSync(join(staged, "run.atif.jsonl"), "utf8")).toBe(text);
    expect(readFileSync(join(whole, "run.atif.jsonl"), "utf8")).toBe(text);
    expect(readFileSync(join(staged, "run.atif.tar.zst"))).toEqual(
      readFileSync(join(whole, "run.atif.tar.zst")),
    );
    expect(await stagedChunks(session)).toEqual([...writeAtifV2(session.trajectory)]);
    expect(await stagedBytes(session, true)).toEqual(readFileSync(join(whole, "run.atif.tar.zst")));
    for (const [digest, bytes] of session.blobs) {
      expect(readFileSync(join(staged, blobPath(digest))).equals(bytes)).toBe(true);
    }
    expect(tmp.leftovers()).toEqual(["staged", "whole"]);
  },
);

// A step the whole writer refuses at its own line is refused by the staged writer at the same rule and line, the
// one place both must name: a content marker naming an action the step does not declare breaks a record rule, and a
// media part without its source breaks the schema, which the staged writer learns only when the check runs over
// the staged lines, after the step's hydration summary was taken.
const REFUSED: readonly (readonly [name: string, step: Step, rule: RuleSlug])[] = [
  [
    "a content marker naming an action the step does not declare",
    {
      source: "agent",
      start_time: "2026-03-04T10:00:00Z",
      content: [{ type: "action", action_id: "never-declared" }],
    },
    "unresolved-action-ref",
  ],
  [
    "a media part without its source",
    {
      source: "user",
      start_time: "2026-03-04T10:00:00Z",
      content: [{ type: "image" } as unknown as ContentPart],
    },
    "invalid-content-part",
  ],
  [
    "a media part whose source is null",
    {
      source: "user",
      start_time: "2026-03-04T10:00:00Z",
      content: [{ type: "image", source: null } as unknown as ContentPart],
    },
    "invalid-content-part",
  ],
  [
    "a part that is null",
    {
      source: "user",
      start_time: "2026-03-04T10:00:00Z",
      content: [null as unknown as ContentPart],
    },
    "invalid-content-part",
  ],
];

test.each(REFUSED)(
  "the staged writer refuses %s as the whole writer does, at the same rule and line, and leaves no temp root behind the refusal",
  async (_name, step, rule) => {
    const marked = withOtherSteps([step]);
    using tmp = tmpdirScope("verbatim-atif-stage-");
    const session: SessionDocument = { trajectory: marked, blobs: new Map() };

    const whole = refusal(() => atifText(marked));
    const staged = await rejection(
      writeAtifStream(join(tmp.path, "refused.atif.jsonl"), streamOf(session)),
    );
    const streamed = await rejection(stagedBytes(session, false));

    expect(whole.rule).toBe(rule);
    expect([staged.rule, staged.line, staged.message]).toEqual([
      whole.rule,
      whole.line,
      whole.message,
    ]);
    expect([streamed.rule, streamed.line, streamed.message]).toEqual([
      whole.rule,
      whole.line,
      whole.message,
    ]);
    expect(tmp.leftovers()).toEqual([]);
  },
);

// Hydration renumbers a compaction's range from its event ids once every step is known, after the staged writer
// spelled the step; no store writes one, so the step is refused by name instead of spelled wrong.
test("a streamed step whose compaction names event ids is refused by name", async () => {
  const compacting = withOtherSteps([
    {
      source: "system",
      start_time: "2026-03-04T10:00:00Z",
      compaction: { trigger: "manual", event_id_start: "e1" },
    },
  ]);

  await expect(stagedBytes({ trajectory: compacting, blobs: new Map() }, false)).rejects.toThrow(
    'the streaming writer spells step 1 of trajectory "other" as it arrives and resolves no compaction event range',
  );
  expect(atifText(compacting)).toContain('"event_id_start":"e1"');
});

// The message both consumers refuse a misnumbered stream with: the header numbers its steps apart from the
// declaration before them.
const MISNUMBERED_REFUSAL = 'trajectory "root" streamed its steps from 1 and its header from 3';

// A stream declaring its one trajectory's steps from 1 and a header numbering them from 3, fresh generators each call.
function misnumberedStream(): SessionStream {
  const header: Trajectory = { agent: { name: "example-agent" }, first_step_id: 3 };
  async function* steps(): AsyncGenerator<Step, Trajectory> {
    yield { source: "user", start_time: "2026-03-04T09:00:00Z" };

    return header;
  }
  async function* trajectories() {
    yield { trajectory_id: "root", first_step_id: 1, steps: steps() };

    return { meta: META, extensions: [], blobs: new Map() };
  }

  return { sessions: [], trajectories: trajectories() };
}

// A stream names where a trajectory's numbering starts before its steps and its header after them; the two must
// agree, or the step records carry ids the trajectory record disowns. The fold and the staged writer read one rule
// (numberedAlike), so a stream both consume refuses with one message from each.
test("a trajectory streamed under one numbering with a header declaring another is refused by the staged writer and by the fold alike", async () => {
  await expect(
    buffer(Readable.from(serializeAtifStream(misnumberedStream(), false))),
  ).rejects.toThrow(MISNUMBERED_REFUSAL);
  await expect(sessionDocumentOf(misnumberedStream())).rejects.toThrow(MISNUMBERED_REFUSAL);
});

// A refusal mid-way must return the store's generators, or what they hold open (a session file's handle in the
// claude-code reader) stays open until the collector finds it; the finally block of each generator says it ran.
test("a refusal mid-way through the stream returns the trajectory's steps and the stream's trajectories", async () => {
  const returned: string[] = [];
  async function* steps(): AsyncGenerator<Step, Trajectory> {
    try {
      yield { source: "user", start_time: "2026-03-04T09:00:00Z" };
      yield { source: "system", compaction: { trigger: "manual", event_id_end: "e2" } };
      yield { source: "user" };
    } finally {
      returned.push("steps");
    }

    return { agent: { name: "example-agent" } };
  }
  async function* trajectories() {
    try {
      yield { trajectory_id: "root", steps: steps() };
    } finally {
      returned.push("trajectories");
    }

    return { meta: META, extensions: [], blobs: new Map() };
  }

  await expect(
    buffer(
      Readable.from(serializeAtifStream({ sessions: [], trajectories: trajectories() }, false)),
    ),
  ).rejects.toThrow("resolves no compaction event range");
  expect(returned).toEqual(["steps", "trajectories"]);
});
