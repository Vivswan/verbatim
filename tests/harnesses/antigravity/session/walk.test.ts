// The walk names, in one pass, every field the writer's read-back would otherwise refuse after the write: each
// case states a step as a user could hand it over, the paths the walk must name on it, outright, and then
// drops them and writes the rest, which must come back as given. A case the walk passes is written as it is.
import { expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";
import { updateInUnsafe } from "@thi.ng/paths";
import type {
  AtifTrajectory,
  Extensible,
  Step,
  TrajectoryWithSteps,
} from "../../../../src/atif/document/records.ts";
import {
  HARNESS_NAME,
  INJECTED_SYSTEM_MESSAGE,
  STORE_VERSION,
} from "../../../../src/harnesses/antigravity/harness/records.ts";
import { readTrajectory } from "../../../../src/harnesses/antigravity/session/read.ts";
import { unsupportedFields } from "../../../../src/harnesses/antigravity/session/unsupported.ts";
import { writeTrajectory } from "../../../../src/harnesses/antigravity/session/write.ts";
import {
  readConversation,
  writeConversation,
} from "../../../../src/harnesses/antigravity/store/store.ts";
import { type FieldKey, fieldKeys, schemaAt } from "../../../../src/harnesses/contract/paths.ts";
import { refusalOf, type SessionDocument } from "../../../../src/harnesses/contract/records.ts";
import { isJsonObject, type JsonObject } from "../../../../src/shared/json.ts";
import { buildFixture, readFixture } from "../../../fixtures/sessions/antigravity/build.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import {
  expectCoveredByPosition,
  extensionHolders,
  NAMESPACE_PAYLOADS,
  namespacePath,
  plantedKey,
} from "../../census/namespace-census.ts";
import { covered } from "../../census/record-census.ts";
import { atifFields, shaped } from "../../contract/atif-schema.ts";
import { expectOnePass } from "../../contract/one-pass.ts";
import {
  CONVERSATION,
  FIXTURES,
  fixtureDb,
  profileFixture,
  withScratch,
  withTwoNames,
} from "../harness/shared.ts";

// Every test builds the conversation database and most write a trajectory into it, so the file runs under the store cap.
setDefaultTimeout(STORE_CAP);

const WORKSPACE = "/home/user/project";
const VERBATIM = "com.github.vivswan.verbatim";
const MARKED = `extensions["${VERBATIM}"]`;
const RECORD = `${MARKED}.record`;

/** A text the wire has no bytes for: a lone surrogate. */
const LONE = "a\ud800";

/** One shape: the step it edits in the fixture conversation, the edit, and the paths the walk names. */
interface Case {
  readonly name: string;
  readonly step: number;
  readonly edit: (step: Step) => Step;
  readonly refused: readonly string[];
}

// The step with its retained record edited as a hand edit of the document would leave it; `edit` works on a copy.
function withRecord(step: Step, edit: (record: Record<string, unknown>) => unknown): Step {
  const own = step.extensions?.[VERBATIM];
  if (!isJsonObject(own) || !isJsonObject(own.record)) {
    throw new Error("the fixture step carries no record");
  }

  const extensions = {
    ...step.extensions,
    [VERBATIM]: { ...own, record: edit(structuredClone(own.record)) },
  };

  return { ...step, extensions } as Step;
}

function withArguments(step: Step, more: JsonObject): Step {
  return {
    ...step,
    actions: (step.actions ?? []).map((action, index) =>
      index === 0 ? { ...action, arguments: { ...action.arguments, ...more } } : action,
    ),
  };
}

// The fixture conversation's steps, by what each holds: 0 a user text; 1 the model's thinking, text, and one
// call; 3 the model's text alone; 5 the harness's one text; 8 the model's text and two calls.
const USER = 0;
const CALL = 1;
const TEXT = 3;
const SYSTEM = 5;
const CALLS = 8;

// Verbatim's own namespace is the reader's bookkeeping, and the writer carries nothing of it: a payload the reader
// would not write back (an entry on a record it never marks, a key past its own, a mark with another value) is
// refused by its path rather than dropped in silence. One control per place the reader marks or leaves alone.
function marked(owner: Extensible, payload: JsonObject): void {
  (owner as { extensions?: Record<string, JsonObject> }).extensions = {
    ...owner.extensions,
    [VERBATIM]: payload,
  };
}

function past(owner: Extensible): void {
  marked(owner, { ...(owner.extensions?.[VERBATIM] as JsonObject), x: 1 });
}

const PAYLOADS: readonly (readonly [string, (root: TrajectoryWithSteps) => string])[] = [
  [
    "a step, past its record",
    (root) => {
      past(root.steps[USER] as Step);

      return `steps[${USER}].${MARKED}.x`;
    },
  ],
  [
    "an action, past its record",
    (root) => {
      past(root.steps[CALL]?.actions?.[0] as Extensible);

      return `steps[${CALL}].actions[0].${MARKED}.x`;
    },
  ],
  [
    "a step's metrics",
    (root) => {
      marked(root.steps[CALL]?.metrics as Extensible, { x: 1 });

      return `steps[${CALL}].metrics.${MARKED}`;
    },
  ],
  [
    "a step's model",
    (root) => {
      marked(root.steps[CALL]?.model as Extensible, { x: 1 });

      return `steps[${CALL}].model.${MARKED}`;
    },
  ],
  [
    "a step's error",
    (root) => {
      const index = root.steps.findIndex((step) => step.error !== undefined);
      marked(root.steps[index]?.error as Extensible, { x: 1 });

      return `steps[${index}].error.${MARKED}`;
    },
  ],
  [
    "an action's error",
    (root) => {
      const index = root.steps.findIndex((step) => step.actions?.some((call) => call.errored));
      marked(root.steps[index]?.actions?.[0]?.error as Extensible, { x: 1 });

      return `steps[${index}].actions[0].error.${MARKED}`;
    },
  ],
  [
    "a person's text",
    (root) => {
      marked(root.steps[USER]?.content?.[0] as Extensible, { x: 1 });

      return `steps[${USER}].content[0].${MARKED}`;
    },
  ],
  [
    "a reasoning part",
    (root) => {
      marked(root.steps[CALL]?.content?.[0] as Extensible, { x: 1 });

      return `steps[${CALL}].content[0].${MARKED}`;
    },
  ],
  [
    "an action marker",
    (root) => {
      marked(root.steps[CALL]?.content?.[2] as Extensible, { x: 1 });

      return `steps[${CALL}].content[2].${MARKED}`;
    },
  ],
  [
    "the model's text",
    (root) => {
      marked(root.steps[TEXT]?.content?.[0] as Extensible, { x: 1 });

      return `steps[${TEXT}].content[0].${MARKED}`;
    },
  ],
  [
    "a tool output's text",
    (root) => {
      marked(root.steps[CALL]?.actions?.[0]?.output?.[0] as Extensible, { x: 1 });

      return `steps[${CALL}].actions[0].output[0].${MARKED}`;
    },
  ],
  [
    "the harness's text, past its injected mark",
    (root) => {
      past(root.steps[SYSTEM]?.content?.[0] as Extensible);

      return `steps[${SYSTEM}].content[0].${MARKED}.x`;
    },
  ],
  [
    "the harness's text, its mark given another value",
    (root) => {
      marked(root.steps[SYSTEM]?.content?.[0] as Extensible, { injected: { kind: "other" } });

      return `steps[${SYSTEM}].content[0].${MARKED}.injected`;
    },
  ],
  [
    "the header, past its harness and record",
    (root) => {
      past(root.trajectory);

      return `${MARKED}.x`;
    },
  ],
  [
    "the header, its harness given another value",
    (root) => {
      const own = root.trajectory.extensions?.[VERBATIM] as JsonObject;
      marked(root.trajectory, { ...own, harness: { name: "other", version: "1" } });

      return `${MARKED}.harness`;
    },
  ],
  [
    "the header, its harness missing a key",
    (root) => {
      const own = root.trajectory.extensions?.[VERBATIM] as JsonObject;
      marked(root.trajectory, { ...own, harness: { name: HARNESS_NAME } });

      return `${MARKED}.harness`;
    },
  ],
  [
    "the header, its harness with a key past the reader's own",
    (root) => {
      const own = root.trajectory.extensions?.[VERBATIM] as JsonObject;
      marked(root.trajectory, {
        ...own,
        harness: { name: HARNESS_NAME, version: STORE_VERSION, x: 1 },
      });

      return `${MARKED}.harness.x`;
    },
  ],
  [
    "the harness's text, its mark with a key past the reader's own",
    (root) => {
      marked(root.steps[SYSTEM]?.content?.[0] as Extensible, {
        injected: { kind: INJECTED_SYSTEM_MESSAGE, x: 1 },
      });

      return `steps[${SYSTEM}].content[0].${MARKED}.injected.x`;
    },
  ],
  [
    "the agent",
    (root) => {
      marked(root.trajectory.agent, { x: 1 });

      return `agent.${MARKED}`;
    },
  ],
  [
    "an environment",
    (root) => {
      marked(root.trajectory.environments?.[0] as Extensible, { x: 1 });

      return `environments[0].${MARKED}`;
    },
  ],
];

