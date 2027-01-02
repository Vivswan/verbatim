// The extension record the opencode reader keeps under verbatim's namespace, as one JSON Schema: a row's identity
// and its `data` as the reader emits them, each definition the type of the same name in ../harness/records.ts (the row
// shapes 2.7.0 declares). The walk validates every retained record against it before anything dereferences one,
// so a record that is not the reader's shape is refused whole at its path, its error nearest the value's own shape
// (src/shared/ajv.ts) the reason.
//
// Hand-written: @opencode/schema 2.7.0 types the API's objects (Session.Info, SessionMessage.User), not these records,
// which carry the row's columns (seq, time_created) and the reader's own keys; UserFile names the input it refuses.

import Ajv2020, { type ErrorObject } from "ajv/dist/2020.js";
import commonDefs from "../../../atif/schema/common-defs.schema.json" with { type: "json" };
import { deepestError } from "../../../shared/ajv.ts";
import type { JsonObject } from "../../../shared/json.ts";
import { refuseLeaves, type UnsupportedField } from "../../contract/walk/walk.ts";
import { ENCODING, MEDIA_REF, type MessageModel } from "../harness/records.ts";

/** The kinds of retained record, by the owner the reader hung it on. */
export type RecordKind =
  "session" | "user" | "assistant" | "compaction" | "text" | "reasoning" | "tool";

const NUMBER = { type: "number" } as const;
/** The furthest instant in milliseconds a Date represents, either way; 2.7.0 decodes a message's, a part's, and a session's times into one. */
const INSTANT_LIMIT = 8640000000000000;
// Such an instant: whole milliseconds within that range, so the reader's ISO spelling never throws past the
// message's name. A project's times are plain counts (2.7.0 project.ts Project.Time, non-negative integers).
const TIME = { type: "integer", minimum: -INSTANT_LIMIT, maximum: INSTANT_LIMIT } as const;
const NULLABLE_TIME = {
  type: ["integer", "null"],
  minimum: -INSTANT_LIMIT,
  maximum: INSTANT_LIMIT,
} as const;
const COUNT = { type: "integer", minimum: 0 } as const;
const NULLABLE_COUNT = { type: ["integer", "null"], minimum: 0 } as const;
// An integer column 2.7.0 declares without a bound this reader could establish.
const NULLABLE_INTEGER = { type: ["integer", "null"] } as const;
const STRING = { type: "string" } as const;
// The one open shape: the objects 2.7.0 leaves free (a row's metadata, native replay data, a durable call's
// data, a call's input), which the writer gives back as read; every other object is closed to its 2.7.0 keys.
const OBJECT = { type: "object" } as const;
const NULLABLE_STRING = { type: ["string", "null"] } as const;
const NULLABLE_NUMBER = { type: ["number", "null"] } as const;
// The bytes' digest the reader keeps under an attachment's `data`, the ATIF schema's own definition, and the media
// reference 2.7.0 may store beside it (`media:` and the lowercase hex SHA-256, MEDIA_REF).
const SHA256_URN = commonDefs.$defs.Sha256Urn;
const MEDIA_REFERENCE = { type: "string", pattern: MEDIA_REF.source } as const;

