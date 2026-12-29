// The next-turn request: the profile's live request cloned with its slots filled, the session's own last request
// taken verbatim where it has one, the new turn placed as the harness places it, and the file-quoting reminders
// regenerated for the placement. A drift here is exactly the diff `request --check` would print.
import { expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { sha256Urn } from "../../../../src/atif/document/blobs.ts";
import { type Step, VERBATIM_EXTENSION_NAMESPACE } from "../../../../src/atif/document/records.ts";
import { readAtifFile } from "../../../../src/atif/v2/read.ts";
import type { StoreRow } from "../../../../src/harnesses/claude-code/harness/records.ts";
import { memoryPath } from "../../../../src/harnesses/claude-code/request/blocks.ts";
import { deriveRequest } from "../../../../src/harnesses/claude-code/request/derive.ts";
import { projectSlug } from "../../../../src/harnesses/claude-code/session/locate.ts";
import { readSession } from "../../../../src/harnesses/claude-code/session/read.ts";
import { messageHash } from "../../../../src/harnesses/claude-code/store/hash.ts";
import type {
  Placement,
  SessionDocument,
  Turn,
} from "../../../../src/harnesses/contract/records.ts";
import { localDate } from "../../../../src/profile/measure/slots.ts";
import type { SlotValues } from "../../../../src/profile/store/records.ts";
import { anthropic } from "../../../../src/request/anthropic.ts";
import type { Message, Request, TextPart } from "../../../../src/request/records.ts";
import type { JsonObject } from "../../../../src/shared/json.ts";
import {
  FOREIGN_ATIF,
  FULL_SESSION,
  filledProfile,
  profile,
  WORKSPACE,
  withScratch,
  writeChecked,
} from "../harness/fixtures.ts";

// The derive as the CLI calls it: the profile filled by the profile module for the placement, the caller's fixed
// slot values beside it.
function derive(
  document: SessionDocument,
  turn: Turn,
  placement: Placement,
  slots: SlotValues = {},
): Request {
  return deriveRequest(document, filledProfile(placement, slots), turn, placement, slots);
}

// The foreign fixture names no image, so its document travels with no blobs.
function foreignDocument(): SessionDocument {
  return { trajectory: readAtifFile(FOREIGN_ATIF).document, blobs: new Map() };
}

const COMPACTION_PROMPT =
  "CRITICAL: Respond with TEXT ONLY. Do NOT call any tools.\n\nSummarize the conversation so far in a <summary> block.";

function texts(message: Message | undefined): string[] {
  return (message?.parts ?? [])
    .filter((part): part is TextPart => part.type === "text")
    .map((part) => part.text);
}

// The full fixture up to its last response, before the compaction that follows it.
function beforeCompaction(home: string): string {
  const lines = readFileSync(FULL_SESSION, "utf8").split("\n");
  const boundary = lines.findIndex((line) => line.includes('"subtype":"compact_boundary"'));
  const dir = join(home, "projects", projectSlug(WORKSPACE));
  mkdirSync(dir, { recursive: true });
  const path = join(dir, "11111111-1111-4111-8111-111111111111.jsonl");
  writeFileSync(path, `${lines.slice(0, boundary).join("\n")}\n`);

  return path;
}

test("a session the store wrote: its messages composed from the store's rows in order, then the new turn", async () => {
  await withScratch((home) => {
    const document = readSession(beforeCompaction(home));
    const request = derive(
      document,
      { type: "user", text: "And now?" },
      { home, osHome: home, workspace: WORKSPACE },
      {},
    );
    const messages = request.messages ?? [];
    expect(request.model).toBe("example-model");
    expect(texts(messages[0])[0]).toStartWith("<system-reminder>\nCodebase and user instructions");
    expect(texts(messages[0]).at(-1)).toBe("Read notes.txt and summarize it.");
    expect(messages[1]).toMatchObject({ role: "user", extras: { role: "system" } });
    expect(texts(messages[1])[0]).toStartWith("# Environment");
    expect(messages.map((message) => message.role).slice(2, 12)).toEqual([
      "assistant",
      "user",
      "assistant",
      "user",
      "assistant",
      "user",
      "assistant",
      "user",
      "assistant",
      "user",
    ]);
    expect(texts(messages[12])).toEqual(["The folder is missing; the count is delegated."]);
    expect(messages.at(-1)).toEqual({
      role: "user",
      parts: [
        {
          type: "text",
          text: "And now?",
          extras: { type: "text", cache_control: { type: "ephemeral" } },
        },
      ],
      origin: { from: "turn" },
    });
  });
});

test("every message and system block names what it renders: a written session's reminders name the system steps that hold them, a foreign document's the kinds the derive puts in", async () => {
  await withScratch((home) => {
    const document = readSession(beforeCompaction(home));
    const request = derive(
      document,
      { type: "user", text: "And now?" },
      { home, osHome: home, workspace: WORKSPACE },
      {},
    );
    const messages = request.messages ?? [];
    expect(request.system?.map((block) => block.origin)).toEqual([
      { from: "prompt" },
      { from: "prompt" },
      { from: "prompt" },
    ]);
    expect(messages.every((message) => message.origin !== undefined)).toBe(true);
    expect(messages[0]?.origin).toMatchObject({ from: "step" });
    const [reminder] = messages[0]?.parts ?? [];
    expect(reminder?.type === "text" ? reminder.origin : undefined).toMatchObject({
      from: "part",
      part: 0,
    });
    expect(messages[1]?.origin).toMatchObject({ from: "step" });
    expect(messages[3]?.origin).toMatchObject({ from: "action" });
    expect(messages.at(-1)?.origin).toEqual({ from: "turn" });
  });
  const foreign = foreignDocument();
  await withScratch((scratch) => {
    const workspace = join(scratch, "work");
    const home = join(scratch, "home");
    mkdirSync(workspace, { recursive: true });
    writeFileSync(join(workspace, "CLAUDE.md"), "# Mine\n\nBe brief.\n");
    const request = derive(foreign, { type: "compact" }, { home, osHome: home, workspace }, {});
    const [first, date] = request.messages ?? [];
    // The foreign document compacts at its fifth step, so the history opens with that summary, the user step after
    // it merged in as the harness merges adjacent user rows, and the compaction prompt as the turn's block of the
    // same message; a compaction on a session the harness opens carries no reminder but the date, after the prompt.
    expect(request.messages).toHaveLength(2);
    expect(first?.origin).toEqual({ from: "step", step: 5 });
    expect(first?.parts.map((part) => (part.type === "text" ? part.origin : undefined))).toEqual([
      undefined,
      { from: "step", step: 6 },
      { from: "turn" },
    ]);
    expect(date?.origin).toEqual({ from: "injected", kind: "system-turn" });
  });
});

test("the system blocks and tools of a written session come from its own last shape, behind the billing header", async () => {
  await withScratch((home) => {
    const document = readSession(beforeCompaction(home));
    const request = derive(
      document,
      { type: "user", text: "And now?" },
      { home, osHome: home, workspace: WORKSPACE },
      {},
    );
    expect(request.system?.map((block) => block.text.slice(0, 30))).toEqual([
      "x-anthropic-billing-header: cc",
      "You are a Claude agent, built ",
      "\nYou are an agent working with",
    ]);
    expect(request.system?.map((block) => block.extras?.cache_control)).toEqual([
      undefined,
      { type: "ephemeral" },
      { type: "ephemeral" },
    ]);
    expect(
      request.tools?.map((tool) => (tool.type === "function" ? tool.name : tool.type)),
    ).toEqual(["Read", "Bash", "Agent"]);
    expect(request.params).toMatchObject({ max_tokens: 32000, stream: true });
  });
});

test("a compaction turn opens a user message with the profile's compaction prompt after a response, or appends it to a waiting user message", async () => {
  await withScratch((home) => {
    const document = readSession(beforeCompaction(home));
    const request = derive(
      document,
      { type: "compact" },
      { home, osHome: home, workspace: WORKSPACE },
      {},
    );
    const [before, last] = (request.messages ?? []).slice(-2);
    expect(before?.role).toBe("assistant");
    expect(last?.role).toBe("user");
    expect(last?.origin).toEqual({ from: "turn" });
    expect(texts(last)).toEqual([COMPACTION_PROMPT]);
  });
  const foreign = foreignDocument();
  await withScratch((home) => {
    const request = derive(
      foreign,
      { type: "compact" },
      { home, osHome: home, workspace: WORKSPACE },
      {},
    );
    const [waiting, date] = (request.messages ?? []).slice(-2);
    expect(texts(waiting).slice(-2)).toEqual(["Thanks.\n", COMPACTION_PROMPT]);
    expect(texts(date)).toEqual([`Today's date is ${localDate()}.`]);
    expect(JSON.stringify(request.messages)).not.toContain("No response requested.");
  });
});

// Measured on 2.1.353 with HOME and CLAUDE_CONFIG_DIR apart: the skills, the memory file, and the config file holding
// the device id all come from the config directory, and nothing under the OS home's `.claude` is read.
test("a real placement: the skills, the memory reminder, and the device id come from the config directory, and the same files under the OS home's .claude are not read", async () => {
  const foreign = foreignDocument();
  await withScratch((osHome) => {
    const home = join(osHome, "cfg");
    const workspace = join(osHome, "work");
    const slug = projectSlug(workspace);
    mkdirSync(workspace, { recursive: true });
    for (const [path, text] of [
      [join(home, "skills", "mine", "SKILL.md"), "---\nname: mine\ndescription: Mine\n---\n"],
      [
        join(osHome, ".claude", "skills", "decoy", "SKILL.md"),
        "---\nname: decoy\ndescription: Decoy\n---\n",
      ],
      [
        join(home, "projects", slug, "memory", "MEMORY.md"),
        "# Memory\n\n- from the config directory\n",
      ],
      [
        join(osHome, ".claude", "projects", slug, "memory", "MEMORY.md"),
        "# Memory\n\n- from the OS home\n",
      ],
      [join(home, ".claude.json"), JSON.stringify({ userID: "cfg-device" })],
      [join(osHome, ".claude.json"), JSON.stringify({ userID: "os-device" })],
    ] as const) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, text);
    }

    const request = derive(
      foreign,
      { type: "user", text: "Next." },
      { home, osHome, workspace },
      {},
    );
    const first = request.messages?.at(-2);
    const systemTurn = request.messages?.at(-1);
    const memory = texts(first).find((text) => text.includes("Auto-memory")) ?? "";
    const listing = texts(systemTurn)[0] ?? "";
    const rendered = JSON.stringify(anthropic.render(request));

    expect(listing).toContain("- mine: Mine");
    expect(listing).not.toContain("decoy");
    expect(memory).toContain(`Contents of ${join(home, "projects", slug, "memory", "MEMORY.md")}`);
    expect(memory).toContain("from the config directory");
    expect(memory).not.toContain("from the OS home");
    expect(rendered).toContain("cfg-device");
    expect(rendered).not.toContain("os-device");
  });
});

