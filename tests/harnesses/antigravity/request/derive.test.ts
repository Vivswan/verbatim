// The derived request is served as what agy would send; a rule that drifted from agy's wrapping of a user turn, a
// tool result, the rule files, or the skills list would pass every other test and only show as a live diff. The
// profile reaches the derive as built with every slot value, as the CLI and the build hand them, so every test
// hands the fixture over with its values.
import { expect, setDefaultTimeout, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, sep } from "node:path";
import { setInUnsafe, updateInUnsafe } from "@thi.ng/paths";
import { Array as Arr } from "effect";
import { attempt, cloneDeepWith, omit } from "es-toolkit";
import {
  markedStep,
  modelOf,
  UnwritableDocumentError,
} from "../../../../src/atif/document/model.ts";
import type { Action, Step } from "../../../../src/atif/document/records.ts";
import { harness } from "../../../../src/harnesses/antigravity/harness/harness.ts";
import type {
  Conversation,
  SideRow,
  StepPayload,
} from "../../../../src/harnesses/antigravity/harness/records.ts";
import {
  deriveRequest,
  skillsSplice,
} from "../../../../src/harnesses/antigravity/request/derive.ts";
import {
  generationsOf,
  readTrajectory,
} from "../../../../src/harnesses/antigravity/session/read.ts";
import { storedRecord } from "../../../../src/harnesses/antigravity/session/retained.ts";
import { blobToBase64 } from "../../../../src/harnesses/antigravity/session/util.ts";
import { writeTrajectory } from "../../../../src/harnesses/antigravity/session/write.ts";
import { GENERATOR_METADATA } from "../../../../src/harnesses/antigravity/store/schema.ts";
import { writeConversation } from "../../../../src/harnesses/antigravity/store/store.ts";
import { unsupportedFields } from "../../../../src/harnesses/antigravity/walk/walk.ts";
import type {
  Placement,
  SessionDocument,
  Turn,
} from "../../../../src/harnesses/contract/records/records.ts";
import { fieldPath } from "../../../../src/harnesses/contract/walk/paths.ts";
import {
  RECORD_KEYS,
  UnsupportedFieldsError,
} from "../../../../src/harnesses/contract/walk/walk.ts";
import {
  fillSlots,
  findSlots,
  markLive,
  rendererOf,
} from "../../../../src/profile/measure/slots.ts";
import type { Profile } from "../../../../src/profile/store/records.ts";
import { openaiChat } from "../../../../src/request/openai-chat.ts";
import type { Request } from "../../../../src/request/records.ts";
import type { JsonObject, JsonValue } from "../../../../src/shared/json.ts";

import { readFixture } from "../../../fixtures/sessions/antigravity/build.ts";
import { expectOnePass } from "../../../helpers/contract/one-pass.ts";
import { placedAt } from "../../../helpers/contract/placement.ts";
import { ownProfile } from "../../../helpers/contract/profile-reads.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { withVariable } from "../../../helpers/host/env.ts";
import { planted } from "../../census/record-contract.ts";
import {
  bareGenericRecord,
  CONVERSATION,
  emptyDocument,
  FIXTURES,
  filledFor,
  fixtureDb,
  fromAtifFixture,
  generatorRow,
  profileFixture,
  type RowModel,
  requestFor,
  withBodiedCompact,
  withMediaResult,
  withPairInCallOrder,
  withParallelTriple,
  withScratch,
  withSteps,
  withStoredCompact,
  withTwinCall,
} from "../harness/shared.ts";

// Nearly every test builds the conversation database and reads it, so the file runs under the store cap.
setDefaultTimeout(STORE_CAP);

/** The rule file the placement lays, when it lays one. */
const RULES = "# AGENTS.md\n\nAnswer in one short line.\n";

/** The skills the placement lays, name and description, one per line ending. */
const SKILLS: readonly (readonly [string, string])[] = [
  ["probe-skill", "A probe skill that says hello."],
  ["zeta-skill", "The last skill by name."],
];

/** Both line endings a SKILL.md may come with. */
const LINE_ENDS = ["\n", "\r\n"];

/** The two time slots, as the expectation masks them. */
const LOCAL_TIME = /The current local time is: [^.]+\./g;
const UTC_TIME = /timestamp=\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z/g;
// The instant the fixture profile's bodies stamp their `/compact` turn and restart notice with, which no derived
// text may carry: the derive stamps both with local midnight of the request's date, the turn in local time and the
// notice in UTC, so the expected UTC instant is read from the same local midnight under the test's own zone.
const FIXTURE_STAMP = "2026-12-27T10:00:00";
const REQUEST_DATE = "2026-02-03";
const REQUEST_MIDNIGHT_LOCAL = `${REQUEST_DATE}T00:00:00`;
const REQUEST_MIDNIGHT_UTC = `${new Date(2026, 1, 3).toISOString().slice(0, 19)}Z`;

/** The turn most tests take. */
const SAY_HELLO = { type: "user", text: "Say hello." } as const;

/** The built-in guide's line as a home at the filesystem root fills it, and as agy spells it. */
const GUIDE_AT_ROOT =
  "- antigravity-guide (//.gemini/antigravity-cli/builtin/skills/antigravity_guide/SKILL.md): An example built-in guide.";
const GUIDE_SPELLED =
  "- antigravity-guide (/.gemini/antigravity-cli/builtin/skills/antigravity_guide/SKILL.md): An example built-in guide.";

/** The probe's own skill line as a workspace at the filesystem root fills it. */
const PROBE_AT_ROOT =
  "- probe-skill (//.agents/skills/probe-skill/SKILL.md): A probe skill that says hello.";

function placementIn(dir: string, withRules: boolean): Placement {
  const home = join(dir, "home");
  const workspace = join(dir, "workspace");
  mkdirSync(home, { recursive: true });
  for (const [index, [name, description]] of SKILLS.entries()) {
    const skill = join(workspace, ".agents", "skills", name);
    const eol = LINE_ENDS[index % LINE_ENDS.length] as string;
    mkdirSync(skill, { recursive: true });
    writeFileSync(
      join(skill, "SKILL.md"),
      ["---", `name: "${name}"`, `description: ${description}`, "---", "", "Body.", ""].join(eol),
    );
  }
  if (withRules) writeFileSync(join(workspace, "AGENTS.md"), RULES);

  return placedAt(home, workspace);
}

// The placement paths and the two time slots become markers, so the expectation is a fixture.
function normalized(request: Request, placement: Placement): Request {
  const text = JSON.stringify(request)
    .replaceAll(placement.workspace, "{workspace}")
    .replaceAll(placement.home, "{home}")
    .replaceAll(LOCAL_TIME, "The current local time is: {time}.")
    .replaceAll(UTC_TIME, "timestamp={utc}");

  return JSON.parse(text) as Request;
}

// The fixture's generator rows name the gateway model `probe-model` while its steps keep agy's placeholder; the
// reader gives each step the configured name (`model-name`), so a derive with no --model asks the gateway for it,
// as the derive under --model does (the control): a placeholder asked for is refused by the provider.
test("the fixture conversation plus one user turn derives the expected request, under the configured name with or without --model", async () => {
  const fixture = profileFixture();
  // The authored request names the harness as the fixture profile does: the plug-in's verified version.
  const authored = (await Bun.file(join(FIXTURES, "request.json")).json()) as Request;
  const expected = { ...authored, harness: fixture.harness };
  const gateway = { model: "probe-model" };
  // The authored request's stamp spans are the zero-offset spelling's (`Z`), so the zone is pinned.
  await withVariable("TZ", "UTC", () =>
    withScratch(async (dir) => {
      const placement = placementIn(dir, true);
      const document = await readTrajectory(fixtureDb(dir));
      const { profile, values } = filledFor(fixture, document, placement, gateway);

      const request = deriveRequest(document, ownProfile(profile), SAY_HELLO, placement, values);
      const { tools, ...rest } = normalized(request, placement);

      expect(tools).toEqual(profile.tools);
      expect(rest).toEqual(expected);
      expect(request.model).toBe("probe-model");
      const unslotted = filledFor(fixture, document, placement);
      expect(unslotted.values.model).toBe("probe-model");
      expect(
        deriveRequest(
          document,
          ownProfile(unslotted.profile),
          SAY_HELLO,
          placement,
          unslotted.values,
        ),
      ).toEqual(request);

      // agy's cwd and home never end in a separator, so a placement spelled with them, filled and derived as the
      // CLI would, derives the same request.
      const slashed = {
        home: `${placement.home}/`,
        userHome: `${placement.userHome}/`,
        workspace: `${placement.workspace}/`,
        tree: `${placement.workspace}/`,
      };
      const slashedFill = filledFor(fixture, document, slashed, gateway);
      expect(
        deriveRequest(
          document,
          ownProfile(slashedFill.profile),
          SAY_HELLO,
          slashed,
          slashedFill.values,
        ),
      ).toEqual(request);
    }),
  );
});

// At the filesystem root a filled skill path opens with a double slash; the skills rebuild must still tell the
// placement's own line apart from a built-in one and spell the kept line from the root. The rebuild is pure, so it
// is exercised on the lines a root placement fills, the roots and the skills a placement would hand it, and no
// host path is read: the filesystem spies see the derive read a real placement first (the control) and nothing
// afterwards.
test("the skills rebuild at the filesystem root drops the placement's own line and spells a kept line from the root, reading no host path", async () => {
  const fixture = profileFixture();
  const reads = [spyOn(fs, "existsSync"), spyOn(fs, "readdirSync"), spyOn(fs, "readFileSync")];
  try {
    await withScratch(async (dir) => {
      const placement = placementIn(dir, true);
      const document = await readTrajectory(fixtureDb(dir));
      const { profile, values } = filledFor(fixture, document, placement);
      deriveRequest(document, ownProfile(profile), SAY_HELLO, placement, values);
    });
    expect(reads.some((spy) => spy.mock.calls.length > 0)).toBe(true);
    for (const spy of reads) spy.mockClear();

    const zeta = {
      name: "zeta-skill",
      path: "/.agents/skills/zeta-skill/SKILL.md",
      description: "A skill that sorts last by name.",
    };
    const atRootWorkspace = `<skills>\nAvailable skills:\n${GUIDE_SPELLED}\n${PROBE_AT_ROOT}\n</skills>\n`;
    expect(skillsSplice(atRootWorkspace, ["//.agents/skills"], [zeta], {})?.text).toBe(
      `${GUIDE_SPELLED}\n- zeta-skill (/.agents/skills/zeta-skill/SKILL.md): A skill that sorts last by name.\n`,
    );

    const atRootHome = `<skills>\nAvailable skills:\n${GUIDE_AT_ROOT}\n- probe-skill (/repo/example/.agents/skills/probe-skill/SKILL.md): A probe skill that says hello.\n</skills>\n`;
    expect(skillsSplice(atRootHome, ["/repo/example/.agents/skills"], [], {})?.text).toBe(
      `${GUIDE_SPELLED}\n`,
    );

    for (const spy of reads) expect(spy).toHaveBeenCalledTimes(0);
  } finally {
    for (const spy of reads) spy.mockRestore();
  }
});

test("the time slots are the local wall clock with the offset as RFC 3339 spells it, Z at a zero offset, and UTC seconds, as agy prints them", async () => {
  await withScratch(async (dir) => {
    const placement = placementIn(dir, true);
    const document = await readTrajectory(fixtureDb(dir));
    const { profile, values } = filledFor(profileFixture(), document, placement);
    const texts = (): string => {
      const request = deriveRequest(document, ownProfile(profile), SAY_HELLO, placement, values);

      return JSON.stringify(request.messages);
    };

    // Go's `Z07:00` spells a zero offset as `Z` (RFC 3339 allows `+00:00` too; agy prints `Z`) and a nonzero one
    // with its sign.
    await withVariable("TZ", "Asia/Tokyo", async () => {
      expect(texts()).toMatch(
        /The current local time is: \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+09:00\./,
      );
    });
    await withVariable("TZ", "UTC", async () => {
      expect(texts()).toMatch(/The current local time is: \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z\./);
      expect(texts()).not.toContain("+00:00");
      expect(texts()).toMatch(/timestamp=\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z sender=system/);
    });
  });
});

// agy keeps the store and the app data under HOME alone, so a harness home apart from the user home is no agy run.
test("a placement whose harness home is not its user home is refused by name before anything is derived; the one-directory placement derives", async () => {
  await withScratch(async (dir) => {
    const placement = placementIn(dir, true);
    const document = await readTrajectory(fixtureDb(dir));
    const { profile, values } = filledFor(profileFixture(), document, placement);
    const apart = { ...placement, userHome: join(dir, "other") };
    const spelled = { ...placement, userHome: `${placement.home}${sep}.${sep}` };

    expect(() => deriveRequest(document, ownProfile(profile), SAY_HELLO, apart, values)).toThrow(
      "the harness home must be the user home",
    );
    expect(deriveRequest(document, ownProfile(profile), SAY_HELLO, spelled, values)).toEqual(
      deriveRequest(document, ownProfile(profile), SAY_HELLO, placement, values),
    );
  });
});

test("a workspace without rule files gets no user_rules block, and an empty history gets the settings change and no restart notice", async () => {
  await withScratch(async (dir) => {
    const placement = placementIn(dir, false);
    const empty = emptyDocument();
    const { profile, values } = filledFor(profileFixture(), empty, placement);

    // A stepless document's model has no model step to ride, so the walk refuses it by name and the one drop
    // (requestFor, as the CLI's request and the build derive) asks under the slot's model, the document's own.
    const request = await requestFor(
      empty,
      profile,
      { type: "user", text: "Hello." },
      placement,
      values,
    );

    expect(request.model).toBe("example-model");
    expect(request.system?.[0]?.text).not.toContain("<user_rules>");
    expect(request.system?.[0]?.text).toContain("</skills>\n<cli_overrides>");
    expect(request.messages?.[0]?.parts[0]).toMatchObject({
      type: "text",
      text: expect.stringContaining("from None to example-model."),
    });
    expect(request.messages).toHaveLength(1);
  });
});

test("a trajectory naming no model, a document of no or two trajectories, and a compaction with no compaction body in the profile, refuse by name", async () => {
  await withScratch(async (dir) => {
    const placement = placementIn(dir, true);
    const document = await readTrajectory(fixtureDb(dir));
    const { profile, values } = filledFor(profileFixture(), document, placement);
    const [trajectory] = document.trajectory.trajectories;
    if (trajectory === undefined) throw new Error("the fixture has no trajectory");
    const withTrajectories = (list: readonly (typeof trajectory)[]): SessionDocument => ({
      ...document,
      trajectory: { ...document.trajectory, trajectories: [...list] },
    });
    const agent = omit(trajectory.trajectory.agent, ["model"]);
    const nameless = withTrajectories([
      {
        ...trajectory,
        trajectory: { ...trajectory.trajectory, agent },
        steps: trajectory.steps.map((step) => omit(step, ["model"])),
      },
    ]);
    const none = withTrajectories([]);
    const doubled = withTrajectories([trajectory, trajectory]);
    const uncompacted = { ...profile, request: { ...profile.request, compact: null } };
    const turn = { type: "user", text: "Hi." } as const;

    expect(() => deriveRequest(nameless, ownProfile(profile), turn, placement, {})).toThrow(
      "names no model",
    );
    // A meta-only document is unwritable the way every plug-in says it, with the model given so modelOf is not
    // what finds out: the shared class, so the CLI exits 1 as it does for the other harnesses, not 2.
    const [noTrajectory] = attempt(() =>
      deriveRequest(none, ownProfile(profile), turn, placement, values),
    );
    expect(noTrajectory).toBeInstanceOf(UnwritableDocumentError);
    expect(noTrajectory).toMatchObject({ harness: undefined, path: undefined });
    // A second trajectory, the same record listed twice included, is the walk's to refuse by its path
    // (ONE_CONVERSATION), the derive admitting the document as the writer does.
    const [twoTrajectories] = attempt(() =>
      deriveRequest(doubled, ownProfile(profile), turn, placement, values),
    );
    expect(twoTrajectories).toBeInstanceOf(UnsupportedFieldsError);
    expect((twoTrajectories as UnsupportedFieldsError).paths).toEqual(["trajectories[1]"]);
    expect(() =>
      deriveRequest(document, ownProfile(uncompacted), { type: "compact" }, placement, values),
    ).toThrow("no compaction request");
  });
});

// The index of each message whose text carries a settings change block, and of the message carrying `text`.
function placesOf(request: Request, text: string): { blocks: number[]; turn: number } {
  const texts = (request.messages ?? []).map((message) =>
    message.parts.flatMap((part) => (part.type === "text" ? [part.text] : [])).join(""),
  );

  return {
    blocks: texts.flatMap((body, index) =>
      body.includes("<USER_SETTINGS_CHANGE>") ? [index] : [],
    ),
    turn: texts.findIndex((body) => body.includes(text)),
  };
}

/** The settings-change blocks of a request's user messages, each as `from -> to`. */
function settingsChanges(request: Request): string[] {
  return (request.messages ?? []).flatMap((message) =>
    message.parts.flatMap((part) => {
      const match = part.type === "text" ? /from (.*?) to (.*?)\. No need/.exec(part.text) : null;

      return match === null ? [] : [`${match[1]} -> ${match[2]}`];
    }),
  );
}