// A row's identity as the reader keeps it beside the data: a message row's id, sequence, and times; a part row's
// ordinal and times, or the index of an item the message row held inline (INLINE_PART), one or the other. A
// message id is named by its path when it is empty, another row's, or outside the brand, and the writer mints one
// in its place, so the id is no requirement. Every root is closed to the keys the reader writes.
const MESSAGE_IDENTITY = {
  properties: { id: STRING, seq: NUMBER, time_created: TIME, time_updated: TIME },
  required: ["seq", "time_created", "time_updated"],
} as const;
const ROW_IDENTITY = ["ordinal", "time_created", "time_updated"] as const;
const PART_IDENTITY = {
  properties: { ordinal: NUMBER, time_created: TIME, time_updated: TIME, inline: NUMBER },
  // All three of a row's fields, or the inline index alone: the reader writes one form or the other, never a
  // part of both, and the writer places a part by whichever it finds.
  oneOf: [
    { required: [...ROW_IDENTITY], not: { required: ["inline"] } },
    { required: ["inline"], not: { anyOf: ROW_IDENTITY.map((key) => ({ required: [key] })) } },
  ],
} as const;
// The three items of 2.7.0's part union (session-message.ts AssistantContent), each as a part row's data and as
// an item an assistant row holds inline where it has no part rows.
const TEXT_ITEM = {
  properties: { type: { const: "text" }, text: STRING, native: OBJECT },
  required: ["type", "text"],
} as const;
const REASONING_ITEM = {
  properties: {
    type: { const: "reasoning" },
    text: STRING,
    native: OBJECT,
    time: { $ref: "#/$defs/ReasoningTime" },
  },
  required: ["type", "text"],
} as const;
const TOOL_ITEM = {
  properties: {
    type: { const: "tool" },
    id: STRING,
    name: STRING,
    executed: { type: "boolean" },
    native: OBJECT,
    state: { $ref: "#/$defs/ToolState" },
    time: { $ref: "#/$defs/ToolTime" },
  },
  required: ["type", "id", "name", "state", "time"],
} as const;
// A message row's keys every kind shares: its identity, the metadata the harness keeps on any message, and the
// idle rows the reader hung after it.
const MESSAGE_SHARED = {
  ...MESSAGE_IDENTITY.properties,
  metadata: OBJECT,
  // A step gets its idle list only where a row stands (read.ts), so an emptied list is off the shape.
  idle: { type: "array", items: { $ref: "#/$defs/IdleMessage" }, minItems: 1 },
} as const;
// What a compaction row carries in every state (2.7.0 CompactionBase), and the usage the settled states may.
const COMPACTION_SHARED = {
  ...MESSAGE_SHARED,
  time: { $ref: "#/$defs/Created" },
  reason: STRING,
} as const;
const COMPACTION_REQUIRED = [...MESSAGE_IDENTITY.required, "time", "reason", "status"] as const;
const COMPACTION_USAGE = { cost: NUMBER, tokens: { $ref: "#/$defs/MessageTokens" } } as const;