// The binary names its cwd resolved, so a relative or slash-ended workspace has the memory file of its resolved path.
test("the memory file's path follows the resolved workspace: a trailing slash or a relative spelling names the same file", () => {
  expect(memoryPath("/tmp/example-work/")).toBe(memoryPath("/tmp/example-work"));
  expect(memoryPath(".")).toBe(memoryPath(process.cwd()));
  expect(memoryPath(".")).not.toContain("/-/");
});

// Measured on 2.1.353 in the default layout, the variable unset: the binary keeps `.claude.json` beside the config
// directory under HOME, where a default install has it, not inside the config directory.
test("a default install's placement, the config directory at its place under the OS home: the device id comes from the OS home's .claude.json, and one inside the config directory is not read", async () => {
  const foreign = foreignDocument();
  await withScratch((osHome) => {
    const home = join(osHome, ".claude");
    const workspace = join(osHome, "work");
    mkdirSync(home, { recursive: true });
    mkdirSync(workspace, { recursive: true });
    writeFileSync(join(osHome, ".claude.json"), JSON.stringify({ userID: "os-device" }));
    writeFileSync(join(home, ".claude.json"), JSON.stringify({ userID: "cfg-device" }));

    const rendered = JSON.stringify(
      anthropic.render(
        derive(foreign, { type: "user", text: "Next." }, { home, osHome, workspace }, {}),
      ),
    );

    expect(rendered).toContain("os-device");
    expect(rendered).not.toContain("cfg-device");
  });
});

