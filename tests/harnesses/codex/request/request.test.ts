// What the derived request would get wrong silently: the stored base item sent where Codex sends its own, or
// under an id other than the one Codex derives from the thread and the text; an item's passthrough leaking into
// `input`; a compaction's replaced history still present (or a compaction the writer honours and the derivation
// ignores); the turn item in the wrong shape (an id on the compaction prompt, none on the user's text); the
// thread id missing from the cache key or the metadata; a slot the caller fixed overridden; a block Codex injects
// at the turn missing (every block for a trajectory no Codex session wrote, the block whose state moved for a
// moved placement or another day), or one injected where the world stands; a skills listing or an AGENTS.md text
// that does not follow the placement's files the way Codex reads them.

import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setInUnsafe } from "@thi.ng/paths";
import { validate, version } from "uuid";
import { rootTrajectory } from "../../../../src/atif/document/model.ts";
import { ATIF_SCHEMA_VERSION, type Step } from "../../../../src/atif/document/records.ts";
import { readAtifFile } from "../../../../src/atif/v2/read.ts";
import { deriveRequest, unstableSpan } from "../../../../src/harnesses/codex/request/request.ts";
import { read } from "../../../../src/harnesses/codex/session/read.ts";
import { write } from "../../../../src/harnesses/codex/session/write.ts";
import { withoutFields } from "../../../../src/harnesses/contract/paths.ts";
import type { Placement, SessionDocument } from "../../../../src/harnesses/contract/records.ts";
import { alignRequest } from "../../../../src/profile/measure/compare.ts";
import { ownedThroughout, variations } from "../../../../src/profile/measure/unstable.ts";
import type { Profile } from "../../../../src/profile/store/records.ts";
import { openaiResponses } from "../../../../src/request/openai-responses.ts";
import { messageOf } from "../../../../src/shared/error.ts";
import type { JsonObject } from "../../../../src/shared/json.ts";
import { vary } from "../../../helpers/profile/variation.ts";
import { gapRows } from "../../../helpers/repo/gaps_rows.ts";
import { withoutOrigins } from "../../../request/fixtures.ts";
import { planted, without } from "../../census/record-contract.ts";
import {
  baseStep,
  inserting,
  MIRROR_PATH,
  PROFILE,
  replacing,
  withSteps,
} from "../harness/fixtures.ts";

const FIXTURES = resolve(import.meta.dir, "../../../fixtures/sessions/codex");
const ATIF_FIXTURES = resolve(import.meta.dir, "../../../fixtures/atif");
const PLACEMENT = {
  home: "/home/example/.codex",
  osHome: "/home/example",
  workspace: "/home/example/project",
  tree: "/home/example/project",
};
const RECORDED = { date: "2026-03-04" };
const FRESH_THREAD = "00000000-0000-4000-8000-00000000aa01";
const BASE_TEXT = "You are an example coding agent.";
// Codex derives the base item's id as the v5 UUID of the text under the v5 UUID of the thread id in the OID
// namespace (codex-rs/thread-context-ids); these are that derivation for the fixture's thread and four texts.
const TEXT_TURN_BASE_ID = "msg_3e29260e-b628-5356-a4ee-973587b44ab1";
const EDITED_BASE_ID = "msg_7e16a954-667f-5f59-beba-1542e86daee9";
const STEPPED_BASE_ID = "msg_9eeb2081-3bfd-5b3c-bb11-5e4c97bc9120";
const LIVE_BASE_ID = "msg_52d62243-51ec-595d-b2f1-85919ae84786";
const SKILLS_INTRO =
  "A skill is a set of local instructions to follow that is stored in a `SKILL.md` file. Below is the list of skills that can be used. Each entry includes a name and a short path that can be expanded into an absolute path using the skill roots table.";

/** Whether `id` is `prefix` followed by a UUID the library accepts, of the given version. */
function isUuid(id: unknown, expected: number, prefix = ""): boolean {
  const text = String(id);
  const uuid = text.slice(prefix.length);

  return text.startsWith(prefix) && validate(uuid) && version(uuid) === expected;
}

function inputOf(request: ReturnType<typeof deriveRequest>): JsonObject[] {
  const input = openaiResponses.render(request).input;

  return Array.isArray(input) ? (input as JsonObject[]) : [];
}

