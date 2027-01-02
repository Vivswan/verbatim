// post-green.yml's catalog lane is one script the pins job runs, and its verdict decides whether main's newest tip
// is proved at all: a wrong `run` skips the catalog on every landing; a wrong `group` puts a release merge in the
// branch's lane, where the next landing cancels the run ci.yml's release job waits on. The origin is a bare
// repository made here, never the network, and a release row's is one no read can reach.
import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempDisposableSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";
import { REPO_ROOT } from "../../../scripts/bundle_entries.ts";
import { type Collected, runCollected } from "../../../src/sandbox/process/util.ts";
import { CHILD_CAP } from "../../helpers/host/constants.ts";
import { committedRepository, git, initRepository } from "../../helpers/host/git.ts";

// Every case runs the script as a bun child, and the table lays a repository and pushes to it.
setDefaultTimeout(CHILD_CAP);

const SCRIPT = join(REPO_ROOT, "scripts", "catalog_lane.ts");
const WORKFLOW = join(REPO_ROOT, ".github", "workflows", "post-green.yml");
const LANE_STEP = "lane";
const REF = "refs/heads/main";
const MISSING_REF = "refs/heads/nope";
const REMOTE = "origin";
const GIT_UNREACHABLE = 128;
const RELEASE = "chore(main): release 1.2.3";
const ORDINARY = "fix(example): the example's turn reads whole\n\nThe body says why.";
const MENTIONS = "docs: say what chore(main): release means for the catalog";
const SEEDED = "key=catalog-proved-example\n";

/** A work tree whose origin holds `main` at `tip`, the `stale` sha that was the tip one push earlier, and an unborn work tree whose origin names a repository that is not there, so a read of it fails. */
interface Origin {
  readonly work: string;
  readonly unreadable: string;
  readonly tip: string;
  readonly stale: string;
}

/** What the script prints for a row: the lane, keyed by the run's sha or by the ref, or the missing-ref refusal. */
type Verdict = { readonly group: "sha" | "ref"; readonly run: boolean } | "missing";

/** One step of post-green.yml as the yaml holds it: its id, its env of expressions, and its run text. */
interface Step {
  id?: string;
  env?: Record<string, string>;
  run?: string;
}

/** What post-green.yml holds of the lane step: the pins job's steps, the one with the step id among them. */
interface Workflow {
  jobs: { pins: { steps: Step[] } };
}

// A release row runs at the tree whose origin cannot be read, so its verdict is seen to stand without a readable origin.
const ROWS: readonly [
  name: string,
  message: string,
  sha: "tip" | "stale",
  ref: string,
  tree: "work" | "unreadable",
  verdict: Verdict,
][] = [
  [
    "a release subject behind the tip, its origin unreadable: its own lane, by the commit, and it runs",
    RELEASE,
    "stale",
    REF,
    "unreadable",
    { group: "sha", run: true },
  ],
  [
    "a release subject with a ref the origin lacks, its origin unreadable: the same",
    RELEASE,
    "stale",
    MISSING_REF,
    "unreadable",
    { group: "sha", run: true },
  ],
  [
    "an ordinary subject at the tip: the branch's lane, and it runs",
    ORDINARY,
    "tip",
    REF,
    "work",
    { group: "ref", run: true },
  ],
  [
    "an ordinary subject behind the tip: the branch's lane, and it does not run",
    ORDINARY,
    "stale",
    REF,
    "work",
    { group: "ref", run: false },
  ],
  [
    "a subject merely containing the phrase, behind the tip: ordinary",
    MENTIONS,
    "stale",
    REF,
    "work",
    { group: "ref", run: false },
  ],
  [
    "an ordinary subject with a ref the origin lacks: exit 2, an empty stdout and the read's failure on stderr",
    ORDINARY,
    "tip",
    MISSING_REF,
    "work",
    "missing",
  ],
];

// The rows the step's own text runs: the release row at the unreadable origin, the ordinary row at the tip of the
// readable one.
const STEP_ROWS: readonly [
  message: string,
  sha: "tip" | "stale",
  tree: "work" | "unreadable",
  group: "sha" | "ref",
][] = [
  [RELEASE, "stale", "unreadable", "sha"],
  [ORDINARY, "tip", "work", "ref"],
];

// A bare origin under `scratch` with two commits pushed to main one after the other, a work tree naming it, and an
// unborn work tree naming a repository path nothing is at: no commit there, so its HEAD is no sha a row binds.
function originOf(scratch: string): Origin {
  const remote = join(scratch, "origin.git");
  const work = committedRepository(scratch);
  git(scratch, scratch, ["init", "-q", "--bare", "-b", "main", remote]);
  git(work, scratch, ["remote", "add", "origin", remote]);
  git(work, scratch, ["push", "-q", "origin", "main"]);
  const stale = git(work, scratch, ["rev-parse", "HEAD"]);
  writeFileSync(join(work, "notes.txt"), "more notes\n");
  git(work, scratch, ["commit", "-q", "-a", "-m", "more notes"]);
  git(work, scratch, ["push", "-q", "origin", "main"]);
  const unreadable = join(scratch, "unreadable");
  initRepository(unreadable, scratch);
  git(unreadable, scratch, ["remote", "add", "origin", join(scratch, "missing.git")]);

  return { work, unreadable, tip: git(work, scratch, ["rev-parse", "HEAD"]), stale };
}

