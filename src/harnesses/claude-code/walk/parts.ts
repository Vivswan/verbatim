// The claude-code walk over a part: its block's rule (text, reasoning, media, marker, data), its retained payload
// and extras against what the block gives back, the marks a row gives its texts back, and the judgment of a turn's
// or an output's parts by index. Every path named is one the CLI can drop, and none under a part refused whole.

import { isEmptyObject, pick, takeWhile } from "es-toolkit";
import type { Blobs } from "../../../atif/document/blobs.ts";
import type { Action, ContentPart, MediaPart, Step } from "../../../atif/document/records.ts";
import { isJsonObject, type JsonObject } from "../../../shared/json.ts";
import { type FieldKey, fieldKeys, fieldPath, pathUnder } from "../../contract/paths.ts";
import {
  knownRecord,
  refuseField,
  refuseKeys,
  refuseNamespaceKeys,
  refuseNamespaces,
  refuseWhole,
  type UnsupportedField,
} from "../../contract/walk.ts";
import type { Block, RenderedFragment } from "../harness/records.ts";
import {
  BUILT_KEYS,
  type FragmentSlot,
  fitsFragments,
  fragmentSlots,
  injectedKindOf,
  injectedOf,
  partKindOf,
} from "../store/parts.ts";
import { partRecordFault } from "../store/retained.ts";
import { type Fault, faultOf, faultText } from "../store/schema.ts";
import type { Walk } from "./identities.ts";
import {
  BARE_BLOCK,
  BLOB_SIZE,
  BLOCK_TEXT_EXTRAS,
  BUILT_KEY,
  EMPTY_EXTRAS,
  EMPTY_REASONING,
  KEPT,
  MARK_NOT_CARRIED,
  NAMESPACE,
  NAMESPACE_KEY,
  NO_ACTION,
  NO_BLOB,
  NO_BLOCK,
  NO_DIGEST,
  NO_FIELD,
  OUTPUT_MARKER,
  type Out,
  PART_PAYLOADS,
  RESPONSE_ONLY,
  RESULT_BLOCK,
  RESULT_CONTENT,
  RESULT_ROW_OPENING,
  SECOND_MARKER,
  SOURCE_EXTRAS,
  STRING_FRAGMENT,
  TAIL_RESULT_PART,
  TEXT_EXTRAS_TYPE,
  TYPELESS_DATA,
} from "./reasons.ts";

// A media block carries its bytes from the document's blob, which only a digest names, at the blob's own size; a
// part without a digest, or naming one the document does not hold, goes whole.
function checkMedia(out: Out, part: MediaPart, at: readonly FieldKey[], blobs: Blobs): boolean {
  const { digest, size_bytes } = part.source;
  const bytes = digest === undefined ? undefined : blobs.get(digest);
  if (bytes === undefined) {
    refuseField(out, at, digest === undefined ? NO_DIGEST : NO_BLOB);
    return false;
  }

  refuseKeys(out, part, KEPT.media, at, NO_FIELD);
  refuseKeys(out, part.source, KEPT.mediaSource, [...at, "source"], NO_FIELD);
  if (size_bytes !== undefined && size_bytes !== bytes.byteLength) {
    refuseField(out, [...at, "source", "size_bytes"], BLOB_SIZE);
  }
  refuseNamespaces(out, part, at);

  return true;
}

// A marker names one of `actions`, the step's own, once, or goes whole.
function checkMarker(
  out: Out,
  part: ContentPart & { readonly type: "action" },
  actions: readonly Action[],
  named: ReadonlySet<string>,
  at: readonly FieldKey[],
): boolean {
  if (!actions.some((action) => action.action_id === part.action_id)) {
    refuseField(out, at, NO_ACTION);
    return false;
  }
  if (named.has(part.action_id)) {
    refuseField(out, at, SECOND_MARKER);
    return false;
  }

  knownRecord(out, part, at, { kept: KEPT.marker, noField: NO_FIELD });

  return true;
}

