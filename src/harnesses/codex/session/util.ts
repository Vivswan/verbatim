// What the session modules share: the verbatim extension of any holder, the thread id a trajectory id becomes,
// the one rule that tells a harness block from a person's text (the reader applies it to a line, the writer and
// the derivation to a step's parts), the one source of a trajectory's base instructions, the one reading of an
// image URL, the one reading of a command output's exit line, and where a thread's rollout goes.

import { join } from "node:path";
import { v5, validate } from "uuid";
import { sha256Urn } from "../../../atif/document/blobs.ts";
import { dataUrlOf, isMediaType } from "../../../atif/document/data-url.ts";
import type { Sha256Urn, Step, TrajectoryWithSteps } from "../../../atif/document/records.ts";
import {
  type ExtensionRecord,
  VERBATIM_EXTENSION_NAMESPACE,
} from "../../../atif/document/records.ts";
import { parseTimestamp, utcMs } from "../../../atif/document/util.ts";
import type { SessionDocument } from "../../contract/records.ts";
import {
  type InjectedKind,
  type PartExtension,
  ROLLOUT_FILE_NAME,
  SESSIONS_DIR,
  type TokenUsage,
  type TrajectoryExtension,
} from "../harness/records.ts";

const BASE_INSTRUCTIONS: InjectedKind = "base_instructions";
const AGENTS_HEADING = "# AGENTS.md instructions";
const INJECTED_PREFIXES: readonly (readonly [string, InjectedKind])[] = [
  ["<skills_instructions>", "skills_instructions"],
  ["<permissions instructions>", "permissions_instructions"],
  [AGENTS_HEADING, "agents_md"],
  ["<environment_context>", "environment_context"],
];

// Codex's AGENTS.md heading, bare or `for <directory>`, then the INSTRUCTIONS tag (`user_instructions.rs`).
const AGENTS_BLOCK = /^# AGENTS\.md instructions( for [^\n]*)?\n\n<INSTRUCTIONS>\n/;

const EXIT_CODE_LINE = /^Process exited with code (?<code>-?\d+)$/m;
const UNKNOWN_IMAGE_TYPE = "image/*";
const BASE64_HEAD = ";base64,";

// The namespace of the thread a non-UUID trajectory id becomes, shared by the writer and the derivation.
const THREAD_NAMESPACE = "9b1e4a2c-7d3f-5e8a-9c6b-2f1d0e3a4b5c";

// The last year the rollout file name's four digits spell.
const LAST_NAMED_YEAR = 9999;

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
  if (typeof value === "number") {
    if (!Number.isFinite(value) || Object.is(value, -0)) return false;

    return !Number.isInteger(value) || Number.isSafeInteger(value);
  }

  return typeof value !== "string" || value.isWellFormed();
}

/**
 * The thread id a trajectory is written under and derived for: its own id, lower-cased, when that is a UUID the
 * library accepts as a namespace (RFC 9562 version and variant, either case), else the v5 UUID minted from it.
 */
export function threadIdOf(trajectoryId: string): string {
  return validate(trajectoryId) ? trajectoryId.toLowerCase() : v5(trajectoryId, THREAD_NAMESPACE);
}

/** The text a harness block of `kind` opens with, by which the reader, the writer, and the derivation know it. */
export function injectedOpening(kind: Exclude<InjectedKind, "base_instructions">): string {
  const found = INJECTED_PREFIXES.find(([, own]) => own === kind);
  if (found === undefined) throw new Error(`no opening is known for the ${kind} block`);

  return found[0];
}

/** What decides whether a part is a harness block: whose item it is, whether its line retains a source, its text. */
export interface BlockInput {
  readonly assistant: boolean;
  readonly retained: boolean;
  readonly text: string | undefined;
  readonly baseText: string | undefined;
}

/**
 * The harness block a part is, by the one rule: never the model's output, never a line with a retained source (a
 * person's text always carries one), else the base instructions when the text is them, else the block whose
 * opening the text has (the AGENTS.md block by its whole heading form); undefined for a person's text. A written
 * block reads back as one only while its text keeps that opening.
 */
