// What the Codex writer would lose on a retained record it cannot read as written: a rollout name its parser
// cannot take written back, a record not of the reader's shape (extension.schema.json) trusted, or a kept item
// id or response id another holder carries. Apart from differential.test.ts, which holds the differential over
// every edit, and write.test.ts, the rollout's shape, so that each file stays readable at its size.
import { expect, test } from "bun:test";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, relative, sep } from "node:path";
import { jsonl } from "js-jsonl";
import { rootTrajectory, UnwritableDocumentError } from "../../../../src/atif/document/model.ts";
import {
  type ContentPart,
  type Step,
  VERBATIM_EXTENSION_NAMESPACE,
} from "../../../../src/atif/document/records.ts";
import { harness } from "../../../../src/harnesses/codex/harness/harness.ts";
import type {
  ActionExtension,
  CompactionExtension,
  PartExtension,
  StepExtension,
  TrajectoryExtension,
} from "../../../../src/harnesses/codex/harness/records.ts";
import { read } from "../../../../src/harnesses/codex/session/read.ts";
import { write } from "../../../../src/harnesses/codex/session/write.ts";
import { extensionOf } from "../../../../src/harnesses/codex/store/util.ts";
import { withoutFields } from "../../../../src/harnesses/contract/paths.ts";
import type { SessionDocument } from "../../../../src/harnesses/contract/records.ts";
import { pathsUnder } from "../../../../src/shared/fs.ts";
import type { JsonObject, JsonValue } from "../../../../src/shared/json.ts";
import { planted, without } from "../../census/record-contract.ts";
import {
  baseTextOf,
  FIXTURES,
  keptRecordIndex,
  type Line,
  linesOf,
  MIRROR_PATH,
  PROFILE,
  REVERTED,
  readFixtureDocument,
  replacing,
  stepsOf,
  WORKSPACE,
  withHome,
  withRolloutFile,
  withSteps,
  withThreadId,
  writeInto,
  writeRollout,
} from "../harness/fixtures.ts";
import { runCase } from "../walk/differential.ts";

const NS = VERBATIM_EXTENSION_NAMESPACE;

// The document with its kept rollout record's data edited.
function withKeptData(
  document: SessionDocument,
  edit: (data: JsonObject) => JsonObject,
): SessionDocument {
  const kept = keptRecordIndex(document.trajectory);

  return {
    ...document,
    trajectory: {
      ...document.trajectory,
      extensions: document.trajectory.extensions.map((record, index) =>
        index === kept
          ? {
              ...record,
              extension: {
                ...record.extension,
                data: edit(
                  structuredClone(record.extension.data) as JsonObject,
                ) as unknown as typeof record.extension.data,
              },
            }
          : record,
      ),
    },
  };
}

// The step with its kept message line's metadata, or its kept item, edited.
function withKeptItem(
  step: Step,
  edit: (kept: StepExtension["items"][number]) => StepExtension["items"][number],
): Step {
  const record = extensionOf<StepExtension>(step);
  if (record === undefined) throw new Error("no record");

  return {
    ...step,
    extensions: {
      ...step.extensions,
      [NS]: {
        ...record,
        items: record.items.map((kept, k) => (k === 0 ? edit(kept) : kept)),
      } as unknown as JsonObject,
    },
  };
}

// The compaction step with its compacted payload edited.
function withCompacted(step: Step, edit: (payload: JsonObject) => JsonObject): Step {
  const record = extensionOf<CompactionExtension>(step);
  if (record === undefined) throw new Error("no compacted record");

  return {
    ...step,
    extensions: {
      ...step.extensions,
      [NS]: {
        compacted: {
          ...record.compacted,
          payload: edit(record.compacted.payload as unknown as JsonObject),
        },
      } as unknown as JsonObject,
    },
  };
}

// Codex finds a thread's rollout by the thread id in its file name, a reverted thread's `_<rollout id>` suffix
// behind it, and lists it by the name's stamp read as a calendar time (rollout_file_name.rs, list.rs at the tag;
// GAPS `rollout-file`), so a retained name is written back while it is of either form and names this thread or
// the thread the rollout was recorded under; any other is refused by its path, and dropped, a fresh name follows
// from the start.

test("a retained rollout name off the grammar, on a stamp Codex cannot parse, or naming a third thread is refused by its path and a fresh name follows; one of either form naming the thread is kept", async () => {
  const document = await readFixtureDocument("text-turn.jsonl");
  const id = rootTrajectory(document.trajectory).trajectory_id;
  const other = "00000000-0000-4000-8000-00000000eeee";
  const path = `extensions[${keptRecordIndex(document.trajectory)}].extension.data.rollout.file`;
  const refused: readonly (readonly [string, string])[] = [
    ["leap", `rollout-2016-12-31T23-59-60-${id}.jsonl`],
    ["day", `rollout-2016-02-30T00-00-00-${id}.jsonl`],
    ["hour", `rollout-2016-12-31T24-00-00-${id}.jsonl`],
    ["descriptive", "text-turn.jsonl"],
    ["suffix", `rollout-2016-12-31T23-59-59-${id}.json`],
    ["third-thread", `rollout-2016-12-31T23-59-59-${other}.jsonl`],
    ["reverted-of-another", `rollout-2016-12-31T23-59-59-${other}_${id}.jsonl`],
  ];
  await withHome(async (home) => {
    for (const [label, file] of refused) {
      await runCase(join(home, label), withRolloutFile(document, file), [path]);
    }
    const dropped = withRolloutFile(document, `rollout-2016-12-31T23-59-60-${id}.jsonl`);
    const fresh = await writeInto(join(home, "fresh"), {
      ...dropped,
      trajectory: withoutFields(dropped.trajectory, [path]),
    });
    expect(relative(join(home, "fresh"), fresh.path)).toMatch(
      new RegExp(
        `^sessions/\\d{4}/\\d{2}/\\d{2}/rollout-\\d{4}-\\d{2}-\\d{2}T\\d{2}-[0-5]\\d-[0-5]\\d-${id}\\.jsonl$`,
      ),
    );
    const stamped = withRolloutFile(document, `rollout-2016-12-31T23-59-59-${id}.jsonl`);
    await runCase(join(home, "kept"), stamped, []);
    const kept = await writeInto(join(home, "kept-again"), stamped);
    expect(relative(join(home, "kept-again"), kept.path)).toBe(
      `sessions/2016/12/31/rollout-2016-12-31T23-59-59-${id}.jsonl`,
    );
    // A reverted thread's name is kept with its rollout id: a thread Codex reverted before its first turn has
    // one and no history base.
    const reverted = withRolloutFile(document, `rollout-2016-12-31T23-59-59-${id}_${other}.jsonl`);
    await runCase(join(home, "reverted"), reverted, []);
    const twoId = await writeInto(join(home, "reverted-again"), reverted);
    expect(relative(join(home, "reverted-again"), twoId.path)).toBe(
      `sessions/2016/12/31/rollout-2016-12-31T23-59-59-${id}_${other}.jsonl`,
    );
  });
});

