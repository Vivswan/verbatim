// What the derived request would get wrong silently: the stored base item sent where Codex sends its own, or
// under an id other than the one Codex derives from the thread and the text; an item's passthrough leaking into
// `input`; a compaction's replaced history still present (or a compaction the writer honours and the derivation
// ignores); the turn item in the wrong shape (an id on the compaction prompt, none on the user's text); the
// thread id missing from the cache key or the metadata; a slot the caller fixed overridden; a block Codex injects
// at the turn missing (every block for a trajectory no Codex session wrote, the block whose state moved for a
// moved placement or another day), or one injected where the world stands; a skills listing or an AGENTS.md text
// that does not follow the placement's files the way Codex reads them.

import { expect, test } from "bun:test";
import { mkdirSync, readFileSync, symlinkSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { getInUnsafe, setInUnsafe } from "@thi.ng/paths";
import { v5, validate, version } from "uuid";
import { rootTrajectory } from "../../../../src/atif/document/model.ts";
import {
  type ContentPart,
  type Step,
  VERBATIM_EXTENSION_NAMESPACE,
} from "../../../../src/atif/document/records.ts";
import { parseAtifV2 } from "../../../../src/atif/v2/read.ts";
import type {
  InjectedKind,
  StepExtension,
} from "../../../../src/harnesses/codex/harness/records.ts";
import {
  deriveRequest,
  placementPaths,
  slotSite,
  unstableSpan,
} from "../../../../src/harnesses/codex/request/request.ts";
import { read } from "../../../../src/harnesses/codex/session/read.ts";
import { unsupportedFields } from "../../../../src/harnesses/codex/session/unsupported.ts";
import { write } from "../../../../src/harnesses/codex/session/write.ts";
import { extensionOf } from "../../../../src/harnesses/codex/store/util.ts";
import { withoutFields } from "../../../../src/harnesses/contract/paths.ts";
import type { Placement, SessionDocument } from "../../../../src/harnesses/contract/records.ts";
import { alignRequest } from "../../../../src/profile/measure/compare.ts";
import {
  fillSlots,
  findSlots,
  markLive,
  rendererOf,
} from "../../../../src/profile/measure/slots.ts";
import { ownedThroughout, variations } from "../../../../src/profile/measure/unstable.ts";
import type { LiveRequest, Profile } from "../../../../src/profile/store/records.ts";
import { openaiResponses } from "../../../../src/request/openai-responses.ts";
import { messageOf } from "../../../../src/shared/error.ts";
import type { JsonObject } from "../../../../src/shared/json.ts";
import { vary } from "../../../helpers/profile/variation.ts";
import { gapRows } from "../../../helpers/repo/gaps_rows.ts";
import { withoutOrigins } from "../../../request/fixtures.ts";
import { planted, without } from "../../census/record-contract.ts";
import {
  baseStep,
  FIXTURES,
  inserting,
  keptRecordIndex,
  linesOf,
  MIRROR_PATH,
  PROFILE,
  readFixtureDocument,
  replacing,
  withHome,
  withSteps,
  writeInto,
  writeRollout,
} from "../harness/fixtures.ts";
import {
  FRESH_THREAD,
  firstText,
  fresh,
  inputOf,
  isUuid,
  keptRollout,
  metadataOf,
  PLACEMENT,
  PROFILE_LITE,
  RECORDED,
  texts,
  withPlacement,
  worldStatePath,
} from "./helpers.ts";

const ATIF_FIXTURES = resolve(import.meta.dir, "../../../fixtures/atif");

const BASE_TEXT = "You are an example coding agent.";
// Codex derives the base item's id as the v5 UUID of the text under the v5 UUID of the thread id in the OID
// namespace (codex-rs/thread-context-ids); these are that derivation for the fixture's thread and four texts.
const TEXT_TURN_BASE_ID = "msg_3e29260e-b628-5356-a4ee-973587b44ab1";
const EDITED_BASE_ID = "msg_7e16a954-667f-5f59-beba-1542e86daee9";
const STEPPED_BASE_ID = "msg_9eeb2081-3bfd-5b3c-bb11-5e4c97bc9120";
const LIVE_BASE_ID = "msg_52d62243-51ec-595d-b2f1-85919ae84786";
const LITE_BASE_TEXT = "You are an example lite agent.";
// A legacy window's prefix ids under the fresh thread (`id_by_content` in codex-rs/thread-context-ids): the v5
// UUID of the tools declaration's JSON, and of the base text, each under the v5 UUID of the thread id in the OID
// namespace.
const LEGACY_TOOLS_ID = "at_b7fbac3c-5c61-567d-98b0-09549110f684";
const LEGACY_BASE_ID = "msg_ec00e1ff-5b98-5846-8c25-09ccc0de4bbe";
const TOOLS_BLOCK =
  "<tools>\nDeferred tool namespaces:\n- goals: Tools in the goals namespace.\n- message_user: Ask the user questions.\n</tools>";
const SKILLS_INTRO =
  "A skill is a set of local instructions to follow that is stored in a `SKILL.md` file. Below is the list of skills that can be used. Each entry includes a name and a short path that can be expanded into an absolute path using the skill roots table.";

// The update Codex's selected-environment skills section draws where it has nothing to list (`NO_EXECUTOR_SKILLS_BODY`).
const SKILLS_UPDATE =
  "<skills_instructions>\n## Skills update\nNo selected-environment skills are currently available.\n</skills_instructions>";
const GREET_LISTING =
  "<skills_instructions>\n## Skills\n### Skill roots\n- `r0` = `/home/example/project/.agents/skills`\n### Available skills\n- greet: (file: r0/greet/SKILL.md)\n</skills_instructions>";
const GREET_SKILL = "---\nname: greet\ndescription: Greets the person by name.\n---\nSay hello.\n";

/** A text part the harness put in, marked with its block's kind as the reader marks one. */
function injected(text: string, kind: InjectedKind): ContentPart {
  return {
    type: "text",
    text,
    extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { injected: { kind } } },
  };
}

/** A history opening on a stored skills listing: the harness's developer step, a question, an answer. */
function listingHistory(): Step[] {
  return [
    {
      source: "system",
      content: [
        injected(GREET_LISTING, "skills_instructions"),
        injected(
          "<permissions instructions>\nApproval policy is currently never.\n</permissions instructions>",
          "permissions_instructions",
        ),
      ],
    },
    { source: "user", content: [{ type: "text", text: "Say hello." }] },
    { source: "agent", content: [{ type: "text", text: "Hello from the model." }] },
  ];
}

function heads(request: ReturnType<typeof deriveRequest>): string[] {
  return inputOf(request).map((item) => firstText(item)?.slice(0, 20) ?? "");
}

/** The document as the writer takes it with no step: a rollout with no turn context carries no model, so the walk refuses one named. */
function stepless(document: SessionDocument): SessionDocument {
  return { ...document, trajectory: withoutFields(document.trajectory, ["agent.model"]) };
}

// Codex keeps a stored window id only when it is a UUIDv7 (`ContextWindowId::validated` in
// rollout_reconstruction.rs) and mints one otherwise (measured: under a v4 header id the live turn carried a
// fresh v7, GAPS `lineage`): a derivation sending the stored v4 literal differed from the live request there.
test("the context window id is the header's when it is a UUIDv7 and a fresh UUIDv7 when the stored one is not", async () => {
  const stored = await readFixtureDocument("second-turn.jsonl");
  const kept = keptRecordIndex(stored.trajectory);
  const at = [
    "extensions",
    kept,
    "extension",
    "data",
    "rollout",
    "meta",
    "payload",
    "context_window",
    "window_id",
  ];
  // The live turn's metadata string carries the key (0.180.0's `x-codex-turn-metadata`), which the hand
  // profile's request does not spell: the derive replaces the keys the live string names.
  const live = PROFILE.request.turn.body.client_metadata as JsonObject;
  const profile: Profile = {
    ...PROFILE,
    request: {
      ...PROFILE.request,
      turn: {
        ...PROFILE.request.turn,
        body: {
          ...PROFILE.request.turn.body,
          client_metadata: {
            ...live,
            "x-codex-turn-metadata": JSON.stringify({
              context_window_id: "00000000-0000-7000-8000-00000000ffff",
            }),
          },
        },
      },
    },
  };
  const windowOf = (document: SessionDocument) => {
    const request = deriveRequest(
      document,
      profile,
      { type: "user", text: "x" },
      PLACEMENT,
      RECORDED,
    );
    const turnMetadata = JSON.parse(
      String(metadataOf(request)["x-codex-turn-metadata"]),
    ) as JsonObject;

    return String(turnMetadata.context_window_id);
  };

  const minted = windowOf(stored);
  expect(version(minted)).toBe(7);
  expect(minted).not.toBe("00000000-0000-4000-8000-0000000000a4");
  expect(windowOf(planted(stored, at, "00000000-0000-7000-8000-0000000000a4"))).toBe(
    "00000000-0000-7000-8000-0000000000a4",
  );
  // Codex reads the version nibble alone (`get_version_num`), never the variant bits, and refuses nothing: a
  // version-7 id with a zero variant is kept, a version-1 or version-9 id is minted over; a check through uuid's
  // RFC validation threw on all three.
  expect(windowOf(planted(stored, at, "00000000-0000-7000-0000-000000000001"))).toBe(
    "00000000-0000-7000-0000-000000000001",
  );
  for (const stored_ of [
    "11111111-1111-1111-1111-111111111111",
    "00000000-0000-9000-8000-000000000001",
  ]) {
    const fresh = windowOf(planted(stored, at, stored_));
    expect(fresh).not.toBe(stored_);
    expect(version(fresh)).toBe(7);
  }
});

test("a user turn at the recorded world: the base item under Codex's derived id, the stored items without passthrough, no injected item, then the turn's item with a fresh id", async () => {
  const document = await readFixtureDocument("text-turn.jsonl");
  const request = deriveRequest(
    document,
    PROFILE,
    { type: "user", text: "Second turn." },
    PLACEMENT,
    RECORDED,
  );
  const input = inputOf(request);

  expect(request.model).toBe("example-model");
  expect(request.system).toBeUndefined();
  expect(request.tools).toHaveLength(2);
  expect(input).toHaveLength(6);
  expect(input[0]).toEqual({
    type: "message",
    id: TEXT_TURN_BASE_ID,
    role: "developer",
    content: [{ type: "input_text", text: "You are an example coding agent." }],
  });
  expect(input.slice(1, 5).map((item) => Object.keys(item).sort())).toEqual([
    ["content", "id", "role", "type"],
    ["content", "id", "role", "type"],
    ["content", "id", "role", "type"],
    ["content", "id", "role", "status", "type"],
  ]);
  expect(input[3]).toMatchObject({
    id: "msg_user_2",
    content: [{ type: "input_text", text: "Say hello." }],
  });
  expect(input[5]).toMatchObject({
    type: "message",
    role: "user",
    content: [{ type: "input_text", text: "Second turn." }],
  });
  expect(isUuid(input[5]?.id, 7, "msg_")).toBe(true);
  // The head names the thread as the body's client metadata does (measured on 0.179.0): the thread id under three
  // names, the window key spelled as the body spells it, the rest as the probe sent them.
  const metadata = (request.params.extras?.client_metadata ?? {}) as JsonObject;
  expect(request.query).toBe("");
  expect(request.headers).toEqual({
    ...PROFILE.request.turn.headers,
    "session-id": "00000000-0000-4000-8000-000000000001",
    "thread-id": "00000000-0000-4000-8000-000000000001",
    "x-client-request-id": "00000000-0000-4000-8000-000000000001",
    "x-codex-window-id": String(metadata["x-codex-window-id"]),
    "x-codex-turn-metadata": String(metadata["x-codex-turn-metadata"]),
  });
  expect(request.params.extras).toMatchObject({
    prompt_cache_key: "00000000-0000-4000-8000-000000000001",
    parallel_tool_calls: true,
    client_metadata: {
      thread_id: "00000000-0000-4000-8000-000000000001",
      session_id: "00000000-0000-4000-8000-000000000001",
      originator: "codex_exec",
    },
  });
  expect(validate(String(metadataOf(request)["x-codex-installation-id"]))).toBe(true);
  // The base item is the block Codex rebuilds, each stored item its step in file order, the turn item the turn;
  // the blocks a stored harness item holds name their kinds, as a fresh item's do, and a person's text none.
  expect(request.messages?.map((message) => message.origin)).toEqual([
    { from: "injected", kind: "base_instructions" },
    { from: "step", step: 1 },
    { from: "step", step: 2 },
    { from: "step", step: 3 },
    { from: "step", step: 4 },
    { from: "turn" },
  ]);
  expect(request.messages?.map((message) => message.parts.map((part) => part.origin))).toEqual([
    [undefined],
    [
      { from: "injected", kind: "skills_instructions" },
      { from: "injected", kind: "permissions_instructions" },
    ],
    [
      { from: "injected", kind: "agents_md" },
      { from: "injected", kind: "environment_context" },
    ],
    [undefined],
    [undefined],
    [undefined],
  ]);
});

// Codex spells the turn metadata string through its ASCII serializer (`to_ascii_json_string`,
// utils/string/src/json.rs), in the body's client metadata and in the header alike: a model name outside ASCII is
// escaped as UTF-16 units in both, where JSON.stringify would carry the character raw.
test("a model name outside ASCII is \\u-escaped in the turn metadata string, in the body and in its header alike", () => {
  const model = "mod\u00e8le";
  const request = deriveRequest(fresh(), PROFILE, { type: "user", text: "x" }, PLACEMENT, {
    ...RECORDED,
    model,
  });
  const spelled = String(metadataOf(request)["x-codex-turn-metadata"]);

  expect(spelled).toContain('"model":"mod\\u00e8le"');
  expect(request.headers["x-codex-turn-metadata"]).toBe(spelled);
  expect((JSON.parse(spelled) as JsonObject).model).toBe(model);
});

test("a request read off the wire with a custom tool call is placed by the call id its opaque items carry: the call and its output name the action, the reasoning and the reply their steps", async () => {
  const document = await readFixtureDocument("reasoning-and-custom-tool.jsonl");
  const root = rootTrajectory(document.trajectory);
  const derived = deriveRequest(
    document,
    PROFILE,
    { type: "user", text: "Next." },
    PLACEMENT,
    RECORDED,
  );
  const kinds = (derived.messages ?? []).map((message) =>
    message.parts
      .map((part) => (part.type === "opaque" ? String(part.body.type) : part.type))
      .join("+"),
  );

  const placed = alignRequest(withoutOrigins(derived), root).messages;

  expect(kinds.slice(4, 8)).toEqual([
    "reasoning",
    "custom_tool_call",
    "custom_tool_call_output",
    "text",
  ]);
  expect(placed.slice(4, 8)).toEqual([
    { from: "step", step: 4 },
    { from: "action", step: 4, action: "call_1" },
    { from: "action", step: 4, action: "call_1" },
    { from: "step", step: 5 },
  ]);
});

test("a request read off the wire after a compaction: the retained items before the summary take their own steps once the compaction names what it replaced, the summary the compaction's, and the rest the steps after it", async () => {
  const read_ = await readFixtureDocument("compaction.jsonl");
  // The reader keeps no range on the compaction step; this is the range the rollout's replacement history
  // implies (the first reply alone replaced), as ATIF spells it. A base step stands first so the order-based
  // map, which knows no origins, has a step for the base item Codex rebuilds (the read rollout holds none).
  const document = withSteps(read_, (steps) => [
    baseStep(BASE_TEXT),
    ...steps.map((step) =>
      step.compaction === undefined
        ? step
        : { ...step, compaction: { ...step.compaction, step_id_start: 5, step_id_end: 5 } },
    ),
  ]);
  const root = rootTrajectory(document.trajectory);
  const derived = deriveRequest(
    document,
    PROFILE,
    { type: "user", text: "Third question." },
    PLACEMENT,
    RECORDED,
  );

  const placed = alignRequest(withoutOrigins(derived), root).messages;

  expect(placed.slice(0, 7)).toEqual([
    { from: "step", step: 1 },
    { from: "step", step: 2 },
    { from: "step", step: 3 },
    { from: "step", step: 4 },
    { from: "step", step: 6 },
    { from: "step", step: 7 },
    { from: "step", step: 8 },
  ]);
  expect(placed.slice(7)).toEqual([undefined, undefined, undefined]);
});

test("a request read off the wire that sends one agent step as several items is placed as one run: the step's text, empty, and text items name it, and the next step's lone empty item joins the run, no boundary telling the two steps apart", async () => {
  const document = await readFixtureDocument("two-messages.jsonl");
  const root = rootTrajectory(document.trajectory);
  const derived = deriveRequest(
    document,
    PROFILE,
    { type: "user", text: "Next." },
    PLACEMENT,
    RECORDED,
  );

  const placed = alignRequest(withoutOrigins(derived), root).messages;

  expect(derived.messages?.slice(2, 6).map((message) => message.origin)).toEqual([
    { from: "step", step: 2 },
    { from: "step", step: 2 },
    { from: "step", step: 2 },
    { from: "step", step: 3 },
  ]);
  expect(placed.slice(2, 6)).toEqual([
    { from: "step", step: 2 },
    { from: "step", step: 2 },
    { from: "step", step: 2 },
    { from: "step", step: 2 },
  ]);
});

