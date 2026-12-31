// An unstable span is named by the token the store's grammar owns around it on both sides, with the kind of its
// GAPS.md row: the conversation id agy spells in its prompt, and the wall clock it stamps inside the fixed text of
// its three places, whose seconds alone the two runs differ in; a timestamp anywhere else, the clock's own label
// quoted by a tool or the user included, is content and names nothing; a kind with no row fails the release tier's
// GAPS check, and a place no grammar holds fails the build naming both runs' slices. The clock's leaf is declared,
// so a build never waits for its two runs to disagree there; the declaration must then cover every wire leaf the
// derive's own clock moves.
import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { harness } from "../../../../src/harnesses/antigravity/harness/harness.ts";
import { deriveRequest } from "../../../../src/harnesses/antigravity/request/derive.ts";
import { unstableSpan } from "../../../../src/harnesses/antigravity/request/unstable.ts";
import { resumeNotice, systemMessage } from "../../../../src/harnesses/antigravity/request/wire.ts";
import { readTrajectory } from "../../../../src/harnesses/antigravity/session/read.ts";
import { type DiffEntry, structuralDiff } from "../../../../src/profile/measure/diff.ts";
import { ownedVariation } from "../../../../src/profile/measure/unstable.ts";
import { openaiChat } from "../../../../src/request/openai-chat.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { vary } from "../../../helpers/profile/variation.ts";
import { gapRows } from "../../../helpers/repo/gaps_rows.ts";
import { filledFor, fixtureDb, profileFixture, withScratch } from "../harness/shared.ts";

setDefaultTimeout(STORE_CAP);

// A user turn's time line and a context summary's generation line spelled whole, so the places are held to agy's
// text; the restart notice as the wire writes it, so its place is held to the writer.
const turn = (time: string): string =>
  `<USER_REQUEST>\nHi\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe current local time is: ${time}.\n</ADDITIONAL_METADATA>`;
const summary = (time: string, request: string): string =>
  "<CONTEXT_SUMMARY>\nThe following is a summary of the conversation history that has been truncated to fit within the context window:\n\n" +
  `This summary was generated at ${time}.\n\n` +
  `# User Requests\nThe following were the most recent user requests in chronological order:\n1. ${request}`;
const notice = (time: string): string => systemMessage(resumeNotice(new Date(time)));
const NOTICE_START = notice("2026-03-04T14:00:07Z").indexOf("2026-03-04T14:00:07Z");

test.each([
  {
    place: "a user turn's time line",
    first: turn("2026-03-04T09:00:07-05:00"),
    second: turn("2026-03-04T09:00:12-05:00"),
    named: { start: 83, end: 108, kind: "timestamp" },
  },
  {
    place: "the restart notice",
    first: notice("2026-03-04T14:00:07Z"),
    second: notice("2026-03-04T14:00:12Z"),
    named: { start: NOTICE_START, end: NOTICE_START + 20, kind: "timestamp" },
  },
  {
    place: "a context summary's generation line",
    first: summary("2026-03-04T09:00:07-05:00", "Hi"),
    second: summary("2026-03-04T09:00:12-05:00", "Hi"),
    named: { start: 162, end: 187, kind: "timestamp" },
  },
  {
    place: "the conversation id",
    first: "Conversation ID: c0c0c0c0-c0c0-4c0c-8c0c-c0c0c0c0c0c0",
    second: "Conversation ID: d1d1d1d1-d1d1-4d1d-8d1d-d1d1d1d1d1d1",
    named: { start: 17, end: 53, kind: "conversation-id" },
  },
])("$place: the token is $named.start..$named.end, a $named.kind", ({ first, second, named }) => {
  expect(unstableSpan(vary(first, second))).toEqual(named);
  expect(gapRows("antigravity", "unstable").has(named.kind)).toBe(true);
});

test.each([
  {
    place: "the time line's label outside its metadata block",
    first: "The current local time is: 2026-03-04T09:00:07-05:00",
    second: "The current local time is: 2026-03-04T09:00:12-05:00",
  },
  {
    place: "the notice's label outside its system message",
    first: "[Message] timestamp=2026-03-04T14:00:07Z sender=system",
    second: "[Message] timestamp=2026-03-04T14:00:12Z sender=system",
  },
  {
    place: "the summary's label under no summary head",
    first: "This summary was generated at 2026-03-04T09:00:07-05:00.",
    second: "This summary was generated at 2026-03-04T09:00:12-05:00.",
  },
  {
    place: "a date that is no instant",
    first: turn("Sat Dec 27 2026"),
    second: turn("Sat Dec 28 2026"),
  },
  {
    place: "a five-digit year",
    first: turn("12026-03-04T09:00:07.000Z"),
    second: turn("12026-03-04T09:00:12.000Z"),
  },
  {
    place: "a tool's output",
    first: '{"output":"2026-03-04T09:00:07Z"}',
    second: '{"output":"2026-03-04T09:00:12Z"}',
  },
  {
    place: "a tool's output quoting the label",
    first: '{"output":"The current local time is: 2026-03-04T09:00:07-05:00."}',
    second: '{"output":"The current local time is: 2026-03-04T09:00:12-05:00."}',
  },
])("$place names no slice, the control for the naming", ({ first, second }) => {
  expect(unstableSpan(vary(first, second))).toBeUndefined();
});

