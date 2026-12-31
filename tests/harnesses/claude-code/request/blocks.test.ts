// The two reminders that quote files, the project's CLAUDE.md and the auto-memory file, in the harness's own
// wording, and what a resume announces of a placement that changed since the session's rows were written: the
// environment update, the date line, and the instruction files re-read, measured in the fence at 2.1.353 (GAPS
// `resume-announcements`); a drift in the rendered request here is exactly the diff `request --check` prints.

import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { projectPathToHash } from "cc-session-io";
import { omit } from "es-toolkit";
import {
  COMPACT_BOUNDARY,
  type StoreRow,
} from "../../../../src/harnesses/claude-code/harness/records.ts";
import {
  instructionsText,
  type LaunchEnvironment,
  launchSplices,
  memoryPath,
} from "../../../../src/harnesses/claude-code/request/blocks.ts";
import { deriveRequest } from "../../../../src/harnesses/claude-code/request/derive.ts";
import { sessionPath } from "../../../../src/harnesses/claude-code/session/locate.ts";
import { readSession } from "../../../../src/harnesses/claude-code/session/read.ts";
import { writeRows } from "../../../../src/harnesses/claude-code/session/write.ts";
import type {
  Placement,
  SessionDocument,
  Turn,
} from "../../../../src/harnesses/contract/records/records.ts";
import { fillSpliced } from "../../../../src/profile/measure/slots.ts";
import type { Profile, SlotValues } from "../../../../src/profile/store/records.ts";
import { anthropic } from "../../../../src/request/anthropic.ts";
import type { Request } from "../../../../src/request/records.ts";
import type { JsonObject, JsonValue } from "../../../../src/shared/json.ts";
import {
  chained,
  derive,
  FULL_SESSION,
  FULL_SLOTS,
  FULL_TREE,
  fixtureValues,
  foreignDocument,
  LISTING_ATTACHMENTS,
  placementsUnder,
  profile,
  rowsOf,
  SESSION_ID,
  texts,
  UNFINISHED_AGENT_NOTIFICATION,
  WORKSPACE,
  withScratch,
  wrapped,
} from "../harness/fixtures.ts";

// The fixture's rows name example-model, so a derive under it announces no model switch and the announcements
// stand alone; the probe's own model string draws the switch beside them.
const SESSION_MODEL = "example-model";
const PROBE_MODEL = "probe-model";
const TURN: Turn = { type: "user", text: "And now?" };
// The fixture's background agent rides on every resume: its notification, the seam newline on it, right before the text.
const UNFINISHED = `${UNFINISHED_AGENT_NOTIFICATION}\n`;

// Where the session is resumed: the recorded workspace, or another, whose files the scratch tree holds.
const ELSEWHERE = "/home/example/elsewhere";
const PROJECT_CONTENT = "# Example project\n\nAnswer tersely.\n";
const STORED_MEMORY_PATH = "/home/example/.claude/projects/-home-example-project/memory/MEMORY.md";
const STORED_USER_PATH = "/home/example/.claude/CLAUDE.md";
const MEMORY_CONTENT = "# Memory\n\n- remembered\n";
const USER_CONTENT = "# User rules\n\nBe brief.\n";
const USER_CONTENT_CHANGED = "# User rules\n\nBe thorough.\n";
const QUOTE_NOTE = `Each line's leading "> " was added here: leave it out of edits to the file.`;

// The harness's texts at 2.1.353, byte for byte.
const UPDATE_HEADING = "# Environment update";
const CWD_LINE = ` - Primary working directory: ${ELSEWHERE} (was ${WORKSPACE})`;
const GIT_ENTERED_LINE = " - Is a git repository: true (was false)";
const ADDED = " - Additional working directories added:";
const REMOVED = " - Additional working directories removed:";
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
  const messages = request.messages ?? [];
  const last = messages.at(-1);
  if (last?.extras?.role === "system") return { user: texts(messages.at(-2)), system: texts(last) };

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
async function written(home: string, edit: RowEdit, whole = false): Promise<SessionDocument> {
  const all = await rowsOf<StoreRow & { subtype?: string; attachment?: JsonObject }>(FULL_SESSION);
  const boundary = all.findIndex(
    (row) => row.type === "system" && row.subtype === COMPACT_BOUNDARY,
  );
  const rows = (whole ? all : all.slice(0, boundary)).map((row) =>
    row.type === "attachment" && row.attachment !== undefined
      ? { ...row, attachment: edit(row.attachment) }
      : row,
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
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(tree, path)), { recursive: true });
    writeFileSync(join(tree, path), text);
  }

  return { home, userHome: home, workspace, tree };
}

