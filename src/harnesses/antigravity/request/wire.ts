// The messages agy sends for a conversation's history, each step as the writer writes it (the writer's own
// placement decides what a kept step still holds) and rendered as agy spells it on the wire, measured on agy 1.6.5:
// a user step wrapped with its local time, its mentions and the settings change where one is due, a model step as
// its reply and its calls with each result a message of its own, the body as agy's Go marshals it, a compaction as
// the context summary that replaces everything before it, an injected system message wrapped as one. Every message
// names the step it renders.

import { format, fromUnixTime } from "date-fns";
import { Record } from "effect";
import { uniqBy } from "es-toolkit";
import stableStringify from "json-stable-stringify";
import { transform } from "neotraverse/safe";
import { stepIdAt, UnwritableDocumentError } from "../../../atif/document/model.ts";
import type { Action, Step } from "../../../atif/document/records.ts";
import { verbatimExtension } from "../../../atif/document/records.ts";
import { textOf } from "../../../atif/document/util.ts";
import { marker } from "../../../profile/measure/slots.ts";
import { ISO_TIMESTAMP } from "../../../profile/measure/unstable.ts";
import type { Profile } from "../../../profile/store/records.ts";
import {
  callsOrigin,
  type Extras,
  type Message,
  type Origin,
  type ToolCallPart,
  withExtras,
} from "../../../request/records.ts";
import { joinedText, type StampedText, stampedPart, stampedText } from "../../../request/util.ts";
import {
  byUtf8Bytes,
  type FieldKey,
  fieldPath,
  isJsonObject,
  type JsonObject,
} from "../../../shared/json.ts";
import { RECORD_KEYS } from "../../contract/walk/walk.ts";
import {
  HARNESS_NAME,
  INJECTED_SYSTEM_MESSAGE,
  type ProtoTimestamp,
  STEP_STATUS,
  type StoredStep,
  type UserInput,
} from "../harness/records.ts";
import type { AdmittedStep, AdmittedTrajectory } from "../session/admitted.ts";
import { RENDERING_IDENTITY, storedStepsOf, type WrittenPlace } from "../session/render.ts";
import {
  capturedOf,
  exemplarRecord,
  type Kept,
  type WrittenResult,
  writtenResultsOf,
} from "../session/retained.ts";

const SYSTEM_MESSAGE_PREAMBLE =
  "The following is a <SYSTEM_MESSAGE> not actually sent by the user. It is provided by the system as important information to pay attention to.\n\n";
const RESUME_NOTICE =
  "[Notice] All your subagents and background tasks have been stopped due to server restart. If you want a subagent to continue working, it needs to be revived by sending it a new message. If resuming work, please check on status and restart as needed.";
const CONTEXT_SUMMARY_HEAD =
  "<CONTEXT_SUMMARY>\nThe following is a summary of the conversation history that has been truncated to fit within the context window:\n\n";
const CONTEXT_SUMMARY_REQUESTS =
  "# User Requests\nThe following were the most recent user requests in chronological order:\n";
// The block's closing paragraph as 1.6.7 words it (the 1.6.6 build's pointed at the compact transcript first, the
// one leaf the 1.6.7 profile read inexact under the probe name until the derive followed it).
const CONTEXT_SUMMARY_TAIL =
  "# Conversation Logs\n" +
  "The compaction summary above is lossy and incomplete; exact details, constraints, and earlier tool outputs may be omitted or paraphrased. " +
  "To recover lost context or verify specific details, query the conversation transcript at `<appDataDir>/brain/<conversation-id>/.system_generated/logs/transcript_full.jsonl` " +
  "programmatically using CLI tools or an inline script to project only the fields you need rather than reading raw lines directly.\n" +
  "</CONTEXT_SUMMARY>";

/** The display of a model that is not the one the gateway serves now: agy prints the name only for the current one. */
export const OTHER_MODEL = "";

/** What agy prints before the model's display name in the first turn's settings change, the one place a request names the model in prose: the build marks the name after it. */
export const SETTINGS_FROM_NONE = "from None to ";

// What agy prints before the clock in each of the three places it stands: a user turn's metadata block (local
// time), the restart notice (UTC seconds), a context summary (local time).
const LOCAL_TIME_LABEL = "The current local time is: ";
const NOTICE_TIME_LABEL = "[Message] timestamp=";
const SUMMARY_TIME_LABEL = "This summary was generated at ";

// The kind the clock's stamps carry: the grammar's own for an ISO 8601 time.
const CLOCK_KIND = ISO_TIMESTAMP.kind;

// The fixed text around those places: the request's close and the metadata block's opening before the time line,
// the system message's opening and close around the notice, and the notice's sender after its time.
const USER_REQUEST_CLOSE = "</USER_REQUEST>";
const METADATA_OPEN = "\n<ADDITIONAL_METADATA>\n";
const SYSTEM_MESSAGE_OPEN = "<SYSTEM_MESSAGE>\n";
const SYSTEM_MESSAGE_CLOSE = "\n</SYSTEM_MESSAGE>";
const NOTICE_SENDER = " sender=system priority=MESSAGE_PRIORITY_LOW content=";

/**
 * The three places agy's clock stands, each between the fixed text of its message and framed by it: a user turn's
 * local time line after the request's last close, the restart notice as the whole of its system message, a context
 * summary's generation line at the summary's head. The writers lay each stamp's span on the part (`stamps`); the
 * unstable grammar reads these places where no derived request stands.
 */
