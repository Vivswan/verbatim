// The checker's own guard: a fixture that holds every invariant passes it, and each relation broken alone, in a
// copy of a fixture's lines, comes back named, and nothing else does. A checker that stopped checking something
// would pass the broken file here and the write tests would be asserting nothing about it.
import { expect, setDefaultTimeout, test } from "bun:test";
import { join, resolve } from "node:path";
import type { Mutable } from "../../../../src/atif/document/util.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import {
  linesOf,
  ordinalOf,
  postTurnCompaction,
  type Line as Written,
} from "../harness/fixtures.ts";
import { brokenInvariants, RELATIONS } from "./invariants.ts";

setDefaultTimeout(STORE_CAP);

const FIXTURES = resolve(import.meta.dir, "../../../fixtures/sessions/codex");

/** A rollout line a control may edit in place: the module's line, its fields writable. */
type Line = Mutable<Written>;

function controlLines(name: string): Line[] {
  return linesOf(join(FIXTURES, name)) as Line[];
}

function firstWindowOf(lines: readonly Line[]): string {
  const window = lines[0]?.payload.context_window as { window_id?: string } | undefined;

  return String(window?.window_id);
}

function at(lines: Line[], type: string, which = 0): Line {
  const line = lines.filter((candidate) => candidate.type === type)[which];
  if (line === undefined) throw new Error(`no ${type} line ${which}`);

  return line;
}

function metadataOf(line: Line): Record<string, unknown> {
  if (line.metadata === undefined) throw new Error(`line ${line.ordinal} has no metadata`);

  return line.metadata;
}

function entriesOf(line: Line): Record<string, unknown>[] {
  return line.payload.replacement_history_metadata as Record<string, unknown>[];
}

test.each([
  "text-turn.jsonl",
  "tool-calls.jsonl",
  "compaction.jsonl",
  "two-answers.jsonl",
  "legacy.jsonl",
])("%s holds every invariant as written", (name) => {
  const lines = controlLines(name);

  expect(brokenInvariants(lines, firstWindowOf(lines))).toEqual([]);
});

