// The printed request at the CLI boundary: the neutral shape `verbatim request` prints with no `--as` is one JSON
// object naming the harness, the model, and the params (src/request/records.ts `Request`; its lists are optional),
// so an exit 0 that printed anything else is read as no request.
import { isJsonObject, parsedObject } from "../../../src/shared/json.ts";

/** Whether `text` is a printed neutral request: JSON, one object, the harness's name and version, the model, the params. */
export function isNeutralRequestText(text: string): boolean {
  const value = parsedObject(text);

  return (
    value !== undefined &&
    isJsonObject(value.harness) &&
    typeof value.harness.name === "string" &&
    typeof value.harness.version === "string" &&
    typeof value.model === "string" &&
    isJsonObject(value.params)
  );
}
