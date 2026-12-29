// The printed request at the CLI boundary: the neutral shape `verbatim request` prints with no `--as` is one JSON
// object naming the harness, the model, and the params (src/request/records.ts `Request`; its lists are optional),
// so an exit 0 that printed anything else is read as no request.
import { isJsonObject, type JsonObject, parsedObject } from "../../../src/shared/json.ts";

/**
 * The printed neutral request `text` holds (JSON, one object, the harness's name and version, the model, the
 * params), or nothing when it is no such request.
 */
export function neutralRequest(text: string): JsonObject | undefined {
  const value = parsedObject(text);
  const neutral =
    value !== undefined &&
    isJsonObject(value.harness) &&
    typeof value.harness.name === "string" &&
    typeof value.harness.version === "string" &&
    typeof value.model === "string" &&
    isJsonObject(value.params);

  return neutral ? value : undefined;
}
