// A retained record out of the shape the reader wrote, one case per field the writer reads off it: the record goes
// whole at its path with the schema's deepest fault as the reason, and the step writes fresh.
import { expect, setDefaultTimeout, test } from "bun:test";
import { getInUnsafe } from "@thi.ng/paths";
import { omit } from "es-toolkit";
import {
  CHAIN_KINDS,
  COMPACT_BOUNDARY,
  NOTICE_SUBTYPES,
  SIDE_KINDS,
} from "../../../../src/harnesses/claude-code/harness/records.ts";
import schema from "../../../../src/harnesses/claude-code/store/record.schema.json" with {
  type: "json",
};
import type { SessionDocument } from "../../../../src/harnesses/contract/records/records.ts";
import type { JsonObject } from "../../../../src/shared/json.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import {
  type Case,
  type Edit,
  entriesOf,
  expectRefused,
  extensionsOf,
  NS,
  recordOf,
  recordPath,
  withAction,
  withEntry,
  withHeader,
  withRecord,
  withRow,
  withStep,
} from "../harness/refusal-cases.ts";

setDefaultTimeout(STORE_CAP);

// The mark alone goes, by its path, on a text whose extras stand beside it.
function injectedPath(part: string): string {
  return `${part}.extensions["${NS}"].injected`;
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
  /** The schema field the record fails on, by its path in the record; absent where the record itself is no object. */
  readonly field?: string;
  /** What else goes once the record has: the header fields its rows answered for, by their own paths. */
  readonly also?: readonly string[];
  /** The parts whose mark alone goes with the record: the walk names the mark, the fold takes the part's extensions. */
  readonly markAlone?: readonly string[];
}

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

