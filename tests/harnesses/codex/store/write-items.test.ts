// What the codex writer would lose on a second write of a read rollout: an id minted over a retained one (an
// item, a usage record, a compaction), a changed message or compaction summary written under its retained id with
// the original's passthrough, a file that differs when written twice, a kept line moved out of file order, a part
// with no form passing, or a blank id retaining a line. Apart from differential.test.ts, which holds the differential
// over every edit, and write.test.ts, the rollout's shape, so that each file stays readable at its size.
import { expect, test } from "bun:test";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { setInUnsafe } from "@thi.ng/paths";
import { omit, once } from "es-toolkit";
import {
  type Action,
  type Step,
  VERBATIM_EXTENSION_NAMESPACE,
} from "../../../../src/atif/document/records.ts";
import type {
  ActionExtension,
  CompactionExtension,
  StepExtension,
} from "../../../../src/harnesses/codex/harness/records.ts";
import { exemplars } from "../../../../src/harnesses/codex/session/exemplars.ts";
import { read } from "../../../../src/harnesses/codex/session/read.ts";
import { write } from "../../../../src/harnesses/codex/session/write.ts";
import { messageKeptAcrossCompaction } from "../../../../src/harnesses/codex/store/items.ts";
import { injectedKinds } from "../../../../src/harnesses/codex/store/plan.ts";
import { extensionOf, uuidSpelled } from "../../../../src/harnesses/codex/store/util.ts";
import { MISMARKED } from "../../../../src/harnesses/codex/walk/reasons.ts";
import { admittedStep } from "../../../../src/harnesses/codex/walk/steps.ts";
import { admission, unsupportedFields } from "../../../../src/harnesses/codex/walk/walk.ts";
import type { SessionDocument } from "../../../../src/harnesses/contract/records.ts";
import {
  SESSION_DERIVED,
  UnsupportedFieldsError,
} from "../../../../src/harnesses/contract/walk.ts";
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
  linesOf,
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
  writeRollout,
} from "../harness/fixtures.ts";

// The profile with exemplars generated over every fixture rollout, beside the fixture's own PROFILE: the two sources
// a rendered item's keys may come from, built by the first test that reads it and shared with the rest.
const generated = once(
  async (): Promise<Profile> => ({
    ...PROFILE,
    exemplars: await exemplars({
      sessionId: "",
      paths: ROLLOUTS.map((name) => join(FIXTURES, name)),
    }),
  }),
);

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
      ["generated", await generated()],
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
    const profile = await generated();
    const same = await writeInto(join(home, "1"), document, WORKSPACE, profile);
    const changed = await writeInto(join(home, "2"), edited, WORKSPACE, profile);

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

// A local shell call item names no tool and carries its exec action whole, so the writer renders the action from
// edited arguments (the kept keys past the declared ones staying), keeps the output a function_call_output under
// the call id, and drops a call it cannot write: one under another name, or with arguments that are no exec action.
test("a local shell call's edited command renders the kept action anew under its function output; another name or no exec action takes the call whole with its marker", async () => {
  const document = await readFixtureDocument("local-shell.jsonl");
  const withCall = (call: Partial<Action>) =>
    replacing(document, 3, (step) => ({
      ...step,
      actions: (step.actions ?? []).map((action) => ({ ...action, ...call })),
    }));
  const edited = withCall({
    arguments: { type: "exec", command: ["bash", "-lc", "ls -a"], timeout_ms: 1000 },
  });
  await withHome(async (home) => {
    const written = await writeInto(home, edited);
    const call = items(written.lines).find((item) => item.type === "local_shell_call");
    const output = items(written.lines).find((item) => item.type === "function_call_output");

    expect(call).toMatchObject({
      id: "lsh_0001",
      call_id: "call_1",
      status: "completed",
      action: { type: "exec", command: ["bash", "-lc", "ls -a"], timeout_ms: 1000 },
    });
    expect(Object.keys(call?.action as object)).toEqual(["type", "command", "timeout_ms"]);
    expect(output).toMatchObject({ call_id: "call_1", output: "notes.txt\n" });
    expectReadsBackAs(await read(written.path), edited);

    // The one call gone takes the list, and the kept item no call expresses goes by its path; the response left is
    // its reasoning item alone, which carries no status, so the stop reason read from the call goes too.
    for (const call of [{ name: "shell" }, { arguments: { type: "exec" } }]) {
      const error = await refusalOf(withCall(call), home);
      expect(error).toBeInstanceOf(UnsupportedFieldsError);
      expect((error as UnsupportedFieldsError).paths).toEqual([
        "steps[3].content[1]",
        "steps[3].actions",
        `steps[3].extensions["${VERBATIM_EXTENSION_NAMESPACE}"].items[1]`,
        "steps[3].stop_reason",
      ]);
    }
  });
});

