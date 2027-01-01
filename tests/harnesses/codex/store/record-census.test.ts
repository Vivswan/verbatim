// The retained-record census: every object a retained record of the fixtures holds (the rollout record, each
// step's, each part's and each call's, and every object beneath them, lists walked by element), under three
// mutations at each that no reader gives back as given, one pass at every mutation.
//
// The one question of the walk's first pass: a mutation is named by the object's path or one above it (an extra
// key by its own path too), else it must come back on read as given. Anything else is a silent drop.
//
// Carried as read, so they come back as given: a kept item and its elements, a context line's payload, the
// session_meta payload, and the opaque objects inside them (a sandbox policy, a world state, a passthrough, a
// retained source).
import { expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { getInUnsafe } from "@thi.ng/paths";
import { omit } from "es-toolkit";
import { VERBATIM_EXTENSION_NAMESPACE } from "../../../../src/atif/document/records.ts";
import { read } from "../../../../src/harnesses/codex/session/read.ts";
import extension from "../../../../src/harnesses/codex/store/extension.schema.json" with {
  type: "json",
};
import rollout from "../../../../src/harnesses/codex/store/rollout.schema.json" with {
  type: "json",
};
import { unsupportedFields } from "../../../../src/harnesses/codex/walk/walk.ts";
import type { SessionDocument } from "../../../../src/harnesses/contract/records/records.ts";
import { documentKeys } from "../../../../src/harnesses/contract/walk/paths.ts";
import {
  type FieldKey,
  fieldKeys,
  fieldPath,
  isJsonObject,
  type JsonObject,
  type JsonValue,
} from "../../../../src/shared/json.ts";
import { expectOnePass } from "../../../helpers/contract/one-pass.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import {
  covered,
  type ObjectEntry,
  objectEntries,
  RECORD_MUTATIONS,
} from "../../census/record-census.ts";
import { planted } from "../../census/record-contract.ts";
import { schemaObjects, uncoveredObjects } from "../../census/schema-objects.ts";
import {
  FIXTURES,
  keptRecordIndex,
  type Line,
  linesOf,
  ordinalOf,
  REVERTED,
  readFixtureDocument,
  stepsOf,
  WORKSPACE,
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

/** One retained record of a fixture: its holder's kind, where it sits as the grammar spells it and as the document's keys (`documentKeys` of the path), and its value. */
interface Holder {
  readonly kind: HolderKind;
  readonly label: string;
  readonly path: string;
  readonly keys: readonly FieldKey[];
  readonly value: JsonValue;
}

/** A holder before its keys and value are read off the document. */
type Site = Omit<Holder, "keys" | "value">;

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

// The grammar's path of the rollout record: the kept document extension's data, at the index the reading gives it.
function rolloutPath(document: SessionDocument): string {
  return fieldPath("extensions", keptRecordIndex(document.trajectory), "extension", "data");
}

// Every retained record the reader emits, with its value: the rollout record, and each step's record, its parts'
// (an output part keeps none), and its calls'.
function holdersOf(document: SessionDocument): Holder[] {
  const sites: Site[] = [{ kind: "rollout", label: "rollout record", path: rolloutPath(document) }];
  const at = (kind: HolderKind, label: string, keys: readonly FieldKey[]): Site => ({
    kind,
    label,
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
    const keys = documentKeys(document.trajectory, site.path);
    const value = getInUnsafe(document.trajectory, keys) as JsonValue | undefined;

    return value === undefined ? [] : [{ ...site, keys, value }];
  });
}

// The final pass settles an item line's sequence numbers and carries its authorship as read.
const SETTLED_LINE_KEYS = ["history_sequence", "sampled_through_sequence"];

// A history entry's authorship is settled too: a rebuilt history takes the kept entry's flag, else false.
const SETTLED_HISTORY_KEYS = [...SETTLED_LINE_KEYS, "client_authored"];

// A value, read back or planted, less the keys the writer settles there (numberHistory): an item line's and a
// history metadata entry's sequence numbers are the final pass's, and a history entry's authorship too.
function unsettled(value: unknown, keys: readonly FieldKey[]): unknown {
  const history = keys.includes("replacement_history_metadata");
  const line = keys.at(-1) === "metadata" && keys.includes("line");
  if ((!history && !line) || !isJsonObject(value)) return value;

  return omit(value, history ? SETTLED_HISTORY_KEYS : SETTLED_LINE_KEYS);
}

// The holder's keys on the document read back: the rollout record at the index the reading gives it.
function keysOnReadBack(holder: Holder, back: SessionDocument): readonly FieldKey[] {
  return holder.kind === "rollout" ? documentKeys(back.trajectory, rolloutPath(back)) : holder.keys;
}

// One mutation at one object of a holder's record: the label of a silent one, else nothing.
async function silentOne(
  holder: Holder,
  given: SessionDocument,
  home: string,
  { keys, object }: ObjectEntry,
  attempt: number,
): Promise<string | undefined> {
  const [mutation, mutate] = RECORD_MUTATIONS[attempt] as (typeof RECORD_MUTATIONS)[number];
  const label = `${holder.label} ${fieldPath(...keys) || "(record)"}: ${mutation}`;
  const mutated = mutate(object);
  const document = planted(given, [...holder.keys, ...keys], mutated);
  const { paths } = expectOnePass(
    (reduced) => unsupportedFields(reduced, WORKSPACE, document.blobs),
    document.trajectory,
    label,
  );
  const target = [...fieldKeys(holder.path), ...keys];
  if (covered(paths, target, mutation === EXTRA_KEY ? "extra" : undefined)) return undefined;
  // The compaction's history is the steps' (GAPS compaction-retention): a kept history the steps no longer give
  // is rewritten from them, so a key planted inside it is not carried, and the walk cannot tell one from the
  // history the steps give without the writer's own build.
  if (mutation === EXTRA_KEY && keys.includes("replacement_history")) return undefined;

  // Let stand, the value is the reader's to carry: it comes back where it was, as planted, the keys the writer
  // settles aside, so a key the fixture's object carries and the writer drops shows beside the planted one.
  const scratch = join(
    home,
    `${holder.label}-${fieldPath(...keys)}-${attempt}`.replaceAll(/\W/g, "_"),
  );
  const written = await writeInto(scratch, document);
  const back = await read(written.path);
  const at = [...keysOnReadBack(holder, back), ...keys];
  const carried = isDeepStrictEqual(
    unsettled(getInUnsafe(back.trajectory, at), keys),
    unsettled(mutated, keys),
  );

  return carried ? undefined : `${label} (not as given on read back)`;
}

// The census of one holder: each object of its record under each mutation, the labels of the silent ones.
async function silentAt(holder: Holder, given: SessionDocument, home: string): Promise<string[]> {
  const silent: string[] = [];
  for (const entry of objectEntries(holder.value)) {
    for (const attempt of RECORD_MUTATIONS.keys()) {
      const label = await silentOne(holder, given, home, entry, attempt);
      if (label !== undefined) silent.push(label);
    }
  }

  return silent;
}

// The lines the walk or the store got wrong over every retained record of the document.
async function censusOf(document: SessionDocument, home: string): Promise<string[]> {
  const silent: string[] = [];
  for (const holder of holdersOf(document))
    silent.push(...(await silentAt(holder, document, home)));

  return silent;
}

// The fixtures whose retained records between them hold every record shape: a text turn (a usage record), tool
// calls (calls and their outputs), a reasoning item with a custom call and an image, and a compaction (the
// compacted line, its history and its usage record).
const ROLLOUTS: readonly string[] = [
  "text-turn.jsonl",
  "tool-calls.jsonl",
  "reasoning-and-custom-tool.jsonl",
  "compaction.jsonl",
  "openai.jsonl",
  join("reverted", REVERTED.child),
  "local-shell.jsonl",
  "web-search.jsonl",
  "carried-items.jsonl",
];

test.each(ROLLOUTS)(
  "%s: every object of every retained record is held: a mutation is named on pass one, or it comes back as given",
  async (rollout) => {
    const document = await readFixtureDocument(rollout);

    expect(await withHome((home) => censusOf(document, home))).toEqual([]);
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

// The plantings, each on the fixture whose shape it extends.
const PLANTED: readonly (readonly [rollout: string, plant: Plant])[] = [
  [
    "reasoning-and-custom-tool.jsonl",
    withSource({ custom: "example-ide" }, plantReasoningAndTools),
  ],
  ["compaction.jsonl", withSource({ internal: "guardian" }, plantCompactionContext)],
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
  ],
  ["tool-calls.jsonl", withSource({ subagent: { other: "example-agent" } }, plantModelProvenance)],
  ["carried-items.jsonl", plantEncryptedMail],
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
  async (rollout, plant) => {
    const silent = await withHome(async (home) =>
      censusOf(await plantedDocument(home, rollout, plant), home),
    );

    expect(silent).toEqual([]);
  },
);

// Every object the two schemas declare under the record roots is an instance in some census record, the plantings
// included: an object none reaches is one no census walks (the shared coverage, schema-objects.ts).
test("every declared object of the record schemas is reached by a census record", async () => {
  const documents = await withHome(async (home) => [
    ...(await Promise.all(ROLLOUTS.map((rollout) => readFixtureDocument(rollout)))),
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
  const step = documentKeys(document.trajectory, fieldPath("steps", response));
  const element = [...step, "extensions", NS, "items", 0, "item", "content", 0];
  const edited = planted(
    planted(document, [...element, "extra"], 1),
    [...step, "content", partAt, "reasoning", "text"],
    "Edited.",
  );
  const { paths } = expectOnePass(
    (reduced) => unsupportedFields(reduced, WORKSPACE, edited.blobs),
    edited.trajectory,
    "a kept reasoning element's key, the item rendered anew",
  );
  const target = [
    ...fieldKeys(fieldPath("steps", response, "extensions", NS)),
    ...element.slice(6),
  ];

  expect(covered(paths, target, "extra")).toBe(true);
});