export const CLOCK_PLACES: Record<"turn" | "notice" | "summary", ClockPlace> = {
  turn: {
    before: `${USER_REQUEST_CLOSE}${METADATA_OPEN}${LOCAL_TIME_LABEL}`,
    after: ".\n",
    frame: { kind: "afterLastClose", close: USER_REQUEST_CLOSE },
  },
  notice: {
    before: `${SYSTEM_MESSAGE_PREAMBLE}${SYSTEM_MESSAGE_OPEN}${NOTICE_TIME_LABEL}`,
    after: `${NOTICE_SENDER}${RESUME_NOTICE}${SYSTEM_MESSAGE_CLOSE}`,
    frame: { kind: "message" },
  },
  summary: {
    before: `${CONTEXT_SUMMARY_HEAD}${SUMMARY_TIME_LABEL}`,
    after: `.\n\n${CONTEXT_SUMMARY_REQUESTS}`,
    frame: { kind: "head" },
  },
};

// The stop that closes the settings change's sentence after the name.
const SETTINGS_NAME_STOP = ". ";
// Where a build saw the asked string printed in the block, the marker stands in the stored framing.
const MODEL_MARKER = marker("model");

// The opening of the settings-change block, which the profile's first-turn framing holds after the clock.
const SETTINGS_CHANGE_OPEN = "\n<USER_SETTINGS_CHANGE>\n";

// What agy opens a failed call's replayed result with, the stored `short_error` after it (`unanswered-call`).
const TOOL_ERROR_PREFIX = "Encountered error in tool execution: ";

// agy's answer for a replayed call whose result step was canceled or still running, a text or none (1.6.5).
const CANCELED_RESULT = "Tool execution was canceled";

// What agy says of a kept image under a chat-completions gateway, and the units it counts the file's bytes in.
const IMAGE_OMITTED = "omitted: unsupported in tool results by this model";
const IMAGE_TYPES = "image/";
const BYTE_UNITS = ["B", "KB", "MB", "GB", "TB"] as const;
const BYTE_STEP = 1024;
const BYTE_COUNT = /^(?:0|[1-9]\d*)$/;

// agy lists the scope items a user step's record mentions beside its text, in the item order; a slash command is
// listed by its name with the text agy shows the model for it (measured on 1.6.5 with one and two commands).
const MENTIONS_HEADER =
  "\nThe user has mentioned some items in the form @[ITEM]. Here is extra information about the items that were mentioned by the user, in the order that they appear:\n\n";
const SLASH_COMMAND_ITEM = "slash_command";

// What Go's encoding/json escapes beyond JSON's own set: the HTML characters, and the two line separators.
const GO_ESCAPED = /[<>&\u2028\u2029]/g;

/**
 * A time the derive writes into a message: the session's own, replayed as agy replays a stored step's, or the
 * derive's clock, whose span the part carries as a stamp.
 */
export type WrittenTime =
  { readonly from: "session"; readonly at: Date } | { readonly from: "clock"; readonly at: Date };

/**
 * Where a clock's place sits in its message: `message`, the message is the place's text and the stamp alone; `head`,
 * the message opens with the place; `afterLastClose`, the place follows the frame's close that no later close
 * follows, since the user's text sits inside the frame and a close pasted into that text is followed by the frame's
 * own.
 */
type ClockFrame =
  | { readonly kind: "message" }
  | { readonly kind: "head" }
  | { readonly kind: "afterLastClose"; readonly close: string };

/** The fixed text on either side of a clock stamp, as agy lays out the message that carries it, and where it sits. */
export interface ClockPlace {
  readonly before: string;
  readonly after: string;
  readonly frame: ClockFrame;
}

/** What agy puts beside a replayed call, as the profile's own replayed messages show it: on the first call of a message, and on the calls after it. */
export interface CallExtras {
  readonly first: Extras;
  readonly rest: Extras;
}

/** One model call agy recorded in `gen_metadata`: the rows it produced, its model's placeholder and configured name, and what its usage reported. */
interface Generation {
  readonly lastRow: number;
  readonly placeholder: string | undefined;
  readonly name: string | undefined;
  readonly reported: Reported;
}

/** What a reply's usage reported: the prompt as the gateway counted it, cache reads included, and the completion. */
export interface Reported {
  readonly prompt: number;
  readonly completion: number;
}

/** What the generator rows the writer keeps say, placed as the writer would write them: each model call agy made, in row order, its last row the last written position of a step it produced, and where each step sits. */
export interface Generations {
  readonly calls: readonly Generation[];
  readonly places: readonly WrittenPlace[];
}

/** The task a command moved to the background became, as the result step's record keeps it. */
interface BackgroundTask {
  readonly id: string;
  readonly logUri: string;
  readonly canceled: boolean;
}

/** A user step's configuration pair as the writer wrote it, as placeholders: `user_config`'s and `last_user_config`'s. */
interface Snapshot {
  readonly model: string | undefined;
  readonly last: string | undefined;
}

/** A call agy sends, with the result record the written step keeps for it on a step kept as read (a rendered step keeps none) and that record's path on the document, the action's or, for a tool step standing alone, the step's own. */
interface SentCall {
  readonly action: Action;
  readonly record: StoredStep | undefined;
  readonly path: readonly FieldKey[];
}

/** A step as the writer writes it, from the writer's own retention decision: kept as read, or rendered anew from the ATIF. */
export interface WrittenStep {
  /** The ATIF step itself. */
  readonly step: Step;