// A web search has no output item and its action is an object naming its type, so an output on the action and
// arguments without a type go by their paths; edited arguments render the action anew, and none writes no action.
test("a web search's output and typeless arguments go by their paths; edited arguments render the action anew, and none writes the item without one", async () => {
  const document = await readFixtureDocument("web-search.jsonl");
  const withFirst = (edit: (action: Action) => Action) =>
    replacing(document, 3, (step) => ({
      ...step,
      actions: (step.actions ?? []).map((action, index) => (index === 0 ? edit(action) : action)),
    }));
  await withHome(async (home) => {
    const refused = withFirst((action) => ({
      ...action,
      arguments: { query: "typeless" },
      output: [{ type: "text", text: "a result" }],
    }));
    const error = await refusalOf(refused, home);
    expect(error).toBeInstanceOf(UnsupportedFieldsError);
    expect((error as UnsupportedFieldsError).paths).toEqual([
      "steps[3].actions[0].arguments",
      "steps[3].actions[0].output",
    ]);

    const edited = withFirst((action) => ({
      ...action,
      arguments: { type: "search", queries: ["codex", "rollout"] },
    }));
    const written = await writeInto(home, edited);
    const searches = items(written.lines).filter((item) => item.type === "web_search_call");
    expect(searches.map((item) => item.action)).toEqual([
      { type: "search", queries: ["codex", "rollout"] },
      { type: "open_page", url: "https://example.com/rollout" },
      { type: "find_in_page", url: "https://example.com/rollout", pattern: "ordinal" },
    ]);
    expectReadsBackAs(await read(written.path), edited);

    const bare = withFirst(({ arguments: _gone, ...action }) => action);
    const again = await writeInto(join(home, "bare"), bare);
    const [first] = items(again.lines).filter((item) => item.type === "web_search_call");
    expect(first).toEqual({ type: "web_search_call", id: "ws_0001", status: "completed" });
    expectReadsBackAs(await read(again.path), bare);
  });
});

// One refusal per path: the empty arguments of a retained web search are no action of its kind (the schema's
// fault names them), and the general empty-arguments rule does not name the same path again.
test("a retained web search with empty arguments is refused once, by the schema's fault alone", async () => {
  const document = await readFixtureDocument("web-search.jsonl");
  const emptied = replacing(document, 3, (step) => ({
    ...step,
    actions: (step.actions ?? []).map((action, index) =>
      index === 0 ? { ...action, arguments: {} } : action,
    ),
  }));
  const fields = unsupportedFields(emptied.trajectory, emptied.blobs).filter(
    (field) => field.path === "steps[3].actions[0].arguments",
  );

  expect(fields).toHaveLength(1);
  expect(fields[0]?.why).toContain('lacks "type"');
});

// The arguments of a local shell or web search action are held to the item's own action definition in
// rollout.schema.json before they are written, so an edit never writes a rollout this reader refuses: a local
// shell call's go whole with the fault named, a web search's by the arguments' path.
test("edited arguments that are no action Codex reads are refused with the schema's fault: a local shell call whole, a web search's arguments by path", async () => {
  const shell = await readFixtureDocument("local-shell.jsonl");
  const search = await readFixtureDocument("web-search.jsonl");
  const withArguments = (document: SessionDocument, args: JsonObject) =>
    replacing(document, 3, (step) => ({
      ...step,
      actions: (step.actions ?? []).map((action, index) =>
        index === 0 ? { ...action, arguments: args } : action,
      ),
    }));
  await withHome(async (home) => {
    const shellError = await refusalOf(
      withArguments(shell, { type: "exec", command: ["ls"], timeout_ms: "soon" }),
      home,
    );
    expect(shellError).toBeInstanceOf(UnsupportedFieldsError);
    // The call gone, the reasoning item left carries no status for the stop reason read from it.
    expect((shellError as UnsupportedFieldsError).paths).toEqual([
      "steps[3].content[1]",
      "steps[3].actions",
      `steps[3].extensions["${VERBATIM_EXTENSION_NAMESPACE}"].items[1]`,
      "steps[3].stop_reason",
    ]);
    // The list goes as one holder, the call's own fault kept beside it.
    expect((shellError as UnsupportedFieldsError).message).toContain(
      "timeout_ms must be integer,null",
    );

    const searchError = await refusalOf(
      withArguments(search, { type: "search", queries: "codex" }),
      home,
    );
    expect(searchError).toBeInstanceOf(UnsupportedFieldsError);
    expect((searchError as UnsupportedFieldsError).paths).toEqual([
      "steps[3].actions[0].arguments",
    ]);
    expect((searchError as UnsupportedFieldsError).message).toContain("queries must be array");
  });
});