// One trajectory file goes to every harness: a document naming its model on `agent.model` alone, as the other
// harnesses' readers write it, derives under that name's profile, and under `--model` another. agy 1.6.5 announces
// the model on the historical first user message alone for a conversation written from elsewhere, nothing on the
// new turn (GAPS `model-switch`, the fenced measurement at that version); the recorded name stays on the written
// model steps as history (write.test.ts).
test("a document naming its model on agent.model alone derives under that name, and under --model another, announced on the historical first user message and not on the new turn", async () => {
  const fixture = profileFixture();
  const given = fromAtifFixture("text-turn.atif.jsonl");
  const document = {
    ...given,
    trajectory: expectOnePass(unsupportedFields, given.trajectory, "text-turn").reduced,
  };
  const turn = { type: "user", text: "Say the word ready." } as const;
  expect(modelOf(document.trajectory)).toBe("example-model");
  await withScratch(async (dir) => {
    const placement = placementIn(dir, false);
    const recorded = filledFor(fixture, document, placement);
    const other = filledFor(fixture, document, placement, { model: "other-model" });

    const underRecorded = deriveRequest(
      document,
      ownProfile(recorded.profile),
      turn,
      placement,
      recorded.values,
    );
    const underOther = deriveRequest(
      document,
      ownProfile(other.profile),
      turn,
      placement,
      other.values,
    );

    expect([recorded.values.model, underRecorded.model]).toEqual([
      "example-model",
      "example-model",
    ]);
    expect(settingsChanges(underRecorded)).toEqual(["None -> example-model"]);
    expect([other.values.model, underOther.model]).toEqual(["other-model", "other-model"]);
    expect(settingsChanges(underOther)).toEqual(["None -> other-model"]);
    const historical = placesOf(underOther, "Say hello.");
    const places = placesOf(underOther, turn.text);
    expect(historical.turn).toBeGreaterThanOrEqual(0);
    expect(places.turn).toBeGreaterThan(historical.turn);
    expect(places.blocks).toEqual([historical.turn]);
  });
});

test("the caller's model and date slots win over the trajectory's model and today", async () => {
  const fixture = profileFixture();
  await withScratch(async (dir) => {
    const placement = placementIn(dir, true);
    const document = await readTrajectory(fixtureDb(dir));
    const fixed = filledFor(fixture, document, placement, {
      model: "slot-model",
      date: "2030-05-06",
    });

    const request = deriveRequest(
      document,
      ownProfile(fixed.profile),
      SAY_HELLO,
      placement,
      fixed.values,
    );
    const newTurn = request.messages?.at(-2)?.parts[0];

    expect(request.model).toBe("slot-model");
    expect(newTurn).toMatchObject({
      type: "text",
      text: expect.stringContaining("The current local time is: 2030-05-06T"),
    });
    // A day in a year under 100 is a calendar day too (the Date constructor would read it as 1900 to 1999), and the
    // year prints as it is, 0000 included (the era year would print 0001).
    for (const date of ["0050-01-01", "0000-02-29"]) {
      const early = filledFor(fixture, document, placement, { date });
      expect(
        deriveRequest(
          document,
          ownProfile(early.profile),
          SAY_HELLO,
          placement,
          early.values,
        ).messages?.at(-2)?.parts[0],
      ).toMatchObject({
        type: "text",
        text: expect.stringContaining(`The current local time is: ${date}T00:00:00`),
      });
    }
    // A calendar day a zone skipped whole has no midnight there: Pacific/Apia had no 2011-12-30.
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    process.env.TZ = "Pacific/Apia";
    try {
      const skipped = filledFor(fixture, document, placement, { date: "2011-12-30" });
      expect(() =>
        deriveRequest(document, ownProfile(skipped.profile), SAY_HELLO, placement, skipped.values),
      ).toThrow("not a calendar date");
      for (const date of ["2011-12-29", "2011-12-31"]) {
        const around = filledFor(fixture, document, placement, { date });
        expect(
          deriveRequest(
            document,
            ownProfile(around.profile),
            SAY_HELLO,
            placement,
            around.values,
          ).messages?.at(-2)?.parts[0],
        ).toMatchObject({
          type: "text",
          text: expect.stringContaining(`The current local time is: ${date}T00:00:00`),
        });
      }
      // The restart notice stamps the instant in UTC within the years the store spells: the day whose midnight in
      // Tokyo (local mean time, 9:18:59 ahead, in the year 0000) lies in the year before is refused by name, and
      // the next day stamps.
      process.env.TZ = "Asia/Tokyo";
      const before = filledFor(fixture, document, placement, { date: "0000-01-01" });
      expect(() =>
        deriveRequest(document, ownProfile(before.profile), SAY_HELLO, placement, before.values),
      ).toThrow("outside the years 0000 to 9999");
      const first = filledFor(fixture, document, placement, { date: "0000-01-02" });
      expect(
        deriveRequest(
          document,
          ownProfile(first.profile),
          SAY_HELLO,
          placement,
          first.values,
        ).messages?.at(-1)?.parts[0],
      ).toMatchObject({ text: expect.stringContaining("timestamp=0000-01-01T14:41:01Z") });
    } finally {
      process.env.TZ = zone;
    }

    // A one-digit field is no date of the slot's form; outside the form the platform's parser is the engine's own.
    for (const [date, refusal] of [
      ["May 6", "not YYYY-MM-DD"],
      ["2026-1-2", "not YYYY-MM-DD"],
      ["2030-02-30", "not a calendar date"],
    ] as const) {
      const { profile, values } = filledFor(fixture, document, placement, { date });
      expect(() =>
        deriveRequest(
          document,
          ownProfile(profile),
          { type: "user", text: "Hi." },
          placement,
          values,
        ),
      ).toThrow(refusal);
    }
  });
});

// The settings-change block is the profile's, not the derive's words: the first turn's framing stores agy's
// sentence with the name agy printed where it prints it (`wrapping` under settled), marked where it was the asked
// string, so the fill writes the asked model there, and kept as measured where it was a label; the derive reads
// that name, compares it with the rows' configured names and rewrites the pair for every change. The control is
// the fixture's own sentence (the first test); a sentence planted into the framing reaches every block the derive
// renders.
test(
  [
    "the settings change is rendered from the profile's first-turn block, its name the block's, bounded by the",
    "marker where the build marked it, and the from and to names rewritten in it; a framing without the block, or",
    "whose block names no change from None or no model, refuses by name",
  ].join(" "),
  async () => {
    const fixture = profileFixture();
    const path = ["wrapping", "first_turn", "text", "suffix"];
    const suffix = fixture.wrapping.first_turn.text.suffix;
    const withSuffix = (text: string): Profile => setInUnsafe(fixture, path, text) as Profile;
    const reworded = withSuffix(
      suffix.replace(
        "No need to comment on this change if the user doesn't ask about it.",
        "Probe sentence.",
      ),
    );
    const block = (from: string, to: string): string =>
      `\n<USER_SETTINGS_CHANGE>\nThe user changed setting \`Model Selection\` from ${from} to ${to}. Probe sentence. If reporting what model you are, please use a human readable name instead of the exact string.\n</USER_SETTINGS_CHANGE>`;
    await withScratch(async (dir) => {
      const placement = placementIn(dir, false);
      const document = await readTrajectory(fixtureDb(dir));
      const blocks = (subject: Profile, model?: string): string[] => {
        const { profile, values } = filledFor(subject, document, placement, { model });
        const request = deriveRequest(document, ownProfile(profile), SAY_HELLO, placement, values);

        return (request.messages ?? []).flatMap((message) =>
          message.parts.flatMap((part) => {
            const at = part.type === "text" ? part.text.indexOf("\n<USER_SETTINGS_CHANGE>") : -1;

            return part.type === "text" && at !== -1 ? [part.text.slice(at)] : [];
          }),
        );
      };

      // The fixture's two user steps print their change from None (`messages`); the new turn under the current
      // model prints none, under another string asked on this profile the emptied pair, the block filled with it.
      expect(blocks(reworded)).toEqual([
        block("None", "probe-model"),
        block("None", "probe-model"),
      ]);
      expect(blocks(reworded, "gemini-4-neon")).toEqual([
        block("None", ""),
        block("None", ""),
        block("", "gemini-4-neon"),
      ]);
      // A block the build measured with another name (a label, say) names the current model by it, whatever the
      // asked string; the rows name the probe model, so the steps print the emptied pair.
      const labeled = reworded.wrapping.first_turn.text.suffix.replace(
        "{model}",
        "Gemini 4 Neon (High)",
      );
      expect(blocks(withSuffix(labeled))).toEqual([
        block("None", ""),
        block("None", ""),
        block("", "Gemini 4 Neon (High)"),
      ]);
      // The marker bounds the name where the build marked it: an asked string spelling the sentence's stop reads
      // whole, so the steps' emptied pairs carry none of it (a stop search would leave `. Chat` in every tail).
      expect(blocks(reworded, "Acme Inc. Chat")).toEqual([
        block("None", ""),
        block("None", ""),
        block("", "Acme Inc. Chat"),
      ]);
      expect(() => blocks(withSuffix("\n</USER_REQUEST>"))).toThrow(
        "no <USER_SETTINGS_CHANGE> block",
      );
      expect(() =>
        blocks(withSuffix(suffix.replace("from None to {model}", "from {model} to {model}"))),
      ).toThrow("names no change from None");
      expect(() =>
        blocks(withSuffix(suffix.replace("from None to {model}", "from None to "))),
      ).toThrow("names no model after from None to");
    });
  },
);

// Measured on 1.6.5 in the fence (`model-labels`): agy prints the configured name in the settings block, a label
// where the catalog gives the id one, else the string. The site is the one place a request names the model in
// prose, so the build marks it where it printed the asked string, and a label it printed there is no site of the
// id: the profile keeps it as measured and the derive reads it from the block.
test("the model is marked at the settings change where agy printed the asked string, as {model}, and in the body; a label printed there stays as measured; the fill writes the asked model at the marker", () => {
  const sentence = (name: string): string =>
    `The user changed setting \`Model Selection\` from None to ${name}. No need to comment`;
  const render = rendererOf(harness);

  // The id spelled bare in prose is no site: the body's `model` leaf is, which markLive reads by its path.
  expect(
    findSlots(`${sentence("probe-model")} model probe-model`, { model: "probe-model" }, render),
  ).toEqual({ text: `${sentence("{model}")} model probe-model`, slots: ["model"] });
  expect(
    markLive(
      { query: "", headers: {}, body: { model: "probe-model" } },
      { model: "probe-model" },
      render,
      ["turn"],
    ),
  ).toEqual({ query: "", headers: {}, body: { model: "{model}" } });
  expect(findSlots(sentence("Gemini 4 Neon (High)"), { model: "gemini-4-neon" }, render)).toEqual({
    text: sentence("Gemini 4 Neon (High)"),
    slots: [],
  });
  expect(
    fillSlots(
      { text: sentence("{model}"), slots: ["model"] },
      { model: "gemini-4-carbon" },
      render,
    ),
  ).toBe(sentence("gemini-4-carbon"));
});

// Measured by the 1.6.6 builds (GAPS `os`, `request-head`): the `user-agent` header spells the platform as
// `os_type=linux`, agy's own word, beside the two prompt labels. The site is held to that header leaf, so the same
// text in a prompt is prose; the derive fills the header back from the slot. The header is the turn's and the
// compaction's alike, as the builds captured it.
test("the os slot is marked in the user-agent header's os_type beside its two prompt labels, filled back there, and the same text in a prompt stays prose", () => {
  const render = rendererOf(harness);
  const agent = (platform: string): string =>
    `antigravity/cli/1.6.6 (aidev_client; os_type=${platform}; arch=amd64; cl=1054886655; auth_method=gateway)`;
  const head = (agent: string) => ({ query: "", headers: { "user-agent": agent }, body: {} });

  expect(markLive(head(agent("linux")), { os: "linux" }, render, ["turn"])).toEqual(
    head(agent("{os}")),
  );
  expect(markLive(head(agent("linux")), { os: "linux" }, render, ["compact"])).toEqual(
    head(agent("{os}")),
  );
  expect(fillSlots({ text: agent("{os}"), slots: ["os"] }, { os: "linux" }, render)).toBe(
    agent("linux"),
  );
  expect(
    findSlots("os_type=linux. The USER's OS version is linux", { os: "linux" }, render),
  ).toEqual({
    text: "os_type=linux. The USER's OS version is {os}",
    slots: ["os"],
  });
});

test("the git slot is not declared: agy writes no git state, so the word false a tool description spells (Leave false (the default)) stays prose and the build marks no git slot; the control with every slot marks it", () => {
  const text = "Whether to wait for the command. Leave false (the default) unless the user asks.";
  const values = { git: "false", cwd: "/tmp/probe/work" };

  expect(findSlots(text, values, rendererOf(harness))).toEqual({ text, slots: [] });
  expect(findSlots(text, values)).toEqual({
    text: "Whether to wait for the command. Leave {git} (the default) unless the user asks.",
    slots: ["git"],
  });
});

// Measured on 1.6.5 in the fence: a DONE result step holding no result replays as `{"output":""}`; the writer writes
// such a step for an action that ran (its times kept) without an output, so the derive answers the call so.
test("an action that ran without an output derives its call with an empty output result, as the writer writes a result step without one", async () => {
  await withScratch(async (dir) => {
    const placement = placementIn(dir, true);
    const document = await readTrajectory(fixtureDb(dir));
    const edited = withSteps(document, (steps) => {
      const planner = steps[1];
      const [action] = planner?.actions ?? [];
      if (planner === undefined || action === undefined)
        throw new Error("the fixture changed shape");

      const pending = omit(action, ["output"]);
      steps[1] = { ...planner, actions: [pending] };

      return steps;
    });
    const { profile, values } = filledFor(profileFixture(), edited, placement);

    const request = deriveRequest(
      edited,
      ownProfile(profile),
      { type: "user", text: "Go on." },
      placement,
      values,
    );
    const kinds = (request.messages ?? []).map((message) => message.parts[0]?.type);

    expect(kinds.slice(0, 4)).toEqual(["text", "text", "tool_result", "text"]);
    expect(request.messages?.[2]?.parts[0]).toEqual({
      type: "tool_result",
      call_id: "call_1",
      parts: [{ type: "text", text: '{"output":""}' }],
    });
  });
});

test("a replayed call's result message follows its stored status (GAPS unanswered-call), its body spelled as Go marshals it with the HTML characters escaped (GAPS messages)", async () => {
  const fixture = readFixture(CONVERSATION);
  const shaped = (
    status: string,
    generic: StepPayload["generic"],
    error?: StepPayload["error"],
  ): Conversation =>
    updateInUnsafe(fixture, ["steps", 2, "payload"], (payload: StepPayload) => ({
      ...payload,
      status,
      generic: { args: payload.generic?.args, ...generic },
      ...(error === undefined ? {} : { error }),
    })) as Conversation;
  const message = (text: string) => ({
    type: "tool_result" as const,
    call_id: "call_1",
    parts: [{ type: "text" as const, text }],
  });
  const canceled = message('{"error":"Tool execution was canceled"}');
  const cases = [
    { name: "canceled", status: "CORTEX_STEP_STATUS_CANCELED", expected: canceled },
    {
      name: "canceled with its termination text",
      status: "CORTEX_STEP_STATUS_CANCELED",
      generic: { result: { result: "Command was terminated by signal or canceled." } },
      expected: canceled,
    },
    { name: "running", status: "CORTEX_STEP_STATUS_RUNNING", expected: canceled },
    {
      name: "running with the text so far",
      status: "CORTEX_STEP_STATUS_RUNNING",
      generic: { result: { result: "partial output so far" } },
      expected: canceled,
    },
    { name: "done", status: "CORTEX_STEP_STATUS_DONE", expected: message('{"output":""}') },
    {
      name: "error with a short and a full text",
      status: "CORTEX_STEP_STATUS_ERROR",
      error: {
        short_error: "short: refused",
        full_error: "full: refused by the check",
        error_code: 7,
      },
      expected: message('{"error":"Encountered error in tool execution: short: refused"}'),
    },
    {
      name: "error with a full text alone",
      status: "CORTEX_STEP_STATUS_ERROR",
      error: { full_error: "full: refused by the check", error_code: 7 },
      expected: message('{"error":"Encountered error in tool execution: "}'),
    },
    {
      name: "error with the HTML characters and the line separators",
      status: "CORTEX_STEP_STATUS_ERROR",
      error: {
        short_error: '<x> & y\u2028z\u2029 "q" \\',
        full_error: '<x> & y\u2028z\u2029 "q" \\',
        error_code: 7,
      },
      expected: message(
        '{"error":"Encountered error in tool execution: \\u003cx\\u003e \\u0026 y\\u2028z\\u2029 \\"q\\" \\\\"}',
      ),
    },
    {
      name: "done output with the HTML characters",
      status: "CORTEX_STEP_STATUS_DONE",
      generic: { result: { result: "<alpha> & beta > gamma" } },
      expected: message('{"output":"\\u003calpha\\u003e \\u0026 beta \\u003e gamma"}'),
    },
  ];
  await withScratch(async (dir) => {
    const placement = placementIn(dir, false);
    const fixtureProfile = profileFixture();
    const derived = async (conversation: Conversation, name: string) => {
      const path = join(dir, `${name.replaceAll(" ", "-")}.db`);
      writeConversation(path, conversation);
      const document = await readTrajectory(path);
      const { profile, values } = filledFor(fixtureProfile, document, placement);
      const messages =
        deriveRequest(document, ownProfile(profile), SAY_HELLO, placement, values).messages ?? [];

      return {
        name,
        kinds: messages.slice(0, 3).map((entry) => entry.parts.map((part) => part.type)),
        result: messages[2]?.parts[0],
      };
    };

    for (const { name, status, generic, error, expected } of cases) {
      expect(await derived(shaped(status, generic ?? {}, error), name)).toEqual({
        name,
        kinds: [["text"], ["text", "tool_call"], ["tool_result"]],
        result: expected,
      });
    }
    // The control: the fixture's answered call replays its output.
    expect((await derived(fixture, "answered")).result).toEqual(
      message('{"output":"Showing lines 1-1 of 1\\nalpha line"}'),
    );
  });
});

