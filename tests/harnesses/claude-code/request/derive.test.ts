// The next-turn request: the profile's live request cloned with its slots filled, the conversation recomposed from
// the session's steps with the new turn placed as the harness places it, and the per-turn control where the rows put
// it. A drift in the rendered request here is exactly the diff `request --check` would print.

import { expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { setInUnsafe, updateInUnsafe } from "@thi.ng/paths";
import { projectPathToHash } from "cc-session-io";
import { omit } from "es-toolkit";
import { sha256Urn } from "../../../../src/atif/document/blobs.ts";
import { rootTrajectory } from "../../../../src/atif/document/model.ts";
import {
  type ContentPart,
  type Step,
  VERBATIM_EXTENSION_NAMESPACE,
} from "../../../../src/atif/document/records.ts";
import { harness } from "../../../../src/harnesses/claude-code/harness/harness.ts";
import type { Row, StoreRow } from "../../../../src/harnesses/claude-code/harness/records.ts";
import { shellRule } from "../../../../src/harnesses/claude-code/launch/shell.ts";
import { memoryPath } from "../../../../src/harnesses/claude-code/request/blocks.ts";
import { deriveRequest } from "../../../../src/harnesses/claude-code/request/derive.ts";
import { sessionIdOf, sessionPath } from "../../../../src/harnesses/claude-code/session/locate.ts";
import { readSession } from "../../../../src/harnesses/claude-code/session/read.ts";
import { writeRows } from "../../../../src/harnesses/claude-code/session/write.ts";
import { messageHash } from "../../../../src/harnesses/claude-code/store/hash.ts";
import {
  recordOfAction,
  resultIdsOf,
} from "../../../../src/harnesses/claude-code/store/retained.ts";
import { lastRowEffort } from "../../../../src/harnesses/claude-code/store/rows.ts";
import type {
  Placement,
  SessionDocument,
  Turn,
} from "../../../../src/harnesses/contract/records/records.ts";
import {
  fillSlots,
  findSlots,
  localDate,
  type MeasuredFields,
  rendererOf,
  undeclaredSiteGap,
  undeclaredSites,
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
import { bareText } from "../../../../src/request/util.ts";
import { makeHome } from "../../../../src/sandbox/process/home.ts";
import { layoutOf, placementLayout } from "../../../../src/sandbox/process/placement.ts";
import { runCollectedSync } from "../../../../src/sandbox/process/util.ts";
import {
  isJsonObject,
  type JsonObject,
  type JsonValue,
  mapStrings,
} from "../../../../src/shared/json.ts";
import { tempRoot } from "../../../../src/shared/temp.ts";
import { scaled } from "../../../helpers/host/constants.ts";
import { scratchRepositories } from "../../../helpers/host/git.ts";
import { planted } from "../../census/record-contract.ts";
import {
  AFTER_COMPACTION_SESSION,
  AGENTS_ATTACHMENT,
  ATTRIBUTION_ATTACHMENT,
  ATTRIBUTION_ROW_FIELDS,
  attachmentStep,
  attributionAgain,
  beforeCompaction,
  bodyEffortOf,
  boundaryStep,
  CARRIED_ROWS,
  COMPACT_CONTROL,
  COMPACTION_PROMPT,
  COMPACTION_PROMPT_AFTER_SUMMARY,
  COMPACTION_PROMPT_AFTER_SUMMARY_BARE,
  COMPACTION_PROMPT_BARE,
  CONTEXT_PIECES,
  CONTROL,
  chained,
  controlsOf,
  conversation,
  DEFERRED_ATTACHMENT,
  derive,
  FIXTURE_FINAL,
  FULL_SESSION,
  FULL_SLOTS,
  FULL_TREE,
  fixtureValues,
  foreignDocument,
  fullHomeWith,
  fullRowsAtBoundary,
  INTERRUPTED_RESULT,
  kept,
  LAB_SKILLS,
  LISTING_ATTACHMENTS,
  NOTE_ROW,
  NOTIFICATION_REMINDER_OPENING,
  OWN_ROWS_SESSION_ID,
  ownRowsWithResultOpener,
  PIECES,
  PNG,
  PNG_BLOBS,
  PNG_PART,
  PROFILE_ATTRIBUTION_LINES,
  pendingDocument,
  placementsUnder,
  profile,
  remindersProfile,
  rowsOf,
  SESSION_ID,
  SESSION_MODEL,
  STORED_BUDGET,
  settingsLab,
  suiteDocument,
  systemTurnsProfile,
  texts,
  UNCOMMITTED_STOP,
  UNFINISHED_AGENT_NOTIFICATION,
  underSessionModel,
  WORKSPACE,
  wireMessagesOf,
  withRows,
  withRowsBefore,
  withRowsBeforeCompaction,
  withScratch,
  withSteps,
  withStepsBefore,
  wrapped,
  writeChecked,
} from "../harness/fixtures.ts";

// The probe's own first text, whose live billing suffix the fixture's header carries.
const PROBE_FIRST_TEXT = "Read notes.txt, run hello.sh, then fix the greeting in it.";

// The version the billing header spells, which the suffix hashes with the first message.
const BILLING_VERSION = /cc_version=\d+\.\d+\.\d+\./;

// The full fixture's background agent rides on every resume as its notification, the seam newline on it where the
// turn's text follows: every continuing turn and reopening derived from the fixture below carries this block last.
const UNFINISHED = `${UNFINISHED_AGENT_NOTIFICATION}\n`;

const GIT_STATUS_OPENING = [
  "<system-reminder>",
  "As you answer the user's questions, you can use the following context:",
  "# gitStatus",
].join("\n");
const GIT_STATUS_CLOSING =
  "\n\nClaude Code attached this context automatically; it isn't part of the user's message. It describes the user's own account and workspace, so they don't need it reported back.\n</system-reminder>";
const GIT_STATUS_NOTE =
  "Note that this status is a snapshot in time, and will not update during the conversation.";

// A repository is built by git itself, a dozen spawns before the derive's own, which bun's default cap does not
// cover on a loaded machine.
const REPOSITORY_CAP = scaled(60_000);

// A hand-made repository, built by git itself under a fixed identity and clock, so its shas are the ones the
// expectations name; the home is the scratch directory, so nothing of this host's configuration reaches it.
function git(
  cwd: string,
  home: string,
  args: readonly string[],
  date = "2026-01-01T10:00:00Z",
): string {
  const result = runCollectedSync(["git", ...args], {
    cwd,
    env: {
      PATH: process.env.PATH ?? "",
      HOME: home,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_NAME: "Example User",
      GIT_AUTHOR_EMAIL: "example-user@example.com",
      GIT_COMMITTER_NAME: "Example User",
      GIT_COMMITTER_EMAIL: "example-user@example.com",
      GIT_AUTHOR_DATE: date,
      GIT_COMMITTER_DATE: date,
    },
  });
  if (result.code !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);

  return result.stdout.trim();
}

// A repository of one commit on main, `74d0105 add notes`, under `scratch/<name>`; the placement for it, its homes
// the scratch directory's `home` and the scratch directory itself.
function oneCommitRepository(scratch: string, name = "work"): Placement {
  const workspace = join(scratch, name);
  const home = join(scratch, "home");
  mkdirSync(workspace, { recursive: true });
  mkdirSync(home, { recursive: true });
  git(workspace, scratch, ["init", "-q", "-b", "main"]);
  writeFileSync(join(workspace, "notes.txt"), "probe notes\n");
  git(workspace, scratch, ["add", "notes.txt"]);
  git(workspace, scratch, ["commit", "-q", "-m", "add notes"]);

  return { home, userHome: scratch, workspace, tree: workspace };
}

// The git status block of a derive of `document` for the next user turn in `placement`: the first text of the
// opening message, where the reminders stand.
function statusOf(document: SessionDocument, placement: Placement): string {
  return (
    texts(derive(document, { type: "user", text: "Next." }, placement, {}).messages?.at(-2))[0] ??
    ""
  );
}

// The one-commit repository with a second commit, a remote whose HEAD names develop beside a local branch named
// `origin/develop` (the remote's HEAD still names develop, measured), its user named in its own configuration, a
// tracked file modified, and an untracked CLAUDE.md; the placement for it.
function authoredRepository(scratch: string): Placement {
  const placement = oneCommitRepository(scratch);
  const workspace = placement.tree;
  git(workspace, scratch, ["config", "user.name", "Example User"]);
  writeFileSync(join(workspace, "hello.sh"), "echo hello\n");
  git(workspace, scratch, ["add", "hello.sh"]);
  git(workspace, scratch, ["commit", "-q", "-m", "add the greeting"], "2026-01-02T10:00:00Z");
  // The remote's refs as a fetch would leave them, written directly: nothing is fetched from the named path.
  git(workspace, scratch, ["remote", "add", "origin", join(scratch, "origin.git")]);
  git(workspace, scratch, ["update-ref", "refs/remotes/origin/develop", "HEAD"]);
  git(workspace, scratch, [
    "symbolic-ref",
    "refs/remotes/origin/HEAD",
    "refs/remotes/origin/develop",
  ]);
  git(workspace, scratch, ["branch", "origin/develop"]);
  writeFileSync(join(workspace, "notes.txt"), "probe notes\nmore\n");
  writeFileSync(join(workspace, "CLAUDE.md"), "# Mine\n\nBe brief.\n");

  return placement;
}

// The openings of the two reminders the derive regenerates from the placement.
const INSTRUCTIONS_OPENING = "<system-reminder>\nCodebase and user instructions are shown below.";

const MEMORY_OPENING = "<system-reminder>\nAuto-memory is shown below.";

// The foreign document with a response right after its boundary, since a compaction whose history holds none
// draws no model call; the steps after the boundary move down one id.
function answeredForeign(): SessionDocument {
  const foreign = foreignDocument();
  const steps = foreign.trajectory.trajectories[0]?.steps ?? [];
  const boundary = steps.findIndex((step) => step.compaction !== undefined);

  return withSteps(foreign, [
    ...steps.slice(0, boundary + 1),
    agentStep("Noted."),
    ...steps.slice(boundary + 1),
  ]);
}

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
          content: [
            { type: "text", text: head },
            { type: "text", text: rest.join("\n\n") },
          ],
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
      { home, userHome: home, workspace: WORKSPACE, tree: FULL_TREE },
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
      { home, userHome: home, workspace: WORKSPACE, tree: FULL_TREE },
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
  const foreign = answeredForeign();
  await withScratch((scratch) => {
    const workspace = join(scratch, "work");
    const home = join(scratch, "home");
    mkdirSync(workspace, { recursive: true });
    writeFileSync(join(workspace, "CLAUDE.md"), "# Mine\n\nBe brief.\n");
    const request = derive(
      foreign,
      { type: "compact" },
      { home, userHome: home, workspace, tree: workspace },
      {},
    );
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
      { home, userHome: home, workspace: WORKSPACE, tree: FULL_TREE },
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
      { home, userHome: home, workspace: WORKSPACE, tree: FULL_TREE },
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
test("a compaction after the harness's own boundary carries the instruction and memory reminders before the prompt and the date after it, the prompt naming the earlier summary; an instructions or date row since the boundary withdraws its piece, one more turn since it changes only the prompt's sentence on the request itself", async () => {
  const stored = await readSession(AFTER_COMPACTION_SESSION);
  const steps = stored.trajectory.trajectories[0]?.steps ?? [];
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
    mkdirSync(dirname(memory), { recursive: true });
    writeFileSync(memory, "# Memory\n\n- Keep it short.\n");
    const placement = { home, userHome: home, workspace: WORKSPACE, tree: FULL_TREE };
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
    const values = fixtureValues(placement);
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
      expect(
        () => deriveRequest(stored, plain, { type: "compact" }, placement, values),
        anchor,
      ).toThrow(/lacks the sentences the earlier-summary passage joins/);
    }
  });
});

// A user turn on a session continued by hand after the harness's own boundary, measured in the fence at 2.1.358
// under claude-fable-5-1 (GAPS `reopening-rows`): each piece sent again follows the attachment rows since the
// boundary, a person's turn since it changing nothing; the rows before the boundary count for nothing, an
// instructions row there storing a type the derive does not lay included, which the same row since it refuses.
test("a user turn after the harness's own boundary reads the rows since it: the reminders go again without an instructions row, the date afresh without a date row and as the changed-date line with one, the model piece without a model row after the last turn, the agents listing without its row; a snapshot row since changes none of it; a row before the boundary is not read", async () => {
  const stored = await readSession(AFTER_COMPACTION_SESSION);
  const steps = stored.trajectory.trajectories[0]?.steps ?? [];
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
  await withScratch((scratch) => {
    const home = join(scratch, "home");
    const memory = join(home, memoryPath(WORKSPACE));
    mkdirSync(dirname(memory), { recursive: true });
    writeFileSync(memory, "# Memory\n\n- Keep it short.\n");
    const placement = { home, userHome: home, workspace: WORKSPACE, tree: FULL_TREE };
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
});

// Under another model string the turn after a boundary sends the environment piece whole however its rows read
// (three fenced resumes at 2.1.358, the environment row since the boundary matching the placement); the row's
// shape is still checked (GAPS `resume-announcements`).
test("a user turn after the harness's own boundary under another model string sends the environment piece whole before the model piece, with a matching environment row since the boundary too; under the session's own string that row draws nothing; a malformed row refuses under the switch", async () => {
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
    const placement = { home, userHome: home, workspace: WORKSPACE, tree: FULL_TREE };
    const systemOf = (document: SessionDocument, slots: SlotValues): string =>
      texts(
        derive(document, { type: "user", text: "Next." }, placement, slots).messages?.at(-1),
      ).join("\n\n");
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
      "isWorktree is not a boolean",
    );
  });
});

