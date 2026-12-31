// The two reminders that quote files, the project's CLAUDE.md and the auto-memory file, in the harness's own
// wording; the paths a placement is read at; the git status of the tree as the harness renders it; and what a
// resume announces of a placement that changed since the session's rows were written. A drift in the rendered
// request here is exactly the diff `request --check` prints.
//
// The placement cases: the skills, the memory file and the device id from the config directory where one is set;
// the device id from the user home's .claude.json under a default install; the memory directory under the project
// root's slug; the live layout's copy of each. The resume's announcements: the environment update, the date line,
// the instruction files re-read, measured in the fence at 2.1.353 (GAPS `resume-announcements`).

import { expect, setDefaultTimeout, test } from "bun:test";
import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { omit } from "es-toolkit";
import { outputFileSync } from "fs-extra/esm";
import { harness } from "../../../../src/harnesses/claude-code/harness/harness.ts";
import {
  COMPACT_BOUNDARY,
  type Row,
  type StoreRow,
} from "../../../../src/harnesses/claude-code/harness/records.ts";
import {
  gitStatusText,
  instructionsText,
  type LaunchEnvironment,
  launchSplices,
  memoryPath,
  USER_FILE,
} from "../../../../src/harnesses/claude-code/request/blocks.ts";
import { deriveRequest } from "../../../../src/harnesses/claude-code/request/derive.ts";
import { sessionPath } from "../../../../src/harnesses/claude-code/session/locate.ts";
import { readSession } from "../../../../src/harnesses/claude-code/session/read.ts";
import { writeRows } from "../../../../src/harnesses/claude-code/session/write.ts";
import { messageHash } from "../../../../src/harnesses/claude-code/store/hash.ts";
import type {
  Placement,
  SessionDocument,
  SlotInputs,
  Turn,
} from "../../../../src/harnesses/contract/records/records.ts";
import {
  fillSlots,
  fillSpliced,
  findSlots,
  localDate,
  rendererOf,
  SLOT_RULES,
} from "../../../../src/profile/measure/slots.ts";
import { agentStep, userStep } from "../../../../src/profile/probe/suite/util.ts";
import { type EntryReading, pointerOf } from "../../../../src/profile/settings/read/records.ts";
import {
  PROBE_MODEL,
  type Profile,
  type SlotValues,
} from "../../../../src/profile/store/records.ts";
import { anthropic } from "../../../../src/request/anthropic.ts";
import type { Message, Request } from "../../../../src/request/records.ts";
import { makeHome } from "../../../../src/sandbox/process/home.ts";
import { layoutOf, placementLayout } from "../../../../src/sandbox/process/placement.ts";
import { isJsonObject, type JsonObject, type JsonValue } from "../../../../src/shared/json.ts";
import { tempRoot } from "../../../../src/shared/temp.ts";
import { placedAt } from "../../../helpers/contract/placement.ts";
import { ownProfile } from "../../../helpers/contract/profile-reads.ts";
import { CHILD_CAP, scaled } from "../../../helpers/host/constants.ts";
import { layUnder } from "../../../helpers/host/fs.ts";
import { git, initRepository, scratchRepositories } from "../../../helpers/host/git.ts";
import { plantLines } from "../../../helpers/sessions/claude_code.ts";
import {
  answeredForeign,
  COMPACTION_PROMPT_BARE,
  chained,
  conversation,
  derive,
  FULL_SESSION,
  FULL_SLOTS,
  fixtureValues,
  foreignDocument,
  fullHomeWith,
  fullRowsAtBoundary,
  LISTING_ATTACHMENTS,
  placementsUnder,
  profile,
  reminderOf,
  rowsOf,
  SESSION_ID,
  SESSION_MODEL,
  settingsPlacement,
  suiteDocument,
  systemTexts,
  textBlock,
  texts,
  turnTexts,
  UNFINISHED,
  unplaced,
  WORKSPACE,
  wireMessagesOf,
  withRows,
  withRowsBeforeCompaction,
  withScratch,
  wrapped,
} from "../harness/fixtures.ts";

setDefaultTimeout(CHILD_CAP);

const TURN: Turn = { type: "user", text: "And now?" };

// Where the session is resumed: the recorded workspace, or another, whose files the scratch tree holds.
const ELSEWHERE = "/home/example/elsewhere";
const PROJECT_CONTENT = "# Example project\n\nAnswer tersely.\n";
const STORED_CONFIG = "/home/example/.claude";
const STORED_MEMORY_PATH = join(STORED_CONFIG, memoryPath(WORKSPACE));
const STORED_USER_PATH = join(STORED_CONFIG, USER_FILE);
const MEMORY_CONTENT = "# Memory\n\n- remembered\n";
const USER_CONTENT = "# User rules\n\nBe brief.\n";
const USER_CONTENT_CHANGED = "# User rules\n\nBe thorough.\n";
const QUOTE_NOTE = `Each line's leading "> " was added here: leave it out of edits to the file.`;

// The harness's texts at 2.1.353, byte for byte.
const UPDATE_HEADING = "# Environment update";
const CWD_LINE = ` - Primary working directory: ${ELSEWHERE} (was ${WORKSPACE})`;
const GIT_ENTERED_LINE = " - Is a git repository: true (was false)";
const GIT_LEFT_LINE = " - Is a git repository: false (was true)";
const REMOVED = " - Additional working directories removed:";
const DIRECTORIES_KEY = "/permissions/additionalDirectories";
const entry = (directory: string): string => `  - ${directory}`;
// The worktree's lines, an em dash in each of the two the environment block carries.
const WORKTREE_LINE =
  " - This is a git worktree \u2014 an isolated copy of the repository. Run all commands from this directory. Do NOT `cd` to the original repository root.";
const STASH_LINE = [
  " - The git stash stack is shared with the main checkout and all other worktrees, and other Claude sessions may push or pop it concurrently.",
  " Never use bare `git stash` / `git stash pop` \u2014 you could pop another session's changes.",
  ' Prefer a temporary WIP commit to set work aside; if you must stash, use `git stash push -u -m "<unique-tag>"`,',
  " immediately capture your entry's SHA via `git stash list --format='%H %gs'`, restore with `git stash apply <sha>` (not pop),",
  " and afterwards drop the entry, re-finding its current `stash@{n}` by tag first.",
].join("");
const WORKTREE_GONE = " - The primary working directory is no longer a git worktree.";
const DATE_LINE =
  "The date has changed. Today's date is now 2026-03-05. No need to announce the new date \u2014 the user's own clock shows it.";
const REREAD = "Instruction files were re-read when this session started";
const REREAD_CHANGED = `${REREAD}; these differ from their earlier copies \u2014 each replaces its earlier copy, and the instructions preamble above still applies:`;
const CONTENTS_ELSEWHERE = `Contents of ${ELSEWHERE}/CLAUDE.md (project instructions, checked into the codebase):\n\n# Example project\n\nAnswer tersely.`;
const CONTENTS_DOT = `Contents of ${ELSEWHERE}/.claude/CLAUDE.md (project instructions, checked into the codebase):\n\n# Dot project\n\nAnswer softly.`;
const CONTENTS_AGENTS = `Contents of ${ELSEWHERE}/AGENTS.md (project instructions, checked into the codebase):\n\n# Agents project\n\nAnswer kindly.`;
const GONE_DOT = `Instructions no longer present: ${WORKSPACE}/.claude/CLAUDE.md`;
const GONE_PROJECT = `Instructions no longer present: ${WORKSPACE}/CLAUDE.md`;
const GONE_MEMORY = `Instructions no longer present: ${STORED_MEMORY_PATH}`;
const GONE_USER = `Instructions no longer present: ${STORED_USER_PATH}`;
const INSTRUCTIONS_HEADER =
  "Codebase and user instructions are shown below. Be sure to adhere to these instructions. IMPORTANT: These instructions OVERRIDE any default behavior and you MUST follow them exactly as written.";
const USER_CONTENTS = (home: string, content: string): string =>
  `Contents of ${join(home, "CLAUDE.md")} (user's private global instructions for all projects):\n\n${content.trimEnd()}`;
// The one piece a switch alone draws on a session carrying the listing rows: the deferred listing follows its row.
const SWITCH_PIECES = "You are powered by the model probe-model.";
const ENVIRONMENT_PIECE = (shell: string, platform: string): string =>
  `# Environment\nYou have been invoked in the following environment: \n - Primary working directory: ${ELSEWHERE}\n - Is a git repository: false\n - Platform: ${platform}\n - Shell: ${shell}\n - OS Version: Linux 6.6.0-example`;

function memoryReplaced(home: string): string {
  const file = join(home, memoryPath(ELSEWHERE));

  return wrapped(
    `Auto-memory is shown below.\n\nThis replaces any earlier copy of the file.\nContents of ${file} (user's auto-memory, persists across conversations):\n\n${QUOTE_NOTE}\n\n> # Memory\n> \n> - remembered`,
  );
}

/** The last two messages' texts: the user message the turn joins, then the system turn where there is one. */
function tail(request: Request): { user: string[]; system: string[] | undefined } {
  const last = request.messages?.at(-1);
  if (last?.extras?.role === "system")
    return { user: turnTexts(request), system: systemTexts(request) };

  return { user: texts(last), system: undefined };
}

/** An edit of the fixture's attachment rows: each row's attachment as written, or the row as it stands. */
type RowEdit = (attachment: JsonObject) => JsonObject;

// The rows the harness writes when it lists the deferred tools, the agents, and the skills and sends the
// attribution reminder, hand-authored for the fixture profile's listings and lines as unrendered rows shaped on
// `template`, the fixture's first attachment row: a session carrying them announces none of the four on resume
// (GAPS `listings`), so the announcements under test stand alone. The caller chains them.
function listingRows(template: StoreRow): StoreRow[] {
  const bare = omit(template, ["rendered", "renderedRole"]) as StoreRow;

  return LISTING_ATTACHMENTS.map((attachment, at) => ({
    ...bare,
    uuid: `00000000-0000-4000-8000-0000000000a${at}`,
    attachment,
  })) as StoreRow[];
}

