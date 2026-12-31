// What a harness reader may leave out and still get a valid file: the derived fields the writer fills, the
// invalid in-memory documents it refuses instead of writing, and the two on-disk shapes, a file with a blobs/
// tree and a .atif.tar.zst archive, each reading back to the same document and bytes.
import { expect, test } from "bun:test";
import {
  lstatSync,
  mkdirSync,
  mkdtempDisposableSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { blobPath, sha256Urn } from "../../../src/atif/document/blobs.ts";
import type {
  AtifTrajectory,
  DocumentMeta,
  Step,
  TrajectoryWithSteps,
} from "../../../src/atif/document/records.ts";
import { hydrate } from "../../../src/atif/v2/hydrate.ts";
import { parseAtifV2, readAtifFile } from "../../../src/atif/v2/read.ts";
import { readBack, writeAtifFile, writeAtifV2 } from "../../../src/atif/v2/write.ts";
import { deltaGrandchild } from "../../helpers/atif/lineage.ts";
import { refusal } from "../../helpers/atif/refusal.ts";
import { spelledTwice } from "../../helpers/atif/spelled_twice.ts";
import { atifText } from "../../helpers/atif/text.ts";
import { fifoReader, interruptedWrite, READY_THEN_HOLD } from "../../helpers/host/child.ts";
import { scaled } from "../../helpers/host/constants.ts";
import {
  byteNamesTaken,
  listed,
  needsByteNames,
  SPELLINGS,
  spelledDirectory,
} from "../../helpers/host/fs.ts";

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
const PNG = new TextEncoder().encode("example image bytes");
// The memory probe's document: PROBE_STEPS steps of PROBE_TEXT_BYTES of text each, spelled, written to a file,
// and held whole, under node (the shipped runtime) with the collector exposed, so each reading is the heap the
// process holds and not what it has yet to collect. Each text is decoded from a buffer, so it is one flat string:
// V8 builds a padEnd or a repeat as a rope and flattens it in place on its first stringify, which would read as
// the writer holding a copy.
const PROBE_STEPS = 320;
const PROBE_TEXT_BYTES = 100 * 1024;
// The check parses every spelled line back and held each parsed step until the last line, a second document beside
// the first, so a document half the heap ran out of it. The budget is this test's own parameter, in megabytes, and
// the document's text is half of it: the two copies and the runtime passed it, one copy and the runtime fit.
const BUDGET_STEPS = 1280;
const BUDGET_HEAP_MB = 256;

// The probe's document under node, the shipped runtime: `steps` steps of `textBytes` of text each, bound to
// `document`, the writer imported as `writeAtifFile` and `writeAtifV2`, the output path as `path`.
function probeDocument(steps: number, textBytes: number): string {
  return `
  const [, path] = process.argv;
  const { writeAtifFile, writeAtifV2 } = await import(${JSON.stringify(resolve(import.meta.dir, "../../../src/atif/v2/write.ts"))});
  const steps = Array.from({ length: ${steps} }, (_, index) => ({
    source: "user",
    start_time: "2026-03-04T09:00:00Z",
    end_time: "2026-03-04T09:00:00Z",
    content: [{ type: "text", text: Buffer.alloc(${textBytes}, 97 + (index % 26)).toString("latin1") }],
  }));
  const document = {
    meta: { schema_version: "ATIF-v2.0", document_type: "trajectories" },
    sessions: [],
    trajectories: [{ type: "trajectory", trajectory_id: "root", trajectory: { agent: { name: "probe" } }, steps }],
    extensions: [],
  };
`;
}

const WRITE_PROBE = `${probeDocument(PROBE_STEPS, PROBE_TEXT_BYTES)}
  const heapUsed = () => {
    gc();
    return process.memoryUsage().heapUsed;
  };
  const before = heapUsed();
  const text = writeAtifV2(document);
  const made = heapUsed() - before;
  await writeAtifFile(path, document);
  const written = heapUsed() - before;
  const held = [...text].join("");
  const whole = heapUsed() - before;
  process.stdout.write(JSON.stringify({ made, written, whole, length: held.length }));
`;
const BUDGET_PROBE = `${probeDocument(BUDGET_STEPS, PROBE_TEXT_BYTES)}
  await writeAtifFile(path, document);
`;
// A child under node, the shipped runtime, writing a document whose last record pauses on the pass that writes, so
// a signal finds the write in flight: ready is reported, then the pause it lands in.
const HELD_WRITE = `
  const [, path] = process.argv;
  const { writeAtifFile } = await import(${JSON.stringify(resolve(import.meta.dir, "../../../src/atif/v2/write.ts"))});
  const { spelledTwice } = await import(${JSON.stringify(resolve(import.meta.dir, "../../helpers/atif/spelled_twice.ts"))});
  const held = () => {
    ${READY_THEN_HOLD}
  };
  await writeAtifFile(path, spelledTwice(${JSON.stringify(BARE)}, held));
`;

// Each form of the file in each spelling of its directory (tests/helpers/host/fs.ts): the staged sibling and the
// blobs/ tree must land where the kernel puts the document, whatever the spelling.
const FORMS = ["run.atif.jsonl", "run.atif.tar.zst"];
const DESTINATIONS = FORMS.flatMap((name) =>
  SPELLINGS.map((spelling) => [name, spelling] as const),
);
const BYTE_NAMES = byteNamesTaken();

interface HeapGrowth {
  readonly made: number;
  readonly written: number;
  readonly whole: number;
  readonly length: number;
}

function withSteps(entry: TrajectoryWithSteps, steps: readonly Step[]): AtifTrajectory {
  return { ...BARE, trajectories: [{ ...entry, steps }] };
}

function heapGrowth(path: string): HeapGrowth {
  const child = Bun.spawnSync(
    ["node", "--expose-gc", "--input-type=module", "-e", WRITE_PROBE, path],
    { stdout: "pipe", stderr: "pipe" },
  );
  if (child.exitCode !== 0) throw new Error(child.stderr.toString());

  return JSON.parse(child.stdout.toString()) as HeapGrowth;
}

test("the writer derives every field the spec marks derived, and the result is the same bytes each time", () => {
  const text = atifText(BARE);
  const { document, warnings } = parseAtifV2(text);
  const [root, helper] = document.trajectories;
  const meta = JSON.parse(text.split("\n")[0] as string);

  expect(warnings).toEqual([]);
  expect(atifText(BARE)).toBe(text);
  expect(atifText(document)).toBe(text);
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

  expect(refusal(() => atifText(withSteps(root, steps))).rule).toBe(rule);
});

test("a .atif.jsonl with a blobs/ tree and a .atif.tar.zst read back to the same document and blob bytes", async () => {
  const blobs = new Map([[sha256Urn(PNG), PNG]]);
  const scratch = mkdtempSync(join(tmpdir(), "verbatim-atif-write-"));

  try {
    const plain = join(scratch, "run.atif.jsonl");
    const archive = join(scratch, "run.atif.tar.zst");
    await writeAtifFile(plain, BARE, blobs);
    await writeAtifFile(archive, BARE, blobs);

    const fromPlain = await readAtifFile(plain);
    const fromArchive = await readAtifFile(archive);
    const digest = sha256Urn(PNG);

    expect(readFileSync(join(scratch, blobPath(digest)))).toEqual(Buffer.from(PNG));
    expect(fromPlain.document).toEqual(fromArchive.document);
    expect(atifText(fromArchive.document)).toBe(readFileSync(plain, "utf8"));
    expect([fromPlain.blobs.get(digest), fromArchive.blobs.get(digest)]).toEqual([PNG, PNG]);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

// The blobs/ tree is the document's sibling, placed by the document's spelling with its last component replaced, as
// the staged sibling is: a lexical join of the directory and the tree collapsed a `..` after a linked directory into
// another directory, made it, and put the tree there, while the kernel put the document in the linked one.
for (const spelling of SPELLINGS) {
  test.skipIf(needsByteNames(spelling) && !BYTE_NAMES)(
    `a .atif.jsonl in a ${spelling} directory gets its blobs/ tree where the kernel puts the document, nothing where a lexical spelling would put it, and reads back`,
    async () => {
      using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-atif-write-"));
      const directory = spelledDirectory(scratch.path, spelling);
      const path = `${directory.spelled}/run.atif.jsonl`;
      const digest = sha256Urn(PNG);

      await writeAtifFile(path, BARE, new Map([[digest, PNG]]));

      expect(listed(directory.physical)).toEqual(["blobs", "run.atif.jsonl"]);
      expect(listed(scratch.path)).toEqual([...directory.laid]);
      expect(readFileSync(`${directory.spelled}/${blobPath(digest)}`)).toEqual(Buffer.from(PNG));
      expect((await readAtifFile(path)).blobs.get(digest)).toEqual(PNG);
    },
  );
}

// The blob tree went down before the staged write refused a destination that is no file, so a refused one left a
// blobs/ tree behind where the document never went: beside the directory `out`, under `out/` and `out/.` in out,
// under `out/..` in out too, the dot segment replaced by the tree's name.
test.each(["out", "out/", "out/.", "out/.."])(
  "a destination spelled %s is refused before the blobs/ tree is written, so nothing is left behind",
  async (ending) => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-atif-write-"));
    mkdirSync(join(scratch.path, "out"));

    await expect(
      writeAtifFile(`${scratch.path}/${ending}`, BARE, new Map([[sha256Urn(PNG), PNG]])),
    ).rejects.toThrow(/file to write/);
    expect([readdirSync(scratch.path), readdirSync(join(scratch.path, "out"))]).toEqual([
      ["out"],
      [],
    ]);
  },
);

// JSON.stringify would spell 1e20 as 100000000000000000000, an integer literal the reader refuses as past
// 2^53 - 1; the writer spells such a float in exponent notation so a read, write, read keeps the value.
test("a float of 1e20 in an opaque payload and in an extension record survives read, write, read", () => {
  const fixtures = join(import.meta.dir, "..", "..", "fixtures", "atif");
  const text = `${readFileSync(join(fixtures, "text-turn.atif.jsonl"), "utf8").replace(
    '"message_was_string":true}}}}\n{"type":"step"',
    '"message_was_string":true,"count":1e20}}}}\n{"type":"step"',
  )}{"type":"extension","trajectory_id":"sess-text-turn","extension":{"namespace":"com.example.big","data":{"count":1e20}}}\n`;

  const first = parseAtifV2(text);
  const written = atifText(first.document);
  const second = parseAtifV2(written);
  const step = first.document.trajectories[0]?.steps[0];

  expect(step?.extensions?.["com.harborframework.v1"]?.count).toBe(1e20);
  expect(written.match(/1e\+20/g)).toHaveLength(2);
  expect(second.document).toEqual(first.document);
  expect(atifText(second.document)).toBe(written);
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

  const { document: read } = parseAtifV2(atifText(document));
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

  const { document, warnings } = parseAtifV2(atifText(withSteps(root, steps)));
  const trajectory = document.trajectories[0]?.trajectory;

  expect(warnings).toEqual([]);
  expect([trajectory?.start_time, trajectory?.end_time]).toEqual([leap, midnight]);
  expect(trajectory?.final_metrics?.total_duration_ms).toBe(500);
});

// The document and every blob are checked before the first byte is written, so a refusal leaves the document
// already at the destination as it was: a blob that does not hash to its digest, and a document the reader would
// refuse, caught on the pass before the one that writes.
test.each([
  [
    "a blob that does not hash to its digest",
    BARE,
    new Map([[sha256Urn(PNG), new TextEncoder().encode("other bytes")]]),
    "blob-digest-mismatch",
  ],
  [
    "an action id reused across steps",
    withSteps(BARE.trajectories[0] as TrajectoryWithSteps, [
      USER_STEP,
      AGENT_STEP,
      { ...AGENT_STEP, content: [{ type: "action", action_id: "call-1" }] },
    ]),
    new Map(),
    "duplicate-action-id",
  ],
] as const)(
  "%s leaves the destination document untouched and writes no blobs/ tree",
  async (_name, document, blobs, rule) => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-atif-write-"));
    const plain = join(scratch.path, "run.atif.jsonl");
    writeFileSync(plain, "the previous document\n");

    await expect(writeAtifFile(plain, document, blobs)).rejects.toMatchObject({
      name: "AtifError",
      rule,
    });
    expect(readFileSync(plain, "utf8")).toBe("the previous document\n");
    expect(readdirSync(scratch.path)).toEqual(["run.atif.jsonl"]);
  },
);

// The pass that writes spells every line again, so a value whose spelling breaks there, after the check passed
// it, fails the write mid-stream: a direct write truncated the destination first and left what it had written.
for (const [name, spelling] of DESTINATIONS) {
  test.skipIf(needsByteNames(spelling) && !BYTE_NAMES)(
    `a spelling that breaks on the pass that writes ${name} in a ${spelling} directory leaves the destination as it was and no sibling beside it`,
    async () => {
      using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-atif-write-"));
      const directory = spelledDirectory(scratch.path, spelling).spelled;
      const path = `${directory}/${name}`;
      writeFileSync(path, "the previous document\n");
      const document = spelledTwice(BARE, () => {
        throw new Error("the spelling broke");
      });

      await expect(writeAtifFile(path, document)).rejects.toThrow("the spelling broke");
      expect(readFileSync(path, "utf8")).toBe("the previous document\n");
      expect(readdirSync(directory)).toEqual([name]);
    },
  );
}

// `from --out` may name a FIFO a reader waits on, so both forms reach it as a direct write did, where a rename
// would replace it with a file: the reader gets the bytes a regular destination gets.
test.each(["run.atif.jsonl", "run.atif.tar.zst"])(
  "a FIFO named %s receives the bytes a regular file gets, and stays a FIFO",
  async (name) => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-atif-write-"));
    const fifo = join(scratch.path, "fifo", name);
    const regular = join(scratch.path, "regular", name);
    mkdirSync(dirname(fifo));
    mkdirSync(dirname(regular));
    await using reader = fifoReader(fifo);

    await writeAtifFile(fifo, BARE);
    await writeAtifFile(regular, BARE);

    const received = Buffer.from(await new Response(reader.stdout).arrayBuffer());
    expect([await reader.exited, received.equals(readFileSync(regular))]).toEqual([0, true]);
    expect([readdirSync(dirname(fifo)), lstatSync(fifo).isFIFO()]).toEqual([[name], true]);
  },
);

// `from --out` may name a link whose target is not there yet; a direct write made the target through the link,
// where a rename over the link would put a file in the link's place.
test.each(["run.atif.jsonl", "run.atif.tar.zst"])(
  "a dangling link named %s gets its target written, the bytes a regular file gets, and stays a link",
  async (name) => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-atif-write-"));
    const link = join(scratch.path, name);
    const target = join(scratch.path, "real", name);
    const regular = join(scratch.path, "regular", name);
    mkdirSync(dirname(target));
    mkdirSync(dirname(regular));
    symlinkSync(target, link);

    await writeAtifFile(link, BARE);
    await writeAtifFile(regular, BARE);

    expect([
      lstatSync(link).isSymbolicLink(),
      readFileSync(target).equals(readFileSync(regular)),
    ]).toEqual([true, true]);
    expect([readdirSync(scratch.path).sort(), readdirSync(dirname(target))]).toEqual([
      ["real", "regular", name],
      [name],
    ]);
  },
);