test("a document from elsewhere opens on the new turn: the reminders regenerated from the placement before its text, then the system turn, the unanswered prompt before it answered by the harness's own response", async () => {
  const foreign = foreignDocument();
  await withScratch((scratch) => {
    const workspace = join(scratch, "work");
    const home = join(scratch, "home");
    mkdirSync(workspace, { recursive: true });
    writeFileSync(join(workspace, "CLAUDE.md"), "# Mine\n\nBe brief.\n");
    const memoryDir = join(home, "projects", projectSlug(workspace), "memory");
    mkdirSync(memoryDir, { recursive: true });
    writeFileSync(join(memoryDir, "MEMORY.md"), "# Memory\n\n- likes tests\n");

    const request = derive(
      foreign,
      { type: "user", text: "Next." },
      { home, osHome: home, workspace },
      {},
    );
    const messages = request.messages ?? [];
    const first = messages.at(-2);
    const systemTurn = messages.at(-1);
    const rest = messages.slice(0, -2);
    const opening = texts(first);
    expect(opening).toHaveLength(4);
    expect(opening[0]).toBe(
      [
        "<system-reminder>",
        "Codebase and user instructions are shown below. Be sure to adhere to these instructions. IMPORTANT: These instructions OVERRIDE any default behavior and you MUST follow them exactly as written.",
        "",
        `Contents of ${workspace}/CLAUDE.md (project instructions, checked into the codebase):`,
        "",
        "# Mine",
        "",
        "Be brief.",
        "</system-reminder>",
      ].join("\n"),
    );
    expect(opening[1]).toBe(
      [
        "<system-reminder>",
        "Auto-memory is shown below.",
        "",
        `Contents of ${join(memoryDir, "MEMORY.md")} (user's auto-memory, persists across conversations):`,
        "",
        `Each line's leading "> " was added here: leave it out of edits to the file.`,
        "",
        "> # Memory",
        "> ",
        "> - likes tests",
        "</system-reminder>",
      ].join("\n"),
    );
    expect(opening[2]).toStartWith("<system-reminder>\nAttribution");
    expect(systemTurn).toMatchObject({ extras: { role: "system" } });
    const turn = texts(systemTurn)[0] ?? "";
    expect(turn).toContain(
      ` - Primary working directory: ${workspace}\n - Is a git repository: false`,
    );
    expect(turn).toContain("You are powered by the model example-model.");
    expect(turn).toEndWith(`Today's date is ${localDate()}.`);
    expect(opening[2]).toEndWith("</system-reminder>\n");
    expect(texts(first).at(-1)).toBe("Next.");
    expect(rest.map((message) => message.role)).toEqual(["user", "assistant"]);
    expect(texts(rest[0])).toEqual([
      "The notes have one line; missing.txt does not exist.\n",
      "Thanks.",
    ]);
    expect(texts(rest[1])).toEqual(["No response requested."]);
    expect(request.tools?.length).toBe(2);
  });
});