function layUnderHome(home: string, path: string, text: string): void {
  const file = join(home, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
}

// The derive with the day and environment the rows record, so only the case's own change is announced.
function derivedAt(
  document: SessionDocument,
  placement: Placement,
  slots: SlotValues = {},
  turn: Turn = TURN,
): Request {
  const values = fixtureValues(placement, { ...FULL_SLOTS, model: SESSION_MODEL, ...slots });

  return deriveRequest(document, profile(), turn, placement, values);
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
          `${wrapped(`${REREAD_CHANGED}\n\n${CONTENTS_ELSEWHERE}\n\n${GONE_PROJECT}`)}\n`,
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
    const here: Placement = { home, userHome: home, workspace: WORKSPACE, tree: FULL_TREE };
    const marked = JSON.parse(
      JSON.stringify(profile()).replaceAll("Linux 6.6.0-example", "{os-version}"),
    ) as Profile;
    const slots = fixtureValues(moved, {
      ...FULL_SLOTS,
      model: SESSION_MODEL,
      "os-version": "Linux 7.0.0-example",
    });

    expect(tail(deriveRequest(document, marked, TURN, moved, slots)).system).toEqual([
      ENVIRONMENT_PIECE("bash", "linux").replace("Linux 6.6.0-example", "Linux 7.0.0-example"),
    ]);
    expect(tail(derivedAt(document, here))).toEqual({
      user: [UNFINISHED, "And now?"],
      system: undefined,
    });
  });
});

/** The two directories a launch may name, made under the scratch home so the settings read keeps them. */
interface Directories {
  readonly alpha: string;
  readonly beta: string;
}

// The settings file the derive reads under the harness home names the launch's directories; the directories stand
// under the scratch so the read keeps them.
function launchingWith(home: string, named: (dirs: Directories) => readonly string[]): Directories {
  const dirs = { alpha: join(home, "dirs", "alpha"), beta: join(home, "dirs", "beta") };
  mkdirSync(dirs.alpha, { recursive: true });
  mkdirSync(dirs.beta, { recursive: true });
  layUnderHome(
    home,
    "settings.json",
    JSON.stringify({ permissions: { additionalDirectories: named(dirs) } }),
  );

  return dirs;
}