// The ATIF writer's sibling goes with the temp module's roots on a signal, as the session writers' does; the pause
// in the last record's spelling holds the write in flight for it.
for (const [name, spelling] of DESTINATIONS) {
  test.skipIf(needsByteNames(spelling) && !BYTE_NAMES)(
    `a process ended by SIGTERM while writing ${name} in a ${spelling} directory leaves the destination as it was and no sibling beside it`,
    async () => {
      using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-atif-write-"));
      const path = `${spelledDirectory(scratch.path, spelling).spelled}/${name}`;
      writeFileSync(path, "the previous document\n");

      const left = await interruptedWrite(HELD_WRITE, path);

      expect(left.besideAtReady).toHaveLength(2);
      expect(left).toMatchObject({
        ready: "ready\n",
        ended: ["SIGTERM", ""],
        beside: [name],
        content: "the previous document\n",
      });
    },
  );
}

// A document's text can outgrow one string, so the writer gives its lines, one per record with its newline and the
// same on a second pass, and its byte count is what the second pass writes: tar sizes the document entry by it. A
// step text outside ASCII keeps the byte count apart from the character count.
test("the writer gives one line per record, the same lines on a second pass, and the byte count the written file has", async () => {
  const accented: Step = {
    ...USER_STEP,
    content: [{ type: "text", text: "Fix the failing test \u2713 \u00e9\u00e8" }],
  };
  const document = withSteps(BARE.trajectories[0] as TrajectoryWithSteps, [accented, AGENT_STEP]);
  const text = writeAtifV2(document);
  const lines = [...text];
  const joined = lines.join("");
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-atif-write-"));
  const path = join(scratch.path, "run.atif.jsonl");

  await writeAtifFile(path, document);

  expect(lines).toHaveLength(5);
  expect(lines.every((line) => line.endsWith("\n") && !line.slice(0, -1).includes("\n"))).toBe(
    true,
  );
  expect([...text]).toEqual(lines);
  expect(text.byteLength).toBe(Buffer.byteLength(joined));
  expect(text.byteLength).toBeGreaterThan(joined.length);
  expect(readFileSync(path, "utf8")).toBe(joined);
  expect(statSync(path).size).toBe(text.byteLength);
  expect(parseAtifV2(joined).warnings).toEqual([]);
});