// The writer reads a retained record through the schema of what the reader wrote, so one not of it is refused
// whole with the schema's first fault (the root's rollout record, a step's, an action's, a part's): a line or
// item out of shape, a value JSON gives back changed, an item of a kind the step's kind does not keep; a kept
// item id or response id another holder of the document carries goes by its path, since the rollout indexes by
// them. Each reduced document writes and reads back.
test("a retained record not of the reader's shape is refused whole, and a repeated item id or response id by its path", async () => {
  const document = await readFixtureDocument("tool-calls.jsonl");
  const id = rootTrajectory(document.trajectory).trajectory_id;
  const kept = document.trajectory.extensions.findIndex(
    (record) =>
      record.trajectory_id === id &&
      record.extension.namespace === VERBATIM_EXTENSION_NAMESPACE &&
      record.extension.data.rollout !== undefined,
  );
  const withRollout = (edit: (rollout: JsonObject) => JsonValue): SessionDocument => ({
    ...document,
    trajectory: {
      ...document.trajectory,
      extensions: document.trajectory.extensions.map((record, index) =>
        index === kept
          ? {
              ...record,
              extension: {
                ...record.extension,
                data: {
                  ...record.extension.data,
                  rollout: edit(record.extension.data.rollout as JsonObject),
                },
              },
            }
          : record,
      ),
    },
  });
  const steps = stepsOf(document);
  const keptSteps = steps.flatMap((step, index) =>
    (extensionOf<StepExtension>(step)?.items.length ?? 0) > 0 ? [index] : [],
  );
  const [first, second] = keptSteps as [number, number];
  const firstId = extensionOf<StepExtension>(steps[first] as Step)?.items[0]?.item.id;
  const called = steps.findIndex((step) => (step.actions ?? []).length > 0);
  // A block beside another on its step, so the step keeps a survivor and the record's own path is the one named.
  const injected = steps.flatMap((step, index) =>
    (step.content ?? []).flatMap((part, position) => {
      const kind = extensionOf<PartExtension>(part)?.injected?.kind;

      return kind === undefined || kind === "base_instructions" || (step.content ?? []).length < 2
        ? []
        : [{ index, position }];
    }),
  )[0] as { index: number; position: number };
  const withStepRecord = (
    at: number,
    edit: (record: StepExtension) => JsonObject,
  ): SessionDocument =>
    replacing(document, at, (step) => ({
      ...step,
      extensions: {
        ...step.extensions,
        [VERBATIM_EXTENSION_NAMESPACE]: edit(extensionOf<StepExtension>(step) as StepExtension),
      },
    }));
  const withActionRecord = (edit: (record: ActionExtension) => JsonObject): SessionDocument =>
    replacing(document, called, (step) => ({
      ...step,
      actions: (step.actions ?? []).map((action, j) =>
        j === 0
          ? {
              ...action,
              extensions: {
                ...action.extensions,
                [VERBATIM_EXTENSION_NAMESPACE]: edit(
                  extensionOf<ActionExtension>(action) as ActionExtension,
                ),
              },
            }
          : action,
      ),
    }));
  const withPartRecord = (edit: (record: PartExtension) => JsonObject): SessionDocument =>
    replacing(document, injected.index, (step) => ({
      ...step,
      content: (step.content ?? []).map((part, position) =>
        position === injected.position
          ? {
              ...part,
              extensions: {
                ...part.extensions,
                [VERBATIM_EXTENSION_NAMESPACE]: edit(
                  extensionOf<PartExtension>(part) as PartExtension,
                ),
              },
            }
          : part,
      ),
    }));
  const record = `extensions[${kept}]`;
  const rollout = `${record}.extension.data.rollout`;
  const ns = `extensions["${VERBATIM_EXTENSION_NAMESPACE}"]`;
  // A record refused whole is the only namespace on its holder, so the refusal folds it into `extensions`. A step
  // record gone leaves its parts' indexes standing where they are the positions the reader gives back; a call's
  // record gone leaves the kept call item with nothing to express it, so it goes by its path too.
  const whole = "extensions";
  const keptRollout = document.trajectory.extensions[kept]?.extension.data.rollout as JsonObject;
  const lines = keptRollout.lines as JsonObject[];
  const lastLine = lines.length - 1;
  const used = steps.findIndex((step) => extensionOf<StepExtension>(step)?.usage !== undefined);
  const usage = extensionOf<StepExtension>(steps[used] as Step)?.usage;
  const usageLine = {
    ...usage?.line,
    ordinal: Math.max(...lines.map((line) => Number(line.ordinal))) + 1,
    type: "token_usage_record",
    payload: usage?.payload,
  } as unknown as JsonObject;
  const firstItem = (edit: (item: JsonObject) => JsonObject) => (r: StepExtension) =>
    ({
      ...r,
      items: r.items.map((kept, k) => (k === 0 ? edit(kept as unknown as JsonObject) : kept)),
    }) as unknown as JsonObject;
  const response = steps.findIndex(
    (step) => step.source === "agent" && (extensionOf<StepExtension>(step)?.items.length ?? 0) > 0,
  );
  const user = steps.findIndex((step) => step.source === "user");
  const userItem = extensionOf<StepExtension>(steps[user] as Step)?.items[0];
  // The person's step keeping one bare item (the tools declaration, or the reasoning effort update) in its
  // message's place, with or without its text, as the person's or the harness's.
  const bareItem = (
    item: JsonObject,
    source: Step["source"],
    withContent: boolean,
  ): SessionDocument =>
    replacing(document, user, ({ content, ...step }) => ({
      ...step,
      ...(withContent ? { content } : {}),
      source,
      extensions: {
        ...step.extensions,
        [VERBATIM_EXTENSION_NAMESPACE]: {
          items: [{ line: userItem?.line, item }],
        } as unknown as JsonObject,
      },
    }));
  const additionalTools = (source: Step["source"], withContent: boolean): SessionDocument =>
    bareItem(
      {
        type: "additional_tools",
        ...(userItem?.item.id === undefined ? {} : { id: userItem.item.id }),
        role: "developer",
        tools: [],
      },
      source,
      withContent,
    );
  const configurationUpdate = (source: Step["source"], withContent: boolean): SessionDocument =>
    bareItem({ type: "configuration_update", reasoning: { effort: "low" } }, source, withContent);
  const cases: [string, SessionDocument, string[]][] = [
    ["empty rollout", withRollout(() => ({})), [record]],
    ["meta no object", withRollout((r) => ({ ...r, meta: 1 })), [record]],
    ["lines no list", withRollout((r) => ({ ...r, lines: {} })), [record]],
    [
      "line without a type",
      withRollout((r) => ({
        ...r,
        lines: lines.map((line, j) => {
          const { type: _type, ...typeless } = line;

          return j === lastLine ? typeless : line;
        }),
      })),
      [record],
    ],
    [
      "an item line among the context lines",
      withRollout((r) => ({
        ...r,
        lines: lines.map((line, j) => (j === lastLine ? { ...line, type: "response_item" } : line)),
      })),
      [record],
    ],
    ["file no text", withRollout((r) => ({ ...r, file: 1 })), [record]],
    [
      "a kept usage line carrying a response's id",
      withRollout((r) => ({ ...r, lines: [...lines, usageLine] })),
      [`${rollout}.lines[${lines.length}]`],
    ],
    [
      "message element type that is no string",
      withStepRecord(
        first,
        firstItem((kept) => {
          const item = kept.item as JsonObject;
          const [element, ...rest] = item.content as JsonObject[];

          return {
            ...kept,
            item: { ...item, content: [{ ...element, type: { toString: null } }, ...rest] },
          };
        }),
      ),
      [`steps[${first}].${whole}`],
    ],
    [
      // The serializer leaves metadata out where the harness has none (rollout_payload.rs), so the line is the
      // reader's as it is.
      "kept line without metadata",
      withStepRecord(
        first,
        firstItem(({ line, ...kept }) => {
          const { metadata: _metadata, ...bare } = line as JsonObject;

          return { ...kept, line: bare };
        }),
      ),
      [],
    ],
    [
      "kept line ordinal of negative zero",
      withStepRecord(
        first,
        firstItem(({ line, ...kept }) => ({
          ...kept,
          line: { ...(line as JsonObject), ordinal: -0 },
        })),
      ),
      [`steps[${first}].${whole}`],
    ],
    [
      "a second item on a person's step",
      withStepRecord(
        first,
        (r) => ({ ...r, items: [...r.items, r.items[0]] }) as unknown as JsonObject,
      ),
      [`steps[${first}].${whole}`],
    ],
    [
      "an additional_tools item on a response",
      withStepRecord(
        response,
        (r) =>
          ({
            ...r,
            items: [
              ...r.items,
              {
                line: r.items[0]?.line,
                item: { type: "additional_tools", role: "developer", tools: [] },
              },
            ],
          }) as unknown as JsonObject,
      ),
      // The record gone, the call's record goes with it (its index names no kept call); the text's index is the
      // position the reader gives back, so it stands.
      [`steps[${response}].${whole}`, `steps[${response}].actions[0].${whole}`],
    ],
    [
      "kept line without an ordinal",
      withStepRecord(
        first,
        (r) =>
          ({
            ...r,
            items: r.items.map(({ line: { ordinal, ...line }, ...item }, k) =>
              k === 0 ? { ...item, line } : { ...item, line: { ordinal, ...line } },
            ),
          }) as unknown as JsonObject,
      ),
      [`steps[${first}].${whole}`],
    ],
    [
      "action record item no index",
      withActionRecord(() => ({ item: "x" })),
      [`steps[${called}].actions[0].${whole}`, `steps[${called}].${ns}.items[1]`],
    ],
    [
      "part record of an unknown kind",
      withPartRecord((r) => ({ ...r, injected: { kind: "nope" } }) as unknown as JsonObject),
      [`steps[${injected.index}].content[${injected.position}].${whole}`],
    ],
    [
      "part record naming no kept item",
      withPartRecord((r) => ({ ...r, item: 9 })),
      [`steps[${injected.index}].content[${injected.position}].${ns}.item`],
    ],
    [
      "action record naming no kept call item",
      withActionRecord((r) => ({ ...r, item: 9 }) as unknown as JsonObject),
      [`steps[${called}].actions[0].${whole}`, `steps[${called}].${ns}.items[1]`],
    ],
    [
      "repeated kept item id",
      withStepRecord(
        second,
        (r) =>
          ({
            ...r,
            items: r.items.map((item, k) =>
              k === 0 ? { ...item, item: { ...item.item, id: firstId } } : item,
            ),
          }) as unknown as JsonObject,
      ),
      [`steps[${second}].${ns}.items[0].item.id`],
    ],
    [
      "output item id another kept item carries",
      withActionRecord(
        (r) =>
          ({
            ...r,
            output: { ...r.output, item: { ...r.output?.item, id: firstId } },
          }) as unknown as JsonObject,
      ),
      [`steps[${called}].actions[0].${ns}.output.item.id`],
    ],
    [
      "an additional_tools item on a person's step",
      additionalTools("user", true),
      [`steps[${user}].${whole}`],
    ],
    [
      "an additional_tools item alone on a person's step",
      additionalTools("user", false),
      [`steps[${user}].${whole}`],
    ],
    [
      "an additional_tools item beside the harness's text",
      additionalTools("system", true),
      [`steps[${user}].${whole}`],
    ],
    ["an additional_tools item alone on the harness's step", additionalTools("system", false), []],
    [
      "a configuration_update item on a person's step",
      configurationUpdate("user", false),
      [`steps[${user}].${whole}`],
    ],
    [
      "a configuration_update item beside the harness's text",
      configurationUpdate("system", true),
      [`steps[${user}].${whole}`],
    ],
    [
      "a configuration_update item alone on the harness's step",
      configurationUpdate("system", false),
      [],
    ],
    [
      "an additional_tools item beside content that goes",
      replacing(additionalTools("system", false), user, (step) => ({
        ...step,
        content: [{ type: "data", data: {} }],
      })),
      [`steps[${user}].content`],
    ],
    [
      "an additional_tools item beside an unmarked copy of the base text",
      replacing(additionalTools("system", false), user, (step) => ({
        ...step,
        content: [{ type: "text", text: baseTextOf(rootTrajectory(document.trajectory)) ?? "" }],
      })),
      [`steps[${user}].content`],
    ],
    [
      "a key the reader never wrote beside a step record",
      withStepRecord(first, (r) => ({ ...r, extra: 1 }) as unknown as JsonObject),
      [`steps[${first}].${whole}`],
    ],
    [
      "a key the reader never wrote beside an action record",
      withActionRecord((r) => ({ ...r, extra: 1 }) as unknown as JsonObject),
      [`steps[${called}].actions[0].${whole}`, `steps[${called}].${ns}.items[1]`],
    ],
    [
      "a key the reader never wrote beside a part record",
      withPartRecord((r) => ({ ...r, extra: 1 }) as unknown as JsonObject),
      [`steps[${injected.index}].content[${injected.position}].${whole}`],
    ],
    [
      "a key the reader never wrote beside the rollout record",
      {
        ...document,
        trajectory: {
          ...document.trajectory,
          extensions: document.trajectory.extensions.map((entry, index) =>
            index === kept
              ? {
                  ...entry,
                  extension: { ...entry.extension, data: { ...entry.extension.data, extra: 1 } },
                }
              : entry,
          ),
        },
      },
      [record],
    ],
    [
      "an empty record on a part",
      withPartRecord(() => ({})),
      [`steps[${injected.index}].content[${injected.position}].${whole}`],
    ],
    [
      "a record on an output part",
      replacing(document, called, (step) => ({
        ...step,
        actions: (step.actions ?? []).map((action, j) =>
          j === 0
            ? {
                ...action,
                output: (action.output ?? []).map((part, m) =>
                  m === 0
                    ? { ...part, extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { item: 0 } } }
                    : part,
                ),
              }
            : action,
        ),
      })),
      [`steps[${called}].actions[0].output[0].${whole}`],
    ],
    [
      "a base mark on an output part",
      replacing(document, called, (step) => ({
        ...step,
        actions: (step.actions ?? []).map((action, j) =>
          j === 0
            ? {
                ...action,
                output: (action.output ?? []).map((part, m) =>
                  m === 0
                    ? {
                        ...part,
                        extensions: {
                          [VERBATIM_EXTENSION_NAMESPACE]: {
                            injected: { kind: "base_instructions" },
                          },
                        },
                      }
                    : part,
                ),
              }
            : action,
        ),
      })),
      [`steps[${called}].actions[0].output[0].${whole}`],
    ],
    [
      "an empty record on an output part",
      replacing(document, called, (step) => ({
        ...step,
        actions: (step.actions ?? []).map((action, j) =>
          j === 0
            ? {
                ...action,
                output: (action.output ?? []).map((part, m) =>
                  m === 0 ? { ...part, extensions: { [VERBATIM_EXTENSION_NAMESPACE]: {} } } : part,
                ),
              }
            : action,
        ),
      })),
      [`steps[${called}].actions[0].output[0].${whole}`],
    ],
    [
      "an empty retained output",
      withActionRecord((r) => ({ ...r, output: {} }) as unknown as JsonObject),
      [`steps[${called}].actions[0].${whole}`, `steps[${called}].${ns}.items[1]`],
    ],
    [
      "a user message item as a retained output",
      withActionRecord(
        (r) =>
          ({
            ...r,
            output: {
              ...r.output,
              item: {
                type: "message",
                role: "user",
                id: "msg_output",
                content: [{ type: "input_text", text: "hi" }],
              },
            },
          }) as unknown as JsonObject,
      ),
      [`steps[${called}].actions[0].${whole}`, `steps[${called}].${ns}.items[1]`],
    ],
    [
      "a usage record on the harness's step",
      withStepRecord(first, (r) => ({ ...r, usage }) as unknown as JsonObject),
      [`steps[${first}].${whole}`],
    ],
  ];
  await withHome(async (home) => {
    for (const [name, edited, refused] of cases) {
      try {
        await runCase(join(home, name.replaceAll(" ", "-")), edited, refused);
      } catch (error) {
        throw new Error(`${name}: ${(error as Error).message}`, { cause: error });
      }
    }
  });
});

