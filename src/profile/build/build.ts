// Builds the profile of one harness version under one model string: the plug-in's probe suites run twice, each in a
// sandbox of its own and as many at once as the fence's pool admits (the cap, unless a build sized it), asking for that model; the prompt,
// tools, wrapping, side calls, and each live request with the head it was sent under are read off the first run,
// the exemplars off its session files through the plug-in, and the unstable spans off the two runs' disagreement
// (a header's value among them, named like a body's), the first turn's framing diffed as the prompt is;
// derived_exact is decided by deriving every
// captured turn, and every trajectory of the writer's suite written through the plug-in, and comparing with the
// live capture after the slot rules fill the marks; a message text the two runs disagreed on (a wall clock stamped
// into the turn) is unstable where it sits, as a prompt span is, each span widened to the token the plug-in's
// grammar owns. A suite member the writer refuses by path is written less those paths, which settle in the profile
// once per member, so derived_exact is judged on what was written. Every wire leaf the two runs disagreed in, named
// by the grammar or not, comes back beside the profile for `profile check` to set aside, a message's blocks in
// another order (two tool results of one turn landing as they finish) left out as the check's own reading; the
// profile keeps the leaves the grammar owned throughout, which the check holds to it instead.
//
// The settings stage runs last, after the draft is marked and held to the slots: its runs take hours, so a slot the
// mark would refuse refuses before they start, and its readings are written to the evidence folder the moment the
// stage ends, so a failure after it keeps them; the member joins the marked fields once it is measured.

import { join } from "node:path";
import { compact, isEqual, uniqWith } from "es-toolkit";
import { outputFile } from "fs-extra/esm";
import { rulesDigest } from "../../harnesses/contract/harness/rules.ts";
import { type NamedSpan, systemText } from "../../request/records.ts";
import { fetchImage } from "../../sandbox/fence/backends/container.ts";
import { pickFence } from "../../sandbox/fence/select/pick.ts";
import type { FenceChoice } from "../../sandbox/fence/select/records.ts";
import type { JsonObject, JsonValue } from "../../shared/json.ts";
import {
  findSlots,
  type MarkingValues,
  type MeasuredFields,
  markLive,
  markMeasured,
  markStrings,
  profileSlots,
  rendererOf,
  rulesOf,
  type SlotRenderer,
  type SlotRules,
  type SlotValues,
  slotsMarkedIn,
  UNPRINTED,
  unmarkedPrintedSlots,
  unvaluedPrintedSlots,
} from "../measure/slots.ts";
import { mergedSpans } from "../measure/unstable.ts";
import {
  type FirstTurnReading,
  firstTurnOf,
  type WrappingReading,
  wrappingOf,
} from "../measure/wrapping.ts";
import { compactsRemotely, type ProbeCapture } from "../probe/runner/run.ts";
import { measureSurface } from "../settings/measure/surface.ts";
import type { SettingsProfile } from "../settings/read/records.ts";
import { probeDigest } from "../store/digest.ts";
import {
  FIRST_TURN_KEYS,
  type FirstTurnFraming,
  type Gap,
  type Gaps,
  type LiveRequest,
  type LiveRequests,
  type ModelLabel,
  type Profile,
  type ProfileFields,
  type Prompt,
  profileOf,
  type TurnValues,
  type UnverifiedGap,
} from "../store/records.ts";
import {
  allCalls,
  type BuildInput,
  type CapturedCompaction,
  captured,
  exemplarsOfRun,
  firstAnswered,
  firstCompaction,
  firstRequest,
  lastUserTurn,
  listingsOf,
  liveOf,
  printedOf,
  type Run,
  sideCallsOf,
  userTextOf,
  valuesOf,
} from "./capture.ts";
import {
  compactionGaps,
  continuousGaps,
  probeGaps,
  suiteGaps,
  undeclaredGaps,
  withMembers,
  withMemberValues,
} from "./gaps.ts";
import { type BuildFence, fenceFor, underPermit } from "./pool.ts";
import {
  type FramingVariation,
  framingVariation,
  type LeafLists,
  leafLists,
  leafVariation,
  type PairedTurn,
  pairedTurns,
  promptSpans,
  spanRows,
} from "./variation.ts";