function texts(item: JsonObject | undefined): string[] {
  const parts = (item?.content as { text?: string }[] | undefined) ?? [];

  return parts.map((part) => part.text ?? "");
}

function firstText(item: JsonObject | undefined): string | undefined {
  return texts(item)[0];
}

function heads(request: ReturnType<typeof deriveRequest>): string[] {
  return inputOf(request).map((item) => firstText(item)?.slice(0, 20) ?? "");
}

function metadataOf(request: ReturnType<typeof deriveRequest>): JsonObject {
  const extras = request.params.extras as JsonObject;

  return extras.client_metadata as JsonObject;
}

/** A trajectory no Codex session wrote: no steps, no kept rollout. */
function fresh(id = FRESH_THREAD): SessionDocument {
  return {
    trajectory: {
      meta: { schema_version: ATIF_SCHEMA_VERSION, document_type: "trajectories" },
      sessions: [],
      trajectories: [
        {
          type: "trajectory",
          trajectory_id: id,
          trajectory: { agent: { name: "codex", model: { name: "m" } } },
          steps: [],
        },
      ],
      extensions: [],
    },
    blobs: new Map(),
  };
}

/** The document as the writer takes it with no step: a rollout with no turn context carries no model, so the walk refuses one named. */
function stepless(document: SessionDocument): SessionDocument {
  return { ...document, trajectory: withoutFields(document.trajectory, ["agent.model"]) };
}