/** The record schema, one definition per type the reader emits; the kinds are its named roots. */
export const RECORD_SCHEMA = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: "verbatim:opencode-record",
  $defs: {
    MessageModel: {
      type: "object",
      properties: { id: STRING, providerID: STRING, variant: STRING },
      required: ["id", "providerID"],
      additionalProperties: false,
    },
    MessageTokens: {
      type: "object",
      properties: {
        input: NUMBER,
        output: NUMBER,
        reasoning: NUMBER,
        cache: {
          type: "object",
          properties: { read: NUMBER, write: NUMBER },
          required: ["read", "write"],
          additionalProperties: false,
        },
      },
      required: ["input", "output", "reasoning", "cache"],
      additionalProperties: false,
    },
    Created: {
      type: "object",
      properties: { created: TIME },
      required: ["created"],
      additionalProperties: false,
    },
    AssistantTime: {
      type: "object",
      properties: { created: TIME, firstToken: TIME, streamed: TIME, completed: TIME },
      required: ["created"],
      additionalProperties: false,
    },
    ToolTime: {
      type: "object",
      properties: { created: TIME, ran: TIME, completed: TIME },
      required: ["created"],
      additionalProperties: false,
    },
    ReasoningTime: {
      type: "object",
      properties: { created: TIME, completed: TIME },
      required: ["created"],
      additionalProperties: false,
    },
    // Where a prompt's file came from (2.7.0 prompt.ts FileSource): inline, or a uri.
    FileSource: {
      type: "object",
      discriminator: { propertyName: "type" },
      oneOf: [
        {
          properties: { type: { const: "inline" } },
          required: ["type"],
          additionalProperties: false,
        },
        {
          properties: { type: { const: "uri" }, uri: STRING },
          required: ["type", "uri"],
          additionalProperties: false,
        },
      ],
    },
    // An @-mention's span in the prompt (2.7.0 prompt.ts PromptMention).
    Mention: {
      type: "object",
      properties: { start: NUMBER, end: NUMBER, text: STRING },
      required: ["start", "end", "text"],
      additionalProperties: false,
    },
    // An attachment as the reader keeps it: the row's entry with the bytes' digest under `data`, for inline bytes
    // and for a resolved media reference alike, the reference beside it until the walk names it and it goes.
    // @opencode/schema's SessionMessage.User types `data` as the bytes, where this record holds their digest.
    UserFile: {
      type: "object",
      properties: {
        mime: STRING,
        source: { $ref: "#/$defs/FileSource" },
        name: STRING,
        description: STRING,
        mention: { $ref: "#/$defs/Mention" },
        data: SHA256_URN,
        uri: MEDIA_REFERENCE,
      },
      required: ["mime", "source", "data"],
      additionalProperties: false,
    },
    // A turn row the reader hangs on the step before it: an idle row (how the turn ended), a switch row 2.7.0
    // stores on a resume under another model or another agent, or the notice it stores before a turn whose
    // instruction sources changed (session-message.ts System); a switch row and a notice carry their kind.
    IdleMessage: {
      oneOf: [
        {
          type: "object",
          properties: {
            ...MESSAGE_IDENTITY.properties,
            metadata: OBJECT,
            time: { $ref: "#/$defs/Created" },
            outcome: STRING,
            error: { $ref: "#/$defs/SessionError" },
          },
          required: [...MESSAGE_IDENTITY.required, "time", "outcome"],
          // No `type` here, so a switch row (which carries one) is told from an idle row before its keys are judged.
          not: { required: ["type"] },
          additionalProperties: false,
        },
        {
          type: "object",
          properties: {
            ...MESSAGE_IDENTITY.properties,
            type: { const: "model-switched" },
            metadata: OBJECT,
            time: { $ref: "#/$defs/Created" },
            model: { $ref: "#/$defs/MessageModel" },
            previous: { $ref: "#/$defs/MessageModel" },
          },
          required: [...MESSAGE_IDENTITY.required, "type", "time", "model"],
          additionalProperties: false,
        },
        {
          type: "object",
          properties: {
            ...MESSAGE_IDENTITY.properties,
            type: { const: "agent-switched" },
            metadata: OBJECT,
            time: { $ref: "#/$defs/Created" },
            agent: STRING,
            previous: STRING,
          },
          required: [...MESSAGE_IDENTITY.required, "type", "time", "agent"],
          additionalProperties: false,
        },
        {
          type: "object",
          properties: {
            ...MESSAGE_IDENTITY.properties,
            type: { const: "system" },
            metadata: OBJECT,
            time: { $ref: "#/$defs/Created" },
            text: STRING,
            description: STRING,
          },
          required: [...MESSAGE_IDENTITY.required, "type", "time", "text"],
          additionalProperties: false,
        },
      ],
    },
    // A result's text declares type and text alone (2.7.0 tool.ts TextContent), unlike an assistant text's native.
    ToolResultItem: {
      type: "object",
      discriminator: { propertyName: "type" },
      oneOf: [
        {
          properties: { type: { const: "text" }, text: STRING },
          required: ["type", "text"],
          additionalProperties: false,
        },
        {
          properties: { type: { const: "file" }, mime: STRING, uri: STRING, name: STRING },
          required: ["type", "mime", "uri"],
          additionalProperties: false,
        },
      ],
    },
    // The error 2.7.0 records on a failed call (session-error.ts): its type and message, and the provider's status,
    // response body, and retry delay where it gave them; the reader gives the type and message back and keeps
    // the rest under the record.
    SessionError: {
      type: "object",
      properties: {
        type: STRING,
        message: STRING,
        status: { type: "integer", minimum: 100, maximum: 599 },
        response: {
          type: "object",
          properties: { body: STRING },
          required: ["body"],
          additionalProperties: false,
        },
        retryAfterMs: { type: "integer", minimum: 0 },
      },
      required: ["type", "message"],
      additionalProperties: false,
    },
    // An item an assistant row holds inline where it has no part rows, which the reader gives back as a part.
    InlineItem: {
      type: "object",
      discriminator: { propertyName: "type" },
      oneOf: [
        { ...TEXT_ITEM, additionalProperties: false },
        { ...REASONING_ITEM, additionalProperties: false },
        { ...TOOL_ITEM, additionalProperties: false },
      ],
    },
    // The four states 2.7.0 holds a call in (session-message.ts).
    ToolState: {
      type: "object",
      discriminator: { propertyName: "status" },
      oneOf: [
        {
          properties: { status: { const: "streaming" }, input: STRING },
          required: ["status", "input"],
          additionalProperties: false,
        },
        {
          properties: {
            status: { const: "running" },
            input: OBJECT,
            metadata: OBJECT,
            data: {},
          },
          required: ["status", "input", "metadata"],
          additionalProperties: false,
        },
        {
          // A completed result is one item or more (2.7.0 NonEmptyArray), as is a failed call's where it has one.
          properties: {
            status: { const: "completed" },
            input: OBJECT,
            content: { type: "array", items: { $ref: "#/$defs/ToolResultItem" }, minItems: 1 },
            metadata: OBJECT,
          },
          required: ["status", "input", "content"],
          additionalProperties: false,
        },
        {
          properties: {
            status: { const: "error" },
            input: OBJECT,
            error: { $ref: "#/$defs/SessionError" },
            content: { type: "array", items: { $ref: "#/$defs/ToolResultItem" }, minItems: 1 },
            metadata: OBJECT,
          },
          required: ["status", "input", "error"],
          additionalProperties: false,
        },
      ],
    },
    SessionUsage: {
      type: "object",
      properties: {
        cost: NUMBER,
        tokens_input: NUMBER,
        tokens_output: NUMBER,
        tokens_reasoning: NUMBER,
        tokens_cache_read: NUMBER,
        tokens_cache_write: NUMBER,
      },
      required: [
        "cost",
        "tokens_input",
        "tokens_output",
        "tokens_reasoning",
        "tokens_cache_read",
        "tokens_cache_write",
      ],
      additionalProperties: false,
    },
    ProjectRow: {
      type: "object",
      properties: {
        id: STRING,
        worktree: STRING,
        vcs: NULLABLE_STRING,
        name: NULLABLE_STRING,
        icon_url: NULLABLE_STRING,
        icon_url_override: NULLABLE_STRING,
        icon_color: NULLABLE_STRING,
        time_created: COUNT,
        time_updated: COUNT,
        time_initialized: NULLABLE_INTEGER,
        time_active: COUNT,
        time_archived: NULLABLE_COUNT,
        sandboxes: STRING,
        commands: NULLABLE_STRING,
      },
      required: ["id", "worktree", "time_created", "time_updated", "time_active", "sandboxes"],
      additionalProperties: false,
    },
    // The session row less the columns the header carries (its id, parent, directory, title, version, model,
    // creation), the model parsed, the leading idle rows, the project row, the event sequence, and the usage
    // the messages carried as read.
    session: {
      type: "object",
      properties: {
        project_id: STRING,
        workspace_id: NULLABLE_STRING,
        fork_session_id: NULLABLE_STRING,
        fork_boundary: NULLABLE_STRING,
        slug: STRING,
        path: NULLABLE_STRING,
        share_url: NULLABLE_STRING,
        summary_additions: NULLABLE_NUMBER,
        summary_deletions: NULLABLE_NUMBER,
        summary_files: NULLABLE_NUMBER,
        summary_diffs: NULLABLE_STRING,
        metadata: NULLABLE_STRING,
        cost: NUMBER,
        tokens_input: NUMBER,
        tokens_output: NUMBER,
        tokens_reasoning: NUMBER,
        tokens_cache_read: NUMBER,
        tokens_cache_write: NUMBER,
        revert: NULLABLE_STRING,
        permission: NULLABLE_STRING,
        agent: NULLABLE_STRING,
        time_updated: TIME,
        time_busy: NULLABLE_TIME,
        time_idle: NULLABLE_TIME,
        time_viewed: NULLABLE_TIME,
        idle_outcome: NULLABLE_STRING,
        time_compacting: NULLABLE_INTEGER,
        time_archived: NULLABLE_TIME,
        time_suspended: NULLABLE_INTEGER,
        resume_attempts: NUMBER,
        doorbell: NUMBER,
        model: { $ref: "#/$defs/MessageModel" },
        // The reader writes the list, empty or not, and the writer reads none as none, so the key is not required.
        leading_idle: { type: "array", items: { $ref: "#/$defs/IdleMessage" } },
        project: { $ref: "#/$defs/ProjectRow" },
        event_sequence: {
          type: "object",
          properties: { seq: NUMBER, owner_id: NULLABLE_STRING },
          required: ["seq", "owner_id"],
          additionalProperties: false,
        },
        messages_usage: { $ref: "#/$defs/SessionUsage" },
      },
      required: [
        "project_id",
        "slug",
        "cost",
        "tokens_input",
        "tokens_output",
        "tokens_reasoning",
        "tokens_cache_read",
        "tokens_cache_write",
        "time_updated",
        "resume_attempts",
        "doorbell",
        "messages_usage",
      ],
      additionalProperties: false,
    },
    // A user row carries no usage and no model (2.7.0 User), so a key past these is another row's.
    user: {
      type: "object",
      properties: {
        ...MESSAGE_SHARED,
        time: { $ref: "#/$defs/Created" },
        text: STRING,
        files: { type: "array", items: { type: "object", $ref: "#/$defs/UserFile" } },
        // The agents and skills @-mentioned in the prompt (2.7.0 prompt.ts).
        agents: {
          type: "array",
          items: {
            type: "object",
            properties: { name: STRING, mention: { $ref: "#/$defs/Mention" } },
            required: ["name"],
            additionalProperties: false,
          },
        },
        skills: {
          type: "array",
          items: {
            type: "object",
            properties: {
              id: STRING,
              name: STRING,
              text: STRING,
              mention: { $ref: "#/$defs/Mention" },
            },
            required: ["id", "name"],
            additionalProperties: false,
          },
        },
      },
      required: [...MESSAGE_IDENTITY.required, "time", "text"],
      additionalProperties: false,
    },
    assistant: {
      type: "object",
      properties: {
        ...MESSAGE_SHARED,
        parts: NUMBER,
        time: { $ref: "#/$defs/AssistantTime" },
        agent: STRING,
        model: { $ref: "#/$defs/MessageModel" },
        credentialID: STRING,
        content: { type: "array", items: { $ref: "#/$defs/InlineItem" } },
        // The snapshot's ids and files are each optional (2.7.0), so an empty snapshot is a value.
        snapshot: {
          type: "object",
          properties: { start: STRING, end: STRING, files: { type: "array", items: STRING } },
          additionalProperties: false,
        },
        finish: STRING,
        rawFinish: STRING,
        native: OBJECT,
        cost: NUMBER,
        tokens: { $ref: "#/$defs/MessageTokens" },
        error: { $ref: "#/$defs/SessionError" },
        retry: {
          type: "object",
          properties: {
            attempt: { type: "integer", minimum: 1 },
            at: TIME,
            error: { $ref: "#/$defs/SessionError" },
          },
          required: ["attempt", "at", "error"],
          additionalProperties: false,
        },
      },
      required: [...MESSAGE_IDENTITY.required, "parts", "time", "agent", "model", "content"],
      additionalProperties: false,
    },
    // A compaction row in one of its three states (2.7.0), told apart by the status word, each closed to that
    // state's keys: running holds the summary so far and no usage, completed the summary with the model, credential,
    // and native data that wrote it and the usage, failed the error and the usage.
    compaction: {
      type: "object",
      discriminator: { propertyName: "status" },
      oneOf: [
        {
          properties: { ...COMPACTION_SHARED, status: { const: "running" }, summary: STRING },
          required: [...COMPACTION_REQUIRED, "summary"],
          additionalProperties: false,
        },
        {
          properties: {
            ...COMPACTION_SHARED,
            status: { const: "completed" },
            model: { $ref: "#/$defs/MessageModel" },
            credentialID: STRING,
            native: OBJECT,
            summary: STRING,
            ...COMPACTION_USAGE,
          },
          required: [...COMPACTION_REQUIRED, "summary"],
          additionalProperties: false,
        },
        {
          properties: {
            ...COMPACTION_SHARED,
            status: { const: "failed" },
            error: { $ref: "#/$defs/SessionError" },
            ...COMPACTION_USAGE,
          },
          required: [...COMPACTION_REQUIRED, "error"],
          additionalProperties: false,
        },
      ],
    },
    text: {
      type: "object",
      properties: { ...PART_IDENTITY.properties, ...TEXT_ITEM.properties },
      required: TEXT_ITEM.required,
      oneOf: PART_IDENTITY.oneOf,
      additionalProperties: false,
    },
    reasoning: {
      type: "object",
      properties: { ...PART_IDENTITY.properties, ...REASONING_ITEM.properties },
      required: REASONING_ITEM.required,
      oneOf: PART_IDENTITY.oneOf,
      additionalProperties: false,
    },
    // `restored` is the reader's digest of a whole output it gave back from a cut row's file (session/output.ts
    // wholeOutput), which the writer compares an output against.
    tool: {
      type: "object",
      properties: { ...PART_IDENTITY.properties, restored: SHA256_URN, ...TOOL_ITEM.properties },
      required: TOOL_ITEM.required,
      oneOf: PART_IDENTITY.oneOf,
      additionalProperties: false,
    },
  },
} as const;