const CASES: readonly Case[] = [
  {
    name: "a user's empty text survives, as agy's items keep it",
    step: USER,
    edit: (step) => ({
      ...step,
      content: [
        { type: "text", text: "" },
        { type: "text", text: "a" },
      ],
    }),
    refused: [],
  },
  {
    name: "a user's empty content list goes whole",
    step: USER,
    edit: (step) => ({ ...step, content: [] }),
    refused: ["steps[0].content"],
  },
  {
    name: "metrics holding a response id and no count are carried",
    step: TEXT,
    edit: (step) => ({ ...step, metrics: { response_id: "resp-1" } }),
    refused: [],
  },
  {
    name: "cache counts the input does not cover take the metrics whole: agy's input is what remains, and here it would be negative",
    step: TEXT,
    edit: (step) => ({
      ...step,
      metrics: { ...step.metrics, input_tokens: 10, cache_read_tokens: 20 },
    }),
    refused: ["steps[3].metrics"],
  },
  {
    name: "cache counts with no input take the metrics whole: the read-back would give the cache sum as the input",
    step: TEXT,
    edit: (step) => ({ ...step, metrics: { output_tokens: 5, cache_read_tokens: 20 } }),
    refused: ["steps[3].metrics"],
  },
  {
    name: "an input the cache counts cover whole is carried: agy's input is zero, which the wire drops and the read-back restores",
    step: TEXT,
    edit: (step) => ({
      ...step,
      metrics: { ...step.metrics, input_tokens: 25, cache_read_tokens: 20, cache_write_tokens: 5 },
    }),
    refused: [],
  },
  {
    name: "an empty response id is refused by path, the counts beside it kept",
    step: TEXT,
    edit: (step) => ({ ...step, metrics: { ...step.metrics, response_id: "" } }),
    refused: ["steps[3].metrics.response_id"],
  },
  {
    name: "metrics holding an empty response id alone go whole",
    step: TEXT,
    edit: (step) => ({ ...step, metrics: { response_id: "" } }),
    refused: ["steps[3].metrics"],
  },
  {
    name: "an empty error message is refused by path beside a kept code",
    step: TEXT,
    edit: (step) => ({ ...step, error: { message: "", code: "1" } }),
    refused: ["steps[3].error.message"],
  },
  {
    name: "an error with an empty message and a zero code goes whole",
    step: TEXT,
    edit: (step) => ({ ...step, error: { message: "", code: "0" } }),
    refused: ["steps[3].error"],
  },
  {
    name: "a model with an empty name goes whole",
    step: TEXT,
    edit: (step) => ({ ...step, model: { name: "" } }),
    refused: ["steps[3].model"],
  },
  {
    name: "a model holding verbatim's extension alone goes whole",
    step: TEXT,
    edit: (step) => ({ ...step, model: { extensions: { [VERBATIM]: { kept: true } } } }),
    refused: ["steps[3].model"],
  },
  {
    name: "an empty model record goes whole",
    step: TEXT,
    edit: (step) => ({ ...step, model: {} }),
    refused: ["steps[3].model"],
  },
  {
    name: "the model's second text is refused, the first kept",
    step: TEXT,
    edit: (step) => ({
      ...step,
      content: [
        { type: "text", text: "a" },
        { type: "text", text: "b" },
      ],
    }),
    refused: ["steps[3].content[1]"],
  },
  {
    name: "the model's one empty text leaves nothing, so the content goes whole",
    step: TEXT,
    edit: (step) => ({ ...step, content: [{ type: "text", text: "" }] }),
    refused: ["steps[3].content"],
  },
  {
    name: "the model's empty content list goes whole",
    step: TEXT,
    edit: (step) => ({ ...step, content: [] }),
    refused: ["steps[3].content"],
  },
  {
    name: "a reasoning part after the text is refused, the text kept",
    step: TEXT,
    edit: (step) => ({
      ...step,
      content: [
        { type: "text", text: "a" },
        { type: "reasoning", reasoning: { text: "r" } },
      ],
    }),
    refused: ["steps[3].content[1]"],
  },
  {
    name: "thinking and text after the call's marker are refused, the marker kept",
    step: CALL,
    edit: (step) => ({
      ...step,
      content: [
        ...(step.content ?? []).filter((part) => part.type === "action"),
        ...(step.content ?? []).filter((part) => part.type !== "action"),
      ],
    }),
    refused: ["steps[1].content[1]", "steps[1].content[2]"],
  },
  {
    name: "a marker naming no call is refused",
    step: CALL,
    edit: (step) => ({
      ...step,
      content: [...(step.content ?? []), { type: "action", action_id: "call_none" }],
    }),
    refused: ["steps[1].content[3]"],
  },
  {
    name: "a second marker for one call is refused",
    step: CALL,
    edit: (step) => ({
      ...step,
      content: [
        ...(step.content ?? []),
        { type: "action", action_id: step.actions?.[0]?.action_id ?? "" },
      ],
    }),
    refused: ["steps[1].content[3]"],
  },
  {
    name: "the one call with no marker left leaves the actions whole",
    step: CALL,
    edit: (step) => ({
      ...step,
      content: (step.content ?? []).filter((part) => part.type !== "action"),
    }),
    refused: ["steps[1].actions"],
  },
  {
    name: "one of two calls with no marker goes alone",
    step: CALLS,
    edit: (step) => ({ ...step, content: (step.content ?? []).slice(0, 2) }),
    refused: ["steps[8].actions[1]"],
  },
  {
    name: "a marker before an earlier call's goes with its call",
    step: CALLS,
    edit: (step) => {
      const [text, first, second] = step.content ?? [];
      if (text === undefined || first === undefined || second === undefined) {
        throw new Error("the fixture's last step changed shape");
      }

      return { ...step, content: [text, second, first] };
    },
    refused: ["steps[8].content[2]", "steps[8].actions[0]"],
  },
  {
    name: "an empty actions list goes whole",
    step: TEXT,
    edit: (step) => ({ ...step, actions: [] }),
    refused: ["steps[3].actions"],
  },
  {
    name: "a call's empty output list goes whole",
    step: CALL,
    edit: (step) => ({
      ...step,
      actions: (step.actions ?? []).map((action) => ({ ...action, output: [] })),
    }),
    refused: ["steps[1].actions[0].output"],
  },
  {
    name: "a call's one empty output text survives",
    step: CALL,
    edit: (step) => ({
      ...step,
      actions: (step.actions ?? []).map((action) => ({
        ...action,
        output: [{ type: "text", text: "" }],
      })),
    }),
    refused: [],
  },
  {
    name: "the harness's one empty text leaves nothing, so the content goes whole",
    step: SYSTEM,
    edit: (step) => ({ ...step, content: [{ type: "text", text: "" }] }),
    refused: ["steps[5].content"],
  },
  {
    name: "the harness's text stays when its error with an empty message goes whole",
    step: SYSTEM,
    edit: (step) => ({ ...step, error: { message: "" } }),
    refused: ["steps[5].error"],
  },
  {
    name: "the harness's text goes when its error stays, since agy's error message holds the error alone",
    step: SYSTEM,
    edit: (step) => ({ ...step, error: { message: "boom" } }),
    refused: ["steps[5].content"],
  },
  {
    name: "a stop reason spelled as the enum's number is no name of agy's enum",
    step: TEXT,
    edit: (step) => ({ ...step, stop_reason: "1" }),
    refused: ["steps[3].stop_reason"],
  },
  {
    name: "a model named by a number is a free-text name, kept",
    step: TEXT,
    edit: (step) => ({ ...step, model: { name: "0" } }),
    refused: [],
  },
  {
    name: "a call with an empty name goes whole with its marker, the wire dropping the empty string",
    step: CALLS,
    edit: (step) => ({
      ...step,
      actions: (step.actions ?? []).map((action, index) =>
        index === 0 ? { ...action, name: "" } : action,
      ),
    }),
    refused: ["steps[8].content[1]", "steps[8].actions[0]"],
  },
  {
    name: "a call with an empty id goes whole with the marker naming it",
    step: CALLS,
    edit: (step) => ({
      ...step,
      content: (step.content ?? []).map((part, index) =>
        index === 1 && part.type === "action" ? { ...part, action_id: "" } : part,
      ),
      actions: (step.actions ?? []).map((action, index) =>
        index === 0 ? { ...action, action_id: "" } : action,
      ),
    }),
    refused: ["steps[8].content[1]", "steps[8].actions[0]"],
  },
  {
    name: "the harness's second text is refused, the first kept",
    step: SYSTEM,
    edit: (step) => ({
      ...step,
      content: [
        { type: "text", text: "a" },
        { type: "text", text: "b" },
      ],
    }),
    refused: ["steps[5].content[1]"],
  },
  // A retained record is trusted only as the store gave it: the walk refuses one the wire would not give back
  // whole, and the step is rendered from the ATIF.
  {
    name: "a record whose metadata names a source outside agy's enum, which the wire would drop, is refused whole",
    step: TEXT,
    edit: (step) =>
      withRecord(step, (record) => {
        (record.payload as Record<string, unknown>).metadata = {
          ...((record.payload as JsonObject).metadata as JsonObject),
          source: "CORTEX_STEP_SOURCE_BOGUS",
        };

        return record;
      }),
    refused: [`steps[3].${RECORD}`],
  },
  {
    name: "a record whose created_at is no instant is refused whole",
    step: TEXT,
    edit: (step) =>
      withRecord(step, (record) => {
        (record.payload as Record<string, unknown>).metadata = {
          ...((record.payload as JsonObject).metadata as JsonObject),
          created_at: { seconds: "x" },
        };

        return record;
      }),
    refused: [`steps[3].${RECORD}`],
  },
  {
    name: "a record whose type is no step type of agy's enum is refused whole",
    step: TEXT,
    edit: (step) =>
      withRecord(step, (record) => {
        (record.payload as Record<string, unknown>).type = "CORTEX_STEP_TYPE_BOGUS";

        return record;
      }),
    refused: [`steps[3].${RECORD}`],
  },
  {
    name: "a record with a blob column that is no base64 is refused whole",
    step: TEXT,
    edit: (step) =>
      withRecord(step, (record) => {
        (record.columns as Record<string, unknown>).render_info = "!!!";

        return record;
      }),
    refused: [`steps[3].${RECORD}`],
  },
  {
    name: "a record carrying a key the wire would drop is refused whole",
    step: TEXT,
    edit: (step) =>
      withRecord(step, (record) => {
        (record.payload as Record<string, unknown>).planner_response = {
          ...((record.payload as JsonObject).planner_response as JsonObject),
          bogus: 1,
        };

        return record;
      }),
    refused: [`steps[3].${RECORD}`],
  },
  {
    name: "an action's record of another shape is refused whole, and the step renders from the ATIF",
    step: CALL,
    edit: (step) => ({
      ...step,
      actions: (step.actions ?? []).map((action) => ({
        ...action,
        extensions: { [VERBATIM]: { record: { payload: "nope" } } },
      })),
    }),
    refused: [`steps[1].actions[0].${RECORD}`],
  },
  // The schema the records are held to: the zero enum names the wire omits, so a decoded record never carries
  // one; a column past the integers SQLite binds and reads back; the names of the proto, nothing else.
  {
    name: "a record whose status is the enum's zero, which the wire omits, is refused whole",
    step: TEXT,
    edit: (step) =>
      withRecord(step, (record) => {
        (record.payload as Record<string, unknown>).status = "CORTEX_STEP_STATUS_UNSPECIFIED";

        return record;
      }),
    refused: [`steps[3].${RECORD}`],
  },
  {
    name: "a record whose row index is past the integers SQLite keeps is refused whole",
    step: TEXT,
    edit: (step) =>
      withRecord(step, (record) => {
        (record.columns as Record<string, unknown>).idx = 2 ** 53;

        return record;
      }),
    refused: [`steps[3].${RECORD}`],
  },
  {
    name: "a record whose row index is a negative zero is refused whole",
    step: TEXT,
    edit: (step) =>
      withRecord(step, (record) => {
        (record.columns as Record<string, unknown>).idx = -0;

        return record;
      }),
    refused: [`steps[3].${RECORD}`],
  },
  {
    name: "a record holding a key no column of the row has is refused whole",
    step: TEXT,
    edit: (step) =>
      withRecord(step, (record) => {
        (record.columns as Record<string, unknown>).bogus = 1;

        return record;
      }),
    refused: [`steps[3].${RECORD}`],
  },
  // A record under an owner the rules refuse whole goes with the owner: nothing is named under it.
  {
    name: "a call no marker names goes whole, its malformed record with it, named once",
    step: CALLS,
    edit: (step) => ({
      ...step,
      content: (step.content ?? []).slice(0, 2),
      actions: (step.actions ?? []).map((action, index) =>
        index === 1
          ? { ...action, extensions: { [VERBATIM]: { record: { payload: "nope" } } } }
          : action,
      ),
    }),
    refused: ["steps[8].actions[1]"],
  },
  // What agy's encodings cannot carry is refused by path, never rewritten: JSON spells no negative zero, and
  // the wire's UTF-8 has no bytes for a lone surrogate.
  {
    name: "a negative zero among the arguments is refused by its path",
    step: CALL,
    edit: (step) => withArguments(step, { depth: -0 }),
    refused: ["steps[1].actions[0].arguments.depth"],
  },
  {
    name: "a negative zero deep inside the arguments is refused by its path",
    step: CALL,
    edit: (step) => withArguments(step, { list: [1, -0] }),
    refused: ["steps[1].actions[0].arguments.list[1]"],
  },
  {
    name: "a lone surrogate in the model's one text leaves nothing, so the content goes whole",
    step: TEXT,
    edit: (step) => ({ ...step, content: [{ type: "text", text: LONE }] }),
    refused: ["steps[3].content"],
  },
  {
    name: "a lone surrogate in a user's second text is refused, the first kept",
    step: USER,
    edit: (step) => ({
      ...step,
      content: [
        { type: "text", text: "a" },
        { type: "text", text: LONE },
      ],
    }),
    refused: ["steps[0].content[1]"],
  },
  {
    name: "a lone surrogate in an unsigned reasoning text leaves the part nothing, so it goes whole",
    step: CALL,
    edit: (step) => ({
      ...step,
      content: (step.content ?? []).map((part) =>
        part.type === "reasoning" ? { ...part, reasoning: { text: LONE } } : part,
      ),
    }),
    refused: ["steps[1].content[0]"],
  },
  {
    name: "a lone surrogate in an error message is refused by path beside a kept code",
    step: TEXT,
    edit: (step) => ({ ...step, error: { message: LONE, code: "1" } }),
    refused: ["steps[3].error.message"],
  },
  {
    name: "a lone surrogate in a call's name goes with its marker",
    step: CALLS,
    edit: (step) => ({
      ...step,
      actions: (step.actions ?? []).map((action, index) =>
        index === 0 ? { ...action, name: LONE } : action,
      ),
    }),
    refused: ["steps[8].content[1]", "steps[8].actions[0]"],
  },
  {
    name: "a lone surrogate in a top-level argument value, which agy's args map carries raw, is refused by its path",
    step: CALL,
    edit: (step) => withArguments(step, { note: LONE }),
    refused: ["steps[1].actions[0].arguments.note"],
  },
  {
    name: "a lone surrogate in a top-level argument key is refused by its path",
    step: CALL,
    edit: (step) => withArguments(step, { [LONE]: "v" }),
    refused: ['steps[1].actions[0].arguments["a\\ud800"]'],
  },
  {
    name: "a lone surrogate deep inside the arguments travels as JSON text and survives",
    step: CALL,
    edit: (step) => withArguments(step, { deep: { note: LONE } }),
    refused: [],
  },
  {
    name: "a lone surrogate in a call's one output text leaves the output nothing, so it goes whole",
    step: CALL,
    edit: (step) => ({
      ...step,
      actions: (step.actions ?? []).map((action) => ({
        ...action,
        output: [{ type: "text", text: LONE }],
      })),
    }),
    refused: ["steps[1].actions[0].output"],
  },
  {
    name: "a lone surrogate in a response id is refused by path, the counts beside it kept",
    step: TEXT,
    edit: (step) => ({ ...step, metrics: { ...step.metrics, response_id: LONE } }),
    refused: ["steps[3].metrics.response_id"],
  },
  {
    name: "a count of two to the 53rd is refused, as the file's own parser refuses it",
    step: TEXT,
    edit: (step) => ({ ...step, metrics: { ...step.metrics, input_tokens: 2 ** 53 } }),
    refused: ["steps[3].metrics.input_tokens"],
  },
  // The walk's read-back compares a tool's arguments byte for byte under the grammar's `steps` root; compared as
  // an ATIF record, an object under the key `type` read back as another record and the arguments were refused whole.
  {
    name: "a tool argument named type holding an object survives the read-back as the tool's own JSON",
    step: CALL,
    edit: (step) => withArguments(step, { type: { name: "x" } }),
    refused: [],
  },
];

