// What the session modules share: the verbatim extension of any holder, the thread id a trajectory id becomes,
// the one rule that tells a harness block from a person's text (the reader applies it to a line, the writer and
// the derivation to a step's parts), the one source of a trajectory's base instructions, the one reading of a
// call's arguments text, the one reading of an image URL, and where a thread's rollout goes.

import { join } from "node:path";
import { v5, validate } from "uuid";
import { sha256Urn } from "../../../atif/blobs.ts";
import type { Sha256Urn, Step, TrajectoryWithSteps } from "../../../atif/records.ts";
import { type ExtensionRecord, VERBATIM_EXTENSION_NAMESPACE } from "../../../atif/records.ts";
import type { SessionDocument } from "../../../harnesses/records.ts";
import type { JsonObject } from "../../../json.ts";
import { isJsonObject } from "../../../json.ts";
import {
  type InjectedKind,
  type PartExtension,
  ROLLOUT_FILE_NAME,
  SESSIONS_DIR,
  type StepExtension,
  type TrajectoryExtension,
} from "../records.ts";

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

const DATA_URL = /^data:(?<head>[^,]*),(?<data>.*)$/s;
const BASE64_FLAG = ";base64";
const UNKNOWN_IMAGE_TYPE = "image/*";

// The namespace of the thread a non-UUID trajectory id becomes, shared by the writer and the derivation.
const THREAD_NAMESPACE = "9b1e4a2c-7d3f-5e8a-9c6b-2f1d0e3a4b5c";

/** A data URL taken apart as RFC 2397 has it: the media type, the base64 flag, the data. */
export interface DataUrl {
  readonly media: string;
  readonly base64: boolean;
  readonly data: string;
}

/** The holder's data under the verbatim namespace, typed as the caller knows it; absent when it kept none. */
export function extensionOf<T>(holder: {
  readonly extensions?: Record<string, unknown>;
}): T | undefined {
  return holder.extensions?.[VERBATIM_EXTENSION_NAMESPACE] as T | undefined;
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

/** The JSON object a text encodes, or nothing when it encodes anything else; each caller picks its own fallback. */
export function parsedObject(text: string): JsonObject | undefined {
  try {
    const value: unknown = JSON.parse(text);

    return isJsonObject(value) ? (value as JsonObject) : undefined;
  } catch {
    return undefined;
  }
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
 * The block kind of each content part of a step, by blockKind: a part's retention is its own item's line, and a
 * fresh part's that of the step's kept message line, the one item a step that is not the model's writes into
 * (none for a fresh step); the base instructions by the reader's mark (their text is free); undefined where the
 * part is a person's text, or no longer the block it was read as.
 */
export function injectedKinds(step: Step): (InjectedKind | undefined)[] {
  const items = extensionOf<StepExtension>(step)?.items ?? [];
  const messageLine = items.find((own) => own.item.type === "message")?.line;

  return (step.content ?? []).map((part) => {
    const own = extensionOf<PartExtension>(part);
    if (own?.injected?.kind === BASE_INSTRUCTIONS) return BASE_INSTRUCTIONS;

    const line = own?.item === undefined ? messageLine : (items[own.item]?.line ?? messageLine);

    return blockKind({
      assistant: step.source === "agent",
      retained: line?.metadata.retained_source !== undefined,
      text: part.type === "text" ? part.text : undefined,
      baseText: undefined,
    });
  });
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

/** The data URL `url` encodes, or nothing when it is not one; a missing media type reads as `image/*`. */
export function dataUrlOf(url: string): DataUrl | undefined {
  const groups = DATA_URL.exec(url)?.groups;
  if (groups?.head === undefined || groups.data === undefined) return undefined;

  const base64 = groups.head.endsWith(BASE64_FLAG);
  const head = base64 ? groups.head.slice(0, -BASE64_FLAG.length) : groups.head;
  const [media = ""] = head.split(";");

  return { media: media === "" ? UNKNOWN_IMAGE_TYPE : media, base64, data: groups.data };
}

/** The bytes a base64 data URL carries, or nothing for any other URL. */
export function bytesOfDataUrl(url: string): Uint8Array | undefined {
  const parsed = dataUrlOf(url);
  if (parsed === undefined || !parsed.base64) return undefined;

  return new Uint8Array(Buffer.from(parsed.data, "base64"));
}

/** An image's source as the reader has it: a base64 data URL by its bytes' digest, any other URL as a reference. */
export interface ImageSourceKey {
  readonly digest?: Sha256Urn;
  readonly uri?: string;
  readonly media_type: string;
}

/** The one reading of an image URL into a source, bytes left to the caller. */
export function imageSourceOf(url: string): ImageSourceKey {
  const parsed = dataUrlOf(url);
  const bytes = bytesOfDataUrl(url);
  if (parsed === undefined || bytes === undefined) {
    return { uri: url, media_type: parsed?.media ?? UNKNOWN_IMAGE_TYPE };
  }

  return { digest: sha256Urn(bytes), media_type: parsed.media };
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

  const at = new Date(startTime);
  if (Number.isNaN(at.getTime()))
    throw new Error(`"${startTime}" is not a timestamp the file can be named by`);

  const [date, clock] = at.toISOString().slice(0, 19).split("T");
  const [year, month, day] = String(date).split("-");
  const name = `rollout-${date}T${String(clock).replaceAll(":", "-")}-${id}.jsonl`;

  return join(home, SESSIONS_DIR, String(year), String(month), String(day), name);
}

/** The rollout a document kept for the trajectory `id`, when it was read from one. */
export function keptExtension(
  document: SessionDocument,
  id: string,
): TrajectoryExtension | undefined {
  const record = document.trajectory.extensions.find(
    (entry: ExtensionRecord) =>
      entry.trajectory_id === id && entry.extension.namespace === VERBATIM_EXTENSION_NAMESPACE,
  );
  const data = record?.extension.data as TrajectoryExtension | undefined;

  return data?.rollout === undefined ? undefined : data;
}