test("a reminder for a file the placement lacks is left out rather than quoted empty", async () => {
  const foreign = foreignDocument();
  await withScratch((scratch) => {
    const request = derive(
      foreign,
      { type: "user", text: "Next." },
      { home: scratch, osHome: scratch, workspace: scratch },
      {},
    );
    expect(texts(request.messages?.at(-2)).map((text) => text.slice(0, 29))).toEqual([
      "<system-reminder>\nAttribution",
      "Next.",
    ]);
  });
});

test("a slot the caller fixes wins over the rule: the date and the model as given", async () => {
  const foreign = foreignDocument();
  await withScratch((scratch) => {
    const slots = { date: "2026-03-04", model: "other-model" };
    const request = derive(
      foreign,
      { type: "user", text: "Next." },
      { home: scratch, osHome: scratch, workspace: scratch },
      slots,
    );
    expect(request.model).toBe("other-model");
    const turn = texts(request.messages?.at(-1))[0] ?? "";
    expect(turn).toContain("You are powered by the model other-model.");
    expect(turn).toEndWith("Today's date is 2026-03-04.");
  });
});

test("a session whose last request follows the opening attachments gets one system turn, not two", async () => {
  const lines = readFileSync(FULL_SESSION, "utf8").split("\n");
  const firstResponse = lines.findIndex((line) => line.includes('"type":"assistant"'));
  await withScratch((home) => {
    const dir = join(home, "projects", projectSlug(WORKSPACE));
    mkdirSync(dir, { recursive: true });
    const path = join(dir, "11111111-1111-4111-8111-111111111111.jsonl");
    writeFileSync(path, `${lines.slice(0, firstResponse + 2).join("\n")}\n`);
    const request = derive(
      readSession(path),
      { type: "user", text: "Go on." },
      { home, osHome: home, workspace: WORKSPACE },
      {},
    );
    const roles = (request.messages ?? []).map((message) => message.extras?.role ?? message.role);
    expect(roles).toEqual(["user", "system", "assistant", "user"]);
  });
});

test("a document written here and read back still opens with the reminders and the system turn", async () => {
  const foreign = foreignDocument();
  await withScratch((scratch) => {
    const home = join(scratch, "home");
    const workspace = join(scratch, "work");
    mkdirSync(workspace, { recursive: true });
    writeFileSync(join(workspace, "CLAUDE.md"), "# Mine\n\nBe brief.\n");
    // The session's cwd is the workspace written to, so the document's environment says the same.
    const here = {
      ...foreign,
      trajectory: {
        ...foreign.trajectory,
        trajectories: foreign.trajectory.trajectories.map((trajectory) => ({
          ...trajectory,
          trajectory: { ...trajectory.trajectory, environments: [{ cwd: workspace }] },
        })),
      },
    };
    const written = writeChecked(here, profile(), { home, workspace });
    const back = readSession(written.paths[0] ?? "");
    const request = derive(
      back,
      { type: "user", text: "Next." },
      { home, osHome: home, workspace },
      {},
    );
    const [first, second] = (request.messages ?? []).slice(-2);
    expect(texts(first)[0]).toStartWith("<system-reminder>\nCodebase and user instructions");
    expect(second).toMatchObject({ extras: { role: "system" } });
  });
});