// Each control: the relation it breaks, the fixture, the one edit, and the detail the checker must give.
const CONTROLS: readonly {
  readonly relation: (typeof RELATIONS)[number];
  readonly edit: string;
  readonly fixture: string;
  readonly breakIt: (lines: Line[]) => void;
  readonly named: RegExp;
}[] = [
  {
    relation: "ordinal",
    edit: "ordinals contiguous",
    fixture: "text-turn.jsonl",
    breakIt: (lines) => {
      const turn = at(lines, "turn_context");
      turn.ordinal = ordinalOf(turn) + 1;
    },
    named: /^\d+ at position \d+$/,
  },
  {
    relation: "ordinal",
    edit: "no ordinal on a legacy-mode line",
    fixture: "legacy.jsonl",
    breakIt: (lines) => {
      at(lines, "turn_context").ordinal = 2;
    },
    named: /^2 on a legacy-mode line at position 2$/,
  },
  {
    relation: "history-number",
    edit: "history numbers contiguous",
    fixture: "text-turn.jsonl",
    breakIt: (lines) => {
      metadataOf(at(lines, "response_item", 3)).history_sequence = 9;
    },
    named: /^history_sequence 9 at item 4$/,
  },
  {
    relation: "sampled",
    edit: "an item samples through an earlier item",
    fixture: "text-turn.jsonl",
    breakIt: (lines) => {
      metadataOf(at(lines, "response_item", 3)).sampled_through_sequence = 4;
    },
    named: /^item 4 sampled through 4, which is not an earlier item$/,
  },
  {
    relation: "history-length",
    edit: "a compaction's history and metadata have one length",
    fixture: "compaction.jsonl",
    breakIt: (lines) => {
      const history = at(lines, "compacted").payload.replacement_history as unknown[];
      history.push(history.at(-1));
    },
    named: /differ in length$/,
  },
  {
    relation: "history-order",
    edit: "a compaction's history numbers rise",
    fixture: "compaction.jsonl",
    breakIt: (lines) => {
      const payload = at(lines, "compacted").payload;
      const history = payload.replacement_history as unknown[];
      const entries = entriesOf(at(lines, "compacted"));
      const [firstItem, secondItem] = history;
      const [firstEntry, secondEntry] = entries;
      if (firstEntry === undefined || secondEntry === undefined)
        throw new Error("two entries expected");

      history[0] = secondItem;
      history[1] = firstItem;
      entries[0] = secondEntry;
      entries[1] = firstEntry;
    },
    named: /history number 1 after 2$/,
  },
  {
    relation: "history-retained",
    edit: "a retained history item carries its line's number",
    fixture: "compaction.jsonl",
    breakIt: (lines) => {
      const third = entriesOf(at(lines, "compacted"))[2];
      if (third !== undefined) third.history_sequence = 4;
    },
    named: /history item msg_user_1 carries 4\/0\/false, its line 3\/0\/false$/,
  },
  {
    relation: "history-new",
    edit: "a new history item takes the next number",
    fixture: "compaction.jsonl",
    breakIt: (lines) => {
      const last = entriesOf(at(lines, "compacted")).at(-1);
      if (last !== undefined) last.history_sequence = 9;
    },
    named: /new history number 9, expected 6$/,
  },
  {
    relation: "history-new",
    edit: "a new history item never takes a number an item has",
    fixture: "compaction.jsonl",
    breakIt: (lines) => {
      const [first] = at(lines, "compacted").payload.replacement_history as Record<
        string,
        unknown
      >[];
      if (first !== undefined) first.id = "msg_new";
    },
    named: /new history number 1 is an item's already$/,
  },
  {
    relation: "history-retained",
    edit: "a retained history entry carries its line's metadata",
    fixture: "compaction.jsonl",
    breakIt: (lines) => {
      const [first] = entriesOf(at(lines, "compacted"));
      if (first !== undefined) first.client_authored = true;
    },
    named: /history item msg_dev_2 carries 1\/0\/true, its line 1\/0\/false$/,
  },
  {
    relation: "latest-usage",
    edit: "a compaction carries the usage record before it whole",
    fixture: "compaction.jsonl",
    breakIt: (lines) => {
      (at(lines, "compacted").payload.latest_token_usage_record as Record<string, unknown>).model =
        "other-model";
    },
    named: /the record before it is resp_0002, or the record differs$/,
  },
  {
    relation: "sampled",
    edit: "a history entry samples through an earlier item",
    fixture: "compaction.jsonl",
    breakIt: (lines) => {
      const last = entriesOf(at(lines, "compacted")).at(-1);
      if (last !== undefined) last.sampled_through_sequence = 6;
    },
    named: /entry 6 sampled through 6, which is not an earlier item$/,
  },
  {
    relation: "window-number",
    edit: "window numbers count the chain",
    fixture: "compaction.jsonl",
    breakIt: (lines) => {
      at(lines, "compacted").payload.window_number = 2;
    },
    named: /^window_number 2, expected 1$/,
  },
  {
    relation: "window-previous",
    edit: "each window follows the one before",
    fixture: "compaction.jsonl",
    breakIt: (lines) => {
      at(lines, "compacted").payload.previous_window_id = "elsewhere";
    },
    named: /^previous_window_id elsewhere at window 1$/,
  },
  {
    relation: "window-first",
    edit: "each window names the thread's first",
    fixture: "compaction.jsonl",
    breakIt: (lines) => {
      at(lines, "compacted").payload.first_window_id = "elsewhere";
    },
    named: /^first_window_id elsewhere$/,
  },
  {
    relation: "latest-usage",
    edit: "a compaction names the usage record before it",
    fixture: "compaction.jsonl",
    breakIt: (lines) => {
      at(lines, "compacted").payload.latest_token_usage_record = { response_id: "resp_9999" };
    },
    named: /names usage resp_9999, the record before it is resp_0002/,
  },
  {
    relation: "usage-turn",
    edit: "a usage record carries the active turn",
    fixture: "text-turn.jsonl",
    breakIt: (lines) => {
      at(lines, "token_usage_record").payload.turn_id = "elsewhere";
    },
    named: /^usage resp_0001 carries turn_id elsewhere and root_turn_id [0-9a-f-]+ under turn /,
  },
  {
    relation: "turn-empty",
    edit: "a turn context is followed by an item before the next",
    fixture: "second-turn.jsonl",
    breakIt: (lines) => {
      const second = at(lines, "turn_context", 1);
      const copy = JSON.parse(JSON.stringify(second)) as Line;
      lines.splice(lines.indexOf(second), 0, copy);
      for (const [index, line] of lines.entries()) line.ordinal = index;
    },
    named: /^turn [0-9a-f-]+ has no item before the turn at \d+$/,
  },
  {
    relation: "turn-empty",
    edit: "a final turn context is followed by an item before the end of the file",
    fixture: "text-turn.jsonl",
    breakIt: (lines) => {
      const copy = JSON.parse(JSON.stringify(at(lines, "turn_context"))) as Line;
      copy.ordinal = lines.length;
      lines.push(copy);
    },
    named: /^turn [0-9a-f-]+ has no item before the end of the file$/,
  },
  {
    relation: "history-new",
    edit: "an empty id retains nothing: a history entry with one is a new item",
    fixture: "compaction.jsonl",
    breakIt: (lines) => {
      at(lines, "response_item", 0).payload.id = "";
      const [first] = at(lines, "compacted").payload.replacement_history as Record<
        string,
        unknown
      >[];
      if (first !== undefined) first.id = "";
    },
    named: /^compaction at \d+: new history number 1 is an item's already$/,
  },
  {
    relation: "usage-turn",
    edit: "a compaction's usage record carries the turn the compaction opens, not the active one",
    fixture: "compaction.jsonl",
    breakIt: (lines) => {
      const usage = at(lines, "token_usage_record", 1);
      const before = at(lines, "turn_context").payload.turn_id;
      // The compacted line carries the record whole, so its copy moves with it and latest-usage stays quiet.
      const copy = at(lines, "compacted").payload.latest_token_usage_record as Record<
        string,
        unknown
      >;
      for (const record of [usage.payload, copy]) {
        record.turn_id = before;
        record.root_turn_id = before;
      }
    },
    named:
      /^usage resp_0002 carries turn_id [0-9a-f-]+b6 and root_turn_id [0-9a-f-]+b6 under turn [0-9a-f-]+b7 of root [0-9a-f-]+b7$/,
  },
  {
    relation: "usage-turn",
    edit: "a usage record carries its turn context's root turn apart from its turn (a spawned agent's turn)",
    fixture: "compaction.jsonl",
    breakIt: (lines) => {
      at(lines, "turn_context", 1).payload.root_turn_id = at(lines, "turn_context").payload.turn_id;
    },
    named:
      /^usage resp_0003 carries turn_id [0-9a-f-]+b7 and root_turn_id [0-9a-f-]+b7 under turn [0-9a-f-]+b7 of root [0-9a-f-]+b6$/,
  },
  {
    relation: "usage-turn",
    edit: "a usage record's root turn is the active turn too",
    fixture: "text-turn.jsonl",
    breakIt: (lines) => {
      at(lines, "token_usage_record").payload.root_turn_id = "elsewhere";
    },
    named: /^usage resp_0001 carries turn_id [0-9a-f-]+ and root_turn_id elsewhere under turn /,
  },
  {
    relation: "usage-turn",
    edit: "a usage record sits inside a turn",
    fixture: "text-turn.jsonl",
    breakIt: (lines) => {
      const usage = at(lines, "token_usage_record");
      const turn = at(lines, "turn_context");
      lines.splice(lines.indexOf(usage), 1);
      lines.splice(lines.indexOf(turn), 0, usage);
      for (const [index, line] of lines.entries()) line.ordinal = index;
    },
    named: /under turn \(none\) of root \(none\)$/,
  },
  {
    relation: "usage-numeric",
    edit: "a usage record's counts are numbers",
    fixture: "text-turn.jsonl",
    breakIt: (lines) => {
      (at(lines, "token_usage_record").payload.usage as Record<string, unknown>).input_tokens = "5";
    },
    named: /^usage resp_0001: usage\.input_tokens not a number$/,
  },
  {
    relation: "usage-turn-total",
    edit: "a turn total is the sum of the turn's records",
    fixture: "tool-calls.jsonl",
    breakIt: (lines) => {
      (
        at(lines, "token_usage_record", 1).payload.turn_token_usage as Record<string, unknown>
      ).output_tokens = 1;
    },
    named: /^usage resp_0002: not the sum of the turn's records so far$/,
  },
  {
    relation: "usage-thread-total",
    edit: "a thread total is the sum of the thread's records",
    fixture: "tool-calls.jsonl",
    breakIt: (lines) => {
      (
        at(lines, "token_usage_record", 2).payload.thread_token_usage as Record<string, unknown>
      ).input_tokens = 1;
    },
    named: /^usage resp_0003: not the sum of the thread's records so far$/,
  },
  {
    relation: "authorship",
    edit: "an item's authorship is a boolean",
    fixture: "text-turn.jsonl",
    breakIt: (lines) => {
      metadataOf(at(lines, "response_item", 2)).client_authored = "bogus";
    },
    named: /^item 3 client_authored "bogus" is not a boolean$/,
  },
];