// Measured on 1.6.5: agy stores and replays a call's arguments as Go marshals the parsed object, keys in UTF-8
// byte order at every level (`"10"` before `"2"`, where JavaScript enumerates `"2"` before `"10"`; U+FF5E before
// U+1F600, where UTF-16 orders U+1F600 before U+FF5E), compact, `&`, `<`, `>`, U+2028 and U+2029 as `\u` escapes
// (a hand-authored text with nested unsorted keys and the five characters came back so, and a text agy itself
// stored replays byte for byte); Go's decoder reads a lone surrogate as U+FFFD, in a nested key as in a value (the
// walk admits one there alone). And agy sent the assistant message of a call with no result step without the call.
test("a call's arguments spell as Go marshals them, keys in UTF-8 byte order at every level, the HTML characters escaped and a lone surrogate replaced, and a call the store holds no result step for is not sent", async () => {
  await withScratch(async (dir) => {
    const placement = placementIn(dir, true);
    const document = await readTrajectory(fixtureDb(dir));
    const edited = withSteps(document, (steps) => {
      const reading = steps[1];
      const failing = steps[2];
      const [read] = reading?.actions ?? [];
      const [missing] = failing?.actions ?? [];
      if (
        reading === undefined ||
        failing === undefined ||
        read === undefined ||
        missing === undefined
      ) {
        throw new Error("the fixture changed shape");
      }

      const bare = omit(missing, ["errored", "error", "start_time", "extensions"]);
      steps[1] = {
        ...reading,
        actions: [
          {
            ...read,
            arguments: {
              path: "notes.txt & more",
              old: {
                z: 1,
                a: "<beta>",
                rows: { "10": "a", "2": "b" },
                deep: { "\ud800": "a\ud800" },
              },
              new: "beta\ngamma\u2028\u2029",
              "\uff5e": "wide",
              "\u{1f600}": "emoji",
            },
          },
        ],
      };
      steps[2] = { ...failing, actions: [bare] };
      const pairAt = steps.findIndex((step) => (step.actions ?? []).length === 2);
      const pair = steps[pairAt];
      const [pairFirst, pairSecond] = pair?.actions ?? [];
      if (pair === undefined || pairFirst === undefined || pairSecond === undefined) {
        throw new Error("the fixture changed shape");
      }
      steps[pairAt] = {
        ...pair,
        actions: [pairFirst, { ...pairSecond, arguments: { ...pairSecond.arguments, Start: 1 } }],
      };

      return steps;
    });
    const { profile, values } = filledFor(profileFixture(), edited, placement);

    const request = deriveRequest(
      edited,
      ownProfile(profile),
      { type: "user", text: "Go on." },
      placement,
      values,
    );
    const kinds = (request.messages ?? []).map((message) => message.parts.map((part) => part.type));
    const results = (request.messages ?? [])
      .flatMap((message) => message.parts)
      .flatMap((part) => (part.type === "tool_result" ? [part.call_id] : []));

    const spelled = (openaiChat.render(request).messages as JsonObject[])
      .flatMap((message) => (message.tool_calls as JsonObject[] | undefined) ?? [])
      .map((entry) => (entry.function as JsonObject).arguments);
    expect(spelled[0]).toBe(
      '{"new":"beta\\ngamma\\u2028\\u2029","old":{"a":"\\u003cbeta\\u003e","deep":{"\ufffd":"a\ufffd"},"rows":{"10":"a","2":"b"},"z":1},"path":"notes.txt \\u0026 more","\uff5e":"wide","\u{1f600}":"emoji"}',
    );
    // The control: an already ordered object with none of the five characters spells as JSON.stringify does.
    expect(spelled.at(-1)).toBe('{"Path":"/home/user/project/AGENTS.md","Start":1}');
    expect(kinds[3]).toEqual(["text"]);
    expect(results).toEqual(["call_1", "call_5", "call_6"]);
    expect(request.messages?.[3]?.origin).toEqual({ from: "step", step: 3 });
  });
});

// Measured on 1.6.5: under the bound a compaction request carries the whole history; past it the first user message
// goes, a tool-calling assistant message left first gets the compaction body's `Continue` before it, and a plain
// turn is agy's own compaction first, the turn's text where `/compact` would stand.
test("a compaction turn under the context bound sends the whole history, the /compact turn, the notice, and agy's summary instruction", async () => {
  await withScratch(async (dir) => {
    const placement = placementIn(dir, true);
    const document = await readTrajectory(fixtureDb(dir));
    const { profile, values } = filledFor(profileFixture(), document, placement, {
      date: REQUEST_DATE,
    });

    const request = deriveRequest(
      document,
      ownProfile(profile),
      { type: "compact" },
      placement,
      values,
    );
    const texts = (request.messages ?? []).map((message) => message.parts[0]);

    expect(texts[0]).toMatchObject({
      type: "text",
      text: expect.stringContaining(
        "<USER_REQUEST>\nRead notes.txt, then the missing one.\n</USER_REQUEST>",
      ),
    });
    expect(texts[1]).toMatchObject({ type: "text", text: "Reading it." });
    expect(texts.at(-3)).toMatchObject({
      type: "text",
      text: expect.stringContaining("<USER_REQUEST>\n/compact\n</USER_REQUEST>"),
    });
    expect(texts.at(-2)).toMatchObject({
      type: "text",
      text: expect.stringContaining("<SYSTEM_MESSAGE>"),
    });
    expect(texts.at(-1)).toMatchObject({
      type: "text",
      text: expect.stringContaining("ON-DEMAND COMPACTION:"),
    });
    // The `/compact` turn and the notice are the derive's own, stamped with the request's date, never the fixture
    // body's, whose stamps would be stale.
    expect(texts.slice(-3, -1)).not.toContainEqual(
      expect.objectContaining({ text: expect.stringContaining(FIXTURE_STAMP) }),
    );
    expect(texts.at(-3)).toMatchObject({
      text: expect.stringContaining(`The current local time is: ${REQUEST_MIDNIGHT_LOCAL}`),
    });
    expect(texts.at(-2)).toMatchObject({
      text: expect.stringContaining(`timestamp=${REQUEST_MIDNIGHT_UTC} `),
    });
    // Under the bound the history's first message is the first user step's own; the notice and the instruction
    // close the turn, each naming its kind.
    const origins = (request.messages ?? []).map((message) => message.origin);
    expect(origins[0]).toEqual({ from: "step", step: 1 });
    expect(origins.slice(-2)).toEqual([
      { from: "injected", kind: "resume-notice" },
      { from: "injected", kind: "compaction-instruction" },
    ]);
  });
});

// agy measures its context by the usage it recorded itself (the last gen_metadata row's), never by a written step's
// metrics: a seeded document with 50,000 written tokens moved nothing live, a live reply reporting 50,000 trimmed.
// The measure is the reply's prompt and completion together, the prompt as the gateway counted it, cache reads
// included (measured on 1.6.5 and 1.6.6: 27,090 kept, 27,091 dropped; the fixture's rows report 40 output tokens).
function withLastUsage(
  fixture: Conversation,
  inputTokens: number,
  beside: Readonly<Record<string, string>> = {},
): Conversation {
  const rows = fixture.tables.gen_metadata;
  if (rows.at(-1)?.data === undefined) throw new Error("the fixture has no generator row");

  return updateInUnsafe(
    fixture,
    ["tables", "gen_metadata", rows.length - 1],
    (last: Conversation["tables"]["gen_metadata"][number]) => {
      const decoded = GENERATOR_METADATA.decode(Buffer.from(last.data as string, "base64"));
      const usage = {
        ...(decoded.chat_model?.usage ?? {}),
        input_tokens: String(inputTokens),
        ...beside,
      };
      const bytes = GENERATOR_METADATA.encode(setInUnsafe(decoded, ["chat_model", "usage"], usage));

      return { ...last, data: blobToBase64(bytes), size: bytes.length };
    },
  ) as Conversation;
}

test("past the context bound the first user message goes, Continue stands before a tool-calling assistant message, and a plain turn derives as agy's own compaction", async () => {
  const fixture = readFixture(CONVERSATION);
  const profileFixtureValue = profileFixture();
  await withScratch(async (dir) => {
    const placement = placementIn(dir, true);
    const derive = async (
      conversation: Conversation,
      name: string,
      turn: Parameters<typeof deriveRequest>[2],
    ) => {
      const path = join(dir, `${name}.db`);
      writeConversation(path, conversation);
      const document = await readTrajectory(path);
      const { profile, values } = filledFor(profileFixtureValue, document, placement);

      return (
        deriveRequest(document, ownProfile(profile), turn, placement, values).messages ?? []
      ).map((message) => message.parts[0]);
    };

    // The fixture's first assistant message carries a tool call, so Continue stands in for the dropped request.
    const compactPast = await derive(withLastUsage(fixture, 27_051), "past", { type: "compact" });
    expect(compactPast[0]).toMatchObject({ type: "text", text: "Continue" });
    expect(compactPast[1]).toMatchObject({ type: "text", text: "Reading it." });
    const compactAt = await derive(withLastUsage(fixture, 27_050), "at", { type: "compact" });
    expect(compactAt[0]).toMatchObject({
      type: "text",
      text: expect.stringContaining("<USER_REQUEST>\nRead notes.txt"),
    });

    const turnPast = await derive(withLastUsage(fixture, 27_051), "turn-past", SAY_HELLO);
    expect(turnPast[0]).toMatchObject({ type: "text", text: "Continue" });
    expect(turnPast.at(-3)).toMatchObject({
      type: "text",
      text: expect.stringContaining("<USER_REQUEST>\nSay hello.\n</USER_REQUEST>"),
    });
    expect(turnPast.at(-1)).toMatchObject({
      type: "text",
      text: expect.stringContaining("ON-DEMAND COMPACTION:"),
    });
    const turnAt = await derive(withLastUsage(fixture, 27_050), "turn-at", SAY_HELLO);
    expect(turnAt.at(-1)).toMatchObject({ text: expect.stringContaining("<SYSTEM_MESSAGE>") });

    // The completion and the cache reads count with the input: 27,000 and 91 out, or 26,751 with 300 cached and 40
    // out, both total 27,091 and trim, where the input alone sits under the bound; 26,750 cached totals 27,090.
    const heavyOutput = await derive(
      withLastUsage(fixture, 27_000, { output_tokens: "91" }),
      "heavy-output",
      { type: "compact" },
    );
    expect(heavyOutput[0]).toMatchObject({ type: "text", text: "Continue" });
    const cached = await derive(
      withLastUsage(fixture, 26_751, { cache_read_tokens: "300" }),
      "cached",
      { type: "compact" },
    );
    expect(cached[0]).toMatchObject({ type: "text", text: "Continue" });
    const cachedAt = await derive(
      withLastUsage(fixture, 26_750, { cache_read_tokens: "300" }),
      "cached-at",
      { type: "compact" },
    );
    expect(cachedAt[0]).toMatchObject({
      type: "text",
      text: expect.stringContaining("<USER_REQUEST>\nRead notes.txt"),
    });

    // A text-only assistant message left first stands as it is: the fixture less its calls.
    const textOnly: Conversation = {
      ...withLastUsage(fixture, 27_051),
      steps: fixture.steps
        .filter(
          (step) =>
            step.payload.type !== "CORTEX_STEP_TYPE_GENERIC" &&
            (step.payload.planner_response?.tool_calls ?? []).length === 0,
        )
        .map((step, idx) => ({ ...step, columns: { ...step.columns, idx } })),
    };
    const bare = await derive(textOnly, "bare", { type: "compact" });
    expect(bare[0]).toMatchObject({ type: "text", text: expect.not.stringContaining("Continue") });
    expect(bare[0]).toMatchObject({
      type: "text",
      text: expect.stringMatching(/^(?!<USER_REQUEST>)/),
    });

    // A checkpoint after the heavy reply resets the measure to its own call's usage, the prompt with its cache reads
    // and the completion (the file's input covers the cache reads): at the bound, no trim, no compaction.
    const heavy = withLastUsage(fixture, 95_000);
    // A checkpoint after the conversation's last step, its summary call's usage as given.
    const checkpointAfter = (
      conversation: Conversation,
      usage: Readonly<Record<string, string>>,
    ): Conversation => ({
      ...conversation,
      steps: [
        ...conversation.steps,
        {
          columns: { idx: conversation.steps.length, step_format: 0, has_subtrajectory: 0 },
          payload: {
            type: "CORTEX_STEP_TYPE_CHECKPOINT",
            status: "CORTEX_STEP_STATUS_DONE",
            metadata: {
              source: "CORTEX_STEP_SOURCE_SYSTEM",
              model_usage: { model: "MODEL_PLACEHOLDER_M341", ...usage },
            },
            checkpoint: {
              session_summary: "<summary>Nothing is left.</summary>",
              included_step_index_end: conversation.steps.length,
            },
          },
        },
      ],
    });
    const checkpointedAt = (inputTokens: string): Conversation =>
      checkpointAfter(heavy, {
        input_tokens: inputTokens,
        output_tokens: "40",
        cache_read_tokens: "100",
      });
    const afterCheckpoint = await derive(checkpointedAt("26950"), "checkpointed", SAY_HELLO);
    expect(afterCheckpoint[0]).toMatchObject({
      type: "text",
      text: expect.stringMatching(/^<CONTEXT_SUMMARY>\n/),
    });
    expect(afterCheckpoint.at(-1)).toMatchObject({
      text: expect.stringContaining("<SYSTEM_MESSAGE>"),
    });
    expect(JSON.stringify(afterCheckpoint)).not.toContain("ON-DEMAND COMPACTION");

    // The same checkpoint one token past the bound compacts, so the measure is agy's count and not a zero.
    const afterCheckpointPast = await derive(
      checkpointedAt("26951"),
      "checkpointed-past",
      SAY_HELLO,
    );
    expect(JSON.stringify(afterCheckpointPast)).toContain("ON-DEMAND COMPACTION");

    // A checkpoint whose usage reports a completion alone counts too: 27,091 output tokens over a light history
    // compact, 27,090 do not (agy's wire drops a zero input).
    const light = withLastUsage(fixture, 1200);
    const outputOnly = (outputTokens: string): Conversation =>
      checkpointAfter(light, { output_tokens: outputTokens });
    expect(
      JSON.stringify(await derive(outputOnly("27091"), "output-only-past", SAY_HELLO)),
    ).toContain("ON-DEMAND COMPACTION");
    expect(
      JSON.stringify(await derive(outputOnly("27090"), "output-only-at", SAY_HELLO)),
    ).not.toContain("ON-DEMAND COMPACTION");
  });
});

// Measured on 1.6.5 and 1.6.6: a workspace `antigravity-guide` and a config `swarm_pane` were listed in the
// built-ins' place, under the placement's path; the rebuild listed both lines.
test("a placement skill named like a built-in one replaces the built-in's line", () => {
  const builtIn =
    "- antigravity-guide (/home/example/.gemini/antigravity-cli/builtin/skills/antigravity_guide/SKILL.md): An example built-in guide.";
  const ours = {
    name: "antigravity-guide",
    path: "/repo/example/.agents/skills/antigravity-guide/SKILL.md",
    description: "The workspace's own guide.",
  };

  expect(
    skillsSplice(
      `<skills>\nAvailable skills:\n${builtIn}\n</skills>\n`,
      ["/repo/example/.agents/skills"],
      [ours],
      {},
    )?.text,
  ).toBe(
    "- antigravity-guide (/repo/example/.agents/skills/antigravity-guide/SKILL.md): The workspace's own guide.\n",
  );
});

// Measured on 1.6.5: /compact on a seeded document agy had generated no step in went as a plain turn (a user step
// `/compact`, the notice, a reply; no checkpoint), and only after one live reply did /compact compact.
test("a compaction turn on a document agy generated no step in derives as a plain turn, the notice last and no summary instruction", async () => {
  const fixture = readFixture(CONVERSATION);
  await withScratch(async (dir) => {
    const placement = placementIn(dir, true);
    const path = join(dir, "ungenerated.db");
    writeConversation(path, { ...fixture, tables: { ...fixture.tables, gen_metadata: [] } });
    const document = await readTrajectory(path);
    const { profile, values } = filledFor(profileFixture(), document, placement);

    const texts = (
      deriveRequest(document, ownProfile(profile), { type: "compact" }, placement, values)
        .messages ?? []
    ).map((message) => message.parts[0]);

    expect(texts.at(-2)).toMatchObject({
      type: "text",
      text: expect.stringContaining("<USER_REQUEST>\n/compact\n</USER_REQUEST>"),
    });
    expect(texts.at(-1)).toMatchObject({
      type: "text",
      text: expect.stringContaining("<SYSTEM_MESSAGE>"),
    });
    expect(JSON.stringify(texts)).not.toContain("ON-DEMAND COMPACTION");
  });
});

// The fixture's first five steps, then `compaction` and a user step: a history after a compaction, filled, with a
// derive of the next turn on it.
function afterCompaction(document: SessionDocument, placement: Placement, compaction: Step) {
  const compacted = withSteps(document, (steps) => [
    ...steps.slice(0, 5),
    compaction,
    { source: "user", content: [{ type: "text", text: "And then?" }] },
  ]);
  const { profile, values } = filledFor(profileFixture(), compacted, placement);

  return {
    derive: (turn: Parameters<typeof deriveRequest>[2]) =>
      deriveRequest(compacted, ownProfile(profile), turn, placement, values),
  };
}