function lane(cwd: string, args: readonly string[]): Promise<Collected> {
  return runCollected([process.execPath, SCRIPT, ...args], { cwd, env: process.env });
}

// The read the script makes of the origin, at `cwd`, as the script makes it.
function remoteRead(cwd: string): Promise<Collected> {
  return runCollected(["git", "ls-remote", "--exit-code", REMOTE, REF], { cwd, env: process.env });
}

// The whole outcome a row's verdict spells, in the script's output grammar.
function printed(sha: string, ref: string, verdict: Verdict): Collected {
  if (verdict === "missing") {
    return {
      code: 2,
      stdout: "",
      stderr: `catalog_lane: git ls-remote --exit-code origin ${ref} exited 2\n`,
    };
  }

  const group = verdict.group === "sha" ? sha : ref;

  return { code: 0, stdout: `group=${group}\nrun=${verdict.run}\n`, stderr: "" };
}

// The step's env as the runner binds it for a run at `sha` with `message`; an expression unknown here throws.
function bound(step: Step, sha: string, message: string): Record<string, string> {
  const values: Record<string, string> = {
    "${{ inputs.sha }}": sha,
    "${{ github.ref }}": REF,
    "${{ github.event.head_commit.message }}": message,
  };

  return Object.fromEntries(
    Object.entries(step.env ?? {}).map(([name, expression]) => {
      const value = values[expression];
      if (value === undefined) {
        throw new Error(`the lane step binds ${name} to ${expression}, unknown here`);
      }

      return [name, value];
    }),
  );
}

test(
  [
    "the decision table: a release subject keeps its own lane and runs with its origin unreadable; an ordinary",
    "one takes the branch's lane, run only at the tip; one merely naming the phrase is ordinary; a missing ref",
    "exits 2 with an empty stdout and the read's failure on stderr",
  ].join(" "),
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-catalog-lane-"));
    const origin = originOf(scratch.path);
    // The control behind the release rows: the read the script would make of their origin fails, with git's exit for
    // a repository it cannot reach, so a release verdict that depended on it could not come out.
    expect((await remoteRead(origin.unreadable)).code).toBe(GIT_UNREACHABLE);

    const outcomes = await Promise.all(
      ROWS.map(async ([name, message, sha, ref, tree]) => [
        name,
        await lane(origin[tree], [origin[sha], ref, message]),
      ]),
    );

    expect(outcomes).toEqual(
      ROWS.map(([name, , sha, ref, , verdict]) => [name, printed(origin[sha], ref, verdict)]),
    );
  },
);

// The step's text runs at a tree whose `scripts` is the checkout's (bun resolves the script's imports from its real
// path) and whose origin is the bare repository here, or the unreadable one, so the env names the step binds, the
// script's path and the redirect are held together: the seeded file tells an append from an overwrite, and the
// ordinary row tells the sha's binding from the ref's, since swapped, ls-remote finds no such ref.
test(
  [
    "post-green.yml's lane step, run as a step runs it, binds the sha, ref and message under the script's names",
    "and appends its two lines after what the output file held: the release row at the unreadable origin, and",
    "the ordinary row at the tip",
  ].join(" "),
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-catalog-lane-"));
    const origin = originOf(scratch.path);
    for (const tree of [origin.work, origin.unreadable]) {
      symlinkSync(join(REPO_ROOT, "scripts"), join(tree, "scripts"));
    }
    const workflow = parse(readFileSync(WORKFLOW, "utf8")) as Workflow;
    const step = workflow.jobs.pins.steps.find((entry) => entry.id === LANE_STEP);
    const text = step?.run;
    if (step === undefined || text === undefined) {
      throw new Error(`post-green.yml's pins job has no ${LANE_STEP} step with a run`);
    }

    const runs = await Promise.all(
      STEP_ROWS.map(async ([message, sha, tree], index) => {
        const output = join(scratch.path, `output-${index}`);
        writeFileSync(output, SEEDED);
        const run = await runCollected(["sh", "-e", "-c", text], {
          cwd: origin[tree],
          env: { ...process.env, ...bound(step, origin[sha], message), GITHUB_OUTPUT: output },
        });

        return [run, readFileSync(output, "utf8")];
      }),
    );

    expect(runs).toEqual(
      STEP_ROWS.map(([, sha, , group]) => [
        { code: 0, stdout: "", stderr: "" },
        `${SEEDED}${printed(origin[sha], REF, { group, run: true }).stdout}`,
      ]),
    );
  },
);
