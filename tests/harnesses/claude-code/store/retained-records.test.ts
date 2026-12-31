// A retained record out of the shape the reader wrote, one case per field the writer reads off it: the record goes
// whole at its path with the schema's deepest fault as the reason, and the step writes fresh.
import { test } from "bun:test";
import { omit } from "es-toolkit";
import {
  CHAIN_KINDS,
  NOTICE_SUBTYPES,
  SIDE_KINDS,
} from "../../../../src/harnesses/claude-code/harness/records.ts";
import type { SessionDocument } from "../../../../src/harnesses/contract/records.ts";
import type { JsonObject } from "../../../../src/shared/json.ts";
import {
  type Case,
  type Edit,
  entriesOf,
  expectRefused,
  MARK_NOT_CARRIED,
  markGone,
  NOT_A_FIELD,
  NS,
  outOfShape,
  type Refusal,
  recordOf,
  recordPath,
  wholeRecord,
  withAction,
  withEntry,
  withHeader,
  withRecord,
  withRow,
  withStep,
} from "../harness/refusal-cases.ts";

const NOT_A_FIELD_HERE = "not a field of the record here";
// The mark alone goes, by its path, on a text whose extras stand beside it.
function markKept(part: string): Refusal {
  return { path: `${part}.extensions["${NS}"].injected`, why: MARK_NOT_CARRIED };
}

function withMessage(row: JsonObject, change: Edit<JsonObject>): JsonObject {
  return { ...row, message: change(row.message as JsonObject) };
}

function withUsage(record: JsonObject, change: Edit<JsonObject>): JsonObject {
  return withRow(record, (row) =>
    withMessage(row, (message) => ({ ...message, usage: change(message.usage as JsonObject) })),
  );
}

// The rows of `type` before a record's first entry, changed.
function withBefore(type: string, change: Edit<JsonObject>): Edit<JsonObject> {
  return (record) =>
    withEntry(record, (entry) => ({
      ...entry,
      before: (entry.before as JsonObject[]).map((row) => (row.type === type ? change(row) : row)),
    }));
}

/** Whose record a case bends out of shape. */
type Owner =
  | { readonly step: number }
  | { readonly action: readonly [step: number, index: number] }
  | { readonly sidechain: number };

interface RecordCase {
  readonly name: string;
  readonly owner: Owner;
  readonly change: Edit<JsonObject>;
  readonly fault: string;
  /** What else goes once the record has: the header fields its rows answered for. */
  readonly also?: readonly Refusal[];
}

const FROM_SHAPE_ROW =
  "the store's api-request-shape row says what the harness sent, and the writer carries that row, not the field";

function ownerPath(owner: Owner): string {
  if ("step" in owner) return `steps[${owner.step}]`;
  if ("action" in owner) return `steps[${owner.action[0]}].actions[${owner.action[1]}]`;

  return `trajectories[${owner.sidechain}]`;
}

/** The main step the record's owner is on, none for a sidechain's record. */
function ownerStep(owner: Owner): number | undefined {
  if ("step" in owner) return owner.step;
  if ("action" in owner) return owner.action[0];

  return undefined;
}

function recordCase({ name, owner, change, fault, also = [] }: RecordCase): Case {
  const edit = (document: SessionDocument): SessionDocument => {
    if ("step" in owner) {
      return withStep(document, owner.step, (step) => withRecord(step, change(recordOf(step))));
    }
    if ("action" in owner) {
      return withStep(document, owner.action[0], (step) =>
        withAction(step, owner.action[1], (action) => withRecord(action, change(recordOf(action)))),
      );
    }

    return withHeader(
      document,
      (header) => withRecord(header, change(recordOf(header))),
      owner.sidechain,
    );
  };
  const step = ownerStep(owner);
  const whole =
    "sidechain" in owner
      ? { path: recordPath(ownerPath(owner)), why: outOfShape(fault) }
      : wholeRecord(ownerPath(owner), outOfShape(fault));

  return {
    name,
    edit,
    refused: [whole, ...also],
    ...(step === undefined ? {} : { same: [0, step] as const }),
  };
}