// Codex pairs a local shell call with its output by call_id alone, so an output on a call it wrote with none
// would be an orphan it drops; and a web search's or such a call's written id is the action's, so an action id
// another item of the document carries takes the action whole, as a kept item's duplicate id takes its holder.
test("an output on a local shell call written with a null call_id goes by its path, and a web search's action id another item carries takes the action whole", async () => {
  // The measured shape with the call id Codex writes as null: the call recorded, no output line after it.
  const lines = linesOf(join(FIXTURES, "local-shell.jsonl"))
    .filter((line) => line.payload.type !== "function_call_output")
    .map((line) =>
      line.payload.type === "local_shell_call"
        ? { ...line, payload: { ...line.payload, call_id: null } }
        : line,
    );
  const search = await readFixtureDocument("web-search.jsonl");
  const taken = replacing(search, 3, (step) => ({
    ...step,
    content: (step.content ?? []).map((part) =>
      part.type === "action" && part.action_id === "ws_0001"
        ? { ...part, action_id: "rs_0001" }
        : part,
    ),
    actions: (step.actions ?? []).map((action, index) =>
      index === 0 ? { ...action, action_id: "rs_0001" } : action,
    ),
  }));
  await withHome(async (home) => {
    const shell = await read(writeRollout(join(home, "nulled"), lines));
    const [call] = shell.trajectory.trajectories[0]?.steps[3]?.actions ?? [];
    expect(call?.action_id).toBe("lsh_0001");
    const answered = replacing(shell, 3, (step) => ({
      ...step,
      actions: (step.actions ?? []).map((action) => ({
        ...action,
        output: [{ type: "text", text: "notes.txt\n" }],
        end_time: "2026-03-04T17:00:01.150Z",
      })),
    }));
    const nulledError = await refusalOf(answered, home);
    expect(nulledError).toBeInstanceOf(UnsupportedFieldsError);
    expect((nulledError as UnsupportedFieldsError).paths).toEqual([
      "steps[3].actions[0].output",
      "steps[3].actions[0].end_time",
    ]);

    // The edited action loses to the retained item, never the other way round: the call and its marker go, the
    // kept item it expressed is unexpressed, and every record naming a kept item past it shifts (the two later
    // searches' and the answer part's, each the one key of its holder's extensions); the reasoning item keeps
    // its id.
    const takenError = await refusalOf(taken, home);
    expect(takenError).toBeInstanceOf(UnsupportedFieldsError);
    const record = `steps[3].extensions["${VERBATIM_EXTENSION_NAMESPACE}"]`;
    expect((takenError as UnsupportedFieldsError).paths.toSorted()).toEqual(
      [
        "steps[3].content[1]",
        "steps[3].actions[0]",
        `${record}.items[1]`,
        "steps[3].actions[1].extensions",
        "steps[3].actions[2].extensions",
        "steps[3].content[4].extensions",
        `${record}.items[2]`,
        `${record}.items[3]`,
      ].toSorted(),
    );
  });
});

