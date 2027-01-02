// `to` is the only writer users run: a session written somewhere the harness's own resume does not find it, or a
// workspace claimed from the wrong source, would make every converted session unusable without an error; a field
// the store cannot carry written away in silence would make a converted session say less than its trajectory
// without a word, so the refusal names every path and the one flag that drops them lists each.
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdtempDisposableSync, realpathSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { omit, uniq } from "es-toolkit";
import { deleteWhere } from "neotraverse";
import { rootTrajectory } from "../../../src/atif/document/model.ts";
import type { AtifTrajectory } from "../../../src/atif/document/records.ts";
import { parseAtifV2, readAtifFile } from "../../../src/atif/v2/read.ts";
import {
  isChainRow,
  type Row,
  SESSION_FILE_SUFFIX,
} from "../../../src/harnesses/claude-code/harness/records.ts";
import { harness as codex } from "../../../src/harnesses/codex/harness/harness.ts";
import { harnessNamed } from "../../../src/harnesses/contract/harness/registry.ts";
import {
  parseHarnessRef,
  printHarnessRef,
} from "../../../src/harnesses/contract/records/records.ts";
import { withoutFields } from "../../../src/harnesses/contract/walk/paths.ts";
import { UNSPELLED_ID } from "../../../src/harnesses/contract/walk/walk.ts";
import { unsupportedFields } from "../../../src/harnesses/example/walk/walk.ts";
import { harness as opencode } from "../../../src/harnesses/opencode/harness/harness.ts";
import { OWN_PROVIDER } from "../../../src/harnesses/opencode/harness/provider.ts";
import { AFTER_COMPACTION } from "../../../src/profile/probe/suite/after-compaction.ts";
import { FRESH } from "../../../src/profile/probe/suite/fresh.ts";
import { underModel } from "../../../src/profile/probe/suite/util.ts";
import { probeDigest } from "../../../src/profile/store/digest.ts";
import { cacheRoot } from "../../../src/profile/store/records.ts";
import { writeProfile } from "../../../src/profile/store/store.ts";
import { fieldKeys, isJsonObject } from "../../../src/shared/json.ts";
import {
  FULL_HOME,
  profile as fullProfile,
  rowsOf,
  SESSION_ID,
  SESSION_MODEL,
} from "../../harnesses/claude-code/harness/fixtures.ts";
import { withRecordedCwd } from "../../harnesses/example/harness/fixtures.ts";
import { droppedPaths, refusedPaths } from "../../helpers/atif/dropped.ts";
import { atifText } from "../../helpers/atif/text.ts";
import { CLI_CAP, STORE_CAP, scaled } from "../../helpers/host/constants.ts";
import { listed, spelledDirectory } from "../../helpers/host/fs.ts";
import { BUILD_CAP } from "../../helpers/profile/constants.ts";
import type { SuiteFixture } from "../../helpers/profile/example.ts";
import { fixtureProfile } from "../../helpers/profile/fixtures.ts";
import { fixture, nestedRootFile } from "../app/fixture.ts";
import { verbatim, verbatimWith } from "../app/run.ts";

setDefaultTimeout(CLI_CAP);

// Fixture profiles are planted in the launcher's cache so `to codex@<verified>` and `to opencode@<verified>` need no
// binary: codex's store cannot carry what the suite's trajectories say, and opencode's keys a session by an id it
// must spell. Each reference is the planted profile's, so a pin bump moves them with the fixtures.
const refOf = (name: string): string => printHarnessRef(fixtureProfile(harnessNamed(name)).harness);
const OPENCODE = refOf("opencode");
const CODEX = refOf("codex");
const CLAUDE_CODE = refOf("claude-code");
const ANTIGRAVITY = refOf("antigravity");

let fx: SuiteFixture;

beforeAll(async () => {
  fx = await fixture();
  await writeProfile(cacheRoot(process.env), fixtureProfile(codex));
}, BUILD_CAP);

afterAll(async () => {
  await fx[Symbol.asyncDispose]();
});

