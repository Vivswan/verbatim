// What the codex writer would lose on a second write of a read rollout: an id minted over a retained one (an
// item, a usage record, a compaction), a changed message or compaction summary written under its retained id with
// the original's passthrough, a file that differs when written twice, a kept line moved out of file order, a part
// with no form passing, or a blank id retaining a line. Apart from differential.test.ts, which holds the differential
// over every edit, and write.test.ts, the rollout's shape, so that each file stays readable at its size.
import { expect, test } from "bun:test";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { setInUnsafe } from "@thi.ng/paths";
import { omit } from "es-toolkit";
import { type Step, VERBATIM_EXTENSION_NAMESPACE } from "../../../../src/atif/document/records.ts";
import type {
  CompactionExtension,
  StepExtension,
} from "../../../../src/harnesses/codex/harness/records.ts";
import { admittedBase } from "../../../../src/harnesses/codex/session/assignments.ts";
import { exemplars } from "../../../../src/harnesses/codex/session/exemplars.ts";
import { read } from "../../../../src/harnesses/codex/session/read.ts";
import { unsupportedFields } from "../../../../src/harnesses/codex/session/unsupported.ts";
import { write } from "../../../../src/harnesses/codex/session/write.ts";
import { messageKeptAcrossCompaction } from "../../../../src/harnesses/codex/store/items.ts";
import { injectedKinds } from "../../../../src/harnesses/codex/store/plan.ts";
import { extensionOf, uuidSpelled } from "../../../../src/harnesses/codex/store/util.ts";
import {
  SESSION_DERIVED,
  type SessionDocument,
  UnsupportedFieldsError,
} from "../../../../src/harnesses/contract/records.ts";
import type { Profile } from "../../../../src/profile/store/records.ts";
import type { JsonObject } from "../../../../src/shared/json.ts";
import { without } from "../../census/record-contract.ts";
import {
  baseStep,
  expectReadsBackAs,
  FIXTURES,
  foreign,
  inserting,
  items,
  type Line,
  MIRROR_PATH,
  ordinalOf,
  PROFILE,
  ROLLOUTS,
  readFixtureDocument,
  refusalOf,
  replacing,
  stepsOf,
  uncounted,
  WORKSPACE,
  withElementType,
  withHome,
  withRolloutFile,
  withSteps,
  writeInto,
} from "../harness/fixtures.ts";

/** The ids of a file's items, in file order. */
function itemIds(lines: readonly Line[]): string[] {
  return items(lines).flatMap((item) => (typeof item.id === "string" ? [item.id] : []));
}

/** The string under `key` of each line of `type`, in file order; a line without one is a defect of the file. */
function idsOf(lines: readonly Line[], type: string, key: string): string[] {
  return lines
    .filter((line) => line.type === type)
    .map((line) => {
      const id = line.payload[key];
      if (typeof id !== "string") throw new Error(`a ${type} line without a string ${key}`);

      return id;
    });
}

// The cases below reshape the steps, so a declared session start, end, or rollup would move off the file's
// derivation and be refused, which is the session suites' fact, not these cases'.
function foreignToReshape(): SessionDocument {
  const given = foreign("text-turn.atif.jsonl");
  const sessions = given.trajectory.sessions.map((record) => ({
    ...record,
    session: omit(record.session, SESSION_DERIVED),
  }));

  return { ...given, trajectory: { ...given.trajectory, sessions } };
}

// The writer's ids are a function of a step's place, so a step inserted before a retained one would mint the id
// that retained one took at the earlier write; the retained ids are reserved first, and the minted one moves on.
test("a fresh step inserted before a retained one takes an id of its own, and the retained ids stand in their order", async () => {
  const given = foreignToReshape();
  await withHome(async (home) => {
    const first = await writeInto(join(home, "1"), given);
    const readBack = await read(first.path);
    const edited = inserting(readBack, 0, {
      source: "user",
      content: [{ type: "text", text: "Before all." }],
    });
    const second = await writeInto(join(home, "2"), edited);
    const before = itemIds(first.lines);
    const after = itemIds(second.lines);

    expect(after.slice(1)).toEqual(before);
    expect(before).not.toContain(after[0]);
  });
});

