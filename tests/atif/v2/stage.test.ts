// The staged writer and the whole writer are two ways to spell one file: a document streamed through the first
// must give the bytes the second gives it, jsonl and archive, and refuse what the second refuses at the same line,
// or `from` on a store that streams writes another file than `from` on one that reads whole. Nothing else holds the
// two together: the step records are spelled before the headers exist, and the headers from summaries.
import { expect, setDefaultTimeout, test } from "bun:test";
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
import { type AtifError, V1_EXTENSION_NAMESPACE } from "../../../src/atif/document/records.ts";
import { hydrationStep } from "../../../src/atif/v2/hydrate.ts";
import {
  recordSpelling,
  type Staging,
  serializeAtifStream,
  stagedPieces,
  writeAtifStream,
} from "../../../src/atif/v2/stage.ts";
import { stringifyRecord, writeAtifFile, writeAtifV2 } from "../../../src/atif/v2/write.ts";
import { readSession } from "../../../src/harnesses/claude-code/session/read.ts";
import type {
  SessionDocument,
  SessionStream,
} from "../../../src/harnesses/contract/records/records.ts";
import { sessionDocumentOf, streamOf } from "../../../src/harnesses/contract/records/stream.ts";
import { type JsonObject, losslessJson } from "../../../src/shared/json.ts";
import { FULL_SESSION } from "../../harnesses/claude-code/harness/fixtures.ts";
import { deltaGrandchild } from "../../helpers/atif/lineage.ts";
import { refusal, rejection } from "../../helpers/atif/refusal.ts";
import { atifText } from "../../helpers/atif/text.ts";
import { STORE_CAP } from "../../helpers/host/constants.ts";
import { tmpdirScope } from "../../helpers/host/env.ts";

setDefaultTimeout(STORE_CAP);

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

// The NDJSON byte stream's pieces, each decoded, as serializeAtifStream gives them: the headers a line a piece, the
// staged steps as the staged bytes come, so the pieces are held to their concatenation, not to a line each.
async function stagedChunks(session: SessionDocument): Promise<string[]> {
  const chunks = await Array.fromAsync(serializeAtifStream(streamOf(session), false));

  return chunks.map((chunk) => Buffer.from(chunk).toString("utf8"));
}

const FULL = await readSession(FULL_SESSION);
// A meta field the reader does not know is a warning on both writers, not a refusal (the reader's leniency).
const UNKNOWN_META: AtifTrajectory = {
  ...EVERY_KIND,
  meta: { ...EVERY_KIND.meta, future_hint: "v2.1-preview" } as AtifTrajectory["meta"],
};
// A field left undefined spells as absent, so the record as spelled is what both writers hold to the rules.
const UNDEFINED_METRIC: AtifTrajectory = withOtherSteps([
  {
    source: "agent",
    start_time: "2026-03-04T10:00:00Z",
    content: [{ type: "text", text: "Counted." }],
    metrics: { input_tokens: 10, output_tokens: 1, extra: undefined } as unknown as Step["metrics"],
  },
]);
// A tool call's arguments as a wire body spells them, a negative zero and a fraction past the double's digits kept
// as their text (losslessJson); JSON.stringify spells a kept literal as that text, so both writers write the wire's
// spelling. An integer past 2^53 is kept the same way, and the reader refuses its digits in any slot, so neither
// writer writes it.
const KEPT_ARGUMENTS = losslessJson('{"zero":-0,"ratio":0.1234567890123456789}') as JsonObject;
const KEPT_LITERALS: AtifTrajectory = withOtherSteps([
  {
    source: "agent",
    start_time: "2026-03-04T10:00:00Z",
    content: [{ type: "action", action_id: "call-1" }],
    actions: [{ action_id: "call-1", name: "shell", arguments: KEPT_ARGUMENTS }],
  },
]);
const DOCUMENTS: readonly (readonly [name: string, session: SessionDocument])[] = [
  ["every record kind", { trajectory: EVERY_KIND, blobs: new Map() }],
  ["every record kind under an unknown meta field", { trajectory: UNKNOWN_META, blobs: new Map() }],
  [
    "a step with a metrics field left undefined",
    { trajectory: UNDEFINED_METRIC, blobs: new Map() },
  ],
  [
    "a tool call whose arguments carry kept number literals",
    { trajectory: KEPT_LITERALS, blobs: new Map() },
  ],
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
    expect((await stagedChunks(session)).join("")).toBe(
      [...writeAtifV2(session.trajectory)].join(""),
    );
    expect(await stagedBytes(session, true)).toEqual(readFileSync(join(whole, "run.atif.tar.zst")));
    for (const [digest, bytes] of session.blobs) {
      expect(readFileSync(join(staged, blobPath(digest))).equals(bytes)).toBe(true);
    }
    expect(tmp.leftovers()).toEqual(["staged", "whole"]);
  },
);