test("a compaction whose history as sent holds no response is refused by name: the summary alone, an unanswered prompt after it, and a document from elsewhere whose boundary a prompt follows unanswered", async () => {
  const stored = await readSession(AFTER_COMPACTION_SESSION);
  const steps = stored.trajectory.trajectories[0]?.steps ?? [];
  const boundary = steps.findIndex((step) => step.compaction !== undefined);
  const summaryAlone = withSteps(stored, steps.slice(0, boundary + 1));
  const unanswered = withSteps(stored, [...steps.slice(0, boundary + 1), userStep("Continue.")]);
  await withScratch((home) => {
    const placement = { home, userHome: home, workspace: WORKSPACE, tree: FULL_TREE };
    for (const document of [summaryAlone, unanswered, foreignDocument()]) {
      expect(() => derive(document, { type: "compact" }, placement, {})).toThrow(
        /holds no response, and the harness makes no model call/,
      );
    }
    expect(() => derive(stored, { type: "compact" }, placement, {})).not.toThrow();
  });
});

// Measured on 2.1.353 with HOME and CLAUDE_CONFIG_DIR apart: the skills, the memory file, and the config file holding
// the device id all come from the config directory, and nothing under the user home's `.claude` is read.
test("a real placement: the skills, the memory reminder, and the device id come from the config directory, and the same files under the user home's .claude are not read", async () => {
  const foreign = foreignDocument();
  await withScratch((userHome) => {
    const home = join(userHome, "cfg");
    const workspace = join(userHome, "work");
    const slug = projectPathToHash(workspace);
    mkdirSync(workspace, { recursive: true });
    for (const [path, text] of [
      [join(home, "skills", "mine", "SKILL.md"), "---\nname: mine\ndescription: Mine\n---\n"],
      [
        join(userHome, ".claude", "skills", "decoy", "SKILL.md"),
        "---\nname: decoy\ndescription: Decoy\n---\n",
      ],
      [
        join(home, "projects", slug, "memory", "MEMORY.md"),
        "# Memory\n\n- from the config directory\n",
      ],
      [
        join(userHome, ".claude", "projects", slug, "memory", "MEMORY.md"),
        "# Memory\n\n- from the user home\n",
      ],
      [join(home, ".claude.json"), JSON.stringify({ userID: "cfg-device" })],
      [join(userHome, ".claude.json"), JSON.stringify({ userID: "os-device" })],
    ] as const) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, text);
    }

    const request = derive(
      foreign,
      { type: "user", text: "Next." },
      { home, userHome, workspace, tree: workspace },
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
    expect(memory).not.toContain("from the user home");
    expect(rendered).toContain("cfg-device");
    expect(rendered).not.toContain("os-device");
  });
});

// The binary reads the memory file under the slug of its cwd's project root (GAPS `project`: the repository's
// main checkout, whose worktrees and subdirectories share one file; a plain directory is its own root), in the
// sandbox the root of the sandbox tree, so the entry is read from the caller's root's slug and laid under the
// sandbox's; laid under the caller's slug it would sit where the binary never looks. The other home paths are the
// same names in both placements.
test("the live layout lays the memory file from the slug of the caller's project root under the slug of the sandbox's, and the other home paths at their own", async () => {
  using scratch = tempRoot("verbatim-derive-");
  const dir = scratch.path;
  const { repository } = scratchRepositories(dir);
  const source = {
    home: join(dir, "cfg"),
    userHome: join(dir, "os"),
    workspace: join(repository, "sub"),
    tree: join(repository, "sub"),
  };
  const sandbox = {
    home: join(dir, "sandbox", "cfg"),
    userHome: join(dir, "sandbox", "os"),
    workspace: join(dir, "sandbox", "work-b"),
    tree: join(dir, "sandbox", "work-b"),
  };
  mkdirSync(sandbox.tree, { recursive: true });
  for (const [path, text] of [
    [join(source.home, memoryPath(repository)), "# Memory\n"],
    [join(source.home, "skills", "mine", "SKILL.md"), "---\nname: mine\ndescription: Mine\n---\n"],
  ] as const) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  }

  const laid = (await placementLayout(harness, source))(sandbox);

  expect(laid.map((entry) => `${entry.root}:${entry.path}`)).toEqual([
    "home:skills/mine/SKILL.md",
    `home:${memoryPath(sandbox.workspace)}`,
  ]);
  expect(memoryPath(sandbox.workspace)).not.toBe(memoryPath(repository));
  expect(memoryPath(repository)).not.toBe(memoryPath(source.workspace));
});

// A linked worktree's `.git` file points at the main checkout, and the laid copy keeps it, so the sandbox's project
// root is the main checkout once the workspace stands and the memory file lands under its slug; read before the
// copy, the empty tree would name the sandbox workspace, where the binary never looks.
test("the live sandbox lays a linked worktree's memory file under the main checkout's slug, the destination read after the workspace is laid", async () => {
  using scratch = tempRoot("verbatim-derive-");
  const { repository, linked } = scratchRepositories(scratch.path);
  const source = {
    home: join(scratch.path, "cfg"),
    userHome: join(scratch.path, "os"),
    workspace: linked,
    tree: linked,
  };
  mkdirSync(dirname(join(source.home, memoryPath(repository))), { recursive: true });
  writeFileSync(join(source.home, memoryPath(repository)), "# Memory\n");
  await using sandbox = await makeHome(
    layoutOf(harness, source),
    harness.launch.homeUnder,
    await placementLayout(harness, source),
  );

  expect(existsSync(join(sandbox.paths.home, memoryPath(repository)))).toBe(true);
  expect(existsSync(join(sandbox.paths.home, memoryPath(sandbox.paths.workspace)))).toBe(false);
});

// The system prompt names the memory directory by the project root's slug after `projects/` (measured: the root's
// under a repository's subdirectory, the cwd's under none), so the build marks it as the project slot and a request
// for another placement fills it from that slot, never from the cwd, which the prompt carries as the bare path.
test("the memory directory in a prompt is marked as the project slot's slug and filled from another placement's project root; the cwd is the bare path", () => {
  const render = rendererOf(harness);
  const built = { cwd: "/probe/repo/sub", home: "/probe/home", project: "/probe/repo" };
  const marked = findSlots(
    "memory at `/probe/home/projects/-probe-repo/memory/`; cwd /probe/repo/sub",
    built,
    render,
  );
  const other = { cwd: "/work/tree/deep", home: "/cfg", project: "/work/tree" };

  expect(marked).toEqual({
    text: "memory at `{home}/projects/{project:slug}/memory/`; cwd {cwd}",
    slots: ["cwd", "home", "project"],
  });
  expect(fillSlots(marked, other, render)).toBe(
    "memory at `/cfg/projects/-work-tree/memory/`; cwd /work/tree/deep",
  );
});

// The binary names its root resolved, so a relative or slash-ended project root has the memory file of its resolved path.
test("the memory file's path follows the resolved project root: a trailing slash or a relative spelling names the same file", () => {
  expect(memoryPath("/tmp/example-work/")).toBe(memoryPath("/tmp/example-work"));
  expect(memoryPath(".")).toBe(memoryPath(process.cwd()));
  expect(memoryPath(".")).not.toContain("/-/");
});