  /** The calls agy sends, in order: on a kept step the calls whose results rise in call order from the first stored (`cursored`), the first call under a repeated id; on a rendered step each call that ran. */
  readonly calls: readonly SentCall[];

  /** A canceled task among every record the written step keeps, its own and its calls', sent or not. */
  readonly canceled: BackgroundTask | undefined;

  /** The user input the written record carries, on a user step: its response text, its items, its configuration pair. */
  readonly input: UserInput | undefined;
}

/** The settings-change block the profile's first-turn framing holds, split at its `from None to <name>` pair: the text before `from`, the name agy printed for the string the build asked for, and the text after the name. */
export interface SettingsChange {
  readonly head: string;
  readonly display: string;
  readonly tail: string;
}

/** What every step of the history walk is rendered under: the settings block, which names the current model, the turn's instant, what a replayed call carries, and the exemplar's placeholder. */
export interface WalkContext {
  readonly change: SettingsChange;
  readonly now: Date;
  readonly callExtras: CallExtras;
  readonly exemplar: string | undefined;
}

/** What the history walk carries from step to step, and what its first message came from once one is there. */
export interface History {
  /** The messages built so far, in order. */
  readonly messages: Message[];

  /** The settings-change block of the profile's first-turn framing, split at its pair; its name is the model the request is for, the one the gateway serves now. */
  readonly change: SettingsChange;

  /** The configured name the generator rows give each placeholder they name. */
  readonly names: ReadonlyMap<string, string>;

  /** Where each step sits as the writer would write it, its retained records where it is kept as read. */
  readonly places: readonly WrittenPlace[];

  /** What the profile's own replayed calls carry beside the call, by position in the message. */
  readonly callExtras: CallExtras;

  /** The placeholder the writer gives a rendered user step, the profile's user-step exemplar's. */
  readonly exemplar: string | undefined;

  /** Each step as the writer writes it, in written order. */
  readonly written: WrittenStep[];

  /** Whether the last user step was taken under the current model, once one is there; `null` before the first. */
  lastUnderCurrent: boolean | null;

  /** What the first message came from, once one is there. */
  opening?: "user" | "summary" | "other";
}

/** The messages a history walk produced, what the first of them came from, whether the last user step was under the current model, and each step as written. */
export interface HistoryWalk {
  /** The messages of the whole history, in order. */
  readonly messages: Message[];

  /** What the first message came from, once one is there. */
  readonly opening: History["opening"];

  /** Whether the last user step was taken under the current model; `null` without a user step. */
  readonly lastUnderCurrent: History["lastUnderCurrent"];

  /** Each step as the writer writes it, in written order. */
  readonly written: readonly WrittenStep[];
}

// agy prints the local wall-clock time with the machine's offset as Go's `Z07:00` spells it (`Z` at a zero offset,
// the signed offset otherwise) and no fraction, the year in four digits (`fourDigitYears` holds the range `uuuu`
// pads to).
function localTime(date: Date): string {
  return format(date, "uuuu-MM-dd'T'HH:mm:ssXXX");
}

function utcSeconds(date: Date): string {
  return `${date.toISOString().slice(0, 19)}Z`;
}

// A local time as its place spells it: the derive's clock as a stamp, the session's own as plain text.
function localTimeText(time: WrittenTime): string | StampedText {
  const spelled = localTime(time.at);

  return time.from === "clock" ? stampedText(spelled, CLOCK_KIND) : spelled;
}

/**
 * A user request as agy wraps it: the text, then the local time line where `time` is given and the `mentions` after
 * it. agy prints the time from the step's own creation time: a step written without one, as a document from
 * elsewhere may give it, is replayed without the line (measured on 1.6.5). Neither leaves no metadata block.
 */
export function userRequest(
  text: string,
  time: WrittenTime | undefined,
  mentions: readonly string[],
): StampedText {
  const request = `<USER_REQUEST>\n${text}\n${USER_REQUEST_CLOSE}`;
  if (time === undefined && mentions.length === 0) return joinedText(request);

  const clock = time === undefined ? "" : joinedText(LOCAL_TIME_LABEL, localTimeText(time), ".\n");
  const listed = mentions.length === 0 ? "" : `${MENTIONS_HEADER}${mentions.join("")}`;

  return joinedText(request, METADATA_OPEN, clock, listed, "</ADDITIONAL_METADATA>");
}

// A scope item as agy lists it: a slash command alone is measured (`/name is a [Slash Command]:` and its
// model-facing text; its argument values, type, display name and definition path leave no trace); nothing for
// another kind, since a file mention printed its path in one probe and every other kind is unmeasured.
function slashCommandLine(item: JsonObject): string | undefined {
  const command = isJsonObject(item.slash_command) ? item.slash_command : undefined;
  const info = isJsonObject(command?.info) ? command.info : undefined;
  if (item.scope_item !== SLASH_COMMAND_ITEM || info === undefined) return undefined;

  const name = typeof info.name === "string" ? info.name : "";
  const text = typeof info.model_facing_text === "string" ? info.model_facing_text : "";

  return `/${name} is a [Slash Command]:\n${text}\n`;
}