// The value with verbatim's namespace gone wherever an ATIF record carries extensions, so a written step compares
// to the given one by the fields the document owns: the reader's records and its injected marks are its own. The
// JSON a tool owns (an action's arguments, a part's data) is left as it is, every byte of it the document's.
function withoutVerbatim<T>(value: T, keys: readonly FieldKey[] = ["steps"]): T {
  if (schemaAt(keys) === "free") return value;
  if (Array.isArray(value)) {
    return value.map((item, index) => withoutVerbatim(item, [...keys, index])) as T;
  }
  if (!isJsonObject(value)) return value;

  return Object.fromEntries(
    Object.entries(value).flatMap(([key, item]) => {
      const below = [...keys, key];
      if (schemaAt(below) !== "namespaces" || !isJsonObject(item)) {
        return [[key, withoutVerbatim(item, below)]];
      }

      const { [VERBATIM]: _own, ...others } = item;

      return Object.keys(others).length === 0 ? [] : [[key, withoutVerbatim(others, below)]];
    }),
  ) as T;
}

function withStep(
  document: SessionDocument,
  index: number,
  edit: (step: Step) => Step,
): SessionDocument {
  const [trajectory] = document.trajectory.trajectories;
  const step = trajectory?.steps[index];
  if (trajectory === undefined || step === undefined)
    throw new Error(`the fixture has no step ${index}`);

  const steps = [...trajectory.steps];
  steps[index] = edit(step);

  return {
    ...document,
    trajectory: { ...document.trajectory, trajectories: [{ ...trajectory, steps }] },
  };
}

