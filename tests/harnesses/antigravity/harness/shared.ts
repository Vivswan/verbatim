// Shared by the antigravity tests: the fixtures as the derive is handed them (the database built into a scratch
// directory removed on every path, the profile with its values, the placement, the document) and the rewrites a
// test makes to one detail of them before deriving.
import { mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setInUnsafe, updateIn, updateInUnsafe } from "@thi.ng/paths";
import { Array as Arr } from "effect";
import { omit } from "es-toolkit";
import { modelOf } from "../../../../src/atif/document/model.ts";
import type {
  Action,
  AtifTrajectory,
  Extensible,
  Step,
} from "../../../../src/atif/document/records.ts";
import { VERBATIM_EXTENSION_NAMESPACE } from "../../../../src/atif/document/records.ts";
import { parseAtifV2 } from "../../../../src/atif/v2/read.ts";
import { harness } from "../../../../src/harnesses/antigravity/harness/harness.ts";
import type {
  Conversation,
  SizedRow,
} from "../../../../src/harnesses/antigravity/harness/records.ts";
import { deriveRequest } from "../../../../src/harnesses/antigravity/request/derive.ts";
import { blobToBase64 } from "../../../../src/harnesses/antigravity/session/util.ts";
import { GENERATOR_METADATA } from "../../../../src/harnesses/antigravity/store/schema.ts";
import { reduceSession } from "../../../../src/harnesses/contract/harness/harness.ts";
import type {
  Placement,
  SessionDocument,
  Turn,
} from "../../../../src/harnesses/contract/records/records.ts";
import { localDate, rulesOf, slotValues } from "../../../../src/profile/measure/slots.ts";
import type { Profile, SlotValues } from "../../../../src/profile/store/records.ts";
import type { Request } from "../../../../src/request/records.ts";
import type { JsonObject, JsonValue } from "../../../../src/shared/json.ts";
import { buildFixture } from "../../../fixtures/sessions/antigravity/build.ts";
import { placedAt } from "../../../helpers/contract/placement.ts";
import { ownProfile } from "../../../helpers/contract/profile-reads.ts";
import { fixtureProfile } from "../../../helpers/profile/fixtures.ts";

export const FIXTURES = join(import.meta.dir, "../../../fixtures/sessions/antigravity");
export const CONVERSATION = join(FIXTURES, "conversation.json");
export const TRANSCRIPT = join(FIXTURES, "transcript_full.jsonl");
export const EXPECTED_ATIF = join(FIXTURES, "expected.atif.json");

/** The turn most request tests take. */
export const SAY_HELLO = { type: "user", text: "Say hello." } as const;

/** The preamble agy opens its user_rules block with; the derive's copy is held to this one. */
export const RULES_PREAMBLE =
  "The following are user-defined rules that you MUST ALWAYS FOLLOW WITHOUT ANY EXCEPTION. These rules take precedence over any other instructions.\n" +
  "Review them carefully and always take them into account when you generate responses and code:\n";

/** The rule file the placement lays, when it lays one. */
const RULES = "# AGENTS.md\n\nAnswer in one short line.\n";

/** The skills the placement lays, name and description, one per line ending. */
const SKILLS: readonly (readonly [string, string])[] = [
  ["probe-skill", "A probe skill that says hello."],
  ["zeta-skill", "The last skill by name."],
];

/** Both line endings a SKILL.md may come with. */
const LINE_ENDS = ["\n", "\r\n"];

/** One rule file framed as agy frames it in the block: under `tag`, the file's path or a home tag. */
export function ruleBlock(tag: string, text: string): string {
  return `<RULE[${tag}]>\n${text}\n</RULE[${tag}]>\n`;
}

/** Run `body` with a scratch directory, removed afterwards whatever happens. */
export async function withScratch<T>(body: (dir: string) => Promise<T> | T): Promise<T> {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-antigravity-"));

  return await body(scratch.path);
}