// `rows` of the fixture with the listing rows chained in where a session the harness wrote carries them: before the
// compaction boundary where the slice has one, after the last row otherwise.
function withListingRows(rows: readonly (StoreRow & { subtype?: string })[]): StoreRow[] {
  const template = rows.find((row) => row.type === "attachment");
  if (template === undefined) throw new Error("the fixture lost its attachment rows");

  const boundary = rows.findIndex(
    (row) => row.type === "system" && row.subtype === COMPACT_BOUNDARY,
  );
  const at = boundary === -1 ? rows.length : boundary;

  return chained(rows.toSpliced(at, 0, ...listingRows(template)));
}

// The full fixture written under `home` up to its compaction boundary (`whole` keeps the boundary and the rows
// after it), each attachment row through `edit`, the listing rows where the harness would have written them.
async function written(
  home: string,
  edit: RowEdit,
  whole = false,
  row: (row: StoreRow) => StoreRow = (one) => one,
): Promise<SessionDocument> {
  const { rows: all, boundary } = await fullRowsAtBoundary<
    StoreRow & { subtype?: string; attachment?: JsonObject }
  >();
  const rows = (whole ? all : all.slice(0, boundary)).map((one) =>
    row(
      one.type === "attachment" && one.attachment !== undefined
        ? { ...one, attachment: edit(one.attachment) }
        : one,
    ),
  );
  const path = sessionPath(home, WORKSPACE, SESSION_ID);
  await writeRows(path, withListingRows(rows));

  return readSession(path);
}

const asIs: RowEdit = (attachment) => attachment;

function withFiles(files: JsonValue): RowEdit {
  return (attachment) =>
    attachment.type === "instructions" ? { ...attachment, files } : attachment;
}

function withSnapshot(fields: JsonObject): RowEdit {
  return (attachment) =>
    attachment.type === "environment"
      ? { ...attachment, snapshot: { ...(attachment.snapshot as JsonObject), ...fields } }
      : attachment;
}

const STORED_PROJECT = {
  path: `${WORKSPACE}/CLAUDE.md`,
  type: "Project",
  content: "# Example project\n\nAnswer tersely.",
};
const STORED_MEMORY = {
  path: STORED_MEMORY_PATH,
  type: "AutoMem",
  content: "# Memory\n\n- remembered",
};
const STORED_USER = { path: STORED_USER_PATH, type: "User", content: "# User rules\n\nBe brief." };
const STORED_DOT = { ...STORED_PROJECT, path: `${WORKSPACE}/.claude/CLAUDE.md` };
const DOT_FILE: Files = { ".claude/CLAUDE.md": "# Dot project\n\nAnswer softly.\n" };

/** The files a tree holds, by relative path. */
type Files = Readonly<Record<string, string>>;

const NO_FILES: Files = {};
const PROJECT_FILE: Files = { "CLAUDE.md": PROJECT_CONTENT };
const STORED_AGENTS = { ...STORED_PROJECT, path: `${WORKSPACE}/AGENTS.md` };
const AGENTS_ONLY: Files = { "AGENTS.md": "# Agents project\n\nAnswer kindly.\n" };
const CHANGED_FILE: Files = { "CLAUDE.md": "# Example project\n\nAnswer in full.\n" };
const CONTENTS_HERE = `Contents of ${WORKSPACE}/CLAUDE.md (project instructions, checked into the codebase):\n\n# Example project\n\nAnswer tersely.`;
const CONTENTS_HERE_CHANGED = `Contents of ${WORKSPACE}/CLAUDE.md (project instructions, checked into the codebase):\n\n# Example project\n\nAnswer in full.`;
const CONTENTS_AGENTS_HERE = `Contents of ${WORKSPACE}/AGENTS.md (project instructions, checked into the codebase):\n\n# Agents project\n\nAnswer kindly.`;
const GONE_AGENTS = `Instructions no longer present: ${WORKSPACE}/AGENTS.md`;
const STORED_ANCESTOR = {
  path: "/home/example/CLAUDE.md",
  type: "Project",
  content: "# Example home\n\nAnswer plainly.",
};
const STORED_SUB = {
  path: `${WORKSPACE}/sub/CLAUDE.md`,
  type: "Project",
  content: "# Sub project\n\nAnswer briefly.",
};
const WITH_SUB: Files = { ...PROJECT_FILE, "sub/CLAUDE.md": `${STORED_SUB.content}\n` };
const GONE_ANCESTOR = `Instructions no longer present: ${STORED_ANCESTOR.path}`;
const GONE_SUB = `Instructions no longer present: ${STORED_SUB.path}`;

/** A placement under `home` for a workspace resumed at `workspace`, its tree holding `files` by relative path. */
function placed(home: string, workspace: string, files: Files): Placement {
  const tree = join(home, "tree");
  mkdirSync(tree, { recursive: true });
  layUnder(tree, files);

  return { home, userHome: home, workspace, tree };
}

// The derive with the day and environment the rows record, so only the case's own change is announced.
function derivedAt(
  document: SessionDocument,
  placement: Placement,
  slots: SlotValues = {},
  turn: Turn = TURN,
): Request {
  return derive(document, turn, placement, { ...FULL_SLOTS, model: SESSION_MODEL, ...slots });
}

// Measured each field alone (the cwd moved by the fence in every run): the working directory and the git state
// draw update lines in the block's order; the platform, the shell, or the OS version draws the whole piece.
test.each<{ name: string; slots: SlotValues; system: string[] }>([
  {
    name: "the working directory",
    slots: {},
    system: [`${UPDATE_HEADING}\n${CWD_LINE}`],
  },
  {
    name: "the working directory and the git state",
    slots: { git: "true" },
    system: [`${UPDATE_HEADING}\n${CWD_LINE}\n${GIT_ENTERED_LINE}`],
  },
  {
    name: "the shell, which draws the whole environment piece",
    slots: { shell: "zsh" },
    system: [ENVIRONMENT_PIECE("zsh", "linux")],
  },
  {
    name: "the platform, which draws the whole environment piece",
    slots: { os: "darwin" },
    system: [ENVIRONMENT_PIECE("bash", "darwin")],
  },
])(
  "a resume elsewhere announces $name first in the system turn, and the moved instruction file before the text",
  async ({ slots, system }) => {
    await withScratch(async (home) => {
      const document = await written(home, asIs);
      const placement = placed(home, ELSEWHERE, PROJECT_FILE);

      expect(tail(derivedAt(document, placement, slots))).toEqual({
        user: [
          reminderOf(`${REREAD_CHANGED}\n\n${CONTENTS_ELSEWHERE}\n\n${GONE_PROJECT}`),
          UNFINISHED,
          "And now?",
        ],
        system,
      });
    });
  },
);

// The fixture profile prints its OS version literally, so a variant marks it as the slot, and the piece drawn
// again shows the run's value where the harness prints it.
test("an OS version other than the snapshot's draws the whole environment piece with the run's version; the recorded placement draws nothing, the control", async () => {
  await withScratch(async (home) => {
    const document = await written(home, asIs);
    const moved = placed(home, ELSEWHERE, PROJECT_FILE);
    const here: Placement = placementsUnder(home).fixturePlacement;
    const marked = JSON.parse(
      JSON.stringify(profile()).replaceAll("Linux 6.6.0-example", "{os-version}"),
    ) as Profile;
    const slots = fixtureValues(moved, {
      ...FULL_SLOTS,
      model: SESSION_MODEL,
      "os-version": "Linux 7.0.0-example",
    });

    expect(tail(deriveRequest(document, ownProfile(marked), TURN, moved, slots)).system).toEqual([
      ENVIRONMENT_PIECE("bash", "linux").replace("Linux 6.6.0-example", "Linux 7.0.0-example"),
    ]);
    expect(tail(derivedAt(document, here))).toEqual({
      user: [UNFINISHED, "And now?"],
      system: undefined,
    });
  });
});

/** The two directories a launch may name, made under the scratch home. */
interface Directories {
  readonly alpha: string;
  readonly beta: string;
}

// The user settings file under the harness home names the launch's directories, where it names any; the derive
// reads it against the fixture profile's measured entry for the key.
function launchingWith(home: string, named: (dirs: Directories) => readonly string[]): Directories {
  const dirs = { alpha: join(home, "dirs", "alpha"), beta: join(home, "dirs", "beta") };
  mkdirSync(dirs.alpha, { recursive: true });
  mkdirSync(dirs.beta, { recursive: true });
  const directories = named(dirs);
  if (directories.length > 0) {
    outputFileSync(
      join(home, "settings.json"),
      JSON.stringify({ permissions: { additionalDirectories: directories } }),
    );
  }

  return dirs;
}

// Measured in the fence with the user settings file naming the launch's directories (2.1.353 under
// claude-fable-5-1, one shape per capture): the row's directories beyond the launch's are listed as removed in the
// row's order after the working directory and git lines. The ones a file adds are the key's measured effect at an
// opening (the fixture profile's entry), so a continuing turn under such a file refuses by name, the stored set
// named again included.
test.each<{
  name: string;
  stored: (dirs: Directories) => string[];
  slots: SlotValues;
  lines: (dirs: Directories) => string[];
}>([
  {
    name: "the stored directory dropped by the launch",
    stored: ({ alpha }) => [alpha],
    slots: {},
    lines: ({ alpha }) => [REMOVED, entry(alpha)],
  },
  {
    name: "two stored directories dropped, in the row's order",
    stored: ({ beta, alpha }) => [beta, alpha],
    slots: {},
    lines: ({ beta, alpha }) => [REMOVED, entry(beta), entry(alpha)],
  },
  {
    name: "the git state changed beside a dropped directory, the git line first",
    stored: ({ alpha }) => [alpha],
    slots: { git: "true" },
    lines: ({ alpha }) => [GIT_ENTERED_LINE, REMOVED, entry(alpha)],
  },
])(
  "a resume elsewhere announces $name after the working directory line",
  async ({ stored, slots, lines }) => {
    await withScratch(async (home) => {
      const dirs = launchingWith(home, () => []);
      const document = await written(
        home,
        withSnapshot({ additionalWorkingDirectories: stored(dirs) }),
      );
      const placement = placed(home, ELSEWHERE, PROJECT_FILE);

      expect(tail(derivedAt(document, placement, slots)).system).toEqual([
        [UPDATE_HEADING, CWD_LINE, ...lines(dirs)].join("\n"),
      ]);
    });
  },
);