test("after a compaction step the history is one context summary and what followed", async () => {
  await withScratch(async (dir) => {
    const placement = placementIn(dir, true);
    const document = await readTrajectory(fixtureDb(dir));
    const { derive } = afterCompaction(document, placement, {
      source: "system",
      start_time: "2026-01-01T00:02:00Z",
      compaction: { summary: "<summary>Nothing is left.</summary>" },
    });

    const request = derive({ type: "user", text: "Go on." });
    const first = request.messages?.[0]?.parts[0];

    expect(request.messages).toHaveLength(4);
    expect(first).toMatchObject({
      type: "text",
      text: expect.stringContaining(
        "# User Requests\nThe following were the most recent user requests in chronological order:\n1. Read notes.txt, then the missing one.\n2. One more turn.\n\n# Previous Session Summary:\n<summary>Nothing is left.</summary>\n\n# Conversation Logs",
      ),
    });
    expect(first).toMatchObject({ text: expect.stringMatching(/^<CONTEXT_SUMMARY>\n/) });
    expect(request.messages?.[1]?.parts[0]).toMatchObject({
      text: expect.stringContaining("<USER_REQUEST>\nAnd then?"),
    });

    // A compaction of such a history keeps the summary where it opens; the measured opening stands in for a
    // first user turn alone.
    const again = derive({ type: "compact" });
    expect(again.messages?.[0]?.parts[0]).toMatchObject({
      text: expect.stringMatching(/^<CONTEXT_SUMMARY>\n/),
    });
    expect(again.messages?.at(-1)?.parts[0]).toMatchObject({
      text: expect.stringContaining("ON-DEMAND COMPACTION:"),
    });
  });
});

test("the skills block keeps its shape with one newline before its close, with no workspace skill, sorts by name, and keeps agy's content-list spelling on the wire", async () => {
  const fixture = profileFixture();
  const tight = {
    ...fixture,
    request: {
      ...fixture.request,
      turn: {
        ...fixture.request.turn,
        body: {
          ...fixture.request.turn.body,
          messages: [
            {
              role: "system",
              content: [
                {
                  type: "text",
                  text: "<skills>\nAvailable skills:\n- zeta-builtin ({home}/skills/zeta/SKILL.md): Z.\n- alpha-builtin ({home}/skills/alpha/SKILL.md): A.\n</skills>\n<after>\nkept\n</after>\n",
                },
              ],
            },
            { role: "user", content: "hi" },
          ],
        },
      },
    },
  };
  await withScratch(async (dir) => {
    const placement = placedAt(join(dir, "home"), join(dir, "bare"));
    mkdirSync(placement.workspace, { recursive: true });
    const document = await readTrajectory(fixtureDb(dir));
    const { profile, values } = filledFor(tight, document, placement);

    const request = deriveRequest(
      document,
      ownProfile(profile),
      { type: "user", text: "Hi." },
      placement,
      values,
    );

    const sorted = `<skills>\nAvailable skills:\n- alpha-builtin (${placement.home}/skills/alpha/SKILL.md): A.\n- zeta-builtin (${placement.home}/skills/zeta/SKILL.md): Z.\n</skills>\n<after>\nkept\n</after>\n`;
    expect(request.system?.[0]?.text).toBe(sorted);
    const wire = openaiChat.render(request) as { readonly messages: readonly unknown[] };
    expect(wire.messages[0]).toEqual({ role: "system", content: [{ type: "text", text: sorted }] });
  });
});

// agy's checkpoint captured ten of thirteen user requests when measured, the oldest dropped; the derive lists what
// agy would list, numbered from one.
test("a context summary lists the last ten user requests before the compaction, the earlier ones dropped", async () => {
  await withScratch(async (dir) => {
    const placement = placementIn(dir, false);
    const document = await readTrajectory(fixtureDb(dir));
    const exchanges = Array.from({ length: 12 }, (_, index) => [
      {
        source: "user" as const,
        content: [{ type: "text" as const, text: `Request ${index + 1}.` }],
      },
      { source: "agent" as const, content: [{ type: "text" as const, text: `Ok ${index + 1}.` }] },
    ]).flat();
    const compacted = withSteps(document, () => [
      ...exchanges,
      { source: "system", compaction: { summary: "<summary>Twelve.</summary>" } },
    ]);
    const { profile, values } = filledFor(profileFixture(), compacted, placement, {
      model: "probe-model",
    });

    const request = deriveRequest(compacted, ownProfile(profile), SAY_HELLO, placement, values);
    const summary = request.messages?.[0]?.parts[0];

    expect(summary).toMatchObject({
      type: "text",
      text: expect.stringContaining(
        `chronological order:\n${Array.from({ length: 10 }, (_, index) => `${index + 1}. Request ${index + 3}.`).join("\n")}\n\n# Previous Session Summary:`,
      ),
    });
    expect(summary).toMatchObject({ text: expect.not.stringContaining("Request 2.") });
  });
});

// Measured on agy 1.6.6 in both probe suites: the `/compact` turn that made the checkpoint is not among the requests
// its context summary lists (1.6.5 listed it last), so a conversation read from the store derives the list without it.
test("a context summary leaves the /compact turn out of the request list", async () => {
  await withScratch(async (dir) => {
    const placement = placementIn(dir, false);
    const document = await readTrajectory(fixtureDb(dir));
    const compacted = withSteps(document, (steps) => [
      ...steps.slice(0, 5),
      { source: "user", content: [{ type: "text", text: "/compact" }] },
      { source: "system", compaction: { summary: "<summary>Nothing is left.</summary>" } },
    ]);
    const { profile, values } = filledFor(profileFixture(), compacted, placement, {
      model: "probe-model",
    });

    const request = deriveRequest(compacted, ownProfile(profile), SAY_HELLO, placement, values);
    const summary = request.messages?.[0]?.parts[0];

    expect(summary).toMatchObject({
      type: "text",
      text: expect.stringContaining(
        "chronological order:\n1. Read notes.txt, then the missing one.\n2. One more turn.\n\n# Previous Session Summary:",
      ),
    });
    expect(summary).toMatchObject({ text: expect.not.stringContaining("/compact") });
  });
});

// Measured on agy 1.6.6 with a hand-written store: a bare /compact an older checkpoint had captured stays in the
// context summary on replay and is carried into the next checkpoint's list; only a bare turn since the last
// checkpoint is left out. The derive listed the texts anew and dropped the stored entry.
test("a kept checkpoint's context summary lists the requests its record captured, a stored bare /compact among them, and a later rendered checkpoint carries them", async () => {
  const fixture = readFixture(CONVERSATION);
  await withScratch(async (dir) => {
    const placement = placementIn(dir, false);
    const path = join(dir, "stored.db");
    writeConversation(path, withStoredCompact(fixture));
    const document = await readTrajectory(path);
    const summaryOf = (doc: SessionDocument) => {
      const { profile, values } = filledFor(profileFixture(), doc, placement, {
        model: "probe-model",
      });

      return deriveRequest(doc, ownProfile(profile), SAY_HELLO, placement, values).messages?.[0]
        ?.parts[0];
    };

    expect(summaryOf(document)).toMatchObject({
      type: "text",
      text: expect.stringContaining(
        "chronological order:\n1. Read notes.txt, then the missing one.\n2. One more turn.\n3. /compact\n\n# Previous Session Summary:\n<summary>Stored with a bare compact entry.</summary>",
      ),
    });

    const carried = withSteps(document, (steps) => [
      ...steps,
      { source: "user", content: [{ type: "text", text: "After the stored one." }] },
      { source: "user", content: [{ type: "text", text: "/compact" }] },
      { source: "system", compaction: { summary: "<summary>Second.</summary>" } },
    ]);
    expect(summaryOf(carried)).toMatchObject({
      type: "text",
      text: expect.stringContaining(
        "chronological order:\n1. Read notes.txt, then the missing one.\n2. One more turn.\n3. /compact\n4. After the stored one.\n\n# Previous Session Summary:\n<summary>Second.</summary>",
      ),
    });
  });
});

// A kept checkpoint whose record has no body stored nothing, so its context summary lists nothing and the next
// checkpoint lists the requests since it alone; a derive that fell back to the earlier texts would list what the
// checkpoint itself had left out.
test("a kept checkpoint without a body lists nothing in its context summary, and the next checkpoint lists the requests since it alone", async () => {
  const fixture = readFixture(CONVERSATION);
  await withScratch(async (dir) => {
    const placement = placementIn(dir, false);
    const path = join(dir, "bodiless.db");
    writeConversation(path, withBodiedCompact(fixture, undefined));
    const document = await readTrajectory(path);
    const summaryOf = (doc: SessionDocument) => {
      const { profile, values } = filledFor(profileFixture(), doc, placement, {
        model: "probe-model",
      });

      return deriveRequest(doc, ownProfile(profile), SAY_HELLO, placement, values).messages?.[0]
        ?.parts[0];
    };

    expect(summaryOf(document)).toMatchObject({
      type: "text",
      text: expect.stringContaining("chronological order:\n\n\n# Previous Session Summary:"),
    });
    const carried = withSteps(document, (steps) => [
      ...steps,
      { source: "user", content: [{ type: "text", text: "After." }] },
      { source: "system", compaction: { summary: "<summary>Second.</summary>" } },
    ]);
    expect(summaryOf(carried)).toMatchObject({
      type: "text",
      text: expect.stringContaining(
        "chronological order:\n1. After.\n\n# Previous Session Summary:",
      ),
    });
  });
});

// Measured on agy 1.6.5 and 1.6.6: a user turn of `/compact` with trailing text compacts with the text where
// `/compact` stands (agy then sends a second request of the summary block alone), and one wrapped in whitespace
// compacts as the bare turn, stored trimmed. The derive sent each as a plain turn.
test("a user turn that is the compact command, trimmed or with trailing text, derives as the compaction request with the text in the turn's place", async () => {
  await withScratch(async (dir) => {
    const placement = placementIn(dir, false);
    const document = await readTrajectory(fixtureDb(dir));
    const { profile, values } = filledFor(profileFixture(), document, placement, {
      model: "probe-model",
    });
    const tail = (text: string) =>
      (
        deriveRequest(document, ownProfile(profile), { type: "user", text }, placement, values)
          .messages ?? []
      )
        .slice(-3)
        .map((message) => message.parts[0]);

    for (const [text, printed] of [
      [" /compact ", "/compact"],
      ["/compact\n", "/compact"],
      ["/compact keep it short", "/compact keep it short"],
    ] as const) {
      const [turn, notice, instruction] = tail(text);
      expect(turn).toMatchObject({
        type: "text",
        text: expect.stringContaining(`<USER_REQUEST>\n${printed}\n</USER_REQUEST>`),
      });
      expect(notice).toMatchObject({ text: expect.stringContaining("<SYSTEM_MESSAGE>") });
      expect(instruction).toMatchObject({ text: expect.stringContaining("ON-DEMAND COMPACTION:") });
    }
    expect(tail("/compaction please").at(-1)).toMatchObject({
      text: expect.stringContaining("<SYSTEM_MESSAGE>"),
    });
  });
});

// agy replayed one tool call and one tool message for two stored calls under one id; the reader names the repeat
// by its ordinal, so without this rule the derive would send a second call agy never sends.
test("a step whose store holds two calls under one id derives one tool call and one tool result, the first", async () => {
  const shared = withTwinCall(readFixture(CONVERSATION));
  await withScratch(async (dir) => {
    const placement = placementIn(dir, false);
    const path = join(dir, "shared.db");
    writeConversation(path, shared);
    const document = await readTrajectory(path);
    const { profile, values } = filledFor(profileFixture(), document, placement);

    const request = deriveRequest(document, ownProfile(profile), SAY_HELLO, placement, values);
    const assistant = request.messages?.find((message) => message.role === "assistant");
    const calls = (assistant?.parts ?? []).flatMap((part) =>
      part.type === "tool_call" ? [part.id] : [],
    );
    const results = (request.messages ?? []).flatMap((message) =>
      message.parts.flatMap((part) => (part.type === "tool_result" ? [part.call_id] : [])),
    );

    expect(document.trajectory.trajectories[0]?.steps[1]?.actions).toHaveLength(2);
    expect(calls).toEqual(["call_1"]);
    expect(results.filter((id) => id.startsWith("call_1"))).toEqual(["call_1"]);

    // The step changed since read is written with the ids its actions carry, so each call is sent under its own:
    // the repeat alone once the first is removed, and all three once another call stands before the pair.
    const [trajectory] = document.trajectory.trajectories;
    const planner = trajectory?.steps[1];
    const [first, second] = planner?.actions ?? [];
    if (
      trajectory === undefined ||
      planner === undefined ||
      first === undefined ||
      second === undefined
    ) {
      throw new Error("the fixture changed shape");
    }
    // The repeat gets the result the store never held, so that it has a result step to be sent with.
    const repeat: Action = { ...second, output: first.output };
    const other: Action = { ...first, action_id: "call_other" };
    // The markers follow the calls, as the reader places them (markedStep appends one per call the content does
    // not name, in the calls' order), so the changed step is admitted whole and rendered anew.
    const sentOf = (actions: readonly Action[]): string[] => {
      const changed = withSteps(document, (steps) =>
        setInUnsafe(
          steps,
          [1],
          markedStep({
            ...(steps[1] as Step),
            content: (steps[1]?.content ?? []).filter((part) => part.type !== "action"),
            actions,
          }),
        ),
      );
      const sent = deriveRequest(changed, ownProfile(profile), SAY_HELLO, placement, values);

      return (sent.messages?.find((message) => message.role === "assistant")?.parts ?? []).flatMap(
        (part) => (part.type === "tool_call" ? [part.id] : []),
      );
    };

    expect(sentOf([repeat])).toEqual(["call_1#2"]);
    expect(sentOf([other, first, repeat])).toEqual(["call_other", "call_1", "call_1#2"]);
  });
});

// The walk may keep a result the reader pairs with a call whose own action lost its record (two calls under one id;
// the first action's bare record refused for its missing id, the second's id-only record paired with the first
// call); the derive then sends what the written conversation re-reads: the first call with that result, not neither.
test("a retained result the reader pairs with another action's call is sent with that call", async () => {
  const shared = withTwinCall(readFixture(CONVERSATION));
  await withScratch(async (dir) => {
    const placement = placementIn(dir, false);
    const path = join(dir, "paired.db");
    writeConversation(path, shared);
    const document = await readTrajectory(path);
    const { profile, values } = filledFor(profileFixture(), document, placement);
    // Neither action ran; each holds a bare DONE record, the first's call without an id, the second's with the
    // id alone.
    const unrun = (action: Action, record: JsonObject): Action =>
      setInUnsafe(omit(action, ["output", "start_time", "end_time"]), [...RECORD_KEYS], record);
    const edited = withSteps(document, (steps) =>
      steps.map((step, idx) => {
        if (idx !== 1) return step;

        const actions = step.actions ?? [];

        return {
          ...step,
          actions: [
            unrun(Arr.getUnsafe(actions, 0), bareGenericRecord(2, { name: "read_file" })),
            unrun(Arr.getUnsafe(actions, 1), bareGenericRecord(3, { id: "call_1" })),
          ],
        };
      }),
    );
    // The first action's record goes, and with it the extensions it alone filled (the shared fold).
    const { paths, reduced } = expectOnePass(unsupportedFields, edited.trajectory, "paired result");
    expect(paths).toEqual(["steps[1].actions[0].extensions"]);

    const request = deriveRequest(
      { ...edited, trajectory: reduced },
      ownProfile(profile),
      SAY_HELLO,
      placement,
      values,
    );
    const assistant = request.messages?.find((message) => message.role === "assistant");
    const calls = (assistant?.parts ?? []).flatMap((part) =>
      part.type === "tool_call" ? [part.id] : [],
    );
    const results = (request.messages ?? []).flatMap((message) =>
      message.parts.flatMap((part) => (part.type === "tool_result" ? [part.call_id] : [])),
    );
    expect(calls).toEqual(["call_1"]);
    expect(results.filter((id) => id.startsWith("call_1"))).toEqual(["call_1"]);
  });
});

// agy prints a user step's local time from the step's creation time; a written step with none replays without the
// line (the live check on a two-step document showed it), while the new turn always carries the clock.
test("a user step with no start time derives without the local time line, one with a start time carries it", async () => {
  await withScratch(async (dir) => {
    const placement = placementIn(dir, false);
    const document = await readTrajectory(fixtureDb(dir));
    const timed = { ...document };
    const timeless = withSteps(document, (steps) =>
      steps.map((step) => omit(step, ["start_time", "end_time"])),
    );
    const fixture = profileFixture();
    const firstText = (session: SessionDocument): string => {
      const { profile, values } = filledFor(fixture, session, placement);
      const part = deriveRequest(session, ownProfile(profile), SAY_HELLO, placement, values)
        .messages?.[0]?.parts[0];

      return part?.type === "text" ? part.text : "";
    };

    expect(firstText(timed)).toContain("<ADDITIONAL_METADATA>\nThe current local time is: ");
    expect(firstText(timeless)).not.toContain("<ADDITIONAL_METADATA>");
    expect(firstText(timeless)).toContain("</USER_REQUEST>\n<USER_SETTINGS_CHANGE>");
  });
});

