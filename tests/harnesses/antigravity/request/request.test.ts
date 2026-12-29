// The derived request is served as what agy would send; a rule that drifted from agy's wrapping of a user turn, a
// tool result, the rule files, or the skills list would pass every other test and only show as a live diff. The
// profile reaches the derive filled, as the CLI and the build hand it, so every test fills the fixture first.
import { expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, sep } from "node:path";
import { UnwritableDocumentError } from "../../../../src/atif/document/model.ts";
import {
  deriveRequest,
  unstableSpan,
  withSkills,
} from "../../../../src/harnesses/antigravity/request/request.ts";
import { readTrajectory } from "../../../../src/harnesses/antigravity/session/read.ts";
import type { Placement, SessionDocument } from "../../../../src/harnesses/contract/records.ts";
import { openaiChat } from "../../../../src/request/openai-chat.ts";
import type { Request } from "../../../../src/request/records.ts";
import { gapRows } from "../../../helpers/gaps_rows.ts";
import { vary } from "../../../helpers/variation.ts";
import { FIXTURES, filledFor, fixtureDb, profileFixture, withScratch } from "../harness/shared.ts";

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

  return { home, osHome: home, workspace };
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

test("the fixture conversation plus one user turn derives the expected request", async () => {
  const fixture = await profileFixture();
  const expected = (await Bun.file(join(FIXTURES, "request.json")).json()) as Request;
  await withScratch(async (dir) => {
    const placement = placementIn(dir, true);
    const document = await readTrajectory(fixtureDb(dir));
    const { profile, values } = filledFor(fixture, document, placement);

    const request = deriveRequest(document, profile, SAY_HELLO, placement, values);
    const { tools, ...rest } = normalized(request, placement);

    expect(tools).toEqual(profile.tools);
    expect(rest).toEqual(expected);

    // agy's cwd and home never end in a separator, so a placement spelled with them, filled and derived as the
    // CLI would, derives the same request.
    const slashed = {
      home: `${placement.home}/`,
      osHome: `${placement.osHome}/`,
      workspace: `${placement.workspace}/`,
    };
    const slashedFill = filledFor(fixture, document, slashed);
    expect(
      deriveRequest(document, slashedFill.profile, SAY_HELLO, slashed, slashedFill.values),
    ).toEqual(request);
  });
});

// At the filesystem root a filled skill path opens with a double slash; the skills rebuild must still tell the
// workspace's own line apart and spell a kept built-in line from the root. The rebuild is pure, so it is exercised
// on the lines a root placement fills and the skills a placement would hand it, and no host path is read: the
// filesystem spies see the derive read a real placement first (the control) and nothing afterwards.
test("the skills rebuild at the filesystem root drops the workspace's own line and spells a kept line from the root, reading no host path", async () => {
  const fixture = await profileFixture();
  const reads = [spyOn(fs, "existsSync"), spyOn(fs, "readdirSync"), spyOn(fs, "readFileSync")];
  try {
    await withScratch(async (dir) => {
      const placement = placementIn(dir, true);
      const document = await readTrajectory(fixtureDb(dir));
      const { profile, values } = filledFor(fixture, document, placement);
      deriveRequest(document, profile, SAY_HELLO, placement, values);
    });
    expect(reads.some((spy) => spy.mock.calls.length > 0)).toBe(true);
    for (const spy of reads) spy.mockClear();

    const zeta = {
      name: "zeta-skill",
      path: "/.agents/skills/zeta-skill/SKILL.md",
      description: "A skill that sorts last by name.",
    };
    const atRootWorkspace = `<skills>\nAvailable skills:\n${GUIDE_SPELLED}\n${PROBE_AT_ROOT}\n</skills>\n`;
    expect(withSkills(atRootWorkspace, "/", [zeta])).toBe(
      `<skills>\nAvailable skills:\n${GUIDE_SPELLED}\n- zeta-skill (/.agents/skills/zeta-skill/SKILL.md): A skill that sorts last by name.\n</skills>\n`,
    );

    const atRootHome = `<skills>\nAvailable skills:\n${GUIDE_AT_ROOT}\n- probe-skill (/repo/example/.agents/skills/probe-skill/SKILL.md): A probe skill that says hello.\n</skills>\n`;
    expect(withSkills(atRootHome, "/repo/example", [])).toBe(
      `<skills>\nAvailable skills:\n${GUIDE_SPELLED}\n</skills>\n`,
    );

    for (const spy of reads) expect(spy).toHaveBeenCalledTimes(0);
  } finally {
    for (const spy of reads) spy.mockRestore();
  }
});