// The record's scope items in order, each as agy lists it; one of an unmeasured kind refuses by its path on the
// document, the record's item under the step at `index`.
function mentionsOf(input: UserInput | undefined, index: number): string[] {
  const mentions: string[] = [];
  for (const [position, entry] of (input?.items ?? []).entries()) {
    if (!isJsonObject(entry.item)) continue;

    const line = slashCommandLine(entry.item);
    if (line === undefined) {
      const kind = JSON.stringify(entry.item.scope_item ?? "scope");
      throw new UnwritableDocumentError(
        `the user step's item is a ${kind} item, which agy renders at resume by a rule no probe has measured; a slash command alone renders`,
        {
          harness: HARNESS_NAME,
          path: fieldPath(
            "steps",
            index,
            ...RECORD_KEYS,
            "payload",
            "user_input",
            "items",
            position,
          ),
        },
      );
    }

    mentions.push(line);
  }

  return mentions;
}

// The settings-change block of a profile's first-turn framing, from its opening tag.
function settingsBlockOf(profile: Profile): string {
  const { suffix } = profile.wrapping.first_turn.text;
  const open = suffix.indexOf(SETTINGS_CHANGE_OPEN);
  if (open === -1) {
    throw new Error(
      "the profile's first-turn framing holds no <USER_SETTINGS_CHANGE> block after the user's text",
    );
  }

  return suffix.slice(open);
}

/**
 * The settings-change block agy appends to the first turn after the request and its clock, naming the model's
 * display name (`wrapping` under settled), from the profile's first-turn framing: where the build marked the name
 * (agy printed the asked string), the name is the string the fill wrote there, whatever it spells; else a label
 * as measured, to the sentence's end (`model-labels`); split at the pair, so every change is rendered from it
 * (`model-switch`).
 *
 * @throws {Error} the framing holds no block, or its block names no change from None, or no model after it
 */
export function settingsChangeOf(marked: Profile, filled: Profile, model: string): SettingsChange {
  const block = settingsBlockOf(filled);
  const markedBlock = settingsBlockOf(marked);
  const at = block.indexOf(SETTINGS_FROM_NONE);
  const markedAt = markedBlock.indexOf(SETTINGS_FROM_NONE);
  if (at === -1 || markedAt === -1) {
    throw new Error(
      "the profile's first-turn settings change names no change from None, so no block is rendered from it",
    );
  }

  const nameAt = at + SETTINGS_FROM_NONE.length;
  const asked = markedBlock.startsWith(MODEL_MARKER, markedAt + SETTINGS_FROM_NONE.length);
  const stop = asked ? nameAt + model.length : block.indexOf(SETTINGS_NAME_STOP, nameAt);
  if (stop <= nameAt) {
    throw new Error(
      "the profile's first-turn settings change names no model after from None to, so no block is rendered from it",
    );
  }

  return { head: block.slice(0, at), display: block.slice(nameAt, stop), tail: block.slice(stop) };
}

/** The settings-change block agy renders for a model selection moved `from` one display name `to` another, from the profile's block. */
export function settingsChange(change: SettingsChange, from: string, to: string): string {
  return `${change.head}from ${from} to ${to}${change.tail}`;
}

/**
 * The model calls agy made in the conversation, from the `gen_metadata` rows the writer keeps: the retained ones
 * while the header is unchanged since read, none otherwise (a document from elsewhere, one agy never generated in).
 *
 * The name is the configured one agy prints (`model_display_name`); `response_model`, the gateway's answer, stays in the rows and enters no derived body.
 *
 * The steps are placed as the writer places them (`storedStepsOf`). A row's indices are written rows. Each step's
 * retention is the writer's, whether or not the header changed. A conversation read back after a write derives the same.
 */
export function keptGenerations(trajectory: AdmittedTrajectory, profile: Profile): Generations {
  const stored = storedStepsOf(
    trajectory.steps,
    (kind) => exemplarRecord(profile, kind),
    RENDERING_IDENTITY,
    trajectory.kept,
    trajectory.root.trajectory.agent.model?.name,
  );
  const calls = stored.generations.flatMap((generation) => {
    if (generation === undefined) return [];

    const { step_indices, chat_model } = generation;

    return [
      {
        lastRow: Math.max(-1, ...(step_indices ?? [])),
        placeholder: chat_model?.model,
        name: chat_model?.model_display_name,
        reported: {
          prompt:
            Number(chat_model?.usage?.input_tokens ?? 0) +
            Number(chat_model?.usage?.cache_read_tokens ?? 0),
          completion: Number(chat_model?.usage?.output_tokens ?? 0),
        },
      },
    ];
  });

  return { calls, places: stored.places };
}

// The gateway model each stored step ran on, by the placeholder agy keeps on the step (measured with two gateway
// models in one conversation).
function modelNamesOf(generations: readonly Generation[]): Map<string, string> {
  const names = new Map<string, string>();
  for (const { placeholder, name } of generations) {
    if (placeholder !== undefined && name !== undefined) names.set(placeholder, name);
  }

  return names;
}

/** The placeholder a configuration snapshot names, as agy keeps it under `planner_config.plan_model`, or none without one. */
export function placeholderOf(config: JsonObject | undefined): string | undefined {
  const planner = isJsonObject(config?.planner_config) ? config.planner_config : undefined;

  return typeof planner?.plan_model === "string" ? planner.plan_model : undefined;
}

// The pair the writer wrote a user step with, off its written record (render.ts decides it: a kept step's own, a
// rendered step the exemplar's, with no last on the first user step); a step that is no user step has none.
function snapshotOf(input: UserInput | undefined): Snapshot {
  return { model: placeholderOf(input?.user_config), last: placeholderOf(input?.last_user_config) };
}