// A data part is the block it holds, written verbatim: one the reader keeps whole, by a type it does not map to a
// part of its own; a payload the reader would read as another kind, or not at all, goes whole.
function checkData(
  out: Out,
  part: ContentPart & { readonly type: "data" },
  at: readonly FieldKey[],
): boolean {
  if (typeof part.data.type !== "string") {
    refuseField(out, at, TYPELESS_DATA);
    return false;
  }

  const kind = partKindOf(part.data as Block);
  if (kind !== "data") {
    refuseField(
      out,
      at,
      `its payload is a block the reader gives back as a ${kind} part; give it as one`,
    );
    return false;
  }

  // A result block's content is text or blocks on read (the schema's rule), so a content past that would never
  // read back: it goes by its own path (the one the document holds; the validator names a missing property under
  // it), and the block stands without it, as a result without a content reads.
  if (part.data.type === RESULT_BLOCK && faultOf("toolResultBlock", part.data) !== undefined) {
    refuseField(out, [...at, "data", "content"], RESULT_CONTENT);
  }

  knownRecord(out, part, at, { kept: KEPT.data, noField: NO_FIELD });

  return true;
}

/**
 * What a part is judged against: the step's calls and the ones its markers already named (a marker names one),
 * and the walk (a media part names one of its blobs; a part's extras are judged against its drops).
 */
interface PartContext {
  readonly actions: readonly Action[];
  readonly named: ReadonlySet<string>;
  readonly walk: Walk;
}

// The part by its block's rule: its keys outside the table, or whole where the Messages API has no block for it.
function checkPartKind(
  out: Out,
  part: ContentPart,
  at: readonly FieldKey[],
  { actions, named, walk }: PartContext,
): boolean {
  if (part.type === "text") {
    knownRecord(out, part, at, { kept: KEPT.text, noField: NO_FIELD });
    return true;
  }
  if (part.type === "reasoning") {
    if (part.reasoning.text === undefined) {
      refuseField(out, at, EMPTY_REASONING);
      return false;
    }

    refuseKeys(out, part, KEPT.reasoning, at, NO_FIELD);
    refuseKeys(out, part.reasoning, KEPT.reasoningContent, [...at, "reasoning"], NO_FIELD);
  } else if (part.type === "image" || part.type === "document") {
    return checkMedia(out, part, at, walk.blobs);
  } else if (part.type === "action") {
    return checkMarker(out, part, actions, named, at);
  } else if (part.type === "data") {
    return checkData(out, part, at);
  } else {
    refuseField(out, at, `a ${part.type} part ${NO_BLOCK}`);
    return false;
  }

  refuseNamespaces(out, part, at);

  return true;
}

// The keys of a part's retained payload the kind carries back (PART_PAYLOADS); the others go by their path.
function ownPayloadOf(part: ContentPart): JsonObject | undefined {
  const payload = part.extensions?.[NAMESPACE];
  if (!isJsonObject(payload)) return undefined;

  const { keys } = PART_PAYLOADS[part.type];

  return pick(payload, keys);
}

// A field of a part's retained payload out of the reader's shape, among the keys its kind carries back,
// or nothing where it fits or there is none.
function payloadFaultOf(part: ContentPart): Fault | undefined {
  const payload = part.extensions?.[NAMESPACE];
  if (payload === undefined) return undefined;

  return partRecordFault(ownPayloadOf(part) ?? payload);
}

// A key of the payload the part's kind never carries back goes by its path, as on a step or a call, the keys the
// reader wrote standing: a data part's block is written as given, so none of its payload comes back.
function refusePayloadKeys(out: Out, part: ContentPart, at: readonly FieldKey[]): void {
  refuseNamespaceKeys(out, part, at, PART_PAYLOADS[part.type].keys, {
    key: part.type === "data" ? BARE_BLOCK : NAMESPACE_KEY,
  });
}

/**
 * What a part's own rules leave: what they named, whether it stands at all, and whether its retained payload is
 * the reader's shape, so the payload's rules (checkPartPayload) apply to it.
 */
interface PartStanding {
  readonly own: Out;
  readonly stands: boolean;
  readonly payload: boolean;
}

// A part by its block's rule (checkPartKind) and its retained payload's shape, the payload's own rules left to the
// caller, which may know the form the part renders in only once the drops are made.
function partStanding(
  part: ContentPart,
  at: readonly FieldKey[],
  context: PartContext,
): PartStanding {
  const own: Out = [];
  if (!checkPartKind(own, part, at, context)) return { own, stands: false, payload: false };

  // One judgment per holder: a payload out of shape goes whole, and no key of it is named beside.
  const fault = payloadFaultOf(part);
  if (fault !== undefined) {
    refuseField(
      own,
      [...at, "extensions", NAMESPACE],
      `the retained part payload is not the shape the reader wrote (${faultText(fault)})`,
    );

    return { own, stands: true, payload: false };
  }

  refusePayloadKeys(own, part, at);

  return { own, stands: true, payload: true };
}

