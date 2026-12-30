// One row of each kind the writer clones from the plug-in's own probe session, identity and content blanked, and
// the run's own values inside a row's nested objects blanked by path, so two probe runs give one exemplar set. A
// kind is a row type, split where the writer treats rows of one type differently: a user's text turn, a tool
// result, the compaction summary, and the harness's own caveats are four kinds of user row. The prompt snapshot
// rides along because it carries the version's own system prompt, the request shape for its tool list; nothing
// else of the probe's is kept.

import { readFileSync } from "node:fs";
import { getInUnsafe, setInUnsafe } from "@thi.ng/paths";
import { mapValues, omit } from "es-toolkit";
import type { Exemplars, Gap } from "../../../profile/store/records.ts";
import { messageOf } from "../../../shared/error.ts";
import type { JsonObject, JsonValue } from "../../../shared/json.ts";
import { isJsonObject } from "../../../shared/json.ts";
import type { SessionFiles } from "../../contract/records.ts";
import {
  type AttachmentRow,
  type Block,
  COMPACT_BOUNDARY,
  COMPACT_SUMMARY_KIND,
  isSyntheticRow,
  META_KIND,
  ROW_REFERENCES,
  type Row,
  SESSION_SUFFIX,
  SUBAGENT_META_KIND,
  SUBAGENT_META_SUFFIX,
  SYNTHETIC_KIND,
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
// What the writer clones, plus the prompt snapshot (the version's own system prompt) and the request shape (its
// tool list; the shape's system texts are blanked, the run's cwd inside them).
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
// The run's own values inside a row's nested objects, by path: a boundary's duration, and the rows a boundary names
// under its metadata, as the writer's own reference table lists them (ROW_REFERENCES; a list of uuids emptied, a
// uuid blanked). A reference at a row's top level is blanked by its key (BLANK_STRING_KEYS) with the other identity
// fields; a tool definition under the shape row is the version's own and stays as it is.
const BLANKED_PATHS: readonly (readonly [path: readonly string[], blank: JsonValue])[] = [
  [["compactMetadata", "durationMs"], 0],
  ...ROW_REFERENCES.system
    .filter(({ path }) => path.includes("."))
    .map(({ path, list }) => [path.split("."), list === true ? [] : ""] as const),
];
// The shape row's system blocks carry the run's environment block, its cwd inside; their texts go.
const SHAPE_SYSTEM = ["shape", "system"];

function kindOfUser(row: UserRow): string {
  if (row.isCompactSummary === true) return COMPACT_SUMMARY_KIND;
  if (row.isMeta === true) return META_KIND;

  const { content } = row.message;

  return typeof content !== "string" && content[0]?.type === "tool_result"
    ? TOOL_RESULT_KIND
    : USER_KIND;
}

// A notice is no boundary: cloned for a fresh compaction, its subtype would read back as a notice. A response the
// harness made up itself is no response: cloned, every fresh response would carry its error flag and its shape.
function kindOf(row: Row): string {
  switch (row.type) {
    case "user":
      return kindOfUser(row);
    case "assistant":
      return isSyntheticRow(row) ? SYNTHETIC_KIND : row.type;
    case "attachment":
      return `${ATTACHMENT_PREFIX}${(row as AttachmentRow).attachment.type}`;
    case "system":
      return row.subtype === COMPACT_BOUNDARY ? row.type : `${row.type}:${row.subtype}`;
    default:
      return row.type;
  }
}

function blankedBlocks(blocks: readonly Block[]): Block[] {
  const [first] = blocks;
  if (first?.type !== "tool_result") return [];

  const template = mapValues(omit(first, ["content", "is_error"]), (value, key) =>
    key === "tool_use_id" ? "" : value,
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

function blankedByPath(row: Record<string, unknown>): Record<string, unknown> {
  let out = row;
  for (const [path, blank] of BLANKED_PATHS) {
    if (getInUnsafe(out, path) !== undefined) out = setInUnsafe(out, path, blank);
  }

  const system: unknown = getInUnsafe(out, SHAPE_SYSTEM);
  if (!Array.isArray(system)) return out;

  const blocks = system.map((block: unknown) =>
    isJsonObject(block) && typeof block.text === "string" ? { ...block, text: "" } : block,
  );

  return setInUnsafe(out, SHAPE_SYSTEM, blocks);
}

function blanked(row: Record<string, unknown>): Record<string, unknown> {
  return blankedByPath(mapValues(row, (value, key) => blankedField(key, value)));
}

/** The rows of the session files the probe left: the main session and every sidechain under it. */
async function sessionRows(files: SessionFiles): Promise<Row[]> {
  const rows: Row[] = [];
  for (const path of files.paths.filter((path) => path.endsWith(SESSION_SUFFIX))) {
    rows.push(...(await readRows(path)).map((line) => line.row));
  }

  return rows;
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
  for (const row of await sessionRows(files)) {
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
  const row = (await sessionRows(files)).find(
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
