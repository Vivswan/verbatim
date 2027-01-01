// The shipped script the fence pick runs inside a backend asked to show a workspace at a claim: the placement
// reading where this process is, the marker file named by the one argument read and the control's writes made in
// the cwd, as one JSON line on stdout. A failure of its own exits CONTROL_FAILED, never the interpreter's 1, which
// the pick reads as the fence tool's own refusal.

import { messageOf } from "../../../shared/error.ts";
import { CONTROL_FAILED } from "../select/records.ts";
import { readPlacement } from "./placement.ts";

try {
  const [markerPath] = process.argv.slice(2);
  if (markerPath === undefined) throw new Error("usage: place <marker-file>");

  process.stdout.write(`${JSON.stringify(readPlacement(markerPath))}\n`);
} catch (error) {
  process.stderr.write(`${messageOf(error)}\n`);
  process.exitCode = CONTROL_FAILED;
}