test.each(CASES.map((item) => [item.name, item] as const))(
  "%s, and the document less what the walk named is written and read back as given",
  async (_name, { step, edit, refused }) => {
    const profile = profileFixture();
    await withScratch(async (dir) => {
      const document = withStep(await readTrajectory(fixtureDb(dir)), step, edit);
      expect(unsupportedFields(document.trajectory).map((field) => field.path)).toEqual([
        ...refused,
      ]);
      const { reduced } = expectOnePass(unsupportedFields, document.trajectory, _name);
      const written = await writeTrajectory({ ...document, trajectory: reduced }, profile, {
        home: join(dir, "written"),
        workspace: WORKSPACE,
      });
      const back = await readTrajectory(written.paths[0] as string);
      expect(withoutVerbatim(back.trajectory.trajectories[0]?.steps)).toEqual(
        withoutVerbatim(reduced.trajectories[0]?.steps),
      );
    });
  },
);

// The header's end time is the file's own (OWN_HEADER), never written, so a spelling the wire would not keep is no
// refusal there; the same spelling on the start time, which the store keeps, is.
test("a header's end time is not held to the wire's clock, its start time is", async () => {
  await withScratch(async (dir) => {
    const document = await readTrajectory(fixtureDb(dir));
    const [trajectory] = document.trajectory.trajectories;
    if (trajectory === undefined) throw new Error("the fixture has no trajectory");

    const unkept = "2026-01-01T00:00:00.1234567899Z";
    const withHeader = (header: Record<string, string>) => ({
      ...document.trajectory,
      trajectories: [{ ...trajectory, trajectory: { ...trajectory.trajectory, ...header } }],
    });
    expect(unsupportedFields(withHeader({ end_time: unkept })).map((field) => field.path)).toEqual(
      [],
    );
    expect(
      unsupportedFields(withHeader({ start_time: unkept })).map((field) => field.path),
    ).toEqual(["start_time"]);
  });
});

// agy's checkpoint holds the summary alone, and the wire drops an empty string: an empty or unspellable summary
// is refused, and with nothing of the compaction left it goes whole on the one pass, the step written as the
// plain step the drop leaves. A compaction given with no key is what the reader gives for a checkpoint with an
// empty summary, and stands.
test("a checkpoint's empty summary takes the compaction with it in one pass, and the step reads back as the original less its compaction", async () => {
  const profile = profileFixture();
  await withScratch(async (dir) => {
    const path = join(dir, "shapes.db");
    buildFixture(join(FIXTURES, "conversation-shapes.json"), path);
    const source = await readTrajectory(path);
    const original = source.trajectory.trajectories[0]?.steps[6];
    if (original?.compaction === undefined) throw new Error("the shapes fixture changed");
    const document = withStep(source, 6, (step) => ({ ...step, compaction: { summary: "" } }));
    expect(unsupportedFields(document.trajectory).map((field) => field.path)).toEqual([
      "steps[6].compaction.summary",
    ]);
    expect(refusalOf("antigravity", document.trajectory, unsupportedFields)?.paths).toEqual([
      "steps[6].compaction",
    ]);
    const malformed = withStep(source, 6, (step) => ({ ...step, compaction: { summary: LONE } }));
    expect(refusalOf("antigravity", malformed.trajectory, unsupportedFields)?.paths).toEqual([
      "steps[6].compaction",
    ]);
    const { reduced } = expectOnePass(unsupportedFields, document.trajectory, "empty summary");
    expect(reduced.trajectories[0]?.steps[6]?.compaction).toBeUndefined();
    const written = await writeTrajectory({ ...document, trajectory: reduced }, profile, {
      home: join(dir, "written"),
      workspace: WORKSPACE,
    });
    const back = await readTrajectory(written.paths[0] as string);
    const { compaction: _gone, ...plain } = original;
    expect(withoutVerbatim(back.trajectory.trajectories[0]?.steps[6], ["steps", 6])).toEqual(
      withoutVerbatim(plain, ["steps", 6]),
    );
    const kinds = (file: string) => readConversation(file).steps.map((step) => step.payload.type);
    expect(kinds(written.paths[0] as string)).toEqual(
      kinds(path).map((kind) =>
        kind === "CORTEX_STEP_TYPE_CHECKPOINT" ? "CORTEX_STEP_TYPE_SYSTEM_MESSAGE" : kind,
      ),
    );
    const keyless = withStep(source, 6, (step) => ({ ...step, compaction: {} }));
    expect(unsupportedFields(keyless.trajectory)).toEqual([]);
    const kept = await writeTrajectory(keyless, profile, {
      home: join(dir, "keyless"),
      workspace: WORKSPACE,
    });
    expect(kinds(kept.paths[0] as string)).toEqual(kinds(path));
    const keptBack = await readTrajectory(kept.paths[0] as string);
    expect(keptBack.trajectory.trajectories[0]?.steps[6]?.compaction).toEqual({});
  });
});

