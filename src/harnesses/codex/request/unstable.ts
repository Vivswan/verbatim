// What varies in this harness's text between two probe runs, by the grammar Codex's own minting leaves around it:
// the ids it mints at the turn, the turn's start, and a fresh item's creation time.

import { spanNamer, type UnstableRule } from "../../../profile/measure/unstable.ts";

// What Codex mints anew at every turn, told from what it derives: the turn's id, the injected items' ids, a new
// context window's id, and a new window's tools declaration and base item (`at_`, `msg_`) are UUIDv7
// (`thread-context-ids`), where the thread's id, the plain route's base item and a legacy window's pair are v5 by
// content; the turn's start rides as a millisecond count inside the turn metadata string, and under the built-in
// provider a fresh item's creation time as a number leaf of fractional seconds, the one bare number the body varies in.
// An item id is owned
// with the prefix Codex spells its kind under (`id_prefix` in protocol/src/models.rs at the tag), one rule per
// prefix so the kind must agree on both sides: the word diff keeps the prefix glued to the id's first segment,
// the timestamp's top 32 bits, so a derived id minted in another 65.536-second window than the live one differs.
const ITEM_ID_PREFIXES = [
  "at",
  "msg",
  "amsg",
  "rs",
  "lsh",
  "fc",
  "tsc",
  "fco",
  "ctc",
  "ctco",
  "tso",
  "ws",
  "ig",
  "cmp",
] as const;

const V7_ID = "[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}(?![0-9a-f])";

const V4_ID = "[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}(?![0-9a-f])";

// The one v4 Codex mints per request, under its key inside the turn metadata string (`SamplingRequest::new`).
const SAMPLING_ID_KEY = "sampling_request_id";

const MINTED_ID_KIND = "minted-id";

const UNSTABLE_RULES: readonly UnstableRule[] = [
  ...ITEM_ID_PREFIXES.map((prefix) => ({
    pattern: new RegExp(`(?<![0-9a-z_])${prefix}_${V7_ID}`, "g"),
    kind: MINTED_ID_KIND,
  })),
  { pattern: new RegExp(`(?<![0-9a-z_])${V7_ID}`, "g"), kind: MINTED_ID_KIND },
  { pattern: new RegExp(`(?<="${SAMPLING_ID_KEY}":")${V4_ID}`, "g"), kind: MINTED_ID_KIND },
  { pattern: /(?<="turn_started_at_unix_ms":)\d+/g, kind: "turn-start" },
  { pattern: /^\d+(?:\.\d+)?$/g, kind: "create-time" },
];

/**
 * What varies where the two probe runs disagreed, by the token around the span: a UUIDv7, or the v4 sampling
 * request id under its key, is `minted-id`, the turn's millisecond start `turn-start`, a bare number leaf (a fresh
 * item's creation time) `create-time`; anything else is nobody's.
 */
export const unstableSpan = spanNamer(UNSTABLE_RULES);
