// The shipped script the fence pick runs inside each backend: the network control where this process is, its
// reading as one JSON line on stdout. A failure of its own exits CONTROL_FAILED, never the interpreter's 1, which
// the pick reads as the fence tool's own refusal.

import { messageOf } from "../../../shared/error.ts";
import { CONTROL_FAILED } from "../select/records.ts";
import { checkNetwork } from "./network.ts";

try {
  process.stdout.write(`${JSON.stringify(await checkNetwork())}\n`);
} catch (error) {
  process.stderr.write(`${messageOf(error)}\n`);
  process.exitCode = CONTROL_FAILED;
}