// The checkpoint's content rule runs on the step the fold leaves: once an empty summary takes the compaction
// whole, the step is a plain system step, and its text is the document's to keep.
test("a checkpoint's empty summary beside a text takes the compaction alone, and the text is written and read back", async () => {
  const profile = profileFixture();
  await withScratch(async (dir) => {
    const path = join(dir, "shapes.db");
    buildFixture(join(FIXTURES, "conversation-shapes.json"), path);
    const source = await readTrajectory(path);
    const original = source.trajectory.trajectories[0]?.steps[6];
    if (original?.compaction === undefined) throw new Error("the shapes fixture changed");
    const text = [{ type: "text", text: "keep" }] as const;
    const document = withStep(source, 6, (step) => ({
      ...step,
      content: [...text],
      compaction: { summary: "" },
    }));
    expect(unsupportedFields(document.trajectory).map((field) => field.path)).toEqual([
      "steps[6].compaction.summary",
    ]);
    const { reduced } = expectOnePass(unsupportedFields, document.trajectory, "text kept");
    const written = await writeTrajectory({ ...document, trajectory: reduced }, profile, {
      home: join(dir, "written"),
      workspace: WORKSPACE,
    });
    const back = await readTrajectory(written.paths[0] as string);
    const { compaction: _gone, ...plain } = original;
    expect(withoutVerbatim(back.trajectory.trajectories[0]?.steps[6], ["steps", 6])).toEqual(
      withoutVerbatim({ ...plain, content: [...text] }, ["steps", 6]),
    );
    // A compaction on the way out does not make the step a checkpoint for its other rules either: with an error
    // that stays, the plain system step is the error message step, which holds the error alone.
    const errored = withStep(source, 6, (step) => ({
      ...step,
      content: [...text],
      compaction: { summary: "" },
      error: { message: "failed" },
    }));
    expect(unsupportedFields(errored.trajectory).map((field) => field.path)).toEqual([
      "steps[6].content",
      "steps[6].compaction.summary",
    ]);
    expectOnePass(unsupportedFields, errored.trajectory, "error stays");
  });
});

// An empty extensions map is a value no store carries, which the shared leaf check names by path: beside an empty
// summary it leaves nothing of the compaction, so the compaction goes whole and the system step keeps its text,
// an error with nothing left going whole beside it.
test("a compaction of an empty summary and an empty extensions map goes whole beside the step's text, which is kept", async () => {
  const profile = profileFixture();
  await withScratch(async (dir) => {
    const path = join(dir, "shapes.db");
    buildFixture(join(FIXTURES, "conversation-shapes.json"), path);
    const source = await readTrajectory(path);
    const original = source.trajectory.trajectories[0]?.steps[6];
    if (original?.compaction === undefined) throw new Error("the shapes fixture changed");
    const text = [{ type: "text", text: "keep" }] as const;
    const document = withStep(source, 6, (step) => ({
      ...step,
      content: [...text],
      error: { message: "" },
      compaction: { summary: "", extensions: {} },
    }));
    expect(unsupportedFields(document.trajectory).map((field) => field.path)).toEqual([
      "steps[6].error",
      "steps[6].compaction.summary",
      "steps[6].compaction.extensions",
    ]);
    expect(refusalOf("antigravity", document.trajectory, unsupportedFields)?.paths).toEqual([
      "steps[6].error",
      "steps[6].compaction",
    ]);
    const { reduced } = expectOnePass(unsupportedFields, document.trajectory, "empty map");
    const written = await writeTrajectory({ ...document, trajectory: reduced }, profile, {
      home: join(dir, "written"),
      workspace: WORKSPACE,
    });
    const back = await readTrajectory(written.paths[0] as string);
    const { compaction: _gone, ...plain } = original;
    expect(withoutVerbatim(back.trajectory.trajectories[0]?.steps[6], ["steps", 6])).toEqual(
      withoutVerbatim({ ...plain, content: [...text] }, ["steps", 6]),
    );
    // The map alone: the leaf check's one refusal empties the compaction, unlike a compaction given keyless.
    const mapOnly = withStep(source, 6, (step) => ({
      ...step,
      content: [...text],
      compaction: { extensions: {} },
    }));
    expect(unsupportedFields(mapOnly.trajectory).map((field) => field.path)).toEqual([
      "steps[6].compaction.extensions",
    ]);
    expect(refusalOf("antigravity", mapOnly.trajectory, unsupportedFields)?.paths).toEqual([
      "steps[6].compaction",
    ]);
    const plainStep = expectOnePass(unsupportedFields, mapOnly.trajectory, "map alone").reduced;
    const kept = await writeTrajectory({ ...mapOnly, trajectory: plainStep }, profile, {
      home: join(dir, "map-alone"),
      workspace: WORKSPACE,
    });
    const keptBack = await readTrajectory(kept.paths[0] as string);
    expect(withoutVerbatim(keptBack.trajectory.trajectories[0]?.steps[6], ["steps", 6])).toEqual(
      withoutVerbatim({ ...plain, content: [...text] }, ["steps", 6]),
    );
  });
});

// The checkpoint writes the summary alone, so a compaction's extensions, verbatim's own namespace included, are
// refused by path rather than dropped in silence: beside an empty summary nothing is left and the compaction goes
// whole; beside a kept summary the step stays a checkpoint with that summary.
test("a compaction's extensions are refused by path: with the summary gone the compaction goes whole, beside a kept summary the checkpoint stands", async () => {
  const profile = profileFixture();
  await withScratch(async (dir) => {
    const path = join(dir, "shapes.db");
    buildFixture(join(FIXTURES, "conversation-shapes.json"), path);
    const source = await readTrajectory(path);
    const emptied = withStep(source, 6, (step) => ({
      ...step,
      compaction: { summary: "", extensions: { [VERBATIM]: { x: 1 } } },
    }));
    expect(unsupportedFields(emptied.trajectory).map((field) => field.path)).toEqual([
      `steps[6].compaction.${MARKED}`,
      "steps[6].compaction.summary",
    ]);
    expect(refusalOf("antigravity", emptied.trajectory, unsupportedFields)?.paths).toEqual([
      "steps[6].compaction",
    ]);
    expectOnePass(unsupportedFields, emptied.trajectory, "emptied");

    const kept = withStep(source, 6, (step) => ({
      ...step,
      compaction: { summary: "kept", extensions: { "com.example": { x: 1 } } },
    }));
    expect(unsupportedFields(kept.trajectory).map((field) => field.path)).toEqual([
      'steps[6].compaction.extensions["com.example"]',
    ]);
    const { reduced } = expectOnePass(unsupportedFields, kept.trajectory, "kept");
    const written = await writeTrajectory({ ...kept, trajectory: reduced }, profile, {
      home: join(dir, "written"),
      workspace: WORKSPACE,
    });
    const back = await readTrajectory(written.paths[0] as string);
    expect(back.trajectory.trajectories[0]?.steps[6]?.compaction).toEqual({ summary: "kept" });
    expect(
      readConversation(written.paths[0] as string).steps.map((step) => step.payload.type),
    ).toEqual(readConversation(path).steps.map((step) => step.payload.type));
  });
});