test("the time slots are the local wall clock with offset and UTC seconds, as agy prints them", async () => {
  await withScratch(async (dir) => {
    const placement = placementIn(dir, true);
    const document = await readTrajectory(fixtureDb(dir));
    const { profile, values } = filledFor(await profileFixture(), document, placement);
    const request = deriveRequest(document, profile, SAY_HELLO, placement, values);
    const texts = JSON.stringify(request.messages);

    expect(texts).toMatch(
      /The current local time is: \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}\./,
    );
    expect(texts).toMatch(/timestamp=\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z sender=system/);
  });
});

// agy keeps the store and the app data under HOME alone, so a harness home apart from the OS home is no agy run.
test("a placement whose harness home is not its OS home is refused by name before anything is derived; the one-directory placement derives", async () => {
  await withScratch(async (dir) => {
    const placement = placementIn(dir, true);
    const document = await readTrajectory(fixtureDb(dir));
    const { profile, values } = filledFor(await profileFixture(), document, placement);
    const apart = { ...placement, osHome: join(dir, "other") };
    const spelled = { ...placement, osHome: `${placement.home}${sep}.${sep}` };

    expect(() => deriveRequest(document, profile, SAY_HELLO, apart, values)).toThrow(
      "the harness home must be the OS home",
    );
    expect(deriveRequest(document, profile, SAY_HELLO, spelled, values)).toEqual(
      deriveRequest(document, profile, SAY_HELLO, placement, values),
    );
  });
});