test("a system step from elsewhere is the meta row the writer gives it, which the harness never answers: the request derived before the round trip and after it are one", async () => {
  const foreign = foreignDocument();
  await withScratch((scratch) => {
    const home = join(scratch, "home");
    const workspace = join(scratch, "work");
    mkdirSync(workspace, { recursive: true });
    // The notice closes the document after the response, where a prompt of the person's own would be answered with
    // "No response requested." before the next turn.
    const notice: Step = {
      source: "system",
      start_time: "2026-03-04T10:00:06Z",
      content: [{ type: "text", text: "The build finished while you were away." }],
    };
    const noticed = {
      ...foreign,
      trajectory: {
        ...foreign.trajectory,
        trajectories: foreign.trajectory.trajectories.map((trajectory) => ({
          ...trajectory,
          trajectory: { ...trajectory.trajectory, environments: [{ cwd: workspace }] },
          steps: [...trajectory.steps.slice(0, 4), notice],
        })),
      },
    };
    const turn: Turn = { type: "user", text: "Next." };
    const placement = { home, osHome: home, workspace };

    const before = derive(noticed, turn, placement, {});
    const written = writeChecked(noticed, profile(), { home, workspace });
    const after = derive(readSession(written.paths[0] ?? ""), turn, placement, {});

    expect(after).toEqual(before);
    const messages = before.messages ?? [];
    expect(messages.map((message) => message.role)).toEqual([
      "user",
      "assistant",
      "user",
      "assistant",
      "user",
      "assistant",
      "user",
      "user",
    ]);
    expect(texts(messages[6]).slice(1)).toEqual([
      "The build finished while you were away.\n",
      "Next.",
    ]);
    expect(messages[7]).toMatchObject({ extras: { role: "system" } });
  });
});

test("after a compaction the conversation restarts with the summary, then the rows the boundary preserved; the harness's command rows and the new turn go as one message behind the turn's reminders, the date after", async () => {
  const document = readSession(FULL_SESSION);
  await withScratch((home) => {
    const request = derive(
      document,
      { type: "user", text: "And now?" },
      { home, osHome: home, workspace: WORKSPACE },
      {},
    );
    const messages = request.messages ?? [];
    expect(texts(messages[0])[0]).toStartWith("This session is being continued");
    expect(
      messages.slice(1).map((message) => message.parts.map((part) => part.type).join("+")),
    ).toEqual(["tool_call", "tool_result", "text", "text+text+text", "text"]);
    expect(texts(messages[3])).toEqual(["The folder is missing; the count is delegated."]);
    expect(texts(messages[4])[0]).toStartWith("<system-reminder>\nAttribution");
    expect(texts(messages[4])[1]).toStartWith("<local-command-caveat>");
    expect(texts(messages[4])[1]).toEndWith("\n");
    expect(texts(messages[4])[2]).toBe("And now?");
    expect(texts(messages[5])).toEqual([`Today's date is ${localDate()}.`]);
  });
});

// The e2e's written members showed it: a compaction on a session the harness opens carries the date alone, after
// the prompt, none of the reminders a user turn opens with.
test("a compact turn on a session the harness never opened carries the date alone, after the prompt", async () => {
  const foreign = foreignDocument();
  await withScratch((scratch) => {
    const home = join(scratch, "home");
    const workspace = join(scratch, "work");
    mkdirSync(workspace, { recursive: true });
    writeFileSync(join(workspace, "CLAUDE.md"), "# Mine\n\nBe brief.\n");
    const request = derive(foreign, { type: "compact" }, { home, osHome: home, workspace }, {});
    const [prompt, date] = (request.messages ?? []).slice(-2);
    expect(texts(prompt).at(-1)).toBe(COMPACTION_PROMPT);
    expect(date).toMatchObject({ extras: { role: "system" } });
    expect(texts(date)).toEqual([`Today's date is ${localDate()}.`]);
    expect(JSON.stringify(request.messages)).not.toContain("Codebase and user instructions");
  });
});