// Steps the whole writer refuses at a line are refused by the staged writer at the same rule and line, the one
// place both must name. The record check holds each step as it is spelled: the schema (a media part without its
// source) and the reader's reading of the spelling (an integer past the safe range in exponent notation). The
// document check holds the summaries and the headers: a marker naming an action the step does not declare, and
// the same integer reading on a header once the counts are summed.
const PAST_SAFE = Number.MAX_SAFE_INTEGER + 1;
const NULL_PART: Step = {
  source: "user",
  start_time: "2026-03-04T10:00:00Z",
  content: [null as unknown as ContentPart],
};
const REFUSED: readonly (readonly [name: string, steps: readonly Step[], rule: RuleSlug])[] = [
  [
    "a content marker naming an action the step does not declare",
    [
      {
        source: "agent",
        start_time: "2026-03-04T10:00:00Z",
        content: [{ type: "action", action_id: "never-declared" }],
      },
    ],
    "unresolved-action-ref",
  ],
  [
    "a media part without its source",
    [
      {
        source: "user",
        start_time: "2026-03-04T10:00:00Z",
        content: [{ type: "image" } as unknown as ContentPart],
      },
    ],
    "invalid-content-part",
  ],
  [
    "a media part whose source is null",
    [
      {
        source: "user",
        start_time: "2026-03-04T10:00:00Z",
        content: [{ type: "image", source: null } as unknown as ContentPart],
      },
    ],
    "invalid-content-part",
  ],
  ["a part that is null", [NULL_PART], "invalid-content-part"],
  [
    "a model context window past the safe integer range",
    [
      {
        source: "agent",
        start_time: "2026-03-04T10:00:00Z",
        content: [{ type: "text", text: "Sized." }],
        model: { name: "example-model", context_window_tokens: PAST_SAFE },
      },
    ],
    "schema-violation",
  ],
  [
    "two responses whose input counts sum past the safe integer range on the trajectory's header",
    [
      {
        source: "agent",
        start_time: "2026-03-04T10:00:00Z",
        content: [{ type: "text", text: "One." }],
        metrics: { input_tokens: PAST_SAFE / 2, output_tokens: 1 },
      },
      {
        source: "agent",
        start_time: "2026-03-04T10:00:01Z",
        content: [{ type: "text", text: "Two." }],
        metrics: { input_tokens: PAST_SAFE / 2, output_tokens: 1 },
      },
    ],
    "schema-violation",
  ],
];

