// The day a build fills is the day the harness printed: each live call's instant formatted in the build's resolved
// zone, the one the sandbox hands the harness as TZ, never the build's own clock. One field pass's opencode build
// under claude-fable-5.1 straddled local midnight and came out inexact at the prompt's date line for that alone.
import { expect, setSystemTime, test } from "bun:test";
import { resolve } from "node:path";
import type { Binary, Harness } from "../../../src/harnesses/contract/records.ts";
import { harness as example } from "../../../src/harnesses/example/harness/harness.ts";
import { buildProfile } from "../../../src/profile/build/build.ts";
import { localDate, processZone } from "../../../src/profile/measure/slots.ts";
import { BUILD_CAP } from "../../helpers/profile/constants.ts";
import { buildInput, exampleBinary } from "../../helpers/profile/example.ts";

/** The example's script printing a day under its base prompt, run as the dated example's binary. */
const DAY_SCRIPT = resolve(import.meta.dir, "day_example.ts");

/** The tail of the dated example's prompt once the finder has made its day the `date` slot. */
const DATED_PROMPT_END = "\nToday: {date}";

/** Two zones whose calendar dates differ at every instant, so one is on another date than this process's zone. */
const FAR_ZONES = ["Pacific/Kiritimati", "Etc/GMT+12"] as const;

/** The example whose build a case bends: its plug-in, and what the case undoes after the build. */
interface Bent {
  readonly plugin: Harness;
  readonly restore: () => void;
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
    deriveRequest: (document, profile, turn, placement, slots) => {
      if (!jumped) {
        jumped = true;
        setSystemTime(nextDay(new Date()));
      }

      return example.deriveRequest(document, profile, turn, placement, slots);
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

async function datedBinary(): Promise<Binary> {
  return { path: DAY_SCRIPT, version: (await exampleBinary()).version };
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
