// The next-turn request's conversation: the profile's live request cloned with its slots filled and the history
// recomposed from the session's steps, the new turn placed as the harness places it. A drift in the rendered
// request here is exactly the diff `request --check` would print.
//
// The cases: the turn's place (an opening, a continuing turn, a compaction, the turn after the harness's own
// boundary); what each message names as its origin; the request index's hash of a repeated text; the billing
// header's suffix; the wire model; the histories and fills the derive refuses by name.
//
// The pieces and the per-turn control beside the conversation are pieces.test.ts, the reminders and the git status
// regenerated from the placement blocks.test.ts, what the process left unfinished unfinished.test.ts.

import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { setInUnsafe, updateInUnsafe } from "@thi.ng/paths";
import { attempt } from "es-toolkit";
import { outputFileSync } from "fs-extra/esm";
import { callerPlaced } from "../../../../src/api/request/request.ts";
import { sha256Urn } from "../../../../src/atif/document/blobs.ts";
import { rootTrajectory } from "../../../../src/atif/document/model.ts";
import { type Step, VERBATIM_EXTENSION_NAMESPACE } from "../../../../src/atif/document/records.ts";
import { harness } from "../../../../src/harnesses/claude-code/harness/harness.ts";
import type { StoreRow } from "../../../../src/harnesses/claude-code/harness/records.ts";
import { SETTINGS_FILE } from "../../../../src/harnesses/claude-code/harness/records.ts";
import { shellRule } from "../../../../src/harnesses/claude-code/launch/shell.ts";
import { memoryPath } from "../../../../src/harnesses/claude-code/request/blocks.ts";
import { deriveRequest } from "../../../../src/harnesses/claude-code/request/derive.ts";
import { sessionIdOf, sessionPath } from "../../../../src/harnesses/claude-code/session/locate.ts";
import { readSession } from "../../../../src/harnesses/claude-code/session/read.ts";
import { writeRows } from "../../../../src/harnesses/claude-code/session/write.ts";
import { messageHash } from "../../../../src/harnesses/claude-code/store/hash.ts";
import { recordOfAction } from "../../../../src/harnesses/claude-code/store/retained.ts";
import type { SessionDocument, Turn } from "../../../../src/harnesses/contract/records/records.ts";
import {
  localDate,
  type MeasuredFields,
  rendererOf,
} from "../../../../src/profile/measure/slots.ts";
import { agentStep, toolAction, userStep } from "../../../../src/profile/probe/suite/util.ts";
import {
  type LiveRequest,
  PROBE_MODEL,
  type Profile,
  type SlotValues,
} from "../../../../src/profile/store/records.ts";
import { anthropic } from "../../../../src/request/anthropic.ts";
import type { Message, Request } from "../../../../src/request/records.ts";
import { type JsonObject, mapStrings } from "../../../../src/shared/json.ts";
import { placedAt } from "../../../helpers/contract/placement.ts";
import { ownProfile } from "../../../helpers/contract/profile-reads.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { censusNotes } from "../../../helpers/profile/census.ts";
import { plantLines, plantSession } from "../../../helpers/sessions/claude_code.ts";
import { keysTo, planted, without } from "../../census/record-contract.ts";
import {
  AFTER_COMPACTION_SESSION,
  AGENTS_ATTACHMENT,
  ATTRIBUTION_ATTACHMENT,
  answeredForeign,
  attachmentStep,
  beforeCompaction,
  COMPACT_CONTROL,
  COMPACTION_PROMPT,
  COMPACTION_PROMPT_AFTER_SUMMARY,
  COMPACTION_PROMPT_AFTER_SUMMARY_BARE,
  CONTEXT_PIECES,
  CONTROL,
  conversation,
  DEFERRED_ATTACHMENT,
  derive,
  deriveUnder,
  FIXTURE_FINAL,
  FULL_SESSION,
  FULL_SLOTS,
  FULL_TREE,
  fixtureValues,
  foreignDocument,
  kept,
  LISTING_ATTACHMENTS,
  OWN_ROWS_SESSION_ID,
  PIECES,
  personRow,
  placementsUnder,
  profile,
  remindersProfile,
  rowsOf,
  SESSION_ID,
  SESSION_MODEL,
  SEVERAL_BLOCK_SESSION_ID,
  settingsLab,
  stepsOf,
  suiteDocument,
  systemTexts,
  systemTurnsProfile,
  systemTurnText,
  textBlock,
  textStep,
  texts,
  turnTexts,
  UNFINISHED,
  unplaced,
  WORKSPACE,
  wireRoles,
  withRows,
  withRowsBefore,
  withRowsBeforeCompaction,
  withScratch,
  withSteps,
  withStepsBefore,
  wrapped,
  writeChecked,
} from "../harness/fixtures.ts";
import { OTHER_ID, responseMessage, rowObject } from "../harness/lines.ts";
import {
  recordOf as recordAsGiven,
  withRecord,
  withRow,
  withStep,
} from "../harness/refusal-cases.ts";

setDefaultTimeout(STORE_CAP);

// The probe's own first text, whose live billing suffix the fixture's header carries.
const PROBE_FIRST_TEXT = "Read notes.txt, run hello.sh, then fix the greeting in it.";

// The version the billing header spells, which the suffix hashes with the first message.
const BILLING_VERSION = /cc_version=\d+\.\d+\.\d+\./;

// The openings of the two reminders the derive regenerates from the placement.
const INSTRUCTIONS_OPENING = "<system-reminder>\nCodebase and user instructions are shown below.";

const MEMORY_OPENING = "<system-reminder>\nAuto-memory is shown below.";

/** What a compaction's prompt message and the message after it carry, as a case expects them. */
interface CompactionPieces {
  readonly reminders: boolean;
  readonly date: boolean;
  readonly prompt: string;
}

// The prompt's message: the two regenerated reminders before the prompt where `reminders` says so, each naming its
// kind, the memory one quoting the file; then the date as a system turn where `date` says so, and nothing else.
function expectCompactionPieces(
  messages: readonly Message[],
  { reminders, date, prompt }: CompactionPieces,
  name: string,
): void {
  const at = messages.findIndex((message) => texts(message).at(-1) === prompt);
  const message = messages[at];
  expect(message?.role, name).toBe("user");

  const openings = reminders ? [INSTRUCTIONS_OPENING, MEMORY_OPENING] : [];
  const before = texts(message).slice(0, -1);
  expect(before.length, name).toBe(openings.length);
  for (const [index, opening] of openings.entries()) {
    expect(before[index], name).toStartWith(opening);
  }
  if (reminders) expect(before[1], name).toContain("Keep it short.");
  const kinds = reminders ? ["instructions", "memory"] : [];
  expect(
    message?.parts.map((part) => part.origin ?? message.origin),
    name,
  ).toEqual([...kinds.map((kind) => ({ from: "injected" as const, kind })), { from: "turn" }]);

  const after = messages.slice(at + 1);
  expect(after.map(texts), name).toEqual(date ? [[`Today's date is ${FULL_SLOTS.date}.`]] : []);
  if (date) expect(after[0], name).toMatchObject({ extras: { role: "system" } });
}