// The writer mints a usage record's response id and a compaction's response id by the step's place too, so a
// step inserted before a retained one would mint the id that retained one took; those ids are reserved as well.
test("a usage record or a compaction inserted before a retained one takes a response id of its own, and the retained one keeps its id at its new place", async () => {
  const given = foreignToReshape();
  const counted = (text: string): Step => ({
    source: "agent",
    content: [{ type: "text", text }],
    metrics: { input_tokens: 7, output_tokens: 2 },
  });
  const compaction = (summary: string): Step => ({ source: "system", compaction: { summary } });
  const base = withSteps(given, (steps) => [
    ...steps.filter((step) => step.source === "user").slice(0, 1),
    counted("First count."),
    compaction("First summary."),
  ]);
  await withHome(async (home) => {
    const first = await writeInto(join(home, "1"), base);
    const readBack = await read(first.path);
    // The inserted count takes the retained count's place (1) and the inserted compaction the retained
    // compaction's (2): each would mint the id the retained one took at the first write.
    const edited = inserting(
      inserting(readBack, 1, counted("Inserted count.")),
      2,
      compaction("Inserted summary."),
    );
    const second = await writeInto(join(home, "2"), edited);
    const [retainedResponse] = idsOf(first.lines, "token_usage_record", "response_id");
    const [retainedCompaction] = idsOf(first.lines, "compacted", "compaction_response_id");
    const responses = idsOf(second.lines, "token_usage_record", "response_id");
    const compactions = idsOf(second.lines, "compacted", "compaction_response_id");

    expect(responses).toHaveLength(2);
    expect(responses[1]).toBe(retainedResponse ?? "");
    expect(responses[0]).not.toBe(retainedResponse);
    expect(compactions).toHaveLength(2);
    expect(compactions[1]).toBe(retainedCompaction ?? "");
    expect(compactions[0]).not.toBe(retainedCompaction);
  });
});

// A step's own `metrics.response_id` is written as given, so a fresh counted step before it would mint that very
// id; the given ids are reserved like the ones read from a rollout.
test("a fresh counted step before a step that names the response id the fresh one would mint takes another id, and the named one stands", async () => {
  const given = foreignToReshape();
  const user = withSteps(given, (steps) =>
    steps.filter((step) => step.source === "user").slice(0, 1),
  );
  const counted = (text: string, responseId?: string): Step => ({
    source: "agent",
    content: [{ type: "text", text }],
    metrics: {
      input_tokens: 7,
      output_tokens: 2,
      ...(responseId === undefined ? {} : { response_id: responseId }),
    },
  });
  await withHome(async (home) => {
    const alone = await writeInto(
      join(home, "1"),
      withSteps(user, (steps) => [...steps, counted("Fresh.")]),
    );
    const [minted] = idsOf(alone.lines, "token_usage_record", "response_id");
    if (minted === undefined) throw new Error("no usage record");
    const both = await writeInto(
      join(home, "2"),
      withSteps(user, (steps) => [...steps, counted("Fresh."), counted("Given.", minted)]),
    );
    const ids = idsOf(both.lines, "token_usage_record", "response_id");

    expect(ids).toHaveLength(2);
    expect(ids[1]).toBe(minted);
    expect(ids[0]).not.toBe(minted);
  });
});