/** A build's profile, and the wire leaves (patterns, an index as `*`) its two runs disagreed in, named by the grammar or not, a reorder left out. */
export interface Measured {
  readonly profile: Profile;
  readonly varied: readonly string[];
}

// The second run's prompt, marked alone, is what the first run's is diffed against for the unstable spans.
function secondPromptText(second: Run, values: SlotValues, render: SlotRenderer): string {
  return findSlots(systemText(firstRequest(second.base)), values, render).text;
}

// The second run's first-turn framing marked with its own run's values, as the profile's is, so the two runs'
// framings are diffed as the prompts are; a framing that could not be read keeps its reason.
function secondFirstTurn(run: Run, values: SlotValues, render: SlotRenderer): FirstTurnReading {
  const reading = firstTurnOf(firstRequest(run.base), userTextOf(run));
  if ("note" in reading) return reading;

  // The framing is JSON-shaped by the profile schema, which is what the casts say.
  const marked = markStrings(
    reading.framing as unknown as JsonValue,
    values,
    render,
    FIRST_TURN_KEYS,
  ) as unknown as FirstTurnFraming;

  return { framing: marked };
}

function unique<T extends UnverifiedGap>(gaps: readonly T[]): T[] {
  return uniqWith(gaps, isEqual);
}

/**
 * What a fenced run needs fetched before the fence besides the binary: the container image when the fence is the
 * container, which the fence never pulls itself, pulled when the runtime's store lacks it and used as it stands
 * otherwise, so a run's many processes read the store and not the registry; `auto` pulls nothing, a runtime
 * without the image being one reason among others for it to move on.
 */
export async function fetchForFence(
  fence: FenceChoice,
  notice: (line: string) => void,
): Promise<void> {
  if (fence !== "container") return;

  await fetchImage(notice);
}

/** Where a build that keeps its evidence writes the settings stage's readings, the member as the profile stores it, the moment the stage is done. */
export const SETTINGS_EVIDENCE = "settings.json";

// What a draft's fields are made of: the two runs, the compaction captured, the wrapping read, the paired turns'
// leaf lists, the plug-in's slot renderer, and what the launch's listing read (the labels, the model's catalog entry).
interface Measurement {
  readonly input: BuildInput;
  readonly first: Run;
  readonly second: Run;
  /** The continuous run's captures, one per suite; none for a plug-in that derives the resumed history alone. */
  readonly continuous: readonly ProbeCapture[];
  readonly compaction: CapturedCompaction | undefined;
  readonly reading: WrappingReading;
  readonly lists: LeafLists;
  readonly render: SlotRenderer;
  readonly labels: readonly ModelLabel[];
  readonly catalog: JsonObject | undefined;
}

// A draft's measured fields marked, with the prompt's named spans, what the two runs' first-turn framings varied
// in, and the values each field was marked with.
interface DraftFields {
  /** The marked fields, less the settings member: the settings stage runs after the mark (the header says why). */
  readonly fields: Omit<ProfileFields, "settings">;
  readonly promptNamed: readonly NamedSpan[];
  readonly framing: FramingVariation;
  readonly values: MarkingValues;
}

// A slot `harness` prints that has no value on this host, refused before the mark: the harness's own spelling
// would freeze in its place. The notes and the remedies are the plug-in's rules', a reader of its own replacing the
// shared note; a rule with no remedy adds none.
function refuseUnvalued(
  harness: string,
  values: SlotValues,
  render: SlotRenderer,
  rules: SlotRules,
): void {
  const unvalued = unvaluedPrintedSlots(values, render);
  if (unvalued.length === 0) return;

  const notes = unvalued.map((name) => rules[name].note).join("; ");
  const remedies = compact(unvalued.map((name) => rules[name].remedy));
  const remedy = remedies.length === 0 ? "" : `; ${remedies.join("; ")} and build again`;
  throw new Error(
    `${harness} prints the ${unvalued.join(" and ")} slot, which has no value on this host (${notes}): a profile built now would freeze the harness's own spelling in its place${remedy}`,
  );
}