// A compaction's record names the response it compacted; the rollout indexes that id with the usage records', so
// a response naming it goes by its path when it comes after the compaction, and the compaction's record goes
// whole when the response came first.
test("a response id a kept compaction's record carries is refused on the later holder, and a usage record beside the compacted line takes the record whole", async () => {
  const document = await readFixtureDocument("compaction.jsonl");
  const steps = stepsOf(document);
  const compacted = steps.findIndex(
    (step) => extensionOf<CompactionExtension>(step)?.compacted !== undefined,
  );
  const id = extensionOf<CompactionExtension>(steps[compacted] as Step)?.compacted.payload
    .compaction_response_id;
  const response = steps.findIndex((step) => step.metrics?.response_id !== undefined);
  const named = replacing(document, response, (step) => ({
    ...step,
    metrics: { ...step.metrics, response_id: String(id) },
  }));
  // The reader writes a usage record on a response's record alone, so one beside a compacted line is no record
  // of its.
  const usage = extensionOf<StepExtension>(steps[response] as Step)?.usage;
  const beside = replacing(document, compacted, (step) => ({
    ...step,
    extensions: {
      ...step.extensions,
      [VERBATIM_EXTENSION_NAMESPACE]: {
        ...extensionOf<CompactionExtension>(step),
        usage,
      } as unknown as JsonObject,
    },
  }));
  await withHome(async (home) => {
    await runCase(
      join(home, "named"),
      named,
      response < compacted
        ? [`steps[${compacted}].extensions`]
        : [`steps[${response}].metrics.response_id`],
    );
    await runCase(join(home, "usage"), beside, [`steps[${compacted}].extensions`]);
  });
});

// A part's item index names the kept item it is written into, of the part's kind: one naming an item of another
// kind is one the writer would not take (the part renders anew), and the reader gives the part the item it is
// written into, so the index goes by its path.
test("a reasoning part naming a kept item that is no reasoning item loses the index by its path", async () => {
  const document = await readFixtureDocument("reasoning-and-custom-tool.jsonl");
  const response = stepsOf(document).findIndex((step) =>
    (step.content ?? []).some((part) => part.type === "reasoning"),
  );
  const edited = replacing(document, response, (step) => ({
    ...step,
    content: (step.content ?? []).map((part) =>
      part.type === "reasoning"
        ? { ...part, extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { item: 1 } } }
        : part,
    ),
  }));
  await withHome(async (home) => {
    // The index was all the part's record, so the map it empties is named whole; the kept reasoning item then
    // has no part, and the call's index would shift past it, so the call's record and, with no item left
    // expressed, the step's record go too.
    await runCase(home, edited, [
      `steps[${response}].content[0].extensions`,
      `steps[${response}].actions[0].extensions`,
      `steps[${response}].extensions`,
    ]);
  });
});

// The pinned wire carries metadata on a response_item line alone (rollout_payload.rs, RolloutItemWire: the one
// variant with the field), so the reader rejects it elsewhere and a kept meta or context line carrying one is no
// line of the reader's: the record goes whole.
test("metadata on a kept meta line or a kept context line makes the record not the reader's: it goes whole", async () => {
  const document = await readFixtureDocument("text-turn.jsonl");
  const kept = keptRecordIndex(document.trajectory);
  const onMeta = withKeptData(document, (data) => {
    const rollout = data.rollout as JsonObject;

    return {
      ...data,
      rollout: { ...rollout, meta: { ...(rollout.meta as JsonObject), metadata: { planted: 1 } } },
    };
  });
  const onTurn = withKeptData(document, (data) => {
    const rollout = data.rollout as JsonObject;
    const lines = (rollout.lines as JsonObject[]).map((line) =>
      line.type === "turn_context" ? { ...line, metadata: { planted: 2 } } : line,
    );

    return { ...data, rollout: { ...rollout, lines } };
  });
  await withHome(async (home) => {
    await runCase(join(home, "meta"), onMeta, [`extensions[${kept}]`]);
    await runCase(join(home, "turn"), onTurn, [`extensions[${kept}]`]);
  });
});

// Codex parses the recorded id as a ThreadId and skips a line that fails to decode (recorder.rs at the tag), so
// the schema's uuid holds it: a recorded id in none of the four spellings is no record of the reader's, and the
// writer renders afresh instead of renaming the kept lines against an id it cannot read.
test("a recorded thread id in no spelling Codex parses makes the record not the reader's: it goes whole", async () => {
  const document = await readFixtureDocument("text-turn.jsonl");
  const kept = keptRecordIndex(document.trajectory);
  const unparsed = withKeptData(document, (data) => {
    const rollout = data.rollout as JsonObject;
    const meta = rollout.meta as JsonObject;

    return {
      ...data,
      rollout: {
        ...rollout,
        meta: { ...meta, payload: { ...(meta.payload as JsonObject), id: "example-thread" } },
      },
    };
  });
  await withHome(async (home) => {
    await runCase(home, unparsed, [`extensions[${kept}]`]);
  });
});

// Codex's item metadata carries fields past the three the reader reads (CodexHarnessMetadata, 31 at 0.179.0), and
// the writer spreads a kept line's metadata back, so it is open and a key the reader never read goes back as
// read; a history metadata entry is any object (Codex writes partial ones), and a compaction's latest usage record
// may name no model: all three are the reader's.
test("an unknown key in a kept item line's metadata survives write and read; a history metadata entry of client_authored alone and a latest usage record without a model are the reader's", async () => {
  const textTurn = await readFixtureDocument("text-turn.jsonl");
  const user = stepsOf(textTurn).findIndex((step) => step.source === "user");
  const withMetadata = replacing(textTurn, user, (step) =>
    withKeptItem(step, (kept) => ({
      ...kept,
      line: {
        ...kept.line,
        metadata: { ...kept.line.metadata, extra: 1 } as typeof kept.line.metadata,
      },
    })),
  );
  const compaction = await readFixtureDocument("compaction.jsonl");
  const compacted = stepsOf(compaction).findIndex((step) => step.compaction !== undefined);
  const partialEntry = replacing(compaction, compacted, (step) =>
    withCompacted(step, (payload) => ({
      ...payload,
      replacement_history_metadata: (payload.replacement_history_metadata as JsonObject[]).map(
        (entry, i) => (i === 0 ? { client_authored: false } : entry),
      ),
    })),
  );
  const latestWithoutModel = replacing(compaction, compacted, (step) =>
    withCompacted(step, (payload) => {
      const { model: _model, ...latest } = payload.latest_token_usage_record as JsonObject;

      return { ...payload, latest_token_usage_record: latest };
    }),
  );
  await withHome(async (home) => {
    await runCase(join(home, "metadata"), withMetadata, []);
    const written = await writeInto(join(home, "metadata-again"), withMetadata);
    const back = await read(written.path);
    const line = extensionOf<StepExtension>(stepsOf(back)[user] as Step)?.items[0]?.line;

    expect(line?.metadata).toMatchObject({ extra: 1 });
    await runCase(join(home, "entry"), partialEntry, []);
    await runCase(join(home, "latest"), latestWithoutModel, []);
  });
});