// Measured in the fence with the user settings file naming the launch's directories (2.1.353 under
// claude-fable-5-1, one shape per capture): the launch's directories beyond the row's are listed as added in the
// launch's order, the row's beyond the launch's as removed in the row's order, the added before the removed, both
// after the working directory and git lines; a set the row stores as the launch names it draws no line.
test.each<{
  name: string;
  stored: (dirs: Directories) => string[];
  launch: (dirs: Directories) => string[];
  slots: SlotValues;
  lines: (dirs: Directories) => string[];
}>([
  {
    name: "the stored directory dropped by the launch",
    stored: ({ alpha }) => [alpha],
    launch: () => [],
    slots: {},
    lines: ({ alpha }) => [REMOVED, entry(alpha)],
  },
  {
    name: "a directory the launch adds beside the stored one",
    stored: ({ alpha }) => [alpha],
    launch: ({ alpha, beta }) => [alpha, beta],
    slots: {},
    lines: ({ beta }) => [ADDED, entry(beta)],
  },
  {
    name: "two stored directories dropped, in the row's order",
    stored: ({ beta, alpha }) => [beta, alpha],
    launch: () => [],
    slots: {},
    lines: ({ beta, alpha }) => [REMOVED, entry(beta), entry(alpha)],
  },
  {
    name: "two directories added, in the launch's order",
    stored: () => [],
    launch: ({ beta, alpha }) => [beta, alpha],
    slots: {},
    lines: ({ beta, alpha }) => [ADDED, entry(beta), entry(alpha)],
  },
  {
    name: "one swapped for another, the added before the removed",
    stored: ({ alpha }) => [alpha],
    launch: ({ beta }) => [beta],
    slots: {},
    lines: ({ alpha, beta }) => [ADDED, entry(beta), REMOVED, entry(alpha)],
  },
  {
    name: "the git state changed beside a dropped directory, the git line first",
    stored: ({ alpha }) => [alpha],
    launch: () => [],
    slots: { git: "true" },
    lines: ({ alpha }) => [GIT_ENTERED_LINE, REMOVED, entry(alpha)],
  },
  {
    name: "the stored set named again by the launch",
    stored: ({ alpha, beta }) => [alpha, beta],
    launch: ({ alpha, beta }) => [alpha, beta],
    slots: {},
    lines: () => [],
  },
])(
  "a resume elsewhere announces $name after the working directory line",
  async ({ stored, launch, slots, lines }) => {
    await withScratch(async (home) => {
      const dirs = launchingWith(home, launch);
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

// The launch's lines go around the environment piece's git line, found in the marked piece: a recorded cwd that
// spells a git line inside its path put the listing inside the path, the real git line untouched.
test("a workspace spelling a git line in its path keeps the launch's directories after the real git line", async () => {
  await withScratch(async (home) => {
    const dirs = launchingWith(home, ({ alpha }) => [alpha]);
    const cwd = "/project/\n - Is a git repository: false\n/sub";
    const opening = placed(home, cwd, NO_FILES);
    const piece = tail(derivedAt(foreignDocument(), opening, { git: "false" })).system?.[0]?.split(
      "\n\n",
    )[0];

    expect(piece).toContain(
      ` - Primary working directory: ${cwd}\n - Is a git repository: false\n - Additional working directories:\n  - ${dirs.alpha}\n - Platform: linux`,
    );

    // A cwd spelling a worktree line keeps it: the lines come out of the marked piece, where the cwd is a marker.
    const spelled = `/project/\n${WORKTREE_LINE}\n/sub`;
    const worktree = tail(
      derivedAt(foreignDocument(), placed(home, spelled, NO_FILES), {
        git: "false",
        worktree: "true",
      }),
    ).system?.[0]?.split("\n\n")[0];
    expect(worktree).toContain(
      ` - Primary working directory: ${spelled}\n${WORKTREE_LINE}\n${STASH_LINE}\n - Is a git repository: false\n - Additional working directories:\n  - ${dirs.alpha}\n - Platform: linux`,
    );
  });
});

// Measured at a fenced opening and in the piece sent again for a changed shell (the row storing the launch's set;
// the piece beside a changed set is unmeasured), the launch's directories listed after the git line; the replayed
// first turn keeps the row's own text, so the stored set is not relisted there.
test("the environment piece lists the launch's directories after its git line, at an opening and when sent again; the update at the recorded placement carries the directories' lines alone", async () => {
  await withScratch(async (home) => {
    const dirs = launchingWith(home, ({ beta, alpha }) => [beta, alpha]);
    const listed = `\n - Is a git repository: false\n - Additional working directories:\n  - ${dirs.beta}\n  - ${dirs.alpha}\n - Platform: linux`;
    const opening = placed(home, WORKSPACE, NO_FILES);
    const openingTurn = tail(derivedAt(foreignDocument(), opening, { git: "false" })).system?.[0];
    expect(openingTurn?.split("\n\n")[0]).toBe(
      `# Environment\nYou have been invoked in the following environment: \n - Primary working directory: ${WORKSPACE}${listed}\n - Shell: bash\n - OS Version: Linux 6.6.0-example`,
    );

    const storing = await written(
      home,
      withSnapshot({ additionalWorkingDirectories: [dirs.beta, dirs.alpha] }),
    );
    const moved = placed(home, ELSEWHERE, PROJECT_FILE);
    expect(tail(derivedAt(storing, moved, { shell: "zsh", git: "false" })).system).toEqual([
      ENVIRONMENT_PIECE("zsh", "linux").replace(
        "\n - Is a git repository: false\n - Platform: linux",
        listed,
      ),
    ]);

    const document = await written(home, asIs);
    const here: Placement = { home, userHome: home, workspace: WORKSPACE, tree: FULL_TREE };
    expect(tail(derivedAt(document, here)).system).toEqual([
      [UPDATE_HEADING, ADDED, entry(dirs.beta), entry(dirs.alpha)].join("\n"),
    ]);
  });
});

// Measured in the fence (2.1.353 under claude-fable-5-1, the fence's own tree under a scratch repository's linked
// worktree, its main checkout, and no repository; the worktree slot gives the tree's state here): the row's
// worktree flag off under a linked worktree draws the block's two worktree lines after the working directory line
// and before the git line; the flag on under no worktree draws the one line saying so there; a matching flag
// draws nothing. The directories' lines close the update, as the block's order has them (composed; the two were
// not varied together).
test.each<{
  name: string;
  stored: (dirs: Directories) => JsonObject;
  slots: SlotValues;
  lines: (dirs: Directories) => string[];
}>([
  {
    name: "the row's worktree flag off under a linked worktree",
    stored: () => ({}),
    slots: { worktree: "true" },
    lines: () => [WORKTREE_LINE, STASH_LINE],
  },
  {
    name: "the flag on under no worktree",
    stored: () => ({ isWorktree: true }),
    slots: {},
    lines: () => [WORKTREE_GONE],
  },
  {
    name: "the flag on under a linked worktree, nothing of the worktree",
    stored: () => ({ isWorktree: true }),
    slots: { worktree: "true" },
    lines: () => [],
  },
  {
    name: "the flag on under no repository, the git line after the worktree's",
    stored: () => ({ isWorktree: true }),
    slots: { git: "true" },
    lines: () => [WORKTREE_GONE, GIT_ENTERED_LINE],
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
// two worktree lines sit between the working directory and git lines.
test("the environment piece carries the worktree lines before its git line, at an opening in a linked worktree and when sent again", async () => {
  const worktreeLines = `\n${WORKTREE_LINE}\n${STASH_LINE}\n - Is a git repository: false`;
  await withScratch(async (home) => {
    const opening = placed(home, WORKSPACE, NO_FILES);
    const openingTurn = tail(derivedAt(foreignDocument(), opening, { worktree: "true" }))
      .system?.[0];
    expect(openingTurn?.split("\n\n")[0]).toBe(
      `# Environment\nYou have been invoked in the following environment: \n - Primary working directory: ${WORKSPACE}${worktreeLines}\n - Platform: linux\n - Shell: bash\n - OS Version: Linux 6.6.0-example`,
    );

    const storing = await written(home, withSnapshot({ isWorktree: true }));
    const moved = placed(home, ELSEWHERE, PROJECT_FILE);
    expect(tail(derivedAt(storing, moved, { shell: "zsh", worktree: "true" })).system).toEqual([
      ENVIRONMENT_PIECE("zsh", "linux").replace("\n - Is a git repository: false", worktreeLines),
    ]);
  });
});

// A profile built with the probe's tree inside a linked worktree carries the two lines in its opening (fenced
// builds under one did), so the derive lifts them out and puts them back by the worktree slot alone: once under
// a worktree, not at all under none.
test("the environment piece of a profile built inside a worktree carries the worktree lines once under a worktree and not at all under none", () => {
  const plain = ENVIRONMENT_PIECE("bash", "linux");
  const captured = plain.replace(
    "\n - Is a git repository: false",
    `\n${WORKTREE_LINE}\n${STASH_LINE}\n - Is a git repository: false`,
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

// A session recorded in a worktree (the row's flag planted) resumed at its own working directory: under no worktree
// the update is the one line saying the worktree is gone and nothing else; under a linked worktree nothing is
// announced. The fixture members keep their rows as the harness wrote them outside a worktree, since the two
// worktree lines a marked row's opening would carry hold an em dash, which no plain-ASCII fixture spells.
test.each<{ name: string; slots: SlotValues; system: string[] | undefined }>([
  { name: "no worktree", slots: {}, system: [`${UPDATE_HEADING}\n${WORKTREE_GONE}`] },
  { name: "a linked worktree", slots: { worktree: "true" }, system: undefined },
])(
  "a session recorded in a worktree, resumed at its working directory under $name",
  async ({ slots, system }) => {
    await withScratch(async (home) => {
      const document = await written(home, withSnapshot({ isWorktree: true }));
      const placement = placed(home, WORKSPACE, PROJECT_FILE);

      expect(tail(derivedAt(document, placement, slots)).system).toEqual(system);
    });
  },
);

// The line follows the latest `date` row against the day; it closes the system turn, after a switch's pieces.
test("a day other than the date row's adds the date line last in the system turn, after a model switch's pieces; the row's day adds none", async () => {
  await withScratch(async (home) => {
    const document = await written(home, asIs);
    const here: Placement = { home, userHome: home, workspace: WORKSPACE, tree: FULL_TREE };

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
    user: [`${wrapped(`${REREAD}.\n\n${GONE_PROJECT}`)}\n`, UNFINISHED, "And now?"],
  },
  {
    name: "no stored file and a project file at the new workspace",
    files: [],
    tree: PROJECT_FILE,
    memory: false,
    user: [`${wrapped(`${REREAD_CHANGED}\n\n${CONTENTS_ELSEWHERE}`)}\n`, UNFINISHED, "And now?"],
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
      `${wrapped(`${REREAD_CHANGED}\n\n${CONTENTS_ELSEWHERE}\n\n${GONE_PROJECT}\n\n${GONE_MEMORY}`)}\n`,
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
      `${wrapped(`${REREAD_CHANGED}\n\n${CONTENTS_ELSEWHERE}\n\n${GONE_MEMORY}\n\n${GONE_PROJECT}`)}\n`,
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
      `${wrapped(`${REREAD_CHANGED}\n\nUSER_SAME\n\n${CONTENTS_ELSEWHERE}\n\n${GONE_USER}\n\n${GONE_PROJECT}`)}\n`,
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
      `${wrapped(`${REREAD_CHANGED}\n\nUSER_CHANGED\n\n${CONTENTS_ELSEWHERE}\n\n${GONE_USER}\n\n${GONE_PROJECT}`)}\n`,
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
      `${wrapped(`${REREAD_CHANGED}\n\n${CONTENTS_ELSEWHERE}\n\n${GONE_USER}\n\n${GONE_PROJECT}`)}\n`,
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
      `${wrapped(`${REREAD_CHANGED}\n\nUSER_SAME\n\n${CONTENTS_ELSEWHERE}\n\n${GONE_PROJECT}`)}\n`,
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
      `${wrapped(`${REREAD_CHANGED}\n\n${CONTENTS_DOT}\n\n${GONE_DOT}`)}\n`,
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
      `${wrapped(`${REREAD_CHANGED}\n\n${CONTENTS_ELSEWHERE}\n\n${CONTENTS_DOT}\n\n${GONE_PROJECT}`)}\n`,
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
      `${wrapped(`${REREAD_CHANGED}\n\n${CONTENTS_AGENTS}\n\n${GONE_PROJECT}`)}\n`,
      UNFINISHED,
      "And now?",
    ],
  },
])("the instruction files re-read: $name", async ({ files, tree, memory, userFile, user }) => {
  await withScratch(async (home) => {
    const document = await written(home, withFiles(files));
    const placement = placed(home, ELSEWHERE, tree);
    if (memory) layUnderHome(home, memoryPath(ELSEWHERE), MEMORY_CONTENT);
    if (userFile !== undefined) layUnderHome(home, "CLAUDE.md", userFile);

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
    user: [`${wrapped(`${REREAD}.\n\n${GONE_PROJECT}`)}\n`, UNFINISHED, "And now?"],
  },
  {
    name: "the stored project file with other content",
    files: [STORED_PROJECT],
    tree: CHANGED_FILE,
    user: [`${wrapped(`${REREAD_CHANGED}\n\n${CONTENTS_HERE_CHANGED}`)}\n`, UNFINISHED, "And now?"],
  },
  {
    name: "the stored .claude/CLAUDE.md gone",
    files: [STORED_DOT],
    tree: NO_FILES,
    user: [`${wrapped(`${REREAD}.\n\n${GONE_DOT}`)}\n`, UNFINISHED, "And now?"],
  },
  {
    name: "a stored AGENTS.md with a CLAUDE.md standing now",
    files: [STORED_AGENTS],
    tree: PROJECT_FILE,
    user: [
      `${wrapped(`${REREAD_CHANGED}\n\n${CONTENTS_HERE}\n\n${GONE_AGENTS}`)}\n`,
      UNFINISHED,
      "And now?",
    ],
  },
  {
    name: "the stored CLAUDE.md gone with an AGENTS.md standing in",
    files: [STORED_PROJECT],
    tree: AGENTS_ONLY,
    user: [
      `${wrapped(`${REREAD_CHANGED}\n\n${CONTENTS_AGENTS_HERE}\n\n${GONE_PROJECT}`)}\n`,
      UNFINISHED,
      "And now?",
    ],
  },
  {
    name: "a stored project file at an ancestor's location, the cwd's own the same",
    files: [STORED_ANCESTOR, STORED_PROJECT],
    tree: PROJECT_FILE,
    user: [`${wrapped(`${REREAD}.\n\n${GONE_ANCESTOR}`)}\n`, UNFINISHED, "And now?"],
  },
  {
    name: "a stored project file at an ancestor's location, the cwd's own changed",
    files: [STORED_ANCESTOR, STORED_PROJECT],
    tree: CHANGED_FILE,
    user: [
      `${wrapped(`${REREAD_CHANGED}\n\n${CONTENTS_HERE_CHANGED}\n\n${GONE_ANCESTOR}`)}\n`,
      UNFINISHED,
      "And now?",
    ],
  },
  {
    name: "a stored project file at a subdirectory's location, standing there with the same content",
    files: [STORED_PROJECT, STORED_SUB],
    tree: WITH_SUB,
    user: [`${wrapped(`${REREAD}.\n\n${GONE_SUB}`)}\n`, UNFINISHED, "And now?"],
  },
  {
    name: "a stored project file at a subdirectory's location, absent",
    files: [STORED_PROJECT, STORED_SUB],
    tree: PROJECT_FILE,
    user: [`${wrapped(`${REREAD}.\n\n${GONE_SUB}`)}\n`, UNFINISHED, "And now?"],
  },
  {
    name: "the stored project file gone beside a dropped additional working directory",
    files: [STORED_PROJECT],
    tree: NO_FILES,
    snapshot: { additionalWorkingDirectories: ["/home/example/other"] },
    user: [`${wrapped(`${REREAD}.\n\n${GONE_PROJECT}`)}\n`, UNFINISHED, "And now?"],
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
    layUnderHome(home, memoryPath(root), MEMORY_CONTENT);
    const stored = { path: memory, type: "AutoMem", content: STORED_MEMORY.content };
    const document = await written(home, withFiles([STORED_PROJECT, stored]));
    const placement = placed(home, ELSEWHERE, PROJECT_FILE);

    expect(tail(derivedAt(document, placement, { project: root }))).toEqual({
      user: [
        `${wrapped(`${REREAD_CHANGED}\n\n${CONTENTS_ELSEWHERE}\n\n${GONE_PROJECT}`)}\n`,
        UNFINISHED,
        "And now?",
      ],
      system: [`${UPDATE_HEADING}\n${CWD_LINE}`],
    });
    expect(tail(derivedAt(document, placement)).user[0]).toContain(
      `Instructions no longer present: ${memory}`,
    );

    const opening = tail(derivedAt(foreignDocument(), placement, { project: root }));
    expect(opening.user.find((text) => text.includes("Auto-memory"))).toContain(
      `Contents of ${memory} (user's auto-memory, persists across conversations):`,
    );
  });
});

// A real session resumed in the fence drew the turn message as three text blocks where the derive sent one (field
// pass 10): the notice, the memory reminder, and the text, a list on the wire with no cache mark, since the system
// turn after it takes the mark; the control's turn, the last message here, is the fixture's notification and its text block under the mark
// (the string form of a bare block is `message-form`'s, pinned in derive.test.ts).
test("the turn message goes out as a list of text blocks: the notice, the memory reminder, the fixture's notification, and the text; the control's last block carries the mark", async () => {
  await withScratch(async (home) => {
    const document = await written(home, withFiles([STORED_PROJECT, STORED_MEMORY]));
    const moved = placed(home, ELSEWHERE, PROJECT_FILE);
    layUnderHome(home, memoryPath(ELSEWHERE), MEMORY_CONTENT);
    const here: Placement = { home, userHome: home, workspace: WORKSPACE, tree: FULL_TREE };
    const turnOf = (request: Request): JsonValue | undefined =>
      (anthropic.render(request).messages as JsonObject[]).at(-2)?.content;

    expect(turnOf(derivedAt(document, moved))).toEqual([
      {
        type: "text",
        text: wrapped(
          `${REREAD_CHANGED}\n\n${CONTENTS_ELSEWHERE}\n\n${GONE_PROJECT}\n\n${GONE_MEMORY}`,
        ),
      },
      { type: "text", text: `${memoryReplaced(home)}\n` },
      { type: "text", text: UNFINISHED },
      { type: "text", text: "And now?" },
    ]);
    const unmoved = await written(home, withFiles([STORED_PROJECT]));
    const control = anthropic.render(derivedAt(unmoved, here)).messages as JsonObject[];
    expect(control.at(-1)?.content).toEqual([
      { type: "text", text: UNFINISHED },
      { type: "text", text: "And now?", cache_control: { type: "ephemeral" } },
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
    layUnderHome(
      home,
      memoryPath(ELSEWHERE),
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

// A path that is no directory holds no rules, and a directory standing where a file is read is no file: the
// placement is read, never crashed on (the same checks the layout and the skills listing make).
test("a regular file at .claude/rules holds no rules, and a directory named CLAUDE.md stands as no file", async () => {
  await withScratch(async (home) => {
    const document = await written(home, withFiles([]));
    const placement = placed(home, ELSEWHERE, { ".claude/rules": "not a directory\n" });
    mkdirSync(join(placement.tree, "CLAUDE.md"), { recursive: true });
    const expected = {
      user: [`${wrapped(`${REREAD_CHANGED}\n\n${CONTENTS_AGENTS}`)}\n`, UNFINISHED, "And now?"],
      system: [`${UPDATE_HEADING}\n${CWD_LINE}`],
    };
    writeFileSync(join(placement.tree, "AGENTS.md"), "# Agents project\n\nAnswer kindly.\n");

    expect(tail(derivedAt(document, placement))).toEqual(expected);
  });
});

// Store data is refused at the boundary, never healed: an instructions entry short of its three fields names
// the row and the index, and a `files` field that is no list names the row.
test("a stored instructions entry without its content, or a files field that is no list, refuses by the row's uuid", async () => {
  await withScratch(async (home) => {
    const placement = placed(home, ELSEWHERE, PROJECT_FILE);
    const short = await written(
      home,
      withFiles([STORED_PROJECT, { path: "/home/example/x.md", type: "User" }]),
    );
    expect(() => derivedAt(short, placement)).toThrow(
      /instructions row [0-9a-f-]+ stores an entry at index 1/,
    );

    const bad = await written(home, withFiles("bad"));
    expect(() => derivedAt(bad, placement)).toThrow(
      /instructions row [0-9a-f-]+ stores files that are no list/,
    );
  });
});

// A session relocated once carries two environment rows, the trajectory's environment keeping the first cwd.
test("the environment update's former working directory is the latest environment row's, not the first's", async () => {
  await withScratch(async (home) => {
    const first = "/repo/old";
    const latest = "/repo/new";
    const all = await rowsOf<StoreRow & { subtype?: string; attachment?: JsonObject }>(
      FULL_SESSION,
    );
    const boundary = all.findIndex(
      (row) => row.type === "system" && row.subtype === COMPACT_BOUNDARY,
    );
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
        `${wrapped(`${REREAD_CHANGED}\n\n${CONTENTS_ELSEWHERE}\n\nInstructions no longer present: ${latest}/CLAUDE.md`)}\n`,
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
    mkdirSync(join(tree, ".claude"), { recursive: true });
    writeFileSync(join(tree, ".claude", "CLAUDE.md"), "# Dot project\n\nAnswer softly.\n");

    expect(tail(derivedAt(document, placement)).user[0]).toBe(
      `${wrapped(`${REREAD_CHANGED}\n\n${CONTENTS_DOT}\n\n${GONE_DOT}`)}\n`,
    );
  });
});

// One fenced opening with a CLAUDE.md laid in the config directory quoted it before the workspace's under one header.
test("an opening quotes the config directory's CLAUDE.md before the workspace's under one header", async () => {
  await withScratch((home) => {
    const placement = placed(home, ELSEWHERE, PROJECT_FILE);
    layUnderHome(home, "CLAUDE.md", USER_CONTENT);
    const values = fixtureValues(placement, FULL_SLOTS);
    const opening = deriveRequest(foreignDocument(), profile(), TURN, placement, values);
    const [instructions] = texts(opening.messages?.at(-2));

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
    refused: /additionalWorkingDirectories is not a list of strings/,
  },
  {
    name: "a snapshot storing the worktree flag as no boolean",
    files: [STORED_PROJECT],
    snapshot: { isWorktree: "true" },
    tree: PROJECT_FILE,
    refused: /isWorktree is not a boolean/,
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
    if (laid !== undefined) layUnderHome(home, under, laid);
    const reason =
      laid === undefined ? "is gone from its own path" : "has other content at its own path";

    expect(() => derivedAt(document, placement)).toThrow(
      `the ${type} file ${stored.path} ${reason}`,
    );
    expect(() => derivedAt(document, placement)).toThrow(/GAPS resume-announcements/);

    layUnderHome(home, under, content);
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
    const here: Placement = { home, userHome: home, workspace: WORKSPACE, tree: FULL_TREE };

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
    const here: Placement = { home, userHome: home, workspace: WORKSPACE, tree: FULL_TREE };
    const compact: Turn = { type: "compact" };

    const elsewhere = derivedAt(document, moved, { date: "2026-03-05" }, compact);
    expect(elsewhere.messages).toEqual(derivedAt(document, here, {}, compact).messages);
    expect(JSON.stringify(elsewhere)).not.toContain(UPDATE_HEADING);
  });
});

test("a reminder for a file the placement lacks is left out rather than quoted empty", async () => {
  const foreign = foreignDocument();
  await withScratch((scratch) => {
    const request = derive(
      foreign,
      { type: "user", text: "Next." },
      placementsUnder(scratch).placement,
      {},
    );
    expect(texts(request.messages?.at(-2)).map((text) => text.slice(0, 29))).toEqual([
      "<system-reminder>\nAttribution",
      "Next.",
    ]);
  });
});

test("the memory reminder quotes the first 200 lines of the memory file, frontmatter and block comments gone, and says what it cut", async () => {
  await withScratch((home) => {
    const memoryDir = join(home, "projects", projectPathToHash(WORKSPACE), "memory");
    mkdirSync(memoryDir, { recursive: true });
    const lines = Array.from({ length: 250 }, (_line, index) => `- note ${index + 1}`);
    writeFileSync(
      join(memoryDir, "MEMORY.md"),
      `---\ntitle: memory\n---\n<!-- a note to the maintainer -->\n# Memory\n\n${lines.join("\n")}\n`,
    );
    const request = derive(
      foreignDocument(),
      { type: "user", text: "Next." },
      { home, userHome: home, workspace: WORKSPACE, tree: FULL_TREE },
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
      { home, userHome: home, workspace, tree: workspace },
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
      { home, userHome: home, workspace, tree: workspace },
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
    const memoryDir = join(home, "projects", projectPathToHash(WORKSPACE), "memory");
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
      { home, userHome: home, workspace: WORKSPACE, tree: FULL_TREE },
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

// The derive reads the workspace's files under the tree and names them where the harness has them, at the claim:
// a live run shows the tree there, so the reminder's path is the one the harness prints.
test("the instruction reminder reads CLAUDE.md under the tree and names it under the workspace the session claims", async () => {
  await withScratch((scratch) => {
    const tree = join(scratch, "tree");
    mkdirSync(tree, { recursive: true });
    writeFileSync(join(tree, "CLAUDE.md"), "Keep it short.\n");

    const text = instructionsText({
      home: scratch,
      userHome: scratch,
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