// The header's retained record is trusted only as the store gave it: the trajectory row, the metadata the wire
// gives back, and side tables whose rows the store can insert; one of another shape is refused whole, and the
// header renders from the exemplar, its content as given.
test("a header record the store could not take back is refused whole, and the header less it is written from the exemplar", async () => {
  const profile = profileFixture();
  await withScratch(async (dir) => {
    const document = await readTrajectory(fixtureDb(dir));
    const [trajectory] = document.trajectory.trajectories;
    const own = trajectory?.trajectory.extensions?.[VERBATIM];
    if (trajectory === undefined || !isJsonObject(own) || !isJsonObject(own.record)) {
      throw new Error("the fixture has no header record");
    }

    const withHeaderRecord = (edit: (record: Record<string, unknown>) => void): AtifTrajectory => {
      const record = structuredClone(own.record) as Record<string, unknown>;
      edit(record);

      return {
        ...document.trajectory,
        trajectories: [
          {
            ...trajectory,
            trajectory: {
              ...trajectory.trajectory,
              extensions: { ...trajectory.trajectory.extensions, [VERBATIM]: { ...own, record } },
            },
          },
        ],
      } as AtifTrajectory;
    };
    const edits: readonly [string, (record: Record<string, unknown>) => void][] = [
      [
        "a workspace URI that is no file URL",
        (record) => {
          (record.metadata as Record<string, unknown>).workspace_uris = ["nota-url"];
        },
      ],
      [
        "two side rows under one index",
        (record) => {
          const [first, second] = readFixture(CONVERSATION).tables.gen_metadata;
          (record.tables as Record<string, unknown>).gen_metadata = [
            { ...first, idx: 0 },
            { ...second, idx: 0 },
          ];
        },
      ],
      [
        "a generator row that does not decode",
        (record) => {
          (record.tables as Record<string, unknown>).gen_metadata = [
            { idx: 0, data: "/w==", size: 1 },
          ];
        },
      ],
      [
        "a metadata key the wire would drop",
        (record) => {
          (record.metadata as Record<string, unknown>).bogus = 1;
        },
      ],
      [
        "a trajectory type spelled as text",
        (record) => {
          (record.trajectory as Record<string, unknown>).trajectory_type = "4";
        },
      ],
      [
        "a side row of another shape",
        (record) => {
          (record.tables as Record<string, unknown>).parent_references = [{ idx: 0, data: 5 }];
        },
      ],
    ];
    expect(unsupportedFields(withHeaderRecord(() => undefined))).toEqual([]);
    for (const [name, edit] of edits) {
      const edited = withHeaderRecord(edit);
      expect(
        unsupportedFields(edited).map((field) => field.path),
        name,
      ).toEqual([RECORD]);
      const { reduced } = expectOnePass(unsupportedFields, edited, name);
      const written = await writeTrajectory({ ...document, trajectory: reduced }, profile, {
        home: join(dir, name),
        workspace: WORKSPACE,
      });
      const back = await readTrajectory(written.paths[0] as string);
      const header = back.trajectory.trajectories[0]?.trajectory;
      expect(header?.start_time, name).toBe(trajectory.trajectory.start_time);
      const record = header?.extensions?.[VERBATIM];
      expect(
        isJsonObject(record) && isJsonObject(record.record) ? record.record.tables : undefined,
        name,
      ).toEqual({
        gen_metadata: [],
        executor_metadata: [],
        parent_references: [],
        battle_mode_infos: [],
      });
    }
  });
});

// The writer restamps the first workspace entry's folder URI from the placement, so one that is not the first
// workspace URI was replaced in silence; the walk names it by its path, each entry in turn while the one before
// folds away under the shared drop. The cases hold what comes back (an entry with another key keeps it, filled;
// one of the URI alone folds away with its list), the record whole when the fold empties its metadata, and a
// changed header's record whole by the emptied-message rule with nothing named beneath it.
test("a first workspace entry naming another URI than the first workspace URI is refused by path, in turn while the one before folds away; equal or absent, it passes and comes back filled from the placement", async () => {
  const profile = profileFixture();
  const cwd = `file://${WORKSPACE}`;
  const other = "file:///home/user/other";
  const elsewhere = "file:///home/user/elsewhere";
  const metadataKeys = [
    "trajectories",
    0,
    "trajectory",
    "extensions",
    VERBATIM,
    "record",
    "metadata",
  ];
  const headerKeys = ["trajectories", 0, "trajectory"];
  const entryPath = (index: number) =>
    `${RECORD}.metadata.workspaces[${index}].workspace_folder_absolute_uri`;
  const lone: JsonObject = { workspace_folder_absolute_uri: elsewhere };
  const twinned: JsonObject = { workspace_folder_absolute_uri: other, branch_name: "main" };
  const cases: readonly {
    name: string;
    metadata: (metadata: JsonObject) => JsonObject;
    header?: (header: JsonObject) => JsonObject;
    refused: string[];
    written: JsonObject[];
  }[] = [
    {
      name: "another URI than the first workspace URI",
      metadata: (metadata) => ({
        ...metadata,
        workspaces: [{ workspace_folder_absolute_uri: elsewhere, branch_name: "main" }],
      }),
      refused: [entryPath(0)],
      written: [{ workspace_folder_absolute_uri: cwd, branch_name: "main" }],
    },
    {
      name: "a URI with no workspace URI to twin",
      metadata: ({ workspace_uris: _none, ...metadata }) => ({
        ...metadata,
        workspaces: [{ workspace_folder_absolute_uri: cwd, branch_name: "main" }],
      }),
      refused: [entryPath(0)],
      written: [{ workspace_folder_absolute_uri: cwd, branch_name: "main" }],
    },
    {
      name: "the first workspace URI itself",
      metadata: (metadata) => ({
        ...metadata,
        workspaces: [{ workspace_folder_absolute_uri: cwd, branch_name: "main" }],
      }),
      refused: [],
      written: [{ workspace_folder_absolute_uri: cwd, branch_name: "main" }],
    },
    {
      name: "no URI",
      metadata: (metadata) => ({ ...metadata, workspaces: [{ branch_name: "main" }] }),
      refused: [],
      written: [{ workspace_folder_absolute_uri: cwd, branch_name: "main" }],
    },
    {
      name: "an entry of the URI alone, then one twinned to the second URI, which stands first once the drop folds the other away",
      metadata: (metadata) => ({
        ...metadata,
        workspace_uris: [cwd, other],
        workspaces: [lone, twinned],
      }),
      refused: [entryPath(0), entryPath(1)],
      written: [{ workspace_folder_absolute_uri: cwd, branch_name: "main" }],
    },
    {
      name: "a metadata of the entry alone, which the fold empties to no record",
      metadata: () => ({ workspaces: [lone] }),
      header: ({ start_time: _gone, ...header }) => header,
      refused: [RECORD],
      written: [{ workspace_folder_absolute_uri: cwd, repository: {} }],
    },
    {
      name: "a changed header, whose record goes whole for its emptied message, the entry named under it by nothing",
      metadata: (metadata) => ({
        ...metadata,
        workspaces: [{ workspace_folder_absolute_uri: elsewhere, repository: {} }],
      }),
      header: (header) => ({ ...header, start_time: "2026-01-01T00:00:01Z" }),
      refused: [RECORD],
      written: [{ workspace_folder_absolute_uri: cwd, repository: {} }],
    },
    {
      name: "a start the wire would not keep beside a record naming no created time: the start goes by its path first, and the record stands",
      metadata: ({ created_at: _none, ...metadata }) => ({
        ...metadata,
        workspaces: [{ workspace_folder_absolute_uri: cwd, repository: {} }],
      }),
      header: (header) => ({ ...header, start_time: "2026-01-01T00:00:00.1234567899Z" }),
      refused: ["start_time"],
      written: [{ workspace_folder_absolute_uri: cwd, repository: {} }],
    },
  ];
  await withScratch(async (dir) => {
    const document = await readTrajectory(fixtureDb(dir));
    for (const { name, metadata, header, refused, written } of cases) {
      const withMetadata = updateInUnsafe(document.trajectory, metadataKeys, metadata);
      const edited = (
        header === undefined ? withMetadata : updateInUnsafe(withMetadata, headerKeys, header)
      ) as AtifTrajectory;
      expect(
        unsupportedFields(edited).map((field) => field.path),
        name,
      ).toEqual(refused);
      const { reduced } = expectOnePass(unsupportedFields, edited, name);
      const out = await writeTrajectory({ ...document, trajectory: reduced }, profile, {
        home: join(dir, name.replaceAll(/[^a-z]+/g, "-")),
        workspace: WORKSPACE,
      });
      expect([name, readConversation(out.paths[0] as string).metadata.workspaces]).toEqual([
        name,
        written,
      ]);
    }
  });
});