// Measured on 2.1.353 in the default layout, the variable unset: the binary keeps `.claude.json` beside the config
// directory under HOME, where a default install has it, not inside the config directory.
test("a default install's placement, the config directory at its place under the user home: the device id comes from the user home's .claude.json, and one inside the config directory is not read", async () => {
  const foreign = foreignDocument();
  await withScratch((userHome) => {
    const home = join(userHome, ".claude");
    const workspace = join(userHome, "work");
    mkdirSync(home, { recursive: true });
    mkdirSync(workspace, { recursive: true });
    writeFileSync(join(userHome, ".claude.json"), JSON.stringify({ userID: "os-device" }));
    writeFileSync(join(home, ".claude.json"), JSON.stringify({ userID: "cfg-device" }));

    const rendered = JSON.stringify(
      anthropic.render(
        derive(
          foreign,
          { type: "user", text: "Next." },
          { home, userHome, workspace, tree: workspace },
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
    const memoryDir = join(home, "projects", projectPathToHash(workspace), "memory");
    mkdirSync(memoryDir, { recursive: true });
    writeFileSync(join(memoryDir, "MEMORY.md"), "# Memory\n\n- likes tests\n");

    const request = derive(
      foreign,
      { type: "user", text: "Next." },
      { home, userHome: home, workspace, tree: workspace },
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

// The lines are what 2.1.353 printed for repositories authored to show each: the branch `git branch --show-current`
// names, the remote's default branch with its `origin/` cut, the user the configuration names, the short status,
// the last five commits as `git log --oneline` prints them.
test(
  "a document from elsewhere opened in a repository carries the git status after the files and before the attribution: the branch, the remote's default branch, the user, the short status, and the last commits",
  async () => {
    const foreign = foreignDocument();
    await withScratch((scratch) => {
      const placement = authoredRepository(scratch);
      const request = derive(foreign, { type: "user", text: "Next." }, placement, {});
      const opening = texts(request.messages?.at(-2));
      expect(opening.map((text) => text.slice(0, 29))).toEqual([
        "<system-reminder>\nCodebase an",
        "<system-reminder>\nAs you answ",
        "<system-reminder>\nAttribution",
        "Next.",
      ]);
      expect(opening[1]).toBe(
        [
          GIT_STATUS_OPENING,
          `This is the git status at the start of the conversation. ${GIT_STATUS_NOTE}`,
          "",
          "Current branch: main",
          "",
          "Main branch (you will usually use this for PRs): develop",
          "",
          "Git user: Example User",
          "",
          "Status:",
          " M notes.txt",
          "?? CLAUDE.md",
          "",
          "Recent commits:",
          `e3e2b05 add the greeting\n74d0105 add notes${GIT_STATUS_CLOSING}`,
        ].join("\n"),
      );
      expect(opening[1]?.endsWith("\n")).toBe(false);
      expect(texts(request.messages?.at(-1))[0]).toContain(" - Is a git repository: true");
    });
  },
  REPOSITORY_CAP,
);

// One process from the first step carried the opening's rows with the first person's turn, the git status among them
// (GAPS `continuous-history`, `git-status`): the history's first turn, composed at a later turn under the continuous
// history, reads the status the opening read, the same row the resumed opening carries, and the later turn none.
test(
  "under the continuous history the history's first turn carries the opening's git status, the row the resumed opening carries, and the later turn carries none",
  async () => {
    await withScratch((scratch) => {
      const placement = oneCommitRepository(scratch);
      const document = suiteDocument("continuous-git", [userStep("First"), agentStep("Ok")]);
      const turn = { type: "user", text: "Next." } as const;
      const resumed = derive(document, turn, placement, {});
      const continuous = derive(document, turn, placement, {}, "continuous");
      const statusIn = (messages: readonly Message[]): string[] =>
        messages
          .flatMap((message) => texts(message))
          .filter((text) => text.includes("# gitStatus"));

      const [resumedStatus, ...moreResumed] = statusIn(resumed.messages ?? []);
      expect(moreResumed).toEqual([]);
      expect(resumedStatus).toContain("Current branch: main");
      // The first person's turn is the first message, its reminders among its blocks; the context system turn
      // follows it, the environment piece reading the repository; the response and the new turn come after.
      const [first, context, ...later] = continuous.messages ?? [];
      expect(statusIn(first === undefined ? [] : [first])).toEqual([resumedStatus ?? ""]);
      expect(texts(context)[0]).toContain(" - Is a git repository: true");
      expect(statusIn(later)).toEqual([]);
    });
  },
  REPOSITORY_CAP,
);

// A response of `tokens` input tokens and ten output tokens, calling one read that answers.
function readingStep(id: string, tokens: number): Step {
  const call = toolAction(id, "Read", { file_path: "/tmp/notes.txt" }, "1\tnotes\n2\t");

  return {
    source: "agent",
    content: [{ type: "action", action_id: call.action_id }],
    actions: [call],
    stop_reason: "tools",
    metrics: { input_tokens: tokens, output_tokens: 10 },
  };
}

// The budget figures a derived request carries, in message order, wherever a budget piece or row stands.
function budgetsOf(request: Request): string[] {
  return (request.messages ?? [])
    .flatMap((message) => texts(message))
    .flatMap((text) => [...text.matchAll(/<total_tokens>(\d+) tokens left<\/total_tokens>/g)])
    .map((match) => match[1] ?? "");
}

// The harness re-anchors the budget's countdown at each person's turn and never raises the figure within one (its
// words on totalTokensReminderAfterUserTurn; fenced at 2.1.358 over a second turn whose anchor counted 1240: a reply
// of 1540 left 14999700, one of 1040 after it 14999700 still, where the first turn's 1240 from nothing had left
// 14998760), so a batch's rows carry the full budget less the most any response of the turn has counted over the
// latest response before the prompt, none before the first.
test("under the continuous history the budget after a batch of results counts the turn's peak over the response before its prompt: the first turn's from nothing, a later turn's from its predecessor, which refuses without metrics; a fall never raises the figure", async () => {
  await withScratch((scratch) => {
    const placement = { home: scratch, userHome: scratch, workspace: scratch, tree: scratch };
    const turn = { type: "user", text: "Next." } as const;
    const profile = systemTurnsProfile([...CONTEXT_PIECES, PIECES.budget, PIECES.date]);
    const steps = (closing: Step): Step[] => [
      userStep("Read it."),
      readingStep("call_1", 1200),
      closing,
      userStep("Again."),
      readingStep("call_2", 1550),
      readingStep("call_3", 1100),
      readingStep("call_4", 1400),
      readingStep("call_5", 1700),
      agentStep("Done again."),
    ];
    const derived = (document: SessionDocument): Request =>
      deriveRequest(document, profile, turn, placement, fixtureValues(placement, {}), "continuous");

    const closing: Step = {
      ...agentStep("Done."),
      metrics: { input_tokens: 1300, output_tokens: 50 },
    };
    const request = derived(suiteDocument("anchored-budget", steps(closing)));
    // The opening's budget; the first batch's, 1210 from nothing; the second prompt's; the second turn's four
    // batches over the 1350 before its prompt: 1560 counts 210, 1110 and 1410 leave the 210 standing, 1710 counts
    // 360; and the new turn's.
    expect(budgetsOf(request)).toEqual([
      "15000000",
      "14998790",
      "15000000",
      "14999790",
      "14999790",
      "14999790",
      "14999640",
      "15000000",
    ]);

    const unmetered = suiteDocument("bare-anchor", steps(omit(agentStep("Done."), ["metrics"])));
    expect(() => derived(unmetered)).toThrow(
      /^step 3's response carries no input and output token metrics, which the budget after a batch of results counts under the continuous history/,
    );
  });
});

// A detached checkout names `HEAD`, a clean tree `(clean)`, a user no configuration names no line, and no remote
// `main`; an unborn branch names itself over no commits, and a status past 2,000 characters is cut with the note.
test(
  "the git status of a detached, clean, unnamed checkout, and of an unborn branch over 250 untracked files, cut at the measured place",
  async () => {
    const foreign = foreignDocument();
    await withScratch((scratch) => {
      const placement = oneCommitRepository(scratch, "detached");
      git(placement.tree, scratch, ["checkout", "-q", "74d0105"]);
      const request = derive(foreign, { type: "user", text: "Next." }, placement, {});
      expect(texts(request.messages?.at(-2))[0]).toBe(
        [
          GIT_STATUS_OPENING,
          `This is the git status at the start of the conversation. ${GIT_STATUS_NOTE}`,
          "",
          "Current branch: HEAD",
          "",
          "Main branch (you will usually use this for PRs): main",
          "",
          "Status:",
          "(clean)",
          "",
          "Recent commits:",
          `74d0105 add notes${GIT_STATUS_CLOSING}`,
        ].join("\n"),
      );

      const many = join(scratch, "many");
      mkdirSync(many, { recursive: true });
      git(many, scratch, ["init", "-q", "-b", "main"]);
      for (let index = 1; index <= 250; index += 1) {
        writeFileSync(join(many, `f${String(index).padStart(3, "0")}.txt`), `${index}\n`);
      }
      const wide = derive(
        foreign,
        { type: "user", text: "Next." },
        { home: scratch, userHome: scratch, workspace: many, tree: many },
        {},
      );
      const [status] = texts(wide.messages?.at(-2));
      expect(status).toContain("\nCurrent branch: main\n");
      expect(status).toContain("\nStatus:\n?? f001.txt\n?? f002.txt\n");
      expect(status).toEndWith(
        [
          "?? f166.txt",
          "?? f167.",
          '... (truncated because it exceeds 2k characters. If you need more information, run "git status" using Bash)',
          "",
          `Recent commits:\n${GIT_STATUS_CLOSING}`,
        ].join("\n"),
      );
    });
  },
  REPOSITORY_CAP,
);

// The live run lays nothing under its homes but the paths the plug-in lists, so a configuration under either home
// is read by neither side: the reads switch the global and system configuration off. The broken case is the OS
// home's alone; a broken configuration under the harness home is the slot rule's reading, another file's.
test(
  "a .gitconfig under the user home or the harness home changes nothing derived: no user line, no status setting; a broken one under the user home breaks nothing",
  async () => {
    const foreign = foreignDocument();
    await withScratch((scratch) => {
      const placement = oneCommitRepository(scratch);
      writeFileSync(join(placement.tree, "loose.txt"), "loose\n");
      const expected = [
        "\nMain branch (you will usually use this for PRs): main",
        "",
        "Status:",
        "?? loose.txt",
        "",
        "Recent commits:",
        "74d0105 add notes\n",
      ].join("\n");
      const configured = "[user]\n\tname = Someone Else\n[status]\n\tshowUntrackedFiles = no\n";

      writeFileSync(join(scratch, ".gitconfig"), configured);
      expect(statusOf(foreign, placement)).toContain(expected);
      writeFileSync(join(placement.home, ".gitconfig"), configured);
      expect(statusOf(foreign, placement)).toContain(expected);

      writeFileSync(join(scratch, ".gitconfig"), "[[[\n");
      expect(statusOf(foreign, placement)).toContain(expected);
    });
  },
  REPOSITORY_CAP,
);

// A reading leaves the repository as it found it: git refreshes a stale index entry under `git status` unless the
// optional lock is declined (a touched tracked file rewrote .git/index without it).
test(
  "the derive rewrites no index: a touched tracked file leaves .git/index byte for byte",
  async () => {
    const foreign = foreignDocument();
    await withScratch(async (scratch) => {
      const placement = authoredRepository(scratch);
      const index = join(placement.tree, ".git", "index");
      const before = readFileSync(index);
      const later = new Date(Date.now() + 5_000);
      utimesSync(join(placement.tree, "hello.sh"), later, later);

      derive(foreign, { type: "user", text: "Next." }, placement, {});

      expect(readFileSync(index).equals(before)).toBe(true);
    });
  },
  REPOSITORY_CAP,
);

// The status is read with the repository's own filters off, so a tracked change a clean filter hides shows, with
// the harness's note beside it; a status git refuses outright, and a configuration with an include, plain or
// conditional, each render as unavailable before the commits (all measured on 2.1.353).
test(
  "a tracked change a clean filter hides shows with the filters off and the harness's note; a status git refuses and a configuration with an include, plain or conditional, read as unavailable before the commits",
  async () => {
    const foreign = foreignDocument();
    await withScratch((scratch) => {
      const unavailable = "\nStatus:\n(unavailable)\n\nRecent commits:\n74d0105 add notes\n";

      const filtered = oneCommitRepository(scratch, "filtered");
      git(filtered.tree, scratch, ["config", "filter.hide.clean", "printf 'probe notes\\n'"]);
      git(filtered.tree, scratch, ["config", "filter.hide.smudge", "cat"]);
      writeFileSync(join(filtered.tree, ".git", "info", "attributes"), "notes.txt filter=hide\n");
      // A change of the same length, which this git hides under the filter; whether plain git hides it is left
      // unasserted, since its size shortcut is version-bound: the pin is the derive's listing with the filter off.
      writeFileSync(join(filtered.tree, "notes.txt"), "PROBE NOTES\n");
      expect(statusOf(foreign, filtered)).toContain(
        [
          "Status:",
          " M notes.txt",
          "This status was taken with the repository's own git filters off, so a file it lists may be unchanged.",
          "",
          "Recent commits:",
          "74d0105 add notes\n",
        ].join("\n"),
      );
      // A truncated listing with a tracked change draws the note (measured); git lists tracked entries before
      // untracked ones, so the cut never hides the only tracked entry and the whole listing is the judge.
      const cut = oneCommitRepository(scratch, "cut");
      git(cut.tree, scratch, ["mv", "notes.txt", "zz.txt"]);
      git(cut.tree, scratch, ["commit", "-q", "-m", "rename"], "2026-01-02T10:00:00Z");
      git(cut.tree, scratch, ["config", "filter.pass.clean", "cat"]);
      for (let index = 1; index <= 250; index += 1) {
        writeFileSync(join(cut.tree, `f${String(index).padStart(3, "0")}.txt`), `${index}\n`);
      }
      writeFileSync(join(cut.tree, "zz.txt"), "probe notes\nmore\n");
      const past = statusOf(foreign, cut);
      expect(past).toContain("\nStatus:\n M zz.txt\n?? f001.txt\n");
      expect(past).toContain(
        [
          '... (truncated because it exceeds 2k characters. If you need more information, run "git status" using Bash)',
          "This status was taken with the repository's own git filters off, so a file it lists may be unchanged.",
          "",
          "Recent commits:",
        ].join("\n"),
      );

      // The control: the same filter over an untracked-only listing draws no note, a branch header above it or not.
      writeFileSync(join(filtered.tree, "notes.txt"), "probe notes\n");
      writeFileSync(join(filtered.tree, "loose.txt"), "loose\n");
      expect(statusOf(foreign, filtered)).toContain(
        "\nStatus:\n?? loose.txt\n\nRecent commits:\n74d0105 add notes\n",
      );
      git(filtered.tree, scratch, ["config", "status.branch", "true"]);
      expect(statusOf(foreign, filtered)).toContain(
        "\nStatus:\n## main\n?? loose.txt\n\nRecent commits:\n74d0105 add notes\n",
      );

      // A filter whose name carries `=`: the harness's own override splits at the first `=` and its status reads
      // as unavailable (measured), so the name is unavailable here before any override.
      const named = oneCommitRepository(scratch, "named");
      git(named.tree, scratch, ["config", "filter.a=b.clean", "printf 'probe notes\\n'"]);
      writeFileSync(join(named.tree, ".git", "info", "attributes"), "notes.txt filter=a=b\n");
      writeFileSync(join(named.tree, "notes.txt"), "PROBE NOTES\n");
      expect(statusOf(foreign, named)).toContain(unavailable);

      const refused = oneCommitRepository(scratch, "refused");
      git(refused.tree, scratch, ["config", "status.showUntrackedFiles", "bogus"]);
      expect(statusOf(foreign, refused)).toContain(unavailable);

      const included = oneCommitRepository(scratch, "included");
      writeFileSync(join(included.tree, ".git", "empty.cfg"), "");
      git(included.tree, scratch, ["config", "include.path", "./empty.cfg"]);
      writeFileSync(join(included.tree, "notes.txt"), "probe notes\nmore\n");
      expect(statusOf(foreign, included)).toContain(unavailable);

      const conditional = oneCommitRepository(scratch, "conditional");
      git(conditional.tree, scratch, ["config", "includeIf.gitdir:/nowhere/.path", "./none.cfg"]);
      expect(statusOf(foreign, conditional)).toContain(unavailable);
    });
  },
  REPOSITORY_CAP,
);

// Settings the harness neutralizes in its readings (measured on 2.1.353 against repositories configured for each):
// a dirty submodule worktree is ignored, color is off, the log shows no signature and re-encodes nothing, and the
// user's name is trimmed, its line gone when empty.
test(
  "a dirty submodule reads clean, forced color leaves no escapes, a signature and encoding setting leave the log plain, and the user's name is trimmed or omitted",
  async () => {
    const foreign = foreignDocument();
    await withScratch((scratch) => {
      // The submodule as `git submodule add` leaves it: a gitlink in the parent's index and the child's own
      // checkout under it, laid directly since that command is a shell script wanting more of PATH than a test has.
      const child = oneCommitRepository(scratch, "child");
      const parent = oneCommitRepository(scratch, "parent");
      const childHead = git(child.tree, scratch, ["rev-parse", "HEAD"]);
      cpSync(child.tree, join(parent.tree, "child"), { recursive: true });
      git(parent.tree, scratch, [
        "update-index",
        "--add",
        "--cacheinfo",
        `160000,${childHead},child`,
      ]);
      git(parent.tree, scratch, ["commit", "-q", "-m", "add child"], "2026-01-02T10:00:00Z");
      writeFileSync(join(parent.tree, "child", "notes.txt"), "dirty\n");
      expect(statusOf(foreign, parent)).toContain("\nStatus:\n(clean)\n");

      const colored = oneCommitRepository(scratch, "colored");
      git(colored.tree, scratch, ["config", "color.ui", "always"]);
      writeFileSync(join(colored.tree, "notes.txt"), "probe notes\nmore\n");
      const plain = statusOf(foreign, colored);
      expect(plain).toContain("\nStatus:\n M notes.txt\n\nRecent commits:\n74d0105 add notes\n");
      expect(plain).not.toContain("\u001b[");

      const configured = oneCommitRepository(scratch, "configured");
      git(configured.tree, scratch, ["config", "log.showSignature", "true"]);
      git(configured.tree, scratch, ["config", "i18n.logOutputEncoding", "ISO-8859-1"]);
      writeFileSync(join(configured.tree, "b.txt"), "b\n");
      git(configured.tree, scratch, ["add", "b.txt"]);
      git(configured.tree, scratch, ["commit", "-q", "-m", "se\u00f1or"], "2026-01-02T10:00:00Z");
      expect(statusOf(foreign, configured)).toContain(
        "\nRecent commits:\n4d0c29e se\u00f1or\n74d0105 add notes\n",
      );

      const padded = oneCommitRepository(scratch, "padded");
      git(padded.tree, scratch, ["config", "user.name", "  Leading  "]);
      expect(statusOf(foreign, padded)).toContain("\n\nGit user: Leading\n\nStatus:\n");

      const unnamed = oneCommitRepository(scratch, "unnamed");
      git(unnamed.tree, scratch, ["config", "user.name", ""]);
      expect(statusOf(foreign, unnamed)).toContain(
        "\nMain branch (you will usually use this for PRs): main\n\nStatus:\n",
      );
      expect(statusOf(foreign, unnamed)).not.toContain("Git user");
    });
  },
  REPOSITORY_CAP,
);

// The environment line as the full fixture renders it, and as a session in a repository would.
const NO_REPOSITORY_LINE = " - Is a git repository: false";
const REPOSITORY_LINE = " - Is a git repository: true";

// The full fixture's home under `home` with its main transcript recording a repository, which the fixture's own
// workspace is not: the environment row's snapshot and rendered text, the opening blob's text and its hash by the
// store's rule, and the request index's tail entry for it; the sidechain copied as it is. The session a reopening
// in a repository continues.
async function repositorySession(home: string): Promise<SessionDocument> {
  const rows = await rowsOf<Row>(FULL_SESSION);
  const inRepository = (text: string): string => text.replace(NO_REPOSITORY_LINE, REPOSITORY_LINE);
  const hashes = new Map<string, string>();
  const flipped = rows.map((row): Row => {
    if (row.type === "attachment" && isJsonObject(row.attachment.snapshot)) {
      return {
        ...row,
        attachment: {
          ...row.attachment,
          snapshot: { ...row.attachment.snapshot, isGitRepo: true },
        },
        rendered: row.rendered?.map((piece) =>
          typeof piece.content === "string"
            ? { ...piece, content: inRepository(piece.content) }
            : piece,
        ),
      };
    }
    if (row.type === "api-request-blob") {
      const { content } = row.message;
      const message = {
        ...row.message,
        content:
          typeof content === "string"
            ? inRepository(content)
            : content.map((block) =>
                typeof block.text === "string"
                  ? { ...block, text: inRepository(block.text) }
                  : block,
              ),
      };
      const hash = messageHash(message);
      hashes.set(row.hash, hash);

      return { ...row, hash, message };
    }

    return row;
  });
  const retailed = flipped.map(
    (row): Row =>
      row.type === "api-request"
        ? { ...row, tail: row.tail.map((hash) => hashes.get(hash) ?? hash) }
        : row,
  );

  return readSession(await fullHomeWith(home, "main", retailed));
}

// The turn after the harness's own compaction gets the git status again, its first sentence naming the compaction
// (measured on the after-compaction suite: four characters longer, the rest alike).
test(
  "the first turn after the harness's own compaction carries the git status again, worded for the compaction, before the attribution",
  async () => {
    await withScratch(async (scratch) => {
      const placement = { ...authoredRepository(scratch), workspace: WORKSPACE };
      const document = await repositorySession(placement.home);
      // The session's environment as its rows record it, the repository among it, so the reopening announces no change.
      const request = derive(document, { type: "user", text: "And now?" }, placement, {
        ...FULL_SLOTS,
        git: "true",
      });
      const reopening = texts(request.messages?.[4]);
      expect(reopening.map((text) => text.slice(0, 29))).toEqual([
        "<system-reminder>\nCodebase an",
        "<system-reminder>\nAs you answ",
        "<system-reminder>\nAttribution",
        "<local-command-caveat>The com",
        "<local-command-stdout>Session",
        "<system-reminder>\n[SYSTEM NOT",
        "And now?",
      ]);
      expect(reopening[1]).toStartWith(
        `${GIT_STATUS_OPENING}\nThis is the git status after the conversation was compacted. ${GIT_STATUS_NOTE}\n\nCurrent branch: main\n`,
      );
      // A session_context row since the boundary withdraws the status, one before it does not (GAPS `reopening-rows`).
      const contextRow = {
        type: "session_context",
        context: "# gitStatus\nCurrent branch: main\n",
      };
      const statusOf = (document: SessionDocument): string[] =>
        texts(
          derive(document, { type: "user", text: "And now?" }, placement, {
            ...FULL_SLOTS,
            git: "true",
          }).messages?.[4],
        ).filter((text) => text.startsWith(GIT_STATUS_OPENING));
      expect(statusOf(withRows(document, [contextRow]))).toEqual([]);
      expect(statusOf(withRowsBeforeCompaction(document, [contextRow]))).toHaveLength(1);
    });
  },
  REPOSITORY_CAP,
);

// A compaction on a session the harness opens carries the instruction files and the git status before the prompt
// (measured on written one-exchange sessions in a repository, the prompt standing alone after the response), the
// date after it as before.
test(
  "a compact turn on a session the harness never opened, in a repository, carries the git status before the prompt and the date after it",
  async () => {
    const exchange = suiteDocument("probe-fresh", [userStep("Say hello."), agentStep("Hello.")]);
    await withScratch((scratch) => {
      const placement = authoredRepository(scratch);
      const request = derive(exchange, { type: "compact" }, placement, {});
      const messages = request.messages ?? [];
      expect(messages.map((message) => message.role)).toEqual([
        "user",
        "assistant",
        "user",
        "user",
      ]);
      expect(messages[3]).toMatchObject({ extras: { role: "system" } });
      const [instructions, status, prompt] = texts(messages[2]);
      expect(texts(messages[2])).toHaveLength(3);
      expect(instructions).toStartWith("<system-reminder>\nCodebase and user instructions");
      expect(status).toStartWith(
        `${GIT_STATUS_OPENING}\nThis is the git status at the start of the conversation.`,
      );
      expect(status).toEndWith("</system-reminder>\n");
      expect(prompt).toBe(COMPACTION_PROMPT_BARE);
      expect(texts(messages[3])).toEqual([`Today's date is ${localDate()}.`]);

      // The prompt joining the last call's results: the instruction files fold into the result, the status stays a
      // block before the prompt (a fenced compaction of a written session in a repository).
      const joined = derive(conversation(1), { type: "compact" }, placement, {}).messages ?? [];
      const results = joined.at(-2);
      expect(results?.parts.map((part) => part.type)).toEqual(["tool_result", "text", "text"]);
      const result = results?.parts[0];
      const folded = result?.type === "tool_result" ? (result.parts ?? []).at(-1) : undefined;
      expect(folded?.type === "text" ? folded.text : "").toContain(
        "<system-reminder>\nCodebase and user instructions",
      );
      expect(texts(results)[0]).toStartWith(
        `${GIT_STATUS_OPENING}\nThis is the git status at the start of the conversation.`,
      );
      expect(texts(results)[1]).toBe(COMPACTION_PROMPT_BARE);

      // A session holding a boundary words the status for the compaction, one the harness never opened too.
      const compacted =
        derive(answeredForeign(), { type: "compact" }, placement, {}).messages ?? [];
      const compactedStatus = texts(compacted.at(-2)).find((text) =>
        text.startsWith(GIT_STATUS_OPENING),
      );
      expect(compactedStatus).toStartWith(
        `${GIT_STATUS_OPENING}\nThis is the git status after the conversation was compacted.`,
      );
    });
  },
  REPOSITORY_CAP,
);

test("a reminder for a file the placement lacks is left out rather than quoted empty", async () => {
  const foreign = foreignDocument();
  await withScratch((scratch) => {
    const request = derive(
      foreign,
      { type: "user", text: "Next." },
      { home: scratch, userHome: scratch, workspace: scratch, tree: scratch },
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
      { home: scratch, userHome: scratch, workspace: scratch, tree: scratch },
      slots,
    );
    expect(request.model).toBe("other-model");
    const turn = texts(request.messages?.at(-1))[0] ?? "";
    expect(turn).toContain("You are powered by the model other-model.");
    expect(turn).toEndWith("Today's date is 2026-03-04.");
  });
});

// The environment piece's listing of the current line's model ids (the 2.1.358 sentence, its dash as the binary
// spells it) names four ids and, as whole words, their prefixes (`claude-sonnet-5` inside `'claude-sonnet-5-6'`,
// `-` being no word character): the harness's own prose, cloned by the derive, which the plug-in names so the census
// passes over it through the registered harness, since a site there would fill a listed id with the slot's value
// (GAPS `model`).
test("the model-IDs listing is prose: a build under a listed string or a prefix of one lists no undeclared site in the prompt or the system leaves, and no prose or a listing past the pattern lists both", () => {
  const listing =
    "Model IDs \u2014 Fable 5.2: 'claude-fable-5-2', Opus 5.6: 'claude-opus-5-6', Sonnet 5.6: 'claude-sonnet-5-6', Haiku 5.5: 'claude-haiku-5-5'.";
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
          body: { model: "{model}", system: [{ type: "text", text }] },
        },
        compact: null,
        members: {},
        process: null,
      },
    };
    const values = {
      prompt: { model },
      turn: { model },
      compact: { model },
      members: {},
      process: { model },
    };

    return undeclaredSites(marked, values, render, undefined, prose).map(
      (site) => undeclaredSiteGap(site).note,
    );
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
});

test("a session whose last request follows the opening attachments gets one system turn, not two", async () => {
  const lines = readFileSync(FULL_SESSION, "utf8").split("\n");
  const firstResponse = lines.findIndex((line) => line.includes('"type":"assistant"'));
  await withScratch(async (home) => {
    const dir = join(home, "projects", projectPathToHash(WORKSPACE));
    mkdirSync(dir, { recursive: true });
    const path = join(dir, "11111111-1111-4111-8111-111111111111.jsonl");
    writeFileSync(path, `${lines.slice(0, firstResponse + 2).join("\n")}\n`);
    const request = derive(
      withRows(await readSession(path), LISTING_ATTACHMENTS),
      { type: "user", text: "Go on." },
      { home, userHome: home, workspace: WORKSPACE, tree: FULL_TREE },
      { model: SESSION_MODEL },
    );
    // The cut ends in the first Read call with no result row, which the resume answers (GAPS `dangling-call`).
    const roles = (request.messages ?? []).map((message) => message.extras?.role ?? message.role);
    expect(roles).toEqual(["user", "system", "assistant", "user", "assistant", "user"]);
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
      userHome: home,
      workspace,
      tree: workspace,
    });
    const back = await readSession(written.paths[0] ?? "");
    const request = derive(
      back,
      { type: "user", text: "Next." },
      { home, userHome: home, workspace, tree: workspace },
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
    const placement = { home, userHome: home, workspace, tree: workspace };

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
      { home, userHome: home, workspace: WORKSPACE, tree: FULL_TREE },
      { model: SESSION_MODEL },
    );
    const messages = request.messages ?? [];
    expect(texts(messages[0])[0]).toStartWith("This session is being continued");
    expect(
      messages.slice(1).map((message) => message.parts.map((part) => part.type).join("+")),
    ).toEqual(["tool_call", "tool_result", "text", "text+text+text+text+text+text", "text"]);
    expect(texts(messages[3])).toEqual(["The folder is missing; the count is delegated."]);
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
      { home, userHome: home, workspace: WORKSPACE, tree: FULL_TREE },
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
  const foreign = answeredForeign();
  await withScratch((scratch) => {
    const home = join(scratch, "home");
    const workspace = join(scratch, "work");
    mkdirSync(workspace, { recursive: true });
    writeFileSync(join(workspace, "CLAUDE.md"), "# Mine\n\nBe brief.\n");
    const request = derive(
      foreign,
      { type: "compact" },
      { home, userHome: home, workspace, tree: workspace },
      {},
    );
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

    const edit = (index: number, text: string) =>
      planted(read, ["trajectories", 0, "steps", index, "content"], [{ type: "text", text }]);
    const prompt = derive(
      edit(0, "An edited first prompt."),
      { type: "user", text: "Next." },
      { home, userHome: home, workspace: WORKSPACE, tree: FULL_TREE },
      {},
    );
    expect(texts(prompt.messages?.[0]).at(-1)).toBe("An edited first prompt.");
    const reply = derive(
      edit(7, "An edited reply."),
      { type: "user", text: "Next." },
      { home, userHome: home, workspace: WORKSPACE, tree: FULL_TREE },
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
    const placement = { home, userHome: home, workspace: WORKSPACE, tree: FULL_TREE };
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
      { home: scratch, userHome: scratch, workspace: scratch, tree: scratch },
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
      { home: scratch, userHome: scratch, workspace: scratch, tree: scratch },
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
      { home: scratch, userHome: scratch, workspace: scratch, tree: scratch },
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
    const placement = { home: scratch, userHome: scratch, workspace: scratch, tree: scratch };
    for (const [version, text, suffix] of measured) {
      const opened = openingWith(foreign, text);
      const versioned = headerAt(profile(), version);
      const next = deriveRequest(
        opened,
        versioned,
        { type: "user", text: "Next." },
        placement,
        fixtureValues(placement, {}),
      );
      const compact = deriveRequest(
        opened,
        versioned,
        { type: "compact" },
        placement,
        fixtureValues(placement, {}),
      );
      expect(header(next)).toContain(`cc_version=${version}.${suffix}; cc_entrypoint=`);
      expect(header(compact)).toContain(`cc_version=${version}.${suffix}; cc_entrypoint=`);
    }

    const empty = openingWith(foreign, "", 0);
    const fresh = deriveRequest(
      empty,
      headerAt(profile(), "2.1.353"),
      { type: "user", text: "Say hello." },
      placement,
      fixtureValues(placement, {}),
    );
    expect(header(fresh)).toContain("cc_version=2.1.353.741;");

    const full = { ...placement, workspace: WORKSPACE, tree: FULL_TREE };
    const session = await readSession(FULL_SESSION);
    for (const [version, suffix] of summaries) {
      const compacted = deriveRequest(
        session,
        headerAt(profile(), version),
        { type: "user", text: "And now?" },
        full,
        fixtureValues(full, {}),
      );
      expect(header(compacted)).toContain(`cc_version=${version}.${suffix};`);
    }
  });
});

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
    boundaryStep(),
    ...Array.from({ length: after }, (_, at) => agentStep(`After ${at + 1}.`)),
  ];

  return suiteDocument("boundary-doc", steps);
}

// The count restarts after a task call's own row (the blocks after it in the same response count) and at a
// compaction boundary, a written one as the harness's own (measured under claude-sonnet-4-5: ten rows, a written
// boundary, one row, a turn drew no reminder; the same eleven rows without the boundary drew it). With a task on
// file the reminder carries the list after the cloned text, as 2.1.353 renders it (GAPS `task-list`).
test("the task reminder's count restarts after a task call's row, counting the blocks after it, and at a compaction boundary; a task on file puts the list after the text", async () => {
  await withScratch((scratch) => {
    const placement = { home: scratch, userHome: scratch, workspace: scratch, tree: scratch };
    const turn = { type: "user", text: "Next." } as const;
    const profile = remindersProfile("claude-sonnet-4-5");
    const lastTexts = (document: SessionDocument): string[] =>
      texts(
        deriveRequest(
          document,
          profile,
          turn,
          placement,
          fixtureValues(placement, { model: "claude-sonnet-4-5" }),
        ).messages?.at(-1),
      );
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
    const placement = { home: scratch, userHome: scratch, workspace: scratch, tree: scratch };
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

function wireRoles(request: Request): (JsonValue | undefined)[] {
  return wireMessagesOf(request).map((message) => message.role);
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
    const opening = deriveRequest(
      suiteDocument("empty-doc", []),
      controlled,
      turn,
      placement,
      fixtureValues(placement, {}),
    );
    expect(wireRoles(opening)).toEqual(["user", "system"]);
    expect(controlsOf(opening)).toEqual([undefined, CONTROL]);
    expect(texts(opening.messages?.[1])[0]).toStartWith(PIECES.environment);
    expect(texts(opening.messages?.[1])[0]).toEndWith(PIECES.date);

    // A history verbatim wrote: the response follows the first prompt, so a content-less message stands between;
    // the unanswered result draws the harness's own response before the turn.
    const history = deriveRequest(
      conversation(1),
      controlled,
      turn,
      placement,
      fixtureValues(placement, {}),
    );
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

    // After the harness's own compaction the summary is the first message and a preserved response follows it;
    // the fixture's rows record high through `effort`, so the control carries the session's own over the profile's.
    const reopened = deriveRequest(
      await readSession(FULL_SESSION),
      controlled,
      { type: "user", text: "And now?" },
      fixturePlacement,
      fixtureValues(fixturePlacement, {}),
    );
    expect(texts(reopened.messages?.[0])[0]).toStartWith("This session is being continued");
    expect(wireRoles(reopened).slice(0, 3)).toEqual(["user", "system", "assistant"]);
    const reopenedControls = controlsOf(reopened);
    expect(reopenedControls[1]).toEqual({ effort: "high" });
    expect(reopenedControls.filter((control) => control !== undefined)).toHaveLength(1);
    expect(reopened.messages?.[1]?.parts).toEqual([]);

    // The compaction prompt: the inserted message carries the compaction body's control and nothing else; the cache
    // mark stays on the message before the prompt's, past the inserted one; the date follows the prompt as its own
    // system turn.
    const compact = deriveRequest(
      conversation(1),
      controlled,
      { type: "compact" },
      placement,
      fixtureValues(placement, {}),
    );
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
      fixtureValues(placement, {}),
    );
    expect(wireRoles(plain)).toEqual(["user", "assistant", "user", "assistant", "user", "system"]);
    expect(controlsOf(plain)).toEqual(Array(6).fill(undefined));
  });
});

// The auto-mode note (the harness's `auto_mode` row), measured on 2.1.353 under claude-opus-5-5 and
// claude-fable-5-1: a system-side piece between the skills listing and the date, sent as the date is on a user turn
// and never on a compaction, in the wording the session's permission mode gives it (bypass in the fence; auto on a
// session the harness wrote in it).
const AUTO_MODE_NOTE =
  "While auto mode is active:\n\nStop and ask the user when a rule blocks the work.";

// The texts of every message of the request, joined.
function requestText(request: Request): string {
  return (request.messages ?? []).flatMap(texts).join("\n");
}

test.each([PIECES.autoMode, AUTO_MODE_NOTE])(
  "the auto-mode note a system turn carries goes out at the opening after the listings, again after the harness's compaction with the date, not with a compaction prompt, which carries the date alone, nor on one more turn of a session with the row: %s",
  async (note) => {
    await withScratch(async (scratch) => {
      const { placement, fixturePlacement } = placementsUnder(scratch);
      const noted = systemTurnsProfile([...CONTEXT_PIECES, note, PIECES.date]);
      const turn = { type: "user", text: "Next." } as const;
      const tail = `${note}\n\n${PIECES.date}`;

      const opening = texts(
        deriveRequest(
          conversation(1),
          noted,
          turn,
          placement,
          fixtureValues(placement, {}),
        ).messages?.at(-1),
      );
      expect(opening).toHaveLength(1);
      expect(opening[0]).toStartWith(PIECES.environment);
      expect(opening[0]).toEndWith(`${PIECES.skills}\n\n${tail}`);

      // The carried rows sit after the last response and before the boundary, which is not read: they ride as the
      // compaction's tail (Composer#addCompaction), so the note row's own rendering heads the system turn, and the
      // listings, the model piece, and the note go out again after it.
      const reopened = deriveRequest(
        withRowsBeforeCompaction(await readSession(FULL_SESSION), CARRIED_ROWS),
        underSessionModel(noted),
        { type: "user", text: "And now?" },
        fixturePlacement,
        fixtureValues(fixturePlacement, {}),
      );
      expect(texts(reopened.messages?.at(-1))).toHaveLength(1);
      expect(texts(reopened.messages?.at(-1))[0]).toStartWith(
        `${PIECES.autoMode}\n\n${PIECES.model}`,
      );
      expect(texts(reopened.messages?.at(-1))[0]).toEndWith(`${PIECES.skills}\n\n${tail}`);

      const compact = deriveRequest(
        conversation(1),
        noted,
        { type: "compact" },
        placement,
        fixtureValues(placement, {}),
      );
      expect(texts(compact.messages?.at(-1))).toEqual([PIECES.date]);

      const continuing = deriveRequest(
        withRows(await readSession(await beforeCompaction(scratch)), CARRIED_ROWS),
        underSessionModel(noted),
        turn,
        fixturePlacement,
        fixtureValues(fixturePlacement, {}),
      );
      // The turn's own system turn carries no note; the row's rendering, the fixture profile's note whichever one
      // the profile here shows, stands before the last response.
      expect(texts(continuing.messages?.at(-1)).join("\n\n")).not.toContain(note);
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
      deriveRequest(
        conversation(1),
        noteFirst,
        turn,
        placement,
        fixtureValues(placement, {}),
      ).messages?.at(-1),
    );
    expect(opening[0]).toEndWith(`${PIECES.skills}\n\n${tail}`);

    const reopened = deriveRequest(
      withRowsBeforeCompaction(await readSession(FULL_SESSION), CARRIED_ROWS),
      underSessionModel(noteFirst),
      { type: "user", text: "And now?" },
      fixturePlacement,
      fixtureValues(fixturePlacement, {}),
    );
    expect(texts(reopened.messages?.at(-1))[0]).toEndWith(`${PIECES.skills}\n\n${tail}`);

    const continuing = deriveRequest(
      withRows(await readSession(await beforeCompaction(scratch)), CARRIED_ROWS),
      underSessionModel(noteFirst),
      turn,
      fixturePlacement,
      fixtureValues(fixturePlacement, {}),
    );
    expect(texts(continuing.messages?.at(-1))).toEqual([PIECES.budget]);
  });
});

// The row the harness carries over its own compaction (`carried`, kept unrendered) counts for nothing: the next turn
// sends the note again with a rendered row of its own, after the model row and before the budget (a build at
// 2.1.358 under claude-fable-5-1, the after-compaction suite's fourth turn); a rendered row since the boundary, as
// the row helpers plant the note's, withdraws it, and the carried row itself renders nothing.
test("a user turn after the harness's own boundary sends the note again over the unrendered auto_mode row the compaction carries, between the listings and the budget; a rendered row since the boundary withdraws it", async () => {
  await withScratch(async (scratch) => {
    const { fixturePlacement } = placementsUnder(scratch);
    const noteFirst = systemTurnsProfile([
      ...CONTEXT_PIECES,
      PIECES.autoMode,
      PIECES.budget,
      PIECES.date,
    ]);
    const stored = await readSession(AFTER_COMPACTION_SESSION);
    const steps = stored.trajectory.trajectories[0]?.steps ?? [];
    const afterSummary = steps.findIndex((step) => step.compaction !== undefined) + 1;
    const carried = withStepsBefore(
      stored,
      [attachmentStep("carried", { ...NOTE_ROW, carried: true })],
      afterSummary,
    );
    const rendered = withRowsBefore(stored, [NOTE_ROW], afterSummary);
    const request = (document: SessionDocument): Request =>
      deriveRequest(
        document,
        underSessionModel(noteFirst),
        { type: "user", text: "Next." },
        fixturePlacement,
        fixtureValues(fixturePlacement, {}),
      );
    const system = (derived: Request): string => texts(derived.messages?.at(-1)).join("\n\n");

    const overCarried = request(carried);
    expect(system(overCarried)).toEndWith(
      `${PIECES.skills}\n\n${PIECES.autoMode}\n\n${PIECES.budget}\n\n${PIECES.date}`,
    );
    expect(requestText(overCarried)).toIncludeRepeated(PIECES.autoMode, 1);
    const overRendered = request(rendered);
    expect(system(overRendered)).toEndWith(
      `${PIECES.skills}\n\n${PIECES.budget}\n\n${PIECES.date}`,
    );
    expect(requestText(overRendered)).toIncludeRepeated(PIECES.autoMode, 1);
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
      texts(
        deriveRequest(
          conversation(1),
          profile,
          turn,
          placement,
          fixtureValues(placement, {}),
        ).messages?.at(-1),
      );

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
      return (
        deriveRequest(document, profile, turn, placement, fixtureValues(placement, {})).messages ??
        []
      )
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

    const withRules = deriveRequest(
      openedByHarness(true),
      profile,
      turn,
      placement,
      fixtureValues(placement, {}),
    );
    expect(texts(withRules.messages?.[0])).toEqual([
      wrapped(`## Auto mode rules\n${RULES_TEXT}`),
      wrapped(INSTRUCTIONS_TEXT),
      `${wrapped(GIT_CONTEXT)}\n`,
      "Read it.",
    ]);
    expect(withRules.messages?.[0]?.parts[0]?.origin).toEqual({ from: "step", step: 2 });
    expect(texts(withRules.messages?.[1])).toEqual([`${PIECES.environment}\n\n${PIECES.date}`]);

    // The control: without the row, the list is the two reminders, the seam still on the second.
    const without = deriveRequest(
      openedByHarness(false),
      profile,
      turn,
      placement,
      fixtureValues(placement, {}),
    );
    expect(texts(without.messages?.[0])).toEqual([
      wrapped(INSTRUCTIONS_TEXT),
      `${wrapped(GIT_CONTEXT)}\n`,
      "Read it.",
    ]);

    // Two file-reference notes take the seam between them, the second none before the next reminder.
    const noted = deriveRequest(
      fileNotes(),
      profile,
      turn,
      placement,
      fixtureValues(placement, {}),
    );
    expect(texts(noted.messages?.[0])).toEqual([
      `${wrapped(NOTE_A)}\n`,
      wrapped(NOTE_B),
      `${wrapped(GIT_CONTEXT)}\n`,
      "Read it.",
    ]);
  });
});

// The last recorded effort the launcher reads off the session as `profile` writes `document` under `home`.
async function writtenEffort(
  document: SessionDocument,
  profile: Profile,
  home: string,
): Promise<string | undefined> {
  const written = await writeChecked(document, profile, {
    home,
    userHome: home,
    workspace: WORKSPACE,
    tree: WORKSPACE,
  });

  return lastRowEffort(await rowsOf<StoreRow>(written.paths[0] ?? ""));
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

// The per-turn control's value follows the session's own rows (hand-authored sessions at xhigh checked under the
// fence's high on 2.1.353): a turn's effort is the last effort the rows the writer gives the response that answered
// it record (response-rows.test.ts pins which field a row records it in), the new turn's the session's last, which
// the launcher passes as `--effort` off the written file (the profile's where the session has none); the control
// goes on the system message after a user message whose effort
// differs from the one before, a system message with no content inserted where none follows, the first message's
// always; the body's own control follows the session's effort too. The written file is the control: the launcher
// reads it, so the derive's effort and the file's last must agree, a fresh response (the exemplar's rows) and an
// unanswered prompt (no response row) included.
test("the per-turn control takes each turn's effort as the writer's rows record it: a control where a turn's differs, inserted empty where none follows, the written file's last on the new turn and the body", async () => {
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
    const two = deriveRequest(
      twoTurns,
      atMedium,
      turn,
      fixturePlacement,
      fixtureValues(fixturePlacement, {}),
    );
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
    const answered = deriveRequest(
      fresh,
      atMedium,
      turn,
      fixturePlacement,
      fixtureValues(fixturePlacement, {}),
    );
    expect(controlsSet(answered)).toEqual([{ effort: "xhigh" }, CONTROL]);
    expect(bodyEffortOf(answered)).toBe("medium");
    expect(await written(fresh, "written-b")).toBe("medium");

    // A response whose two rows carry high (the first in the file) then xhigh, read by a reader that lists its
    // record's entries last row first, the other responses' rows recording high through `effort`: the writer
    // restores the rows in file order, so that turn's control says xhigh (reversed, its last row would say high and
    // no control would change) and the session's effort is the later rows' high, the derive's and the file's alike.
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
    const reversedRequest = deriveRequest(
      reversedDocument,
      atMedium,
      turn,
      fixturePlacement,
      fixtureValues(fixturePlacement, {}),
    );
    expect(controlsSet(reversedRequest)).toEqual([
      { effort: "high" },
      { effort: "xhigh" },
      { effort: "high" },
    ]);
    expect(bodyEffortOf(reversedRequest)).toBe("high");
    expect(await written(reversedDocument, "written-d")).toBe("high");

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
    const grownRequest = deriveRequest(
      grown,
      atMedium,
      turn,
      fixturePlacement,
      fixtureValues(fixturePlacement, {}),
    );
    expect(bodyEffortOf(grownRequest)).toBe((await written(grown, "written-e")) ?? "");

    // An unanswered prompt after rows at xhigh writes no response row: the session stays at xhigh, the harness's
    // own answer carries no effort of its own, and the body says xhigh, as the file does.
    const pending = appended(atXhigh, [userStep("Thanks.")]);
    const unanswered = deriveRequest(
      pending,
      atMedium,
      turn,
      fixturePlacement,
      fixtureValues(fixturePlacement, {}),
    );
    expect(controlsSet(unanswered)).toEqual([{ effort: "xhigh" }]);
    expect(bodyEffortOf(unanswered)).toBe("xhigh");
    expect(await written(pending, "written-c")).toBe("xhigh");

    // A document with no rows of its own: every response is written from the exemplar, so the first message's
    // control alone goes out (as the 5-5 builds measured) and the body is at the exemplar's effort.
    const bare = deriveRequest(
      conversation(1),
      atMedium,
      turn,
      placement,
      fixtureValues(placement, {}),
    );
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
    const dir = join(scratch, "projects", projectPathToHash(WORKSPACE));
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
      setInUnsafe(withMode("bypassPermissions"), [result, "permissionMode"], "auto"),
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

// Measured in a user file at an opening (GAPS `settings-files`): the two strings replaced the reminder's commit and
// PR lines, one empty string dropped its heading pair, both empty dropped the block, the seam newline then on the
// block before it. On a turn after the opening the harness sent the reminder again with the strings, the stored row
// holding the model's own lines, and both empty its withdrawal over such a row (GAPS `listings`); a compaction's
// request carries no reminder of the turn's. A reminder without a heading is unmeasured.
test(
  "the attribution strings replace the reminder's two lines at an opening, an empty one drops its pair, both empty drop the block; a later turn " +
    "announces them where its row holds other lines, both empty the withdrawal over a row; a headless reminder refuses",
  async () => {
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
        ["request", "turn", "body", "messages", 0, "content", 3, "text"],
        (text: string) => text.replace(`${prHeading}\n`, ""),
      ) as Profile;
      set(files.user, { attribution: { commit: "Probe trailer", pr: "Probe footer" } });
      expect(() =>
        deriveRequest(
          foreign,
          headless,
          { type: "user", text: "Next." },
          placement,
          fixtureValues(placement, {}),
        ),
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
      expect(turnOf(continuing)).toEqual([withStrings, UNFINISHED, "Next."]);
      expect(turnOf(stored(PROFILE_ATTRIBUTION_LINES))).toEqual([withStrings, UNFINISHED, "Next."]);
      expect(turnOf(stored({ commit: "Probe trailer", pr: "Probe footer" }))).toEqual([
        UNFINISHED,
        "Next.",
      ]);
      strings("", "Probe footer");
      expect(turnOf(stored(PROFILE_ATTRIBUTION_LINES))).toEqual([
        reminderOf(opener, prHeading, "Probe footer"),
        UNFINISHED,
        "Next.",
      ]);
      expect(turnOf(stored({ commit: "", pr: "Probe footer" }))).toEqual([UNFINISHED, "Next."]);
      strings("Probe trailer\nsecond line", "Probe footer");
      expect(turnOf(stored({ commit: "Probe trailer\nsecond line", pr: "Probe footer" }))).toEqual([
        UNFINISHED,
        "Next.",
      ]);
      expect(turnOf(stored({ commit: "Probe trailer", pr: "Probe footer" }))).toEqual([
        reminderOf(opener, commitHeading, "Probe trailer\nsecond line", prHeading, "Probe footer"),
        UNFINISHED,
        "Next.",
      ]);
      strings(prHeading, "");
      expect(turnOf(stored({ commit: prHeading, pr: "" }))).toEqual([UNFINISHED, "Next."]);
      // The reopening: the fixture's compacted session with the harness's attribution row before the boundary.
      strings("Probe trailer", "Probe footer");
      const compacted = withRowsBeforeCompaction(lab.stored(), [ATTRIBUTION_ATTACHMENT]);
      expect(texts(at(compacted, lab.fixturePlacement).messages?.at(-2))).toContainEqual(
        withStrings,
      );
      const compaction = (document: SessionDocument): Request =>
        deriveRequest(
          document,
          lab.profile,
          { type: "compact" },
          lab.fixturePlacement,
          fixtureValues(lab.fixturePlacement, {}),
        );
      for (const document of [continuing, answeredForeign()]) {
        expect(JSON.stringify(compaction(document))).not.toContain("Probe trailer");
      }
      // Both empty: the harness withdraws its earlier guidance over a row, in these words (two fenced resumes at
      // 2.1.353), and sends nothing where no row stands or where it reopens the session.
      strings("", "");
      expect(turnOf(stored(PROFILE_ATTRIBUTION_LINES))).toEqual([
        `${wrapped("From here on, do not add attribution lines to git commit messages or pull request descriptions (this replaces Claude Code's own earlier attribution guidance, such as a previous copy of this reminder, and applies even if a CLAUDE.md or memory rule asks for attribution lines).")}\n`,
        UNFINISHED,
        "Next.",
      ]);
      expect(turnOf(continuing)).toEqual([UNFINISHED, "Next."]);
      expect(JSON.stringify(at(compacted, lab.fixturePlacement))).not.toContain("attribution");
    });
  },
);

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
        members: lab.profile.request.members,
        process: lab.profile.request.process,
      },
    };
    const under = (document: SessionDocument, turn: Turn): string[] =>
      lab.toolNames(
        deriveRequest(
          document,
          switched,
          turn,
          lab.fixturePlacement,
          fixtureValues(lab.fixturePlacement, {}),
        ),
      );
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
      fixtureValues(lab.fixturePlacement, {}),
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
      deriveRequest(
        foreign,
        deferred,
        { type: "user", text: "Next." },
        lab.placement,
        fixtureValues(lab.placement, {}),
      ),
    ).toThrow(/listing the Workflow tool among the deferred tools/);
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
      fixtureValues(fixturePlacement, {}),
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
test(
  "a pending tool result under an uncommitted max-turns stop takes the new turn into its message: no synthetic response, the reminder rows " +
    "folded into the result, the attribution and the text as blocks, on the recorded day and a later one",
  async () => {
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
  },
);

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
    expect(() =>
      deriveRequest(foreign, aliased, turn, placement, fixtureValues(placement, {})),
    ).toThrow("the alias sonnet resolves to");
  });
});

