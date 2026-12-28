// The next-turn request codex-cli 0.179.0 sends on resume, derived without the binary. The profile's live
// request for that kind of turn is the base: its params and tools stay, and Codex sends no `instructions`, its
// base instructions being the first developer item. Only `input` is recomputed: the live base item (Codex
// rebuilds it on every turn with its own id, the stored one is not sent), then the rollout's items in file
// order, a compaction putting its replacement history in place of all before it, then the live turn item with
// this turn's text. The result is exact only in the placement and on the day the rollout was recorded, and only
// for a trajectory a Codex session wrote: a moved workspace or home, another date, or a trajectory without the
// environment context the harness wrote makes Codex inject blocks on resume that are not derived at this
// version, so each is refused by name. Arguments the model wrote as something other than a JSON object have no neutral form, so a
// call carrying them is refused too.

import { randomUUID } from "node:crypto";
import type { Step, TrajectoryWithSteps } from "../../atif/records.ts";
import type { JsonObject, JsonValue } from "../../json.ts";
import { isJsonObject } from "../../json.ts";
import type { Profile, SlotValues } from "../../profile/records.ts";
import { openaiResponses } from "../../request/dialects/openai-responses.ts";
import type { Request } from "../../request/records.ts";
import type { Placement, SessionDocument, Turn } from "../records.ts";
import type { InjectedKind, PartExtension } from "./records.ts";
import { ItemBuilder, retainedAcross } from "./session/items.ts";
import {
  baseInstructionsOf,
  extensionOf,
  injectedKinds,
  keptExtension,
  parsedObject,
  rootTrajectory,
} from "./session/util.ts";

const PASSTHROUGH = "internal_chat_message_metadata_passthrough";
const BASE: InjectedKind = "base_instructions";
const CWD_TAG = /<cwd>(?<value>[^<]*)<\/cwd>/;
const DATE_TAG = /<current_date>(?<value>[^<]*)<\/current_date>/;
const SKILL_ROOT = /`r\d+` = `(?<value>.*?)\/skills\/\.system`/;

interface Mismatch {
  readonly what: string;
  readonly stored: string | undefined;
  readonly now: string;
}

// The steps whose items the next request carries: at each compaction what it carries forward of the context
// before it (retainedAcross, the one rule), then the steps after it; before any compaction, every step. The
// placement check and the input share this selector.
function activeSteps(trajectory: TrajectoryWithSteps): Step[] {
  let active: Step[] = [];
  for (const step of trajectory.steps) {
    if (step.compaction === undefined) active.push(step);
    else active = [...retainedAcross(active), step];
  }

  return active;
}

// Every block of a kind in the active context, in order, as injectedKinds knows them by their text, so the
// request derived from a document and from the file it writes agree.
function injectedTexts(trajectory: TrajectoryWithSteps, kind: InjectedKind): string[] {
  return activeSteps(trajectory).flatMap((step) => {
    const kinds = injectedKinds(step);

    return (step.content ?? []).flatMap((part, index) =>
      part.type === "text" && kinds[index] === kind ? [part.text] : [],
    );
  });
}

// The value a tag last carried across the blocks of its kind: a later block that leaves the tag out (a partial
// environment block) does not erase what an earlier one recorded.
function tagged(texts: readonly string[], tag: RegExp): string | undefined {
  return texts
    .map((text) => tag.exec(text)?.groups?.value)
    .findLast((value) => value !== undefined);
}

function localDate(): string {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");

  return `${now.getFullYear()}-${month}-${day}`;
}

function mismatches(
  trajectory: TrajectoryWithSteps,
  placement: Placement,
  date: string,
): Mismatch[] {
  const environment = injectedTexts(trajectory, "environment_context");
  const candidates: Mismatch[] = [
    { what: "cwd", stored: tagged(environment, CWD_TAG), now: placement.workspace },
    { what: "date", stored: tagged(environment, DATE_TAG), now: date },
    {
      what: "home",
      stored: tagged(injectedTexts(trajectory, "skills_instructions"), SKILL_ROOT),
      now: placement.home,
    },
  ];

  return candidates.filter(({ stored, now }) => stored !== undefined && stored !== now);
}

function checkPlacement(trajectory: TrajectoryWithSteps, placement: Placement, date: string): void {
  if (injectedTexts(trajectory, "environment_context").length === 0) {
    throw new Error(
      "the trajectory holds no environment context a Codex session wrote; Codex injects its blocks on resume there, an open gap at this version, so use --live",
    );
  }

  if (tagged(injectedTexts(trajectory, "skills_instructions"), SKILL_ROOT) === undefined) {
    throw new Error(
      "the trajectory's skills block names no system skill root, so the home it was recorded under is unknown; Codex re-injects the block on resume elsewhere, an open gap at this version, so use --live",
    );
  }

  const found = mismatches(trajectory, placement, date);
  if (found.length === 0) return;

  const detail = found.map(({ what, stored, now }) => `${what} ${stored} is now ${now}`).join("; ");
  throw new Error(
    `the derived request is exact only where the rollout was recorded (${detail}); Codex re-injects its blocks on resume there, an open gap at this version, so use --live`,
  );
}