// A kept call item renders one call: a second action naming it is not the reader's record and goes whole. A part
// naming a kept message whose run another part's group took is written into another item (the plan's assignment
// is what the reader gives back), so its index goes by its path.
test("two actions naming one kept call item: the second's record goes whole; a part naming a message another run took: its index goes by its path", async () => {
  const toolCalls = await readFixtureDocument("tool-calls.jsonl");
  const twoCalls = stepsOf(toolCalls).findIndex((step) => (step.actions ?? []).length === 2);
  const sameCall = replacing(toolCalls, twoCalls, (step) => ({
    ...step,
    actions: (step.actions ?? []).map((action, j) =>
      j === 1
        ? {
            ...action,
            extensions: {
              [NS]: { ...extensionOf<ActionExtension>(action), item: 0 } as unknown as JsonObject,
            },
          }
        : action,
    ),
  }));
  const twoMessages = await readFixtureDocument("two-messages.jsonl");
  const response = stepsOf(twoMessages).findIndex(
    (step) => step.source === "agent" && (step.content ?? []).length === 2,
  );
  const copied = replacing(twoMessages, response, (step) => ({
    ...step,
    content: [...(step.content ?? []), structuredClone((step.content ?? [])[0] as ContentPart)],
  }));
  await withHome(async (home) => {
    // The second call renders anew, so the kept item it named has no call: it goes by its path too.
    await runCase(join(home, "call"), sameCall, [
      `steps[${twoCalls}].actions[1].extensions`,
      `steps[${twoCalls}].extensions["${NS}"].items[1]`,
    ]);
    // The copy makes the plan write message 2 at position 1: that index goes first, and with it gone the copy
    // joins message 0's run where its index stands; message 2, named by no part, goes by its path.
    await runCase(join(home, "part"), copied, [
      `steps[${response}].content[1].extensions`,
      `steps[${response}].extensions["${NS}"].items[2]`,
    ]);
  });
});

// The base instructions are the trajectory's: where the trajectory has none, the writer deletes the kept record's,
// so they go by their path.
test("the kept record's base instructions go by their path when the trajectory has no base", async () => {
  const document = await readFixtureDocument("text-turn.jsonl");
  const kept = keptRecordIndex(document.trajectory);
  const edited = without(document, MIRROR_PATH);
  await withHome(async (home) => {
    await runCase(home, edited, [
      `extensions[${kept}].extension.data.rollout.meta.payload.base_instructions`,
    ]);
  });
});

// Codex holds a compaction's history and its metadata to one length, and the writer settles one entry per
// history item, so an entry past the items is refused by its path.
test("a history metadata entry past the history's items is refused by its path", async () => {
  const document = await readFixtureDocument("compaction.jsonl");
  const compacted = stepsOf(document).findIndex((step) => step.compaction !== undefined);
  const entries = (
    extensionOf<CompactionExtension>(stepsOf(document)[compacted] as Step)?.compacted.payload as
      | { replacement_history_metadata?: JsonObject[] }
      | undefined
  )?.replacement_history_metadata;
  if (entries === undefined) throw new Error("no history metadata");

  const surplus = replacing(document, compacted, (step) =>
    withCompacted(step, (payload) => ({
      ...payload,
      replacement_history_metadata: [
        ...entries,
        { history_sequence: 9, sampled_through_sequence: 0, client_authored: false },
      ],
    })),
  );
  await withHome(async (home) => {
    await runCase(home, surplus, [
      `steps[${compacted}].extensions["${NS}"].compacted.payload.replacement_history_metadata[${entries.length}]`,
    ]);
  });
});

// The sequence numbers and the input order are counts Codex declares unsigned, and a reasoning item's summary
// holds summary_text elements alone: a record saying otherwise is not the reader's and goes whole, its calls'
// records with it (their indexes name no kept call); a part's index stands where it is the position the reader
// gives back.
test("a negative user_input_order on a kept line, and a summary element typed reasoning_text, are not the reader's: the record goes whole", async () => {
  const textTurn = await readFixtureDocument("text-turn.jsonl");
  const user = stepsOf(textTurn).findIndex((step) => step.source === "user");
  const negative = replacing(textTurn, user, (step) =>
    withKeptItem(step, (kept) => ({
      ...kept,
      line: {
        ...kept.line,
        metadata: { ...kept.line.metadata, user_input_order: -1 },
      },
    })),
  );
  const reasoning = await readFixtureDocument("reasoning-and-custom-tool.jsonl");
  const reasoned = stepsOf(reasoning).findIndex((step) =>
    (step.content ?? []).some((part) => part.type === "reasoning"),
  );
  const retyped = replacing(reasoning, reasoned, (step) =>
    withKeptItem(step, (kept) => {
      const summary = kept.item.summary as JsonObject[];

      return {
        ...kept,
        item: {
          ...kept.item,
          summary: summary.map((element, i) =>
            i === 0 ? { ...element, type: "reasoning_text" } : element,
          ),
        },
      };
    }),
  );
  await withHome(async (home) => {
    await runCase(join(home, "negative"), negative, [`steps[${user}].extensions`]);
    await runCase(join(home, "retyped"), retyped, [
      `steps[${reasoned}].extensions`,
      `steps[${reasoned}].actions[0].extensions`,
    ]);
  });
});

// A kept message goes back as read while its parts and role stand, every key of it; rendered anew (a part
// changed), it keeps its keys and takes the content, as every item rendered anew does, so a key the reader never
// read rides on it either way.
test("an unknown key of a kept message item is carried while the message stands, and once it is rendered anew", async () => {
  const document = await readFixtureDocument("text-turn.jsonl");
  const user = stepsOf(document).findIndex((step) => step.source === "user");
  const withExtra = replacing(document, user, (step) =>
    withKeptItem(step, (kept) => ({ ...kept, item: { ...kept.item, extra: 1 } })),
  );
  const edited = replacing(withExtra, user, (step) => ({
    ...step,
    content: (step.content ?? []).map((part) =>
      part.type === "text" ? { ...part, text: "Say hi." } : part,
    ),
  }));
  await withHome(async (home) => {
    await runCase(join(home, "kept"), withExtra, []);
    const written = await writeInto(join(home, "kept-again"), withExtra);
    const back = await read(written.path);

    expect(extensionOf<StepExtension>(stepsOf(back)[user] as Step)?.items[0]?.item.extra).toBe(1);
    await runCase(join(home, "edited"), edited, []);
    const again = await read((await writeInto(join(home, "edited-again"), edited)).path);

    expect(extensionOf<StepExtension>(stepsOf(again)[user] as Step)?.items[0]?.item.extra).toBe(1);
  });
});

// The mirror checkHeader refuses (a text JSON would spell otherwise) is no base text the file can carry: with no
// base part either, the kept record's base instructions go with it, on the one pass.
test("a refused mirror shields no kept base: the mirror and the kept record's base instructions go together", async () => {
  const document = await readFixtureDocument("text-turn.jsonl");
  const kept = keptRecordIndex(document.trajectory);
  const edited = planted(document, MIRROR_PATH, "a\uD800b");
  await withHome(async (home) => {
    await runCase(home, edited, [
      "agent.system_instructions",
      `extensions[${kept}].extension.data.rollout.meta.payload.base_instructions`,
    ]);
  });
});

// The item metadata fields the writer reads are held to Codex's types where they appear, on a kept line and on a
// history entry alike, so a sequence number the writer cannot number takes the record whole before anything
// renders; unknown keys stay carried.
test("a history entry's sequence of another type takes the record whole", async () => {
  const compaction = await readFixtureDocument("compaction.jsonl");
  const compacted = stepsOf(compaction).findIndex((step) => step.compaction !== undefined);
  const sequence = replacing(compaction, compacted, (step) =>
    withCompacted(step, (payload) => ({
      ...payload,
      replacement_history_metadata: (payload.replacement_history_metadata as JsonObject[]).map(
        (entry, i) => (i === 0 ? { ...entry, sampled_through_sequence: { toString: 1 } } : entry),
      ),
    })),
  );
  await withHome(async (home) => {
    await runCase(home, sequence, [`steps[${compacted}].extensions`]);
  });
});