// Whether the part survives: false when it is refused whole, so a rule on what is left can tell, and nothing under
// it is named. `named` holds the calls the markers before this part named.
export function checkPart(
  out: Out,
  part: ContentPart,
  at: readonly FieldKey[],
  context: PartContext,
): boolean {
  const { own, stands, payload } = partStanding(part, at, context);
  if (payload) checkPartPayload(own, part, at, context.walk);
  out.push(...own);

  return stands;
}

// A record of a part's payload the pass's drops leave with no key is named whole for `why`, with what took each
// key, so the walk settles in one pass: the reader writes no empty extras and no empty source extras
// (store/parts.ts). Nothing where a key stays, an emptied record under it included, or the record is named already.
function refuseEmptied(
  out: Out,
  record: JsonObject,
  at: readonly FieldKey[],
  why: string,
  walk: Walk,
): void {
  const gone = goneOf(out, walk);
  if (gone(at) || !Object.keys(record).every((key) => gone([...at, key]))) return;

  // Every key is gone at its own path (the guard above), so its reasons are here or in the faults.
  const taken = Object.keys(record).flatMap((key) => {
    const path = fieldPath(...at, key);
    const fault = walk.faults.get(path);
    const reasons = out.filter((field) => field.path === path).map((field) => field.why);

    return [...reasons, ...(fault === undefined ? [] : [fault])].map(
      (reason) => `${fieldPath(key)}: ${reason}`,
    );
  });
  refuseWhole(out, at, `${why} (${taken.join("; ")})`);
}

// A part's extras against what its block gives back (PART_PAYLOADS): empty extras (which the reader never
// writes), extras a row rendering the text as a bare string drops whole (`asString`), and under the extras a field
// the writer builds from the part, each by its path; extras the drops leave with no key are empty extras too.
function checkPartPayload(
  out: Out,
  part: ContentPart,
  at: readonly FieldKey[],
  walk: Walk,
  asString = false,
): void {
  const { built } = PART_PAYLOADS[part.type];
  const extrasAt = [...at, "extensions", NAMESPACE, "extras"];
  const extras = ownPayloadOf(part)?.extras;
  if (!isJsonObject(extras)) return;
  if (asString) {
    refuseField(out, extrasAt, STRING_FRAGMENT);
    return;
  }
  if (isEmptyObject(extras)) {
    refuseField(out, extrasAt, EMPTY_EXTRAS);
    return;
  }

  checkBuiltExtras(out, part, extras, extrasAt, built, walk);
  refuseEmptied(out, extras, extrasAt, EMPTY_EXTRAS, walk);
}

// The extras fields the writer builds from the part: the kind's own (`built`), a text's type other than text, and
// a media source's type, media type, and data; a source the drops leave with no key goes whole (refuseEmptied).
function checkBuiltExtras(
  out: Out,
  part: ContentPart,
  extras: JsonObject,
  at: readonly FieldKey[],
  built: readonly string[],
  walk: Walk,
): void {
  // A text's extras without the block's type, or with another, go whole: what would be left lacks it too.
  if (part.type === "text" && extras.type !== "text") {
    refuseField(out, at, TEXT_EXTRAS_TYPE);
    return;
  }

  for (const key of built) {
    if (extras[key] !== undefined) refuseField(out, [...at, key], BUILT_KEY);
  }
  if (!(part.type === "image" || part.type === "document") || extras.source === undefined) return;

  const { source } = extras;
  if (!isJsonObject(source) || isEmptyObject(source)) {
    refuseField(out, [...at, "source"], SOURCE_EXTRAS);
    return;
  }

  for (const key of BUILT_KEYS.source) {
    if (source[key] !== undefined) refuseField(out, [...at, "source", key], BUILT_KEY);
  }
  refuseEmptied(out, source, [...at, "source"], SOURCE_EXTRAS, walk);
}