// Runs the CLI's to, which writes the store.
test(
  "the session lands under the home where the example's own locate finds it, with the workspace named",
  async () => {
    const home = join(fx.work, "home-given");

    const outcome = await verbatim(
      "to",
      "example",
      "--atif",
      fx.atif("fresh"),
      "--home",
      home,
      "--workspace",
      "/w",
    );

    expect(outcome.code).toBe(0);
    // The home as the kernel reaches it, which the printed path names; the temp directory may be an alias of it.
    expect(outcome.stdout).toBe(
      `example@1.0.0 session probe-fresh under ${home}, workspace /w (given)\n${join(realpathSync.native(home), ".example", "sessions", "probe-fresh.json")}\n`,
    );
    expect(existsSync(join(home, ".example", "sessions", "probe-fresh.json"))).toBe(true);
  },
  STORE_CAP,
);

// A name not yet there, then `..`, is the kernel's mkdir walk too: the session lands where that walk reaches, and
// the name is made as the walk would make it, so the spelling resolves afterwards and `from` by it reads the
// session; a name left unmade would leave that spelling ENOENT to the reader.
test(
  "--home spelled through a name not yet there and `..` lands where the kernel's mkdir reaches, the name made, and from by the same spelling reads it back",
  async () => {
    using scratch = mkdtempDisposableSync(join(fx.work, "to-unmade-"));
    const root = realpathSync.native(scratch.path);
    const home = `${scratch.path}/missing/../home`;

    const written = await verbatim("to", "example", "--atif", fx.atif("fresh"), "--home", home);
    const back = await verbatim("from", "example", "--home", home);

    expect(written.code).toBe(0);
    expect(written.stdout).toEndWith(
      `\n${join(root, "home", ".example", "sessions", "probe-fresh.json")}\n`,
    );
    expect(back.code).toBe(0);
    expect(back.stdout).toBe(await readFile(fx.atif("fresh"), "utf8"));
    expect(listed(root)).toEqual(["home", "missing"]);
  },
  STORE_CAP,
);

// A home or a workspace spelled through a linked directory and `..` names one directory to the kernel and another
// to a lexical join: the session lands and the claim names the kernel's directory, `from` by the same spelling
// reads it back, and a refused write makes no home there. The plain spelling is the control.
test.each(["plain", "linked and `..`"] as const)(
  "--home and --workspace spelled %s: the session lands and the claim names the directory the kernel reaches, and a refusal makes no home",
  async (spelling) => {
    using homeScratch = mkdtempDisposableSync(join(fx.work, "to-home-"));
    using workScratch = mkdtempDisposableSync(join(fx.work, "to-workspace-"));
    const homes = spelledDirectory(homeScratch.path, spelling);
    const work = spelledDirectory(workScratch.path, spelling);
    if (typeof homes.physical !== "string" || typeof work.physical !== "string")
      throw new Error(`${spelling} names a directory outside UTF-8`);
    const home = `${homes.spelled}/home`;

    const written = await verbatim(
      "to",
      "example",
      "--atif",
      fx.atif("fresh"),
      "--home",
      home,
      "--workspace",
      work.spelled,
    );
    const back = await verbatim("from", "example", "--home", home);
    const refused = await verbatim(
      "to",
      CODEX,
      "--atif",
      fx.atif("long"),
      "--home",
      `${homes.spelled}/refused`,
    );

    const realHome = join(realpathSync.native(homes.physical), "home");
    const file = join(realHome, ".example", "sessions", "probe-fresh.json");
    expect(written.code).toBe(0);
    expect(written.stdout).toBe(
      `example@1.0.0 session probe-fresh under ${home}, workspace ${realpathSync.native(work.physical)} (given)\n${file}\n`,
    );
    expect(back.code).toBe(0);
    expect(back.stdout).toBe(await readFile(fx.atif("fresh"), "utf8"));
    expect(refused.code).toBe(1);
    expect(listed(homes.physical)).toEqual(["home"]);
    expect(listed(homeScratch.path)).toEqual([...homes.laid]);
  },
  STORE_CAP,
);

// Runs the CLI's to, which writes the store.
test(
  "the workspace defaults to the trajectory's cwd when it names one, else the process's, and says which",
  async () => {
    const withCwd = withRecordedCwd(FRESH.trajectory, "/from/atif");
    const path = join(fx.work, "with-cwd.atif.jsonl");
    await writeFile(path, atifText(withCwd));

    const named = await verbatim(
      "to",
      "example",
      "--atif",
      path,
      "--home",
      join(fx.work, "home-cwd"),
    );
    const unnamed = await verbatim(
      "to",
      "example",
      "--atif",
      fx.atif("fresh"),
      "--home",
      join(fx.work, "home-proc"),
    );

    expect(named.stdout).toContain("workspace /from/atif (the trajectory's)");
    expect(unnamed.stdout).toContain(`workspace ${process.cwd()} (the process's)`);
  },
  STORE_CAP,
);

