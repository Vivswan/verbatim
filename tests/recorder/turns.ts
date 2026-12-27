// The one scripted tool turn every recorder test answers with, hand-authored; each test keeps its own expected
// provider output and prescribes the usage it wants reported.
import type { ScriptedTurn } from "../../src/recorder/records.ts";
import type { Metrics } from "../../src/request/records.ts";

/** A turn that says "Reading it." and calls read_file on notes.txt, stopping for the tool. */
export function toolTurn(usage: Metrics): ScriptedTurn {
  return {
    text: "Reading it.",
    tool_calls: [{ id: "call_1", name: "read_file", arguments: { path: "notes.txt" } }],
    stop: "tool_use",
    usage,
  };
}