// A text's injected mark comes back only where the row carries one: a system step's row gives its parts its own
// kind (`carried`), any other row none, so a mark the row will not give back goes by its path.
export function refuseUncarriedMarks(
  out: Out,
  parts: readonly ContentPart[],
  standing: readonly number[],
  list: readonly FieldKey[],
  carried: string | undefined,
): void {
  for (const index of standing) {
    const part = parts[index];
    if (part?.type !== "text" || payloadFaultOf(part) !== undefined) continue;

    const mark = injectedKindOf(part);
    if (mark !== undefined && mark !== carried) {
      refuseField(out, [...list, index, "extensions", NAMESPACE, "injected"], MARK_NOT_CARRIED);
    }
  }
}

// The parts of a call's output that stand: a marker read out of a tool_result goes whole, the rest go by their
// block's rule. An output none of whose parts stands goes whole with the shared fold, leaving a call without one.
export function standingOutput(
  out: Out,
  action: Action,
  at: readonly FieldKey[],
  walk: Walk,
): number {
  const output: readonly ContentPart[] = action.output ?? [];
  const standing: number[] = [];
  for (const [index, part] of output.entries()) {
    if (part.type === "action") {
      refuseField(out, [...at, "output", index], OUTPUT_MARKER);
    } else if (
      checkPart(out, part, [...at, "output", index], { actions: [], named: new Set(), walk })
    ) {
      standing.push(index);
    }
  }
  refuseUncarriedMarks(out, output, standing, [...at, "output"], undefined);

  return standing.length;
}

// The kind the harness injected the step's text as, as the writer will see it: off the text parts whose payload
// stands, since a payload out of the reader's shape goes in this pass with the kind it carried.
export function injectedLeft(step: Step): string | undefined {
  const texts = (step.content ?? []).filter(
    (part) => part.type === "text" && payloadFaultOf(part) === undefined,
  );

  return injectedOf({ ...step, content: texts });
}

/** A part's standing by its block's rule, at its index in the content. */
type StandingPart = JudgedPart & { readonly payload: boolean };

// A survivor's payload by the slot it fills, once the step's own drops are made: a bare string's text carries no
// extras (STRING_FRAGMENT), and a block's text goes whole where its extras would not stand, since the block it
// writes reads back with its type in them.
function slotted(
  judged: StandingPart,
  part: ContentPart,
  partAt: readonly FieldKey[],
  slot: FragmentSlot | undefined,
  walk: Walk,
): StandingPart {
  if (judged.payload) checkPartPayload(judged.own, part, partAt, walk, slot?.form === "string");
  if (
    slot?.form === "block" &&
    part.type === "text" &&
    !extrasStand(part, partAt, goneOf(judged.own, walk))
  ) {
    refuseWhole(judged.own, partAt, BLOCK_TEXT_EXTRAS);

    return { ...judged, stands: false };
  }

  return judged;
}

// Each part by its block's rule, then the survivors by the slots they fill where they fill the layout at all:
// `filled` says whether the ones left after the slots' own rules, which may take a text, still do.
export function judgedBySlot(
  step: Step,
  fragments: readonly RenderedFragment[],
  contentAt: readonly FieldKey[],
  walk: Walk,
): { readonly judged: StandingPart[]; readonly filled: boolean } {
  const parts = step.content ?? [];
  const judged: StandingPart[] = parts.map((part, index) => ({
    index,
    ...turnPartStanding(step, part, [...contentAt, index], walk),
  }));
  const first = judged.filter(({ stands }) => stands);
  const fits = fitsFragments(
    fragments,
    first.map(({ index }) => parts[index] as ContentPart),
  );
  if (!fits) return { judged, filled: false };

  const slots = fragmentSlots(fragments);
  const bySlot = new Map(
    first.map(
      (entry, slot) =>
        [
          entry.index,
          slotted(
            entry,
            parts[entry.index] as ContentPart,
            [...contentAt, entry.index],
            slots[slot],
            walk,
          ),
        ] as const,
    ),
  );

  const final = judged.map((entry) => bySlot.get(entry.index) ?? entry);

  return { judged: final, filled: final.filter(({ stands }) => stands).length === first.length };
}