// Measured on 1.6.5 in the fence with hand-authored stores: agy prints the stored `user_response` inside
// <USER_REQUEST>, and after the time line a mentions block naming each scope item in order, a slash command by its
// name with its `model_facing_text`; the block stands with no time line too; `argument_values`, the command's type,
// display name and definition path leave no trace. A file mention printed its path, every other item kind is
// unmeasured, so an item that is no slash command refuses by name. Control: a text-only step has no block, and a
// step rendered anew from ATIF (its text edited) loses the record and its block with it.
test("a kept user step's slash-command items render agy's mentions block after the time line, and another item kind refuses by name", async () => {
  const fixture = readFixture(CONVERSATION);
  const TEMPLATE = "TPL-START <harness> MID <plan_name> TPL-END";
  const slash = (
    name: string,
    text: string,
    info: JsonObject = {},
    item: JsonObject = {},
  ): JsonObject => ({
    item: {
      slash_command: {
        info: { name, model_facing_text: text, type: "SLASH_COMMAND_TYPE_SKILL", ...info },
        ...item,
      },
      scope_item: "slash_command",
    },
    chunk: "item",
  });
  // Argument values, the command's type, display name and definition path left no trace in the measured block.
  const dressed = slash(
    "plan",
    TEMPLATE,
    {
      type: "SLASH_COMMAND_TYPE_SYSTEM",
      display_name: "Plan It",
      definition_path: "/home/user/.gemini/antigravity-cli/skills/plan/SKILL.md",
    },
    { argument_values: { topic: "ARGV" } },
  );
  const chunk = (text: string): JsonObject => ({ text, chunk: "text" });
  const withItems = (items: readonly JsonObject[], response: string, timed = true): Conversation =>
    updateInUnsafe(fixture, ["steps", 0, "payload"], (payload: StepPayload) => {
      const untimed = payload.metadata === undefined ? {} : omit(payload.metadata, ["created_at"]);

      return {
        ...payload,
        metadata: timed ? payload.metadata : untimed,
        user_input: { ...payload.user_input, items, user_response: response },
      };
    }) as Conversation;
  const MENTIONS =
    "\nThe user has mentioned some items in the form @[ITEM]. Here is extra information about the items that were mentioned by the user, in the order that they appear:\n\n";
  const request = (response: string, metadata: string) =>
    `<USER_REQUEST>\n${response}\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\n${metadata}</ADDITIONAL_METADATA>\n<USER_SETTINGS_CHANGE>`;
  const cases = [
    {
      name: "one command and a text chunk, with a time",
      conversation: withItems([slash("plan", TEMPLATE), chunk(" TEXT-CHUNK")], "/plan TEXT-CHUNK"),
      expected: request(
        "/plan TEXT-CHUNK",
        `The current local time is: {time}.\n${MENTIONS}/plan is a [Slash Command]:\n${TEMPLATE}\n`,
      ),
    },
    {
      name: "the response field, not the chunks, is the request's text; the item's other fields leave no trace",
      conversation: withItems([dressed, chunk(" TEXT-CHUNK")], "USER-RESPONSE-FIELD"),
      expected: request(
        "USER-RESPONSE-FIELD",
        `The current local time is: {time}.\n${MENTIONS}/plan is a [Slash Command]:\n${TEMPLATE}\n`,
      ),
    },
    {
      name: "two commands in order, no time",
      conversation: withItems(
        [slash("plan", TEMPLATE), chunk(" and "), slash("ship", "SHIP-TPL"), chunk(" TEXT-CHUNK")],
        "/plan and /ship TEXT-CHUNK",
        false,
      ),
      expected: request(
        "/plan and /ship TEXT-CHUNK",
        `${MENTIONS}/plan is a [Slash Command]:\n${TEMPLATE}\n/ship is a [Slash Command]:\nSHIP-TPL\n`,
      ),
    },
  ];
  await withScratch(async (dir) => {
    const placement = placementIn(dir, false);
    const fixtureProfile = profileFixture();
    const firstText = async (conversation: Conversation, name: string): Promise<string> => {
      const path = join(dir, `${name.replaceAll(/[^a-z]+/g, "-")}.db`);
      writeConversation(path, conversation);
      const document = await readTrajectory(path);
      const { profile, values } = filledFor(fixtureProfile, document, placement);
      const part = deriveRequest(document, ownProfile(profile), SAY_HELLO, placement, values)
        .messages?.[0]?.parts[0];

      return (part?.type === "text" ? part.text : "").replaceAll(
        LOCAL_TIME,
        "The current local time is: {time}.",
      );
    };

    for (const { name, conversation, expected } of cases) {
      expect(await firstText(conversation, name), name).toStartWith(expected);
    }

    // A file mention is another item kind: refused by its path on the document, the item of the step's retained
    // record, under the default step ids and a first_step_id of its own alike (the path counts steps, not ids).
    const file: JsonObject = {
      item: { file: { absolute_uri: "file:///home/user/project/notes.txt" }, scope_item: "file" },
      chunk: "item",
    };
    const mentioning = withItems([chunk("Look at "), file], "Look at @notes.txt");
    const ITEM_PATH =
      'steps[0].extensions["com.github.vivswan.verbatim"].record.payload.user_input.items[1]';
    const refused = {
      name: "UnwritableDocumentError",
      path: ITEM_PATH,
      why: expect.stringContaining('"file" item'),
    };
    await expect(firstText(mentioning, "file")).rejects.toMatchObject(refused);
    const numbered = join(dir, "numbered.db");
    writeConversation(numbered, mentioning);
    const read = await readTrajectory(numbered);
    const [own] = read.trajectory.trajectories;
    if (own === undefined) throw new Error("the fixture has no trajectory");
    const renumbered = {
      ...read,
      trajectory: {
        ...read.trajectory,
        trajectories: [{ ...own, trajectory: { ...own.trajectory, first_step_id: 5 } }],
      },
    };
    const numberedFill = filledFor(fixtureProfile, renumbered, placement);
    expect(() =>
      deriveRequest(
        renumbered,
        ownProfile(numberedFill.profile),
        SAY_HELLO,
        placement,
        numberedFill.values,
      ),
    ).toThrow(expect.objectContaining(refused));

    // The controls: the fixture's text-only step has no block, and the same step edited in ATIF is rendered anew
    // from its text, so the block goes with the record.
    expect(await firstText(fixture, "text only")).toStartWith(
      request("Read notes.txt, then the missing one.", "The current local time is: {time}.\n"),
    );
    const edited = join(dir, "edited.db");
    writeConversation(edited, cases[0]?.conversation as Conversation);
    const document = await readTrajectory(edited);
    const [trajectory] = document.trajectory.trajectories;
    const [first, ...rest] = trajectory?.steps ?? [];
    if (trajectory === undefined || first === undefined) throw new Error("the fixture has no step");
    const changed = {
      ...document,
      trajectory: {
        ...document.trajectory,
        trajectories: [
          {
            ...trajectory,
            steps: [{ ...first, content: [{ type: "text" as const, text: "Edited." }] }, ...rest],
          },
        ],
      },
    };
    const { profile, values } = filledFor(fixtureProfile, changed, placement);
    const part = deriveRequest(changed, ownProfile(profile), SAY_HELLO, placement, values)
      .messages?.[0]?.parts[0];
    expect(part?.type === "text" ? part.text : "").toStartWith(
      "<USER_REQUEST>\nEdited.\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe current local time is: ",
    );
    expect(part?.type === "text" ? part.text : "").not.toContain("mentioned");
  });
});

/** The fixture conversation with every generator row and every step's placeholder naming `model`, as a conversation agy ran under one model stores it. */
function underRowModel(fixture: Conversation, model: RowModel): Conversation {
  const steps = cloneDeepWith(fixture.steps, (value) =>
    value === "MODEL_PLACEHOLDER_M341" ? model.placeholder : undefined,
  );
  const rows = generationsOf(fixture.tables.gen_metadata).map((generation, index) =>
    generatorRow(
      fixture.tables.gen_metadata[index]?.idx ?? index,
      generation?.step_indices ?? [],
      model,
    ),
  );

  return { ...fixture, steps, tables: { ...fixture.tables, gen_metadata: rows } };
}

// Measured on agy 1.6.5 and 1.6.6 in the fence, one turn per id handed to the gateway list (GAPS `model-labels`):
// agy stores its catalog label as the configured name of gemini-4-neon (`Gemini 4 Neon (High)`) and prints it in
// the settings blocks, the body naming the id it was handed. The derive takes both from the profile it is handed
// with the model slot, and maps nothing itself: the request path resolves a label to its id through the profile's
// labels before the derive (`modelUnder`, request.test.ts), so the id's profile arrives with the id as the slot.
// The probe profile fills its markers with the string it is handed; a profile built under the id carries the label
// as measured in its block and the marker in its body, which fills the same way. Control: the fixture's rows answer
// with their own name, and its expected request stands (the first test).
test(
  [
    "a session whose rows carry agy's label derives the body's model and the printed name from the profile handed",
    "with the slot: the probe profile's markers fill with the string as given, a profile built under the id keeps",
    "the label it measured and fills its body marker the same way, whatever the rows answer",
  ].join(" "),
  async () => {
    const neon: RowModel = {
      placeholder: "MODEL_PLACEHOLDER_M467",
      name: "Gemini 4 Neon (High)",
      response: "gemini-4-neon",
    };
    const fixture = profileFixture();
    // The profile a build under the id stores (the fenced 1.6.6 build): the block naming the label agy printed, the
    // body's model the marker, since agy sent the asked id.
    const built = setInUnsafe(
      fixture,
      ["wrapping", "first_turn", "text", "suffix"],
      fixture.wrapping.first_turn.text.suffix.replace("{model}", neon.name),
    ) as Profile;
    await withScratch(async (dir) => {
      const placement = placementIn(dir, false);
      const labeled = underRowModel(readFixture(CONVERSATION), neon);
      const path = join(dir, "labeled.db");
      writeConversation(path, labeled);
      const document = await readTrajectory(path);
      expect(modelOf(document.trajectory)).toBe(neon.name);
      const derived = (
        subject: Profile,
        slots: { model?: string },
        conversation: SessionDocument = document,
      ): Request => {
        const { profile, values } = filledFor(subject, conversation, placement, slots);

        return deriveRequest(conversation, ownProfile(profile), SAY_HELLO, placement, values);
      };

      // The configured label, asked when nothing names a model, goes to the body as given and names the current
      // model, since the rows carry it; the fixture's two user steps carry no last config, so each prints its change
      // from None (`messages`).
      const underLabel = derived(fixture, {});
      expect(underLabel.model).toBe(neon.name);
      expect(settingsChanges(underLabel)).toEqual([`None -> ${neon.name}`, `None -> ${neon.name}`]);
      // The id asked on the probe profile goes to the body as given and is not the rows' name: the steps print the
      // emptied pair and the new turn moves to the id.
      const underId = derived(fixture, { model: neon.response });
      expect(underId.model).toBe(neon.response);
      expect(settingsChanges(underId)).toEqual(["None -> ", "None -> ", ` -> ${neon.response}`]);
      // The profile built under the id carries agy's label in its block, so the blocks print the label whatever
      // string is asked, and the body takes the asked string at its marker: the configured label when nothing names
      // a model, the id by name, the label by name as given.
      for (const [slots, body] of [
        [{}, neon.name],
        [{ model: neon.response }, neon.response],
        [{ model: neon.name }, neon.name],
      ] as const) {
        const request = derived(built, slots);
        expect(request.model).toBe(body);
        expect(settingsChanges(request)).toEqual([`None -> ${neon.name}`, `None -> ${neon.name}`]);
      }

      // A profile built under gemini-3.1-pro-high carries agy's rewrite in its body (measured), which the body keeps
      // while the blocks print the asked id, which agy gives no label.
      const plain = await readTrajectory(fixtureDb(dir));
      const rewritten = setInUnsafe(
        fixture,
        ["request", "turn", "body", "model"],
        "gemini-3.1-pro-preview",
      ) as Profile;
      const other = derived(rewritten, { model: "gemini-3.1-pro-high" }, plain);
      expect(other.model).toBe("gemini-3.1-pro-preview");
      expect(settingsChanges(other)).toEqual(["None -> ", "None -> ", " -> gemini-3.1-pro-high"]);

      // The rows' answers do not enter: two under one display name leave the body the profile's.
      const rows = labeled.tables.gen_metadata;
      const last = rows.at(-1);
      if (last === undefined) throw new Error("the fixture has no generator row");
      const { step_indices } = generationsOf([last])[0] ?? {};
      const answering = (steps: readonly number[]): Conversation => ({
        ...labeled,
        tables: {
          ...labeled.tables,
          gen_metadata: [
            ...rows.slice(0, -1),
            generatorRow(last.idx, steps, { ...neon, response: "gemini-4-neon-2" }),
          ],
        },
      });
      writeConversation(join(dir, "two-answers.db"), answering(step_indices ?? []));
      const twoAnswers = await readTrajectory(join(dir, "two-answers.db"));
      expect(derived(built, {}, twoAnswers).model).toBe(neon.name);
      expect(settingsChanges(derived(built, {}, twoAnswers))).toEqual([
        `None -> ${neon.name}`,
        `None -> ${neon.name}`,
      ]);
    });
  },
);

// Measured on agy 1.6.6 in the fence (GAPS `model-labels`): gemini-3.1-pro and gemini-3.1-pro-preview both store
// `Gemini 3.1 Pro` and answer with their own id; gemini-3.1-pro-low's body carries agy's rewrite to the preview,
// which its profile keeps. The body's model is the filled profile's: the asked string at a marker, a literal body
// as the build measured it, never the rows' answer.
test("the body's model is the filled profile's, the asked string at its marker or the body a build measured, whatever the rows answer, on the user turn and the compaction turn alike", async () => {
  const preview: RowModel = {
    placeholder: "MODEL_PLACEHOLDER_M36",
    name: "Gemini 3.1 Pro",
    response: "gemini-3.1-pro-preview",
  };
  const fixture = profileFixture();
  await withScratch(async (dir) => {
    const placement = placementIn(dir, false);
    const path = join(dir, "pro-preview.db");
    writeConversation(path, underRowModel(readFixture(CONVERSATION), preview));
    const document = await readTrajectory(path);
    const derived = (
      subject: Profile,
      slots: { model?: string },
      turn: Turn = SAY_HELLO,
    ): Request => {
      const { profile, values } = filledFor(subject, document, placement, slots);

      return deriveRequest(document, ownProfile(profile), turn, placement, values);
    };

    // The probe profile's marker takes the string asked: the configured label when nothing names a model, an id
    // by name; the label names the current model, since the rows carry it.
    const underLabel = derived(fixture, {});
    expect(underLabel.model).toBe(preview.name);
    expect(settingsChanges(underLabel)).toEqual([
      `None -> ${preview.name}`,
      `None -> ${preview.name}`,
    ]);
    expect(derived(fixture, { model: preview.response }).model).toBe(preview.response);
    expect(derived(fixture, { model: "gemini-3.1-pro" }).model).toBe("gemini-3.1-pro");

    // A Pro conversation's rows answer gemini-3.1-pro; the answer enters no body.
    const proPath = join(dir, "pro.db");
    writeConversation(
      proPath,
      underRowModel(readFixture(CONVERSATION), { ...preview, response: "gemini-3.1-pro" }),
    );
    const proDocument = await readTrajectory(proPath);
    const proFilled = filledFor(fixture, proDocument, placement, {});
    expect(
      deriveRequest(
        proDocument,
        ownProfile(proFilled.profile),
        SAY_HELLO,
        placement,
        proFilled.values,
      ).model,
    ).toBe(preview.name);

    // A profile built under gemini-3.1-pro-low carries agy's rewrite in its body; the id asked by name keeps it.
    const rewritten = setInUnsafe(
      fixture,
      ["request", "turn", "body", "model"],
      preview.response,
    ) as Profile;
    expect(derived(rewritten, { model: "gemini-3.1-pro-low" }).model).toBe(preview.response);

    // A build whose both bodies carry the preview literally keeps it on the user turn and the compaction turn
    // alike, whatever string is asked.
    if (fixture.request.compact === null) throw new Error("the fixture has no compaction request");
    const literal = setInUnsafe(
      setInUnsafe(fixture, ["request", "turn", "body", "model"], preview.response),
      ["request", "compact", "body", "model"],
      preview.response,
    ) as Profile;
    expect(derived(literal, { model: preview.name }).model).toBe(preview.response);
    expect(derived(literal, { model: preview.name }, { type: "compact" }).model).toBe(
      preview.response,
    );
  });
});