// A stored message holding a block the harness put in beside an ordinary text: the block keeps its kind on its own
// part, the text takes the step, whatever the step's source and whether a compaction has retained the message.
const MIXED_CONTENT = [
  { type: "text", text: "<environment_context>\n</environment_context>" },
  { type: "text", text: "Hello" },
] as const;
const MIXED_REPLY: Step = { source: "agent", content: [{ type: "text", text: "Hi." }] };
const MIXED_COMPACTION: Step = { source: "system", compaction: { summary: "They said hello." } };

test.each([
  ["a user step", [{ source: "user", content: [...MIXED_CONTENT] } as Step, MIXED_REPLY]],
  ["a system step", [{ source: "system", content: [...MIXED_CONTENT] } as Step, MIXED_REPLY]],
  [
    "a user step retained across a compaction",
    [{ source: "user", content: [...MIXED_CONTENT] } as Step, MIXED_REPLY, MIXED_COMPACTION],
  ],
])(
  "a stored message of %s holding an injected block beside an ordinary text keeps the block's kind on its own part, the text taking the step",
  (_name, steps) => {
    const document = withSteps(fresh(), () => steps);
    const derived = deriveRequest(
      document,
      PROFILE,
      { type: "user", text: "Next." },
      PLACEMENT,
      RECORDED,
    );
    const messages = derived.messages ?? [];
    const index = messages.findIndex(
      (message) => message.origin?.from === "step" && message.origin.step === 1,
    );
    const alignment = alignRequest(derived, rootTrajectory(document.trajectory));

    expect(index).toBeGreaterThanOrEqual(0);
    expect(messages[index]?.parts.map((part) => part.origin)).toEqual([
      { from: "injected", kind: "environment_context" },
      undefined,
    ]);
    expect(alignment.messages[index]).toEqual({ from: "step", step: 1 });
    expect(alignment.parts[index]).toEqual([
      { from: "injected", kind: "environment_context" },
      undefined,
    ]);
  },
);

// The fixture's last token_count event counts 128 tokens of context; Codex compacts at the start of the resumed turn
// only once that count reaches config.toml's limit, else the turn runs plain under the compaction turn's text. The
// home is laid for its config.toml, which moves the system skills root: a compacting turn still carries no block,
// since the compaction runs before the context updates are recorded; the workspace stays the recorded one.
test("a compaction turn past the limit: the live compaction body with the prompt item as it is, no tools, no parallel calls", async () => {
  const document = await readFixtureDocument("text-turn.jsonl");
  await withPlacement({ "home/config.toml": "model_auto_compact_token_limit = 128\n" }, (laid) => {
    const placement = { ...PLACEMENT, home: laid.home };
    const request = deriveRequest(document, PROFILE, { type: "compact" }, placement, RECORDED);
    const input = inputOf(request);

    expect(input).toHaveLength(6);
    expect(input.at(-1)).toEqual({
      type: "message",
      role: "user",
      content: [{ type: "input_text", text: PROFILE.wrapping.compaction_prompt }],
    });
    expect(request.tools).toEqual([]);
    expect(request.params.extras).toMatchObject({ parallel_tool_calls: false });
  });
});

// The fixture's count is 128 and the compact turn's own text, `Continue.`, counts three tokens toward the limit.
test("a compaction turn under the limit runs plain: the turn body with the tools, parallel calls, and the compaction turn's text under a fresh id", async () => {
  const document = await readFixtureDocument("text-turn.jsonl");
  await withPlacement({ "home/config.toml": "model_auto_compact_token_limit = 132\n" }, (laid) => {
    const placement = { ...PLACEMENT, home: laid.home };
    const request = deriveRequest(document, PROFILE, { type: "compact" }, placement, RECORDED);
    const input = inputOf(request);

    expect(input.at(-1)).toMatchObject({
      type: "message",
      role: "user",
      content: [{ type: "input_text", text: "Continue." }],
    });
    expect(isUuid(input.at(-1)?.id, 7, "msg_")).toBe(true);
    expect(request.tools).toHaveLength(2);
    expect(request.params.extras).toMatchObject({ parallel_tool_calls: true });
  });
});

// A trajectory from elsewhere writes its last response's count into the token_count event Codex reads on resume,
// so that count decides the compact turn on both sides.
test("a fresh last response decides the compact turn by its own count: the compaction body past the limit, the plain turn under it", async () => {
  const exchange = (input: number): SessionDocument =>
    withSteps(fresh(), () => [
      { source: "user", content: [{ type: "text", text: "Hi." }] },
      {
        source: "agent",
        content: [{ type: "text", text: "Hello." }],
        metrics: { input_tokens: input, output_tokens: 40 },
      },
    ]);
  await withPlacement(
    { "home/config.toml": "model_auto_compact_token_limit = 20000\n" },
    (laid) => {
      const placement = { ...PLACEMENT, home: laid.home };
      const over = deriveRequest(
        exchange(95000),
        PROFILE,
        { type: "compact" },
        placement,
        RECORDED,
      );
      const under = deriveRequest(exchange(100), PROFILE, { type: "compact" }, placement, RECORDED);

      expect(over.tools).toEqual([]);
      expect(firstText(inputOf(over).at(-1))).toBe(PROFILE.wrapping.compaction_prompt);
      expect(under.tools).toHaveLength(2);
      expect(firstText(inputOf(under).at(-1))).toBe("Continue.");
    },
  );
});

// A home with no config.toml has run Codex only under the launcher, whose config sets the limit a live run compacts
// at, so a compact turn there is judged at that limit, the fixture's 128 counted tokens under it; a config.toml the
// home holds without the key leaves the limit to nine tenths of the catalog window the profile's exemplar names.
test("a compaction turn in a home with no config.toml is judged at the launcher's limit: the plain turn under it", async () => {
  const document = await readFixtureDocument("text-turn.jsonl");
  const request = deriveRequest(document, PROFILE, { type: "compact" }, PLACEMENT, RECORDED);

  expect(firstText(inputOf(request).at(-1))).toBe("Continue.");
  expect(request.tools).toHaveLength(2);
});

test("a compaction turn in a home whose config.toml sets no limit is judged at nine tenths of the catalog window the profile's exemplar names: the plain turn under it", async () => {
  const document = await readFixtureDocument("text-turn.jsonl");
  await withPlacement({ "home/config.toml": 'model = "example"\n' }, (laid) => {
    const placement = { ...PLACEMENT, home: laid.home };
    const request = deriveRequest(document, PROFILE, { type: "compact" }, placement, RECORDED);

    expect(firstText(inputOf(request).at(-1))).toBe("Continue.");
    expect(request.tools).toHaveLength(2);
  });
});

// The home's config.toml is the user's own TOML, not the launcher's layout; the fixture's last count is 128.
test("config.toml is read as TOML: an indented, underscored count with an inline comment is the limit, a key under a table is not, zero compacts every turn, a value that is no integer and a file that is not TOML are refused by name", async () => {
  const document = await readFixtureDocument("text-turn.jsonl");
  const compact = (home: string) =>
    deriveRequest(document, PROFILE, { type: "compact" }, { ...PLACEMENT, home }, RECORDED);
  const cases: [string, (home: string) => void][] = [
    [
      '# by hand\n  model_auto_compact_token_limit = 1_28 # the count\n\n[model_providers.verbatim]\nname = "verbatim"\nbase_url = "http://127.0.0.1:43121/v1"\nenv_key = "OPENAI_API_KEY"\nwire_api = "responses"\n',
      (home) => expect(compact(home).tools).toEqual([]),
    ],
    [
      "[tui]\nmodel_auto_compact_token_limit = 1\n",
      (home) => expect(firstText(inputOf(compact(home)).at(-1))).toBe("Continue."),
    ],
    [
      'model_auto_compact_token_limit = "many"\n',
      (home) => expect(() => compact(home)).toThrow("Codex reads an integer there"),
    ],
    [
      // Zero loads, and the count compares inclusively: every turn compacts.
      "model_auto_compact_token_limit = 0\n",
      (home) => expect(compact(home).tools).toEqual([]),
    ],
    [
      'model_auto_compact_token_limit =\napi_key = "sk-private-value"\n',
      (home) => {
        let thrown = "";
        try {
          compact(home);
        } catch (error) {
          thrown = messageOf(error);
        }
        expect(thrown).toMatch(/config\.toml:\d+:\d+ is not TOML$/);
        expect(thrown).not.toContain("sk-private-value");
      },
    ],
  ];
  for (const [config, check] of cases) {
    await withPlacement({ "home/config.toml": config }, (laid) => check(laid.home));
  }
});

// The sandbox lays what the list names, so a file config.toml named relative to itself was absent there, and Codex
// stopped on it before any turn (measured in the fence). A home with no config.toml, or one naming an absolute
// file, which both sides read where it stands, lists the fixed paths alone; a name that walks above its root by its
// text, or a directory (which the layout would otherwise copy whole), refuses before any layout.
test("placementPaths lists the fixed home paths, then the compaction prompt file config.toml names under the harness home or, after a ~, the OS home; no key or an absolute one adds nothing; one above its root or a directory refuses", async () => {
  const listed = (config: string | undefined, files: Record<string, string> = {}) =>
    withPlacement(config === undefined ? files : { ...files, "home/config.toml": config }, (laid) =>
      placementPaths(laid),
    );
  const control = await listed(undefined);

  expect(control).toContainEqual({ root: "home", path: "config.toml" });
  expect(await listed('experimental_compact_prompt_file = "/home/example/compact.md"\n')).toEqual(
    control,
  );
  expect(await listed('experimental_compact_prompt_file = "./prompts/../compact.md"\n')).toEqual([
    ...control,
    { root: "home", path: "compact.md" },
  ]);
  expect(await listed('experimental_compact_prompt_file = "~/prompts/compact.md"\n')).toEqual([
    ...control,
    { root: "osHome", path: "prompts/compact.md" },
  ]);
  expect(await listed('experimental_compact_prompt_file = "compact.md\\\\"\n')).toEqual([
    ...control,
    { root: "home", path: "compact.md\\" },
  ]);
  await expect(listed('experimental_compact_prompt_file = "../home/compact.md"\n')).rejects.toThrow(
    "a path Codex resolves against",
  );
  await expect(
    listed('experimental_compact_prompt_file = "sessions"\n', { "home/sessions/old.jsonl": "{}" }),
  ).rejects.toThrow("a directory; Codex reads a file there and stops before any turn");
});

test("a trajectory no Codex session wrote gets every block Codex injects at the turn: one developer item with the skills and permissions blocks, one user item with the environment block, between the history and the turn", () => {
  const request = deriveRequest(
    fresh(),
    PROFILE,
    { type: "user", text: "Hi." },
    PLACEMENT,
    RECORDED,
  );
  const input = inputOf(request);

  expect(input).toHaveLength(4);
  expect(input[0]).toMatchObject({
    role: "developer",
    id: "msg_587033a6-95cc-5357-8330-92e48c5bbf1c",
    content: [{ type: "input_text", text: "You are an example coding agent." }],
  });
  expect(input[1]?.role).toBe("developer");
  expect(texts(input[1])).toEqual([
    [
      "<skills_instructions>",
      "## Skills",
      SKILLS_INTRO,
      "### Skill roots",
      "- `r0` = `/home/example/.codex/skills/.system`",
      "### Available skills",
      "- skill-creator: (file: r0/skill-creator/SKILL.md)",
      "</skills_instructions>",
    ].join("\n"),
    [
      "<permissions instructions>",
      "Filesystem sandboxing defines which files can be read or written. `sandbox_mode` is `danger-full-access`: No filesystem sandboxing - all commands are permitted. Network access is enabled.",
      "Approval policy is currently never.",
      "</permissions instructions>",
    ].join("\n"),
  ]);
  expect(input[2]?.role).toBe("user");
  expect(texts(input[2]).map((text) => text.slice(0, 21))).toEqual(["<environment_context>"]);
  expect(texts(input[2])[0]).toContain("<current_date>2026-03-04</current_date>");
  expect(input.slice(1, 3).map((item) => isUuid(item.id, 7, "msg_"))).toEqual([true, true]);
  expect(firstText(input[3])).toBe("Hi.");
  expect(request.params.extras).toMatchObject({
    prompt_cache_key: FRESH_THREAD,
    client_metadata: { thread_id: FRESH_THREAD, session_id: FRESH_THREAD },
  });
});

// Codex's selected-environment skills section (`executor_skills_world_state_section`, `ext/skills/src/world_state.rs`)
// lists nothing in the local CLI. With no stored `skills` section, its legacy matcher reads a developer
// `<skills_instructions>` text in the history as a listing it can no longer compare and draws the update
// (`render_history_diff`); a stored section without a body under included instructions, a history without such a
// text, and a window opened anew (the full render compares nothing) draw none. The extension sections render
// after the deferred namespaces, so the update follows that block, after the environment where that stands in its
// place. Measured on a fresh thread `to` wrote: the update was the live body's one difference, the listed skill's
// file absent from the placement and present alike, so the placement plays no part.
test("a skills listing in the history with no stored skills section draws the no-selected-skills update after the namespaces, whatever the placement holds; no listing, a standing stored section, or a window opened anew draws none", async () => {
  const items = (document: SessionDocument, profile: Profile, placement = PLACEMENT) =>
    inputOf(deriveRequest(document, profile, { type: "user", text: "Go on." }, placement, RECORDED))
      .map((item) => [
        item.role,
        ...texts(item).map((text) => text.split("\n").slice(0, 2).join(" ")),
      ])
      .filter(([role]) => role !== "assistant");
  const listed = withSteps(fresh(), listingHistory);

  // The environment stands in its section's place on a turn that loads no AGENTS.md text, between the
  // permissions and the deferred namespaces, so the update is an item of its own on the plain route and joins the
  // namespaces block on the lite one.
  expect(items(listed, PROFILE).slice(-5)).toEqual([
    ["user", "Say hello."],
    [
      "developer",
      "<skills_instructions> ## Skills",
      "<permissions instructions> Filesystem sandboxing defines which files can be read or written. `sandbox_mode` is `danger-full-access`: No filesystem sandboxing - all commands are permitted. Network access is enabled.",
    ],
    ["user", "<environment_context>   <cwd>/home/example/project</cwd>"],
    ["developer", "<skills_instructions> ## Skills update"],
    ["user", "Go on."],
  ]);
  expect(items(listed, PROFILE_LITE).slice(-3)).toEqual([
    ["user", "<environment_context>   <cwd>/home/example/project</cwd>"],
    ["developer", "<tools> Deferred tool namespaces:", "<skills_instructions> ## Skills update"],
    ["user", "Go on."],
  ]);
  const plain = deriveRequest(
    listed,
    PROFILE,
    { type: "user", text: "Go on." },
    PLACEMENT,
    RECORDED,
  );
  const update = inputOf(plain).at(-2);
  expect(texts(update)).toEqual([SKILLS_UPDATE]);
  expect(plain.messages?.at(-2)?.origin).toEqual({ from: "injected", kind: "selected_skills" });
  expect(plain.messages?.at(-2)?.parts.map((part) => part.origin)).toEqual([
    { from: "injected", kind: "selected_skills" },
  ]);

  // The listed skill's file in the placement lists it again and changes nothing of the update.
  await withPlacement({ "home/skills/greet/SKILL.md": GREET_SKILL }, (laid) => {
    const laidItems = items(listed, PROFILE, laid);

    expect(laidItems.at(-4)?.[1]).toBe("<skills_instructions> ## Skills");
    expect(
      texts(
        inputOf(
          deriveRequest(listed, PROFILE, { type: "user", text: "Go on." }, laid, RECORDED),
        ).at(-4),
      )[0],
    ).toContain("- greet: (file: r0/greet/SKILL.md)");
    expect(laidItems.at(-2)).toEqual(["developer", "<skills_instructions> ## Skills update"]);
  });

  // No skills text in the history: nothing to read as a listing.
  const unlisted = withSteps(fresh(), () => listingHistory().slice(1));
  expect(
    items(unlisted, PROFILE).some((item) =>
      item.includes("<skills_instructions> ## Skills update"),
    ),
  ).toBe(false);

  // A stored section standing without a body; the same section with its instructions off, or a body, or gone.
  const document = await readFixtureDocument("text-turn.jsonl");
  const section = [...worldStatePath(document, true), "skills"];
  const drawn = (edited: SessionDocument) =>
    items(edited, PROFILE).some((item) => item.includes("<skills_instructions> ## Skills update"));
  expect(drawn(planted(document, section, { includeInstructions: true }))).toBe(false);
  expect(drawn(planted(document, section, { body: null, includeInstructions: true }))).toBe(false);
  expect(drawn(planted(document, section, { includeInstructions: false }))).toBe(true);
  expect(
    drawn(planted(document, section, { body: "listed elsewhere", includeInstructions: true })),
  ).toBe(true);
  expect(drawn(without(document, section))).toBe(true);

  // A history of a listing and an answer, no user turn: no turn reference, so the window opens anew.
  const opened = withSteps(fresh(), () => [
    listingHistory()[0] as Step,
    listingHistory()[2] as Step,
  ]);
  expect(
    items(opened, PROFILE_LITE).some((item) =>
      item.includes("<skills_instructions> ## Skills update"),
    ),
  ).toBe(false);
});