// A usage record no response claimed stays a context line the writer writes back as read; it may carry the very
// id a fresh counted step at its place would mint, so the context lines' ids are reserved like the steps'.
test("a kept usage record no response claimed keeps its response id, and a fresh counted step at its place takes another", async () => {
  const given = foreignToReshape();
  const user = withSteps(given, (steps) =>
    steps.filter((step) => step.source === "user").slice(0, 1),
  );
  const counted: Step = {
    source: "agent",
    content: [{ type: "text", text: "Fresh." }],
    metrics: { input_tokens: 7, output_tokens: 2 },
  };
  await withHome(async (home) => {
    const learned = await writeInto(
      join(home, "1"),
      withSteps(user, (steps) => [...steps, counted]),
    );
    const record = learned.lines.find((line) => line.type === "token_usage_record");
    const minted = record?.payload.response_id;
    if (record === undefined || typeof minted !== "string") throw new Error("no usage record");
    const alone = await writeInto(join(home, "2"), user);
    const last = alone.lines.at(-1);
    if (last === undefined) throw new Error("an empty file");
    // Appended after the user message, the record finds no open response and reads back as a context line.
    appendFileSync(alone.path, `${JSON.stringify({ ...record, ordinal: ordinalOf(last) + 1 })}\n`);
    const readBack = await read(alone.path);
    const both = await writeInto(join(home, "3"), inserting(readBack, 1, counted));
    const ids = idsOf(both.lines, "token_usage_record", "response_id");

    expect(ids).toHaveLength(2);
    expect(ids.filter((id) => id === minted)).toHaveLength(1);
    expect(new Set(ids).size).toBe(2);
  });
});

// An edited or emptied kept message is rendered anew under its retained id with the ATIF's content; the item's
// own keys ride on it (its status, its passthrough), as every item rendered anew keeps its keys, while an
// untouched message goes back byte for byte.
test("an edited or emptied message is written from the ATIF under its retained id, its status and passthrough riding on it, while an untouched message keeps its bytes", async () => {
  const document = await readFixtureDocument("text-turn.jsonl");
  const generated = {
    ...PROFILE,
    exemplars: await exemplars({
      sessionId: "",
      paths: ROLLOUTS.map((name) => join(FIXTURES, name)),
    }),
  };
  const agentEdited = (edit: (step: Step) => Step) =>
    withSteps(document, (steps) =>
      steps.map((step) => (step.source === "agent" ? edit(step) : step)),
    );
  const retexted = agentEdited((step) => ({
    ...step,
    content: (step.content ?? []).map((part) =>
      part.type === "text" ? { ...part, text: "Hello from the edit." } : part,
    ),
  }));
  const emptied = agentEdited((step) => omit(step, ["content"]));
  const assistant = (lines: readonly Line[]) =>
    items(lines).find((item) => item.role === "assistant");
  // An element edited in place keeps its own keys (the fixture's annotations) under the new text.
  const rendered = (content: readonly JsonObject[]) =>
    expect.objectContaining({
      type: "message",
      status: "completed",
      id: "msg_asst_1",
      role: "assistant",
      internal_chat_message_metadata_passthrough: expect.objectContaining({
        content_item_kinds: ["unknown"],
      }),
      content: content.map((element) => expect.objectContaining(element)),
    });
  await withHome(async (home) => {
    for (const [name, profile] of [
      ["fixture", PROFILE],
      ["generated", generated],
    ] as const) {
      const same = await writeInto(join(home, name, "1"), document, WORKSPACE, profile);
      const changed = await writeInto(join(home, name, "2"), retexted, WORKSPACE, profile);
      const cleared = await writeInto(join(home, name, "3"), emptied, WORKSPACE, profile);

      expect([name, assistant(same.lines)]).toEqual([
        name,
        expect.objectContaining({
          id: "msg_asst_1",
          internal_chat_message_metadata_passthrough: expect.objectContaining({
            content_item_kinds: ["unknown"],
          }),
        }),
      ]);
      expect([name, assistant(changed.lines)]).toEqual([
        name,
        rendered([{ type: "output_text", text: "Hello from the edit." }]),
      ]);
      expect([name, assistant(cleared.lines)]).toEqual([name, rendered([])]);
    }
  });
});

