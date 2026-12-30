// The example as a harness that mints a wire id at every call: the script beside this module puts a fresh
// `metadata.user_id` into every request body, the grammar owns the id, and the derive mints one of its own, as a
// derive of such a harness must. The build test and the check test both run it.
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import type { Harness } from "../../../src/harnesses/contract/records.ts";
import { harness as example } from "../../../src/harnesses/example/harness/harness.ts";
import { type SpanNamer, spanNamer, UUID_PATTERN } from "../../../src/profile/measure/unstable.ts";

/** The example's script minting a `metadata.user_id` at every call, run as the minting example's binary. */
export const MINTING_SCRIPT = resolve(import.meta.dir, "minting_example.ts");

/** The wire leaf the script mints, as the profile's `unstable_leaves` spell it. */
export const MINTED_LEAF = "body.metadata.user_id";

/** The kind the minting example's gap rows carry for the id. */
export const MINTED_KIND = "minted-id";

/** The example's grammar widened to own a minted id. */
export const MINTING_NAMER: SpanNamer = {
  unstableSpan: spanNamer([{ pattern: UUID_PATTERN, kind: MINTED_KIND }]),
};

/** The example as a harness that mints a wire id at the turn: its grammar owns the id, and its derive mints one of its own. */
export function mintingExample(): Harness {
  return {
    ...example,
    ...MINTING_NAMER,
    deriveRequest: (document, profile, turn, placement, slots) => {
      const derived = example.deriveRequest(document, profile, turn, placement, slots);
      const extras = { ...derived.params.extras, metadata: { user_id: randomUUID() } };

      return { ...derived, params: { ...derived.params, extras } };
    },
  };
}