// A second compaction appended after the last usage record: its history the first's summary carried forward and
// a new summary, its window the next in the chain, carrying the usage record before it whole.
function appendSecondCompaction(lines: Line[]): void {
  const first = at(lines, "compacted");
  const payload = first.payload;
  const summary = (payload.replacement_history as Record<string, unknown>[]).at(-1);
  const entry = entriesOf(first).at(-1);
  const usage = lines.filter((line) => line.type === "token_usage_record").at(-1);
  if (summary === undefined || entry === undefined || usage === undefined)
    throw new Error("a history, an entry and a usage record expected");

  lines.push({
    timestamp: first.timestamp,
    type: "compacted",
    ordinal: lines.length,
    payload: {
      ...payload,
      replacement_history: [summary, { ...summary, id: "msg_sum_2" }],
      replacement_history_metadata: [
        { ...entry },
        { history_sequence: 9, sampled_through_sequence: 8, client_authored: false },
      ],
      window_number: 2,
      previous_window_id: payload.window_id,
      window_id: "00000000-0000-4000-8000-0000000000a7",
      compaction_response_id: "resp_0004",
      latest_token_usage_record: usage.payload,
    },
  });
}

// The absence paths: each edit leaves a file the checker passes (an absence is not a zero), and the break beside
// it, the one the absence could mask, is still the one relation named.
const ABSENCES: readonly {
  readonly edit: string;
  readonly fixture: string;
  readonly absent: (lines: Line[]) => void;
  readonly breakIt: (lines: Line[]) => void;
  readonly relation: (typeof RELATIONS)[number];
  readonly named: RegExp;
}[] = [
  {
    edit: "an item line without metadata counts among the items",
    fixture: "text-turn.jsonl",
    absent: (lines) => {
      delete at(lines, "response_item", 1).metadata;
    },
    breakIt: (lines) => {
      metadataOf(at(lines, "response_item", 3)).history_sequence = 9;
    },
    relation: "history-number",
    named: /^history_sequence 9 at item 4$/,
  },
  {
    edit: "an item's absent sampled point is retained absent through a compaction",
    fixture: "compaction.jsonl",
    absent: (lines) => {
      delete metadataOf(at(lines, "response_item", 0)).sampled_through_sequence;
      delete entriesOf(at(lines, "compacted"))[0]?.sampled_through_sequence;
    },
    breakIt: (lines) => {
      const [entry] = entriesOf(at(lines, "compacted"));
      if (entry !== undefined) entry.sampled_through_sequence = 0;
    },
    relation: "history-retained",
    named: /carries 1\/0\/false, its line 1\/undefined\/false$/,
  },
  {
    edit: "a compaction's turn context after its line needs no item before the next turn's (a post-turn compaction's is the completed turn's again)",
    fixture: "compaction.jsonl",
    absent: (lines) => {
      lines.splice(0, lines.length, ...postTurnCompaction(lines));
    },
    breakIt: (lines) => {
      const last = at(lines, "turn_context", 2);
      const copy = JSON.parse(JSON.stringify(last)) as Line;
      lines.splice(lines.indexOf(last), 0, copy);
      for (const [index, line] of lines.entries()) line.ordinal = index;
    },
    relation: "turn-empty",
    named: /^turn [0-9a-f-]+b7 has no item before the turn at \d+$/,
  },
  {
    edit: "a prior entry without a sampled point is carried without one into a second compaction",
    fixture: "compaction.jsonl",
    absent: (lines) => {
      delete entriesOf(at(lines, "compacted")).at(-1)?.sampled_through_sequence;
      appendSecondCompaction(lines);
    },
    breakIt: (lines) => {
      const [entry] = entriesOf(at(lines, "compacted", 1));
      if (entry !== undefined) entry.sampled_through_sequence = 4;
    },
    relation: "history-retained",
    named: /carries 6\/4\/false, its line 6\/undefined\/false$/,
  },
];