// Codex restores the capability roots a session_meta names (`get_selected_capability_roots`, `history/src/lib.rs`)
// and discovers skills under them (`ext/skills/src/provider/executor.rs`), which can change the selected-environment
// skills catalog it renders where the derivation renders the update, so a thread naming any refuses by name; none,
// or an empty list, derives.
test("a session_meta naming selected capability roots refuses by name; an empty list derives", async () => {
  const document = await readFixtureDocument("text-turn.jsonl");
  const rootsPath = [...keptRollout(document).path, "meta", "payload", "selected_capability_roots"];
  const root = {
    id: "example-root",
    location: { type: "environment", environmentId: "local", path: "/home/example/selected" },
  };
  const derive = (edited: SessionDocument) =>
    deriveRequest(edited, PROFILE, { type: "user", text: "x" }, PLACEMENT, RECORDED);

  expect(() => derive(planted(document, rootsPath, [root]))).toThrow(
    "session_meta.selected_capability_roots names 1 root(s), which can change the selected-environment skills catalog Codex renders where the derivation renders the update; no fenced run measured one, so use --live",
  );
  expect(() => derive(planted(document, rootsPath, [root, root]))).toThrow("names 2 root(s)");
  expect(inputOf(derive(planted(document, rootsPath, [])))).toHaveLength(6);
});

test("a moved home re-injects the skills block alone, a moved workspace and another day the environment block alone", async () => {
  const document = await readFixtureDocument("text-turn.jsonl");
  const derive = (placement: Placement, profile: Profile = PROFILE) =>
    inputOf(deriveRequest(document, profile, { type: "user", text: "x" }, placement, RECORDED));
  const injected = (input: JsonObject[]) =>
    input.slice(5, -1).map((item) => [item.role, ...texts(item).map((text) => text.slice(0, 21))]);

  expect(injected(derive({ ...PLACEMENT, home: "/elsewhere/.codex" }))).toEqual([
    ["developer", "<skills_instructions>"],
  ]);
  expect(derive({ ...PLACEMENT, home: "/elsewhere/.codex" })[5]).toMatchObject({
    content: [{ text: expect.stringContaining("- `r0` = `/elsewhere/.codex/skills/.system`") }],
  });
  // The module hands the derivation a profile filled for the placement; the fixture stands in for that fill.
  const elsewhere = JSON.parse(
    JSON.stringify(PROFILE).replaceAll("/home/example/project", "/elsewhere"),
  ) as Profile;
  expect(
    injected(derive({ ...PLACEMENT, workspace: "/elsewhere", tree: "/elsewhere" }, elsewhere)),
  ).toEqual([["user", "<environment_context>"]]);
  expect(
    derive({ ...PLACEMENT, workspace: "/elsewhere", tree: "/elsewhere" }, elsewhere)[5],
  ).toMatchObject({
    content: [{ text: expect.stringContaining("<cwd>/elsewhere</cwd>") }],
  });

  const tomorrow = JSON.parse(
    JSON.stringify(PROFILE).replaceAll("<current_date>2026-03-04", "<current_date>2026-03-05"),
  ) as Profile;
  expect(injected(derive(PLACEMENT, tomorrow))).toEqual([["user", "<environment_context>"]]);
  expect(derive(PLACEMENT, tomorrow)[5]).toMatchObject({
    content: [{ text: expect.stringContaining("<current_date>2026-03-05</current_date>") }],
  });
});

// Measured on a session moved to another workspace with its AGENTS.md left behind: the removal notice opened the
// injected items, the developer item followed, and the environment block came in a user item of its own. Both are
// mergeable fragments under the user role (`agents_md.rs`, `environment.rs`), so with no developer block between
// them (the skills roots unchanged) they share one item (`merge_world_state_updates`), which no probe measured.
test("a stored AGENTS.md text gone from the disk is announced first, and a moved environment follows it in the same user item when no developer block comes between", async () => {
  const document = await readFixtureDocument("text-turn.jsonl");
  const [record] = document.trajectory.extensions;
  if (record === undefined) throw new Error("the fixture keeps no record");

  const rollout = (
    record.extension.data as { rollout: { lines: { type: string; payload: JsonObject }[] } }
  ).rollout;
  const world = rollout.lines.find((line) => line.type === "world_state");
  if (world === undefined) throw new Error("the fixture keeps no world state");

  (world.payload.state as Record<string, unknown>).agents_md = {
    text: "Be brief.",
    directory: PLACEMENT.workspace,
  };
  const elsewhere = JSON.parse(
    JSON.stringify(PROFILE).replaceAll("/home/example/project", "/elsewhere"),
  ) as Profile;
  const input = inputOf(
    deriveRequest(
      document,
      elsewhere,
      { type: "user", text: "x" },
      { ...PLACEMENT, workspace: "/elsewhere", tree: "/elsewhere" },
      RECORDED,
    ),
  );

  expect(
    input
      .slice(5, -1)
      .map((item) => [item.role, ...texts(item).map((text) => text.split("\n")[0])]),
  ).toEqual([["user", "# AGENTS.md instructions", "<environment_context>"]]);
  expect(texts(input[5])[0]).toContain(
    "The previously provided AGENTS.md instructions no longer apply.",
  );
});

// Measured on the binary with HOME and CODEX_HOME apart: the `.agents/skills` host root is HOME's, and a skill
// under CODEX_HOME's `.agents/skills` is never listed; the one-home placement scanned exactly that directory.
test("a real placement: the `.agents/skills` root and its skill come from the OS home, not the harness home's decoy; the home's own skills, AGENTS.md, and installation id from the harness home", async () => {
  await withPlacement(
    {
      "os-home/.agents/skills/tide/SKILL.md": "---\nname: tide\ndescription: Turns.\n---\n",
      "home/.agents/skills/decoy/SKILL.md": "---\nname: decoy\ndescription: Never listed.\n---\n",
      "home/skills/mine/SKILL.md": "---\nname: mine\ndescription: A user skill.\n---\n",
      "home/skills/.system/skill-creator/SKILL.md":
        "---\nname: skill-creator\ndescription: Create a skill.\n---\n",
      "home/AGENTS.md": "# Home\n\nBe brief.\n",
      "home/installation_id": "00000000-0000-4000-8000-0000000000bb",
      "os-home/AGENTS.md": "# Never read\n",
      "workspace/.agents/skills/greet/SKILL.md": "---\nname: greet\ndescription: Greets.\n---\n",
    },
    (placement) => {
      const request = deriveRequest(fresh(), PROFILE, { type: "user", text: "Hi." }, placement, {});
      const [, developer, user] = inputOf(request);

      expect(texts(developer)[0]).toBe(
        [
          "<skills_instructions>",
          "## Skills",
          SKILLS_INTRO,
          "### Skill roots",
          `- \`r0\` = \`${placement.home}/skills\``,
          `- \`r1\` = \`${placement.osHome}/.agents/skills\``,
          `- \`r2\` = \`${placement.home}/skills/.system\``,
          `- \`r3\` = \`${placement.workspace}/.agents/skills\``,
          "### Available skills",
          "- skill-creator: (file: r2/skill-creator/SKILL.md)",
          "- greet: (file: r3/greet/SKILL.md)",
          "- mine: (file: r0/mine/SKILL.md)",
          "- tide: (file: r1/tide/SKILL.md)",
          "</skills_instructions>",
        ].join("\n"),
      );
      expect(texts(developer)[0]).not.toContain("decoy");
      expect(texts(user)[0]).toBe(
        "# AGENTS.md instructions\n\n<INSTRUCTIONS>\n# Home\n\nBe brief.\n</INSTRUCTIONS>",
      );
      expect(metadataOf(request)).toMatchObject({
        "x-codex-installation-id": "00000000-0000-4000-8000-0000000000bb",
      });
    },
  );
});

test("the placement's files decide the listing (roots in Codex's order, entries by rank, a hidden skill left out), the AGENTS.md text (the home's trimmed before the project-doc marker), and the installation id", async () => {
  await withPlacement(
    {
      "home/AGENTS.md": "# Home\n\nBe brief.\n",
      "home/installation_id": "00000000-0000-4000-8000-0000000000aa",
      "home/skills/mine/SKILL.md": "---\nname: mine\ndescription: A user skill.\n---\n",
      "home/skills/.system/skill-creator/SKILL.md":
        "---\nname: skill-creator\ndescription: Create a skill.\n---\n",
      "home/skills/.system/review-agent/SKILL.md":
        "---\nname: review-agent\ndescription: Review a change.\n---\n",
      "home/skills/.system/review-agent/agents/openai.yaml":
        "policy:\n  allow_implicit_invocation: false\n",
      "workspace/AGENTS.md": "# Project\n\nAnswer in one line.\n",
      "workspace/.agents/skills/greet/SKILL.md": "---\nname: greet\ndescription: Greets.\n---\n",
      "workspace/.agents/skills/zz-dir/SKILL.md":
        "---\ndescription:   Named   by  its directory.\n---\n",
    },
    (placement) => {
      const request = deriveRequest(fresh(), PROFILE, { type: "user", text: "Hi." }, placement, {});
      const [, developer, user] = inputOf(request);

      expect(texts(developer)[0]).toBe(
        [
          "<skills_instructions>",
          "## Skills",
          SKILLS_INTRO,
          "### Skill roots",
          `- \`r0\` = \`${placement.home}/skills\``,
          `- \`r1\` = \`${placement.home}/skills/.system\``,
          `- \`r2\` = \`${placement.workspace}/.agents/skills\``,
          "### Available skills",
          "- skill-creator: (file: r1/skill-creator/SKILL.md)",
          "- greet: (file: r2/greet/SKILL.md)",
          "- zz-dir: (file: r2/zz-dir/SKILL.md)",
          "- mine: (file: r0/mine/SKILL.md)",
          "</skills_instructions>",
        ].join("\n"),
      );
      expect(texts(user)[0]).toBe(
        `# AGENTS.md instructions for ${placement.workspace}\n\n<INSTRUCTIONS>\n# Home\n\nBe brief.\n\n--- project-doc ---\n\n# Project\n\nAnswer in one line.\n\n</INSTRUCTIONS>`,
      );
      expect(texts(user)[1]?.startsWith("<environment_context>")).toBe(true);
      expect(metadataOf(request)).toMatchObject({
        "x-codex-installation-id": "00000000-0000-4000-8000-0000000000aa",
        "x-codex-window-id": `${FRESH_THREAD}:0`,
      });
      // Every item names what it renders: the base and the two injected items their kinds, each block its own,
      // the turn item the turn.
      expect(request.messages?.map((message) => message.origin)).toEqual([
        { from: "injected", kind: "base_instructions" },
        { from: "injected", kind: "skills_instructions, permissions_instructions" },
        { from: "injected", kind: "agents_md, environment_context" },
        { from: "turn" },
      ]);
      expect(
        request.messages?.[2]?.parts.map((part) =>
          part.type === "text" ? part.origin : part.type,
        ),
      ).toEqual([
        { from: "injected", kind: "agents_md" },
        { from: "injected", kind: "environment_context" },
      ]);
    },
  );
});

test("a SKILL.md is a skill as Codex's parser accepts it and where its walk finds it: no frontmatter or description is no skill, a `: ` scalar is repaired, a long name is refused, the walk reaches the sixth level and skips hidden ones", async () => {
  await withPlacement(
    {
      "workspace/.agents/skills/bare/SKILL.md": "# No frontmatter\n\nJust prose.\n",
      "workspace/.agents/skills/mute/SKILL.md": "---\nname: mute\n---\n",
      "workspace/.agents/skills/blank/SKILL.md": "---\nname: blank\ndescription:\n---\n",
      "workspace/.agents/skills/aws/SKILL.md":
        "---\nname: aws\ndescription: Build for AWS: ECS # the deploy path\n---\n",
      "workspace/.agents/skills/long/SKILL.md": `---\nname: ${"n".repeat(65)}\ndescription: Too long a name.\n---\n`,
      "workspace/.agents/skills/wide/SKILL.md": `---\nname: ${"\u{1F600}".repeat(33)}\ndescription: Sixty-six code units, thirty-three characters.\n---\n`,
      "workspace/.agents/skills/meta/SKILL.md":
        "---\nname: meta\ndescription: Listed.\nmetadata:\n  short-description: Short.\n---\n",
      "workspace/.agents/skills/scalar-meta/SKILL.md":
        "---\nname: scalar-meta\ndescription: Refused.\nmetadata: invalid\n---\n",
      "workspace/.agents/skills/null-meta/SKILL.md":
        "---\nname: null-meta\ndescription: Refused.\nmetadata:\n---\n",
      "workspace/.agents/skills/bools/SKILL.md":
        "---\nname: bools\ndescription: true\nmetadata:\n  short-description: 42\n---\n",
      "workspace/.agents/skills/plain/SKILL.md": "---\nname: plain\ndescription: Listed.\n---\n",
      // Codex reads a plain scalar's own text where YAML 1.2 would coerce it: 007 stays 007 (not 7) and 0x10 stays
      // 0x10 (not 16); a quoted scalar is its value.
      "workspace/.agents/skills/oo7/SKILL.md": "---\nname: 007\ndescription: 1.50\n---\n",
      "workspace/.agents/skills/hex/SKILL.md": "---\nname: 0x10\ndescription: true\n---\n",
      "workspace/.agents/skills/quoted/SKILL.md": '---\nname: "007"\ndescription: "yes"\n---\n',
      // An alias is followed to its anchor; one to no anchor, under any key, fails Codex's deserializer, so the
      // skill is refused.
      "workspace/.agents/skills/aliased/SKILL.md":
        "---\nname: &label aliased\ndescription: *label\n---\n",
      "workspace/.agents/skills/dangling/SKILL.md":
        "---\nname: *missing\ndescription: Refused.\n---\n",
      "workspace/.agents/skills/stray/SKILL.md":
        "---\nname: stray\ndescription: Refused too.\nextra: *missing\n---\n",
      // The walk: a SKILL.md at any level to the sixth below the root counts, named by its directory when the
      // frontmatter names none; the seventh level and a hidden directory are not entered.
      "workspace/.agents/skills/team/review/SKILL.md": "---\ndescription: Two levels down.\n---\n",
      "workspace/.agents/skills/a/b/c/d/e/f/SKILL.md": "---\ndescription: Six levels down.\n---\n",
      "workspace/.agents/skills/a/b/c/d/e/f/g/SKILL.md":
        "---\ndescription: Seven levels down.\n---\n",
      "workspace/.agents/skills/.disabled/SKILL.md":
        "---\nname: disabled\ndescription: Hidden.\n---\n",
      // Measured against the binary: a malformed interface file hides nothing; a SKILL.md directory is no skill.
      "workspace/.agents/skills/broken/SKILL.md":
        "---\nname: broken\ndescription: A malformed interface file.\n---\n",
      "workspace/.agents/skills/broken/agents/openai.yaml": "policy: [\n",
      "workspace/.agents/skills/dirskill/SKILL.md/keep": "",
    },
    (placement) => {
      const [, developer] = inputOf(
        deriveRequest(fresh(), PROFILE, { type: "user", text: "Hi." }, placement, {}),
      );
      const listed = texts(developer)[0]
        ?.split("\n")
        .filter((line) => line.startsWith("- ") && line.includes("(file: "));

      // The system root's entry first, then the project root's by name in byte order (the emoji name last), two
      // of one name by path.
      expect(listed).toEqual([
        "- skill-creator: (file: r0/skill-creator/SKILL.md)",
        "- 007: (file: r1/oo7/SKILL.md)",
        "- 007: (file: r1/quoted/SKILL.md)",
        "- 0x10: (file: r1/hex/SKILL.md)",
        "- aliased: (file: r1/aliased/SKILL.md)",
        "- aws: (file: r1/aws/SKILL.md)",
        "- bools: (file: r1/bools/SKILL.md)",
        "- broken: (file: r1/broken/SKILL.md)",
        "- f: (file: r1/a/b/c/d/e/f/SKILL.md)",
        "- meta: (file: r1/meta/SKILL.md)",
        "- plain: (file: r1/plain/SKILL.md)",
        "- review: (file: r1/team/review/SKILL.md)",
        `- ${"\u{1F600}".repeat(33)}: (file: r1/wide/SKILL.md)`,
      ]);
    },
  );
});