// The background agents a resume names as launched and never heard back from (GAPS `resume-announcements`),
// measured in the fence at 2.1.353 under fable on hand-authored sessions: one reminder, the last block before the
// turn's text, after the attribution, on a continuing turn and on the turn after the harness's own compaction, the
// agents in their result rows' order; a stored task notification naming the id, bare or in the harness's reminder,
// silences it (the id anywhere in a text holding a notification, never a bare id, measured at 2.1.358), one naming
// another id does not, a compaction request carries none, and a launch whose output an edit
// changed launches nothing, since the write drops its marker, and a marker short of its description refuses by row.
// Nothing but this test holds the derive to the wording.
const SEVERAL_NOTE =
  "<note>They were running when the previous Claude Code process exited and did not complete. Their in-process state was lost. Check each agent's worktree/output for partial work before assuming the tasks landed.</note>";
const NOTES_THEN_BYTES = [
  `${NOTIFICATION_REMINDER_OPENING}<task-notification>`,
  "<task-id>aaaa000000000001</task-id>",
  "<task-id>aaaa000000000002</task-id>",
  "<status>failed</status>",
  `<summary>2 background agents didn't finish before the previous session ended: "Count the notes" (aaaa000000000001), "Count the bytes" (aaaa000000000002).</summary>`,
  SEVERAL_NOTE,
  "</task-notification>",
  "</system-reminder>",
  "",
].join("\n");
const BYTES_THEN_NOTES = [
  `${NOTIFICATION_REMINDER_OPENING}<task-notification>`,
  "<task-id>aaaa000000000002</task-id>",
  "<task-id>aaaa000000000001</task-id>",
  "<status>failed</status>",
  `<summary>2 background agents didn't finish before the previous session ended: "Count the bytes" (aaaa000000000002), "Count the notes" (aaaa000000000001).</summary>`,
  SEVERAL_NOTE,
  "</task-notification>",
  "</system-reminder>",
  "",
].join("\n");
// The notification the harness stores when a background agent finishes, as a user row's text.
const DELIVERED = (id: string): string =>
  `<task-notification>\n<task-id>${id}</task-id>\n<tool-use-id>toolu_004</tool-use-id>\n<status>completed</status>\n<summary>Agent "Count the notes" completed</summary>\n<result>One line, twelve bytes.</result>\n</task-notification>`;