// A command still running when its wait ran out, or when agy was stopped, is a background task: the result step
// keeps `task_details` and, stopped by a signal agy handles, the canceled status (measured on 1.6.5 with a
// two-minute sleep, agy killed and terminated mid-call). The task is the stored step's: an edited step is rendered
// anew without it, so only a record the written step keeps has one.
function taskOf(record: StoredStep | undefined): BackgroundTask | undefined {
  if (record === undefined) return undefined;
  const details = record.payload.task_details;
  if (typeof details?.id !== "string" || typeof details.log_uri !== "string") return undefined;

  return {
    id: details.id,
    logUri: details.log_uri,
    canceled: record.payload.status === STEP_STATUS.canceled,
  };
}

// agy replays a kept reply's calls by a cursor over them: the result steps in stored order each answer the first
// call at or past the cursor under their id, which moves past it, and a result whose call lies behind the cursor
// goes with its call, so the calls sent are those whose results rise in call order from the first stored (measured
// on 1.6.7 with three calls in every stored order; a pair on 1.6.5 and 1.6.6: the call whose result stood first
// alone). The pairing is the reader's, by id in stored order, so a repeated id whose results stand out of order
// around another call is unmeasured. A step written anew writes its results in call order, so every call stands; a
// tool step standing alone is its one call.
function cursored(
  results: readonly WrittenResult[],
  retained: Kept | undefined,
): readonly WrittenResult[] {
  if (retained === undefined || retained.placing.head.kind !== "reply") return results;

  const kept: WrittenResult[] = [];
  let cursor = 0;
  for (const record of retained.records.slice(1)) {
    const at = results.findIndex(
      (result, index) => index >= cursor && result.kind === "retained" && result.record === record,
    );
    if (at === -1) continue;

    kept.push(results[at] as WrittenResult);
    cursor = at + 1;
  }

  return kept;
}

// Each step as the writer writes it, from the writer's one placement of it (`place`: its retained records where
// kept as read, its written records): what the derive reads of a step comes from here and never from a raw record,
// so a record the writer discards, rewrites or renumbers is never sent. agy replays the first call stored under
// an id and its result alone (measured on 1.6.5 with two calls under one id), so an action the reader named by its
// ordinal is left out of an unchanged step; a changed step is written as its actions name their calls, each id its
// own. The steps stand in written order, so which of two records the written conversation holds later is their
// steps' order. Each sent call names its record's place on the document, the step at `index`, for a refusal to name.
function writtenStep(
  admitted: AdmittedStep,
  place: WrittenPlace | undefined,
  index: number,
): WrittenStep {
  const { step } = admitted;
  const retained = place?.retained;
  const results = uniqBy(writtenResultsOf(admitted, retained), (result) => result.id);
  const own = retained?.placing.head.kind === "orphan";
  const calls = cursored(results, retained).flatMap((result): SentCall[] => {
    if (result.kind === "unanswered") return [];

    // The record's owner is the action that retained it, which the reader may have paired with another action's
    // call (a repeated id whose first action lost its record); the call's own action where no action holds it.
    const holder = admitted.actions.findIndex(
      (entry) => result.kind === "retained" && entry.record === result.record,
    );
    const at =
      holder === -1
        ? (step.actions ?? []).findIndex((action) => action.action_id === result.action.action_id)
        : holder;
    const path: FieldKey[] = own
      ? ["steps", index, ...RECORD_KEYS]
      : ["steps", index, "actions", at, ...RECORD_KEYS];

    return [
      {
        action: result.action,
        record: result.kind === "retained" ? result.record : undefined,
        path,
      },
    ];
  });

  return {
    step,
    calls,
    canceled: (retained?.records ?? [])
      .map((record) => taskOf(record))
      .find((task) => task?.canceled),
    input: step.source === "user" ? place?.records[0]?.payload.user_input : undefined,
  };
}

/** `body` wrapped as the system message agy injects into a user turn, its preamble before it, the body's stamps kept. */
export function systemMessage(body: string | StampedText): StampedText {
  return joinedText(SYSTEM_MESSAGE_PREAMBLE, SYSTEM_MESSAGE_OPEN, body, SYSTEM_MESSAGE_CLOSE);
}

/** The restart notice agy sends on a resumed conversation, stamped with the derive's clock `now` in UTC seconds, the stamp's span on it. */
export function resumeNotice(now: Date): StampedText {
  return joinedText(
    NOTICE_TIME_LABEL,
    stampedText(utcSeconds(now), CLOCK_KIND),
    NOTICE_SENDER,
    RESUME_NOTICE,
  );
}

/**
 * The block that stands in for everything before a compaction: when it was made (`time`, a stamp where it is the
 * derive's clock), the user `requests` before it, numbered, and the `summary` the model wrote.
 */
export function contextSummary(
  summary: string,
  requests: readonly string[],
  time: WrittenTime,
): StampedText {
  const listed = requests.map((request, index) => `${index + 1}. ${request}`).join("\n");

  return joinedText(
    CLOCK_PLACES.summary.before,
    localTimeText(time),
    CLOCK_PLACES.summary.after,
    `${listed}\n\n# Previous Session Summary:\n${summary}\n\n${CONTEXT_SUMMARY_TAIL}`,
  );
}

/** A user message of one text part, `content` with its stamps, naming `origin` as what it renders. */
export function text(content: StampedText, origin: Origin): Message {
  return { role: "user", parts: [stampedPart(content)], origin };
}

/**
 * `date` when agy can spell it: its timestamps carry four-digit years, in local time and in UTC alike, so an instant
 * either rendering puts outside the years 0000 to 9999 (an expanded ISO year) is refused as `what`.
 */