test("an action no content part names still sends its tool_use, as the writer stores it", async () => {
  const foreign = foreignDocument();
  const [main] = foreign.trajectory.trajectories;
  if (main === undefined) throw new Error("the fixture lost its trajectory");

  const bare = {
    ...foreign,
    trajectory: {
      ...foreign.trajectory,
      trajectories: [
        {
          ...main,
          steps: [
            main.steps[0] ?? { source: "user" as const },
            {
              source: "agent" as const,
              start_time: "2026-03-04T10:00:01Z",
              content: [{ type: "text" as const, text: "Counting." }],
              actions: [
                {
                  action_id: "call_bare",
                  name: "Bash",
                  arguments: { command: "wc -l notes.txt" },
                  output: [{ type: "text" as const, text: "1 notes.txt" }],
                },
              ],
            },
          ],
        },
      ],
    },
  };
  await withScratch((home) => {
    const request = derive(
      bare,
      { type: "user", text: "Next." },
      { home, osHome: home, workspace: WORKSPACE },
      {},
    );
    const [, response, result] = request.messages ?? [];
    expect(response?.parts.map((part) => part.type)).toEqual(["text", "tool_call"]);
    expect(result?.parts[0]).toMatchObject({ type: "tool_result", call_id: "call_bare" });
  });
});

test("a read session edited before its last request is derived from the edit, not from the index", async () => {
  await withScratch((home) => {
    const read = readSession(beforeCompaction(home));
    const [main] = read.trajectory.trajectories;
    if (main === undefined) throw new Error("no main trajectory");

    const edit = (index: number, text: string) => ({
      ...read,
      trajectory: {
        ...read.trajectory,
        trajectories: [
          {
            ...main,
            steps: main.steps.map((step, at) =>
              at === index ? { ...step, content: [{ type: "text" as const, text }] } : step,
            ),
          },
        ],
      },
    });
    const prompt = derive(
      edit(0, "An edited first prompt."),
      { type: "user", text: "Next." },
      { home, osHome: home, workspace: WORKSPACE },
      {},
    );
    expect(texts(prompt.messages?.[0]).at(-1)).toBe("An edited first prompt.");
    const reply = derive(
      edit(7, "An edited reply."),
      { type: "user", text: "Next." },
      { home, osHome: home, workspace: WORKSPACE },
      {},
    );
    expect(texts(reply.messages?.[4])).toEqual(["An edited reply."]);

    const inserted = {
      ...read,
      trajectory: {
        ...read.trajectory,
        trajectories: [
          {
            ...main,
            steps: [
              ...main.steps.slice(0, 8),
              { source: "user" as const, content: [{ type: "text" as const, text: "Inserted." }] },
              ...main.steps.slice(8),
            ],
          },
        ],
      },
    };
    const turn = { type: "user" as const, text: "Next." };
    const placement = { home, osHome: home, workspace: WORKSPACE };
    const whole = derive(read, turn, placement).messages ?? [];
    const grown = derive(inserted, turn, placement).messages ?? [];
    // The inserted prompt and the user step after it go as one message, as the harness merges adjacent user rows.
    expect(grown.length).toBe(whole.length);
    expect(grown.some((message) => texts(message).includes("Inserted.\n"))).toBe(true);
    const last = main.steps.length - 1;
    const retitled = derive(edit(last, "An edited last reply."), turn, placement).messages ?? [];
    expect(retitled.length).toBe(whole.length);
  });
});

test("the memory reminder quotes the first 200 lines of the memory file, frontmatter and block comments gone, and says what it cut", async () => {
  await withScratch((home) => {
    const memoryDir = join(home, "projects", projectSlug(WORKSPACE), "memory");
    mkdirSync(memoryDir, { recursive: true });
    const lines = Array.from({ length: 250 }, (_line, index) => `- note ${index + 1}`);
    writeFileSync(
      join(memoryDir, "MEMORY.md"),
      `---\ntitle: memory\n---\n<!-- a note to the maintainer -->\n# Memory\n\n${lines.join("\n")}\n`,
    );
    const request = derive(
      foreignDocument(),
      { type: "user", text: "Next." },
      { home, osHome: home, workspace: WORKSPACE },
    );
    const memory = texts(request.messages?.at(-2)).find((text) =>
      text.includes("Auto-memory is shown below."),
    );
    const quoted = (memory ?? "").split("\n").filter((line) => line.startsWith("> "));
    expect(quoted.slice(0, 2)).toEqual(["> # Memory", "> "]);
    expect(quoted.slice(-3)).toEqual([
      "> - note 198",
      "> ",
      '> WARNING: MEMORY.md is 252 lines (limit: 200). Only part of it was loaded: 52 of 252 lines were cut off, starting at line 201 ("- note 199"). Keep index entries to one line under ~200 chars; move detail into topic files.',
    ]);
    expect(quoted).toHaveLength(202);
  });
});

