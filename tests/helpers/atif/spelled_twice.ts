// A document whose last record runs a hook on its second spelling: the writer's first pass checks every line and
// its second writes them, so a write can be held or broken after the check passed. JSON.stringify spells a value
// through its toJSON, and the cast hands the hook to a payload typed as the JSON it is to the reader. A node child
// imports this too, so the hook rides into the shipped runtime's write.
import type { AtifTrajectory } from "../../../src/atif/document/records.ts";
import type { JsonObject } from "../../../src/shared/json.ts";

/** `document` with one extension record whose payload runs `onSecond` the second time it is spelled. */
export function spelledTwice(document: AtifTrajectory, onSecond: () => void): AtifTrajectory {
  let spelled = 0;
  const data = {
    toJSON(): JsonObject {
      spelled += 1;
      if (spelled === 2) onSecond();

      return {};
    },
  };
  const hook = { namespace: "com.example.hook", data: data as unknown as JsonObject };

  return { ...document, extensions: [{ type: "extension", extension: hook }] };
}
