// The next-turn request: the profile's live request cloned with its slots filled, the session's own last request
// taken verbatim where it has one, the new turn placed as the harness places it, and the file-quoting reminders
// regenerated for the placement. A drift here is exactly the diff `request --check` would print.

import { expect, test } from "bun:test";
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { deleteInUnsafe, setInUnsafe, updateInUnsafe } from "@thi.ng/paths";
import { type Blobs, sha256Urn } from "../../../../src/atif/document/blobs.ts";
import { rootTrajectory, stepIdAt } from "../../../../src/atif/document/model.ts";
import {
  type Action,
  type ContentPart,
  type OutputContentPart,
  type Step,
  VERBATIM_EXTENSION_NAMESPACE,
} from "../../../../src/atif/document/records.ts";
import { harness } from "../../../../src/harnesses/claude-code/harness/harness.ts";
import {
  type Block,
  configFileOf,
  type StoreRow,
} from "../../../../src/harnesses/claude-code/harness/records.ts";
import {
  instructionsText,
  memoryPath,
} from "../../../../src/harnesses/claude-code/request/blocks.ts";
import { deriveRequest } from "../../../../src/harnesses/claude-code/request/derive.ts";
import {
  attachmentOf,
  type ComposedMessage,
  composeMessages,
  type TurnAttachment,
} from "../../../../src/harnesses/claude-code/request/wire.ts";
import { projectSlug, sessionIdOf } from "../../../../src/harnesses/claude-code/session/locate.ts";
import { readSession } from "../../../../src/harnesses/claude-code/session/read.ts";
import { writeRows } from "../../../../src/harnesses/claude-code/session/write.ts";
import { messageHash } from "../../../../src/harnesses/claude-code/store/hash.ts";
import { recordOfAction } from "../../../../src/harnesses/claude-code/store/retained.ts";
import { lastPerTurnEffort } from "../../../../src/harnesses/claude-code/store/rows.ts";
import type { FieldKey } from "../../../../src/harnesses/contract/paths.ts";
import type {
  Placement,
  SessionDocument,
  Turn,
} from "../../../../src/harnesses/contract/records.ts";
import { RECORD_KEYS } from "../../../../src/harnesses/contract/walk.ts";
import { localDate } from "../../../../src/profile/measure/slots.ts";
import { LONG_STEPS } from "../../../../src/profile/probe/suite/long.ts";
import {
  agentStep,
  document as suiteDoc,
  toolAction,
  userStep,
} from "../../../../src/profile/probe/suite/util.ts";
import { WITH_IMAGE } from "../../../../src/profile/probe/suite/with-image.ts";
import {
  PROBE_MODEL,
  type Profile,
  type SlotValues,
} from "../../../../src/profile/store/records.ts";
import { anthropic } from "../../../../src/request/anthropic.ts";

import type { Message, Request } from "../../../../src/request/records.ts";
import { bareText } from "../../../../src/request/util.ts";
import { placementLayout } from "../../../../src/sandbox/process/placement.ts";

import { isJsonObject, type JsonObject, type JsonValue } from "../../../../src/shared/json.ts";
import { edited, keysTo, planted } from "../../census/record-contract.ts";
import {
  ATTRIBUTION_ATTACHMENT,
  ATTRIBUTION_ROW_FIELDS,
  attachmentStep,
  attributionAgain,
  beforeCompaction,
  CARRIED_ROWS,
  CONTEXT_PIECES,
  FULL_SESSION,
  FULL_SLOTS,
  FULL_TREE,
  filledProfile,
  fixtureValues,
  foreignDocument,
  kept,
  LISTING_ATTACHMENTS,
  PIECES,
  PROFILE_ATTRIBUTION_LINES,
  placementsUnder,
  profile,
  remindersProfile,
  rowsOf,
  SESSION_ID,
  SESSION_MODEL,
  settingsPlacement,
  systemTurnsProfile,
  textBlock,
  texts,
  underSessionModel,
  WORKSPACE,
  withRows,
  withRowsBeforeCompaction,
  withScratch,
  withSteps,
  wrapped,
  writeChecked,
} from "../harness/fixtures.ts";

// The derive as the CLI calls it: the profile filled by the profile module for the placement, and the same values
// beside it, the caller's fixed ones among them.
function derive(
  document: SessionDocument,
  turn: Turn,
  placement: Placement,
  slots: SlotValues = {},
): Request {
  const values = fixtureValues(placement, slots);

  return deriveRequest(document, filledProfile(placement, values), turn, placement, values);
}

const RECORD_PATHS = keysTo(RECORD_KEYS);

// The probe's own first text, whose live billing suffix the fixture's header carries.
const PROBE_FIRST_TEXT = "Read notes.txt, run hello.sh, then fix the greeting in it.";

// The version the billing header spells, which the suffix hashes with the first message.
const BILLING_VERSION = /cc_version=\d+\.\d+\.\d+\./;

// The fixture's compaction prompt as the probe's two-turn compaction carries it, and as a one-turn history gets it:
// without the sentence on the summarization request itself, which the harness adds at two user turns or more.
const COMPACTION_PROMPT =
  "CRITICAL: Respond with TEXT ONLY. Do NOT call any tools.\n\nSummarize the conversation so far in a <summary> block.\n\n6. All user messages: List them. This summarization request itself was issued by the system, not by the user.";
const COMPACTION_PROMPT_ONE_TURN =
  "CRITICAL: Respond with TEXT ONLY. Do NOT call any tools.\n\nSummarize the conversation so far in a <summary> block.\n\n6. All user messages: List them.";

test("a session the store wrote: its messages composed from the store's rows in order, then the new turn, then the announcement its model row draws under the profile's model", async () => {
  await withScratch(async (home) => {
    const document = await readSession(await beforeCompaction(home));
    const request = derive(
      document,
      { type: "user", text: "And now?" },
      { home, osHome: home, workspace: WORKSPACE, tree: FULL_TREE },
      {},
    );
    const messages = request.messages ?? [];
    // The profile's own model: the session's model row names example-model, the profile is keyed by probe-model, and
    // the session carries no listing or attribution row, so the turn announces the model piece, the deferred and
    // agents listings whole (the skills listing is empty for the placement, so it is dropped), and the attribution
    // (GAPS `model-switch`, `listings`).
    expect(request.model).toBe("probe-model");
    // The head is the probe's, the session named in its header with the session's own id (measured on 2.1.353).
    expect(request.query).toBe("beta=true");
    expect(request.headers).toEqual({
      ...profile().request.turn.headers,
      "x-claude-code-session-id": sessionIdOf(rootTrajectory(document.trajectory).trajectory_id),
    });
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
    expect(messages.at(-2)).toMatchObject({ role: "user", origin: { from: "turn" } });
    expect(texts(messages.at(-2))[0]).toStartWith("<system-reminder>\nAttribution");
    expect(messages.at(-2)?.parts.at(-1)).toEqual({
      type: "text",
      text: "And now?",
      extras: { type: "text" },
    });
    // The cache mark sits on the last block of the last message, the announcement's.
    expect(messages.at(-1)).toMatchObject({
      extras: { role: "system" },
      origin: { from: "injected", kind: "system-turn" },
      parts: [{ extras: { cache_control: { type: "ephemeral" } } }],
    });
    expect(texts(messages.at(-1))).toEqual([
      "You are powered by the model probe-model.\n\nThe following deferred tools are now available via ToolSearch:\nWebFetch\n\nAvailable agent types for the Agent tool:\n- general-purpose: General-purpose agent.",
    ]);
  });
});

