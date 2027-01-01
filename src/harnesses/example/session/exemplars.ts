// One record of each kind the writer clones, read back from the probe's own session files with identity blanked,
// so a profile carries the harness's spelling of a session and nothing that varies from build to build. A step's
// kind is its source, since the writer spells a user, an agent, and a system step apart.

import { readFile } from "node:fs/promises";
import { jsonl } from "js-jsonl";
import { transform } from "neotraverse/safe";
import type { Exemplars } from "../../../profile/store/records.ts";
import type { JsonObject } from "../../../shared/json.ts";
import { isJsonObject } from "../../../shared/json.ts";
import type { SessionFiles } from "../../contract/records/records.ts";
import { splitSessionFile } from "./read.ts";

const IDENTITY_FIELDS: ReadonlySet<string> = new Set([
  "session_id",
  "trajectory_id",
  "step_id",
  "action_id",
  "start_time",
  "end_time",
]);

function blankedValue(value: unknown): unknown {
  if (typeof value === "string") return "";
  if (typeof value === "number") return 0;

  return value;
}

// The record with every identity field blanked at any depth, the rest shared with the input; a blanked value is
// final, so an object under an identity key is kept whole.
function blanked(record: JsonObject): JsonObject {
  return transform(record, (node, edit) =>
    typeof node.key === "string" && IDENTITY_FIELDS.has(node.key)
      ? edit.replace(blankedValue(node.value))
      : undefined,
  );
}

function kindOf(record: Record<string, unknown>): string | undefined {
  if (typeof record.type !== "string") return undefined;
  if (record.type !== "step") return record.type;

  const source = isJsonObject(record.step) ? record.step.source : undefined;

  return typeof source === "string" ? `step:${source}` : record.type;
}

/**
 * The first record of each kind across the session files, identity blanked.
 *
 * @throws {Error} a file is unreadable or not a session file
 */
export async function exemplars(files: SessionFiles): Promise<Exemplars> {
  const found = new Map<string, JsonObject>();
  for (const path of files.paths) {
    const { atif } = splitSessionFile(await readFile(path, "utf8"), path);
    // Each line as the writer spelled it, read as JSON, not as a document: an exemplar is the record on disk.
    for (const record of jsonl.parse(atif)) {
      if (!isJsonObject(record)) continue;

      const kind = kindOf(record);
      if (kind === undefined || found.has(kind)) continue;

      found.set(kind, blanked(record));
    }
  }

  return Object.fromEntries(found);
}