test("a skill reached through a directory symlink is named by its real directory and listed once, under the first root that reaches it; a SKILL.md that is a file symlink is no skill", async () => {
  await withPlacement(
    {
      "shared/deploy/SKILL.md": "---\ndescription: Shared.\n---\n",
      "shared/apart/SKILL.md": "---\ndescription: Reached by a file symlink alone.\n---\n",
      "workspace/.agents/skills/own/SKILL.md": "---\nname: own\ndescription: Own.\n---\n",
    },
    (placement) => {
      const shared = join(dirname(placement.home), "shared", "deploy");
      mkdirSync(join(placement.home, "skills"));
      symlinkSync(shared, join(placement.home, "skills", "shortcut"));
      symlinkSync(shared, join(placement.workspace, ".agents", "skills", "twin"));
      mkdirSync(join(placement.workspace, ".agents", "skills", "filelink"));
      symlinkSync(
        join(dirname(shared), "apart", "SKILL.md"),
        join(placement.workspace, ".agents", "skills", "filelink", "SKILL.md"),
      );
      const [, developer] = inputOf(
        deriveRequest(fresh(), PROFILE, { type: "user", text: "Hi." }, placement, {}),
      );
      const lines = texts(developer)[0]?.split("\n") ?? [];

      expect(lines.filter((line) => line.startsWith("- `r"))).toEqual([
        `- \`r0\` = \`${placement.home}/skills\``,
        `- \`r1\` = \`${placement.home}/skills/.system\``,
        `- \`r2\` = \`${placement.workspace}/.agents/skills\``,
      ]);
      expect(lines.filter((line) => line.startsWith("- ") && line.includes("(file: "))).toEqual([
        "- skill-creator: (file: r1/skill-creator/SKILL.md)",
        "- own: (file: r2/own/SKILL.md)",
        "- deploy: (file: r0/shortcut/SKILL.md)",
      ]);
    },
  );
});

/** The text between the INSTRUCTIONS tags of a fresh thread's AGENTS.md block at a placement. */
function instructionsAt(placement: Placement): string {
  const [, , user] = inputOf(
    deriveRequest(fresh(), PROFILE, { type: "user", text: "Hi." }, placement, {}),
  );
  const block = texts(user)[0] ?? "";
  const open = "<INSTRUCTIONS>\n";

  return block.slice(block.indexOf(open) + open.length, block.lastIndexOf("\n</INSTRUCTIONS>"));
}

test("the home's AGENTS.override.md is read before its AGENTS.md, a blank override passed over, and the home's text alone heads the block with no directory", async () => {
  const block = (files: Readonly<Record<string, string>>) =>
    withPlacement(files, (placement) => {
      const request = deriveRequest(fresh(), PROFILE, { type: "user", text: "Hi." }, placement, {});
      const [, , user] = inputOf(request);

      return texts(user)[0];
    });

  expect(
    await block({ "home/AGENTS.override.md": "# Over\n", "home/AGENTS.md": "# Plain\n" }),
  ).toBe("# AGENTS.md instructions\n\n<INSTRUCTIONS>\n# Over\n</INSTRUCTIONS>");
  expect(await block({ "home/AGENTS.override.md": " \n", "home/AGENTS.md": "# Plain\n" })).toBe(
    "# AGENTS.md instructions\n\n<INSTRUCTIONS>\n# Plain\n</INSTRUCTIONS>",
  );
});

test("a project document is the first candidate that is a regular file: a directory named AGENTS.override.md falls through to AGENTS.md, and an override beside a directory named AGENTS.md is read", async () => {
  await withPlacement(
    { "workspace/AGENTS.override.md/keep": "", "workspace/AGENTS.md": "# Fallback\n" },
    (placement) => expect(instructionsAt(placement)).toBe("# Fallback\n"),
  );
  await withPlacement(
    { "workspace/AGENTS.override.md": "# Override\n", "workspace/AGENTS.md/keep": "" },
    (placement) => expect(instructionsAt(placement)).toBe("# Override\n"),
  );
});

test("a trajectory id shaped like a UUID that RFC 9562 does not accept (a variant the library rejects) is hashed to a thread id like any other id, so the derivation and the writer never hand it to the namespace", async () => {
  const document = fresh("11111111-1111-1111-1111-111111111111");
  const request = deriveRequest(document, PROFILE, { type: "user", text: "x" }, PLACEMENT, {});
  const key = String((request.params.extras as JsonObject).prompt_cache_key);

  expect(isUuid(key, 5)).toBe(true);
  expect(key).not.toBe("11111111-1111-1111-1111-111111111111");
  await withPlacement({}, async (placement) => {
    expect((await write(stepless(document), PROFILE, placement)).sessionId).toBe(key);
  });
});

test("the project documents share Codex's 32768-byte budget: a document of that size goes whole, one byte more is cut at the byte (a split character reads as U+FFFD), and a later document is skipped once the first spent it", async () => {
  await withPlacement({ "workspace/AGENTS.md": "a".repeat(32_768) }, (placement) => {
    expect(instructionsAt(placement)).toBe("a".repeat(32_768));
  });
  await withPlacement({ "workspace/AGENTS.md": `${"a".repeat(32_767)}bc` }, (placement) => {
    expect(instructionsAt(placement)).toBe(`${"a".repeat(32_767)}b`);
  });
  // The cut falls inside a two-byte character: Codex's lossy decode reads the first byte as U+FFFD.
  await withPlacement({ "workspace/AGENTS.md": `${"a".repeat(32_767)}\u00e9` }, (placement) => {
    expect(instructionsAt(placement)).toBe(`${"a".repeat(32_767)}\uFFFD`);
  });
  await withPlacement(
    {
      "workspace/.git/HEAD": "ref: refs/heads/main\n",
      "workspace/AGENTS.md": "r".repeat(32_768),
      "workspace/sub/AGENTS.md": "# Sub\n",
    },
    (placement) => {
      const sub = {
        ...placement,
        workspace: join(placement.workspace, "sub"),
        tree: join(placement.tree, "sub"),
      };

      expect(instructionsAt(sub)).toBe("r".repeat(32_768));
    },
  );
});

test("a trajectory id that is a UUID in upper case is the same thread as its lower-case spelling, in the cache key and the base item's id", () => {
  const derive = (id: string) =>
    deriveRequest(fresh(id), PROFILE, { type: "user", text: "x" }, PLACEMENT, {});
  const lower = derive("00000000-0000-4000-8000-0000000000aa");
  const upper = derive("00000000-0000-4000-8000-0000000000AA");

  expect((upper.params.extras as JsonObject).prompt_cache_key).toBe(
    "00000000-0000-4000-8000-0000000000aa",
  );
  expect(inputOf(upper)[0]?.id).toBe(inputOf(lower)[0]?.id);
});

test("AGENTS.override.md outranks AGENTS.md, and a project root marked by .git adds the documents from the root down to the workspace, no marker before the first", async () => {
  await withPlacement(
    {
      "workspace/.git/HEAD": "ref: refs/heads/main\n",
      "workspace/AGENTS.override.md": "# Override\n",
      "workspace/AGENTS.md": "# Shadowed\n",
      "workspace/sub/AGENTS.md": "# Sub\n",
    },
    (placement) => {
      const sub = {
        ...placement,
        workspace: join(placement.workspace, "sub"),
        tree: join(placement.tree, "sub"),
      };
      const [, , user] = inputOf(
        deriveRequest(fresh(), PROFILE, { type: "user", text: "Hi." }, sub, {}),
      );

      expect(texts(user)[0]).toBe(
        `# AGENTS.md instructions for ${sub.workspace}\n\n<INSTRUCTIONS>\n# Override\n\n\n# Sub\n\n</INSTRUCTIONS>`,
      );
    },
  );
});

test("a trajectory id that is no UUID becomes the thread the writer names the file by, and the derivation puts the same thread in the cache key", async () => {
  const document = fresh("probe-fresh");
  const request = deriveRequest(document, PROFILE, { type: "user", text: "x" }, PLACEMENT, {});
  const extras = request.params.extras as JsonObject;

  expect(isUuid(extras.prompt_cache_key, 5)).toBe(true);
  await withPlacement({}, async (placement) => {
    const written = await write(stepless(document), PROFILE, placement);

    expect(written.sessionId).toBe(String(extras.prompt_cache_key));
    expect(written.paths[0]).toContain(written.sessionId);
  });
});

test("after a kept compaction, input is the base item, the kept history, what came after, the blocks the stored world draws (the user item first), and the turn", async () => {
  const document = await readFixtureDocument("compaction.jsonl");
  const request = deriveRequest(
    document,
    PROFILE,
    { type: "user", text: "Third question." },
    PLACEMENT,
    RECORDED,
  );

  expect(heads(request)).toEqual([
    "You are an example c",
    "<skills_instructions",
    "# AGENTS.md instruct",
    "First question.",
    "Another language mod",
    "Second question.",
    "Second answer.",
    "# AGENTS.md instruct",
    "<skills_instructions",
    "Third question.",
  ]);
  // The stored world holds the AGENTS.md text and the environment: Codex, seeing no AGENTS.md on disk now,
  // announces the removal alone in the user item, which comes first after a stored state, and nothing of the
  // environment, whose triggers stand; the skills listing moved, the permissions did not.
  expect(texts(inputOf(request)[7]).map((text) => text.split("\n")[0])).toEqual([
    "# AGENTS.md instructions",
  ]);
  expect(texts(inputOf(request)[8]).map((text) => text.split("\n")[0])).toEqual([
    "<skills_instructions>",
  ]);
  expect(texts(inputOf(request)[7])[0]).toContain(
    "The previously provided AGENTS.md instructions no longer apply.",
  );
  expect(metadataOf(request)["x-codex-window-id"]).toBe("00000000-0000-4000-8000-000000000005:1");
  // The retained harness items keep their blocks' kinds across the compaction, as they had them before it.
  expect(request.messages?.[1]?.parts.map((part) => part.origin)).toEqual([
    { from: "injected", kind: "skills_instructions" },
    { from: "injected", kind: "permissions_instructions" },
  ]);
  expect(request.messages?.[2]?.parts.map((part) => part.origin)).toEqual([
    { from: "injected", kind: "agents_md" },
    { from: "injected", kind: "environment_context" },
  ]);
  expect(request.messages?.[3]?.parts.map((part) => part.origin)).toEqual([undefined]);
  // The same history with no world line at all: no snapshot follows the compaction, but the turn after it restores
  // the turn reference, so Codex renders the history's difference against no baseline: every block in section
  // order, the AGENTS.md block in the history saying it saw a text it can no longer compare (the removal notice).
  const { path, lines } = keptRollout(document);
  const bare = planted(
    document,
    [...path, "lines"],
    lines.filter((line) => line.type !== "world_state"),
  );
  const unstored = deriveRequest(
    bare,
    PROFILE,
    { type: "user", text: "Third question." },
    PLACEMENT,
    RECORDED,
  );
  // The retained skills listing is one the selected-environment skills section can no longer compare, so its
  // unavailable notice follows the environment.
  expect(heads(unstored).slice(-5)).toEqual([
    "# AGENTS.md instruct",
    "<skills_instructions",
    "<environment_context",
    "<skills_instructions",
    "Third question.",
  ]);
  expect(
    inputOf(unstored)
      .slice(7, -1)
      .map((item) => texts(item).map((text) => text.split("\n").slice(0, 2).join(" "))),
  ).toEqual([
    ["# AGENTS.md instructions "],
    [
      "<skills_instructions> ## Skills",
      "<permissions instructions> Filesystem sandboxing defines which files can be read or written. `sandbox_mode` is `danger-full-access`: No filesystem sandboxing - all commands are permitted. Network access is enabled.",
    ],
    ["<environment_context>   <cwd>/home/example/project</cwd>"],
    ["<skills_instructions> ## Skills update"],
  ]);
});

test("a compaction step the trajectory added, and an edited summary, are honoured the way the writer honours them", async () => {
  const document = await readFixtureDocument("compaction.jsonl");
  const added = replacing(document, 4, () => ({
    source: "system",
    compaction: { summary: "Fresh summary." },
  }));
  const edited = replacing(document, 4, (step) => ({
    ...step,
    compaction: { summary: "New summary." },
  }));
  const derived = (turned: SessionDocument) =>
    heads(deriveRequest(turned, PROFILE, { type: "user", text: "Next." }, PLACEMENT, RECORDED));

  // No world line follows the added compaction, so the retained skills listing draws the selected-environment
  // skills notice behind the environment.
  expect(derived(added)).toEqual([
    "You are an example c",
    "<skills_instructions",
    "# AGENTS.md instruct",
    "First question.",
    "Fresh summary.",
    "Second question.",
    "Second answer.",
    "# AGENTS.md instruct",
    "<skills_instructions",
    "<environment_context",
    "<skills_instructions",
    "Next.",
  ]);
  expect(derived(edited)[4]).toBe("New summary.");
});

test("a rollout of tool calls derives its calls and outputs in file order, arguments as the model wrote them", async () => {
  const document = await readFixtureDocument("tool-calls.jsonl");
  const input = inputOf(
    deriveRequest(document, PROFILE, { type: "user", text: "Next." }, PLACEMENT, RECORDED),
  );

  expect(input.map((item) => item.type)).toEqual([
    "message",
    "message",
    "message",
    "message",
    "message",
    "function_call",
    "function_call_output",
    "function_call",
    "function_call_output",
    "function_call",
    "function_call",
    "function_call_output",
    "function_call_output",
    "message",
    "message",
    "message",
    "message",
  ]);
  expect(input[5]).toMatchObject({
    name: "exec_command",
    arguments: '{"cmd":"cat notes.txt"}',
    call_id: "call_1",
  });
  expect(input[12]).toMatchObject({
    call_id: "call_4",
    output: [
      {
        type: "input_image",
        image_url: expect.stringMatching(/^data:image\/png;base64,iVBOR/),
        detail: "high",
      },
    ],
  });
});

// Codex writes the turn metadata as ASCII JSON (`utils/string/src/json.rs` at rust-v0.180.0), so a model id with a
// character outside ASCII stands escaped there and as itself in the body's `model`: the site spells it that way
// under its own form, or the metadata's spelling would go unmarked and the finder would list it.
test("the turn metadata's model site spells a non-ASCII id as Codex's ASCII JSON, marked under the json form and filled back escaped; the ASCII control marks the same two sites", () => {
  const render = rendererOf({ slots: ["model"], slotSite });
  const body = (model: string, spelled: string): JsonObject => ({
    model,
    client_metadata: { "x-codex-turn-metadata": `{"model":"${spelled}","turn_id":"t1"}` },
  });
  const accented = "probe-\u00e9";

  const live = (wire: JsonObject): LiveRequest => ({ query: "", headers: {}, body: wire });
  expect(
    markLive(live(body(accented, "probe-\\u00e9")), { model: accented }, render, "turn"),
  ).toEqual(live(body("{model}", "{model:json}")));
  expect(markLive(live(body("probe-e", "probe-e")), { model: "probe-e" }, render, "turn")).toEqual(
    live(body("{model}", "{model:json}")),
  );
  expect(
    fillSlots({ text: '{"model":"{model:json}"}', slots: ["model"] }, { model: accented }, render),
  ).toBe('{"model":"probe-\\u00e9"}');
  expect(
    fillSlots({ text: '{"model":"{model:json}"}', slots: ["model"] }, { model: 'a"b\\c' }, render),
  ).toBe('{"model":"a\\"b\\\\c"}');
});

test("a call whose arguments the model wrote as something other than an object is sent as Codex sent it: the kept text, byte for byte", async () => {
  const raw = await readFixtureDocument("raw-arguments.jsonl");
  const request = deriveRequest(raw, PROFILE, { type: "user", text: "x" }, PLACEMENT, RECORDED);
  const call = request.messages
    ?.flatMap((message) => message.parts)
    .find((part) => part.type === "tool_call");

  expect(call).toMatchObject({ id: "call_1", arguments_text: "not json" });
  expect(inputOf(request).find((item) => item.call_id === "call_1")).toStrictEqual({
    type: "function_call",
    status: "completed",
    id: "fc_0001",
    name: "exec_command",
    arguments: "not json",
    call_id: "call_1",
  });
});

// Measured on 0.179.0 under the probe name (a `to`-written session carrying a base step, `request --live`): Codex
// sent the base text twice, the prefix item it rebuilds from the header first and the stored developer item after
// it as history, so a base step is sent as written, whatever parts it carries, and the prefix carries the text alone.
test("a base instructions step is sent as history as written, behind the prefix that carries its text alone", async () => {
  const widened = inserting(
    await readFixtureDocument("text-turn.jsonl"),
    0,
    baseStep(BASE_TEXT, [{ type: "text", text: "A note before." }]),
  );
  const input = inputOf(
    deriveRequest(widened, PROFILE, { type: "user", text: "Next." }, PLACEMENT, RECORDED),
  );

  expect(input.slice(0, 2).map((item) => [item.id, ...texts(item)])).toEqual([
    [TEXT_TURN_BASE_ID, BASE_TEXT],
    [expect.stringMatching(/^msg_/), "A note before.", BASE_TEXT],
  ]);
});

test("a trajectory from another harness derives: Codex sends its own base text and injects every block, the trajectory's steps between", () => {
  const foreign: SessionDocument = {
    trajectory: parseAtifV2(readFileSync(join(ATIF_FIXTURES, "compaction-step.atif.jsonl"), "utf8"))
      .document,
    blobs: new Map(),
  };
  const request = deriveRequest(foreign, PROFILE, { type: "user", text: "x" }, PLACEMENT, {});
  const input = inputOf(request);

  expect(firstText(input[0])).toBe("You are an example coding agent.");
  expect(input.slice(-3).map((item) => [item.role, firstText(item)?.slice(0, 21)])).toEqual([
    ["developer", "<skills_instructions>"],
    ["user", "<environment_context>"],
    ["user", "x"],
  ]);
});

