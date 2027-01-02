// The example as a harness that mints a wire id at every call and stamps one fixed clock: the script at
// `MINTING_SCRIPT` puts a fresh `metadata.user_id` and the same `metadata.stamped_at` into every request body,
// the grammar owns both, and the derive mints an id of its own and stamps another instant. The two runs agree on
// the stamp, so only its rule's declaration makes the leaf the profile's.
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import type { Harness } from "../../../../src/harnesses/contract/harness/harness.ts";
import { harness as example } from "../../../../src/harnesses/example/harness/harness.ts";
import {
  ISO_TIMESTAMP,
  type SpanNamer,
  spanNamer,
  type UnstableRule,
  UUID_PATTERN,
} from "../../../../src/profile/measure/unstable.ts";

/** The example's script minting a `metadata.user_id` and stamping `metadata.stamped_at` at every call, run as the minting example's binary. */
export const MINTING_SCRIPT = resolve(
  import.meta.dir,
  "../../../helpers/launch/minting_example.ts",
);

/** The wire leaf the script mints, as the profile's `unstable_leaves` spell it. */
export const MINTED_LEAF = "body.metadata.user_id";

/** The wire leaf the script stamps its clock into, the same on every call, so the two runs never vary in it. */
export const STAMPED_LEAF = "body.metadata.stamped_at";

/** The instant the script stamps on every call, hand-written. */
export const LIVE_STAMP = "2026-01-02T10:00:00Z";

/** The kind the minting example's gap rows carry for the id. */
export const MINTED_KIND = "minted-id";

/** The instant the derive stamps, another than the script's, so the two differ inside the grammar's token alone. */
const DERIVED_STAMP = "2026-01-02T10:00:01Z";

/** The rule owning the minted id, under both grammars below. */
const MINTED_RULE: UnstableRule = { pattern: UUID_PATTERN, kind: MINTED_KIND };

/** The example's grammar widened to own a minted id and the clock, the clock's leaf declared. */
export const MINTING_NAMER: SpanNamer = {
  unstableSpan: spanNamer([MINTED_RULE, { ...ISO_TIMESTAMP, leaves: [STAMPED_LEAF] }]),
};

/** The same grammar declaring no leaf for the clock: what a build measures of a stamp the two runs agree on. */
export const UNDECLARED_NAMER: SpanNamer = {
  unstableSpan: spanNamer([MINTED_RULE, ISO_TIMESTAMP]),
};

/** The example as a harness that mints a wire id at the turn and stamps its clock, under `namer`: its derive mints an id of its own and stamps another instant. */
export function mintingExample(namer: SpanNamer = MINTING_NAMER): Harness {
  return {
    ...example,
    ...namer,
    deriveRequest: (document, profiles, turn, placement, slots, history) => {
      const derived = example.deriveRequest(document, profiles, turn, placement, slots, history);
      const metadata = { user_id: randomUUID(), stamped_at: DERIVED_STAMP };
      const extras = { ...derived.params.extras, metadata };

      return { ...derived, params: { ...derived.params, extras } };
    },
  };
}
