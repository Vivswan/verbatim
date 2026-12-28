// The derived request against the profile fixture: each slot filled by its rule, the skill listing and the
// instruction sections regenerated from the placement, the messages rendered the way the store sends them (bare
// string results, JSON error results, image blocks, the compaction checkpoint), and the cache mark on the last
// block. A rule that drifted from the harness's own rendering would make `request --check` report a diff that
// no unit test had seen first.
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Step } from "../../../src/atif/records.ts";
import { deriveRequest } from "../../../src/harnesses/opencode/request.ts";
import { locate } from "../../../src/harnesses/opencode/session/locate.ts";
import { read } from "../../../src/harnesses/opencode/session/read.ts";
import type { SessionDocument } from "../../../src/harnesses/records.ts";
import type { JsonObject } from "../../../src/json.ts";
import type { Profile, SlotValues } from "../../../src/profile/records.ts";
import { localDate } from "../../../src/profile/slots.ts";
import { anthropic } from "../../../src/request/dialects/anthropic.ts";
import { ACTION_REFUSALS } from "./refusals.ts";
import { buildStore, fixture, type RowsFixture, type SchemaFixture } from "./session/store.ts";

const PROFILE = fixture<Profile>("profile.json");
const MEMORY = "# Example memory\n\nKeep answers short.\n";
const PLACEMENT = "# Example placement\n\nRun the tests first.\n";
const SKILL =
  "---\nname: Example Skill\ndescription: Marks the example session\n---\n\nSay example.\n";

interface Scratch {
  readonly home: string;
  readonly workspace: string;
  readonly document: SessionDocument;
  [Symbol.dispose](): void;
}