// The Responses Lite route, measured on codex-cli 0.179.0 under a catalog model name: the request opens on an
// `additional_tools` developer item and the model's own base item, both persisted in the rollout at the window's
// first turn with ids minted there, sent as history ever after; a rollout whose window holds no declaration (one
// `to` writes from another harness's trajectory) resumes a legacy window, whose prefix Codex rebuilds per request
// under ids it derives from the thread and the content; the developer blocks item gains the `<tools>` block.
function liteTools(): JsonObject[] {
  const [declaration] = PROFILE_LITE.request.turn.body.input as JsonObject[];

  return declaration?.tools as JsonObject[];
}

test("under a lite profile a rollout whose window holds the tools declaration sends its kept prefix in place: the declaration and the base item as read, nothing prepended, no block at the recorded world, the turn last", async () => {
  const document = await readFixtureDocument("lite.jsonl");
  const request = deriveRequest(
    document,
    PROFILE_LITE,
    { type: "user", text: "Next." },
    PLACEMENT,
    RECORDED,
  );
  const input = inputOf(request);

  expect(input.map((item) => [item.type, item.id])).toEqual([
    ["additional_tools", "at_tools_1"],
    ["message", "msg_base_1"],
    ["message", "msg_dev_3"],
    ["message", "msg_ctx_1"],
    ["message", "msg_user_1"],
    ["message", "msg_asst_1"],
    ["message", expect.any(String)],
  ]);
  expect(input[0]).toEqual({
    type: "additional_tools",
    id: "at_tools_1",
    role: "developer",
    tools: liteTools(),
  });
  expect(input[1]).toEqual({
    type: "message",
    id: "msg_base_1",
    role: "developer",
    content: [{ type: "input_text", text: LITE_BASE_TEXT }],
  });
  expect(texts(input[2]).map((text) => text.split("\n")[0])).toEqual([
    "<skills_instructions>",
    "<permissions instructions>",
    "<tools>",
  ]);
  expect(firstText(input[6])).toBe("Next.");
  expect(isUuid(input[6]?.id, 7, "msg_")).toBe(true);
  // No `tools` key: the declaration rides in the input; the lite body's own settings stand.
  const body = openaiResponses.render(request);
  expect(body).not.toHaveProperty("tools");
  expect(body).toMatchObject({
    parallel_tool_calls: false,
    text: { verbosity: "low" },
    reasoning: { effort: "low", context: "all_turns" },
  });
  expect(request.messages?.map((message) => message.origin)).toEqual([
    { from: "step", step: 1 },
    { from: "step", step: 2 },
    { from: "step", step: 3 },
    { from: "step", step: 4 },
    { from: "step", step: 5 },
    { from: "step", step: 6 },
    { from: "turn" },
  ]);
  expect(
    request.messages?.slice(1, 3).map((message) => message.parts.map((part) => part.origin)),
  ).toEqual([
    [{ from: "injected", kind: "base_instructions" }],
    [
      { from: "injected", kind: "skills_instructions" },
      { from: "injected", kind: "permissions_instructions" },
      { from: "injected", kind: "tools" },
    ],
  ]);
});

// A first context renders the AGENTS.md text and the environment behind every other section (measured with
// AGENTS.md on a thread's first turn, and without it on a window a written compaction opened).
test("under a lite profile a trajectory with no step opens the window: the declaration and the base item under minted v7 ids, the developer item with the skills, permissions and tools blocks, the environment, the turn", () => {
  const request = deriveRequest(
    fresh(),
    PROFILE_LITE,
    { type: "user", text: "Hi." },
    PLACEMENT,
    RECORDED,
  );
  const input = inputOf(request);

  expect(input.map((item) => item.type)).toEqual([
    "additional_tools",
    "message",
    "message",
    "message",
    "message",
  ]);
  expect(isUuid(input[0]?.id, 7, "at_")).toBe(true);
  expect(input[0]).toMatchObject({ role: "developer", tools: liteTools() });
  expect(isUuid(input[1]?.id, 7, "msg_")).toBe(true);
  expect(input[1]).toMatchObject({
    role: "developer",
    content: [{ type: "input_text", text: LITE_BASE_TEXT }],
  });
  expect(texts(input[2]).map((text) => text.split("\n")[0])).toEqual([
    "<skills_instructions>",
    "<permissions instructions>",
    "<tools>",
  ]);
  expect(texts(input[2])[2]).toBe(TOOLS_BLOCK);
  expect(texts(input[3]).map((text) => text.slice(0, 21))).toEqual(["<environment_context>"]);
  expect(firstText(input[4])).toBe("Hi.");
  expect(request.messages?.map((message) => message.origin)).toEqual([
    { from: "injected", kind: "additional_tools" },
    { from: "injected", kind: "base_instructions" },
    { from: "injected", kind: "skills_instructions, permissions_instructions, tools" },
    { from: "injected", kind: "environment_context" },
    { from: "turn" },
  ]);
});

test("under a lite profile a history holding no declaration resumes a legacy window: the pair under the ids Codex derives from the thread and their content, then the steps, the blocks, the turn; the compaction body the same way", async () => {
  // The user turn's exchange counts under the launcher's limit, which a home with no config.toml is judged at; the
  // compaction's counts past the limit its config sets.
  const exchange = (input: number): SessionDocument =>
    withSteps(fresh(), () => [
      { source: "user", content: [{ type: "text", text: "Hi." }] },
      {
        source: "agent",
        content: [{ type: "text", text: "Hello." }],
        metrics: { input_tokens: input, output_tokens: 40 },
      },
    ]);
  const request = deriveRequest(
    exchange(100),
    PROFILE_LITE,
    { type: "user", text: "Again." },
    PLACEMENT,
    RECORDED,
  );
  const input = inputOf(request);

  expect(input[0]).toEqual({
    type: "additional_tools",
    id: LEGACY_TOOLS_ID,
    role: "developer",
    tools: liteTools(),
  });
  expect(input[1]).toEqual({
    type: "message",
    id: LEGACY_BASE_ID,
    role: "developer",
    content: [{ type: "input_text", text: LITE_BASE_TEXT }],
  });
  expect(
    input.slice(2).map((item) => [item.role, ...texts(item).map((text) => text.slice(0, 21))]),
  ).toEqual([
    ["user", "Hi."],
    ["assistant", "Hello."],
    ["developer", "<skills_instructions>", "<permissions instruct"],
    ["user", "<environment_context>"],
    ["developer", "<tools>\nDeferred tool"],
    ["user", "Again."],
  ]);
  expect(request.messages?.slice(0, 2).map((message) => message.origin)).toEqual([
    { from: "injected", kind: "additional_tools" },
    { from: "injected", kind: "base_instructions" },
  ]);

  // The compaction fires before the context updates, and its prompt declares no tools (`compact.rs`): the base
  // alone, the history, the prompt, no block.
  await withPlacement(
    { "home/config.toml": "model_auto_compact_token_limit = 20000\n" },
    (laid) => {
      const compact = deriveRequest(
        exchange(95000),
        PROFILE_LITE,
        { type: "compact" },
        { ...PLACEMENT, home: laid.home },
        RECORDED,
      );
      const body = inputOf(compact);

      expect(body.map((item) => item.id)).toEqual([
        LEGACY_BASE_ID,
        expect.any(String),
        expect.any(String),
        undefined,
      ]);
      expect(firstText(body.at(-1))).toBe(PROFILE_LITE.wrapping.compaction_prompt);
      expect(openaiResponses.render(compact)).not.toHaveProperty("tools");
    },
  );
});

test("under a lite profile a base step the trajectory carries gives the legacy prefix its text under the id of that text, and is sent again as history behind it", () => {
  const stepped = withSteps(fresh(), () => [
    baseStep("You are a stepped lite agent."),
    { source: "user", content: [{ type: "text", text: "Hi." }] },
  ]);
  const input = inputOf(
    deriveRequest(stepped, PROFILE_LITE, { type: "user", text: "x" }, PLACEMENT, RECORDED),
  );

  expect(input.map((item) => firstText(item)).slice(0, 4)).toEqual([
    undefined,
    "You are a stepped lite agent.",
    "You are a stepped lite agent.",
    "Hi.",
  ]);
  expect(input[0]?.id).toBe(LEGACY_TOOLS_ID);
  expect(input[1]?.id).not.toBe(LEGACY_BASE_ID);
  expect(isUuid(input[1]?.id, 5, "msg_")).toBe(true);
});

// The world state a lite rollout keeps names the base text's hash beside the model (`model.instructions`) and the
// deferred namespaces (`tools`); Codex re-sends its instructions where the hash moved, which the derivation has no
// copy of, so that state is refused by name; a stored world naming no deferred namespaces draws the `<tools>`
// block as the first turn did, and one naming an empty set lists the profile's as added (the declared tools'
// catalog is catalog.test.ts's).
test("under a lite profile a stored base hash that differs from this turn's is refused by name, a stored world naming no deferred namespaces draws the tools block alone, and an empty stored set lists the profile's namespaces as added", async () => {
  const document = await readFixtureDocument("lite.jsonl");
  const state = worldStatePath(document, true);
  const derive = (edited: SessionDocument) =>
    deriveRequest(edited, PROFILE_LITE, { type: "user", text: "x" }, PLACEMENT, RECORDED);

  expect(() =>
    derive(planted(document, [...state, "model", "instructions"], "f".repeat(40))),
  ).toThrow("base instructions");
  expect(() => derive(planted(document, [...state, "model", "model"], "another-model"))).toThrow(
    "the stored world's model and base instructions hash differ from this turn's",
  );

  const unlisted = derive(without(document, [...state, "tools"]));
  const input = inputOf(unlisted);
  expect(input.slice(-2).map((item) => [item.role, ...texts(item)])).toEqual([
    ["developer", TOOLS_BLOCK],
    ["user", "x"],
  ]);
  expect(unlisted.messages?.at(-2)?.parts.map((part) => part.origin)).toEqual([
    { from: "injected", kind: "tools" },
  ]);
  // A stored namespace set under a profile naming none: Codex lists the removals and says none remain
  // (`tools.rs`), a line no probe has measured; a stored empty set is a known state to Codex (`Known({})`), whose
  // block lists the profile's namespaces as added.
  expect(() =>
    deriveRequest(document, PROFILE, { type: "user", text: "x" }, PLACEMENT, RECORDED),
  ).toThrow("deferred tool namespaces where the profile lists none");
  expect(firstText(inputOf(derive(planted(document, [...state, "tools"], {}))).at(-2))).toBe(
    TOOLS_BLOCK.replace("Deferred tool namespaces:", "Added deferred tool namespaces:"),
  );
  // A stored value Codex's section cannot read as a map of strings is unknown to it, and the first turn's block
  // comes back (`world_state/mod.rs`), as with no stored state at all.
  for (const unreadable of ["invalid", [], { goals: 1 }, null] as const) {
    const back = inputOf(derive(planted(document, [...state, "tools"], unreadable as never)));
    expect(back.at(-2)).toMatchObject({ role: "developer" });
    expect(firstText(back.at(-2))).toBe(TOOLS_BLOCK);
  }
});

// The stored world is the rollout's world_state lines folded as Codex folds them (`apply_merge_patch_value`): a
// partial line is a JSON merge patch, so a nested key it names changes alone and a null removes one; a shallow
// overlay would lose the catalog's other hashes and keep a removed section.
test("under a lite profile the stored world folds its partial lines as merge patches: a restored hash under one key keeps the rest of the catalog, and a null under tools draws the tools block", async () => {
  const document = await readFixtureDocument("lite.jsonl");
  const { path, lines } = keptRollout(document);
  const full = worldStatePath(document, true);
  const catalog = getInUnsafe(document.trajectory, [...full, "top_level_tools"]) as JsonObject;
  const derive = (edited: SessionDocument) =>
    deriveRequest(edited, PROFILE_LITE, { type: "user", text: "x" }, PLACEMENT, RECORDED);
  // A line inserted right after the fixture's own partial line.
  const inserting = (into: SessionDocument, line: JsonObject): SessionDocument => {
    const at = Number(worldStatePath(into, false)[worldStatePath(into, false).length - 3]) + 1;
    const own = keptRollout(into).lines;

    return planted(into, [...path, "lines"], [...own.slice(0, at), line, ...own.slice(at)]);
  };

  // The full snapshot with one hash wrong, then a partial line restoring that one key alone.
  const broken = planted(document, [...full, "top_level_tools", "functions.exec"], "f".repeat(40));
  const patch = {
    timestamp: "2026-03-04T16:00:00.402Z",
    ordinal: 8,
    type: "world_state",
    payload: {
      full: false,
      state: { top_level_tools: { "functions.exec": catalog["functions.exec"] ?? null } },
    },
  };
  const restored = inserting(broken, patch);
  // The wrong hash alone draws the hint and the member's declaration; the restoring line takes both back.
  expect(inputOf(derive(broken))).toHaveLength(9);
  expect(inputOf(derive(restored)).at(-1)?.content).toEqual([{ type: "input_text", text: "x" }]);
  expect(inputOf(derive(restored))).toHaveLength(7);

  // A partial line removing the namespaces: the block comes back, as at a thread's first turn.
  const removed = inserting(document, {
    ...patch,
    payload: { full: false, state: { tools: null } },
  });
  // A partial line before any full one in the file's order (by ordinal, as the writer lays the lines) is dropped,
  // as Codex drops it (`rollout_reconstruction.rs`), wherever the record lists it: appended last here, its ordinal
  // puts it first, so the removal changes nothing.
  const early = planted(
    document,
    [...path, "lines"],
    [...lines, { ...patch, ordinal: 0, payload: { full: false, state: { tools: null } } }],
  );
  expect(inputOf(derive(early))).toHaveLength(7);
  // A member the merge-patch library hands back untouched (`constructor`, `prototype`, `__proto__`) is refused by
  // its key rather than folded wrong (RFC 7386 and Codex apply it).
  const guarded = inserting(document, {
    ...patch,
    payload: {
      full: false,
      state: { tools: { constructor: "Tools for creating projects.", goals: null } },
    },
  });
  expect(() => derive(guarded)).toThrow('names the key "constructor"');
  expect(inputOf(derive(removed)).at(-2)).toMatchObject({
    role: "developer",
    content: [{ type: "input_text", text: TOOLS_BLOCK }],
  });
});

// The hash beside the stored model is of the instructions Codex renders for the turn (`world_state.rs`): the
// current model's own under the model provenance, the thread's text under a custom one; a profile whose live base
// moved on therefore refuses a model-provenance thread, while a custom thread follows its own text.
test("under a lite profile the stored base hash is judged against the current model's instructions for a model provenance and against the thread's text for a custom one", async () => {
  const document = await readFixtureDocument("lite.jsonl");
  const provenance = [
    ...keptRollout(document).path,
    "meta",
    "payload",
    "base_instructions",
    "provenance",
  ];
  const moved = setInUnsafe(
    PROFILE_LITE,
    ["request", "turn", "body", "input", 1, "content", 0, "text"],
    "Updated base.",
  ) as Profile;
  const derive = (turned: SessionDocument, profile: Profile) =>
    deriveRequest(turned, profile, { type: "user", text: "x" }, PLACEMENT, RECORDED);

  expect(() => derive(document, moved)).toThrow("base instructions hash");
  expect(inputOf(derive(document, PROFILE_LITE))).toHaveLength(7);
  const custom = planted(document, provenance, { type: "custom" });
  expect(inputOf(derive(custom, moved))).toHaveLength(7);
  // A header without a provenance: Codex infers the model's only when the text equals the rendered
  // instructions, else the thread's text stands (`session.rs`), so a moved profile refuses nothing while an
  // edited thread text no longer matches the stored hash.
  const unmarked = without(document, provenance);
  expect(inputOf(derive(unmarked, moved))).toHaveLength(7);
  const edited = planted(
    planted(unmarked, ["trajectories", 0, "steps", 1, "content", 0, "text"], "Edited."),
    ["trajectories", 0, "trajectory", "agent", "system_instructions"],
    "Edited.",
  );
  expect(() => derive(edited, PROFILE_LITE)).toThrow("base instructions hash");
});

// Codex merges adjacent world-state fragments of one role into one item (`merge_world_state_updates`), so the
// namespaces block joins a developer run it follows and stands apart only behind a user item.
test("under a lite profile the namespaces block joins the developer item when no user item comes between, and follows it as its own item when one does", async () => {
  const document = await readFixtureDocument("lite.jsonl");
  const state = worldStatePath(document, true);
  const derive = (edited: SessionDocument, profile = PROFILE_LITE) =>
    inputOf(deriveRequest(edited, profile, { type: "user", text: "x" }, PLACEMENT, RECORDED));
  const heads = (items: JsonObject[]) =>
    items.slice(6, -1).map((item) => [item.role, ...texts(item).map((text) => text.slice(0, 12))]);

  const moved = without(without(document, [...state, "permissions"]), [...state, "tools"]);
  expect(heads(derive(moved))).toEqual([["developer", "<permissions", "<tools>\nDefe"]]);

  const tomorrow = JSON.parse(
    JSON.stringify(PROFILE_LITE).replaceAll("<current_date>2026-03-04", "<current_date>2026-03-05"),
  ) as Profile;
  expect(heads(derive(moved, tomorrow))).toEqual([
    ["developer", "<permissions"],
    ["user", "<environment"],
    ["developer", "<tools>\nDefe"],
  ]);
});

