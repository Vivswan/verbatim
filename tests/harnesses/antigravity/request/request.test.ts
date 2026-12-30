// The derived request is served as what agy would send; a rule that drifted from agy's wrapping of a user turn, a
// tool result, the rule files, or the skills list would pass every other test and only show as a live diff. The
// profile reaches the derive filled, as the CLI and the build hand it, so every test fills the fixture first.
import { expect, setDefaultTimeout, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, sep } from "node:path";
import { UnwritableDocumentError } from "../../../../src/atif/document/model.ts";
import type { Action } from "../../../../src/atif/document/records.ts";
import { harness } from "../../../../src/harnesses/antigravity/harness/harness.ts";
import type { Conversation } from "../../../../src/harnesses/antigravity/harness/records.ts";
import {
  deriveRequest,
  unstableSpan,
  withSkills,
} from "../../../../src/harnesses/antigravity/request/request.ts";
import { readTrajectory } from "../../../../src/harnesses/antigravity/session/read.ts";
import { blobToBase64 } from "../../../../src/harnesses/antigravity/session/util.ts";
import { GENERATOR_METADATA } from "../../../../src/harnesses/antigravity/store/schema.ts";
import { writeConversation } from "../../../../src/harnesses/antigravity/store/store.ts";
import type { Placement, SessionDocument } from "../../../../src/harnesses/contract/records.ts";
import { findSlots, rendererOf } from "../../../../src/profile/measure/slots.ts";
import { openaiChat } from "../../../../src/request/openai-chat.ts";
import type { Request } from "../../../../src/request/records.ts";
import { readFixture } from "../../../fixtures/sessions/antigravity/build.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { vary } from "../../../helpers/profile/variation.ts";
import { gapRows } from "../../../helpers/repo/gaps_rows.ts";
import {
  CONVERSATION,
  FIXTURES,
  filledFor,
  fixtureDb,
  profileFixture,
  withScratch,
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

  return { home, osHome: home, workspace, tree: workspace };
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

// The fixture's generator rows name the gateway model `probe-model` while its steps keep agy's placeholder, so the
// turn asks for the gateway name, as the CLI's --model does for a conversation read from the store.
test("the fixture conversation plus one user turn derives the expected request", async () => {
  const fixture = profileFixture();
  const expected = (await Bun.file(join(FIXTURES, "request.json")).json()) as Request;
  const gateway = { model: "probe-model" };
  await withScratch(async (dir) => {
    const placement = placementIn(dir, true);
    const document = await readTrajectory(fixtureDb(dir));
    const { profile, values } = filledFor(fixture, document, placement, gateway);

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
      tree: `${placement.workspace}/`,
    };
    const slashedFill = filledFor(fixture, document, slashed, gateway);
    expect(
      deriveRequest(document, slashedFill.profile, SAY_HELLO, slashed, slashedFill.values),
    ).toEqual(request);
  });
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
    expect(withSkills(atRootWorkspace, ["//.agents/skills"], [zeta])).toBe(
      `<skills>\nAvailable skills:\n${GUIDE_SPELLED}\n- zeta-skill (/.agents/skills/zeta-skill/SKILL.md): A skill that sorts last by name.\n</skills>\n`,
    );

    const atRootHome = `<skills>\nAvailable skills:\n${GUIDE_AT_ROOT}\n- probe-skill (/repo/example/.agents/skills/probe-skill/SKILL.md): A probe skill that says hello.\n</skills>\n`;
    expect(withSkills(atRootHome, ["/repo/example/.agents/skills"], [])).toBe(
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
    const { profile, values } = filledFor(profileFixture(), document, placement);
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
    const { profile, values } = filledFor(profileFixture(), document, placement);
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
    const { profile, values } = filledFor(profileFixture(), empty, placement);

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
    const { profile, values } = filledFor(profileFixture(), document, placement);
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
      "antigravity cannot write the document: antigravity derives one trajectory per conversation; the document has 2",
    );
    expect(() =>
      deriveRequest(document, uncompacted, { type: "compact" }, placement, values),
    ).toThrow("no compaction request");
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

test("the git slot is not declared: agy writes no git state, so the word false a tool description spells (Leave false (the default)) stays prose and the build marks no git slot; the control with every slot marks it", () => {
  const text = "Whether to wait for the command. Leave false (the default) unless the user asks.";
  const values = { git: "false", cwd: "/tmp/probe/work" };

  expect(findSlots(text, values, rendererOf(harness))).toEqual({ text, slots: [] });
  expect(findSlots(text, values)).toEqual({
    text: "Whether to wait for the command. Leave {git} (the default) unless the user asks.",
    slots: ["git"],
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
    const { profile, values } = filledFor(profileFixture(), edited, placement);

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

// Measured on 1.6.5 with a written conversation: agy spelled a three-key call's arguments with the keys sorted, and
// sent the assistant message of a call with no result step without the call.
test("a call's arguments spell with the top-level keys sorted, and a call the store holds no result step for is not sent", async () => {
  await withScratch(async (dir) => {
    const placement = placementIn(dir, true);
    const document = await readTrajectory(fixtureDb(dir));
    const [trajectory] = document.trajectory.trajectories;
    const steps = [...(trajectory?.steps ?? [])];
    const reading = steps[1];
    const failing = steps[2];
    const [read] = reading?.actions ?? [];
    const [missing] = failing?.actions ?? [];
    if (
      trajectory === undefined ||
      reading === undefined ||
      failing === undefined ||
      read === undefined ||
      missing === undefined
    ) {
      throw new Error("the fixture changed shape");
    }

    const {
      errored: _flag,
      error: _error,
      start_time: _start,
      extensions: _record,
      ...bare
    } = missing;
    steps[1] = {
      ...reading,
      actions: [{ ...read, arguments: { path: "notes.txt", old: "beta", new: "beta\ngamma" } }],
    };
    steps[2] = { ...failing, actions: [bare] };
    const edited = {
      ...document,
      trajectory: { ...document.trajectory, trajectories: [{ ...trajectory, steps }] },
    };
    const { profile, values } = filledFor(profileFixture(), edited, placement);

    const request = deriveRequest(
      edited,
      profile,
      { type: "user", text: "Go on." },
      placement,
      values,
    );
    const call = request.messages?.[1]?.parts.find((part) => part.type === "tool_call");
    const kinds = (request.messages ?? []).map((message) => message.parts.map((part) => part.type));
    const results = (request.messages ?? [])
      .flatMap((message) => message.parts)
      .flatMap((part) => (part.type === "tool_result" ? [part.call_id] : []));

    expect(call?.type === "tool_call" ? Object.keys(call.arguments ?? {}) : []).toEqual([
      "new",
      "old",
      "path",
    ]);
    expect(JSON.stringify(openaiChat.render(request))).toContain(
      JSON.stringify('{"new":"beta\\ngamma","old":"beta","path":"notes.txt"}'),
    );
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
    const { profile, values } = filledFor(profileFixture(), document, placement);

    const request = deriveRequest(document, profile, { type: "compact" }, placement, values);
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
    expect(texts.at(-1)).not.toMatchObject({ text: expect.stringContaining("{date}") });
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
function withLastUsage(fixture: Conversation, inputTokens: number): Conversation {
  const rows = fixture.tables.gen_metadata;
  const last = rows.at(-1);
  if (last?.data === undefined) throw new Error("the fixture has no generator row");

  const decoded = GENERATOR_METADATA.decode(Buffer.from(last.data, "base64"));
  const bytes = GENERATOR_METADATA.encode({
    ...decoded,
    chat_model: {
      ...decoded.chat_model,
      usage: { ...decoded.chat_model?.usage, input_tokens: String(inputTokens) },
    },
  });

  return {
    ...fixture,
    tables: {
      ...fixture.tables,
      gen_metadata: [
        ...rows.slice(0, -1),
        { ...last, data: blobToBase64(bytes), size: bytes.length },
      ],
    },
  };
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

      return (deriveRequest(document, profile, turn, placement, values).messages ?? []).map(
        (message) => message.parts[0],
      );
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

    // A checkpoint after the heavy reply resets the measure to its own call's usage, agy's uncached count as the
    // generator rows keep it (the file's input covers the cache reads): at the bound, no trim, no compaction.
    const heavy = withLastUsage(fixture, 95_000);
    const row = heavy.steps.length;
    const checkpointedAt = (inputTokens: string): Conversation => ({
      ...heavy,
      steps: [
        ...heavy.steps,
        {
          columns: { idx: row, step_format: 0, has_subtrajectory: 0 },
          payload: {
            type: "CORTEX_STEP_TYPE_CHECKPOINT",
            status: "CORTEX_STEP_STATUS_DONE",
            metadata: {
              source: "CORTEX_STEP_SOURCE_SYSTEM",
              model_usage: {
                model: "MODEL_PLACEHOLDER_M341",
                input_tokens: inputTokens,
                output_tokens: "40",
                cache_read_tokens: "100",
              },
            },
            checkpoint: {
              session_summary: "<summary>Nothing is left.</summary>",
              included_step_index_end: row,
              render_latest_checkpoint: true,
            },
          },
        } as unknown as Conversation["steps"][number],
      ],
    });
    const afterCheckpoint = await derive(checkpointedAt("27050"), "checkpointed", SAY_HELLO);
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
      checkpointedAt("27051"),
      "checkpointed-past",
      SAY_HELLO,
    );
    expect(JSON.stringify(afterCheckpointPast)).toContain("ON-DEMAND COMPACTION");
  });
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
      deriveRequest(document, profile, { type: "compact" }, placement, values).messages ?? []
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
    const { profile, values } = filledFor(profileFixture(), compacted, placement);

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
  const fixture = profileFixture();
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
      tree: join(dir, "bare"),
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

// agy's checkpoint captured ten of thirteen user requests when measured, the oldest dropped; the derive lists what
// agy would list, numbered from one.
test("a context summary lists the last ten user requests before the compaction, the earlier ones dropped", async () => {
  await withScratch(async (dir) => {
    const placement = placementIn(dir, false);
    const document = await readTrajectory(fixtureDb(dir));
    const [trajectory] = document.trajectory.trajectories;
    if (trajectory === undefined) throw new Error("the fixture has no trajectory");

    const exchanges = Array.from({ length: 12 }, (_, index) => [
      {
        source: "user" as const,
        content: [{ type: "text" as const, text: `Request ${index + 1}.` }],
      },
      { source: "agent" as const, content: [{ type: "text" as const, text: `Ok ${index + 1}.` }] },
    ]).flat();
    const compacted = {
      ...document,
      trajectory: {
        ...document.trajectory,
        trajectories: [
          {
            ...trajectory,
            steps: [
              ...exchanges,
              { source: "system" as const, compaction: { summary: "<summary>Twelve.</summary>" } },
            ],
          },
        ],
      },
    };
    const { profile, values } = filledFor(profileFixture(), compacted, placement, {
      model: "probe-model",
    });

    const request = deriveRequest(compacted, profile, SAY_HELLO, placement, values);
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

// agy replayed one tool call and one tool message for two stored calls under one id; the reader names the repeat
// by its ordinal, so without this rule the derive would send a second call agy never sends.
test("a step whose store holds two calls under one id derives one tool call and one tool result, the first", async () => {
  const fixture = readFixture(CONVERSATION);
  const planner = fixture.steps[1] as Conversation["steps"][number];
  const call = planner.payload.planner_response?.tool_calls?.[0];
  if (call === undefined) throw new Error("the fixture's second step has no call");

  const twin = { ...call, arguments_json: '{"Path":"/home/user/project/other.txt"}' };
  const shared: Conversation = {
    ...fixture,
    steps: fixture.steps.map((step, idx) =>
      idx === 1
        ? {
            ...step,
            payload: {
              ...step.payload,
              planner_response: { ...step.payload.planner_response, tool_calls: [call, twin] },
            },
          }
        : step,
    ),
  };
  await withScratch(async (dir) => {
    const placement = placementIn(dir, false);
    const path = join(dir, "shared.db");
    writeConversation(path, shared);
    const document = await readTrajectory(path);
    const { profile, values } = filledFor(profileFixture(), document, placement);

    const request = deriveRequest(document, profile, SAY_HELLO, placement, values);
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
    const sentOf = (actions: readonly Action[]): string[] => {
      const steps = trajectory.steps.map((step, idx) => (idx === 1 ? { ...step, actions } : step));
      const changed = {
        ...document,
        trajectory: { ...document.trajectory, trajectories: [{ ...trajectory, steps }] },
      };
      const sent = deriveRequest(changed, profile, SAY_HELLO, placement, values);

      return (sent.messages?.find((message) => message.role === "assistant")?.parts ?? []).flatMap(
        (part) => (part.type === "tool_call" ? [part.id] : []),
      );
    };

    expect(sentOf([repeat])).toEqual(["call_1#2"]);
    expect(sentOf([other, first, repeat])).toEqual(["call_other", "call_1", "call_1#2"]);
  });
});

// agy prints a user step's local time from the step's creation time; a written step with none replays without the
// line (the live check on a two-step document showed it), while the new turn always carries the clock.
test("a user step with no start time derives without the local time line, one with a start time carries it", async () => {
  await withScratch(async (dir) => {
    const placement = placementIn(dir, false);
    const document = await readTrajectory(fixtureDb(dir));
    const [trajectory] = document.trajectory.trajectories;
    if (trajectory === undefined) throw new Error("the fixture has no trajectory");

    const timed = { ...document };
    const timeless = {
      ...document,
      trajectory: {
        ...document.trajectory,
        trajectories: [
          {
            ...trajectory,
            steps: trajectory.steps.map(({ start_time: _start, end_time: _end, ...step }) => step),
          },
        ],
      },
    };
    const fixture = profileFixture();
    const firstText = (session: SessionDocument): string => {
      const { profile, values } = filledFor(fixture, session, placement);
      const part = deriveRequest(session, profile, SAY_HELLO, placement, values).messages?.[0]
        ?.parts[0];

      return part?.type === "text" ? part.text : "";
    };

    expect(firstText(timed)).toContain("<ADDITIONAL_METADATA>\nThe current local time is: ");
    expect(firstText(timeless)).not.toContain("<ADDITIONAL_METADATA>");
    expect(firstText(timeless)).toContain("</USER_REQUEST>\n<USER_SETTINGS_CHANGE>");
  });
});

// Measured with two gateway models in one conversation: the settings-change block names a model only while the
// gateway serves it, so under the second model the first turn reads `from None to .` and the switched turn
// `from  to model-b`; the names come from gen_metadata, the steps keeping agy's placeholders.
test("a conversation that switched gateway models renders each user step's settings change from the stored placeholders, named only for the current model", async () => {
  const fixture = readFixture(CONVERSATION);
  const placeholders = { first: "MODEL_PLACEHOLDER_M341", second: "MODEL_PLACEHOLDER_M357" };
  const row = (idx: number, placeholder: string, name: string, step: number) => {
    const bytes = GENERATOR_METADATA.encode({
      step_indices: [step],
      chat_model: { model: placeholder, response_model: name, model_display_name: name },
    });

    return { idx, data: blobToBase64(bytes), size: bytes.length };
  };
  const switched: Conversation = {
    ...fixture,
    tables: {
      ...fixture.tables,
      gen_metadata: [
        row(0, placeholders.first, "probe-model", 1),
        row(1, placeholders.second, "model-b", 9),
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
    const changes = (model: string): string[] => {
      const { profile, values } = filledFor(fixtureProfile, document, placement, { model });
      const request = deriveRequest(document, profile, SAY_HELLO, placement, values);

      return (request.messages ?? []).flatMap((message) =>
        message.parts.flatMap((part) => {
          const match =
            part.type === "text" ? /from (.*?) to (.*?)\. No need/.exec(part.text) : null;

          return match === null ? [] : [`${match[1]} -> ${match[2]}`];
        }),
      );
    };

    expect(changes("model-b")).toEqual(["None -> ", " -> model-b"]);
    expect(changes("probe-model")).toEqual([
      "None -> probe-model",
      "probe-model -> ",
      " -> probe-model",
    ]);
  });
});

test("a step time that is not RFC 3339 refuses by name, and the turn's time is midnight of the date slot", async () => {
  const fixture = profileFixture();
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
  const fixture = profileFixture();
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

    // A plain trajectory id names the conversation as the writer would file it; with no id in the store's grammar
    // the writer mints one the derive cannot know, and the probe's stays.
    const { session_id: _session, ...unsessioned } = trajectory;
    const withTrajectoryId = (trajectoryId: string): SessionDocument => ({
      ...document,
      trajectory: {
        ...document.trajectory,
        trajectories: [{ ...unsessioned, trajectory_id: trajectoryId }],
      },
    });
    expect(systemFor(withTrajectoryId("fresh"))).toContain("Conversation ID: fresh");
    expect(systemFor(withTrajectoryId("not one/segment"))).toContain(`Conversation ID: ${probeId}`);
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
])("$first against $second names no slice, the control for the naming", ({ first, second }) => {
  expect(unstableSpan(vary(first, second))).toBeUndefined();
});