// A slot `harness` prints whose value no marked field carries a marker for, refused once every field is marked,
// the turn's body included, where a harness prints its environment: the fenced harness disagrees with this host,
// as an image without git does.
function refuseUnmarked(
  harness: string,
  fields: MeasuredFields,
  values: SlotValues,
  render: SlotRenderer,
): void {
  const unmarked = unmarkedPrintedSlots(fields, values, render);
  if (unmarked.length === 0) return;

  const spelled = unmarked.map((name) => `${name} ${values[name]}`).join(", ");
  throw new Error(
    `${harness} printed none of ${spelled} where it prints the slot: the fenced harness disagrees with this host, as an image without git does`,
  );
}

/**
 * The draft's measured fields marked, the prompt's side under the first call's values and each live body under its
 * own call's, and held to the slots `harness` prints: refused before the mark where a printed slot has no value on
 * this host, and after it where no marked field, the turn's body included, carries a printed slot's marker.
 *
 * @throws {Error} a printed slot has no value here, or its value stands marked nowhere, named by slot
 */
export function markedDraft<T extends MeasuredFields>(
  harness: string,
  unmarked: T,
  live: LiveRequests,
  values: MarkingValues,
  render: SlotRenderer,
  rules: SlotRules,
): T {
  refuseUnvalued(harness, values.prompt, render, rules);
  const marked = markMeasured(unmarked, values.prompt, render);
  const request: LiveRequests = {
    turn: markLive(live.turn, values.turn, render, ["turn"]),
    compact:
      live.compact === null ? null : markLive(live.compact, values.compact, render, ["compact"]),
    // A plug-in member's request is marked under its own values as it is captured (`memberRequest`).
    members: live.members,
    process:
      live.process === null ? null : markLive(live.process, values.process, render, ["process"]),
  };
  const fields = { ...marked, request };
  refuseUnmarked(harness, fields, values.prompt, render);

  return fields;
}

/** What the continuous run gives the draft: the session its process wrote, the slot values its last user turn printed, and that turn's live request; nothing where no process ran. */
interface ProcessDraft {
  readonly session: string | null;
  readonly values: TurnValues;
  readonly live: LiveRequest | null;
}

function processOf(continuous: readonly ProbeCapture[], input: BuildInput): ProcessDraft {
  const [base] = continuous;
  if (base === undefined) return { session: null, values: UNPRINTED, live: null };
  const last = lastUserTurn(base);
  const values = printedOf(last, base.suite);

  return { session: base.files.sessionId, values, live: liveOf(last, input, values) };
}