function recordCase({ name, owner, change, field, also = [], markAlone = [] }: RecordCase): Case {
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
    "sidechain" in owner ? recordPath(ownerPath(owner)) : extensionsOf(ownerPath(owner));

  return {
    name,
    edit,
    refused: [whole, ...also, ...markAlone.map(extensionsOf)],
    walked: [recordPath(ownerPath(owner)), ...also, ...markAlone.map(injectedPath)],
    within: field === undefined ? [] : [[whole, field]],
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
// One case per field the writer reads off a record: the record and its entries, each entry's line, the whole rows
// before it, its digest, its own row's kind and chain fields, and per kind the fields the writer rewrites.
const RECORD_CASES: RecordCase[] = [
  {
    name: "a record that is no object",
    owner: PERSON,
    change: () => "rows" as unknown as JsonObject,
  },
  {
    name: "entries that are no list",
    owner: PERSON,
    change: (record) => ({ ...record, entries: {} }),
    field: "entries",
  },
  {
    name: "an entry that is no object",
    owner: PERSON,
    change: (record) => ({ ...record, entries: ["row"] }),
    field: "entries[0]",
  },
  {
    name: "an entry's line that is no number",
    owner: PERSON,
    change: (record) => withEntry(record, (entry) => ({ ...entry, line: "25" })),
    field: "entries[0].line",
  },
  {
    name: "rows before an entry that are no list",
    owner: PERSON,
    change: (record) => withEntry(record, (entry) => ({ ...entry, before: {} })),
    field: "entries[0].before",
  },
  {
    name: "a row before an entry that is no row",
    owner: PERSON,
    change: (record) => withEntry(record, (entry) => ({ ...entry, before: [5] })),
    field: "entries[0].before[0]",
  },
  // A chain row before an entry is a row off the chain (GAPS forked-chain), carried whole: a record's own row,
  // which leaves its content to the step, is short of one.
  {
    name: "a chain row among the rows before an entry, short of its content",
    owner: PERSON,
    change: (record) =>
      withEntry(record, (entry) => ({ ...entry, before: [entry.row as JsonObject] })),
    field: "entries[0].before[0].message.content",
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
    field: "entries[0].before[1].shape.tools[0]",
    also: ["agent.system_instructions", "agent.tools"],
  },
  {
    name: "an entry's digest that is no string",
    owner: PERSON,
    change: (record) => withEntry(record, (entry) => ({ ...entry, digest: 7 })),
    field: "entries[0].digest",
  },
  {
    name: "an entry's row that is no row",
    owner: PERSON,
    change: (record) => withEntry(record, (entry) => ({ ...entry, row: "user" })),
    field: "entries[0].row",
  },
  {
    name: "a row of a kind the store has not",
    owner: PERSON,
    change: (record) => withRow(record, (row) => ({ ...row, type: "note" })),
    field: "entries[0].row.type",
  },
  // A compaction's own row under a person's record: the schema's notice list, held to the roster below.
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
    field: "entries[0].row.subtype",
  },
  {
    name: "a row without its uuid",
    owner: PERSON,
    change: (record) => withRow(record, (row) => omit(row, ["uuid"])),
    field: "entries[0].row.uuid",
  },
  {
    name: "a row whose parentUuid is no string or null",
    owner: PERSON,
    change: (record) => withRow(record, (row) => ({ ...row, parentUuid: 5 })),
    field: "entries[0].row.parentUuid",
  },
  {
    name: "a row whose isSidechain is no boolean",
    owner: PERSON,
    change: (record) => withRow(record, (row) => ({ ...row, isSidechain: "no" })),
    field: "entries[0].row.isSidechain",
  },
  {
    name: "a user row without its message",
    owner: PERSON,
    change: (record) => withRow(record, (row) => omit(row, ["message"])),
    field: "entries[0].row.message",
  },
  {
    name: "a user row whose message has another role",
    owner: PERSON,
    change: (record) =>
      withRow(record, (row) => withMessage(row, (message) => ({ ...message, role: "assistant" }))),
    field: "entries[0].row.message.role",
  },
  {
    name: "a user row whose isMeta is no boolean",
    owner: PERSON,
    change: (record) => withRow(record, (row) => ({ ...row, isMeta: "yes" })),
    field: "entries[0].row.isMeta",
  },
  {
    name: "a response row of another kind",
    owner: RESPONSE,
    change: (record) => withRow(record, (row) => ({ ...row, type: "user" })),
    field: "entries[0].row.type",
  },
  {
    name: "a response row whose message has another role",
    owner: RESPONSE,
    change: (record) =>
      withRow(record, (row) => withMessage(row, (message) => ({ ...message, role: "user" }))),
    field: "entries[0].row.message.role",
  },
  {
    name: "a response row without its message id",
    owner: RESPONSE,
    change: (record) =>
      withRow(record, (row) => withMessage(row, (message) => omit(message, ["id"]))),
    field: "entries[0].row.message.id",
  },
  {
    name: "a response row without its model",
    owner: RESPONSE,
    change: (record) =>
      withRow(record, (row) => withMessage(row, (message) => omit(message, ["model"]))),
    field: "entries[0].row.message.model",
  },
  {
    name: "a response row whose usage is no object",
    owner: RESPONSE,
    change: (record) =>
      withRow(record, (row) => withMessage(row, (message) => ({ ...message, usage: "none" }))),
    field: "entries[0].row.message.usage",
  },
  {
    name: "a response row whose block is no block",
    owner: RESPONSE,
    change: (record) =>
      withRow(record, (row) =>
        withMessage(row, (message) => ({ ...message, content: ["thinking"] })),
      ),
    field: "entries[0].row.message.content[0]",
  },
  {
    name: "a response row whose apiBlockIndex is no number",
    owner: RESPONSE,
    change: (record) => withRow(record, (row) => ({ ...row, apiBlockIndex: "0" })),
    field: "entries[0].row.apiBlockIndex",
  },
  {
    name: "a response record with no entry",
    owner: RESPONSE,
    change: (record) => ({ ...record, entries: [] }),
    field: "entries",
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
    field: "entries",
  },
  {
    name: "a boundary row of another subtype",
    owner: COMPACTION,
    change: (record) => withRow(record, (row) => ({ ...row, subtype: "note" })),
    field: "entries[0].row.subtype",
  },
  {
    name: "a boundary row whose content is no string",
    owner: COMPACTION,
    change: (record) => withRow(record, (row) => ({ ...row, content: 5 })),
    field: "entries[0].row.content",
  },
  {
    name: "a boundary row without its compactMetadata",
    owner: COMPACTION,
    change: (record) => withRow(record, (row) => omit(row, ["compactMetadata"])),
    field: "entries[0].row.compactMetadata",
  },
  {
    name: "a boundary row whose trigger is no string",
    owner: COMPACTION,
    change: (record) =>
      withRow(record, (row) => ({
        ...row,
        compactMetadata: { ...(row.compactMetadata as JsonObject), trigger: 1 },
      })),
    field: "entries[0].row.compactMetadata.trigger",
  },
  {
    name: "a boundary row whose preTokens is no number",
    owner: COMPACTION,
    change: (record) =>
      withRow(record, (row) => ({
        ...row,
        compactMetadata: { ...(row.compactMetadata as JsonObject), preTokens: "500" },
      })),
    field: "entries[0].row.compactMetadata.preTokens",
  },
  {
    name: "a compaction's user row that says it is no summary",
    owner: COMPACTION,
    change: (record) => withRow(record, (row) => omit(row, ["isCompactSummary"]), 1),
    field: "entries[1].row.isCompactSummary",
  },
  {
    name: "a compaction's summary row at a line before its boundary's",
    owner: COMPACTION,
    change: (record) => withEntry(record, (entry) => ({ ...entry, line: 1 }), 1),
    field: "entries[1].line",
  },
  {
    name: "an attachment row without its attachment",
    owner: ATTACHMENT,
    change: (record) => withRow(record, (row) => omit(row, ["attachment"])),
    field: "entries[0].row.attachment",
    markAlone: ["steps[4].content[0]"],
  },
  {
    name: "an attachment row whose attachment has no type",
    owner: ATTACHMENT,
    change: (record) => withRow(record, (row) => ({ ...row, attachment: { date: "2026-03-04" } })),
    field: "entries[0].row.attachment.type",
    markAlone: ["steps[4].content[0]"],
  },
  {
    name: "an attachment row whose rendering is no list of fragments",
    owner: ATTACHMENT,
    change: (record) => withRow(record, (row) => ({ ...row, rendered: "text" })),
    field: "entries[0].row.rendered",
    markAlone: ["steps[4].content[0]"],
  },
  // The record keeps a fragment's form alone: the text is the part's.
  {
    name: "an attachment's bare-string fragment with its text",
    owner: ATTACHMENT,
    change: (record) => withRow(record, (row) => ({ ...row, rendered: [{ content: "Today" }] })),
    field: "entries[0].row.rendered[0].content",
    markAlone: ["steps[4].content[0]"],
  },
  {
    name: "an attachment's block fragment with its text",
    owner: BLOCK_ATTACHMENT,
    change: (record) =>
      withRow(record, (row) => ({
        ...row,
        rendered: [{ content: [{ type: "text", text: "x" }] }],
      })),
    field: "entries[0].row.rendered[0].content[0].text",
    also: [injectedPath("steps[3].content[0]")],
  },
  {
    name: "an attachment's block fragment with a key beside its type",
    owner: BLOCK_ATTACHMENT,
    change: (record) =>
      withRow(record, (row) => ({ ...row, rendered: [{ content: [{ type: "text", extra: 1 }] }] })),
    field: "entries[0].row.rendered[0].content[0].extra",
    also: [injectedPath("steps[3].content[0]")],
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
    field: "entries[0].row.rendered[0].content[0].id",
    also: [injectedPath("steps[3].content[0]")],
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
    field: "entries[1].row.message.content[0].id",
  },
  {
    name: "an attachment's fragment with a key beside its content",
    owner: ATTACHMENT,
    change: (record) =>
      withRow(record, (row) => ({ ...row, rendered: [{ content: "", extra: 1 }] })),
    field: "entries[0].row.rendered[0].extra",
    markAlone: ["steps[4].content[0]"],
  },
  {
    name: "a result record of two entries",
    owner: RESULT,
    change: (record) => ({ ...record, entries: [...entriesOf(record), ...entriesOf(record)] }),
    field: "entries",
  },
  {
    name: "a result row of another kind",
    owner: RESULT,
    change: (record) => withRow(record, (row) => ({ ...row, type: "assistant" })),
    field: "entries[0].row.type",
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
    field: "entries[0].row.message.content[1].text",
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
    field: "entries[0].row.message.content[0].type",
  },
  {
    name: "a sidechain record that is no object",
    owner: SIDECHAIN,
    change: () => [] as unknown as JsonObject,
  },
  {
    name: "a sidechain record whose file is no string",
    owner: SIDECHAIN,
    change: (record) => ({ ...record, file: 5 }),
    field: "file",
  },
  {
    name: "a sidechain record whose trailing rows are no list",
    owner: SIDECHAIN,
    change: (record) => ({ ...record, after: {} }),
    field: "after",
  },
  {
    name: "a sidechain record whose trailing row is no row",
    owner: SIDECHAIN,
    change: (record) => ({ ...record, after: [{ type: "note" }] }),
    field: "after[0].type",
  },
  {
    name: "a sidechain record whose trailing row is a chain row short of its fields",
    owner: SIDECHAIN,
    change: (record) => ({ ...record, after: [{ type: "user" }] }),
    field: "after[0].uuid",
  },
  {
    name: "a sidechain record whose meta is no object",
    owner: SIDECHAIN,
    change: (record) => ({ ...record, meta: "general-purpose" }),
    field: "meta",
  },
  // The reader's own wrappers hold their fields alone, so a key past them would vanish on write.
  {
    name: "a sidechain record with a key of its own",
    owner: SIDECHAIN,
    change: (record) => ({ ...record, extra: 42 }),
    field: "extra",
  },
  {
    name: "a step record with a key of its own",
    owner: PERSON,
    change: (record) => ({ ...record, extra: 42 }),
    field: "extra",
  },
  // A key no identifier spells is named quoted, whole, a slash or a colon inside the quotes.
  {
    name: "a step record with a key of its own that the grammar quotes, a slash inside",
    owner: PERSON,
    change: (record) => ({ ...record, "a/b": 1 }),
    field: '["a/b"]',
  },
  {
    name: "a step record with a key of its own that the grammar quotes, a colon inside",
    owner: PERSON,
    change: (record) => ({ ...record, "a:b": 1 }),
    field: '["a:b"]',
  },
  {
    name: "an entry with a key of its own",
    owner: PERSON,
    change: (record) => withEntry(record, (entry) => ({ ...entry, extra: 42 })),
    field: "entries[0].extra",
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
    field: "entries[0].row.message.content[0].extra",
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
    field: "entries[0].row.message.content[0].content",
  },
  // The reader digests a result's entry alone, and strips a person's row of its content.
  {
    name: "a person's entry with a digest",
    owner: PERSON,
    change: (record) => withEntry(record, (entry) => ({ ...entry, digest: "abc" })),
    field: "entries[0].digest",
  },
  {
    name: "a person's row with its content",
    owner: PERSON,
    change: (record) =>
      withRow(record, (row) => withMessage(row, (message) => ({ ...message, content: "lost" }))),
    field: "entries[0].row.message.content",
  },
  // The usage the row carries is what the reader's parser reads; a count it cannot read throws in the writer.
  {
    name: "a response row whose usage lacks its input count",
    owner: RESPONSE,
    change: (record) => withUsage(record, (usage) => omit(usage, ["input_tokens"])),
    field: "entries[0].row.message.usage.input_tokens",
  },
  {
    name: "a response row whose cache read count is no number",
    owner: RESPONSE,
    change: (record) => withUsage(record, (usage) => ({ ...usage, cache_read_input_tokens: "5" })),
    field: "entries[0].row.message.usage.cache_read_input_tokens",
  },
  {
    name: "a response row whose output details are no object",
    owner: RESPONSE,
    change: (record) => withUsage(record, (usage) => ({ ...usage, output_tokens_details: "none" })),
    field: "entries[0].row.message.usage.output_tokens_details",
  },
  // The writer keeps the recorded block as the result's template, so a block of another type would be written.
  {
    name: "a result row whose block is no result",
    owner: RESULT,
    change: (record) =>
      withRow(record, (row) =>
        withMessage(row, (message) => ({ ...message, content: [{ type: "text", text: "done" }] })),
      ),
    field: "entries[0].row.message.content[0].type",
  },
  // The writer prunes requests by the hashes their tail names and their cache breakpoints' paths.
  {
    name: "a request row before an entry whose tail is no list of hashes",
    owner: { step: 6 },
    change: withBefore("api-request", (row) => ({ ...row, tail: [5] })),
    field: "entries[0].before[4].tail[0]",
    also: ["agent.system_instructions", "agent.tools"],
  },
  {
    name: "a request row before an entry whose cache breakpoint names no path",
    owner: { step: 6 },
    change: withBefore("api-request", (row) => ({ ...row, cacheControl: [{ value: {} }] })),
    field: "entries[0].before[4].cacheControl[0].path",
    also: ["agent.system_instructions", "agent.tools"],
  },
];

test.each(RECORD_CASES.map(recordCase))(
  "a retained record out of the reader's shape goes whole, and the step writes fresh: $name",
  expectRefused,
);

// The lists the schema holds a record's rows to are the harness's own rosters: a chain row's kind, a notice's
// subtype, and a trailing row's kind, chain or side; the cases above are refused against these.
test("the record schema holds the rows to the harness's rosters", () => {
  const enumAt = (path: readonly (string | number)[]): unknown =>
    getInUnsafe(schema, [...path, "enum"]);
  expect(enumAt(["$defs", "chainRecordRow", "allOf", 0, "properties", "type"])).toEqual([
    ...CHAIN_KINDS,
  ]);
  expect(
    enumAt(["$defs", "chainRecordRow", "allOf", 3, "then", "allOf", 1, "properties", "subtype"]),
  ).toEqual([...NOTICE_SUBTYPES]);
  expect(enumAt(["$defs", "row", "allOf", 0, "properties", "type"])).toEqual([
    ...CHAIN_KINDS,
    ...SIDE_KINDS,
  ]);
  expect(enumAt(["$defs", "sideRow", "allOf", 0, "properties", "type"])).toEqual([...SIDE_KINDS]);
  expect(enumAt(["$defs", "systemRow", "allOf", 1, "properties", "subtype"])).toEqual([
    COMPACT_BOUNDARY,
    ...NOTICE_SUBTYPES,
  ]);
});