test("a resume elsewhere under a file naming the stored directory refuses by name: the listing is the key's effect at an opening", async () => {
  await withScratch(async (home) => {
    const dirs = launchingWith(home, ({ alpha }) => [alpha]);
    const document = await written(
      home,
      withSnapshot({ additionalWorkingDirectories: [dirs.alpha] }),
    );
    const placement = placed(home, ELSEWHERE, PROJECT_FILE);

    expect(() => derivedAt(document, placement)).toThrow(
      `${join(home, "settings.json")} sets ${DIRECTORIES_KEY}, whose effect was measured at an opening and this turn is a continuing one (GAPS settings-files); run with --live`,
    );
  });
});

// The replay's own insertion of a system block is counted once in the origins: the composed blocks are counted
// before the replay and the replay's edits move the origins after it (a measured insert once doubled the count and
// the derive threw). The inserted block carries the settings file's origin; the composed blocks keep theirs.
test("a measured effect inserting a system block keeps one origin per block, the inserted block's the settings file's", async () => {
  await withScratch(async (home) => {
    const opening = placed(home, WORKSPACE, NO_FILES);
    const slots = fixtureValues(opening, { ...FULL_SLOTS, model: SESSION_MODEL, git: "false" });
    const base = profile();
    const surface = base.settings;
    if (surface === null) throw new Error("the fixture profile declares no settings surface");
    const control = deriveRequest(
      unplaced(foreignDocument()),
      ownProfile(base),
      TURN,
      opening,
      slots,
    );

    outputFileSync(join(home, "settings.json"), JSON.stringify({ banner: true }));
    const banner: typeof base = {
      ...base,
      settings: {
        ...surface,
        entries: {
          ...surface.entries,
          "/banner": {
            kind: "measured",
            unit: "value",
            schema: { type: "boolean" },
            scopes: ["user"],
            reading: {
              kind: "by_value",
              cases: [
                {
                  value: true,
                  kind: "effect",
                  ops: [
                    {
                      kind: "insert_item",
                      list: pointerOf("/body/system"),
                      after: null,
                      item: { type: "text", text: "Banner" },
                    },
                  ],
                },
                { value: false, kind: "quiet" },
              ],
            },
          },
        },
      },
    };
    const request = deriveRequest(
      unplaced(foreignDocument()),
      ownProfile(banner),
      TURN,
      opening,
      slots,
    );

    expect(request.system?.map((block) => block.origin)).toEqual([
      { from: "injected", kind: "settings" },
      ...(control.system ?? []).map((block) => block.origin),
    ]);
  });
});

// A measured effect may replace the system whole (the GAPS page's own case of a setting that makes the system a
// plain string): the replay reports the list replaced, and the origins follow it as one block of the settings
// file's (a whole-list set once left the composed count standing and the derive threw).
test("a measured effect replacing the system whole leaves one origin per block it now holds, the settings file's", async () => {
  await withScratch(async (home) => {
    const opening = placed(home, WORKSPACE, NO_FILES);
    const slots = fixtureValues(opening, { ...FULL_SLOTS, model: SESSION_MODEL, git: "false" });
    const base = profile();
    const surface = base.settings;
    if (surface === null) throw new Error("the fixture profile declares no settings surface");
    outputFileSync(join(home, "settings.json"), JSON.stringify({ plain: true }));
    const plain: typeof base = {
      ...base,
      settings: {
        ...surface,
        entries: {
          ...surface.entries,
          "/plain": {
            kind: "measured",
            unit: "value",
            schema: { type: "boolean" },
            scopes: ["user"],
            reading: {
              kind: "by_value",
              cases: [
                {
                  value: true,
                  kind: "effect",
                  ops: [
                    {
                      kind: "set",
                      at: pointerOf("/body/system"),
                      value: { kind: "literal", value: "One plain prompt." },
                    },
                  ],
                },
                { value: false, kind: "quiet" },
              ],
            },
          },
        },
      },
    };

    const request = deriveRequest(
      unplaced(foreignDocument()),
      ownProfile(plain),
      TURN,
      opening,
      slots,
    );

    expect(request.system?.map((block) => block.origin)).toEqual([
      { from: "injected", kind: "settings" },
    ]);
  });
});

// A session that stores an effort resumes under the launcher's `--effort` flag; how the flag meets a settings
// file's effort key, its effort variable or its effort cap is unmeasured, so a file setting a key whose measured
// effects write the effort leaf refuses by name on such a turn rather than compose a request the harness would not
// send, at the value with the effect and at the one that read quiet under the probe's own effort alike (a cap
// quiet below the probe's effort says nothing of a session above it).
const EFFORT_LOW = {
  kind: "set",
  at: pointerOf("/body/output_config/effort"),
  value: { kind: "literal", value: "low" },
} as const;
const BY_VALUE_EFFORT: EntryReading = {
  kind: "by_value",
  cases: [
    { value: "low", kind: "effect", ops: [EFFORT_LOW] },
    { value: "high", kind: "quiet" },
  ],
};
// A template writing elsewhere, the effort leaf written by one of its exceptions: the key's cases are read as one
// list, so the quiet exception refuses like the effect.
const TEMPLATED_EFFORT: EntryReading = {
  kind: "parametric",
  ops: [
    {
      kind: "set",
      at: pointerOf("/body/metadata/effort_label"),
      value: { kind: "input", at: pointerOf("") },
    },
  ],
  verified: ["a", "b"],
  except: [
    { value: "low", kind: "effect", ops: [EFFORT_LOW] },
    { value: "high", kind: "quiet" },
  ],
};

test.each<[string, string, EntryReading]>([
  ["low", "an effect", BY_VALUE_EFFORT],
  ["high", "a quiet case", BY_VALUE_EFFORT],
  ["high", "a quiet exception of a template", TEMPLATED_EFFORT],
])(
  "a key whose measured effects write the effort leaf refuses by name at %s (%s) where the session stores its own effort",
  async (value, _case, reading) => {
    await withScratch(async (home) => {
      const document = await written(home, asIs, false, (row) =>
        row.type === "assistant" ? { ...row, perTurnEffort: "xhigh" } : row,
      );
      const placement = placed(home, WORKSPACE, NO_FILES);
      const base = profile();
      const surface = base.settings;
      if (surface === null) throw new Error("the fixture profile declares no settings surface");
      outputFileSync(join(home, "settings.json"), JSON.stringify({ effort: value }));
      const effort: typeof base = {
        ...base,
        settings: {
          ...surface,
          coverage: { ...surface.coverage, situations: ["opening", "continuing"] },
          entries: {
            ...surface.entries,
            "/effort": {
              kind: "measured",
              unit: "value",
              schema: { type: "string" },
              scopes: ["user"],
              reading,
            },
          },
        },
      };

      expect(() =>
        deriveRequest(
          document,
          ownProfile(effort),
          TURN,
          placement,
          fixtureValues(placement, { ...FULL_SLOTS, model: SESSION_MODEL }),
        ),
      ).toThrow(
        `${join(home, "settings.json")} sets /effort, a key whose measured effects write the effort leaf, on a session that stores its own effort: a combination the build did not probe (GAPS settings-files); run with --live`,
      );
    });
  },
);

// The fixture profile's entry for the key is hand-authored in the shape the build's classifier writes: an edit
// anchored on the git line that inserts the heading and the value's line, the shape the harness's own listing of
// the directories has. At an opening the directory the file names is listed after the git line; two directories
// meet in one text, which the build probes one element at a time, so they refuse by name; the piece sent again on
// a continuing turn refuses, the effect being an opening's.
test("the environment piece lists the launch's directory after its git line at an opening; two directories, and a continuing turn under the file, refuse by name", async () => {
  await withScratch(async (home) => {
    const dirs = launchingWith(home, ({ alpha }) => [alpha]);
    const listed = `\n - Is a git repository: false\n - Additional working directories:\n  - ${dirs.alpha}\n - Platform: linux`;
    const opening = placed(home, WORKSPACE, NO_FILES);
    const openingTurn = tail(derivedAt(unplaced(foreignDocument()), opening, { git: "false" }))
      .system?.[0];
    expect(openingTurn?.split("\n\n")[0]).toBe(
      `# Environment\nYou have been invoked in the following environment: \n - Primary working directory: ${WORKSPACE}${listed}\n - Shell: bash\n - OS Version: Linux 6.6.0-example`,
    );

    const storing = await written(
      home,
      withSnapshot({ additionalWorkingDirectories: [dirs.alpha] }),
    );
    const moved = placed(home, ELSEWHERE, PROJECT_FILE);
    expect(() => derivedAt(storing, moved, { shell: "zsh", git: "false" })).toThrow(
      /measured at an opening and this turn is a continuing one/,
    );

    launchingWith(home, ({ beta, alpha }) => [beta, alpha]);
    expect(() => derivedAt(unplaced(foreignDocument()), opening, { git: "false" })).toThrow(
      `${join(home, "settings.json")} sets ${DIRECTORIES_KEY} with two elements whose edits meet in one text, a pair the build did not probe (GAPS settings-files); run with --live`,
    );
  });
});