// The header's side tables as the reader gives them: a row's index within the integers SQLite binds and reads
// back, a size on every gen_metadata row (the column is NOT NULL, so the reader always has one), and the rows in
// index order, each index once; a record saying otherwise is no record the reader wrote, and goes whole.
test("a header record whose side rows the store could not take back is refused whole, in one pass", async () => {
  await withScratch(async (dir) => {
    const document = await readTrajectory(fixtureDb(dir));
    const [trajectory] = document.trajectory.trajectories;
    const own = trajectory?.trajectory.extensions?.[VERBATIM];
    if (trajectory === undefined || !isJsonObject(own) || !isJsonObject(own.record)) {
      throw new Error("the fixture has no header record");
    }

    const withRows = (rows: readonly JsonObject[]): AtifTrajectory => {
      const record = structuredClone(own.record) as Record<string, unknown>;
      (record.tables as Record<string, unknown>).gen_metadata = rows;

      return {
        ...document.trajectory,
        trajectories: [
          {
            ...trajectory,
            trajectory: {
              ...trajectory.trajectory,
              extensions: { ...trajectory.trajectory.extensions, [VERBATIM]: { ...own, record } },
            },
          },
        ],
      } as AtifTrajectory;
    };
    // Two generator rows as the fixture spells them, so a shape or order fault is the one defect of its case.
    const [first, second] = readFixture(CONVERSATION).tables.gen_metadata;
    if (first === undefined || second === undefined) throw new Error("the fixture has one row");

    const rows: readonly [string, readonly JsonObject[], readonly string[]][] = [
      ["an index past the integers SQLite keeps", [{ ...first, idx: 1e20 }], [RECORD]],
      ["an index of negative zero", [{ ...first, idx: -0 }], [RECORD]],
      ["a row without its size", [{ idx: 0, data: first.data as string }], [RECORD]],
      [
        "rows out of index order",
        [
          { ...first, idx: 1 },
          { ...second, idx: 0 },
        ],
        [RECORD],
      ],
      ["rows in index order, the control", [{ ...first }, { ...second }], []],
    ];
    for (const [name, table, refused] of rows) {
      const edited = withRows(table);
      expect(
        unsupportedFields(edited).map((field) => field.path),
        name,
      ).toEqual([...refused]);
      expectOnePass(unsupportedFields, edited, name);
    }
  });
});

// A step of a kind the reader never renders is kept as read or goes whole: a field named on it is a change, so
// the step goes in the same pass, nothing named under it.
test("an opaque step with a count the wire cannot keep goes whole in one pass", async () => {
  await withScratch(async (dir) => {
    const path = join(dir, "shapes.db");
    buildFixture(join(FIXTURES, "conversation-shapes.json"), path);
    const source = await readTrajectory(path);
    const opaque = source.trajectory.trajectories[0]?.steps.findIndex((step) => {
      const record = step.extensions?.[VERBATIM];

      return (
        isJsonObject(record) &&
        isJsonObject(record.record) &&
        isJsonObject(record.record.payload) &&
        record.record.payload.type === "CORTEX_STEP_TYPE_GIT_COMMIT"
      );
    });
    if (opaque === undefined || opaque < 0)
      throw new Error("the shapes fixture has no opaque step");
    const document = withStep(source, opaque, (step) => ({
      ...step,
      metrics: { ...step.metrics, input_tokens: 2 ** 53 },
    }));
    expect(unsupportedFields(document.trajectory).map((field) => field.path)).toEqual([
      `steps[${opaque}]`,
    ]);
    expectOnePass(unsupportedFields, document.trajectory, "opaque step");
  });
});

// An empty payload under verbatim's namespace is the shared walk's to name, on the records the reader marks too
// (a part's is UNMARKED by this walk's own rule first): named at the namespace on pass one, the drop takes it and
// the map it empties, and the read-back carries the reader's own record where the given {} was.
test.each([
  [
    "a fresh step",
    (root: TrajectoryWithSteps): string => {
      marked(root.steps[USER] as Step, {});

      return `steps[${USER}].${MARKED}`;
    },
    (back: TrajectoryWithSteps): unknown => back.steps[USER]?.extensions?.[VERBATIM],
  ],
  [
    "an action",
    (root: TrajectoryWithSteps): string => {
      marked(root.steps[CALL]?.actions?.[0] as Extensible, {});

      return `steps[${CALL}].actions[0].${MARKED}`;
    },
    (back: TrajectoryWithSteps): unknown => back.steps[CALL]?.actions?.[0]?.extensions?.[VERBATIM],
  ],
  [
    "the header",
    (root: TrajectoryWithSteps): string => {
      marked(root.trajectory, {});

      return MARKED;
    },
    (back: TrajectoryWithSteps): unknown => back.trajectory.extensions?.[VERBATIM],
  ],
] as const)(
  "an empty verbatim payload on %s is refused at the namespace in one pass, and the reader's record stands there on read back",
  async (name, place, own) => {
    const profile = profileFixture();
    await withScratch(async (dir) => {
      const session = await readTrajectory(fixtureDb(dir));
      const document = structuredClone(session.trajectory);
      const root = document.trajectories[0] as TrajectoryWithSteps;
      const path = place(root);
      expect(unsupportedFields(document).map((field) => field.path)).toEqual([path]);
      const { reduced } = expectOnePass(unsupportedFields, document, name);
      const written = await writeTrajectory({ ...session, trajectory: reduced }, profile, {
        home: join(dir, "written"),
        workspace: WORKSPACE,
      });
      const back = await readTrajectory(written.paths[0] as string);
      const marks = own(back.trajectory.trajectories[0] as TrajectoryWithSteps);
      expect(isJsonObject(marks) && isJsonObject(marks.record)).toBe(true);
      expect(JSON.stringify(back.trajectory)).not.toContain(`"${VERBATIM}":{}`);
    });
  },
);

test.each(PAYLOADS)(
  "a verbatim payload on %s is refused by its path in one pass, and the rest writes and reads back",
  async (name, place) => {
    const profile = profileFixture();
    await withScratch(async (dir) => {
      const session = await readTrajectory(fixtureDb(dir));
      const document = structuredClone(session.trajectory);
      const root = document.trajectories[0] as TrajectoryWithSteps;
      const path = place(root);
      expect(unsupportedFields(document).map((field) => field.path)).toEqual([path]);
      const { reduced } = expectOnePass(unsupportedFields, document, name);
      const written = await writeTrajectory({ ...session, trajectory: reduced }, profile, {
        home: join(dir, "written"),
        workspace: WORKSPACE,
      });
      const back = await readTrajectory(written.paths[0] as string);
      expect(withoutVerbatim(back.trajectory.trajectories[0]?.steps)).toEqual(
        withoutVerbatim(reduced.trajectories[0]?.steps),
      );
      expect(withoutVerbatim(back.trajectory.trajectories[0]?.trajectory, [])).toEqual(
        withoutVerbatim(reduced.trajectories[0]?.trajectory, []),
      );
      // The payload went with its path, and the reader's marks come back as the reader's own: nothing of the
      // hand-written values is in the store.
      expect(JSON.stringify(back.trajectory)).not.toMatch(/"x":1|"other"/);
    });
  },
);