// Every item rendered anew keeps its kept keys and replaces what the ATIF names: a message its role and its
// content (each kept element that still reads back as it was, an element edited in place with its keys under the
// new text, the rest rendered), an output its call id and its output the same way; so a status, a passthrough, a
// key the reader never read, and a kept element's own key all come back once a part beside them, or the element's
// own text, changed.
test("a kept message and a kept output rendered anew keep their keys and the elements that still read back, an edited element its own keys", async () => {
  const textTurn = await readFixtureDocument("text-turn.jsonl");
  const response = stepsOf(textTurn).findIndex((step) => step.source === "agent");
  const message = replacing(textTurn, response, (step) => ({
    ...withKeptItem(step, (kept) => ({
      ...kept,
      item: {
        ...kept.item,
        extra: 1,
        content: (kept.item.content as JsonObject[]).map((element) => ({ ...element, mark: 7 })),
      },
    })),
    content: [...(step.content ?? []), { type: "text", text: "And more." }],
  }));
  const toolCalls = await readFixtureDocument("tool-calls.jsonl");
  const steps = stepsOf(toolCalls);
  const listed = steps.findIndex((step) =>
    (step.actions ?? []).some((action) =>
      Array.isArray(extensionOf<ActionExtension>(action)?.output?.item.output),
    ),
  );
  const output = replacing(toolCalls, listed, (step) => ({
    ...step,
    actions: (step.actions ?? []).map((action) => {
      const record = extensionOf<ActionExtension>(action);
      if (!Array.isArray(record?.output?.item.output)) return action;

      const elements = (record.output.item.output as JsonObject[]).map((element) => ({
        ...element,
        mark: 7,
      }));

      return {
        ...action,
        output: [...(action.output ?? []), { type: "text", text: "And a note." }],
        extensions: {
          [NS]: {
            ...record,
            output: { ...record.output, item: { ...record.output.item, output: elements } },
          } as unknown as JsonObject,
        },
      };
    }),
  }));
  const edited = replacing(message, response, (step) => ({
    ...step,
    content: (step.content ?? []).map((part, j) =>
      j === 0 && part.type === "text" ? { ...part, text: "Hello again." } : part,
    ),
  }));
  await withHome(async (home) => {
    await runCase(join(home, "message"), message, []);
    const messageBack = await read((await writeInto(join(home, "message-again"), message)).path);
    const item = extensionOf<StepExtension>(stepsOf(messageBack)[response] as Step)?.items[0]?.item;
    const elements = Array.isArray(item?.content) ? (item.content as JsonObject[]) : [];

    expect(item).toMatchObject({ status: "completed", extra: 1 });
    expect(item?.internal_chat_message_metadata_passthrough).toBeDefined();
    expect(elements[0]?.mark).toBe(7);

    await runCase(join(home, "output"), output, []);
    const outputBack = await read((await writeInto(join(home, "output-again"), output)).path);
    const action = (stepsOf(outputBack)[listed] as Step).actions?.find((own) =>
      Array.isArray(extensionOf<ActionExtension>(own)?.output?.item.output),
    );
    const list =
      action === undefined ? [] : extensionOf<ActionExtension>(action)?.output?.item.output;
    const first = Array.isArray(list) ? (list[0] as JsonObject) : undefined;

    expect(first?.mark).toBe(7);

    await runCase(join(home, "edited"), edited, []);
    const editedBack = await read((await writeInto(join(home, "edited-again"), edited)).path);
    const editedItem = extensionOf<StepExtension>(stepsOf(editedBack)[response] as Step)?.items[0]
      ?.item;
    const editedElements = Array.isArray(editedItem?.content)
      ? (editedItem.content as JsonObject[])
      : [];

    expect(editedElements[0]).toMatchObject({ text: "Hello again.", mark: 7 });
  });
});

// The provider is the trajectory's: where the agent's model names none, the writer drops the kept record's, so
// it goes by its path.
test("the kept record's model provider goes by its path when the agent's model names none", async () => {
  const document = await readFixtureDocument("text-turn.jsonl");
  const kept = keptRecordIndex(document.trajectory);
  const [root, ...rest] = document.trajectory.trajectories;
  if (root === undefined || root.trajectory.agent.model === undefined) {
    throw new Error("no model");
  }

  const { provider: _provider, ...model } = root.trajectory.agent.model;
  const edited: SessionDocument = {
    ...document,
    trajectory: {
      ...document.trajectory,
      trajectories: [
        { ...root, trajectory: { ...root.trajectory, agent: { ...root.trajectory.agent, model } } },
        ...rest,
      ],
    },
  };
  await withHome(async (home) => {
    await runCase(home, edited, [
      `extensions[${kept}].extension.data.rollout.meta.payload.model_provider`,
    ]);
  });
});

// The reader reads every rollout the pinned Codex writes, forms its tagged serializer gives included: an assistant
// message whose metadata carries a field or two, a usage record naming no model, a reasoning item whose content
// holds a text element beside the reasoning texts. Each reads, and written again refuses nothing.
test("a message line with partial metadata, a usage record without a model, and reasoning content with a text element read, and write again refusing nothing", async () => {
  const retype = (name: string, edit: (line: Line) => Line): Line[] =>
    linesOf(join(FIXTURES, name)).map(edit);
  const partial = retype("text-turn.jsonl", (line) => {
    const payload = line.payload as JsonObject;

    return line.type === "response_item" && payload.role === "assistant"
      ? { ...line, metadata: { history_sequence: 5 } }
      : line;
  });
  const unnamed = retype("text-turn.jsonl", (line) => {
    if (line.type !== "token_usage_record") return line;

    const { model: _model, ...payload } = line.payload as JsonObject;

    return { ...line, payload };
  });
  const texted = retype("reasoning-and-custom-tool.jsonl", (line) => {
    const payload = line.payload as JsonObject;

    return line.type === "response_item" && payload.type === "reasoning"
      ? {
          ...line,
          payload: {
            ...payload,
            content: [
              { type: "reasoning_text", text: "Thinking." },
              { type: "text", text: "A plain text beside it." },
            ],
          },
        }
      : line;
  });
  // session_meta.source is Codex's SessionSource, externally tagged: a string form or a tagged object such as
  // {"subagent": "review"} (protocol.rs at rust-v0.180.0: 3329-3342, 3413-3418, 3674-3675); carried through.
  const tagged = retype("text-turn.jsonl", (line) =>
    line.type === "session_meta"
      ? { ...line, payload: { ...(line.payload as JsonObject), source: { subagent: "review" } } }
      : line,
  );
  await withHome(async (home) => {
    const paths = {
      partial: writeRollout(join(home, "partial"), partial),
      unnamed: writeRollout(join(home, "unnamed"), unnamed),
      texted: writeRollout(join(home, "texted"), texted),
      tagged: writeRollout(join(home, "tagged"), tagged),
    };
    for (const [name, path] of Object.entries(paths)) {
      await runCase(join(home, `${name}-again`), await read(path), []);
    }
    // A usage record naming no model is written as read, no model stamped on it (the pinned protocol permits the
    // omission), so the response reads back naming none twice over.
    const once = await read(paths.unnamed);
    const response = stepsOf(once).findIndex((step) => step.source === "agent");
    const written = await writeInto(join(home, "unnamed-written"), once);
    const usage = written.lines.find((line) => line.type === "token_usage_record");

    expect(stepsOf(once)[response]?.model).toBeUndefined();
    expect(usage?.payload).not.toHaveProperty("model");
    expect(stepsOf(await read(written.path))[response]?.model).toBeUndefined();

    const meta = await writeInto(join(home, "tagged-written"), await read(paths.tagged));

    expect(meta.lines[0]?.payload.source).toEqual({ subagent: "review" });
  });
});

// A replacement element of another kind renders from the ATIF alone: an image part over a kept text element, or a
// text over a kept image element, carries nothing of the old element (no text on an image, no image_url or detail
// on a text), the element's identity being its kind.
test("an element replaced by one of another kind renders from the ATIF alone, in a message and in an output", async () => {
  const textTurn = await readFixtureDocument("text-turn.jsonl");
  const user = stepsOf(textTurn).findIndex((step) => step.source === "user");
  const imaged = replacing(textTurn, user, (step) => ({
    ...step,
    content: [
      {
        type: "image",
        source: { uri: "https://example.com/a.png", media_type: "image/*" },
        extensions: { [NS]: { item: 0 } },
      },
    ],
  }));
  const toolCalls = await readFixtureDocument("tool-calls.jsonl");
  const listed = stepsOf(toolCalls).findIndex((step) =>
    (step.actions ?? []).some((action) =>
      Array.isArray(extensionOf<ActionExtension>(action)?.output?.item.output),
    ),
  );
  const texted = replacing(toolCalls, listed, (step) => ({
    ...step,
    actions: (step.actions ?? []).map((action) =>
      Array.isArray(extensionOf<ActionExtension>(action)?.output?.item.output)
        ? { ...action, output: [{ type: "text", text: "A note instead." }] }
        : action,
    ),
  }));
  await withHome(async (home) => {
    await runCase(join(home, "imaged"), imaged, []);
    const imagedBack = await read((await writeInto(join(home, "imaged-again"), imaged)).path);
    const item = extensionOf<StepExtension>(stepsOf(imagedBack)[user] as Step)?.items[0]?.item;
    const [element] = Array.isArray(item?.content) ? (item.content as JsonObject[]) : [];

    expect(element).toEqual({ type: "input_image", image_url: "https://example.com/a.png" });

    await runCase(join(home, "texted"), texted, []);
    const textedBack = await read((await writeInto(join(home, "texted-again"), texted)).path);
    const action = (stepsOf(textedBack)[listed] as Step).actions?.find((own) =>
      Array.isArray(extensionOf<ActionExtension>(own)?.output?.item.output),
    );
    const output =
      action === undefined ? [] : extensionOf<ActionExtension>(action)?.output?.item.output;

    expect(output).toEqual([{ type: "input_text", text: "A note instead." }]);
  });
});