// Measured with two gateway models in one conversation: the settings-change block names a model only while the
// gateway serves it, so under the second model the first turn reads `from None to .` and the switched turn
// `from  to model-b`; the names come from gen_metadata, the steps keeping agy's placeholders. The name printed is
// the configured one (`model_display_name`): the gateway's answer (`response_model`) is another string for a name
// agy recognizes (gemini-3.1-pro-high answered as gemini-3.1-pro-preview on 1.6.5), so the rows here answer apart.
test("a conversation that switched gateway models renders each user step's settings change from the stored placeholders, named by the configured name only for the current model", async () => {
  const fixture = readFixture(CONVERSATION);
  const placeholders = { first: "MODEL_PLACEHOLDER_M341", second: "MODEL_PLACEHOLDER_M357" };
  const switched: Conversation = {
    ...fixture,
    tables: {
      ...fixture.tables,
      gen_metadata: [
        generatorRow(0, [1], {
          placeholder: placeholders.first,
          name: "probe-model",
          response: "probe-model-api",
        }),
        generatorRow(1, [9], {
          placeholder: placeholders.second,
          name: "model-b",
          response: "model-b-api",
        }),
      ],
    },
    steps: fixture.steps.map((step) => {
      const input = step.payload.user_input;
      if (step.columns.idx !== 6 || input === undefined) return step;

      return {
        ...step,
        payload: {
          ...step.payload,
          user_input: {
            ...input,
            user_config: { planner_config: { plan_model: placeholders.second } },
            last_user_config: { planner_config: { plan_model: placeholders.first } },
          },
        },
      };
    }),
  };
  await withScratch(async (dir) => {
    const placement = placementIn(dir, false);
    const path = join(dir, "switched.db");
    writeConversation(path, switched);
    const document = await readTrajectory(path);
    const fixtureProfile = profileFixture();
    const changes = (model: string, subject: SessionDocument = document): string[] => {
      const { profile, values } = filledFor(fixtureProfile, subject, placement, { model });

      return settingsChanges(
        deriveRequest(subject, ownProfile(profile), SAY_HELLO, placement, values),
      );
    };

    expect(changes("model-b")).toEqual(["None -> ", " -> model-b"]);
    expect(changes("probe-model")).toEqual([
      "None -> probe-model",
      "probe-model -> ",
      " -> probe-model",
    ]);
    // An edited user step is written with the exemplar's pair (its config, the same as its last after the first
    // step), so its stored switch goes and the new turn compares against the exemplar's model.
    const at = document.trajectory.trajectories[0]?.steps.findIndex(
      (step, index) => index > 0 && step.source === "user",
    );
    if (at === undefined || at < 0) throw new Error("the fixture changed shape");
    const retyped = setInUnsafe(
      document,
      ["trajectory", "trajectories", 0, "steps", at, "content"],
      [{ type: "text", text: "Retyped." }],
    ) as SessionDocument;
    expect(changes("model-b", retyped)).toEqual(["None -> ", " -> model-b"]);
    expect(changes("probe-model", retyped)).toEqual(["None -> probe-model"]);
    // The first step edited: written with the exemplar's config and no last, while the second keeps its own pair;
    // the derive before the write equals the derive after the writer's round trip, step for step.
    const plain = await readTrajectory(fixtureDb(dir));
    const retypedFirst = setInUnsafe(
      plain,
      ["trajectory", "trajectories", 0, "steps", 0, "content"],
      [{ type: "text", text: "Retyped first." }],
    ) as SessionDocument;
    const home = join(dir, "home");
    const written = await writeTrajectory(
      retypedFirst,
      fixtureProfile,
      placedAt(home, join(dir, "workspace")),
    );
    const reread = await readTrajectory(written.paths[0] as string);
    expect(changes("probe-model", retypedFirst)).toEqual([
      "None -> probe-model",
      "None -> probe-model",
    ]);
    expect(changes("probe-model", reread)).toEqual(changes("probe-model", retypedFirst));
    // A kept first user step whose last equals its own config (a conversation shortened at its head) renders no
    // block: the pair decides before the first position does, and the switched step after it still does.
    const equalFirst = setInUnsafe(
      switched,
      ["steps", 0, "payload", "user_input", "last_user_config"],
      { planner_config: { plan_model: placeholders.first } },
    ) as Conversation;
    writeConversation(join(dir, "equal-first.db"), equalFirst);
    const equalFirstDocument = await readTrajectory(join(dir, "equal-first.db"));
    expect(changes("probe-model", equalFirstDocument)).toEqual([
      "probe-model -> ",
      " -> probe-model",
    ]);
    // The generator rows gone (as a changed header drops them): the exemplar's placeholder is the current model's
    // and every other is another's, so the blocks stand as with the rows.
    writeConversation(join(dir, "nameless.db"), {
      ...switched,
      tables: { ...switched.tables, gen_metadata: [] },
    });
    const nameless = await readTrajectory(join(dir, "nameless.db"));
    expect(changes("probe-model", nameless)).toEqual(changes("probe-model"));
  });
});

/** The profile with its compaction body's wire messages rewritten; the rest of the fixture stands. */
function withCompactionMessages(
  profile: Profile,
  rewrite: (messages: JsonValue[]) => JsonValue[],
): Profile {
  if (profile.request.compact === null)
    throw new Error("the fixture profile has no compaction body");

  return updateInUnsafe(
    profile,
    ["request", "compact", "body", "messages"],
    (messages: JsonValue[]) => rewrite(messages),
  ) as Profile;
}

// Measured on 1.6.5: under gemini-3.1-pro-high every replayed assistant message carried a thought-signature
// placeholder on its first tool call and nothing on the second of a parallel pair; under the probe model and
// claude-sonnet-5-5 nothing. The derive reads both positions off its profile's own replayed messages, and leaves
// the probe's own arguments spelling, kept under `function`, with the probe's call.
test("a replayed call carries what the profile's own calls carry at its position: the first call of a message, and the calls after it", async () => {
  const signature = { google: { thought_signature: "skip_thought_signature_validator" } };
  const call = (id: string, extra: boolean): JsonObject => {
    const bare: JsonObject = {
      id,
      type: "function",
      function: { name: "read_file", arguments: "{}" },
    };

    return extra ? { ...bare, extra_content: signature } : bare;
  };
  const replayed: JsonValue[] = [
    { role: "assistant", content: null, tool_calls: [call("c1", true), call("c2", false)] },
    { role: "tool", tool_call_id: "c1", content: "{}" },
    { role: "tool", tool_call_id: "c2", content: "{}" },
  ];
  const fixtureProfile = profileFixture();
  const stamped = withCompactionMessages(fixtureProfile, (messages) => [
    ...messages.slice(0, 2),
    ...replayed,
    ...messages.slice(2),
  ]);
  await withScratch(async (dir) => {
    const placement = placementIn(dir, false);
    // The pair's results in call order, so agy's cursor replays both calls (`parallel-results`).
    const ordered = join(dir, "ordered.db");
    writeConversation(ordered, withPairInCallOrder(readFixture(CONVERSATION)));
    const document = await readTrajectory(ordered);
    const extrasOf = (profileValue: Profile) => {
      const { profile, values } = filledFor(profileValue, document, placement);
      const request = deriveRequest(document, ownProfile(profile), SAY_HELLO, placement, values);

      // Every call carries agy's spelling of its arguments under `function`; what rides beside it is the position's.
      return (request.messages ?? [])
        .filter((message) => message.role === "assistant")
        .map((message) =>
          message.parts.flatMap((part) => {
            if (part.type !== "tool_call") return [];
            const beside = part.extras === undefined ? {} : omit(part.extras, ["function"]);

            return [Object.keys(beside).length === 0 ? undefined : beside];
          }),
        )
        .filter((calls) => calls.length > 0);
    };

    // The fixture's model steps make one call, one call, then a parallel pair.
    const stamp = { extra_content: signature };
    expect(extrasOf(stamped)).toEqual([[stamp], [stamp], [stamp, undefined]]);
    expect(extrasOf(fixtureProfile)).toEqual([[undefined], [undefined], [undefined, undefined]]);
    // An edited step keeps only the calls that ran, as the writer writes it: the pair's first call stripped of its
    // output and times leaves the second alone, in the first position, with the stamp.
    const steps = document.trajectory.trajectories[0]?.steps ?? [];
    const pairAt = steps.findIndex((step) => (step.actions ?? []).length === 2);
    const [firstCall, secondCall] = steps[pairAt]?.actions ?? [];
    if (firstCall === undefined || secondCall === undefined) {
      throw new Error("the fixture changed shape");
    }
    const unran = omit(firstCall, ["output", "start_time", "end_time"]);
    const stripped = setInUnsafe(
      document,
      ["trajectory", "trajectories", 0, "steps", pairAt, "actions"],
      [unran, secondCall],
    ) as SessionDocument;
    const { profile: strippedProfile, values: strippedValues } = filledFor(
      stamped,
      stripped,
      placement,
    );
    const strippedRequest = deriveRequest(
      stripped,
      ownProfile(strippedProfile),
      SAY_HELLO,
      placement,
      strippedValues,
    );
    const pairCalls = (strippedRequest.messages ?? [])
      .filter((message) => message.role === "assistant")
      .map((message) => message.parts.flatMap((part) => (part.type === "tool_call" ? [part] : [])))
      .filter((calls) => calls.length > 0)
      .at(-1);
    expect(pairCalls?.map((part) => [part.id, part.extras])).toEqual([
      [
        secondCall.action_id,
        { ...stamp, function: { arguments: JSON.stringify(secondCall.arguments) } },
      ],
    ]);
    // On the wire the signature sits beside the call's id and function, as agy sends it.
    const { profile, values } = filledFor(stamped, document, placement);
    const wire = openaiChat.render(
      deriveRequest(document, ownProfile(profile), SAY_HELLO, placement, values),
    ) as { messages: { tool_calls?: { extra_content?: unknown }[] }[] };
    const first = wire.messages.find((message) => message.tool_calls !== undefined);
    expect(first?.tool_calls?.[0]).toMatchObject({
      id: expect.any(String),
      extra_content: signature,
    });
  });
});

// Measured on 1.6.5: the probe's 95,000-token reply trimmed the first user message under the probe model (its
// compaction body opens with `Continue`) and did not under gemini-3.1-pro-high or claude-sonnet-5-5 (theirs open
// with the first user request), where the bound lies above the measured count and is unmeasured past it.
test("under a profile whose compaction body opens with the first user request nothing trims at the measured count, and a count past it refuses by name", async () => {
  const fixture = readFixture(CONVERSATION);
  const untrimmed = withCompactionMessages(profileFixture(), (messages) => [
    ...messages.slice(0, 1),
    {
      role: "user",
      content: "<USER_REQUEST>\nRead notes.txt, then the missing one.\n</USER_REQUEST>",
    },
    ...messages.slice(2),
  ]);
  await withScratch(async (dir) => {
    const placement = placementIn(dir, true);
    const derive = async (
      inputTokens: number,
      name: string,
      turn: Parameters<typeof deriveRequest>[2],
    ) => {
      const path = join(dir, `${name}.db`);
      writeConversation(path, withLastUsage(fixture, inputTokens));
      const document = await readTrajectory(path);
      const { profile, values } = filledFor(untrimmed, document, placement, {
        model: "probe-model",
      });

      return deriveRequest(document, ownProfile(profile), turn, placement, values);
    };
    const texts = (request: Request) => (request.messages ?? []).map((message) => message.parts[0]);

    const compactAt = texts(await derive(95_000, "compact-at", { type: "compact" }));
    expect(compactAt[0]).toMatchObject({
      type: "text",
      text: expect.stringContaining("<USER_REQUEST>\nRead notes.txt"),
    });
    const turnAt = texts(await derive(95_000, "turn-at", SAY_HELLO));
    expect(turnAt[0]).toMatchObject({
      type: "text",
      text: expect.stringContaining("<USER_REQUEST>\nRead notes.txt"),
    });
    expect(turnAt.at(-1)).toMatchObject({
      type: "text",
      text: expect.stringContaining("<SYSTEM_MESSAGE>"),
    });
    await expect(derive(95_001, "past", SAY_HELLO)).rejects.toThrow("reported 95001 input tokens");
    // A header changed since read is written without its generator rows, so the count they report moves nothing.
    const past = await readTrajectory(join(dir, "past.db"));
    const restarted = setInUnsafe(
      past,
      ["trajectory", "trajectories", 0, "trajectory", "start_time"],
      "2026-01-01T00:00:01.000000000Z",
    ) as SessionDocument;
    const { profile, values } = filledFor(untrimmed, restarted, placement, {
      model: "probe-model",
    });
    const plain = deriveRequest(restarted, ownProfile(profile), SAY_HELLO, placement, values);
    expect(plain.messages?.[0]?.parts[0]).toMatchObject({
      type: "text",
      text: expect.stringContaining("<USER_REQUEST>\nRead notes.txt"),
    });
    // A checkpoint's own count stands in for the last generator row's only while the writer keeps the rows: with
    // the header changed since read it keeps none, and the checkpoint's 95,001 moves nothing.
    const checkpoint: Conversation["steps"][number] = {
      columns: { idx: 13, step_format: 0, has_subtrajectory: 0 },
      payload: {
        type: "CORTEX_STEP_TYPE_CHECKPOINT",
        status: "CORTEX_STEP_STATUS_DONE",
        metadata: {
          created_at: { seconds: "1767225710" },
          source: "CORTEX_STEP_SOURCE_SYSTEM",
          model_usage: {
            model: "MODEL_PLACEHOLDER_M341",
            input_tokens: "95001",
            output_tokens: "9",
          },
        },
        checkpoint: {
          session_summary: "<summary>Read notes.txt; the missing file was missing.</summary>",
          included_step_index_end: 13,
          captured_user_requests: [{ text: "Read notes.txt, then the missing one." }],
        },
      },
    };
    const checkpointed = { ...withLastUsage(fixture, 1200), steps: [...fixture.steps, checkpoint] };
    writeConversation(join(dir, "checkpointed.db"), checkpointed);
    const compacted = await readTrajectory(join(dir, "checkpointed.db"));
    const deriveOf = (document: SessionDocument) => {
      const filled = filledFor(untrimmed, document, placement, { model: "probe-model" });

      return deriveRequest(
        document,
        ownProfile(filled.profile),
        SAY_HELLO,
        placement,
        filled.values,
      );
    };
    expect(() => deriveOf(compacted)).toThrow("reported 95001 input tokens");
    const compactedRestarted = setInUnsafe(
      compacted,
      ["trajectory", "trajectories", 0, "trajectory", "start_time"],
      "2026-01-01T00:00:01.000000000Z",
    ) as SessionDocument;
    expect(texts(deriveOf(compactedRestarted)).at(-1)).toMatchObject({
      type: "text",
      text: expect.stringContaining("<SYSTEM_MESSAGE>"),
    });
    // The written order decides which count stands: a checkpoint the document adds after a heavy generation is
    // written after it, so its 1,200 stands in for the 95,001 reply that alone refused; the same kept checkpoint
    // moved before the step holding that reply leaves the reply's count standing, and the refusal with it.
    writeConversation(join(dir, "heavy.db"), withLastUsage(fixture, 95_001));
    const heavy = await readTrajectory(join(dir, "heavy.db"));
    const [heavyTrajectory] = heavy.trajectory.trajectories;
    if (heavyTrajectory === undefined) throw new Error("the fixture changed shape");
    const lightCheckpoint: Step = {
      source: "system",
      start_time: "2026-01-01T00:03:00.000000000Z",
      metrics: { input_tokens: 1200, output_tokens: 9 },
      compaction: { summary: "<summary>Read and edited.</summary>" },
    };
    const appended = setInUnsafe(
      heavy,
      ["trajectory", "trajectories", 0, "steps"],
      [...heavyTrajectory.steps, lightCheckpoint],
    ) as SessionDocument;
    expect(() => deriveOf(heavy)).toThrow("reported 95001 input tokens");
    expect(texts(deriveOf(appended))[0]).toMatchObject({
      type: "text",
      text: expect.stringContaining("<CONTEXT_SUMMARY>"),
    });
    writeConversation(join(dir, "heavy-checkpointed.db"), {
      ...withLastUsage(fixture, 95_001),
      steps: [
        ...fixture.steps,
        {
          ...checkpoint,
          payload: {
            ...checkpoint.payload,
            metadata: {
              ...checkpoint.payload.metadata,
              model_usage: {
                model: "MODEL_PLACEHOLDER_M341",
                input_tokens: "1200",
                output_tokens: "9",
              },
            },
          },
        },
      ],
    });
    const heavyCheckpointed = await readTrajectory(join(dir, "heavy-checkpointed.db"));
    const [kept] = heavyCheckpointed.trajectory.trajectories;
    if (kept === undefined) throw new Error("the fixture changed shape");
    const keptCheckpoint = kept.steps.at(-1);
    const heavyAt = kept.steps.findIndex((step) => (step.actions ?? []).length === 2);
    if (keptCheckpoint === undefined || heavyAt < 0) throw new Error("the fixture changed shape");
    const moved = setInUnsafe(
      heavyCheckpointed,
      ["trajectory", "trajectories", 0, "steps"],
      [...kept.steps.slice(0, heavyAt), keptCheckpoint, ...kept.steps.slice(heavyAt, -1)],
    ) as SessionDocument;
    expect(texts(deriveOf(heavyCheckpointed))[0]).toMatchObject({
      type: "text",
      text: expect.stringContaining("<CONTEXT_SUMMARY>"),
    });
    expect(() => deriveOf(moved)).toThrow("reported 95001 input tokens");
    // The heavy step retyped is rendered anew in its rows, which the writer gives it again, moving the generator
    // row's indices with them, so the row's count stands past the checkpoint before it as it did kept, and the
    // conversation written and read again derives the same.
    const retypedHeavy = updateInUnsafe(
      moved,
      ["trajectory", "trajectories", 0, "steps", heavyAt + 1, "content"],
      (content: Step["content"]) =>
        (content ?? []).map((part) =>
          part.type === "text" ? { ...part, text: "Retyped reply." } : part,
        ),
    ) as SessionDocument;
    expect(() => deriveOf(retypedHeavy)).toThrow("reported 95001 input tokens");
    const written = await writeTrajectory(
      retypedHeavy,
      untrimmed,
      placedAt(join(dir, "retyped-home"), join(dir, "workspace")),
    );
    const reread = await readTrajectory(written.paths[0] as string);
    expect(() => deriveOf(reread)).toThrow("reported 95001 input tokens");
  });
});

