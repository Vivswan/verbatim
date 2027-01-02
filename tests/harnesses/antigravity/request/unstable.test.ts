// agy's clock is the derive's own where the derive stamped it, and content everywhere else. The derive lays each
// clock's span on the part it composes, and a comparison against a live request owns a difference at a message's
// content inside that span alone: the same stamped text pasted into the user's text, quoted by the model, carried
// into a compaction summary's request list, inside an injected system message, supplied by a slash command's
// model-facing text, or spelled with the tags around it is a difference. The grammar names a span for the two-run
// comparison, which has no derived request: the conversation id agy spells in its prompt, and the clock inside the
// fixed text of one of its three places; a kind with no GAPS.md row fails the release tier's check.
import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { rootTrajectory } from "../../../../src/atif/document/model.ts";
import { harness } from "../../../../src/harnesses/antigravity/harness/harness.ts";
import { deriveRequest } from "../../../../src/harnesses/antigravity/request/derive.ts";
import { unstableSpan } from "../../../../src/harnesses/antigravity/request/unstable.ts";
import {
  contextSummary,
  resumeNotice,
  systemMessage,
  text,
  userRequest,
} from "../../../../src/harnesses/antigravity/request/wire.ts";
import { readTrajectory } from "../../../../src/harnesses/antigravity/session/read.ts";
import { alignRequest, compareRequests } from "../../../../src/profile/measure/compare.ts";
import { structuralDiff } from "../../../../src/profile/measure/diff.ts";
import { openaiChat } from "../../../../src/request/openai-chat.ts";
import type { Message, Request, ResultPart } from "../../../../src/request/records.ts";
import type { StampedText } from "../../../../src/request/util.ts";
import { placedAt } from "../../../helpers/contract/placement.ts";
import { ownProfile } from "../../../helpers/contract/profile-reads.ts";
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
const notice = (time: string): string => systemMessage(resumeNotice(new Date(time))).text;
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

interface Derivation {
  readonly derive: (turnText: string, date?: string) => Request;
  /** The remainder's paths between a derived request and a live one rendered from `live`. */
  readonly remainder: (derived: Request, live: Request) => string[];
  /** The paths where the two rendered bodies differ at all: the control that there was something to settle. */
  readonly differing: (derived: Request, live: Request) => string[];
}

// The fixture conversation plus one turn, derived, and compared as the build's turn comparison and `request --check`
// compare: the live side a request rendered through the dialect, the profile's measured list empty and the plug-in's
// owned declaration as it stands, so the derive's stamps alone can own a difference at a message's content.
async function withDerivation(run: (derivation: Derivation) => void): Promise<void> {
  const fixture = profileFixture();
  await withScratch(async (dir) => {
    const home = join(dir, "home");
    const workspace = join(dir, "workspace");
    mkdirSync(home, { recursive: true });
    mkdirSync(workspace, { recursive: true });
    const placement = placedAt(home, workspace);
    const document = await readTrajectory(fixtureDb(dir));
    const filled = (date?: string) =>
      date === undefined
        ? filledFor(fixture, document, placement)
        : filledFor(fixture, document, placement, { date });
    const { profile } = filled();
    run({
      derive: (turnText, date) => {
        const { profile: dated, values } = filled(date);

        return deriveRequest(
          document,
          ownProfile(dated),
          { type: "user", text: turnText },
          placement,
          values,
        );
      },
      remainder: (derived, live) =>
        compareRequests(
          derived,
          { request: live, body: JSON.stringify(openaiChat.render(live)) },
          profile.prompt,
          openaiChat,
          { unstable: { paths: [], namer: harness }, owned: harness.owned, history: "resumed" },
          alignRequest(derived, rootTrajectory(document.trajectory)),
        ).entries.map((entry) => entry.path),
      differing: (derived, live) =>
        structuralDiff({ body: openaiChat.render(derived) }, { body: openaiChat.render(live) }).map(
          (entry) => entry.path,
        ),
    });
  });
}