// A kept line's absent sequence number is absent, not zero: the writer registers no old number for it, so a
// later line's sampled_through_sequence of 0 (before any item) still follows nothing, and an absent
// sampled_through_sequence is written back absent, never invented.
test("a kept line lacking its history sequence redirects no sampling reference, and one lacking its sampled sequence is written without one", async () => {
  const document = await readFixtureDocument("text-turn.jsonl");
  const sampled = (lines: readonly Line[]) =>
    lines
      .filter((line) => line.type === "response_item")
      .map((line) => line.metadata?.sampled_through_sequence);
  const withoutSequence = replacing(document, 0, (step) =>
    withKeptItem(step, (kept) => {
      const { history_sequence: _sequence, ...metadata } = kept.line.metadata ?? {};

      return { ...kept, line: { ...kept.line, metadata } };
    }),
  );
  const user = stepsOf(document).findIndex((step) => step.source === "user");
  const withoutSampled = replacing(document, user, (step) =>
    withKeptItem(step, (kept) => {
      const { sampled_through_sequence: _sampled, ...metadata } = kept.line.metadata ?? {};

      return { ...kept, line: { ...kept.line, metadata } };
    }),
  );
  await withHome(async (home) => {
    await runCase(join(home, "sequence"), withoutSequence, []);
    const same = await writeInto(join(home, "same"), document);
    const edited = await writeInto(join(home, "edited"), withoutSequence);

    expect(sampled(edited.lines)).toEqual(sampled(same.lines));

    await runCase(join(home, "sampled"), withoutSampled, []);
    const written = await writeInto(join(home, "sampled-again"), withoutSampled);
    const line = written.lines.filter((own) => own.type === "response_item")[user];

    expect(line?.metadata).not.toHaveProperty("sampled_through_sequence");
  });
});

// Elements bind by position first, by content only where the positions do not hold: of two texts A and B, the
// first edited to B keeps the first element's keys under the new text, and the second keeps its own; binding by
// content alone would give the first part the second element and drop the first element's keys.
test("an element edited in place among equals keeps its own keys, the next its own", async () => {
  const document = await readFixtureDocument("text-turn.jsonl");
  const user = stepsOf(document).findIndex((step) => step.source === "user");
  const twoTexts = replacing(document, user, (step) => ({
    ...withKeptItem(step, (kept) => ({
      ...kept,
      item: {
        ...kept.item,
        content: [
          { type: "input_text", text: "Say hello.", mark: 1 },
          { type: "input_text", text: "And more.", mark: 2 },
        ],
      },
    })),
    content: [
      { type: "text", text: "Say hello.", extensions: { [NS]: { item: 0 } } },
      { type: "text", text: "And more.", extensions: { [NS]: { item: 0 } } },
    ],
  }));
  const edited = replacing(twoTexts, user, (step) => ({
    ...step,
    content: (step.content ?? []).map((part, j) =>
      j === 0 && part.type === "text" ? { ...part, text: "And more." } : part,
    ),
  }));
  await withHome(async (home) => {
    await runCase(join(home, "same"), twoTexts, []);
    await runCase(join(home, "edited"), edited, []);
    const back = await read((await writeInto(join(home, "edited-again"), edited)).path);
    const item = extensionOf<StepExtension>(stepsOf(back)[user] as Step)?.items[0]?.item;

    expect(item?.content).toEqual([
      { type: "input_text", text: "And more.", mark: 1 },
      { type: "input_text", text: "And more.", mark: 2 },
    ]);
  });
});

// An absent sampled point stays absent in every copy: a later history that retains an earlier history's entry
// carries that entry's metadata, its absence included, as an entry retaining a line does.
test("a checkpoint deleted from a history entry stays absent in the later history that retains the entry", async () => {
  const document = await readFixtureDocument("compaction.jsonl");
  const again = withSteps(document, (steps) => [
    ...steps,
    { source: "system", compaction: { summary: "Again" } },
  ]);
  const entriesOf = (lines: readonly Line[]) =>
    lines
      .filter((line) => line.type === "compacted")
      .map((line) => line.payload.replacement_history_metadata as JsonObject[]);
  const summaryOf = (lines: readonly Line[]) =>
    lines
      .filter((line) => line.type === "compacted")
      .map((line) => (line.payload.replacement_history as JsonObject[]).map((item) => item.id));
  await withHome(async (home) => {
    const twice = await read((await writeInto(join(home, "again"), again)).path);
    const compacted = stepsOf(twice).findIndex((step) => step.compaction !== undefined);
    const deleted = replacing(twice, compacted, (step) =>
      withCompacted(step, (payload) => ({
        ...payload,
        replacement_history_metadata: (payload.replacement_history_metadata as JsonObject[]).map(
          (entry, i) => {
            if (i !== 3) return entry;

            const { sampled_through_sequence: _sampled, ...rest } = entry;

            return rest;
          },
        ),
      })),
    );
    await runCase(join(home, "deleted"), deleted, []);
    const written = await writeInto(join(home, "deleted-again"), deleted);
    const [first, second] = entriesOf(written.lines);
    const [, secondIds] = summaryOf(written.lines);
    const summary = secondIds?.indexOf("msg_sum_1") ?? -1;

    expect(first?.[3]).not.toHaveProperty("sampled_through_sequence");
    expect(summary).toBeGreaterThan(-1);
    expect(second?.[summary]).not.toHaveProperty("sampled_through_sequence");
  });
});

// The other way: a key deleted from the later history's copy of the retained entry alone. The later compaction
// is unchanged, so its line is written as read, and the final pass settles its entries: one retaining an earlier
// history's entry carries that entry's metadata (the derivation the reader's numbering follows), so the key comes
// back from the first copy, which keeps its own value; nothing of the second copy reaches the first.
test("a checkpoint or authorship deleted from the later history's copy of a retained entry alone comes back from the entry it retains, the first copy unchanged", async () => {
  const document = await readFixtureDocument("compaction.jsonl");
  const again = withSteps(document, (steps) => [
    ...steps,
    { source: "system", compaction: { summary: "Again" } },
  ]);
  const histories = (lines: readonly Line[]) =>
    lines
      .filter((line) => line.type === "compacted")
      .map((line) => ({
        ids: (line.payload.replacement_history as JsonObject[]).map((item) => item.id),
        entries: line.payload.replacement_history_metadata as JsonObject[],
      }));
  const summaryEntry = (history: { ids: unknown[]; entries: JsonObject[] } | undefined) =>
    history?.entries[history.ids.indexOf("msg_sum_1")];
  await withHome(async (home) => {
    const twice = await read((await writeInto(join(home, "again"), again)).path);
    const compactions = stepsOf(twice).flatMap((step, i) =>
      step.compaction === undefined ? [] : [i],
    );
    const later = compactions[1];
    if (later === undefined) throw new Error("no second compaction");

    for (const key of ["sampled_through_sequence", "client_authored"] as const) {
      const deleted = replacing(twice, later, (step) =>
        withCompacted(step, (payload) => {
          const ids = (payload.replacement_history as JsonObject[]).map((item) => item.id);
          const at = ids.indexOf("msg_sum_1");

          return {
            ...payload,
            replacement_history_metadata: (
              payload.replacement_history_metadata as JsonObject[]
            ).map((entry, i) => {
              if (i !== at) return entry;

              const { [key]: _gone, ...rest } = entry;

              return rest;
            }),
          };
        }),
      );
      await runCase(join(home, `${key}-case`), deleted, []);
      const written = await writeInto(join(home, `${key}-written`), deleted);
      const [first, second] = histories(written.lines);
      const origin = summaryEntry(first);
      const copy = summaryEntry(second);

      expect(origin?.[key]).toBe(key === "client_authored" ? false : 4);
      expect(copy?.[key]).toBe(origin?.[key]);
    }
  });
});

// One judgment per holder: a compaction's record named whole for the id it carries (a response's, taken before
// it) takes the surplus history entry under it; the entry's path is not named beside the record's.
test("a surplus history entry under a compaction record that goes whole for its duplicate id is not named beside it", async () => {
  const document = await readFixtureDocument("compaction.jsonl");
  const steps = stepsOf(document);
  const compacted = steps.findIndex((step) => step.compaction !== undefined);
  const taken = steps.find((step) => step.metrics?.response_id !== undefined)?.metrics?.response_id;
  const entries = (
    extensionOf<CompactionExtension>(steps[compacted] as Step)?.compacted.payload as
      | { replacement_history_metadata?: JsonObject[] }
      | undefined
  )?.replacement_history_metadata;
  if (taken === undefined || entries === undefined) throw new Error("no id or history metadata");

  const edited = replacing(document, compacted, (step) =>
    withCompacted(step, (payload) => ({
      ...payload,
      compaction_response_id: taken,
      replacement_history_metadata: [
        ...entries,
        { history_sequence: 9, sampled_through_sequence: 0, client_authored: false },
      ],
    })),
  );
  await withHome(async (home) => {
    await runCase(home, edited, [`steps[${compacted}].extensions`]);
  });
});

// A kept item line whose metadata names no history number (every field of Codex's metadata is optional) is
// written with its metadata as read, the number absent still: absence carried, never defaulted; the line counts
// among the items by its place.
test("a kept line's metadata naming no history number is written back without one", async () => {
  const document = await readFixtureDocument("text-turn.jsonl");
  const response = stepsOf(document).findIndex((step) => step.source === "agent");
  const id = extensionOf<StepExtension>(stepsOf(document)[response] as Step)?.items[0]?.item.id;
  if (id === undefined) throw new Error("no kept item");

  const edited = replacing(document, response, (step) => {
    const record = extensionOf<StepExtension>(step);
    if (record === undefined) throw new Error("no record");

    return {
      ...step,
      extensions: {
        [NS]: {
          ...record,
          items: record.items.map((kept, k) =>
            k === 0
              ? { ...kept, line: { ...kept.line, metadata: { client_authored: false } } }
              : kept,
          ),
        } as unknown as JsonObject,
      },
    };
  });
  await withHome(async (home) => {
    await runCase(home, edited, []);
    const written = await writeInto(join(home, "again"), edited);
    const line = written.lines.find((own) => own.type === "response_item" && own.payload.id === id);

    expect(line?.metadata).toEqual({ client_authored: false });
  });
});