// The draft's measured fields marked: the prompt and the tools come from the first call, each stored body from its
// own turn, so each is marked with the days of the call it came from (the turn's own and the one its store pinned,
// `printedOf`), and a base suite whose turns straddle midnight keeps every day a slot, each body read without the
// notice of its own crossing (liveOf).
async function draftFields(measured: Measurement): Promise<DraftFields> {
  const { input, first, second, continuous, compaction, reading, lists, render, labels, catalog } =
    measured;
  const process = processOf(continuous, input);
  const unmarked: Omit<ProfileFields, "settings"> = {
    harness: { name: input.plugin.name, version: input.binary.version },
    model: input.model,
    ...(input.provider === undefined ? {} : { provider: input.provider }),
    binary: input.binary.path,
    os: first.base.os,
    built_at: new Date().toISOString(),
    probe_digest: probeDigest(input.plugin, input.model, input.provider),
    rules_digest: await rulesDigest(input.plugin.name),
    fence: first.base.fence,
    prompt: { text: systemText(firstRequest(first.base)), slots: [], unstable: [] },
    tools: firstRequest(first.base).tools ?? [],
    wrapping: reading.wrapping,
    // Each live body is marked in markedDraft under its own call's values, where the day is the call's.
    request: {
      turn: { query: "", headers: {}, body: {} },
      compact: null,
      members: {},
      process: null,
    },
    exemplars: await exemplarsOfRun(input.plugin, first, catalog),
    side_calls: sideCallsOf([...first.captures, ...second.captures]),
    model_labels: labels,
    unstable_leaves: lists.unstable,
    owned_leaves: lists.owned,
    sessions: {
      turn: first.base.files.sessionId,
      compact: compaction === undefined ? null : compaction.capture.files.sessionId,
      members: {},
      process: process.session,
    },
  };
  const lastUser = lastUserTurn(first.base);
  const values: MarkingValues = {
    prompt: valuesOf(firstAnswered(first.base), first.base.suite),
    turn: printedOf(lastUser, first.base.suite),
    compact:
      compaction === undefined ? UNPRINTED : printedOf(compaction.turn, compaction.capture.suite),
    members: {},
    process: process.values,
  };
  const live: LiveRequests = {
    turn: liveOf(lastUser, input, values.turn),
    compact: compaction === undefined ? null : liveOf(compaction.turn, input, values.compact),
    members: {},
    process: process.live,
  };
  const marked = markedDraft(
    input.plugin.name,
    unmarked,
    live,
    values,
    render,
    rulesOf(input.plugin),
  );
  // The second run's prompt and first-turn framing, marked with that run's values, against the first run's marked
  // ones: the prompt's variation must be named, since the prompt is cloned; the framing's is recorded named or not,
  // the first run's framing the profile's marked one where its reading found one, else that reading.
  const secondValues = valuesOf(firstAnswered(second.base), second.base.suite);
  const secondText = secondPromptText(second, secondValues, render);
  const promptNamed = promptSpans(input.plugin, marked.prompt.text, secondText);
  const firstTurn: FirstTurnReading =
    "note" in reading.firstTurn ? reading.firstTurn : { framing: marked.wrapping.first_turn };
  const framing = framingVariation(
    input.plugin,
    firstTurn,
    secondFirstTurn(second, secondValues, render),
  );
  const prompt: Prompt = {
    text: marked.prompt.text,
    slots: slotsMarkedIn(marked.prompt.text),
    unstable: mergedSpans(promptNamed),
  };

  return { fields: { ...marked, prompt }, promptNamed, framing, values };
}

// The slot rows of a marked profile: one per slot it marks, with the rule's note.
function slotRowsOf(plugin: BuildInput["plugin"]): (marked: ProfileFields) => Gap[] {
  const rules = rulesOf(plugin);

  return (marked) => profileSlots(marked).map((name) => ({ kind: name, note: rules[name].note }));
}

/** What the known gaps are read from: the build's input and first run, the marked fields with the prompt's named spans, the framing's and wrapping's readings, and the paired turns. */
interface KnownGapsInput {
  readonly input: BuildInput;
  readonly first: Run;
  readonly fields: ProfileFields;
  readonly promptNamed: readonly NamedSpan[];
  readonly framing: FramingVariation;
  readonly reading: WrappingReading;
  readonly paired: readonly PairedTurn[];
  readonly slotRows: (marked: ProfileFields) => Gap[];
}

// What the build knows of the gaps before the members and the undeclared sites are read: the slot rows, the
// unstable rows of the prompt, the framing and the wire leaves, and the unverified rows the readings carry.
function knownGapsOf({
  input,
  first,
  fields,
  promptNamed,
  framing,
  reading,
  paired,
  slotRows,
}: KnownGapsInput): Gaps {
  return {
    slots: slotRows(fields),
    unstable: [
      ...spanRows(fields.prompt.text, promptNamed, "prompt"),
      ...framing.rows,
      ...leafVariation(paired),
    ],
    open: [],
    unverified: [
      ...reading.unverified,
      ...framing.unverified,
      ...compactionGaps(
        first.captures,
        input.plugin.probe(input.model),
        compactsRemotely(input.plugin, input.provider),
      ),
    ],
    settled: [],
  };
}

// The text at `url`, as the settings surface's sources are fetched at the build.
async function fetchedText(url: string): Promise<string> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);

  return await response.text();
}

// The settings surface where the plug-in declares one, measured under the build's fence beside the probe runs.
async function settingsOf(
  input: BuildInput,
  fenced: BuildFence,
  sandboxes: AsyncDisposableStack,
  unstable: readonly string[],
): Promise<SettingsProfile | null> {
  const spec = input.plugin.settings;
  if (spec === undefined) return null;

  const settings = await measureSurface({
    plugin: input.plugin,
    spec,
    binary: input.binary,
    model: input.model,
    ...(input.provider === undefined ? {} : { provider: input.provider }),
    fence: fenced.picked,
    sandboxes,
    permit: (leaf) => underPermit(fenced.pool, leaf),
    unstable,
    fetchText: fetchedText,
    notice: input.notice,
  });
  if (input.evidence !== undefined) {
    await outputFile(
      join(input.evidence, SETTINGS_EVIDENCE),
      `${JSON.stringify(settings, null, 2)}\n`,
    );
  }

  return settings;
}