// The compaction's fresh summary is a user message the ATIF decides, like any rendered message: the exemplar's
// passthrough described the exemplar's own content, and a user exemplar from a live rollout carries one.
test("a fresh compaction summary message carries no passthrough from the user exemplar, while a kept summary goes back as it was", async () => {
  const document = await readFixtureDocument("compaction.jsonl");
  const generated = {
    ...PROFILE,
    exemplars: await exemplars({
      sessionId: "",
      paths: ROLLOUTS.map((name) => join(FIXTURES, name)),
    }),
  };
  const edited = replacing(document, 4, (step) => ({
    ...step,
    compaction: { summary: "Edited summary." },
  }));
  const summaryOf = (lines: readonly Line[]) => {
    const compacted = lines.find((line) => line.type === "compacted");
    const history = compacted?.payload.replacement_history as JsonObject[] | undefined;

    return history?.at(-1);
  };
  await withHome(async (home) => {
    const same = await writeInto(join(home, "1"), document, WORKSPACE, generated);
    const changed = await writeInto(join(home, "2"), edited, WORKSPACE, generated);

    expect(summaryOf(same.lines)).toEqual({
      type: "message",
      id: "msg_sum_1",
      role: "user",
      content: [{ type: "input_text", text: expect.stringMatching(/^Another language model/) }],
    });
    expect(summaryOf(changed.lines)).toEqual({
      type: "message",
      id: expect.stringMatching(/^msg_/),
      role: "user",
      content: [{ type: "input_text", text: "Edited summary." }],
    });
  });
});

test("one document with a start time written twice gives the same file, and is the same document after", async () => {
  const document = await readFixtureDocument("compaction.jsonl");
  const edited = inserting(document, 4, {
    source: "agent",
    content: [{ type: "text", text: "Counted first." }],
    metrics: { input_tokens: 9, output_tokens: 2 },
    start_time: "2026-03-04T13:00:00.500Z",
    end_time: "2026-03-04T13:00:00.600Z",
  });
  const before = JSON.stringify(edited.trajectory);
  const uuids = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
  await withHome(async (home) => {
    const first = await writeInto(join(home, "1"), edited);
    const second = await writeInto(join(home, "2"), edited);

    expect(readFileSync(second.path, "utf8").replace(uuids, "(uuid)")).toBe(
      readFileSync(first.path, "utf8").replace(uuids, "(uuid)"),
    );
    expect(JSON.stringify(edited.trajectory)).toBe(before);
  });
});

test("a base step a trajectory carries writes as a developer item and is the header's base text, over no mirror, a part before it kept in place", async () => {
  const document = await readFixtureDocument("text-turn.jsonl");
  const stepped = inserting(
    without(document, MIRROR_PATH),
    0,
    baseStep("You are a stepped agent.", [{ type: "text", text: "A note before." }]),
  );
  await withHome(async (home) => {
    const { lines } = await writeInto(home, stepped);
    const [first] = items(lines);

    expect(lines[0]?.payload.base_instructions).toMatchObject({ text: "You are a stepped agent." });
    expect(first?.role).toBe("developer");
    expect(first?.content).toEqual([
      { type: "input_text", text: "A note before." },
      { type: "input_text", text: "You are a stepped agent." },
    ]);
  });
});

test("a reasoning part that says nothing about being a summary is the full text: written as content, read back as such", async () => {
  const document = withSteps(foreignToReshape(), (steps) => [
    ...steps,
    {
      source: "agent",
      content: [
        { type: "reasoning", reasoning: { text: "Full thought." } },
        { type: "text", text: "Said." },
      ],
      metrics: { input_tokens: 4, output_tokens: 1 },
      start_time: "2026-01-02T10:00:04Z",
      end_time: "2026-01-02T10:00:04Z",
    },
  ]);
  await withHome(async (home) => {
    const written = await writeInto(home, document);
    const reasoning = items(written.lines).find((item) => item.type === "reasoning");
    const back = await read(written.path);
    const part = back.trajectory.trajectories[0]?.steps.at(-1)?.content?.[0];

    expect(reasoning).toMatchObject({
      summary: [],
      content: [{ type: "reasoning_text", text: "Full thought." }],
    });
    expect(part).toMatchObject({ type: "reasoning", reasoning: { text: "Full thought." } });
    expect((part as { reasoning: { summarized?: boolean } }).reasoning.summarized).toBeUndefined();
  });
});

