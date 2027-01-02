// One edit of the differential, from the refusal through the reduced write and the read-back: the refusal names
// every unsupported path at once and matches the expectation model, the one-pass contract holds, the file read
// back shows the document as reduced, carries its blobs, and derives the same next-turn request. Apart from
// differential.test.ts and write-records.test.ts, which hold the edits, so that each file stays readable at its size.
import { expect } from "bun:test";
import { escapeRegExp, mapValues } from "es-toolkit";
import { sha256Urn } from "../../../../src/atif/document/blobs.ts";
import { rootTrajectory } from "../../../../src/atif/document/model.ts";
import type { Sha256Urn } from "../../../../src/atif/document/records.ts";
import { harness } from "../../../../src/harnesses/codex/harness/harness.ts";
import type {
  ActionExtension,
  CompactionExtension,
  ResponseItem,
  StepExtension,
} from "../../../../src/harnesses/codex/harness/records.ts";
import { PAGINATED } from "../../../../src/harnesses/codex/harness/records.ts";
import { deriveRequest } from "../../../../src/harnesses/codex/request/derive.ts";
import { TURN_METADATA } from "../../../../src/harnesses/codex/request/metadata.ts";
import { restoredRuntime } from "../../../../src/harnesses/codex/resumed/home.ts";
import { read } from "../../../../src/harnesses/codex/session/read.ts";
import { admitted, laidHeaders } from "../../../../src/harnesses/codex/session/write.ts";
import { planLines } from "../../../../src/harnesses/codex/store/plan.ts";
import {
  extensionOf,
  keptExtension,
  laterHeaderOrdinals,
  loadedOnResume,
} from "../../../../src/harnesses/codex/store/util.ts";
import { unsupportedFields } from "../../../../src/harnesses/codex/walk/walk.ts";
import { reduceSession } from "../../../../src/harnesses/contract/harness/harness.ts";
import type { SessionDocument } from "../../../../src/harnesses/contract/records/records.ts";
import { UnsupportedFieldsError } from "../../../../src/harnesses/contract/walk/walk.ts";
import type { Profile } from "../../../../src/profile/store/records.ts";
import { openaiResponses } from "../../../../src/request/openai-responses.ts";
import { dataUrlOf } from "../../../../src/shared/data-url.ts";
import {
  isJsonObject,
  type JsonObject,
  type JsonValue,
  parsedObject,
} from "../../../../src/shared/json.ts";
import { expectOnePass } from "../../../helpers/contract/one-pass.ts";
import { ownProfile } from "../../../helpers/contract/profile-reads.ts";
import {
  expectReadsBackAs,
  NEXT_TURN,
  PLACEMENT,
  PROFILE,
  RECORDED,
  refusalOf,
  stepsOf,
  writeInto,
} from "../harness/fixtures.ts";
import { PROFILE_V2 } from "../request/helpers.ts";
import { expectedUnsupported } from "./expected.ts";

// The refusals the derivation documents (derive.ts) that any edit may meet; any other error is a defect and
// propagates, unless the case states the refusal its document draws.
const KNOWN_REFUSALS = [
  /; the listing Codex then sends, closing on the line that none remain, is unmeasured, so use --live$/,
  /^an incremental window with a turn reference and no world baseline; Codex re-sends its tools declaration and base instructions there in items the derivation has no measured copy of, so use --live$/,
];
// The metadata keys the derivation mints per call, as Codex mints them per turn, in the body's client metadata and
// in the head alike: the turn's ids, and the installation id of a home Codex has not written one into (the fixture
// placement has none).
const MINTED_KEYS = ["turn_id", "root_turn_id", "x-codex-installation-id"];
// The leaves of the turn metadata string minted per call; every other leaf of it is the thread's, the context
// window's id among them where the thread has a window to replay (runCase tells the two apart).
const MINTED_LEAVES = [
  "turn_id",
  "root_turn_id",
  "installation_id",
  "turn_started_at_unix_ms",
  "sampling_request_id",
];

/**
 * The profile a fixture derives under: the one whose probe threads ran under the fixture's runtime, read as the
 * derive reads it (request/derive.ts restoredThread: the laid header's, else the newest line Codex loads on resume
 * naming one, else v1), since the derive refuses a thread under another by name and the writer's fresh lines name
 * the profile's runtime. The lookup runs under the plain profile, whose exemplars only a fresh line would take its
 * runtime from, and a fixture's lines are all kept. Chosen once per fixture, so an edit that moves the runtime
 * writes and derives under the fixture's profile on both sides.
 */
