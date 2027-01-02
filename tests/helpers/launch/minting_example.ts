// The example's script with two leaves of its own: a `metadata.user_id` minted at every call, as a harness mints a
// request id at the turn, and a `metadata.stamped_at` fixed to one instant, as a clock stamped to the second reads
// the same in two runs started side by side. The build runs it as the binary of an example whose derive mints an
// id and stamps another instant.

import { randomUUID } from "node:crypto";
import { LIVE_STAMP } from "../../harnesses/example/launch/minting.ts";
import { runPatched } from "./patched_example.ts";

await runPatched((body) => ({
  ...body,
  metadata: { user_id: randomUUID(), stamped_at: LIVE_STAMP },
}));