// Every place the ATIF schema gives an extensions map, held in the fixture conversation: the owner found, or built
// from the schema's shape where the fixture lacks it (a hand value for the objects the census opens leaf by leaf).
const BUILT: Readonly<Record<string, JsonObject>> = {
  "step.compaction": { summary: "s" },
  "agent.model": { name: "m" },
};

// The nearest field at or above `prefix`, shaped, and the value under it at `prefix`'s remaining segments.
function shapedAt(prefix: string): unknown {
  const fields = atifFields();
  const above = fields
    .filter((field) => prefix === field.path || prefix.startsWith(`${field.path}.`))
    .toSorted((a, b) => b.path.length - a.path.length)[0];
  if (above === undefined) throw new Error(`no schema field at or above ${prefix}`);

  const remaining = prefix.slice(above.path.length).split(".").filter(Boolean);
  // Below a list, its element with every property at the top, so an optional object under it is there to take.
  const node =
    remaining.length > 0 && above.node.items !== undefined ? above.node.items : above.node;
  let value: unknown = shaped(node, above.from);
  for (const segment of remaining) {
    if (Array.isArray(value)) value = value[0];
    if (!isJsonObject(value)) throw new Error(`${above.path} shapes no object at ${segment}`);
    value = value[segment];
  }

  return value;
}

/** The owner of the extensions map a census path names, created in `root` where the fixture lacks it, and its grammar path. */
function ownerOf(
  root: TrajectoryWithSteps,
  holder: string,
): { readonly owner: Record<string, unknown>; readonly path: string } {
  const [shape = "", ...rest] = holder.slice(0, -".extensions".length).split(".");
  const step = rest[0] === "compaction" ? SYSTEM : CALL;
  const starts: Record<string, [unknown, string]> = {
    step: [root.steps[step], `steps[${step}]`],
    action: [root.steps[CALL]?.actions?.[0], `steps[${CALL}].actions[0]`],
    trajectory: [root.trajectory, ""],
    agent: [root.trajectory.agent, "agent"],
  };
  let [owner, path] = starts[shape] ?? [undefined, ""];
  for (const [index, segment] of rest.entries()) {
    if (!isJsonObject(owner)) throw new Error(`${holder}: no object at ${path}`);
    const record = owner as Record<string, unknown>;
    const prefix = [shape, ...rest.slice(0, index + 1)].join(".");
    const next = record[segment] ?? BUILT[prefix] ?? shapedAt(prefix);
    record[segment] = next;
    owner = Array.isArray(next) ? next[0] : next;
    path = `${path}${path === "" ? "" : "."}${segment}${Array.isArray(next) ? "[0]" : ""}`;
  }
  if (!isJsonObject(owner)) throw new Error(`${holder}: no object at ${path}`);

  return { owner, path };
}

// The census of verbatim's namespace, the shared table and predicate: at every holder kind the schema gives an
// extensions map, a payload the reader would not write back is named on pass one, by the namespace's path, by a
// holder the walk refuses whole above it, or by the key the record check names beneath it; nothing is silent, and
// the drop leaves nothing for a second pass.
test.each(
  extensionHolders().flatMap((holder) =>
    NAMESPACE_PAYLOADS.map(([name, payload]) => [holder, name, payload] as const),
  ),
)("%s with %s under verbatim's namespace is named on pass one", async (holder, name, payload) => {
  await withScratch(async (dir) => {
    const document = structuredClone((await readTrajectory(fixtureDb(dir))).trajectory);
    const root = document.trajectories[0] as TrajectoryWithSteps;
    const { owner, path } = ownerOf(root, holder);
    owner.extensions = { [VERBATIM]: payload };
    const target = namespacePath(path === "" ? "extensions" : `${path}.extensions`);
    const named = unsupportedFields(document).map((refused) => refused.path);
    expect([holder, covered(named, fieldKeys(target), plantedKey(payload)), named]).toEqual([
      holder,
      true,
      named,
    ]);
    expectOnePass(unsupportedFields, document, `${holder} ${name}`);
  });
});

// The emptied-record rule judges a step as the pass's other drops leave it: a call whose one bad argument goes
// leaves a step that no longer matches its record, so the record's emptied step info is named on the same pass as
// the argument, not the next.
test("a step's emptied record is judged on the step the pass's drops leave: the bad argument and the record go together", async () => {
  const fixture = readFixture(CONVERSATION);
  const planner = fixture.steps[1];
  const response = planner?.payload.planner_response;
  const call = response?.tool_calls?.[0];
  if (planner === undefined || response === undefined || call === undefined) {
    throw new Error("the fixture changed shape");
  }
  const edited = {
    ...planner,
    payload: {
      ...planner.payload,
      metadata: { ...planner.payload.metadata, source_trajectory_step_info: {} },
      planner_response: {
        ...response,
        tool_calls: [{ ...call, arguments_json: '{"path":"abc","name":"\\ud800"}' }],
      },
    },
  } as typeof planner;
  await withScratch(async (dir) => {
    const source = join(dir, "emptied.db");
    writeConversation(source, {
      ...fixture,
      steps: fixture.steps.map((step, index) => (index === 1 ? edited : step)),
    });
    const document = (await readTrajectory(source)).trajectory;
    expect(document.trajectories[0]?.steps[1]?.actions?.[0]?.arguments).toEqual({
      path: "abc",
      name: "\ud800",
    });
    expect(unsupportedFields(document).map((field) => field.path)).toEqual([
      "steps[1].actions[0].arguments.name",
      `steps[1].${RECORD}`,
    ]);
    expectOnePass(unsupportedFields, document, "emptied record at the drop boundary");
  });
});

test("an empty extensions map under a modified_fields entry named arguments is covered on pass one", async () => {
  await withScratch(async (dir) => {
    const { trajectory } = await readTrajectory(fixtureDb(dir));
    expectCoveredByPosition(unsupportedFields, trajectory);
  });
});

// A name agy does not recognize takes a placeholder two names may share, so a conversation's rows may give it two
// names; a step added with that placeholder as its name has no row, and the reader would refuse it unnamed. The
// writer puts the name in the record's model info, so the walk names nothing and the step reads back as given.
test("a fresh model step named by a placeholder the rows name twice passes the walk and reads back under that name", async () => {
  const profile = profileFixture();
  await withScratch(async (dir) => {
    const path = join(dir, "two-names.db");
    writeConversation(path, withTwoNames(readFixture(CONVERSATION)));
    const document = await readTrajectory(path);
    const [trajectory] = document.trajectory.trajectories;
    if (trajectory === undefined) throw new Error("the fixture has no trajectory");

    const fresh: Step = {
      source: "agent",
      model: { name: "MODEL_PLACEHOLDER_M341" },
      content: [{ type: "text", text: "A fresh reply." }],
    };
    const appended: SessionDocument = {
      ...document,
      trajectory: {
        ...document.trajectory,
        trajectories: [{ ...trajectory, steps: [...trajectory.steps, fresh] }],
      },
    };
    expect(unsupportedFields(appended.trajectory)).toEqual([]);

    const written = await writeTrajectory(appended, profile, { home: dir, workspace: WORKSPACE });
    const conversation = readConversation(written.paths[0] as string);
    expect(conversation.steps.at(-1)?.payload.metadata).toMatchObject({
      model_info: { model_name: "MODEL_PLACEHOLDER_M341" },
    });
    const back = await readTrajectory(written.paths[0] as string);
    expect(back.trajectory.trajectories[0]?.steps.at(-1)?.model).toEqual({
      name: "MODEL_PLACEHOLDER_M341",
    });
  });
});