// The block's values are read as written, one parse decoding the five entities and trimming nothing, so a path
// with spaces at its ends is that path, and one without them another.
test("a stored cwd with spaces at its ends and XML-special characters matches the block spelling it, and one without the spaces draws the environment block", async () => {
  const document = await readFixtureDocument("lite.jsonl");
  const odd = "/home/example/ a&b ";
  const cwd = [...worldStatePath(document, false), "environments", "environments", "local", "cwd"];
  const filled = JSON.parse(
    JSON.stringify(PROFILE_LITE).replaceAll(
      "<cwd>/home/example/project</cwd>",
      "<cwd>/home/example/ a&amp;b </cwd>",
    ),
  ) as Profile;
  const derive = (stored: SessionDocument) =>
    inputOf(
      deriveRequest(
        stored,
        filled,
        { type: "user", text: "x" },
        { ...PLACEMENT, workspace: odd },
        RECORDED,
      ),
    );

  expect(firstText(derive(planted(document, cwd, odd)).at(-2))).toBe("Hello from the lite model.");
  expect(firstText(derive(planted(document, cwd, odd.trim())).at(-2))?.slice(0, 21)).toBe(
    "<environment_context>",
  );
});

test("an empty base text makes no base item on either route, as Codex sends none", () => {
  const exchange = planted(
    withSteps(fresh(), () => [{ source: "user", content: [{ type: "text", text: "Hi." }] }]),
    MIRROR_PATH,
    "",
  );
  const plain = inputOf(
    deriveRequest(exchange, PROFILE, { type: "user", text: "x" }, PLACEMENT, RECORDED),
  );
  const lite = inputOf(
    deriveRequest(exchange, PROFILE_LITE, { type: "user", text: "x" }, PLACEMENT, RECORDED),
  );

  expect(plain.map((item) => [item.type, firstText(item)?.slice(0, 8)])).toEqual([
    ["message", "Hi."],
    ["message", "<skills_"],
    ["message", "<environ"],
    ["message", "x"],
  ]);
  expect(lite.map((item) => [item.type, firstText(item)?.slice(0, 8)])).toEqual([
    ["additional_tools", undefined],
    ["message", "Hi."],
    ["message", "<skills_"],
    ["message", "<environ"],
    ["message", "<tools>\n"],
    ["message", "x"],
  ]);
});

// Codex's `AdditionalTools` item requires its role and its tools (`protocol/src/models.rs`), so a kept declaration
// lacking either is no record the reader wrote, and goes whole rather than being written back incomplete.
test("a kept declaration without its role or its tools is refused whole as a record the reader never wrote", async () => {
  const document = await readFixtureDocument("lite.jsonl");
  const record = [
    "trajectories",
    0,
    "steps",
    0,
    "extensions",
    "com.github.vivswan.verbatim",
    "items",
    0,
    "item",
  ];
  const paths = (edited: SessionDocument) =>
    unsupportedFields(edited.trajectory, edited.blobs).map((field) => field.path);
  const refused = ['steps[0].extensions["com.github.vivswan.verbatim"]'];

  expect(
    paths(planted(document, record, { type: "additional_tools", id: "at_tools_1", tools: [] })),
  ).toEqual(refused);
  expect(
    paths(
      planted(document, record, { type: "additional_tools", id: "at_tools_1", role: "developer" }),
    ),
  ).toEqual(refused);
  expect(paths(document)).toEqual([]);
});

// Behind a written compaction Codex renders the thread's current instructions into the fresh base item under the
// model provenance (`render_current_instructions`), the history keeping the text it had.
test("under a lite profile the pair re-sent behind a written compaction carries the profile's current base text under the model provenance, the history its own", async () => {
  const document = withSteps(await readFixtureDocument("lite.jsonl"), (steps) => [
    ...steps,
    { source: "system", compaction: { summary: "Summary." } },
  ]);
  const moved = setInUnsafe(
    PROFILE_LITE,
    ["request", "turn", "body", "input", 1, "content", 0, "text"],
    "Updated base.",
  ) as Profile;
  const input = inputOf(
    deriveRequest(document, moved, { type: "user", text: "x" }, PLACEMENT, RECORDED),
  );
  const bases = input.filter(
    (item) => firstText(item)?.startsWith("You are") || firstText(item) === "Updated base.",
  );

  expect(bases.map((item) => firstText(item))).toEqual([LITE_BASE_TEXT, "Updated base."]);
});

// A thread the header names no instructions for (a seeded one) runs under the text the trajectory gives it: the
// writer puts that text in the header without a provenance, so it is the thread's own, hashed as such; given none,
// the writer writes no header and Codex renders the current model's. The request path derives on the document as
// admission reduces it.
test("under a lite profile a seeded thread is judged against agent.system_instructions as the thread's own text, and against the profile's base when it names none", async () => {
  const document = await readFixtureDocument("lite.jsonl");
  const header = [...keptRollout(document).path, "meta", "payload", "base_instructions"];
  const mirror = ["trajectories", 0, "trajectory", "agent", "system_instructions"];
  const unmarked = without(without(document, header), [
    "trajectories",
    0,
    "steps",
    1,
    "content",
    0,
    "extensions",
  ]);
  const admitted = (edited: SessionDocument): SessionDocument => ({
    ...edited,
    trajectory: withoutFields(
      edited.trajectory,
      unsupportedFields(edited.trajectory, edited.blobs).map((field) => field.path),
    ),
  });
  const moved = setInUnsafe(
    PROFILE_LITE,
    ["request", "turn", "body", "input", 1, "content", 0, "text"],
    "Updated base.",
  ) as Profile;
  const derive = (turned: SessionDocument, profile = PROFILE_LITE) =>
    deriveRequest(admitted(turned), profile, { type: "user", text: "x" }, PLACEMENT, RECORDED);

  expect(() => derive(planted(unmarked, mirror, LITE_BASE_TEXT))).not.toThrow();
  expect(() => derive(planted(unmarked, mirror, "New thread instructions."))).toThrow(
    "base instructions hash",
  );
  const unmirrored = without(unmarked, mirror);
  expect(() => derive(unmirrored)).not.toThrow();
  expect(() => derive(unmirrored, moved)).toThrow("base instructions hash");
});

// A turn after the written compaction restores the turn reference while the baseline stays missing: Codex then
// re-sends the catalog of an incremental window in items no probe measured, so the derivation refuses by name.
test("under a lite profile a written compaction behind a later turn of a window holding the declaration is refused by name", async () => {
  const document = withSteps(await readFixtureDocument("lite.jsonl"), (steps) => [
    ...steps,
    { source: "system", compaction: { summary: "Summary." } },
    { source: "user", content: [{ type: "text", text: "Again." }] },
  ]);

  expect(() =>
    deriveRequest(document, PROFILE_LITE, { type: "user", text: "x" }, PLACEMENT, RECORDED),
  ).toThrow("an incremental window with a turn reference and no world baseline");
});

// A history without the declaration ending in a written compaction: Codex opens the window anew, incremental on
// the lite route, and appends the fresh pair behind the surviving history (`new_window`, `session/mod.rs`),
// where a legacy window would have rebuilt it at the front under content-derived ids.
test("under a lite profile a history holding no declaration behind a written compaction takes the fresh pair and the first context behind the history, nothing at the front", () => {
  const document = withSteps(fresh(), () => [
    { source: "user", content: [{ type: "text", text: "Hi." }] },
    { source: "agent", content: [{ type: "text", text: "Hello." }] },
    { source: "system", compaction: { summary: "Greeted." } },
  ]);
  const request = deriveRequest(
    document,
    PROFILE_LITE,
    { type: "user", text: "x" },
    PLACEMENT,
    RECORDED,
  );
  const input = inputOf(request);

  expect(input.map((item) => [item.type, firstText(item)?.slice(0, 20) ?? ""])).toEqual([
    ["message", "Hi."],
    ["message", "Greeted."],
    ["additional_tools", ""],
    ["message", "You are an example l"],
    ["message", "<skills_instructions"],
    ["message", "<environment_context"],
    ["message", "x"],
  ]);
  expect(isUuid(input[2]?.id, 7, "at_")).toBe(true);
  expect(isUuid(input[3]?.id, 7, "msg_")).toBe(true);
  expect(texts(input[4]).map((text) => text.split("\n")[0])).toEqual([
    "<skills_instructions>",
    "<permissions instructions>",
    "<tools>",
  ]);
});

// Codex restores the turn reference from a turn context in a segment holding a user turn or a full snapshot
// (`rollout_reconstruction.rs`, `is_user_turn_boundary`); an assistant message alone restores none, so the window
// opens anew behind it: the fresh pair and the first context after the history.
test("under a lite profile a history of one assistant message restores no turn reference: the fresh pair and the first context follow it", () => {
  const document = withSteps(fresh(), () => [
    { source: "agent", content: [{ type: "text", text: "Hello." }] },
  ]);
  const input = inputOf(
    deriveRequest(document, PROFILE_LITE, { type: "user", text: "x" }, PLACEMENT, RECORDED),
  );

  expect(input.map((item) => [item.type, firstText(item)?.slice(0, 20) ?? ""])).toEqual([
    ["message", "Hello."],
    ["additional_tools", ""],
    ["message", "You are an example l"],
    ["message", "<skills_instructions"],
    ["message", "<environment_context"],
    ["message", "x"],
  ]);
  expect(isUuid(input[1]?.id, 7, "at_")).toBe(true);
});

// The converse: a surviving full snapshot with no turn context behind it restores no reference either, so the
// kept pair stays as history and a fresh pair and the first context follow, the stored world uncompared.
test("under a lite profile a surviving snapshot with no turn context behind it still opens the window anew", async () => {
  const document = withSteps(await readFixtureDocument("lite.jsonl"), (steps) => steps.slice(0, 3));
  const input = inputOf(
    deriveRequest(document, PROFILE_LITE, { type: "user", text: "x" }, PLACEMENT, RECORDED),
  );

  expect(input.map((item) => item.type)).toEqual([
    "additional_tools",
    "message",
    "message",
    "additional_tools",
    "message",
    "message",
    "message",
    "message",
  ]);
  expect(input[0]?.id).toBe("at_tools_1");
  expect(isUuid(input[3]?.id, 7, "at_")).toBe(true);
  expect(texts(input[5]).map((text) => text.split("\n")[0])).toEqual([
    "<skills_instructions>",
    "<permissions instructions>",
    "<tools>",
  ]);
});

// A compaction request right behind a written compaction keeps the window's own prefix: Codex compacts before it
// publishes the fresh context (`compact.rs`), and a history holding no base fragment and no declaration takes the
// base item at the front (`client.rs`).
test("under a lite profile a compaction request right behind a written compaction on a legacy history carries the base item first, the history, and the prompt", () => {
  const document = withSteps(fresh(), () => [
    { source: "user", content: [{ type: "text", text: "Hi." }] },
    {
      source: "agent",
      content: [{ type: "text", text: "Hello." }],
      metrics: { input_tokens: 95000, output_tokens: 40 },
    },
    { source: "system", compaction: { summary: "Greeted." } },
  ]);
  const input = inputOf(
    deriveRequest(document, PROFILE_LITE, { type: "compact" }, PLACEMENT, RECORDED),
  );

  expect(input.map((item) => [item.type, firstText(item)?.slice(0, 12) ?? ""])).toEqual([
    ["message", "You are an e"],
    ["message", "Hi."],
    ["message", "Greeted."],
    ["message", "You are perf"],
  ]);
  expect(isUuid(input[0]?.id, 5, "msg_")).toBe(true);
});

// A user message with no part at all is a turn boundary to Codex (`is_user_turn_boundary`), and one carrying an
// environment fragment beside its text is none (`is_contextual_user_message_content` takes the whole message).
test("under a lite profile an empty user message restores the turn reference and a user message mixing a block with text does not", () => {
  const derive = (steps: Step[]) =>
    inputOf(
      deriveRequest(
        withSteps(fresh(), () => steps),
        PROFILE_LITE,
        { type: "user", text: "x" },
        PLACEMENT,
        RECORDED,
      ),
    ).map((item) => item.type);

  // A reference restored: the legacy pair at the front, every block, no fresh pair behind the history (a step
  // with no content at all; an explicit empty list admission refuses).
  expect(derive([{ source: "user" }])).toEqual([
    "additional_tools",
    "message",
    "message",
    "message",
    "message",
    "message",
    "message",
  ]);
  // No reference: the message is contextual, so the fresh pair follows the history.
  expect(
    derive([
      {
        source: "user",
        content: [
          {
            type: "text",
            text: "<environment_context>\n  <cwd>/home/example/project</cwd>\n</environment_context>",
            extensions: {
              "com.github.vivswan.verbatim": { injected: { kind: "environment_context" } },
            },
          },
          { type: "text", text: "and a question" },
        ],
      },
    ]),
  ).toEqual(["message", "additional_tools", "message", "message", "message", "message"]);
});

// Codex finalizes each replay segment alone (`rollout_reconstruction.rs`): a snapshot in one turn and a turn
// context in a later turn holding only an assistant message restore no reference between them.
test("under a lite profile a snapshot in one turn and a turn context in a later assistant-only turn restore no reference, the window opening anew", async () => {
  const document = await readFixtureDocument("lite.jsonl");
  const { path, lines } = keptRollout(document);
  // The fixture's lines, then a second turn: its start event, its turn context, and nothing a user said.
  const started = planted(
    document,
    [...path, "lines"],
    [
      ...lines,
      {
        timestamp: "2026-03-04T16:01:00.000Z",
        ordinal: 20,
        type: "event_msg",
        payload: { type: "task_started", turn_id: "00000000-0000-4000-8000-0000000000bb" },
      },
      {
        timestamp: "2026-03-04T16:01:00.100Z",
        ordinal: 21,
        type: "turn_context",
        payload: {
          ...(lines.find((line) => line.type === "turn_context")?.payload ?? {}),
          turn_id: "00000000-0000-4000-8000-0000000000bb",
        },
      },
    ],
  );
  // The first turn keeps its declaration, base and blocks and its snapshot, its user step and turn context gone
  // (an empty turn); the second holds a kept assistant message at ordinal 22, so its turn context at 21 stays.
  const later = withSteps(started, (steps) => {
    const kept = JSON.parse(JSON.stringify(steps[5])) as Step & {
      extensions: Record<
        string,
        {
          items: { line: { ordinal: number }; item: { id: string; content: { text: string }[] } }[];
          usage?: unknown;
        }
      >;
    };
    const own = kept.extensions["com.github.vivswan.verbatim"];
    const record = own?.items[0];
    if (own === undefined || record === undefined) {
      throw new Error("the fixture's assistant step keeps no item");
    }
    // The step's place is its kept lines': the item at 22, the usage record gone with its old place.
    record.line.ordinal = 22;
    record.item.id = "msg_asst_2";
    record.item.content = [{ type: "output_text", text: "Still here." } as never];
    delete own.usage;

    return [...steps.slice(0, 3), { ...kept, content: [{ type: "text", text: "Still here." }] }];
  });
  const input = inputOf(
    deriveRequest(later, PROFILE_LITE, { type: "user", text: "x" }, PLACEMENT, RECORDED),
  );

  expect(input.slice(-6).map((item) => [item.type, firstText(item)?.slice(0, 12) ?? ""])).toEqual([
    ["message", "Still here."],
    ["additional_tools", ""],
    ["message", "You are an e"],
    ["message", "<skills_inst"],
    ["message", "<environment"],
    ["message", "x"],
  ]);
});

// A compaction request whose history holds the persisted base fragment but no declaration: Codex empties the
// prompt's base instructions at the fragment (`compact.rs`), so the kept base goes once.
test("under a lite profile a compaction request over a history keeping the base fragment without the declaration carries the base once", async () => {
  const document = withSteps(await readFixtureDocument("lite.jsonl"), (steps) => [
    ...steps.slice(1, 5),
    {
      source: "agent",
      content: [{ type: "text", text: "Hello from the lite model." }],
      metrics: { input_tokens: 95000, output_tokens: 40 },
    },
  ]);
  const input = inputOf(
    deriveRequest(document, PROFILE_LITE, { type: "compact" }, PLACEMENT, RECORDED),
  );

  expect(input.filter((item) => firstText(item) === LITE_BASE_TEXT)).toHaveLength(1);
  expect(input[0]?.id).toBe("msg_base_1");
});

// Codex replays the world from the lines after the newest compaction with a replacement history; a patch before
// it is never read, so a key the merge-patch library cannot represent there refuses nothing.
test("a patch Codex never replays, before a compaction a snapshot follows, is folded past and refuses nothing", async () => {
  const document = await readFixtureDocument("compaction.jsonl");
  const partial = keptRollout(document).lines.find(
    (line) => line.type === "world_state" && line.payload.full === false,
  );
  if (partial === undefined) throw new Error("the fixture keeps no partial world line");
  Object.assign(partial.payload.state as object, { constructor: "Tools for creating projects." });

  expect(() =>
    deriveRequest(document, PROFILE, { type: "user", text: "x" }, PLACEMENT, RECORDED),
  ).not.toThrow();
});