export function profileFor(document: SessionDocument): Profile {
  const kept = keptExtension(document, rootTrajectory(document.trajectory).trajectory_id);
  const { steps, baseText } = admitted(
    document,
    PROFILE,
    PLACEMENT.workspace,
    new Date().toISOString(),
  );
  const header = laidHeaders(kept, PROFILE, baseText).leaf.laid.payload;
  const plan = planLines(steps, kept?.rollout.lines ?? [], laterHeaderOrdinals(kept));
  const loaded = loadedOnResume(
    plan.lines,
    (line) => line.kind === "compacted",
    header.history_mode === PAGINATED,
  );
  const { version } = restoredRuntime(header, loaded, steps, PROFILE);
  if (version === "v2") return PROFILE_V2;
  if (version === "v1") return PROFILE;

  throw new Error(`no fixture profile measures the ${version} runtime`);
}

/** What a document derives: the next-turn request, its head and its rendered body, or the documented refusal it draws. */
type Derived =
  | {
      readonly kind: "request";
      readonly request: {
        readonly query: string;
        readonly headers: Readonly<Record<string, JsonValue>>;
        readonly body: JsonObject;
      };
    }
  | { readonly kind: "refusal"; readonly refusal: string };

/** A stored item's id; a configuration update carries none. */
export function itemId(item: ResponseItem): string | undefined {
  return "id" in item ? item.id : undefined;
}

/** Every item id the document keeps: its steps' items, their outputs, and its compactions' histories. */
function keptIdsOf(document: SessionDocument): Set<string> {
  const ids = new Set<string>();
  for (const step of stepsOf(document)) {
    for (const kept of extensionOf<StepExtension>(step)?.items ?? []) ids.add(String(kept.item.id));
    for (const action of step.actions ?? []) {
      const output = extensionOf<ActionExtension>(action)?.output;
      if (output !== undefined) ids.add(String(output.item.id));
    }

    const history = extensionOf<CompactionExtension>(step)?.compacted?.payload.replacement_history;
    for (const item of history ?? []) ids.add(String(itemId(item)));
  }

  return ids;
}

// The context window's id a derived request's turn metadata string carries; none for a refusal.
function contextWindowOf(derived: Derived): JsonValue | undefined {
  if (derived.kind !== "request") return undefined;

  const metadata = derived.request.body.client_metadata;
  const text = isJsonObject(metadata) ? metadata[TURN_METADATA] : undefined;

  return typeof text === "string" ? parsedObject(text)?.context_window_id : undefined;
}

// A head or client metadata value with what is minted per call marked: a minted key's value whole, the turn
// metadata string as the object it spells with the minted `leaves` marked, any other value as it is.
function unminted(key: string, value: JsonValue, leaves: readonly string[]): JsonValue {
  if (MINTED_KEYS.includes(key)) return "(minted)";
  const payload =
    key === TURN_METADATA && typeof value === "string" ? parsedObject(value) : undefined;
  if (payload === undefined) return value;

  return mapValues(payload, (leaf, name) => (leaves.includes(String(name)) ? "(minted)" : leaf));
}

/**
 * A derivation with its minted parts marked: the `id` of an input item the edited document does not keep (a fresh
 * item's, an injected block's, the turn item's), the minted metadata keys, and the minted `leaves` of the turn
 * metadata string, each reduced to a marker at its position.
 *
 * Everything else in the head and the body stands as derived, so a kept id the writer changed, or a thread header
 * or metadata leaf the read-back moved, shows.
 */
function marked(
  derived: Derived,
  keptIds: ReadonlySet<string>,
  leaves: readonly string[],
): Derived {
  if (derived.kind === "refusal") return derived;

  const { query, headers, body } = derived.request;
  const input = Array.isArray(body.input) ? body.input : [];
  const items = input.map((item) =>
    isJsonObject(item) && typeof item.id === "string" && !keptIds.has(item.id)
      ? { ...item, id: "(minted)" }
      : item,
  );
  const marks = (record: JsonObject): JsonObject =>
    mapValues(record, (value, key) => unminted(String(key), value, leaves));
  const metadata: JsonObject = isJsonObject(body.client_metadata)
    ? { client_metadata: marks(body.client_metadata) }
    : {};

  return {
    kind: "request",
    request: { query, headers: marks(headers), body: { ...body, input: items, ...metadata } },
  };
}

/**
 * The next-turn request a document derives, head and body, or the documented refusal; the document less what the
 * store refuses (reduceSession), as the CLI's one drop leaves it for the derivation.
 */