// Each judged part's outcome: an opener goes whole as a result row's, a result among a tail's blocks goes whole as
// misplaced, any other carries its own findings; how many stand comes back.
export function pushJudged(
  out: Out,
  judged: readonly JudgedPart[],
  openers: readonly number[],
  parts: readonly ContentPart[],
  contentAt: readonly FieldKey[],
  tailed: boolean,
): number {
  let left = 0;
  for (const { index, own, stands } of judged) {
    if (openers.includes(index)) {
      refuseField(out, [...contentAt, index], RESULT_ROW_OPENING);
    } else if (tailed && stands && isResultPart(parts[index])) {
      refuseField(out, [...contentAt, index], TAIL_RESULT_PART);
    } else {
      out.push(...own);
      if (stands) left += 1;
    }
  }

  return left;
}

/** A turn's part by its row's rule: what the walk named on it, and whether it stands. */
interface JudgedPart {
  readonly index: number;
  readonly own: Out;
  readonly stands: boolean;
}

// The parts of a turn at `checked`, each judged (turnPart; `asString` where the row renders its text as a bare
// string), and among the ones standing the result blocks at the head (`opening` where the row is a person's), which
// open result rows and go whole in turn.
export function judgedParts(
  step: Step,
  checked: readonly number[],
  at: readonly FieldKey[],
  walk: Walk,
  opening: boolean,
  asString = false,
): { readonly judged: JudgedPart[]; readonly openers: number[] } {
  const parts = step.content ?? [];
  const judged = checked.map((index) => ({
    index,
    ...turnPart(step, parts[index] as ContentPart, [...at, "content", index], walk, asString),
  }));
  const standing = judged.filter(({ stands }) => stands).map(({ index }) => index);

  return { judged, openers: opening ? openingResults(parts, standing) : [] };
}

// A part of a turn by its row's rule, with what the walk names on it held apart, since a part refused whole
// afterwards takes that with it: a marker goes whole where the step's calls go. The payload's rules wait on the
// caller, which knows the form the part renders in.
function turnPartStanding(
  step: Step,
  part: ContentPart,
  partAt: readonly FieldKey[],
  walk: Walk,
): PartStanding {
  if (step.actions !== undefined && part.type === "action") {
    const own: Out = [];
    refuseField(own, partAt, RESPONSE_ONLY);

    return { own, stands: false, payload: false };
  }

  return partStanding(part, partAt, { actions: step.actions ?? [], named: new Set(), walk });
}

// A part of a turn, its payload judged by the form its row renders in: blocks, or a bare string (`asString`).
function turnPart(
  step: Step,
  part: ContentPart,
  partAt: readonly FieldKey[],
  walk: Walk,
  asString: boolean,
): { readonly own: Out; readonly stands: boolean } {
  const standing = turnPartStanding(step, part, partAt, walk);
  if (standing.payload) checkPartPayload(standing.own, part, partAt, walk, asString);

  return { own: standing.own, stands: standing.stands };
}

// A data part the reader read out of a tool_result block.
function isResultPart(part: ContentPart | undefined): boolean {
  return part?.type === "data" && part.data.type === RESULT_BLOCK;
}

// The result blocks at the head of a person's content, among the parts the drops leave: each opens a result row,
// so each goes whole in turn.
function openingResults(parts: readonly ContentPart[], standing: readonly number[]): number[] {
  return takeWhile(standing, (index) => isResultPart(parts[index]));
}

/** Whether the drops of this pass take the value at `keys`: a leaf the encoding names, or anything under a path a rule named. */
type Gone = (keys: readonly FieldKey[]) => boolean;

// Whether a part's extras are there for the writer, which then gives blocks: present and not taken by the drops
// (checkPartPayload names extras they leave with no key, so an emptied record is taken too).
export function extrasStand(part: ContentPart, partAt: readonly FieldKey[], gone: Gone): boolean {
  const extras = (part.extensions?.[NAMESPACE] as { extras?: unknown } | undefined)?.extras;

  return extras !== undefined && !gone([...partAt, "extensions", NAMESPACE, "extras"]);
}

// What this pass takes off a part: the leaves the encoding names, and whatever the part's own judgment named.
export function goneOf(own: readonly UnsupportedField[], walk: Walk): Gone {
  const roots = own.map((field) => fieldKeys(field.path));

  return (keys) => {
    const path = fieldPath(...keys);

    return walk.faults.has(path) || roots.some((root) => pathUnder(path, root));
  };
}