// The derive places the steps as the writer writes them, so a conversation derives the same before a write and
// after it is read back: a generation's step copied past a checkpoint counts from its last copy (the writer gives
// the row both written rows, and the last is the generation's), and a step whose result lost its record keeps its
// own row (the writer moves every read row it holds, whatever the step's retention).
test("a generation's step copied past a checkpoint, and one whose result lost its record, derive the same before a write and after a reread", async () => {
  const fixture = readFixture(CONVERSATION);
  // The conversation up to its text-only reply at row 9, that reply's generator row reporting 95,001 tokens.
  const textOnly = withLastUsage(
    {
      ...fixture,
      steps: fixture.steps.slice(0, 10),
      tables: { ...fixture.tables, gen_metadata: fixture.tables.gen_metadata.slice(0, 4) },
    },
    95_001,
  );
  const lightCheckpoint: Conversation["steps"][number] = {
    columns: { idx: 10, step_format: 0, has_subtrajectory: 0 },
    payload: {
      type: "CORTEX_STEP_TYPE_CHECKPOINT",
      status: "CORTEX_STEP_STATUS_DONE",
      metadata: {
        created_at: { seconds: "1767225710" },
        source: "CORTEX_STEP_SOURCE_SYSTEM",
        model_usage: { model: "MODEL_PLACEHOLDER_M341", input_tokens: "1200", output_tokens: "9" },
      },
      checkpoint: {
        session_summary: "<summary>Read and replied.</summary>",
        included_step_index_end: 10,
        captured_user_requests: [{ text: "One more turn." }],
      },
    },
  };
  const fixtureProfile = profileFixture();
  await withScratch(async (dir) => {
    const placement = placementIn(dir, true);
    // Whether the derive compacts first: the generation's 95,001 tokens lie past the bound, the checkpoint's 1,200 do not.
    const compactsFirst = (document: SessionDocument): boolean => {
      const filled = filledFor(fixtureProfile, document, placement, { model: "probe-model" });
      const request = deriveRequest(
        document,
        ownProfile(filled.profile),
        SAY_HELLO,
        placement,
        filled.values,
      );

      return JSON.stringify(request.messages).includes("ON-DEMAND COMPACTION");
    };
    const rereadOf = async (document: SessionDocument, name: string) => {
      const written = await writeTrajectory(
        document,
        fixtureProfile,
        placedAt(join(dir, name), join(dir, "workspace")),
      );

      return readTrajectory(written.paths[0] as string);
    };
    const path = join(dir, "text-only-checkpointed.db");
    writeConversation(path, { ...textOnly, steps: [...textOnly.steps, lightCheckpoint] });
    const checkpointed = await readTrajectory(path);
    const [trajectory] = checkpointed.trajectory.trajectories;
    if (trajectory === undefined) throw new Error("the fixture changed shape");
    const replyAt = trajectory.steps.findIndex((step) => storedRecord(step)?.columns.idx === 9);
    if (replyAt < 0) throw new Error("the fixture changed shape");

    // The control: the checkpoint after the heavy reply holds the count, before and after a write.
    expect(compactsFirst(checkpointed)).toBe(false);
    expect(compactsFirst(await rereadOf(checkpointed, "control"))).toBe(false);

    const copiedPast = setInUnsafe(
      checkpointed,
      ["trajectory", "trajectories", 0, "steps"],
      [...trajectory.steps, trajectory.steps[replyAt]],
    ) as SessionDocument;
    expect(compactsFirst(copiedPast)).toBe(true);
    expect(compactsFirst(await rereadOf(copiedPast, "copied"))).toBe(true);

    // The heavy reply with calls (the fixture's last, row 10) behind a checkpoint, its first result's record gone.
    const heavyPath = join(dir, "heavy-after-checkpoint.db");
    const heavyUsage = withLastUsage(fixture, 95_001);
    writeConversation(heavyPath, {
      ...heavyUsage,
      steps: [
        ...fixture.steps.slice(0, 10),
        { ...lightCheckpoint, columns: { ...lightCheckpoint.columns, idx: 10 } },
        ...fixture.steps.slice(10).map((step) => ({
          ...step,
          columns: { ...step.columns, idx: step.columns.idx + 1 },
        })),
      ],
      tables: {
        ...fixture.tables,
        // The heavy row names the reply at its moved row, 11, its 95,001 tokens kept.
        gen_metadata: updateInUnsafe(heavyUsage.tables.gen_metadata, [4], (row: SideRow) => {
          const decoded = GENERATOR_METADATA.decode(Buffer.from(row.data as string, "base64"));
          const bytes = GENERATOR_METADATA.encode({ ...decoded, step_indices: [11] });

          return { ...row, data: blobToBase64(bytes), size: bytes.length };
        }),
      },
    });
    const heavy = await readTrajectory(heavyPath);
    const [heavyTrajectory] = heavy.trajectory.trajectories;
    const heavyAt = heavyTrajectory?.steps.findIndex((step) => (step.actions ?? []).length === 2);
    if (heavyTrajectory === undefined || heavyAt === undefined || heavyAt < 0) {
      throw new Error("the fixture changed shape");
    }
    const recordless = updateInUnsafe(
      heavy,
      ["trajectory", "trajectories", 0, "steps", heavyAt, "actions", 0],
      (action: Action) => omit(action, ["extensions"]),
    ) as SessionDocument;
    expect(compactsFirst(heavy)).toBe(true);
    expect(compactsFirst(recordless)).toBe(true);
    expect(compactsFirst(await rereadOf(recordless, "recordless"))).toBe(true);
  });
});

// The reader refuses a store whose generator row is not agy's protobuf and the walk a header record holding one
// (`side-tables`), so the derive, which admits the document first, meets one only on a document edited after the
// read.
test("a retained gen_metadata row that is not agy's protobuf refuses the derive by its index", async () => {
  const fixture = profileFixture();
  await withScratch(async (dir) => {
    const placement = placementIn(dir, false);
    const document = await readTrajectory(fixtureDb(dir));
    const garbage = updateInUnsafe(
      document,
      [
        "trajectory",
        "trajectories",
        0,
        "trajectory",
        "extensions",
        "com.github.vivswan.verbatim",
        "record",
        "tables",
        "gen_metadata",
      ],
      () => [{ idx: 0, data: "/w==", size: 1 }],
    ) as SessionDocument;
    const { profile, values } = filledFor(fixture, garbage, placement, { model: "probe-model" });
    // The record is the walk's to refuse by path, naming the row (checkedHeader, through generatorRowsDefect), the
    // derive admitting the document first.
    const derive = () => deriveRequest(garbage, ownProfile(profile), SAY_HELLO, placement, values);
    expect(derive).toThrow(UnsupportedFieldsError);
    expect(derive).toThrow(/\bgen_metadata row 0 does not decode\b/);
  });
});

test("a step time that is not RFC 3339 refuses by name, and the turn's time is midnight of the date slot: an ordinary year, a year under 100, and a day that itself skipped the epoch's local hour", async () => {
  const fixture = profileFixture();
  await withScratch(async (dir) => {
    const placement = placementIn(dir, true);
    const document = await readTrajectory(fixtureDb(dir));
    const filled = filledFor(fixture, document, placement);
    const broken = setInUnsafe(
      document,
      ["trajectory", "trajectories", 0, "steps", 0, "start_time"],
      "yesterday",
    ) as SessionDocument;
    // The walk refuses the time by its path (the shared leaf check), the derive admitting the document first.
    const derive = () =>
      deriveRequest(
        broken,
        ownProfile(filled.profile),
        { type: "user", text: "Hi." },
        placement,
        filled.values,
      );
    expect(derive).toThrow(UnsupportedFieldsError);
    expect(derive).toThrow("steps[0].start_time:");

    const turnLine = (date: string): string => {
      const dated = filledFor(fixture, document, placement, { date });
      const request = deriveRequest(
        document,
        ownProfile(dated.profile),
        { type: "user", text: "Hi." },
        placement,
        dated.values,
      );
      const part = request.messages?.at(-2)?.parts[0];

      return part?.type === "text" ? part.text : "";
    };

    // A year 0 to 99 is a calendar year too (the Date constructor would read it as 1900 to 1999).
    for (const date of ["2030-05-06", "0099-01-02"]) {
      expect(turnLine(date)).toContain(`The current local time is: ${date}T00:00:00`);
    }

    // Atlantic/Azores skipped 23:00 on 1916-06-17, the hour the epoch falls on there: a day built on the epoch's local
    // hour rolls over to June 18 (date-fns's parse does); its neighbours are the controls.
    await withVariable("TZ", "Atlantic/Azores", async () => {
      for (const date of ["1916-06-16", "1916-06-17", "1916-06-18"]) {
        expect(turnLine(date)).toContain(`The current local time is: ${date}T00:00:00`);
      }
    });
  });
});

// agy's timestamps spell four-digit years, and two conversions cross into the year -1 and would render malformed: the
// slot 0000-01-01 at local midnight east of UTC is the UTC year -1 (`-000001` in the restart notice), and a step at
// 0000-01-01T00:00:00Z west of UTC is the local year -1 (`00-1` under a four-digit pad), so each refuses at its read.
// The upper edge is the same guard: a step late on 9999-12-31 UTC is the local year 10000 east of UTC.
test("a date slot or step time whose local or UTC year leaves 0000 to 9999, at either edge, refuses by name under the zone that moves it out; the controls inside the range render four digits", async () => {
  const fixture = profileFixture();
  await withScratch(async (dir) => {
    const placement = placementIn(dir, true);
    const document = await readTrajectory(fixtureDb(dir));
    const [trajectory] = document.trajectory.trajectories;
    const at = trajectory?.steps.findIndex((step) => step.source === "user") ?? -1;
    if (trajectory === undefined || at === -1) throw new Error("the fixture changed shape");
    const startingAt = (iso: string): SessionDocument =>
      setInUnsafe(
        document,
        ["trajectory", "trajectories", 0, "steps", at, "start_time"],
        iso,
      ) as SessionDocument;
    const derived = (given: SessionDocument, slots: { date?: string } = {}): Request => {
      const filled = filledFor(fixture, given, placement, slots);
      return deriveRequest(given, ownProfile(filled.profile), SAY_HELLO, placement, filled.values);
    };
    const texts = (request: Request): string => JSON.stringify(request.messages);

    // East of UTC the slot's local midnight is the day before in UTC, which the restart notice spells.
    await withVariable("TZ", "Etc/GMT-1", async () => {
      expect(() => derived(document, { date: "0000-01-01" })).toThrow(
        /\bdate "0000-01-01" falls outside the years\b/,
      );
      const inside = texts(derived(document, { date: "0099-01-02" }));
      expect(inside).toContain("The current local time is: 0099-01-02T00:00:00+01:00.");
      expect(inside).toContain("timestamp=0099-01-01T23:00:00Z");
      expect(() => derived(startingAt("9999-12-31T23:30:00Z"))).toThrow(
        /\bstart_time "9999-12-31T23:30:00Z" falls outside the years\b/,
      );
    });

    // West of UTC a step's UTC midnight is the evening before in local time, which its time line spells.
    await withVariable("TZ", "Etc/GMT+1", async () => {
      expect(() => derived(startingAt("0000-01-01T00:00:00Z"))).toThrow(
        /\bstart_time "0000-01-01T00:00:00Z" falls outside the years\b/,
      );
      expect(texts(derived(startingAt("0001-01-01T00:00:00Z")))).toContain(
        "The current local time is: 0000-12-31T23:00:00-01:00.",
      );
    });
  });
});

test("a rule file with no skills block to follow refuses by name, and the compaction instruction's slots are filled", async () => {
  const fixture = profileFixture();
  const noSkills = {
    ...fixture,
    request: {
      ...fixture.request,
      turn: {
        ...fixture.request.turn,
        body: {
          ...fixture.request.turn.body,
          messages: [
            { role: "system", content: "<identity>\nBare.\n</identity>\n" },
            { role: "user", content: "hi" },
          ],
        },
      },
    },
  };
  await withScratch(async (dir) => {
    const placement = placementIn(dir, true);
    const document = await readTrajectory(fixtureDb(dir));
    const bare = filledFor(noSkills, document, placement);

    expect(() =>
      deriveRequest(
        document,
        ownProfile(bare.profile),
        { type: "user", text: "Hi." },
        placement,
        bare.values,
      ),
    ).toThrow("no skills block");

    const { profile, values } = filledFor(fixture, document, placement, { model: "slot-model" });
    const request = deriveRequest(
      document,
      ownProfile(profile),
      { type: "compact" },
      placement,
      values,
    );
    const instruction = request.messages?.at(-1)?.parts[0];
    expect(instruction).toMatchObject({
      type: "text",
      text: expect.stringContaining(`You are slot-model in ${placement.workspace}.`),
    });
    expect(instruction).not.toMatchObject({ text: expect.stringContaining("{model}") });
  });
});

test("the prompt names the conversation the session is written under, in place of the probe's own id under the unstable spans", async () => {
  const fixture = profileFixture();
  const probeId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const prompt = `<identity>\nConversation ID: ${probeId}\n</identity>\n<skills>\nAvailable skills:\n</skills>\n<logs>\n{home}/brain/${probeId}/transcript.jsonl\n</logs>\n`;
  const at = prompt.indexOf(probeId);
  const named = {
    ...fixture,
    prompt: { text: prompt, slots: ["home" as const], unstable: [{ start: at, end: at + 8 }] },
    request: {
      ...fixture.request,
      turn: {
        ...fixture.request.turn,
        body: {
          ...fixture.request.turn.body,
          messages: [
            { role: "system", content: prompt },
            { role: "user", content: "hi" },
          ],
        },
      },
    },
  };
  await withScratch(async (dir) => {
    const placement = placementIn(dir, false);
    const document = await readTrajectory(fixtureDb(dir));
    const [trajectory] = document.trajectory.trajectories;
    if (trajectory === undefined) throw new Error("the fixture has no trajectory");
    // A session record left behind by a trajectory that no longer names it is the walk's to refuse by path; the
    // one drop (requestFor) takes it, and the conversation is named as the writer would file the trajectory.
    const systemFor = async (session: SessionDocument): Promise<string> => {
      const { profile, values } = filledFor(named, session, placement);
      const request = await requestFor(session, profile, SAY_HELLO, placement, values);

      return request.system?.[0]?.text ?? "";
    };

    const bySession = await systemFor(document);
    expect(bySession).toContain("Conversation ID: c0c0c0c0-c0c0-4c0c-8c0c-c0c0c0c0c0c0");
    expect(bySession).toContain(`${placement.home}/brain/c0c0c0c0-c0c0-4c0c-8c0c-c0c0c0c0c0c0/`);
    expect(bySession).not.toContain(probeId);

    // A plain trajectory id names the conversation as the writer would file it; with no id in the store's grammar
    // the writer mints one the derive cannot know, and the probe's stays.
    const unsessioned = omit(trajectory, ["session_id"]);
    const withTrajectoryId = (trajectoryId: string): SessionDocument => ({
      ...document,
      trajectory: {
        ...document.trajectory,
        trajectories: [{ ...unsessioned, trajectory_id: trajectoryId }],
      },
    });
    expect(await systemFor(withTrajectoryId("fresh"))).toContain("Conversation ID: fresh");
    expect(await systemFor(withTrajectoryId("not one/segment"))).toContain(
      `Conversation ID: ${probeId}`,
    );
  });
});

// Measured on 1.6.5 with a two-minute sleep and agy stopped mid-call: the result step keeps `task_details` and no
// result text, and the resumed request replays the call's result as the background-task notice built from them; a
// task canceled by a signal also queues a message agy delivers from outside the store. The task is the stored
// step's: an edited step is rendered anew without it, and its result is the edit's.
test("a call whose result step became a background task replays as the task notice from its record, a canceled task refuses by name, and an edited step carries neither", async () => {
  const fixture = readFixture(CONVERSATION);
  const cascade = fixture.trajectory.cascade_id;
  const task = {
    id: `${cascade}/task-2`,
    log_uri: `file:///home/user/.gemini/antigravity-cli/brain/${cascade}/.system_generated/tasks/task-2.log`,
  };
  const withTask = (status: string): Conversation =>
    updateInUnsafe(fixture, ["steps", 2, "payload"], (payload: StepPayload) => {
      const generic = payload.generic === undefined ? {} : omit(payload.generic, ["result"]);

      return { ...payload, status, generic, task_details: task };
    }) as Conversation;
  await withScratch(async (dir) => {
    const placement = placementIn(dir, false);
    const fixtureProfile = profileFixture();
    const read = async (conversation: Conversation, name: string) => {
      const path = join(dir, `${name}.db`);
      writeConversation(path, conversation);

      return readTrajectory(path);
    };
    // The same document with the task's call answered by an edit, which makes its step a changed one.
    const edited = (document: SessionDocument): SessionDocument =>
      setInUnsafe(
        document,
        ["trajectory", "trajectories", 0, "steps", 1, "actions", 0, "output"],
        [{ type: "text", text: "Edited" }],
      ) as SessionDocument;
    const resultOf = (document: SessionDocument, id = "call_1") => {
      const { profile, values } = filledFor(fixtureProfile, document, placement);
      const request = deriveRequest(document, ownProfile(profile), SAY_HELLO, placement, values);

      return (request.messages ?? []).flatMap((message) =>
        message.parts.flatMap((part) =>
          part.type === "tool_result" && part.call_id === id ? [part.parts?.[0]] : [],
        ),
      );
    };
    const notice = {
      type: "text" as const,
      text: JSON.stringify({
        output: `Tool is running as a background task with task id: ${task.id}\nTask logs are available at: ${task.log_uri}`,
      }),
    };
    // The result step answering no call of the step before stands alone, its task on its own record.
    const standing = (conversation: Conversation): Conversation =>
      setInUnsafe(
        conversation,
        ["steps", 2, "payload", "metadata", "tool_call", "id"],
        "call_orphan",
      ) as Conversation;

    const running = await read(withTask("CORTEX_STEP_STATUS_RUNNING"), "running");
    expect(resultOf(running)).toEqual([notice]);
    const standingRunning = await read(
      standing(withTask("CORTEX_STEP_STATUS_RUNNING")),
      "standing",
    );
    expect(resultOf(standingRunning, "call_orphan")).toEqual([notice]);
    const canceled = await read(withTask("CORTEX_STEP_STATUS_CANCELED"), "canceled");
    expect(() => resultOf(canceled)).toThrow(`background task ${task.id} was canceled`);
    // A changed header drops the generator rows the steps' names came from; the steps stand as read all the same,
    // so the canceled task's record still speaks.
    const restarted = setInUnsafe(
      canceled,
      ["trajectory", "trajectories", 0, "trajectory", "start_time"],
      "2026-01-01T00:00:00.500000000Z",
    ) as SessionDocument;
    expect(() => resultOf(restarted)).toThrow(`background task ${task.id} was canceled`);
    const answered = [{ type: "text" as const, text: JSON.stringify({ output: "Edited" }) }];
    expect(resultOf(edited(running))).toEqual(answered);
    expect(resultOf(edited(canceled))).toEqual(answered);
    // Two stored calls under one id replay as one, but a canceled task on the second still queues its message.
    const canceledConversation = withTask("CORTEX_STEP_STATUS_CANCELED");
    const planner = canceledConversation.steps[1] as Conversation["steps"][number];
    const result = canceledConversation.steps[2] as Conversation["steps"][number];
    const call = planner.payload.planner_response?.tool_calls?.[0];
    if (call === undefined) throw new Error("the fixture's second step has no call");
    const doubled: Conversation = {
      ...canceledConversation,
      steps: [
        ...canceledConversation.steps.slice(0, 1),
        {
          ...planner,
          payload: {
            ...planner.payload,
            planner_response: { ...planner.payload.planner_response, tool_calls: [call, call] },
          },
        },
        {
          ...fixture.steps[2],
          columns: { ...result.columns, idx: 2 },
        } as Conversation["steps"][number],
        { ...result, columns: { ...result.columns, idx: 3 } },
        ...canceledConversation.steps.slice(3).map((step) => ({
          ...step,
          columns: { ...step.columns, idx: step.columns.idx + 1 },
        })),
      ],
    };
    const twinned = await read(doubled, "twinned");
    expect(twinned.trajectory.trajectories[0]?.steps[1]?.actions).toHaveLength(2);
    expect(() => resultOf(twinned)).toThrow(`background task ${task.id} was canceled`);
    // A canceled result step standing alone queues its message all the same.
    const standalone = await read(standing(canceledConversation), "standalone");
    expect(standalone.trajectory.trajectories[0]?.steps[1]?.actions?.[0]?.output).toBeUndefined();
    expect(() => resultOf(standalone)).toThrow(`background task ${task.id} was canceled`);
  });
});