// Two edited actions writing one id: the first goes whole with its marker (neither is the retained holder); the
// second's marker, naming the same id, reads as a second marker of the first and goes, and its record shifts past
// the first's unexpressed item, so it stands fresh after the content, as a call no part names does. A retained
// duplicate between a web search and an earlier item takes the later holder, the web search, whole with its marker.
test("of two edited web search ids that collide the first goes whole and the second stands fresh without its record, and a web search written under an earlier item's id goes whole as the later holder", async () => {
  const document = await readFixtureDocument("web-search.jsonl");
  const renamed = (id: string, ...indexes: number[]) =>
    replacing(document, 3, (step) => {
      const ids = (step.actions ?? []).map((action, index) =>
        indexes.includes(index) ? id : action.action_id,
      );
      const was = (step.actions ?? []).map((action) => action.action_id);

      return {
        ...step,
        content: (step.content ?? []).map((part) =>
          part.type === "action"
            ? { ...part, action_id: ids[was.indexOf(part.action_id)] ?? "" }
            : part,
        ),
        actions: (step.actions ?? []).map((action, index) => ({
          ...action,
          action_id: ids[index] ?? "",
        })),
      };
    });
  const record = `steps[3].extensions["${VERBATIM_EXTENSION_NAMESPACE}"]`;
  const lines = linesOf(join(FIXTURES, "web-search.jsonl")).map((line) =>
    line.payload.id === "ws_0003" ? { ...line, payload: { ...line.payload, id: "rs_0001" } } : line,
  );
  await withHome(async (home) => {
    const bothError = await refusalOf(renamed("ws_0009", 1, 2), home);
    expect(bothError).toBeInstanceOf(UnsupportedFieldsError);
    // The second call, fresh and unmarked, lands after the content, so the response ends with a call and the
    // `completed` read from its message would read back as `tools`.
    expect((bothError as UnsupportedFieldsError).paths.toSorted()).toEqual(
      [
        "steps[3].content[2]",
        "steps[3].content[3]",
        "steps[3].actions[1]",
        "steps[3].actions[2].extensions",
        `${record}.items[2]`,
        `${record}.items[3]`,
        "steps[3].content[4].extensions",
        "steps[3].stop_reason",
      ].toSorted(),
    );

    const retained = await read(writeRollout(join(home, "retained"), lines));
    const laterError = await refusalOf(retained, home);
    expect(laterError).toBeInstanceOf(UnsupportedFieldsError);
    expect((laterError as UnsupportedFieldsError).paths.toSorted()).toEqual(
      [
        "steps[3].content[3]",
        "steps[3].actions[2]",
        `${record}.items[3]`,
        "steps[3].content[4].extensions",
      ].toSorted(),
    );
  });
});

// The census keys a holder by the step's position in the trajectory, the one the walk passes through both checks,
// so the first holder of a duplicated id is told from the later one on the step the rules rebuilt as well: a web
// search that holds its id first keeps it, and the assistant message that carries the same id later is the one
// refused, by the path of its item id.
test("a retained web search that holds its id first keeps it, and the later assistant message under the same id is refused by its item id", async () => {
  const lines = linesOf(join(FIXTURES, "web-search.jsonl")).map((line) =>
    line.payload.id === "msg_asst_1"
      ? { ...line, payload: { ...line.payload, id: "ws_0001" } }
      : line,
  );
  await withHome(async (home) => {
    const document = await read(writeRollout(join(home, "first"), lines));
    const [search] = stepsOf(document)[3]?.actions ?? [];
    expect(search?.action_id).toBe("ws_0001");

    const error = await refusalOf(document, home);
    expect(error).toBeInstanceOf(UnsupportedFieldsError);
    expect((error as UnsupportedFieldsError).paths).toEqual([
      `steps[3].extensions["${VERBATIM_EXTENSION_NAMESPACE}"].items[4].item.id`,
    ]);
  });
});

// An output is bound to the item the plan renders for its action, never to a kept item that carries the same
// call id under another pairing: a carried tool search call beside a function call edited to its call id leaves
// the function call's fresh output a function output.
test("a fresh output of a function call edited to the call id of a carried tool search call is rendered as a function output", async () => {
  const search = {
    type: "tool_search_call",
    id: "tsc_0009",
    call_id: "x",
    status: "completed",
    execution: "client",
    arguments: { query: "image" },
  };
  const lines = linesOf(join(FIXTURES, "tool-calls.jsonl")).flatMap((line) =>
    line.payload.call_id === "call_1" && line.payload.type === "function_call"
      ? [{ ...line, payload: search }, line]
      : [line],
  );
  await withHome(async (home) => {
    const document = await read(writeRollout(join(home, "carried"), lines));
    const at = stepsOf(document).findIndex((step) =>
      (step.actions ?? []).some((action) => action.action_id === "call_1"),
    );
    const edited = replacing(document, at, (step) => ({
      ...step,
      content: (step.content ?? []).map((part) =>
        part.type === "action" && part.action_id === "call_1" ? { ...part, action_id: "x" } : part,
      ),
      actions: (step.actions ?? []).map((action) => {
        if (action.action_id !== "call_1") return action;

        const record = extensionOf<ActionExtension>(action);
        const { output: _fresh, ...kept } = record ?? { item: -1 };

        return {
          ...action,
          action_id: "x",
          extensions: { [VERBATIM_EXTENSION_NAMESPACE]: kept },
        };
      }),
    }));
    const written = await writeInto(join(home, "edited"), edited);
    const outputs = items(written.lines).filter((item) => item.call_id === "x");

    expect(outputs.map((item) => item.type)).toEqual([
      "tool_search_call",
      "function_call",
      "function_call_output",
    ]);
    expect(items(written.lines).some((item) => item.type === "tool_search_output")).toBe(false);
  });
});