// A stored notification as the reader keeps the harness's meta user row: a system step over the row's text.
function notificationStep(text: string): Step {
  const row = { type: "user", uuid: "notification-row", isMeta: true } as unknown as StoreRow;

  return { source: "system", content: [{ type: "text", text }], extensions: kept(row) };
}

/** A row of the full fixture's file, by the fields the launches below read and copy. */
type LaunchRow = StoreRow & {
  readonly uuid: string;
  readonly subtype?: string;
  readonly message?: JsonObject;
  readonly toolUseResult?: JsonObject;
};

// The row holding the call of tool `name`, the fixture's one call per row.
function callRowIndex(rows: readonly LaunchRow[], name: string): number {
  return rows.findIndex(
    (row) =>
      row.type === "assistant" && JSON.stringify(row.message?.content).includes(`"name":"${name}"`),
  );
}

function resultRowIndex(rows: readonly LaunchRow[], id: string): number {
  return rows.findIndex((row) => row.type === "user" && resultIdsOf(row)[0] === id);
}

// The full fixture's rows before its compaction as `cut` leaves them, written under `home` and read back, so the
// rows link and digest as a file's do.
async function cutSession(
  home: string,
  cut: (rows: readonly LaunchRow[]) => readonly LaunchRow[],
): Promise<SessionDocument> {
  const { rows, boundary } = await fullRowsAtBoundary<LaunchRow>();
  const path = sessionPath(home, WORKSPACE, SESSION_ID);
  await writeRows(path, chained(cut(rows.slice(0, boundary))));

  return readSession(path);
}