export function fourDigitYears(date: Date, what: string): Date {
  const years = [date.getFullYear(), date.getUTCFullYear()];
  if (years.every((year) => year >= 0 && year <= 9999)) return date;

  throw new Error(
    `${what} falls outside the years 0000 to 9999 in local or UTC time, which agy's timestamps cannot spell`,
  );
}

// agy prints the time to the second: the Date is the whole seconds of the instant the walk parsed, and the year
// is held to four digits in local time and UTC alike, which the walk's UTC bound leaves open.
function startOf(admitted: AdmittedStep, instant: ProtoTimestamp): Date {
  return fourDigitYears(
    fromUnixTime(Number(instant.seconds ?? "0")),
    `start_time ${JSON.stringify(admitted.step.start_time)}`,
  );
}

// agy replays a background task's call with the notice it gave the model when the task left the foreground, not
// the result the step stores (measured on 1.6.5: a running task with no result, a canceled one storing its
// termination text).
function taskOutput(task: BackgroundTask): string {
  return `Tool is running as a background task with task id: ${task.id}\nTask logs are available at: ${task.logUri}`;
}

// A canceled task queues a message agy delivers on the next turn from the brain folder, which the store does not
// hold, so neither the derive nor a live run of the written conversation sends it; the message comes whether or
// not the task's call replays, and from a result step standing alone as much as from a call's.
function refuseCanceled(written: WrittenStep): void {
  const task = written.canceled;
  if (task === undefined) return;

  throw new Error(
    `background task ${task.id} was canceled, and agy delivers its queued cancel message on the next turn from the brain folder's queue, which the store does not carry; neither the derive nor a live run of the written conversation sends it`,
  );
}

// Go's Unmarshal reads an escaped lone surrogate as U+FFFD, in a key as in a value, and Marshal writes that rune
// raw, as the stringify writes the literal toWellFormed gives. Marshal's own spelling of an invalid UTF-8 byte,
// the six characters `\ufffd`, has no input here: a call's arguments travel as escaped JSON text, and a result
// text the wire's UTF-8 cannot carry is refused before the derive (walk/walk.ts).
function toWellFormedJson(value: JsonObject): JsonObject {
  return transform(value, (node, edit) => {
    if (typeof node.value === "string") return edit.replace(node.value.toWellFormed());
    if (!isJsonObject(node.value)) return undefined;

    // A key is its parent's to rewrite, so the object is replaced whole, the later of two keys meeting on one
    // spelling winning as it does in Go.
    const renamed = Record.mapKeys(node.value, (key) => key.toWellFormed());

    return edit.replace(renamed, { descend: true });
  });
}