test.each(ABSENCES.map((control) => [control.edit, control] as const))(
  "an absence the checker takes, the break beside it still named: %s",
  (_edit, control) => {
    const lines = controlLines(control.fixture);
    control.absent(lines);

    expect(brokenInvariants(lines, firstWindowOf(lines))).toEqual([]);

    control.breakIt(lines);
    const findings = brokenInvariants(lines, firstWindowOf(lines));
    const relations = findings.map((message) => message.slice(0, message.indexOf(": ")));
    const details = findings.map((message) => message.slice(message.indexOf(": ") + 2));

    expect(new Set(relations)).toEqual(new Set([control.relation]));
    expect(details.some((detail) => control.named.test(detail))).toBe(true);
  },
);

test.each(CONTROLS.map((control) => [control.edit, control] as const))(
  "broken alone, the checker names it: %s",
  (_edit, control) => {
    const lines = controlLines(control.fixture);
    control.breakIt(lines);
    const findings = brokenInvariants(lines, firstWindowOf(lines));
    const relations = findings.map((message) => message.slice(0, message.indexOf(": ")));
    const details = findings.map((message) => message.slice(message.indexOf(": ") + 2));

    expect(new Set(relations)).toEqual(new Set([control.relation]));
    expect(details.some((detail) => control.named.test(detail))).toBe(true);
  },
);

test("the controls break every relation the checker holds", () => {
  expect(new Set(CONTROLS.map((control) => control.relation))).toEqual(new Set(RELATIONS));
});