// Codex's parser takes a thread id in four spellings and matches the `urn:uuid:` prefix's lower-case bytes alone
// (uuid-rs 1.20 parser.rs), where uuidv7's parser takes that prefix in any case: the writer reads a recorded id or
// a kept line's thread id through one spelling, and an upper-case URN, a mixed form, or no UUID is none.
test.each([
  ["00000000-0000-4000-8000-00000000ABCD", "00000000-0000-4000-8000-00000000abcd"],
  ["0000000000004000800000000000ABCD", "00000000-0000-4000-8000-00000000abcd"],
  ["urn:uuid:00000000-0000-4000-8000-00000000ABCD", "00000000-0000-4000-8000-00000000abcd"],
  ["{00000000-0000-4000-8000-00000000abcd}", "00000000-0000-4000-8000-00000000abcd"],
  ["URN:UUID:00000000-0000-4000-8000-00000000abcd", undefined],
  ["{0000000000004000800000000000abcd}", undefined],
  ["example-thread", undefined],
])("%s spells the thread id %s", (spelled, canonical) => {
  expect(uuidSpelled(spelled)).toBe(canonical);
});

// The retained file name follows the id too, its stamp kept (a stamp other than the start's here), so Codex lists
// the thread under the day it named and finds it under the new id (GAPS `rollout-file`); a recorded id is read
// as the UUID it spells in any form Codex parses, so a thread recorded as 32 upper-case hex digits on every line,
// under a hyphenated lower-case file name, renames whole.
test("a changed trajectory id reaches the file name, session_meta, and every kept line that names the thread", async () => {
  const read = await readFixtureDocument("tool-calls.jsonl");
  const [readRoot] = read.trajectory.trajectories;
  if (readRoot === undefined) throw new Error("no trajectory");

  const recorded = "0000000000004000800000000000ABCD";
  const document: SessionDocument = {
    ...read,
    trajectory: JSON.parse(
      JSON.stringify(read.trajectory).replaceAll(readRoot.trajectory_id, recorded),
    ) as SessionDocument["trajectory"],
  };
  const [root] = document.trajectory.trajectories;
  if (root === undefined) throw new Error("no trajectory");

  const id = "00000000-0000-4000-8000-00000000ffff";
  const stamped = withRolloutFile(
    document,
    "rollout-2016-12-31T23-59-59-00000000-0000-4000-8000-00000000abcd.jsonl",
  );
  const renamed: SessionDocument = {
    ...stamped,
    trajectory: {
      ...stamped.trajectory,
      trajectories: [{ ...root, trajectory_id: id }],
      extensions: stamped.trajectory.extensions.map((entry) => ({ ...entry, trajectory_id: id })),
    },
  };
  await withHome(async (home) => {
    const written = await writeInto(home, renamed);
    const named = written.lines.flatMap((line) => {
      const payload = line.payload;
      const item = payload.item as Record<string, unknown> | undefined;

      return [payload.thread_id, payload.session_id, item?.thread_id].filter(
        (value) => value !== undefined,
      );
    });

    expect(unsupportedFields(renamed.trajectory, renamed.blobs)).toEqual([]);
    expect(written.sessionId).toBe(id);
    expect(relative(home, written.path)).toBe(
      `sessions/2016/12/31/rollout-2016-12-31T23-59-59-${id}.jsonl`,
    );
    expect(written.lines[0]?.payload).toMatchObject({ id, session_id: id });
    expect(named.length).toBeGreaterThan(3);
    expect(new Set(named)).toEqual(new Set([id]));
  });
});

// A step's model goes with its metrics: the usage record is the one line that names either (and the step's end
// rode on it, and the retained usage record is read from it, so both go with them); a response with neither
// before another response goes whole, named by its path.
test("metrics removed from the last response write no usage record; removed from one followed by another response, the step is refused whole", async () => {
  const document = await readFixtureDocument("two-answers.jsonl");
  const uncountedAt = (at: number) => replacing(document, at, uncounted);
  await withHome(async (home) => {
    const { lines } = await writeInto(home, uncountedAt(3));
    const records = lines
      .filter((line) => line.type === "token_usage_record")
      .map((line) => line.payload.response_id);

    expect(records).toEqual(["resp_0001"]);
    const refused = await refusalOf(uncountedAt(2), join(home, "refused"));
    expect(refused).toBeInstanceOf(UnsupportedFieldsError);
    expect((refused as UnsupportedFieldsError).paths).toEqual(["steps[2]"]);
    expect(existsSync(join(home, "refused"))).toBe(false);
  });
});

