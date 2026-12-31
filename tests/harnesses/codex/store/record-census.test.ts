// The retained-record census: every object a retained record of the fixtures holds (the rollout record, each
// step's, each part's and each call's, and every object beneath them, lists walked by element), three mutations
// at each that no reader gives back as given, and the one question of the walk's first pass: a mutation is named
// by the object's path or one above it (an extra key by its own path too), else it must come back on read as
// given, since a kept item and its elements, a context line's payload, the session_meta payload, and the opaque
// objects inside them (a sandbox policy, a world state, a passthrough, a retained source) are carried as read.
// Anything else is a silent drop. One pass at every mutation.
import { expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { getInUnsafe, setInUnsafe } from "@thi.ng/paths";
import type { AtifTrajectory } from "../../../../src/atif/document/records.ts";
import { VERBATIM_EXTENSION_NAMESPACE } from "../../../../src/atif/document/records.ts";
import { read } from "../../../../src/harnesses/codex/session/read.ts";
import { unsupportedFields } from "../../../../src/harnesses/codex/session/unsupported.ts";
import extension from "../../../../src/harnesses/codex/store/extension.schema.json" with {
  type: "json",
};
import rollout from "../../../../src/harnesses/codex/store/rollout.schema.json" with {
  type: "json",
};
import { type FieldKey, fieldKeys, fieldPath } from "../../../../src/harnesses/contract/paths.ts";
import type { SessionDocument } from "../../../../src/harnesses/contract/records.ts";
import { isJsonObject, type JsonObject, type JsonValue } from "../../../../src/shared/json.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { covered, objectPaths, RECORD_MUTATIONS, replacedAt } from "../../census/record-census.ts";
import { schemaObjects, uncoveredObjects } from "../../census/schema-objects.ts";
import { expectOnePass } from "../../contract/one-pass.ts";
import {
  FIXTURES,
  keptRecordIndex,
  type Line,
  linesOf,
  ordinalOf,
  REVERTED,
  readFixtureDocument,
  stepsOf,
  withHome,
  writeInto,
  writeRollout,
} from "../harness/fixtures.ts";

// Every test writes planted fixtures to a scratch home and reads them, so the file runs under the store cap.
setDefaultTimeout(STORE_CAP);

const NS = VERBATIM_EXTENSION_NAMESPACE;
const EXTRA_KEY = RECORD_MUTATIONS[0]?.[0];

/** The holders the reader writes a record on. */
type HolderKind = "rollout" | "step" | "part" | "call";

/** One retained record of a fixture: its holder's kind, where it sits under the document's trajectory, as keys and as the grammar spells it. */
interface Holder {
  readonly kind: HolderKind;
  readonly label: string;
  readonly keys: readonly FieldKey[];
  readonly path: string;
  readonly value: JsonValue;
}

/** The schema definition each holder's record is an instance of (the kept document extension's `extension.data` for the rollout record). */
const ROOT_OF: Readonly<Record<HolderKind, string>> = {
  rollout: "extension#/$defs/trajectory",
  step: "extension#/$defs/step",
  part: "extension#/$defs/part",
  call: "extension#/$defs/action",
};

// Every object the two schemas declare under the record roots (schema-objects.ts). The line union lists a
// response item line and a compacted line, which the context lines' type enum keeps out of a trajectory record;
// their payloads are reached through a kept item and a kept compaction.
const DECLARED = schemaObjects({
  documents: {
    rollout: rollout as unknown as JsonObject,
    extension: extension as unknown as JsonObject,
  },
  roots: Object.values(ROOT_OF),
  except: ["rollout#/$defs/responseItemLine", "rollout#/$defs/compactedLine"],
});

// Every retained record the reader emits, with its value: the rollout record, and each step's record, its parts'
// (an output part keeps none), and its calls'.
function holdersOf(document: SessionDocument): Holder[] {
  const kept = keptRecordIndex(document.trajectory);
  const sites: Omit<Holder, "value">[] = [
    {
      kind: "rollout",
      label: "rollout record",
      keys: ["extensions", kept, "extension", "data"],
      path: fieldPath("extensions", kept, "extension", "data"),
    },
  ];
  const at = (
    kind: HolderKind,
    label: string,
    keys: readonly FieldKey[],
  ): Omit<Holder, "value"> => ({
    kind,
    label,
    keys: ["trajectories", 0, "steps", ...keys, "extensions", NS],
    path: fieldPath("steps", ...keys, "extensions", NS),
  });
  for (const [i, step] of stepsOf(document).entries()) {
    sites.push(at("step", `step ${i}`, [i]));
    for (const j of (step.content ?? []).keys())
      sites.push(at("part", `part ${i}.${j}`, [i, "content", j]));
    for (const a of (step.actions ?? []).keys())
      sites.push(at("call", `call ${i}.${a}`, [i, "actions", a]));
  }

  return sites.flatMap((site) => {
    const value = getInUnsafe(document.trajectory, site.keys) as JsonValue | undefined;

    return value === undefined ? [] : [{ ...site, value }];
  });
}

/** The keys of an item line's metadata, and of a history metadata entry, the final pass settles, whatever they said. */
const SETTLED_HISTORY_KEYS = ["history_sequence", "sampled_through_sequence", "client_authored"];

// A value as the read back shows it, less the keys the writer settles there: an item line's and a history
// metadata entry's sequence numbers and authorship are the final pass's (numberHistory), not their own.
function unsettled(value: unknown, keys: readonly FieldKey[]): unknown {
  const metadata =
    keys.includes("replacement_history_metadata") ||
    (keys.at(-1) === "metadata" && keys.includes("line"));
  if (!metadata || !isJsonObject(value)) return value;

  return Object.fromEntries(
    Object.entries(value).filter(([key]) => !SETTLED_HISTORY_KEYS.includes(key)),
  );
}

// The holder's keys on the document read back: the rollout record at the index the reading gives it.
function keysOnReadBack(holder: Holder, back: SessionDocument): readonly FieldKey[] {
  return holder.keys[0] === "extensions"
    ? [holder.keys[0], keptRecordIndex(back.trajectory), ...holder.keys.slice(2)]
    : holder.keys;
}

// One mutation at one object of a holder's record: the label of a silent one, else nothing.
async function silentOne(
  holder: Holder,
  given: SessionDocument,
  home: string,
  keys: readonly FieldKey[],
  attempt: number,
): Promise<string | undefined> {
  const [mutation, mutate] = RECORD_MUTATIONS[attempt] as (typeof RECORD_MUTATIONS)[number];
  const label = `${holder.label} ${fieldPath(...keys) || "(record)"}: ${mutation}`;
  const value = replacedAt(holder.value, keys, mutate);
  const document: SessionDocument = {
    ...given,
    trajectory: setInUnsafe(given.trajectory, holder.keys, value) as AtifTrajectory,
  };
  const { paths } = expectOnePass(
    (reduced) => unsupportedFields(reduced, document.blobs),
    document.trajectory,
    label,
  );
  const target = [...fieldKeys(holder.path), ...keys];
  if (covered(paths, target, mutation === EXTRA_KEY ? "extra" : undefined)) return undefined;
  // The compaction's history is the steps' (GAPS compaction-retention): a kept history the steps no longer give
  // is rewritten from them, so a key planted inside it is not carried, and the walk cannot tell one from the
  // history the steps give without the writer's own build.
  if (mutation === EXTRA_KEY && keys.includes("replacement_history")) return undefined;

  // Let stand, the value is the reader's to carry: it comes back where it was, as given.
  const scratch = join(
    home,
    `${holder.label}-${fieldPath(...keys)}-${attempt}`.replaceAll(/\W/g, "_"),
  );
  const written = await writeInto(scratch, document);
  const back = await read(written.path);
  const at = [...keysOnReadBack(holder, back), ...keys];
  const carried =
    mutation === EXTRA_KEY
      ? getInUnsafe(back.trajectory, [...at, "extra"]) === 1
      : isDeepStrictEqual(unsettled(getInUnsafe(back.trajectory, at), keys), mutate({}));

  return carried ? undefined : `${label} (not as given on read back)`;
}

// The census of one holder: each object of its record under each mutation, the labels of the silent ones.
async function silentAt(holder: Holder, given: SessionDocument, home: string): Promise<string[]> {
  const silent: string[] = [];
  for (const keys of objectPaths(holder.value)) {
    for (const attempt of RECORD_MUTATIONS.keys()) {
      const label = await silentOne(holder, given, home, keys, attempt);
      if (label !== undefined) silent.push(label);
    }
  }

  return silent;
}

/** One census: the holders walked, the objects among them, and the labels of the silent mutations. */
interface Census {
  readonly holders: number;
  readonly objects: number;
  readonly silent: string[];
}

async function censusOf(document: SessionDocument, home: string): Promise<Census> {
  const holders = holdersOf(document);
  const silent: string[] = [];
  for (const holder of holders) silent.push(...(await silentAt(holder, document, home)));

  return {
    holders: holders.length,
    objects: holders.reduce((sum, holder) => sum + objectPaths(holder.value).length, 0),
    silent,
  };
}

// The fixtures whose retained records between them hold every record shape, with the holders and the objects each
// census walks: a text turn (a usage record), tool calls (calls and their outputs), a reasoning item with a
// custom call and an image, and a compaction (the compacted line, its history and its usage record).
const ROLLOUTS: readonly (readonly [rollout: string, holders: number, objects: number])[] = [
  ["text-turn.jsonl", 11, 90],
  ["tool-calls.jsonl", 19, 158],
  ["reasoning-and-custom-tool.jsonl", 15, 102],
  ["compaction.jsonl", 16, 143],
  ["openai.jsonl", 16, 142],
  [join("reverted", REVERTED.child), 15, 111],
  ["local-shell.jsonl", 14, 103],
  ["web-search.jsonl", 15, 104],
  ["carried-items.jsonl", 14, 121],
];

test.each(ROLLOUTS)(
  "%s: every object of every retained record is held: a mutation is named on pass one, or it comes back as given",
  async (rollout, holders, objects) => {
    const document = await readFixtureDocument(rollout);
    const census = await withHome((home) => censusOf(document, home));

    expect(census.silent).toEqual([]);
    expect([census.holders, census.objects]).toEqual([holders, objects]);
  },
);

/** A fixture's lines with instances of the declared objects the fixtures lack planted by hand. */
type Plant = (lines: Line[]) => Line[];

const SIX_COUNTS = [
  "input_tokens",
  "cached_input_tokens",
  "cache_write_input_tokens",
  "output_tokens",
  "reasoning_output_tokens",
  "total_tokens",
] as const;

function countsOf(input: number, output: number): Record<(typeof SIX_COUNTS)[number], number> {
  return {
    input_tokens: input,
    cached_input_tokens: 0,
    cache_write_input_tokens: 0,
    output_tokens: output,
    reasoning_output_tokens: 0,
    total_tokens: input + output,
  };
}

// A reasoning item's content elements of both kinds the serializer writes, and an additional_tools item as the
// last line (a bare step of its own), numbered after the last item.
function plantReasoningAndTools(lines: Line[]): Line[] {
  const reasoning = lines.find((line) => line.payload.type === "reasoning");
  const last = lines.at(-1);
  const lastItem = lines.findLast((line) => line.type === "response_item");
  const sequence = lastItem?.metadata?.history_sequence;
  if (reasoning === undefined || last === undefined || typeof sequence !== "number")
    throw new Error("no reasoning item, or no numbered last item");
  reasoning.payload.content = [
    { type: "reasoning_text", text: "The patch touches one file." },
    { type: "text", text: "One hunk, no tests." },
  ];

  return [
    ...lines,
    {
      timestamp: last.timestamp,
      type: "response_item",
      ordinal: lines.length,
      payload: {
        type: "additional_tools",
        id: "at_0001",
        role: "developer",
        tools: [
          {
            type: "function",
            name: "example_tool",
            description: "An example.",
            parameters: { type: "object", properties: {} },
          },
        ],
      },
      metadata: {
        history_sequence: sequence + 1,
        sampled_through_sequence: sequence,
        client_authored: false,
      },
    },
  ];
}

// An agent message part of the encrypted kind beside the text one, which the serializer writes when the provider
// returns the mail encrypted (`AgentMessageInputContent::EncryptedContent`).
function plantEncryptedMail(lines: Line[]): Line[] {
  const mail = lines.find((line) => line.payload.type === "agent_message");
  if (mail === undefined) throw new Error("no agent message");
  mail.payload.content = [
    ...(mail.payload.content as JsonObject[]),
    { type: "encrypted_content", encrypted_content: "ZXhhbXBsZS1tYWls" },
  ];

  return lines;
}

// A compaction's retained context and resume metadata, objects where the fixture has null, and on its first history
// entry a review id in each form the pinned ResponseItemId serializes: a string, and a structured id with its
// allocation.
function plantCompactionContext(lines: Line[]): Line[] {
  const compacted = lines.find((line) => line.type === "compacted");
  if (compacted === undefined) throw new Error("no compaction");
  compacted.payload.retained_context = {
    user_instructions: "Keep the answer short.",
    skills: [{ name: "example-skill", path: "/home/example/.codex/skills/example-skill/SKILL.md" }],
  };
  compacted.payload.resume_metadata = {
    compaction_turn_id: "00000000-0000-4000-8000-0000000000b6",
    trigger: { kind: "automatic" },
  };
  const entries = compacted.payload.replacement_history_metadata as JsonObject[];
  const [first] = entries;
  if (first === undefined) throw new Error("no history metadata");
  entries[0] = {
    ...first,
    guardian_review_ids: [
      "msg_dev_2",
      {
        id: "msg_example042",
        id_allocation: { prefix: "msg", salt: "example", ordinal: 42, value: 42 },
      },
    ],
  };

  return lines;
}

// A usage record no response claims: a second record of the turn right after the one the response took, with the
// turn's and the thread's totals summed over both and the later ordinals moved up.
function plantUnclaimedUsage(lines: Line[]): Line[] {
  const claimed = lines.findIndex((line) => line.type === "token_usage_record");
  const first = lines[claimed];
  if (first === undefined) throw new Error("no usage record");
  const second: Line = {
    ...first,
    ordinal: ordinalOf(first) + 1,
    payload: {
      ...first.payload,
      response_id: "resp_0002",
      usage: countsOf(30, 2),
      turn_token_usage: countsOf(150, 10),
      thread_token_usage: countsOf(150, 10),
    },
  };

  return [
    ...lines.slice(0, claimed + 1),
    second,
    ...lines.slice(claimed + 1).map((line) => ({ ...line, ordinal: ordinalOf(line) + 1 })),
  ];
}

// The events the replay reads that the fixtures lack, each held to its Rust struct's fields by the rollout
// schema: the turn events in the v2 spellings the decoder aliases (`task_started` and `task_complete` are the v1
// wire form), a user message event with its text, an abort naming its turn and its reason, and a rollback with its count.
function plantTurnEvents(lines: Line[]): Line[] {
  const last = lines.at(-1);
  if (last === undefined) throw new Error("no lines");
  const turnId = "00000000-0000-4000-8000-0000000000b1";
  const events = [
    { type: "turn_started", turn_id: turnId },
    { type: "turn_complete", turn_id: turnId },
    { type: "user_message", message: "Say hello.", kind: "plain" },
    { type: "turn_aborted", turn_id: turnId, reason: "interrupted" },
    { type: "thread_rolled_back", num_turns: 1 },
  ];

  return [
    ...lines,
    ...events.map((payload, index) => ({
      timestamp: last.timestamp,
      type: "event_msg",
      ordinal: lines.length + index,
      payload,
    })),
  ];
}

// The session_meta line's source in one of the tagged forms the pinned SessionSource serializes (the fixtures
// carry a plain string), beside the planting given.
function withSource(source: JsonObject, plant: Plant): Plant {
  return (lines) => {
    const meta = lines.find((line) => line.type === "session_meta");
    if (meta === undefined) throw new Error("no session_meta");
    meta.payload.source = source;

    return plant(lines);
  };
}

// The header's provenance in the variant the fixtures lack, Codex's `model` one naming the model.
function plantModelProvenance(lines: Line[]): Line[] {
  const meta = lines.find((line) => line.type === "session_meta");
  const base = meta?.payload.base_instructions;
  if (meta === undefined || !isJsonObject(base)) throw new Error("no base instructions");
  meta.payload.base_instructions = {
    ...base,
    provenance: { type: "model", model: "example-model" },
  };

  return lines;
}

// The plantings, each on the fixture whose shape it extends, with the holders and the objects each census walks.
const PLANTED: readonly (readonly [
  rollout: string,
  plant: Plant,
  holders: number,
  objects: number,
])[] = [
  [
    "reasoning-and-custom-tool.jsonl",
    withSource({ custom: "example-ide" }, plantReasoningAndTools),
    16,
    113,
  ],
  ["compaction.jsonl", withSource({ internal: "guardian" }, plantCompactionContext), 16, 150],
  [
    "text-turn.jsonl",
    withSource(
      {
        subagent: {
          thread_spawn: { parent_thread_id: "00000000-0000-4000-8000-000000000009", depth: 1 },
        },
      },
      (lines) => plantTurnEvents(plantUnclaimedUsage(lines)),
    ),
    11,
    108,
  ],
  [
    "tool-calls.jsonl",
    withSource({ subagent: { other: "example-agent" } }, plantModelProvenance),
    19,
    160,
  ],
  ["carried-items.jsonl", plantEncryptedMail, 14, 122],
];

// The fixture's lines with the planting, written under `home` and read.
async function plantedDocument(
  home: string,
  rollout: string,
  plant: Plant,
): Promise<SessionDocument> {
  return read(writeRollout(home, plant(linesOf(join(FIXTURES, rollout)))));
}

test.each(PLANTED)(
  "%s with the declared objects it lacks planted: every object of every retained record is held",
  async (rollout, plant, holders, objects) => {
    const census = await withHome(async (home) =>
      censusOf(await plantedDocument(home, rollout, plant), home),
    );

    expect(census.silent).toEqual([]);
    expect([census.holders, census.objects]).toEqual([holders, objects]);
  },
);

// Every object the two schemas declare under the record roots is an instance in some census record, the plantings
// included: an object none reaches is one no census walks (the shared coverage, schema-objects.ts).
test("every declared object of the record schemas is reached by a census record", async () => {
  const documents = await withHome(async (home) => [
    ...(await Promise.all(ROLLOUTS.map(([rollout]) => readFixtureDocument(rollout)))),
    ...(await Promise.all(
      PLANTED.map(([rollout, plant]) => plantedDocument(home, rollout, plant)),
    )),
  ]);
  const records = documents.flatMap((document) =>
    holdersOf(document).map((holder) => [ROOT_OF[holder.kind], holder.value] as const),
  );

  expect(uncoveredObjects(DECLARED, records)).toEqual([]);
});

// The rebuilt path: a kept reasoning item whose part changed renders anew from the part, nothing of its kept
// elements carried, so a key planted on one of them must be named on pass one (the element schema is closed and
// the record is not the reader's with it), else the writer would drop the key in silence.
test("a key planted on a kept reasoning element whose item renders anew is named on pass one", async () => {
  const document = await withHome((home) =>
    plantedDocument(home, "reasoning-and-custom-tool.jsonl", plantReasoningAndTools),
  );
  const response = stepsOf(document).findIndex((step) =>
    (step.content ?? []).some((part) => part.type === "reasoning"),
  );
  const partAt = (stepsOf(document)[response]?.content ?? []).findIndex(
    (part) => part.type === "reasoning",
  );
  const step = ["trajectories", 0, "steps", response];
  const element = [...step, "extensions", NS, "items", 0, "item", "content", 0];
  const planted = replacedAt(document.trajectory as unknown as JsonValue, element, (object) => ({
    ...object,
    extra: 1,
  }));
  const edited: SessionDocument = {
    ...document,
    trajectory: setInUnsafe(
      planted,
      [...step, "content", partAt, "reasoning", "text"],
      "Edited.",
    ) as AtifTrajectory,
  };
  const { paths } = expectOnePass(
    (reduced) => unsupportedFields(reduced, edited.blobs),
    edited.trajectory,
    "a kept reasoning element's key, the item rendered anew",
  );
  const target = [
    ...fieldKeys(fieldPath("steps", response, "extensions", NS)),
    ...element.slice(6),
  ];

  expect(covered(paths, target, "extra")).toBe(true);
});