const PERSON = { step: 8 } as const;
const RESPONSE = { step: 7 } as const;
const COMPACTION = { step: 14 } as const;
const ATTACHMENT = { step: 4 } as const;
const BLOCK_ATTACHMENT = { step: 3 } as const;
const RESULT = { action: [6, 0] } as const;
const SIDECHAIN = { sidechain: 1 } as const;
const ROW_KINDS = JSON.stringify([...CHAIN_KINDS]);
const ALL_ROW_KINDS = JSON.stringify([...CHAIN_KINDS, ...SIDE_KINDS]);

// One case per field the writer reads off a record: the record and its entries, each entry's line, the whole rows
// before it, its digest, its own row's kind and chain fields, and per kind the fields the writer rewrites.
const RECORD_CASES: RecordCase[] = [
  {
    name: "a record that is no object",
    owner: PERSON,
    change: () => "rows" as unknown as JsonObject,
    fault: "must be object",
  },
  {
    name: "entries that are no list",
    owner: PERSON,
    change: (record) => ({ ...record, entries: {} }),
    fault: "entries: must be array",
  },
  {
    name: "an entry that is no object",
    owner: PERSON,
    change: (record) => ({ ...record, entries: ["row"] }),
    fault: "entries[0]: must be object",
  },
  {
    name: "an entry's line that is no number",
    owner: PERSON,
    change: (record) => withEntry(record, (entry) => ({ ...entry, line: "25" })),
    fault: "entries[0].line: must be number",
  },
  {
    name: "rows before an entry that are no list",
    owner: PERSON,
    change: (record) => withEntry(record, (entry) => ({ ...entry, before: {} })),
    fault: "entries[0].before: must be array",
  },
  {
    name: "a row before an entry that is no row",
    owner: PERSON,
    change: (record) => withEntry(record, (entry) => ({ ...entry, before: [5] })),
    fault: "entries[0].before[0]: must be object",
  },
  // A chain row before an entry is a row off the chain (GAPS forked-chain), carried whole: a record's own row,
  // which leaves its content to the step, is short of one.
  {
    name: "a chain row among the rows before an entry, short of its content",
    owner: PERSON,
    change: (record) =>
      withEntry(record, (entry) => ({ ...entry, before: [entry.row as JsonObject] })),
    fault: "entries[0].before[0].message.content: a required property",
  },
  {
    name: "a shape row before an entry whose tools are no objects",
    owner: { step: 6 },
    change: (record) =>
      withEntry(record, (entry) => ({
        ...entry,
        before: (entry.before as JsonObject[]).map((row) =>
          row.type === "api-request-shape"
            ? { ...row, shape: { ...(row.shape as JsonObject), tools: ["Read"] } }
            : row,
        ),
      })),
    fault: "entries[0].before[1].shape.tools[0]: must be object",
    also: [
      { path: "agent.system_instructions", why: FROM_SHAPE_ROW },
      { path: "agent.tools", why: FROM_SHAPE_ROW },
    ],
  },
  {
    name: "an entry's digest that is no string",
    owner: PERSON,
    change: (record) => withEntry(record, (entry) => ({ ...entry, digest: 7 })),
    fault: "entries[0].digest: must be string",
  },
  {
    name: "an entry's row that is no row",
    owner: PERSON,
    change: (record) => withEntry(record, (entry) => ({ ...entry, row: "user" })),
    fault: "entries[0].row: must be object",
  },
  {
    name: "a row of a kind the store has not",
    owner: PERSON,
    change: (record) => withRow(record, (row) => ({ ...row, type: "note" })),
    fault: `entries[0].row.type: must be one of ${ROW_KINDS}`,
  },
  // A compaction's own row under a person's record: the schema's notice list, held to the roster.
  {
    name: "a person's row that is a compaction boundary",
    owner: PERSON,
    change: (record) =>
      withRow(record, (row) => ({
        ...row,
        type: "system",
        subtype: "compact_boundary",
        content: "Conversation compacted",
        compactMetadata: { trigger: "manual", preTokens: 1, postTokens: 1 },
      })),
    fault: `entries[0].row.subtype: must be one of ${JSON.stringify([...NOTICE_SUBTYPES])}`,
  },
  {
    name: "a row without its uuid",
    owner: PERSON,
    change: (record) => withRow(record, (row) => omit(row, ["uuid"])),
    fault: "entries[0].row.uuid: a required property",
  },
  {
    name: "a row whose parentUuid is no string or null",
    owner: PERSON,
    change: (record) => withRow(record, (row) => ({ ...row, parentUuid: 5 })),
    fault: "entries[0].row.parentUuid: must be string,null",
  },
  {
    name: "a row whose isSidechain is no boolean",
    owner: PERSON,
    change: (record) => withRow(record, (row) => ({ ...row, isSidechain: "no" })),
    fault: "entries[0].row.isSidechain: must be boolean",
  },
  {
    name: "a user row without its message",
    owner: PERSON,
    change: (record) => withRow(record, (row) => omit(row, ["message"])),
    fault: "entries[0].row.message: a required property",
  },
  {
    name: "a user row whose message has another role",
    owner: PERSON,
    change: (record) =>
      withRow(record, (row) => withMessage(row, (message) => ({ ...message, role: "assistant" }))),
    fault: 'entries[0].row.message.role: must be "user"',
  },
  {
    name: "a user row whose isMeta is no boolean",
    owner: PERSON,
    change: (record) => withRow(record, (row) => ({ ...row, isMeta: "yes" })),
    fault: "entries[0].row.isMeta: must be boolean",
  },
  {
    name: "a response row of another kind",
    owner: RESPONSE,
    change: (record) => withRow(record, (row) => ({ ...row, type: "user" })),
    fault: 'entries[0].row.type: must be "assistant"',
  },
  {
    name: "a response row whose message has another role",
    owner: RESPONSE,
    change: (record) =>
      withRow(record, (row) => withMessage(row, (message) => ({ ...message, role: "user" }))),
    fault: 'entries[0].row.message.role: must be "assistant"',
  },
  {
    name: "a response row without its message id",
    owner: RESPONSE,
    change: (record) =>
      withRow(record, (row) => withMessage(row, (message) => omit(message, ["id"]))),
    fault: "entries[0].row.message.id: a required property",
  },
  {
    name: "a response row without its model",
    owner: RESPONSE,
    change: (record) =>
      withRow(record, (row) => withMessage(row, (message) => omit(message, ["model"]))),
    fault: "entries[0].row.message.model: a required property",
  },
  {
    name: "a response row whose usage is no object",
    owner: RESPONSE,
    change: (record) =>
      withRow(record, (row) => withMessage(row, (message) => ({ ...message, usage: "none" }))),
    fault: "entries[0].row.message.usage: must be object",
  },
  {
    name: "a response row whose block is no block",
    owner: RESPONSE,
    change: (record) =>
      withRow(record, (row) =>
        withMessage(row, (message) => ({ ...message, content: ["thinking"] })),
      ),
    fault: "entries[0].row.message.content[0]: must be object",
  },
  {
    name: "a response row whose apiBlockIndex is no number",
    owner: RESPONSE,
    change: (record) => withRow(record, (row) => ({ ...row, apiBlockIndex: "0" })),
    fault: "entries[0].row.apiBlockIndex: must be number",
  },
  {
    name: "a response record with no entry",
    owner: RESPONSE,
    change: (record) => ({ ...record, entries: [] }),
    fault: "entries: must NOT have fewer than 1 items",
  },
  {
    name: "a response record whose rows share a block index",
    owner: RESPONSE,
    change: (record) => ({
      ...record,
      entries: entriesOf(record).map((entry) => ({
        ...entry,
        row: { ...(entry.row as JsonObject), apiBlockIndex: 0 },
      })),
    }),
    fault: "entries: one row per block index",
  },
  {
    name: "a boundary row of another subtype",
    owner: COMPACTION,
    change: (record) => withRow(record, (row) => ({ ...row, subtype: "note" })),
    fault: 'entries[0].row.subtype: must be "compact_boundary"',
  },
  {
    name: "a boundary row whose content is no string",
    owner: COMPACTION,
    change: (record) => withRow(record, (row) => ({ ...row, content: 5 })),
    fault: "entries[0].row.content: must be string",
  },
  {
    name: "a boundary row without its compactMetadata",
    owner: COMPACTION,
    change: (record) => withRow(record, (row) => omit(row, ["compactMetadata"])),
    fault: "entries[0].row.compactMetadata: a required property",
  },
  {
    name: "a boundary row whose trigger is no string",
    owner: COMPACTION,
    change: (record) =>
      withRow(record, (row) => ({
        ...row,
        compactMetadata: { ...(row.compactMetadata as JsonObject), trigger: 1 },
      })),
    fault: "entries[0].row.compactMetadata.trigger: must be string",
  },
  {
    name: "a boundary row whose preTokens is no number",
    owner: COMPACTION,
    change: (record) =>
      withRow(record, (row) => ({
        ...row,
        compactMetadata: { ...(row.compactMetadata as JsonObject), preTokens: "500" },
      })),
    fault: "entries[0].row.compactMetadata.preTokens: must be number",
  },
  {
    name: "a compaction's user row that says it is no summary",
    owner: COMPACTION,
    change: (record) => withRow(record, (row) => omit(row, ["isCompactSummary"]), 1),
    fault: "entries[1].row.isCompactSummary: a required property",
  },
  {
    name: "a compaction's summary row at a line before its boundary's",
    owner: COMPACTION,
    change: (record) => withEntry(record, (entry) => ({ ...entry, line: 1 }), 1),
    fault: "entries[1].line: past the boundary row's line",
  },
  {
    name: "an attachment row without its attachment",
    owner: ATTACHMENT,
    change: (record) => withRow(record, (row) => omit(row, ["attachment"])),
    fault: "entries[0].row.attachment: a required property",
    also: [markGone("steps[4].content[0]")],
  },
  {
    name: "an attachment row whose attachment has no type",
    owner: ATTACHMENT,
    change: (record) => withRow(record, (row) => ({ ...row, attachment: { date: "2026-03-04" } })),
    fault: "entries[0].row.attachment.type: a required property",
    also: [markGone("steps[4].content[0]")],
  },
  {
    name: "an attachment row whose rendering is no list of fragments",
    owner: ATTACHMENT,
    change: (record) => withRow(record, (row) => ({ ...row, rendered: "text" })),
    fault: "entries[0].row.rendered: must be array",
    also: [markGone("steps[4].content[0]")],
  },
  // The record keeps a fragment's form alone: the text is the part's.
  {
    name: "an attachment's bare-string fragment with its text",
    owner: ATTACHMENT,
    change: (record) => withRow(record, (row) => ({ ...row, rendered: [{ content: "Today" }] })),
    fault: 'entries[0].row.rendered[0].content: must be ""',
    also: [markGone("steps[4].content[0]")],
  },
  {
    name: "an attachment's block fragment with its text",
    owner: BLOCK_ATTACHMENT,
    change: (record) =>
      withRow(record, (row) => ({
        ...row,
        rendered: [{ content: [{ type: "text", text: "x" }] }],
      })),
    fault: `entries[0].row.rendered[0].content[0].text: ${NOT_A_FIELD}`,
    also: [markKept("steps[3].content[0]")],
  },
  {
    name: "an attachment's block fragment with a key beside its type",
    owner: BLOCK_ATTACHMENT,
    change: (record) =>
      withRow(record, (row) => ({ ...row, rendered: [{ content: [{ type: "text", extra: 1 }] }] })),
    fault: `entries[0].row.rendered[0].content[0].extra: ${NOT_A_FIELD}`,
    also: [markKept("steps[3].content[0]")],
  },
  // A block's identity carries a call's id alone.
  {
    name: "an attachment's block fragment identity with a call's id",
    owner: BLOCK_ATTACHMENT,
    change: (record) =>
      withRow(record, (row) => ({
        ...row,
        rendered: [{ content: [{ type: "text", id: "lost" }] }],
      })),
    fault: `entries[0].row.rendered[0].content[0].id: ${NOT_A_FIELD_HERE}`,
    also: [markKept("steps[3].content[0]")],
  },
  {
    name: "a response row's text identity with a call's id",
    owner: RESPONSE,
    change: (record) =>
      withRow(
        record,
        (row) =>
          withMessage(row, (message) => ({ ...message, content: [{ type: "text", id: "lost" }] })),
        1,
      ),
    fault: `entries[1].row.message.content[0].id: ${NOT_A_FIELD_HERE}`,
  },
  {
    name: "an attachment's fragment with a key beside its content",
    owner: ATTACHMENT,
    change: (record) =>
      withRow(record, (row) => ({ ...row, rendered: [{ content: "", extra: 1 }] })),
    fault: `entries[0].row.rendered[0].extra: ${NOT_A_FIELD}`,
    also: [markGone("steps[4].content[0]")],
  },
  {
    name: "a result record of two entries",
    owner: RESULT,
    change: (record) => ({ ...record, entries: [...entriesOf(record), ...entriesOf(record)] }),
    fault: "entries: must NOT have more than 1 items",
  },
  {
    name: "a result row of another kind",
    owner: RESULT,
    change: (record) => withRow(record, (row) => ({ ...row, type: "assistant" })),
    fault: 'entries[0].row.type: must be "user"',
  },
  {
    name: "a result row's block after its results kept with its text",
    owner: RESULT,
    change: (record) =>
      withRow(record, (row) =>
        withMessage(row, (message) => ({
          ...message,
          content: [...(message.content as JsonObject[]), { type: "text", text: "kept" }],
        })),
      ),
    fault: `entries[0].row.message.content[1].text: ${NOT_A_FIELD}`,
  },
  {
    name: "a result row opening with a block that is no result",
    owner: RESULT,
    change: (record) =>
      withRow(record, (row) =>
        withMessage(row, (message) => ({
          ...message,
          content: [{ type: "text" }, ...(message.content as JsonObject[])],
        })),
      ),
    fault: 'entries[0].row.message.content[0].type: must be "tool_result"',
  },
  {
    name: "a sidechain record that is no object",
    owner: SIDECHAIN,
    change: () => [] as unknown as JsonObject,
    fault: "must be object",
  },
  {
    name: "a sidechain record whose file is no string",
    owner: SIDECHAIN,
    change: (record) => ({ ...record, file: 5 }),
    fault: "file: must be string",
  },
  {
    name: "a sidechain record whose trailing rows are no list",
    owner: SIDECHAIN,
    change: (record) => ({ ...record, after: {} }),
    fault: "after: must be array",
  },
  {
    name: "a sidechain record whose trailing row is no row",
    owner: SIDECHAIN,
    change: (record) => ({ ...record, after: [{ type: "note" }] }),
    fault: `after[0].type: must be one of ${ALL_ROW_KINDS}`,
  },
  {
    name: "a sidechain record whose trailing row is a chain row short of its fields",
    owner: SIDECHAIN,
    change: (record) => ({ ...record, after: [{ type: "user" }] }),
    fault: "after[0].uuid: a required property",
  },
  {
    name: "a sidechain record whose meta is no object",
    owner: SIDECHAIN,
    change: (record) => ({ ...record, meta: "general-purpose" }),
    fault: "meta: must be object",
  },
  // The reader's own wrappers hold their fields alone, so a key past them would vanish on write.
  {
    name: "a sidechain record with a key of its own",
    owner: SIDECHAIN,
    change: (record) => ({ ...record, extra: 42 }),
    fault: `extra: ${NOT_A_FIELD}`,
  },
  {
    name: "a step record with a key of its own",
    owner: PERSON,
    change: (record) => ({ ...record, extra: 42 }),
    fault: `extra: ${NOT_A_FIELD}`,
  },
  {
    name: "an entry with a key of its own",
    owner: PERSON,
    change: (record) => withEntry(record, (entry) => ({ ...entry, extra: 42 })),
    fault: `entries[0].extra: ${NOT_A_FIELD}`,
  },
  // The reader retains a response block's identity alone, and a result block without its content.
  {
    name: "a response row's block with a key of its own",
    owner: RESPONSE,
    change: (record) =>
      withRow(record, (row) =>
        withMessage(row, (message) => ({
          ...message,
          content: (message.content as JsonObject[]).map((block) => ({ ...block, extra: 42 })),
        })),
      ),
    fault: `entries[0].row.message.content[0].extra: ${NOT_A_FIELD}`,
  },
  {
    name: "a result row's block with its content",
    owner: RESULT,
    change: (record) =>
      withRow(record, (row) =>
        withMessage(row, (message) => ({
          ...message,
          content: (message.content as JsonObject[]).map((block) => ({
            ...block,
            content: "lost",
          })),
        })),
      ),
    fault: "entries[0].row.message.content[0].content: must be array",
  },
  // The reader digests a result's entry alone, and strips a person's row of its content.
  {
    name: "a person's entry with a digest",
    owner: PERSON,
    change: (record) => withEntry(record, (entry) => ({ ...entry, digest: "abc" })),
    fault: `entries[0].digest: ${NOT_A_FIELD_HERE}`,
  },
  {
    name: "a person's row with its content",
    owner: PERSON,
    change: (record) =>
      withRow(record, (row) => withMessage(row, (message) => ({ ...message, content: "lost" }))),
    fault: `entries[0].row.message.content: ${NOT_A_FIELD_HERE}`,
  },
  // The usage the row carries is what the reader's parser reads; a count it cannot read throws in the writer.
  {
    name: "a response row whose usage lacks its input count",
    owner: RESPONSE,
    change: (record) => withUsage(record, (usage) => omit(usage, ["input_tokens"])),
    fault: "entries[0].row.message.usage.input_tokens: a required property",
  },
  {
    name: "a response row whose cache read count is no number",
    owner: RESPONSE,
    change: (record) => withUsage(record, (usage) => ({ ...usage, cache_read_input_tokens: "5" })),
    fault: "entries[0].row.message.usage.cache_read_input_tokens: must be number,null",
  },
  {
    name: "a response row whose output details are no object",
    owner: RESPONSE,
    change: (record) => withUsage(record, (usage) => ({ ...usage, output_tokens_details: "none" })),
    fault: "entries[0].row.message.usage.output_tokens_details: must be object,null",
  },
  // The writer keeps the recorded block as the result's template, so a block of another type would be written.
  {
    name: "a result row whose block is no result",
    owner: RESULT,
    change: (record) =>
      withRow(record, (row) =>
        withMessage(row, (message) => ({ ...message, content: [{ type: "text", text: "done" }] })),
      ),
    fault: 'entries[0].row.message.content[0].type: must be "tool_result"',
  },
  // The writer prunes requests by the hashes their tail names and their cache breakpoints' paths.
  {
    name: "a request row before an entry whose tail is no list of hashes",
    owner: { step: 6 },
    change: withBefore("api-request", (row) => ({ ...row, tail: [5] })),
    fault: "entries[0].before[4].tail[0]: must be string",
    also: [
      { path: "agent.system_instructions", why: FROM_SHAPE_ROW },
      { path: "agent.tools", why: FROM_SHAPE_ROW },
    ],
  },
  {
    name: "a request row before an entry whose cache breakpoint names no path",
    owner: { step: 6 },
    change: withBefore("api-request", (row) => ({ ...row, cacheControl: [{ value: {} }] })),
    fault: "entries[0].before[4].cacheControl[0].path: a required property",
    also: [
      { path: "agent.system_instructions", why: FROM_SHAPE_ROW },
      { path: "agent.tools", why: FROM_SHAPE_ROW },
    ],
  },
];

test.each(RECORD_CASES.map(recordCase))(
  "a retained record out of the reader's shape goes whole, and the step writes fresh: $name",
  expectRefused,
);