/** The launches a written session holds: two in the first's response, their result rows in call order or reversed, or the fixture's one with its result row's description gone. */
type Launches = "in order" | "reversed" | "no description";

// The full fixture's rows before its compaction with its launch rows as `shape` says: a second launch's call row
// beside the first's and its result row after the first's or before it (the call names the agent otherwise than the
// result row does, which is what the harness quotes), or the first's result row without its description.
function launchesWritten(home: string, shape: Launches): Promise<SessionDocument> {
  return cutSession(home, (rows) => {
    const call = callRowIndex(rows, "Agent");
    const first = rows[call] as LaunchRow;
    const firstResult = rows[call + 1] as LaunchRow;
    const second: LaunchRow = {
      ...first,
      uuid: "00000000-0000-4000-8000-0000000000a5",
      apiBlockIndex: 1,
      message: {
        ...first.message,
        content: [
          {
            type: "tool_use",
            id: "toolu_005",
            name: "Agent",
            input: {
              description: "Count bytes",
              prompt: "Read notes.txt and report its byte count.",
              subagent_type: "general-purpose",
            },
          },
        ],
      },
    };
    const secondResult: LaunchRow = {
      ...firstResult,
      uuid: "00000000-0000-4000-8000-0000000000a6",
      message: {
        ...firstResult.message,
        content: [
          {
            tool_use_id: "toolu_005",
            type: "tool_result",
            content: [{ type: "text", text: "Async agent launched successfully." }],
          },
        ],
      },
      toolUseResult: {
        ...firstResult.toolUseResult,
        agentId: "aaaa000000000002",
        description: "Count the bytes",
      },
    };
    const headless =
      firstResult.toolUseResult === undefined
        ? {}
        : omit(firstResult.toolUseResult, ["description"]);
    const launches: Record<Launches, LaunchRow[]> = {
      "in order": [first, second, firstResult, secondResult],
      reversed: [first, second, secondResult, firstResult],
      "no description": [first, { ...firstResult, toolUseResult: headless }],
    };

    return [...rows.slice(0, call), ...launches[shape], ...rows.slice(call + 2)];
  });
}

