// What the store, session, request and launch modules share: the verbatim extension of any holder, the thread id a trajectory id becomes,
// the one reading of an image URL, the one reading of a command output's exit line, and where a thread's rollout
// goes (the block rule is harness/blocks.ts, the base instructions session/assignments.ts).

import { join } from "node:path";
import { apply as applyMergePatch } from "json-merge-patch";
import { v5, validate } from "uuid";
import { UUID } from "uuidv7";
import { sha256Urn } from "../../../atif/document/blobs.ts";
import { dataUrlOf, isMediaType } from "../../../atif/document/data-url.ts";
import type { Sha256Urn, Step } from "../../../atif/document/records.ts";
import {
  type ExtensionRecord,
  VERBATIM_EXTENSION_NAMESPACE,
} from "../../../atif/document/records.ts";
import { parseTimestamp } from "../../../atif/document/util.ts";
import { isJsonObject, type JsonObject, type JsonValue } from "../../../shared/json.ts";
import { encodable, type SessionDocument } from "../../contract/records.ts";
import {
  type AdditionalToolsItem,
  type ConfigurationUpdateItem,
  type ContextLine,
  type ResponseItem,
  ROLLOUT_FILE_NAME,
  SESSIONS_DIR,
  type TokenUsage,
  type TrajectoryExtension,
} from "../harness/records.ts";

const EXIT_CODE_LINE = /^Process exited with code (?<code>-?\d+)$/m;
const UNKNOWN_IMAGE_TYPE = "image/*";
const BASE64_HEAD = ";base64,";

// The namespace of the thread a non-UUID trajectory id becomes, shared by the writer and the derivation.
const THREAD_NAMESPACE = "9b1e4a2c-7d3f-5e8a-9c6b-2f1d0e3a4b5c";

// The last year the rollout file name's four digits spell.
const LAST_NAMED_YEAR = 9999;

// The file name's stamp, `YYYY-MM-DDThh-mm-ss`: the day's length before the `T`, and the whole.
const STAMP_DATE_LENGTH = 10;
const STAMP_LENGTH = 19;

// Codex's parser (uuid-rs `parse_str`) takes a thread id in four spellings, hyphenated, 32 hex digits, `urn:uuid:`
// and braced, the hex in either case, and matches the URN prefix's lower-case bytes alone; uuidv7's parser takes
// the same four and the prefix in any case, so that prefix is held here. The rollout schema's `uuid` admits the
// same four. The `uuid` library's validate and parse take the hyphenated form alone, so it cannot read them.
const URN_PREFIX = "urn:uuid:";

/** Whether an item type is a bare item of the harness's, which no part expresses: the tools declaration, and the reasoning effort update; the reader gives each a step of its own. */
export function isBareItemKind(type: unknown): type is "additional_tools" | "configuration_update" {
  return type === "additional_tools" || type === "configuration_update";
}

/** Whether a stored item is a bare item of the harness's (`isBareItemKind`), narrowed to its two kinds. */
export function isBareItem(
  item: ResponseItem,
): item is AdditionalToolsItem | ConfigurationUpdateItem {
  return isBareItemKind(item.type);
}

/** The holder's data under the verbatim namespace, typed as the caller knows it; absent when it kept none. */
export function extensionOf<T>(holder: {
  readonly extensions?: Record<string, unknown>;
}): T | undefined {
  return holder.extensions?.[VERBATIM_EXTENSION_NAMESPACE] as T | undefined;
}

/**
 * Whether a leaf comes back from the file as given: a number finite, no negative zero, and an integer within the
 * range JSON keeps exactly; a string well formed. The same rule the shared encoding check applies to every leaf;
 * the walk applies it first to the leaves a record cannot stand without, so the record goes whole in one pass.
 */
export function isSpelled(value: unknown): boolean {
  if (typeof value === "number") return encodable(value);

  return typeof value !== "string" || value.isWellFormed();
}

/**
 * The hyphenated lower-case spelling of a UUID Codex's parser would take in any of its four forms, the one every
 * thread id is compared and written in; nothing for a text that is none.
 */
export function uuidSpelled(value: string): string | undefined {
  if (value.toLowerCase().startsWith(URN_PREFIX) && !value.startsWith(URN_PREFIX)) return undefined;

  try {
    return UUID.parse(value).toString();
  } catch {
    return undefined;
  }
}

/**
 * The thread id a trajectory is written under and derived for: its own id, lower-cased, when that is a UUID the
 * library accepts as a namespace (RFC 9562 version and variant, either case), else the v5 UUID minted from it.
 */
export function threadIdOf(trajectoryId: string): string {
  return validate(trajectoryId) ? trajectoryId.toLowerCase() : v5(trajectoryId, THREAD_NAMESPACE);
}

/**
 * Whether a command's output text says the process exited with a non-zero code, which is the one mark of a failed
 * call the rollout has: the reader sets `errored` from it, and the writer carries no other.
 */