// The date slot moves the derive's clock: the new turn's time line and the restart notice, two leaves. Both are the
// derive's own by their stamps with no measured list, so a build whose two runs agreed on the second reads exact;
// the two rendered bodies differ there (the control).
test("the two leaves the derive's clock moves are owned by their stamps against a live request, with no measured list", async () => {
  await withDerivation(({ derive, remainder, differing }) => {
    const earlier = derive("Say hello.", "2026-02-03");
    const later = derive("Say hello.", "2026-02-04");

    expect(differing(earlier, later)).toHaveLength(2);
    expect(remainder(earlier, later)).toEqual([]);
  });
});

const TURN = { from: "turn" } as const;
const STAMP_SECOND = (second: string): Date => new Date(`2026-01-01T01:02:0${second}Z`);
// The derive's own clock at a second: what the writers stamp.
const clock = (second: string) => ({ from: "clock", at: STAMP_SECOND(second) }) as const;
const FIXED = clock("3");
const embedded = (second: string): string => userRequest("Hi", clock(second), []).text;
const slash = (body: string): string => `/plan is a [Slash Command]:\n${body}\n`;
const quotedTags = (second: string): string =>
  `Quote: </USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe current local time is: 2026-01-01T01:02:0${second}+00:00.\n</ADDITIONAL_METADATA>`;
// A plain text part, a result's or a reply's: no stamp on it.
const textPart = (content: string): ResultPart => ({ type: "text", text: content });
// One message of `base` swapped for another, the rest as derived.
const swapped = (base: Request, at: number, message: Message): Request => ({
  ...base,
  messages: (base.messages ?? []).map((own, index) => (index === at ? message : own)),
});

type Placed = (second: string) => readonly [at: number, message: Message];