test("a reasoning item whose content Codex wrote as null keeps the null while its text stands, and renders a summary list without the key once edited", async () => {
  const document = await readFixtureDocument("local-shell.jsonl");
  const edited = replacing(document, 3, (step) => ({
    ...step,
    content: (step.content ?? []).map((part) =>
      part.type === "reasoning"
        ? { ...part, reasoning: { ...part.reasoning, text: "Edited thought." } }
        : part,
    ),
  }));
  await withHome(async (home) => {
    const kept = await writeInto(home, document);
    const written = await writeInto(join(home, "edited"), edited);
    const reasoningOf = (lines: Line[]) => items(lines).find((item) => item.type === "reasoning");

    expect(reasoningOf(kept.lines)).toMatchObject({ content: null });
    expect(reasoningOf(written.lines)).toMatchObject({
      summary: [{ type: "summary_text", text: "Edited thought." }],
      encrypted_content: "ZXhhbXBsZS1zaWduYXR1cmU=",
    });
    expect(reasoningOf(written.lines)).not.toHaveProperty("content");
    expectReadsBackAs(await read(written.path), edited);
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
    await expect(
      write(document, withoutExemplars, {
        home,
        userHome: home,
        workspace: WORKSPACE,
        tree: WORKSPACE,
      }),
    ).rejects.toThrow('no exemplar "session_meta"');
    const refused = await refusalOf(withData, home);
    expect(refused).toBeInstanceOf(UnsupportedFieldsError);
    expect((refused as UnsupportedFieldsError).paths).toEqual(["steps[2].content[1]"]);
    await expect(
      write({ ...document, trajectory: { ...document.trajectory, trajectories: [] } }, PROFILE, {
        home,
        userHome: home,
        workspace: WORKSPACE,
        tree: WORKSPACE,
      }),
    ).rejects.toThrow("no trajectory");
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
  const admitted = (step: Step) => admittedStep(step, document.blobs);
  const blocks = [developer, user].map(unmarkedParts).map(admitted);
  expect(blocks.map(injectedKinds)).toEqual([
    ["skills_instructions", "permissions_instructions"],
    ["agents_md", "environment_context"],
  ]);
  expect(blocks.map(messageKeptAcrossCompaction)).toEqual([true, true]);

  const texts = blocks.map((step) => admitted(withElementType(step, "output_text")));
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
// the walk (the mark is refused by its path, MISMARKED, and the base text stays the base step's) nor to the
// compaction retention (injectedKinds), so a refused mark loses nothing from the history; on a fresh system step
// it is the base.
test("a base mark on a retained user text or on the model's input_text is no base: the walk refuses the mark and keeps its base text, injectedKinds agrees, and the user message stays kept across a compaction", async () => {
  const document = await readFixtureDocument("compaction.jsonl");
  const steps = stepsOf(document);
  const userAt = steps.findIndex((step) => step.source === "user");
  const agentAt = steps.findIndex((step) => step.source === "agent");
  if (userAt < 0 || agentAt < 0) throw new Error("no user or agent step");

  const admit = (edited: SessionDocument) => admission(edited.trajectory, edited.blobs);
  const control = admit(document).baseText;
  const refused: [number, SessionDocument][] = [
    [userAt, replacing(document, userAt, markedBase)],
    [
      agentAt,
      replacing(document, agentAt, (step) =>
        markedBase(unretained(withElementType(step, "input_text"))),
      ),
    ],
  ];
  for (const [at, edited] of refused) {
    const out = admit(edited);
    const mark = `steps[${at}].content[0].extensions["${VERBATIM_EXTENSION_NAMESPACE}"].injected`;
    expect([at, out.baseText]).toEqual([at, control]);
    expect([at, out.fields.find((field) => field.path === mark)?.why]).toEqual([at, MISMARKED]);
    const step = admittedStep(stepsOf(edited)[at] as Step, edited.blobs);
    expect(injectedKinds(step).every((kind) => kind === undefined)).toBe(true);
  }
  const marked = admittedStep(markedBase(steps[userAt] as Step), document.blobs);
  expect(messageKeptAcrossCompaction(marked)).toBe(true);

  expect(admit(inserting(document, 0, baseStep("Base."))).baseText).toBe("Base.");
  const base = admittedStep(baseStep("Base."), document.blobs);
  expect(injectedKinds(base)).toEqual(["base_instructions"]);
  expect(messageKeptAcrossCompaction(base)).toBe(false);
});