// A well-formed JSON object (`toWellFormedJson`) as agy's Go marshals it: keys in UTF-8 byte order at every level,
// compact, `&`, `<`, `>`, U+2028 and U+2029 as `\u` escapes (measured on 1.6.5 on a call's arguments against a
// store agy wrote and a hand-authored text, and on 1.6.5 and 1.6.6 on a tool message's body). The order and the
// escapes are Go's alone, so the comparator and the escape ride on json-stable-stringify. A JSON.rawJSON literal
// it would spell as the object `{"rawJSON":"..."}`; the values arrive through JSON.parse and the store alone, so
// none reaches it.
function goMarshaled(wellFormed: JsonObject): string {
  const text = stableStringify(wellFormed, { cmp: (a, b) => byUtf8Bytes(a.key, b.key) }) ?? "{}";

  // @tanstack/router-core's escapeHtml makes the same five replacements on serialized text, as a router's helper
  // for embedding JSON in its own HTML, a contract that follows its rendering. This pass follows Go's encode.go.
  // The guard is the fence's live-versus-derived comparison in the profile build, repeated by the nightly at
  // `latest` before each pin bump:
  //   escapes     the probe's `run_command` summary carries the five characters, so every build reads them all
  //   key order   the writer's suite authors `edit_file` keys unsorted, so a dropped sort shows
  //   comparator  past ASCII it is the derive test's (U+FF5E before U+1F600)
  return text.replace(
    GO_ESCAPED,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

// A call agy was stopped in: its result step canceled, or still running, which the resume rewrites to canceled.
function stopped(record: StoredStep | undefined): boolean {
  const status = record?.payload.status;

  return status === STEP_STATUS.canceled || status === STEP_STATUS.running;
}

// agy replays a failed call's `short_error` alone (measured on 1.6.5: a record holding `full_error` or
// `model_error_message` alone replayed an empty text). The reader's message is the full text first, so a kept
// record is read for its own. A rendered step writes the action's message as both.
function shortErrorOf(action: Action, record: StoredStep | undefined): string {
  if (record !== undefined) return record.payload.error?.short_error ?? "";

  return action.error?.message ?? "";
}

// A byte count as agy prints one after an image's type: whole bytes under a kibibyte, else one decimal of the next
// unit, rounded as Go's %.1f rounds, a tie to the even digit (measured on 1.6.7: 70 bytes as `70 B`, 2,084 as
// `2.0 KB`, 1,280 as `1.2 KB` and 1,310,720 as `1.2 MB`, the two ties rounded to even, 1,500,084 as `1.4 MB`).
function humanBytes(bytes: number): string {
  let unit = 0;
  while (unit < BYTE_UNITS.length - 1 && bytes >= BYTE_STEP ** (unit + 1)) unit += 1;
  if (unit === 0) return `${bytes} B`;

  // Twenty times the value is exact where the division by a power of two terminates, so a tie is an odd count of
  // twentieths, settled to the even tenth; anything else is nearer one tenth than the other.
  const scale = BYTE_STEP ** unit;
  const twentieths = (bytes * 20) / scale;
  const lower = (twentieths - 1) / 2;
  const tenths =
    Number.isInteger(twentieths) && twentieths % 2 === 1
      ? lower + (lower % 2)
      : Math.round((bytes * 10) / scale);

  return `${(tenths / 10).toFixed(1)} ${BYTE_UNITS[unit]}`;
}

// The line agy appends to a kept image result's text under a chat-completions gateway, where the image itself is
// not sent: the record's one media entry by its name, type, size and source (measured on 1.6.7 under three catalog
// ids with one PNG per read). A second entry, a medium that is no image, or a size that is no byte count is
// unmeasured and refuses by the record's media path on the document.
function mediaLine(record: StoredStep, path: readonly FieldKey[]): string | undefined {
  const media = record.payload.generic?.result?.media;
  if (media === undefined || media.length === 0) return undefined;

  const at = {
    harness: HARNESS_NAME,
    path: fieldPath(...path, "payload", "generic", "result", "media"),
  };
  const [entry, ...more] = media;
  const types = media.map((item) => item.mime_type ?? "");
  if (more.length > 0 || entry === undefined || !(entry.mime_type ?? "").startsWith(IMAGE_TYPES)) {
    throw new UnwritableDocumentError(
      `the result step carries ${media.length} media entries (${types.join(", ")}), and agy's replay is measured for one image alone; run with --live`,
      at,
    );
  }

  // proto3 drops a zero int64 from the wire (MediaIntrinsicMetadata.size_bytes, store/descriptor.json), so a
  // zero-byte image comes back from the store with its metadata and no size: the store's own spelling of zero.
  const metadata = entry.intrinsic_metadata;
  const size = metadata === undefined ? undefined : (metadata.size_bytes ?? "0");
  const bytes = size === undefined ? Number.NaN : Number(size);
  if (!BYTE_COUNT.test(size ?? "") || !Number.isSafeInteger(bytes)) {
    throw new UnwritableDocumentError(
      `the image's size_bytes ${JSON.stringify(size)} is no byte count agy prints; run with --live`,
      at,
    );
  }

  return `[image ${JSON.stringify(entry.display_name ?? "")} (${entry.mime_type}, ${humanBytes(bytes)}) at ${entry.source_uri ?? ""}; ${IMAGE_OMITTED}]`;
}

// What a result's message says, each as agy replays it from the written step (`background-task`, `unanswered-call`,
// `media`); a kept image result carries agy's own text before the image line, so one without refuses by its path.
function resultBody(
  action: Action,
  record: StoredStep | undefined,
  path: readonly FieldKey[],
): JsonObject {
  const task = taskOf(record);
  if (task !== undefined) return { output: taskOutput(task) };
  if (stopped(record)) return { error: CANCELED_RESULT };
  if (action.errored === true)
    return { error: `${TOOL_ERROR_PREFIX}${shortErrorOf(action, record)}` };

  const image = record === undefined ? undefined : mediaLine(record, path);
  const text = textOf(action.output);
  if (image === undefined) return { output: text };
  if (text === "") {
    throw new UnwritableDocumentError(
      "the image result carries no text, where agy writes its own line before the image's; run with --live",
      { harness: HARNESS_NAME, path: fieldPath(...path, "payload", "generic", "result") },
    );
  }

  return { output: `${text}\n\n${image}` };
}

// Each result is a user message of its own, the call's, its body spelled as agy's Go marshals it (`messages`); the
// body's texts are well-formed as they stand, since the writer refuses one the wire's UTF-8 cannot carry.
function toolResult(action: Action, stepId: number, sent: SentCall): Message {
  const body = resultBody(action, sent.record, sent.path);

  return {
    role: "user",
    parts: [
      {
        type: "tool_result",
        call_id: action.action_id,
        parts: [{ type: "text", text: goMarshaled(body) }],
      },
    ],
    origin: { from: "action", step: stepId, action: action.action_id },
  };
}

// The call as the wire spells it: the arguments as Go's decoder reads them, and agy's text beside them, which the
// chat dialect writes back as it is (`argumentsText`).
function toolCall(action: Action, extras: Extras): ToolCallPart {
  const arguments_ = toWellFormedJson(action.arguments ?? {});
  const call: ToolCallPart = {
    type: "tool_call",
    id: action.action_id,
    name: action.name,
    arguments: arguments_,
  };

  return withExtras(call, { ...extras, function: { arguments: goMarshaled(arguments_) } });
}

// agy sends a call only where the written step holds its result step (measured on 1.6.5: the call whose image
// result the writer dropped went without its tool call), which the writer's own predicate decides per step.
function assistantMessages(
  written: WrittenStep,
  stepId: number,
  callExtras: CallExtras,
): Message[] {
  const { step, calls } = written;
  const parts: Message["parts"][number][] = [];
  const reply = textOf(step.content);
  if (reply !== "") parts.push({ type: "text", text: reply });
  for (const [index, { action }] of calls.entries()) {
    parts.push(toolCall(action, index === 0 ? callExtras.first : callExtras.rest));
  }

  const ids = calls.map(({ action }) => action.action_id);
  // Every sent call has its result step, and agy answers each with a message (`unanswered-call`).
  const results = calls.map((sent) => toolResult(sent.action, stepId, sent));

  return [
    { role: "assistant", parts, origin: callsOrigin(stepId, ids, reply === "" ? 0 : 1) },
    ...results,
  ];
}

function isInjectedSystemMessage(step: Step): boolean {
  return (step.content ?? []).some(
    (part) => verbatimExtension("part", part)?.injected.kind === INJECTED_SYSTEM_MESSAGE,
  );
}

// A step's own time where it has one, else the derive's clock.
function stepTime(admitted: AdmittedStep, now: Date): WrittenTime {
  return ownTime(admitted) ?? { from: "clock", at: now };
}

// A step's own time as a written time where the step has one, else nothing: a user step then gets no time line, a
// compaction the derive's clock (`stepTime`).
function ownTime(admitted: AdmittedStep): WrittenTime | undefined {
  const start = admitted.times.created_at;

  return start === undefined ? undefined : { from: "session", at: startOf(admitted, start) };
}

// A placeholder is the current model's where a generator row names it by the current name, or, where no row names
// it (the rows go with a changed header), where it is the one the profile's exemplar carries, the current model's
// own; so a conversation whose rows are gone renders as one that kept them.
function underCurrent(history: History, placeholder: string): boolean {
  const name = history.names.get(placeholder);

  return name === undefined ? placeholder === history.exemplar : name === history.change.display;
}

// agy prints a model's name only while the gateway serves it: a step taken under another model shows an empty name.
function displayOf(history: History, placeholder: string): string {
  return underCurrent(history, placeholder) ? history.change.display : OTHER_MODEL;
}

// The settings-change block a user step carries, from the pair the writer writes (`messages` under settled): none
// while the last equals the own config, from None where it has no last, else the change (measured with two gateway
// models: `from None to .`, then `from  to model-b`); a step without a config (the exemplar names none) renders the
// block agy renders for one from elsewhere, the current model from None on the first user step and none after.
function stepSettingsChange(history: History, snapshot: Snapshot): string {
  const first = history.lastUnderCurrent === null;
  history.lastUnderCurrent = snapshot.model === undefined || underCurrent(history, snapshot.model);
  if (snapshot.model === undefined) {
    return first ? settingsChange(history.change, "None", history.change.display) : "";
  }
  if (snapshot.last === snapshot.model) return "";
  const from = snapshot.last === undefined ? "None" : displayOf(history, snapshot.last);

  return settingsChange(history.change, from, displayOf(history, snapshot.model));
}

// One step's messages, each naming the step: a compaction replaces everything before it with its summary, a user
// step is wrapped with its time and its settings change where one is due, a model step is itself and its results,
// and an injected system message is wrapped as one.
function addStep(
  history: History,
  admitted: AdmittedStep,
  stepId: number,
  now: Date,
  index: number,
): void {
  const { step } = admitted;
  const origin: Origin = { from: "step", step: stepId };
  const written = writtenStep(admitted, history.places[index], index);
  history.written.push(written);
  refuseCanceled(written);
  // The checkpoint's record as the writer places it carries the list: a kept one's as stored, a rendered one's by
  // the rule, so the derive lists what a live run of the written conversation would.
  if (step.compaction !== undefined) {
    const captured = capturedOf(history.places[index]?.records) ?? [];
    history.messages.length = 0;
    history.messages.push(
      text(
        contextSummary(
          step.compaction.summary ?? "",
          captured.map((request) => request.text ?? ""),
          stepTime(admitted, now),
        ),
        origin,
      ),
    );
    history.opening = "summary";
    return;
  }

  const added: Message[] = [];
  if (step.source === "user") {
    const userText = textOf(step.content);
    // agy prints the record's response text (measured on 1.6.5 against its items: the response stood), which the
    // writer spells from the ATIF text on a rendered step; a record without one is read for its text.
    const response = written.input?.user_response ?? userText;
    const change = stepSettingsChange(history, snapshotOf(written.input));
    const mentions = mentionsOf(written.input, index);
    added.push(
      text(joinedText(userRequest(response, ownTime(admitted), mentions), change), origin),
    );
  } else if (step.source === "agent") {
    added.push(...assistantMessages(written, stepId, history.callExtras));
  } else if (isInjectedSystemMessage(step)) {
    added.push(text(systemMessage(textOf(step.content)), origin));
  }
  if (history.messages.length === 0 && added.length > 0) {
    history.opening = step.source === "user" ? "user" : "other";
  }
  history.messages.push(...added);
}

/**
 * The messages of the whole history, each step as the writer writes it (its place among `generations.places`) and
 * rendered as agy spells it under `context`: the name agy prints for the current model and its settings block, the
 * instant standing in for a compaction's time the document lacks, what rides beside a replayed call, and the
 * placeholder a rendered user step carries.
 */
export function historyMessages(
  trajectory: AdmittedTrajectory,
  generations: Generations,
  context: WalkContext,
): HistoryWalk {
  const history: History = {
    messages: [],
    change: context.change,
    names: modelNamesOf(generations.calls),
    places: generations.places,
    callExtras: context.callExtras,
    exemplar: context.exemplar,
    written: [],
    lastUnderCurrent: null,
  };
  for (const [index, admitted] of trajectory.steps.entries()) {
    addStep(history, admitted, stepIdAt(trajectory.root, index), context.now, index);
  }

  return {
    messages: history.messages,
    opening: history.opening,
    lastUnderCurrent: history.lastUnderCurrent,
    written: history.written,
  };
}