// The writer spells a line as it is pulled and keeps none: what writeAtifV2 holds is the records' shells, a fraction
// of the text, and a write to a file leaves no more behind, where the text held whole (the control) is the file's
// size at least. Each reading follows a forced collection in a fresh process, so it is what is held and not what is
// yet to be collected; a document past the runtime's string limit is tests/scripts/build/large-session.test.ts.
test(
  "the writer holds the records' shells, not the text: a 32 MB document spelled and written grows the heap by a fraction of the file, held whole by the file or more",
  () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-atif-write-"));
    const path = join(scratch.path, "probe.atif.jsonl");

    const growth = heapGrowth(path);
    const { size } = statSync(path);

    expect(size).toBeGreaterThan(PROBE_STEPS * PROBE_TEXT_BYTES);
    expect(growth.length).toBe(size);
    expect(growth.made).toBeLessThan(size / 4);
    expect(growth.written).toBeLessThan(size / 4);
    expect(growth.whole).toBeGreaterThanOrEqual(size);
  },
  scaled(60_000),
);

test(
  "the writer checks and writes a document whose text is half the heap budget, which the check's second copy of every step ran out of",
  () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-atif-write-"));
    const path = join(scratch.path, "budget.atif.jsonl");

    const child = Bun.spawnSync(
      [
        "node",
        `--max-old-space-size=${BUDGET_HEAP_MB}`,
        "--input-type=module",
        "-e",
        BUDGET_PROBE,
        path,
      ],
      { stdout: "pipe", stderr: "pipe" },
    );

    expect([child.stderr.toString(), child.exitCode]).toEqual(["", 0]);
    expect(statSync(path).size).toBeGreaterThan(BUDGET_HEAP_MB * 1024 * 1024 * 0.4);
  },
  scaled(60_000),
);

