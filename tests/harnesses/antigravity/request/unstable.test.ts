// An unstable span is named by the token the store's grammar owns around it on both sides, with the kind of its
// GAPS.md row: the conversation id agy spells in its prompt, and the wall clock it stamps behind its three labels,
// whose seconds alone the two runs differ in; a timestamp behind none of them is a tool's or the model's and names
// nothing; a kind with no row fails the release tier's GAPS check, and a place no grammar holds fails the build naming
// both runs' slices. The clock's leaf is declared, so a build never waits for its two runs to disagree there; the
// declaration must then cover every wire leaf the derive's own clock moves.
import { expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { harness } from "../../../../src/harnesses/antigravity/harness/harness.ts";
import { deriveRequest } from "../../../../src/harnesses/antigravity/request/derive.ts";
import { unstableSpan } from "../../../../src/harnesses/antigravity/request/unstable.ts";
import { SUMMARY_TIME_LABEL } from "../../../../src/harnesses/antigravity/request/wire.ts";
import { readTrajectory } from "../../../../src/harnesses/antigravity/session/read.ts";
import { type DiffEntry, structuralDiff } from "../../../../src/profile/measure/diff.ts";
import { ownedVariation } from "../../../../src/profile/measure/unstable.ts";
import { openaiChat } from "../../../../src/request/openai-chat.ts";
import { vary } from "../../../helpers/profile/variation.ts";
import { gapRows } from "../../../helpers/repo/gaps_rows.ts";
import { filledFor, fixtureDb, profileFixture, withScratch } from "../harness/shared.ts";

test.each([
  {
    first: "The current local time is: 2026-03-04T09:00:07-05:00",
    second: "The current local time is: 2026-03-04T09:00:12-05:00",
    named: { start: 27, end: 52, kind: "timestamp" },
  },
  {
    first: "[Message] timestamp=2026-03-04T14:00:07Z sender=system",
    second: "[Message] timestamp=2026-03-04T14:00:12Z sender=system",
    named: { start: 20, end: 40, kind: "timestamp" },
  },
  {
    first: "This summary was generated at 2026-03-04T09:00:07-05:00.",
    second: "This summary was generated at 2026-03-04T09:00:12-05:00.",
    named: { start: 30, end: 55, kind: "timestamp" },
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
  {
    first: "The current local time is: Sat Dec 27 2026.",
    second: "The current local time is: Sat Dec 28 2026.",
  },
  {
    first: "The current local time is: 12026-03-04T09:00:07.000Z.",
    second: "The current local time is: 12026-03-04T09:00:12.000Z.",
  },
  { first: '{"output":"2026-03-04T09:00:07Z"}', second: '{"output":"2026-03-04T09:00:12Z"}' },
  {
    first: "timestamp=2026-03-04T14:00:07Z sender=system",
    second: "timestamp=2026-03-04T14:00:12Z sender=system",
  },
])("$first against $second names no slice, the control for the naming", ({ first, second }) => {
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
    const placement = { home, osHome: home, userHome: home, workspace, tree: workspace };
    const document = await readTrajectory(fixtureDb(dir));
    const wire = (date: string) => {
      const { profile, values } = filledFor(fixture, document, placement, { date });

      return openaiChat.render(
        deriveRequest(document, profile, { type: "user", text: "Say hello." }, placement, values),
      );
    };

    const moved = structuralDiff({ body: wire("2026-02-03") }, { body: wire("2026-02-04") });
    const owned = ownedVariation({ paths: [], namer: harness }, moved);
    // A tool result's text holding a timestamp is a tool's, behind neither label: its difference stands.
    const result = (stamp: string) => ({
      body: {
        messages: [{ role: "tool", tool_call_id: "call_1", content: `{"output":"${stamp}"}` }],
      },
    });
    const inside = structuralDiff(result("2026-02-03T10:00:00Z"), result("2026-02-03T10:00:01Z"));
    const ownedInside = ownedVariation({ paths: [], namer: harness }, inside);
    // A context summary after a compaction: its generation time is the clock's, its text is the model's.
    const summary = (time: string, text: string) => ({
      body: {
        messages: [
          { role: "user", content: `<CONTEXT_SUMMARY>\n${SUMMARY_TIME_LABEL}${time}.\n\n${text}` },
        ],
      },
    });
    const generated = (time: string): string => `2026-02-03T10:00:${time}+00:00`;
    const restamped = structuralDiff(
      summary(generated("00"), "Read notes."),
      summary(generated("07"), "Read notes."),
    );
    const reworded = structuralDiff(
      summary(generated("00"), "Read notes."),
      summary(generated("00"), "Read nothing."),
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