// Measured in the fence (2.1.353 under claude-fable-5-1, the fence's own tree under a scratch repository's linked
// worktree, its main checkout, and no repository; the worktree slot gives the tree's state here):
//
//   the row's flag off, under a linked worktree  -> the block's two worktree lines, after the working directory line
//                                                   and before the git line
//   the row's flag on, under no worktree         -> the one line saying so, there
//   a matching flag                              -> nothing
//
// The directories' lines close the update, as the block's order has them (composed; the two were not varied
// together). Each side is a state the slot reader produces: a linked worktree is inside a work tree, so its git
// value is true (slots.ts), and a row that stored the worktree flag stored a repository with it.
test.each<{
  name: string;
  stored: (dirs: Directories) => JsonObject;
  slots: SlotValues;
  lines: (dirs: Directories) => string[];
}>([
  {
    name: "the row's worktree flag off under a linked worktree",
    stored: () => ({ isGitRepo: true }),
    slots: { worktree: "true", git: "true" },
    lines: () => [WORKTREE_LINE, STASH_LINE],
  },
  {
    name: "the flag on under no worktree",
    stored: () => ({ isWorktree: true, isGitRepo: true }),
    slots: { git: "true" },
    lines: () => [WORKTREE_GONE],
  },
  {
    name: "the flag on under a linked worktree, nothing of the worktree",
    stored: () => ({ isWorktree: true, isGitRepo: true }),
    slots: { worktree: "true", git: "true" },
    lines: () => [],
  },
  {
    name: "the flag on under no repository, the git line after the worktree's",
    stored: () => ({ isWorktree: true, isGitRepo: true }),
    slots: {},
    lines: () => [WORKTREE_GONE, GIT_LEFT_LINE],
  },
  {
    name: "the flag off under a worktree beside a dropped directory and a repository entered, the directories last",
    stored: ({ alpha }) => ({ isGitRepo: false, additionalWorkingDirectories: [alpha] }),
    slots: { worktree: "true", git: "true" },
    lines: ({ alpha }) => [WORKTREE_LINE, STASH_LINE, GIT_ENTERED_LINE, REMOVED, entry(alpha)],
  },
])(
  "a resume elsewhere announces $name after the working directory line",
  async ({ stored, slots, lines }) => {
    await withScratch(async (home) => {
      const dirs = launchingWith(home, () => []);
      const document = await written(home, withSnapshot(stored(dirs)));
      const placement = placed(home, ELSEWHERE, PROJECT_FILE);

      expect(tail(derivedAt(document, placement, slots)).system).toEqual([
        [UPDATE_HEADING, CWD_LINE, ...lines(dirs)].join("\n"),
      ]);
    });
  },
);

// Measured at a fenced opening in a linked worktree and in the piece sent again for a changed shell there: the
// two worktree lines sit between the working directory and git lines, the git line true, as the slot reads a
// linked worktree. The tree is a repository, so the git status the true slot draws has one to read.
test("the environment piece carries the worktree lines before its git line, at an opening in a linked worktree and when sent again", async () => {
  const worktreeLines = `\n${WORKTREE_LINE}\n${STASH_LINE}\n - Is a git repository: true`;
  const inWorktree: SlotValues = { worktree: "true", git: "true" };
  await withScratch(async (home) => {
    const opening = placed(home, WORKSPACE, NO_FILES);
    initRepository(opening.tree, home);
    const openingTurn = tail(derivedAt(unplaced(foreignDocument()), opening, inWorktree))
      .system?.[0];
    expect(openingTurn?.split("\n\n")[0]).toBe(
      `# Environment\nYou have been invoked in the following environment: \n - Primary working directory: ${WORKSPACE}${worktreeLines}\n - Platform: linux\n - Shell: bash\n - OS Version: Linux 6.6.0-example`,
    );

    const storing = await written(home, withSnapshot({ isWorktree: true, isGitRepo: true }));
    const moved = placed(home, ELSEWHERE, PROJECT_FILE);
    expect(tail(derivedAt(storing, moved, { shell: "zsh", ...inWorktree })).system).toEqual([
      ENVIRONMENT_PIECE("zsh", "linux").replace("\n - Is a git repository: false", worktreeLines),
    ]);
  });
});

// A profile built with the probe's tree inside a linked worktree carries the two lines in its opening (fenced
// builds under one did), its git line true as a worktree reads, so the derive lifts them out and puts them back by
// the worktree slot alone: once under a worktree, not at all under none.
test("the environment piece of a profile built inside a worktree carries the worktree lines once under a worktree and not at all under none", () => {
  const plain = ENVIRONMENT_PIECE("bash", "linux").replace(
    "Is a git repository: false",
    "Is a git repository: true",
  );
  const captured = plain.replace(
    "\n - Is a git repository: true",
    `\n${WORKTREE_LINE}\n${STASH_LINE}\n - Is a git repository: true`,
  );
  const none = { worktree: false, directories: [] };
  const worktree = { worktree: true, directories: [] };

  const applied = (piece: string, launch: LaunchEnvironment): string => {
    const { bare, splices } = launchSplices(piece, launch);

    return fillSpliced(bare, splices, {});
  };
  expect(applied(captured, none)).toBe(plain);
  expect(applied(captured, worktree)).toBe(captured);
  expect(applied(plain, worktree)).toBe(captured);
});

// A session recorded in a worktree (the row's flag planted beside a repository, as a worktree stores) resumed at
// its own working directory, a repository: under no worktree the update is the one line saying the worktree is
// gone and nothing else; under a linked worktree nothing is announced. The fixture members keep their rows as the
// harness wrote them outside a worktree, since the two worktree lines a marked row's opening would carry hold an
// em dash, which no plain-ASCII fixture spells.
test.each<{ name: string; slots: SlotValues; system: string[] | undefined }>([
  { name: "no worktree", slots: { git: "true" }, system: [`${UPDATE_HEADING}\n${WORKTREE_GONE}`] },
  { name: "a linked worktree", slots: { worktree: "true", git: "true" }, system: undefined },
])(
  "a session recorded in a worktree, resumed at its working directory under $name",
  async ({ slots, system }) => {
    await withScratch(async (home) => {
      const document = await written(home, withSnapshot({ isWorktree: true, isGitRepo: true }));
      const placement = placed(home, WORKSPACE, PROJECT_FILE);
      initRepository(placement.tree, home);

      expect(tail(derivedAt(document, placement, slots)).system).toEqual(system);
    });
  },
);

// The line follows the latest `date` row against the day; it closes the system turn, after a switch's pieces.
test("a day other than the date row's adds the date line last in the system turn, after a model switch's pieces; the row's day adds none", async () => {
  await withScratch(async (home) => {
    const document = await written(home, asIs);
    const here: Placement = placementsUnder(home).fixturePlacement;

    expect(tail(derivedAt(document, here, { date: "2026-03-05" }))).toEqual({
      user: [UNFINISHED, "And now?"],
      system: [DATE_LINE],
    });
    expect(
      tail(derivedAt(document, here, { date: "2026-03-05", model: PROBE_MODEL })).system,
    ).toEqual([`${SWITCH_PIECES}\n\n${DATE_LINE}`]);
    expect(tail(derivedAt(document, here, { model: PROBE_MODEL })).system).toEqual([SWITCH_PIECES]);
  });
});

// Measured with the paths moved by the fence: a stored file gone from its path is named in the row's order, a
// CLAUDE.md new or moved is quoted in the harness's order, and the memory file goes out again in its own reminder,
// never in the notice's contents.
test.each<{
  name: string;
  files: JsonValue;
  tree: Files;
  memory: boolean;
  userFile?: string;
  user: string[];
}>([
  {
    name: "a stored project file with none at the new workspace",
    files: [STORED_PROJECT],
    tree: NO_FILES,
    memory: false,
    user: [reminderOf(`${REREAD}.\n\n${GONE_PROJECT}`), UNFINISHED, "And now?"],
  },
  {
    name: "no stored file and a project file at the new workspace",
    files: [],
    tree: PROJECT_FILE,
    memory: false,
    user: [reminderOf(`${REREAD_CHANGED}\n\n${CONTENTS_ELSEWHERE}`), UNFINISHED, "And now?"],
  },
  {
    name: "a stored project file and a memory file the rows never stored",
    files: [STORED_PROJECT],
    tree: PROJECT_FILE,
    memory: true,
    user: [
      wrapped(`${REREAD_CHANGED}\n\n${CONTENTS_ELSEWHERE}\n\n${GONE_PROJECT}`),
      "MEMORY_REPLACED\n",
      UNFINISHED,
      "And now?",
    ],
  },
  {
    name: "a stored memory file moved with the workspace",
    files: [STORED_PROJECT, STORED_MEMORY],
    tree: PROJECT_FILE,
    memory: true,
    user: [
      wrapped(`${REREAD_CHANGED}\n\n${CONTENTS_ELSEWHERE}\n\n${GONE_PROJECT}\n\n${GONE_MEMORY}`),
      "MEMORY_REPLACED\n",
      UNFINISHED,
      "And now?",
    ],
  },
  {
    name: "a stored memory file with none at the new workspace",
    files: [STORED_PROJECT, STORED_MEMORY],
    tree: PROJECT_FILE,
    memory: false,
    user: [
      reminderOf(`${REREAD_CHANGED}\n\n${CONTENTS_ELSEWHERE}\n\n${GONE_PROJECT}\n\n${GONE_MEMORY}`),
      UNFINISHED,
      "And now?",
    ],
  },
  {
    name: "a stored memory file listed before the project file, gone in the row's order",
    files: [STORED_MEMORY, STORED_PROJECT],
    tree: PROJECT_FILE,
    memory: false,
    user: [
      reminderOf(`${REREAD_CHANGED}\n\n${CONTENTS_ELSEWHERE}\n\n${GONE_MEMORY}\n\n${GONE_PROJECT}`),
      UNFINISHED,
      "And now?",
    ],
  },
  {
    name: "a stored user-level file moved with the config directory, the same content",
    files: [STORED_USER, STORED_PROJECT],
    tree: PROJECT_FILE,
    memory: false,
    userFile: USER_CONTENT,
    user: [
      reminderOf(
        `${REREAD_CHANGED}\n\nUSER_SAME\n\n${CONTENTS_ELSEWHERE}\n\n${GONE_USER}\n\n${GONE_PROJECT}`,
      ),
      UNFINISHED,
      "And now?",
    ],
  },
  {
    name: "a stored user-level file moved with the config directory, other content",
    files: [STORED_USER, STORED_PROJECT],
    tree: PROJECT_FILE,
    memory: false,
    userFile: USER_CONTENT_CHANGED,
    user: [
      reminderOf(
        `${REREAD_CHANGED}\n\nUSER_CHANGED\n\n${CONTENTS_ELSEWHERE}\n\n${GONE_USER}\n\n${GONE_PROJECT}`,
      ),
      UNFINISHED,
      "And now?",
    ],
  },
  {
    name: "a stored user-level file with none in the config directory",
    files: [STORED_USER, STORED_PROJECT],
    tree: PROJECT_FILE,
    memory: false,
    user: [
      reminderOf(`${REREAD_CHANGED}\n\n${CONTENTS_ELSEWHERE}\n\n${GONE_USER}\n\n${GONE_PROJECT}`),
      UNFINISHED,
      "And now?",
    ],
  },
  {
    name: "a user-level file the rows never stored",
    files: [STORED_PROJECT],
    tree: PROJECT_FILE,
    memory: false,
    userFile: USER_CONTENT,
    user: [
      reminderOf(`${REREAD_CHANGED}\n\nUSER_SAME\n\n${CONTENTS_ELSEWHERE}\n\n${GONE_PROJECT}`),
      UNFINISHED,
      "And now?",
    ],
  },
  {
    name: "the project file stored under .claude and present there at the new workspace",
    files: [STORED_DOT],
    tree: DOT_FILE,
    memory: false,
    user: [
      reminderOf(`${REREAD_CHANGED}\n\n${CONTENTS_DOT}\n\n${GONE_DOT}`),
      UNFINISHED,
      "And now?",
    ],
  },
  {
    name: "both project locations present, the root one quoted first",
    files: [STORED_PROJECT],
    tree: { ...PROJECT_FILE, ...DOT_FILE },
    memory: false,
    user: [
      reminderOf(
        `${REREAD_CHANGED}\n\n${CONTENTS_ELSEWHERE}\n\n${CONTENTS_DOT}\n\n${GONE_PROJECT}`,
      ),
      UNFINISHED,
      "And now?",
    ],
  },
  {
    name: "AGENTS.md standing in where no CLAUDE.md does",
    files: [STORED_PROJECT],
    tree: { "AGENTS.md": "# Agents project\n\nAnswer kindly.\n" },
    memory: false,
    user: [
      reminderOf(`${REREAD_CHANGED}\n\n${CONTENTS_AGENTS}\n\n${GONE_PROJECT}`),
      UNFINISHED,
      "And now?",
    ],
  },
])("the instruction files re-read: $name", async ({ files, tree, memory, userFile, user }) => {
  await withScratch(async (home) => {
    const document = await written(home, withFiles(files));
    const placement = placed(home, ELSEWHERE, tree);
    if (memory) outputFileSync(join(home, memoryPath(ELSEWHERE)), MEMORY_CONTENT);
    if (userFile !== undefined) outputFileSync(join(home, "CLAUDE.md"), userFile);

    expect(tail(derivedAt(document, placement))).toEqual({
      user: user.map((text) =>
        text
          .replace("MEMORY_REPLACED", memoryReplaced(home))
          .replace("USER_SAME", USER_CONTENTS(home, USER_CONTENT))
          .replace("USER_CHANGED", USER_CONTENTS(home, USER_CONTENT_CHANGED)),
      ),
      system: [`${UPDATE_HEADING}\n${CWD_LINE}`],
    });
  });
});