async function derivation(
  document: SessionDocument,
  refusal: string | undefined,
  profile: Profile,
): Promise<Derived> {
  try {
    const target = {
      home: PLACEMENT.home,
      userHome: PLACEMENT.userHome,
      workspace: PLACEMENT.workspace,
    };
    const { document: reduced } = await reduceSession(harness, document, profile, target, true);
    const request = deriveRequest(reduced, ownProfile(profile), NEXT_TURN, PLACEMENT, RECORDED);
    const body = JSON.parse(JSON.stringify(openaiResponses.render(request))) as JsonObject;

    return { kind: "request", request: { query: request.query, headers: request.headers, body } };
  } catch (error) {
    const message = (error as Error).message;
    const documented =
      KNOWN_REFUSALS.some((known) => known.test(message)) ||
      (refusal !== undefined && message.startsWith(refusal));
    if (!documented) throw error;

    return { kind: "refusal", refusal: message };
  }
}

/**
 * One edit: refused by every unsupported path at once, then, with those dropped as the CLI drops them, written
 * and read back as the reduced document; a second typed refusal there, or any error, is a writer defect and
 * fails here. A case whose document the derivation refuses by name states the start of that refusal, which the
 * document and its read-back both draw. Returns the file as read back.
 */
export async function runCase(
  home: string,
  edited: SessionDocument,
  stated?: readonly string[],
  refusal?: string,
  profile: Profile = PROFILE,
): Promise<SessionDocument> {
  if (refusal === "") throw new Error("an empty refusal would take any error; state its start");

  // Two rules may name one path (a marker on a person's step that names no action); the refusal names it once.
  // A case that states its paths holds the expectation model to them too, so the model never drifts unseen.
  const modeled = [...new Set(await expectedUnsupported(edited))].toSorted();
  const unsupported = stated === undefined ? modeled : [...new Set(stated)];
  if (stated !== undefined) expect(modeled).toEqual([...unsupported].toSorted());
  let document = edited;
  if (unsupported.length > 0) {
    const error = await refusalOf(edited, home, profile);
    expect(error).toBeInstanceOf(UnsupportedFieldsError);
    const named = (error as UnsupportedFieldsError).paths;
    expect(named.toSorted()).toEqual(unsupported.toSorted());
    // The one-pass contract: the walk's own first pass is the refusal, names nothing under another path, and
    // names nothing on the document those drops leave.
    const { paths, reduced } = expectOnePass(
      (current) => unsupportedFields(current, PLACEMENT.workspace, edited.blobs),
      edited.trajectory,
      "the walk",
    );
    expect([...new Set(paths)].toSorted()).toEqual(named.toSorted());
    document = { ...edited, trajectory: reduced };
  }

  const written = await writeInto(home, document, undefined, profile);
  const back = await read(written.path);
  expectReadsBackAs(back, document);
  expect([...back.blobs.keys()].toSorted()).toEqual(expectedBlobs(document));
  const keptIds = keptIdsOf(document);
  const own = await derivation(document, refusal, profile);
  // The context window's id is the replay's where the thread has a window and minted otherwise (derive.ts
  // turnIds), which a second derivation of the same document tells: a minted id moves, a replayed one stands and
  // must come through the read-back as it is.
  const windowMinted =
    contextWindowOf(own) !== contextWindowOf(await derivation(document, refusal, profile));
  const leaves = windowMinted ? [...MINTED_LEAVES, "context_window_id"] : MINTED_LEAVES;
  const derived = marked(await derivation(back, refusal, profile), keptIds, leaves);

  expect(derived).toEqual(marked(own, keptIds, leaves));
  if (refusal !== undefined) {
    expect(derived).toEqual({
      kind: "refusal",
      refusal: expect.stringMatching(`^${escapeRegExp(refusal)}`),
    });
  }

  return back;
}

/** The blobs a reading carries: one per image by digest or base64 data URL in a step's content or a tool output. */
function expectedBlobs(document: SessionDocument): Sha256Urn[] {
  const parts = stepsOf(document).flatMap((step) => [
    ...(step.content ?? []),
    ...(step.actions ?? []).flatMap((action) => action.output ?? []),
  ]);
  const digests = parts.flatMap((part): Sha256Urn[] => {
    if (part.type !== "image") return [];
    if (part.source.digest !== undefined) return [part.source.digest];

    const bytes = part.source.uri === undefined ? undefined : dataUrlOf(part.source.uri)?.bytes;

    return bytes === undefined ? [] : [sha256Urn(bytes)];
  });

  return [...new Set(digests)].toSorted();
}
