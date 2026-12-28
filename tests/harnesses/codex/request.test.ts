// What the derived request would get wrong silently: the stored base item sent where Codex sends its own, an
// item's passthrough leaking into `input`, a compaction's replaced history still present (or a compaction the
// writer honours and the derivation ignores), the turn item in the wrong shape (an id on the compaction prompt,
// none on the user's text), the thread id missing from the cache key, a slot the caller fixed overridden, or a
// request derived for a placement or a day the rollout was not recorded in, where Codex re-injects blocks the
// derivation does not know.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { readAtifFile } from "../../../src/atif/read.ts";
import type { Step } from "../../../src/atif/records.ts";
import { deriveRequest } from "../../../src/harnesses/codex/request.ts";
import { read } from "../../../src/harnesses/codex/session/read.ts";
import type { SessionDocument } from "../../../src/harnesses/records.ts";
import type { JsonObject } from "../../../src/json.ts";
import type { Profile } from "../../../src/profile/records.ts";
import { openaiResponses } from "../../../src/request/dialects/openai-responses.ts";

const FIXTURES = resolve(import.meta.dir, "../../fixtures/sessions/codex");
const ATIF_FIXTURES = resolve(import.meta.dir, "../../fixtures/atif");
const PROFILE = JSON.parse(readFileSync(join(FIXTURES, "profile.json"), "utf8")) as Profile;
const PLACEMENT = { home: "/home/example/.codex", workspace: "/home/example/project" };
const RECORDED = { date: "2026-03-04" };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function today(): string {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");

  return `${now.getFullYear()}-${month}-${day}`;
}

function inputOf(request: ReturnType<typeof deriveRequest>): JsonObject[] {
  const input = openaiResponses.render(request).input;

  return Array.isArray(input) ? (input as JsonObject[]) : [];
}

function firstText(item: JsonObject | undefined): string | undefined {
  const [part] = (item?.content as { text: string }[] | undefined) ?? [];

  return part?.text;
}

function withSteps(
  document: SessionDocument,
  edit: (steps: readonly Step[]) => Step[],
): SessionDocument {
  const [root, ...rest] = document.trajectory.trajectories;
  if (root === undefined) throw new Error("no trajectory");

  return {
    ...document,
    trajectory: {
      ...document.trajectory,
      trajectories: [{ ...root, steps: edit(root.steps) }, ...rest],
    },
  };
}

test("a user turn: the live base item, the stored items without passthrough, then the turn's item with a fresh id", async () => {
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
    id: "msg_00000000-0000-5000-8000-0000000000e1",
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
  expect(String(input[5]?.id).replace(/^msg_/, "")).toMatch(UUID);
  expect(request.params.extras).toMatchObject({
    prompt_cache_key: "00000000-0000-4000-8000-000000000001",
    parallel_tool_calls: true,
    client_metadata: {
      thread_id: "00000000-0000-4000-8000-000000000001",
      session_id: "00000000-0000-4000-8000-000000000001",
      originator: "codex_exec",
    },
  });
});

test("a compaction turn: the live compaction body with the prompt item as it is, no tools, no parallel calls", async () => {
  const document = await read(join(FIXTURES, "text-turn.jsonl"));
  const request = deriveRequest(document, PROFILE, { type: "compact" }, PLACEMENT, RECORDED);
  const input = inputOf(request);

  expect(input.at(-1)).toEqual({
    type: "message",
    role: "user",
    content: [{ type: "input_text", text: PROFILE.wrapping.compaction_prompt }],
  });
  expect(request.tools).toEqual([]);
  expect(request.params.extras).toMatchObject({ parallel_tool_calls: false });
});

test("after a kept compaction, input is the base item, the kept history, and what came after", async () => {
  const document = await read(join(FIXTURES, "compaction.jsonl"));
  const request = deriveRequest(
    document,
    PROFILE,
    { type: "user", text: "Third question." },
    PLACEMENT,
    RECORDED,
  );

  expect(inputOf(request).map((item) => firstText(item)?.slice(0, 20))).toEqual([
    "You are an example c",
    "<skills_instructions",
    "# AGENTS.md instruct",
    "First question.",
    "Another language mod",
    "Second question.",
    "Second answer.",
    "Third question.",
  ]);
  expect(inputOf(request)).toHaveLength(8);
});