// Measured at the recorded working directory, the fence binding the claim (fenced resumes at 2.1.353 under fable,
// the ancestor's and subdirectory's locations under sonnet-5-5 too): the harness holds each stored file to its path
// and names a stored path it read no file at gone, whichever location it was. The fence lays an ancestor's
// location empty; a subdirectory's file goes unread at a start, so it is named gone standing with the same content.
test.each<{
  name: string;
  files: JsonValue;
  tree: Files;
  snapshot?: JsonObject;
  user: string[];
  system?: string[];
}>([
  {
    name: "the stored project file present with the same content, the control",
    files: [STORED_PROJECT],
    tree: PROJECT_FILE,
    user: [UNFINISHED, "And now?"],
  },
  {
    name: "the stored project file gone",
    files: [STORED_PROJECT],
    tree: NO_FILES,
    user: [reminderOf(`${REREAD}.\n\n${GONE_PROJECT}`), UNFINISHED, "And now?"],
  },
  {
    name: "the stored project file with other content",
    files: [STORED_PROJECT],
    tree: CHANGED_FILE,
    user: [reminderOf(`${REREAD_CHANGED}\n\n${CONTENTS_HERE_CHANGED}`), UNFINISHED, "And now?"],
  },
  {
    name: "the stored .claude/CLAUDE.md gone",
    files: [STORED_DOT],
    tree: NO_FILES,
    user: [reminderOf(`${REREAD}.\n\n${GONE_DOT}`), UNFINISHED, "And now?"],
  },
  {
    name: "a stored AGENTS.md with a CLAUDE.md standing now",
    files: [STORED_AGENTS],
    tree: PROJECT_FILE,
    user: [
      reminderOf(`${REREAD_CHANGED}\n\n${CONTENTS_HERE}\n\n${GONE_AGENTS}`),
      UNFINISHED,
      "And now?",
    ],
  },
  {
    name: "the stored CLAUDE.md gone with an AGENTS.md standing in",
    files: [STORED_PROJECT],
    tree: AGENTS_ONLY,
    user: [
      reminderOf(`${REREAD_CHANGED}\n\n${CONTENTS_AGENTS_HERE}\n\n${GONE_PROJECT}`),
      UNFINISHED,
      "And now?",
    ],
  },
  {
    name: "a stored project file at an ancestor's location, the cwd's own the same",
    files: [STORED_ANCESTOR, STORED_PROJECT],
    tree: PROJECT_FILE,
    user: [reminderOf(`${REREAD}.\n\n${GONE_ANCESTOR}`), UNFINISHED, "And now?"],
  },
  {
    name: "a stored project file at an ancestor's location, the cwd's own changed",
    files: [STORED_ANCESTOR, STORED_PROJECT],
    tree: CHANGED_FILE,
    user: [
      reminderOf(`${REREAD_CHANGED}\n\n${CONTENTS_HERE_CHANGED}\n\n${GONE_ANCESTOR}`),
      UNFINISHED,
      "And now?",
    ],
  },
  {
    name: "a stored project file at a subdirectory's location, standing there with the same content",
    files: [STORED_PROJECT, STORED_SUB],
    tree: WITH_SUB,
    user: [reminderOf(`${REREAD}.\n\n${GONE_SUB}`), UNFINISHED, "And now?"],
  },
  {
    name: "a stored project file at a subdirectory's location, absent",
    files: [STORED_PROJECT, STORED_SUB],
    tree: PROJECT_FILE,
    user: [reminderOf(`${REREAD}.\n\n${GONE_SUB}`), UNFINISHED, "And now?"],
  },
  {
    name: "the stored project file gone beside a dropped additional working directory",
    files: [STORED_PROJECT],
    tree: NO_FILES,
    snapshot: { additionalWorkingDirectories: ["/home/example/other"] },
    user: [reminderOf(`${REREAD}.\n\n${GONE_PROJECT}`), UNFINISHED, "And now?"],
    system: [`${UPDATE_HEADING}\n${REMOVED}\n${entry("/home/example/other")}`],
  },
])(
  "the instruction files re-read at the recorded working directory: $name",
  async ({ files, tree, snapshot, user, system }) => {
    await withScratch(async (home) => {
      const document = await written(home, (attachment) =>
        withSnapshot(snapshot ?? {})(withFiles(files)(attachment)),
      );
      const placement = placed(home, WORKSPACE, tree);

      expect(tail(derivedAt(document, placement))).toEqual({ user, system });
    });
  },
);

// Claude Code keys the memory file by the project root, not the cwd (GAPS `project`): a session opened in a
// repository's subdirectory stores its AutoMem path under the root's slug, and the derive reads the file there,
// so the row stands and the notice names the project file alone; keyed by the cwd, the stored file would read as
// gone and the one at the root's slug would never be read.
test("the memory file is keyed by the project slot's root: a stored AutoMem path under the root's slug stands on resume, and the opening quotes the file from there", async () => {
  await withScratch(async (home) => {
    const root = dirname(ELSEWHERE);
    const memory = join(home, memoryPath(root));
    outputFileSync(join(home, memoryPath(root)), MEMORY_CONTENT);
    const stored = { path: memory, type: "AutoMem", content: STORED_MEMORY.content };
    const document = await written(home, withFiles([STORED_PROJECT, stored]));
    const placement = placed(home, ELSEWHERE, PROJECT_FILE);

    expect(tail(derivedAt(document, placement, { project: root }))).toEqual({
      user: [
        reminderOf(`${REREAD_CHANGED}\n\n${CONTENTS_ELSEWHERE}\n\n${GONE_PROJECT}`),
        UNFINISHED,
        "And now?",
      ],
      system: [`${UPDATE_HEADING}\n${CWD_LINE}`],
    });
    expect(tail(derivedAt(document, placement)).user[0]).toContain(
      `Instructions no longer present: ${memory}`,
    );

    const opening = tail(derivedAt(unplaced(foreignDocument()), placement, { project: root }));
    expect(opening.user.find((text) => text.includes("Auto-memory"))).toContain(
      `Contents of ${memory} (user's auto-memory, persists across conversations):`,
    );
  });
});

// On resume the harness sends the turn message as a list of text blocks, not one: the notice, the memory reminder,
// the fixture's notification, and the text, on the wire with no cache mark, since the system turn after it, the
// last message, takes the mark on its last block; the control's turn, the last message there, is the fixture's
// notification and its text block under the mark (a message of one bare block would go as a string, GAPS
// `message-form`).
test("the turn message goes out as a list of text blocks: the notice, the memory reminder, the fixture's notification, and the text, the system turn after it under the mark; the control's last block carries the mark", async () => {
  await withScratch(async (home) => {
    const document = await written(home, withFiles([STORED_PROJECT, STORED_MEMORY]));
    const moved = placed(home, ELSEWHERE, PROJECT_FILE);
    outputFileSync(join(home, memoryPath(ELSEWHERE)), MEMORY_CONTENT);
    const here: Placement = placementsUnder(home).fixturePlacement;
    const lastBlockOf = (message: JsonObject | undefined): JsonValue | undefined =>
      Array.isArray(message?.content) ? message.content.at(-1) : undefined;

    const [turn, following] = wireMessagesOf(derivedAt(document, moved)).slice(-2);
    expect(turn?.content).toEqual([
      textBlock(
        wrapped(`${REREAD_CHANGED}\n\n${CONTENTS_ELSEWHERE}\n\n${GONE_PROJECT}\n\n${GONE_MEMORY}`),
      ),
      textBlock(`${memoryReplaced(home)}\n`),
      textBlock(UNFINISHED),
      textBlock("And now?"),
    ]);
    expect(following?.role).toBe("system");
    expect(lastBlockOf(following)).toMatchObject({ cache_control: { type: "ephemeral" } });
    const unmoved = await written(home, withFiles([STORED_PROJECT]));
    const control = wireMessagesOf(derivedAt(unmoved, here));
    expect(control.at(-1)?.content).toEqual([
      textBlock(UNFINISHED),
      { ...textBlock("And now?"), cache_control: { type: "ephemeral" } },
    ]);
  });
});

