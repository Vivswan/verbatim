// What the probe suites owe other parts: paths the runner can place, an Edit of a file read first as the harness's
// read-before-edit check requires of its strictest models, two members with different skills so the listing is
// seen computed, and the memory file where the store's slug rule puts it. None of these is visible in the suite
// data alone.
import { expect, setDefaultTimeout, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { homeUnder } from "../../../../src/harnesses/claude-code/harness/records.ts";
import { PROBE } from "../../../../src/harnesses/claude-code/launch/probe.ts";
import { skillOfText } from "../../../../src/harnesses/claude-code/listings/skills.ts";
import {
  CONTEXT_OPENING,
  gitStatusText,
} from "../../../../src/harnesses/claude-code/request/blocks.ts";
import { PERSISTED_OVER_BYTES } from "../../../../src/harnesses/claude-code/session/output-cut.ts";
import { slotValues } from "../../../../src/profile/measure/slots.ts";
import type {
  ModelStep,
  ProbeFile,
  ProbeRepository,
  ProbeStep,
  ToolCall,
} from "../../../../src/profile/probe/runner/records.ts";
import { materializeRepository } from "../../../../src/profile/probe/runner/repository.ts";
import { laidText } from "../../../../src/profile/probe/runner/run.ts";
import { makeHome, sandboxPlacement } from "../../../../src/sandbox/process/home.ts";
import type { JsonObject } from "../../../../src/shared/json.ts";
import { placedAt } from "../../../helpers/contract/placement.ts";
import { CHILD_CAP } from "../../../helpers/host/constants.ts";
import { profile } from "../harness/fixtures.ts";

setDefaultTimeout(CHILD_CAP);

const PLACEMENT = placedAt("/tmp/example-home", "/tmp/example-work");

function modelSteps(steps: readonly ProbeStep[]): ModelStep[] {
  return steps.filter((step): step is ModelStep => step.type === "model");
}

function suite(name: string): { steps: readonly ProbeStep[]; calls: ModelStep["tool_calls"] } {
  const found = PROBE.find((candidate) => candidate.name === name);
  if (found === undefined) throw new Error(`no suite ${name}`);

  return { steps: found.steps, calls: modelSteps(found.steps).flatMap((step) => step.tool_calls) };
}

// The Edit calls of `calls` whose file no earlier Read of the list named. The harness's read-before-edit check
// refuses such an Edit under Claude Opus 4.6, Claude Haiku 4.5 and older models; a newer model may edit an unread
// file when reading it needs no permission prompt and the Read tool is available, and a Bash view of the file
// (cat, head, sed -n 'X,Yp', grep and the like, one file, no pipe or redirect, and it printed some of the file's
// text) counts as the read (the tools reference, Edit). The suites run under whatever model the build names, so
// each reads with the Read tool before it edits, and the check here looks for that Read alone.
function unreadEdits(calls: readonly ToolCall[]): ToolCall[] {
  return calls.filter(
    (call, at) =>
      call.name === "Edit" &&
      !calls
        .slice(0, at)
        .some(
          (earlier) =>
            earlier.name === "Read" && earlier.arguments.file_path === call.arguments.file_path,
        ),
  );
}

test("every suite reads a file with the Read tool before it edits it, so the harness's read-before-edit check passes under every model", () => {
  const edits = PROBE.flatMap((candidate) =>
    suite(candidate.name).calls.filter((call) => call.name === "Edit"),
  );
  expect(edits.length).toBeGreaterThan(0);
  for (const candidate of PROBE) expect(unreadEdits(suite(candidate.name).calls)).toEqual([]);
  // The control: an Edit with no Read before it is what the check names.
  const unread: ToolCall = {
    name: "Edit",
    arguments: { file_path: "/x", old_string: "a", new_string: "b" },
    expect: { result_contains: "has been updated" },
  };
  expect(unreadEdits([unread])).toEqual([unread]);
  expect(
    unreadEdits([
      { name: "Read", arguments: { file_path: "/x" }, expect: { result_contains: "a" } },
      unread,
    ]),
  ).toEqual([]);
});

test("two members place different skills, so a listing cloned from one would be wrong for the other", () => {
  const skillsOf = (name: string): string[] =>
    (PROBE.find((candidate) => candidate.name === name)?.files(PLACEMENT) ?? [])
      .filter((file) => file.path.endsWith("SKILL.md"))
      .map((file) => skillOfText(file.text, file.path.split("/").at(-2) ?? ""))
      .filter((skill) => skill.listed)
      .map((skill) => skill.folder);
  const fresh = skillsOf("fresh-session");
  const memory = skillsOf("with-memory");
  expect(fresh.length).toBeGreaterThan(0);
  expect(memory.length).toBeGreaterThan(0);
  expect(fresh.some((name) => memory.includes(name))).toBe(false);
});

test("the memory suite places the memory file under the home by the store's slug rule", () => {
  const memory = PROBE.find((candidate) => candidate.name === "with-memory");
  expect(memory?.files(PLACEMENT).find((file) => file.root === "home")?.path).toBe(
    "projects/-tmp-example-work/memory/MEMORY.md",
  );
});

/** What a suite's laid workspace reads as: the git slot's answer, and the git status reminder derived on it. */
interface LaidReading {
  readonly git: string | undefined;
  readonly status: string | undefined;
}

// The git state the suites' workspaces show is what git's discovery reads of the laid files (setup.c,
// is_git_directory), which nothing in the suite data enforces: a placeholder short of a directory reads as no
// repository. The files are laid as the runner lays them, through laidText into a sandbox home, the suite's
// repository made over them where it declares one, and the reminder is derived on them under the slots read there.
async function readingOf(
  files: readonly ProbeFile[],
  repository?: ProbeRepository,
): Promise<LaidReading> {
  await using home = await makeHome("default", homeUnder, {
    kind: "laid",
    files: () => files.map(laidText),
  });
  const placement = sandboxPlacement(home.paths);
  if (repository !== undefined) await materializeRepository(placement.tree, repository, files);
  const slots = slotValues({
    ...placement,
    temp: home.paths.tempDir,
    model: "probe-model",
    date: "2026-01-01",
    env: { PATH: process.env.PATH },
  });

  return { git: slots.git, status: gitStatusText(placement, slots, "start") };
}

// What git itself prints for the laid tree under its user home, the lines of the status reminder the derive owes.
function gitReading(tree: string, userHome: string, args: readonly string[]): string {
  return execFileSync("git", args, {
    cwd: tree,
    env: { PATH: process.env.PATH ?? "", HOME: userHome, GIT_CONFIG_NOSYSTEM: "1" },
    encoding: "utf8",
  }).trimEnd();
}

// The fixture profile's opening carries the block the probe's own workspace drew, hand-authored from the measurement.
function fixtureGitStatus(): string | undefined {
  const [opening] = (profile().request.turn.body as JsonObject).messages as JsonObject[];
  const blocks = opening?.content as JsonObject[];

  return blocks
    .map((block) => block.text)
    .find((text): text is string => typeof text === "string" && text.includes(CONTEXT_OPENING));
}

test("every suite's workspace reads as a repository to git and derives the git status the probe measured, a placeholder with no configuration file included; the files short of the refs directory do not", async () => {
  const measured = fixtureGitStatus();
  expect(measured).toBeDefined();
  for (const suite of PROBE.filter((candidate) => candidate.repository === undefined)) {
    const reading = await readingOf(suite.files(PLACEMENT));
    expect(reading.git).toBe("true");
    expect(reading.status).toBe(measured);
  }

  const [first] = PROBE;
  const shortOfRefs = (first?.files(PLACEMENT) ?? []).filter(
    (file) => !file.path.startsWith(".git/refs/"),
  );
  expect(await readingOf(shortOfRefs)).toEqual({ git: "false", status: undefined });
});

// The member with a history: its reminder carries every line the harness prints, each as git itself prints it for
// the laid tree, read on the tree the test made as the runner makes it (the same texts, the same clock, so the
// same shas); the user is the laid user-level configuration's, the `git-user` slot's value.
test("the with-repository suite's workspace derives the reminder git itself prints: the branch, the remote's default branch, the laid user, the staged, changed, and untracked entries, and the two commits", async () => {
  const suite = PROBE.find((candidate) => candidate.name === "with-repository");
  if (suite?.repository === undefined) throw new Error("no with-repository suite");
  await using home = await makeHome("default", homeUnder, {
    kind: "laid",
    files: () => suite.files(PLACEMENT).map(laidText),
  });
  const placement = sandboxPlacement(home.paths);
  await materializeRepository(placement.tree, suite.repository, suite.files(PLACEMENT));
  const reading = await readingOf(suite.files(PLACEMENT), suite.repository);
  const status = gitReading(placement.tree, placement.userHome, [
    "-c",
    "color.status=false",
    "status",
    "--short",
    "--ignore-submodules=dirty",
  ]);
  const log = gitReading(placement.tree, placement.userHome, [
    "log",
    "--no-show-signature",
    "--no-color",
    "--oneline",
    "--encoding=none",
    "-n",
    "5",
  ]);

  expect(reading.git).toBe("true");
  expect(reading.status).toContain(
    [
      "Current branch: probe-work",
      "",
      "Main branch (you will usually use this for PRs): develop",
      "",
      "Git user: Probe Git User",
      "",
      `Status:\n${status}`,
      "",
      `Recent commits:\n${log}`,
    ].join("\n"),
  );
  expect(status.split("\n")).toEqual([
    " M notes.txt",
    "A  staged.txt",
    "?? .claude/",
    "?? CLAUDE.md",
    "?? hello.sh",
  ]);
  expect(log.split("\n").map((line) => line.slice(8))).toEqual(["add the guide", "add the notes"]);
});

test("the long-output suite's Bash step prints past the harness's 30,000-byte limit and expects the line its preview opens with, so the build measures the persisted form rather than a whole result", () => {
  const { calls } = suite("long-output");
  const [call] = calls.filter((candidate) => candidate.name === "Bash");
  // `yes '<line>' | head -n <count>` prints the line and a line end, count times.
  const printed = /^yes '([^']*)' \| head -n (\d+)$/.exec(String(call?.arguments.command));
  const [, line = "", count = "0"] = printed ?? [];
  expect(printed).not.toBeNull();
  expect((Buffer.byteLength(line) + 1) * Number(count)).toBeGreaterThan(PERSISTED_OVER_BYTES);
  expect(call?.expect.result_contains).toBe(line);
});