// The clock's leaf is declared, so a build never waits for its two runs to disagree there; a time line the derive
// printed into a leaf the declaration does not name, or a declaration moved to another rule, would turn derived off
// again. The date slot moves the derive's clock: the new turn's time line and the restart notice.
test("every wire leaf the derive's clock moves, two of them, is owned through the declaration with no measured list, and the clock moves nothing else", async () => {
  const fixture = profileFixture();
  await withScratch(async (dir) => {
    const home = join(dir, "home");
    const workspace = join(dir, "workspace");
    mkdirSync(home, { recursive: true });
    mkdirSync(workspace, { recursive: true });
    const placement = { home, userHome: home, workspace, tree: workspace };
    const document = await readTrajectory(fixtureDb(dir));
    const wire = (date: string) => {
      const { profile, values } = filledFor(fixture, document, placement, { date });

      return openaiChat.render(
        deriveRequest(document, profile, { type: "user", text: "Say hello." }, placement, values),
      );
    };

    const moved = structuralDiff({ body: wire("2026-02-03") }, { body: wire("2026-02-04") });
    const owned = ownedVariation({ paths: [], namer: harness }, moved);
    // A tool result's text holding a timestamp is a tool's, inside no clock place: its difference stands.
    const result = (stamp: string) => ({
      body: {
        messages: [{ role: "tool", tool_call_id: "call_1", content: `{"output":"${stamp}"}` }],
      },
    });
    const inside = structuralDiff(result("2026-02-03T10:00:00Z"), result("2026-02-03T10:00:01Z"));
    const ownedInside = ownedVariation({ paths: [], namer: harness }, inside);
    // A context summary after a compaction: its generation time is the clock's, the user requests it lists are
    // content.
    const summarized = (time: string, text: string) => ({
      body: { messages: [{ role: "user", content: summary(time, text) }] },
    });
    const generated = (time: string): string => `2026-02-03T10:00:${time}+00:00`;
    const restamped = structuralDiff(
      summarized(generated("00"), "Read notes."),
      summarized(generated("07"), "Read notes."),
    );
    const reworded = structuralDiff(
      summarized(generated("00"), "Read notes."),
      summarized(generated("00"), "Read nothing."),
    );
    const ownedSummary = (entries: readonly DiffEntry[]): boolean[] =>
      entries.map((entry) => ownedVariation({ paths: [], namer: harness }, entries)(entry));

    expect(moved).toHaveLength(2);
    expect(moved.filter((entry) => !owned(entry)).map((entry) => entry.path)).toEqual([]);
    expect(inside.map((entry) => ownedInside(entry))).toEqual([false]);
    expect(ownedSummary(restamped)).toEqual([true]);
    expect(ownedSummary(reworded)).toEqual([false]);
  });
});

// agy's clock stands inside its own places alone: the metadata block's line, the system message's notice, the
// context summary's line. The same label quoted by a tool's output or typed by the user is content, and a second's
// difference there is a difference.
test("a tool result or a user's own text quoting the clock's label, differing by a second, is a difference the declaration leaves standing", () => {
  const stamp = (second: string): string =>
    `The current local time is: 2026-01-01T01:02:0${second}+00:00`;
  const wires = (second: string) => ({
    body: {
      messages: [
        { role: "tool", tool_call_id: "call_1", content: `{"output":"${stamp(second)}"}` },
        {
          role: "user",
          content: `<USER_REQUEST>\n${stamp(second)}\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\n${stamp("3")}.\n</ADDITIONAL_METADATA>`,
        },
      ],
    },
  });
  const entries = structuralDiff(wires("3"), wires("4"));
  const owned = ownedVariation({ paths: [], namer: harness }, entries);

  expect(entries.map((entry) => entry.path)).toEqual([
    "body.messages[0].content",
    "body.messages[1].content",
  ]);
  expect(entries.map((entry) => owned(entry))).toEqual([false, false]);
});
