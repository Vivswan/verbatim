// The derived request is served as what agy would send; a rule that drifted from agy's wrapping of a user turn, a
// tool result, the rule files, or the skills list would pass every other test and only show as a live diff.
import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { deriveRequest } from "../../../src/harnesses/antigravity/request.ts";
import { readTrajectory } from "../../../src/harnesses/antigravity/session/read.ts";
import type { Placement, SessionDocument } from "../../../src/harnesses/records.ts";
import type { Request } from "../../../src/request/records.ts";
import { FIXTURES, fixtureDb, profileFixture, withScratch } from "./shared.ts";

const RULES = "# AGENTS.md\n\nAnswer in one short line.\n";
const SKILLS: readonly (readonly [string, string])[] = [
  ["probe-skill", "A probe skill that says hello."],
  ["zeta-skill", "The last skill by name."],
];
const LINE_ENDS = ["\n", "\r\n"];
const LOCAL_TIME = /The current local time is: [^.]+\./g;
const UTC_TIME = /timestamp=\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z/g;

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

  return { home, workspace };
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
  const profile = await profileFixture();
  const expected = (await Bun.file(join(FIXTURES, "request.json")).json()) as Request;
  await withScratch(async (dir) => {
    const placement = placementIn(dir, true);
    const document = await readTrajectory(fixtureDb(dir));

    const request = deriveRequest(
      document,
      profile,
      { type: "user", text: "Say hello." },
      placement,
      {},
    );
    const { tools, ...rest } = normalized(request, placement);

    expect(tools).toEqual(profile.tools);
    expect(rest).toEqual(expected);

    // agy's cwd never ends in a separator, so a workspace spelled with one derives the same request.
    const slashed = { ...placement, workspace: `${placement.workspace}/` };
    expect(
      deriveRequest(document, profile, { type: "user", text: "Say hello." }, slashed, {}),
    ).toEqual(request);
  });
});

test("the time slots are the local wall clock with offset and UTC seconds, as agy prints them", async () => {
  const profile = await profileFixture();
  await withScratch(async (dir) => {
    const placement = placementIn(dir, true);
    const document = await readTrajectory(fixtureDb(dir));
    const request = deriveRequest(
      document,
      profile,
      { type: "user", text: "Say hello." },
      placement,
      {},
    );
    const texts = JSON.stringify(request.messages);

    expect(texts).toMatch(
      /The current local time is: \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}\./,
    );
    expect(texts).toMatch(/timestamp=\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z sender=system/);
  });
});

test("a workspace without rule files gets no user_rules block, and an empty history gets the settings change", async () => {
  const profile = await profileFixture();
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

    const request = deriveRequest(empty, profile, { type: "user", text: "Hello." }, placement, {});

    expect(request.model).toBe("example-model");
    expect(request.system?.[0]?.text).not.toContain("<user_rules>");
    expect(request.system?.[0]?.text).toContain("</skills>\n<cli_overrides>");
    expect(request.messages?.[0]?.parts[0]).toMatchObject({
      type: "text",
      text: expect.stringContaining("from None to example-model."),
    });
    expect(request.messages).toHaveLength(2);
  });
});

test("a trajectory naming no model, a document of no or two trajectories, and a compaction with no compaction body in the profile, refuse by name", async () => {
  const profile = await profileFixture();
  await withScratch(async (dir) => {
    const placement = placementIn(dir, true);
    const document = await readTrajectory(fixtureDb(dir));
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
    expect(() => deriveRequest(none, profile, turn, placement, {})).toThrow(
      "one trajectory per conversation; the document has 0",
    );
    expect(() => deriveRequest(doubled, profile, turn, placement, {})).toThrow(
      "one trajectory per conversation; the document has 2",
    );
    expect(() => deriveRequest(document, uncompacted, { type: "compact" }, placement, {})).toThrow(
      "no compaction request",
    );
  });
});