// A Delta child with no steps of its own inherits up to its parent_step_id, which may itself be derived; a
// grandchild resolving through it needs the hydrated child, or the first write lacks the grandchild's
// parent_step_id and the next write adds it.
test("a Delta grandchild through an empty Delta child gets its parent step on the first write", () => {
  const first = atifText(deltaGrandchild());
  const read = parseAtifV2(first);
  const grandchild = read.document.trajectories.find(
    (entry) => entry.trajectory_id === "grandchild",
  );

  expect(grandchild?.trajectory.parent_step_id).toBe(2);
  expect(atifText(read.document)).toBe(first);
});

// The writer's manifest is its own, rebuilt from the body: a manifest a caller left in the meta is replaced for a
// file, an empty body getting none, where a document read back as given keeps it for the reader to judge.
test("a manifest given in the meta is replaced by the writer's own, none for an empty body, and judged as given on a read back", () => {
  const stale = { sessions: [{ type: "session", session_id: "s", session: {} }] };
  const document: AtifTrajectory = {
    meta: { ...META, manifest: stale } as DocumentMeta,
    sessions: [],
    trajectories: [],
    extensions: [],
  };

  expect([...writeAtifV2(document)][0]).toBe(`${JSON.stringify({ type: "meta", meta: META })}\n`);
  expect(refusal(() => readBack(document)).rule).toBe("invalid-manifest");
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

  const { document } = parseAtifV2(atifText(withSteps(root, steps)));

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