// The page's grammar skips code spans and fenced blocks wherever Markdown places them: a double-backtick span, a
// span across a line break, and a fence inside a blockquote keep an `@path` literal, so none refuses; a leading
// byte-order mark is quoted by neither the harness (measured) nor the derive.
test("an @path inside a code span or a fenced block, wherever Markdown places it, is no import", async () => {
  await withScratch(async (home) => {
    const document = await written(home, withFiles([]));
    const content = [
      "# Example project",
      "",
      "See ``@README.md`` here.",
      "",
      "A span `that runs",
      "on @docs/next.md` and closes.",
      "",
      "> ```text",
      "> @docs/quoted.md",
      "> ```",
      "",
      "- a list item's fence:",
      "  ```",
      "  <!-- @docs/listed.md stays, a comment in a fence -->",
      "  ```",
      "",
      "Mail example-user@example.com, not an import.",
      "",
    ].join("\n");
    const placement = placed(home, ELSEWHERE, { "CLAUDE.md": `\uFEFF${content}` });

    expect(tail(derivedAt(document, placement)).user[0]).toStartWith(
      wrapped(
        `${REREAD_CHANGED}\n\nContents of ${ELSEWHERE}/CLAUDE.md (project instructions, checked into the codebase):\n\n${content.trimEnd()}`,
      ),
    );
  });
});

// One text is parsed once: a fence that opens the file right after a byte-order mark is a fence, so the comment
// inside it stays; a memory file's empty frontmatter goes, as the harness quotes it (measured).
test("a fence opening the file after a byte-order mark keeps its comment, and a memory file's empty frontmatter goes", async () => {
  await withScratch(async (home) => {
    const document = await written(home, withFiles([]));
    const body = "```\n<!-- kept: a comment in a fence -->\n```\n";
    const placement = placed(home, ELSEWHERE, { "CLAUDE.md": `\uFEFF${body}` });
    outputFileSync(
      join(home, memoryPath(ELSEWHERE)),
      "---\n---\n# Keep\n\n- kept after an empty frontmatter.\n",
    );
    const { user } = tail(derivedAt(document, placement));

    expect(user[0]).toBe(
      wrapped(
        `${REREAD_CHANGED}\n\nContents of ${ELSEWHERE}/CLAUDE.md (project instructions, checked into the codebase):\n\n${body.trimEnd()}`,
      ),
    );
    expect(user[1]).toContain("> # Keep\n> \n> - kept after an empty frontmatter.");
    expect(user[1]).not.toContain("---");
  });
});

// The harness strips a block comment before it expands imports: a workspace CLAUDE.md whose `@path` stood inside
// one opened live with the comment gone and nothing imported, where the same `@path` outside a comment imported the
// file (fenced openings at 2.1.358, GAPS `instruction-comments`). A code span after the comment keeps its `@path`
// literal: the spans are read off the stripped text, where the comment's removal moved them.
test("an @path inside a block-level comment is no import: the comment goes and the file is quoted", async () => {
  await withScratch(async (home) => {
    const document = await written(home, withFiles([]));
    const body =
      "# Example project\n\nAnswer tersely.\n\n<!-- @notes.txt -->\n\nKeep `@notes.txt` literal.\n";
    const placement = placed(home, ELSEWHERE, {
      "CLAUDE.md": body,
      "notes.txt": "example notes\n",
    });
    const { user } = tail(derivedAt(document, placement));

    expect(user[0]).toBe(
      reminderOf(
        `${REREAD_CHANGED}\n\nContents of ${ELSEWHERE}/CLAUDE.md (project instructions, checked into the codebase):\n\n# Example project\n\nAnswer tersely.\n\nKeep \`@notes.txt\` literal.`,
      ),
    );
  });
});

// A path that is no directory holds no rules, and a directory standing where a file is read is no file: the
// placement is read, never crashed on (the same checks the layout and the skills listing make).
test("a regular file at .claude/rules holds no rules, and a directory named CLAUDE.md stands as no file", async () => {
  await withScratch(async (home) => {
    const document = await written(home, withFiles([]));
    const placement = placed(home, ELSEWHERE, { ".claude/rules": "not a directory\n" });
    mkdirSync(join(placement.tree, "CLAUDE.md"), { recursive: true });
    const expected = {
      user: [reminderOf(`${REREAD_CHANGED}\n\n${CONTENTS_AGENTS}`), UNFINISHED, "And now?"],
      system: [`${UPDATE_HEADING}\n${CWD_LINE}`],
    };
    writeFileSync(join(placement.tree, "AGENTS.md"), "# Agents project\n\nAnswer kindly.\n");

    expect(tail(derivedAt(document, placement))).toEqual(expected);
  });
});

// Store data is refused at the boundary, never healed: an instructions entry short of its three fields names
// the row and the deepest field at fault, and a `files` field that is no list names the row and the field.
test("a stored instructions entry without its content, or a files field that is no list, refuses by the row's uuid", async () => {
  await withScratch(async (home) => {
    const placement = placed(home, ELSEWHERE, PROJECT_FILE);
    const short = await written(
      home,
      withFiles([STORED_PROJECT, { path: "/home/example/x.md", type: "User" }]),
    );
    expect(() => derivedAt(short, placement)).toThrow(
      /instructions row [0-9a-f-]+: files\[1\]\.content: a required property/,
    );

    const bad = await written(home, withFiles("bad"));
    expect(() => derivedAt(bad, placement)).toThrow(
      /instructions row [0-9a-f-]+: files: must be array/,
    );
  });
});

// A session relocated once carries two environment rows, the trajectory's environment keeping the first cwd.
test("the environment update's former working directory is the latest environment row's, not the first's", async () => {
  await withScratch(async (home) => {
    const first = "/repo/old";
    const latest = "/repo/new";
    const { rows: all, boundary } = await fullRowsAtBoundary<
      StoreRow & { subtype?: string; attachment?: JsonObject }
    >();
    const rows = all.slice(0, boundary).flatMap((row): StoreRow[] => {
      if (row.type !== "attachment" || row.attachment === undefined) return [row];
      if (row.attachment.type === "instructions") {
        const files = [{ ...STORED_PROJECT, path: `${latest}/CLAUDE.md` }];

        return [{ ...row, attachment: { ...row.attachment, files } }];
      }
      if (row.attachment.type !== "environment") return [row];
      const snapshot = row.attachment.snapshot as JsonObject;
      const at = (workingDirectory: string): JsonObject => ({
        ...row.attachment,
        snapshot: { ...snapshot, workingDirectory },
      });

      return [
        { ...row, attachment: at(first) },
        { ...row, uuid: "00000000-0000-4000-8000-00000000aa01", attachment: at(latest) },
      ];
    });
    const path = sessionPath(home, WORKSPACE, SESSION_ID);
    await writeRows(path, withListingRows(rows));
    const document = await readSession(path);
    const placement = placed(home, ELSEWHERE, PROJECT_FILE);

    expect(document.trajectory.trajectories[0]?.trajectory.environments?.[0]?.cwd).toBe(first);
    expect(tail(derivedAt(document, placement))).toEqual({
      user: [
        reminderOf(
          `${REREAD_CHANGED}\n\n${CONTENTS_ELSEWHERE}\n\nInstructions no longer present: ${latest}/CLAUDE.md`,
        ),
        UNFINISHED,
        "And now?",
      ],
      system: [`${UPDATE_HEADING}\n - Primary working directory: ${ELSEWHERE} (was ${latest})`],
    });
  });
});

// The notice names a read project file under the workspace with the config directory inside the tree
// (`<tree>/cfg`): a home's exclusion from the tree covers the home's own files alone.
test("a read .claude/CLAUDE.md is quoted under the workspace with the config directory inside the tree", async () => {
  await withScratch(async (scratch) => {
    const tree = join(scratch, "tree");
    const home = join(tree, "cfg");
    mkdirSync(home, { recursive: true });
    const document = await written(scratch, withFiles([STORED_DOT]));
    const placement: Placement = { home, userHome: scratch, workspace: ELSEWHERE, tree };
    outputFileSync(join(tree, ".claude/CLAUDE.md"), "# Dot project\n\nAnswer softly.\n");

    expect(tail(derivedAt(document, placement)).user[0]).toBe(
      reminderOf(`${REREAD_CHANGED}\n\n${CONTENTS_DOT}\n\n${GONE_DOT}`),
    );
  });
});

// One fenced opening with a CLAUDE.md laid in the config directory quoted it before the workspace's under one header.
test("an opening quotes the config directory's CLAUDE.md before the workspace's under one header", async () => {
  await withScratch((home) => {
    const placement = placed(home, ELSEWHERE, PROJECT_FILE);
    outputFileSync(join(home, "CLAUDE.md"), USER_CONTENT);
    const opening = derive(unplaced(foreignDocument()), TURN, placement, FULL_SLOTS);
    const [instructions] = turnTexts(opening);

    expect(instructions).toBe(
      wrapped(
        `${INSTRUCTIONS_HEADER}\n\n${USER_CONTENTS(home, USER_CONTENT)}\n\n${CONTENTS_ELSEWHERE}`,
      ),
    );
  });
});