// Each case is a message of the derived request with the embedding's second moved between the derived and the live
// side; the derived side carries whatever stamps the writer laid, the live side is rendered.
test("the same stamped text embedded anywhere but agy's own place, differing by a second, stands; the stamp around it is the clock's", async () => {
  await withDerivation(({ derive, remainder, differing }) => {
    const base = derive("Say hello.");
    const messages = base.messages ?? [];
    const turnAt = messages.findIndex((message) => message.origin?.from === "turn");
    const replyAt = messages.findIndex(
      (message) =>
        message.role === "assistant" && message.parts.some((part) => part.type === "text"),
    );
    const resultAt = messages.findIndex((message) =>
      message.parts.some((part) => part.type === "tool_result"),
    );
    const reply = messages[replyAt];
    const result = messages[resultAt];
    if (turnAt === -1 || reply === undefined || result === undefined) {
      throw new Error("the fixture derives no turn, reply, or tool result message");
    }
    const userTurn = (content: StampedText): readonly [number, Message] => [
      turnAt,
      text(content, TURN),
    ];
    const standing: readonly [embedding: string, placed: Placed][] = [
      [
        "a request pasted into the user's text",
        (s) => userTurn(userRequest(`Explain this trace:\n${embedded(s)}`, FIXED, [])),
      ],
      [
        "a restart notice pasted into the user's text",
        (s) =>
          userTurn(userRequest(`What is this?\n${notice(`2026-01-01T01:02:0${s}Z`)}`, FIXED, [])),
      ],
      [
        "a context summary pasted into the user's text",
        (s) =>
          userTurn(
            userRequest(
              `Why this?\n${contextSummary("Read notes.", ["Hi"], clock(s)).text}`,
              FIXED,
              [],
            ),
          ),
      ],
      [
        "the tags quoted around a stamp in the user's text, the real block after",
        (s) => userTurn(userRequest(quotedTags(s), FIXED, [])),
      ],
      [
        "a pasted request carried into a compaction summary's request list",
        (s) =>
          userTurn(contextSummary("Read notes.", [`Explain this trace:\n${embedded(s)}`], FIXED)),
      ],
      [
        "a stamped request inside a slash command's model-facing text",
        (s) => userTurn(userRequest("Hi", FIXED, [slash(embedded(s))])),
      ],
      [
        "a request quoted in the model's reply",
        (s) => [replyAt, { ...reply, parts: [textPart(`The request was:\n${embedded(s)}`)] }],
      ],
      ["a request inside an injected system message", (s) => userTurn(systemMessage(embedded(s)))],
      [
        "an ISO time in a tool result",
        (s) => [
          resultAt,
          {
            ...result,
            parts: result.parts.map((part) =>
              part.type === "tool_result"
                ? { ...part, parts: [textPart(`{"output":"2026-01-01T01:02:0${s}Z"}`)] }
                : part,
            ),
          },
        ],
      ],
    ];
    const owned: readonly [place: string, placed: Placed][] = [
      [
        "the turn's own line around a pasted request",
        (s) => userTurn(userRequest(`Explain this trace:\n${embedded("3")}`, clock(s), [])),
      ],
      [
        "the turn's own line before a slash command holding a stamped request",
        (s) => userTurn(userRequest("Hi", clock(s), [slash(embedded("3"))])),
      ],
      [
        "the summary's own line above a listed pasted request",
        (s) =>
          userTurn(
            contextSummary("Read notes.", [`Explain this trace:\n${embedded("3")}`], clock(s)),
          ),
      ],
      [
        "the turn's own line after the quoted tags",
        (s) => userTurn(userRequest(quotedTags("3"), clock(s), [])),
      ],
      [
        "the restart notice's own stamp",
        (s) => userTurn(systemMessage(resumeNotice(STAMP_SECOND(s)))),
      ],
    ];
    const pair = (placed: Placed): readonly [derived: Request, live: Request] => {
      const [at, derivedMessage] = placed("3");
      const [, liveMessage] = placed("4");

      return [swapped(base, at, derivedMessage), swapped(base, at, liveMessage)];
    };

    for (const [embedding, placed] of standing) {
      const [derived, live] = pair(placed);
      const differs = differing(derived, live);
      expect([embedding, differs.length]).toEqual([embedding, 1]);
      expect([embedding, remainder(derived, live)]).toEqual([embedding, differs]);
    }
    for (const [place, placed] of owned) {
      const [derived, live] = pair(placed);
      expect([place, differing(derived, live).length]).toEqual([place, 1]);
      expect([place, remainder(derived, live)]).toEqual([place, []]);
    }
  });
});

// A historical user step's time is the session's own, replayed as agy replays it, so the derive writes it plain: a
// second's drift in it between the derived and the live side is a difference, never the clock's.
test("a historical user step's time, replayed from the session, carries no stamp: a second's drift in it is a difference", async () => {
  await withDerivation(({ derive, remainder, differing }) => {
    const base = derive("Say hello.");
    const messages = base.messages ?? [];
    const storedAt = messages.findIndex(
      (message) =>
        message.origin?.from === "step" &&
        message.role === "user" &&
        message.parts.some(
          (part) => part.type === "text" && part.text.includes("The current local time is: "),
        ),
    );
    const stored = messages[storedAt];
    const part = stored?.parts[0];
    if (stored === undefined || part?.type !== "text") {
      throw new Error("the fixture derives no stored user turn with a time line");
    }
    const shifted = part.text.replace(
      /(The current local time is: \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:)(\d{2})/,
      (_, head: string, seconds: string) =>
        `${head}${String((Number(seconds) + 1) % 60).padStart(2, "0")}`,
    );
    const live = swapped(base, storedAt, { ...stored, parts: [textPart(shifted)] });

    expect(shifted).not.toBe(part.text);
    expect(part.stamps).toBeUndefined();
    expect(differing(base, live)).toHaveLength(1);
    expect(remainder(base, live)).toEqual(differing(base, live));
  });
});