test("a block-level HTML comment leaves the instruction reminder with the blank line after it, the text after its closer kept as it is; one in a code fence, one indented, one inside a line, and one never closed stay", async () => {
  await withScratch((home) => {
    const workspace = join(home, "work");
    mkdirSync(workspace, { recursive: true });
    writeFileSync(
      join(workspace, "CLAUDE.md"),
      [
        "<!-- hidden -->",
        "",
        "# Mine",
        "```",
        "<!-- kept -->",
        "```",
        "<!-- hidden",
        "--> Follow this rule.",
        "Keep this too.",
        "   <!-- hidden, three spaces in -->",
        "Right after it.",
        "    <!-- kept as code -->",
        "- a list item <!-- kept inline --> stays",
        "<!-- never closed",
        "stays as well",
        "",
      ].join("\n"),
    );
    const request = derive(
      foreignDocument(),
      { type: "user", text: "Next." },
      { home, osHome: home, workspace },
    );
    const instructions = texts(request.messages?.at(-2)).find((text) =>
      text.includes("Codebase and user instructions"),
    );
    expect(instructions).toContain(
      "codebase):\n\n# Mine\n```\n<!-- kept -->\n```\n Follow this rule.\nKeep this too.\nRight after it.\n    <!-- kept as code -->\n- a list item <!-- kept inline --> stays\n<!-- never closed\nstays as well\n</system-reminder>",
    );
    expect(instructions).not.toContain("hidden");
  });
});

test("a code fence closes only on its own character, at least its length, with nothing after it", async () => {
  await withScratch((home) => {
    const workspace = join(home, "work");
    mkdirSync(workspace, { recursive: true });
    writeFileSync(
      join(workspace, "CLAUDE.md"),
      [
        "````md",
        "```",
        "<!-- kept one -->",
        "~~~~",
        "```` trailing",
        "<!-- kept two -->",
        "````",
        "<!-- hidden -->",
        "Be brief.",
        "",
      ].join("\n"),
    );
    const request = derive(
      foreignDocument(),
      { type: "user", text: "Next." },
      { home, osHome: home, workspace },
    );
    const instructions = texts(request.messages?.at(-2)).find((text) =>
      text.includes("Codebase and user instructions"),
    );
    expect(instructions).toContain("<!-- kept one -->");
    expect(instructions).toContain("<!-- kept two -->");
    expect(instructions).toContain("````\nBe brief.\n</system-reminder>");
    expect(instructions).not.toContain("hidden");
  });
});

test("the memory reminder stops at 25,000 characters before the 200th line, cut at a line end, and previews the first line it dropped", async () => {
  await withScratch((home) => {
    const memoryDir = join(home, "projects", projectSlug(WORKSPACE), "memory");
    mkdirSync(memoryDir, { recursive: true });
    // 177-character lines (178 bytes: one two-byte letter), 141 of them under the cap with their newlines, as
    // the binary kept them; a byte count would have stopped at 140.
    const lines = Array.from(
      { length: 150 },
      (_line, index) =>
        `- line ${String(index + 1).padStart(3, "0")} ${"abcdefghij".repeat(16)} cab\u00e9`,
    );
    writeFileSync(
      join(memoryDir, "MEMORY.md"),
      `# Memory\n- The probe likes short answers.\n${lines.join("\n")}\n- the final line\n`,
    );
    const request = derive(
      foreignDocument(),
      { type: "user", text: "Next." },
      { home, osHome: home, workspace: WORKSPACE },
    );
    const memory = texts(request.messages?.at(-2)).find((text) =>
      text.includes("Auto-memory is shown below."),
    );
    const quoted = (memory ?? "").split("\n").filter((line) => line.startsWith("> "));
    expect(quoted).toHaveLength(145);
    expect(quoted[142]).toBe(`> ${lines[140]}`);
    expect(quoted.slice(-2)).toEqual([
      "> ",
      `> WARNING: MEMORY.md is 26KB (limit: 24.4KB) \u2014 index entries are too long. Only part of it was loaded: ` +
        `10 of 153 lines were cut off, starting at line 144 ("${lines[141]?.slice(0, 80)}\u2026"). Keep index entries to one line under ~200 chars; move detail into topic files.`,
    ]);
  });
});

// A step as the reader keeps it: its one chain row, and the side rows before it; the rows are JSON, as read.
function kept(row: StoreRow, before: readonly StoreRow[] = []): Step["extensions"] {
  const record = { entries: [{ line: 0, before, row }] } as unknown as JsonObject;

  return { [VERBATIM_EXTENSION_NAMESPACE]: { record } };
}

function textStep(source: "user" | "agent", text: string, extensions: Step["extensions"]): Step {
  return { source, content: [{ type: "text", text }], extensions };
}