// The after-compaction fixture's rows under `home` with its summary row's content as two text blocks, the form the
// reader keeps as a step of its own beside a summaryless boundary (GAPS `summary-row-form`).
async function summaryAsBlocks(home: string): Promise<string> {
  const rows = await rowsOf<StoreRow & { message?: { content?: unknown } }>(
    AFTER_COMPACTION_SESSION,
  );
  const path = sessionPath(home, WORKSPACE, basename(AFTER_COMPACTION_SESSION, ".jsonl"));
  await writeRows(
    path,
    rows.map((row) => {
      if (row.isCompactSummary !== true || typeof row.message?.content !== "string") return row;
      const [head = "", ...rest] = row.message.content.split("\n\n");

      return {
        ...row,
        message: {
          ...row.message,
          content: [textBlock(head), textBlock(rest.join("\n\n"))],
        },
      };
    }),
  );

  return path;
}

test("a session the store wrote: its messages composed from the store's rows in order, then the new turn, then the announcement its model row draws under the profile's model", async () => {
  await withScratch(async (home) => {
    const document = await readSession(await beforeCompaction(home));
    const request = derive(
      document,
      { type: "user", text: "And now?" },
      placementsUnder(home).fixturePlacement,
      {},
    );
    const messages = request.messages ?? [];
    // The profile's own model: the session's model row names example-model, the profile is keyed by probe-model, and
    // the session carries no listing or attribution row, so the turn announces the model piece, the deferred and
    // agents listings whole (the skills listing is empty for the placement, so it is dropped), and the attribution
    // (GAPS `model-switch`, `listings`).
    expect(request.model).toBe("probe-model");
    // The head is the probe's, the session named in its header with the session's own id (measured on 2.1.353) and
    // the rows' entrypoint in the user-agent's clause (2.1.358).
    expect(request.query).toBe("beta=true");
    expect(request.headers).toEqual({
      ...profile().request.turn.headers,
      "user-agent": "example-cli/2.1.353 (external, cli)",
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
    expect(texts(messages[12])).toEqual([FIXTURE_FINAL]);
    expect(messages.at(-2)).toMatchObject({ role: "user", origin: { from: "turn" } });
    expect(turnTexts(request)[0]).toStartWith("<system-reminder>\nAttribution");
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
    expect(systemTexts(request)).toEqual([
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
      placementsUnder(home).fixturePlacement,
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
  const foreign = unplaced(answeredForeign());
  await withScratch(async (scratch) => {
    const workspace = join(scratch, "work");
    const home = join(scratch, "home");
    await plantLines(join(workspace, "CLAUDE.md"), ["# Mine\n\nBe brief.\n"]);
    const request = derive(foreign, { type: "compact" }, placedAt(home, workspace), {});
    const [first, response, waiting, date] = request.messages ?? [];
    // The foreign document compacts at its fifth step, so the history opens with that summary and the response
    // after it; the user step after that takes the instructions reminder before it and the compaction prompt as the
    // turn's block of the same message, as the harness merges adjacent user rows; the date follows as a system turn.
    expect(request.messages).toHaveLength(4);
    expect(first?.origin).toEqual({ from: "step", step: 5 });
    expect(response?.origin).toEqual({ from: "step", step: 6 });
    expect(waiting?.origin).toEqual({ from: "step", step: 7 });
    expect(waiting?.parts.map((part) => (part.type === "text" ? part.origin : undefined))).toEqual([
      { from: "injected", kind: "instructions" },
      undefined,
      { from: "turn" },
    ]);
    expect(date?.origin).toEqual({ from: "injected", kind: "system-turn" });
  });
});

test("a compaction turn after a background launch keeps the response after the last results and sends the prompt alone with the sentence; a waiting user message after a boundary takes the reminder and the prompt, bare", async () => {
  await withScratch(async (home) => {
    const document = await readSession(await beforeCompaction(home));
    const request = derive(
      document,
      { type: "compact" },
      placementsUnder(home).fixturePlacement,
      {},
    );
    // The fixture's last turn ends in a launch's result and a response: both stay, and the prompt follows them.
    const [response, prompt] = (request.messages ?? []).slice(-2);
    expect(texts(response)).toEqual([FIXTURE_FINAL]);
    expect(prompt?.parts.map((part) => part.type)).toEqual(["text"]);
    expect(prompt?.extras?.role ?? prompt?.role).toBe("user");
    expect(prompt?.origin).toEqual({ from: "turn" });
    expect(texts(prompt)).toEqual([COMPACTION_PROMPT]);
  });
  const foreign = answeredForeign();
  await withScratch((home) => {
    const request = derive(
      foreign,
      { type: "compact" },
      placementsUnder(home).fixturePlacement,
      {},
    );
    const [waiting, date] = (request.messages ?? []).slice(-2);
    expect(texts(waiting)).toHaveLength(3);
    expect(texts(waiting)[0]).toStartWith(INSTRUCTIONS_OPENING);
    expect(texts(waiting).slice(-2)).toEqual(["Thanks.\n", COMPACTION_PROMPT_AFTER_SUMMARY_BARE]);
    expect(texts(date)).toEqual([`Today's date is ${FULL_SLOTS.date}.`]);
    expect(JSON.stringify(request.messages)).not.toContain("No response requested.");
  });
});

// Measured in the fence at 2.1.358 under claude-fable-5-1 on hand-authored sessions (GAPS `compaction-reminders`,
// `compaction-prompt`): the reminders and the date follow the attachment rows since the boundary, not the turns.
test("a compaction after the harness's own boundary: the reminders before the prompt, the date after it, the prompt naming the summary; a row since the boundary withdraws its piece, one more turn changes the prompt's sentence alone", async () => {
  const stored = await readSession(AFTER_COMPACTION_SESSION);
  const steps = stepsOf(stored);
  const instructionsRow = { type: "instructions", files: [] };
  const dateRow = { type: "date", date: "2026-03-04" };
  const cases: readonly (CompactionPieces & {
    readonly name: string;
    readonly document: SessionDocument;
  })[] = [
    {
      name: "no row since the boundary",
      document: stored,
      reminders: true,
      date: true,
      prompt: COMPACTION_PROMPT_AFTER_SUMMARY_BARE,
    },
    {
      name: "an instructions row since the boundary",
      document: withRows(stored, [instructionsRow]),
      reminders: false,
      date: true,
      prompt: COMPACTION_PROMPT_AFTER_SUMMARY_BARE,
    },
    {
      name: "a date row since the boundary",
      document: withRows(stored, [dateRow]),
      reminders: true,
      date: false,
      prompt: COMPACTION_PROMPT_AFTER_SUMMARY_BARE,
    },
    {
      name: "both rows since the boundary",
      document: withRows(stored, [instructionsRow, dateRow]),
      reminders: false,
      date: false,
      prompt: COMPACTION_PROMPT_AFTER_SUMMARY_BARE,
    },
    {
      name: "one more turn since the boundary",
      document: withSteps(stored, [...steps, userStep("And again."), agentStep("Again.")]),
      reminders: true,
      date: true,
      prompt: COMPACTION_PROMPT_AFTER_SUMMARY,
    },
  ];
  await withScratch(async (scratch) => {
    const home = join(scratch, "home");
    const memory = join(home, memoryPath(WORKSPACE));
    await plantLines(memory, ["# Memory\n\n- Keep it short.\n"]);
    const placement = placementsUnder(home).fixturePlacement;
    for (const { name, document, ...expected } of cases) {
      const messages = derive(document, { type: "compact" }, placement, {}).messages ?? [];
      expectCompactionPieces(messages, expected, name);
    }

    // A summary stored as text blocks is a step of its own beside a summaryless boundary, and names the earlier
    // summary all the same (a fenced compaction at 2.1.358).
    const blocks = await readSession(await summaryAsBlocks(join(scratch, "blocks")));
    expectCompactionPieces(
      derive(blocks, { type: "compact" }, placement, {}).messages ?? [],
      { reminders: true, date: true, prompt: COMPACTION_PROMPT_AFTER_SUMMARY_BARE },
      "a summary row of text blocks",
    );

    // A profile whose compaction prompt lacks either sentence the passage joins is another version's wording.
    const marked = profile();
    if (marked.request.compact === null) throw new Error("the fixture profile has no compaction");
    const anchors = [
      "List ALL user messages that are not tool results",
      "The next context cannot see what happened here",
    ];
    for (const anchor of anchors) {
      const compact = mapStrings(marked.request.compact, (text) =>
        text.replaceAll(anchor, "elsewhere"),
      ) as LiveRequest;
      const plain: Profile = { ...marked, request: { ...marked.request, compact } };
      expect(() => deriveUnder(stored, plain, { type: "compact" }, placement), anchor).toThrow(
        /lacks the sentences the earlier-summary passage joins/,
      );
    }
  });
});

// A user turn on a session continued by hand after the harness's own boundary, measured in the fence at 2.1.358
// under claude-fable-5-1 (GAPS `reopening-rows`): each piece sent again follows the attachment rows since the
// boundary, a person's turn since it changing nothing; the rows before the boundary count for nothing unless the
// boundary preserved them, an instructions row there storing a type the derive does not lay included, which the
// same row since it refuses.
test(
  "a user turn after the harness's own boundary reads the rows since it: a piece goes again where its row is missing, " +
    "the changed-date line over a date row, a snapshot row changes nothing, and a row before the boundary is read only where the boundary preserved it",
  async () => {
    const stored = await readSession(AFTER_COMPACTION_SESSION);
    const steps = stepsOf(stored);
    const summaryAt = steps.findIndex((step) => step.compaction !== undefined);
    const dateRow = { type: "date", date: "2026-03-04" };
    const modelRow = {
      type: "model",
      identity: { modelId: SESSION_MODEL, marketingName: null, knowledgeCutoff: null },
      text: `You are powered by the model ${SESSION_MODEL}.`,
    };
    const snapshotRow = { type: "prompt_snapshot", systemPrompt: ["A prompt."] };
    // An instructions row storing a file of a type the derive does not lay (GAPS `resume-announcements`).
    const localRow = {
      type: "instructions",
      files: [{ path: `${WORKSPACE}/CLAUDE.local.md`, type: "Local", content: "Be brief." }],
    };
    // Rows right after the summary, before the hand-written turn.
    const afterSummary = (rows: readonly JsonObject[]): SessionDocument =>
      withRowsBefore(stored, rows, summaryAt + 1);
    // A row before the boundary that the boundary preserved: an automatic compaction keeps the last response and the
    // turn that was running with its attachment rows, and the harness reads them as standing (a fenced check of a
    // harness-compacted session at 2.1.358, GAPS `auto-compaction`).
    const preservedBeforeCompaction = (attachment: JsonObject): SessionDocument => {
      const uuid = "00000000-0000-4000-8000-0000000000c9";
      const document = withStepsBefore(stored, [attachmentStep(uuid, attachment)], summaryAt);
      const row = keysTo([
        "extensions",
        VERBATIM_EXTENSION_NAMESPACE,
        "record",
        "entries",
        0,
        "row",
      ]);
      const preserved = (field: string) =>
        row.step(summaryAt + 1, "compactMetadata", "preservedMessages", field);

      return planted(planted(document, preserved("uuids"), [uuid]), preserved("allUuids"), [uuid]);
    };
    await withScratch(async (scratch) => {
      const home = join(scratch, "home");
      const memory = join(home, memoryPath(WORKSPACE));
      await plantLines(memory, ["# Memory\n\n- Keep it short.\n"]);
      const placement = placementsUnder(home).fixturePlacement;
      // An instructions row quoting the placement's two files as the harness stores them, trimmed, so a continuing
      // read re-reads nothing.
      const instructionsRow = {
        type: "instructions",
        files: [
          {
            path: `${WORKSPACE}/CLAUDE.md`,
            type: "Project",
            content: readFileSync(join(FULL_TREE, "CLAUDE.md"), "utf8").trim(),
          },
          { path: memory, type: "AutoMem", content: readFileSync(memory, "utf8").trim() },
        ],
      };
      const cases: readonly {
        readonly name: string;
        readonly document: SessionDocument;
        readonly reminders: boolean;
        readonly date: "afresh" | "changed";
        readonly model: boolean;
        readonly agents: boolean;
        readonly deferred?: boolean;
        readonly attribution?: boolean;
      }[] = [
        {
          name: "no row since",
          document: stored,
          reminders: true,
          date: "afresh",
          model: true,
          agents: true,
        },
        {
          name: "an instructions row since",
          document: withRows(stored, [instructionsRow]),
          reminders: false,
          date: "afresh",
          model: true,
          agents: true,
        },
        {
          name: "a date row since",
          document: withRows(stored, [dateRow]),
          reminders: true,
          date: "changed",
          model: true,
          agents: true,
        },
        {
          name: "a model row after the last turn",
          document: withRows(stored, [modelRow]),
          reminders: true,
          date: "afresh",
          model: false,
          agents: true,
        },
        {
          name: "a model row before the last turn",
          document: afterSummary([modelRow]),
          reminders: true,
          date: "afresh",
          model: true,
          agents: true,
        },
        {
          name: "an agents row since",
          document: withRows(stored, [AGENTS_ATTACHMENT]),
          reminders: true,
          date: "afresh",
          model: true,
          agents: false,
        },
        {
          name: "an agents row before the boundary",
          document: withRowsBeforeCompaction(stored, [AGENTS_ATTACHMENT]),
          reminders: true,
          date: "afresh",
          model: true,
          agents: true,
        },
        {
          name: "an agents row before the boundary that the boundary preserved",
          document: preservedBeforeCompaction(AGENTS_ATTACHMENT),
          reminders: true,
          date: "afresh",
          model: true,
          agents: false,
        },
        {
          name: "a snapshot row since",
          document: withRows(stored, [snapshotRow]),
          reminders: true,
          date: "afresh",
          model: true,
          agents: true,
        },
        {
          name: "an instructions row storing a Local file before the boundary",
          document: withRowsBeforeCompaction(stored, [localRow]),
          reminders: true,
          date: "afresh",
          model: true,
          agents: true,
        },
        {
          name: "a deferred row since",
          document: withRows(stored, [DEFERRED_ATTACHMENT]),
          reminders: true,
          date: "afresh",
          model: true,
          agents: true,
          deferred: false,
        },
        {
          name: "an attribution row since",
          document: withRows(stored, [ATTRIBUTION_ATTACHMENT]),
          reminders: true,
          date: "afresh",
          model: true,
          agents: true,
          attribution: false,
        },
      ];
      for (const {
        name,
        document,
        reminders,
        date,
        model,
        agents,
        deferred = true,
        attribution = true,
      } of cases) {
        const messages =
          derive(document, { type: "user", text: "Next." }, placement, {
            model: SESSION_MODEL,
            date: "2026-03-05",
          }).messages ?? [];
        const turn = texts(messages.at(-2));
        const system = texts(messages.at(-1)).join("\n\n");
        expect(turn.at(-1), name).toBe("Next.");
        expect(
          turn.some((text) => text.startsWith(INSTRUCTIONS_OPENING)),
          name,
        ).toBe(reminders);
        expect(
          turn.some((text) => text.startsWith(MEMORY_OPENING)),
          name,
        ).toBe(reminders);
        expect(
          turn.some((text) => text.startsWith("<system-reminder>\nAttribution")),
          name,
        ).toBe(attribution);
        expect(system.endsWith("Today's date is 2026-03-05."), name).toBe(date === "afresh");
        expect(system.includes("The date has changed. Today's date is now 2026-03-05."), name).toBe(
          date === "changed",
        );
        expect(system.includes(`You are powered by the model ${SESSION_MODEL}.`), name).toBe(model);
        expect(system.includes("Available agent types"), name).toBe(agents);
        expect(system.includes("The following deferred tools are now available"), name).toBe(
          deferred,
        );
      }
      expect(() =>
        derive(withRows(stored, [localRow]), { type: "user", text: "Next." }, placement, {
          model: SESSION_MODEL,
          date: "2026-03-05",
        }),
      ).toThrow("stores a file of type Local");
    });
  },
);

// Under another model string the turn after a boundary sends the environment piece whole however its rows read
// (three fenced resumes at 2.1.358, the environment row since the boundary matching the placement); the row's
// shape is still checked (GAPS `resume-announcements`).
test("a user turn after the harness's own boundary under another model string sends the environment piece whole before the model piece, whatever its environment row; the session's own string draws none; a malformed row refuses", async () => {
  const stored = await readSession(AFTER_COMPACTION_SESSION);
  // An environment row recording the placement as the fixture's slots fill it.
  const matchingRow = {
    type: "environment",
    snapshot: {
      workingDirectory: WORKSPACE,
      isGitRepo: false,
      platform: "linux",
      osVersion: "Linux 6.6.0-example",
      shell: "bash",
      isWorktree: false,
      additionalWorkingDirectories: [],
    },
  };
  await withScratch((home) => {
    const placement = placementsUnder(home).fixturePlacement;
    const systemOf = (document: SessionDocument, slots: SlotValues): string =>
      systemTurnText(derive(document, { type: "user", text: "Next." }, placement, slots));
    for (const document of [stored, withRows(stored, [matchingRow])]) {
      const system = systemOf(document, {});
      expect(system).toStartWith("# Environment\n");
      expect(system.indexOf("# Environment")).toBeLessThan(system.indexOf("You are powered by"));
      expect(system).not.toContain("# Environment update");
    }
    expect(systemOf(withRows(stored, [matchingRow]), { model: SESSION_MODEL })).not.toContain(
      "# Environment",
    );
    const malformedRow = {
      type: "environment",
      snapshot: { ...matchingRow.snapshot, isWorktree: "true" },
    };
    expect(() => systemOf(withRows(stored, [malformedRow]), {})).toThrow(
      "isWorktree: must be boolean",
    );
  });
});

test("a compaction whose history as sent holds no response is refused by name: the summary alone, an unanswered prompt after it, and a document from elsewhere whose boundary a prompt follows unanswered", async () => {
  const stored = await readSession(AFTER_COMPACTION_SESSION);
  const steps = stepsOf(stored);
  const boundary = steps.findIndex((step) => step.compaction !== undefined);
  const summaryAlone = withSteps(stored, steps.slice(0, boundary + 1));
  const unanswered = withSteps(stored, [...steps.slice(0, boundary + 1), userStep("Continue.")]);
  await withScratch((home) => {
    const placement = placementsUnder(home).fixturePlacement;
    for (const document of [summaryAlone, unanswered, foreignDocument()]) {
      expect(() => derive(document, { type: "compact" }, placement, {})).toThrow(
        /holds no response, and the harness makes no model call/,
      );
    }
    expect(() => derive(stored, { type: "compact" }, placement, {})).not.toThrow();
  });
});

test("a document from elsewhere opens on the new turn: the reminders regenerated from the placement before its text, then the system turn, the unanswered prompt before it answered by the harness's own response", async () => {
  const foreign = unplaced(foreignDocument());
  await withScratch(async (scratch) => {
    const workspace = join(scratch, "work");
    const home = join(scratch, "home");
    await plantLines(join(workspace, "CLAUDE.md"), ["# Mine\n\nBe brief.\n"]);
    const memory = join(home, memoryPath(workspace));
    await plantLines(memory, ["# Memory\n\n- likes tests\n"]);

    const request = derive(foreign, { type: "user", text: "Next." }, placedAt(home, workspace), {});
    const messages = request.messages ?? [];
    const first = messages.at(-2);
    const systemTurn = messages.at(-1);
    const rest = messages.slice(0, -2);
    const opening = texts(first);
    expect(opening).toHaveLength(4);
    expect(opening[0]).toBe(
      wrapped(
        [
          "Codebase and user instructions are shown below. Be sure to adhere to these instructions. IMPORTANT: These instructions OVERRIDE any default behavior and you MUST follow them exactly as written.",
          "",
          `Contents of ${workspace}/CLAUDE.md (project instructions, checked into the codebase):`,
          "",
          "# Mine",
          "",
          "Be brief.",
        ].join("\n"),
      ),
    );
    expect(opening[1]).toBe(
      wrapped(
        [
          "Auto-memory is shown below.",
          "",
          `Contents of ${memory} (user's auto-memory, persists across conversations):`,
          "",
          `Each line's leading "> " was added here: leave it out of edits to the file.`,
          "",
          "> # Memory",
          "> ",
          "> - likes tests",
        ].join("\n"),
      ),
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

// The harness keys nothing on an "opened" flag: each context piece goes out where its own row is missing, so a
// session carrying a rendered reminder row and none of the rows an opening writes (environment, model, date) is
// opened afresh like one carrying a snapshot row alone (twenty hand-authored sessions in the fence at 2.1.358 under
// fable, GAPS `result-reminders`); one carrying an environment row is the harness's own and announces by its rows.
test("a session whose only attachment row is a rendered reminder opens afresh on the new turn, the context pieces, the date and the attribution sent; one carrying an environment row does not", async () => {
  const reads = agentStep("Reading.", [
    toolAction("call_1", "Read", { file_path: "/w/notes.txt" }, "     1\tnotes"),
  ]);
  const memory = attachmentStep(
    "memory-row",
    { type: "nested_memory", path: "/w/notes/CLAUDE.md" },
    "Contents of /w/notes/CLAUDE.md (project instructions, checked into the codebase):\n\n# Notes",
    "user",
  );
  const alone = suiteDocument("reminder-alone", [
    userStep("Read it."),
    reads,
    memory,
    agentStep("Read."),
  ]);
  const withEnvironment = suiteDocument("reminder-and-environment", [
    userStep("Read it."),
    attachmentStep(
      "environment-row",
      { type: "environment", snapshot: { workingDirectory: "/w", isGitRepo: false } },
      "# Environment",
      "system",
    ),
    reads,
    memory,
    agentStep("Read."),
  ]);
  await withScratch((scratch) => {
    const { placement } = placementsUnder(scratch);
    const turn = { type: "user", text: "Next." } as const;

    const opened = derive(alone, turn, placement);
    const systemTurn = texts(opened.messages?.at(-1))[0] ?? "";
    expect(opened.messages?.at(-1)).toMatchObject({ extras: { role: "system" } });
    expect(systemTurn).toContain(` - Primary working directory: ${placement.workspace}`);
    expect(systemTurn).toContain("You are powered by the model probe-model.");
    expect(systemTurn).toEndWith(`Today's date is ${localDate()}.`);
    expect(texts(opened.messages?.at(-2)).at(0)).toStartWith("<system-reminder>\nAttribution");
    const results = opened.messages?.at(-4);
    expect(results?.parts.map((part) => part.type)).toEqual(["tool_result", "text"]);

    // With the row the session is the harness's own: the turn announces the change against the row (the update
    // line), never the whole piece or the model piece.
    const continued = derive(withEnvironment, turn, placement);
    const later = texts(continued.messages?.at(-1))[0] ?? "";
    expect(later).toStartWith("# Environment update\n - Primary working directory: ");
    expect(later).not.toContain("You have been invoked");
    expect(later).not.toContain("You are powered by");
  });
});

test("a slot the caller fixes wins over the rule: the date and the model as given", async () => {
  const foreign = unplaced(foreignDocument());
  await withScratch((scratch) => {
    const slots = { date: "2026-03-04", model: "other-model" };
    const request = derive(
      foreign,
      { type: "user", text: "Next." },
      placementsUnder(scratch).placement,
      slots,
    );
    expect(request.model).toBe("other-model");
    const turn = systemTexts(request)[0] ?? "";
    expect(turn).toContain("You are powered by the model other-model.");
    expect(turn).toEndWith("Today's date is 2026-03-04.");
  });
});

test("a session whose last request follows the opening attachments gets one system turn, not two", async () => {
  const lines = readFileSync(FULL_SESSION, "utf8").split("\n");
  const firstResponse = lines.findIndex((line) => line.includes('"type":"assistant"'));
  await withScratch(async (home) => {
    const path = await plantSession(home, WORKSPACE, SESSION_ID, [
      `${lines.slice(0, firstResponse + 2).join("\n")}\n`,
    ]);
    const request = derive(
      withRows(await readSession(path), LISTING_ATTACHMENTS),
      { type: "user", text: "Go on." },
      placementsUnder(home).fixturePlacement,
      { model: SESSION_MODEL },
    );
    // The cut ends in the first Read call with no result row, which the resume answers (GAPS `dangling-call`).
    const roles = wireRoles(request);
    expect(roles).toEqual(["user", "system", "assistant", "user", "assistant", "user"]);
  });
});

test("a document written here and read back still opens with the reminders and the system turn", async () => {
  const foreign = unplaced(foreignDocument());
  await withScratch(async (scratch) => {
    const home = join(scratch, "home");
    const workspace = join(scratch, "work");
    await plantLines(join(workspace, "CLAUDE.md"), ["# Mine\n\nBe brief.\n"]);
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
    const written = await writeChecked(here, profile(), placedAt(home, workspace));
    const back = await readSession(written.paths[0] ?? "");
    const request = derive(back, { type: "user", text: "Next." }, placedAt(home, workspace), {});
    const [first, second] = (request.messages ?? []).slice(-2);
    expect(texts(first)[0]).toStartWith("<system-reminder>\nCodebase and user instructions");
    expect(second).toMatchObject({ extras: { role: "system" } });
  });
});

test("a system step from elsewhere is the meta row the writer gives it, which the harness never answers: the request derived before the round trip and after it are one", async () => {
  const foreign = unplaced(foreignDocument());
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
    const placement = placedAt(home, workspace);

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
      placementsUnder(home).fixturePlacement,
      { model: SESSION_MODEL },
    );
    const messages = request.messages ?? [];
    expect(texts(messages[0])[0]).toStartWith("This session is being continued");
    expect(
      messages.slice(1).map((message) => message.parts.map((part) => part.type).join("+")),
    ).toEqual(["tool_call", "tool_result", "text", "text+text+text+text+text+text", "text"]);
    expect(texts(messages[3])).toEqual([FIXTURE_FINAL]);
    expect(texts(messages[4])[0]).toStartWith("<system-reminder>\nCodebase and user instructions");
    expect(texts(messages[4])[1]).toStartWith("<system-reminder>\nAttribution");
    expect(texts(messages[4])[2]).toStartWith("<local-command-caveat>");
    expect(texts(messages[4])[2]).toEndWith("\n");
    expect(texts(messages[4])[3]).toStartWith("<local-command-stdout>");
    expect(texts(messages[4])[3]).toEndWith("\n");
    expect(texts(messages[4])[4]).toBe(UNFINISHED);
    expect(texts(messages[4])[5]).toBe("And now?");
    // The listing rows sit before the boundary, so the listings and the model piece go out again before the date.
    expect(texts(messages[5])).toHaveLength(1);
    expect(texts(messages[5])[0]).toStartWith(`You are powered by the model ${SESSION_MODEL}.`);
    expect(texts(messages[5])[0]).toEndWith(`Today's date is ${FULL_SLOTS.date}.`);
  });
});

// A boundary that keeps a result row without the row of its call: the result goes without its block, as a call
// without its result does, so no request carries a result before its call (the pairing holds in both directions).
test("a result the boundary kept without its call is left out of the request after the compaction", async () => {
  const document = await readSession(FULL_SESSION);
  const steps = stepsOf(document);
  const compaction = steps.findIndex((step) => step.compaction !== undefined);
  // The row of the result the boundary keeps, read off its action's record, as the fixture carries it.
  const answered = steps
    .flatMap((step) => step.actions ?? [])
    .find((action) => action.action_id === "toolu_004");
  const result =
    answered === undefined ? undefined : recordOfAction(answered)?.entries[0]?.row.uuid;
  if (typeof result !== "string" || result === "")
    throw new Error("the fixture lost toolu_004's result row");
  const kept = withStep(document, compaction, (step) =>
    withRecord(
      step,
      withRow(
        recordAsGiven(step),
        (row) =>
          setInUnsafe(
            row,
            ["compactMetadata", "preservedMessages", "uuids"],
            [result],
          ) as JsonObject,
      ),
    ),
  );
  await withScratch((home) => {
    const request = derive(
      kept,
      { type: "user", text: "And now?" },
      placementsUnder(home).fixturePlacement,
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

// A compaction on a session the harness opens carries the instruction files before the prompt and the date alone
// after it (fenced compactions of written sessions, with and without a CLAUDE.md), none of the other reminders a
// user turn opens with; its history holds the boundary's summary, which the prompt names.
test("a compact turn on a session the harness never opened carries the instruction files before the prompt and the date alone after it", async () => {
  const foreign = unplaced(answeredForeign());
  await withScratch(async (scratch) => {
    const home = join(scratch, "home");
    const workspace = join(scratch, "work");
    await plantLines(join(workspace, "CLAUDE.md"), ["# Mine\n\nBe brief.\n"]);
    const request = derive(foreign, { type: "compact" }, placedAt(home, workspace), {});
    const [prompt, date] = (request.messages ?? []).slice(-2);
    expect(texts(prompt).at(-1)).toBe(COMPACTION_PROMPT_AFTER_SUMMARY_BARE);
    expect(date).toMatchObject({ extras: { role: "system" } });
    expect(texts(date)).toEqual([`Today's date is ${localDate()}.`]);
    expect(texts(prompt)[0]).toStartWith("<system-reminder>\nCodebase and user instructions");
    expect(JSON.stringify(request.messages)).not.toContain("Attribution for git commits");
    expect(JSON.stringify(request.messages)).not.toContain("# gitStatus");
  });
});

test("a read session edited before its last request is derived from the edit, not from the index", async () => {
  await withScratch(async (home) => {
    const read = await readSession(await beforeCompaction(home));
    const [main] = read.trajectory.trajectories;
    if (main === undefined) throw new Error("no main trajectory");

    // A step edited to one text: a response of one row carries one time, so its end goes with the rows it had.
    const edit = (index: number, text: string) =>
      without(planted(read, ["trajectories", 0, "steps", index, "content"], [textBlock(text)]), [
        "trajectories",
        0,
        "steps",
        index,
        "end_time",
      ]);
    const prompt = derive(
      edit(0, "An edited first prompt."),
      { type: "user", text: "Next." },
      placementsUnder(home).fixturePlacement,
      {},
    );
    expect(texts(prompt.messages?.[0]).at(-1)).toBe("An edited first prompt.");
    const reply = derive(
      edit(7, "An edited reply."),
      { type: "user", text: "Next." },
      placementsUnder(home).fixturePlacement,
      {},
    );
    expect(texts(reply.messages?.[4])).toEqual(["An edited reply."]);

    const inserted = withStepsBefore(read, [userStep("Inserted.")], 8);
    const turn = { type: "user" as const, text: "Next." };
    const placement = placementsUnder(home).fixturePlacement;
    const whole = derive(read, turn, placement).messages ?? [];
    const grown = derive(inserted, turn, placement).messages ?? [];
    // The inserted prompt and the user step after it go as one message, as the harness merges adjacent user rows,
    // the seam newline on the inserted text.
    expect(grown.length).toBe(whole.length);
    expect(grown.map(texts)).toContainEqual(["Inserted.\n", "Show me chart.png, then run ls."]);
    const last = main.steps.length - 1;
    const retitled = derive(edit(last, "An edited last reply."), turn, placement).messages ?? [];
    // The edited last reply stands where the read one stood: the last response message of either request.
    const lastResponse = (messages: readonly Message[]) =>
      messages.findLastIndex((message) => message.role === "assistant");
    const final = lastResponse(whole);
    expect(retitled.length).toBe(whole.length);
    expect(lastResponse(retitled)).toBe(final);
    expect(texts(retitled[final])).toEqual(["An edited last reply."]);
  });
});

// A response row as the reader keeps it under the step: the chain fields, its message with the usage the counts
// come from and the block's identity alone (the step holds the text).
function responseRow(uuid: string): StoreRow {
  return rowObject({
    type: "assistant",
    uuid,
    apiBlockIndex: 0,
    message: {
      ...responseMessage({ type: "text" }),
      id: `msg_${uuid}`,
      stop_reason: "end_turn",
    },
  }) as StoreRow;
}

test("two user turns of one text share a hash in the harness's request index, and each still names its own step", async () => {
  // The index as the harness writes it: a request before each response, naming the messages sent by hash.
  const user = messageHash({ role: "user", content: [{ type: "text", text: "continue" }] });
  const assistant = messageHash({ role: "assistant", content: [{ type: "text", text: "ok" }] });
  const params = { model: SESSION_MODEL };
  // The response rows' usage, which the step's metrics write.
  const metrics = { input_tokens: 1, output_tokens: 1 };
  const first: StoreRow = {
    type: "api-request",
    id: "r1",
    keep: 0,
    tail: [user],
    shapeHash: "s",
    cacheControl: [],
    params,
  };
  const second: StoreRow = {
    type: "api-request",
    id: "r2",
    base: "r1",
    keep: 1,
    tail: [assistant, user],
    shapeHash: "s",
    cacheControl: [],
    params,
  };
  const document: SessionDocument = {
    ...foreignDocument(),
    trajectory: {
      ...foreignDocument().trajectory,
      sessions: [],
      trajectories: [
        {
          type: "trajectory",
          trajectory_id: OTHER_ID,
          trajectory: { agent: { name: "claude-code", model: { name: SESSION_MODEL } } },
          steps: [
            textStep("user", "continue", kept(personRow("u1"))),
            { ...textStep("agent", "ok", kept(responseRow("a1"), [first])), metrics },
            textStep("user", "continue", kept(personRow("u2"))),
            { ...textStep("agent", "ok", kept(responseRow("a2"), [second])), metrics },
          ],
        },
      ],
    },
  };
  await withScratch((scratch) => {
    const request = derive(
      document,
      { type: "user", text: "Next." },
      placementsUnder(scratch).placement,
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
    extensions: kept(
      rowObject({
        type: "attachment",
        uuid: "t1",
        attachment: { type: "example_picture" },
        renderedRole: "system",
        rendered: [{ content: [{ type: "image" }] }],
      }) as StoreRow,
    ),
  };
  const environment = attachmentStep(
    "t2",
    { type: "environment" },
    "# Environment\nShell: bash",
    "system",
    "bare",
  );
  const document: SessionDocument = {
    trajectory: {
      ...foreignDocument().trajectory,
      sessions: [],
      trajectories: [
        {
          type: "trajectory",
          trajectory_id: OWN_ROWS_SESSION_ID,
          trajectory: { agent: { name: "claude-code" } },
          steps: [picture, environment, textStep("user", "Hi.", kept(personRow("u1")))],
        },
      ],
    },
    blobs: new Map([[digest, bytes]]),
  };

  await withScratch((scratch) => {
    const request = derive(
      withRows(document, LISTING_ATTACHMENTS),
      { type: "user", text: "Next." },
      placementsUnder(scratch).placement,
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
    extensions: kept(
      rowObject({
        type: "attachment",
        uuid: "t1",
        attachment: { type: "example_picture" },
        renderedRole: "user",
        rendered: [{ content: [{ type: "image" }] }],
      }) as StoreRow,
    ),
  };
  const document: SessionDocument = {
    trajectory: {
      ...foreignDocument().trajectory,
      sessions: [],
      trajectories: [
        {
          type: "trajectory",
          trajectory_id: SEVERAL_BLOCK_SESSION_ID,
          trajectory: { agent: { name: "claude-code" } },
          steps: [reminder, textStep("user", "What is this?", kept(personRow("u1")))],
        },
      ],
    },
    blobs: new Map([[digest, bytes]]),
  };

  await withScratch((scratch) => {
    const request = derive(
      document,
      { type: "user", text: "Next." },
      placementsUnder(scratch).placement,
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
  const steps = stepsOf(document).slice(0, count);
  const opened = withSteps(document, steps);
  if (count === 0) return opened;

  return planted(opened, ["trajectories", 0, "steps", 0, "content"], [textBlock(text)]);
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
  const foreign = unplaced(foreignDocument());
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
    const { placement, fixturePlacement: full } = placementsUnder(scratch);
    for (const [version, text, suffix] of measured) {
      const opened = openingWith(foreign, text);
      const versioned = headerAt(profile(), version);
      const next = deriveUnder(opened, versioned, { type: "user", text: "Next." }, placement);
      const compact = deriveUnder(opened, versioned, { type: "compact" }, placement);
      expect(header(next)).toContain(`cc_version=${version}.${suffix}; cc_entrypoint=`);
      expect(header(compact)).toContain(`cc_version=${version}.${suffix}; cc_entrypoint=`);
    }

    const empty = openingWith(foreign, "", 0);
    const fresh = deriveUnder(
      empty,
      headerAt(profile(), "2.1.353"),
      { type: "user", text: "Say hello." },
      placement,
    );
    expect(header(fresh)).toContain("cc_version=2.1.353.741;");

    const session = await readSession(FULL_SESSION);
    for (const [version, suffix] of summaries) {
      const compacted = deriveUnder(
        session,
        headerAt(profile(), version),
        { type: "user", text: "And now?" },
        full,
      );
      expect(header(compacted)).toContain(`cc_version=${version}.${suffix};`);
    }
  });
});

// The harness rewrites some spellings it is asked for (a `[1m]` tag is dropped from the body), so the captured
// body's model wins over the requested string at the request boundary; the pair here is synthetic.
test("the wire model is the captured body's where it differs from the string the profile was built under", async () => {
  await withScratch((scratch) => {
    const placement = placementsUnder(scratch).placement;
    const request = deriveRequest(
      conversation(1),
      ownProfile(remindersProfile(`${SESSION_MODEL}[1m]`, SESSION_MODEL)),
      { type: "user", text: "Next." },
      placement,
      { model: `${SESSION_MODEL}[1m]` },
    );

    expect(request.model).toBe(SESSION_MODEL);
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
      return (deriveUnder(document, profile, turn, placement).messages ?? [])
        .filter((message) => message.role === "assistant")
        .map((message) => message.parts.filter((part) => part.type === "reasoning").length);
    };
    // The session's model row names the other string, so the response row's own model is what decides.
    const modelRow = attachmentStep("00000000-0000-4000-8000-0000000000b1", {
      type: "model",
      identity: { modelId: "other-model", marketingName: "Other" },
    });
    const own = suiteDocument(
      "own-thinking",
      [userStep("Think."), modelRow, thought(SESSION_MODEL)],
      SESSION_MODEL,
    );
    const nameless = suiteDocument("nameless-thinking", [userStep("Think."), thought()]);

    expect(reasoning(own, under(SESSION_MODEL))).toEqual([1]);
    expect(reasoning(own, under("other-model"))).toEqual([0]);
    // The writer gives a response naming no model the agent's (the suite document's is the probe name).
    expect(reasoning(nameless, under(PROBE_MODEL))).toEqual([1]);
    expect(reasoning(nameless, under("other-model"))).toEqual([0]);
  });
});

// Measured under `sonnet`: a file's sonnet target drew the target model's whole body, which no profile of the alias
// serves, so the derive refuses the pair by file under the profile's model string.
test("the derive refuses a file's alias target under a profile whose model string is that alias, and passes it under a full model id", async () => {
  const foreign = unplaced(foreignDocument());
  await withScratch(async (scratch) => {
    const lab = await settingsLab(scratch);
    const { files, set, at, placement } = lab;
    set(files.user, { env: { ANTHROPIC_DEFAULT_SONNET_MODEL: "claude-sonnet-5-5" } });
    expect(() => at(foreign)).not.toThrow();

    const base = systemTurnsProfile([...CONTEXT_PIECES, PIECES.date], CONTROL, COMPACT_CONTROL);
    const aliased: Profile = { ...base, model: "sonnet" };
    const turn = { type: "user", text: "Next." } as const;
    expect(() => deriveUnder(foreign, aliased, turn, placement)).toThrow(
      "the alias sonnet resolves to",
    );
  });
});

// The system turn is cut at its pieces' openings, and the environment piece carries the cwd before every later
// opening; a recorded cwd that spells one moved the cut into the path, and one spelling a listing's header had
// the listing recomputed inside the environment piece. The request derived under such a cwd must be the one
// derived under a plain cwd, the path aside.
test.each([
  "You are powered by the model",
  "The following deferred tools",
  "Available agent types for the Agent tool:",
  "The following skills are available for use with the Skill tool:",
  "Today's date is",
])(
  "a workspace spelling %j in its path leaves the system turn's pieces where they stand",
  async (opening) => {
    const foreign = unplaced(foreignDocument());
    await withScratch(async (scratch) => {
      const tree = join(scratch, "tree");
      const home = join(scratch, "home");
      await plantLines(join(tree, "CLAUDE.md"), ["# Mine\n\nBe brief.\n"]);
      const plain = { home, userHome: home, workspace: WORKSPACE, tree };
      const planted = { ...plain, workspace: `/home/example/${opening}/project` };
      const turn = { type: "user", text: "Next." } as const;
      const rendered = (placement: typeof plain): string =>
        JSON.stringify(anthropic.render(derive(foreign, turn, placement)));

      const control = rendered(plain);
      const under = rendered(planted);

      expect(under).toContain(planted.workspace);
      expect(under).toBe(control.replaceAll(plain.workspace, planted.workspace));
    });
  },
);

// The build marks a model string at its declared sites alone (`siteMatches`), so this test plants `{model}` where
// the probe skill's entry names it, `- {model}:`; the listing is read filled, so the entry is still the probe's and
// goes. The control is the same derivation under a model string that overlaps nothing.
test("a model string equal to the probe skill's name drops its entry as the plain model string does", async () => {
  await withScratch((scratch) => {
    const placement = placementsUnder(scratch).placement;
    const turn = { type: "user", text: "Next." } as const;
    const control = "claude-control-1";
    const planted = JSON.parse(JSON.stringify(profile()).replaceAll("greet", "{model}")) as Profile;

    const plain = anthropic.render(derive(conversation(1), turn, placement, { model: control }));
    const marked = anthropic.render(
      deriveRequest(
        conversation(1),
        ownProfile(planted),
        turn,
        placement,
        fixtureValues(placement, { model: "greet" }),
      ),
    );

    expect(JSON.stringify(plain)).not.toContain("- greet:");
    expect(JSON.stringify(marked)).toBe(JSON.stringify(plain).replaceAll(control, "greet"));
  });
});

// The derive fills with the plug-in's own slot rules, so a value the rules leave empty is refused by the plug-in's
// note: the shell is claude-code's own reading (CLAUDE_CODE_SHELL, SHELL, zsh), not the shared rule's SHELL alone.
test("a fill without a shell value refuses by claude-code's own shell rule", async () => {
  await withScratch((scratch) => {
    const home = join(scratch, "home");
    const tree = join(scratch, "tree");
    mkdirSync(tree, { recursive: true });
    const placement = { home, userHome: home, workspace: WORKSPACE, tree };
    const { shell: _shell, ...values } = fixtureValues(placement, {});

    expect(() =>
      deriveRequest(
        foreignDocument(),
        ownProfile(profile()),
        { type: "user", text: "Next." },
        placement,
        values,
      ),
    ).toThrow(`no value for the shell slot: ${shellRule.note}`);
  });
});

// A settings refusal the derive raises after the slot reading passed the file (a variable the settings reader
// refuses by name) is a plain error spelling the file under the placement it read; raised against a sandbox's
// copy of the home under --check, it is read back under the caller's own home before a reader sees it.
test("a settings refusal raised after the slot reading is read back under the caller's home", async () => {
  await withScratch((scratch) => {
    const { placement } = placementsUnder(scratch);
    outputFileSync(
      join(scratch, SETTINGS_FILE),
      JSON.stringify({ env: { CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS: "true" } }),
    );
    const [refused] = attempt(() =>
      derive(conversation(1), { type: "user", text: "Next." }, placement),
    );
    expect(refused).toBeInstanceOf(Error);
    expect((refused as Error).constructor).toBe(Error);
    expect((refused as Error).message).toContain(`${join(scratch, SETTINGS_FILE)} sets`);

    const caller = { ...placement, home: "/home/example/.claude", userHome: "/home/example" };
    const spelled = callerPlaced(refused, placement, caller) as Error;
    expect(spelled.message).toContain(`/home/example/.claude/${SETTINGS_FILE} sets`);
    expect(spelled.message).not.toContain(scratch);
    expect(spelled.cause).toBe(refused);
  });
});

// The environment piece's listing of the current line's model ids (the 2.1.358 sentence, its dash as the binary
// spells it) names four ids and, as whole words, their prefixes (`claude-sonnet-5` inside `'claude-sonnet-5-6'`,
// `-` being no word character), and the model text's news link spells `claude-fable-5` inside its slug: the
// harness's own prose, cloned by the derive, which the plug-in names so the census passes over it through the
// registered harness, since a site there would fill a named id with the slot's value (GAPS `model`).
test("the model-IDs listing and the news link are prose: a build under a listed string, a prefix of one, or the slug's string lists no undeclared site in the prompt or the system leaves, and no prose or a text past the pattern lists both", () => {
  const listing =
    "Model IDs \u2014 Fable 5.2: 'claude-fable-5-2', Opus 5.6: 'claude-opus-5-6', Sonnet 5.6: 'claude-sonnet-5-6', Haiku 5.5: 'claude-haiku-5-5'.";
  const link =
    "If the person asks about the differences between the two, Claude can direct them to https://www.anthropic.com/news/claude-fable-5-mythos-5 for more information.";
  const render = rendererOf(harness);
  const rows = (sentence: string, model: string, prose = harness.slotProse): string[] => {
    const text = `# Environment\n - The most recent Claude models are the Claude 5 family. ${sentence} When building AI applications, default to the latest and most capable Claude models.\n - Platform: linux`;
    const marked: MeasuredFields = {
      ...profile(),
      prompt: { text, slots: [], unstable: [] },
      tools: [],
      request: {
        turn: {
          query: "",
          headers: {},
          body: { model: "{model}", system: [textBlock(text)] },
        },
        compact: null,
        members: {},
        process: null,
      },
    };

    return censusNotes(marked, { model }, render, prose);
  };
  const listed = (model: string): string[] => [
    `model "${model}" at prompt.text`,
    `model "${model}" at request.turn.body.system[*].text`,
  ];

  for (const model of ["claude-sonnet-5-6", "claude-sonnet-5", "claude-fable-5-2", "probe-model"]) {
    expect(rows(listing, model)).toEqual([]);
  }
  expect(rows(listing, "claude-sonnet-5-6", {})).toEqual(listed("claude-sonnet-5-6"));
  expect(rows(listing, "claude-sonnet-5", {})).toEqual(listed("claude-sonnet-5"));
  expect(rows(listing, "probe-model", {})).toEqual([]);
  expect(rows(listing.replaceAll("'", ""), "claude-sonnet-5-6")).toEqual(
    listed("claude-sonnet-5-6"),
  );

  for (const model of ["claude-fable-5", "claude-fable-5-1", "claude-mythos-5", "probe-model"]) {
    expect(rows(link, model)).toEqual([]);
  }
  expect(rows(link, "claude-fable-5", {})).toEqual(listed("claude-fable-5"));
  expect(rows(link, "claude-fable-5-1", {})).toEqual([]);
  expect(
    rows(link.replace("https://www.anthropic.com/news/", "https://example.com/"), "claude-fable-5"),
  ).toEqual(listed("claude-fable-5"));
});