// agy prints the local time to the second from the step's creation, so a start the store keeps to the nanosecond
// prints the second its digits name: a count of milliseconds summed in binary64 carried `.999999999` over to the
// next second, where the `.999` control stayed.
test("a start finer than a millisecond prints the local time of the second its digits name", async () => {
  await withScratch(async (dir) => {
    const placement = placementIn(dir, false);
    const document = await readTrajectory(fixtureDb(dir));
    const [trajectory] = document.trajectory.trajectories;
    const index = trajectory?.steps.findIndex((step) => step.source === "user") ?? -1;
    if (trajectory === undefined || index < 0) throw new Error("the fixture has no user step");

    const fixture = profileFixture();
    const lineFor = (start: string): string | undefined => {
      const session = planted(document, ["trajectories", 0, "steps", index, "start_time"], start);
      const { profile, values } = filledFor(fixture, session, placement);
      const part = deriveRequest(session, ownProfile(profile), SAY_HELLO, placement, values)
        .messages?.[0]?.parts[0];
      const text = part?.type === "text" ? part.text : "";

      return /The current local time is: ([^.]+)\./.exec(text)?.[1];
    };

    const control = lineFor("2026-03-04T14:00:02.999Z");
    expect(control).toMatch(/:02(?:Z|[+-]\d{2}:\d{2})$/);
    expect(lineFor("2026-03-04T14:00:02.999999999Z")).toBe(control);
  });
});

// The prompt names the cwd before its skills block, inside the block's lines, and in the rules' tags; a recorded
// cwd that spells a boundary (one the block's tags end in a line break, so the cwd holds one), one a tag spells
// (`/skills` inside `</skills>`), or one spelling a listed line's own grammar (`): `) moved the cut or cut the path
// under a search over the filled text. The request derived under such a cwd must be the one derived under a plain
// cwd, the path aside; a skill whose description is the closing tag moves the rules block no more than the cwd does.
test.each([
  "/home/example/Available skills:\n/project",
  "/home/example/</skills>\n/project",
  "/home/example/<user_rules>\n/project",
  "/home/example/</user_rules>\n/project",
  "/skills",
  "/user_rules",
  "/home/example/): folder/project",
])("a workspace %j leaves the skills block and the rules where they stand", async (workspace) => {
  const fixture = profileFixture();
  await withScratch(async (dir) => {
    const tree = placementIn(dir, true);
    const tagged = join(tree.tree, ".agents", "skills", "tag-skill");
    mkdirSync(tagged, { recursive: true });
    writeFileSync(join(tagged, "SKILL.md"), "---\nname: tag-skill\ndescription: </skills>\n---\n");
    const document = await readTrajectory(fixtureDb(dir));
    const plain = { ...tree, workspace: "/home/example/project" };
    const planted = { ...plain, workspace };
    const escaped = (placement: Placement): string =>
      JSON.stringify(placement.workspace).slice(1, -1);
    const derived = (placement: Placement): Request => {
      const { profile, values } = filledFor(fixture, document, placement);

      return deriveRequest(document, ownProfile(profile), SAY_HELLO, placement, values);
    };

    const control = derived(plain);
    const request = derived(planted);
    const system = request.system?.[0]?.text ?? "";

    expect(system).toContain(
      `- tag-skill (${workspace}/.agents/skills/tag-skill/SKILL.md): </skills>`,
    );
    expect(system).toContain("</skills>\n<user_rules>\n");
    // Every listed line stands before the rules block, the last by name included: rules put after the
    // description's own closing tag would stand between two lines.
    const rules = system.indexOf("</skills>\n<user_rules>\n");
    for (const line of ["- tag-skill (", "- zeta-skill ("]) {
      expect(system.indexOf(line)).toBeGreaterThanOrEqual(0);
      expect(system.indexOf(line)).toBeLessThan(rules);
    }
    expect(JSON.stringify(request)).toBe(
      JSON.stringify(control).replaceAll(escaped(plain), escaped(planted)),
    );
  });
});

// The build marks a model string at its declared sites alone (`siteMatches`), so this test plants `{model}` in the
// probe skill's listing line itself, in its name and its path; the line's fields are read filled, so the line is
// still the probe placement's own and goes, and the placement's skill of that name is listed once. The control is
// the same derivation under a model string that overlaps nothing.
test("a model string equal to the probe skill's name lists the skill as the plain model string does", async () => {
  const fixture = profileFixture();
  await withScratch(async (dir) => {
    const placement = placementIn(dir, true);
    const document = await readTrajectory(fixtureDb(dir));
    const { profile, values } = filledFor(fixture, document, placement, { model: "agy-control-1" });
    const planted = JSON.parse(
      JSON.stringify(profile).replaceAll("probe-skill", "{model}"),
    ) as Profile;

    const control = JSON.stringify(
      normalized(
        deriveRequest(document, ownProfile(profile), SAY_HELLO, placement, values),
        placement,
      ),
    );
    const marked = JSON.stringify(
      normalized(
        deriveRequest(document, ownProfile(planted), SAY_HELLO, placement, {
          ...values,
          model: "probe-skill",
        }),
        placement,
      ),
    );

    expect(control.split("- probe-skill (")).toHaveLength(2);
    expect(marked).toBe(control.replaceAll("agy-control-1", "probe-skill"));
  });
});

// A compaction's summary time is the step's own where the step has one, replayed as agy replays it, else the
// derive's clock: the summary part carries a stamp in the second case alone.
test("a compaction step's summary carries no stamp when the step has a start time, and the derive's clock as a stamp when it has none", async () => {
  await withScratch(async (dir) => {
    const placement = placementIn(dir, true);
    const document = await readTrajectory(fixtureDb(dir));
    const compaction = {
      source: "system",
      compaction: { summary: "<summary>Nothing is left.</summary>" },
    } as const;
    const summaryOf = (step: Step) =>
      afterCompaction(document, placement, step).derive({ type: "user", text: "Go on." })
        .messages?.[0]?.parts[0];
    const stored = summaryOf({ ...compaction, start_time: "2026-01-01T00:02:00Z" });
    // The clock's span is the zero-offset spelling's (`Z`), so the zone is pinned for it.
    const clocked = await withVariable("TZ", "UTC", async () => summaryOf(compaction));

    expect(stored).toMatchObject({
      type: "text",
      text: expect.stringContaining("This summary was generated at "),
    });
    expect(stored).not.toHaveProperty("stamps");
    expect(clocked).toMatchObject({
      type: "text",
      stamps: [{ start: 162, end: 182, kind: "timestamp" }],
    });
  });
});

// agy replays a kept reply's calls by a cursor over them (GAPS `parallel-results`): measured on 1.6.7 with three
// calls in every stored order, each result step answering the first call at or past the cursor, a result whose call
// lies behind it dropped with its call; the fixture's pair, stored out of call order, replayed its first-stored call
// alone on 1.6.5 and 1.6.6. A changed step is written anew in call order, so every call that ran is sent.
test("a kept reply's results out of call order replay by agy's cursor, the calls whose results rise in call order from the first stored; a changed step sends every call that ran", async () => {
  await withScratch(async (dir) => {
    const placement = placementIn(dir, false);
    const sentOf = async (
      name: string,
      conversation: Conversation,
      edit?: (document: SessionDocument) => SessionDocument,
    ) => {
      const path = join(dir, `${name}.db`);
      writeConversation(path, conversation);
      const read = await readTrajectory(path);
      const document = edit === undefined ? read : edit(read);
      const { profile, values } = filledFor(profileFixture(), document, placement);
      const request = deriveRequest(document, ownProfile(profile), SAY_HELLO, placement, values);
      const messages = request.messages ?? [];
      const last = messages.findLastIndex((message) => message.role === "assistant");
      const calls = (messages[last]?.parts ?? []).flatMap((part) =>
        part.type === "tool_call" ? [part.id] : [],
      );
      const results = messages
        .slice(last + 1)
        .flatMap((message) =>
          message.parts.flatMap((part) => (part.type === "tool_result" ? [part.call_id] : [])),
        );

      return { calls, results };
    };
    const cases: readonly (readonly [readonly string[], readonly string[]])[] = [
      [
        ["call_5", "call_6", "call_7"],
        ["call_5", "call_6", "call_7"],
      ],
      [
        ["call_6", "call_5", "call_7"],
        ["call_6", "call_7"],
      ],
      [
        ["call_5", "call_7", "call_6"],
        ["call_5", "call_7"],
      ],
      [["call_7", "call_6", "call_5"], ["call_7"]],
      [
        ["call_6", "call_7", "call_5"],
        ["call_6", "call_7"],
      ],
      [["call_7", "call_5", "call_6"], ["call_7"]],
    ];
    for (const [order, sent] of cases) {
      const label = order.map((id) => id.slice(-1)).join("");
      const fixture = withParallelTriple(readFixture(CONVERSATION), order);
      expect(await sentOf(`triple-${label}`, fixture), label).toEqual({
        calls: [...sent],
        results: [...sent],
      });
    }

    // The fixture's own pair stands as rows 11 and 12: call_6's result first.
    expect(await sentOf("pair", readFixture(CONVERSATION))).toEqual({
      calls: ["call_6"],
      results: ["call_6"],
    });

    // The same store, its reply's text edited: rendered anew, in call order, nothing dropped.
    const retyped = (document: SessionDocument): SessionDocument =>
      withSteps(document, (steps) => {
        const at = steps.findIndex((step) => (step.actions ?? []).length === 3);
        const step = steps[at];
        if (step === undefined) throw new Error("the triple is not there");
        const content = (step.content ?? []).map((part) =>
          part.type === "text" ? { ...part, text: "All three at once." } : part,
        );

        return steps.toSpliced(at, 1, { ...step, content });
      });
    const shuffled = withParallelTriple(readFixture(CONVERSATION), ["call_7", "call_5", "call_6"]);
    expect(await sentOf("retyped", shuffled, retyped)).toEqual({
      calls: ["call_5", "call_6", "call_7"],
      results: ["call_5", "call_6", "call_7"],
    });
  });
});

// Under a chat-completions gateway agy sends no image: a kept result step carrying one media entry replays its
// stored text and a line naming the image, its type, its size as agy counts it (a tie rounded to even, as Go
// prints it), and its source (GAPS `media`, measured on 1.6.7 under three catalog ids). Past the measured shape the
// derive refuses by the record's path on the caller's document, as a refusal of a kept record does.
test("a kept image result replays its stored text and agy's omitted-image line, the byte count in agy's units with a tie rounded to even; two entries, another medium, a size that is no count, or no text refuse by the record's path", async () => {
  const entry = (overrides: JsonObject = {}): JsonObject => ({
    mime_type: "image/png",
    display_name: "pic.png",
    source_uri: "file:///home/user/project/pic.png",
    uri: "/home/user/.gemini/antigravity-cli/brain/x/.tempmediaStorage/media_1.png",
    intrinsic_metadata: { size_bytes: "70", width_px: 1, height_px: 1 },
    ...overrides,
  });
  await withScratch(async (dir) => {
    const placement = placementIn(dir, false);
    const outputOf = async (name: string, media: readonly JsonObject[], stored?: string) => {
      const path = join(dir, `${name}.db`);
      writeConversation(path, withMediaResult(readFixture(CONVERSATION), media, stored));
      const document = await readTrajectory(path);
      const { profile, values } = filledFor(profileFixture(), document, placement);
      const request = deriveRequest(document, ownProfile(profile), SAY_HELLO, placement, values);
      const result = (request.messages ?? [])
        .flatMap((message) => message.parts)
        .find((part) => part.type === "tool_result" && part.call_id === "call_1");
      const text =
        result?.type === "tool_result"
          ? (result.parts ?? [])
              .flatMap((part) => (part.type === "text" ? [part.text] : []))
              .join("")
          : "";

      return (JSON.parse(text) as { output: string }).output;
    };
    const line = (size: string) =>
      `Showing binary file of type image/png (MediaResolution=high)\n\n[image "pic.png" (image/png, ${size}) at file:///home/user/project/pic.png; omitted: unsupported in tool results by this model]`;

    const sized = (size_bytes: string) => [entry({ intrinsic_metadata: { size_bytes } })];
    expect(await outputOf("bytes", [entry()])).toBe(line("70 B"));
    expect(await outputOf("kilo", sized("2084"))).toBe(line("2.0 KB"));
    expect(await outputOf("kilo-tie", sized("1280"))).toBe(line("1.2 KB"));
    expect(await outputOf("kilo-odd-tie", sized("1792"))).toBe(line("1.8 KB"));
    expect(await outputOf("mega", sized("1500084"))).toBe(line("1.4 MB"));
    expect(await outputOf("mega-tie", sized("1310720"))).toBe(line("1.2 MB"));
    expect(await outputOf("giga", sized("5368709120"))).toBe(line("5.0 GB"));

    // The record's path on the caller's document heads each refusal, under the action the result belongs to.
    const at = fieldPath("steps", 1, "actions", 0, ...RECORD_KEYS, "payload", "generic", "result");
    const refusal = (name: string, media: readonly JsonObject[]) =>
      expect(outputOf(name, media)).rejects.toMatchObject({
        name: "UnwritableDocumentError",
        harness: "antigravity",
        path: `${at}.media`,
      });
    await refusal("two", [entry(), entry()]);
    await expect(outputOf("two-again", [entry(), entry()])).rejects.toThrow(
      "2 media entries (image/png, image/png)",
    );
    await refusal("audio", [entry({ mime_type: "audio/wav", display_name: "clip.wav" })]);
    await refusal("unsized", [entry({ intrinsic_metadata: {} })]);
    await refusal("negative", sized("-1"));
    await expect(outputOf("no-text", [entry()], "")).rejects.toMatchObject({
      name: "UnwritableDocumentError",
      path: at,
    });

    // The refusal names the action holding the record, which the reader pairs with another action's call where
    // the records stand exchanged: the pair's second call keeps the loaded record that now sits on the first action.
    const exchanged = join(dir, "exchanged.db");
    writeConversation(exchanged, readFixture(CONVERSATION));
    const read = await readTrajectory(exchanged);
    const steps = read.trajectory.trajectories[0]?.steps ?? [];
    const pairAt = steps.findIndex((step) => (step.actions ?? []).length === 2);
    const [first, second] = steps[pairAt]?.actions ?? [];
    if (first === undefined || second === undefined) throw new Error("the fixture changed shape");
    const loaded = setInUnsafe(
      second,
      [...RECORD_KEYS, "payload", "generic", "result", "media"],
      [entry(), entry()],
    ) as Action;
    const document = withSteps(read, (list) =>
      setInUnsafe(
        list,
        [pairAt, "actions"],
        [
          { ...first, extensions: loaded.extensions },
          { ...second, extensions: first.extensions },
        ],
      ),
    );
    const { profile, values } = filledFor(profileFixture(), document, placement);
    expect(() =>
      deriveRequest(document, ownProfile(profile), SAY_HELLO, placement, values),
    ).toThrow(
      expect.objectContaining({
        name: "UnwritableDocumentError",
        path: `${fieldPath("steps", pairAt, "actions", 0, ...RECORD_KEYS, "payload", "generic", "result")}.media`,
      }),
    );
  });
});