test("every message and system block names what it renders: a written session's reminders name the system steps that hold them, a foreign document's the kinds the derive puts in", async () => {
  await withScratch(async (home) => {
    const document = await readSession(await beforeCompaction(home));
    const request = derive(
      document,
      { type: "user", text: "And now?" },
      { home, osHome: home, workspace: WORKSPACE, tree: FULL_TREE },
      {},
    );
    const messages = request.messages ?? [];
    expect(request.system?.map((block) => block.origin)).toEqual([
      { from: "prompt" },
      { from: "prompt" },
      { from: "injected", kind: "prompt_snapshot" },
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
    expect(messages.at(-2)?.origin).toEqual({ from: "turn" });
    expect(messages.at(-1)?.origin).toEqual({ from: "injected", kind: "system-turn" });
  });
  const foreign = foreignDocument();
  await withScratch((scratch) => {
    const workspace = join(scratch, "work");
    const home = join(scratch, "home");
    mkdirSync(workspace, { recursive: true });
    writeFileSync(join(workspace, "CLAUDE.md"), "# Mine\n\nBe brief.\n");
    const request = derive(
      foreign,
      { type: "compact" },
      { home, osHome: home, workspace, tree: workspace },
      {},
    );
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

// The prompt_snapshot steps of the main trajectory, by index: the rows the harness writes at each prompt with the
// system prompt's sections, which the reader keeps under their steps.
function snapshotSteps(document: SessionDocument): number[] {
  const steps = document.trajectory.trajectories[0]?.steps ?? [];

  return steps.flatMap((step, index) =>
    attachmentOf(step)?.type === "prompt_snapshot" ? [index] : [],
  );
}

// The keys of the attachment the reader keeps under the prompt_snapshot step at `index`, and of `rest` inside it.
function snapshotKeys(index: number, ...rest: FieldKey[]): readonly FieldKey[] {
  return RECORD_PATHS.step(index, "entries", 0, "row", "attachment", ...rest);
}

// `document` with the `systemPrompt` of its prompt_snapshot step at `index` replaced by `sections`.
function withSnapshot(
  document: SessionDocument,
  index: number,
  sections: JsonValue,
): SessionDocument {
  return planted(document, snapshotKeys(index, "systemPrompt"), sections);
}

// A profile built under another model, its preamble and its prompt marked so the source of each block shows.
function otherModelProfile(placement: Placement): Profile {
  const filled = filledProfile(placement, { model: "other-model" });
  const marks = [undefined, " Other preamble.", " Other model."];
  const system = (filled.request.turn.body.system as JsonObject[]).map((block, at) =>
    marks[at] === undefined ? block : { ...block, text: `${String(block.text)}${marks[at]}` },
  );

  return {
    ...filled,
    model: "other-model",
    request: {
      ...filled.request,
      turn: { ...filled.request.turn, body: { ...filled.request.turn.body, system } },
    },
  };
}

// Measured on 2.1.353 by fenced resumes of hand-authored sessions and of the harness's own under the string they
// were written under and under another (GAPS `prompt-snapshot`): the prompt block is the latest prompt_snapshot
// row's sections joined by a blank line, verbatim, on a user turn and a compaction alike; the preamble is the
// string's own; the tools are the row's definitions by name where it carries them, else the string's own; a row
// before the harness's own compaction counts for nothing on the turn after it, which draws the string's own.
// A snapshot row's tool as the harness writes it from its second row at a prompt on: the wire definition under
// `schema`, the name and description repeated outside it.
function snapshotTool(name: string, description: string, properties: JsonObject = {}): JsonObject {
  return {
    name,
    description: `${description} (outer)`,
    schema: { name, description, input_schema: { type: "object", properties } },
  };
}

test("the prompt block and the named tools come from the latest prompt_snapshot row since the last compaction under any model string, the preamble from the string; no row since, the profile's; a row that does not read as one refuses", async () => {
  await withScratch(async (home) => {
    const read = await readSession(await beforeCompaction(home));
    const placement = { home, osHome: home, workspace: WORKSPACE, tree: FULL_TREE };
    const turn = { type: "user", text: "And now?" } as const;
    const [first, latest] = snapshotSteps(read);
    if (first === undefined || latest === undefined)
      throw new Error("the fixture lost its snapshot rows");
    const sections = ["\nSection one, as the latest snapshot row says.", "# Second\nSection two."];
    const document = withSnapshot(read, latest, sections);
    const ownProfile = {
      ...filledProfile(placement, { model: SESSION_MODEL }),
      model: SESSION_MODEL,
    };
    const texts = (request: Request): string[] => request.system?.map((block) => block.text) ?? [];
    const names = (request: Request): (string | undefined)[] =>
      (request.tools ?? []).map((tool) => (tool.type === "function" ? tool.name : tool.type));

    const own = deriveRequest(document, ownProfile, turn, placement, {});
    expect(texts(own)[0]).toStartWith("x-anthropic-billing-header: cc");
    expect(texts(own).slice(1)).toEqual([
      "You are a Claude agent, built on Anthropic's Claude Agent SDK.",
      sections.join("\n\n"),
    ]);
    expect(own.system?.map((block) => block.extras?.cache_control)).toEqual([
      undefined,
      { type: "ephemeral" },
      { type: "ephemeral" },
    ]);
    expect(own.system?.map((block) => block.origin)).toEqual([
      { from: "prompt" },
      { from: "prompt" },
      { from: "injected", kind: "prompt_snapshot" },
    ]);
    expect(names(own)).toEqual(["Read", "Bash"]);
    expect(own.params).toMatchObject({ max_tokens: 32000, stream: true });

    const other = deriveRequest(document, otherModelProfile(placement), turn, placement, {});
    expect(texts(other).slice(1)).toEqual([
      "You are a Claude agent, built on Anthropic's Claude Agent SDK. Other preamble.",
      sections.join("\n\n"),
    ]);
    expect(names(other)).toEqual(["Read", "Bash"]);
    const compact = deriveRequest(
      document,
      otherModelProfile(placement),
      { type: "compact" },
      placement,
      {},
    );
    expect(texts(compact).at(-1)).toBe(sections.join("\n\n"));

    const earlier = deriveRequest(
      withSnapshot(read, first, ["Not this one."]),
      otherModelProfile(placement),
      turn,
      placement,
      {},
    );
    expect(texts(earlier).at(-1)).toBe(
      "\nYou are an agent working with the user toward their goals.\n\n# Tools\nUse Read to read files and Bash to run commands.",
    );

    for (const noRow of [foreignDocument(), await readSession(FULL_SESSION)]) {
      const fresh = deriveRequest(noRow, otherModelProfile(placement), turn, placement, {});
      expect(texts(fresh).at(-1)).toEndWith(" Other model.");
      expect(fresh.system?.at(-1)?.origin).toEqual({ from: "prompt" });
      expect(names(fresh)).toEqual(["Read", "Bash"]);
    }

    // The row's tools replace the string's own definitions by name, the inner definition and not the outer text,
    // in the string's own order (a reversed row drew the string's order); an own tool the row lacks refuses.
    const descriptions = (request: Request): (string | undefined)[] =>
      (request.tools ?? []).map((tool) =>
        tool.type === "function" ? tool.description : undefined,
      );
    const toolRow = (tools: JsonObject[]): SessionDocument =>
      edited(document, snapshotKeys(latest), (row: JsonObject) => ({ ...row, tools }));
    const named = toolRow([
      snapshotTool("Bash", "Runs, as the snapshot says.", { command: { type: "string" } }),
      snapshotTool("Read", "Reads, as the snapshot says."),
    ]);
    const swapped = deriveRequest(named, otherModelProfile(placement), turn, placement, {});
    expect(names(swapped)).toEqual(["Read", "Bash"]);
    expect(descriptions(swapped)).toEqual([
      "Reads, as the snapshot says.",
      "Runs, as the snapshot says.",
    ]);
    expect(swapped.tools?.[1]).toMatchObject({
      type: "function",
      parameters: { type: "object", properties: { command: { type: "string" } } },
    });
    expect(descriptions(deriveRequest(named, ownProfile, turn, placement, {}))).toEqual([
      "Reads, as the snapshot says.",
      "Runs, as the snapshot says.",
    ]);
    expect(() =>
      deriveRequest(
        toolRow([snapshotTool("Grep", "Searches.")]),
        otherModelProfile(placement),
        turn,
        placement,
        {},
      ),
    ).toThrow("lacks Read, Bash");
    const partials: JsonObject[] = [{ name: "Read" }, { name: "Read", schema: { name: "Read" } }];
    for (const partial of partials) {
      expect(() =>
        deriveRequest(toolRow([partial]), otherModelProfile(placement), turn, placement, {}),
      ).toThrow("tools without a whole definition");
    }

    expect(() =>
      deriveRequest(withSnapshot(read, latest, "not a list"), ownProfile, turn, placement, {}),
    ).toThrow("latest prompt_snapshot row");
  });
});

// A wire definition of the string's own, as the profile's turn body carries it.
function ownTool(name: string): JsonObject {
  return {
    name,
    description: `${name} (own)`,
    input_schema: { type: "object", properties: {} },
  };
}

// Each tool of a request as one line: its name and description, a deferred one marked; a server tool its type.
function toolLines(request: Request): string[] {
  return (request.tools ?? []).map((tool) =>
    tool.type === "function"
      ? `${tool.name}: ${tool.description}${tool.extras?.defer_loading === true ? " (deferred)" : ""}`
      : tool.type,
  );
}

// `document` with `step` inserted before its last step.
function withStepBeforeLast(document: SessionDocument, step: Step): SessionDocument {
  const steps = document.trajectory.trajectories[0]?.steps ?? [];

  return withSteps(document, steps.toSpliced(-1, 0, step));
}

/** The fixture session before its compaction, read back under `home`, with its latest snapshot row's tools replaced per call. */
interface SnapshotRowFixture {
  readonly read: SessionDocument;
  readonly placement: Placement;

  /** `document` (the read session by default) with the latest snapshot row's tools replaced by `names`, each defined as the row says. */
  readonly rowOf: (names: readonly string[], document?: SessionDocument) => SessionDocument;
}

async function snapshotRowFixture(home: string): Promise<SnapshotRowFixture> {
  const read = await readSession(await beforeCompaction(home));
  const placement = { home, osHome: home, workspace: WORKSPACE, tree: FULL_TREE };
  const latest = snapshotSteps(read).at(-1);
  if (latest === undefined) throw new Error("the fixture lost its snapshot rows");

  return {
    read,
    placement,
    rowOf: (names, document = read) =>
      edited(document, snapshotKeys(latest), (row: JsonObject) => ({
        ...row,
        tools: names.map((name) => snapshotTool(name, `${name}, as the row says.`)),
      })),
  };
}

// The fixture profile under the session's own model, its turn body's tools replaced by `tools`; the compaction
// body keeps the fixture's two.
function ownProfileOf(placement: Placement, tools: readonly JsonObject[]): Profile {
  const fixture = { ...filledProfile(placement, { model: SESSION_MODEL }), model: SESSION_MODEL };

  return {
    ...fixture,
    request: {
      ...fixture.request,
      turn: { ...fixture.request.turn, body: { ...fixture.request.turn.body, tools } },
    },
  };
}

// The harness's tool list on resume from a row naming tools beside the string's own (measured on 2.1.353 by fenced
// resumes with a planted row, GAPS `tool-order`), which nothing but this test holds the derive to: the own tools in
// the string's order, an extra right after the own tool it followed in the row, the placeholder before the last.
test("a snapshot row's extra tools follow the own tool each followed in the row, the own in the string's order, the placeholder before the last; a row lacking an own tool, a row naming the placeholder, and an own tool without a name refuse", async () => {
  await withScratch(async (home) => {
    const { placement, rowOf } = await snapshotRowFixture(home);
    const turn = { type: "user", text: "And now?" } as const;
    const ownTools = ["Agent", "Bash", "DeferredToolPlaceholder", "Write"].map(ownTool);
    const own = ownProfileOf(placement, ownTools);
    const sent = (names: readonly string[]): string[] =>
      (deriveRequest(rowOf(names), own, turn, placement, {}).tools ?? []).map((tool) =>
        tool.type === "function" ? `${tool.name}: ${tool.description}` : tool.type,
      );

    // Each case: the row's order, then the list the harness sends for it.
    const cases: [string, readonly string[], readonly string[]][] = [
      [
        "extras after Write and after Agent, the own reversed",
        ["Write", "AskUserQuestion", "Bash", "Agent", "EnterPlanMode"],
        ["Agent", "EnterPlanMode", "Bash", "Write", "DeferredToolPlaceholder", "AskUserQuestion"],
      ],
      [
        "an extra leading",
        ["EnterPlanMode", "Agent", "Bash", "Write"],
        ["EnterPlanMode", "Agent", "Bash", "DeferredToolPlaceholder", "Write"],
      ],
      [
        "two extras after the last own tool keep their relative order, the run split by the placeholder before the last",
        ["Agent", "Bash", "Write", "AskUserQuestion", "EnterPlanMode"],
        ["Agent", "Bash", "Write", "AskUserQuestion", "DeferredToolPlaceholder", "EnterPlanMode"],
      ],
      [
        "the control: no extra, the own reversed",
        ["Write", "Bash", "Agent"],
        ["Agent", "Bash", "DeferredToolPlaceholder", "Write"],
      ],
    ];
    for (const [label, row, expected] of cases) {
      expect(sent(row), label).toEqual(
        expected.map((name) =>
          name === "DeferredToolPlaceholder"
            ? `${name}: ${name} (own)`
            : `${name}: ${name}, as the row says.`,
        ),
      );
    }

    expect(() => sent(["Write", "Agent", "AskUserQuestion"])).toThrow("lacks Bash");
    expect(() => sent(["Agent", "Bash", "DeferredToolPlaceholder", "Write"])).toThrow(
      "names DeferredToolPlaceholder",
    );

    // An own tool without a name (a server tool the string carries opaque) has no place the row can give it.
    const opaque = {
      ...own,
      request: {
        ...own.request,
        turn: {
          ...own.request.turn,
          body: { ...own.request.turn.body, tools: [...ownTools, { type: "web_search_20250305" }] },
        },
      },
    };
    expect(() =>
      deriveRequest(rowOf(["Agent", "Bash", "Write"]), opaque, turn, placement, {}),
    ).toThrow("without a name");
  });
});

test("a compaction turn leaves out the response after the last call's results and appends the prompt to that results message; a waiting user message takes the prompt too", async () => {
  await withScratch(async (home) => {
    const document = await readSession(await beforeCompaction(home));
    const request = derive(
      document,
      { type: "compact" },
      { home, osHome: home, workspace: WORKSPACE, tree: FULL_TREE },
      {},
    );
    // The fixture's last turn ends in a call, its results, and a response: the response stays out of the request
    // and the prompt joins the results' message, as the harness's compaction leaves the newest round aside.
    const messages = request.messages ?? [];
    const last = messages.at(-1);
    expect(last?.role).toBe("user");
    // The result's message names its call alone while it is that one block; with the prompt in it, the step.
    expect(last?.origin).toEqual({ from: "step", step: 13 });
    expect(texts(last).at(-1)).toBe(COMPACTION_PROMPT);
    expect(JSON.stringify(messages)).not.toContain("The folder is missing");
  });
  const foreign = foreignDocument();
  await withScratch((home) => {
    const request = derive(
      foreign,
      { type: "compact" },
      { home, osHome: home, workspace: WORKSPACE, tree: FULL_TREE },
      {},
    );
    const [waiting, date] = (request.messages ?? []).slice(-2);
    expect(texts(waiting).slice(-2)).toEqual(["Thanks.\n", COMPACTION_PROMPT]);
    expect(texts(date)).toEqual([`Today's date is ${FULL_SLOTS.date}.`]);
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
      { home, osHome, workspace, tree: workspace },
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

// The binary reads the memory file under the slug of its own cwd (a plain directory here, no repository, whose
// worktrees share one file), in the sandbox the claim or the sandbox tree, so the entry moves with the placement it
// is laid for; laid under the caller's slug it would sit where the binary never looks. The other home paths are the
// same names in both placements.
test("the live layout lays the memory file under the slug of the sandbox's workspace and the other home paths at their own", async () => {
  await withScratch(async (dir) => {
    const source = {
      home: join(dir, "cfg"),
      osHome: join(dir, "os"),
      workspace: join(dir, "work-a"),
      tree: join(dir, "work-a"),
    };
    const sandbox = {
      home: join(dir, "sandbox", "cfg"),
      osHome: join(dir, "sandbox", "os"),
      workspace: join(dir, "sandbox", "work-b"),
      tree: join(dir, "sandbox", "work-b"),
    };
    mkdirSync(source.workspace, { recursive: true });
    for (const [path, text] of [
      [join(source.home, memoryPath(source.workspace)), "# Memory\n"],
      [
        join(source.home, "skills", "mine", "SKILL.md"),
        "---\nname: mine\ndescription: Mine\n---\n",
      ],
    ] as const) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, text);
    }

    const laid = (await placementLayout(harness, source))(sandbox);

    expect(laid.map((entry) => `${entry.root}:${entry.path}`)).toEqual([
      "home:skills/mine/SKILL.md",
      `home:${memoryPath(sandbox.workspace)}`,
    ]);
    expect(memoryPath(sandbox.workspace)).not.toBe(memoryPath(source.workspace));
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
        derive(
          foreign,
          { type: "user", text: "Next." },
          { home, osHome, workspace, tree: workspace },
          {},
        ),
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
      { home, osHome: home, workspace, tree: workspace },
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
    expect(turn).toContain("You are powered by the model probe-model.");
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
      { home: scratch, osHome: scratch, workspace: scratch, tree: scratch },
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
      { home: scratch, osHome: scratch, workspace: scratch, tree: scratch },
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
  await withScratch(async (home) => {
    const dir = join(home, "projects", projectSlug(WORKSPACE));
    mkdirSync(dir, { recursive: true });
    const path = join(dir, "11111111-1111-4111-8111-111111111111.jsonl");
    writeFileSync(path, `${lines.slice(0, firstResponse + 2).join("\n")}\n`);
    const request = derive(
      withRows(await readSession(path), LISTING_ATTACHMENTS),
      { type: "user", text: "Go on." },
      { home, osHome: home, workspace: WORKSPACE, tree: FULL_TREE },
      { model: SESSION_MODEL },
    );
    const roles = (request.messages ?? []).map((message) => message.extras?.role ?? message.role);
    expect(roles).toEqual(["user", "system", "assistant", "user"]);
  });
});

test("a document written here and read back still opens with the reminders and the system turn", async () => {
  const foreign = foreignDocument();
  await withScratch(async (scratch) => {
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
    const written = await writeChecked(here, profile(), {
      home,
      osHome: home,
      workspace,
      tree: workspace,
    });
    const back = await readSession(written.paths[0] ?? "");
    const request = derive(
      back,
      { type: "user", text: "Next." },
      { home, osHome: home, workspace, tree: workspace },
      {},
    );
    const [first, second] = (request.messages ?? []).slice(-2);
    expect(texts(first)[0]).toStartWith("<system-reminder>\nCodebase and user instructions");
    expect(second).toMatchObject({ extras: { role: "system" } });
  });
});

test("a system step from elsewhere is the meta row the writer gives it, which the harness never answers: the request derived before the round trip and after it are one", async () => {
  const foreign = foreignDocument();
  await withScratch(async (scratch) => {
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
    const placement = { home, osHome: home, workspace, tree: workspace };

    const before = derive(noticed, turn, placement, {});
    const written = await writeChecked(noticed, profile(), placement);
    const after = derive(await readSession(written.paths[0] ?? ""), turn, placement, {});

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

test("after a compaction the conversation restarts with the summary, then the rows the boundary preserved; the harness's command rows, a local command's output, and the new turn go as one message behind the turn's reminders, the date after", async () => {
  const document = withRowsBeforeCompaction(await readSession(FULL_SESSION), LISTING_ATTACHMENTS);
  await withScratch((home) => {
    const request = derive(
      document,
      { type: "user", text: "And now?" },
      { home, osHome: home, workspace: WORKSPACE, tree: FULL_TREE },
      { model: SESSION_MODEL },
    );
    const messages = request.messages ?? [];
    expect(texts(messages[0])[0]).toStartWith("This session is being continued");
    expect(
      messages.slice(1).map((message) => message.parts.map((part) => part.type).join("+")),
    ).toEqual(["tool_call", "tool_result", "text", "text+text+text+text+text", "text"]);
    expect(texts(messages[3])).toEqual(["The folder is missing; the count is delegated."]);
    expect(texts(messages[4])[0]).toStartWith("<system-reminder>\nCodebase and user instructions");
    expect(texts(messages[4])[1]).toStartWith("<system-reminder>\nAttribution");
    expect(texts(messages[4])[2]).toStartWith("<local-command-caveat>");
    expect(texts(messages[4])[2]).toEndWith("\n");
    expect(texts(messages[4])[3]).toStartWith("<local-command-stdout>");
    expect(texts(messages[4])[3]).toEndWith("\n");
    expect(texts(messages[4])[4]).toBe("And now?");
    expect(texts(messages[5])).toEqual([`Today's date is ${FULL_SLOTS.date}.`]);
  });
});

// A boundary that keeps a result row without the row of its call: the result goes without its block, as a call
// without its result does, so no request carries a result before its call (the pairing holds in both directions).
test("a result the boundary kept without its call is left out of the request after the compaction", async () => {
  const document = await readSession(FULL_SESSION);
  const steps = document.trajectory.trajectories[0]?.steps ?? [];
  const compaction = steps.findIndex((step) => step.compaction !== undefined);
  // The row of the result the boundary keeps, read off its action's record, as the fixture carries it.
  const answered = steps
    .flatMap((step) => step.actions ?? [])
    .find((action) => action.action_id === "toolu_004");
  const result =
    answered === undefined ? undefined : recordOfAction(answered)?.entries[0]?.row.uuid;
  if (typeof result !== "string" || result === "")
    throw new Error("the fixture lost toolu_004's result row");
  const kept: SessionDocument = setInUnsafe(
    document,
    [
      "trajectory",
      "trajectories",
      0,
      "steps",
      compaction,
      "extensions",
      VERBATIM_EXTENSION_NAMESPACE,
      "record",
      "entries",
      0,
      "row",
      "compactMetadata",
      "preservedMessages",
      "uuids",
    ],
    [result],
  );
  await withScratch((home) => {
    const request = derive(
      kept,
      { type: "user", text: "And now?" },
      { home, osHome: home, workspace: WORKSPACE, tree: FULL_TREE },
      {},
    );
    const kinds = (request.messages ?? []).flatMap((message) =>
      message.parts.map((part) => part.type),
    );
    expect(texts(request.messages?.[0])[0]).toStartWith("This session is being continued");
    expect(kinds).not.toContain("tool_result");
    expect(kinds).not.toContain("tool_call");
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
    const request = derive(
      foreign,
      { type: "compact" },
      { home, osHome: home, workspace, tree: workspace },
      {},
    );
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
      { home, osHome: home, workspace: WORKSPACE, tree: FULL_TREE },
      {},
    );
    const [, response, result] = request.messages ?? [];
    expect(response?.parts.map((part) => part.type)).toEqual(["text", "tool_call"]);
    expect(result?.parts[0]).toMatchObject({ type: "tool_result", call_id: "call_bare" });
  });
});

test("a read session edited before its last request is derived from the edit, not from the index", async () => {
  await withScratch(async (home) => {
    const read = await readSession(await beforeCompaction(home));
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
      { home, osHome: home, workspace: WORKSPACE, tree: FULL_TREE },
      {},
    );
    expect(texts(prompt.messages?.[0]).at(-1)).toBe("An edited first prompt.");
    const reply = derive(
      edit(7, "An edited reply."),
      { type: "user", text: "Next." },
      { home, osHome: home, workspace: WORKSPACE, tree: FULL_TREE },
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
    const placement = { home, osHome: home, workspace: WORKSPACE, tree: FULL_TREE };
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
      { home, osHome: home, workspace: WORKSPACE, tree: FULL_TREE },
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
      { home, osHome: home, workspace, tree: workspace },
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
      { home, osHome: home, workspace, tree: workspace },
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
      { home, osHome: home, workspace: WORKSPACE, tree: FULL_TREE },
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

function textStep(source: "user" | "agent", text: string, extensions: Step["extensions"]): Step {
  return { source, content: [{ type: "text", text }], extensions };
}

// A response row the writer restores from: its message with the usage the counts come from, around `text`.
function responseRow(uuid: string, text: string): StoreRow {
  return {
    type: "assistant",
    uuid,
    apiBlockIndex: 0,
    message: {
      id: `msg_${uuid}`,
      type: "message",
      role: "assistant",
      model: "example-model",
      content: [{ type: "text", text }],
      stop_reason: "end_turn",
      stop_sequence: null,
      usage: { input_tokens: 1, output_tokens: 1 },
    },
  };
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
            textStep("agent", "ok", kept(responseRow("a1", "ok"), [first])),
            textStep("user", "continue", kept({ type: "user", uuid: "u2" })),
            textStep("agent", "ok", kept(responseRow("a2", "ok"), [second])),
          ],
        },
      ],
    },
  };
  await withScratch((scratch) => {
    const request = derive(
      document,
      { type: "user", text: "Next." },
      { home: scratch, osHome: scratch, workspace: scratch, tree: scratch },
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
      withRows(document, LISTING_ATTACHMENTS),
      { type: "user", text: "Next." },
      { home: scratch, osHome: scratch, workspace: scratch, tree: scratch },
    );

    // The system turn follows the user message, as every measured turn showed; the unanswered prompt draws the
    // harness's own response before the new turn. The listing rows stand between the environment and the prompt.
    expect(
      request.messages?.map((message) => [message.extras?.role ?? message.role, message.origin]),
    ).toEqual([
      ["user", { from: "step", step: 7 }],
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
      { home: scratch, osHome: scratch, workspace: scratch, tree: scratch },
    );
    const [first] = request.messages ?? [];

    expect(first?.origin).toEqual({ from: "step", step: 2 });
    expect(first?.parts.map((part) => [part.type, part.origin])).toEqual([
      ["image", { from: "part", step: 1, part: 0 }],
      ["text", undefined],
    ]);
  });
});

// The first message's steps of the foreign fixture, before its compaction, opening with `text`; none for an empty history.
function openingWith(document: SessionDocument, text: string, count = 4): SessionDocument {
  const steps = document.trajectory.trajectories[0]?.steps.slice(0, count) ?? [];
  const opened = withSteps(document, steps);
  if (count === 0) return opened;

  return setInUnsafe(
    opened,
    ["trajectory", "trajectories", 0, "steps", 0, "content"],
    [{ type: "text", text }],
  );
}

// The suffix hashes the version with the first message's characters, and the fixture's header is 2.1.358's, so a
// pair measured at 2.1.353 derives under the header respelled at that version.
function headerAt(profile: Profile, version: string): Profile {
  const respelled = (text: unknown): unknown =>
    typeof text === "string" ? text.replace(BILLING_VERSION, `cc_version=${version}.`) : text;
  const turned = updateInUnsafe(
    profile,
    ["request", "turn", "body", "system", 0, "text"],
    respelled,
  );

  return updateInUnsafe(
    turned,
    ["request", "compact", "body", "system", 0, "text"],
    respelled,
  ) as Profile;
}

// Measured on 2.1.353 over four fenced rounds, 18 first texts: the suffix holds for every call of a session and for
// sessions opening with one text, and changes after a compaction, whose summary is then the first message. The
// probe's own first text and its compaction summary gave `fcc` and `6d5` at 2.1.353 and `e1f` and `67c` at 2.1.358
// (thirteen fenced builds at each version, every derived body exact), and the long member's first text `580` at
// 2.1.358 (its fenced `request --check`), so the version hashes with the text.
test("the billing header's version suffix follows the conversation's first message and the version: the measured values for texts, a short text, an empty history, and a compaction summary", async () => {
  const foreign = foreignDocument();
  const measured: [string, string, string][] = [
    ["2.1.353", "Say hello.", "741"],
    ["2.1.353", "Continue.", "6a5"],
    ["2.1.353", "Hi.", "05d"],
    ["2.1.353", "Look at the notes and tidy them.", "d63"],
    ["2.1.353", PROBE_FIRST_TEXT, "fcc"],
    ["2.1.358", PROBE_FIRST_TEXT, "e1f"],
    ["2.1.358", "Look at the notes and tidy them.", "580"],
  ];
  const summaries: [string, string][] = [
    ["2.1.353", "6d5"],
    ["2.1.358", "67c"],
  ];
  const header = (request: Request): string => request.system?.[0]?.text ?? "";
  await withScratch(async (scratch) => {
    const placement = { home: scratch, osHome: scratch, workspace: scratch, tree: scratch };
    for (const [version, text, suffix] of measured) {
      const opened = openingWith(foreign, text);
      const profile = headerAt(filledProfile(placement), version);
      const next = deriveRequest(opened, profile, { type: "user", text: "Next." }, placement, {});
      const compact = deriveRequest(opened, profile, { type: "compact" }, placement, {});
      expect(header(next)).toContain(`cc_version=${version}.${suffix}; cc_entrypoint=`);
      expect(header(compact)).toContain(`cc_version=${version}.${suffix}; cc_entrypoint=`);
    }

    const empty = openingWith(foreign, "", 0);
    const fresh = deriveRequest(
      empty,
      headerAt(filledProfile(placement), "2.1.353"),
      { type: "user", text: "Say hello." },
      placement,
      {},
    );
    expect(header(fresh)).toContain("cc_version=2.1.353.741;");

    const full = { ...placement, workspace: WORKSPACE, tree: FULL_TREE };
    const session = await readSession(FULL_SESSION);
    for (const [version, suffix] of summaries) {
      const compacted = deriveRequest(
        session,
        headerAt(filledProfile(full), version),
        { type: "user", text: "And now?" },
        full,
        {},
      );
      expect(header(compacted)).toContain(`cc_version=${version}.${suffix};`);
    }
  });
});

// The steps a suite member would carry, with the actions of one step given the harness's row records.
function withActionRows(
  steps: readonly Step[],
  at: number,
  lines: readonly (number | undefined)[],
): Step[] {
  // A result row as the reader retains it: the chain fields, its block without the content the step carries.
  const recorded = (action: Action, k: number): Action => {
    const line = lines[k];
    if (line === undefined) return action;

    const row: StoreRow = {
      parentUuid: `row-${k - 1}`,
      isSidechain: false,
      type: "user",
      message: { role: "user", content: [{ type: "tool_result", tool_use_id: action.action_id }] },
      uuid: `row-${k}`,
      timestamp: "2026-01-02T10:00:02.000Z",
      sessionId: SESSION_ID,
      cwd: WORKSPACE,
      version: "2.1.358",
      gitBranch: "",
      userType: "external",
      entrypoint: "sdk-cli",
    };

    return { ...action, extensions: kept(row, [], line) as Action["extensions"] };
  };

  return updateInUnsafe(steps, [at, "actions"], (actions: readonly Action[] = []) =>
    actions.map(recorded),
  );
}

function suiteDocument(id: string, steps: readonly Step[]): SessionDocument {
  return { trajectory: suiteDoc(id, steps), blobs: new Map() };
}

// Measured on the probe's session after its own /compact: the command rows the harness writes in the user's voice
// are user rows its resume never answers, so no synthetic response parts them from the turn.
test("the harness's own command rows in user steps, the caveat, the command, and its output, await no response, each alone and together; a person's prompt does", async () => {
  const foreign = foreignDocument();
  const rows = [
    userStep(
      "<local-command-caveat>The command below was run directly in Claude Code, not sent to you as a request, and its output goes straight to the user. It's recorded here as context for later messages.</local-command-caveat>",
    ),
    userStep(
      "<command-name>/compact</command-name>\n            <command-message>compact</command-message>\n            <command-args></command-args>",
    ),
    userStep("<local-command-stdout>Compacted (ctrl+o to see full summary)</local-command-stdout>"),
  ];
  await withScratch((scratch) => {
    const placement = { home: scratch, osHome: scratch, workspace: scratch, tree: scratch };
    const turn: Turn = { type: "user", text: "Next." };
    const steps = foreign.trajectory.trajectories[0]?.steps.slice(0, 4) ?? [];
    for (const tail of [...rows.map((row) => [row]), rows]) {
      const quiet = withSteps(foreign, [...steps, ...tail]);
      const messages = derive(quiet, turn, placement, {}).messages ?? [];
      expect(JSON.stringify(messages)).not.toContain("No response requested.");
      expect(texts(messages.at(-2)).slice(-tail.length - 1)).toEqual([
        ...tail.map((row) => `${textOf(row)}\n`),
        "Next.",
      ]);
    }

    const asked = withSteps(foreign, [...steps, userStep("Also count the words.")]);
    expect(JSON.stringify(derive(asked, turn, placement, {}).messages)).toContain(
      "No response requested.",
    );
    // A person's words beside, between, or inside the harness's wrappers are the person's.
    for (const text of [
      `${textOf(rows[2])}\nWhy does this differ from\n${textOf(rows[2])}`,
      "<command-name>/compact</command-name>\nWhy are the arguments empty?\n<command-message>compact</command-message>\n<command-args></command-args>",
      "<command-name>Which closing tag goes here?</command-args>",
    ]) {
      const quoted = withSteps(foreign, [...steps, userStep(text)]);
      expect(JSON.stringify(derive(quoted, turn, placement, {}).messages)).toContain(
        "No response requested.",
      );
    }
  });
});

function textOf(step: Step | undefined): string {
  const [part] = step?.content ?? [];

  return part?.type === "text" ? part.text : "";
}

// Prompts of the person's that open like the harness's own text, or carry no text at all, with the blob the image names.
const PNG = Buffer.from("png");
const PNG_BLOBS: Blobs = new Map([[sha256Urn(PNG), PNG]]);
const PNG_PART = {
  type: "image",
  source: { media_type: "image/png", digest: sha256Urn(PNG) },
} as const;
const PERSONS_PROMPTS: readonly Step[] = [
  userStep("<div>Fix this tag</div>"),
  { source: "user", content: [PNG_PART] },
  // A command row the harness wrote, with an image the person put beside it: the person's.
  {
    source: "user",
    content: [
      { type: "text", text: "<local-command-stdout>Compacted</local-command-stdout>" },
      PNG_PART,
    ],
  },
];

// Only the command rows the probe measured are the harness's own: a tagged or image-only prompt of the person's is
// answered before the next turn, in a plain history and in one that ends in a compaction.
test("a person's prompt that opens with a tag or carries no text awaits a response, after a compaction too", async () => {
  const foreign = foreignDocument();
  await withScratch((scratch) => {
    const placement = { home: scratch, osHome: scratch, workspace: scratch, tree: scratch };
    const turn: Turn = { type: "user", text: "Next." };
    const steps = foreign.trajectory.trajectories[0]?.steps ?? [];
    for (const prompt of PERSONS_PROMPTS) {
      const plain = { ...withSteps(foreign, [...steps.slice(0, 4), prompt]), blobs: PNG_BLOBS };
      const messages = derive(plain, turn, placement, {}).messages ?? [];
      expect(texts(messages.at(-3))).toEqual(["No response requested."]);
      expect(texts(messages.at(-2)).at(-1)).toBe("Next.");

      // Right after the fixture's compaction (its fifth step), the prompt joins the summary's message and is
      // answered before the next turn.
      const compacted = { ...withSteps(foreign, [...steps.slice(0, 5), prompt]), blobs: PNG_BLOBS };
      const after = derive(compacted, turn, placement, {}).messages ?? [];
      const summary = steps[4]?.compaction?.summary ?? "";
      const joined = after.at(-4)?.parts.at(-1);
      expect(summary).not.toBe("");
      expect(texts(after.at(-4))[0]).toStartWith(summary);
      expect(texts(after.at(-3))).toEqual(["No response requested."]);
      const seen = joined?.type === "text" ? joined.text : joined?.type;
      const last = prompt.content?.at(-1);
      expect(seen).toBe(last?.type === "text" ? last.text : "image");
    }
  });
});

// The same classification decides the situation after the harness's own compaction: such a prompt answered after it
// makes the next turn one more turn, not a reopening with the date and attribution again.
test("a tagged or image-only prompt after the harness's own compaction is a turn of the person's: the next turn reopens nothing", async () => {
  const document = withRowsBeforeCompaction(await readSession(FULL_SESSION), LISTING_ATTACHMENTS);
  await withScratch((home) => {
    const placement = { home, osHome: home, workspace: WORKSPACE, tree: FULL_TREE };
    const steps = document.trajectory.trajectories[0]?.steps ?? [];
    for (const prompt of PERSONS_PROMPTS) {
      const continued = {
        ...withSteps(document, [...steps, prompt, agentStep("Fixed.")]),
        blobs: new Map([...document.blobs, ...PNG_BLOBS]) as Blobs,
      };
      const request = derive(continued, { type: "user", text: "Next." }, placement, {
        model: SESSION_MODEL,
      });
      expect(texts(request.messages?.at(-1))).toEqual(["Next."]);
      expect(JSON.stringify(request.messages)).not.toContain("Attribution for git commits");
    }
  });
});

// The build's two runs once disagreed on the order of two parallel reads' results: the harness sends them in the
// order it wrote their rows, which is the order the calls finished.
test("parallel calls' results follow the rows' order where the actions carry one, the call order where they carry none, and one without a row sits at the last recorded line as the writer places it, ties in call order", async () => {
  const steps = [
    userStep("Read both."),
    agentStep("Two at once.", [
      toolAction("call-1", "read_file", { path: "a.txt" }, "alpha\n"),
      toolAction("call-2", "read_file", { path: "b.txt" }, "beta\n"),
      toolAction("call-3", "read_file", { path: "c.txt" }, "gamma\n"),
    ]),
    agentStep("All read."),
  ];
  await withScratch((scratch) => {
    const placement = { home: scratch, osHome: scratch, workspace: scratch, tree: scratch };
    const turn: Turn = { type: "user", text: "Next." };
    const resultsOf = (document: SessionDocument): string[] =>
      (derive(document, turn, placement, {}).messages?.[2]?.parts ?? []).map((part) =>
        part.type === "tool_result" ? part.call_id : part.type,
      );
    expect(resultsOf(suiteDocument("probe-order", steps))).toEqual(["call-1", "call-2", "call-3"]);
    expect(resultsOf(suiteDocument("probe-order", withActionRows(steps, 1, [9, 8, 7])))).toEqual([
      "call-3",
      "call-2",
      "call-1",
    ]);
    // An edit added call-3 to a recorded response: its row lands at the recorded results' last line, after them.
    expect(
      resultsOf(suiteDocument("probe-order", withActionRows(steps, 1, [9, 8, undefined]))),
    ).toEqual(["call-2", "call-1", "call-3"]);
    // One added first lands at that line too, before the recorded result there, by call order.
    expect(
      resultsOf(suiteDocument("probe-order", withActionRows(steps, 1, [undefined, 8, 9]))),
    ).toEqual(["call-2", "call-1", "call-3"]);
  });
});

// Measured on the with-image member as the store carries it (its image output dropped): the harness strips a call
// no result answers, and its compaction leaves out the response after that call.
test("a call without a result goes without its tool_use block; the compaction after it leaves out the response that followed and sends the prompt alone", async () => {
  const carried: SessionDocument = {
    trajectory: deleteInUnsafe(WITH_IMAGE.trajectory, [
      "trajectories",
      0,
      "steps",
      1,
      "actions",
      0,
      "output",
    ]),
    blobs: new Map(),
  };
  await withScratch((scratch) => {
    const placement = { home: scratch, osHome: scratch, workspace: scratch, tree: scratch };
    const next = derive(carried, WITH_IMAGE.turn, placement, {});
    expect(next.messages?.[1]?.parts.map((part) => part.type)).toEqual(["text"]);
    expect(texts(next.messages?.[2])).toEqual(["A single dot."]);

    const compact = derive(carried, { type: "compact" }, placement, {});
    // A session the harness opens gets the date alone with its compaction, after the prompt.
    expect(compact.messages?.map((message) => texts(message)[0]?.slice(0, 14))).toEqual([
      "What is in dot",
      "Looking at it.",
      "CRITICAL: Resp",
      "Today's date i",
    ]);
    const marked = compact.messages?.[1]?.parts[0];
    expect(marked?.type === "text" ? marked.extras?.cache_control : undefined).toEqual({
      type: "ephemeral",
    });
  });
});

// Measured on five compactions: the long member's final response stays out of the compaction request and the prompt
// joins the last results; a user turn after the last call sends the whole history and the prompt on its own.
test("the compaction request leaves out the response after the last call's results unless a user turn followed that call", async () => {
  await withScratch((scratch) => {
    const placement = { home: scratch, osHome: scratch, workspace: scratch, tree: scratch };
    const tidy = derive(
      suiteDocument("probe-long", LONG_STEPS),
      { type: "compact" },
      placement,
      {},
    );
    // The date the opening compaction carries follows the prompt's message.
    const last = tidy.messages?.at(-2);
    expect(
      last?.parts.map((part) => (part.type === "tool_result" ? part.call_id : part.type)),
    ).toEqual(["call-5", "call-6", "text"]);
    expect(texts(last).at(-1)).toBe(COMPACTION_PROMPT_ONE_TURN);
    expect(texts(tidy.messages?.at(-1))[0]).toStartWith("Today's date is");
    expect(JSON.stringify(tidy.messages)).not.toContain("The notes are tidy.");

    const continued = derive(
      suiteDocument("probe-long-continued", [
        ...LONG_STEPS,
        userStep("Again."),
        agentStep("Done."),
      ]),
      { type: "compact" },
      placement,
      {},
    );
    expect(texts(continued.messages?.at(-2))).toEqual([COMPACTION_PROMPT]);
    expect(JSON.stringify(continued.messages)).toContain("The notes are tidy.");
    expect(texts(continued.messages?.at(-3))).toEqual(["Done."]);
  });
});

// A document of one prompt and `responses` responses, one block each but the last, which makes an answered call
// (two blocks), so the assistant rows the task reminder counts are `responses + 1`.
function conversation(responses: number): SessionDocument {
  const steps = [
    userStep("Read it."),
    ...Array.from({ length: responses - 1 }, (_, at) => agentStep(`Step ${at + 1}.`)),
    agentStep("Reading.", [toolAction("call_1", "Read", { file_path: "/w/a" }, "line\t")]),
  ];

  return suiteDocument("reminders-doc", steps);
}

// A document whose first response makes a task call and then says `after` more things, then one more response: the
// rows the task reminder counts are `after + 1`, the call's own row excluded.
function afterTaskCall(after: number): SessionDocument {
  const call = toolAction(
    "task_1",
    "TaskCreate",
    { subject: "Count", description: "Count the rows" },
    "Task #1 created successfully: Count",
  );
  const steps: Step[] = [
    userStep("Track it."),
    {
      source: "agent",
      content: [
        { type: "action", action_id: call.action_id },
        ...Array.from({ length: after }, (_, at) => ({
          type: "text" as const,
          text: `Note ${at + 1}.`,
        })),
      ],
      actions: [call],
      stop_reason: "tools",
      metrics: { input_tokens: 100, output_tokens: 10 },
    },
    agentStep("Done."),
  ];

  return suiteDocument("task-doc", steps);
}

// A document of `responses` responses, a compaction boundary, then `after` more: the boundary restarts the count.
function afterBoundary(responses: number, after = 1): SessionDocument {
  const steps: Step[] = [
    userStep("Count."),
    ...Array.from({ length: responses }, (_, at) => agentStep(`Row ${at + 1}.`)),
    {
      source: "system",
      compaction: {
        trigger: "compaction",
        boundary: "replace",
        summary: "Summary: counted.",
        tokens_before: 5000,
        tokens_after: 300,
      },
      content: [{ type: "text", text: "Context compacted." }],
    },
    ...Array.from({ length: after }, (_, at) => agentStep(`After ${at + 1}.`)),
  ];

  return suiteDocument("boundary-doc", steps);
}

// A session the harness wrote: `call` answered, the budget row it persisted after the result, then its response.
function withBudgetRow(
  call: Action = toolAction("call_1", "Read", { file_path: "/w/a" }, "line\t"),
): SessionDocument {
  const budgetRow = {
    type: "attachment",
    uuid: "b1",
    attachment: { type: "total_tokens_reminder", text: PIECES.budget },
    renderedRole: "system",
    rendered: [{ content: wrapped(PIECES.budget) }],
  } as unknown as StoreRow;
  const steps: Step[] = [
    userStep("Read it."),
    agentStep("Reading.", [call]),
    {
      source: "system",
      content: [{ type: "text", text: wrapped(PIECES.budget) }],
      extensions: kept(budgetRow),
    },
    agentStep("Done."),
  ];

  return suiteDocument("budget-doc", steps);
}

function blockTexts(message: { content: readonly Block[] }): string[] {
  return message.content.map((block) =>
    typeof block.text === "string" ? block.text : JSON.stringify(block.content),
  );
}

// Under the reminders layout a turn's reminders of both sides form one list of wrapped blocks before the text with
// no newline among them, the block before the text takes the seam newline, a system-side row after a tool result
// rides inside that result's trimmed content, and no system message is sent; under system turns the same pieces
// split as before.
test("the reminders layout: one wrapped list before the text, the seam newline on its last block, a budget row folded into the result it follows, no system message; system turns split the same pieces, bare or each in a reminder", () => {
  const main = rootTrajectory(withBudgetRow().trajectory);
  const attachment = (side: TurnAttachment["side"], text: string): TurnAttachment => ({
    side,
    blocks: [textBlock(text) as Block],
    origins: [{ from: "injected", kind: "reminder" }],
  });
  const turnOf = () => ({
    kind: "user" as const,
    text: "Next.",
    attachments: [
      attachment("system", PIECES.budget),
      attachment("system", PIECES.date),
      attachment("prompt", wrapped(PIECES.attribution)),
    ],
  });

  const reminders = composeMessages(main, new Map(), "reminders", "all", turnOf).messages;
  expect(reminders.map((message) => message.role)).toEqual([
    "user",
    "assistant",
    "user",
    "assistant",
    "user",
  ]);
  expect(blockTexts(reminders[2] as ComposedMessage)).toEqual([
    JSON.stringify(`line\n\n${wrapped(PIECES.budget)}`),
  ]);
  expect(blockTexts(reminders[4] as ComposedMessage)).toEqual([
    wrapped(PIECES.budget),
    wrapped(PIECES.date),
    `${wrapped(PIECES.attribution)}\n`,
    "Next.",
  ]);

  const systemTurns = composeMessages(main, new Map(), "system-turns", "all", turnOf).messages;
  expect(systemTurns.map((message) => message.role)).toEqual([
    "user",
    "assistant",
    "user",
    "system",
    "assistant",
    "user",
    "system",
  ]);
  expect(blockTexts(systemTurns[2] as ComposedMessage)).toEqual([JSON.stringify("line\t")]);
  expect(blockTexts(systemTurns[3] as ComposedMessage)).toEqual([PIECES.budget]);
  expect(blockTexts(systemTurns[5] as ComposedMessage)).toEqual([
    `${wrapped(PIECES.attribution)}\n`,
    "Next.",
  ]);
  expect(blockTexts(systemTurns[6] as ComposedMessage)).toEqual([
    `${PIECES.budget}\n\n${PIECES.date}`,
  ]);

  // The wrapped system turns (measured under claude-sonnet-5) carry the same pieces, each in a reminder.
  const wrappedTurns = composeMessages(
    main,
    new Map(),
    "wrapped-system-turns",
    "all",
    turnOf,
  ).messages;
  expect(wrappedTurns.map((message) => message.role)).toEqual(
    systemTurns.map((message) => message.role),
  );
  expect(blockTexts(wrappedTurns[2] as ComposedMessage)).toEqual([JSON.stringify("line\t")]);
  expect(blockTexts(wrappedTurns[3] as ComposedMessage)).toEqual([wrapped(PIECES.budget)]);
  expect(blockTexts(wrappedTurns[5] as ComposedMessage)).toEqual([
    `${wrapped(PIECES.attribution)}\n`,
    "Next.",
  ]);
  expect(blockTexts(wrappedTurns[6] as ComposedMessage)).toEqual([
    `${wrapped(PIECES.budget)}\n\n${wrapped(PIECES.date)}`,
  ]);
});

// A ToolSearch result as the harness sends it on resume, measured in the fence on hand-authored sessions at
// 2.1.353 (fable, the three 5-5 strings, sonnet-4-5) and on a real session by the field tier: each reference
// naming a tool the run lacks goes, `Tool loaded.` follows the message's results once per result still referencing
// a tool, and a result emptied that way says so in one text; the session's own run had every tool it referenced.
const TOOL_LOADED = "Tool loaded.";
const REFERENCES_REMOVED = "[Tool references removed - tools no longer available]";
const RUN_TOOLS: ReadonlySet<string> = new Set(["WebFetch", "WebSearch", "Read"]);

function reference(name: string): OutputContentPart {
  return { type: "data", data: { type: "tool_reference", tool_name: name } };
}

function search(id: string, output: readonly OutputContentPart[]): Action {
  return toolAction(id, "ToolSearch", { query: "select:WebFetch" }, output);
}

function resultOf(id: string, content: JsonValue): Block {
  return { type: "tool_result", tool_use_id: id, content } as Block;
}

function referenceBlock(name: string): JsonObject {
  return { type: "tool_reference", tool_name: name };
}

test("a ToolSearch result goes out with the references the run has and `Tool loaded.` after the message's results, one per result still referencing a tool; an emptied result says so; the session's own run keeps every reference", () => {
  const read = toolAction("read_1", "Read", { file_path: "/w/a" }, "line");
  const cases: readonly [string, readonly Action[], readonly Block[]][] = [
    [
      "one reference",
      [search("s1", [reference("WebFetch")])],
      [resultOf("s1", [referenceBlock("WebFetch")]), textBlock(TOOL_LOADED) as Block],
    ],
    [
      "two references, one text",
      [search("s1", [reference("WebFetch"), reference("WebSearch")])],
      [
        resultOf("s1", [referenceBlock("WebFetch"), referenceBlock("WebSearch")]),
        textBlock(TOOL_LOADED) as Block,
      ],
    ],
    [
      "an unknown name goes, the known stays",
      [search("s1", [reference("WebFetch"), reference("NoSuchTool")])],
      [resultOf("s1", [referenceBlock("WebFetch")]), textBlock(TOOL_LOADED) as Block],
    ],
    [
      "every reference gone: the removal text, no loaded text",
      [search("s1", [reference("NoSuchTool")])],
      [resultOf("s1", [textBlock(REFERENCES_REMOVED)])],
    ],
    [
      "every reference gone beside a text: the text stands alone",
      [search("s1", [reference("NoSuchTool"), { type: "text", text: "Loaded one." }])],
      [resultOf("s1", [textBlock("Loaded one.")])],
    ],
    [
      "a batch with a Read: the text after both results",
      [search("s1", [reference("WebFetch")]), read],
      [
        resultOf("s1", [referenceBlock("WebFetch")]),
        resultOf("read_1", "line"),
        textBlock(TOOL_LOADED) as Block,
      ],
    ],
    [
      "two searches in a batch: two texts after both results",
      [search("s1", [reference("WebFetch")]), search("s2", [reference("WebSearch")])],
      [
        resultOf("s1", [referenceBlock("WebFetch")]),
        resultOf("s2", [referenceBlock("WebSearch")]),
        textBlock(TOOL_LOADED) as Block,
        textBlock(TOOL_LOADED) as Block,
      ],
    ],
  ];
  for (const [name, actions, content] of cases) {
    const steps = [userStep("Load it."), agentStep("Searching.", actions), agentStep("Done.")];
    const main = rootTrajectory(suiteDocument("search-doc", steps).trajectory);
    const [, , results] = composeMessages(main, new Map(), "system-turns", RUN_TOOLS).messages;
    expect(results?.content, name).toEqual(content);
    // The message renders the step once a text rides beside its one result, as the wire's own rule reads it.
    const step = stepIdAt(main, 1);
    expect(results?.origin, name).toEqual(
      content.length === 1 ? { from: "action", step, action: "s1" } : { from: "step", step },
    );
    expect(results?.blockOrigins, name).toEqual(
      content.map((block) =>
        block.type === "text" ? { from: "injected", kind: "tool-loaded" } : undefined,
      ),
    );
  }

  // The session's own run, which wrote its request index, had every tool its results reference.
  const steps = [
    userStep("Load it."),
    agentStep("Searching.", [search("s1", [reference("NoSuchTool")])]),
    agentStep("Done."),
  ];
  const main = rootTrajectory(suiteDocument("search-doc", steps).trajectory);
  const [, , own] = composeMessages(main, new Map(), "system-turns", "all").messages;
  expect(own?.content).toEqual([
    resultOf("s1", [referenceBlock("NoSuchTool")]),
    textBlock(TOOL_LOADED) as Block,
  ]);

  // Under the reminders layout a budget row after such a result rides as a wrapped block after the loaded text,
  // not inside the result (sonnet-4-5); under system turns it is the system turn after the message.
  const withBudget = rootTrajectory(
    withBudgetRow(search("s1", [reference("WebFetch")])).trajectory,
  );
  const [, , folded] = composeMessages(withBudget, new Map(), "reminders", RUN_TOOLS).messages;
  expect(folded?.content).toEqual([
    resultOf("s1", [referenceBlock("WebFetch")]),
    textBlock(TOOL_LOADED) as Block,
    textBlock(wrapped(PIECES.budget)) as Block,
  ]);
  const [, , , turn] = composeMessages(withBudget, new Map(), "system-turns", RUN_TOOLS).messages;
  expect(turn?.role).toBe("system");
  expect(turn?.content).toEqual([textBlock(PIECES.budget) as Block]);
});

// The derive holds a stored reference to the string's own tools: the fixture profile's inline Read and Bash and
// its deferred WebFetch stand, a name none of them has goes, and the text the composer adds names its kind.
test("a derived ToolSearch result keeps the references to the profile's inline and deferred tools, drops the rest, and names the loaded text as injected", async () => {
  const steps = [
    userStep("Load it."),
    agentStep("Searching.", [
      search("s1", [reference("WebFetch"), reference("Bash"), reference("TaskCreate")]),
    ]),
    agentStep("Done."),
  ];
  const document = suiteDocument("search-derive-doc", steps);
  await withScratch((scratch) => {
    const placement = { home: scratch, osHome: scratch, workspace: scratch, tree: scratch };
    const request = derive(document, { type: "user", text: "Next." }, placement, {});
    const results = request.messages?.find((message) => message.parts[0]?.type === "tool_result");
    const [result, text] = results?.parts ?? [];

    expect(results?.origin).toEqual({
      from: "step",
      step: stepIdAt(rootTrajectory(document.trajectory), 1),
    });
    expect(result?.type === "tool_result" ? result.parts : undefined).toEqual([
      { type: "opaque", body: referenceBlock("WebFetch") },
      { type: "opaque", body: referenceBlock("Bash") },
    ]);
    expect(text).toEqual({
      type: "text",
      text: TOOL_LOADED,
      origin: { from: "injected", kind: "tool-loaded" },
      extras: { type: "text" },
    });
  });
});

// The tool set a stored reference is held to follows the settings as the tools and the listing do: a bare deny rule
// on an inline tool (Bash) and on a deferred one (WebFetch) drops their references and keeps WebSearch's.
test("a bare deny rule drops a stored reference to its tool, inline or deferred, and an undenied deferred tool's reference stays with the loaded text", async () => {
  const document = suiteDocument("search-deny-doc", [
    userStep("Load it."),
    agentStep("Searching.", [
      search("s1", [reference("Bash"), reference("WebFetch"), reference("WebSearch")]),
    ]),
    agentStep("Done."),
  ]);
  const referenced = (request: Request): JsonObject[] => {
    const results = request.messages?.find((message) => message.parts[0]?.type === "tool_result");
    const [result] = results?.parts ?? [];

    return (
      (result?.type === "tool_result" ? result.parts : [])?.flatMap((part) =>
        part.type === "opaque" ? [part.body] : [],
      ) ?? []
    );
  };
  await withScratch(async (scratch) => {
    const lab = await settingsLab(scratch);
    expect(referenced(lab.at(document))).toEqual(
      ["Bash", "WebFetch", "WebSearch"].map(referenceBlock),
    );

    lab.set(lab.files.project, { permissions: { deny: ["WebFetch", "Bash"] } });
    const denied = lab.at(document);
    expect(referenced(denied)).toEqual([referenceBlock("WebSearch")]);
    expect(
      texts(denied.messages?.find((message) => message.parts[0]?.type === "tool_result")),
    ).toEqual([TOOL_LOADED]);
  });
});

// A profile whose turn body shows the reminders layout opens a document from elsewhere with the pieces as wrapped
// blocks of the user message in the harness's row order, the budget after the skills, the files regenerated, the
// task reminder before the budget once ten assistant rows stand, and no system message.
test("a reminders-layout profile opens a document from elsewhere as wrapped blocks in row order, the files regenerated, the task reminder before the budget at ten assistant rows", async () => {
  await withScratch((scratch) => {
    writeFileSync(join(scratch, "CLAUDE.md"), "# Project\n\nBe brief.\n");
    const placement = { home: scratch, osHome: scratch, workspace: scratch, tree: scratch };
    const turn = { type: "user", text: "Next." } as const;

    const nine = deriveRequest(
      conversation(8),
      remindersProfile("claude-sonnet-4-5"),
      turn,
      placement,
      {},
    );
    const opening = nine.messages?.at(-1);
    // The wire role: the neutral record keeps `system` in extras, its own roles being user and assistant.
    expect(nine.messages?.map((message) => message.extras?.role ?? message.role)).not.toContain(
      "system",
    );
    expect(texts(opening).map((text) => text.slice(0, 40))).toEqual([
      wrapped(PIECES.environment).slice(0, 40),
      wrapped(PIECES.model).slice(0, 40),
      wrapped(PIECES.deferred).slice(0, 40),
      wrapped(PIECES.agents).slice(0, 40),
      wrapped(PIECES.skills).slice(0, 40),
      wrapped(PIECES.budget).slice(0, 40),
      "<system-reminder>\nCodebase and user inst",
      wrapped(PIECES.date).slice(0, 40),
      wrapped(PIECES.attribution).slice(0, 40),
      "Next.",
    ]);
    expect(texts(opening).at(-2)).toEndWith("</system-reminder>\n");
    expect(texts(opening).at(-3)).toEndWith("</system-reminder>");

    const ten = deriveRequest(
      conversation(9),
      remindersProfile("claude-sonnet-4-5"),
      turn,
      placement,
      {},
    );
    const dueTexts = texts(ten.messages?.at(-1));
    expect(dueTexts[5]).toBe(wrapped(PIECES.task));
    expect(dueTexts[6]).toBe(wrapped(PIECES.budget));
  });
});

// The count restarts after a task call's own row (the blocks after it in the same response count) and at a
// compaction boundary, a written one as the harness's own (measured under claude-sonnet-4-5: ten rows, a written
// boundary, one row, a turn drew no reminder; the same eleven rows without the boundary drew it). With a task on
// file the reminder carries the list after the cloned text, as 2.1.353 renders it (GAPS `task-list`).
test("the task reminder's count restarts after a task call's row, counting the blocks after it, and at a compaction boundary; a task on file puts the list after the text", async () => {
  await withScratch((scratch) => {
    const placement = { home: scratch, osHome: scratch, workspace: scratch, tree: scratch };
    const turn = { type: "user", text: "Next." } as const;
    const profile = remindersProfile("claude-sonnet-4-5");
    const lastTexts = (document: SessionDocument): string[] =>
      texts(deriveRequest(document, profile, turn, placement, {}).messages?.at(-1));
    const listed = wrapped(`${PIECES.task}\n\nHere are the existing tasks:\n\n#1. [pending] Count`);

    expect(lastTexts(afterTaskCall(8)).filter((text) => text.includes("task tools"))).toEqual([]);
    expect(lastTexts(afterTaskCall(9))).toContain(listed);
    expect(lastTexts(afterBoundary(10))).not.toContain(wrapped(PIECES.task));
    expect(lastTexts(afterBoundary(10, 10))).toContain(wrapped(PIECES.task));
    expect(lastTexts(conversation(10))).toContain(wrapped(PIECES.task));
  });
});

// The harness rewrites some spellings it is asked for (a `[1m]` tag is dropped from the body), so the captured
// body's model wins over the requested string at the request boundary; the pair here is synthetic.
test("the wire model is the captured body's where it differs from the string the profile was built under", async () => {
  await withScratch((scratch) => {
    const placement = { home: scratch, osHome: scratch, workspace: scratch, tree: scratch };
    const request = deriveRequest(
      conversation(1),
      remindersProfile("example-model[1m]", "example-model"),
      { type: "user", text: "Next." },
      placement,
      { model: "example-model[1m]" },
    );

    expect(request.model).toBe("example-model");
  });
});

// The derive reads the workspace's files under the tree and names them where the harness has them, at the claim:
// a live run shows the tree there, so the reminder's path is the one the harness prints.
test("the instruction reminder reads CLAUDE.md under the tree and names it under the workspace the session claims", async () => {
  await withScratch((scratch) => {
    const tree = join(scratch, "tree");
    mkdirSync(tree, { recursive: true });
    writeFileSync(join(tree, "CLAUDE.md"), "Keep it short.\n");

    const text = instructionsText({
      home: scratch,
      osHome: scratch,
      workspace: "/home/example/project",
      tree,
    });

    expect(text).toContain(
      "Contents of /home/example/project/CLAUDE.md (project instructions, checked into the codebase):",
    );
    expect(text).toContain("Keep it short.");
    expect(text).not.toContain(tree);
  });
});

// The per-turn control, measured on 2.1.353 under claude-opus-5-5, claude-sonnet-5-5, and claude-haiku-5-5: the
// system message right after the conversation's first message carries `output_config` as a key of its own.
const CONTROL = { effort: "medium" };
// The compaction body's own control differs from the turn body's and from the fixture's top-level effort, so a
// compaction turn is seen to copy the body it clones.
const COMPACT_CONTROL = { effort: "low" };

// The messages as the dialect renders them for the wire, each role and key as sent.
function wireMessagesOf(request: Request): JsonObject[] {
  return anthropic.render(request).messages as JsonObject[];
}

function wireRoles(request: Request): (JsonValue | undefined)[] {
  return wireMessagesOf(request).map((message) => message.role);
}

function controlsOf(request: Request): (JsonValue | undefined)[] {
  return wireMessagesOf(request).map((message) => message.output_config);
}

test("the per-turn control a profile's system message carries goes on the system message after the first message, into one with no content where none follows it, and nowhere else; a profile without it adds nothing", async () => {
  await withScratch(async (scratch) => {
    const { placement, fixturePlacement } = placementsUnder(scratch);
    const turn = { type: "user", text: "Next." } as const;
    const controlled = systemTurnsProfile(
      [...CONTEXT_PIECES, PIECES.date],
      CONTROL,
      COMPACT_CONTROL,
    );

    // An empty history: the turn's own message comes first and the context system turn follows it, its text kept.
    const opening = deriveRequest(suiteDocument("empty-doc", []), controlled, turn, placement, {});
    expect(wireRoles(opening)).toEqual(["user", "system"]);
    expect(controlsOf(opening)).toEqual([undefined, CONTROL]);
    expect(texts(opening.messages?.[1])[0]).toStartWith(PIECES.environment);
    expect(texts(opening.messages?.[1])[0]).toEndWith(PIECES.date);

    // A history verbatim wrote: the response follows the first prompt, so a content-less message stands between;
    // the unanswered result draws the harness's own response before the turn.
    const history = deriveRequest(conversation(1), controlled, turn, placement, {});
    expect(wireRoles(history)).toEqual([
      "user",
      "system",
      "assistant",
      "user",
      "assistant",
      "user",
      "system",
    ]);
    expect(controlsOf(history)).toEqual([undefined, CONTROL, ...Array(5).fill(undefined)]);
    expect(history.messages?.[1]).toMatchObject({
      parts: [],
      origin: { from: "injected", kind: "output-config" },
    });

    // After the harness's own compaction the summary is the first message and a preserved response follows it.
    const reopened = deriveRequest(
      await readSession(FULL_SESSION),
      controlled,
      { type: "user", text: "And now?" },
      fixturePlacement,
      {},
    );
    expect(texts(reopened.messages?.[0])[0]).toStartWith("This session is being continued");
    expect(wireRoles(reopened).slice(0, 3)).toEqual(["user", "system", "assistant"]);
    const reopenedControls = controlsOf(reopened);
    expect(reopenedControls[1]).toEqual(CONTROL);
    expect(reopenedControls.filter((control) => control !== undefined)).toHaveLength(1);
    expect(reopened.messages?.[1]?.parts).toEqual([]);

    // The compaction prompt: the inserted message carries the compaction body's control and nothing else; the cache
    // mark stays on the message before the prompt's, past the inserted one; the date follows the prompt as its own
    // system turn.
    const compact = deriveRequest(conversation(1), controlled, { type: "compact" }, placement, {});
    expect(wireRoles(compact)).toEqual(["user", "system", "assistant", "user", "system"]);
    expect(wireMessagesOf(compact)[1]).toEqual({
      role: "system",
      content: [],
      output_config: COMPACT_CONTROL,
    });
    expect(controlsOf(compact).slice(2)).toEqual([undefined, undefined, undefined]);
    const marked = compact.messages?.[2]?.parts.at(-1);
    expect(marked?.type === "tool_call" ? marked.extras?.cache_control : undefined).toEqual({
      type: "ephemeral",
    });

    // A profile whose system message carries no key: nothing is added.
    const plain = deriveRequest(
      conversation(1),
      systemTurnsProfile([...CONTEXT_PIECES, PIECES.date]),
      turn,
      placement,
      {},
    );
    expect(wireRoles(plain)).toEqual(["user", "assistant", "user", "assistant", "user", "system"]);
    expect(controlsOf(plain)).toEqual(Array(6).fill(undefined));
  });
});

// The auto-mode note (the harness's `auto_mode` row), measured on 2.1.353 under claude-opus-5-5 and
// claude-fable-5-1: a system-side piece between the skills listing and the date, sent as the date is, in the
// wording the session's permission mode gives it (bypass in the fence; auto on a session the harness wrote in it).
const AUTO_MODE_NOTE =
  "While auto mode is active:\n\nStop and ask the user when a rule blocks the work.";

test.each([PIECES.autoMode, AUTO_MODE_NOTE])(
  "the auto-mode note a system turn carries goes out at the opening after the listings, again after the harness's compaction with the date, with a compaction prompt on a session the harness never opened, not on one more turn of a session with the row: %s",
  async (note) => {
    await withScratch(async (scratch) => {
      const { placement, fixturePlacement } = placementsUnder(scratch);
      const noted = systemTurnsProfile([...CONTEXT_PIECES, note, PIECES.date]);
      const turn = { type: "user", text: "Next." } as const;
      const tail = `${note}\n\n${PIECES.date}`;

      const opening = texts(
        deriveRequest(conversation(1), noted, turn, placement, {}).messages?.at(-1),
      );
      expect(opening).toHaveLength(1);
      expect(opening[0]).toStartWith(PIECES.environment);
      expect(opening[0]).toEndWith(`${PIECES.skills}\n\n${tail}`);

      const reopened = deriveRequest(
        withRowsBeforeCompaction(await readSession(FULL_SESSION), CARRIED_ROWS),
        underSessionModel(noted),
        { type: "user", text: "And now?" },
        fixturePlacement,
        {},
      );
      expect(texts(reopened.messages?.at(-1))).toEqual([tail]);

      const compact = deriveRequest(conversation(1), noted, { type: "compact" }, placement, {});
      expect(texts(compact.messages?.at(-1))).toEqual([tail]);

      const continuing = deriveRequest(
        withRows(await readSession(await beforeCompaction(scratch)), CARRIED_ROWS),
        underSessionModel(noted),
        turn,
        fixturePlacement,
        {},
      );
      expect((continuing.messages ?? []).flatMap(texts).join("\n")).not.toContain(note);
    });
  },
);

// Under claude-fable-5-1 the harness's system turn carries the auto-mode note before the budget (a build at 2.1.353),
// under no measured string the reverse: the derive emits the two in the order its profile's system turn shows them.
test("the budget and the auto-mode note go out in the profile's order, the note first where the profile shows it first, at the opening and after the harness's compaction; one more turn of a session carrying the row gets the budget alone", async () => {
  await withScratch(async (scratch) => {
    const { placement, fixturePlacement } = placementsUnder(scratch);
    const noteFirst = systemTurnsProfile([
      ...CONTEXT_PIECES,
      PIECES.autoMode,
      PIECES.budget,
      PIECES.date,
    ]);
    const turn = { type: "user", text: "Next." } as const;
    const tail = `${PIECES.autoMode}\n\n${PIECES.budget}\n\n${PIECES.date}`;

    const opening = texts(
      deriveRequest(conversation(1), noteFirst, turn, placement, {}).messages?.at(-1),
    );
    expect(opening[0]).toEndWith(`${PIECES.skills}\n\n${tail}`);

    const reopened = deriveRequest(
      withRowsBeforeCompaction(await readSession(FULL_SESSION), CARRIED_ROWS),
      underSessionModel(noteFirst),
      { type: "user", text: "And now?" },
      fixturePlacement,
      {},
    );
    expect(texts(reopened.messages?.at(-1))).toEqual([tail]);

    const continuing = deriveRequest(
      withRows(await readSession(await beforeCompaction(scratch)), CARRIED_ROWS),
      underSessionModel(noteFirst),
      turn,
      fixturePlacement,
      {},
    );
    expect(texts(continuing.messages?.at(-1))).toEqual([PIECES.budget]);
  });
});

// Under claude-sonnet-5 the harness sends the system turn's pieces each inside a reminder, where every other
// system-turn string sends them bare (measured on 2.1.353 by the fenced build of each). The profile's turn body shows
// which, so the derive reads the pieces out of their wrappers and sends them back in; the test pins the two blank
// lines a cut at the bare openings left after each opening tag, which the fenced build under claude-sonnet-5 found.
// A first piece no opening names (synthetic: no string drew one) is the head under both, as the bare turn's text
// before its first opening.
test("a profile whose system turn wraps each piece in a reminder sends the system turn that way, a first piece no opening names kept as the head; the bare profile sends the same pieces bare", async () => {
  await withScratch((scratch) => {
    const { placement } = placementsUnder(scratch);
    const pieces = [
      "A note no opening names.",
      PIECES.environment,
      PIECES.model,
      PIECES.budget,
      PIECES.date,
    ];
    const turn = { type: "user", text: "Next." } as const;
    const lastTexts = (profile: Profile): string[] =>
      texts(deriveRequest(conversation(1), profile, turn, placement, {}).messages?.at(-1));

    expect(lastTexts(systemTurnsProfile(pieces.map(wrapped)))).toEqual([
      pieces.map(wrapped).join("\n\n"),
    ]);
    expect(lastTexts(systemTurnsProfile(pieces))).toEqual([pieces.join("\n\n")]);
  });
});

// On resume the harness sends a response's thinking blocks as stored when the response row's own model equals the
// model string it runs under and drops them otherwise: fenced resumes with planted blocks (made-up signatures) kept
// all under the rows' own string, dropped all under another, and the rows renamed to the other string reversed both
// (GAPS thinking-on-resume); nothing but this test holds the derive to it.
test("a response's reasoning parts go out as stored under its row's own model string and not under another; a step naming no model takes the agent's", async () => {
  await withScratch((scratch) => {
    const { placement } = placementsUnder(scratch);
    const turn = { type: "user", text: "Next." } as const;
    const base = systemTurnsProfile([...CONTEXT_PIECES, PIECES.date]);
    const under = (model: string): Profile => ({
      ...base,
      model,
      request: {
        ...base.request,
        turn: { ...base.request.turn, body: { ...base.request.turn.body, model } },
      },
    });
    const thinking = {
      type: "reasoning",
      reasoning: { text: "Thinking.", signature: "made-up" },
    } as const;
    const thought = (model?: string): Step => ({
      ...agentStep("Done."),
      content: [thinking, { type: "text", text: "Done." }],
      ...(model === undefined ? {} : { model: { name: model } }),
    });
    const reasoning = (document: SessionDocument, profile: Profile): number[] => {
      return (deriveRequest(document, profile, turn, placement, {}).messages ?? [])
        .filter((message) => message.role === "assistant")
        .map((message) => message.parts.filter((part) => part.type === "reasoning").length);
    };
    // The session's model row names the other string, so the response row's own model is what decides.
    const modelRow = attachmentStep("00000000-0000-4000-8000-0000000000b1", {
      type: "model",
      identity: { modelId: "other-model", marketingName: "Other" },
    });
    const own = suiteDocument("own-thinking", [
      userStep("Think."),
      modelRow,
      thought("example-model"),
    ]);
    const nameless = suiteDocument("nameless-thinking", [userStep("Think."), thought()]);

    expect(reasoning(own, under("example-model"))).toEqual([1]);
    expect(reasoning(own, under("other-model"))).toEqual([0]);
    // The writer gives a response naming no model the agent's (the suite document's is the probe name).
    expect(reasoning(nameless, under(PROBE_MODEL))).toEqual([1]);
    expect(reasoning(nameless, under("other-model"))).toEqual([0]);
  });
});

// A snapshot row's MCP tools follow the config file (fenced resumes of a planted row under fable and sonnet-5-5
// with a stdio server named in the os-home's config file, and without one, GAPS mcp-row-tool), which nothing but
// this test holds the derive to: one whose server the file names rides after the own tools with the row's
// definition, the kept ones in code-unit name order whatever the row's (the server offered zeta before alpha), the
// placeholder before the last, on a user turn and a compaction alike; one whose server the file does not name drops;
// the messages stand as the control's either way, as the fence drew no announcement for a kept or a dropped tool.
// A server is matched
// in the form its tools' names carry (`my.server` as `my_server`, the permissions page), the one configured name
// prefixing the tool's rest (`a__b` beside `a`, the changelog's names). A server the file names with none of its
// tools in the row or the deferred listing refuses by file, as its tools reach the request through a handshake the
// derive does not perform; a row's tool a `deferred_tools_delta` row lists counts as listed.
test("a snapshot row's MCP tools ride after the own tools in name order with the row's definitions where the config file names their server in its tool-name form, the placeholder before the last, on a compaction too, and drop where it does not, the messages the control's either way; a server with no tool in the rows, a dropped tool ToolSearch loaded, two servers prefixing one name, a plugin's server, and a bare MCP name refuse", async () => {
  await withScratch(async (home) => {
    const { read, placement, rowOf } = await snapshotRowFixture(home);
    const turn = { type: "user", text: "And now?" } as const;
    // The compaction body's tools are the turn body's too, so a compaction turn reads the same own list.
    const withTools = (tools: readonly JsonObject[]): Profile => {
      const profile = ownProfileOf(placement, tools);
      const { compact } = profile.request;

      return {
        ...profile,
        request: {
          ...profile.request,
          compact: compact === null ? null : { ...compact, body: { ...compact.body, tools } },
        },
      };
    };
    const own = withTools(["Agent", "Bash", "DeferredToolPlaceholder", "Write"].map(ownTool));
    const requestOf = (
      names: readonly string[],
      profile = own,
      at: Turn = turn,
      document = read,
    ): Request => deriveRequest(rowOf(names, document), profile, at, placement, {});
    const sent = (...args: Parameters<typeof requestOf>): string[] => toolLines(requestOf(...args));
    // The whole message sequence, the turn's own rows included; the tools are compared apart.
    const messagesOf = (request: Request): readonly Message[] | undefined => request.messages;
    const rowLine = (name: string): string => `${name}: ${name}, as the row says.`;
    const { root, path } = configFileOf(placement);
    const configFile = join(placement[root], path);
    const server = { type: "stdio", command: "node", args: ["server.mjs"] };
    const configure = (...servers: readonly string[]): void =>
      writeFileSync(
        configFile,
        JSON.stringify({ mcpServers: Object.fromEntries(servers.map((name) => [name, server])) }),
      );
    const alpha = "mcp__example__alpha";
    const zeta = "mcp__example__zeta";
    const delta = "mcp__other__delta";
    const row = ["Agent", "Bash", alpha, "Write", zeta, delta];
    const controlRow = ["Agent", "Bash", "Write"];
    const control = ["Agent", "Bash", "DeferredToolPlaceholder", "Write"].map((name) =>
      name === "DeferredToolPlaceholder" ? `${name}: ${name} (own)` : rowLine(name),
    );
    const controlMessages = messagesOf(requestOf(controlRow));
    expect(controlMessages?.length).toBeGreaterThan(0);

    // No config file: every MCP tool drops, the list and the messages the control's.
    expect(sent(row)).toEqual(control);
    expect(messagesOf(requestOf(row))).toEqual(controlMessages);

    // The file names `example`: alpha and zeta ride after the own tools in name order, the placeholder before the
    // last, `other`'s tool drops, the messages still the control's; the compaction request carries the same list;
    // one kept tool stands last alone.
    configure("example");
    const keptLines = [
      rowLine("Agent"),
      rowLine("Bash"),
      rowLine("Write"),
      rowLine(alpha),
      "DeferredToolPlaceholder: DeferredToolPlaceholder (own)",
      rowLine(zeta),
    ];
    expect(sent(row)).toEqual(keptLines);
    expect(messagesOf(requestOf(row))).toEqual(controlMessages);
    expect(sent(["Agent", "Bash", "Write", zeta, delta, alpha])).toEqual(keptLines);
    expect(sent(row, own, { type: "compact" })).toEqual(keptLines);
    expect(sent(["Agent", "Bash", "Write", zeta])).toEqual([
      ...control.slice(0, 2),
      rowLine("Write"),
      "DeferredToolPlaceholder: DeferredToolPlaceholder (own)",
      rowLine(zeta),
    ]);

    // A server is matched in the form its tools carry: `my.server`'s tools are `mcp__my_server__`; the one
    // configured name prefixing the rest decides the server, `a__b`'s `lookup` or `a`'s `b__lookup`, and both
    // configured refuse as ambiguous.
    const dotted = "mcp__my_server__list";
    configure("my.server");
    expect(sent([...controlRow, dotted])).toEqual([
      ...control.slice(0, 2),
      rowLine("Write"),
      "DeferredToolPlaceholder: DeferredToolPlaceholder (own)",
      rowLine(dotted),
    ]);
    const nested = "mcp__a__b__lookup";
    for (const name of ["a__b", "a"]) {
      configure(name);
      expect(sent([...controlRow, nested]), name).toEqual([
        ...control.slice(0, 2),
        rowLine("Write"),
        "DeferredToolPlaceholder: DeferredToolPlaceholder (own)",
        rowLine(nested),
      ]);
    }
    configure("a", "a__b");
    expect(() => sent([...controlRow, nested])).toThrow(
      `names ${nested}, an MCP name the configured servers a and a__b both prefix, ambiguous`,
    );

    // A row's tool the session also loaded through ToolSearch (a result referencing it, a record defining it) goes
    // as the row has it where its server is named; where it is not, the row drops it and the record's standing
    // is unmeasured, so the request refuses by name.
    const loaded = withStepBeforeLast(
      withStepBeforeLast(read, {
        ...agentStep("Loading.", [
          {
            ...toolAction("s1", "ToolSearch", { query: `select:${alpha}` }, [
              { type: "data", data: { type: "tool_reference", tool_name: alpha } },
            ]),
            extensions: kept({ type: "user", uuid: "s1" } as unknown as StoreRow, [], 1),
          },
        ]),
      }),
      attachmentStep("00000000-0000-4000-8000-0000000000c2", {
        type: "deferred_tools_record",
        entries: [
          {
            name: alpha,
            description: `${alpha}, as the record says.`,
            input_schema: { type: "object", properties: {} },
            defer_loading: true,
          },
        ],
      }),
    );
    configure("example");
    expect(sent([...controlRow, alpha], own, turn, loaded)).toEqual([
      ...control.slice(0, 2),
      rowLine("Write"),
      "DeferredToolPlaceholder: DeferredToolPlaceholder (own)",
      rowLine(alpha),
    ]);
    configure("docs");
    const overlap = `names ${alpha} of an MCP server the config file does not name, which the session also loaded through ToolSearch`;
    expect(() => sent([...controlRow, alpha, "mcp__docs__lookup"], own, turn, loaded)).toThrow(
      overlap,
    );

    // A kept MCP tool beside a tool ToolSearch loaded outside the string's deferred listing (Grep, the listing being
    // WebFetch alone) has no measured order between the two, so the request refuses by name.
    const loadedGrep = withStepBeforeLast(
      withStepBeforeLast(read, {
        ...agentStep("Loading.", [
          {
            ...toolAction("s2", "ToolSearch", { query: "select:Grep" }, [
              { type: "data", data: { type: "tool_reference", tool_name: "Grep" } },
            ]),
            extensions: kept({ type: "user", uuid: "s2" } as unknown as StoreRow, [], 1),
          },
        ]),
      }),
      attachmentStep("00000000-0000-4000-8000-0000000000c3", {
        type: "deferred_tools_record",
        entries: [
          {
            name: "Grep",
            description: "Grep, as the record says.",
            input_schema: { type: "object", properties: {} },
            defer_loading: true,
          },
        ],
      }),
    );
    configure("example");
    expect(() => sent([...controlRow, alpha], own, turn, loadedGrep)).toThrow(
      `names MCP tools of a named server (${alpha}) and the session loaded Grep through ToolSearch outside the string's listing`,
    );

    // The control row under the file: no tool of the server is in the row or the deferred listing, so the request
    // refuses by file; a delta row listing one of its tools as deferred counts, and the control's list stands.
    configure("example");
    expect(() => sent(controlRow)).toThrow(
      `${configFile} names the MCP server example, none of whose tools the latest prompt_snapshot row carries or the deferred listing lists`,
    );
    const listed = withStepBeforeLast(
      read,
      attachmentStep("00000000-0000-4000-8000-0000000000c1", {
        type: "deferred_tools_delta",
        addedNames: [alpha],
        removedNames: [],
      }),
    );
    expect(sent(controlRow, own, turn, listed)).toEqual(control);
    configure("example", "docs");
    expect(() => sent(row)).toThrow("names the MCP server docs, none of whose tools");

    // Unmeasured and refused: a plugin's server, read on the segment before the first separator of a name no
    // configured server prefixes (a configured server named `plugin` keeps its tool), and an MCP name with no
    // server and tool parts (a trailing separator among them).
    configure("plugin");
    expect(sent([...controlRow, "mcp__plugin__lookup"])).toEqual([
      ...control.slice(0, 2),
      rowLine("Write"),
      "DeferredToolPlaceholder: DeferredToolPlaceholder (own)",
      rowLine("mcp__plugin__lookup"),
    ]);
    expect(() =>
      sent([...controlRow, "mcp__plugin_pack_tools__lookup", "mcp__plugin__lookup"]),
    ).toThrow("a tool of a plugin's MCP server");
    for (const bare of ["mcp__lookup", "mcp__example__", "mcp____lookup"]) {
      expect(() => sent([...controlRow, bare]), bare).toThrow(
        "an MCP name with no server and tool parts",
      );
    }
  });
});

// A tool loaded during the session through ToolSearch rides the resume's tool list (three probe suites the harness
// ran itself in the fence, each read back and resumed under fable, one under sonnet-5-5; the field tier's real
// sessions): in the order the `tool_reference` blocks first appear, a name the string's deferred listing holds at
// its name's place among the own tools, any other after the row's tools before the placeholder, each defined by
// its `deferred_tools_record` entry, `defer_loading` included (GAPS tool-order).
test("ToolSearch-loaded tools join in the stored results' first-reference order, a listed one at its name's place among the own, another before the placeholder, each its record entry; an unrecorded reference loads nothing", async () => {
  await withScratch((scratch) => {
    const { placement } = placementsUnder(scratch);
    const turn = { type: "user", text: "Next." } as const;
    // The string: CronCreate, a name the listing carries, so a listed tool and the model string meet in one piece;
    // the own tools with Read between Bash and Write, so a listed tool's place among them differs from the place
    // before the placeholder.
    const MODEL = "CronCreate";
    const listing = `The following deferred tools are now available via ToolSearch.\n${MODEL}\nWebFetch`;
    const base = systemTurnsProfile([PIECES.environment, PIECES.model, listing, PIECES.date]);
    const ownNames = ["Agent", "Bash", "Read", "DeferredToolPlaceholder", "Write"];
    const own: Profile = {
      ...base,
      model: MODEL,
      request: {
        ...base.request,
        turn: {
          ...base.request.turn,
          body: { ...base.request.turn.body, model: MODEL, tools: ownNames.map(ownTool) },
        },
      },
    };
    const entry = (name: string): JsonObject => ({
      name,
      description: `${name}, as the record says.`,
      input_schema: { type: "object", properties: {} },
      defer_loading: true,
    });
    const reference = (name: string) =>
      ({ type: "data", data: { type: "tool_reference", tool_name: name } }) as const;
    // One ToolSearch call per list of references, its result row stored at `line`, so two calls of one response
    // can stand in the file the other way round from their call order.
    const search = (id: string, references: readonly string[], line: number): Action => ({
      ...toolAction(id, "ToolSearch", { query: "select:tools" }, references.map(reference)),
      extensions: kept({ type: "user", uuid: id } as unknown as StoreRow, [], line),
    });
    const loaded = (searches: readonly Action[], recorded: readonly string[]): SessionDocument =>
      suiteDocument("loaded-doc", [
        userStep("Load them."),
        agentStep("Loading.", searches),
        attachmentStep("00000000-0000-4000-8000-0000000000a1", {
          type: "deferred_tools_record",
          entries: recorded.map(entry),
        }),
        agentStep("Loaded."),
      ]);
    const sent = (document: SessionDocument, where = placement, profile = own): string[] =>
      (deriveRequest(document, profile, turn, where, {}).tools ?? []).map((tool) =>
        tool.type === "function"
          ? `${tool.name}: ${tool.description}${tool.extras?.defer_loading === true ? " (deferred)" : ""}`
          : tool.type,
      );
    const ownLine = (name: string): string => `${name}: ${name} (own)`;
    const recordLine = (name: string): string => `${name}: ${name}, as the record says. (deferred)`;
    const lines = (names: readonly string[]): string[] =>
      names.map((name) => (ownNames.includes(name) ? ownLine(name) : recordLine(name)));
    const cronPlaced = lines(["Agent", "Bash", MODEL, "Read", "DeferredToolPlaceholder", "Write"]);

    expect(sent(loaded([search("s1", [MODEL], 1)], [MODEL]))).toEqual(cronPlaced);
    // Two unlisted names: the stored rows' order (the second call's row first), each once, not the record's order.
    const alpha = "mcp__example__alpha";
    const beta = "mcp__example__beta";
    const two = [search("s1", [alpha, beta], 9), search("s2", [beta], 8)];
    expect(sent(loaded(two, [alpha, beta]))).toEqual(
      lines(["Agent", "Bash", "Read", beta, alpha, "DeferredToolPlaceholder", "Write"]),
    );
    // A reference no record row defines names a tool the run lacks, whose reference the result drops: not loaded.
    expect(sent(loaded([search("s1", ["Grep"], 1)], []))).toEqual(lines(ownNames));
    // No placeholder: an unlisted loaded tool follows the own tools; an own tool without a name refuses as such.
    const toolsOf = (names: readonly string[]): Profile => ({
      ...own,
      request: {
        ...own.request,
        turn: {
          ...own.request.turn,
          body: { ...own.request.turn.body, tools: names.map(ownTool) },
        },
      },
    });
    const bare = toolsOf(["Agent", "Bash", "Write"]);
    expect(sent(loaded([search("s1", [alpha], 1)], [alpha]), placement, bare)).toEqual(
      lines(["Agent", "Bash", "Write", alpha]),
    );
    const opaque = {
      ...bare,
      request: {
        ...bare.request,
        turn: {
          ...bare.request.turn,
          body: {
            ...bare.request.turn.body,
            tools: [
              ...(bare.request.turn.body.tools as JsonObject[]),
              { type: "web_search_20250305" },
            ],
          },
        },
      },
    };
    expect(() => sent(loaded([search("s1", [alpha], 1)], [alpha]), placement, opaque)).toThrow(
      "the resume's tool list cannot place",
    );

    // A workspace path carrying the listing's heading: the pieces are cut from the probe's body, so the listing stays whole.
    const heading = join(scratch, "The following deferred tools are now available via ToolSearch");
    mkdirSync(heading);
    const there = { home: scratch, osHome: scratch, workspace: heading, tree: heading };
    expect(sent(loaded([search("s1", [MODEL], 1)], [MODEL]), there)).toEqual(cronPlaced);
  });
});

// A session the harness wrote in auto mode under settings with deny rules carries an `auto_mode_rules` row holding
// the rules' text and nothing rendered; when it sends that row's message the harness renders the row under its
// heading as the message's first block, and the turn's user-side reminders form one list whose last block takes the
// seam newline where the list meets the row's text (measured on 2.1.353 by `request --check` on such a session).
const RULES_TEXT =
  "In auto mode an automated check reviews tool calls.\n\nDenied tool calls, as tool or tool(pattern):\n- WebFetch";
const INSTRUCTIONS_TEXT =
  "Codebase and user instructions are shown below.\n\nContents of /w/CLAUDE.md (project instructions, checked into the codebase):\n\nAnswer tersely.";
const GIT_CONTEXT =
  "As you answer the user's questions, you can use the following context:\n# gitStatus\nCurrent branch: main";

// The first turn of a session the harness opened: the rules row right after the prompt where the harness writes it,
// the context pieces, two user-side reminders, the date, then the response.
function openedByHarness(withRules: boolean): SessionDocument {
  const rules = withRules
    ? [attachmentStep("r1", { type: "auto_mode_rules", text: RULES_TEXT })]
    : [];

  return suiteDocument(withRules ? "rules-doc" : "no-rules-doc", [
    userStep("Read it."),
    ...rules,
    attachmentStep("e1", { type: "environment" }, PIECES.environment, "system"),
    attachmentStep("i1", { type: "instructions" }, INSTRUCTIONS_TEXT, "user"),
    attachmentStep("c1", { type: "session_context" }, GIT_CONTEXT, "user"),
    attachmentStep("d1", { type: "date" }, PIECES.date, "system"),
    agentStep("Done."),
  ]);
}

// The file-reference notes a compaction leaves are the one pair of reminders the harness joins with the seam
// newline: the after-compaction suite's fourth turn and a hand-authored session with two such rows before a
// session_context row both put it on the first note and none on the second.
const NOTE_A =
  'Note: the file "/w/hello.sh" was read or changed before this conversation was summarized.';
const NOTE_B =
  'Note: the file "/w/notes.txt" was read or changed before this conversation was summarized.';

function fileNotes(): SessionDocument {
  return suiteDocument("notes-doc", [
    userStep("Read it."),
    attachmentStep(
      "n1",
      { type: "compact_file_reference", filename: "/w/hello.sh" },
      NOTE_A,
      "user",
    ),
    attachmentStep(
      "n2",
      { type: "compact_file_reference", filename: "/w/notes.txt" },
      NOTE_B,
      "user",
    ),
    attachmentStep("c1", { type: "session_context" }, GIT_CONTEXT, "user"),
    attachmentStep("d1", { type: "date" }, PIECES.date, "system"),
    agentStep("Done."),
  ]);
}

test("an unrendered auto_mode_rules row goes out first in its message under the heading, naming its step; the seam newline sits on the last reminder before the row's text, and between two file-reference notes alone", async () => {
  await withScratch((scratch) => {
    const { placement } = placementsUnder(scratch);
    const profile = systemTurnsProfile([...CONTEXT_PIECES, PIECES.date]);
    const turn = { type: "user", text: "Next." } as const;

    const withRules = deriveRequest(openedByHarness(true), profile, turn, placement, {});
    expect(texts(withRules.messages?.[0])).toEqual([
      wrapped(`## Auto mode rules\n${RULES_TEXT}`),
      wrapped(INSTRUCTIONS_TEXT),
      `${wrapped(GIT_CONTEXT)}\n`,
      "Read it.",
    ]);
    expect(withRules.messages?.[0]?.parts[0]?.origin).toEqual({ from: "step", step: 2 });
    expect(texts(withRules.messages?.[1])).toEqual([`${PIECES.environment}\n\n${PIECES.date}`]);

    // The control: without the row, the list is the two reminders, the seam still on the second.
    const without = deriveRequest(openedByHarness(false), profile, turn, placement, {});
    expect(texts(without.messages?.[0])).toEqual([
      wrapped(INSTRUCTIONS_TEXT),
      `${wrapped(GIT_CONTEXT)}\n`,
      "Read it.",
    ]);

    // Two file-reference notes take the seam between them, the second none before the next reminder.
    const noted = deriveRequest(fileNotes(), profile, turn, placement, {});
    expect(texts(noted.messages?.[0])).toEqual([
      `${wrapped(NOTE_A)}\n`,
      wrapped(NOTE_B),
      `${wrapped(GIT_CONTEXT)}\n`,
      "Read it.",
    ]);
  });
});

// The per-turn control's value follows the session's own rows (hand-authored sessions at xhigh checked under the
// fence's high on 2.1.353): a turn's effort is the `perTurnEffort` of the rows the writer gives the response that
// answered it, the new turn's the session's last, which the launcher passes as `--effort` off the written file (the
// profile's where the session has none); the control goes on the system message after a user message whose effort
// differs from the one before, a system message with no content inserted where none follows, the first message's
// always; the body's own control follows the session's effort too. The written file is the control: the launcher
// reads it, so the derive's effort and the file's last must agree, a fresh response (the exemplar's rows) and an
// unanswered prompt (no response row) included.
function bodyControlOf(request: Request): JsonValue | undefined {
  return (anthropic.render(request) as JsonObject).output_config;
}

function bodyEffortOf(request: Request): JsonValue | undefined {
  const control = bodyControlOf(request);

  return isJsonObject(control) ? control.effort : undefined;
}

// The `perTurnEffort` the launcher reads off the session as `profile` writes `document` under `home`.
async function writtenEffort(
  document: SessionDocument,
  profile: Profile,
  home: string,
): Promise<string | undefined> {
  const written = await writeChecked(document, profile, {
    home,
    osHome: home,
    workspace: WORKSPACE,
    tree: WORKSPACE,
  });

  return lastPerTurnEffort(await rowsOf<StoreRow>(written.paths[0] ?? ""));
}

// `document` with every retained record's entries reversed, so a record's array order no longer agrees with its
// rows' file order: what a reader of another make could hand the derive.
function withReversedEntries(document: SessionDocument): SessionDocument {
  const steps = document.trajectory.trajectories[0]?.steps ?? [];

  return withSteps(
    document,
    steps.map((step) =>
      isJsonObject(step.extensions?.[VERBATIM_EXTENSION_NAMESPACE])
        ? updateInUnsafe(
            step,
            ["extensions", VERBATIM_EXTENSION_NAMESPACE, "record", "entries"],
            (entries: readonly unknown[]) => [...entries].reverse(),
          )
        : step,
    ),
  );
}

// `document` with `steps` appended to its first trajectory.
function appended(document: SessionDocument, steps: readonly Step[]): SessionDocument {
  return withSteps(document, [...(document.trajectory.trajectories[0]?.steps ?? []), ...steps]);
}

test("the per-turn control takes each turn's perTurnEffort as the writer's rows carry it: a control where a turn's differs, inserted empty where none follows, the written file's last on the new turn and the body", async () => {
  await withScratch(async (scratch) => {
    const { placement, fixturePlacement } = placementsUnder(scratch);
    const fixture = profile();
    const atMedium: Profile = {
      ...systemTurnsProfile([...CONTEXT_PIECES, PIECES.budget, PIECES.date], CONTROL),
      exemplars: {
        ...fixture.exemplars,
        assistant: { ...fixture.exemplars.assistant, perTurnEffort: "medium" },
      },
    };
    const turn = { type: "user", text: "Next." } as const;
    const controlsSet = (request: Request): (JsonValue | undefined)[] =>
      controlsOf(request).filter((control) => control !== undefined);

    // The first turn's responses at medium, the second's at xhigh: medium at the first system message, a
    // content-less system message after the second prompt with xhigh, nothing on the new turn at xhigh.
    const efforts = ["medium", "medium", "xhigh", "xhigh", "xhigh", "xhigh"];
    const stored = async (home: string, at?: readonly string[]) =>
      readSession(await beforeCompaction(join(scratch, home), at));
    const written = (document: SessionDocument, name: string) =>
      writtenEffort(document, atMedium, join(scratch, name));
    const twoTurns = await stored("a", efforts);
    const two = deriveRequest(twoTurns, atMedium, turn, fixturePlacement, {});
    expect(controlsOf(two)[1]).toEqual(CONTROL);
    expect(controlsSet(two)).toEqual([CONTROL, { effort: "xhigh" }]);
    const messages = wireMessagesOf(two);
    const inserted = messages.findIndex(
      (message) => Array.isArray(message.content) && message.content.length === 0,
    );
    expect(messages[inserted]?.output_config).toEqual({ effort: "xhigh" });
    expect(messages[inserted - 1]?.role).toBe("user");
    expect(bodyEffortOf(two)).toBe("xhigh");
    expect(await written(twoTurns, "written-a")).toBe("xhigh");

    // A fresh answered exchange after rows at xhigh: its rows are the exemplar's, so a control at medium after its
    // prompt, the new turn and the body at medium, as the written file's last row says.
    const atXhigh = await stored("b", Array(6).fill("xhigh"));
    const fresh = appended(atXhigh, [userStep("Thanks."), agentStep("Welcome.")]);
    const answered = deriveRequest(fresh, atMedium, turn, fixturePlacement, {});
    expect(controlsSet(answered)).toEqual([{ effort: "xhigh" }, CONTROL]);
    expect(bodyEffortOf(answered)).toBe("medium");
    expect(await written(fresh, "written-b")).toBe("medium");

    // A response whose two rows carry high (the first in the file) then xhigh, read by a reader that lists its
    // record's entries last row first, with no later response carrying the field: the writer restores the rows
    // in file order, so the session's effort is xhigh, the derive's and the file's alike.
    type Indexed = StoreRow & { message?: { id?: string }; apiBlockIndex?: number };
    const perRow = await rowsOf<Indexed>(FULL_SESSION);
    const twoRows = perRow.filter((row) => row.type === "assistant").map((row) => row.message?.id);
    const second = [...new Set(twoRows)][1];
    const reversedPath = await beforeCompaction(join(scratch, "d"));
    const reversedRows = await rowsOf<Indexed>(reversedPath);
    await writeRows(
      reversedPath,
      reversedRows.map((row) =>
        row.type === "assistant" && row.message?.id === second
          ? { ...row, perTurnEffort: row.apiBlockIndex === 0 ? "high" : "xhigh" }
          : row,
      ),
    );
    const reversedDocument = withReversedEntries(await readSession(reversedPath));
    const reversedRequest = deriveRequest(reversedDocument, atMedium, turn, fixturePlacement, {});
    expect(bodyEffortOf(reversedRequest)).toBe("xhigh");
    expect(controlsSet(reversedRequest)).toEqual([{ effort: "xhigh" }]);
    expect(await written(reversedDocument, "written-d")).toBe("xhigh");

    // The same reversed record with a text block appended to the response whose call a result answers: the rows
    // are rendered anew from the first file row, so they keep their place before the result and the written
    // session reads back, its effort the derive's.
    const firstResponse = reversedDocument.trajectory.trajectories[0]?.steps.findIndex(
      (step) => step.source === "agent",
    );
    const also: ContentPart = { type: "text", text: "Also." };
    const grown = updateInUnsafe(
      reversedDocument,
      ["trajectory", "trajectories", 0, "steps", firstResponse ?? -1, "content"],
      (content: readonly ContentPart[] = []) => [...content, also],
    );
    const grownRequest = deriveRequest(grown, atMedium, turn, fixturePlacement, {});
    expect(bodyEffortOf(grownRequest)).toBe((await written(grown, "written-e")) ?? "");

    // An unanswered prompt after rows at xhigh writes no response row: the session stays at xhigh, the harness's
    // own answer carries no effort of its own, and the body says xhigh, as the file does.
    const pending = appended(atXhigh, [userStep("Thanks.")]);
    const unanswered = deriveRequest(pending, atMedium, turn, fixturePlacement, {});
    expect(controlsSet(unanswered)).toEqual([{ effort: "xhigh" }]);
    expect(bodyEffortOf(unanswered)).toBe("xhigh");
    expect(await written(pending, "written-c")).toBe("xhigh");

    // A document with no rows of its own: every response is written from the exemplar, so the first message's
    // control alone goes out (as the 5-5 builds measured) and the body is at the exemplar's effort.
    const bare = deriveRequest(conversation(1), atMedium, turn, placement, {});
    expect(controlsSet(bare)).toEqual([CONTROL]);
    expect(bodyEffortOf(bare)).toBe("medium");
  });
});

// Every request of a session in auto mode carries `safeguards` while the server review is on, which the derive
// does not compose (GAPS `auto-mode-request`), so the rows that record the mode refuse the derive by name: a user
// row's `permissionMode`, or the auto-mode note row with its `bypass` flag off (GAPS `permission-mode`); the live
// path stays.
test("a session whose rows record auto mode is refused naming safeguards, by a user row's permissionMode or an auto_mode row with bypass false; the same session under bypass derives", async () => {
  await withScratch(async (scratch) => {
    const { placement, fixturePlacement } = placementsUnder(scratch);
    const turn = { type: "user", text: "Next." } as const;
    const dir = join(scratch, "projects", projectSlug(WORKSPACE));
    cpSync(dirname(FULL_SESSION), dir, { recursive: true });
    const path = join(dir, `${SESSION_ID}.jsonl`);
    const derived = async () => derive(await readSession(path), turn, fixturePlacement);
    const rows = await rowsOf<StoreRow & { permissionMode?: string }>(FULL_SESSION);
    const withMode = (mode: string): StoreRow[] =>
      rows.map((row) =>
        row.permissionMode === undefined ? row : { ...row, permissionMode: mode },
      );

    await writeRows(path, withMode("auto"));
    await expect(derived()).rejects.toThrow(/safeguards/);
    await writeRows(path, withMode("bypassPermissions"));
    await expect(derived()).resolves.toBeDefined();

    // The mode on a tool result's user row alone, which the reader retains on the result's action, refuses too.
    const isResult = (row: StoreRow): boolean => {
      const content = (row.message as { content?: unknown } | undefined)?.content;

      return Array.isArray(content) && content.some((block) => block?.type === "tool_result");
    };
    const result = withMode("bypassPermissions").findIndex(
      (row) => row.type === "user" && isResult(row),
    );
    expect(result).toBeGreaterThan(-1);
    await writeRows(
      path,
      withMode("bypassPermissions").map((row, at) =>
        at === result ? { ...row, permissionMode: "auto" } : row,
      ),
    );
    await expect(derived()).rejects.toThrow(/safeguards/);

    const noted = (bypass: boolean): SessionDocument =>
      suiteDocument("note-doc", [
        userStep("Read it."),
        attachmentStep("a1", { type: "auto_mode", bypass }, PIECES.autoMode, "system"),
        agentStep("Done."),
      ]);
    expect(() => derive(noted(false), turn, placement)).toThrow(/safeguards/);
    expect(() => derive(noted(true), turn, placement)).not.toThrow();
  });
});

// The settings tests share one placement: a config directory and a workspace under the scratch, the three settings
// files the derive reads, a profile with a controlled system turn and an Agent tool (the fixture's tools carry none,
// so one with the `effort` parameter joins them), and the full fixture session at xhigh for the stored-rows cases.
// The lab's skills piece: the fixture's bundled entry and the one the workflows switch hides with its tool.
const LAB_SKILLS = `${PIECES.skills}\n- workflow-authoring: Reference for writing a Workflow tool script.`;

interface SettingsLab {
  readonly placement: Placement;
  readonly fixturePlacement: Placement;
  readonly files: {
    readonly user: string;
    readonly project: string;
    readonly local: string;
    readonly fixtureUser: string;
  };
  readonly set: (file: string, settings: JsonObject | undefined) => void;
  readonly env: (variables: Record<string, string>) => JsonObject;
  readonly at: (document: SessionDocument, where?: Placement) => Request;
  readonly controls: (request: Request) => JsonValue[];
  readonly toolNames: (request: Request) => string[];
  readonly agentParameters: (request: Request) => string[];
  readonly listing: (request: Request) => string;
  readonly listed: (request: Request) => string | undefined;
  readonly heading: string;
  readonly stored: () => SessionDocument;
  readonly profile: Profile;
}

async function settingsLab(scratch: string): Promise<SettingsLab> {
  const { placement, files, set } = settingsPlacement(scratch);
  const agentTool: JsonObject = {
    name: "Agent",
    description: "Launch a new agent.",
    input_schema: {
      type: "object",
      properties: { prompt: { type: "string" }, effort: { type: "string" } },
      required: ["prompt"],
    },
  };
  const workflowTool: JsonObject = {
    name: "Workflow",
    description: "Execute a workflow script.",
    input_schema: { type: "object", properties: { script: { type: "string" } } },
  };
  const base = systemTurnsProfile(
    [...CONTEXT_PIECES.map((piece) => (piece === PIECES.skills ? LAB_SKILLS : piece)), PIECES.date],
    CONTROL,
    COMPACT_CONTROL,
  );
  const controlled: Profile = {
    ...base,
    request: {
      ...base.request,
      turn: {
        ...base.request.turn,
        body: {
          ...base.request.turn.body,
          tools: [...(base.request.turn.body.tools as JsonObject[]), agentTool, workflowTool],
        },
      },
    },
  };
  const turn = { type: "user", text: "Next." } as const;
  const dir = join(scratch, "projects", projectSlug(WORKSPACE));
  cpSync(dirname(FULL_SESSION), dir, { recursive: true });
  const path = join(dir, `${SESSION_ID}.jsonl`);
  await writeRows(
    path,
    (await rowsOf<StoreRow>(FULL_SESSION)).map((row) =>
      row.type === "assistant" ? { ...row, perTurnEffort: "xhigh" } : row,
    ),
  );
  const stored = await readSession(path);
  const [heading] = PIECES.deferred.split("\n");

  return {
    placement,
    fixturePlacement: { ...placement, home: scratch, workspace: WORKSPACE, tree: FULL_TREE },
    files: { ...files, fixtureUser: join(scratch, "settings.json") },
    set,
    env: (variables) => ({ env: variables }),
    at: (document, where = placement) => deriveRequest(document, controlled, turn, where, {}),
    controls: (request) =>
      controlsOf(request).filter((control): control is JsonValue => control !== undefined),
    toolNames: (request) =>
      (anthropic.render(request).tools as JsonObject[]).map((tool) => String(tool.name)),
    agentParameters: (request) => {
      const agent = (anthropic.render(request).tools as JsonObject[]).find(
        (tool) => tool.name === "Agent",
      );

      const schema = (agent?.input_schema ?? {}) as JsonObject;

      return Object.keys((schema.properties ?? {}) as JsonObject);
    },
    listing: (request) => texts(request.messages?.at(-1))[0] ?? "",
    // The names under the deferred heading, up to the next piece.
    listed: (request) =>
      (texts(request.messages?.at(-1))[0] ?? "").split(`${heading}\n`)[1]?.split("\n\n")[0],
    heading: heading ?? "",
    stored: () => stored,
    profile: controlled,
  };
}

// Measured in a user file at an opening (GAPS `settings-files`): the two strings replaced the reminder's commit and
// PR lines, one empty string dropped its heading pair, both empty dropped the block, the seam newline then on the
// block before it. On a turn after the opening the harness sent the reminder again with the strings, the stored row
// holding the model's own lines, and both empty its withdrawal over such a row (GAPS `listings`); a compaction's
// request carries no reminder of the turn's. A reminder without a heading is unmeasured.
test("the attribution strings replace the reminder's two lines at an opening, an empty one drops its pair, both empty drop the block; a later turn announces them where its row holds other lines, both empty the withdrawal over a row; a headless reminder refuses", async () => {
  const foreign = foreignDocument();
  await withScratch(async (scratch) => {
    const lab = await settingsLab(scratch);
    const { files, set, at, placement } = lab;
    writeFileSync(join(placement.tree, "CLAUDE.md"), "# Probe\n");
    // The turn's message, before the system turn: the harness opens the session at the new turn.
    const opening = (request: Request): string[] => texts(request.messages?.at(-2));
    const [instructions = "", control, text] = opening(at(foreign));
    expect(instructions).toStartWith("<system-reminder>\nCodebase and user instructions");
    // The fixture profile's reminder, its five lines read back out of the wrapper and the seam newline.
    const reminder = attributionAgain(PROFILE_ATTRIBUTION_LINES.commit);
    expect(control).toBe(reminder);
    expect(text).toBe("Next.");
    const lines = reminder
      .slice("<system-reminder>\n".length, -"\n</system-reminder>\n".length)
      .split("\n");
    const [opener = "", commitHeading = "", , prHeading = ""] = lines;

    set(files.user, { attribution: { commit: "Probe trailer", pr: "Probe footer" } });
    expect(opening(at(foreign))).toEqual([
      instructions,
      `${wrapped(lines.with(2, "Probe trailer").with(4, "Probe footer").join("\n"))}\n`,
      "Next.",
    ]);
    set(files.user, { attribution: { commit: "", pr: "Probe footer" } });
    expect(opening(at(foreign))[1]).toBe(
      `${wrapped([opener, prHeading, "Probe footer"].join("\n"))}\n`,
    );
    set(files.user, { attribution: { commit: "Probe trailer", pr: "" } });
    expect(opening(at(foreign))[1]).toBe(
      `${wrapped([opener, commitHeading, "Probe trailer"].join("\n"))}\n`,
    );
    set(files.user, { attribution: { commit: "", pr: "" } });
    expect(opening(at(foreign))).toEqual([`${instructions}\n`, "Next."]);
    // A commit string that reads like the PR heading is a line, never the heading: the PR pair still goes.
    set(files.user, { attribution: { commit: prHeading, pr: "" } });
    expect(opening(at(foreign))[1]).toBe(
      `${wrapped([opener, commitHeading, prHeading].join("\n"))}\n`,
    );

    // The reminder without its PR heading: the strings have no line to replace.
    const headless = updateInUnsafe(
      lab.profile,
      ["request", "turn", "body", "messages", 0, "content", 2, "text"],
      (text: string) => text.replace(`${prHeading}\n`, ""),
    ) as Profile;
    set(files.user, { attribution: { commit: "Probe trailer", pr: "Probe footer" } });
    expect(() =>
      deriveRequest(foreign, headless, { type: "user", text: "Next." }, placement, {}),
    ).toThrow(`carries no ${JSON.stringify(prHeading)} line`);

    // The stored fixture ends in the harness's own compaction, so its next turn reopens; the session before that
    // boundary continues. A continuing session with no attribution row, or one holding the model's own lines in
    // the harness's shape, gets the reminder with the strings again; one whose row holds the strings themselves
    // gets none, the strings held against the row as given (a multiline string whole, one reading like the PR
    // heading as a line, an empty one as empty); both empty draw the withdrawal over a row and nothing without one.
    set(files.user, undefined);
    const strings = (commit: string, pr: string): void =>
      set(files.fixtureUser, { attribution: { commit, pr } });
    const continuing = await readSession(await beforeCompaction(scratch));
    const turnOf = (document: SessionDocument): string[] =>
      texts(at(document, lab.fixturePlacement).messages?.at(-2));
    const reminderOf = (...kept: string[]): string => `${wrapped(kept.join("\n"))}\n`;
    const withStrings = reminderOf(
      opener,
      commitHeading,
      "Probe trailer",
      prHeading,
      "Probe footer",
    );
    const stored = (row: JsonObject): SessionDocument =>
      withRows(continuing, [
        { type: "remote_session_change", url: null, ...ATTRIBUTION_ROW_FIELDS, ...row },
      ]);
    strings("Probe trailer", "Probe footer");
    expect(turnOf(continuing)).toEqual([withStrings, "Next."]);
    expect(turnOf(stored(PROFILE_ATTRIBUTION_LINES))).toEqual([withStrings, "Next."]);
    expect(turnOf(stored({ commit: "Probe trailer", pr: "Probe footer" }))).toEqual(["Next."]);
    strings("", "Probe footer");
    expect(turnOf(stored(PROFILE_ATTRIBUTION_LINES))).toEqual([
      reminderOf(opener, prHeading, "Probe footer"),
      "Next.",
    ]);
    expect(turnOf(stored({ commit: "", pr: "Probe footer" }))).toEqual(["Next."]);
    strings("Probe trailer\nsecond line", "Probe footer");
    expect(turnOf(stored({ commit: "Probe trailer\nsecond line", pr: "Probe footer" }))).toEqual([
      "Next.",
    ]);
    expect(turnOf(stored({ commit: "Probe trailer", pr: "Probe footer" }))).toEqual([
      reminderOf(opener, commitHeading, "Probe trailer\nsecond line", prHeading, "Probe footer"),
      "Next.",
    ]);
    strings(prHeading, "");
    expect(turnOf(stored({ commit: prHeading, pr: "" }))).toEqual(["Next."]);
    // The reopening: the fixture's compacted session with the harness's attribution row before the boundary.
    strings("Probe trailer", "Probe footer");
    const compacted = withRowsBeforeCompaction(lab.stored(), [ATTRIBUTION_ATTACHMENT]);
    expect(texts(at(compacted, lab.fixturePlacement).messages?.at(-2))).toContainEqual(withStrings);
    const compaction = (document: SessionDocument): Request =>
      deriveRequest(document, lab.profile, { type: "compact" }, lab.fixturePlacement, {});
    for (const document of [continuing, foreign]) {
      expect(JSON.stringify(compaction(document))).not.toContain("Probe trailer");
    }
    // Both empty: the harness withdraws its earlier guidance over a row, in these words (two fenced resumes at
    // 2.1.353), and sends nothing where no row stands or where it reopens the session.
    strings("", "");
    expect(turnOf(stored(PROFILE_ATTRIBUTION_LINES))).toEqual([
      `${wrapped("From here on, do not add attribution lines to git commit messages or pull request descriptions (this replaces Claude Code's own earlier attribution guidance, such as a previous copy of this reminder, and applies even if a CLAUDE.md or memory rule asks for attribution lines).")}\n`,
      "Next.",
    ]);
    expect(turnOf(continuing)).toEqual(["Next."]);
    expect(JSON.stringify(at(compacted, lab.fixturePlacement))).not.toContain("attribution");
  });
});

// Measured in a user file (GAPS `settings-files`): at an opening workflows off took the Workflow tool out of the tools
// and the workflow-authoring entry out of the skills listing, on moved nothing; on the first turn after the harness's
// own compaction the tool left again, the stored listing standing; a turn and a compaction on a session the harness
// continues kept it, a listing announced on such a turn losing the entry all the same. A compaction on a session it
// opens made no model call, one on a session it reopens and a profile listing the tool among the deferred tools are
// unmeasured: all three refuse by file.
test("enableWorkflows false takes the Workflow tool out at an opening and a reopening and its skill out of every listing sent, a continued session keeping the tool; an opened or reopened session's compaction and a deferred Workflow refuse", async () => {
  const foreign = foreignDocument();
  await withScratch(async (scratch) => {
    const lab = await settingsLab(scratch);
    const { files, set, at, heading } = lab;
    const control = at(foreign);
    expect(lab.toolNames(control)).toContain("Workflow");
    expect(lab.listing(control)).toContain(LAB_SKILLS);

    set(files.user, { enableWorkflows: false });
    const off = at(foreign);
    expect(lab.toolNames(off)).toEqual(
      lab.toolNames(control).filter((name) => name !== "Workflow"),
    );
    expect(lab.listing(off)).toContain(`${PIECES.skills}\n\n`);
    expect(lab.listing(off)).not.toContain("workflow-authoring");
    set(files.user, { enableWorkflows: true });
    expect(anthropic.render(at(foreign))).toEqual(anthropic.render(control));

    // The stored fixture ends in the harness's own compaction, so its next turn reopens; the session before that
    // boundary continues. Under another model string than the stored requests name, the clone's tools stand in
    // place of the stored shape's, so Workflow is among them, the compaction body given the turn body's tools.
    set(files.user, undefined);
    set(files.fixtureUser, { enableWorkflows: false });
    const continuing = await readSession(await beforeCompaction(scratch));
    const { turn: turnRequest, compact: compactRequest } = lab.profile.request;
    const switched: Profile = {
      ...lab.profile,
      request: {
        turn: { ...turnRequest, body: { ...turnRequest.body, model: "other-model" } },
        compact:
          compactRequest === null
            ? null
            : {
                ...compactRequest,
                body: {
                  ...compactRequest.body,
                  model: "other-model",
                  tools: turnRequest.body.tools ?? [],
                },
              },
      },
    };
    const under = (document: SessionDocument, turn: Turn): string[] =>
      lab.toolNames(deriveRequest(document, switched, turn, lab.fixturePlacement, {}));
    expect(under(continuing, { type: "user", text: "Next." })).toContain("Workflow");
    expect(under(continuing, { type: "compact" })).toContain("Workflow");
    expect(under(lab.stored(), { type: "user", text: "Next." })).not.toContain("Workflow");
    // A continued session with no skill_listing row announces the listing again, the entry gone from it while
    // the tool stays (measured in the fence, the harness's own session with that row removed).
    const announced = deriveRequest(
      continuing,
      switched,
      { type: "user", text: "Next." },
      lab.fixturePlacement,
      {},
    );
    expect(lab.listing(announced)).toContain(PIECES.skills);
    expect(lab.listing(announced)).not.toContain("workflow-authoring");
    for (const document of [foreign, lab.stored()]) {
      expect(() => under(document, { type: "compact" })).toThrow(
        /enableWorkflows, unmeasured on a compaction's request for a session the harness opens or reopens/,
      );
    }

    // A profile listing the tool among the deferred tools: its removal there is unmeasured.
    const deferred = systemTurnsProfile(
      [PIECES.environment, `${heading}\nWebFetch\nWorkflow`, PIECES.date],
      CONTROL,
    );
    set(files.user, { enableWorkflows: false });
    expect(() =>
      deriveRequest(foreign, deferred, { type: "user", text: "Next." }, lab.placement, {}),
    ).toThrow(/listing the Workflow tool among the deferred tools/);
  });
});

// Measured under claude-fable-5-1 (GAPS `settings-files`): the variable moved the body's control and the new turn's
// over rows at xhigh and took the Agent tool's `effort` parameter away, a later file's variable won.
test("the env effort variable sets the body's control and the new turn's over the session's own, takes the Agent tool's effort parameter, and the later file wins, user, project, local", async () => {
  const foreign = foreignDocument();
  await withScratch(async (scratch) => {
    const lab = await settingsLab(scratch);
    const { files, set, env, at } = lab;
    const unset = bodyEffortOf(at(foreign));
    expect(unset).not.toBe("low");
    expect(lab.agentParameters(at(foreign))).toContain("effort");

    set(files.user, env({ CLAUDE_CODE_EFFORT_LEVEL: "low" }));
    const opening = at(foreign);
    expect(bodyEffortOf(opening)).toBe("low");
    expect(lab.controls(opening)).toEqual([{ effort: "low" }]);
    expect(lab.agentParameters(opening)).not.toContain("effort");

    expect(bodyEffortOf(at(lab.stored(), lab.fixturePlacement))).toBe("xhigh");
    set(files.fixtureUser, env({ CLAUDE_CODE_EFFORT_LEVEL: "low" }));
    const overridden = at(lab.stored(), lab.fixturePlacement);
    expect(bodyEffortOf(overridden)).toBe("low");
    expect(lab.controls(overridden)).toEqual([{ effort: "xhigh" }, { effort: "low" }]);

    set(files.project, env({ CLAUDE_CODE_EFFORT_LEVEL: "xhigh" }));
    expect(bodyEffortOf(at(foreign))).toBe("xhigh");
    set(files.local, env({ CLAUDE_CODE_EFFORT_LEVEL: "medium" }));
    expect(bodyEffortOf(at(foreign))).toBe("medium");

    set(files.local, env({ CLAUDE_CODE_EFFORT_LEVEL: "auto" }));
    expect(() => at(foreign)).toThrow(files.local);
    set(files.local, env({ CLAUDE_CODE_EFFORT_LEVEL: "max" }));
    expect(() => at(foreign)).toThrow(files.local);
  });
});

// Measured: a cap of low alone drew low on the body and the control, and low beside a variable of high drew low;
// the cases no capture measured refuse by file.
test("maxEffortLevel caps the variable and the default, clamps max, leaves a lower variable, and is no cap at max; a second file's cap, a stored turn above it, and a cap under modelSettings refuse", async () => {
  const foreign = foreignDocument();
  await withScratch(async (scratch) => {
    const lab = await settingsLab(scratch);
    const { files, set, env, at } = lab;
    const unset = bodyEffortOf(at(foreign));

    set(files.user, { maxEffortLevel: "low" });
    expect(bodyEffortOf(at(foreign))).toBe("low");
    expect(lab.controls(at(foreign))).toEqual([{ effort: "low" }]);
    set(files.user, { maxEffortLevel: "low", ...env({ CLAUDE_CODE_EFFORT_LEVEL: "high" }) });
    expect(bodyEffortOf(at(foreign))).toBe("low");
    set(files.user, { maxEffortLevel: "medium", ...env({ CLAUDE_CODE_EFFORT_LEVEL: "max" }) });
    expect(bodyEffortOf(at(foreign))).toBe("medium");
    set(files.user, { maxEffortLevel: "xhigh", ...env({ CLAUDE_CODE_EFFORT_LEVEL: "low" }) });
    expect(bodyEffortOf(at(foreign))).toBe("low");
    set(files.user, { maxEffortLevel: "max" });
    expect(bodyEffortOf(at(foreign))).toBe(unset);

    set(files.user, { maxEffortLevel: "low" });
    set(files.project, { maxEffortLevel: "medium" });
    expect(() => at(foreign)).toThrow(files.project);
    set(files.project, undefined);
    set(files.user, { modelSettings: { "claude-fable-5-1": { maxEffortLevel: "low" } } });
    expect(() => at(foreign)).toThrow(/modelSettings/);
    set(files.fixtureUser, { maxEffortLevel: "low" });
    expect(() => at(lab.stored(), lab.fixturePlacement)).toThrow(/xhigh/);
  });
});

// The betas switch loads the deferred tools' schemas inline, which no profile keeps (measured), so it refuses by
// the file a live run lays from the config directory into the sandbox's; `0` leaves the request as it was.
test("the betas switch refuses naming the user settings file, the one the live placement lays under the sandbox home; off, it leaves the request as it was", async () => {
  const foreign = foreignDocument();
  await withScratch(async (scratch) => {
    const lab = await settingsLab(scratch);
    const { files, set, env, at, placement } = lab;
    const control = anthropic.render(at(foreign));

    set(files.user, env({ CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS: "true" }));
    expect(() => at(foreign)).toThrow(files.user);
    const laid = (await placementLayout(harness, placement))({
      ...placement,
      home: join(scratch, "sandbox"),
    });
    expect(laid).toContainEqual(
      expect.objectContaining({
        kind: "file",
        root: "home",
        path: "settings.json",
        bytes: Buffer.from(JSON.stringify(env({ CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS: "true" }))),
      }),
    );
    set(files.user, env({ CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS: "0" }));
    expect(anthropic.render(at(foreign))).toEqual(control);
  });
});

// Measured under claude-fable-5-1, whose listing names no Task tool, at an opening: the todo switch listed the four
// in name order, TodoWrite alone beside the tasks variable off, nothing for the tasks variable alone; the reminder's
// text, a listing already naming the family, and the switch on a later turn or a compaction (whether the stored
// listing gains the tools) are unmeasured and refuse.
test("the todo switch lists the four Task tools in name order, or TodoWrite beside the tasks variable off, at an opening; a due reminder, a listing already naming the family, a later turn, and a compaction refuse by file", async () => {
  const foreign = foreignDocument();
  await withScratch(async (scratch) => {
    const lab = await settingsLab(scratch);
    const { files, set, env, at, heading } = lab;

    set(files.user, env({ CLAUDE_CODE_ENABLE_TODO_TOOLS: "1" }));
    expect(lab.listing(at(foreign))).toContain(
      `${heading}\nTaskCreate\nTaskGet\nTaskList\nTaskUpdate\nWebFetch`,
    );
    expect(() => at(conversation(9))).toThrow(/task reminder/);
    set(files.fixtureUser, env({ CLAUDE_CODE_ENABLE_TODO_TOOLS: "1" }));
    expect(() => at(lab.stored(), lab.fixturePlacement)).toThrow(/stored listing gains the tools/);
    expect(() =>
      deriveRequest(foreign, lab.profile, { type: "compact" }, lab.fixturePlacement, {}),
    ).toThrow(/on a compaction/);
    set(files.fixtureUser, undefined);
    set(files.user, env({ CLAUDE_CODE_ENABLE_TODO_TOOLS: "1", CLAUDE_CODE_ENABLE_TASKS: "0" }));
    expect(lab.listing(at(foreign))).toContain(`${heading}\nTodoWrite\nWebFetch`);
    set(files.user, env({ CLAUDE_CODE_ENABLE_TASKS: "0" }));
    expect(lab.listing(at(foreign))).toContain(`${heading}\nWebFetch\n`);
    set(files.user, undefined);
    expect(() => at(conversation(9))).not.toThrow();

    // A profile whose listing already names the family: the tasks variable off refuses.
    const listed = systemTurnsProfile(
      [PIECES.environment, `${heading}\nTaskCreate\nTaskUpdate\nWebFetch`, PIECES.date],
      CONTROL,
    );
    set(files.user, env({ CLAUDE_CODE_ENABLE_TASKS: "0" }));
    expect(() =>
      deriveRequest(foreign, listed, { type: "user", text: "Next." }, lab.placement, {}),
    ).toThrow(files.user);
  });
});

// Measured: a bare deny rule removed an inline tool from the tools (Read, which also took the CLAUDE.md reminder with
// it, so that one refuses) and a deferred one from the listing (WebFetch), a command-specific pattern removed nothing;
// the whole-tool forms, a denied ToolSearch (the MCP page: it loads the MCP tools upfront), a denied EndConversation
// (the permissions page: exempt while another tool remains), a later turn, the compaction's request on one, an
// effort setting on a compaction, and an emptied listing are unmeasured and refuse by file.
test("a bare deny rule removes its tool from the tools and the listing, a command pattern leaves it; whole-tool forms, Read, ToolSearch, EndConversation, a later turn, a compaction, and an emptied listing refuse", async () => {
  const foreign = foreignDocument();
  await withScratch(async (scratch) => {
    const lab = await settingsLab(scratch);
    const { files, set, env, at } = lab;
    const control = at(foreign);
    expect(lab.toolNames(control)).toContain("Bash");
    expect(lab.listed(control)).toBe("WebFetch\nWebSearch");

    set(files.project, { permissions: { deny: ["WebFetch", "Bash", "Bash(rm -rf *)"] } });
    const denied = at(foreign);
    expect(lab.toolNames(denied)).toEqual(lab.toolNames(control).filter((name) => name !== "Bash"));
    expect(lab.listed(denied)).toBe("WebSearch");

    for (const rule of ["Bash(*)", "Web*"]) {
      set(files.project, { permissions: { deny: [rule] } });
      expect(() => at(foreign)).toThrow(files.project);
    }
    set(files.project, { permissions: { deny: ["Read"] } });
    expect(() => at(foreign)).toThrow(/Read, which took the instruction reminder/);
    set(files.project, { permissions: { deny: ["ToolSearch"] } });
    expect(() => at(foreign)).toThrow(/ToolSearch, whose removal loads the MCP tools upfront/);
    set(files.project, { permissions: { deny: ["EndConversation"] } });
    expect(() => at(foreign)).toThrow(/EndConversation, whose deny the permissions page exempts/);
    set(files.project, undefined);
    set(files.fixtureUser, { permissions: { deny: ["WebFetch"] } });
    expect(() => at(lab.stored(), lab.fixturePlacement)).toThrow(files.fixtureUser);
    for (const document of [lab.stored(), foreign]) {
      expect(() =>
        deriveRequest(document, lab.profile, { type: "compact" }, lab.fixturePlacement, {}),
      ).toThrow(files.fixtureUser);
    }

    // Unmeasured too: the effort variable or its cap on a compaction's request, and rules that remove every deferred
    // tool, judged after the task switch adds its tools (the profile's two denied leave the four, while a rule naming
    // one of the four refuses).
    for (const settings of [env({ CLAUDE_CODE_EFFORT_LEVEL: "low" }), { maxEffortLevel: "low" }]) {
      set(files.fixtureUser, settings);
      expect(() =>
        deriveRequest(foreign, lab.profile, { type: "compact" }, lab.fixturePlacement, {}),
      ).toThrow(/unmeasured on a compaction's request/);
    }
    set(files.fixtureUser, undefined);
    set(files.project, { permissions: { deny: ["WebSearch", "WebFetch"] } });
    expect(() => at(foreign)).toThrow(/remove every deferred tool/);
    set(files.project, { permissions: { deny: ["WebSearch"] } });
    expect(lab.listed(at(foreign))).toBe("WebFetch");
    set(files.user, env({ CLAUDE_CODE_ENABLE_TODO_TOOLS: "1" }));
    set(files.project, { permissions: { deny: ["WebSearch", "WebFetch"] } });
    expect(lab.listed(at(foreign))).toBe("TaskCreate\nTaskGet\nTaskList\nTaskUpdate");
    set(files.project, { permissions: { deny: ["TaskCreate"] } });
    expect(() => at(foreign)).toThrow(/a tool the task switch adds/);
  });
});

// The launcher passes a resume the last `perTurnEffort` of the written file, whatever row carries it, so the derive
// reads the rows the writer would write, the rows off the chain included: a trailing branch's later effort is the
// session's, not the chain's last.
test("the session's effort follows the written file's last perTurnEffort, a row off the chain included, as the launcher reads it", async () => {
  await withScratch(async (scratch) => {
    const { fixturePlacement } = placementsUnder(scratch);
    const fixture = profile();
    const atMedium: Profile = {
      ...systemTurnsProfile([...CONTEXT_PIECES, PIECES.budget, PIECES.date], CONTROL),
      exemplars: {
        ...fixture.exemplars,
        assistant: { ...fixture.exemplars.assistant, perTurnEffort: "medium" },
      },
    };
    const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
    const chain = (over: Record<string, unknown>): StoreRow => ({
      parentUuid: null,
      isSidechain: false,
      type: "user",
      uuid: uuid(1),
      timestamp: "2026-03-04T09:00:00.000Z",
      userType: "external",
      entrypoint: "cli",
      cwd: WORKSPACE,
      sessionId: "99999999-9999-4999-8999-999999999999",
      version: "2.1.353",
      gitBranch: "main",
      ...over,
    });
    const reply = (n: number, parent: number, id: string, text: string, effort: string): StoreRow =>
      chain({
        type: "assistant",
        uuid: uuid(n),
        parentUuid: uuid(parent),
        timestamp: `2026-03-04T09:0${n}:00.000Z`,
        apiBlockIndex: 0,
        perTurnEffort: effort,
        message: {
          id,
          type: "message",
          role: "assistant",
          model: "example-model",
          content: [{ type: "text", text }],
          stop_reason: "end_turn",
          stop_sequence: null,
          usage: { input_tokens: 1, output_tokens: 1 },
        },
      });
    const prompt = (n: number, parent: number, text: string): StoreRow =>
      chain({
        uuid: uuid(n),
        parentUuid: uuid(parent),
        timestamp: `2026-03-04T09:0${n}:00.000Z`,
        message: { role: "user", content: text },
      });
    // The fruit branch is the chain (the last-prompt row names Pear); the animal branch trails at high.
    const rows: StoreRow[] = [
      chain({ message: { role: "user", content: "Name a color." } }),
      reply(2, 1, "msg_h1", "Blue.", "medium"),
      prompt(3, 2, "Name a fruit."),
      reply(4, 3, "msg_f1", "Pear.", "low"),
      prompt(5, 2, "Name an animal."),
      reply(6, 5, "msg_a1", "Otter.", "high"),
      {
        type: "last-prompt",
        lastPrompt: "Name a fruit.",
        leafUuid: uuid(4),
        sessionId: "99999999-9999-4999-8999-999999999999",
      },
    ];
    const path = join(
      scratch,
      "forked",
      "projects",
      "-home-example-project",
      "99999999-9999-4999-8999-999999999999.jsonl",
    );
    await writeRows(path, rows);
    const document = await readSession(path);
    expect(document.trajectory.trajectories[0]?.steps.map((step) => step.source)).toEqual([
      "user",
      "agent",
      "user",
      "agent",
    ]);

    const derived = deriveRequest(
      document,
      atMedium,
      { type: "user", text: "Next." },
      fixturePlacement,
      {},
    );
    expect(bodyEffortOf(derived)).toBe("high");
    expect(await writtenEffort(document, atMedium, join(scratch, "written"))).toBe("high");
  });
});

// The turn after a max-turns stop (GAPS `max-turns-stop`), measured in the fence at 2.1.353 on hand-authored
// sessions: the harness's own `-p` run that hit its limit leaves the last tool result pending under a
// `max_turns_reached` row, and the resume joins the new turn to that result's message instead of answering it.
const AFTER_STOP_TURN = { type: "user", text: "And now?" } as const;
const NO_RESPONSE = "No response requested.";
const REREAD_OPENING =
  /^<system-reminder>\nInstruction files were re-read when this session started\./;
const ATTRIBUTION_OPENING = /^<system-reminder>\nAttribution for git commits/;

// The budget the harness persisted after the result, told from the profile's full one by its count.
const STORED_BUDGET = "<total_tokens>14990000 tokens left</total_tokens>";

// The stop row as the harness writes it when its `-p` run hits the limit with a tool result pending: the exit not
// committed, the count past the limit.
const UNCOMMITTED_STOP = {
  type: "max_turns_reached",
  maxTurns: 4,
  turnCount: 5,
  exitCommitted: false,
} as const;

// The two days a resume may fall on: the one the session's date row records (no date line), and a later one.
const RESUME_DAYS: readonly SlotValues[] = [{ date: FULL_SLOTS.date }, {}];

// A reminder row the harness rendered on the user's side with a picture beside its text.
const MIXED_NOTE = wrapped("A note with a picture.");
const MIXED_ROW: Step = {
  source: "system",
  content: [{ type: "text", text: MIXED_NOTE }, PNG_PART],
  extensions: kept({
    type: "attachment",
    uuid: "mixed-row",
    attachment: { type: "example_note" },
    renderedRole: "user",
    rendered: [
      {
        content: [
          { type: "text", text: MIXED_NOTE },
          {
            type: "image",
            source: { type: "base64", media_type: "image/png", data: PNG.toString("base64") },
          },
        ],
      },
    ],
  } as unknown as StoreRow),
};

const ATTRIBUTION_ROW = attachmentStep("attribution-row", ATTRIBUTION_ATTACHMENT);

/** Where the authored rows go: `opening` after the session's date row, `between` after the pending result. */
interface PendingRows {
  readonly opening?: readonly Step[];
  readonly between?: readonly Step[];
}

// The full fixture cut after the step whose call and result end the first turn, the authored rows at their places,
// then the harness's rows after a result at a stop: the persisted budget, and the stop row.
async function pendingDocument(
  stop: JsonObject | undefined,
  through = 7,
  { opening = [], between = [] }: PendingRows = {},
): Promise<SessionDocument> {
  const document = await readSession(FULL_SESSION);
  const steps = document.trajectory.trajectories[0]?.steps.slice(0, through) ?? [];
  const budget = attachmentStep(
    "budget-row",
    { type: "total_tokens_reminder", text: STORED_BUDGET },
    STORED_BUDGET,
    "system",
  );

  return withSteps(document, [
    ...steps.slice(0, 5),
    ...opening,
    ...steps.slice(5),
    ...between,
    budget,
    ...(stop === undefined ? [] : [attachmentStep("stop-row", stop)]),
  ]);
}

function afterStop(
  document: SessionDocument,
  profile: Profile,
  scratch: string,
  fixed: SlotValues = {},
): Request {
  const { placement } = placementsUnder(scratch);

  return deriveRequest(
    document,
    profile,
    AFTER_STOP_TURN,
    placement,
    fixtureValues(placement, fixed),
  );
}

// The content of the tool result a message opens with, where it is one bare text: the form the harness sends a
// string result in, folded or not.
function resultContent(message: Message | undefined): string | undefined {
  const [first] = message?.parts ?? [];

  return first?.type === "tool_result" ? bareText(first.parts ?? []) : undefined;
}

// The re-read notice stands because the scratch placement lacks the session's CLAUDE.md. On the recorded day no date
// line parts the notice from the attribution and the text, so the three reach the result as one message.
test("a pending tool result under an uncommitted max-turns stop takes the new turn into its message: no synthetic response, the reminder rows folded into the result, the attribution and the text as blocks, on the recorded day and a later one", async () => {
  const document = await pendingDocument(UNCOMMITTED_STOP);
  const withAttribution = await pendingDocument(UNCOMMITTED_STOP, 7, {
    opening: [ATTRIBUTION_ROW],
  });
  await withScratch((scratch) => {
    for (const day of RESUME_DAYS) {
      const later = day.date === undefined;
      const systemTurns = afterStop(
        document,
        systemTurnsProfile([...CONTEXT_PIECES, PIECES.budget, PIECES.date]),
        scratch,
        day,
      );
      expect(JSON.stringify(systemTurns.messages)).not.toContain(NO_RESPONSE);
      expect(wireRoles(systemTurns).slice(-3)).toEqual(["assistant", "user", "system"]);
      const joined = systemTurns.messages?.at(-2);
      expect(joined?.parts.map((part) => part.type)).toEqual(["tool_result", "text", "text"]);
      const content = resultContent(joined) ?? "";
      expect(content).toStartWith(
        "1\tprobe notes\n2\n\n<system-reminder>\nInstruction files were re-read",
      );
      expect(content).toEndWith("</system-reminder>");
      expect(content.split("<system-reminder>")).toHaveLength(2);
      expect(texts(joined)).toEqual([expect.stringMatching(ATTRIBUTION_OPENING), "And now?"]);
      expect(texts(joined)[0]).toEndWith("</system-reminder>\n");
      const systemTurn = texts(systemTurns.messages?.at(-1))[0] ?? "";
      expect(systemTurn).toStartWith(`${STORED_BUDGET}\n\n`);
      expect(systemTurn).toContain(PIECES.budget);
      expect(systemTurn.includes("The date has changed")).toBe(later);

      const reminders = afterStop(document, remindersProfile("claude-sonnet-4-5"), scratch, day);
      expect(JSON.stringify(reminders.messages)).not.toContain(NO_RESPONSE);
      expect(wireRoles(reminders).slice(-2)).toEqual(["assistant", "user"]);
      const folded = reminders.messages?.at(-1);
      const pieces = resultContent(folded)?.split("\n\n<system-reminder>\n") ?? [];
      expect(pieces[0]).toBe("1\tprobe notes\n2");
      expect(pieces.slice(1).map((piece) => piece.split("\n")[0])).toEqual([
        STORED_BUDGET,
        ...[...CONTEXT_PIECES, PIECES.budget].map((piece) => piece.split("\n")[0]),
        "Instruction files were re-read when this session started.",
        ...(later ? [expect.stringMatching(/^The date has changed\. Today's date is now /)] : []),
      ]);
      expect(texts(folded)).toEqual([expect.stringMatching(ATTRIBUTION_OPENING), "And now?"]);

      // With the attribution on file nothing but the notice stands between the result and the text: the notice
      // folds without the seam newline the text would have put on it, and the text follows the result (measured
      // under fable on the recorded day).
      const quiet = afterStop(
        withAttribution,
        systemTurnsProfile([...CONTEXT_PIECES, PIECES.budget, PIECES.date]),
        scratch,
        day,
      );
      const plain = quiet.messages?.at(-2);
      expect(plain?.parts.map((part) => part.type)).toEqual(["tool_result", "text"]);
      expect(resultContent(plain)).toBe(content);
      expect(texts(plain)).toEqual(["And now?"]);
    }
  });
});

// The controls: a committed stop, or none, draws the harness's own response before the turn (GAPS
// `dangling-user-turn`), the notice then a block of the turn's message; a stop after a response changes nothing;
// a reminder row with a picture after the result merges as blocks (unmeasured, kept as before) and nothing folds
// past it.
test("a committed stop, no stop, or a stop after a response: the pending result is answered as before, and a response's turn is unchanged; a reminder with a picture after the result keeps its blocks", async () => {
  const committed = await pendingDocument({ ...UNCOMMITTED_STOP, exitCommitted: true });
  const bare = await pendingDocument(undefined);
  const afterResponse = await pendingDocument(UNCOMMITTED_STOP, 8);
  const mixed = {
    ...(await pendingDocument(UNCOMMITTED_STOP, 7, { between: [MIXED_ROW] })),
    blobs: PNG_BLOBS,
  };
  const profile = systemTurnsProfile([...CONTEXT_PIECES, PIECES.budget, PIECES.date]);
  const turnBlocks = [
    expect.stringMatching(REREAD_OPENING),
    expect.stringMatching(ATTRIBUTION_OPENING),
    "And now?",
  ];
  await withScratch((scratch) => {
    for (const document of [committed, bare]) {
      const request = afterStop(document, profile, scratch);
      expect(wireRoles(request).slice(-5)).toEqual([
        "user",
        "system",
        "assistant",
        "user",
        "system",
      ]);
      expect(texts(request.messages?.at(-3))).toEqual([NO_RESPONSE]);
      expect(resultContent(request.messages?.at(-5))).toBe("1\tprobe notes\n2\t");
      expect(texts(request.messages?.at(-4))).toEqual([STORED_BUDGET]);
      expect(texts(request.messages?.at(-2))).toEqual(turnBlocks);
    }

    const answered = afterStop(afterResponse, profile, scratch);
    expect(JSON.stringify(answered.messages)).not.toContain(NO_RESPONSE);
    expect(wireRoles(answered).slice(-3)).toEqual(["assistant", "user", "system"]);
    expect(texts(answered.messages?.at(-2))).toEqual(turnBlocks);
    expect(texts(answered.messages?.at(-1))[0]).toStartWith(`${STORED_BUDGET}\n\n`);

    const pictured = afterStop(mixed, profile, scratch);
    expect(JSON.stringify(pictured.messages)).not.toContain(NO_RESPONSE);
    const joined = pictured.messages?.at(-2);
    expect(joined?.parts.map((part) => part.type)).toEqual([
      "tool_result",
      "text",
      "image",
      "text",
      "text",
      "text",
    ]);
    expect(resultContent(joined)).toBe("1\tprobe notes\n2\t");
    expect(texts(joined)).toEqual([MIXED_NOTE, ...turnBlocks]);
  });
});

// The seam newline is the one the merge put on the reminder before the text, and only that one goes with the fold:
// a reminder whose own text ends in a newline keeps it when the block after it is the turn's own (no seam between
// them) and the fold takes the reminder into the result.
test("a reminder ending in its own newline folds whole beside a prompt block: the fold takes back the seam the merge added, never the reminder's own newline", async () => {
  const document = await pendingDocument(UNCOMMITTED_STOP);
  const note = "<system-reminder>\nA note.\n</system-reminder>\n";
  const attachment = (side: TurnAttachment["side"], text: string): TurnAttachment => ({
    side,
    blocks: [textBlock(text) as Block],
    origins: [{ from: "injected", kind: "reminder" }],
  });
  const turnOf = () => ({
    kind: "user" as const,
    text: "And now?",
    attachments: [attachment("user", note), attachment("prompt", wrapped(PIECES.attribution))],
  });

  const { messages } = composeMessages(
    rootTrajectory(document.trajectory),
    document.blobs,
    "system-turns",
    "all",
    turnOf,
  );
  const joined = messages.at(-2);
  expect(joined?.content.map((block) => block.type)).toEqual(["tool_result", "text", "text"]);
  expect(joined?.content[0]?.content).toBe(`1\tprobe notes\n2\n\n${note}`);
  expect(joined?.content.slice(1).map((block) => block.text)).toEqual([
    `${wrapped(PIECES.attribution)}\n`,
    "And now?",
  ]);
});

// Measured: an MCP deny rule removed nothing from a request carrying no MCP tool. Beside one, inline or in the
// deferred listing (a profile's or a stored shape's), the pair is unmeasured, so the derive refuses by file rather
// than keeping or removing the tool.
test("an MCP deny rule passes a request carrying no MCP tool and refuses by file one that carries an MCP tool, inline or deferred", async () => {
  const foreign = foreignDocument();
  await withScratch(async (scratch) => {
    const lab = await settingsLab(scratch);
    const { files, set, at, placement } = lab;
    const control = anthropic.render(at(foreign));
    set(files.user, { permissions: { deny: ["mcp__server__tool"] } });
    expect(anthropic.render(at(foreign))).toEqual(control);

    const base = systemTurnsProfile([...CONTEXT_PIECES, PIECES.date], CONTROL, COMPACT_CONTROL);
    const mcpTool: JsonObject = {
      name: "mcp__server__tool",
      description: "A server's tool.",
      input_schema: { type: "object", properties: {} },
    };
    const withMcp: Profile = {
      ...base,
      request: {
        ...base.request,
        turn: {
          ...base.request.turn,
          body: {
            ...base.request.turn.body,
            tools: [...(base.request.turn.body.tools as JsonObject[]), mcpTool],
          },
        },
      },
    };
    const turn = { type: "user", text: "Next." } as const;
    expect(() => deriveRequest(foreign, withMcp, turn, placement, {})).toThrow(
      "an MCP rule beside a request carrying an MCP tool",
    );
    const deferredMcp = systemTurnsProfile(
      [
        ...CONTEXT_PIECES.map((piece) =>
          piece === PIECES.deferred ? `${piece}\nmcp__server__tool` : piece,
        ),
        PIECES.date,
      ],
      CONTROL,
      COMPACT_CONTROL,
    );
    expect(() => deriveRequest(foreign, deferredMcp, turn, placement, {})).toThrow(
      "an MCP rule beside a request carrying an MCP tool",
    );
    set(files.user, undefined);
    expect(() => deriveRequest(foreign, withMcp, turn, placement, {})).not.toThrow();
    expect(() => deriveRequest(foreign, deferredMcp, turn, placement, {})).not.toThrow();
  });
});

// Measured under `sonnet`: a file's sonnet target drew the target model's whole body, which no profile of the alias
// serves, so the derive refuses the pair by file under the profile's model string.
test("the derive refuses a file's alias target under a profile whose model string is that alias, and passes it under a full model id", async () => {
  const foreign = foreignDocument();
  await withScratch(async (scratch) => {
    const lab = await settingsLab(scratch);
    const { files, set, at, placement } = lab;
    set(files.user, { env: { ANTHROPIC_DEFAULT_SONNET_MODEL: "claude-sonnet-5-5" } });
    expect(() => at(foreign)).not.toThrow();

    const base = systemTurnsProfile([...CONTEXT_PIECES, PIECES.date], CONTROL, COMPACT_CONTROL);
    const aliased: Profile = { ...base, model: "sonnet" };
    const turn = { type: "user", text: "Next." } as const;
    expect(() => deriveRequest(foreign, aliased, turn, placement, {})).toThrow(
      "the alias sonnet resolves to",
    );
  });
});