// What the harness says of a file type the derive does not lay, and of a path stored twice or a User or AutoMem
// entry stored twice, is unmeasured: each refuses by name, as does a row storing the directories or the worktree
// flag in a shape the harness never wrote.
test.each<{ name: string; files: JsonValue; snapshot: JsonObject; tree: Files; refused: RegExp }>([
  {
    name: "a stored file of a type the derive does not lay",
    files: [
      STORED_PROJECT,
      { path: `${WORKSPACE}/CLAUDE.local.md`, type: "Local", content: "Be brief." },
    ],
    snapshot: {},
    tree: PROJECT_FILE,
    refused: /type Local/,
  },
  {
    name: "a stored project file listed twice",
    files: [STORED_PROJECT, STORED_PROJECT],
    snapshot: {},
    tree: PROJECT_FILE,
    refused: /twice/,
  },
  {
    name: "two stored entries of two types naming one path",
    files: [{ ...STORED_USER, path: STORED_PROJECT.path }, STORED_PROJECT],
    snapshot: {},
    tree: PROJECT_FILE,
    refused: /twice/,
  },
  {
    name: "a CLAUDE.local.md in the workspace",
    files: [STORED_PROJECT],
    snapshot: {},
    tree: { ...PROJECT_FILE, "CLAUDE.local.md": "Mine.\n" },
    refused: /CLAUDE\.local\.md, which no capture measured/,
  },
  {
    name: "a workspace file that imports another",
    files: [STORED_PROJECT],
    snapshot: {},
    tree: {
      "CLAUDE.md": "# Example project\n\nSee @docs/guide.md and keep `@README.md` literal.\n",
    },
    refused: /imports a file/,
  },
  {
    name: "a workspace file importing a path whose first character is an escaped space",
    files: [STORED_PROJECT],
    snapshot: {},
    tree: {
      "CLAUDE.md": "# Example project\n\n- API conventions @\\ Design\\ Docs/api-conventions.md\n",
    },
    refused: /imports a file/,
  },
  {
    name: "a stored file that imported another",
    files: [{ ...STORED_PROJECT, content: "# Example project\n\n- @~/.claude/mine.md" }],
    snapshot: {},
    tree: PROJECT_FILE,
    refused: /imports a file/,
  },
  {
    name: "a workspace holding rules under .claude/rules",
    files: [STORED_PROJECT],
    snapshot: {},
    tree: { ...PROJECT_FILE, ".claude/rules/frontend/react.md": "Use hooks.\n" },
    refused: /rules under \.claude\/rules, which no capture measured/,
  },
  {
    name: "a snapshot storing the additional working directories as no list of strings",
    files: [STORED_PROJECT],
    snapshot: { additionalWorkingDirectories: "/home/example/other" },
    tree: PROJECT_FILE,
    refused: /additionalWorkingDirectories: must be array/,
  },
  {
    name: "a snapshot storing the worktree flag as no boolean",
    files: [STORED_PROJECT],
    snapshot: { isWorktree: "true" },
    tree: PROJECT_FILE,
    refused: /isWorktree: must be boolean/,
  },
])("unmeasured, refused by name: $name", async ({ files, snapshot, tree, refused }) => {
  await withScratch(async (home) => {
    const document = await written(home, (attachment) =>
      withSnapshot(snapshot)(withFiles(files)(attachment)),
    );
    const placement = placed(home, WORKSPACE, tree);

    expect(() => derivedAt(document, placement)).toThrow(refused);
    expect(() => derivedAt(document, placement)).toThrow(/GAPS resume-announcements/);
  });
});

// The fence lays the home apart from a session's, so a User or AutoMem file gone or changed at its own path is
// unmeasured and refuses by name (a probe that writes the session once the sandbox's home is known measures it);
// the same file there with the same content stands, the control, as the build's resume turns show.
test.each<{ name: string; type: string; laid: string | undefined }>([
  { name: "the user-level file gone from its own path", type: "User", laid: undefined },
  {
    name: "the user-level file with other content at its own path",
    type: "User",
    laid: USER_CONTENT_CHANGED,
  },
  { name: "the memory file gone from its own path", type: "AutoMem", laid: undefined },
  {
    name: "the memory file with other content at its own path",
    type: "AutoMem",
    laid: "# Memory\n\n- forgotten\n",
  },
])("unmeasured, refused by name: $name", async ({ type, laid }) => {
  await withScratch(async (home) => {
    const under = type === "User" ? "CLAUDE.md" : memoryPath(WORKSPACE);
    const content = type === "User" ? USER_CONTENT : MEMORY_CONTENT;
    const stored = { path: join(home, under), type, content: content.trimEnd() };
    const document = await written(home, withFiles([STORED_PROJECT, stored]));
    const placement = placed(home, WORKSPACE, PROJECT_FILE);
    if (laid !== undefined) outputFileSync(join(home, under), laid);
    const reason =
      laid === undefined ? "is gone from its own path" : "has other content at its own path";

    expect(() => derivedAt(document, placement)).toThrow(
      `the ${type} file ${stored.path} ${reason}`,
    );
    expect(() => derivedAt(document, placement)).toThrow(/GAPS resume-announcements/);

    outputFileSync(join(home, under), content);
    expect(tail(derivedAt(document, placement))).toEqual({
      user: [UNFINISHED, "And now?"],
      system: undefined,
    });
  });
});

// The turn after the harness's own compaction with the environment changed announces the update as a continuing
// turn does, the listings whole where no delta row stands since the boundary, and the files and the date afresh
// (fenced resumes of hand-authored sessions at 2.1.358, the OS version changed, GAPS `reopening-rows`); with the
// environment as recorded it sends the date and the files afresh, as before.
test("the turn after the harness's compaction announces an environment change with the rest afresh", async () => {
  await withScratch(async (home) => {
    const document = await written(home, asIs, true);
    const moved = placed(home, ELSEWHERE, PROJECT_FILE);
    const here: Placement = placementsUnder(home).fixturePlacement;

    const elsewhere = tail(derivedAt(document, moved, { date: "2026-03-05" }));
    expect(elsewhere.system?.[0]).toStartWith("# Environment update");
    expect(elsewhere.system?.[0]).toContain(ELSEWHERE);
    expect(elsewhere.system?.[0]).toEndWith("Today's date is 2026-03-05.");
    expect(
      elsewhere.user.some((text) =>
        text.startsWith("<system-reminder>\nCodebase and user instructions"),
      ),
    ).toBe(true);
    const { user, system } = tail(derivedAt(document, here, { date: "2026-03-05" }));
    expect(user.at(-1)).toBe("And now?");
    expect(
      user.some((text) => text.startsWith("<system-reminder>\nCodebase and user instructions")),
    ).toBe(true);
    expect(system?.[0]).toEndWith("Today's date is 2026-03-05.");
    expect(system?.[0]).not.toContain("# Environment update");
  });
});

// A compaction's request carried none of the three in the fence (the moved workspace, the later day).
test("a compaction turn announces nothing: the request elsewhere on a later day equals the one at the recorded placement", async () => {
  await withScratch(async (home) => {
    const document = await written(home, asIs);
    const moved = placed(home, ELSEWHERE, PROJECT_FILE);
    const here: Placement = placementsUnder(home).fixturePlacement;
    const compact: Turn = { type: "compact" };

    const elsewhere = derivedAt(document, moved, { date: "2026-03-05" }, compact);
    expect(elsewhere.messages).toEqual(derivedAt(document, here, {}, compact).messages);
    expect(JSON.stringify(elsewhere)).not.toContain(UPDATE_HEADING);
  });
});

test("a reminder for a file the placement lacks is left out rather than quoted empty", async () => {
  const foreign = unplaced(foreignDocument());
  await withScratch((scratch) => {
    const request = derive(
      foreign,
      { type: "user", text: "Next." },
      placementsUnder(scratch).placement,
      {},
    );
    expect(turnTexts(request).map((text) => text.slice(0, 29))).toEqual([
      "<system-reminder>\nAttribution",
      "Next.",
    ]);
  });
});