// A thread_spawn source names its parent thread as a ThreadId, which the pinned reader parses as a UUID
// (thread_id.rs 90-98 at the tag), and its depth as an i32 (protocol.rs 3402-3416): a kept meta line saying
// otherwise is no line the pinned reader reads, so the record goes whole; one within them is carried.
test("a thread_spawn source with a parent that is no UUID, or a depth past i32, makes the record not the reader's", async () => {
  const document = await readFixtureDocument("text-turn.jsonl");
  const kept = keptRecordIndex(document.trajectory);
  const spawned = (parent: string, depth: number) =>
    withKeptData(document, (data) => {
      const rollout = data.rollout as JsonObject;
      const meta = rollout.meta as JsonObject;
      const payload = meta.payload as JsonObject;
      const source = { subagent: { thread_spawn: { parent_thread_id: parent, depth } } };

      return {
        ...data,
        rollout: { ...rollout, meta: { ...meta, payload: { ...payload, source } } },
      };
    });
  await withHome(async (home) => {
    await runCase(join(home, "sound"), spawned("00000000-0000-4000-8000-000000000009", 1), []);
    await runCase(join(home, "parent"), spawned("parent", 1), [`extensions[${kept}]`]);
    await runCase(
      join(home, "depth"),
      spawned("00000000-0000-4000-8000-000000000009", 2147483648),
      [`extensions[${kept}]`],
    );
  });
});

// The reader writes a lineage record one way (the ancestors oldest first, each named as Codex lists it, the leaf's
// header naming a history base iff there are ancestors); the writer reads it through that shape, so one edited past
// it goes whole, a leaf name not after its base's by its path (a fresh name follows from the header's time), and
// a leaf whose header's time would name it before its base is refused outright, since Codex would resume the base.
test("a kept lineage edited past the reader's shape goes whole, a leaf name not after its base's by its path, and a successor its header's time cannot name is refused", async () => {
  const document = await readFixtureDocument(join("reverted", REVERTED.child));
  const index = keptRecordIndex(document.trajectory);
  const rollout = ["extensions", index, "extension", "data", "rollout"] as const;
  const whole = `extensions[${index}]`;
  const file = `extensions[${index}].extension.data.rollout.file`;
  const earlier = REVERTED.child.replace("T12-10-00", "T11-00-00");
  await withHome(async (home) => {
    await runCase(join(home, "no-ancestors"), without(document, [...rollout, "ancestors"]), [
      whole,
    ]);
    await runCase(
      join(home, "no-base"),
      without(document, [...rollout, "meta", "payload", "history_base"]),
      [whole],
    );
    // A successor's header takes the first ordinal its predecessor does not keep (ordinal.rs): a leaf header at
    // the base's ordinal would be planned before it and the two files' metadata exchanged, so the record goes whole.
    await runCase(
      join(home, "leaf-behind"),
      planted(document, [...rollout, "meta", "ordinal"], 0),
      [whole],
    );
    // A fork's base belongs to another thread, which the reader does not follow (checkBase): an ancestor under
    // another thread's id and name is none the reader wrote, so the record goes whole, never renamed in silence.
    const fork = "00000000-0000-4000-8000-000000000066";
    const forked = planted(
      planted(document, [...rollout, "ancestors", 0, "meta", "payload", "id"], fork),
      [...rollout, "ancestors", 0, "file"],
      REVERTED.base.replace(REVERTED.thread, fork),
    );
    await runCase(join(home, "fork-ancestor"), forked, [whole]);
    await runCase(
      join(home, "ancestor-off-grammar"),
      planted(document, [...rollout, "ancestors", 0, "file"], "base.jsonl"),
      [whole],
    );
    await runCase(join(home, "leaf-before-base"), withRolloutFile(document, earlier), [file]);
    // A leaf renamed to the one-id form would carry the base's rollout id, and the written child would name
    // itself as its base; a fresh two-id name follows.
    const oneId = REVERTED.child.slice(0, REVERTED.child.indexOf("_")).concat(".jsonl");
    await runCase(join(home, "leaf-same-id"), withRolloutFile(document, oneId), [file]);
    for (const header of [
      [...rollout, "meta"],
      [...rollout, "ancestors", 0, "meta"],
    ] as const) {
      await runCase(
        join(home, `legacy-${header.length}`),
        planted(document, [...header, "payload", "history_mode"], "legacy"),
        [whole],
      );
    }
    // A provider the agent no longer names goes from every header the lineage keeps, each named.
    const unprovided = without(document, [
      "trajectories",
      0,
      "trajectory",
      "agent",
      "model",
      "provider",
    ]);
    await runCase(join(home, "no-provider"), unprovided, [
      `extensions[${index}].extension.data.rollout.meta.payload.model_provider`,
      `extensions[${index}].extension.data.rollout.ancestors[0].meta.payload.model_provider`,
    ]);
    // Each header is named with its own path: the ancestor alone carries the provider, the leaf alone the base
    // instructions, so a check pairing the headers in one order and the paths in another names an absent field.
    const unevenly = without(
      without(without(unprovided, [...rollout, "meta", "payload", "model_provider"]), [
        ...rollout,
        "ancestors",
        0,
        "meta",
        "payload",
        "base_instructions",
      ]),
      ["trajectories", 0, "trajectory", "agent", "system_instructions"],
    );
    await runCase(join(home, "uneven-headers"), unevenly, [
      `extensions[${index}].extension.data.rollout.ancestors[0].meta.payload.model_provider`,
      `extensions[${index}].extension.data.rollout.meta.payload.base_instructions`,
    ]);
    const renamed = await writeInto(
      join(home, "fresh"),
      without(withRolloutFile(document, earlier), [...rollout, "file"]),
    );
    expect(relative(join(home, "fresh"), renamed.path)).toMatch(
      new RegExp(
        `^sessions/2026/03/04/rollout-2026-03-04T12-10-00-${REVERTED.thread}_[0-9a-f-]{36}\\.jsonl$`,
      ),
    );
    expect(renamed.paths).toHaveLength(2);

    const early = planted(
      without(document, [...rollout, "file"]),
      [...rollout, "meta", "payload", "timestamp"],
      "2026-03-04T11:00:00.000Z",
    );
    await expect(
      write(early, PROFILE, {
        home: join(home, "early"),
        userHome: join(home, "early"),
        workspace: WORKSPACE,
        tree: WORKSPACE,
      }),
    ).rejects.toThrow(UnwritableDocumentError);

    // The oldest header names no base and every later one names one, across the whole lineage: a middle
    // header without its base, or an oldest one with one (the former middle after its ancestor went), takes the
    // record whole rather than a base rewritten in silence.
    const triple = await read(layThreeSegments(join(home, "triple")).leaf);
    const tripleIndex = keptRecordIndex(triple.trajectory);
    const tripleRollout = ["extensions", tripleIndex, "extension", "data", "rollout"] as const;
    const kept = triple.trajectory.extensions[tripleIndex]?.extension.data as unknown as
      | TrajectoryExtension
      | undefined;
    const ancestors = kept?.rollout.ancestors ?? [];
    await runCase(
      join(home, "middle-without-base"),
      without(triple, [...tripleRollout, "ancestors", 1, "meta", "payload", "history_base"]),
      [`extensions[${tripleIndex}]`],
    );
    await runCase(
      join(home, "oldest-with-base"),
      planted(triple, [...tripleRollout, "ancestors"], ancestors.slice(1)),
      [`extensions[${tripleIndex}]`],
    );
  });
});

// A lineage copied under another thread id into the home that holds the original: Codex finds a base by the
// rollout id in a file name across the home, so a copy keeping its ancestors' rollout ids would make both
// threads' bases ambiguous; the copy's successors take rollout ids derived from the new identity, and a rollout
// id the home already holds under another file is refused by name before anything is written.
test("a lineage copied under another thread id keeps both threads readable in one home; a rollout id the home holds under another file refuses the write", async () => {
  await withHome(async (home) => {
    const laid = layThreeSegments(join(home, "source"));
    const document = await read(laid.leaf);
    const target = join(home, "target");
    const original = await write(document, PROFILE, {
      home: target,
      userHome: target,
      workspace: WORKSPACE,
      tree: WORKSPACE,
    });
    const other = "00000000-0000-4000-8000-000000000077";
    const renamed = withThreadId(document, other);
    const copy = await write(renamed, PROFILE, {
      home: target,
      userHome: target,
      workspace: WORKSPACE,
      tree: WORKSPACE,
    });

    expect(original.paths).toHaveLength(3);
    expect(copy.paths).toHaveLength(3);
    const suffixes = (paths: readonly string[]) =>
      paths.map((path) => basename(path).split("_")[1] ?? "");
    expect(new Set([...suffixes(original.paths), ...suffixes(copy.paths)]).size).toBe(5);
    const back = await harness.session.read(target, REVERTED.thread);
    const backCopy = await harness.session.read(target, other);
    expect(stepsOf(backCopy as SessionDocument).flatMap(textsOf)).toEqual(
      stepsOf(back as SessionDocument).flatMap(textsOf),
    );
    expect(stepsOf(back as SessionDocument).flatMap(textsOf)).toContain("Fifth question.");

    // A stray file under a third thread carrying the copy's middle rollout id: a write with other first-segment
    // content refuses by the stray's name and leaves every file's bytes as they were.
    const [, middle = ""] = copy.paths;
    const stray = join(
      dirname(middle),
      basename(middle).replace(other, "00000000-0000-4000-8000-000000000088"),
    );
    writeFileSync(stray, readFileSync(middle));
    const bytesBefore = snapshot(target);
    const attempt = replacing(renamed, 2, (step) => ({
      ...step,
      content: [{ type: "text", text: "First question, asked otherwise." }],
    }));
    await expect(
      write(attempt, PROFILE, {
        home: target,
        userHome: target,
        workspace: WORKSPACE,
        tree: WORKSPACE,
      }),
    ).rejects.toThrow(basename(stray));
    expect(snapshot(target)).toEqual(bytesBefore);
  });
});