test("a resume names the background agents launched and never heard back from, last before the turn's text: one, two in their result rows' order, none once a stored notification names the id (bare or in the reminder, or anywhere in a text holding another's notification) or an edit changed the launch's output, still one under another id or a bare id with no notification, none on a compaction, and on the turn after the harness's compaction", async () => {
  const document = await readSession(FULL_SESSION);
  const steps = rootTrajectory(document.trajectory).steps;
  const before = steps.slice(
    0,
    steps.findIndex((step) => step.compaction !== undefined),
  );
  const launch = before.findIndex((step) =>
    step.actions?.some((action) => action.name === "Agent"),
  );
  const one = withSteps(document, before);
  const withStep = (step: Step): SessionDocument =>
    withSteps(document, before.toSpliced(launch + 1, 0, step));
  const edited = setInUnsafe(
    one,
    ["trajectory", "trajectories", 0, "steps", launch, "actions", 0, "output", 0, "text"],
    "Launched.",
  ) as SessionDocument;
  const turn = { type: "user", text: "And now?" } as const;
  const profile = systemTurnsProfile([...CONTEXT_PIECES, PIECES.budget, PIECES.date]);
  await withScratch(async (scratch) => {
    const { fixturePlacement } = placementsUnder(scratch);
    const values = fixtureValues(fixturePlacement, { date: FULL_SLOTS.date });
    const turnOf = (authored: SessionDocument): Message | undefined =>
      deriveRequest(authored, profile, turn, fixturePlacement, values).messages?.find((message) =>
        texts(message).includes(turn.text),
      );
    const cases: readonly (readonly [string, SessionDocument, string | undefined])[] = [
      ["one", one, UNFINISHED],
      ["two in row order", await launchesWritten(scratch, "in order"), NOTES_THEN_BYTES],
      [
        "two with the result rows reversed",
        await launchesWritten(scratch, "reversed"),
        BYTES_THEN_NOTES,
      ],
      ["delivered bare", withStep(notificationStep(DELIVERED("aaaa000000000001"))), undefined],
      [
        "delivered wrapped",
        withStep(
          notificationStep(
            `${NOTIFICATION_REMINDER_OPENING}${DELIVERED("aaaa000000000001")}\n</system-reminder>`,
          ),
        ),
        undefined,
      ],
      ["another id", withStep(notificationStep(DELIVERED("aaaa000000000009"))), UNFINISHED],
      [
        "another id's notification beside the bare id",
        withStep(
          notificationStep(
            `${DELIVERED("aaaa000000000009")}\nStill waiting for <task-id>aaaa000000000001</task-id>`,
          ),
        ),
        undefined,
      ],
      [
        "the bare id with no notification",
        withStep(notificationStep("Still waiting for <task-id>aaaa000000000001</task-id>")),
        UNFINISHED,
      ],
      ["an edited launch output", edited, undefined],
    ];
    for (const [name, authored, expected] of cases) {
      const message = turnOf(authored);
      expect(texts(message), name).toEqual([
        expect.stringMatching(ATTRIBUTION_OPENING),
        ...(expected === undefined ? [] : [expected]),
        turn.text,
      ]);
      if (expected !== undefined) {
        expect(message?.parts.at(-2)?.origin, name).toEqual({
          from: "injected",
          kind: "agents-unfinished",
        });
      }
    }

    const compaction = deriveRequest(one, profile, { type: "compact" }, fixturePlacement, values);
    expect(JSON.stringify(compaction.messages)).not.toContain("[SYSTEM NOTIFICATION");
    // Store data is refused at the boundary: a launch marker short of its description names the row.
    const headless = await launchesWritten(scratch, "no description");
    expect(() => turnOf(headless)).toThrow(
      /row [0-9a-f-]+ marks an async Agent launch without a string agentId and description/,
    );

    // The fixture whole ends in the harness's own compaction, which the launch precedes.
    const reopened = turnOf(document);
    expect(texts(reopened).slice(-2)).toEqual([UNFINISHED, turn.text]);
    expect(JSON.stringify(reopened).split("<task-notification>")).toHaveLength(2);
  });
});