// Codex reads the message text itself to tell a contextual message (`is_contextual_user_fragment`), whatever the
// harness marked: an environment block beside a question, or the aborted-turn notice, is no turn boundary.
test("under a lite profile a user message carrying an unmarked environment block beside its text, or the aborted-turn notice, restores no reference", () => {
  const derive = (text: string, more: { type: "text"; text: string }[] = []) =>
    inputOf(
      deriveRequest(
        withSteps(fresh(), () => [{ source: "user", content: [{ type: "text", text }, ...more] }]),
        PROFILE_LITE,
        { type: "user", text: "x" },
        PLACEMENT,
        RECORDED,
      ),
    ).map((item) => item.type);
  const environment =
    "<environment_context>\n  <cwd>/home/example/project</cwd>\n</environment_context>";
  const opened = ["message", "additional_tools", "message", "message", "message", "message"];

  expect(derive(environment, [{ type: "text", text: "and a question" }])).toEqual(opened);
  expect(derive("<turn_aborted>\nInterrupted\n</turn_aborted>")).toEqual(opened);
  // The opening without its closing marker is a plain text to Codex (`matches_marked_text`): a boundary.
  expect(derive("<environment_context>\n  <cwd>/home/example/project</cwd>")[0]).toBe(
    "additional_tools",
  );
});

// A newer baseline segment without a turn context leaves Codex's reference unset rather than cleared
// (`finalize_active_segment`, rollout_reconstruction.rs L174-184), so the older segment's turn context stands and
// the blocks compare against the newest snapshot: the fixture's request, plus the AGENTS.md text and the
// environment, which the re-sent snapshot no longer holds (the patch that added them came before it).
test("a newer context baseline without a turn context leaves the older segment's turn reference standing, the blocks compared against the newest snapshot", async () => {
  const document = await readFixtureDocument("lite.jsonl");
  const { path, lines } = keptRollout(document);
  const full = lines.find((line) => line.type === "world_state" && line.payload.full === true);
  if (full === undefined) throw new Error("the fixture keeps no full world line");
  const later = planted(
    document,
    [...path, "lines"],
    [
      ...lines,
      {
        timestamp: "2026-03-04T16:01:00.000Z",
        ordinal: 20,
        type: "event_msg",
        payload: { type: "task_started", turn_id: "00000000-0000-4000-8000-0000000000bb" },
      },
      { ...full, timestamp: "2026-03-04T16:01:00.100Z", ordinal: 21 },
    ],
  );
  const shape = (request: ReturnType<typeof deriveRequest>) =>
    inputOf(request).map((item) => [item.type, firstText(item)?.slice(0, 20) ?? ""]);
  const alone = shape(
    deriveRequest(document, PROFILE_LITE, { type: "user", text: "x" }, PLACEMENT, RECORDED),
  );
  const input = inputOf(
    deriveRequest(later, PROFILE_LITE, { type: "user", text: "x" }, PLACEMENT, RECORDED),
  );

  expect(alone.at(-1)).toEqual(["message", "x"]);
  expect(input.map((item) => [item.type, firstText(item)?.slice(0, 20) ?? ""])).toEqual([
    ...alone.slice(0, -1),
    ["message", "# AGENTS.md instruct"],
    ["message", "x"],
  ]);
  expect(texts(input.at(-2)).map((text) => text.split("\n")[0])).toEqual([
    "# AGENTS.md instructions",
    "<environment_context>",
  ]);
});

// Codex drops the rolled-back user turns on resume (`drop_last_n_user_turns`, history.rs); the contextual items
// right above the first turn are the session prefix and stay (`trim_pre_turn_context_updates` never crosses the
// first instruction turn), and the dropped turn's segment restores no reference, so the window opens anew: the
// kept prefix, the fresh pair behind it, then the blocks as at a first turn.
test("a thread_rolled_back event drops the newest user turn behind its session prefix, the window opening anew", async () => {
  const document = await readFixtureDocument("lite.jsonl");
  const { path, lines } = keptRollout(document);
  const rolled = planted(
    document,
    [...path, "lines"],
    [
      ...lines,
      {
        timestamp: "2026-03-04T16:01:00.000Z",
        ordinal: 20,
        type: "event_msg",
        payload: { type: "thread_rolled_back", num_turns: 1 },
      },
    ],
  );
  const input = inputOf(
    deriveRequest(rolled, PROFILE_LITE, { type: "user", text: "x" }, PLACEMENT, RECORDED),
  );

  expect(input.map((item) => [item.type, firstText(item)?.slice(0, 20) ?? ""])).toEqual([
    ["additional_tools", ""],
    ["message", "You are an example l"],
    ["message", "<skills_instructions"],
    ["message", "# AGENTS.md instruct"],
    ["additional_tools", ""],
    ["message", "You are an example l"],
    ["message", "<skills_instructions"],
    ["message", "<environment_context"],
    ["message", "x"],
  ]);
  expect(input.slice(0, 4).map((item) => item.id)).toEqual([
    "at_tools_1",
    "msg_base_1",
    "msg_dev_3",
    "msg_ctx_1",
  ]);
  expect(isUuid(input[4]?.id, 7, "at_")).toBe(true);
  expect(input.slice(5).every((item) => isUuid(item.id, 7, "msg_"))).toBe(true);
  // One before the last compaction is outside the replay Codex bounds at it, so it changes nothing.
  const before = withSteps(
    planted(
      document,
      [...path, "lines"],
      [
        ...lines,
        {
          timestamp: "2026-03-04T16:00:00.350Z",
          ordinal: 9,
          type: "event_msg",
          payload: { type: "thread_rolled_back", num_turns: 1 },
        },
      ],
    ),
    (steps) => [...steps, { source: "system", compaction: { summary: "Summary." } }],
  );
  const kept = withSteps(document, (steps) => [
    ...steps,
    { source: "system", compaction: { summary: "Summary." } },
  ]);
  const shape = (document: SessionDocument) =>
    inputOf(
      deriveRequest(document, PROFILE_LITE, { type: "user", text: "x" }, PLACEMENT, RECORDED),
    ).map((item) => [item.type, firstText(item)?.slice(0, 20) ?? ""]);
  expect(shape(before)).toEqual(shape(kept));
});

// Codex reads an AGENTS.md block in its history from `input_text` parts alone (`render_history_diff`,
// world_state/mod.rs L786-801), so a user message whose output_text carries the markers is no block: with a
// reference standing and a world naming no AGENTS.md state, the input_text form draws the removal notice (the
// block the model saw, no file now) and the output_text form draws none.
test("a user output_text carrying the AGENTS.md markers is no block in the history, where the input_text form is", async () => {
  const document = await readFixtureDocument("legacy.jsonl");
  const { path, lines } = keptRollout(document);
  // A full snapshot after the turn context gives the segment a baseline whatever the user text is.
  const snapshot = planted(
    document,
    [...path, "lines"],
    [
      ...lines.slice(0, 2),
      {
        timestamp: "2026-03-04T15:00:00.120Z",
        ordinal: 3,
        type: "world_state",
        payload: { full: true, state: {} },
      },
      ...lines.slice(2),
    ],
  );
  const agents =
    "# AGENTS.md instructions for /home/example/project\n\n<INSTRUCTIONS>\nkeep it short\n</INSTRUCTIONS>";
  const carrying = (type: string) =>
    withSteps(snapshot, (steps) =>
      steps.map((step) => {
        if (step.source !== "user") return step;

        const record = extensionOf<StepExtension>(step);
        if (record === undefined) throw new Error("the user step keeps no record");

        return {
          ...step,
          content: [{ type: "text", text: agents }],
          extensions: {
            [VERBATIM_EXTENSION_NAMESPACE]: {
              ...record,
              items: record.items.map((kept) => ({
                ...kept,
                item: { ...kept.item, content: [{ type, text: agents }] },
              })),
            } as unknown as JsonObject,
          },
        };
      }),
    );
  const notices = (type: string) =>
    inputOf(
      deriveRequest(carrying(type), PROFILE, { type: "user", text: "x" }, PLACEMENT, RECORDED),
    ).filter((item) => texts(item).some((text) => text.includes("no longer apply"))).length;

  expect(notices("input_text")).toBe(1);
  expect(notices("output_text")).toBe(0);
});

// Codex answers a call no output followed with an aborted output of the call's kind when it builds the prompt
// (`ensure_call_outputs_present`, normalize.rs), its id the v5 UUID of `fco:<call item id>` under the synthetic
// namespace; a call a compaction dropped is gone with its turn.
test("a call with no recorded output is answered by an aborted output of its kind, placed right after it", async () => {
  const document = await readFixtureDocument("tool-calls.jsonl");
  const steps = document.trajectory.trajectories[0]?.steps ?? [];
  const called = steps.findIndex((step) => (step.actions?.length ?? 0) > 0);
  const dangling = withSteps(document, (all) =>
    all.map((step, index) =>
      index === called
        ? { ...step, actions: (step.actions ?? []).map(({ output: _gone, ...action }) => action) }
        : step,
    ),
  );
  const input = inputOf(
    deriveRequest(dangling, PROFILE, { type: "user", text: "x" }, PLACEMENT, RECORDED),
  );
  const call = input.findIndex((item) => item.type === "function_call");
  const callItem = input[call] as JsonObject;

  expect(input[call + 1]).toEqual({
    type: "function_call_output",
    id: `fco_${v5(`fco:${String(callItem.id)}`, "90d38d3e-6a5b-4d52-bfe2-2f1e634bfac4")}`,
    call_id: String(callItem.call_id),
    output: "aborted",
  });
  // Codex pairs a call with an output of its own kind (`call_key`, `output_key`), so a function call answered only
  // by a custom tool call output is as unanswered as one with no output at all, and the orphan output goes
  // (`remove_orphan_outputs`).
  const crossed = withSteps(document, (all) =>
    all.map((step, index) =>
      index === called
        ? {
            ...step,
            actions: (step.actions ?? []).map((action) =>
              setInUnsafe(
                action,
                ["extensions", VERBATIM_EXTENSION_NAMESPACE, "output", "item", "type"],
                "custom_tool_call_output",
              ),
            ),
          }
        : step,
    ),
  );
  const crossedInput = inputOf(
    deriveRequest(crossed, PROFILE, { type: "user", text: "x" }, PLACEMENT, RECORDED),
  );
  expect(crossedInput.map((item) => item.type)).toEqual(input.map((item) => item.type));
  expect(crossedInput.some((item) => item.type === "custom_tool_call_output")).toBe(false);
  // A call a compaction dropped is gone with its turn: Codex normalizes the reconstructed history alone.
  const compacted = withSteps(dangling, (all) => [
    ...all,
    { source: "system", compaction: { summary: "Summary." } },
    { source: "user", content: [{ type: "text", text: "Again." }] },
  ]);
  expect(
    inputOf(
      deriveRequest(compacted, PROFILE, { type: "user", text: "x" }, PLACEMENT, RECORDED),
    ).some((item) => item.type === "function_call_output"),
  ).toBe(false);
});

// `compact.rs` empties the compaction prompt's base whenever the raw history holds a tools declaration, whatever
// route the current profile takes, so a plain profile over a history with one prepends no inherited base either.
test("under a plain profile a compaction request over a history holding a tools declaration carries no inherited base", async () => {
  const lite = await readFixtureDocument("lite.jsonl");
  const document = withSteps(await readFixtureDocument("text-turn.jsonl"), (steps) => [
    ...(lite.trajectory.trajectories[0]?.steps.slice(0, 1) ?? []),
    ...steps,
    {
      source: "agent",
      content: [{ type: "text", text: "Done." }],
      metrics: { input_tokens: 95040, output_tokens: 40 },
    },
  ]);

  await withPlacement({ "home/config.toml": "model_auto_compact_token_limit = 128\n" }, (laid) => {
    const input = inputOf(
      deriveRequest(
        document,
        PROFILE,
        { type: "compact" },
        { ...PLACEMENT, home: laid.home },
        RECORDED,
      ),
    );
    expect(input[0]?.type).toBe("additional_tools");
    expect(
      input.filter((item) => item.role === "developer" && firstText(item)?.startsWith("You are")),
    ).toHaveLength(0);
  });
});

// Codex tells the persisted base fragment by a message of one `input_text` part under the kind
// (`BaseInstructionsFragment::text_from_item`); a developer message whose one part is of another type is none,
// so the inherited base is prepended to the compaction request beside it.
test("under a lite profile a developer message of one output_text part under the base kind is no base fragment: the compaction request prepends the inherited base", async () => {
  const document = withSteps(await readFixtureDocument("lite.jsonl"), (steps) => {
    const base = JSON.parse(JSON.stringify(steps[1])) as Step & {
      extensions: Record<string, { items: { item: { content: { type: string }[] } }[] }>;
    };
    const record = base.extensions["com.github.vivswan.verbatim"]?.items[0];
    if (record?.item.content[0] === undefined) throw new Error("the fixture keeps no base item");
    record.item.content[0].type = "output_text";
    const unmarked = {
      ...base,
      content: (base.content ?? []).map(({ extensions: _mark, ...part }) => part),
    };

    return [
      unmarked,
      ...steps.slice(2, 5),
      {
        source: "agent",
        content: [{ type: "text", text: "Hello from the lite model." }],
        metrics: { input_tokens: 95000, output_tokens: 40 },
      },
    ];
  });
  const input = inputOf(
    deriveRequest(document, PROFILE_LITE, { type: "compact" }, PLACEMENT, RECORDED),
  );

  expect(isUuid(input[0]?.id, 5, "msg_")).toBe(true);
  expect(input[1]?.id).toBe("msg_base_1");
});

test("under a lite profile a compaction added to a rollout whose window holds the declaration retains the declaration and the base item in the replacement history, as Codex opens the next window with both", async () => {
  const document = await readFixtureDocument("lite.jsonl");
  const compacted = withSteps(document, (steps) => [
    ...steps,
    {
      source: "system",
      compaction: { summary: "Summary." },
      start_time: "2026-03-04T16:05:00.000Z",
      end_time: "2026-03-04T16:05:00.000Z",
    },
  ]);
  const request = deriveRequest(
    compacted,
    PROFILE_LITE,
    { type: "user", text: "After." },
    PLACEMENT,
    RECORDED,
  );

  // Measured on a written compaction: Codex holds no world baseline behind it and re-sends the declaration and
  // the base item under fresh ids behind the history, then every block as at a first turn (no removal notice
  // for the AGENTS.md text the history carries), then the turn.
  const input = inputOf(request);
  expect(input.map((item) => [item.type, firstText(item)?.slice(0, 20) ?? ""])).toEqual([
    ["additional_tools", ""],
    ["message", "You are an example l"],
    ["message", "<skills_instructions"],
    ["message", "# AGENTS.md instruct"],
    ["message", "Say hello."],
    ["message", "Summary."],
    ["additional_tools", ""],
    ["message", "You are an example l"],
    ["message", "<skills_instructions"],
    ["message", "<environment_context"],
    ["message", "After."],
  ]);
  expect(isUuid(input[6]?.id, 7, "at_")).toBe(true);
  expect(isUuid(input[7]?.id, 7, "msg_")).toBe(true);
  expect(texts(input[8]).map((text) => text.split("\n")[0])).toEqual([
    "<skills_instructions>",
    "<permissions instructions>",
    "<tools>",
  ]);
  expect(request.messages?.map((message) => message.origin)).toEqual([
    { from: "step", step: 1 },
    { from: "step", step: 2 },
    { from: "step", step: 3 },
    { from: "step", step: 4 },
    { from: "step", step: 5 },
    { from: "step", step: 7 },
    { from: "injected", kind: "additional_tools" },
    { from: "injected", kind: "base_instructions" },
    { from: "injected", kind: "skills_instructions, permissions_instructions, tools" },
    { from: "injected", kind: "environment_context" },
    { from: "turn" },
  ]);
  await withHome(async (home) => {
    const written = await writeInto(home, compacted, PLACEMENT.workspace, PROFILE_LITE);
    const compactedLine = written.lines.find((line) => line.type === "compacted");
    if (compactedLine === undefined) throw new Error("no compacted line written");
    const history = (compactedLine.payload as JsonObject).replacement_history as JsonObject[];

    expect(history.map((item) => [item.type, item.id])).toEqual([
      ["additional_tools", "at_tools_1"],
      ["message", "msg_base_1"],
      ["message", "msg_dev_3"],
      ["message", "msg_ctx_1"],
      ["message", "msg_user_1"],
      ["message", expect.any(String)],
    ]);
  });
});