test("two user turns of one text share a hash in the harness's request index, and each still names its own step", async () => {
  // The index as the harness writes it: a request before each response, naming the messages sent by hash.
  const user = messageHash({ role: "user", content: [{ type: "text", text: "continue" }] });
  const assistant = messageHash({ role: "assistant", content: [{ type: "text", text: "ok" }] });
  const first: StoreRow = { type: "api-request", id: "r1", keep: 0, tail: [user], shapeHash: "s" };
  const second: StoreRow = {
    type: "api-request",
    id: "r2",
    base: "r1",
    keep: 1,
    tail: [assistant, user],
    shapeHash: "s",
  };
  const document: SessionDocument = {
    ...foreignDocument(),
    trajectory: {
      ...foreignDocument().trajectory,
      trajectories: [
        {
          type: "trajectory",
          trajectory_id: "33333333-3333-4333-8333-333333333333",
          trajectory: { agent: { name: "claude-code", model: { name: "example-model" } } },
          steps: [
            textStep("user", "continue", kept({ type: "user", uuid: "u1" })),
            textStep("agent", "ok", kept({ type: "assistant", uuid: "a1" }, [first])),
            textStep("user", "continue", kept({ type: "user", uuid: "u2" })),
            textStep("agent", "ok", kept({ type: "assistant", uuid: "a2" }, [second])),
          ],
        },
      ],
    },
  };
  await withScratch((scratch) => {
    const request = derive(
      document,
      { type: "user", text: "Next." },
      { home: scratch, osHome: scratch, workspace: scratch },
    );

    expect(request.messages?.map((message) => message.origin)).toEqual([
      { from: "step", step: 1 },
      { from: "step", step: 2 },
      { from: "step", step: 3 },
      { from: "step", step: 4 },
      { from: "turn" },
      { from: "injected", kind: "system-turn" },
    ]);
  });
});

test("the merged system turn names the first step that gives it a text: a system attachment holding an image alone claims nothing", async () => {
  const bytes = new Uint8Array([137, 80, 78, 71]);
  const digest = sha256Urn(bytes);
  const picture: Step = {
    source: "system",
    content: [{ type: "image", source: { media_type: "image/png", digest } }],
    extensions: kept({ type: "attachment", uuid: "t1", renderedRole: "system" }),
  };
  const environment: Step = {
    source: "system",
    content: [{ type: "text", text: "# Environment\nShell: bash" }],
    extensions: kept({ type: "attachment", uuid: "t2", renderedRole: "system" }),
  };
  const document: SessionDocument = {
    trajectory: {
      ...foreignDocument().trajectory,
      trajectories: [
        {
          type: "trajectory",
          trajectory_id: "55555555-5555-4555-8555-555555555555",
          trajectory: { agent: { name: "claude-code", model: { name: "example-model" } } },
          steps: [
            picture,
            environment,
            textStep("user", "Hi.", kept({ type: "user", uuid: "u1" })),
          ],
        },
      ],
    },
    blobs: new Map([[digest, bytes]]),
  };

  await withScratch((scratch) => {
    const request = derive(
      document,
      { type: "user", text: "Next." },
      { home: scratch, osHome: scratch, workspace: scratch },
    );

    // The system turn follows the user message, as every measured turn showed; the unanswered prompt draws the
    // harness's own response before the new turn.
    expect(
      request.messages?.map((message) => [message.extras?.role ?? message.role, message.origin]),
    ).toEqual([
      ["user", { from: "step", step: 3 }],
      ["system", { from: "step", step: 2 }],
      ["assistant", { from: "injected", kind: "response" }],
      ["user", { from: "turn" }],
    ]);
  });
});

test("an image block in a reminder the user's message carries names the step and part it came from, like a text block", async () => {
  const bytes = new Uint8Array([137, 80, 78, 71]);
  const digest = sha256Urn(bytes);
  const reminder: Step = {
    source: "system",
    content: [{ type: "image", source: { media_type: "image/png", digest } }],
    extensions: kept({ type: "attachment", uuid: "t1", renderedRole: "user" }),
  };
  const document: SessionDocument = {
    trajectory: {
      ...foreignDocument().trajectory,
      trajectories: [
        {
          type: "trajectory",
          trajectory_id: "44444444-4444-4444-8444-444444444444",
          trajectory: { agent: { name: "claude-code", model: { name: "example-model" } } },
          steps: [reminder, textStep("user", "What is this?", kept({ type: "user", uuid: "u1" }))],
        },
      ],
    },
    blobs: new Map([[digest, bytes]]),
  };

  await withScratch((scratch) => {
    const request = derive(
      document,
      { type: "user", text: "Next." },
      { home: scratch, osHome: scratch, workspace: scratch },
    );
    const [first] = request.messages ?? [];

    expect(first?.origin).toEqual({ from: "step", step: 2 });
    expect(first?.parts.map((part) => [part.type, part.origin])).toEqual([
      ["image", { from: "part", step: 1, part: 0 }],
      ["text", undefined],
    ]);
  });
});
