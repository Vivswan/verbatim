// Which ATIF a file is, from its first line alone, in the order the spec's migration reference fixes.
import { isJsonObject } from "../../shared/json.ts";
import { stripBom } from "./util.ts";

/**
 * `v2-trajectories` and `v2-events` are NDJSON with a `meta` header; `v2-events-headerless` opens with an event
 * record; `v1-minified` is a one-line v1.x document; `v1-document` is anything else, read as one JSON value.
 */
export type AtifFormat =
  "v2-trajectories" | "v2-events" | "v2-events-headerless" | "v1-minified" | "v1-document";

/** The first line of `text`, without a byte order mark, as JSON; undefined when it is not one JSON value. */
function firstLineJson(text: string): unknown {
  const body = stripBom(text).text;
  const end = body.indexOf("\n");
  const line = end === -1 ? body : body.slice(0, end);

  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
}

/** Classifies `text` by its first line; a line that is not one JSON object means a pretty-printed v1 document. */
export function detectAtifFormat(text: string): AtifFormat {
  const first = firstLineJson(text);
  if (!isJsonObject(first)) return "v1-document";

  if (first.type === "meta") {
    const events = isJsonObject(first.meta) && first.meta.document_type === "events";
    return events ? "v2-events" : "v2-trajectories";
  }

  if (typeof first.schema_version === "string" && first.schema_version.startsWith("ATIF-v1")) {
    return "v1-minified";
  }

  if (first.type === "event") return "v2-events-headerless";

  return "v1-document";
}
