// What the session modules share: the verbatim extension of any holder, which trajectory of a document the store
// takes, the one rule that tells a harness block from a person's text (the reader applies it to a line, the
// writer and the derivation to a step's parts), the one source of a trajectory's base instructions, the one
// reading of a call's arguments text, and the one reading of an image URL.

import { sha256Urn } from "../../../atif/blobs.ts";
import type {
  AtifTrajectory,
  Sha256Urn,
  Step,
  TrajectoryWithSteps,
} from "../../../atif/records.ts";
import { type ExtensionRecord, VERBATIM_EXTENSION_NAMESPACE } from "../../../atif/records.ts";
import type { SessionDocument } from "../../../harnesses/records.ts";
import type { JsonObject } from "../../../json.ts";
import { isJsonObject } from "../../../json.ts";
import type {
  InjectedKind,
  PartExtension,
  StepExtension,
  TrajectoryExtension,
} from "../records.ts";

const BASE_INSTRUCTIONS: InjectedKind = "base_instructions";
const INJECTED_PREFIXES: readonly (readonly [string, InjectedKind])[] = [
  ["<skills_instructions>", "skills_instructions"],
  ["<permissions instructions>", "permissions_instructions"],
  ["# AGENTS.md instructions for ", "agents_md"],
  ["<environment_context>", "environment_context"],
];
const DATA_URL = /^data:(?<head>[^,]*),(?<data>.*)$/s;
const BASE64_FLAG = ";base64";
const UNKNOWN_IMAGE_TYPE = "image/*";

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
 * The trajectory a rollout holds: the document's first without a parent.
 *
 * @throws {Error} every trajectory has a parent, or there is none
 */
export function rootTrajectory(document: AtifTrajectory): TrajectoryWithSteps {
  const root = document.trajectories.find(
    (entry) => entry.trajectory.parent_trajectory_id === undefined,
  );
  if (root === undefined) throw new Error("the document has no root trajectory");

  return root;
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
 * opening the text has; undefined for a person's text. A written block reads back as one only while its text
 * keeps that opening.
 */
export function blockKind(input: BlockInput): InjectedKind | undefined {
  if (input.assistant || input.retained || input.text === undefined) return undefined;
  if (input.text === input.baseText) return BASE_INSTRUCTIONS;

  return INJECTED_PREFIXES.find(([prefix]) => input.text?.startsWith(prefix))?.[1];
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