// A cwd of another machine, which no directory here stands at.
const ELSEWHERE = "/home/example/elsewhere";

// The directory the caller names is the cwd the written session claims, over a recording of another machine's
// cwd, and the session is written as the harness would have recorded it there: no store refuses or drops the
// claim (the fresh member's user step carries an end time some rows have no place for, which the drop takes), and
// each store's own reader gives the directory back as the trajectory's environment. With no directory named the
// recording stands. Each store writes the fresh member under its planted profile.
test.each([CODEX, OPENCODE, CLAUDE_CODE, ANTIGRAVITY])(
  "to --workspace beside a recorded cwd claims the directory named, which the store reads back; without it the recording stands: %s",
  async (harness) => {
    const { name } = parseHarnessRef(harness);
    const profile = fixtureProfile(harnessNamed(name));
    await writeProfile(cacheRoot(process.env), profile);
    const tag = harness.replace(/[@.]/g, "-");
    const provider = name === "opencode" ? OWN_PROVIDER : undefined;
    const fresh = (await readAtifFile(fx.atif("fresh"))).document;
    const path = join(fx.work, `elsewhere-${tag}.atif.jsonl`);
    await writeFile(
      path,
      atifText(withRecordedCwd(underModel(fresh, profile.model, provider), ELSEWHERE)),
    );
    const workspace = join(fx.work, `claimed-${tag}`);
    await mkdir(workspace, { recursive: true });
    const claimOf = async (home: string, flags: readonly string[]) => {
      const written = await verbatim(
        "to",
        harness,
        "--atif",
        path,
        "--home",
        home,
        "--drop-unsupported",
        ...flags,
      );
      expect([
        written.code,
        droppedPaths(written.stderr).filter((path) => fieldKeys(path).includes("environments")),
      ]).toEqual([0, []]);
      const [summary = ""] = written.stdout.split("\n");
      const sessionId = summary.match(/ session (\S+) under /)?.[1] ?? "";
      const back = await verbatim("from", harness, "--home", home, "--id", sessionId);
      expect([back.code, back.stderr]).toEqual([0, ""]);
      const { environments } = rootTrajectory(parseAtifV2(back.stdout).document).trajectory;

      return { summary, cwd: environments?.[0]?.cwd };
    };

    const named = await claimOf(join(fx.work, `claimed-${tag}-home`), ["--workspace", workspace]);
    const unnamed = await claimOf(join(fx.work, `recorded-${tag}-home`), []);

    const claimed = realpathSync.native(workspace);
    expect(named.summary).toContain(`workspace ${claimed} (given)`);
    expect(named.cwd).toBe(claimed);
    expect(unnamed.summary).toContain(`workspace ${ELSEWHERE} (the trajectory's)`);
    expect(unnamed.cwd).toBe(ELSEWHERE);
  },
  scaled(60_000),
);