test("a compaction step the trajectory added, and an edited summary, are honoured the way the writer honours them", async () => {
  const document = await read(join(FIXTURES, "compaction.jsonl"));
  const fresh = withSteps(document, (steps) =>
    steps.map((step, index) =>
      index === 5 ? { source: "system", compaction: { summary: "Fresh summary." } } : step,
    ),
  );
  const edited = withSteps(document, (steps) =>
    steps.map((step, index) =>
      index === 5 ? { ...step, compaction: { summary: "New summary." } } : step,
    ),
  );
  const heads = (turned: SessionDocument) =>
    inputOf(
      deriveRequest(turned, PROFILE, { type: "user", text: "Next." }, PLACEMENT, RECORDED),
    ).map((item) => firstText(item)?.slice(0, 20));

  expect(heads(fresh)).toEqual([
    "You are an example c",
    "<skills_instructions",
    "# AGENTS.md instruct",
    "First question.",
    "Fresh summary.",
    "Second question.",
    "Second answer.",
    "Next.",
  ]);
  expect(heads(edited)).toEqual([
    "You are an example c",
    "<skills_instructions",
    "# AGENTS.md instruct",
    "First question.",
    "New summary.",
    "Second question.",
    "Second answer.",
    "Next.",
  ]);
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

test("the caller's slots win: the model slot sets the request's model, the date slot the day the check runs against", async () => {
  const document = await read(join(FIXTURES, "text-turn.jsonl"));

  expect(
    deriveRequest(document, PROFILE, { type: "user", text: "x" }, PLACEMENT, {
      ...RECORDED,
      model: "slot-model",
    }).model,
  ).toBe("slot-model");
  expect(() =>
    deriveRequest(document, PROFILE, { type: "user", text: "x" }, PLACEMENT, {}),
  ).toThrow(`date 2026-03-04 is now ${today()}`);
});

test("a placement the rollout was not recorded in is refused, naming what moved and the live path", async () => {
  const document = await read(join(FIXTURES, "text-turn.jsonl"));
  const movedWorkspace = { ...PLACEMENT, workspace: "/elsewhere" };
  const movedHome = { ...PLACEMENT, home: "/elsewhere/.codex" };
  const derive = (placement: typeof PLACEMENT) =>
    deriveRequest(document, PROFILE, { type: "user", text: "x" }, placement, RECORDED);

  expect(() => derive(movedWorkspace)).toThrow("cwd /home/example/project is now /elsewhere");
  expect(() => derive(movedHome)).toThrow("home /home/example/.codex is now /elsewhere/.codex");
  expect(() => derive(movedWorkspace)).toThrow("--live");

  const seeded = await read(join(FIXTURES, "seeded.jsonl"));
  expect(() =>
    deriveRequest(seeded, PROFILE, { type: "user", text: "x" }, movedHome, RECORDED),
  ).toThrow("home /home/example/.codex is now /elsewhere/.codex");
});

test("a trajectory without the harness's environment context, and a call whose arguments are not an object, are refused by name", async () => {
  const foreign: SessionDocument = {
    trajectory: readAtifFile(join(ATIF_FIXTURES, "compaction-step.atif.jsonl")).document,
    blobs: new Map(),
  };
  const raw = await read(join(FIXTURES, "raw-arguments.jsonl"));

  const onlyBase = withSteps(await read(join(FIXTURES, "compaction.jsonl")), (steps) =>
    steps.filter((_step, index) => index !== 1 && index !== 2),
  );
  const anywhere = { home: "/wrong/home", workspace: "/wrong/ws" };

  expect(() => deriveRequest(foreign, PROFILE, { type: "user", text: "x" }, PLACEMENT, {})).toThrow(
    "no environment context a Codex session wrote",
  );
  expect(() =>
    deriveRequest(onlyBase, PROFILE, { type: "user", text: "x" }, anywhere, { date: "2099-01-01" }),
  ).toThrow("no environment context a Codex session wrote");
  expect(() =>
    deriveRequest(raw, PROFILE, { type: "user", text: "x" }, PLACEMENT, RECORDED),
  ).toThrow('call "call_1" carries arguments that are not a JSON object ([1, 2])');
});

test("the derived base item carries the base step's text once the mirror is dropped; a mirror that disagrees is refused", async () => {
  const document = await read(join(FIXTURES, "text-turn.jsonl"));
  const stepEdited = withSteps(document, (steps) =>
    steps.map((step, index) =>
      index === 0
        ? {
            ...step,
            content: [
              {
                type: "text",
                text: "You are an edited agent.",
                extensions: step.content?.[0]?.extensions,
              },
            ],
          }
        : step,
    ),
  );
  const [root] = stepEdited.trajectory.trajectories;
  if (root === undefined) throw new Error("no trajectory");

  const { system_instructions: _mirror, ...agent } = root.trajectory.agent;
  const mirrorDropped: SessionDocument = {
    ...stepEdited,
    trajectory: {
      ...stepEdited.trajectory,
      trajectories: [{ ...root, trajectory: { ...root.trajectory, agent } }],
    },
  };
  const derive = (turned: SessionDocument) =>
    deriveRequest(turned, PROFILE, { type: "user", text: "x" }, PLACEMENT, RECORDED);

  expect(firstText(inputOf(derive(mirrorDropped))[0])).toBe("You are an edited agent.");
  expect(() => derive(stepEdited)).toThrow("base instructions differ");
});

test("an edited retained message reaches the derived request through the rebuilt compaction history", async () => {
  const document = await read(join(FIXTURES, "compaction.jsonl"));
  const edited = withSteps(document, (steps) =>
    steps.map((step, index) =>
      index === 3 ? { ...step, content: [{ type: "text", text: "Revised question." }] } : step,
    ),
  );
  const input = inputOf(
    deriveRequest(edited, PROFILE, { type: "user", text: "Next." }, PLACEMENT, RECORDED),
  );

  expect(input.map((item) => [item.id, firstText(item)?.slice(0, 18)])).toEqual([
    ["msg_00000000-0000-5000-8000-0000000000e1", "You are an example"],
    ["msg_dev_2", "<skills_instructio"],
    ["msg_ctx_1", "# AGENTS.md instru"],
    ["msg_user_1", "Revised question."],
    [expect.stringMatching(/^msg_/), "Another language m"],
    ["msg_user_2", "Second question."],
    ["msg_asst_2", "Second answer."],
    [expect.stringMatching(/^msg_/), "Next."],
  ]);
});

test("a profile whose probe saw no compaction refuses a compaction turn and points at the live path", async () => {
  const document = await read(join(FIXTURES, "text-turn.jsonl"));
  const profile = { ...PROFILE, request: { ...PROFILE.request, compact: null } };

  expect(() => deriveRequest(document, profile, { type: "compact" }, PLACEMENT, RECORDED)).toThrow(
    "no live compaction request; use --live",
  );
});

test("a base instructions step carrying any other part is refused by name: Codex rebuilds the base item, and what it sends for the rest is unverified", async () => {
  const document = withSteps(await read(join(FIXTURES, "text-turn.jsonl")), (steps) =>
    steps.map((step, index) =>
      index === 0
        ? { ...step, content: [{ type: "text", text: "A note before." }, ...(step.content ?? [])] }
        : step,
    ),
  );

  expect(() =>
    deriveRequest(document, PROFILE, { type: "user", text: "Next." }, PLACEMENT, RECORDED),
  ).toThrow("the base instructions step carries parts past the base text");
});

test("a later environment block without a cwd does not erase the recorded one: the placement check reads each tag's last value across the blocks", async () => {
  const document = withSteps(await read(join(FIXTURES, "text-turn.jsonl")), (steps) => [
    ...steps,
    {
      source: "system",
      content: [
        {
          type: "text",
          text: "<environment_context>\n  <shell>bash</shell>\n</environment_context>",
        },
      ],
    },
  ]);
  const moved = { home: PLACEMENT.home, workspace: "/home/example/elsewhere" };

  expect(() =>
    deriveRequest(document, PROFILE, { type: "user", text: "x" }, moved, RECORDED),
  ).toThrow("cwd /home/example/project is now /home/example/elsewhere");
  expect(() =>
    deriveRequest(document, PROFILE, { type: "user", text: "x" }, PLACEMENT, {
      date: "2026-03-05",
    }),
  ).toThrow("date 2026-03-04 is now 2026-03-05");
});

test("a second compaction carries forward what the first retained: the blocks reach the placement check and the input alike", async () => {
  const document = withSteps(await read(join(FIXTURES, "compaction.jsonl")), (steps) => [
    ...steps,
    { source: "system", compaction: { summary: "Second summary." } },
  ]);
  const texts = inputOf(
    deriveRequest(
      document,
      PROFILE,
      { type: "user", text: "Third question." },
      PLACEMENT,
      RECORDED,
    ),
  ).map((item) => firstText(item)?.slice(0, 20));

  expect(texts).toEqual([
    "You are an example c",
    "<skills_instructions",
    "# AGENTS.md instruct",
    "First question.",
    "Another language mod",
    "Second question.",
    "Second summary.",
    "Third question.",
  ]);
});
