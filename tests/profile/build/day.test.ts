// The day a build fills is the day the harness printed: each live call's instant formatted in the build's resolved
// zone, the one the sandbox hands the harness as TZ, never the build's own clock; and a turn that prints two days,
// its session's epoch's and its own, keeps both as the slot and stores no notice of the second.
import { expect, setDefaultTimeout, setSystemTime, test } from "bun:test";
import { tmpdir } from "node:os";
import type { Harness } from "../../../src/harnesses/contract/harness/harness.ts";
import type { Binary } from "../../../src/harnesses/contract/records/records.ts";
import { harness as example } from "../../../src/harnesses/example/harness/harness.ts";
import { harness as opencode } from "../../../src/harnesses/opencode/harness/harness.ts";
import { buildProfile } from "../../../src/profile/build/build.ts";
import { type AnsweredTurn, liveOf } from "../../../src/profile/build/capture.ts";
import { profileDrift } from "../../../src/profile/build/check.ts";
import {
  fillProfile,
  localDate,
  markLive,
  processZone,
  rendererOf,
  type SlotRenderer,
  type SlotValues,
} from "../../../src/profile/measure/slots.ts";
import { freshDocument } from "../../../src/profile/probe/runner/run.ts";
import {
  type LiveRequest,
  PROBE_MODEL,
  type Profile,
  type TurnValues,
} from "../../../src/profile/store/records.ts";
import type { Answered } from "../../../src/recorder/records.ts";
import type { JsonObject } from "../../../src/shared/json.ts";
import { STORE_CAP } from "../../helpers/host/constants.ts";
import { unpinned } from "../../helpers/profile/census.ts";
import { BUILD_CAP } from "../../helpers/profile/constants.ts";
import { buildInput, datedBinary } from "../../helpers/profile/example.ts";
import { fixtureProfile } from "../../helpers/profile/fixtures.ts";

setDefaultTimeout(STORE_CAP);

/** The tail of the dated example's prompt once the finder has made its day the `date` slot. */
const DATED_PROMPT_END = "\nToday: {date}";

/** Two zones whose calendar dates differ at every instant, so one is on another date than this process's zone. */
const FAR_ZONES = ["Pacific/Kiritimati", "Etc/GMT+12"] as const;

const EPOCH: Day = { slot: "2025-01-15", printed: "Wed Jan 15 2025" };
const NEXT: Day = { slot: "2025-01-16", printed: "Thu Jan 16 2025" };
const OTHER_EPOCH: Day = { slot: "2026-03-01", printed: "Sun Mar 01 2026" };
const OTHER_NEXT: Day = { slot: "2026-03-02", printed: "Mon Mar 02 2026" };

/** The slot values the opencode fixture profile is filled under, the day apart. */
const PLACED: SlotValues = {
  cwd: "/home/user/project",
  home: "/home/user/.config/opencode",
  model: PROBE_MODEL,
  os: "linux",
  git: "true",
  temp: tmpdir(),
};

/** A binary no case runs: the build's reading of a captured turn (liveOf) takes the plug-in and the model alone. */
const UNRUN_BINARY: Binary = { path: "unrun", version: "0.0.0" };

/** The example whose build a case bends: its plug-in, and what the case undoes after the build. */
interface Bent {
  readonly plugin: Harness;
  readonly restore: () => void;
}

/** A calendar day as the date slot takes it and as the harness prints it, in `Date.toDateString()` form. */
interface Day {
  readonly slot: string;
  readonly printed: string;
}

// The calendar day after `from` at the same wall time, a DST night included, where 24 hours may not change the day.
function nextDay(from: Date): Date {
  const next = new Date(from);
  next.setDate(next.getDate() + 1);
  if (localDate(next) === localDate(from)) throw new Error("the next day is the same day");

  return next;
}

// The example whose derive moves the clock to the next day at its first call: the test's hand on the clock between
// the live runs and the derive, where a build straddling midnight has the clock's own. The mock is this process's
// alone (measured on bun 1.5.0): the fence and the script keep the real clock, so the live prompt and the
// recorder's instants carry the real day, which is why no case can put midnight between two live turns.
function derivedLater(): Bent {
  let jumped = false;
  const plugin: Harness = {
    ...example,
    deriveRequest: (document, profiles, turn, placement, slots, history) => {
      if (!jumped) {
        jumped = true;
        setSystemTime(nextDay(new Date()));
      }

      return example.deriveRequest(document, profiles, turn, placement, slots, history);
    },
  };

  return { plugin, restore: () => setSystemTime() };
}