// A call the conversation's last response made with no result row (GAPS `dangling-call`), measured in the fence at
// 2.1.358 on hand-authored sessions cut from the full fixture: the resume keeps the call and answers it with its own
// error result, which a user turn then meets as `dangling-user-turn` says and a compaction's prompt joins; the
// result row present, or a response after the unanswered call, changes nothing.
test("a call the last response made with no result row: the resume keeps the call and answers it with the interrupted result, then its own response before a user turn, the compaction prompt joining the result; the result row present answers as before, an unanswered call a response follows is stripped, and so are one under a stop row and one a compaction kept without its result; a synthetic row's tool_result is no call", async () => {
  const turn = { type: "user", text: "And now?" } as const;
  const profile = systemTurnsProfile([...CONTEXT_PIECES, PIECES.budget, PIECES.date]);
  await withScratch(async (scratch) => {
    const { fixturePlacement } = placementsUnder(scratch);
    const values = fixtureValues(fixturePlacement, { date: FULL_SLOTS.date });
    const under = (
      name: string,
      cut: (rows: readonly LaunchRow[]) => readonly LaunchRow[],
    ): Promise<SessionDocument> => cutSession(join(scratch, name), cut);
    const agent = await under("agent", (rows) => rows.slice(0, callRowIndex(rows, "Agent") + 1));
    const bash = await under("bash", (rows) => rows.slice(0, callRowIndex(rows, "Bash") + 1));
    const answered = await under("answered", (rows) =>
      rows.slice(0, resultRowIndex(rows, "toolu_003") + 1),
    );
    const earlier = await under("earlier", (rows) =>
      rows.toSpliced(resultRowIndex(rows, "toolu_001"), 1),
    );
    const derive = (document: SessionDocument, asked: Turn = turn): Request =>
      deriveRequest(document, profile, asked, fixturePlacement, values);

    const ending: readonly (readonly [string, SessionDocument, string, string])[] = [
      ["Agent", agent, "toolu_004", "Agent"],
      ["Bash", bash, "toolu_003", "Bash"],
    ];
    for (const [name, document, id, tool] of ending) {
      const request = derive(document);
      const messages = request.messages ?? [];
      expect(wireRoles(request).slice(-5), name).toEqual([
        "assistant",
        "user",
        "assistant",
        "user",
        "system",
      ]);
      expect(
        messages
          .at(-5)
          ?.parts.map((part) => (part.type === "tool_call" ? [part.name, part.id] : part.type)),
        name,
      ).toEqual([[tool, id]]);
      expect(messages.at(-4), name).toMatchObject({
        role: "user",
        origin: { from: "injected", kind: "interrupted-result" },
        parts: [{ type: "tool_result", call_id: id, is_error: true }],
      });
      expect(resultContent(messages.at(-4)), name).toBe(INTERRUPTED_RESULT);
      expect(texts(messages.at(-3)), name).toEqual([NO_RESPONSE]);
      expect(texts(messages.at(-2)).at(-1), name).toBe(turn.text);
      // No launch result row, so no background agent to announce (GAPS `resume-announcements`).
      expect(JSON.stringify(messages), name).not.toContain("<task-notification>");
    }

    const compaction = derive(agent, { type: "compact" });
    const joined = compaction.messages?.findLast((message) =>
      message.parts.some((part) => part.type === "tool_result"),
    );
    expect(JSON.stringify(compaction.messages)).not.toContain(NO_RESPONSE);
    expect(joined?.parts.map((part) => part.type)).toEqual(["tool_result", "text"]);
    expect(resultContent(joined)).toBe(INTERRUPTED_RESULT);
    expect(texts(joined)[0]).toStartWith("CRITICAL: Respond with TEXT ONLY.");

    const before = derive(answered);
    expect(JSON.stringify(before.messages)).not.toContain(INTERRUPTED_RESULT);
    expect(wireRoles(before).slice(-4)).toEqual(["user", "assistant", "user", "system"]);
    expect(before.messages?.at(-4)).toMatchObject({
      parts: [{ type: "tool_result", call_id: "toolu_003", is_error: true }],
    });
    expect(resultContent(before.messages?.at(-4))).toBe(
      "Exit code 2\nls: cannot access 'missing/': No such file or directory",
    );
    expect(texts(before.messages?.at(-3))).toEqual([NO_RESPONSE]);

    const stripped = derive(earlier);
    expect(JSON.stringify(stripped.messages)).not.toContain(INTERRUPTED_RESULT);
    expect(JSON.stringify(stripped.messages)).not.toContain("toolu_001");

    // A stop row after the call is unmeasured: the call stays stripped, as before.
    const stopped = derive(
      withSteps(agent, [
        ...rootTrajectory(agent.trajectory).steps,
        attachmentStep("stop-row", UNCOMMITTED_STOP),
      ]),
    );
    expect(JSON.stringify(stopped.messages)).not.toContain(INTERRUPTED_RESULT);
    expect(JSON.stringify(stopped.messages)).not.toContain("toolu_004");

    // The harness's own compaction kept the call's row and not its result's: the result row exists, so the call
    // is not unanswered, and the boundary's cut strips it as before.
    const { rows: all, boundary } = await fullRowsAtBoundary<LaunchRow>();
    const callUuid = [all[callRowIndex(all, "Agent")]?.uuid];
    const preserving = updateInUnsafe(
      all.slice(0, boundary + 2),
      [boundary, "compactMetadata", "preservedMessages"],
      (preserved: Record<string, unknown>) => ({
        ...preserved,
        uuids: callUuid,
        allUuids: callUuid,
      }),
    ) as LaunchRow[];
    const keptPath = sessionPath(join(scratch, "kept"), WORKSPACE, SESSION_ID);
    await writeRows(keptPath, preserving);
    const kept = derive(await readSession(keptPath));
    expect(JSON.stringify(kept.messages)).not.toContain(INTERRUPTED_RESULT);
    expect(JSON.stringify(kept.messages)).not.toContain("toolu_004");

    // The harness's own row opening with a tool_result block (GAPS `synthetic-row`) made no call: its text goes
    // out as the response it is, and nothing is answered.
    const ownPath = sessionPath(join(scratch, "own"), WORKSPACE, OWN_ROWS_SESSION_ID);
    await writeRows(ownPath, await ownRowsWithResultOpener());
    const synthetic = derive(await readSession(ownPath));
    expect(texts(synthetic.messages?.findLast((message) => message.role === "assistant"))).toEqual([
      "done",
    ]);
    expect(JSON.stringify(synthetic.messages)).not.toContain(INTERRUPTED_RESULT);
    expect(
      synthetic.messages?.filter(
        (message) =>
          message.role === "user" && message.parts.some((part) => part.type === "tool_result"),
      ),
    ).toEqual([]);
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
    const foreign = foreignDocument();
    await withScratch((scratch) => {
      const tree = join(scratch, "tree");
      const home = join(scratch, "home");
      mkdirSync(tree, { recursive: true });
      writeFileSync(join(tree, "CLAUDE.md"), "# Mine\n\nBe brief.\n");
      const plain = { home, userHome: home, workspace: "/home/example/project", tree };
      const planted = { ...plain, workspace: `/home/example/${opening}/project` };
      const turn = { type: "user", text: "Next." } as const;
      const rendered = (placement: typeof plain): string =>
        JSON.stringify(
          anthropic.render(
            deriveRequest(foreign, profile(), turn, placement, fixtureValues(placement, {})),
          ),
        );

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
    const placement = { home: scratch, userHome: scratch, workspace: scratch, tree: scratch };
    const turn = { type: "user", text: "Next." } as const;
    const control = "claude-control-1";
    const planted = JSON.parse(JSON.stringify(profile()).replaceAll("greet", "{model}")) as Profile;

    const plain = anthropic.render(
      deriveRequest(
        conversation(1),
        profile(),
        turn,
        placement,
        fixtureValues(placement, { model: control }),
      ),
    );
    const marked = anthropic.render(
      deriveRequest(
        conversation(1),
        planted,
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
    const placement = { home, userHome: home, workspace: "/home/example/project", tree };
    const { shell: _shell, ...values } = fixtureValues(placement, {});

    expect(() =>
      deriveRequest(
        foreignDocument(),
        profile(),
        { type: "user", text: "Next." },
        placement,
        values,
      ),
    ).toThrow(`no value for the shell slot: ${shellRule.note}`);
  });
});