// The claude-code reader takes the session's cwd from its environment attachment's working directory before the
// rows' cwd, so a session carrying that row (the full fixture does, in its sidechain too) reads the directory named
// back only when the attachments move with the rows; the rendered text, tool arguments and file-history rows keep
// the recorded path by design, so the rows are read by their fields. The profile is planted under the session's
// own model string, so no build runs.
test(
  "to --workspace on a claude-code session carrying environment attachments moves their working directory with the rows, so from reads the directory named in every trajectory",
  async () => {
    const planted = fullProfile();
    await writeProfile(cacheRoot(process.env), {
      ...planted,
      model: SESSION_MODEL,
      probe_digest: probeDigest(harnessNamed("claude-code"), SESSION_MODEL),
    });
    const atif = join(fx.work, "full.atif.jsonl");
    const read = await verbatim(
      "from",
      CLAUDE_CODE,
      "--home",
      FULL_HOME,
      "--id",
      SESSION_ID,
      "--out",
      atif,
    );
    expect([read.code, read.stderr]).toEqual([0, ""]);
    const workspace = join(fx.work, "claimed-full");
    await mkdir(workspace, { recursive: true });
    const home = join(fx.work, "claimed-full-home");

    const written = await verbatim(
      "to",
      CLAUDE_CODE,
      "--atif",
      atif,
      "--home",
      home,
      "--workspace",
      workspace,
    );
    const out = join(fx.work, "full-back.atif.jsonl");
    const back = await verbatim(
      "from",
      CLAUDE_CODE,
      "--home",
      home,
      "--id",
      SESSION_ID,
      "--out",
      out,
    );

    expect([written.code, written.stderr]).toEqual([0, ""]);
    expect([back.code, back.stderr]).toEqual([0, ""]);
    const claimed = realpathSync.native(workspace);
    const { trajectories } = (await readAtifFile(out)).document;
    expect(trajectories.map((record) => record.trajectory.environments?.[0]?.cwd)).toEqual(
      trajectories.map(() => claimed),
    );
    const transcripts = written.stdout
      .split("\n")
      .slice(1)
      .filter((path) => SESSION_FILE_SUFFIX.test(path));
    expect(transcripts).toHaveLength(2);
    for (const path of transcripts) {
      const rows = await rowsOf<Row>(path);
      expect(uniq(rows.filter(isChainRow).map((row) => row.cwd)), path).toEqual([claimed]);
      const snapshots = rows.flatMap((row) => {
        const attachment = isJsonObject(row.attachment) ? row.attachment : {};
        const snapshot = isJsonObject(attachment.snapshot) ? attachment.snapshot : undefined;

        return attachment.type === "environment" && snapshot !== undefined ? [snapshot] : [];
      });
      expect(
        snapshots.map((snapshot) => snapshot.workingDirectory),
        path,
      ).toEqual([claimed]);
    }
  },
  scaled(60_000),
);

// Two faults at once: the line parses whole before the harness settles, and the harness before the profile is read.
test.each([
  [
    "a wrong --fence before an unknown harness",
    "nope",
    /^verbatim to: option '--fence <fence>' argument 'bad' is invalid\. Allowed choices are /,
  ],
  [
    "a wrong --fence before a missing profile",
    "example@9.9.9",
    /^verbatim to: option '--fence <fence>' argument 'bad' is invalid\. Allowed choices are /,
  ],
])("two faults at once: %s", async (_name, harness, stderr) => {
  const outcome = await verbatim(
    "to",
    harness,
    "--atif",
    fx.atif("fresh"),
    "--home",
    join(fx.work, "home-faults"),
    "--fence",
    "bad",
  );

  expect(outcome.code).toBe(2);
  expect(outcome.stderr).toMatch(stderr);
});

test("a missing --home or --atif is a usage refusal with exit 2", async () => {
  const outcome = await verbatim("to", "example", "--atif", fx.atif("fresh"));

  expect(outcome.code).toBe(2);
  expect(outcome.stderr).toMatch(/^verbatim to: required option '--home <dir>' not specified/);
});

// What a codex rollout carries of a document, which the round trip must hand back whole; only what the store
// mints or owns is set aside: every extension, the ids, the trajectory's end (the last line's time), the agent's
// name and version (the harness's), a step's model it fills from the agent's, a response id it mints, and a call's
// times, which its lines carry (the step's where the document names none).
function contentOf(document: AtifTrajectory): unknown {
  const root = rootTrajectory(document);
  const { agent, start_time } = root.trajectory;

  return {
    start_time,
    model: agent.model?.name,
    provider: agent.model?.provider,
    system_instructions: agent.system_instructions,
    steps: root.steps.map((step) =>
      deleteWhere(
        {
          source: step.source,
          start_time: step.start_time,
          end_time: step.end_time,
          content: step.content,
          actions: step.actions?.map((action) => omit(action, ["start_time", "end_time"])),
          stop_reason: step.stop_reason,
          compaction: step.compaction,
          metrics:
            step.metrics === undefined ? undefined : { ...step.metrics, response_id: undefined },
        },
        (ctx) => ctx.key === "extensions",
      ),
    ),
  };
}

