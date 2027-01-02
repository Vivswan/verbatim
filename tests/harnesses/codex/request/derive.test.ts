// What the derived request would get wrong silently: the stored base item sent where Codex sends its own, or
// under an id other than the one Codex derives from the thread and the text; an item's passthrough leaking into
// `input`; a compaction's replaced history still present (or a compaction the writer honours and the derivation
// ignores); the turn item in the wrong shape (an id on the compaction prompt, none on the user's text); the
// thread id missing from the cache key or the metadata; a slot the caller fixed overridden; a block Codex injects
// at the turn missing (every block for a trajectory no Codex session wrote, the block whose state moved for a
// moved placement or another day), or one injected where the world stands.

import { expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { getInUnsafe, setInUnsafe, updateInUnsafe } from "@thi.ng/paths";
import { omit, pick } from "es-toolkit";
import { v5, validate } from "uuid";
import { rootTrajectory } from "../../../../src/atif/document/model.ts";
import {
  type Action,
  type ContentPart,
  type Step,
  VERBATIM_EXTENSION_NAMESPACE,
} from "../../../../src/atif/document/records.ts";
import { parseAtifV2 } from "../../../../src/atif/v2/read.ts";
import { harness } from "../../../../src/harnesses/codex/harness/harness.ts";
import {
  COMPACTION_TURN_TEXT,
  type InjectedKind,
  type StepExtension,
} from "../../../../src/harnesses/codex/harness/records.ts";
import {
  deriveRequest,
  placementPaths,
  slotSite,
} from "../../../../src/harnesses/codex/request/derive.ts";
import { fragmentHash } from "../../../../src/harnesses/codex/resumed/updates.ts";
import { read } from "../../../../src/harnesses/codex/session/read.ts";
import { extensionOf } from "../../../../src/harnesses/codex/store/util.ts";
import { MIRROR, NO_TURN_LINE } from "../../../../src/harnesses/codex/walk/reasons.ts";
import { unsupportedFields } from "../../../../src/harnesses/codex/walk/walk.ts";
import { writeLessRefused } from "../../../../src/harnesses/contract/harness/harness.ts";
import type {
  Placement,
  SessionDocument,
  Turn,
} from "../../../../src/harnesses/contract/records/records.ts";
import { withoutFields } from "../../../../src/harnesses/contract/walk/paths.ts";
import { UnsupportedFieldsError } from "../../../../src/harnesses/contract/walk/walk.ts";
import { alignRequest } from "../../../../src/profile/measure/compare.ts";
import {
  fillSlots,
  findSlots,
  type MeasuredFields,
  markLive,
  rendererOf,
} from "../../../../src/profile/measure/slots.ts";
import { freshDocument } from "../../../../src/profile/probe/runner/run.ts";
import type { LiveRequest, Profile } from "../../../../src/profile/store/records.ts";
import { openaiResponses } from "../../../../src/request/openai-responses.ts";
import type { Request } from "../../../../src/request/records.ts";
import { type JsonObject, type JsonValue, mapStrings } from "../../../../src/shared/json.ts";
import { ownProfile } from "../../../helpers/contract/profile-reads.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { censusNotes } from "../../../helpers/profile/census.ts";
import { withoutOrigins } from "../../../request/fixtures.ts";
import { planted, without } from "../../census/record-contract.ts";
import {
  baseStep,
  inserting,
  linesOf,
  MIRROR_PATH,
  PROFILE,
  REVERTED,
  readFixtureDocument,
  replacing,
  WORKSPACE,
  withHome,
  withModel,
  withSteps,
  writeInto,
  writeRollout,
} from "../harness/fixtures.ts";
import {
  bodyOf,
  FIXTURES,
  FRESH_THREAD,
  firstText,
  fresh,
  injectedOf,
  inputOf,
  instructionsItemOf,
  instructionsTextOf,
  isUuid,
  keptRollout,
  legacyOf,
  metadataOf,
  PASSTHROUGH,
  PLACEMENT,
  PROFILE_LITE,
  PROFILE_OPENAI,
  PROFILE_V2,
  RECORDED,
  requestFor,
  SKILLS_INTRO,
  texts,
  withPlacement,
  worldStatePath,
} from "./helpers.ts";

setDefaultTimeout(STORE_CAP);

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
const LEGACY_TOOLS_ID = "at_1e264177-5343-5a7a-a50a-b97f6850452f";

const LEGACY_BASE_ID = "msg_ec00e1ff-5b98-5846-8c25-09ccc0de4bbe";

const TOOLS_BLOCK =
  "<tools>\nDeferred tool namespaces:\n- goals: Tools in the goals namespace.\n- message_user: Ask the user questions.\n</tools>";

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

test("a user turn at the recorded world: the base item under Codex's derived id, the stored items without passthrough, no injected item, then the turn's item with a fresh id", async () => {
  const document = await readFixtureDocument("text-turn.jsonl");
  const request = await requestFor(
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

// The build derives the first turn from the session before it, the probe runner's fresh document (a model and a
// provider on no steps). The walk refuses the model's name by its path (session_meta carries the provider and no
// model), so the build and the CLI's request take the one drop and ask under the slot's model, the document's
// where the slots name none, the provider standing.
test("the probe's fresh document, a model and a provider on no steps, has its model name refused and derives through the one drop under the slot's model", async () => {
  const document = freshDocument(FRESH_THREAD, "codex", "m", "openai");
  const direct = () =>
    deriveRequest(
      document,
      ownProfile(PROFILE_OPENAI),
      { type: "user", text: "x" },
      PLACEMENT,
      RECORDED,
    );

  expect(direct).toThrow(UnsupportedFieldsError);
  expect(direct).toThrow(`agent.model.name: ${NO_TURN_LINE}`);
  const request = await requestFor(
    document,
    PROFILE_OPENAI,
    { type: "user", text: "x" },
    PLACEMENT,
    RECORDED,
  );
  expect(bodyOf(request).model).toBe("m");
});

// A document naming no model, with no kept turn context, asks for the model of the live body Codex sends: the
// body's literal (the wire's own rewriting of the requested string), the body chosen after the compaction
// threshold (a compact turn below it sends the ordinary body, with no compaction body stored), and a marked leaf
// filled with the profile's own, its surrounding text kept. The fixture profile was built for one model and its
// body spells another, so the fallbacks are told apart.
test("a document naming no model asks for the chosen live body's model: its literal, the ordinary body's under a compact turn below the threshold, and a marked leaf filled with the profile's own", () => {
  const slots = { ...RECORDED, model: undefined };
  const user = { type: "user", text: "x" } as const;
  const bodyModel = (model: string, compact = PROFILE.request.compact): Profile => ({
    ...PROFILE,
    request: {
      ...PROFILE.request,
      turn: { ...PROFILE.request.turn, body: { ...PROFILE.request.turn.body, model } },
      compact,
    },
  });
  const literal = String(PROFILE.request.turn.body.model);

  expect(deriveRequest(stepless(fresh()), ownProfile(PROFILE), user, PLACEMENT, slots).model).toBe(
    literal,
  );
  expect(
    deriveRequest(
      stepless(fresh()),
      ownProfile(bodyModel(literal, null)),
      { type: "compact" },
      PLACEMENT,
      slots,
    ).model,
  ).toBe(literal);
  expect(
    deriveRequest(stepless(fresh()), ownProfile(bodyModel("{model}")), user, PLACEMENT, slots)
      .model,
  ).toBe(PROFILE.model);
  expect(
    deriveRequest(
      stepless(fresh()),
      ownProfile(bodyModel("openai/{model}")),
      user,
      PLACEMENT,
      slots,
    ).model,
  ).toBe(`openai/${PROFILE.model}`);
});

test("a request read off the wire with a custom tool call is placed by the call id its items carry: the call and its output name the action, the reasoning and the reply their steps", async () => {
  const document = await readFixtureDocument("reasoning-and-custom-tool.jsonl");
  const root = rootTrajectory(document.trajectory);
  const derived = await requestFor(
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

  expect(kinds.slice(4, 8)).toEqual(["reasoning", "tool_call", "tool_result", "text"]);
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
  // implies (the first reply and the compaction's own summary reply replaced), as ATIF spells it. A base step
  // stands first so the order-based map, which knows no origins, has a step for the base item Codex rebuilds
  // (the read rollout holds none).
  const document = withSteps(read_, (steps) => [
    baseStep(BASE_TEXT),
    ...steps.map((step) =>
      step.compaction === undefined
        ? step
        : { ...step, compaction: { ...step.compaction, step_id_start: 5, step_id_end: 6 } },
    ),
  ]);
  const root = rootTrajectory(document.trajectory);
  const derived = await requestFor(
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
    { from: "step", step: 7 },
    { from: "step", step: 8 },
    { from: "step", step: 9 },
  ]);
  expect(placed.slice(7)).toEqual([undefined, undefined, undefined]);
});

test("a request read off the wire that sends one agent step as several items is placed as one run: the step's text, empty, and text items name it, and the next step's lone empty item joins the run, no boundary telling the two steps apart", async () => {
  const document = await readFixtureDocument("two-messages.jsonl");
  const root = rootTrajectory(document.trajectory);
  const derived = await requestFor(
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
// part, the text takes the step, whether or not a compaction has retained the message. A system step with such
// content is written as a user message (the block's role) and would read back as the person's, so the walk
// refuses it (SOURCE_BY_TEXT) and no derivation reaches it.
const MIXED_CONTENT = [
  { type: "text", text: "<environment_context>\n</environment_context>" },
  { type: "text", text: "Hello" },
] as const;

const MIXED_REPLY: Step = { source: "agent", content: [{ type: "text", text: "Hi." }] };

const MIXED_COMPACTION: Step = { source: "system", compaction: { summary: "They said hello." } };

test.each([
  ["a user step", [{ source: "user", content: [...MIXED_CONTENT] } as Step, MIXED_REPLY]],
  [
    "a user step retained across a compaction",
    [{ source: "user", content: [...MIXED_CONTENT] } as Step, MIXED_REPLY, MIXED_COMPACTION],
  ],
])(
  "a stored message of %s holding an injected block beside an ordinary text keeps the block's kind on its own part, the text taking the step",
  async (_name, steps) => {
    const document = withSteps(fresh(), () => steps);
    const derived = await requestFor(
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

// The sandbox lays what the list names, so a file config.toml named relative to itself was absent there, and Codex
// stopped on it before any turn (measured in the fence). A home with no config.toml, or one naming an absolute
// file, which both sides read where it stands, lists the fixed paths alone; a name that walks above its root by its
// text, or a directory (which the layout would otherwise copy whole), refuses before any layout.
test("placementPaths lists the fixed home paths, then the compaction prompt file config.toml names under the harness home or, after a ~, the user home; no key or an absolute one adds nothing; one above its root or a directory refuses", async () => {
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
    { root: "userHome", path: "prompts/compact.md" },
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

test("a trajectory no Codex session wrote gets every block Codex injects at the turn: one developer item with the skills and permissions blocks, one user item with the environment block, between the history and the turn", async () => {
  const request = await requestFor(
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
  const items = async (document: SessionDocument, profile: Profile, placement = PLACEMENT) =>
    inputOf(
      await requestFor(document, profile, { type: "user", text: "Go on." }, placement, RECORDED),
    )
      .map((item) => [
        item.role,
        ...texts(item).map((text) => text.split("\n").slice(0, 2).join(" ")),
      ])
      .filter(([role]) => role !== "assistant");
  const listed = withSteps(fresh(), listingHistory);

  // The environment stands in its section's place on a turn that loads no AGENTS.md text, between the
  // permissions and the deferred namespaces, so the update is an item of its own on the plain route and joins the
  // namespaces block on the lite one.
  expect((await items(listed, PROFILE)).slice(-5)).toEqual([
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
  expect((await items(listed, PROFILE_LITE)).slice(-3)).toEqual([
    ["user", "<environment_context>   <cwd>/home/example/project</cwd>"],
    ["developer", "<tools> Deferred tool namespaces:", "<skills_instructions> ## Skills update"],
    ["user", "Go on."],
  ]);
  const plain = await requestFor(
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
  await withPlacement({ "home/skills/greet/SKILL.md": GREET_SKILL }, async (laid) => {
    const laidItems = await items(listed, PROFILE, laid);

    expect(laidItems.at(-4)?.[1]).toBe("<skills_instructions> ## Skills");
    expect(
      texts(
        inputOf(
          await requestFor(listed, PROFILE, { type: "user", text: "Go on." }, laid, RECORDED),
        ).at(-4),
      )[0],
    ).toContain("- greet: (file: r0/greet/SKILL.md)");
    expect(laidItems.at(-2)).toEqual(["developer", "<skills_instructions> ## Skills update"]);
  });

  // No skills text in the history: nothing to read as a listing.
  const unlisted = withSteps(fresh(), () => listingHistory().slice(1));
  expect(
    (await items(unlisted, PROFILE)).some((item) =>
      item.includes("<skills_instructions> ## Skills update"),
    ),
  ).toBe(false);

  // A stored section standing without a body; the same section with its instructions off, or a body, or gone.
  const document = await readFixtureDocument("text-turn.jsonl");
  const section = [...worldStatePath(document, true), "skills"];
  const drawn = async (edited: SessionDocument) =>
    (await items(edited, PROFILE)).some((item) =>
      item.includes("<skills_instructions> ## Skills update"),
    );
  expect(await drawn(planted(document, section, { includeInstructions: true }))).toBe(false);
  expect(await drawn(planted(document, section, { body: null, includeInstructions: true }))).toBe(
    false,
  );
  expect(await drawn(planted(document, section, { includeInstructions: false }))).toBe(true);
  expect(
    await drawn(
      planted(document, section, { body: "listed elsewhere", includeInstructions: true }),
    ),
  ).toBe(true);
  expect(await drawn(without(document, section))).toBe(true);

  // A history of a listing and an answer, no user turn: no turn reference, so the window opens anew.
  const opened = withSteps(fresh(), () => [
    listingHistory()[0] as Step,
    listingHistory()[2] as Step,
  ]);
  expect(
    (await items(opened, PROFILE_LITE)).some((item) =>
      item.includes("<skills_instructions> ## Skills update"),
    ),
  ).toBe(false);
});

// Codex restores the capability roots a session_meta names (`get_selected_capability_roots`, `history/src/lib.rs`)
// and discovers skills under them (`ext/skills/src/provider/executor.rs`), which can change the selected-environment
// skills catalog it renders where the derivation renders the update, so a thread naming any refuses by name; none,
// or an empty list, derives.
//
// A fresh thread's header is the exemplar's (write.ts freshMeta), its roots and its dynamic tools included, so
// the derivation reads both off the header it lays, not off a kept record alone.
test("a session_meta naming selected capability roots refuses by name; an empty list derives; a fresh thread's exemplar naming roots or dynamic tools refuses the same way", async () => {
  const document = await readFixtureDocument("text-turn.jsonl");
  const rootsPath = [...keptRollout(document).path, "meta", "payload", "selected_capability_roots"];
  const root = {
    id: "example-root",
    location: { type: "environment", environmentId: "local", path: "/home/example/selected" },
  };
  const derive = (edited: SessionDocument) =>
    requestFor(edited, PROFILE, { type: "user", text: "x" }, PLACEMENT, RECORDED);

  await expect(derive(planted(document, rootsPath, [root]))).rejects.toThrow(
    "session_meta.selected_capability_roots names 1 root(s), which can change the selected-environment skills catalog Codex renders where the derivation renders the update; no fenced run measured one, so use --live",
  );
  await expect(derive(planted(document, rootsPath, [root, root]))).rejects.toThrow(
    "names 2 root(s)",
  );
  expect(inputOf(await derive(planted(document, rootsPath, [])))).toHaveLength(6);

  const laying = (field: string, value: JsonValue): Profile =>
    setInUnsafe(PROFILE_OPENAI, ["exemplars", "session_meta", "payload", field], value);
  const freshThread = freshDocument(FRESH_THREAD, "codex", "m", "openai");
  const deriveFresh = (profile: Profile) =>
    requestFor(freshThread, profile, { type: "user", text: "x" }, PLACEMENT, RECORDED);
  const tool = {
    type: "function",
    name: "x",
    description: "d",
    inputSchema: {},
    deferLoading: true,
  };

  await expect(deriveFresh(laying("selected_capability_roots", [root]))).rejects.toThrow(
    "session_meta.selected_capability_roots names 1 root(s)",
  );
  await expect(deriveFresh(laying("dynamic_tools", [tool]))).rejects.toThrow(
    "the thread restores 1 dynamic tool(s) from session_meta.dynamic_tools",
  );
  // The restored tools read the checkpoints the derive's one scan loads: a fresh compaction (an owned clear, the
  // exemplar's snapshot under the written id) before the kept checkpoint without a snapshot is out of sight under
  // the fixture's paginated header, so the header's list is restored and refuses; under a legacy header every
  // checkpoint loads and the clear stands. The clear goes before the kept compaction's summary reply, so the
  // reply's usage record stays right before the kept line and the kept record stands (GAPS `compaction-usage`).
  const compacted = await readFixtureDocument("compaction.jsonl");
  const toolsPath = [...keptRollout(compacted).path, "meta", "payload", "dynamic_tools"];
  const keptAt =
    compacted.trajectory.trajectories[0]?.steps.findIndex(
      (step) => step.compaction !== undefined,
    ) ?? -1;
  const cleared = withSteps(planted(compacted, toolsPath, [tool]), (steps) => [
    ...steps.slice(0, keptAt - 1),
    { source: "system", compaction: { summary: "Cleared." } },
    ...steps.slice(keptAt - 1),
  ]);
  await expect(derive(cleared)).rejects.toThrow(
    "the thread restores 1 dynamic tool(s) from session_meta.dynamic_tools",
  );
  await expect(derive(legacyOf(cleared))).resolves.toBeDefined();
});

// The runtime a resumed thread runs under is its rollout's (`multi_agent_version_from_items`, history/src/lib.rs):
// the newest loaded turn context's or compaction checkpoint's `multi_agent_version`, never the writer's version,
// which a resume copies into its thread metadata alone. Under another runtime than the probe's the world differs from the profile's
// (measured on 0.180.0 on a v2 thread: the usage hint and the mode re-sent, the collaboration namespace kept, no
// multi_agent_v1 listed); a compaction runs before the world is diffed and derived exact on such a thread.
test(
  [
    "a kept thread resuming under another multi-agent runtime than the profile's probe threads refuses a user",
    "turn by name, whatever version wrote it, and compacts as today; the newest turn context or checkpoint",
    "decides, and a rollout naming none resumes under v1",
  ].join(" "),
  async () => {
    const lite = await readFixtureDocument("lite.jsonl");
    const runtimeAt = (
      document: SessionDocument,
      type: string,
      last = false,
    ): (string | number)[] => {
      const { path, lines } = keptRollout(document);
      const matches = (line: { type: string }) => line.type === type;
      const index = last ? lines.findLastIndex(matches) : lines.findIndex(matches);

      return [...path, "lines", index, "payload", "multi_agent_version"];
    };
    const derive = (
      document: SessionDocument,
      turn: Turn,
      profile = PROFILE_LITE,
      home = PLACEMENT.home,
    ) => requestFor(document, profile, turn, { ...PLACEMENT, home }, RECORDED);
    const user: Turn = { type: "user", text: "x" };
    const refused = (source: string) =>
      `the thread resumes under the v2 multi-agent runtime (${source}) where the profile's probe threads ran under v1`;
    const v2 = planted(lite, runtimeAt(lite, "turn_context"), "v2");
    const versionPath = [...keptRollout(lite).path, "meta", "payload", "cli_version"];
    const byContext = refused("the kept turn context's multi_agent_version");

    await expect(derive(v2, user)).rejects.toThrow(byContext);
    await expect(derive(planted(v2, versionPath, "0.179.0"), user)).rejects.toThrow(byContext);
    expect(
      inputOf(await derive(without(lite, runtimeAt(lite, "turn_context")), user)),
    ).toHaveLength(7);
    await withPlacement(
      { "home/config.toml": "model_auto_compact_token_limit = 128\n" },
      async (laid) => {
        const compaction = await derive(v2, { type: "compact" }, PROFILE_LITE, laid.home);

        expect(firstText(inputOf(compaction).at(-1))).toBe(PROFILE_LITE.wrapping.compaction_prompt);
      },
    );
    const compacted = await readFixtureDocument("compaction.jsonl");
    const checkpoint = compacted.trajectory.trajectories[0]?.steps.findIndex(
      (step) => step.compaction !== undefined,
    );
    const resumePath = [
      "trajectories",
      0,
      "steps",
      checkpoint ?? -1,
      "extensions",
      VERBATIM_EXTENSION_NAMESPACE,
      "compacted",
      "payload",
      "resume_metadata",
    ];
    const checkpointed = planted(compacted, resumePath, { multi_agent_version: "v2" });

    expect(firstText(inputOf(await derive(checkpointed, user, PROFILE)).at(-1))).toBe("x");
    await expect(
      derive(without(checkpointed, runtimeAt(checkpointed, "turn_context", true)), user, PROFILE),
    ).rejects.toThrow(
      refused("the kept compaction checkpoint's resume_metadata.multi_agent_version"),
    );
  },
);

// The v2 runtime's two sections, measured in the fence on 0.180.0 on v2 probe threads and ported from
// `context/world_state/multi_agent_usage_hint.rs` and `multi_agent_mode.rs`: a fresh window carries the usage hint
// and the mode as developer items behind the developer blocks; a resumed thread re-sends the hint standalone where
// the stored fingerprint differs from the current text's (with none stored, where the history retains no developer
// item of that text), and the mode where the stored section is not the explicit mode under the current fingerprint
// or the history retains no mode fragment. The current text counts the `[agents]` thread limit plus one
// (`resolve_multi_agent_v2_config`; measured: a limit of 2 prints 3 slots), the profile's count with none set.
test(
  [
    "under a v2 profile a fresh window carries the usage hint and the mode fragment behind the developer",
    "blocks; a v2 rollout of an older version resumes with nothing re-sent while its stored fingerprints",
    "stand, the hint where its fingerprint or the [agents] limit moved, the mode where its section moved, and",
    "a compaction carries neither",
  ].join(" "),
  async () => {
    const user: Turn = { type: "user", text: "x" };
    const heads = (items: JsonObject[]) =>
      items.map((item) => [item.type, item.role, ...texts(item).map((text) => text.slice(0, 18))]);
    const opened = await requestFor(fresh(), PROFILE_V2, user, PLACEMENT, RECORDED);

    expect(heads(inputOf(opened))).toEqual([
      ["additional_tools", "developer"],
      ["message", "developer", LITE_BASE_TEXT.slice(0, 18)],
      ["message", "developer", "<skills_instructio", "<permissions instr", "<tools>\nDeferred t"],
      ["message", "developer", "<multi_agent_role>"],
      ["message", "developer", "<multi_agent_mode>"],
      ["message", "user", "<environment_conte"],
      ["message", "user", "x"],
    ]);
    expect(opened.messages?.slice(3, 5).map((message) => message.origin)).toEqual([
      { from: "injected", kind: "multi_agent_role" },
      { from: "injected", kind: "multi_agent_mode" },
    ]);
    const role = texts(inputOf(opened)[3])[0] ?? "";
    const slots = (count: number) =>
      `There are ${count} available concurrency slots, meaning that up to ${count} agents can be active at once, including you.`;
    expect(role).toContain(slots(4));

    const document = await readFixtureDocument("multi-agent.jsonl");
    const derive = (
      turned: SessionDocument,
      turn: Turn = user,
      home = PLACEMENT.home,
      profile = PROFILE_V2,
    ) => requestFor(turned, profile, turn, { ...PLACEMENT, home }, RECORDED);
    const injected = (request: Request) => heads(inputOf(request).slice(8, -1));
    const state = worldStatePath(document, true);
    const hint = [...state, "multi_agent_usage_hint"];
    const mode = [...state, "multi_agent_mode"];
    const moved = "0".repeat(40);
    const roleItem = ["message", "developer", "<multi_agent_role>"];
    const modeItem = ["message", "developer", "<multi_agent_mode>"];
    // The kept prefix in place, its own hint and mode items among it, nothing injected, the turn last.
    expect(heads(inputOf(await derive(document))).map((head) => head[2] ?? head[0])).toEqual([
      "additional_tools",
      LITE_BASE_TEXT.slice(0, 18),
      "<skills_instructio",
      "<multi_agent_role>",
      "<multi_agent_mode>",
      "# AGENTS.md instru",
      "Say hello.",
      "Hello from the lit",
      "x",
    ]);
    // The mode section compares its own stored pair against the current mode and the current hint's fingerprint,
    // never the stored hint, so a stored hint alone moved re-sends the hint alone, and the pair moved re-sends both.
    const rehinted = await derive(planted(document, hint, moved));
    expect(injected(rehinted)).toEqual([roleItem]);
    expect(texts(inputOf(rehinted)[8])[0]).toBe(role);
    const remoded = planted(document, [...mode, "usage_hint_hash"], moved);
    expect(injected(await derive(remoded))).toEqual([modeItem]);
    expect(injected(await derive(planted(remoded, hint, moved)))).toEqual([roleItem, modeItem]);
    expect(injected(await derive(planted(document, [...mode, "mode"], "proactive")))).toEqual([
      modeItem,
    ]);
    // No stored fingerprint: the history's own hint item, the section's legacy fragment, stands for it while it is
    // the current text; another current text re-sends the hint, the mode standing under the new fingerprint.
    expect(injected(await derive(without(document, hint)))).toEqual([]);
    const another = "<multi_agent_role>Another role text.</multi_agent_role>";
    const retyped = setInUnsafe(
      PROFILE_V2,
      ["request", "turn", "body", "input", 3, "content", 0, "text"],
      another,
    ) as Profile;
    const rehashed = planted(
      without(document, hint),
      [...mode, "usage_hint_hash"],
      fragmentHash(another),
    );
    expect(injected(await derive(rehashed, user, PLACEMENT.home, retyped))).toEqual([roleItem]);
    // A laid home is a moved home, whose skills block is re-injected ahead (the test below); the hint follows it
    // as an item of its own, the mode after it.
    const skillsItem = ["message", "developer", "<skills_instructio"];
    await withPlacement(
      { "home/config.toml": "[agents]\nmax_concurrent_threads_per_session = 2\n" },
      async (laid) => {
        const limited = await derive(document, user, laid.home);

        expect(injected(limited)).toEqual([skillsItem, roleItem, modeItem]);
        expect(texts(inputOf(limited)[9])[0]).toBe(role.replace(slots(4), slots(3)));
      },
    );
    await withPlacement({ "home/config.toml": "[agents]\nmax_threads = 3\n" }, async (laid) => {
      expect(injected(await derive(document, user, laid.home))).toEqual([skillsItem]);
      await expect(derive(document, user, laid.home, retyped)).rejects.toThrow(
        "the home sets the agents thread limit and the profile's multi_agent_role block carries no concurrency slots sentence",
      );
    });
    await withPlacement(
      { "home/config.toml": "model_auto_compact_token_limit = 128\n" },
      async (laid) => {
        // Both fingerprints moved, so a section rendered by mistake would show: the compaction runs before the
        // world is diffed (`run_pre_sampling_compact` before `record_step_context`), and carries the kept pair alone.
        const compaction = inputOf(
          await derive(planted(remoded, hint, moved), { type: "compact" }, laid.home),
        );
        const blocks = compaction.flatMap(texts).filter((text) => text.startsWith("<multi_agent_"));

        expect(blocks.map((text) => text.slice(0, 18))).toEqual([
          "<multi_agent_role>",
          "<multi_agent_mode>",
        ]);
        expect(firstText(compaction.at(-1))).toBe(PROFILE_V2.wrapping.compaction_prompt);
      },
    );
    const context = keptRollout(document).lines.findIndex((line) => line.type === "turn_context");
    const runtime = [
      ...keptRollout(document).path,
      "lines",
      context,
      "payload",
      "multi_agent_version",
    ];
    await expect(derive(planted(document, runtime, "v1"))).rejects.toThrow(
      "the thread resumes under the v1 multi-agent runtime (the kept turn context's multi_agent_version) where the profile's probe threads ran under v2",
    );
  },
);

// The two items' passthrough under a provider that keeps it (a live body carrying the passthrough, as the built-in
// provider's does): the kinds Codex stamps (`MultiAgentRoleInstructions::KIND` in
// prompts/src/multi_agent_instructions.rs, `multi_agent_mode_instructions.rs`) under the collaboration namespace as
// their provenance, which the launcher's provider strips, so no fenced profile of it shows them.
test("under a v2 profile whose provider keeps the passthrough, the minted usage hint and mode carry Codex's content kinds under the collaboration namespace", async () => {
  const attributed = setInUnsafe(PROFILE_V2, ["request", "turn", "body", "input", 1, PASSTHROUGH], {
    content_item_kinds: ["model.base_instructions"],
    content_item_metadata: [{ provenance: { type: "harness", hook: false } }],
  }) as Profile;
  const input = inputOf(
    await requestFor(fresh(), attributed, { type: "user", text: "x" }, PLACEMENT, RECORDED),
  );
  const provenance = [{ provenance: { type: "tool", namespace: "collaboration" } }];

  expect(
    input
      .slice(3, 5)
      .map((item) =>
        pick(item[PASSTHROUGH] as JsonObject, ["content_item_kinds", "content_item_metadata"]),
      ),
  ).toEqual([
    { content_item_kinds: ["multi_agent.role_instructions"], content_item_metadata: provenance },
    { content_item_kinds: ["multi_agent.mode_instructions"], content_item_metadata: provenance },
  ]);
});

test("a moved home re-injects the skills block alone, a moved workspace and another day the environment block alone", async () => {
  const document = await readFixtureDocument("text-turn.jsonl");
  const derive = (placement: Placement, profile: Profile = PROFILE) =>
    requestFor(document, profile, { type: "user", text: "x" }, placement, RECORDED);

  expect(injectedOf(await derive({ ...PLACEMENT, home: "/elsewhere/.codex" }))).toEqual([
    ["developer", "<skills_instructions>"],
  ]);
  expect(inputOf(await derive({ ...PLACEMENT, home: "/elsewhere/.codex" }))[5]).toMatchObject({
    content: [{ text: expect.stringContaining("- `r0` = `/elsewhere/.codex/skills/.system`") }],
  });
  // The derive fills the profile it is handed; the unmarked fixture stands in for a filled one, so the moved
  // value is spelled into it.
  const elsewhere = JSON.parse(
    JSON.stringify(PROFILE).replaceAll("/home/example/project", "/elsewhere"),
  ) as Profile;
  expect(
    injectedOf(
      await derive({ ...PLACEMENT, workspace: "/elsewhere", tree: "/elsewhere" }, elsewhere),
    ),
  ).toEqual([["user", "<environment_context>"]]);
  expect(
    inputOf(
      await derive({ ...PLACEMENT, workspace: "/elsewhere", tree: "/elsewhere" }, elsewhere),
    )[5],
  ).toMatchObject({
    content: [{ text: expect.stringContaining("<cwd>/elsewhere</cwd>") }],
  });

  const tomorrow = JSON.parse(
    JSON.stringify(PROFILE).replaceAll("<current_date>2026-03-04", "<current_date>2026-03-05"),
  ) as Profile;
  expect(injectedOf(await derive(PLACEMENT, tomorrow))).toEqual([
    ["user", "<environment_context>"],
  ]);
  expect(inputOf(await derive(PLACEMENT, tomorrow))[5]).toMatchObject({
    content: [{ text: expect.stringContaining("<current_date>2026-03-05</current_date>") }],
  });
});

// Codex closes the host skills listing on a `### How to use skills` section for a model whose catalog row sets
// `include_skills_usage_instructions` (`gpt-5.5` alone in models.json at rust-v0.180.0; `from_skill_lines`,
// `ext/skills/src/fragments.rs`), pushed after the rows and stored with them in the world's `host_skills.body`.
// Measured on the fenced gpt-5.5 build: a derivation rendering the rows alone differed at the first turn's block and
// drew the block again at every later turn, the stored body holding the section and the rendered one not. The
// section stands only while a surviving developer message carries the whole tagged listing: the host section's
// retained matcher (`host_skills_world_state_section`) reads a history without one as absent whatever the snapshot
// holds (`render_history_diff`, world_state/mod.rs), from the source alone.
test("a listing closing on the How-to-use section renders it after the placement's rows, stands while the stored body and a surviving developer message carry it, and comes again on a mismatched body, history, or profile", async () => {
  const section =
    "### How to use skills\n- Discovery: The list above is the skills available in this session (name + short path).";
  const close = "\n</skills_instructions>";
  const usage: Profile = {
    ...PROFILE,
    request: {
      ...PROFILE.request,
      turn: mapStrings(PROFILE.request.turn, (text) =>
        text.replace(close, `\n${section}${close}`),
      ) as LiveRequest,
    },
  };

  await withPlacement({ "workspace/.agents/skills/greet/SKILL.md": GREET_SKILL }, async (laid) => {
    const first = await requestFor(fresh(), usage, { type: "user", text: "Hi." }, laid, RECORDED);

    expect(texts(inputOf(first)[1])[0]).toBe(
      [
        "<skills_instructions>",
        "## Skills",
        SKILLS_INTRO,
        "### Skill roots",
        `- \`r0\` = \`${laid.home}/skills/.system\``,
        `- \`r1\` = \`${laid.workspace}/.agents/skills\``,
        "### Available skills",
        "- skill-creator: (file: r0/skill-creator/SKILL.md)",
        "- greet: (file: r1/greet/SKILL.md)",
        section,
        "</skills_instructions>",
      ].join("\n"),
    );
  });

  const document = await readFixtureDocument("text-turn.jsonl");
  const { path, lines } = keptRollout(document);
  const developer = lines.findIndex(
    (line) => line.type === "response_item" && line.payload.role === "developer",
  );
  // The history is built from the steps; the kept rollout line mirrors the step, so both carry the edit.
  const mirrored = [...path, "lines", developer, "payload", "content", 0, "text"];
  const step = ["trajectories", 0, "steps", 0, "content", 0, "text"];
  const body = [...worldStatePath(document, true), "host_skills", "body"];
  const stored = `${String(getInUnsafe(document.trajectory, body))}${section}\n`;
  const tagged = `<skills_instructions>${stored}</skills_instructions>`;
  const withBody = planted(document, body, stored);
  const withBoth = planted(planted(withBody, step, tagged), mirrored, tagged);
  const derive = (edited: SessionDocument, profile: Profile) =>
    requestFor(edited, profile, { type: "user", text: "x" }, PLACEMENT, RECORDED);

  expect(injectedOf(await derive(withBoth, usage))).toEqual([]);
  expect(injectedOf(await derive(withBody, usage))).toEqual([
    ["developer", "<skills_instructions>"],
  ]);
  // The stored body decides beside the retained text: the history retains the rendered listing, the snapshot stored
  // the one with the section, so the listing comes again.
  expect(injectedOf(await derive(withBody, PROFILE))).toEqual([
    ["developer", "<skills_instructions>"],
  ]);
  expect(injectedOf(await derive(withBoth, PROFILE))).toEqual([
    ["developer", "<skills_instructions>"],
  ]);
  expect(injectedOf(await derive(document, usage))).toEqual([
    ["developer", "<skills_instructions>"],
  ]);
});

// A placement listing no skill: Codex renders no fragment for a catalog without an entry
// (`PreparedSkillCatalog::render`, `render_dedup.rs` L168-175), so a fresh thread gets no listing; over a stored
// listing the section, with no body and so no retained matcher, draws the no-host-skills update from the snapshot
// alone (`skills_world_state_section`, `ext/skills/src/world_state.rs`), the update measured under
// `skills.bundled.enabled = false` on a resumed thread, the fresh thread and this placement from the source alone.
// A regular file at the home's `skills` blocks the system install and the home root both.
test("a placement listing no skill sends no listing on a fresh thread, and the no-host-skills update over a stored listing", async () => {
  await withPlacement({ "home/skills": "a file" }, async (laid) => {
    const emptied = { ...PLACEMENT, home: laid.home };
    const first = await requestFor(
      fresh(),
      PROFILE,
      { type: "user", text: "Hi." },
      emptied,
      RECORDED,
    );

    expect(texts(inputOf(first)[1]).map((text) => text.slice(0, 21))).toEqual([
      "<permissions instruct",
    ]);

    const document = await readFixtureDocument("text-turn.jsonl");
    const resumed = await requestFor(
      document,
      PROFILE,
      { type: "user", text: "x" },
      emptied,
      RECORDED,
    );

    expect(injectedOf(resumed)).toEqual([["developer", "<skills_instructions>"]]);
    expect(texts(inputOf(resumed)[5])[0]).toBe(
      "<skills_instructions>\n## Host skills update\nNo host skills are currently available.\n</skills_instructions>",
    );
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
    await requestFor(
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

test("a trajectory id shaped like a UUID that RFC 9562 does not accept (a variant the library rejects) is hashed to a thread id like any other id, so the derivation and the writer never hand it to the namespace", async () => {
  const document = fresh("11111111-1111-1111-1111-111111111111");
  const request = await requestFor(document, PROFILE, { type: "user", text: "x" }, PLACEMENT, {});
  const key = String((request.params.extras as JsonObject).prompt_cache_key);

  expect(isUuid(key, 5)).toBe(true);
  expect(key).not.toBe("11111111-1111-1111-1111-111111111111");
  await withPlacement({}, async (placement) => {
    // The one drop takes the stepless document's model name, which no line carries.
    const dropped = await writeLessRefused(
      harness,
      document,
      PROFILE,
      placement,
      async () => new Map(),
    );
    expect(dropped.written.sessionId).toBe(key);
  });
});

test("a trajectory id that is a UUID in upper case is the same thread as its lower-case spelling, in the cache key and the base item's id", async () => {
  const derive = (id: string) =>
    requestFor(fresh(id), PROFILE, { type: "user", text: "x" }, PLACEMENT, {});
  const lower = await derive("00000000-0000-4000-8000-0000000000aa");
  const upper = await derive("00000000-0000-4000-8000-0000000000AA");

  expect((upper.params.extras as JsonObject).prompt_cache_key).toBe(
    "00000000-0000-4000-8000-0000000000aa",
  );
  expect(inputOf(upper)[0]?.id).toBe(inputOf(lower)[0]?.id);
});

test("a trajectory id that is no UUID becomes the thread the writer names the file by, and the derivation puts the same thread in the cache key", async () => {
  const document = fresh("probe-fresh");
  const request = await requestFor(document, PROFILE, { type: "user", text: "x" }, PLACEMENT, {});
  const extras = request.params.extras as JsonObject;

  expect(isUuid(extras.prompt_cache_key, 5)).toBe(true);
  await withPlacement({}, async (placement) => {
    const { written } = await writeLessRefused(
      harness,
      document,
      PROFILE,
      placement,
      async () => new Map(),
    );

    expect(written.sessionId).toBe(String(extras.prompt_cache_key));
    expect(written.paths[0]).toContain(written.sessionId);
  });
});

test("after a kept compaction, input is the base item, the kept history, what came after, the blocks the stored world draws (the user item first), and the turn", async () => {
  const document = await readFixtureDocument("compaction.jsonl");
  const request = await requestFor(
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
  const unstored = await requestFor(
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
  const added = replacing(document, 5, () => ({
    source: "system",
    compaction: { summary: "Fresh summary." },
  }));
  const edited = replacing(document, 5, (step) => ({
    ...step,
    compaction: { summary: "New summary." },
  }));
  const headsOf = async (turned: SessionDocument) =>
    heads(await requestFor(turned, PROFILE, { type: "user", text: "Next." }, PLACEMENT, RECORDED));

  // No world line follows the added compaction, so the retained skills listing draws the selected-environment
  // skills notice behind the environment.
  expect(await headsOf(added)).toEqual([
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
  expect((await headsOf(edited))[4]).toBe("New summary.");
});

test("a rollout of tool calls derives its calls and outputs in file order, arguments as the model wrote them", async () => {
  const document = await readFixtureDocument("tool-calls.jsonl");
  const input = inputOf(
    await requestFor(document, PROFILE, { type: "user", text: "Next." }, PLACEMENT, RECORDED),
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
    markLive(live(body(accented, "probe-\\u00e9")), { model: accented }, render, ["turn"]),
  ).toEqual(live(body("{model}", "{model:json}")));
  expect(
    markLive(live(body("probe-e", "probe-e")), { model: "probe-e" }, render, ["turn"]),
  ).toEqual(live(body("{model}", "{model:json}")));
  expect(
    fillSlots({ text: '{"model":"{model:json}"}', slots: ["model"] }, { model: accented }, render),
  ).toBe('{"model":"probe-\\u00e9"}');
  expect(
    fillSlots({ text: '{"model":"{model:json}"}', slots: ["model"] }, { model: 'a"b\\c' }, render),
  ).toBe('{"model":"a\\"b\\\\c"}');
});

// The fill names a missing value by the plug-in's rules: the zone rule's words (the root's link and file), not the
// shared rule's, which names TZ, a variable Codex never reads.
test("a profile marking the zone, derived with no zone value, is refused in the zone rule's words", () => {
  const prompt = {
    ...PROFILE.prompt,
    text: `${PROFILE.prompt.text}<timezone>{timezone}</timezone>`,
  };

  expect(() =>
    deriveRequest(
      fresh(),
      ownProfile({ ...PROFILE, prompt }),
      { type: "user", text: "Next." },
      PLACEMENT,
      RECORDED,
    ),
  ).toThrow("no value for the timezone slot: the IANA zone the root names, as Codex reads it");
});

// The clock tool's two sentences name UTC whatever the zone (tools/handlers/current_time.rs at the tag), both under
// `clock__curr_time` inside the `exec` tool's description where the tools ride as an input item (gpt-6.3-astra), so
// on a root whose zone is named `UTC` the slot's value is a word of each: the plug-in's prose, passed over through
// the registered harness; a sentence moved past its pattern, or another tool's, is listed (GAPS `timezone`).
test("the clock tool's two sentences are prose: a zone of UTC lists no undeclared site at them, a moved or another tool's sentence lists it, and Etc/UTC is no word of them", () => {
  const render = rendererOf(harness);
  const environment =
    "<environment_context>\n  <timezone>{timezone}</timezone>\n</environment_context>";
  const fence = "```";
  const declaration = (note: string): string =>
    `exec tool declaration:\n${fence}ts\ndeclare const tools: { clock__curr_time(args: {}): Promise<{\n  // ${note}\n  current_time: string;\n}>; };\n${fence}`;
  const rows = (clock: string, timezone: string, prose = harness.slotProse): string[] => {
    const note = "Current UTC time formatted as YYYY-MM-DD HH:MM:SS UTC.";
    const description = `Runs a command.\n\n### \`clock__curr_time\`\n${clock}\n\n${declaration(note)}\n`;
    const marked: MeasuredFields = {
      ...PROFILE,
      prompt: { text: "", slots: [], unstable: [] },
      tools: [],
      request: {
        turn: {
          query: "",
          headers: {},
          body: {
            input: [
              {
                type: "additional_tools",
                role: "developer",
                tools: [
                  {
                    type: "namespace",
                    name: "functions",
                    tools: [{ type: "custom", name: "exec", description }],
                  },
                ],
              },
              { role: "user", content: [{ type: "input_text", text: environment }] },
            ],
          },
        },
        compact: null,
        members: {},
        process: null,
      },
    };

    return censusNotes(marked, { timezone }, render, prose);
  };
  const clock = "Return the current time in UTC.";
  const listed = ['timezone "UTC" at request.turn.body.input[*].tools[*].tools[*].description'];

  expect(rows(clock, "UTC")).toEqual([]);
  expect(rows(clock, "UTC", {})).toEqual(listed);
  expect(rows("Return the current time, in UTC.", "UTC")).toEqual(listed);
  expect(rows(`${clock}\n\n### \`other__tool\`\nStamps in UTC.`, "UTC")).toEqual(listed);
  expect(rows(clock, "Etc/UTC")).toEqual([]);
  expect(rows(clock, "Etc/UTC", {})).toEqual([]);
});

test("a call whose arguments the model wrote as something other than an object is sent as Codex sent it: the kept text, byte for byte", async () => {
  const raw = await readFixtureDocument("raw-arguments.jsonl");
  const request = await requestFor(raw, PROFILE, { type: "user", text: "x" }, PLACEMENT, RECORDED);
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
    await requestFor(widened, PROFILE, { type: "user", text: "Next." }, PLACEMENT, RECORDED),
  );

  expect(input.slice(0, 2).map((item) => [item.id, ...texts(item)])).toEqual([
    [TEXT_TURN_BASE_ID, BASE_TEXT],
    [expect.stringMatching(/^msg_/), "A note before.", BASE_TEXT],
  ]);
});

test("a trajectory from another harness derives: Codex sends its own base text and injects every block, the trajectory's steps between", async () => {
  // The walk requires a model of a document that writes a turn context, as the CLI requires one of the caller.
  const foreign = withModel(
    {
      trajectory: parseAtifV2(
        readFileSync(join(ATIF_FIXTURES, "compaction-step.atif.jsonl"), "utf8"),
      ).document,
      blobs: new Map(),
    },
    "m",
  );
  const request = await requestFor(foreign, PROFILE, { type: "user", text: "x" }, PLACEMENT, {});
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
  const request = await requestFor(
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
test("under a lite profile a trajectory with no step opens the window: the declaration and the base item under minted v7 ids, the developer item with the skills, permissions and tools blocks, the environment, the turn", async () => {
  const request = await requestFor(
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
  const request = await requestFor(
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
    async (laid) => {
      const compact = await requestFor(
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

test("under a lite profile a base step the trajectory carries gives the legacy prefix its text under the id of that text, and is sent again as history behind it", async () => {
  const stepped = withSteps(fresh(), () => [
    baseStep("You are a stepped lite agent."),
    { source: "user", content: [{ type: "text", text: "Hi." }] },
  ]);
  const input = inputOf(
    await requestFor(stepped, PROFILE_LITE, { type: "user", text: "x" }, PLACEMENT, RECORDED),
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

// The world state a lite rollout keeps names the deferred namespaces (`tools`) beside the model pair (the pair is
// resumed/switch.test.ts's): a stored world naming no deferred namespaces draws the `<tools>` block as the first
// turn did, and one naming an empty set lists the profile's as added (the declared tools' catalog is
// catalog.test.ts's).
test("under a lite profile a stored world naming no deferred namespaces draws the tools block alone, and an empty stored set lists the profile's namespaces as added", async () => {
  const document = await readFixtureDocument("lite.jsonl");
  const state = worldStatePath(document, true);
  const derive = (edited: SessionDocument) =>
    requestFor(edited, PROFILE_LITE, { type: "user", text: "x" }, PLACEMENT, RECORDED);

  const unlisted = await derive(without(document, [...state, "tools"]));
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
  await expect(
    requestFor(document, PROFILE, { type: "user", text: "x" }, PLACEMENT, RECORDED),
  ).rejects.toThrow("deferred tool namespaces where the profile lists none");
  expect(firstText(inputOf(await derive(planted(document, [...state, "tools"], {}))).at(-2))).toBe(
    TOOLS_BLOCK.replace("Deferred tool namespaces:", "Added deferred tool namespaces:"),
  );
  // A stored value Codex's section cannot read as a map of strings is unknown to it, and the first turn's block
  // comes back (`world_state/mod.rs`), as with no stored state at all.
  for (const unreadable of ["invalid", [], { goals: 1 }, null] as const) {
    const back = inputOf(await derive(planted(document, [...state, "tools"], unreadable as never)));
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
    requestFor(edited, PROFILE_LITE, { type: "user", text: "x" }, PLACEMENT, RECORDED);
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
  expect(inputOf(await derive(broken))).toHaveLength(9);
  expect(inputOf(await derive(restored)).at(-1)?.content).toEqual([
    { type: "input_text", text: "x" },
  ]);
  expect(inputOf(await derive(restored))).toHaveLength(7);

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
  expect(inputOf(await derive(early))).toHaveLength(7);
  // A member the merge-patch library hands back untouched (`constructor`, `prototype`, `__proto__`) is refused by
  // its key rather than folded wrong (RFC 7386 and Codex apply it).
  const guarded = inserting(document, {
    ...patch,
    payload: {
      full: false,
      state: { tools: { constructor: "Tools for creating projects.", goals: null } },
    },
  });
  await expect(derive(guarded)).rejects.toThrow('names the key "constructor"');
  expect(inputOf(await derive(removed)).at(-2)).toMatchObject({
    role: "developer",
    content: [{ type: "input_text", text: TOOLS_BLOCK }],
  });
});

// The hash beside the stored model is of the instructions Codex renders for the turn (`world_state.rs`): the
// current model's own under the model provenance, the thread's text under a custom one; a profile whose live base
// moved on therefore has a model-provenance thread send the replacement, while a custom thread follows its own
// text (the item itself is resumed/switch.test.ts's).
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
    requestFor(turned, profile, { type: "user", text: "x" }, PLACEMENT, RECORDED);

  expect(instructionsItemOf(await derive(document, moved))).toBe(
    instructionsTextOf(undefined, "Updated base."),
  );
  const same = await derive(document, PROFILE_LITE);
  expect(inputOf(same)).toHaveLength(7);
  expect(instructionsItemOf(same)).toBeUndefined();
  const custom = planted(document, provenance, { type: "custom" });
  expect(instructionsItemOf(await derive(custom, moved))).toBeUndefined();
  // A header without a provenance: Codex infers the model's only when the text equals the rendered
  // instructions, else the thread's text stands (`session.rs`), so a moved profile moves nothing while an
  // edited thread text no longer matches the stored hash.
  const unmarked = without(document, provenance);
  expect(instructionsItemOf(await derive(unmarked, moved))).toBeUndefined();
  const edited = planted(
    planted(unmarked, ["trajectories", 0, "steps", 1, "content", 0, "text"], "Edited."),
    ["trajectories", 0, "trajectory", "agent", "system_instructions"],
    "Edited.",
  );
  expect(instructionsItemOf(await derive(edited, PROFILE_LITE))).toBe(
    instructionsTextOf(undefined, "Edited."),
  );
});

// Codex merges adjacent world-state fragments of one role into one item (`merge_world_state_updates`), so the
// namespaces block joins a developer run it follows and stands apart only behind a user item.
test("under a lite profile the namespaces block joins the developer item when no user item comes between, and follows it as its own item when one does", async () => {
  const document = await readFixtureDocument("lite.jsonl");
  const state = worldStatePath(document, true);
  const derive = async (edited: SessionDocument, profile = PROFILE_LITE) =>
    inputOf(await requestFor(edited, profile, { type: "user", text: "x" }, PLACEMENT, RECORDED));
  const heads = (items: JsonObject[]) =>
    items.slice(6, -1).map((item) => [item.role, ...texts(item).map((text) => text.slice(0, 12))]);

  const moved = without(without(document, [...state, "permissions"]), [...state, "tools"]);
  expect(heads(await derive(moved))).toEqual([["developer", "<permissions", "<tools>\nDefe"]]);

  const tomorrow = JSON.parse(
    JSON.stringify(PROFILE_LITE).replaceAll("<current_date>2026-03-04", "<current_date>2026-03-05"),
  ) as Profile;
  expect(heads(await derive(moved, tomorrow))).toEqual([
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
  const derive = async (stored: SessionDocument) =>
    inputOf(
      await requestFor(
        stored,
        filled,
        { type: "user", text: "x" },
        { ...PLACEMENT, workspace: odd },
        RECORDED,
      ),
    );

  expect(firstText((await derive(planted(document, cwd, odd))).at(-2))).toBe(
    "Hello from the lite model.",
  );
  expect(firstText((await derive(planted(document, cwd, odd.trim()))).at(-2))?.slice(0, 21)).toBe(
    "<environment_context>",
  );
});

test("an empty base text makes no base item on either route, as Codex sends none", async () => {
  const exchange = planted(
    withSteps(fresh(), () => [{ source: "user", content: [{ type: "text", text: "Hi." }] }]),
    MIRROR_PATH,
    "",
  );
  const plain = inputOf(
    await requestFor(exchange, PROFILE, { type: "user", text: "x" }, PLACEMENT, RECORDED),
  );
  const lite = inputOf(
    await requestFor(exchange, PROFILE_LITE, { type: "user", text: "x" }, PLACEMENT, RECORDED),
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
    unsupportedFields(edited.trajectory, WORKSPACE, edited.blobs).map((field) => field.path);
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
    await requestFor(document, moved, { type: "user", text: "x" }, PLACEMENT, RECORDED),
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
  const moved = setInUnsafe(
    PROFILE_LITE,
    ["request", "turn", "body", "input", 1, "content", 0, "text"],
    "Updated base.",
  ) as Profile;
  const derive = (turned: SessionDocument, profile = PROFILE_LITE) =>
    requestFor(turned, profile, { type: "user", text: "x" }, PLACEMENT, RECORDED);

  expect(
    instructionsItemOf(await derive(planted(unmarked, mirror, LITE_BASE_TEXT))),
  ).toBeUndefined();
  expect(
    instructionsItemOf(await derive(planted(unmarked, mirror, "New thread instructions."))),
  ).toBe(instructionsTextOf(undefined, "New thread instructions."));
  const unmirrored = without(unmarked, mirror);
  expect(instructionsItemOf(await derive(unmirrored))).toBeUndefined();
  expect(instructionsItemOf(await derive(unmirrored, moved))).toBe(
    instructionsTextOf(undefined, "Updated base."),
  );
});

// A turn after the written compaction restores the turn reference while the baseline stays missing: Codex then
// re-sends the catalog of an incremental window in items no probe measured, so the derivation refuses by name.
test("under a lite profile a written compaction behind a later turn of a window holding the declaration is refused by name", async () => {
  const document = withSteps(await readFixtureDocument("lite.jsonl"), (steps) => [
    ...steps,
    { source: "system", compaction: { summary: "Summary." } },
    { source: "user", content: [{ type: "text", text: "Again." }] },
  ]);

  await expect(
    requestFor(document, PROFILE_LITE, { type: "user", text: "x" }, PLACEMENT, RECORDED),
  ).rejects.toThrow("an incremental window with a turn reference and no world baseline");
});

// A history without the declaration ending in a written compaction: Codex opens the window anew, incremental on
// the lite route, and appends the fresh pair behind the surviving history (`new_window`, `session/mod.rs`),
// where a legacy window would have rebuilt it at the front under content-derived ids.
test("under a lite profile a history holding no declaration behind a written compaction takes the fresh pair and the first context behind the history, nothing at the front", async () => {
  const document = withSteps(fresh(), () => [
    { source: "user", content: [{ type: "text", text: "Hi." }] },
    { source: "agent", content: [{ type: "text", text: "Hello." }] },
    { source: "system", compaction: { summary: "Greeted." } },
  ]);
  const request = await requestFor(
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
test("under a lite profile a history of one assistant message restores no turn reference: the fresh pair and the first context follow it", async () => {
  const document = withSteps(fresh(), () => [
    { source: "agent", content: [{ type: "text", text: "Hello." }] },
  ]);
  const input = inputOf(
    await requestFor(document, PROFILE_LITE, { type: "user", text: "x" }, PLACEMENT, RECORDED),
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
    await requestFor(document, PROFILE_LITE, { type: "user", text: "x" }, PLACEMENT, RECORDED),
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
// base item at the front (`client.rs`). The response's usage before the compaction is out of a paginated resume's
// sight (`loadedOnResume`: Codex loads the checkpoint and the lines after it, and no event after it seeds its
// token info), so the count is the replacement history's estimate: a configured limit makes the compaction due,
// and without one the compact turn goes as the plain turn of its text.
test("under a lite profile a compaction request right behind a written compaction on a legacy history carries the base item first, the history, and the prompt; the usage before the compaction makes nothing due", async () => {
  const document = withSteps(fresh(), () => [
    { source: "user", content: [{ type: "text", text: "Hi." }] },
    {
      source: "agent",
      content: [{ type: "text", text: "Hello." }],
      metrics: { input_tokens: 95000, output_tokens: 40 },
    },
    { source: "system", compaction: { summary: "Greeted." } },
  ]);
  const compact = { type: "compact" } as const;
  const plain = await requestFor(document, PROFILE_LITE, compact, PLACEMENT, RECORDED);
  expect(firstText(inputOf(plain).at(-1))).toBe(COMPACTION_TURN_TEXT);

  await withPlacement(
    { "home/config.toml": "model_auto_compact_token_limit = 1\n" },
    async (laid) => {
      const placement = { ...PLACEMENT, home: laid.home };
      const input = inputOf(await requestFor(document, PROFILE_LITE, compact, placement, RECORDED));

      expect(input.map((item) => [item.type, firstText(item)?.slice(0, 12) ?? ""])).toEqual([
        ["message", "You are an e"],
        ["message", "Hi."],
        ["message", "Greeted."],
        ["message", "You are perf"],
      ]);
      expect(isUuid(input[0]?.id, 5, "msg_")).toBe(true);
    },
  );
});

// A user message with no part at all is a turn boundary to Codex (`is_user_turn_boundary`), and one carrying an
// environment fragment beside its text is none (`is_contextual_user_message_content` takes the whole message).
test("under a lite profile an empty user message restores the turn reference and a user message mixing a block with text does not", async () => {
  const derive = async (steps: Step[]) =>
    inputOf(
      await requestFor(
        withSteps(fresh(), () => steps),
        PROFILE_LITE,
        { type: "user", text: "x" },
        PLACEMENT,
        RECORDED,
      ),
    ).map((item) => item.type);

  // A reference restored: the legacy pair at the front, every block, no fresh pair behind the history (a step
  // with no content at all; an explicit empty list admission refuses).
  expect(await derive([{ source: "user" }])).toEqual([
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
    await derive([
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
    await requestFor(later, PROFILE_LITE, { type: "user", text: "x" }, PLACEMENT, RECORDED),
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
    await requestFor(document, PROFILE_LITE, { type: "compact" }, PLACEMENT, RECORDED),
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

  await expect(
    requestFor(document, PROFILE, { type: "user", text: "x" }, PLACEMENT, RECORDED),
  ).resolves.toBeDefined();
});

// Codex reads the message text itself to tell a contextual message (`is_contextual_user_fragment`), whatever the
// harness marked: an environment block beside a question, or the aborted-turn notice, is no turn boundary.
test("under a lite profile a user message carrying an unmarked environment block beside its text, or the aborted-turn notice, restores no reference", async () => {
  const derive = async (text: string, more: { type: "text"; text: string }[] = []) =>
    inputOf(
      await requestFor(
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

  expect(await derive(environment, [{ type: "text", text: "and a question" }])).toEqual(opened);
  expect(await derive("<turn_aborted>\nInterrupted\n</turn_aborted>")).toEqual(opened);
  // The opening without its closing marker is a plain text to Codex (`matches_marked_text`): a boundary.
  expect((await derive("<environment_context>\n  <cwd>/home/example/project</cwd>"))[0]).toBe(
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
  const alone = await shape(
    await requestFor(document, PROFILE_LITE, { type: "user", text: "x" }, PLACEMENT, RECORDED),
  );
  const input = inputOf(
    await requestFor(later, PROFILE_LITE, { type: "user", text: "x" }, PLACEMENT, RECORDED),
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
    await requestFor(rolled, PROFILE_LITE, { type: "user", text: "x" }, PLACEMENT, RECORDED),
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
  const shape = async (document: SessionDocument) =>
    inputOf(
      await requestFor(document, PROFILE_LITE, { type: "user", text: "x" }, PLACEMENT, RECORDED),
    ).map((item) => [item.type, firstText(item)?.slice(0, 20) ?? ""]);
  expect(await shape(before)).toEqual(await shape(kept));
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
  const notices = async (type: string) =>
    inputOf(
      await requestFor(carrying(type), PROFILE, { type: "user", text: "x" }, PLACEMENT, RECORDED),
    ).filter((item) => texts(item).some((text) => text.includes("no longer apply"))).length;

  expect(await notices("input_text")).toBe(1);
  expect(await notices("output_text")).toBe(0);
});

// Codex answers a call no output followed with an aborted output of the call's kind when it builds the prompt
// (`ensure_call_outputs_present`, normalize.rs), its id the v5 UUID of `fco:<call item id>` under the synthetic
// namespace; a call a compaction dropped is gone with its turn.
test("a call with no recorded output is answered by an aborted output of its kind, placed right after it", async () => {
  const document = await readFixtureDocument("tool-calls.jsonl");
  const steps = document.trajectory.trajectories[0]?.steps ?? [];
  const called = steps.findIndex((step) => (step.actions?.length ?? 0) > 0);
  const dangling = withSteps(document, (all) =>
    updateInUnsafe(all, [called, "actions"], (actions: readonly Action[]) =>
      actions.map((action) => omit(action, ["output"])),
    ),
  );
  const input = inputOf(
    await requestFor(dangling, PROFILE, { type: "user", text: "x" }, PLACEMENT, RECORDED),
  );
  const call = input.findIndex((item) => item.type === "function_call");
  const callItem = input[call] as JsonObject;

  expect(input[call + 1]).toEqual({
    type: "function_call_output",
    id: `fco_${v5(`fco:${String(callItem.id)}`, "90d38d3e-6a5b-4d52-bfe2-2f1e634bfac4")}`,
    call_id: String(callItem.call_id),
    output: "aborted",
  });
  // Codex counts the restored history before the prompt pairs the call with that output (`get_total_token_usage`
  // runs before `normalize_history`), so the output's four tokens never reach the compaction threshold: with the
  // dangling call last and no usage event, the count is the asked text's one token, so a limit of two leaves the
  // turn where a limit of one compacts.
  const last = withSteps(dangling, (all) => all.slice(0, called + 1));
  for (const [limit, compacts] of [
    [1, true],
    [2, false],
  ] as const) {
    await withPlacement(
      { "home/config.toml": `model_auto_compact_token_limit = ${limit}\n` },
      async (laid) => {
        const request = await requestFor(
          last,
          PROFILE,
          { type: "user", text: "x" },
          { ...PLACEMENT, home: laid.home },
          RECORDED,
        );
        expect(firstText(inputOf(request).at(-1))?.startsWith("You are performing a CONTEXT")).toBe(
          compacts,
        );
      },
    );
  }
  // Codex pairs a call with an output of its own kind (`call_key`, `output_key`), so a function call answered only
  // by a custom tool call output is as unanswered as one with no output at all, and the orphan output goes
  // (`remove_orphan_outputs`).
  const crossed = withSteps(document, (all) =>
    updateInUnsafe(all, [called, "actions"], (actions: readonly Action[]) =>
      actions.map((action) =>
        setInUnsafe(
          action,
          ["extensions", VERBATIM_EXTENSION_NAMESPACE, "output", "item", "type"],
          "custom_tool_call_output",
        ),
      ),
    ),
  );
  const crossedInput = inputOf(
    await requestFor(crossed, PROFILE, { type: "user", text: "x" }, PLACEMENT, RECORDED),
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
      await requestFor(compacted, PROFILE, { type: "user", text: "x" }, PLACEMENT, RECORDED),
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

  await withPlacement(
    { "home/config.toml": "model_auto_compact_token_limit = 128\n" },
    async (laid) => {
      const input = inputOf(
        await requestFor(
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
    },
  );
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
      content: (base.content ?? []).map((part) => omit(part, ["extensions"]) as ContentPart),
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
    await requestFor(document, PROFILE_LITE, { type: "compact" }, PLACEMENT, RECORDED),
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
  const request = await requestFor(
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
    requestFor(turned, profile, { type: "user", text: "x" }, PLACEMENT, RECORDED);

  const [edited] = inputOf(
    await derive(planted(document, MIRROR_PATH, "You are an edited agent.")),
  );
  expect([firstText(edited), edited?.id]).toEqual(["You are an edited agent.", EDITED_BASE_ID]);
  // Codex stores no base developer item on its ordinary route, so the mirror is the one source on a read rollout;
  // without it the live request's own text stands, under the id that text derives, never the header's.
  const [live] = inputOf(await derive(without(document, MIRROR_PATH)));
  expect([firstText(live), live?.id]).toEqual(["You are the live agent.", LIVE_BASE_ID]);
  // A trajectory carrying a base step is the step's: its text, under its id, the mirror dropped or agreeing.
  const stepped = inserting(document, 0, baseStep("You are a stepped agent."));
  const steppedInput = inputOf(await derive(without(stepped, MIRROR_PATH)));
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
  // The walk refuses the mirror that disagrees with the step before the derivation reads either.
  const disagreeing = () =>
    deriveRequest(stepped, ownProfile(profile), { type: "user", text: "x" }, PLACEMENT, RECORDED);
  expect(disagreeing).toThrow(UnsupportedFieldsError);
  expect(disagreeing).toThrow(MIRROR);
});

test("an edited retained message reaches the derived request through the rebuilt compaction history", async () => {
  const document = await readFixtureDocument("compaction.jsonl");
  const edited = replacing(document, 2, (step) => ({
    ...step,
    content: [{ type: "text", text: "Revised question." }],
  }));
  const input = inputOf(
    await requestFor(edited, PROFILE, { type: "user", text: "Next." }, PLACEMENT, RECORDED),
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

test("a profile whose probe saw no compaction refuses a compaction turn past the limit and points at the live path", async () => {
  const document = await readFixtureDocument("text-turn.jsonl");
  const profile = { ...PROFILE, request: { ...PROFILE.request, compact: null } };

  await withPlacement(
    { "home/config.toml": "model_auto_compact_token_limit = 100\n" },
    async (laid) => {
      const placement = { ...PLACEMENT, home: laid.home };
      await expect(
        requestFor(document, profile, { type: "compact" }, placement, RECORDED),
      ).rejects.toThrow("no live compaction request; use --live");
    },
  );
});

test("a second compaction carries forward what the first retained, and the blocks follow the history", async () => {
  const document = withSteps(await readFixtureDocument("compaction.jsonl"), (steps) => [
    ...steps,
    { source: "system", compaction: { summary: "Second summary." } },
  ]);
  const request = await requestFor(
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

// Codex sends a stored reasoning item back with `content: null` when the rollout holds the key as null or not at
// all (both read as a summary-only part), and with the list when it holds one (measured on 0.179.0, GAPS
// `reasoning-content`); the rollout keeps its own spelling, which the projection alone changes.
test("a stored reasoning item is sent with content null when the rollout holds null or no content key, and with the list when it holds one", async () => {
  const reasoningSent = async (document: SessionDocument) =>
    inputOf(
      await requestFor(document, PROFILE, { type: "user", text: "Next." }, PLACEMENT, RECORDED),
    ).filter((item) => item.type === "reasoning");
  const absent = linesOf(join(FIXTURES, "local-shell.jsonl")).map((line) => {
    if (line.payload.type !== "reasoning") return line;

    const payload = omit(line.payload, ["content"]);

    return { ...line, payload };
  });

  expect(await reasoningSent(await readFixtureDocument("local-shell.jsonl"))).toEqual([
    expect.objectContaining({ id: "rs_0001", content: null }),
  ]);
  expect(await reasoningSent(await readFixtureDocument("web-search.jsonl"))).toEqual([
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
    expect(await reasoningSent(document)).toEqual([
      expect.objectContaining({ id: "rs_0001", content: null }),
    ]);
  });
});

// The writer lays a fresh thread's header from the session_meta exemplar's payload, takes that exemplar's
// base_instructions shape around the trajectory's base text where a kept header has none, and lays a fresh turn's
// context from the turn_context exemplar; each refuses an exemplar without a payload object (exemplarPayload).
//
// The derivation reads the same headers, so it refuses the same way instead of deriving a request for a session
// the writer cannot produce, and no earlier: a stepless thread lays no turn context, and the runtime comparison
// (resumed/home.ts refuseRestoredRuntime) tolerates a turn context exemplar without a payload, comparing nothing.
test(
  [
    "a fresh thread, or a kept header without base instructions under a base text, refuses as the writer does",
    "under a profile whose session_meta or turn_context exemplar has no payload; a stepless thread and a kept",
    "context derive under a turn context exemplar without one",
  ].join(" "),
  async () => {
    const withoutPayload = (profile: Profile, key: string): Profile =>
      setInUnsafe(profile, ["exemplars", key], {});
    const stepped = withSteps(fresh(), () => [
      { source: "user", content: [{ type: "text", text: "Hi." }] },
    ]);
    const stepless = freshDocument(FRESH_THREAD, "codex", "m", "openai");
    const seeded = planted(
      await read(join(FIXTURES, "seeded.jsonl")),
      MIRROR_PATH,
      "You are an example agent.",
    );
    const derive = (document: SessionDocument, profile: Profile) =>
      requestFor(document, profile, { type: "user", text: "x" }, PLACEMENT, RECORDED);

    for (const key of ["session_meta", "turn_context"]) {
      await expect(derive(stepped, withoutPayload(PROFILE, key))).rejects.toThrow(
        `exemplar "${key}" has no payload object`,
      );
    }
    await expect(derive(seeded, withoutPayload(PROFILE, "session_meta"))).rejects.toThrow(
      'exemplar "session_meta" has no payload object',
    );
    // The writer lays every segment's header of a lineage, so an ancestor without base instructions meets the
    // exemplar the same way, whatever the leaf carries.
    const reverted = await read(join(REVERTED.dir, REVERTED.child));
    const ancestorBase = [
      ...keptRollout(reverted).path,
      "ancestors",
      0,
      "meta",
      "payload",
      "base_instructions",
    ];
    await expect(
      derive(without(reverted, ancestorBase), withoutPayload(PROFILE, "session_meta")),
    ).rejects.toThrow('exemplar "session_meta" has no payload object');
    expect(
      bodyOf(await derive(stepless, withoutPayload(PROFILE_OPENAI, "turn_context"))).model,
    ).toBe("m");
    // A kept turn context is copied, never laid from the exemplar, Codex compares the compaction hashes only where
    // both stand (turn.rs), and the runtime comparison tolerates the missing payload, so the kept thread derives.
    const kept = await read(join(FIXTURES, "text-turn.jsonl"));
    expect(inputOf(await derive(kept, withoutPayload(PROFILE, "turn_context")))).toHaveLength(6);
  },
);

// The written header's base_instructions provenance is the laid header's: the kept header's own, or the
// exemplar's shape the writer takes around a text the kept header lacks (write.ts laidHeader). Codex reads the
// model's own text by it (`base_instructions_provenance`, session.rs) and sends the prompt copy without the
// checklist-tool guidance, so the derive reads the same header.
test("a kept header without base instructions takes the exemplar's provenance: the prompt copy drops the checklist-tool guidance under a model provenance and stands whole under a custom one", async () => {
  const guided = "Intro\n## Plan tool\nUse it.\n";
  const seeded = planted(await read(join(FIXTURES, "seeded.jsonl")), MIRROR_PATH, guided);
  const laying = (provenance: JsonObject): Profile =>
    setInUnsafe(PROFILE, ["exemplars", "session_meta", "payload", "base_instructions"], {
      text: "An exemplar's text.",
      provenance,
    });
  const promptOf = async (profile: Profile) =>
    firstText(
      inputOf(
        await requestFor(seeded, profile, { type: "user", text: "x" }, PLACEMENT, RECORDED),
      )[0],
    );

  expect(await promptOf(laying({ type: "model", model: "example-model" }))).toBe("Intro\n");
  expect(await promptOf(laying({ type: "custom" }))).toBe(guided);
  // A provenance of neither variant passes the profile schema and reaches the written header, which Codex then
  // cannot decode ("failed to read session metadata"), so the laid header refuses it by name for both sides.
  await expect(promptOf(laying({ type: "model" }))).rejects.toThrow(
    'base_instructions the rollout schema does not admit: provenance lacks "model"',
  );
});