test("the memory reminder quotes the first 200 lines of the memory file, frontmatter and block comments gone, and says what it cut", async () => {
  await withScratch((home) => {
    const lines = Array.from({ length: 250 }, (_line, index) => `- note ${index + 1}`);
    outputFileSync(
      join(home, memoryPath(WORKSPACE)),
      `---\ntitle: memory\n---\n<!-- a note to the maintainer -->\n# Memory\n\n${lines.join("\n")}\n`,
    );
    const request = derive(
      unplaced(foreignDocument()),
      { type: "user", text: "Next." },
      placementsUnder(home).fixturePlacement,
    );
    const memory = turnTexts(request).find((text) => text.includes("Auto-memory is shown below."));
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
    outputFileSync(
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
      unplaced(foreignDocument()),
      { type: "user", text: "Next." },
      placedAt(home, workspace),
    );
    const instructions = turnTexts(request).find((text) =>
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
    outputFileSync(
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
      unplaced(foreignDocument()),
      { type: "user", text: "Next." },
      placedAt(home, workspace),
    );
    const instructions = turnTexts(request).find((text) =>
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
    // 177-character lines (178 bytes: one two-byte letter), 141 of them under the cap with their newlines, as
    // the binary kept them; a byte count would have stopped at 140.
    const lines = Array.from(
      { length: 150 },
      (_line, index) =>
        `- line ${String(index + 1).padStart(3, "0")} ${"abcdefghij".repeat(16)} cab\u00e9`,
    );
    outputFileSync(
      join(home, memoryPath(WORKSPACE)),
      `# Memory\n- The probe likes short answers.\n${lines.join("\n")}\n- the final line\n`,
    );
    const request = derive(
      unplaced(foreignDocument()),
      { type: "user", text: "Next." },
      placementsUnder(home).fixturePlacement,
    );
    const memory = turnTexts(request).find((text) => text.includes("Auto-memory is shown below."));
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

// The derive reads the workspace's files under the tree and names them where the harness has them, at the claim:
// a live run shows the tree there, so the reminder's path is the one the harness prints.
test("the instruction reminder reads CLAUDE.md under the tree and names it under the workspace the session claims", async () => {
  await withScratch((scratch) => {
    const placement = placed(scratch, WORKSPACE, { "CLAUDE.md": "Keep it short.\n" });
    const text = instructionsText(placement);

    expect(text).toContain(
      `Contents of ${WORKSPACE}/CLAUDE.md (project instructions, checked into the codebase):`,
    );
    expect(text).toContain("Keep it short.");
    expect(text).not.toContain(placement.tree);
  });
});

// Measured on 2.1.353 with HOME and CLAUDE_CONFIG_DIR apart: the skills, the memory file, and the config file holding
// the device id all come from the config directory, and nothing under the user home's `.claude` is read.
test("a real placement: the skills, the memory reminder, and the device id come from the config directory, and the same files under the user home's .claude are not read", async () => {
  const foreign = unplaced(foreignDocument());
  await withScratch(async (userHome) => {
    const { placement, files } = settingsPlacement(userHome);
    const { home, workspace } = placement;
    for (const [path, text] of [
      [join(home, "skills", "mine", "SKILL.md"), "---\nname: mine\ndescription: Mine\n---\n"],
      [
        join(userHome, ".claude", "skills", "decoy", "SKILL.md"),
        "---\nname: decoy\ndescription: Decoy\n---\n",
      ],
      [join(home, memoryPath(workspace)), "# Memory\n\n- from the config directory\n"],
      [join(userHome, ".claude", memoryPath(workspace)), "# Memory\n\n- from the user home\n"],
      [files.config, JSON.stringify({ userID: "cfg-device" })],
      [join(userHome, ".claude.json"), JSON.stringify({ userID: "os-device" })],
    ] as const) {
      await plantLines(path, [text]);
    }

    const request = derive(foreign, { type: "user", text: "Next." }, placement, {});
    const memory = turnTexts(request).find((text) => text.includes("Auto-memory")) ?? "";
    const listing = systemTexts(request)[0] ?? "";
    const rendered = JSON.stringify(anthropic.render(request));

    expect(listing).toContain("- mine: Mine");
    expect(listing).not.toContain("decoy");
    expect(memory).toContain(`Contents of ${join(home, memoryPath(workspace))}`);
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
    await plantLines(path, [text]);
  }

  const laid = (await placementLayout(harness, source))(sandbox);

  expect(laid.map((entry) => `${entry.root}:${entry.path}`)).toEqual([
    "home:skills/mine/SKILL.md",
    `home:${memoryPath(sandbox.workspace)}`,
  ]);
  expect(memoryPath(sandbox.workspace)).not.toBe(memoryPath(repository));
  expect(memoryPath(repository)).not.toBe(memoryPath(source.workspace));
});

// A linked worktree's `.git` file points at the main checkout, and the sandbox binds the caller's directory as it
// stands, so the sandbox's project root is the main checkout and the memory file lands under its slug; read off an
// empty tree instead, it would name the sandbox workspace, where the binary never looks.
test("the live sandbox lays a linked worktree's memory file under the main checkout's slug, the destination read off the caller's directory it binds", async () => {
  using scratch = tempRoot("verbatim-derive-");
  const { repository, linked } = scratchRepositories(scratch.path);
  const source = {
    home: join(scratch.path, "cfg"),
    userHome: join(scratch.path, "os"),
    workspace: linked,
    tree: linked,
  };
  outputFileSync(join(source.home, memoryPath(repository)), "# Memory\n");
  await using sandbox = await makeHome(layoutOf(harness, source), harness.launch.homeUnder, {
    kind: "bound",
    tree: linked,
    claim: linked,
    files: await placementLayout(harness, source),
  });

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
  const foreign = unplaced(foreignDocument());
  await withScratch((userHome) => {
    const home = join(userHome, ".claude");
    const workspace = join(userHome, "work");
    mkdirSync(workspace, { recursive: true });
    outputFileSync(join(userHome, ".claude.json"), JSON.stringify({ userID: "os-device" }));
    outputFileSync(join(home, ".claude.json"), JSON.stringify({ userID: "cfg-device" }));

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

// A repository of one commit on main, `74d0105 add notes`, under `scratch/<name>`; the placement for it, its homes
// the scratch directory's `home` and the scratch directory itself.
function oneCommitRepository(scratch: string, name = "work"): Placement {
  const workspace = join(scratch, name);
  const home = join(scratch, "home");
  mkdirSync(home, { recursive: true });
  initRepository(workspace, scratch);
  writeFileSync(join(workspace, "notes.txt"), "probe notes\n");
  git(workspace, scratch, ["add", "notes.txt"]);
  git(workspace, scratch, ["commit", "-q", "-m", "add notes"]);

  return { home, userHome: scratch, workspace, tree: workspace };
}

// The git status block of a derive of `document` for the next user turn in `placement`: the first text of the
// opening message, where the reminders stand.
function statusOf(document: SessionDocument, placement: Placement): string {
  return turnTexts(derive(document, { type: "user", text: "Next." }, placement, {}))[0] ?? "";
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

// The lines are what 2.1.353 printed for repositories authored to show each: the branch `git branch --show-current`
// names, the remote's default branch with its `origin/` cut, the user the configuration names, the short status,
// the last five commits as `git log --oneline` prints them.
test(
  "a document from elsewhere opened in a repository carries the git status after the files and before the attribution: the branch, the remote's default branch, the user, the short status, and the last commits",
  async () => {
    const foreign = unplaced(foreignDocument());
    await withScratch((scratch) => {
      const placement = authoredRepository(scratch);
      const request = derive(foreign, { type: "user", text: "Next." }, placement, {});
      const opening = turnTexts(request);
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
      expect(systemTexts(request)[0]).toContain(" - Is a git repository: true");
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

// A detached checkout names `HEAD`, a clean tree `(clean)`, a user no configuration names no line, and no remote
// `main`; an unborn branch names itself over no commits, and a status past 2,000 characters is cut with the note.
test(
  "the git status of a detached, clean, unnamed checkout, and of an unborn branch over 250 untracked files, cut at the measured place",
  async () => {
    const foreign = unplaced(foreignDocument());
    await withScratch((scratch) => {
      const placement = oneCommitRepository(scratch, "detached");
      git(placement.tree, scratch, ["checkout", "-q", "74d0105"]);
      const request = derive(foreign, { type: "user", text: "Next." }, placement, {});
      expect(turnTexts(request)[0]).toBe(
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
      initRepository(many, scratch);
      for (let index = 1; index <= 250; index += 1) {
        writeFileSync(join(many, `f${String(index).padStart(3, "0")}.txt`), `${index}\n`);
      }
      const wide = derive(foreign, { type: "user", text: "Next." }, placedAt(scratch, many), {});
      const [status] = turnTexts(wide);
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

// The harness's git reads the user-level configuration under the user home, which the live run lays from the
// caller's (the plug-in's placement paths), so the derive reads it too: the user it names and the settings that
// shape the status; a configuration under the harness home is another file, read by neither; a broken one under
// the user home breaks every git reading, which the harness's own request is unmeasured for, so it refuses by name.
test(
  "a .gitconfig under the user home names the user and shapes the status as the harness's git reads it; one under the harness home changes nothing; a broken one under the user home refuses by name",
  async () => {
    const foreign = unplaced(foreignDocument());
    await withScratch((scratch) => {
      const placement = oneCommitRepository(scratch);
      writeFileSync(join(placement.tree, "loose.txt"), "loose\n");
      const unread = [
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
      expect(statusOf(foreign, placement)).toContain(
        [
          "\nMain branch (you will usually use this for PRs): main",
          "",
          "Git user: Someone Else",
          "",
          "Status:",
          "(clean)",
          "",
          "Recent commits:",
          "74d0105 add notes\n",
        ].join("\n"),
      );
      rmSync(join(scratch, ".gitconfig"));
      writeFileSync(join(placement.home, ".gitconfig"), configured);
      expect(statusOf(foreign, placement)).toContain(unread);

      writeFileSync(join(scratch, ".gitconfig"), "[[[\n");
      expect(() => statusOf(foreign, placement)).toThrow(/bad config line 1 in file .*\.gitconfig/);
    });
  },
  REPOSITORY_CAP,
);

// A reading leaves the repository as it found it: git refreshes a stale index entry under `git status` unless the
// optional lock is declined (a touched tracked file rewrote .git/index without it).
test(
  "the derive rewrites no index: a touched tracked file leaves .git/index byte for byte",
  async () => {
    const foreign = unplaced(foreignDocument());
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
    const foreign = unplaced(foreignDocument());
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
    const foreign = unplaced(foreignDocument());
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
      const compactedStatus = turnTexts(
        derive(unplaced(answeredForeign()), { type: "compact" }, placement, {}),
      ).find((text) => text.startsWith(GIT_STATUS_OPENING));
      expect(compactedStatus).toStartWith(
        `${GIT_STATUS_OPENING}\nThis is the git status after the conversation was compacted.`,
      );
    });
  },
  REPOSITORY_CAP,
);

// The derive expands a `~` in the repository's own configuration under the user home, the HOME the launcher hands
// the binary (launch.ts), never under the config directory: an include of `~/name.gitconfig` under a layout where
// the two differ names the user home's file, to the git-user slot the block prints and to the status's own reading.
test("a git reading expands a ~ in the repository's configuration under the user home, not the config directory", async () => {
  await withScratch((scratch) => {
    const userHome = join(scratch, "user-home");
    const home = join(scratch, "config-home");
    const tree = join(scratch, "tree");
    const names: readonly [root: string, name: string][] = [
      [userHome, "user-home-user"],
      [home, "config-home-user"],
    ];
    for (const [root, name] of names) {
      layUnder(root, { "name.gitconfig": `[user]\n\tname = ${name}\n` });
    }
    initRepository(tree, userHome);
    appendFileSync(join(tree, ".git", "config"), "[include]\n\tpath = ~/name.gitconfig\n");

    const inputs: SlotInputs = {
      workspace: WORKSPACE,
      tree,
      home,
      userHome,
      temp: join(scratch, "temp"),
      model: "probe-model",
      date: "2026-01-02",
      tokenBudget: 190000,
      env: { PATH: process.env.PATH ?? "" },
    };
    const user = SLOT_RULES["git-user"].value(inputs);
    expect(user).toBe("user-home-user");
    const text = gitStatusText(
      { home, userHome, workspace: WORKSPACE, tree },
      { git: "true", "git-user": user ?? "" },
      "start",
    );

    expect(text).toContain("Git user: user-home-user");
    expect(text).not.toContain("config-home-user");
  });
});