export function exitedNonZero(output: string): boolean {
  const code = EXIT_CODE_LINE.exec(output)?.groups?.code;

  return code !== undefined && Number(code) !== 0;
}

/**
 * How the item carries an image source, the one rule the writer and its walk share: by its blob when it names a
 * digest, else by the data URL it gives, else by its URL alone; `media` is the type the reader would give back
 * (`image/*` for a URL that names none).
 */
export type ImageCarriage =
  | { readonly by: "blob"; readonly digest: Sha256Urn }
  | { readonly by: "data"; readonly media: string; readonly bytes: Uint8Array | undefined }
  | { readonly by: "url"; readonly media: string };

/** The carriage of an image source. */
export function imageCarriage(source: {
  readonly digest?: Sha256Urn;
  readonly uri?: string;
}): ImageCarriage {
  if (source.digest !== undefined) return { by: "blob", digest: source.digest };
  if (source.uri === undefined) return { by: "url", media: UNKNOWN_IMAGE_TYPE };

  const parsed = dataUrlOf(source.uri);
  if (parsed === undefined) return { by: "url", media: UNKNOWN_IMAGE_TYPE };

  return { by: "data", media: parsed.media ?? UNKNOWN_IMAGE_TYPE, bytes: parsed.bytes };
}

/** An image's source as the reader has it: a base64 data URL by its bytes' digest, any other URL as a reference. */
export interface ImageSource {
  readonly digest?: Sha256Urn;
  readonly uri?: string;
  readonly media_type: string;
  readonly bytes?: Uint8Array;
}

/** The data URL an image by digest is written as: its media type as given, then its bytes in base64. */
export function blobDataUrl(mediaType: string, bytes: Uint8Array): string {
  return `data:${mediaType}${BASE64_HEAD}${Buffer.from(bytes).toString("base64")}`;
}

/**
 * Whether an image by digest would read back under its media type: a media type as RFC 2045 spells one, which
 * the data URL it is written as, read by the one decoder, gives back as given with the bytes as base64. A type
 * with parameters, a comma, a second slash, or a fragment mark comes back changed, or not as a data URL at all.
 */
export function mediaTypeCarried(mediaType: string): boolean {
  const back = dataUrlOf(blobDataUrl(mediaType, new Uint8Array()));

  return isMediaType(mediaType) && back?.base64 === true && back.media === mediaType;
}

/** The one reading of an image URL into a source: a base64 data URL's bytes come with it, by their digest. */
export function imageSourceOf(url: string): ImageSource {
  const parsed = dataUrlOf(url);
  const media_type = parsed?.media ?? UNKNOWN_IMAGE_TYPE;
  if (parsed?.bytes === undefined) return { uri: url, media_type };

  return { digest: sha256Urn(parsed.bytes), media_type, bytes: parsed.bytes };
}

/**
 * The UTC day and clock of an RFC 3339 date-time as the rollout file name spells them: the offset taken off and
 * the Date's own UTC rendering cut at the day and the clock (a leap second as the 59th the instant holds, since
 * Codex's name parser takes no 60th); nothing when the UTC year is outside the four digits the name spells, the
 * years the rendering spells in four digits too.
 */
export function rolloutStamp(
  text: string,
): { readonly date: string; readonly clock: string } | undefined {
  const parsed = parseTimestamp(text);
  if (parsed === undefined) return undefined;

  const at = new Date(parsed.seconds * 1000);
  const year = at.getUTCFullYear();
  if (year < 0 || year > LAST_NAMED_YEAR) return undefined;

  const iso = at.toISOString();

  return {
    date: iso.slice(0, STAMP_DATE_LENGTH),
    clock: iso.slice(STAMP_DATE_LENGTH + 1, STAMP_LENGTH),
  };
}

/** A retained rollout name the writer keeps, under the thread's id, and the UTC day its stamp names, `YYYY-MM-DD`. */
export interface KeptName {
  readonly kind: "kept";
  readonly name: string;
  readonly day: string;
}

/** What a retained rollout name is to the writer: the name kept under the thread's id, or why the writer does not keep it. */
export type KeptNameFate =
  KeptName | { readonly kind: "off-grammar" | "unlistable-stamp" | "other-thread" };

// Codex parses the stamp as a calendar time (rollout_file_name.rs) and lists no file named otherwise: the
// repository's RFC 3339 parser refuses the same stamps once the clock is spelled its way, a leap second apart,
// which it names and Codex's parser takes no 60th of.
function isUnlistableStamp(stamp: string): boolean {
  const clock = stamp.slice(STAMP_DATE_LENGTH + 1).replaceAll("-", ":");
  const parsed = parseTimestamp(`${stamp.slice(0, STAMP_DATE_LENGTH)}T${clock}Z`);

  return parsed === undefined || parsed.leap;
}