/**
 * Build the profile of the plug-in's binary, with the wire leaves its two runs disagreed in: under the model string
 * asked, or the id the plug-in's listing shows it as a label of, which the profile's `model` names (`modelUnder`).
 *
 * @throws {AmbiguousLabelError} under `run`, the listing shows several ids under the string
 * @throws {Error} a probe suite failed, the plug-in's dialect is not the one the recorder saw, or the binary
 *   could not be run; every temp directory is removed either way
 */
export async function measureProfile(asked: BuildInput): Promise<Measured> {
  await fetchForFence(asked.fence, asked.notice);
  // The one pick of the build, after the image fetch a container's control needs: it names the pool every sandbox opens under.
  const fenced = fenceFor(await pickFence(asked.fence, asked.notice), asked.concurrency);
  // The listing is read before the runs, which go under the model it resolves the asked string to.
  const { labels, model, catalog } = await listingsOf(asked, fenced);
  const input = { ...asked, model };
  const render = rendererOf(input.plugin);
  await using sandboxes = new AsyncDisposableStack();
  const { first, second, continuous } = await captured(input, fenced, sandboxes);

  const compaction = firstCompaction(first.captures);
  const reading = wrappingOf({
    first: firstRequest(first.base),
    firstUserText: userTextOf(first),
    all: allCalls(first.captures).map((call) => call.request),
    compaction: compaction?.turn.first.request,
  });
  const paired = pairedTurns(input, first, second);
  const lists = leafLists(paired.flatMap((turn) => turn.leaves));
  const drafted = await draftFields({
    input,
    first,
    second,
    continuous,
    compaction,
    reading,
    lists,
    render,
    labels,
    catalog,
  });
  // The settings stage after the mark (the header says why); a leaf the build's own runs varied or found unstable
  // is no setting's effect, so the stage sets both aside.
  const settings = await settingsOf(input, fenced, sandboxes, [...lists.unstable, ...lists.varied]);
  const fields: ProfileFields = { ...drafted.fields, settings };
  const { promptNamed, framing, values } = drafted;
  const slotRows = slotRowsOf(input.plugin);
  const known = knownGapsOf({
    input,
    first,
    fields,
    promptNamed,
    framing,
    reading,
    paired,
    slotRows,
  });
  const remote = compactsRemotely(input.plugin, input.provider);
  const draft = profileOf(fields, known);
  const members = await suiteGaps(input, draft, fenced, remote);
  // The undeclared-site census reads the members' live requests too, each under its own values and session.
  const whole = withMembers(fields, members.requests);
  const undeclared = undeclaredGaps(
    whole,
    withMemberValues(values, members.requests),
    render,
    input.plugin.slotProse,
    lists,
    input.notice,
  );

  // The probe turns are derived against the profile as stored, the members' requests in it.
  const complete = profileOf(whole, known);
  const probe = await probeGaps(input, complete, paired);
  const process = await continuousGaps(input, complete, continuous);

  return {
    profile: profileOf(whole, {
      ...known,
      // The slot rows cover the members' requests too, so a slot marked in one alone is reported and required alike.
      slots: slotRows(whole),
      // The messages the harness added on its own timing, lifted off the live requests the turns were judged against.
      unstable: [...known.unstable, ...probe.unstable, ...process.unstable, ...members.unstable],
      open: unique([...probe.open, ...process.open, ...members.open]),
      unverified: unique([...known.unverified, ...undeclared]),
      settled: unique(members.settled),
    }),
    varied: lists.varied,
  };
}

/**
 * The profile of the plug-in's binary alone, as the store keeps it.
 *
 * @throws {Error} as `measureProfile`
 */
export async function buildProfile(input: BuildInput): Promise<Profile> {
  return (await measureProfile(input)).profile;
}