// Codex resumes a thread at its newest file by name, so a write whose newest file an existing file of the thread
// would outrank leaves another history active under the returned id, and a rewrite of a middle file would void
// the retained byte offset a later file names: such a home is refused by that file's name before anything is
// written.
test("a write into a home holding a later rollout of the thread is refused by that file's name, the home untouched", async () => {
  await withHome(async (home) => {
    const laid = layThreeSegments(join(home, "source"));
    const target = join(home, "target");
    await write(await read(laid.leaf), PROFILE, {
      home: target,
      userHome: target,
      workspace: WORKSPACE,
      tree: WORKSPACE,
    });
    const pair = await read(join(REVERTED.dir, REVERTED.child));
    const bytesBefore = snapshot(target);
    const third = [...bytesBefore.keys()].find((path) => path.includes("T12-20-00")) ?? "";

    await expect(
      write(pair, PROFILE, {
        home: target,
        userHome: target,
        workspace: WORKSPACE,
        tree: WORKSPACE,
      }),
    ).rejects.toThrow(basename(third));
    expect(snapshot(target)).toEqual(bytesBefore);
    const back = await harness.session.read(target, REVERTED.thread);
    expect(stepsOf(back as SessionDocument).flatMap(textsOf)).toContain("Fifth question.");
  });
});

// Codex resolves a thread's rollout among the active sessions first and consults archived storage only on a miss
// (thread_rollout_resolver.rs), so a later rollout of the thread under archived_sessions blocks no write into
// sessions, while a rollout id it carries still counts for the base lookup, which spans both roots.
test("a later rollout of the thread under archived_sessions does not block a write into sessions; its rollout id still counts", async () => {
  await withHome(async (home) => {
    const laid = layThreeSegments(join(home, "source"));
    const target = join(home, "target");
    const written = await write(await read(laid.leaf), PROFILE, {
      home: target,
      userHome: target,
      workspace: WORKSPACE,
      tree: WORKSPACE,
    });
    const [, , third = ""] = written.paths;
    const archived = third.replace(`${sep}sessions${sep}`, `${sep}archived_sessions${sep}`);
    mkdirSync(dirname(archived), { recursive: true });
    renameSync(third, archived);
    const pair = await read(join(REVERTED.dir, REVERTED.child));

    const files = await write(pair, PROFILE, {
      home: target,
      userHome: target,
      workspace: WORKSPACE,
      tree: WORKSPACE,
    });
    expect(files.paths).toHaveLength(2);
    expect(readFileSync(archived, "utf8")).toContain("Fifth question.");

    // The archived file's rollout id still counts: the lineage whole, whose third file carries it, is refused by
    // the archived file's name, since Codex's base lookup by rollout id spans both roots.
    await expect(
      write(await read(laid.leaf), PROFILE, {
        home: target,
        userHome: target,
        workspace: WORKSPACE,
        tree: WORKSPACE,
      }),
    ).rejects.toThrow(basename(archived));
  });
});

// Every file of a lineage is staged before any is replaced: a write that fails on the child (a file this process
// may not write) leaves the base as it was, so the child never names a base that changed under it; a loop writing
// the base first left exactly that.
test("a lineage write refused at its child leaves the base as it was", async () => {
  await withHome(async (home) => {
    const document = await read(join(REVERTED.dir, REVERTED.child));
    const target = join(home, "target");
    const first = await write(document, PROFILE, {
      home: target,
      userHome: target,
      workspace: WORKSPACE,
      tree: WORKSPACE,
    });
    const [base = "", child = ""] = first.paths;
    const baseBefore = readFileSync(base);
    chmodSync(child, 0o444);
    const edited = planted(
      document,
      ["trajectories", 0, "trajectory", "agent", "model", "provider"],
      "changed-provider",
    );

    try {
      await expect(
        write(edited, PROFILE, {
          home: target,
          userHome: target,
          workspace: WORKSPACE,
          tree: WORKSPACE,
        }),
      ).rejects.toThrow();
      expect(readFileSync(base)).toEqual(baseBefore);
      expect(readdirSync(dirname(base)).filter((name) => name.endsWith(".part"))).toEqual([]);
    } finally {
      chmodSync(child, 0o644);
    }
  });
});

// A copy of a lineage whose files share one second keeps its order: Codex ranks same-second files by the rollout
// id, so the copy's successor takes the thread's id counted up by its position, after the base's id, and the
// copy's newest file stays the leaf.
test("a lineage whose two files share one second copies under another thread id with its order kept", async () => {
  await withHome(async (home) => {
    const day = join(home, "source", "sessions", "2026", "03", "04");
    mkdirSync(day, { recursive: true });
    copyFileSync(join(REVERTED.dir, REVERTED.base), join(day, REVERTED.base));
    const sameSecond = REVERTED.child.replace("T12-10-00", "T12-00-00");
    copyFileSync(join(REVERTED.dir, REVERTED.child), join(day, sameSecond));
    const document = await read(join(day, sameSecond));
    const other = "00000000-0000-4000-8000-000000000077";
    const target = join(home, "target");

    const copy = await write(withThreadId(document, other), PROFILE, {
      home: target,
      userHome: target,
      workspace: WORKSPACE,
      tree: WORKSPACE,
    });
    expect(copy.paths.map((path) => basename(path))).toEqual([
      `rollout-2026-03-04T12-00-00-${other}.jsonl`,
      `rollout-2026-03-04T12-00-00-${other}_00000000-0000-4000-8000-000000000078.jsonl`,
    ]);
    const back = await harness.session.read(target, other);
    expect(stepsOf(back as SessionDocument).flatMap(textsOf)).toContain("Third question.");
  });
});

/** Every file under `home`'s sessions tree with its bytes, by its path under the tree. */
function snapshot(home: string): Map<string, string> {
  const root = join(home, "sessions");

  return new Map(
    pathsUnder(root, (entry) => entry.isFile()).map((path) => [
      path,
      readFileSync(join(root, path), "hex"),
    ]),
  );
}

function textsOf(step: Step): string[] {
  return (step.content ?? []).flatMap((part) => (part.type === "text" ? [part.text] : []));
}

// The pair as a three-segment lineage: the child continued once more by a hand-authored third file naming the
// child's rollout id, its header at the child's next ordinal, one more turn behind it.
function layThreeSegments(home: string): { readonly leaf: string } {
  const day = join(home, "sessions", "2026", "03", "04");
  mkdirSync(day, { recursive: true });
  for (const name of [REVERTED.base, REVERTED.child]) {
    copyFileSync(join(REVERTED.dir, name), join(day, name));
  }
  const child = readFileSync(join(REVERTED.dir, REVERTED.child), "utf8");
  const childLines = jsonl.parse<Line>(child);
  const header = childLines[0];
  if (header === undefined) throw new Error("the child has a header");

  const cut = childLines.length + REVERTED.cut;
  const thirdRollout = "00000000-0000-7000-8000-000000000013";
  const turn = "00000000-0000-4000-8000-0000000000c5";
  const metadata = (sequence: number, sampled: number, item: string, role: string) => ({
    history_sequence: sequence,
    sampled_through_sequence: sampled,
    retained_source: {
      id: { message_id: item, turn_id: turn, role },
      revision: `retained_000${sequence}`,
      complete: true,
    },
    client_authored: false,
    user_input_order: role === "user" ? 0 : 1,
  });
  const usage = {
    input_tokens: 90,
    cached_input_tokens: 0,
    cache_write_input_tokens: 0,
    output_tokens: 3,
    reasoning_output_tokens: 0,
    total_tokens: 93,
  };
  const context = childLines.find((line) => line.type === "turn_context");
  if (context === undefined) throw new Error("the child has a turn context");

  const lines: Line[] = [
    {
      timestamp: "2026-03-04T12:20:00.000Z",
      ordinal: cut,
      type: "session_meta",
      payload: {
        ...header.payload,
        timestamp: "2026-03-04T12:20:00.000Z",
        history_base: {
          thread_id: REVERTED.rollout,
          end_ordinal_exclusive: cut,
          end_byte_offset: Buffer.byteLength(child),
        },
      },
    },
    {
      timestamp: "2026-03-04T12:20:00.000Z",
      ordinal: cut + 1,
      type: "turn_context",
      payload: { ...context.payload, turn_id: turn, root_turn_id: turn },
    },
    {
      timestamp: "2026-03-04T12:20:00.100Z",
      ordinal: cut + 2,
      type: "response_item",
      payload: {
        type: "message",
        id: "msg_user_5",
        role: "user",
        content: [{ type: "input_text", text: "Fifth question." }],
      },
      metadata: metadata(7, 6, "msg_user_5", "user"),
    },
    {
      timestamp: "2026-03-04T12:20:01.000Z",
      ordinal: cut + 3,
      type: "response_item",
      payload: {
        type: "message",
        status: "completed",
        id: "msg_asst_5",
        role: "assistant",
        content: [{ type: "output_text", text: "Fifth answer.", annotations: [] }],
      },
      metadata: metadata(8, 7, "msg_asst_5", "assistant"),
    },
    {
      timestamp: "2026-03-04T12:20:01.100Z",
      ordinal: cut + 4,
      type: "token_usage_record",
      payload: {
        thread_id: REVERTED.thread,
        turn_id: turn,
        session_id: REVERTED.thread,
        root_turn_id: turn,
        response_id: "resp_0005",
        model: "example-model",
        usage,
        turn_token_usage: usage,
        thread_token_usage: { ...usage, input_tokens: 210, output_tokens: 9, total_tokens: 219 },
      },
    },
  ];
  const leaf = join(day, `rollout-2026-03-04T12-20-00-${REVERTED.thread}_${thirdRollout}.jsonl`);
  writeFileSync(leaf, `${jsonl.stringify(lines)}\n`);

  return { leaf };
}