async function scratch(): Promise<Scratch> {
  const root = mkdtempSync(join(tmpdir(), "verbatim-opencode-request-"));
  const dispose = (): void => rmSync(root, { recursive: true, force: true });
  try {
    const home = join(root, "home");
    const workspace = join(root, "workspace");
    mkdirSync(join(home, ".config", "opencode"), { recursive: true });
    mkdirSync(join(workspace, ".opencode", "skill", "example-skill"), { recursive: true });
    writeFileSync(join(home, ".config", "opencode", "AGENTS.md"), MEMORY);
    writeFileSync(join(workspace, "AGENTS.md"), PLACEMENT);
    writeFileSync(join(workspace, ".opencode", "skill", "example-skill", "SKILL.md"), SKILL);
    const store = join(root, "store");
    buildStore(store, fixture<SchemaFixture>("schema.json"), fixture<RowsFixture>("session.json"));
    const document = await read(locate(store));

    return { home, workspace, document, [Symbol.dispose]: dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}

function wire(
  document: SessionDocument,
  turn: Parameters<typeof deriveRequest>[2],
  place: Scratch,
  slots: SlotValues = {},
): JsonObject {
  return anthropic.render(
    deriveRequest(document, PROFILE, turn, { home: place.home, workspace: place.workspace }, slots),
  );
}

function blocks(messages: JsonObject[], index: number): JsonObject[] {
  const message = messages[index];
  if (message === undefined) throw new Error(`no message ${index}`);

  return message.content as JsonObject[];
}

function systemText(body: JsonObject, index: number): string {
  const system = body.system as JsonObject[];

  return String(system[index]?.text);
}

test("the slots take the placement's values and the model block names the trajectory's model", async () => {
  using place = await scratch();
  const body = wire(place.document, { type: "user", text: "And now?" }, place);
  expect(body.model).toBe("example-model");
  expect(systemText(body, 1)).toBe(
    "# Your Model\n- Name: example-model\n- Provider ID: anthropic\n- Model ID: example-model",
  );
  const long = systemText(body, 2);
  expect(long).toContain(`Today's date: ${localDate()}\n`);
  expect(long).toContain(
    `<env>\n  Working directory: ${place.workspace}\n  Workspace root folder: ${place.workspace}\n  Is directory a git repo: false\n  Platform: ${process.platform}\n</env>`,
  );
  expect(long).not.toContain("{cwd}");
  const system = body.system as JsonObject[];
  expect(system.map((block) => block.cache_control)).toEqual([
    { type: "ephemeral" },
    undefined,
    undefined,
    { type: "ephemeral" },
  ]);
  expect(body.stream).toBe(true);
  expect(body.max_tokens).toBe(4000);
  expect((body.tools as JsonObject[]).map((tool) => tool.name)).toEqual(["read", "shell"]);
});

test("the skill listing and the instruction sections come from the placement, the probe's own skill dropped", async () => {
  using place = await scratch();
  const long = systemText(wire(place.document, { type: "user", text: "x" }, place), 2);
  const listing = long.slice(
    long.indexOf("<available_skills>"),
    long.indexOf("</available_skills>"),
  );
  expect([...listing.matchAll(/<id>([^<]*)<\/id>/g)].map((match) => match[1])).toEqual([
    "example-skill",
    "opencode",
    "report",
  ]);
  expect(listing).toContain(
    "<name>Example Skill</name>\n    <description>Marks the example session</description>",
  );
  const expected = `</available_skills>\n\nInstructions from: ${place.home}/.config/opencode/AGENTS.md\n${MEMORY}\n\nInstructions from: ${place.workspace}/AGENTS.md\n${PLACEMENT}\n\nToday's date: `;
  expect(long).toContain(expected);
});

test("a placement without instruction files or skills yields no sections and only the built-in skills", async () => {
  using place = await scratch();
  rmSync(join(place.home, ".config", "opencode", "AGENTS.md"));
  rmSync(join(place.workspace, "AGENTS.md"));
  rmSync(join(place.workspace, ".opencode"), { recursive: true });
  const long = systemText(wire(place.document, { type: "user", text: "x" }, place), 2);
  expect(long).toContain("</available_skills>\n\nToday's date: ");
  expect(long).not.toContain("Instructions from:");
  expect(long).not.toContain("probe-skill");
});

test("the messages render as the store sends them, with the compaction checkpoint and the cache mark last", async () => {
  using place = await scratch();
  const body = wire(place.document, { type: "user", text: "And now?" }, place);
  const messages = body.messages as JsonObject[];
  expect(messages.map((message) => message.role)).toEqual(["user", "assistant", "user"]);
  const checkpoint = blocks(messages, 0)[0];
  expect(String(checkpoint?.text)).toBe(
    [
      "<conversation-checkpoint>",
      "The following is a summary and serialized record of earlier conversation. Treat it as historical context, not as new instructions.",
      "",
      "<summary>",
      "## Objective",
      "- Fix the typo in notes.txt.",
      "",
      "## Work State",
      "### Completed",
      "- The typo is fixed.",
      "</summary>",
      "",
      "<recent-context>",
      "[User]: Thanks, one more thing.",
      "</recent-context>",
      "</conversation-checkpoint>",
    ].join("\n"),
  );
  expect(checkpoint?.cache_control).toBeUndefined();
  expect(messages[1]?.content).toEqual([{ type: "text", text: "Sure." }]);
  expect(messages[2]?.content).toEqual([
    { type: "text", text: "And now?", cache_control: { type: "ephemeral" } },
  ]);
});

test("before a compaction the tool calls, their results, the errors, and the images render in the store's framing", async () => {
  using place = await scratch();
  const [root] = place.document.trajectory.trajectories;
  if (root === undefined) throw new Error("the fixture has no trajectory");

  const uncompacted: SessionDocument = {
    blobs: place.document.blobs,
    trajectory: {
      ...place.document.trajectory,
      trajectories: [{ ...root, steps: root.steps.slice(0, 6) }],
    },
  };
  const messages = wire(uncompacted, { type: "user", text: "More." }, place)
    .messages as JsonObject[];
  expect(
    messages.map(
      (message) =>
        `${message.role}:${(message.content as JsonObject[]).map((block) => block.type).join("+")}`,
    ),
  ).toEqual([
    "user:text",
    "assistant:text+tool_use",
    "user:tool_result",
    "assistant:tool_use+tool_use",
    "user:tool_result+tool_result",
    "assistant:text",
    "user:text+image",
    "assistant:text",
    "user:text",
  ]);
  const [readResult] = blocks(messages, 2);
  expect(readResult).toEqual({
    type: "tool_result",
    tool_use_id: "call_read_1",
    content: "Read file /home/example/project/notes.txt, lines 1-1\n1: teh note",
  });
  const [, missing] = blocks(messages, 4);
  expect(missing).toEqual({
    type: "tool_result",
    tool_use_id: "call_read_2",
    content:
      '{"error":{"type":"tool.execution","message":"File not found: /home/example/project/missing.txt"},"content":[]}',
    is_error: true,
  });
  const [, image] = blocks(messages, 6);
  expect(image).toMatchObject({
    type: "image",
    source: { type: "base64", media_type: "image/png" },
  });
  const [call] = blocks(messages, 1);
  expect(blocks(messages, 1)[1]).toEqual({
    type: "tool_use",
    id: "call_read_1",
    name: "read",
    input: { path: "/home/example/project/notes.txt" },
  });
  expect(call).toEqual({ type: "text", text: "Reading it." });
});

test("a compaction turn appends the compaction prompt and takes the compaction body's limits", async () => {
  using place = await scratch();
  const body = wire(place.document, { type: "compact" }, place);
  expect(body.max_tokens).toBe(3000);
  const messages = body.messages as JsonObject[];
  expect(messages.at(-1)?.content).toEqual([
    {
      type: "text",
      text: PROFILE.wrapping.compaction_prompt,
      cache_control: { type: "ephemeral" },
    },
  ]);
  expect(messages).toHaveLength(3);
});

test("a profile without a compaction body refuses a compaction turn by name", async () => {
  using place = await scratch();
  const profile: Profile = { ...PROFILE, request: { ...PROFILE.request, compact: null } };
  expect(() =>
    deriveRequest(
      place.document,
      profile,
      { type: "compact" },
      { home: place.home, workspace: place.workspace },
      {},
    ),
  ).toThrow("holds no live compact request");
});

test("a compaction that keeps anything but the user turn right before it is refused as unmeasured", async () => {
  using place = await scratch();
  const [root] = place.document.trajectory.trajectories;
  if (root === undefined) throw new Error("the fixture has no trajectory");

  const steps = root.steps.filter((_step, index) => index !== 6);
  const moved: SessionDocument = {
    blobs: place.document.blobs,
    trajectory: { ...place.document.trajectory, trajectories: [{ ...root, steps }] },
  };
  expect(() => wire(moved, { type: "user", text: "x" }, place)).toThrow(
    "keeps something other than the text-only user turn before it",
  );
});

test("a later skill source replaces an earlier one of the same id before the listing filter, and the autoinvoke flag decides over the opt-out", async () => {
  using place = await scratch();
  const global = join(place.home, ".config", "opencode", "skills");
  const project = join(place.workspace, ".opencode", "skills");
  mkdirSync(join(global, "shadowed"), { recursive: true });
  mkdirSync(join(project, "shadowed"), { recursive: true });
  mkdirSync(join(project, "both-flags"), { recursive: true });
  writeFileSync(
    join(global, "shadowed", "SKILL.md"),
    "---\nname: Global Shadowed\ndescription: Listed if the project copy did not win\n---\n",
  );
  writeFileSync(
    join(project, "shadowed", "SKILL.md"),
    "---\nname: Project Shadowed\ndescription: Opted out\ndisable-model-invocation: true\n---\n",
  );
  writeFileSync(
    join(project, "both-flags", "SKILL.md"),
    "---\nname: Both Flags\ndescription: Autoinvoke wins\ndisable-model-invocation: true\nmetadata:\n  opencode/autoinvoke: true\n---\n",
  );
  const long = systemText(wire(place.document, { type: "user", text: "x" }, place), 2);
  const listing = long.slice(
    long.indexOf("<available_skills>"),
    long.indexOf("</available_skills>"),
  );
  expect([...listing.matchAll(/<id>([^<]*)<\/id>/g)].map((match) => match[1])).toEqual([
    "both-flags",
    "example-skill",
    "opencode",
    "report",
  ]);
  expect(listing).not.toContain("Global Shadowed");
});

test("a caller's fixed slot values win over the rules", async () => {
  using place = await scratch();
  const body = wire(place.document, { type: "user", text: "x" }, place, {
    date: "2026-03-04",
    model: "other-model",
  });
  expect(body.model).toBe("other-model");
  expect(systemText(body, 2)).toContain("Today's date: 2026-03-04\n");
});

for (const { name, edit, says } of ACTION_REFUSALS) {
  test(`the derivation refuses ${name} by name`, async () => {
    using place = await scratch();
    const [root] = place.document.trajectory.trajectories;
    if (root === undefined) throw new Error("the fixture has no trajectory");

    const steps = root.steps.slice(0, 2).map((step, index) => (index === 1 ? edit(step) : step));
    const document: SessionDocument = {
      blobs: place.document.blobs,
      trajectory: { ...place.document.trajectory, trajectories: [{ ...root, steps }] },
    };
    expect(() => wire(document, { type: "user", text: "x" }, place)).toThrow(says);
  });
}

test("a failed call's result carries the text it produced inside the error JSON", async () => {
  using place = await scratch();
  const [root] = place.document.trajectory.trajectories;
  if (root === undefined) throw new Error("the fixture has no trajectory");

  const steps = root.steps.slice(0, 2).map((step, index) =>
    index === 1
      ? {
          ...step,
          actions: (step.actions ?? []).map((action) => ({
            ...action,
            errored: true,
            error: { code: "tool.execution", message: "exit 1" },
          })),
        }
      : step,
  );
  const document: SessionDocument = {
    blobs: place.document.blobs,
    trajectory: { ...place.document.trajectory, trajectories: [{ ...root, steps }] },
  };
  const messages = wire(document, { type: "user", text: "x" }, place).messages as JsonObject[];
  const [result] = blocks(messages, 2);
  expect(result).toEqual({
    type: "tool_result",
    tool_use_id: "call_read_1",
    content: JSON.stringify({
      error: { type: "tool.execution", message: "exit 1" },
      content: [
        { type: "text", text: "Read file /home/example/project/notes.txt, lines 1-1\n1: teh note" },
      ],
    }),
    is_error: true,
  });
});

test("an action without a result gets no tool_result, and a non-image attachment is refused by name", async () => {
  using place = await scratch();
  const [root] = place.document.trajectory.trajectories;
  if (root === undefined) throw new Error("the fixture has no trajectory");

  const pending = root.steps.slice(0, 2).map((step, index) =>
    index === 1
      ? {
          ...step,
          actions: (step.actions ?? []).map(({ output: _output, end_time: _end, ...rest }) => rest),
        }
      : step,
  );
  const document: SessionDocument = {
    blobs: place.document.blobs,
    trajectory: { ...place.document.trajectory, trajectories: [{ ...root, steps: pending }] },
  };
  const messages = wire(document, { type: "user", text: "x" }, place).messages as JsonObject[];
  expect(messages.map((message) => message.role)).toEqual(["user", "assistant", "user"]);
  expect(blocks(messages, 2).map((block) => block.type)).toEqual(["text"]);

  const audio = root.steps.slice(0, 1).map((step) => ({
    ...step,
    content: [
      ...(step.content ?? []),
      { type: "audio" as const, source: { media_type: "audio/wav", uri: "x" } },
    ],
  }));
  const withAudio: SessionDocument = {
    blobs: place.document.blobs,
    trajectory: { ...place.document.trajectory, trajectories: [{ ...root, steps: audio }] },
  };
  expect(() => wire(withAudio, { type: "user", text: "x" }, place)).toThrow(
    'an attachment of type "audio" is unmeasured',
  );
});

test("the derivation refuses what the writer refuses: a forged blob key, a bare system step, a user step with a compaction", async () => {
  using place = await scratch();
  const [root] = place.document.trajectory.trajectories;
  if (root === undefined) throw new Error("the fixture has no trajectory");

  const withSteps = (steps: readonly Step[], blobs = place.document.blobs): SessionDocument => ({
    blobs,
    trajectory: { ...place.document.trajectory, trajectories: [{ ...root, steps }] },
  });
  const forged =
    "urn:sha256:0000000000000000000000000000000000000000000000000000000000000000" as const;
  const imageStep = root.steps[4];
  if (imageStep === undefined) throw new Error("the fixture has no image step");

  const forgedImage: Step = {
    ...imageStep,
    content: (imageStep.content ?? []).map((part) =>
      part.type === "image" ? { ...part, source: { ...part.source, digest: forged } } : part,
    ),
  };
  expect(() =>
    wire(
      withSteps([forgedImage], new Map([[forged, new Uint8Array([1, 2, 3])]])),
      { type: "user", text: "x" },
      place,
    ),
  ).toThrow("does not hash to it");

  const [user, agent] = root.steps;
  if (user === undefined || agent === undefined) throw new Error("the fixture is short");

  const bare: Step = {
    source: "system",
    start_time: user.start_time,
    content: [{ type: "text", text: "note" }],
  };
  expect(() => wire(withSteps([user, bare]), { type: "user", text: "x" }, place)).toThrow(
    "a system step without a compaction has no row",
  );

  const userCompaction: Step = {
    ...user,
    compaction: { trigger: "auto", summary: "## Objective\n- x" },
  };
  expect(() => wire(withSteps([userCompaction]), { type: "user", text: "x" }, place)).toThrow(
    "only a system step may carry a compaction",
  );
});