// Runs the CLI's to, which writes the store.
test(
  "a field the store cannot carry refuses by path, every one at once, exit 1, nothing written; --drop-unsupported drops exactly those, lists each once, exits 0, and the session reads back as the document minus them",
  async () => {
    const home = join(fx.work, "home-codex");
    // The two paths the store names for LONG: a failing call's error, which no rollout field holds, and its flag,
    // which the output text does not carry.
    const unsupported = ["steps[4].actions[0].error", "steps[4].actions[0].errored"];

    const refused = await verbatim("to", CODEX, "--atif", fx.atif("long"), "--home", home);
    expect(refused.code).toBe(1);
    expect(refused.stdout).toBe("");
    expect(refused.stderr).toMatch(
      /^verbatim to: codex has no place for 2 fields of the trajectory:\n/,
    );
    expect(refusedPaths(refused.stderr).toSorted()).toEqual(unsupported.toSorted());
    expect(refused.stderr).toMatch(
      /\nverbatim to: verbatim refuses what the store, or the shape asked for, would not give back as given, and --drop-unsupported drops these fields and lists each dropped path\n$/,
    );
    expect(existsSync(home)).toBe(false);

    const dropped = await verbatim(
      "to",
      CODEX,
      "--atif",
      fx.atif("long"),
      "--home",
      home,
      "--drop-unsupported",
    );
    expect(dropped.code).toBe(0);
    expect(dropped.stdout).toMatch(
      new RegExp(`^${RegExp.escape(CODEX)} session [0-9a-f-]{36} under `),
    );
    expect(droppedPaths(dropped.stderr).toSorted()).toEqual(unsupported.toSorted());
    expect(dropped.stderr.split("\n").filter((line) => line !== "")).toHaveLength(
      unsupported.length,
    );

    const back = await verbatim("from", "codex", "--home", home);
    expect(back.code).toBe(0);
    const given = (await readAtifFile(fx.atif("long"))).document;
    expect(contentOf(parseAtifV2(back.stdout).document)).toEqual(
      contentOf(withoutFields(given, unsupported)),
    );
  },
  STORE_CAP,
);

// Two rules can name one path (a person's step with actions: the marker goes with the actions, and the marker
// names no action of a response); the list prints each path once and the write succeeds.
// Runs the CLI's to, which writes the store.
test(
  "a path two rules named is listed once and dropped once",
  async () => {
    const [root] = FRESH.trajectory.trajectories;
    const acting = {
      ...FRESH.trajectory,
      trajectories: [
        {
          ...root,
          steps: [
            ...(root?.steps ?? []),
            {
              source: "user",
              content: [
                { type: "action", action_id: "call-u" },
                { type: "text", text: "Also this." },
              ],
              actions: [{ action_id: "call-u", name: "shell", arguments: {} }],
            },
          ],
        },
      ],
    } as typeof FRESH.trajectory;
    const path = join(fx.work, "acting.atif.jsonl");
    await writeFile(path, atifText(acting));
    const home = join(fx.work, "home-twice");

    const dropped = await verbatim(
      "to",
      CODEX,
      "--atif",
      path,
      "--home",
      home,
      "--drop-unsupported",
    );

    expect(dropped.code).toBe(0);
    const listed = droppedPaths(dropped.stderr);
    expect(listed).toContain("steps[2].content[0]");
    expect(listed).toContain("steps[2].actions");
    expect(new Set(listed).size).toBe(listed.length);
    const back = await verbatim("from", "codex", "--home", home);
    expect(back.code).toBe(0);
    expect(parseAtifV2(back.stdout).document.trajectories[0]?.steps.at(-1)?.content).toEqual([
      { type: "text", text: "Also this.", extensions: expect.anything() },
    ]);
  },
  STORE_CAP,
);

// A home that is a regular file fails the write after the drop; the dropped paths are still listed, as they were
// when the first write's refusal printed them before the retry.
test("a write that fails after the drop still lists every dropped path before the failure", async () => {
  const home = join(fx.work, "home-is-a-file");
  await writeFile(home, "");

  const outcome = await verbatim(
    "to",
    CODEX,
    "--atif",
    fx.atif("long"),
    "--home",
    home,
    "--drop-unsupported",
  );

  expect(outcome.code).toBe(2);
  expect(droppedPaths(outcome.stderr).toSorted()).toEqual([
    "steps[4].actions[0].error",
    "steps[4].actions[0].errored",
  ]);
  expect(outcome.stderr.trimEnd().split("\n").at(-1)).toMatch(/^verbatim to: (?!dropped )/);
  expect(outcome.stdout).toBe("");
});