/** A placement laid under a temp root from `home/...`, `os-home/...`, and `workspace/...` paths, removed on every exit. */
async function withPlacement<T>(
  files: Readonly<Record<string, string>>,
  run: (placement: Placement) => T | Promise<T>,
): Promise<T> {
  const root = mkdtempSync(join(tmpdir(), "verbatim-codex-request-"));
  try {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    }
    mkdirSync(join(root, "home"), { recursive: true });
    mkdirSync(join(root, "os-home"), { recursive: true });
    mkdirSync(join(root, "workspace"), { recursive: true });

    return await run({
      home: realpathSync(join(root, "home")),
      osHome: realpathSync(join(root, "os-home")),
      workspace: realpathSync(join(root, "workspace")),
      tree: realpathSync(join(root, "workspace")),
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("a user turn at the recorded world: the base item under Codex's derived id, the stored items without passthrough, no injected item, then the turn's item with a fresh id", async () => {
  const document = await read(join(FIXTURES, "text-turn.jsonl"));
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

test("a request read off the wire with a custom tool call is placed by the call id its opaque items carry: the call and its output name the action, the reasoning and the reply their steps", async () => {
  const document = await read(join(FIXTURES, "reasoning-and-custom-tool.jsonl"));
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
  const read_ = await read(join(FIXTURES, "compaction.jsonl"));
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
  const document = await read(join(FIXTURES, "two-messages.jsonl"));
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
  const document = await read(join(FIXTURES, "text-turn.jsonl"));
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

test("a compaction turn under the limit runs plain: the turn body with the tools, parallel calls, and the compaction turn's text under a fresh id", async () => {
  const document = await read(join(FIXTURES, "text-turn.jsonl"));
  await withPlacement({ "home/config.toml": "model_auto_compact_token_limit = 129\n" }, (laid) => {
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

// A home with no config.toml has run Codex only under the launcher, whose config sets the limit every live run
// compacts at, so a compact turn there is judged at that limit, the fixture's 128 counted tokens under it; a
// config.toml the home holds without the key leaves the limit to the model, whose catalog the derivation has no
// copy of.
test("a compaction turn in a home with no config.toml is judged at the launcher's limit: the plain turn under it", async () => {
  const document = await read(join(FIXTURES, "text-turn.jsonl"));
  const request = deriveRequest(document, PROFILE, { type: "compact" }, PLACEMENT, RECORDED);

  expect(firstText(inputOf(request).at(-1))).toBe("Continue.");
  expect(request.tools).toHaveLength(2);
});

test("a compaction turn in a home whose config.toml sets no limit is refused by name: Codex's limit is the model's, from a catalog the derivation has no copy of", async () => {
  const document = await read(join(FIXTURES, "text-turn.jsonl"));
  await withPlacement({ "home/config.toml": 'model = "example"\n' }, (laid) => {
    const placement = { ...PLACEMENT, home: laid.home };

    expect(() =>
      deriveRequest(document, PROFILE, { type: "compact" }, placement, RECORDED),
    ).toThrow("sets no model_auto_compact_token_limit");
  });
});

// The home's config.toml is the user's own TOML, not the launcher's layout; the fixture's last count is 128.
test("config.toml is read as TOML: an indented, underscored count with an inline comment is the limit, a key under a table is not, a value that is no integer and a file that is not TOML are refused by name", async () => {
  const document = await read(join(FIXTURES, "text-turn.jsonl"));
  const compact = (home: string) =>
    deriveRequest(document, PROFILE, { type: "compact" }, { ...PLACEMENT, home }, RECORDED);
  const cases: [string, (home: string) => void][] = [
    [
      '# by hand\n  model_auto_compact_token_limit = 1_28 # the count\n\n[model_providers.verbatim]\nname = "verbatim"\n',
      (home) => expect(compact(home).tools).toEqual([]),
    ],
    [
      "[model_providers.verbatim]\nmodel_auto_compact_token_limit = 1\n",
      (home) => expect(() => compact(home)).toThrow("sets no model_auto_compact_token_limit"),
    ],
    [
      'model_auto_compact_token_limit = "many"\n',
      (home) => expect(() => compact(home)).toThrow("Codex reads a positive integer there"),
    ],
    [
      "model_auto_compact_token_limit = 0\n",
      (home) => expect(() => compact(home)).toThrow("Codex reads a positive integer there"),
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

test("a moved home re-injects the skills block alone, a moved workspace and another day the environment block alone", async () => {
  const document = await read(join(FIXTURES, "text-turn.jsonl"));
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
// injected items as a user item of its own, and the environment block followed in another.
test("a stored AGENTS.md text gone from the disk is announced first, in a user item of its own, and a moved environment follows in another", async () => {
  const document = await read(join(FIXTURES, "text-turn.jsonl"));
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
  ).toEqual([
    ["user", "# AGENTS.md instructions"],
    ["user", "<environment_context>"],
  ]);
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
  const document = await read(join(FIXTURES, "compaction.jsonl"));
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
  // The same history with no stored world: Codex, seeing none, injects every block, the developer item first,
  // the removal notice and the environment in one user item.
  const kept = document.trajectory.extensions.findIndex(
    (record) => record.extension.data.rollout !== undefined,
  );
  const rollout = document.trajectory.extensions[kept]?.extension.data.rollout as {
    lines: { type: string }[];
  };
  const bare = planted(
    document,
    ["extensions", kept, "extension", "data", "rollout", "lines"],
    rollout.lines.filter((line) => line.type !== "world_state"),
  );
  const unstored = deriveRequest(
    bare,
    PROFILE,
    { type: "user", text: "Third question." },
    PLACEMENT,
    RECORDED,
  );
  expect(heads(unstored).slice(-3)).toEqual([
    "<skills_instructions",
    "# AGENTS.md instruct",
    "Third question.",
  ]);
  expect(texts(inputOf(unstored)[8]).map((text) => text.split("\n")[0])).toEqual([
    "# AGENTS.md instructions",
    "<environment_context>",
  ]);
});

test("a compaction step the trajectory added, and an edited summary, are honoured the way the writer honours them", async () => {
  const document = await read(join(FIXTURES, "compaction.jsonl"));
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
    "Next.",
  ]);
  expect(derived(edited)[4]).toBe("New summary.");
});

test("a rollout of tool calls derives its calls and outputs in file order, arguments as the model wrote them", async () => {
  const document = await read(join(FIXTURES, "tool-calls.jsonl"));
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

test("the caller's model slot sets the request's model; without one the trajectory's model stands", async () => {
  const document = await read(join(FIXTURES, "text-turn.jsonl"));
  const derive = (slots: Parameters<typeof deriveRequest>[4]) =>
    deriveRequest(document, PROFILE, { type: "user", text: "x" }, PLACEMENT, slots).model;

  expect(derive({ ...RECORDED, model: "slot-model" })).toBe("slot-model");
  expect(derive(RECORDED)).toBe("example-model");
});

test("a call whose arguments the model wrote as something other than an object is sent as Codex sent it: the kept text, byte for byte", async () => {
  const raw = await read(join(FIXTURES, "raw-arguments.jsonl"));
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

test("a base instructions step carrying any other part is refused by name", async () => {
  const widened = inserting(
    await read(join(FIXTURES, "text-turn.jsonl")),
    0,
    baseStep(BASE_TEXT, [{ type: "text", text: "A note before." }]),
  );

  expect(() =>
    deriveRequest(widened, PROFILE, { type: "user", text: "Next." }, PLACEMENT, RECORDED),
  ).toThrow("the base instructions step carries parts past the base text");
});

test("a trajectory from another harness derives: Codex sends its own base text and injects every block, the trajectory's steps between", () => {
  const foreign: SessionDocument = {
    trajectory: readAtifFile(join(ATIF_FIXTURES, "compaction-step.atif.jsonl")).document,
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

test("the derived base item carries agent.system_instructions under the id of that text, the live text without one, a base step's text over both; a base step disagreeing with the mirror is refused", async () => {
  const document = await read(join(FIXTURES, "text-turn.jsonl"));
  // A profile whose live request sends another base text than the fixture's header, so the two sources tell apart.
  const profile = setInUnsafe(
    PROFILE,
    ["request", "turn", "input", 0, "content", 0, "text"],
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
  // The marked step is the base item and nothing else: it is not sent again as history.
  expect(
    steppedInput.filter((item) => firstText(item) === "You are a stepped agent."),
  ).toHaveLength(1);
  expect(() => derive(stepped)).toThrow("base instructions differ");
});

test("an edited retained message reaches the derived request through the rebuilt compaction history", async () => {
  const document = await read(join(FIXTURES, "compaction.jsonl"));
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

test("a profile whose probe saw no compaction refuses a compaction turn past the limit and points at the live path", async () => {
  const document = await read(join(FIXTURES, "text-turn.jsonl"));
  const profile = { ...PROFILE, request: { ...PROFILE.request, compact: null } };

  await withPlacement({ "home/config.toml": "model_auto_compact_token_limit = 100\n" }, (laid) => {
    const placement = { ...PLACEMENT, home: laid.home };
    expect(() =>
      deriveRequest(document, profile, { type: "compact" }, placement, RECORDED),
    ).toThrow("no live compaction request; use --live");
  });
});

test("a second compaction carries forward what the first retained, and the blocks follow the history", async () => {
  const document = withSteps(await read(join(FIXTURES, "compaction.jsonl")), (steps) => [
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
    "# AGENTS.md instruct",
    "<skills_instructions",
    "Third question.",
  ]);
  expect(metadataOf(request)["x-codex-window-id"]).toBe("00000000-0000-4000-8000-000000000005:2");
});

// What Codex mints at the turn is what varies between two runs: a UUIDv7 is named whole, and the millisecond start
// inside the turn metadata string; a date, a v4 or v5 id, or an ISO clock is nobody's, the control.
test.each([
  {
    first: "msg_019b5c2e-7c1a-7a2b-9f3e-0a1b2c3d4e5f",
    second: "msg_019b5c2e-7c1a-7a2b-9f3e-ffffffffffff",
    named: { start: 4, end: 40, kind: "minted-id" },
  },
  {
    first: '{"turn_started_at_unix_ms":1798529927199,"model":"m"}',
    second: '{"turn_started_at_unix_ms":1798529999999,"model":"m"}',
    named: { start: 27, end: 40, kind: "turn-start" },
  },
])("$first against $second is named $named.kind", ({ first, second, named }) => {
  expect(unstableSpan(vary(first, second))).toEqual(named);
});

test.each([
  { first: "on Sat Dec 27 2026 the run", second: "on Sat Dec 28 2026 the run" },
  {
    first: "thread 019b5c2e-7c1a-4a2b-9f3e-0a1b2c3d4e5f started",
    second: "thread 019b5c2e-7c1a-4a2b-9f3e-ffffffffffff started",
  },
  {
    first: "msg_019b5c2e-7c1a-5a2b-9f3e-0a1b2c3d4e5f",
    second: "msg_019b5c2e-7c1a-5a2b-9f3e-ffffffffffff",
  },
  { first: "at 2026-03-04T09:00:07.000Z the run", second: "at 2026-03-04T09:00:12.000Z the run" },
])("$first against $second is nobody's", ({ first, second }) => {
  expect(unstableSpan(vary(first, second))).toBeUndefined();
});

test("GAPS.md's unstable rows for codex are the kinds the rules name", () => {
  expect([...gapRows("codex", "unstable")].sort()).toEqual(["minted-id", "turn-start"]);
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
