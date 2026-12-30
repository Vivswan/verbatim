// One row of each kind the writer clones from the plug-in's own probe session, identity and content blanked. A kind
// is a row type, split where the writer treats rows of one type differently: a user's text turn, a tool result, the
// compaction summary, and the harness's own caveats are four kinds of user row. The prompt snapshot and the request
// shape ride along because they carry the version's own system prompt; nothing else of the probe's is kept.

import { readFileSync } from "node:fs";
import type { Exemplars, Gap } from "../../../profile/store/records.ts";
import { messageOf } from "../../../shared/error.ts";
import type { JsonObject } from "../../../shared/json.ts";
import { isJsonObject } from "../../../shared/json.ts";
import type { SessionFiles } from "../../contract/records.ts";
import {
  type AttachmentRow,
  type Block,
  COMPACT_SUMMARY_KIND,
  META_KIND,
  type Row,
  SESSION_SUFFIX,
  SUBAGENT_META_KIND,
  SUBAGENT_META_SUFFIX,
  type UserRow,
} from "../harness/records.ts";
import { readRows, StoreError } from "../store/rows.ts";

const ATTACHMENT_PREFIX = "attachment:";
const USER_KIND = "user";
const TOOL_RESULT_KIND = "tool_result";
// The attachment row the harness writes for the model it runs under, whose identity names the catalog row it found:
// a marketing name for a row it carries, none for a model it does not know.
const MODEL_ATTACHMENT = "model";

/** The gap kind a build reports when the probe's session shows no catalog row for the model it ran under, or none at all. */
export const CATALOG_KIND = "published-catalog";
// What the writer clones, plus the two records that carry the version's own system prompt.
const CLONED_KINDS = new Set([
  USER_KIND,
  TOOL_RESULT_KIND,
  COMPACT_SUMMARY_KIND,
  META_KIND,
  "assistant",
  "system",
  "attachment:prompt_snapshot",
  "api-request-shape",
]);
const BLANK_STRING_KEYS = new Set([
  "uuid",
  "parentUuid",
  "logicalParentUuid",
  "timestamp",
  "sessionId",
  "cwd",
  "gitBranch",
  "agentId",
  "promptId",
  "turnPromptId",
  "sourceToolAssistantUUID",
  "requestRef",
  "leafUuid",
  "id",
  "requestDigest",
  "slug",
  "promptUuid",
  "lastRowUuid",
  "toolUseId",
  "description",
  "shapeHash",
]);
const BLANK_VALUE_KEYS = new Set(["toolUseResult"]);
const BLANK_LIST_KEYS = new Set(["tail"]);
const BLANK_NUMBER_KEYS = new Set(["sentAtMs", "startTime"]);

function kindOfUser(row: UserRow): string {
  if (row.isCompactSummary === true) return COMPACT_SUMMARY_KIND;
  if (row.isMeta === true) return META_KIND;

  const { content } = row.message;

  return typeof content !== "string" && content[0]?.type === "tool_result"
    ? TOOL_RESULT_KIND
    : USER_KIND;
}

function kindOf(row: Row): string {
  switch (row.type) {
    case "user":
      return kindOfUser(row);
    case "attachment":
      return `${ATTACHMENT_PREFIX}${(row as AttachmentRow).attachment.type}`;
    default:
      return row.type;
  }
}

function blankedBlocks(blocks: readonly Block[]): Block[] {
  const [first] = blocks;
  if (first?.type !== "tool_result") return [];

  const template = Object.fromEntries(
    Object.entries(first)
      .filter(([key]) => key !== "content" && key !== "is_error")
      .map(([key, value]) => [key, key === "tool_use_id" ? "" : value]),
  );

  return [template as Block];
}

function blankedMessage(message: Record<string, unknown>): Record<string, unknown> {
  const { content } = message;
  const blank =
    typeof content === "string"
      ? ""
      : blankedBlocks(Array.isArray(content) ? (content as Block[]) : []);

  return { ...blanked(message), content: blank };
}

// One field of a row blanked by its key: the message by its own rule, an identity value emptied, a list or a count
// zeroed, anything else as it is.
function blankedField(key: string, value: unknown): unknown {
  if (key === "message" && typeof value === "object" && value !== null) {
    return blankedMessage(value as Record<string, unknown>);
  }

  if (BLANK_VALUE_KEYS.has(key) || (BLANK_STRING_KEYS.has(key) && typeof value === "string")) {
    return "";
  }

  if (BLANK_LIST_KEYS.has(key) && Array.isArray(value)) return [];
  if (BLANK_NUMBER_KEYS.has(key) && typeof value === "number") return 0;

  return value;
}

function blanked(row: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(row).map(([key, value]) => [key, blankedField(key, value)]),
  );
}

/** The session files the probe left: the main session and every sidechain under it. */
function sessionRows(files: SessionFiles): Row[] {
  return files.paths
    .filter((path) => path.endsWith(SESSION_SUFFIX))
    .flatMap((path) => readRows(path).map((line) => line.row));
}

/** The first sidechain meta file among the probe's files, blanked, under its own kind. */
function metaExemplar(files: SessionFiles): JsonObject | undefined {
  const path = files.paths.find((candidate) => candidate.endsWith(SUBAGENT_META_SUFFIX));
  if (path === undefined) return undefined;

  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new StoreError({ file: path, line: 1 }, `not JSON: ${messageOf(error)}`);
  }

  return isJsonObject(parsed) ? (blanked(parsed) as JsonObject) : undefined;
}

/**
 * One blanked row per kind across the probe's session files, the first of each kind in file order.
 *
 * @throws {StoreError} a row of a file is out of its kind's shape
 */
export async function exemplars(files: SessionFiles): Promise<Exemplars> {
  const exemplars = new Map<string, JsonObject>();
  for (const row of sessionRows(files)) {
    const kind = kindOf(row);
    if (!CLONED_KINDS.has(kind) || exemplars.has(kind)) continue;

    exemplars.set(kind, blanked(row) as JsonObject);
  }

  const meta = metaExemplar(files);
  if (meta !== undefined) exemplars.set(SUBAGENT_META_KIND, meta);

  return Object.fromEntries(exemplars);
}

/**
 * What the probe's session shows of the model row the harness found, which the fence cannot settle: the harness
 * lays a catalog it fetches from the network over the rows its binary carries, so a model the binary has no row
 * for (its model attachment naming no marketing name) got the no-row shape here and may get another live.
 *
 * @throws {StoreError} a row of a file is out of its kind's shape
 */
export async function catalogGaps(files: SessionFiles): Promise<readonly Gap[]> {
  const row = sessionRows(files).find(
    (candidate) =>
      candidate.type === "attachment" && candidate.attachment.type === MODEL_ATTACHMENT,
  );
  const identity = row?.type === "attachment" ? row.attachment.identity : undefined;
  if (!isJsonObject(identity)) {
    return [
      {
        kind: CATALOG_KIND,
        note: "the probe's session shows no model row the harness found, so whether the binary carries one for the model is unmeasured",
      },
    ];
  }
  if (typeof identity.marketingName === "string") return [];

  return [
    {
      kind: CATALOG_KIND,
      note: `the binary carries no row for the model ${String(identity.modelId ?? "it ran under")}: the request is the no-row shape, which a row the published catalog adds would change unmeasured`,
    },
  ];
}