/**
 * What the writer makes of a retained rollout name for thread `id`, recorded under `recordedId`: the name under
 * `id` while it is of the one-id form the writer keeps (its UUID hyphenated and lower case, as Codex renders a
 * name), its stamp one Codex lists, and its id this thread's or the recorded thread's, the recorded id read in
 * any spelling Codex parses (renamed as every line's is); else why it has no place. Codex finds a thread's rollout by
 * the thread id in its file name (`find_thread_path_by_id_from_filenames` in list.rs at the tag), a reverted
 * thread's `<thread id>_<rollout id>` name included, which the writer does not carry.
 */
export function keptNameFate(name: string, id: string, recordedId: string): KeptNameFate {
  const groups = ROLLOUT_FILE_NAME.exec(name)?.groups;
  if (groups?.stamp === undefined || groups.id === undefined) return { kind: "off-grammar" };
  if (isUnlistableStamp(groups.stamp)) return { kind: "unlistable-stamp" };
  if (groups.id !== id && groups.id !== uuidSpelled(recordedId)) return { kind: "other-thread" };

  return {
    kind: "kept",
    name: name.replace(groups.id, id),
    day: groups.stamp.slice(0, STAMP_DATE_LENGTH),
  };
}

/**
 * The rollout file of thread `id` under `home`: the kept name under the day its stamp names, else a fresh name
 * under the UTC day of `startTime`.
 *
 * @throws {Error} `startTime` is not a timestamp and no kept name serves
 */
export function rolloutPath(home: string, id: string, startTime: string, kept?: KeptName): string {
  if (kept !== undefined) return join(home, SESSIONS_DIR, ...kept.day.split("-"), kept.name);

  const at = rolloutStamp(startTime);
  if (at === undefined) {
    throw new Error(
      `"${startTime}" names no UTC day the rollout file name spells, which the walk refuses first`,
    );
  }

  const [year, month, day] = at.date.split("-");
  const name = `rollout-${at.date}T${at.clock.replaceAll(":", "-")}-${id}.jsonl`;

  return join(home, SESSIONS_DIR, String(year), String(month), String(day), name);
}

/** Whether `record` is the one the writer reads: the trajectory's own under verbatim's namespace, naming a rollout. */
export function isKeptRecord(record: ExtensionRecord, id: string): boolean {
  const data = record.extension.data as Partial<TrajectoryExtension>;

  return (
    record.trajectory_id === id &&
    record.extension.namespace === VERBATIM_EXTENSION_NAMESPACE &&
    data.rollout !== undefined
  );
}

/** The rollout a document kept for the trajectory `id`, when it was read from one. */
export function keptExtension(
  document: SessionDocument,
  id: string,
): TrajectoryExtension | undefined {
  const record = document.trajectory.extensions.find((entry) => isKeptRecord(entry, id));

  return record?.extension.data as TrajectoryExtension | undefined;
}

/** A step's metrics as a usage record's counts; `total_tokens` is the input and output counts summed, as Codex sums them. */
export function usageOf(step: Step): TokenUsage {
  const metrics = step.metrics ?? {};

  return {
    input_tokens: metrics.input_tokens ?? 0,
    cached_input_tokens: metrics.cache_read_tokens ?? 0,
    cache_write_input_tokens: metrics.cache_write_tokens ?? 0,
    output_tokens: metrics.output_tokens ?? 0,
    reasoning_output_tokens: metrics.reasoning_tokens ?? 0,
    total_tokens: (metrics.input_tokens ?? 0) + (metrics.output_tokens ?? 0),
  };
}

/**
 * The world a rollout's `world_state` lines fold to, in their order, as Codex reconstructs it on resume
 * (`rollout_reconstruction.rs`): a full line replaces what came before, a partial one is a JSON merge patch over
 * it (RFC 7386, `apply_merge_patch_value`: objects merge key by key, a null removes a key), and a patch before any
 * full line is dropped; none without a full line among them.
 */
export function foldWorld(lines: readonly ContextLine[]): JsonObject | undefined {
  let world: JsonObject | undefined;
  for (const line of lines) {
    if (line.type !== "world_state") continue;

    const state = structuredClone(line.payload.state);
    if (line.payload.full) world = state;
    else if (world !== undefined) {
      refuseUnpatchable(state);
      world = applyMergePatch(world, state) as JsonObject;
    }
  }

  return world;
}

// json-merge-patch 1.0.2 hands the target back untouched at a member named `constructor`, `prototype` or
// `__proto__` (its guard against prototype pollution), dropping that member's change and its siblings', where
// RFC 7386 and Codex apply both; such a patch is refused by the key rather than folded wrong.
const UNPATCHABLE_KEYS = ["constructor", "prototype", "__proto__"];

function refuseUnpatchable(patch: JsonValue): void {
  if (!isJsonObject(patch)) return;
  for (const [key, value] of Object.entries(patch)) {
    if (UNPATCHABLE_KEYS.includes(key)) {
      throw new Error(
        `the stored world's patch names the key ${JSON.stringify(key)}, which the merge-patch library cannot represent; use --live`,
      );
    }
    refuseUnpatchable(value);
  }
}