// Runs the CLI's to, which writes the store.
test(
  "the flag drops nothing and says nothing when the store carries every field",
  async () => {
    const home = join(fx.work, "home-silent");

    const outcome = await verbatim(
      "to",
      "example",
      "--atif",
      fx.atif("fresh"),
      "--home",
      home,
      "--drop-unsupported",
    );

    expect(outcome.code).toBe(0);
    expect(outcome.stderr).toBe("");
  },
  STORE_CAP,
);

// The printed lines are read in the path grammar, not up to the first ": ", since a quoted key may spell one.
test("a printed path is read in the grammar, a quoted key holding a colon included", () => {
  const dropped = [
    'verbatim to: dropped steps[1].extensions["a: b"]: an extension under a namespace verbatim does not write',
    "verbatim to: dropped agent.version: no field: none at all",
    "verbatim to: something else",
    "",
  ].join("\n");
  expect(droppedPaths(dropped)).toEqual(['steps[1].extensions["a: b"]', "agent.version"]);
  // A quoted key may hold a line separator JSON leaves unescaped; the CLI's lines end at a newline alone.
  expect(droppedPaths('verbatim to: dropped steps[0].extensions["a\u2028b"]: why\n')).toEqual([
    'steps[0].extensions["a\u2028b"]',
  ]);
  expect(
    refusedPaths('codex has no place for one field:\n  steps[0].extensions["x: y"]: why\n'),
  ).toEqual(['steps[0].extensions["x: y"]']);
  expect(() => droppedPaths("verbatim to: dropped .bad: why\n")).toThrow("no path in the grammar");
});

// An input no drop would make writable is the writer's own error, raised before anything is built: the CLI exits
// as it does for a refusal, with the writer's message, since the input is at fault and not the invocation.
test("a document no drop makes writable exits 1 with the writer's message, nothing written", async () => {
  await writeProfile(cacheRoot(process.env), fixtureProfile(opencode));
  const given = (await readAtifFile(fx.atif("fresh"))).document;
  const [root, ...rest] = given.trajectories;
  if (root === undefined) throw new Error("the fresh fixture has no trajectory");

  const unwritable = {
    ...given,
    trajectories: [{ ...root, trajectory_id: `${root.trajectory_id}\ud800` }, ...rest],
  };
  const path = join(fx.work, "unspelled-root.atif.jsonl");
  await writeFile(path, atifText(unwritable));
  const home = join(fx.work, "home-unwritable");

  const outcome = await verbatim("to", OPENCODE, "--atif", path, "--home", home);
  expect(outcome.code).toBe(1);
  expect(outcome.stdout).toBe("");
  expect(outcome.stderr).toBe(
    `verbatim to: opencode cannot write trajectory_id: ${UNSPELLED_ID}\n`,
  );
  expect(existsSync(home)).toBe(false);
});

// The example's store names a session's file by the id the document's session goes by: one that is not one path
// segment is a document no drop makes writable, so it is the example writer's own error and exits 1 on both paths,
// never the locator's plain error, which would exit 2 as if the invocation were at fault; found on the write after
// a drop (after-compaction's count goes first), it exits 1 the same, the dropped line before the message.
test.each([
  { way: "as given", member: "fresh", flags: [] },
  { way: "with --drop-unsupported", member: "fresh", flags: ["--drop-unsupported"] },
  { way: "after a drop", member: "after-compaction", flags: ["--drop-unsupported"] },
])(
  "a root trajectory id that is not one path segment, with no session record, exits 1 with the example writer's message, nothing written: $way",
  async ({ way, member, flags }) => {
    const tag = way.replace(/\W+/g, "-");
    const path = await nestedRootFile(fx, member, `root-${tag}`);
    const home = join(fx.work, `home-nested-${tag}`);
    // What the example drops of the member when asked (after-compaction's count, nothing of fresh), listed first.
    const dropped =
      flags.length === 0 ? [] : unsupportedFields((await readAtifFile(path)).document);

    const listed = dropped.map((field) => `verbatim to: dropped ${field.path}: ${field.why}\n`);
    const message =
      'verbatim to: example cannot write trajectory_id: the session id "team/run" is not one path segment of plain characters; the store names the session\'s file by it\n';

    const outcome = await verbatim("to", "example", "--atif", path, "--home", home, ...flags);
    expect([outcome.code, outcome.stdout, outcome.stderr]).toEqual([
      1,
      "",
      `${listed.join("")}${message}`,
    ]);
    expect(existsSync(home)).toBe(false);
  },
  scaled(30_000),
);