test("the caller's model and date slots win over the trajectory's model and today", async () => {
  const profile = await profileFixture();
  await withScratch(async (dir) => {
    const placement = placementIn(dir, true);
    const document = await readTrajectory(fixtureDb(dir));

    const request = deriveRequest(
      document,
      profile,
      { type: "user", text: "Say hello." },
      placement,
      { model: "slot-model", date: "2030-05-06" },
    );
    const newTurn = request.messages?.at(-2)?.parts[0];

    expect(request.model).toBe("slot-model");
    expect(newTurn).toMatchObject({
      type: "text",
      text: expect.stringContaining("The current local time is: 2030-05-06T"),
    });
    expect(() =>
      deriveRequest(document, profile, { type: "user", text: "Hi." }, placement, { date: "May 6" }),
    ).toThrow("not YYYY-MM-DD");
    expect(() =>
      deriveRequest(document, profile, { type: "user", text: "Hi." }, placement, {
        date: "2030-02-30",
      }),
    ).toThrow("not a calendar date");
  });
});

test("an action with no output and no error gets no tool result message, as the writer writes none", async () => {
  const profile = await profileFixture();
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

    const request = deriveRequest(edited, profile, { type: "user", text: "Go on." }, placement, {});
    const kinds = (request.messages ?? []).map((message) => message.parts[0]?.type);

    expect(kinds.slice(0, 4)).toEqual(["text", "text", "text", "tool_result"]);
  });
});

test("a compaction turn sends the history, the /compact turn, the notice, and agy's summary instruction", async () => {
  const profile = await profileFixture();
  await withScratch(async (dir) => {
    const placement = placementIn(dir, true);
    const document = await readTrajectory(fixtureDb(dir));

    const request = deriveRequest(document, profile, { type: "compact" }, placement, {});
    const texts = (request.messages ?? []).map((message) => message.parts[0]);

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
  });
});

test("after a compaction step the history is one context summary and what followed", async () => {
  const profile = await profileFixture();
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

    const request = deriveRequest(
      compacted,
      profile,
      { type: "user", text: "Go on." },
      placement,
      {},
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
  });
});

test("the skills block keeps its shape with one newline before its close, with no workspace skill, and sorts by name", async () => {
  const profile = await profileFixture();
  const tight = {
    ...profile,
    request: {
      ...profile.request,
      turn: {
        ...profile.request.turn,
        messages: [
          {
            role: "system",
            content:
              "<skills>\nAvailable skills:\n- zeta-builtin ({home}/skills/zeta/SKILL.md): Z.\n- alpha-builtin ({home}/skills/alpha/SKILL.md): A.\n</skills>\n<after>\nkept\n</after>\n",
          },
          { role: "user", content: "hi" },
        ],
      },
    },
  };
  await withScratch(async (dir) => {
    const placement = { home: join(dir, "home"), workspace: join(dir, "bare") };
    mkdirSync(placement.workspace, { recursive: true });
    const document = await readTrajectory(fixtureDb(dir));

    const request = deriveRequest(document, tight, { type: "user", text: "Hi." }, placement, {});

    expect(request.system?.[0]?.text).toBe(
      `<skills>\nAvailable skills:\n- alpha-builtin (${placement.home}/skills/alpha/SKILL.md): A.\n- zeta-builtin (${placement.home}/skills/zeta/SKILL.md): Z.\n</skills>\n<after>\nkept\n</after>\n`,
    );
  });
});

test("a step time that is not RFC 3339 refuses by name, and the turn's time is midnight of the date slot", async () => {
  const profile = await profileFixture();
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
    expect(() =>
      deriveRequest(broken, profile, { type: "user", text: "Hi." }, placement, {}),
    ).toThrow('start_time "yesterday"');

    const request = deriveRequest(document, profile, { type: "user", text: "Hi." }, placement, {
      date: "2030-05-06",
    });
    expect(request.messages?.at(-2)?.parts[0]).toMatchObject({
      text: expect.stringContaining("The current local time is: 2030-05-06T00:00:00"),
    });
  });
});

test("a rule file with no skills block to follow refuses by name, and the compaction instruction's slots are filled", async () => {
  const profile = await profileFixture();
  const noSkills = {
    ...profile,
    request: {
      ...profile.request,
      turn: {
        ...profile.request.turn,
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

    expect(() =>
      deriveRequest(document, noSkills, { type: "user", text: "Hi." }, placement, {}),
    ).toThrow("no skills block");

    const request = deriveRequest(document, profile, { type: "compact" }, placement, {
      model: "slot-model",
    });
    const instruction = request.messages?.at(-1)?.parts[0];
    expect(instruction).toMatchObject({
      type: "text",
      text: expect.stringContaining(`You are slot-model in ${placement.workspace}.`),
    });
    expect(instruction).not.toMatchObject({ text: expect.stringContaining("{model}") });
  });
});