function withoutPassthrough(item: object): JsonObject {
  const kept: Record<string, JsonValue> = {};
  for (const [key, value] of Object.entries(item)) {
    if (key !== PASSTHROUGH) kept[key] = value as JsonValue;
  }

  return kept;
}

// The stored base item is not sent: Codex rebuilds it on every turn from the base text alone. A base step that
// carries any other part has no derived form, since what Codex sends for those parts is unverified at this
// version, so it is refused by name.
function isBaseStep(step: Step): boolean {
  const parts = step.content ?? [];
  const base = parts.some((part) => extensionOf<PartExtension>(part)?.injected?.kind === BASE);
  if (base && parts.length > 1) {
    throw new Error(
      "the base instructions step carries parts past the base text; Codex rebuilds the base item on every turn and what it sends for the rest is unverified at this version, so use --live",
    );
  }

  return base;
}

// The neutral request holds a call's arguments as an object; text that encodes anything else has no place in it.
function checkArguments(items: readonly JsonObject[]): void {
  for (const item of items) {
    if (item.type !== "function_call") continue;

    const text = String(item.arguments);
    if (parsedObject(text) === undefined) {
      throw new Error(
        `call "${String(item.call_id)}" carries arguments that are not a JSON object (${text}); the neutral request cannot carry them, so use --live`,
      );
    }
  }
}

function baseItem(liveInput: readonly JsonValue[], text: string | undefined): JsonObject {
  const [first] = liveInput;
  if (!isJsonObject(first))
    throw new Error("the live request has no base developer item first in input");

  return text === undefined ? first : { ...first, content: [{ type: "input_text", text }] };
}

// The live turn item stands, text swapped for this turn's; the compaction prompt is the live item as it is.
function turnItem(turn: Turn, liveInput: readonly JsonValue[]): JsonObject {
  const last = liveInput.at(-1);
  if (!isJsonObject(last)) throw new Error("the live request has no turn item last in input");

  if (turn.type === "compact") return last;

  const item: Record<string, JsonValue> = {
    ...last,
    content: [{ type: "input_text", text: turn.text }],
  };
  if (last.id !== undefined) item.id = `msg_${randomUUID()}`;

  return item;
}

function liveBody(profile: Profile, turn: Turn): JsonObject {
  const body = turn.type === "compact" ? profile.request.compact : profile.request.turn;
  if (body === null) {
    throw new Error(
      `the profile of ${profile.harness.name}@${profile.harness.version} holds no live compaction request; use --live`,
    );
  }

  return body;
}

function inputItems(
  trajectory: TrajectoryWithSteps,
  builder: ItemBuilder,
  liveInput: readonly JsonValue[],
): JsonObject[] {
  const base = baseItem(liveInput, baseInstructionsOf(trajectory));
  let items: JsonObject[] = [base];
  let since: Step[] = [];
  for (const step of trajectory.steps) {
    if (step.compaction !== undefined) {
      items = [base, ...builder.history(step, since).items.map((item) => withoutPassthrough(item))];
      since = [...retainedAcross(since), step];
      continue;
    }

    if (isBaseStep(step)) continue;

    const built = builder.items(step);
    items.push(...[...built.items, ...built.outputs].map(({ item }) => withoutPassthrough(item)));
    since.push(step);
  }

  return items;
}

/**
 * The request Codex would send for `turn` on the document's root trajectory, parsed into the neutral form.
 *
 * @param slots - the caller's fixed slot values; `date` defaults to today's local date, `model` to the
 * trajectory's model, then the last kept turn context's (the model in effect when the trajectory names none),
 * then the live request's
 * @throws {Error} the placement is not the one the rollout was recorded in, the profile holds no live request
 * of the turn's kind or lacks an exemplar a fresh step needs, or a step has no Codex form
 */
export function deriveRequest(
  document: SessionDocument,
  profile: Profile,
  turn: Turn,
  placement: Placement,
  slots: SlotValues,
): Request {
  const trajectory = rootTrajectory(document.trajectory);
  checkPlacement(trajectory, placement, slots.date ?? localDate());

  const wire = structuredClone(liveBody(profile, turn));
  const liveInput = Array.isArray(wire.input) ? wire.input : [];
  const id = trajectory.trajectory_id;
  const metadata = isJsonObject(wire.client_metadata) ? wire.client_metadata : undefined;
  const builder = new ItemBuilder(profile, document.blobs);
  const items = inputItems(trajectory, builder, liveInput);
  checkArguments(items);
  const readModel = keptExtension(document, id)?.rollout.lines.findLast(
    (entry) => entry.type === "turn_context",
  )?.payload.model;
  const body: Record<string, JsonValue> = {
    ...wire,
    model: slots.model ?? trajectory.trajectory.agent.model?.name ?? readModel ?? wire.model ?? "",
    input: [...items, turnItem(turn, liveInput)],
  };
  if (wire.prompt_cache_key !== undefined) body.prompt_cache_key = id;
  if (metadata !== undefined) body.client_metadata = { ...metadata, thread_id: id, session_id: id };

  return openaiResponses.parse(body, profile.harness);
}