// strictRequired is off as in the ATIF validator: a branch may require a property its parent declares.
const ajv = new Ajv2020({
  allErrors: false,
  strict: true,
  strictRequired: false,
  discriminator: true,
});
ajv.addSchema(RECORD_SCHEMA as unknown as JsonObject);

// Ajv compiles a definition on its first lookup and keeps the validator by its reference, so no cache stands here.
function validatorOf(
  kind: RecordKind | "InlineItem" | "ReasoningTime" | "MessageModel",
): NonNullable<ReturnType<typeof ajv.getSchema>> {
  const validate = ajv.getSchema(`${RECORD_SCHEMA.$id}#/$defs/${kind}`);
  if (validate === undefined) throw new Error(`no record schema for ${kind}`);

  return validate;
}

/** Whether a reasoning row's time is one the store holds (ReasoningTime): a created instant, a completed one or none. */
export function isReasoningTime(time: unknown): boolean {
  return validatorOf("ReasoningTime")(time) === true;
}

/**
 * Why an assistant row's inline item is no part 2.7.0 writes (`InlineItem`: a text, a reasoning, or a tool with its
 * state and time), or nothing when it is one; the reader refuses such an item naming its message.
 */
export function inlineItemFault(item: unknown): string | undefined {
  const validate = validatorOf("InlineItem");

  return validate(item) ? undefined : deepestFault(validate.errors);
}