export function blockKind(input: BlockInput): InjectedKind | undefined {
  const { text } = input;
  if (input.assistant || input.retained || text === undefined) return undefined;
  if (text === input.baseText) return BASE_INSTRUCTIONS;

  const kind = INJECTED_PREFIXES.find(([prefix]) => text.startsWith(prefix))?.[1];

  return kind === "agents_md" && !AGENTS_BLOCK.test(text) ? undefined : kind;
}

/**
 * The trajectory's base instructions. The base developer step is the source; `agent.system_instructions` mirrors
 * it on read and stands alone only for a trajectory with no such step.
 *
 * @throws {Error} the step and the mirror both exist and differ
 */
export function baseInstructionsOf(trajectory: TrajectoryWithSteps): string | undefined {
  const part = trajectory.steps
    .flatMap((step) => step.content ?? [])
    .find(
      (candidate) => extensionOf<PartExtension>(candidate)?.injected?.kind === BASE_INSTRUCTIONS,
    );
  const fromStep = part?.type === "text" ? part.text : undefined;
  const declared = trajectory.trajectory.agent.system_instructions;
  if (fromStep !== undefined && declared !== undefined && fromStep !== declared) {
    throw new Error(
      "base instructions differ between the base developer step and agent.system_instructions; the step is the source, so edit it and drop or match the mirror",
    );
  }

  return fromStep ?? declared;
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

function padded(part: number, width = 2): string {
  return String(part).padStart(width, "0");
}

/**
 * The UTC day and clock of an RFC 3339 date-time as the rollout file name spells them: the offset taken off and
 * each part read from the Date's own UTC fields (a leap second as the 59th the instant holds, since Codex's name
 * parser takes no 60th); nothing when the UTC year is outside the four digits the name spells.
 */
export function rolloutStamp(
  text: string,
): { readonly date: string; readonly clock: string } | undefined {
  const parsed = parseTimestamp(text);
  if (parsed === undefined) return undefined;

  const at = new Date(parsed.seconds * 1000);
  const year = at.getUTCFullYear();
  if (year < 0 || year > LAST_NAMED_YEAR) return undefined;

  return {
    date: `${padded(year, 4)}-${padded(at.getUTCMonth() + 1)}-${padded(at.getUTCDate())}`,
    clock: `${padded(at.getUTCHours())}:${padded(at.getUTCMinutes())}:${padded(at.getUTCSeconds())}`,
  };
}

/**
 * Whether `name` has the rollout file's shape with a stamp Codex's name parser cannot take: a 60th second, an
 * impossible day, an hour past 23. The binary parses the stamp as a calendar time (rollout_file_name.rs) and lists
 * no file named otherwise, so a retained name like it is refused before it is written back.
 */
export function isUnlistableName(name: string): boolean {
  const stamp = ROLLOUT_FILE_NAME.exec(name)?.groups?.stamp;
  if (stamp === undefined) return false;

  const [year, month, day, hour, minute, second] = stamp.split(/[-T]/).map(Number) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  const at = new Date(utcMs(year, month, day, hour, minute, second));

  return (
    at.getUTCFullYear() !== year ||
    at.getUTCMonth() + 1 !== month ||
    at.getUTCDate() !== day ||
    at.getUTCHours() !== hour ||
    at.getUTCMinutes() !== minute ||
    at.getUTCSeconds() !== second
  );
}

/**
 * The rollout file of thread `id` under `home`: the kept file name under the day its stamp names when it still
 * names the thread, else a fresh name under the UTC day of `startTime`.
 *
 * @throws {Error} `startTime` is not a timestamp and no kept name serves
 */
export function rolloutPath(
  home: string,
  id: string,
  startTime: string,
  keptName?: string,
): string {
  const stamp = ROLLOUT_FILE_NAME.exec(keptName ?? "")?.groups?.stamp;
  if (stamp !== undefined && keptName?.includes(id)) {
    const [year, month, day] = stamp.slice(0, 10).split("-");

    return join(home, SESSIONS_DIR, String(year), String(month), String(day), keptName);
  }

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
