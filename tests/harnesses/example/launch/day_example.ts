// The example's script printing the day of its run: a `Today: <YYYY-MM-DD>` line under the base prompt of every
// call, before the placement's instructions as the example's derive lays them, the day of the process's clock in
// its zone, as a harness prints it.

import {
  EXAMPLE_DAY_LABEL,
  EXAMPLE_PROMPT,
} from "../../../../src/harnesses/example/harness/records.ts";
import { localDate } from "../../../../src/profile/measure/slots.ts";
import { runPatched } from "./patched_example.ts";

await runPatched((body) => ({
  ...body,
  system: String(body.system).replace(
    EXAMPLE_PROMPT,
    `${EXAMPLE_PROMPT}\n${EXAMPLE_DAY_LABEL}${localDate()}`,
  ),
}));