test("a workspace without rule files gets no user_rules block, and an empty history gets the settings change and no restart notice", async () => {
  await withScratch(async (dir) => {
    const placement = placementIn(dir, false);
    const empty: SessionDocument = {
      trajectory: {
        meta: { schema_version: "ATIF-v2.0", document_type: "trajectories" },
        sessions: [],
        trajectories: [
          {
            type: "trajectory",
            trajectory_id: "fresh",
            trajectory: { agent: { name: "example-agent", model: { name: "example-model" } } },
            steps: [],
          },
        ],
        extensions: [],
      },
      blobs: new Map(),
    };
    const { profile, values } = filledFor(await profileFixture(), empty, placement);

    const request = deriveRequest(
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
    const { profile, values } = filledFor(await profileFixture(), document, placement);
    const [trajectory] = document.trajectory.trajectories;
    if (trajectory === undefined) throw new Error("the fixture has no trajectory");
    const withTrajectories = (list: readonly (typeof trajectory)[]): SessionDocument => ({
      ...document,
      trajectory: { ...document.trajectory, trajectories: [...list] },
    });
    const nameless = withTrajectories([
      {
        ...trajectory,
        steps: trajectory.steps.map(({ model: _model, ...step }) => step),
      },
    ]);
    const none = withTrajectories([]);
    const doubled = withTrajectories([trajectory, trajectory]);
    const uncompacted = { ...profile, request: { ...profile.request, compact: null } };
    const turn = { type: "user", text: "Hi." } as const;

    expect(() => deriveRequest(nameless, profile, turn, placement, {})).toThrow("names no model");
    // A meta-only document is unwritable the way every plug-in says it, with the model given so modelOf is not
    // what finds out: the shared class, so the CLI exits 1 as it does for the other harnesses, not 2.
    const unwritable = (run: () => unknown): string => {
      try {
        run();
      } catch (error) {
        if (error instanceof UnwritableDocumentError) return error.message;
        throw error;
      }

      throw new Error("derived a request from a document with no trajectory");
    };
    expect(unwritable(() => deriveRequest(none, profile, turn, placement, values))).toBe(
      "verbatim cannot write the document: the document holds no trajectory",
    );
    expect(unwritable(() => deriveRequest(doubled, profile, turn, placement, values))).toBe(
      "verbatim cannot write the document: antigravity derives one trajectory per conversation; the document has 2",
    );
    expect(() =>
      deriveRequest(document, uncompacted, { type: "compact" }, placement, values),
    ).toThrow("no compaction request");
  });
});

test("the caller's model and date slots win over the trajectory's model and today", async () => {
  const fixture = await profileFixture();
  await withScratch(async (dir) => {
    const placement = placementIn(dir, true);
    const document = await readTrajectory(fixtureDb(dir));
    const fixed = filledFor(fixture, document, placement, {
      model: "slot-model",
      date: "2030-05-06",
    });

    const request = deriveRequest(document, fixed.profile, SAY_HELLO, placement, fixed.values);
    const newTurn = request.messages?.at(-2)?.parts[0];

    expect(request.model).toBe("slot-model");
    expect(newTurn).toMatchObject({
      type: "text",
      text: expect.stringContaining("The current local time is: 2030-05-06T"),
    });

    for (const [date, refusal] of [
      ["May 6", "not YYYY-MM-DD"],
      ["2030-02-30", "not a calendar date"],
    ] as const) {
      const { profile, values } = filledFor(fixture, document, placement, { date });
      expect(() =>
        deriveRequest(document, profile, { type: "user", text: "Hi." }, placement, values),
      ).toThrow(refusal);
    }
  });
});

test("an action with no output and no error gets no tool result message, as the writer writes none", async () => {
  await withScratch(async (dir) => {
    const placement = placementIn(dir, true);
    const document = await readTrajectory(fixtureDb(dir));
    const [trajectory] = document.trajectory.trajectories;
    const steps = [...(trajectory?.steps ?? [])];
    const planner = steps[1];
    const [action] = planner?.actions ?? [];
    if (trajectory === undefined || planner === undefined || action === undefined) {
      throw new Error("the fixture changed shape");
    }

    const { output: _dropped, ...pending } = action;
    steps[1] = { ...planner, actions: [pending] };
    const edited = {
      ...document,
      trajectory: { ...document.trajectory, trajectories: [{ ...trajectory, steps }] },
    };
    const { profile, values } = filledFor(await profileFixture(), edited, placement);

    const request = deriveRequest(
      edited,
      profile,
      { type: "user", text: "Go on." },
      placement,
      values,
    );
    const kinds = (request.messages ?? []).map((message) => message.parts[0]?.type);

    expect(kinds.slice(0, 4)).toEqual(["text", "text", "text", "tool_result"]);
  });
});

test("a compaction turn sends the history behind the compaction body's opening, the /compact turn, the notice, and agy's summary instruction", async () => {
  await withScratch(async (dir) => {
    const placement = placementIn(dir, true);
    const document = await readTrajectory(fixtureDb(dir));
    const { profile, values } = filledFor(await profileFixture(), document, placement);

    const request = deriveRequest(document, profile, { type: "compact" }, placement, values);
    const texts = (request.messages ?? []).map((message) => message.parts[0]);

    expect(texts[0]).toMatchObject({ type: "text", text: "Continue" });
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
    expect(texts.at(-1)).not.toMatchObject({ text: expect.stringContaining("{date}") });
    // The compaction body's opening stands in for the history's first user message; the notice and the
    // instruction close the turn, each naming its kind.
    const origins = (request.messages ?? []).map((message) => message.origin);
    expect(origins[0]).toEqual({ from: "injected", kind: "compaction-opening" });
    expect(origins.slice(-2)).toEqual([
      { from: "injected", kind: "resume-notice" },
      { from: "injected", kind: "compaction-instruction" },
    ]);
  });
});

test("after a compaction step the history is one context summary and what followed", async () => {
  await withScratch(async (dir) => {
    const placement = placementIn(dir, true);
    const document = await readTrajectory(fixtureDb(dir));
    const [trajectory] = document.trajectory.trajectories;
    if (trajectory === undefined) throw new Error("the fixture has no trajectory");

    const compacted = {
      ...document,
      trajectory: {
        ...document.trajectory,
        trajectories: [
          {
            ...trajectory,
            steps: [
              ...trajectory.steps.slice(0, 5),
              {
                source: "system" as const,
                start_time: "2026-01-01T00:02:00Z",
                compaction: { summary: "<summary>Nothing is left.</summary>" },
              },
              { source: "user" as const, content: [{ type: "text" as const, text: "And then?" }] },
            ],
          },
        ],
      },
    };
    const { profile, values } = filledFor(await profileFixture(), compacted, placement);

    const request = deriveRequest(
      compacted,
      profile,
      { type: "user", text: "Go on." },
      placement,
      values,
    );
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
    const again = deriveRequest(compacted, profile, { type: "compact" }, placement, values);
    expect(again.messages?.[0]?.parts[0]).toMatchObject({
      text: expect.stringMatching(/^<CONTEXT_SUMMARY>\n/),
    });
    expect(again.messages?.at(-1)?.parts[0]).toMatchObject({
      text: expect.stringContaining("ON-DEMAND COMPACTION:"),
    });
  });
});

test("the skills block keeps its shape with one newline before its close, with no workspace skill, sorts by name, and keeps agy's content-list spelling on the wire", async () => {
  const fixture = await profileFixture();
  const tight = {
    ...fixture,
    request: {
      ...fixture.request,
      turn: {
        ...fixture.request.turn,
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
  };
  await withScratch(async (dir) => {
    const placement = {
      home: join(dir, "home"),
      osHome: join(dir, "home"),
      workspace: join(dir, "bare"),
    };
    mkdirSync(placement.workspace, { recursive: true });
    const document = await readTrajectory(fixtureDb(dir));
    const { profile, values } = filledFor(tight, document, placement);

    const request = deriveRequest(
      document,
      profile,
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

test("a step time that is not RFC 3339 refuses by name, and the turn's time is midnight of the date slot", async () => {
  const fixture = await profileFixture();
  await withScratch(async (dir) => {
    const placement = placementIn(dir, true);
    const document = await readTrajectory(fixtureDb(dir));
    const [trajectory] = document.trajectory.trajectories;
    const [first, ...rest] = trajectory?.steps ?? [];
    if (trajectory === undefined || first === undefined)
      throw new Error("the fixture changed shape");

    const broken = {
      ...document,
      trajectory: {
        ...document.trajectory,
        trajectories: [{ ...trajectory, steps: [{ ...first, start_time: "yesterday" }, ...rest] }],
      },
    };
    const filled = filledFor(fixture, document, placement);
    expect(() =>
      deriveRequest(
        broken,
        filled.profile,
        { type: "user", text: "Hi." },
        placement,
        filled.values,
      ),
    ).toThrow('start_time "yesterday"');

    const dated = filledFor(fixture, document, placement, { date: "2030-05-06" });
    const request = deriveRequest(
      document,
      dated.profile,
      { type: "user", text: "Hi." },
      placement,
      dated.values,
    );
    expect(request.messages?.at(-2)?.parts[0]).toMatchObject({
      text: expect.stringContaining("The current local time is: 2030-05-06T00:00:00"),
    });
  });
});

test("a rule file with no skills block to follow refuses by name, and the compaction instruction's slots are filled", async () => {
  const fixture = await profileFixture();
  const noSkills = {
    ...fixture,
    request: {
      ...fixture.request,
      turn: {
        ...fixture.request.turn,
        messages: [
          { role: "system", content: "<identity>\nBare.\n</identity>\n" },
          { role: "user", content: "hi" },
        ],
      },
    },
  };
  await withScratch(async (dir) => {
    const placement = placementIn(dir, true);
    const document = await readTrajectory(fixtureDb(dir));
    const bare = filledFor(noSkills, document, placement);

    expect(() =>
      deriveRequest(document, bare.profile, { type: "user", text: "Hi." }, placement, bare.values),
    ).toThrow("no skills block");

    const { profile, values } = filledFor(fixture, document, placement, { model: "slot-model" });
    const request = deriveRequest(document, profile, { type: "compact" }, placement, values);
    const instruction = request.messages?.at(-1)?.parts[0];
    expect(instruction).toMatchObject({
      type: "text",
      text: expect.stringContaining(`You are slot-model in ${placement.workspace}.`),
    });
    expect(instruction).not.toMatchObject({ text: expect.stringContaining("{model}") });
  });
});

test("the prompt names the conversation the session is written under, in place of the probe's own id under the unstable spans", async () => {
  const fixture = await profileFixture();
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
        messages: [
          { role: "system", content: prompt },
          { role: "user", content: "hi" },
        ],
      },
    },
  };
  await withScratch(async (dir) => {
    const placement = placementIn(dir, false);
    const document = await readTrajectory(fixtureDb(dir));
    const [trajectory] = document.trajectory.trajectories;
    if (trajectory === undefined) throw new Error("the fixture has no trajectory");
    const systemFor = (session: SessionDocument): string => {
      const { profile, values } = filledFor(named, session, placement);
      return deriveRequest(session, profile, SAY_HELLO, placement, values).system?.[0]?.text ?? "";
    };

    const bySession = systemFor(document);
    expect(bySession).toContain("Conversation ID: c0c0c0c0-c0c0-4c0c-8c0c-c0c0c0c0c0c0");
    expect(bySession).toContain(`${placement.home}/brain/c0c0c0c0-c0c0-4c0c-8c0c-c0c0c0c0c0c0/`);
    expect(bySession).not.toContain(probeId);

    // With no UUID to name the conversation by, the writer mints one the derive cannot know; the probe's stays.
    const { session_id: _session, ...unsessioned } = trajectory;
    const unnamed = {
      ...document,
      trajectory: {
        ...document.trajectory,
        trajectories: [{ ...unsessioned, trajectory_id: "fresh" }],
      },
    };
    expect(systemFor(unnamed)).toContain(`Conversation ID: ${probeId}`);
  });
});

// An unstable span is named by the token the store's grammar owns around it on both sides, with the kind of its
// GAPS.md row: the conversation id agy spells in its prompt, and the wall clock it stamps into a turn, whose seconds
// alone the two runs differ in; a kind with no row fails the end-to-end GAPS check, and a place no grammar holds
// fails the build naming both runs' slices.
test.each([
  {
    first: "The current local time is: 2026-03-04T09:00:07-05:00",
    second: "The current local time is: 2026-03-04T09:00:12-05:00",
    named: { start: 27, end: 52, kind: "timestamp" },
  },
  {
    first: "Conversation ID: c0c0c0c0-c0c0-4c0c-8c0c-c0c0c0c0c0c0",
    second: "Conversation ID: d1d1d1d1-d1d1-4d1d-8d1d-d1d1d1d1d1d1",
    named: { start: 17, end: 53, kind: "conversation-id" },
  },
])(
  "$first against $second is the token $named.start..$named.end, a $named.kind",
  ({ first, second, named }) => {
    expect(unstableSpan(vary(first, second))).toEqual(named);
    expect(gapRows("antigravity", "unstable").has(named.kind)).toBe(true);
  },
);

test.each([
  { first: "on Sat Dec 27 2026 the run", second: "on Sat Dec 28 2026 the run" },
  { first: "at 12026-03-04T09:00:07.000Z the run", second: "at 12026-03-04T09:00:12.000Z the run" },
])(
  "$first against $second is refused with both slices, the control for the naming",
  ({ first, second }) => {
    expect(() => unstableSpan(vary(first, second))).toThrow("which no rule names");
  },
);