test("a part the store has no form for is refused by its path, and a profile without the exemplar a step needs by name", async () => {
  const document = foreignToReshape();
  const withoutExemplars = { ...omit(PROFILE, ["exemplars"]), exemplars: {} } as Profile;
  const withData = withSteps(document, (steps) => [
    ...steps,
    {
      source: "agent",
      content: [
        { type: "text", text: "The answer." },
        { type: "data", data: { answer: 42 } },
      ],
    },
  ]);
  await withHome(async (home) => {
    await expect(write(document, withoutExemplars, { home, workspace: WORKSPACE })).rejects.toThrow(
      'no exemplar "session_meta"',
    );
    const refused = await refusalOf(withData, home);
    expect(refused).toBeInstanceOf(UnsupportedFieldsError);
    expect((refused as UnsupportedFieldsError).fields).toEqual([
      { path: "steps[2].content[1]", why: "a data part has no Codex item" },
    ]);
    await expect(
      write({ ...document, trajectory: { ...document.trajectory, trajectories: [] } }, PROFILE, {
        home,
        workspace: WORKSPACE,
      }),
    ).rejects.toThrow("the document holds no trajectory");
  });
});

/** The step with its first kept item's id blanked. */
function withBlankItemId(step: Step): Step {
  const own = extensionOf<StepExtension>(step);
  const [kept, ...rest] = own?.items ?? [];
  if (own === undefined || kept === undefined) throw new Error("the step keeps an item");

  const items = [{ ...kept, item: { ...kept.item, id: "" } }, ...rest];

  return {
    ...step,
    extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { ...own, items } as unknown as JsonObject },
  };
}

/** The compaction step with its summary entry's id blanked. */
function withBlankSummaryId(step: Step): Step {
  const compacted = extensionOf<CompactionExtension>(step)?.compacted;
  const history = compacted?.payload.replacement_history ?? [];
  const summary = history.at(-1);
  if (compacted === undefined || summary === undefined) throw new Error("the step is a compaction");

  const payload = {
    ...compacted.payload,
    replacement_history: [...history.slice(0, -1), { ...summary, id: "" }],
  };

  return {
    ...step,
    extensions: {
      [VERBATIM_EXTENSION_NAMESPACE]: {
        compacted: { ...compacted, payload },
      } as unknown as JsonObject,
    },
  };
}

// The first reply (the item the history replaced, outside it) gets an empty id, and so does the summary entry: with
// the lookup keyed on the string alone the summary would inherit the reply's number; keyed on a non-empty id it
// takes the next.
test("an empty id retains nothing: a summary entry with an empty id takes a new number, never a blank line's", async () => {
  const document = await readFixtureDocument("compaction.jsonl");
  const blanked = withSteps(document, (steps) =>
    steps.map((step, index) => {
      // The first reply is the item the history replaced, so its line is one the history retains nothing of.
      if (index === 3) return withBlankItemId(step);

      return index === 4 ? withBlankSummaryId(step) : step;
    }),
  );
  await withHome(async (home) => {
    const { lines } = await writeInto(home, blanked);
    const entries = lines.find((line) => line.type === "compacted")?.payload
      .replacement_history_metadata as { history_sequence: number }[];

    expect(lines[7]?.payload.id).toBe("");
    expect(entries.map((entry) => entry.history_sequence)).toEqual([1, 2, 3, 5]);
  });
});

test("a kept call that sits after its step's usage line is no longer in file order: the step writes by the cursor and reads back as one", async () => {
  const document = await readFixtureDocument("tool-calls.jsonl");
  const moved = replacing(document, 3, (step) => {
    const own = extensionOf<StepExtension>(step);
    const usage = own?.usage?.line.ordinal;
    if (own === undefined || usage === undefined) throw new Error("step 3 keeps a usage record");

    const items = setInUnsafe(own.items, [own.items.length - 1, "line", "ordinal"], usage + 1);

    return {
      ...step,
      extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { ...own, items } as unknown as JsonObject },
    };
  });
  await withHome(async (home) => {
    const written = await writeInto(home, moved);
    const back = await read(written.path);

    expectReadsBackAs(back, moved);
    expect(stepsOf(back)).toHaveLength(stepsOf(document).length);
  });
});

