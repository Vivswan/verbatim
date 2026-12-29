// What a harness reader may leave out and still get a valid file: the derived fields the writer fills, the
// invalid in-memory documents it refuses instead of writing, and the two on-disk shapes, a file with a blobs/
// tree and a .atif.tar.zst archive, each reading back to the same document and bytes.
import { expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { blobPath, sha256Urn } from "../../../src/atif/document/blobs.ts";
import type {
  AtifTrajectory,
  Step,
  TrajectoryWithSteps,
} from "../../../src/atif/document/records.ts";
import { hydrate } from "../../../src/atif/v2/hydrate.ts";
import { parseAtifV2, readAtifFile } from "../../../src/atif/v2/read.ts";
import { writeAtifFile, writeAtifV2 } from "../../../src/atif/v2/write.ts";
import { refusal } from "../../helpers/atif/refusal.ts";

const META = { schema_version: "ATIF-v2.0", document_type: "trajectories" } as const;
const USER_STEP: Step = {
  source: "user",
  start_time: "2026-03-04T09:00:00Z",
  end_time: "2026-03-04T09:00:00Z",
  content: [{ type: "text", text: "Fix the failing test." }],
};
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
// A document as a harness reader hands it over: identities, steps, and the parent link, nothing derived.
const BARE: AtifTrajectory = {
  meta: META,
  sessions: [{ type: "session", session_id: "sess-1", session: { title: "A bare session" } }],
  trajectories: [
    {
      type: "trajectory",
      session_id: "sess-1",
      trajectory_id: "root",
      trajectory: { agent: { name: "example-agent", model: { name: "example-model" } } },
      steps: [USER_STEP, AGENT_STEP],
    },
    {
      type: "trajectory",
      session_id: "sess-1",
      trajectory_id: "helper",
      trajectory: {
        parent_trajectory_id: "root",
        parent_reason: "subagent",
        parent_action_id: "call-1",
        agent: { name: "helper-agent" },
      },
      steps: [CHILD_STEP],
    },
  ],
  extensions: [],
};
const ROOT_FINAL_METRICS = {
  total_steps: 2,
  total_llm_calls: 1,
  total_input_tokens: 100,
  total_output_tokens: 10,
  total_cache_read_tokens: 40,
  total_cost_usd: 0.5,
  total_duration_ms: 4000,
};
const HELPER_FINAL_METRICS = {
  total_steps: 1,
  total_llm_calls: 1,
  total_input_tokens: 20,
  total_output_tokens: 5,
  total_cost_usd: 0.25,
  total_duration_ms: 1000,
};
const SESSION_FINAL_METRICS = {
  total_steps: 3,
  total_llm_calls: 2,
  total_input_tokens: 120,
  total_output_tokens: 15,
  total_cache_read_tokens: 40,
  total_cost_usd: 0.75,
  total_duration_ms: 4000,
};

function withSteps(entry: TrajectoryWithSteps, steps: readonly Step[]): AtifTrajectory {
  return { ...BARE, trajectories: [{ ...entry, steps }] };
}

test("the writer derives every field the spec marks derived, and the result is the same bytes each time", () => {
  const text = writeAtifV2(BARE);
  const { document, warnings } = parseAtifV2(text);
  const [root, helper] = document.trajectories;
  const meta = JSON.parse(text.split("\n")[0] as string);

  expect(warnings).toEqual([]);
  expect(writeAtifV2(BARE)).toBe(text);
  expect(writeAtifV2(document)).toBe(text);
  expect(root?.trajectory).toEqual({
    ancestor_trajectory_ids: [],
    child_trajectory_ids: ["helper"],
    trajectory_depth: 0,
    status: "completed",
    start_time: "2026-03-04T09:00:00Z",
    end_time: "2026-03-04T09:00:04Z",
    agent: { name: "example-agent", model: { name: "example-model" } },
    first_step_id: 1,
    final_metrics: ROOT_FINAL_METRICS,
  });
  expect(helper?.trajectory).toEqual({
    parent_trajectory_id: "root",
    parent_reason: "subagent",
    parent_action_id: "call-1",
    parent_step_id: 2,
    ancestor_trajectory_ids: ["root"],
    trajectory_depth: 1,
    status: "completed",
    start_time: "2026-03-04T09:00:02Z",
    end_time: "2026-03-04T09:00:03Z",
    agent: { name: "helper-agent" },
    first_step_id: 1,
    final_metrics: HELPER_FINAL_METRICS,
  });
  expect(document.sessions).toEqual([
    {
      type: "session",
      session_id: "sess-1",
      session: {
        title: "A bare session",
        start_time: "2026-03-04T09:00:00Z",
        end_time: "2026-03-04T09:00:04Z",
        final_metrics: SESSION_FINAL_METRICS,
      },
    },
  ]);
  expect(meta.meta.manifest.trajectories).toEqual([
    {
      type: "trajectory",
      session_id: "sess-1",
      trajectory_id: "root",
      trajectory: {
        status: "completed",
        start_time: "2026-03-04T09:00:00Z",
        end_time: "2026-03-04T09:00:04Z",
        agent: { name: "example-agent", model: { name: "example-model" } },
        step_count: 2,
        first_step_id: 1,
      },
    },
    {
      type: "trajectory",
      session_id: "sess-1",
      trajectory_id: "helper",
      trajectory: {
        parent_trajectory_id: "root",
        parent_reason: "subagent",
        parent_step_id: 2,
        status: "completed",
        start_time: "2026-03-04T09:00:02Z",
        end_time: "2026-03-04T09:00:03Z",
        agent: { name: "helper-agent" },
        step_count: 1,
        first_step_id: 1,
      },
    },
  ]);
});

test.each([
  [
    "an action id reused across steps",
    [USER_STEP, AGENT_STEP, { ...AGENT_STEP, content: [{ type: "action", action_id: "call-1" }] }],
    "duplicate-action-id",
  ],
  [
    "a content marker naming an action the step lacks",
    [USER_STEP, { ...AGENT_STEP, actions: [] }],
    "unresolved-action-ref",
  ],
  [
    "a text part carrying a second payload",
    [{ ...USER_STEP, content: [{ type: "text", text: "x", data: { k: 1 } } as never] }],
    "invalid-content-part",
  ],
  [
    "token counts that break the inclusive invariant",
    [{ ...AGENT_STEP, metrics: { input_tokens: 10, cache_read_tokens: 40 } }],
    "non-inclusive-tokens",
  ],
] as const)("the writer refuses %s instead of writing it", (_name, steps, rule) => {
  const root = BARE.trajectories[0] as TrajectoryWithSteps;

  expect(refusal(() => writeAtifV2(withSteps(root, steps))).rule).toBe(rule);
});

test("a .atif.jsonl with a blobs/ tree and a .atif.tar.zst read back to the same document and blob bytes", () => {
  const png = new TextEncoder().encode("example image bytes");
  const blobs = new Map([[sha256Urn(png), png]]);
  const scratch = mkdtempSync(join(tmpdir(), "verbatim-atif-write-"));

  try {
    const plain = join(scratch, "run.atif.jsonl");
    const archive = join(scratch, "run.atif.tar.zst");
    writeAtifFile(plain, BARE, blobs);
    writeAtifFile(archive, BARE, blobs);

    const fromPlain = readAtifFile(plain);
    const fromArchive = readAtifFile(archive);
    const digest = sha256Urn(png);

    expect(readFileSync(join(scratch, blobPath(digest)))).toEqual(Buffer.from(png));
    expect(fromPlain.document).toEqual(fromArchive.document);
    expect(writeAtifV2(fromArchive.document)).toBe(readFileSync(plain, "utf8"));
    expect([fromPlain.blobs.get(digest), fromArchive.blobs.get(digest)]).toEqual([png, png]);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

// JSON.stringify would spell 1e20 as 100000000000000000000, an integer literal the reader refuses as past
// 2^53 - 1; the writer spells such a float in exponent notation so a read, write, read keeps the value.
test("a float of 1e20 in an opaque payload and in an extension record survives read, write, read", () => {
  const fixtures = join(import.meta.dir, "..", "..", "fixtures", "atif");
  const text = `${readFileSync(join(fixtures, "text-turn.atif.jsonl"), "utf8").replace(
    '"message_was_string":true}}}}\n{"type":"step"',
    '"message_was_string":true,"count":1e20}}}}\n{"type":"step"',
  )}{"type":"extension","trajectory_id":"sess-text-turn","extension":{"namespace":"com.example.big","data":{"count":1e20}}}\n`;

  const first = parseAtifV2(text);
  const written = writeAtifV2(first.document);
  const second = parseAtifV2(written);
  const step = first.document.trajectories[0]?.steps[0];

  expect(step?.extensions?.["com.harborframework.v1"]?.count).toBe(1e20);
  expect(written.match(/1e\+20/g)).toHaveLength(2);
  expect(second.document).toEqual(first.document);
  expect(writeAtifV2(second.document)).toBe(written);
});

// Two children a nanosecond apart tie on epoch milliseconds; the writer orders child_trajectory_ids by the
// timestamps as written, so the children's order in the file does not decide.
test("child_trajectory_ids follow the children's start times to the nanosecond, not the file order", () => {
  const child = (id: string, start: string, end = start): TrajectoryWithSteps => ({
    type: "trajectory",
    session_id: "sess-1",
    trajectory_id: id,
    trajectory: {
      parent_trajectory_id: "root",
      parent_reason: "subagent",
      agent: { name: "helper-agent" },
    },
    steps: [{ ...CHILD_STEP, start_time: start, end_time: end }],
  });
  const document: AtifTrajectory = {
    ...BARE,
    trajectories: [
      ...BARE.trajectories.slice(0, 1),
      child("later", "2026-03-04T09:00:02.000000001Z"),
      child("earlier", "2026-03-04T09:00:02Z", "2026-03-04T09:00:02.000000001Z"),
    ],
  };

  const { document: read } = parseAtifV2(writeAtifV2(document));
  const earlier = read.trajectories.find((entry) => entry.trajectory_id === "earlier");

  expect(read.trajectories[0]?.trajectory.child_trajectory_ids).toEqual(["earlier", "later"]);
  expect(earlier?.trajectory.final_metrics?.total_duration_ms).toBe(1e-6);
});

// A leap second, written 23:59:60, falls between 23:59:59 and the next midnight; through epoch milliseconds
// 23:59:60.5 lands after 00:00:00, which would invert the derived start and end and warn on the step order.
test("a step at 23:59:60.5Z precedes the next midnight: the derived start, end, and step order say so", () => {
  const leap = "2026-12-31T23:59:60.5Z";
  const midnight = "2027-01-01T00:00:00Z";
  const root = BARE.trajectories[0] as TrajectoryWithSteps;
  const steps = [
    { ...USER_STEP, start_time: leap, end_time: leap },
    { ...AGENT_STEP, start_time: midnight, end_time: midnight },
  ];

  const { document, warnings } = parseAtifV2(writeAtifV2(withSteps(root, steps)));
  const trajectory = document.trajectories[0]?.trajectory;

  expect(warnings).toEqual([]);
  expect([trajectory?.start_time, trajectory?.end_time]).toEqual([leap, midnight]);
  expect(trajectory?.final_metrics?.total_duration_ms).toBe(500);
});

// A blob that does not hash to its digest is refused before anything is written, so the document already at
// the destination survives the attempt.
test("a refused blob leaves the destination document untouched and writes no blobs/ tree", () => {
  const png = new TextEncoder().encode("example image bytes");
  const scratch = mkdtempSync(join(tmpdir(), "verbatim-atif-write-"));

  try {
    const plain = join(scratch, "run.atif.jsonl");
    writeFileSync(plain, "the previous document\n");
    const mislabeled = new Map([[sha256Urn(png), new TextEncoder().encode("other bytes")]]);

    expect(refusal(() => writeAtifFile(plain, BARE, mislabeled)).rule).toBe("blob-digest-mismatch");
    expect(readFileSync(plain, "utf8")).toBe("the previous document\n");
    expect(readdirSync(scratch)).toEqual(["run.atif.jsonl"]);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

// A Delta child with no steps of its own inherits up to its parent_step_id, which may itself be derived; a
// grandchild resolving through it needs the hydrated child, or the first write lacks the grandchild's
// parent_step_id and the next write adds it.
test("a Delta grandchild through an empty Delta child gets its parent step on the first write", () => {
  const delta = (
    id: string,
    parent: string,
    steps: readonly Step[],
    firstStepId?: number,
  ): TrajectoryWithSteps => ({
    type: "trajectory",
    session_id: "sess-1",
    trajectory_id: id,
    trajectory: {
      parent_trajectory_id: parent,
      parent_reason: "subagent",
      parent_action_id: "call-1",
      parent_steps_excluded: true,
      ...(firstStepId === undefined ? {} : { first_step_id: firstStepId }),
      agent: { name: "helper-agent" },
    },
    steps,
  });
  const document: AtifTrajectory = {
    ...BARE,
    trajectories: [
      ...BARE.trajectories.slice(0, 1),
      delta("child", "root", []),
      delta("grandchild", "child", [CHILD_STEP], 3),
    ],
  };

  const first = writeAtifV2(document);
  const read = parseAtifV2(first);
  const grandchild = read.document.trajectories.find(
    (entry) => entry.trajectory_id === "grandchild",
  );

  expect(grandchild?.trajectory.parent_step_id).toBe(2);
  expect(writeAtifV2(read.document)).toBe(first);
});

// A fraction of 320 digits is still a fraction; converting its remainder through doubles overflowed to NaN,
// which the writer then refused in its own output. The second row carries a sub-millisecond remainder.
test.each([
  ["5", 500],
  ["5005", 500.5],
])("a duration across a 320-digit fraction starting %s is %p ms, not NaN", (digits, ms) => {
  const root = BARE.trajectories[0] as TrajectoryWithSteps;
  const late = `2026-03-04T09:00:00.${digits.padEnd(320, "0")}Z`;
  const steps = [USER_STEP, { ...CHILD_STEP, start_time: late, end_time: late }];

  const { document } = parseAtifV2(writeAtifV2(withSteps(root, steps)));

  expect(document.trajectories[0]?.trajectory.final_metrics?.total_duration_ms).toBe(ms);
});

// Under recompute a child's declared start_time gives way to the derived one; ordering the children by the
// declared one first would put them one way on the first run and the other way once it had been replaced.
test("child_trajectory_ids under recompute follow the derived starts and hold across a second run", () => {
  const child = (id: string, start: string, declared?: string): TrajectoryWithSteps => ({
    type: "trajectory",
    session_id: "sess-1",
    trajectory_id: id,
    trajectory: {
      parent_trajectory_id: "root",
      parent_reason: "subagent",
      ...(declared === undefined ? {} : { start_time: declared }),
      agent: { name: "helper-agent" },
    },
    steps: [{ ...CHILD_STEP, start_time: start, end_time: start }],
  });
  const document: AtifTrajectory = {
    ...BARE,
    trajectories: [
      ...BARE.trajectories.slice(0, 1),
      child("declared-late", "2026-03-04T09:00:01Z", "2026-03-04T09:00:03Z"),
      child("middle", "2026-03-04T09:00:02Z"),
    ],
  };

  const once = hydrate(document, { recompute: true });
  const twice = hydrate(once, { recompute: true });

  expect(once.trajectories[0]?.trajectory.child_trajectory_ids).toEqual([
    "declared-late",
    "middle",
  ]);
  expect(twice.trajectories[0]?.trajectory.child_trajectory_ids).toEqual(
    once.trajectories[0]?.trajectory.child_trajectory_ids,
  );
});