test("the derived base item carries agent.system_instructions under the id of that text, the live text without one, a base step's text over both; a base step disagreeing with the mirror is refused", async () => {
  const document = await readFixtureDocument("text-turn.jsonl");
  // A profile whose live request sends another base text than the fixture's header, so the two sources tell apart.
  const profile = setInUnsafe(
    PROFILE,
    ["request", "turn", "body", "input", 0, "content", 0, "text"],
    "You are the live agent.",
  ) as Profile;
  const derive = (turned: SessionDocument) =>
    deriveRequest(turned, profile, { type: "user", text: "x" }, PLACEMENT, RECORDED);

  const [edited] = inputOf(derive(planted(document, MIRROR_PATH, "You are an edited agent.")));
  expect([firstText(edited), edited?.id]).toEqual(["You are an edited agent.", EDITED_BASE_ID]);
  // Codex stores no base developer item on its ordinary route, so the mirror is the one source on a read rollout;
  // without it the live request's own text stands, under the id that text derives, never the header's.
  const [live] = inputOf(derive(without(document, MIRROR_PATH)));
  expect([firstText(live), live?.id]).toEqual(["You are the live agent.", LIVE_BASE_ID]);
  // A trajectory carrying a base step is the step's: its text, under its id, the mirror dropped or agreeing.
  const stepped = inserting(document, 0, baseStep("You are a stepped agent."));
  const steppedInput = inputOf(derive(without(stepped, MIRROR_PATH)));
  const [fromStep] = steppedInput;
  expect([firstText(fromStep), fromStep?.id]).toEqual([
    "You are a stepped agent.",
    STEPPED_BASE_ID,
  ]);
  // The step is sent again as history behind the prefix, as Codex replays a stored base item (measured).
  expect(steppedInput.map((item) => firstText(item)).slice(0, 2)).toEqual([
    "You are a stepped agent.",
    "You are a stepped agent.",
  ]);
  expect(() => derive(stepped)).toThrow("base instructions differ");
});

test("an edited retained message reaches the derived request through the rebuilt compaction history", async () => {
  const document = await readFixtureDocument("compaction.jsonl");
  const edited = replacing(document, 2, (step) => ({
    ...step,
    content: [{ type: "text", text: "Revised question." }],
  }));
  const input = inputOf(
    deriveRequest(edited, PROFILE, { type: "user", text: "Next." }, PLACEMENT, RECORDED),
  );

  expect(input.slice(0, 7).map((item) => [item.id, firstText(item)?.slice(0, 18)])).toEqual([
    [expect.stringMatching(/^msg_/), "You are an example"],
    ["msg_dev_2", "<skills_instructio"],
    ["msg_ctx_1", "# AGENTS.md instru"],
    ["msg_user_1", "Revised question."],
    [expect.stringMatching(/^msg_/), "Another language m"],
    ["msg_user_2", "Second question."],
    ["msg_asst_2", "Second answer."],
  ]);
  expect(firstText(input.at(-1))).toBe("Next.");
});

// Codex restores the history before it seeds the count and chooses the turn (`apply_rollout_reconstruction`, then
// `last_token_info_from_rollout`, session/mod.rs L2043-2070), and counts retained reasoning before the last
// instruction boundary of that history (history.rs L1358-1382): a reasoning item of the first turn counts once a
// second user turn stands behind it, and counts for nothing again once a rollback drops that turn. The fixture's
// only usage is a kept record, so the count is the retained reasoning alone; a 4000-character signature is 588
// tokens by Codex's estimate against a limit of 500.
test("a rolled-back second turn leaves the first turn's reasoning uncounted: the asked user turn runs, where the standing second turn compacts", async () => {
  const document = await readFixtureDocument("reasoning-and-custom-tool.jsonl");
  const { path, lines } = keptRollout(document);
  const steps = rootTrajectory(document.trajectory).steps;
  const reasoned = steps.findIndex((step) =>
    (step.content ?? []).some((part) => part.type === "reasoning"),
  );
  const user = steps.find((step) => step.source === "user");
  const kept = user === undefined ? undefined : extensionOf<StepExtension>(user)?.items[0];
  if (reasoned < 0 || kept === undefined)
    throw new Error("the fixture has a reasoning step and a kept user item");
  const signed = (signature: string): SessionDocument =>
    withSteps(document, (all) =>
      all.map((step, index) => {
        if (index !== reasoned) return step;

        const record = extensionOf<StepExtension>(step);
        if (record === undefined) throw new Error("the reasoning step keeps no record");

        return {
          ...step,
          content: (step.content ?? []).map((part) =>
            part.type === "reasoning"
              ? { ...part, reasoning: { ...part.reasoning, signature } }
              : part,
          ),
          extensions: {
            [VERBATIM_EXTENSION_NAMESPACE]: {
              ...record,
              items: record.items.map((item) =>
                item.item.type === "reasoning"
                  ? { ...item, item: { ...item.item, encrypted_content: signature } }
                  : item,
              ),
            } as unknown as JsonObject,
          },
        };
      }),
    );
  // A second user turn kept at ordinals 13 and 14, and a rollback of one turn at 15 where asked.
  const secondTurn = (target: SessionDocument, rolledBack: boolean): SessionDocument => {
    const second: Step = {
      source: "user",
      content: [{ type: "text", text: "Second." }],
      extensions: {
        [VERBATIM_EXTENSION_NAMESPACE]: {
          items: [
            {
              line: { ...kept.line, timestamp: "2026-03-04T15:02:00.000Z", ordinal: 14 },
              item: {
                type: "message",
                role: "user",
                content: [{ type: "input_text", text: "Second." }],
                id: "msg_user_2",
              },
            },
          ],
        } as unknown as JsonObject,
      },
    };
    const events = [
      {
        timestamp: "2026-03-04T15:01:59.000Z",
        ordinal: 13,
        type: "event_msg",
        payload: { type: "task_started", turn_id: "00000000-0000-4000-8000-0000000000c2" },
      },
      ...(rolledBack
        ? [
            {
              timestamp: "2026-03-04T15:02:01.000Z",
              ordinal: 15,
              type: "event_msg",
              payload: { type: "thread_rolled_back", num_turns: 1 },
            },
          ]
        : []),
    ];

    return withSteps(planted(target, [...path, "lines"], [...lines, ...events]), (all) => [
      ...all,
      second,
    ]);
  };
  const long = "s".repeat(4000);
  await withPlacement({ "home/config.toml": "model_auto_compact_token_limit = 500\n" }, (laid) => {
    const placement = { ...PLACEMENT, home: laid.home };
    const lastText = (target: SessionDocument) =>
      firstText(
        inputOf(
          deriveRequest(target, PROFILE, { type: "user", text: "Go on." }, placement, RECORDED),
        ).at(-1),
      );

    expect(lastText(secondTurn(signed(long), true))).toBe("Go on.");
    expect(lastText(signed(long))).toBe("Go on.");
    expect(lastText(secondTurn(signed("short"), true))).toBe("Go on.");
    expect(
      lastText(secondTurn(signed(long), false))?.startsWith("You are performing a CONTEXT"),
    ).toBe(true);
  });
});

test("a profile whose probe saw no compaction refuses a compaction turn past the limit and points at the live path", async () => {
  const document = await readFixtureDocument("text-turn.jsonl");
  const profile = { ...PROFILE, request: { ...PROFILE.request, compact: null } };

  await withPlacement({ "home/config.toml": "model_auto_compact_token_limit = 100\n" }, (laid) => {
    const placement = { ...PLACEMENT, home: laid.home };
    expect(() =>
      deriveRequest(document, profile, { type: "compact" }, placement, RECORDED),
    ).toThrow("no live compaction request; use --live");
  });
});

test("a second compaction carries forward what the first retained, and the blocks follow the history", async () => {
  const document = withSteps(await readFixtureDocument("compaction.jsonl"), (steps) => [
    ...steps,
    { source: "system", compaction: { summary: "Second summary." } },
  ]);
  const request = deriveRequest(
    document,
    PROFILE,
    { type: "user", text: "Third question." },
    PLACEMENT,
    RECORDED,
  );

  expect(heads(request)).toEqual([
    "You are an example c",
    "<skills_instructions",
    "# AGENTS.md instruct",
    "First question.",
    "Another language mod",
    "Second question.",
    "Second summary.",
    "<skills_instructions",
    "<environment_context",
    "Third question.",
  ]);
  expect(metadataOf(request)["x-codex-window-id"]).toBe("00000000-0000-4000-8000-000000000005:2");
});

// What Codex mints at the turn is what varies between two runs: a UUIDv7 is named whole with the prefix Codex
// spells it under, the v4 sampling request id under its key inside the turn metadata string, and the millisecond
// start inside that string; a date, a v4 elsewhere or a v5 id, or an ISO clock is nobody's, the control. The prefix is the token's: the word diff keeps `msg_` glued to the id's first
// segment, the v7 timestamp's top 32 bits, so a derived id minted in another 65.536-second window than the live one
// differs in that token, and a rule owning the bare id alone could not hold it (a build of 0.179.0 once reported
// the notes member's injected ids as derived differences for that reason); a prefix that differs, one side
// bare, or a prefix Codex spells no item under, is nobody's.
test.each([
  {
    first: "msg_019b5c2e-7c1a-7a2b-9f3e-0a1b2c3d4e5f",
    second: "msg_019b5c2e-7c1a-7a2b-9f3e-ffffffffffff",
    named: { start: 0, end: 40, kind: "minted-id" },
  },
  {
    first: "msg_019b5c2e-7c1a-7a2b-9f3e-0a1b2c3d4e5f",
    second: "msg_019b5c2f-0000-7000-8000-000000000000",
    named: { start: 0, end: 40, kind: "minted-id" },
  },
  {
    first: '"id":"fco_019b5c2e-7c1a-7a2b-9f3e-0a1b2c3d4e5f"',
    second: '"id":"fco_019b5c2f-0000-7000-8000-000000000000"',
    named: { start: 6, end: 46, kind: "minted-id" },
  },
  {
    first: '"turn_id":"019b5c2e-7c1a-7a2b-9f3e-0a1b2c3d4e5f"',
    second: '"turn_id":"019b5c2f-0000-7000-8000-000000000000"',
    named: { start: 11, end: 47, kind: "minted-id" },
  },
  {
    first: '"sampling_request_id":"d562d97e-9bd8-4f62-afaf-0d120eb55efb"',
    second: '"sampling_request_id":"396851ad-1c2e-4b7d-8e9f-0a1b2c3d4e5f"',
    named: { start: 23, end: 59, kind: "minted-id" },
  },
  {
    first: '{"turn_started_at_unix_ms":1798529927199,"model":"m"}',
    second: '{"turn_started_at_unix_ms":1798529999999,"model":"m"}',
    named: { start: 27, end: 40, kind: "turn-start" },
  },
  {
    first: "1798603765.1653333",
    second: "1798603771.5691824",
    named: { start: 0, end: 18, kind: "create-time" },
  },
])("$first against $second is named $named.kind", ({ first, second, named }) => {
  expect(unstableSpan(vary(first, second))).toEqual(named);
});

test.each([
  { first: "on Sat Dec 27 2026 the run", second: "on Sat Dec 28 2026 the run" },
  {
    first: "msg_019b5c2e-7c1a-7a2b-9f3e-0a1b2c3d4e5f",
    second: "fco_019b5c2e-7c1a-7a2b-9f3e-0a1b2c3d4e5f",
  },
  {
    first: "msg_019b5c2e-7c1a-7a2b-9f3e-0a1b2c3d4e5f",
    second: "019b5c2f-0000-7000-8000-000000000000",
  },
  {
    first: "external_019b5c2e-7c1a-7a2b-9f3e-0a1b2c3d4e5f",
    second: "external_019b5c2f-7c1a-7a2b-9f3e-0a1b2c3d4e5f",
  },
  {
    first: "thread 019b5c2e-7c1a-4a2b-9f3e-0a1b2c3d4e5f started",
    second: "thread 019b5c2e-7c1a-4a2b-9f3e-ffffffffffff started",
  },
  {
    first: "msg_019b5c2e-7c1a-5a2b-9f3e-0a1b2c3d4e5f",
    second: "msg_019b5c2e-7c1a-5a2b-9f3e-ffffffffffff",
  },
  { first: "at 2026-03-04T09:00:07.000Z the run", second: "at 2026-03-04T09:00:12.000Z the run" },
  { first: "count 1798603765 so far", second: "count 1798603771 so far" },
])("$first against $second is nobody's", ({ first, second }) => {
  expect(unstableSpan(vary(first, second))).toBeUndefined();
});

// Codex XML-escapes the cwd inside `<cwd>` and the workspace roots inside `<root>` (environment.rs,
// environment_context.rs at the tag) and prints it raw everywhere else, so a path holding one of the five
// characters reads two ways in one request; the escaped site wins where its tag precedes the value, the raw site
// elsewhere, and a plain path marks the same way (the escaped spelling is the raw one).
test("the cwd slot has an XML-escaped form under <cwd> and <root> and the raw form elsewhere, marked and filled both ways", () => {
  const path = "/home/example/a&b <c> 'd' \"e\"";
  const escaped = "/home/example/a&amp;b &lt;c&gt; &apos;d&apos; &quot;e&quot;";
  const render = rendererOf({ slots: ["cwd"], slotSite });

  const live = `<cwd>${escaped}</cwd>\n<filesystem><workspace_roots><root>${escaped}</root></workspace_roots></filesystem>\n# AGENTS.md instructions for ${path}\n{"cmd":"cat ${path}/notes.txt"}`;
  const marked = findSlots(live, { cwd: path }, render);
  expect(marked).toEqual({
    text: `<cwd>{cwd:xml}</cwd>\n<filesystem><workspace_roots><root>{cwd:xml}</root></workspace_roots></filesystem>\n# AGENTS.md instructions for {cwd}\n{"cmd":"cat {cwd}/notes.txt"}`,
    slots: ["cwd"],
  });
  expect(fillSlots(marked, { cwd: path }, render)).toBe(live);
  expect(fillSlots(marked, { cwd: "/plain/path" }, render)).toBe(
    live.replaceAll(escaped, "/plain/path").replaceAll(path, "/plain/path"),
  );

  // A plain path marks the tagged sites by their form too, so a later fill with a path that needs escaping lands.
  const plain = findSlots("<cwd>/plain/path</cwd> and /plain/path", { cwd: "/plain/path" }, render);
  expect(plain.text).toBe("<cwd>{cwd:xml}</cwd> and {cwd}");
});

test("GAPS.md's unstable rows for codex are the kinds the rules name", () => {
  // The grammar names a kind once per rule, the minted id once per prefix; the rows name each kind once.
  expect([...gapRows("codex", "unstable")].sort()).toEqual([...new Set(unstableSpan.kinds)].sort());
});

// The repository skill root and the project document are read under the tree and named where the harness has them,
// at the claim a live run shows the tree at; nothing in the request names the tree's own path.
test("a repository skill root and the project document are read under the tree and named under the workspace the session claims", async () => {
  await withPlacement(
    {
      "workspace/.agents/skills/greet/SKILL.md": "---\nname: greet\ndescription: Greets.\n---\n",
      "workspace/AGENTS.md": "# Project\n\nBe brief.\n",
    },
    (placement) => {
      const claimed = { ...placement, workspace: "/home/example/project" };

      const request = deriveRequest(fresh(), PROFILE, { type: "user", text: "Hi." }, claimed, {});
      const all = JSON.stringify(inputOf(request));

      expect(all).toContain("/home/example/project/.agents/skills");
      expect(all).toContain("Be brief.");
      expect(all).not.toContain(placement.tree);
    },
  );
});

// A v7 id's first group is the top 32 bits of its clock, so two ids minted 65,536 ms apart differ there, under the
// `msg_` the word diff keeps with the group; a build read inexact on such a turn by the clock.
test("a minted id whose first group moved under its prefix is the grammar's own, the pair trimmed to the id", () => {
  const first = "item msg_01a2c41f-0000-7000-8000-000000000001 sent";
  const across = "item msg_01a2c420-0000-7000-8000-000000000002 sent";

  expect(ownedThroughout(first, across, variations(first, across), { unstableSpan })).toBe(true);
});

// Codex sends a stored reasoning item back with `content: null` when the rollout holds the key as null or not at
// all (both read as a summary-only part), and with the list when it holds one (measured on 0.179.0, GAPS
// `reasoning-content`); the rollout keeps its own spelling, which the projection alone changes.
test("a stored reasoning item is sent with content null when the rollout holds null or no content key, and with the list when it holds one", async () => {
  const reasoningSent = (document: SessionDocument) =>
    inputOf(
      deriveRequest(document, PROFILE, { type: "user", text: "Next." }, PLACEMENT, RECORDED),
    ).filter((item) => item.type === "reasoning");
  const absent = linesOf(join(FIXTURES, "local-shell.jsonl")).map((line) => {
    if (line.payload.type !== "reasoning") return line;

    const { content: _dropped, ...payload } = line.payload;

    return { ...line, payload };
  });

  expect(reasoningSent(await readFixtureDocument("local-shell.jsonl"))).toEqual([
    expect.objectContaining({ id: "rs_0001", content: null }),
  ]);
  expect(reasoningSent(await readFixtureDocument("web-search.jsonl"))).toEqual([
    expect.objectContaining({
      id: "rs_0001",
      content: [{ type: "reasoning_text", text: "Searching, then opening the page." }],
    }),
  ]);
  await withHome(async (home) => {
    const document = await read(writeRollout(join(home, "absent"), absent));
    const step = rootTrajectory(document.trajectory).steps[3];
    const record = step?.extensions?.[VERBATIM_EXTENSION_NAMESPACE] as StepExtension | undefined;
    const [kept] = record?.items ?? [];

    expect(kept?.item.type).toBe("reasoning");
    expect(kept?.item).not.toHaveProperty("content");
    expect(reasoningSent(document)).toEqual([
      expect.objectContaining({ id: "rs_0001", content: null }),
    ]);
  });
});