// The step with its parts' marks gone, their item indexes kept.
function unmarkedParts(step: Step): Step {
  return {
    ...step,
    content: (step.content ?? []).map((part) => ({
      ...part,
      extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { item: 0 } },
    })),
  };
}

// Codex keeps a developer item across a compaction while every part is a block it wrote, as the file reads it:
// the reader derives a block from an input_text element alone, so a kept output_text that reads like a block is
// a text, and the item is not kept (the request derivation reads the AGENTS.md block from the same kinds).
test("a kept message whose block texts are output_text elements reads as no blocks: its kinds are none, and the developer's is not kept across a compaction", async () => {
  const document = await readFixtureDocument("text-turn.jsonl");
  const [developer, user] = stepsOf(document) as [Step, Step];
  const blocks = [developer, user].map(unmarkedParts);
  expect(blocks.map(injectedKinds)).toEqual([
    ["skills_instructions", "permissions_instructions"],
    ["agents_md", "environment_context"],
  ]);
  expect(blocks.map(messageKeptAcrossCompaction)).toEqual([true, true]);

  const texts = blocks.map((step) => withElementType(step, "output_text"));
  expect(texts.map(injectedKinds)).toEqual([
    [undefined, undefined],
    [undefined, undefined],
  ]);
  expect(texts.map(messageKeptAcrossCompaction)).toEqual([false, true]);
});

// The step with each text part marked as the base, its record otherwise as read.
function markedBase(step: Step): Step {
  return {
    ...step,
    content: (step.content ?? []).map((part) => {
      if (part.type !== "text") return part;

      const own = (part.extensions?.[VERBATIM_EXTENSION_NAMESPACE] ?? {}) as JsonObject;

      return {
        ...part,
        extensions: {
          [VERBATIM_EXTENSION_NAMESPACE]: { ...own, injected: { kind: "base_instructions" } },
        },
      };
    }),
  };
}

// The step with its kept lines' retained sources gone, so the step's source alone decides the admission.
function unretained(step: Step): Step {
  const record = extensionOf<StepExtension>(step);
  if (record === undefined) throw new Error("no record");

  const items = record.items.map((kept) => {
    const metadata =
      kept.line.metadata === undefined ? {} : omit(kept.line.metadata, ["retained_source"]);

    return { ...kept, line: { ...kept.line, metadata } };
  });

  return {
    ...step,
    extensions: {
      ...step.extensions,
      [VERBATIM_EXTENSION_NAMESPACE]: { ...record, items } as unknown as JsonObject,
    },
  };
}

// The base mark goes through the admission every block does (harness/blocks.ts): on a person's text, whose line
// retains a source, or on the model's (its line retaining none, so the role alone excludes it), it is no base to
// the derivation (admittedBase) nor to the compaction retention (injectedKinds), so a refused mark loses nothing
// from the history; on a fresh system step it is.
test("a base mark on a retained user text or on the model's input_text is no base: admittedBase and injectedKinds agree, and the user message stays kept across a compaction", async () => {
  const document = await readFixtureDocument("compaction.jsonl");
  const steps = stepsOf(document);
  const user = steps.find((step) => step.source === "user");
  const agent = steps.find((step) => step.source === "agent");
  if (user === undefined || agent === undefined) throw new Error("no user or agent step");

  const refused = [markedBase(user), markedBase(unretained(withElementType(agent, "input_text")))];
  for (const step of refused) {
    expect(admittedBase(step)).toBeUndefined();
    expect(injectedKinds(step).every((kind) => kind === undefined)).toBe(true);
  }
  expect(messageKeptAcrossCompaction(refused[0] as Step)).toBe(true);

  const admitted = baseStep("Base.");
  expect(admittedBase(admitted)).toBe("Base.");
  expect(injectedKinds(admitted)).toEqual(["base_instructions"]);
  expect(messageKeptAcrossCompaction(admitted)).toBe(false);
});