/** A trajectory agy has not written: no steps, so a request is the prompt, the settings change, and the turn. */
export function emptyDocument(): SessionDocument {
  return {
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
}

/** The fixture conversation built as a database under `dir`, and its path. */
export function fixtureDb(dir: string): string {
  const path = join(dir, "conversation.db");
  buildFixture(CONVERSATION, path);

  return path;
}

/** A hand-authored ATIF fixture under tests/fixtures/atif, parsed, with no blobs. */
export function fromAtifFixture(name: string): SessionDocument {
  const text = readFileSync(join(import.meta.dir, "../../../fixtures/atif", name), "utf8");

  return { trajectory: parseAtifV2(text).document, blobs: new Map() };
}

/** The hand-authored profile fixture, its prompt, tools, and compaction instruction text written by hand, under the current digests so it reads as current. */
export function profileFixture(): Profile {
  return fixtureProfile(harness);
}

/** A profile as the derive takes it, and every slot value for one request, handed beside it. */
export interface Fill {
  readonly profile: Profile;
  readonly values: SlotValues;
}

/** The two slot values a caller fixes, the CLI's `--model` and `--date`; the rest come from the placement and the rules. */
export interface FixedSlots {
  readonly model?: string;
  readonly date?: string;
}

/**
 * `profile` as the derive takes it, with every value for a request on `document` in `placement`, as the CLI and
 * the build hand them: the caller's model and date, else the document's model and today, through the slot rules.
 *
 * @throws {Error} neither the slots nor the document name a model
 */
export function filledFor(
  profile: Profile,
  document: SessionDocument,
  placement: Placement,
  slots: FixedSlots = {},
): Fill {
  const model = slots.model ?? modelOf(document.trajectory);
  if (model === undefined) throw new Error("the document names no model; give one in the slots");

  const values = slotValues(
    {
      ...placement,
      temp: "/tmp/probe/temp",
      model,
      date: slots.date ?? localDate(),
      env: process.env,
    },
    rulesOf(harness),
  );

  return { profile, values };
}

/**
 * The request the CLI derives for `document`: the document less what the store refuses under the profile (the one
 * drop `request --drop-unsupported` takes and the build's turn derive shares, reduceSession), then the derivation,
 * which admits the reduced document itself.
 */
export async function requestFor(
  document: SessionDocument,
  profile: Profile,
  turn: Turn,
  placement: Placement,
  values: SlotValues,
): Promise<Request> {
  const target = {
    home: placement.home,
    userHome: placement.userHome,
    workspace: placement.workspace,
  };
  const { document: reduced } = await reduceSession(harness, document, profile, target, true);

  return deriveRequest(reduced, ownProfile(profile), turn, placement, values);
}

function withoutRecord<T extends Extensible>(owner: T): T {
  const payload = owner.extensions?.[VERBATIM_EXTENSION_NAMESPACE];
  if (payload === undefined || !("record" in payload)) return owner;

  const kept = omit(payload, ["record"]);
  const extensions: Record<string, JsonObject> = { ...owner.extensions };
  if (Object.keys(kept).length === 0) delete extensions[VERBATIM_EXTENSION_NAMESPACE];
  else extensions[VERBATIM_EXTENSION_NAMESPACE] = kept;
  const rest = omit(owner, ["extensions"]);

  return (Object.keys(extensions).length === 0 ? rest : { ...rest, extensions }) as T;
}

/** The document with every `record` payload removed from verbatim's namespace, on the trajectory, steps, and actions. */
export function withoutRecords(document: AtifTrajectory): AtifTrajectory {
  return {
    ...document,
    trajectories: document.trajectories.map((trajectory) => ({
      ...trajectory,
      trajectory: withoutRecord(trajectory.trajectory),
      steps: trajectory.steps.map((step) => {
        const stripped = withoutRecord(step);
        if (stripped.actions === undefined) return stripped;

        return { ...stripped, actions: stripped.actions.map(withoutRecord) };
      }),
    })),
  };
}

/** The model a generator row names: agy's placeholder, the configured name it displays, and the gateway's own answer. */
export interface RowModel {
  readonly placeholder: string;
  readonly name: string;
  readonly response: string;
}

/**
 * A `gen_metadata` row as agy writes one: the rows of the steps the call produced, and its model; `response` is the
 * gateway's answer, another string than the name where agy rewrites or labels a model.
 */
export function generatorRow(idx: number, steps: readonly number[], model: RowModel): SizedRow {
  const bytes = GENERATOR_METADATA.encode({
    step_indices: steps,
    chat_model: {
      model: model.placeholder,
      response_model: model.response,
      model_display_name: model.name,
    },
  });

  return { idx, data: blobToBase64(bytes), size: bytes.length };
}

/** A bare DONE tool-step record at row `idx`: a call and nothing else, as a hand edit plants one. */
export function bareGenericRecord(idx: number, tool_call: JsonObject): JsonObject {
  return {
    columns: { idx, step_format: 0, has_subtrajectory: 0 },
    payload: {
      type: "CORTEX_STEP_TYPE_GENERIC",
      status: "CORTEX_STEP_STATUS_DONE",
      metadata: { tool_call },
    },
  };
}

/** The fixture with its second step's one call stored twice under its id, as agy 1.6.5 stores two calls the model sent under one id. */
export function withTwinCall(fixture: Conversation): Conversation {
  const planner = Arr.getUnsafe(fixture.steps, 1);
  const call = Arr.getUnsafe(planner.payload.planner_response?.tool_calls ?? [], 0);
  const twin = { ...call, arguments_json: '{"Path":"/home/user/project/other.txt"}' };

  return setInUnsafe(
    fixture,
    ["steps", 1, "payload", "planner_response", "tool_calls"],
    [call, twin],
  );
}

/** The fixture with its parallel pair's result steps in call order (the payloads of rows 11 and 12 swapped), so agy's cursor replays both calls. */
export function withPairInCallOrder(fixture: Conversation): Conversation {
  const first = Arr.getUnsafe(fixture.steps, 11);
  const second = Arr.getUnsafe(fixture.steps, 12);
  const moved = (record: Conversation["steps"][number], to: Conversation["steps"][number]) => ({
    columns: to.columns,
    payload: {
      ...record.payload,
      metadata: {
        ...record.payload.metadata,
        source_trajectory_step_info: {
          ...record.payload.metadata?.source_trajectory_step_info,
          step_index: to.columns.idx,
        },
      },
    },
  });

  return {
    ...fixture,
    steps: [...fixture.steps.slice(0, 11), moved(second, first), moved(first, second)],
  };
}

/**
 * The fixture's parallel pair grown to three calls, the third reading `other.txt`, with the three result steps
 * stored at rows 11 to 13 in `order`, each named by its call id (`call_5`, `call_6`, `call_7`).
 */
export function withParallelTriple(fixture: Conversation, order: readonly string[]): Conversation {
  const planner = Arr.getUnsafe(fixture.steps, 10);
  const calls = planner.payload.planner_response?.tool_calls ?? [];
  const third = {
    id: "call_7",
    name: "read_file",
    arguments_json: '{"Path":"/home/user/project/other.txt"}',
  };
  const fifth = Arr.getUnsafe(fixture.steps, 12);
  const results: Record<string, Conversation["steps"][number]> = {
    call_6: Arr.getUnsafe(fixture.steps, 11),
    call_5: fifth,
    call_7: {
      ...fifth,
      payload: {
        ...fifth.payload,
        metadata: { ...fifth.payload.metadata, tool_call: third },
        generic: {
          args: { Path: "/home/user/project/other.txt" },
          result: { result: "Showing lines 1-1 of 1\nother line" },
        },
      },
    },
  };
  const stored = order.map((id, at) => {
    const record = results[id];
    if (record === undefined) throw new Error(`no result for ${id}`);
    const idx = 11 + at;
    const info = record.payload.metadata?.source_trajectory_step_info;

    return {
      columns: { ...record.columns, idx },
      payload: {
        ...record.payload,
        metadata: {
          ...record.payload.metadata,
          source_trajectory_step_info: { ...info, step_index: idx },
        },
      },
    };
  });

  return {
    ...fixture,
    steps: [
      ...fixture.steps.slice(0, 10),
      setInUnsafe(planner, ["payload", "planner_response", "tool_calls"], [...calls, third]),
      ...stored,
    ],
  };
}

/** A kept image's media entry as agy stores it, written by hand, `overrides` over its fields. */
export function imageEntry(overrides: JsonObject = {}): JsonObject {
  return {
    mime_type: "image/png",
    display_name: "pic.png",
    source_uri: "file:///home/user/project/pic.png",
    uri: "/home/user/.gemini/antigravity-cli/brain/x/.tempmediaStorage/media_1.png",
    intrinsic_metadata: { size_bytes: "70", width_px: 1, height_px: 1 },
    ...overrides,
  };
}

/** The fixture with its first call's result step carrying `media` beside the text agy stores for a read image, or beside `text`. */
export function withMediaResult(
  fixture: Conversation,
  media: readonly JsonObject[],
  text = "Showing binary file of type image/png (MediaResolution=high)",
): Conversation {
  return setInUnsafe(fixture, ["steps", 2, "payload", "generic", "result"], {
    ...(text === "" ? {} : { result: text }),
    media,
  });
}

/** The action without a result or a trace of running (its output, times and extensions), so its call is left unanswered. */
export function unanswered(action: Action): Action {
  return omit(action, ["output", "start_time", "end_time", "extensions"]);
}

/**
 * The fixture with its last generator row (naming its last model step, row 10) renaming that step's model
 * `other-model`, so the placeholder M341 has two configured names, as a conversation that switched between two
 * names agy does not recognize may have (a placeholder goes by the name's spelling, which two names may share).
 */
export function withTwoNames(fixture: Conversation): Conversation {
  const rows = fixture.tables.gen_metadata;
  const last = rows.at(-1);
  if (last === undefined) throw new Error("the fixture has no generator row");

  return {
    ...fixture,
    tables: {
      ...fixture.tables,
      gen_metadata: [
        ...rows.slice(0, -1),
        generatorRow(last.idx, [10], {
          placeholder: "MODEL_PLACEHOLDER_M341",
          name: "other-model",
          response: "other-model-api",
        }),
      ],
    },
  };
}

/** The same instant spelled otherwise: with the +00:00 offset, and without a fraction that is zero. */
export function respellings(time: string): string[] {
  const spellings = [time.replace(/Z$/, "+00:00")];
  const unfractioned = time.replace(/\.0+Z$/, "Z");
  if (unfractioned !== time) spellings.push(unfractioned);

  return spellings;
}

/** The document with its one trajectory's steps replaced by what `edit` makes of a copy of them, the rest as given. */
export function withSteps(
  document: SessionDocument,
  edit: (steps: Step[]) => Step[],
): SessionDocument {
  if (document.trajectory.trajectories[0] === undefined)
    throw new Error("the fixture has no trajectory");

  return updateIn(document, ["trajectory", "trajectories", 0, "steps"], (steps) =>
    edit([...steps]),
  );
}

/** A captured request an older checkpoint stored with media beside its text, as agy keeps one. */
export const CAPTURED_WITH_MEDIA = {
  text: "One more turn.",
  media: [{ mime_type: "image/png", uri: "file:///home/user/project/pic.png" }],
};

/**
 * The fixture with a bare `/compact` user step and the checkpoint it made, as agy 1.6.5 stored them: the
 * checkpoint's captured requests list the fixture's two user texts, the second with media, and the bare turn.
 */
export function withStoredCompact(fixture: Conversation): Conversation {
  const lastUser = fixture.steps[6];
  if (lastUser?.payload.user_input === undefined) throw new Error("the fixture changed shape");

  const compactTurn: Conversation["steps"][number] = {
    ...lastUser,
    columns: { ...lastUser.columns, idx: 13 },
    payload: {
      ...lastUser.payload,
      user_input: {
        ...lastUser.payload.user_input,
        user_response: "/compact",
        items: [{ text: "/compact", chunk: "text" }],
      },
    },
  };
  const checkpoint: Conversation["steps"][number] = {
    columns: { idx: 14, step_format: 0, has_subtrajectory: 0 },
    payload: {
      type: "CORTEX_STEP_TYPE_CHECKPOINT",
      status: "CORTEX_STEP_STATUS_DONE",
      metadata: {
        created_at: { seconds: "1767225800" },
        source: "CORTEX_STEP_SOURCE_SYSTEM",
        model_usage: { model: "MODEL_PLACEHOLDER_M341", input_tokens: "1200", output_tokens: "9" },
      },
      checkpoint: {
        session_summary: "<summary>Stored with a bare compact entry.</summary>",
        included_step_index_end: 14,
        captured_user_requests: [
          { text: "Read notes.txt, then the missing one." },
          CAPTURED_WITH_MEDIA,
          { text: "/compact" },
        ],
      },
    },
  };

  return { ...fixture, steps: [...fixture.steps, compactTurn, checkpoint] };
}

/**
 * The fixture with a bare `/compact` user step and a checkpoint step whose body is `body`: absent, as a record of
 * the checkpoint type and no `checkpoint` field, or whatever is given; what such a checkpoint stored is nothing.
 */
export function withBodiedCompact(
  fixture: Conversation,
  body: Conversation["steps"][number]["payload"]["checkpoint"],
): Conversation {
  const stored = withStoredCompact(fixture);
  const checkpoint = stored.steps.at(-1);
  if (checkpoint === undefined) throw new Error("the fixture changed shape");
  const payload = omit(checkpoint.payload, ["checkpoint"]);

  return {
    ...stored,
    steps: [
      ...stored.steps.slice(0, -1),
      { ...checkpoint, payload: body === undefined ? payload : { ...payload, checkpoint: body } },
    ],
  };
}

/** The placement the request fixture was built against: a home and a workspace laid apart, the workspace holding the profile's two skills (one per line ending) and, when asked, its rule file. */
export function placementIn(dir: string, withRules: boolean): Placement {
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

  return placedAt(home, workspace);
}

// agy measures its context by the usage it recorded itself (the last gen_metadata row's), never by a written step's
// metrics: a seeded document with 50,000 written tokens moved nothing live, a live reply reporting 50,000 trimmed.
// The measure is the reply's prompt and completion together, the prompt as the gateway counted it, cache reads
// included (measured on 1.6.5 and 1.6.6: 27,090 kept, 27,091 dropped; the fixture's rows report 40 output tokens).
export function withLastUsage(
  fixture: Conversation,
  inputTokens: number,
  beside: Readonly<Record<string, string>> = {},
): Conversation {
  const rows = fixture.tables.gen_metadata;
  if (rows.at(-1)?.data === undefined) throw new Error("the fixture has no generator row");

  return updateInUnsafe(
    fixture,
    ["tables", "gen_metadata", rows.length - 1],
    (last: Conversation["tables"]["gen_metadata"][number]) => {
      const decoded = GENERATOR_METADATA.decode(Buffer.from(last.data as string, "base64"));
      const usage = {
        ...(decoded.chat_model?.usage ?? {}),
        input_tokens: String(inputTokens),
        ...beside,
      };
      const bytes = GENERATOR_METADATA.encode(setInUnsafe(decoded, ["chat_model", "usage"], usage));

      return { ...last, data: blobToBase64(bytes), size: bytes.length };
    },
  ) as Conversation;
}

/** The profile with its compaction body's wire messages rewritten; the rest of the fixture stands. */
export function withCompactionMessages(
  profile: Profile,
  rewrite: (messages: JsonValue[]) => JsonValue[],
): Profile {
  if (profile.request.compact === null)
    throw new Error("the fixture profile has no compaction body");

  return updateInUnsafe(
    profile,
    ["request", "compact", "body", "messages"],
    (messages: JsonValue[]) => rewrite(messages),
  ) as Profile;
}