// The build under a zone on another calendar date than this process's: the build resolves that zone and hands it
// to the harness, which must print that zone's day.
function farZone(): Bent {
  const zone = FAR_ZONES.find((candidate) => localDate(new Date(), candidate) !== localDate());
  if (zone === undefined) throw new Error("no far zone on another day");

  const before = process.env.TZ;
  const restore = (): void => {
    if (before === undefined) delete process.env.TZ;
    else process.env.TZ = before;
  };
  process.env.TZ = zone;
  if (processZone() !== zone) {
    restore();
    throw new Error(`TZ=${zone} did not move the process's zone`);
  }

  return { plugin: example, restore };
}

// The notice the runner stores before a user turn on a later day than the epoch's, as the compiler lowers a text
// update for a model taking no native one: wrapped, a text block of its own (the opencode derive test pins the wrapping).
function noticeBlock(printed: string): JsonObject {
  return {
    type: "text",
    text: `<system-update>\nToday's date is now: ${printed}\n</system-update>`,
  };
}

// The fixture's turn body as the harness sent it on a turn whose session's epoch started on `epoch` and which ran on
// `turn`: the date line prints the epoch's day, and the notice of the turn's own day stands where the compiler lays
// a text update stored before the prompt (anthropic-messages.ts appendToUserTurn, which the derive runs): on the
// message before the prompt where that is a user's (the checkpoint's after a completed compaction, which the
// probe's own later turn meets), else as a user message of its own. Laid by hand after that rule, which the
// opencode derive test pins through the compiler itself; the check's reading of the stored profile is the point here.
function captured(stored: Profile, render: SlotRenderer, epoch: Day, turn: Day): LiveRequest {
  const live = fillProfile(stored, { ...PLACED, date: epoch.slot }, render).request.turn;
  if (epoch.slot === turn.slot) return live;

  const messages = live.body.messages as JsonObject[];
  const before = messages.at(-2);
  const notice = noticeBlock(turn.printed);
  const noted =
    before?.role === "user"
      ? [
          ...messages.slice(0, -2),
          { ...before, content: [...(before.content as JsonObject[]), notice] },
          ...messages.slice(-1),
        ]
      : [...messages.slice(0, -1), { role: "user", content: [notice] }, ...messages.slice(-1)];

  return { ...live, body: { ...live.body, messages: noted } };
}

// The probe's record of a turn whose call sent `live`, what the build reads a captured turn by: the call's head
// and bytes as the recorder kept them, and the turn's kind. The record's other fields are its shape, read nowhere here.
function answeredTurn(live: LiveRequest): AnsweredTurn {
  const call: Answered & { readonly answer: "scripted" } = {
    serial: 1,
    time: "2025-01-16T00:00:00.000Z",
    method: "POST",
    path: "/v1/messages",
    headers: {},
    credentials: [],
    body: JSON.stringify(live.body),
    answer: "scripted",
    dialect: "anthropic",
    request: {
      harness: { name: opencode.name, version: UNRUN_BINARY.version },
      dialect: "anthropic",
      query: live.query,
      headers: live.headers,
      model: PROBE_MODEL,
      params: {},
    },
    streamed: false,
  };

  return {
    turn: { type: "user", text: "" },
    before: freshDocument("session", opencode.name, PROBE_MODEL, undefined),
    tree: "",
    home: "",
    pinned: {},
    first: call,
    scriptedCalls: [call],
    slots: { values: PLACED },
  };
}

// The fixture's turn body after a completed compaction: the checkpoint's user message before the prompt's, the
// history the probe's own later turn runs under.
function afterCheckpoint(stored: Profile): Profile {
  const { turn } = stored.request;
  const checkpoint: JsonObject = {
    role: "user",
    content: [{ type: "text", text: "Checkpoint: the note was read." }],
  };
  const messages = [checkpoint, ...(turn.body.messages as JsonObject[])];

  return {
    ...stored,
    request: { ...stored.request, turn: { ...turn, body: { ...turn.body, messages } } },
  };
}