/** Whether a stored JSON value is a model as the rows spell one: `id` and `providerID`, a `variant` where named. */
export function isMessageModel(value: unknown): value is MessageModel {
  return validatorOf("MessageModel")(value) === true;
}

// The fault ajv's deepest error spells: its place, then its message.
function deepestFault(errors: readonly ErrorObject[] | null | undefined): string {
  const error = deepestError(errors);
  if (error === undefined) return "does not match the record schema";

  return `${error.instancePath === "" ? "/" : error.instancePath} ${error.message ?? "is invalid"}`;
}

/**
 * Why a retained record is not one the reader wrote, or nothing: the schema's deepest error, else the first leaf
 * the store's JSON would give back changed (a negative zero, an integer past 2^53 - 1, a lone surrogate), since
 * a record is written back as read.
 */
export function recordFault(kind: RecordKind, record: unknown): string | undefined {
  const validate = validatorOf(kind);
  if (!validate(record)) {
    return `the record is not the shape the reader wrote: ${deepestFault(validate.errors)}`;
  }

  const stale: UnsupportedField[] = [];
  refuseLeaves(stale, record, [], {
    skip: () => false,
    spell: (keys) => keys.map(String).join("."),
    limits: ENCODING,
    root: "payload",
  });
  const [first] = stale;

  return first === undefined
    ? undefined
    : `the record is written back as read, and ${first.path} would come back changed: ${first.why}`;
}