// The document is read before the harness's profile is looked up, so the unwritable document is the refusal
// even where no profile has been fetched for the harness: the run gets an empty cache of its own.
test("a document with no trajectory exits 1 before a missing profile is reported", async () => {
  const given = (await readAtifFile(fx.atif("fresh"))).document;
  const path = join(fx.work, "no-trajectory-no-profile.atif.jsonl");
  await writeFile(path, atifText({ ...given, trajectories: [] }));
  const cache = join(fx.work, "empty-cache");
  await mkdir(cache, { recursive: true });

  const outcome = await verbatimWith(
    { XDG_CACHE_HOME: cache },
    "to",
    ANTIGRAVITY,
    "--atif",
    path,
    "--home",
    join(fx.work, "h-none"),
  );
  expect([outcome.code, outcome.stdout, outcome.stderr]).toEqual([
    1,
    "",
    "verbatim to: verbatim cannot write the document: the document holds no trajectory\n",
  ]);
});

// A document with no trajectory is unwritable whichever way the CLI reaches it and whichever writer: the workspace
// default asks the root trajectory before the writer does, every writer asks it first (a session record with no
// trajectory under it changes nothing), and all raise the one error, so both paths exit 1 with one message.
const SESSION_ONLY = [{ type: "session", session_id: "sess-only", session: {} }];
const UNWRITABLE =
  "verbatim to: verbatim cannot write the document: the document holds no trajectory\n";

test.each(["example", CODEX, OPENCODE, CLAUDE_CODE, ANTIGRAVITY])(
  "a document with no trajectory, with or without a session record, exits 1 with the same message with and without --workspace: %s",
  async (harness) => {
    // The example's profile is the one the fixture built; each other plug-in's is planted from its fixture.
    const { name } = parseHarnessRef(harness);
    if (name !== "example")
      await writeProfile(cacheRoot(process.env), fixtureProfile(harnessNamed(name)));
    const given = (await readAtifFile(fx.atif("fresh"))).document;
    const tag = harness.replace(/[@.]/g, "-");
    const documents = {
      "meta-only": { ...given, trajectories: [] },
      "session-only": { ...given, sessions: SESSION_ONLY, trajectories: [] } as AtifTrajectory,
    };
    for (const [name, document] of Object.entries(documents)) {
      const path = join(fx.work, `${name}-${tag}.atif.jsonl`);
      await writeFile(path, atifText(document));
      const homes = [join(fx.work, `${name}-${tag}-h1`), join(fx.work, `${name}-${tag}-h2`)];
      const defaulted = await verbatim("to", harness, "--atif", path, "--home", homes[0] ?? "");
      const placed = await verbatim(
        "to",
        harness,
        "--atif",
        path,
        "--home",
        homes[1] ?? "",
        "--workspace",
        "/w",
      );
      expect([name, defaulted.code, defaulted.stdout, defaulted.stderr]).toEqual([
        name,
        1,
        "",
        UNWRITABLE,
      ]);
      expect([name, placed.code, placed.stdout, placed.stderr]).toEqual([name, 1, "", UNWRITABLE]);
      expect(homes.some((home) => existsSync(home))).toBe(false);
    }
  },
  scaled(30_000),
);

// The example's one refusal through the command: the member's compaction count is dropped and listed once, and the
// session reads back as the member less that path, the file having no place for it.
// Runs the CLI's to, which writes the store.
test(
  "to example --drop-unsupported on after-compaction lists the compaction count once and from reads the member back less it",
  async () => {
    const home = join(fx.work, "home-example-drop");
    const path = "steps[7].compaction.tokens_before";
    const less = parseAtifV2(atifText(withoutFields(AFTER_COMPACTION.trajectory, [path]))).document;

    const dropped = await verbatim(
      "to",
      "example",
      "--atif",
      fx.atif("after-compaction"),
      "--home",
      home,
      "--drop-unsupported",
    );
    const back = await verbatim(
      "from",
      "example",
      "--home",
      home,
      "--id",
      "probe-after-compaction",
    );

    expect(dropped.code).toBe(0);
    expect(droppedPaths(dropped.stderr)).toEqual([path]);
    expect(back.code).toBe(0);
    expect(parseAtifV2(back.stdout).document).toEqual(less);
  },
  STORE_CAP,
);