// Each case builds the dated example exact with its day a slot of the prompt and of the stored body: inside one day
// (the control), with the derive a day after the live runs, and under a zone whose day is not the machine's.
test.each([
  ["inside one day", (): Bent => ({ plugin: example, restore: () => {} })],
  ["with the derive a day after the live runs", derivedLater],
  ["under a zone on another calendar day than the machine's", farZone],
])(
  "the dated example builds exact %s, the day a slot of the prompt and of the stored body",
  async (_name, bend) => {
    const bent = bend();
    try {
      const profile = await buildProfile(buildInput(bent.plugin, await datedBinary()));

      expect(profile.prompt.text).toEndWith(DATED_PROMPT_END);
      expect(profile.prompt.slots).toEqual(["date"]);
      expect(String(profile.request.turn.body.system)).toEndWith(DATED_PROMPT_END);
      expect(profile.gaps.open).toEqual([]);
      expect(profile.derived_exact).toBe(true);
    } finally {
      bent.restore();
    }
  },
  BUILD_CAP,
);

// A turn on a later day than its session's epoch prints two days: the epoch's on the pinned date line and its own
// in a notice. The build reads the body without the notice (liveOf) and marks it under both days, so builds across
// different nights verify against each other. Marked unlifted, the notice's day is the date slot too: the lift
// takes a block away, never a day.
test.each([
  ["the prompt's message first, the notice a message of its own", (stored: Profile) => stored, 0],
  ["after a checkpoint, the notice on the checkpoint's message", afterCheckpoint, 1],
])(
  "a captured date notice is the date slot and no stored block, %s: the crossing body is stored as the same day's and drifts against no other night's; under the pinned day alone its day drifts",
  (_name, shape, block) => {
    const render = rendererOf(opencode);
    const stored = shape(fixtureProfile(opencode));
    const input = buildInput(opencode, UNRUN_BINARY);
    const profileWith = (turn: LiveRequest): Profile => ({
      ...stored,
      request: { ...stored.request, turn },
    });
    const crossingValues = (epoch: Day, turn: Day): TurnValues => ({
      read: { ...PLACED, date: turn.slot },
      pinned: { date: epoch.slot },
    });
    const marked = (epoch: Day, turn: Day, values: TurnValues): Profile =>
      profileWith(
        markLive(
          liveOf(answeredTurn(captured(stored, render, epoch, turn)), input, values),
          values,
          render,
          ["turn"],
        ),
      );
    const crossing = (epoch: Day, turn: Day): Profile =>
      marked(epoch, turn, crossingValues(epoch, turn));
    const pinnedAlone = (epoch: Day, turn: Day): Profile =>
      marked(epoch, turn, unpinned({ ...PLACED, date: epoch.slot }));
    const drifts = (before: Profile, after: Profile): string[] =>
      profileDrift(before, after, opencode).entries.map((entry) => entry.path);
    const [first] = captured(stored, render, EPOCH, NEXT).body.messages as JsonObject[];
    const unlifted = markLive(
      captured(stored, render, EPOCH, NEXT),
      crossingValues(EPOCH, NEXT),
      render,
      ["turn"],
    );
    const body = JSON.stringify(crossing(EPOCH, NEXT).request.turn.body);

    expect((first?.content as JsonObject[] | undefined)?.[block]).toEqual(
      noticeBlock(NEXT.printed),
    );
    expect(JSON.stringify(unlifted.body)).toContain("Today's date is now: {date}");
    expect(crossing(EPOCH, NEXT).request.turn).toEqual(crossing(EPOCH, EPOCH).request.turn);
    expect(body).toContain("Today's date: {date}");
    expect(body).not.toContain("Today's date is now");
    expect(drifts(crossing(EPOCH, NEXT), crossing(OTHER_EPOCH, OTHER_EPOCH))).toEqual([]);
    expect(drifts(crossing(EPOCH, EPOCH), crossing(OTHER_EPOCH, OTHER_NEXT))).toEqual([]);
    expect(drifts(crossing(EPOCH, NEXT), crossing(OTHER_EPOCH, OTHER_NEXT))).toEqual([]);
    expect(drifts(crossing(EPOCH, EPOCH), crossing(OTHER_EPOCH, OTHER_EPOCH))).toEqual([]);

    // Under the pinned day alone, as a build once read it, the notice keeps its day where it was laid and drifts.
    const kept = pinnedAlone(EPOCH, NEXT);
    expect(JSON.stringify(kept.request.turn.body)).toContain(
      `Today's date is now: ${NEXT.printed}`,
    );
    expect(drifts(kept, pinnedAlone(OTHER_EPOCH, OTHER_NEXT))).toEqual([
      `request.turn.body.messages[0].content[${block}].text`,
    ]);
  },
);
