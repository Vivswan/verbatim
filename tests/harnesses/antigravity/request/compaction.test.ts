// The derive under a compaction, handed the fixture profile as built: a rule that drifted from agy's own
// compaction would pass every other test and only show as a live diff.
import { expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";
import { setInUnsafe, updateInUnsafe } from "@thi.ng/paths";
import { omit } from "es-toolkit";
import type { Action, Step } from "../../../../src/atif/document/records.ts";
import type {
  Conversation,
  SideRow,
} from "../../../../src/harnesses/antigravity/harness/records.ts";
import { deriveRequest } from "../../../../src/harnesses/antigravity/request/derive.ts";
import { readTrajectory } from "../../../../src/harnesses/antigravity/session/read.ts";
import { storedRecord } from "../../../../src/harnesses/antigravity/session/retained.ts";
import { blobToBase64 } from "../../../../src/harnesses/antigravity/session/util.ts";
import { writeTrajectory } from "../../../../src/harnesses/antigravity/session/write.ts";
import { GENERATOR_METADATA } from "../../../../src/harnesses/antigravity/store/schema.ts";
import { writeConversation } from "../../../../src/harnesses/antigravity/store/store.ts";
import type {
  Placement,
  SessionDocument,
} from "../../../../src/harnesses/contract/records/records.ts";
import type { Request } from "../../../../src/request/records.ts";

import { readFixture } from "../../../fixtures/sessions/antigravity/build.ts";
import { placedAt } from "../../../helpers/contract/placement.ts";
import { ownProfile } from "../../../helpers/contract/profile-reads.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { withVariable } from "../../../helpers/host/env.ts";
import {
  CONVERSATION,
  filledFor,
  fixtureDb,
  placementIn,
  profileFixture,
  SAY_HELLO,
  withBodiedCompact,
  withCompactionMessages,
  withLastUsage,
  withScratch,
  withSteps,
  withStoredCompact,
} from "../harness/shared.ts";

// Every test builds the conversation database and reads it, so the file runs under the store cap.
setDefaultTimeout(STORE_CAP);

// The instant the fixture profile's bodies stamp their `/compact` turn and restart notice with, which no derived
// text may carry: the derive stamps both with local midnight of the request's date, the turn in local time and the
// notice in UTC, so the expected UTC instant is read from the same local midnight under the test's own zone.
const FIXTURE_STAMP = "2026-12-27T10:00:00";
const REQUEST_DATE = "2026-02-03";
const REQUEST_MIDNIGHT_LOCAL = `${REQUEST_DATE}T00:00:00`;
const REQUEST_MIDNIGHT_UTC = `${new Date(2026, 1, 3).toISOString().slice(0, 19)}Z`;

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