test.each(REFUSED)(
  "the staged writer refuses %s as the whole writer does, at the same rule and line, and leaves no temp root behind the refusal",
  async (_name, steps, rule) => {
    const marked = withOtherSteps(steps);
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

// Six texts of 8 KiB each: a record past json-ext's buffer, which it spells in several pieces.
const LONG_TEXTS: { type: "text"; text: string }[] = Array.from({ length: 6 }, (_, index) => ({
  type: "text",
  text: String.fromCharCode(97 + index).repeat(8 * 1024),
}));

// A step record the engine cannot spell as one string (JSON.stringify raises RangeError past its maximum string)
// is spelled in pieces that concatenate to the one string JSON.stringify would give, through @discoveryjs/json-ext,
// several pieces for a record past the library's buffer; the pieces carry no raw JSON, so an integer past the safe
// range and below 1e21, which the one-string spelling writes in exponent notation, is refused by name there, while
// one from 1e21 is spelled in exponent notation by both and goes through. A kept number literal, which the
// one-string spelling writes as its text, is refused by name there too. The engine's refusal is stood in for by a
// spelling that raises it.
test("a record the engine refuses to spell as one string comes in pieces that concatenate to its text, an unsafe integer below 1e21 or a kept number literal refused by name and one from 1e21 spelled as the one string spells it", () => {
  const record = {
    type: "step",
    trajectory_id: "root",
    step: { source: "user", start_time: "2026-03-04T09:00:00Z", content: LONG_TEXTS },
  };
  const refusing = () => {
    throw new RangeError("Invalid string length");
  };

  expect(recordSpelling(record)).toEqual({ text: JSON.stringify(record) });
  const spelling = recordSpelling(record, refusing);
  if (!("pieces" in spelling)) throw new Error("spelled as one string");
  const pieces = [...spelling.pieces];
  expect(pieces.length).toBeGreaterThan(1);
  expect(pieces.join("")).toBe(JSON.stringify(record));
  const big = Number.MAX_SAFE_INTEGER + 2;
  const unsafe = recordSpelling({ ...record, big }, refusing);
  if (!("pieces" in unsafe)) throw new Error("spelled as one string");
  expect(() => [...unsafe.pieces]).toThrow(
    `no piece holds the integer ${big}, past the safe range`,
  );
  for (const big of [1e21, -1e21]) {
    const exponent = { ...record, big };
    const spelledExponent = recordSpelling(exponent, refusing);
    if (!("pieces" in spelledExponent)) throw new Error("spelled as one string");
    expect([...spelledExponent.pieces].join("")).toBe(stringifyRecord(exponent));
    expect(stringifyRecord(exponent)).toContain(`"big":${big < 0 ? "-" : ""}1e+21`);
  }
  const below = recordSpelling({ ...record, big: 1e20 }, refusing);
  if (!("pieces" in below)) throw new Error("spelled as one string");
  expect(() => [...below.pieces]).toThrow(
    `no piece holds the integer ${1e20}, past the safe range`,
  );
  // The fraction alone, since the walk refuses at its first literal and the staging test meets the zero.
  const kept = { ...record, kept: { ratio: losslessJson("0.1234567890123456789") } };
  const keptText = recordSpelling(kept);
  if (!("text" in keptText)) throw new Error("spelled in pieces");
  expect(keptText.text).toContain('"kept":{"ratio":0.1234567890123456789}');
  const keptPieces = recordSpelling(kept, refusing);
  if (!("pieces" in keptPieces)) throw new Error("spelled as one string");
  expect(() => [...keptPieces.pieces]).toThrow(
    "no piece holds the kept number literal 0.1234567890123456789",
  );
  expect(() =>
    recordSpelling(record, () => {
      throw new Error("another failure");
    }),
  ).toThrow("another failure");
});

// A stream names where a trajectory's numbering starts before its steps and its header after them; the two must
// agree, or the step records carry ids the trajectory record disowns. The fold and the staged writer read one rule
// (numberedAlike), so a stream both consume refuses with one message from each.
test("a trajectory streamed under one numbering with a header declaring another is refused by the staged writer and by the fold alike", async () => {
  await expect(
    buffer(Readable.from(serializeAtifStream(misnumberedStream(), false))),
  ).rejects.toThrow(new Error(MISNUMBERED_REFUSAL));
  await expect(sessionDocumentOf(misnumberedStream())).rejects.toThrow(
    new Error(MISNUMBERED_REFUSAL),
  );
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

// The staging write can fail under the generators (a full disk), and the pipeline then returns the pieces
// generator mid-way (Readable.from's destroy calling the iterator's return, observed on node 24 and bun): the return
// reaches the trajectory's steps through the delegation, so the store's generators and what they hold open go; the
// finally block of each says it ran.
test("a return of the staged pieces mid-way returns the trajectory's steps and the stream's trajectories", async () => {
  const returned: string[] = [];
  async function* steps(): AsyncGenerator<Step, Trajectory> {
    try {
      yield { source: "user", start_time: "2026-03-04T09:00:00Z" };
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
  const staging: Staging = { trajectories: [], bytes: 0, line: 1, tail: undefined };
  const pieces = stagedPieces({ sessions: [], trajectories: trajectories() }, staging);

  expect((await pieces.next()).done).toBe(false);
  await pieces.return(undefined);
  expect(returned).toEqual(["steps", "trajectories"]);
});

// The chunked spelling stages the one-string spelling's bytes, record by record (a record past json-ext's buffer
// in several pieces), and a record the rules refuse is refused at the same rule and line through the record itself
// (checkedRecord), since no line of it exists. The engine's refusal is stood in for by a spelling that raises it.
test("the staged pieces spelled in pieces are the one-string staging's bytes, and a step the rules refuse is refused at its line all the same", async () => {
  const refusing = () => {
    throw new RangeError("Invalid string length");
  };
  const stagedText = async (session: SessionDocument, spell?: () => string) => {
    const stream = streamOf(session);
    const staging: Staging = {
      trajectories: [],
      bytes: 0,
      line: 1 + stream.sessions.length,
      tail: undefined,
    };
    const pieces = await Array.fromAsync(stagedPieces(stream, staging, spell));

    return { text: pieces.join(""), bytes: staging.bytes, pieces: pieces.length };
  };
  const long: Step = { source: "user", start_time: "2026-03-04T10:00:00Z", content: LONG_TEXTS };
  const session: SessionDocument = { trajectory: withOtherSteps([long]), blobs: new Map() };
  const whole = await stagedText(session);
  const inPieces = await stagedText(session, refusing);
  expect(inPieces.text).toBe(whole.text);
  expect(inPieces.bytes).toBe(whole.bytes);
  expect(inPieces.pieces).toBeGreaterThan(whole.pieces);

  const undefinedField: SessionDocument = { trajectory: UNDEFINED_METRIC, blobs: new Map() };
  expect((await stagedText(undefinedField, refusing)).text).toBe(
    (await stagedText(undefinedField)).text,
  );

  // The three refusals of one document: the whole writer's (its entry point wraps the reader's error in its own
  // prefix, refusedForWrite), the one-string staging's, and the staging in pieces' (the staging generator raises
  // the reader's error itself).
  const threeWays = async (trajectory: AtifTrajectory) => {
    const session: SessionDocument = { trajectory, blobs: new Map() };

    return {
      whole: refusal(() => atifText(trajectory)),
      direct: await rejection(stagedText(session)),
      chunked: await rejection(stagedText(session, refusing)),
    };
  };
  const named = ({ rule, line }: AtifError) => [rule, line];
  const refused = await threeWays(withOtherSteps([NULL_PART]));
  expect(named(refused.direct)).toEqual(named(refused.whole));
  expect([named(refused.chunked), refused.chunked.message]).toEqual([
    named(refused.whole),
    refused.direct.message,
  ]);

  // An integer past the safe range in an integer-typed field the rollups never sum (a step's model's context
  // window): the whole writer spells it in exponent notation and refuses the spelling at the schema; the staging
  // in pieces threw a plain error from its spelling instead, so the record check refuses it first.
  const window = Number.MAX_SAFE_INTEGER + 3;
  const unsafe: Step = {
    ...CHILD_STEP,
    model: { name: "example-model", context_window_tokens: window },
  };
  const overflow = await threeWays(withOtherSteps([unsafe]));
  expect([overflow.whole.rule, overflow.whole.message]).toEqual([
    "schema-violation",
    expect.stringContaining(
      `context_window_tokens is written as ${window.toExponential()}, not an integer`,
    ),
  ]);
  expect(named(overflow.direct)).toEqual(named(overflow.whole));
  expect([named(overflow.chunked), overflow.chunked.message]).toEqual([
    named(overflow.whole),
    overflow.direct.message,
  ]);

  // A kept number literal in a tool call's arguments: the one-string staging spells the wire's text, and the
  // staging in pieces refuses it by name, since json-ext would spell it as an object.
  const keptSession: SessionDocument = { trajectory: KEPT_LITERALS, blobs: new Map() };
  expect((await stagedText(keptSession)).text).toContain(
    '"arguments":{"zero":-0,"ratio":0.1234567890123456789}',
  );
  await expect(stagedText(keptSession, refusing)).rejects.toThrow(
    "no piece holds the kept number literal -0",
  );
});

// A step's summary carries what the rollups and the document rules read and nothing a step can make large: of its
// metrics, and of each action's, the counts, the cost and the granular items' same fields; of a compaction its
// range; of its extensions the v1 inference count. So the summary's spelling in the check stays one string
// whatever the step's metrics, actions or compaction carried.
test("the hydration summary keeps of a step's metrics, compaction and extensions what is read, not their payloads", () => {
  const step: Step = {
    source: "agent",
    start_time: "2026-03-04T09:00:00Z",
    metrics: {
      input_tokens: 1,
      output_tokens: 2,
      cost_usd: 0.5,
      granular: [{ model_name: "example-model", modality: "text", input_tokens: 1, cost_usd: 0.1 }],
      extensions: { "com.example.note": { payload: "x".repeat(64) } },
    },
    compaction: {
      trigger: "manual",
      summary: "y".repeat(64),
      event_id_start: "e1",
      step_id_end: 3,
      compaction_trajectory_id: "root",
    },
    actions: [
      {
        action_id: "call-1",
        name: "shell",
        arguments: { command: "bun test" },
        output: [{ type: "text", text: "1 pass" }],
        metrics: {
          input_tokens: 3,
          output_tokens: 1,
          extensions: { "com.example.note": { payload: "w".repeat(64) } },
        },
        extensions: { "com.example.note": { payload: "w".repeat(64) } },
      },
    ],
    extensions: {
      [V1_EXTENSION_NAMESPACE]: { llm_call_count: 2, note: "z" },
      "com.example.note": { payload: "z".repeat(64) },
    },
  };

  expect(hydrationStep(step)).toEqual({
    source: "agent",
    start_time: "2026-03-04T09:00:00Z",
    metrics: {
      input_tokens: 1,
      output_tokens: 2,
      cost_usd: 0.5,
      granular: [{ model_name: "example-model", modality: "text", input_tokens: 1, cost_usd: 0.1 }],
    },
    compaction: { event_id_start: "e1", step_id_end: 3 },
    actions: [
      { action_id: "call-1", name: "shell", metrics: { input_tokens: 3, output_tokens: 1 } },
    ],
    extensions: { [V1_EXTENSION_NAMESPACE]: { llm_call_count: 2 } },
  });
});
