// The build is where a profile's every field comes from: a prompt or tool list captured from the wrong call, a
// derive that disagrees with the live request still marked exact, a dialect mismatch passed over, or a live
// request body stored without its slot markers would each hand every conversion a wrong profile with nothing
// else to notice, a writer's or a derive's refusal of one turn would abort the build instead of standing as that
// member's gap, a writer's typed refusal by path would open the member instead of settling the paths dropped from
// it, and an unstable span named by a kind of the build's own instead of the plug-in's would have no row in
// GAPS.md to match. The build's sandboxes run at once under the fence's cap; a build that drove them one after
// another would pass every other test here, slower by the sum.
import { beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, mkdtempDisposableSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { asyncNoop, countBy, omit, takeWhile, withTimeout } from "es-toolkit";
import { validate, version } from "uuid";
import { UnwritableDocumentError } from "../../../src/atif/document/model.ts";
import type { AtifTrajectory } from "../../../src/atif/document/records.ts";
import { harness as claudeCode } from "../../../src/harnesses/claude-code/harness/harness.ts";
import { unstableSpan as claudeCodeSpans } from "../../../src/harnesses/claude-code/harness/unstable.ts";
import type { Harness } from "../../../src/harnesses/contract/harness/harness.ts";
import { HARNESSES } from "../../../src/harnesses/contract/harness/registry.ts";
import {
  rulesClosure,
  rulesDigest,
  rulesEntries,
} from "../../../src/harnesses/contract/harness/rules.ts";
import type {
  Binary,
  Placement,
  SessionDocument,
  Turn,
} from "../../../src/harnesses/contract/records/records.ts";
import { withoutFields } from "../../../src/harnesses/contract/walk/paths.ts";
import { UnsupportedFieldsError } from "../../../src/harnesses/contract/walk/walk.ts";
import { harness as example } from "../../../src/harnesses/example/harness/harness.ts";
import {
  EXAMPLE_COMPACTION_PROMPT,
  EXAMPLE_PROMPT,
  EXAMPLE_TOOLS,
  MODEL_VAR,
  TURNS_MODE,
} from "../../../src/harnesses/example/harness/records.ts";
import {
  type BuildInput,
  buildProfile,
  ConcurrencyError,
  concurrencyOf,
  framingVariation,
  inDocumentOrder,
  leafLists,
  markedDraft,
  measureProfile,
  namePlaces,
  probeDigest,
  promptSpans,
  type RunRequest,
  sandboxCap,
  settledInOrder,
  THREADS_VARIABLE,
  type VariedLeaf,
  variedLeaves,
} from "../../../src/profile/build/build.ts";
import {
  fillProfile,
  markMeasured,
  profileSlots,
  rendererOf,
  rulesOf,
  SLOT_RULES,
  type SlotValues,
  unmarkedPrintedSlots,
} from "../../../src/profile/measure/slots.ts";
import { ISO_TIMESTAMP, spanNamer, UUID_PATTERN } from "../../../src/profile/measure/unstable.ts";
import type { FirstTurnReading } from "../../../src/profile/measure/wrapping.ts";
import type { ModelStep, ProbeStep } from "../../../src/profile/probe/runner/records.ts";
import { AFTER_COMPACTION } from "../../../src/profile/probe/suite/after-compaction.ts";
import type { SuiteMembers } from "../../../src/profile/probe/suite/records.ts";
import { SUITE_TRAJECTORIES } from "../../../src/profile/probe/suite/trajectories.ts";
import {
  agentStep,
  compactionStep,
  document,
  userStep,
} from "../../../src/profile/probe/suite/util.ts";
import { WITH_SUBAGENT } from "../../../src/profile/probe/suite/with-subagent.ts";
import {
  type FirstTurnFraming,
  memberNameOf,
  type OpenGap,
  openUnder,
  PROBE_MODEL,
  type Profile,
  UNDECLARED_SITE_KIND,
  type Variation,
} from "../../../src/profile/store/records.ts";
import type { History, NamedSpan } from "../../../src/request/records.ts";
import { pickFence } from "../../../src/sandbox/fence/select/pick.ts";
import { EXECUTABLE_MODE } from "../../../src/shared/fs.ts";
import type { JsonObject } from "../../../src/shared/json.ts";
import {
  MINTED_KIND,
  MINTED_LEAF,
  MINTING_NAMER,
  MINTING_SCRIPT,
  mintingExample,
  STAMPED_LEAF,
  UNDECLARED_NAMER,
} from "../../harnesses/example/launch/minting.ts";
import { STORE_CAP } from "../../helpers/host/constants.ts";
import { withVariable } from "../../helpers/host/env.ts";
import { layUnder } from "../../helpers/host/fs.ts";
import {
  FIRST_RESULT,
  folded,
  SECOND_RESULT,
  type ToolResult,
} from "../../helpers/profile/batch.ts";
import { BUILD_CAP } from "../../helpers/profile/constants.ts";
import { buildInput, exampleBinary } from "../../helpers/profile/example.ts";
import { fixtureProfile } from "../../helpers/profile/fixtures.ts";
import { freshPool } from "../../helpers/profile/pool.ts";
import { settledFieldVerdicts } from "../../helpers/repo/gaps.ts";
import { gapRows, gapsPage, refusedBullets } from "../../helpers/repo/gaps_rows.ts";

setDefaultTimeout(STORE_CAP);

const SRC = resolve(import.meta.dir, "..", "..", "..", "src");
// The members by their root id: the document a writer gets after a drop is a copy, so identity names nothing.
const SUITE_NAMES = new Map(
  SUITE_TRAJECTORIES.map((entry) => [entry.trajectory.trajectories[0]?.trajectory_id, entry.name]),
);
const REFUSAL = "trajectory.status is not a field this store carries";
const DERIVE_REFUSAL = "a compaction that keeps nothing is unmeasured";
// The one path the example refuses of the suite, after-compaction's count, which every build of it settles.
const COUNT_PATH = "steps[7].compaction.tokens_before";
const SETTLED = { kind: "atif-fields", note: `writer after-compaction: ${COUNT_PATH}` };
// A refusal a writer repeats after its path is dropped, and one naming a path the member does not hold: the
// writer's defects, as the shared drop names them.
const DEFECT_PATH = "steps[0].start_time";
const DEFECT = `the example writer refused again after dropping what it named, which is a defect of that writer: ${DEFECT_PATH}`;
const ABSENT_PATH = "steps[99].a";
const ABSENT = `the example writer refused ${ABSENT_PATH}, which the document does not hold, a defect of that writer`;
// How often the logged writer is asked per member when nothing of its own refuses: once each, twice for the one
// the example refuses, the second time less the count. The members run at once, so their order is nobody's.
const ASKED = {
  fresh: 1,
  long: 1,
  "after-compaction": 2,
  "with-image": 1,
  "with-subagent": 1,
};
// How long the first sandboxes of the overlap test hold in their seed for the rest to be seeded: far over any
// fence pick under load, so the hold expiring reads as the suites running one after another, never as load.
const OVERLAP_HOLD_MS = 120_000;
// A plug-in whose one grammar is a clock, built from the production classifier.
const CLOCK = /\d{2}:\d{2}:\d{2}/g;
const clockNaming = {
  slots: ["cwd", "home"] as const,
  slotSite: example.slotSite,
  unstableSpan: spanNamer([{ pattern: CLOCK, kind: "stamp" }]),
};
// Every probe turn, labelled as the build labels it; each of the example's draws a call.
const PROBE_TURNS = example
  .probe(PROBE_MODEL)
  .flatMap((suite) =>
    suite.steps
      .filter((step) => step.type !== "model")
      .map((turn, at) => `${suite.name} ${turn.type} turn ${at + 1}`),
  );
// Every compact turn the build derives, in build order, each under the resumed history: each probe suite's, by its
// place among the suite's turns (the continuous run is typed no compact step, so it has none), then the writer's
// suite's, one per member.
const COMPACT_TURNS: readonly { readonly label: string; readonly history: History }[] = [
  ...example.probe(PROBE_MODEL).map((suite) => {
    const turns = suite.steps.filter((step) => step.type !== "model");
    const at = turns.findIndex((turn) => turn.type === "compact");

    return { label: `${suite.name} compact turn ${at + 1}`, history: "resumed" as const };
  }),
  ...SUITE_TRAJECTORIES.map((entry) => ({
    label: `writer ${entry.name} compact turn`,
    history: "resumed" as const,
  })),
];
// Every turn the writer's suite derives, one user and one compact turn per member.
const WRITER_TURNS = SUITE_TRAJECTORIES.flatMap((entry) => [
  `writer ${entry.name} user turn`,
  `writer ${entry.name} compact turn`,
]);

// Every user turn the continuous run types into each probe suite's one process, in build order: the user steps
// before the suite's first compact step, labelled as the build labels them.
const PROCESS_TURNS: readonly string[] = example.probe(PROBE_MODEL).flatMap((suite) => {
  const turns = suite.steps.filter((step) => step.type !== "model");
  const typed = takeWhile(turns, (turn) => turn.type === "user");

  return typed.map((_turn, index) => `${suite.name} user turn ${index + 1} as one process`);
});

/** The flag under which the stand-in prints the model variable it was started with, and nothing else. */
const LISTING_FLAG = "--listing";

// The example's script with a compaction that asks again, judging a summary by its heading.
const ASKING_SCRIPT = resolve(import.meta.dir, "../../harnesses/example/launch/asking_example.ts");

// The probe reply after each compact step under the asking example, which its heading takes.
const ASKING_REPLY: ModelStep = {
  type: "model",
  text: "## Summary\n- The probe's own, which the asking example takes.",
  tool_calls: [],
};

let binary: Binary;
let exactBuilt: Promise<Profile> | undefined;

function input(plugin: Harness, model = PROBE_MODEL): BuildInput {
  return { ...buildInput(plugin, binary), model };
}

// The one build of the unmodified example, started by the first test that reads it and shared with the rest: the
// exact profile itself, and the control beside a failed fill and beside a model name the profile does not declare.
function exactBuild(): Promise<Profile> {
  exactBuilt ??= buildProfile(input(example));

  return exactBuilt;
}

/** What a derive was handed: the document's root id, the turn, and the document. */
interface DeriveAsk {
  readonly id: string | undefined;
  readonly turn: Turn["type"];
  readonly document: SessionDocument;
}

/** A writer case: how the logged writer refuses by member name, and what the build then holds; `asked` counts the writer's calls per member. */
interface WriterCase {
  readonly case: string;
  readonly refuse: (member: string | undefined) => void;
  readonly exact: boolean;
  readonly open: readonly OpenGap[];
  readonly asked: Readonly<Record<string, number>>;
}

function memberOf(document: SessionDocument): string | undefined {
  return SUITE_NAMES.get(document.trajectory.trajectories[0]?.trajectory_id);
}

// The example with its writer and its derive logging what they were asked, the writer refusing as `refuse` says
// for the member's name before the example's own writer runs.
function loggedPlugin(refuse: WriterCase["refuse"]): {
  plugin: Harness;
  asked: (string | undefined)[];
  derived: DeriveAsk[];
} {
  const asked: (string | undefined)[] = [];
  const derived: DeriveAsk[] = [];
  const plugin: Harness = {
    ...example,
    session: {
      ...example.session,
      write: async (document, profile, target) => {
        const member = memberOf(document);
        asked.push(member);
        refuse(member);

        return example.session.write(document, profile, target, async () => new Map());
      },
    },
    deriveRequest: (document, profiles, turn, placement, slots, history) => {
      const id = document.trajectory.trajectories[0]?.trajectory_id;
      derived.push({ id, turn: turn.type, document });

      return example.deriveRequest(document, profiles, turn, placement, slots, history);
    },
  };

  return { plugin, asked, derived };
}

// The example's derive refusing every compaction by name, the way a plug-in refuses a turn its rules cannot derive.
function refusingDerive(): Harness {
  return {
    ...example,
    deriveRequest: (document, profiles, turn, placement, slots, history) => {
      if (turn.type === "compact") throw new Error(DERIVE_REFUSAL);

      return example.deriveRequest(document, profiles, turn, placement, slots, history);
    },
  };
}

// The example with a renderer that, once a derive has run, spells the model under a form the profile never marked,
// so the next turn's fill of the profile (whose request body marks `{model}`) fails before the derive is asked. The
// exact build is its control: until the flip this renderer answers as the example's own does, and the derive
// forwards unchanged.
function failingFill(): Harness {
  let derived = false;

  return {
    ...example,
    slotSite: (name, value) => {
      if (name !== "model") return example.slotSite(name, value);

      return [
        derived
          ? { at: "body.model", before: "", text: value, form: "flipped" }
          : { at: "body.model", before: "", text: value },
      ];
    },
    deriveRequest: (document, profiles, turn, placement, slots, history) => {
      derived = true;

      return example.deriveRequest(document, profiles, turn, placement, slots, history);
    },
  };
}

// claude-code's walk takes no session without a step (requireModels), and the probe's first turn starts from one:
// the build's drop cannot reduce such a session, so the first turn derives the document as given and the build
// stays exact. The example's own admission takes an empty session; this one refuses it the way claude-code does.
function refusingEmptySession(): Harness {
  return {
    ...example,
    session: {
      ...example.session,
      admit: (document, profile, target) => {
        if (document.trajectory.trajectories[0]?.steps.length === 0) {
          throw new UnwritableDocumentError("a session with no step", { harness: example.name });
        }

        return example.session.admit(document, profile, target);
      },
    },
  };
}

// A store whose walk refuses a field of the fresh document the probe's first turn starts from (antigravity's and
// codex's refuse the agent's model on a trajectory with no model step or turn context), its derive admitting the
// document as its writer does: the build's drop takes the field first, so the first turn derives from the document
// the store would write and the build stays exact. The example's own walk takes the fresh document; this one
// refuses its model the way those stores do.
function refusingFreshModel(): Harness {
  const refuse = (document: SessionDocument) => {
    const root = document.trajectory.trajectories[0];
    if (
      root !== undefined &&
      root.steps.length === 0 &&
      root.trajectory.agent.model !== undefined
    ) {
      throw new UnsupportedFieldsError(example.name, [
        { path: "agent.model", why: "no model step carries the agent's model" },
      ]);
    }
  };

  return {
    ...example,
    session: {
      ...example.session,
      admit: (document, profile, target) => {
        refuse(document);

        return example.session.admit(document, profile, target);
      },
    },
    deriveRequest: (document, ...rest) => {
      refuse(document);

      return example.deriveRequest(document, ...rest);
    },
  };
}

beforeAll(async () => {
  binary = await exampleBinary();
});

test.concurrent(
  "a store whose walk refuses a field of the fresh document still derives the first turn: the build's drop takes it first",
  async () => {
    const profile = await buildProfile(input(refusingFreshModel()));

    // `request` refuses under any open gap of the resumed history (refuseInexact), so that list is held empty.
    expect(profile.gaps.open.filter((gap) => gap.history === "resumed")).toEqual([]);
    expect(profile.derived_exact).toBe(true);
  },
  BUILD_CAP,
);

test.concurrent(
  "a store that cannot write an empty session still derives the first turn: the build's drop leaves the fresh document as given",
  async () => {
    const profile = await buildProfile(input(refusingEmptySession()));

    expect(profile.gaps.open.filter((gap) => gap.kind === "derive")).toEqual([]);
    expect(profile.derived_exact).toBe(true);
  },
  BUILD_CAP,
);

test.concurrent(
  "the example builds exact: the live prompt, tools, compaction prompt, and marked request bodies",
  async () => {
    const profile = await exactBuild();

    expect(profile.derived_exact).toBe(true);
    expect(profile.harness).toEqual({ name: "example", version: binary.version });
    expect(profile.prompt).toEqual({ text: EXAMPLE_PROMPT, slots: [], unstable: [] });
    expect(profile.unstable_leaves).toEqual([]);
    expect(profile.owned_leaves).toEqual([]);
    expect(profile.sessions.turn).not.toBe("");
    expect(profile.sessions.compact).toBe(profile.sessions.turn);
    expect(profile.tools).toEqual(EXAMPLE_TOOLS);
    expect(profile.wrapping.compaction_prompt).toBe(EXAMPLE_COMPACTION_PROMPT);
    expect(profile.request.turn.body).toMatchObject({ model: "{model}", system: EXAMPLE_PROMPT });
    expect(profile.request.compact).toMatchObject({ body: { model: "{model}" } });
    // The one process run's body carries the marker the launcher sends under `--turns` and the resumed bodies do
    // not, so the build's control tells the two captures apart.
    expect(profile.request.process?.body).toMatchObject({
      model: "{model}",
      system: EXAMPLE_PROMPT,
      metadata: { user_id: TURNS_MODE },
    });
    expect(profile.request.turn.body).not.toHaveProperty("metadata");
    expect(profile.sessions.process).not.toBe("");
    expect(["bwrap", "unshare", "container", "none"]).toContain(profile.fence);
    expect(profile.probe_digest).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(profile.rules_digest).toBe(await rulesDigest(example.name));
    expect(profile.gaps.open).toEqual([]);
    expect(profile.gaps.unstable).toEqual([]);
    expect(profile.gaps.settled).toEqual([SETTLED]);
    // The example's gaps page, held to the build as the release tier holds the real harnesses': a row
    // under `### settled` for each settled kind, naming the path under its record.
    expect(
      profile.gaps.settled.filter((gap) => !gapRows("example", "settled").has(gap.kind)),
    ).toEqual([]);
    expect(settledFieldVerdicts(profile, refusedBullets(gapsPage("example"), "example"))).toEqual([
      {
        label: "gaps/example.md atif-fields: the row lists what settled for after-compaction",
        ok: true,
      },
    ]);
  },
  BUILD_CAP,
);

// The compaction body comes from the first suite that compacted, as the exemplars do, marked with that suite's own
// placement (its sandbox is not the base suite's), and a suite with no compact step is unverified for it alone: a
// plug-in whose base suite never compacts (claude-code's) still gets one. The placed suite's AGENTS.md names its
// workspace here, so the body shows the marker where the base suite's values would have left the path.
test.concurrent(
  "a base suite with no compact step leaves the compaction body to the next suite that compacted, marked with that suite's placement, and is the one suite unverified for it",
  async () => {
    const [bare, placed] = example.probe(PROBE_MODEL);
    if (bare === undefined || placed === undefined) throw new Error("the example has two suites");
    const uncompacted = { ...bare, steps: bare.steps.filter((step) => step.type !== "compact") };
    const naming = {
      ...placed,
      files: (placement: Placement) => [
        {
          root: "workspace",
          path: "AGENTS.md",
          text: `Work in ${placement.workspace}.\n`,
        } as const,
        ...placed.files(placement).filter((file) => file.path !== "AGENTS.md"),
      ],
    };

    const profile = await buildProfile(input({ ...example, probe: () => [uncompacted, naming] }));

    expect(profile.request.compact).toMatchObject({
      body: { model: "{model}", system: `${EXAMPLE_PROMPT}\n\nWork in {cwd}.\n` },
    });
    expect(profile.gaps.unverified.filter((gap) => gap.kind === "compaction")).toEqual([
      { kind: "compaction", note: `${bare.name}: the suite has no compact step` },
    ]);
    expect(profile.sessions.compact).not.toBeNull();
    expect(profile.sessions.compact).not.toBe(profile.sessions.turn);
    expect(profile.derived_exact).toBe(true);
  },
  BUILD_CAP,
);

// One open list, each row naming the history it applies to, so a derive off under the continuous history alone
// (the resumed one proven by the resumed runs) leaves the resumed derive served; the continuous rows come from the
// one process the continuous run drives per suite, its user turns before the compact step.
test.concurrent(
  "a derive off under the continuous history alone opens rows naming that history only, one per turn of the continuous run, and leaves the resumed history's rows empty",
  async () => {
    const half: Harness = {
      ...example,
      deriveRequest: (document, profiles, turn, placement, slots, history) => {
        const derived = example.deriveRequest(document, profiles, turn, placement, slots, history);

        return history === "continuous"
          ? { ...derived, params: { ...derived.params, max_tokens: 1 } }
          : derived;
      },
    };

    const profile = await buildProfile(input(half));

    expect(profile.derived_exact).toBe(false);
    expect(profile.gaps.open.map((gap) => gap.history)).toEqual(
      profile.gaps.open.map(() => "continuous"),
    );
    expect(profile.gaps.open.map((gap) => gap.note)).toEqual(
      PROCESS_TURNS.map((label) => `${label}: derived differs from live at body.max_tokens`),
    );
    expect(openUnder(profile, "resumed")).toEqual([]);
    expect(openUnder(profile, "continuous")).toHaveLength(profile.gaps.open.length);
  },
  BUILD_CAP,
);

// The writer suite's member is resumed by the real binary, so a turn of it that fails is that member's open row under
// the resumed history alone, and the continuous derive, proven by the one process, stays served.
test.concurrent(
  "a writer-suite turn that fails opens a session row under the resumed history alone and leaves the continuous history's rows empty",
  async () => {
    const corrupting: Harness = {
      ...example,
      session: {
        ...example.session,
        write: async (document, profile, target, profilesUnder) => {
          const written = await example.session.write(document, profile, target, profilesUnder);
          if (memberOf(document) === "long") {
            for (const path of written.paths) writeFileSync(path, "not a session\n");
          }

          return written;
        },
      },
    };

    const profile = await buildProfile(input(corrupting));

    expect(profile.derived_exact).toBe(false);
    expect(profile.gaps.open.map(({ kind, history }) => ({ kind, history }))).toEqual([
      { kind: "session", history: "resumed" },
    ]);
    expect(profile.gaps.open[0]?.note).toMatch(
      /^writer long user turn: the user turn exited [1-9]/,
    );
    expect(openUnder(profile, "continuous")).toEqual([]);
  },
  BUILD_CAP,
);

// The writer suite's compaction is answered as a live request's is (`liveTurns`): the generic summary first, and the
// probe's own reply after its compact step second where the plug-in's compaction asks again. The asking example
// judges a summary by its heading, asks once more on a miss, and exits on a second miss, so under the generic
// summary alone every writer member's compaction would open on that exit.
function askingExample(): Harness {
  return {
    ...example,
    launch: { ...example.launch, compactionAsksAgain: true },
    probe: (model) =>
      example.probe(model).map((suite) => ({
        ...suite,
        steps: suite.steps.flatMap((step): ProbeStep[] =>
          step.type === "compact" ? [step, ASKING_REPLY] : [step],
        ),
      })),
  };
}

test.concurrent(
  "a writer-suite compaction under a plug-in whose compaction asks again is answered the probe's summary second, so a harness refusing the generic one compacts exact",
  async () => {
    const asking = {
      ...input(askingExample()),
      binary: { path: ASKING_SCRIPT, version: binary.version },
    };

    const profile = await buildProfile(asking);

    expect(profile.gaps.open).toEqual([]);
    expect(profile.derived_exact).toBe(true);
  },
  BUILD_CAP,
);

// The mirror: a difference under the resumed history alone opens rows naming that history, one per resumed turn,
// and leaves the continuous derive, proven by the one process, served.
test.concurrent(
  "a derive off under the resumed history alone opens rows naming that history only and leaves the continuous history's rows empty",
  async () => {
    const half: Harness = {
      ...example,
      deriveRequest: (document, profiles, turn, placement, slots, history) => {
        const derived = example.deriveRequest(document, profiles, turn, placement, slots, history);

        return history === "resumed"
          ? { ...derived, params: { ...derived.params, max_tokens: 1 } }
          : derived;
      },
    };

    const profile = await buildProfile(input(half));

    expect(profile.derived_exact).toBe(false);
    expect(profile.gaps.open.map((gap) => gap.history)).toEqual(
      profile.gaps.open.map(() => "resumed"),
    );
    expect(profile.gaps.open.length).toBeGreaterThan(0);
    expect(openUnder(profile, "continuous")).toEqual([]);
  },
  BUILD_CAP,
);

test.concurrent(
  "a derive that disagrees with the live request turns derived off, naming the wire key",
  async () => {
    const wrong: Harness = {
      ...example,
      deriveRequest: (document, profiles, turn, placement, slots, history) => {
        const derived = example.deriveRequest(document, profiles, turn, placement, slots, history);

        return { ...derived, params: { ...derived.params, max_tokens: 1 } };
      },
    };

    const profile = await buildProfile(input(wrong));

    expect(profile.derived_exact).toBe(false);
    expect([...new Set(profile.gaps.open.map((gap) => gap.kind))]).toEqual(["max_tokens"]);
  },
  BUILD_CAP,
);

// The two probe runs vary in the minted leaf alone, so the profile keeps its pattern and names each probe turn's
// variation by the grammar's kind; the writer's suite runs once and is judged by the pattern the probe runs left,
// as `request --check` judges a turn after the build. The stamp the runs agree on is owned by its rule's
// declaration alone, in no list and with no row.
test.concurrent(
  "a minted wire id is the grammar's kind under unstable, once per probe turn, and nothing under open, the writer's suite judged by the leaves the probe runs measured; a declared clock leaf the runs agree on is owned in no list and with no row",
  async () => {
    const profile = await buildProfile(
      buildInput(mintingExample(), { path: MINTING_SCRIPT, version: binary.version }),
    );

    expect(profile.derived_exact).toBe(true);
    expect(profile.unstable_leaves).toEqual([MINTED_LEAF]);
    expect(profile.owned_leaves).toEqual([MINTED_LEAF]);
    expect(profile.gaps.open).toEqual([]);
    expect(profile.gaps.settled).toEqual([SETTLED]);
    expect(profile.gaps.unstable.map(({ kind, where, span }) => ({ kind, where, span }))).toEqual(
      PROBE_TURNS.map((label) => ({
        kind: MINTED_KIND,
        where: `${label}: ${MINTED_LEAF}`,
        span: { start: 0, end: 36 },
      })),
    );
    expect(
      profile.gaps.unstable.every((row) => validate(row.excerpt) && version(row.excerpt) === 4),
    ).toBe(true);
  },
  BUILD_CAP,
);

// The two runs stamp one instant, so nothing measures the stamp's leaf; without its rule's declaration the derive's
// own instant is a difference at every turn, the continuous run's turns included.
test.concurrent(
  "a clock the two runs agree on, under a grammar that owns it and declares no leaf for it, opens every turn at the stamp: the control for the declaration",
  async () => {
    const profile = await buildProfile(
      buildInput(mintingExample(UNDECLARED_NAMER), {
        path: MINTING_SCRIPT,
        version: binary.version,
      }),
    );

    expect(profile.derived_exact).toBe(false);
    expect(profile.unstable_leaves).toEqual([MINTED_LEAF]);
    expect(profile.owned_leaves).toEqual([MINTED_LEAF]);
    // Every turn the build derives: the probe suites' under the resumed history, the continuous run's under its own,
    // then the writer's members'.
    expect(profile.gaps.open.map((gap) => `${gap.kind}: ${gap.note}`)).toEqual(
      [...PROBE_TURNS, ...PROCESS_TURNS, ...WRITER_TURNS].map(
        (label) => `metadata: ${label}: derived differs from live at ${STAMPED_LEAF}`,
      ),
    );
  },
  BUILD_CAP,
);

test.concurrent(
  "an exemplar kind named like an Object.prototype member is kept",
  async () => {
    const kinds = JSON.parse(
      '{"__proto__": {"a": 1}, "toString": {"b": 2}, "user": {"c": 3}}',
    ) as Record<string, Record<string, number>>;
    const spelled: Harness = {
      ...example,
      session: { ...example.session, exemplars: async () => kinds },
    };

    const profile = await buildProfile(input(spelled));

    expect(Object.keys(profile.exemplars).sort()).toEqual(["__proto__", "toString", "user"]);
  },
  BUILD_CAP,
);

// An executable stand-in for the example's binary, which the checkout's script (a .ts file, no program) cannot be:
// its fetched launcher under node's hashbang (the bundle targets node, and a container fence carries no bun) with
// the executable bit set after the write (a write's mode never changes a file that stands), so the example's own
// launches run it through bun as before and the sandbox's command spawns it as a program. Under the listing flag
// it prints the model variable it received, the one reading of the environment the example's own flags never make.
async function executableExample(into: string): Promise<Binary> {
  const fetched = await example.launch.fetch(binary.version, into);
  const listing = `if (process.argv[2] === ${JSON.stringify(LISTING_FLAG)}) {\n  process.stdout.write(process.env[${JSON.stringify(MODEL_VAR)}] ?? "");\n  process.exit(0);\n}\n`;
  writeFileSync(
    fetched.path,
    `#!/usr/bin/env node\n${listing}${readFileSync(fetched.path, "utf8")}`,
  );
  chmodSync(fetched.path, EXECUTABLE_MODE);

  return fetched;
}

// The build stores what a plug-in's launch reads from its listing, run inside the fence through the sandbox's
// binary under the launcher's own variables: the labels (the stand-in prints the model variable it received, the
// model built under when the listing lays the launcher's variables, none when it lays none, the control), and the
// model's catalog entry under the one key the derive reads (`CATALOG_EXEMPLAR`), asked once per build under the
// model built, the same listing run; the example reads neither, so its own profile carries none.
test.concurrent(
  "model_labels and the catalog exemplar are what the launch's listing read inside the fence under the launcher's variables, through the sandbox's binary; a launch reading neither stores none",
  async () => {
    using into = mkdtempDisposableSync(join(tmpdir(), "verbatim-build-listing-"));
    const entry = {
      slug: PROBE_MODEL,
      supported_reasoning_levels: [{ effort: "low" }, { effort: "high" }],
      default_reasoning_level: "low",
    };
    const listing: Harness = {
      ...example,
      launch: {
        ...example.launch,
        modelLabels: async ({ command, variables }) => {
          const under = await command([LISTING_FLAG], 20000, variables);
          const without = await command([LISTING_FLAG], 20000);
          for (const run of [under, without]) {
            if (run.code !== 0) throw new Error(`the stand-in exited ${run.code}: ${run.stderr}`);
          }

          return [
            { id: under.stdout, label: "the model the listing ran under" },
            { id: without.stdout || "none", label: "the model without the launcher's variables" },
          ];
        },
        catalog: async ({ command, variables }, model) => {
          const under = await command([LISTING_FLAG], 20000, variables);
          if (under.code !== 0)
            throw new Error(`the stand-in exited ${under.code}: ${under.stderr}`);

          return { ...entry, slug: model, printed: under.stdout };
        },
      },
    };

    const [profile, bare] = await Promise.all([
      buildProfile({ ...input(listing), binary: await executableExample(into.path) }),
      exactBuild(),
    ]);

    expect(profile.model_labels).toEqual([
      { id: PROBE_MODEL, label: "the model the listing ran under" },
      { id: "none", label: "the model without the launcher's variables" },
    ]);
    expect(bare.model_labels).toEqual([]);
    expect(profile.exemplars.catalog).toEqual({
      type: "catalog",
      payload: { ...entry, printed: PROBE_MODEL },
    });
    expect(omit(profile.exemplars, ["catalog"])).toEqual(bare.exemplars);
    expect(bare.exemplars.catalog).toBeUndefined();
  },
  BUILD_CAP,
);

test.concurrent(
  "a plug-in whose declared dialect is not the one the recorder saw is refused by name",
  async () => {
    const mislabeled: Harness = { ...example, dialect: () => "openai-chat" };

    await expect(buildProfile(input(mislabeled))).rejects.toThrow(
      "the recorder saw anthropic calls from example under probe-model, whose plug-in declares openai-chat",
    );
  },
  BUILD_CAP,
);

const WRITER_CASES: readonly WriterCase[] = [
  {
    case: "a writer error that is no typed refusal is that member's open gap of the writer kind, naming the message; the members after it still run",
    refuse: (member) => {
      if (member === "long") throw new Error(REFUSAL);
    },
    exact: false,
    open: [{ kind: "writer", note: `writer long: ${REFUSAL}`, history: "both" }],
    asked: ASKED,
  },
  {
    case: "a typed refusal the writer repeats after its path is dropped is the writer's defect: that member's open gap, the drop tried once",
    refuse: (member) => {
      if (member === "long") {
        throw new UnsupportedFieldsError("example", [
          { path: DEFECT_PATH, why: "a start the file never keeps" },
        ]);
      }
    },
    exact: false,
    open: [{ kind: "writer", note: `writer long: ${DEFECT}`, history: "both" }],
    asked: { ...ASKED, long: 2 },
  },
  {
    case: "a typed refusal naming a path the member does not hold is the writer's defect: that member's open gap, nothing dropped, no second ask",
    refuse: (member) => {
      if (member === "long") {
        throw new UnsupportedFieldsError("example", [
          { path: ABSENT_PATH, why: "a field no member has" },
        ]);
      }
    },
    exact: false,
    open: [{ kind: "writer", note: `writer long: ${ABSENT}`, history: "both" }],
    asked: ASKED,
  },
  {
    case: "the logged writer refusing nothing of its own builds exact: the control, asked once per member and twice for the one the example refuses",
    refuse: () => {},
    exact: true,
    open: [],
    asked: ASKED,
  },
];

// A plug-in's own suite member (`Harness.suite`): a compacted exchange under a name of its own, which the build
// writes through the plug-in (the count it refuses settled under the member's label), resumes on its user turn
// alone, and keeps the live request of under `request.members` by its name, marked like the turn body, with its
// written session under `sessions.members`; the derive is judged against the draft holding it, so an exact example
// stays exact with the member.
const OWN_MEMBER: SuiteMembers[string] = {
  trajectory: document("probe-echo", [
    userStep("Say hello."),
    agentStep("Hello."),
    compactionStep("Summary: a greeting.", 7),
    userStep("Continue."),
    agentStep("Continuing."),
  ]),
  turn: { type: "user", text: "What changed?" },
};
// The one path the example refuses of the member, its count, settled under the member's own label.
const OWN_SETTLED = { kind: "atif-fields", note: "member echo: steps[2].compaction.tokens_before" };

test.concurrent(
  "a plug-in's own suite member is written, resumed on its turn alone, and its live request kept under request.members with its session under sessions.members; the digest moves with it",
  async () => {
    const { plugin, derived } = loggedPlugin(() => {});
    const own: Harness = { ...plugin, suite: { echo: OWN_MEMBER } };

    const profile = await buildProfile(input(own));

    expect(profile.derived_exact).toBe(true);
    expect(profile.gaps.open).toEqual([]);
    expect(profile.gaps.settled).toEqual([SETTLED, OWN_SETTLED]);
    expect(
      settledFieldVerdicts(profile, refusedBullets(gapsPage("example"), "example")).map(
        (row) => row.ok,
      ),
    ).toEqual([true, true]);
    expect(Object.keys(profile.request.members)).toEqual(["echo"]);
    expect(profile.request.members[memberNameOf("echo", "the test's members")]?.body).toMatchObject(
      { model: "{model}" },
    );
    expect(Object.keys(profile.sessions.members)).toEqual(["echo"]);
    expect(profile.sessions.members[memberNameOf("echo", "the test's members")]).not.toBe("");
    expect(profile.sessions.members[memberNameOf("echo", "the test's members")]).not.toBe(
      profile.sessions.turn,
    );
    expect(derived.filter((ask) => ask.id === "probe-echo").map((ask) => ask.turn)).toEqual([
      "user",
    ]);
    expect(probeDigest(own, PROBE_MODEL)).not.toBe(probeDigest(plugin, PROBE_MODEL));
  },
  BUILD_CAP,
);

// In every case the example's own refusal settles after-compaction's count, never opening the member, and the
// turns run on the reduced member: the user turn derives from the member less the count, and the compaction from
// the snapshot the harness wrote after that turn, two steps longer and still without one.
test.concurrent.each(WRITER_CASES)(
  "$case",
  async ({ refuse, exact, open, asked: expected }) => {
    const { plugin, asked, derived } = loggedPlugin(refuse);

    const profile = await buildProfile(input(plugin));

    expect(profile.derived_exact).toBe(exact);
    expect([...profile.gaps.open]).toEqual([...open]);
    expect(profile.gaps.settled).toEqual([SETTLED]);
    expect(countBy(asked, String)).toEqual({ ...expected });

    const [userTurn, compaction, ...more] = derived.filter(
      (ask) => ask.id === "probe-after-compaction",
    );
    const given = AFTER_COMPACTION.trajectory.trajectories[0]?.steps ?? [];
    const snapshot = compaction?.document.trajectory.trajectories[0]?.steps ?? [];

    expect([userTurn?.turn, compaction?.turn, more]).toEqual(["user", "compact", []]);
    expect(userTurn?.document.trajectory).toEqual(
      withoutFields(AFTER_COMPACTION.trajectory, [COUNT_PATH]),
    );
    expect(snapshot).toHaveLength(given.length + 2);
    expect(snapshot.flatMap((step) => step.compaction?.tokens_before ?? [])).toEqual([]);
  },
  BUILD_CAP,
);

test("the dropped paths are noted in document order whatever order the writer named them: a record's header before its steps, an ancestor before what it holds, the root bare before a child under trajectories[k]", () => {
  const named = [
    "trajectories[1].steps[0].end_time",
    "steps[1].stop_reason",
    "steps[1].content[1]",
    "steps[1]",
    "agent.version",
    "steps[1].actions[0].canonical",
    "steps[0].end_time",
  ];

  expect(inDocumentOrder(WITH_SUBAGENT.trajectory, named)).toEqual([
    "agent.version",
    "steps[0].end_time",
    "steps[1]",
    "steps[1].content[1]",
    "steps[1].actions[0].canonical",
    "steps[1].stop_reason",
    "trajectories[1].steps[0].end_time",
  ]);
});

test("the root trajectory record is noted first when the document lists it after a child, a field spelled bare and under trajectories[k] is noted once and bare, and a path the document does not hold is refused by name", () => {
  const flipped: AtifTrajectory = {
    ...WITH_SUBAGENT.trajectory,
    trajectories: WITH_SUBAGENT.trajectory.trajectories.toReversed(),
  };
  const named = [
    "trajectories[0].steps[0].end_time",
    "trajectories[1].steps[1].stop_reason",
    "steps[1].stop_reason",
    "steps[0].end_time",
  ];

  expect(inDocumentOrder(flipped, named)).toEqual([
    "steps[0].end_time",
    "steps[1].stop_reason",
    "trajectories[0].steps[0].end_time",
  ]);
  expect(() => inDocumentOrder(flipped, ["steps[99].a"])).toThrow(
    "the document holds nothing at steps[99].a",
  );
});

test.concurrent(
  "a profile that cannot be filled fails the build with the fill's own error, never as a derive gap; the exact build, whose renderer answers, is the control",
  async () => {
    await expect(buildProfile(input(failingFill()))).rejects.toThrow(
      "the prompt marks {model}, a spelling of the model slot this harness never prints",
    );

    const profile = await exactBuild();

    expect(profile.derived_exact).toBe(true);
  },
  BUILD_CAP,
);

test.concurrent(
  "a derive that refuses a turn by name is that turn's open gap, one per compact turn derived, and the build runs on",
  async () => {
    const profile = await buildProfile(input(refusingDerive()));

    expect(profile.derived_exact).toBe(false);
    expect([...profile.gaps.open]).toEqual(
      COMPACT_TURNS.map(({ label, history }) => ({
        kind: "derive",
        note: `${label}: ${DERIVE_REFUSAL}`,
        history,
      })),
    );
  },
  BUILD_CAP,
);

test.concurrent(
  "a build hands back every leaf its two runs disagreed in beside the profile: the minted leaf under a grammar that names nothing is varied, and not among the profile's unstable leaves, which request --check reads",
  async () => {
    const unnamed: Harness = { ...mintingExample(), unstableSpan: example.unstableSpan };
    const { profile, varied } = await measureProfile(
      buildInput(unnamed, { path: MINTING_SCRIPT, version: binary.version }),
    );

    expect(varied).toEqual([MINTED_LEAF]);
    expect(profile.unstable_leaves).toEqual([]);
    expect(profile.owned_leaves).toEqual([]);
  },
  BUILD_CAP,
);

/** The sandboxes a build opened, read off the example's seed and its session files: how many seeded so far, and the most in flight at once during the probe stage. */
interface SandboxReading {
  readonly seeded: number;
  readonly peak: number;
}

// The example with its sandboxes counted: `seeded` on each seed, `ended` on each probe suite handing its files back
// (a writer member's sandbox seeds too, but hands no files back, so the peak reads the probe stage alone), and
// `hold` awaited in each seed before the example's own, given the count so far.
function countingExample(hold: (seeded: number) => Promise<void> = asyncNoop): {
  plugin: Harness;
  reading: () => SandboxReading;
} {
  // The probe stage's leaves: the two resumed runs' suites and the continuous run's, which the example derives.
  const probeLeaves = (2 + 1) * example.probe(PROBE_MODEL).length;
  let seeded = 0;
  let ended = 0;
  let peak = 0;
  const plugin: Harness = {
    ...example,
    launch: {
      ...example.launch,
      seed: async (home) => {
        seeded += 1;
        if (ended < probeLeaves) peak = Math.max(peak, seeded - ended);
        await hold(seeded);

        return example.launch.seed(home);
      },
    },
    session: {
      ...example.session,
      files: (home, id) => {
        ended += 1;

        return example.session.files(home, id);
      },
    },
  };

  return { plugin, reading: () => ({ seeded, peak }) };
}

// Each of the first seeds holds until as many sandboxes are seeded as the cap admits of the probe stage, so that
// many are in flight at once, failing the build when the hold expires, which only suites running one after another
// do. Above one run's suite count only the runs' suites at once reach that many: the two resumed runs' and the
// continuous run's. The semaphore is the process's,
// so the case runs with no sibling build beside it and the peak it reads is its own.
test(
  "the two runs' and the continuous run's suites are measured at once, as many as the fence's cap admits and never more, each in a sandbox of its own, and the build stays exact",
  async () => {
    const fence = (await pickFence("auto", () => {})).backend.name;
    const probeLeaves = (2 + 1) * example.probe(PROBE_MODEL).length;
    const together = Math.min(sandboxCap(fence), probeLeaves);
    const enoughSeeded = Promise.withResolvers<void>();
    const counted = countingExample(async (seeded) => {
      if (seeded >= together) enoughSeeded.resolve();
      if (seeded <= together) await withTimeout(() => enoughSeeded.promise, OVERLAP_HOLD_MS);
    });

    const profile = await buildProfile(input(counted.plugin));

    expect(profile.derived_exact).toBe(true);
    expect(counted.reading()).toEqual({
      seeded: probeLeaves + SUITE_TRAJECTORIES.length,
      peak: together,
    });
  },
  BUILD_CAP,
);

// The pool a build's sandboxes draw permits from is the process's, one per fence, sized at its first use by the
// build's `concurrency` or the fence's cap. The none fence's entry is the case's own for its scope, so the fence,
// which runs the example unfenced, gets its first use here and the pool goes with the case: one permit runs the
// probe leaves one at a time, and a later build asking another size is refused naming both sizes, since keeping
// the pool in silence would drift the asked bound.
test(
  "concurrency sizes the fence's pool at its first use in the process: one permit runs the leaves one at a time, and a later build asking another size is refused naming both",
  async () => {
    using pool = freshPool("none");
    const counted = countingExample();

    const profile = await buildProfile({
      ...input(counted.plugin),
      fence: "none",
      concurrency: concurrencyOf(1),
    });

    expect(profile.derived_exact).toBe(true);
    expect(counted.reading()).toEqual({
      // The probe stage's leaves, the two resumed runs' and the continuous run's, then the writer's members.
      seeded: (2 + 1) * example.probe(PROBE_MODEL).length + SUITE_TRAJECTORIES.length,
      peak: 1,
    });
    await expect(
      buildProfile({ ...input(example), fence: "none", concurrency: concurrencyOf(2) }),
    ).rejects.toThrow("concurrency 2 asked, the none fence's pool holds 1 permit in this process");
    void pool;
  },
  2 * BUILD_CAP,
);

// The fence's cap is of the host threads the process may use: VERBATIM_THREADS where it stands (the test launcher
// hands a run its share of the host under it, and a CLI or release binary a test spawns inherits it), else the
// host's own; one sandbox per fence-weighted thread, at most eight; any other value is refused naming both.
test("sandboxCap weighs the host threads VERBATIM_THREADS names by the fence, at most eight, takes the host's own unset, and refuses any other value by name", () => {
  expect(sandboxCap("unshare", {})).toBe(Math.min(availableParallelism(), 8));
  expect(sandboxCap("unshare", { [THREADS_VARIABLE]: "3" })).toBe(3);
  expect(sandboxCap("container", { [THREADS_VARIABLE]: "3" })).toBe(1);
  expect(sandboxCap("unshare", { [THREADS_VARIABLE]: "40" })).toBe(8);
  for (const value of ["", "0", "-1", "1.5", "abc"]) {
    expect(() => sandboxCap("unshare", { [THREADS_VARIABLE]: value })).toThrow(
      `VERBATIM_THREADS must be a whole number of 1 or more, not ${JSON.stringify(value)}`,
    );
  }
});

// The one rule a concurrency meets where a number enters (the public operations, the CLI's parser); the build takes
// the checked value alone, so nothing inside it checks again.
test("concurrencyOf takes a whole number of 1 or more and refuses the rest by name, as its own error", () => {
  expect<number[]>([concurrencyOf(1), concurrencyOf(8)]).toEqual([1, 8]);
  for (const value of [0, 1.5, -1, Number.NaN]) {
    expect(() => concurrencyOf(value)).toThrow(ConcurrencyError);
    expect(() => concurrencyOf(value)).toThrow(
      `concurrency must be a whole number of 1 or more, not ${value}`,
    );
  }
});

// The stage join: a sandbox leaf that failed first by time is not the failure the build throws, and no leaf is
// still running when it is thrown, since the build's stack then removes every sandbox's tree.
test("settledInOrder hands back every value in the tasks' order once all have settled, and throws the first failure in that order only after the later tasks settled too", async () => {
  const log: string[] = [];
  const after = async <T>(ms: number, name: string, value: T, failure?: Error): Promise<T> => {
    await sleep(ms);
    log.push(name);
    if (failure !== undefined) throw failure;

    return value;
  };
  const slow = new Error("the slow failure");
  const fast = new Error("the fast failure");

  await expect(
    settledInOrder([after(30, "c", "C"), after(1, "a", "A"), after(10, "b", "B")]),
  ).resolves.toEqual(["C", "A", "B"]);
  await expect(
    settledInOrder([
      after(30, "slow", undefined, slow),
      after(1, "fast", undefined, fast),
      after(50, "last", "L"),
    ]),
  ).rejects.toBe(slow);
  expect(log).toEqual(["a", "b", "c", "fast", "slow", "last"]);
});

// A plug-in whose one grammar is a clock: the token around a span is the run of digits and colons holding it.
test("the places two texts disagree come back as the tokens the plug-in owns, one token once, the rest as given; a prompt varying where no rule names it refuses quoting both runs", () => {
  const first = "at 10:00:07 the run began at 10:00:07";
  const second = "at 10:00:12 the run began at 10:00:59";
  const pairs = [
    { first: { start: 9, end: 11 }, second: { start: 9, end: 11 } },
    { first: { start: 6, end: 11 }, second: { start: 6, end: 11 } },
    { first: { start: 35, end: 37 }, second: { start: 35, end: 37 } },
  ];

  expect(namePlaces(clockNaming, first, second, pairs)).toEqual({
    named: [
      { start: 3, end: 11, kind: "stamp" },
      { start: 29, end: 37, kind: "stamp" },
    ],
    unnamed: [],
  });
  expect(namePlaces(example, first, second, pairs).unnamed).toHaveLength(3);
  expect(() => promptSpans(example, first, second)).toThrow(
    'the text varied between two runs: "07" became "12", which no rule names',
  );
});

// Each run stamps its own clock into the first turn's framing, as agy does beside the user's text: the token the
// grammar names is a row, and the check holds the text to the grammar; a variation no rule names stays a reading
// of the framing, never a build failure, since the other harnesses' framings were never diffed before. A second
// run whose framing could not be read (its user text standing twice) is a reading too, with its reason.
test("two runs' first-turn framings: a grammar-named token is a row at its text, once; an unnamed variation, another block count, a nested list by its path, or an unreadable second run is a wrapping gap; an unreadable first run adds nothing", () => {
  const clock = { unstableSpan: spanNamer([ISO_TIMESTAMP]) };
  const first = "2026-01-01T10:00:00+00:00";
  const second = "2026-01-01T10:05:30+00:00";
  const built = (stamp: string, blocks = ["<env/>"]): FirstTurnFraming => ({
    blocks_before: blocks.map((text) => ({ type: "text", text })),
    text: { prefix: "<REQ>\n", suffix: `\n</REQ>\nnow: ${stamp}.` },
    blocks_after: [{ type: "text", text: `<after at ${stamp}/>` }],
  });
  const framing = (stamp: string, blocks?: string[]): FirstTurnReading => ({
    framing: built(stamp, blocks),
  });
  const twice = { note: "the user's first text stands 2 times in the first turn's messages" };

  // The rows and gaps come in the diff's path order, the framing's keys sorted.
  expect(framingVariation(clock, framing(first), framing(second))).toEqual({
    rows: [
      {
        kind: "timestamp",
        where: "wrapping: first_turn.blocks_after[0].text",
        span: { start: 10, end: 35 },
        excerpt: first,
      },
      {
        kind: "timestamp",
        where: "wrapping: first_turn.text.suffix",
        span: { start: 13, end: 38 },
        excerpt: first,
      },
    ],
    unverified: [],
  });
  expect(framingVariation(example, framing(first), framing(second))).toEqual({
    rows: [],
    unverified: [
      {
        kind: "wrapping",
        note: 'wrapping: first_turn.blocks_after[0].text varied between two runs: "0" became "5", which no rule names',
      },
      {
        kind: "wrapping",
        note: 'wrapping: first_turn.text.suffix varied between two runs: "0" became "5", which no rule names',
      },
    ],
  });
  expect(framingVariation(clock, framing(first), framing(first, []))).toEqual({
    rows: [],
    unverified: [
      {
        kind: "wrapping",
        note: "the first turn's framing has 1 block before the user's text in one run and 0 in the other",
      },
    ],
  });
  // A list nested in a block is no block list: its gap keeps its path.
  const cited = (citations: number[]): FirstTurnReading => {
    const base = built(first);
    const [block] = base.blocks_after;
    if (block === undefined) throw new Error("the framing has a block after the text");

    return { framing: { ...base, blocks_after: [{ ...block, extras: { citations } }] } };
  };
  expect(framingVariation(clock, cited([1]), cited([1, 2]))).toEqual({
    rows: [],
    unverified: [
      {
        kind: "wrapping",
        note: "wrapping: first_turn.blocks_after[0].extras.citations differs between two runs where no text stands, which no rule names",
      },
    ],
  });
  expect(framingVariation(clock, framing(first), twice)).toEqual({
    rows: [],
    unverified: [{ kind: "wrapping", note: `the second run's first turn: ${twice.note}` }],
  });
  expect(framingVariation(clock, twice, framing(first))).toEqual({ rows: [], unverified: [] });
});

test("two runs' wire leaves name the owned token around what varied, in the first live text's offsets; a path, a session id, and a brace word are no variation; a leaf no rule names is kept with no token; one under a reordered list says so", () => {
  const body = (text: string): JsonObject => ({
    messages: [
      { role: "user", content: "Say hello." },
      {
        role: "user",
        content: [
          { type: "tool_result", content: text },
          { type: "text", text },
        ],
      },
    ],
  });
  const run = (text: string, workspace: string, sessionId = ""): RunRequest => ({
    live: { query: "", headers: {}, body: body(text) },
    values: { cwd: workspace },
    sessionId,
  });
  const one = "/tmp/verbatim-sandbox-a1/workspace";
  const two = "/tmp/verbatim-sandbox-b22/workspace";
  const first = `Working in ${one}. The current local time is 10:00:07.`;
  const clock = { start: first.indexOf("10:00:07"), end: first.indexOf("10:00:07") + 8 };
  const stamp = { ...clock, kind: "stamp" };

  expect(
    variedLeaves(
      clockNaming,
      run(first, one),
      run(`Working in ${two}. The current local time is 10:00:12.`, two),
    ),
  ).toEqual([
    {
      path: "body.messages[1].content[0].content",
      text: first,
      named: [stamp],
      owned: true,
      reordered: false,
    },
    {
      path: "body.messages[1].content[1].text",
      text: first,
      named: [stamp],
      owned: true,
      reordered: false,
    },
  ]);
  expect(
    variedLeaves(clockNaming, run(`Working in ${one}.`, one), run(`Working in ${two}.`, two)),
  ).toEqual([]);
  expect(variedLeaves(clockNaming, run("same", one), run("same", two))).toEqual([]);
  expect(
    variedLeaves(
      clockNaming,
      run("thread s1 at 10:00:07", one, "s1"),
      run("thread s22 at 10:00:12", two, "s22"),
    ),
  ).toEqual([
    {
      path: "body.messages[1].content[0].content",
      text: "thread s1 at 10:00:07",
      named: [{ start: 13, end: 21, kind: "stamp" }],
      owned: true,
      reordered: false,
    },
    {
      path: "body.messages[1].content[1].text",
      text: "thread s1 at 10:00:07",
      named: [{ start: 13, end: 21, kind: "stamp" }],
      owned: true,
      reordered: false,
    },
  ]);
  expect(variedLeaves(clockNaming, run("id-abc", one), run("id-xyz", two))).toEqual([
    {
      path: "body.messages[1].content[0].content",
      text: "id-abc",
      named: [],
      owned: false,
      reordered: false,
    },
    {
      path: "body.messages[1].content[1].text",
      text: "id-abc",
      named: [],
      owned: false,
      reordered: false,
    },
  ]);

  const results = (texts: readonly string[], workspace: string): RunRequest => ({
    live: {
      query: "",
      headers: {},
      body: {
        messages: [
          {
            role: "user",
            content: texts.map((text) => ({ type: "tool_result", content: text })),
          },
        ],
      },
    },
    values: { cwd: workspace },
    sessionId: "",
  });

  expect(variedLeaves(clockNaming, results(["x", "y"], one), results(["y", "x"], two))).toEqual([
    {
      path: "body.messages[0].content[0].content",
      text: "x",
      named: [],
      owned: false,
      reordered: true,
    },
    {
      path: "body.messages[0].content[1].content",
      text: "y",
      named: [],
      owned: false,
      reordered: true,
    },
  ]);
  expect(variedLeaves(clockNaming, results(["x", "y"], one), results(["y", "z"], two))).toEqual([
    {
      path: "body.messages[0].content[0].content",
      text: "x",
      named: [],
      owned: false,
      reordered: false,
    },
    {
      path: "body.messages[0].content[1].content",
      text: "y",
      named: [],
      owned: false,
      reordered: false,
    },
  ]);
  expect(
    variedLeaves(
      clockNaming,
      results([`${one}/notes.txt`, `${one}/hello.sh`], one),
      results([`${two}/hello.sh`, `${two}/notes.txt`], two),
    ).map((leaf) => leaf.reordered),
  ).toEqual([true, true]);
  expect(
    variedLeaves(
      clockNaming,
      { ...run("at 10:00:07", one), live: { query: "", headers: {}, body: { messages: [] } } },
      run("at 10:00:12", two),
    ),
  ).toEqual([]);

  const asIs = {
    slots: ["cwd", "home"] as const,
    slotSite: example.slotSite,
    unstableSpan: Object.assign(
      ({ first, second }: Variation): NamedSpan => ({
        ...first.span,
        kind: `second at ${second.span.start}-${second.span.end}`,
      }),
      { kinds: [], leaves: [], tokenOf: () => undefined, stampedLeaves: [] },
    ),
  };

  expect(
    variedLeaves(asIs, run("id-abc /tmp/run1 end", "/tmp/run1"), {
      live: { query: "", headers: {}, body: body("id-abc /tmp/run22 end") },
      values: { home: "/tmp/run22" },
      sessionId: "",
    }),
  ).toEqual([
    {
      path: "body.messages[1].content[0].content",
      text: "id-abc /tmp/run1 end",
      named: [{ start: 7, end: 16, kind: "second at 7-17" }],
      owned: true,
      reordered: false,
    },
    {
      path: "body.messages[1].content[1].text",
      text: "id-abc /tmp/run1 end",
      named: [{ start: 7, end: 16, kind: "second at 7-17" }],
      owned: true,
      reordered: false,
    },
  ]);

  const spelled = "Fill {cwd} yourself. The current local time is 10:00:07.";
  const at = spelled.indexOf("10:00:07");

  expect(
    variedLeaves(
      clockNaming,
      run(spelled, one),
      run("Fill {cwd} yourself. The current local time is 10:00:12.", two),
    ),
  ).toEqual([
    {
      path: "body.messages[1].content[0].content",
      text: spelled,
      named: [{ start: at, end: at + 8, kind: "stamp" }],
      owned: true,
      reordered: false,
    },
    {
      path: "body.messages[1].content[1].text",
      text: spelled,
      named: [{ start: at, end: at + 8, kind: "stamp" }],
      owned: true,
      reordered: false,
    },
  ]);
});

// A header's value is a leaf of the live request as a body's is: the two runs' disagreement inside it is named by
// the grammar at the header's own path, a query that differs is a leaf no rule names, and the placements (a
// session id in a header) are masked there too.
test("two runs' heads vary like bodies: an owned token in a header is its leaf, a changed query is an unnamed one, and a session id in a header is no variation", () => {
  const request = (headers: Record<string, string>, query = "", sessionId = ""): RunRequest => ({
    live: { query, headers, body: { model: "m" } },
    values: {},
    sessionId,
  });
  const first = request({ "x-request-id": "req=10:00:07" });

  expect(variedLeaves(clockNaming, first, request({ "x-request-id": "req=10:00:12" }))).toEqual([
    {
      path: "headers.x-request-id",
      text: "req=10:00:07",
      named: [{ start: 4, end: 12, kind: "stamp" }],
      owned: true,
      reordered: false,
    },
  ]);
  expect(variedLeaves(clockNaming, request({}, "beta=true"), request({}, ""))).toEqual([
    { path: "query", text: "beta=true", named: [], owned: false, reordered: false },
  ]);
  expect(
    variedLeaves(
      clockNaming,
      request({ "x-session": "ses-one" }, "", "ses-one"),
      request({ "x-session": "ses-two" }, "", "ses-two"),
    ),
  ).toEqual([]);
});

// Codex under its built-in provider stamps a fresh item with its creation time in fractional seconds, a number leaf,
// which varies between two runs as a clock does: the walk reads a number pair by its decimal spellings and the
// grammar names it, where a string against a number is a difference of shape and no leaf of both.
test("a number leaf the two runs disagree in is a varied leaf by its decimal spelling, named by the grammar; a string against a number is none", () => {
  const seconds = {
    slots: [] as const,
    slotSite: example.slotSite,
    unstableSpan: spanNamer([{ pattern: /^\d+(?:\.\d+)?$/g, kind: "seconds" }]),
  };
  const stamped = (createTime: number | string): RunRequest => ({
    live: {
      query: "",
      headers: {},
      body: { input: [{ role: "user", passthrough: { create_time: createTime } }] },
    },
    values: {},
    sessionId: "",
  });

  expect(variedLeaves(seconds, stamped(1798603765.1653333), stamped(1798603771.5691824))).toEqual([
    {
      path: "body.input[0].passthrough.create_time",
      text: "1798603765.1653333",
      named: [{ start: 0, end: 18, kind: "seconds" }],
      owned: true,
      reordered: false,
    },
  ]);
  expect(variedLeaves(seconds, stamped(7), stamped(7))).toEqual([]);
  expect(variedLeaves(seconds, stamped(7), stamped("7"))).toEqual([]);
});

// The two reminders a compaction leaves for the files read before it came back in opposite orders in two builds of
// claude-code 2.1.353, under its plug-in's own grammar: the profile keeps the leaf as the grammar measured it, for
// `request --check`, and as the grammar's own throughout, for `profile check`; the check's own list leaves a
// reorder out, since it reads the reorder itself. A pattern is owned only where every leaf under it was: the
// check would otherwise hold a leaf under it to a grammar the build saw fail at a sibling.
test("the build's three leaf lists: grammar-named leaves (reorders among them) for request --check, leaves owned throughout for profile check (none under a pattern a sibling varied past), and varied, every other disagreement less a reorder", () => {
  const blocks = (texts: readonly string[]): RunRequest => ({
    live: {
      query: "",
      headers: {},
      body: {
        messages: [{ role: "user", content: texts.map((text) => ({ type: "text", text })) }],
      },
    },
    values: {},
    sessionId: "",
  });
  const note = (file: string): string =>
    `Note: the file "${file}" was read or changed before this conversation was summarized`;
  const reminders = {
    slots: [] as const,
    slotSite: example.slotSite,
    unstableSpan: claudeCodeSpans,
  };
  const pattern = "body.messages[*].content[*].text";
  const swapped = variedLeaves(
    reminders,
    blocks([note("a.txt"), note("b.txt")]),
    blocks([note("b.txt"), note("a.txt")]),
  );
  const unnamed = variedLeaves(reminders, blocks(["id-abc"]), blocks(["id-xyz"]));
  const mixed = variedLeaves(
    reminders,
    blocks([`${note("a.txt")} id-abc`]),
    blocks([`${note("b.txt")} id-xyz`]),
  );
  const siblings = variedLeaves(
    reminders,
    blocks([note("a.txt"), "id-abc"]),
    blocks([note("b.txt"), "id-xyz"]),
  );

  expect(
    swapped.map((leaf) => [
      leaf.path,
      leaf.reordered,
      leaf.owned,
      leaf.named.map((span) => span.kind),
    ]),
  ).toEqual([
    ["body.messages[0].content[0].text", true, true, ["file-reference"]],
    ["body.messages[0].content[1].text", true, true, ["file-reference"]],
  ]);
  expect(leafLists(swapped)).toEqual({ unstable: [pattern], owned: [pattern], varied: [] });
  expect(leafLists(unnamed)).toEqual({ unstable: [], owned: [], varied: [pattern] });
  expect(mixed.map((leaf) => [leaf.owned, leaf.named.map((span) => span.kind)])).toEqual([
    [false, ["file-reference"]],
  ]);
  expect(leafLists(mixed)).toEqual({ unstable: [pattern], owned: [], varied: [pattern] });
  expect(siblings.map((leaf) => leaf.owned)).toEqual([true, false]);
  expect(leafLists(siblings)).toEqual({ unstable: [pattern], owned: [], varied: [pattern] });
});

// The two parallel results of one turn landed in the other order between the two runs, the budget reminder the
// harness folds after the last one riding with them: a reorder, so no leaf goes to `varied`, which would set every
// result's content aside whole for `profile check`.
test("a batch swapped between the two runs with the folded piece on each run's last result is a reorder: its four leaves stay out of every list", () => {
  const results = (blocks: readonly ToolResult[]): RunRequest => ({
    live: { query: "", headers: {}, body: { messages: [{ role: "user", content: [...blocks] }] } },
    values: {},
    sessionId: "",
  });
  const reminders = {
    slots: [] as const,
    slotSite: example.slotSite,
    unstableSpan: claudeCodeSpans,
  };

  const leaves = variedLeaves(
    reminders,
    results([FIRST_RESULT, folded(SECOND_RESULT)]),
    results([SECOND_RESULT, folded(FIRST_RESULT)]),
  );

  expect(leaves.map((leaf) => [leaf.path, leaf.reordered, leaf.owned]).sort()).toEqual([
    ["body.messages[0].content[0].content", true, false],
    ["body.messages[0].content[0].tool_use_id", true, false],
    ["body.messages[0].content[1].content", true, false],
    ["body.messages[0].content[1].tool_use_id", true, false],
  ]);
  expect(leafLists(leaves)).toEqual({ unstable: [], owned: [], varied: [] });
});

// The build also carries the incident behind the slot readings: the shared shell rule once read this process's
// environment while the fenced harness started from another, so a slot froze unmarked. This process sets the
// example's model variable to another name for the build; the fence lays its own, the values are read there, and
// the live model is marked all the same.
test(
  "a build under another model string asks the harness for it everywhere (the profile, the probe's request, every trajectory the writer suite hands the store), and this process's own model variable, set to another name, does not reach the reading",
  async () => {
    const written: (string | undefined)[][] = [];
    const plugin: Harness = {
      ...example,
      session: {
        ...example.session,
        write: async (document, profile, target) => {
          written.push(
            document.trajectory.trajectories.map((entry) => entry.trajectory.agent?.model?.name),
          );

          return example.session.write(document, profile, target, async () => new Map());
        },
      },
    };
    const profile = await withVariable(MODEL_VAR, "host-model", () =>
      buildProfile(input(plugin, "other-model")),
    );

    expect(profile.model).toBe("other-model");
    expect(profile.gaps.slots.map((slot) => slot.kind)).toContain("model");
    expect(profile.derived_exact).toBe(true);
    expect(profile.request.turn.body).toMatchObject({ model: "{model}" });
    // One write per member at least: a member the writer refuses by path is written again less those paths.
    expect(written.length).toBeGreaterThanOrEqual(SUITE_TRAJECTORIES.length);
    expect(written.flat()).toEqual(written.flat().map(() => "other-model"));
    expect(written.some((names) => names.length > 1)).toBe(true);
  },
  BUILD_CAP,
);

// A profile under a declared provider is the same build under that identity: the written suite names it on every
// trajectory so the harness resumes under it (the launcher's environment hears it inside the fence, which the
// codex launcher test pins), the profile carries it as its key's other half, and a provider that compacts remotely
// leaves no compaction body, the compact step passed over and said so.
test(
  "a build under a declared provider names it on every written trajectory and in the profile, and passes the probe's remote compaction over",
  async () => {
    const written: (string | undefined)[][] = [];
    const plugin: Harness = {
      ...example,
      providers: [{ id: "remote", compaction: "remote" }],
      session: {
        ...example.session,
        write: async (document, profile, target) => {
          written.push(
            document.trajectory.trajectories.map(
              (entry) => entry.trajectory.agent?.model?.provider,
            ),
          );

          return example.session.write(document, profile, target, async () => new Map());
        },
      },
    };

    const profile = await buildProfile({ ...input(plugin, "other-model"), provider: "remote" });

    expect(profile.provider).toBe("remote");
    expect(profile.model).toBe("other-model");
    expect(profile.request.compact).toBeNull();
    expect(profile.gaps.unverified.map((gap) => gap.kind)).toContain("compaction");
    expect(profile.gaps.unverified.map((gap) => gap.note).join("\n")).toContain("passed over");
    // Every member reached the writer under the provider, the compacting one twice: whole, refused at its planted
    // field, then less it, the refusal settled.
    expect(profile.gaps.settled).toContainEqual(SETTLED);
    expect(written.length).toBe(SUITE_TRAJECTORIES.length + 1);
    expect(written.flat()).toEqual(written.flat().map(() => "remote"));
  },
  BUILD_CAP,
);

// The example's prompt spells its own name, so a build under that string is the planted case of a value equal to a
// literal: the word stays text where the plug-in declares no site, the body's model is marked, and the profile says
// where the spelling stood. The exact build is the control: nothing of the probe name stands outside the sites. A
// plug-in that names the sentence as its prose stores no row, which is the one place the build's census is shown
// to take the plug-in's prose.
test(
  "a build under a model string the example's prompt spells leaves the word as text, marks the body's model, lists each spelling as an undeclared site by leaf, and stays exact; the probe name and a plug-in naming the sentence as prose list none",
  async () => {
    const profile = await buildProfile(input(example, "example"));
    const control = await exactBuild();
    const prosed = await buildProfile(
      input({ ...example, slotProse: { model: [/the example harness/g] } }, "example"),
    );
    const undeclared = (built: Profile): string[] =>
      built.gaps.unverified
        .filter((gap) => gap.kind === UNDECLARED_SITE_KIND)
        .map((gap) => gap.note);

    expect(profile.derived_exact).toBe(true);
    expect(profile.prompt.text).toContain("the example harness");
    expect(profile.prompt.slots).toEqual([]);
    expect(profile.request.turn.body).toMatchObject({ model: "{model}" });
    expect(undeclared(profile)).toEqual([
      'model "example" at prompt.text',
      'model "example" at request.compact.body.system',
      'model "example" at request.process.body.system',
      'model "example" at request.turn.body.system',
    ]);
    expect(undeclared(control)).toEqual([]);
    expect(undeclared(prosed)).toEqual([]);
    expect(prosed.prompt.text).toBe(profile.prompt.text);
    expect(prosed.probe_digest).not.toBe(profile.probe_digest);
  },
  BUILD_CAP,
);

// The build names a declared leaf's variation as the compare and the check will name it, by its declaring rules
// alone, so one rule set decides both sides: an id the two runs differ in inside the clock's leaf is unnamed and
// the leaf unowned, while the clock itself is named and owned.
test("a declared leaf's run-to-run variation is named at build time by its declaring rules alone, as the compare names it: an id inside the clock leaf is unnamed and unowned, the clock itself named and owned", () => {
  const declaring = {
    slots: [] as const,
    slotSite: example.slotSite,
    unstableSpan: spanNamer([
      { pattern: UUID_PATTERN, kind: "id" },
      { ...ISO_TIMESTAMP, leaves: ["body.messages[*].content"] },
    ]),
  };
  const id = (last: string): string => `c0c0c0c0-c0c0-4c0c-8c0c-c0c0c0c0c0c${last}`;
  const stamped = (last: string, clock: string): RunRequest => ({
    live: {
      query: "",
      headers: {},
      body: { messages: [{ content: `by ${id(last)} at 2026-03-04T09:00:${clock}Z` }] },
    },
    values: {},
    sessionId: "",
  });
  const byId = variedLeaves(declaring, stamped("1", "07"), stamped("2", "07"));
  const byClock = variedLeaves(declaring, stamped("1", "07"), stamped("1", "12"));
  const read = (leaves: readonly VariedLeaf[]) =>
    leaves.map((leaf) => [leaf.path, leaf.owned, leaf.named.map((span) => span.kind)]);

  expect(read(byId)).toEqual([["body.messages[0].content", false, []]]);
  expect(read(byClock)).toEqual([["body.messages[0].content", true, ["timestamp"]]]);
  expect(leafLists(byId)).toEqual({
    unstable: [],
    owned: [],
    varied: ["body.messages[*].content"],
  });
});

// The digest decides a rebuild on first use, so it covers what the build read of the plug-in: its suites, its slot
// declaration, how it spells a slot, and its own reading of one, and the leaves its rules declare under their
// grammar, which every comparison of the profile reads; the slot declaration's order is no fact, so a reordered
// one keeps every stored profile current.
test("probeDigest moves with a probe suite, the model's dialect, a declared slot, a slot's spelling, a rule of the plug-in's own, its prose, a declared leaf, and a launcher-owned leaf, not with the slot declaration's order", () => {
  const digest = probeDigest(example, PROBE_MODEL);

  // A plug-in that now routes the model to another dialect serves another body from the same suites: a stored
  // Messages profile would pass as current and the derive would meet a tool shape it has no reading for.
  expect(probeDigest({ ...example, dialect: () => "openai-chat" }, PROBE_MODEL)).not.toBe(digest);

  expect(probeDigest({ ...example, slots: [...example.slots].reverse() }, PROBE_MODEL)).toBe(
    digest,
  );
  expect(probeDigest({ ...example, slots: example.slots.slice(1) }, PROBE_MODEL)).not.toBe(digest);
  expect(
    probeDigest({ ...example, probe: (model) => example.probe(model).slice(1) }, PROBE_MODEL),
  ).not.toBe(digest);
  expect(
    probeDigest({ ...example, slotProse: { model: [/Model IDs [^\n]*\./g] } }, PROBE_MODEL),
  ).not.toBe(digest);
  expect(
    probeDigest(
      { ...example, slotSite: (_name, value) => [{ before: "at ", text: value }] },
      PROBE_MODEL,
    ),
  ).not.toBe(digest);
  expect(
    probeDigest(
      {
        ...example,
        slotRules: { model: { note: "the model the plug-in reads", value: () => "own" } },
      },
      PROBE_MODEL,
    ),
  ).not.toBe(digest);
  // The declaring rule's identity, not its kind alone: one path moved between two rules of one kind.
  const clocks = (first: readonly string[], second: readonly string[]) =>
    spanNamer([
      { pattern: CLOCK, kind: "timestamp", leaves: first },
      { ...ISO_TIMESTAMP, leaves: second },
    ]);
  expect(
    probeDigest({ ...example, unstableSpan: clocks([MINTED_LEAF], []) }, PROBE_MODEL),
  ).not.toBe(probeDigest({ ...example, unstableSpan: clocks([], [MINTED_LEAF]) }, PROBE_MODEL));
  // The same grammar under both, the declared leaf alone apart.
  expect(probeDigest({ ...example, ...UNDECLARED_NAMER }, PROBE_MODEL)).not.toBe(
    probeDigest({ ...example, ...MINTING_NAMER }, PROBE_MODEL),
  );
  // A leaf the launcher owns moves the verdict too: the class declared, and the same class under another token.
  const entrypoint = {
    owner: "launcher",
    kind: "entrypoint",
    paths: ["body.metadata.user_id"],
    pattern: /"cc_entrypoint":"[^"]*"/g,
  } as const;
  const launching = probeDigest({ ...example, owned: [...example.owned, entrypoint] }, PROBE_MODEL);
  expect(launching).not.toBe(digest);
  expect(
    probeDigest(
      {
        ...example,
        owned: [...example.owned, { ...entrypoint, pattern: /cc_entrypoint=[^;]*;/g }],
      },
      PROBE_MODEL,
    ),
  ).not.toBe(launching);
  expect(
    probeDigest(
      { ...example, owned: [...example.owned, { ...entrypoint, paths: ["body.system[0].text"] }] },
      PROBE_MODEL,
    ),
  ).not.toBe(launching);
  // The home's own entries are verify's to count, not the verdict's: one more leaves the digest still.
  const settings = { owner: "home", kind: "settings", paths: ["body.metadata.user_id"] } as const;
  expect(probeDigest({ ...example, owned: [...example.owned, settings] }, PROBE_MODEL)).toBe(
    digest,
  );
  // A stamped rule's token alone apart: the token is what a comparison holds a live stamp to.
  const stamped = (token: RegExp) =>
    spanNamer([{ pattern: CLOCK, kind: "timestamp", leaves: [MINTED_LEAF], token }]);
  expect(probeDigest({ ...example, unstableSpan: stamped(/\d+/) }, PROBE_MODEL)).not.toBe(
    probeDigest({ ...example, unstableSpan: stamped(/\d{2}/) }, PROBE_MODEL),
  );
});

// The derive digest covers what a derive imports, read from the plug-in's harness.ts and the measure and probe
// modules off each file's parse tree: a module a derive reaches outside the request, session and store folders
// (codex's resumed/ catalog, claude-code's shell slot, the slot filling every derive shares) once changed derive
// output under a standing digest.
//
// Of each file it covers the parse tree, never a comment or the space between tokens, so a landing that edits only
// comments keeps every cached profile. The scratch tree plants one plug-in, and each edit says whether the digest
// moves.
const TOY_DERIVE =
  'import type { Shape } from "./types.ts";\nimport { fill } from "../../../profile/measure/slots.ts";\nimport { render } from "../../../request/anthropic.ts";\nexport const derive: Shape = [fill, render];\n';
// The derive with its two rules swapped, one token moved; every trivia variant below is read against it.
const TOY_SWAPPED = TOY_DERIVE.replace("[fill, render]", "[render, fill]");
// The derive importing a module that arrived unimported.
const TOY_ASIDE = `${TOY_DERIVE}import { aside } from "./aside.ts";\n`;
const TOY_SOURCES: Readonly<Record<string, string>> = {
  "harnesses/toy/harness/harness.ts":
    'import { launch } from "../launch/launch.ts";\nimport { derive } from "../request/derive.ts";\nimport schema from "../store/record.schema.json" with { type: "json" };\nexport const toy = [derive, launch, schema];\n',
  "harnesses/toy/request/derive.ts": TOY_DERIVE,
  "harnesses/toy/request/types.ts": "export type Shape = unknown[];\n",
  "harnesses/toy/request/README.md": "# request\n",
  "harnesses/toy/launch/launch.ts": "export const launch = 1;\n",
  "harnesses/toy/store/record.schema.json": "{}\n",
  "harnesses/toy/session/write.ts": "export const w = 1;\n",
  "profile/measure/slots.ts": "export const fill = 1;\n",
  "profile/probe/suite/fresh.ts": "export const fresh = 1;\n",
  "request/anthropic.ts": "export const render = 1;\n",
  "cli/app/program.ts": "export const program = 1;\n",
};
const TOY_EDITS: readonly [
  what: string,
  files: Readonly<Record<string, string>>,
  moves: boolean,
][] = [
  ["a token of the derive", { "harnesses/toy/request/derive.ts": TOY_SWAPPED }, true],
  [
    "a comment line above the derive",
    {
      "harnesses/toy/request/derive.ts": `// The derive's rules, the renderer first.\n${TOY_SWAPPED}`,
    },
    false,
  ],
  [
    "a JSDoc block on the derive's export",
    {
      "harnesses/toy/request/derive.ts": TOY_SWAPPED.replace(
        "export const derive",
        "/** The derive's rules. */\nexport const derive",
      ),
    },
    false,
  ],
  [
    "a comment after the derive's rules",
    {
      "harnesses/toy/request/derive.ts": TOY_SWAPPED.replace(
        "[render, fill];",
        "[render, fill]; // the renderer first",
      ),
    },
    false,
  ],
  [
    "a reflow of the space between the derive's tokens",
    {
      "harnesses/toy/request/derive.ts": TOY_SWAPPED.replace(
        "derive: Shape = [render, fill];",
        "derive: Shape =\n  [render,\n    fill];",
      ),
    },
    false,
  ],
  [
    "a byte of the launch harness.ts imports",
    { "harnesses/toy/launch/launch.ts": "export const launch = 2;\n" },
    true,
  ],
  [
    "the launch as a function returning its value",
    { "harnesses/toy/launch/launch.ts": "export function launch() { return 2; }\n" },
    true,
  ],
  [
    "a line break after the return, which the parser reads as the statement's end, the tokens unchanged",
    { "harnesses/toy/launch/launch.ts": "export function launch() {\n  return\n  2;\n}\n" },
    true,
  ],
  [
    "a byte of the store schema harness.ts imports",
    { "harnesses/toy/store/record.schema.json": '{"a":1}\n' },
    true,
  ],
  [
    "the space inside the store schema",
    { "harnesses/toy/store/record.schema.json": '{ "a": 1 }\n' },
    false,
  ],
  ["a byte of the shared renderer", { "request/anthropic.ts": "export const render = 2;\n" }, true],
  ["a byte of the slot filling", { "profile/measure/slots.ts": "export const fill = 2;\n" }, true],
  [
    "a byte of a probe suite",
    { "profile/probe/suite/fresh.ts": "export const fresh = 2;\n" },
    true,
  ],
  [
    "a byte of a type-only import",
    { "harnesses/toy/request/types.ts": "export type Shape = readonly unknown[];\n" },
    false,
  ],
  [
    "a byte of a writer nothing imports",
    { "harnesses/toy/session/write.ts": "export const w = 2;\n" },
    false,
  ],
  ["a README", { "harnesses/toy/request/README.md": "# the request\n" }, false],
  ["a byte of the CLI", { "cli/app/program.ts": "export const program = 2;\n" }, false],
  [
    "a module arriving unimported",
    { "harnesses/toy/request/aside.ts": "export const aside = 1;\n" },
    false,
  ],
  ["the derive importing it", { "harnesses/toy/request/derive.ts": TOY_ASIDE }, true],
  [
    "a byte of the module now imported",
    { "harnesses/toy/request/aside.ts": "export const aside = 2;\n" },
    true,
  ],
  [
    "the derive importing a text file",
    {
      "harnesses/toy/request/derive.ts": `${TOY_ASIDE}import prompt from "./prompt.txt" with { type: "text" };\n`,
      "harnesses/toy/request/prompt.txt": "Say hello.\n",
    },
    true,
  ],
  [
    "a space inside the text file, which the parser does not read and is its content",
    { "harnesses/toy/request/prompt.txt": "Say  hello.\n" },
    true,
  ],
];
// The import forms, each written with EDGE for the module it names, and whether bun's transpiler, which runs a
// checkout's modules, keeps the statement (measured on bun 1.5.0): a type-only form is erased whole, where tsc's
// verbatim emit keeps a bare `import {}` or `export {} from` of a list binding types alone. The closure follows what
// is kept.
const IMPORT_FORMS: readonly [form: string, loads: boolean][] = [
  ['import { a } from "EDGE";', true],
  ['import a from "EDGE";', true],
  ['import * as ns from "EDGE";', true],
  ['import "EDGE";', true],
  ['import {} from "EDGE";', true],
  ['import { type A, b } from "EDGE";', true],
  ['import a, { type B } from "EDGE";', true],
  ['import type { A } from "EDGE";', false],
  ['import type A from "EDGE";', false],
  ['import type * as N from "EDGE";', false],
  ['import { type A, type B } from "EDGE";', false],
  ['export { a } from "EDGE";', true],
  ['export { type A, b } from "EDGE";', true],
  ['export * from "EDGE";', true],
  ['export * as ns from "EDGE";', true],
  ['export type { A } from "EDGE";', false],
  ['export { type A } from "EDGE";', false],
  ['export type * from "EDGE";', false],
  ['export type * as ns from "EDGE";', false],
  ['export const p = import("EDGE");', true],
  ['export const p = import.defer("EDGE");', true],
  ['export type T = import("EDGE").A;', false],
  ['// import { a } from "EDGE";', false],
  ['export const x = "EDGE";', false],
];

test("the derive digest moves with a token, a statement-ending line break or a rename inside the closure; it stands under a comment, a JSDoc block, a reflow and every edit outside it; a renamed import or an unknown plug-in refuses", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-rules-"));
  const src = join(scratch.path, "src");
  layUnder(src, TOY_SOURCES);
  const elsewhere = join(scratch.path, "another", "checkout", "src");
  layUnder(elsewhere, TOY_SOURCES);

  expect(await rulesClosure(src, rulesEntries(src, "toy"))).toEqual([
    "harnesses/toy/harness/harness.ts",
    "harnesses/toy/launch/launch.ts",
    "harnesses/toy/request/derive.ts",
    "harnesses/toy/store/record.schema.json",
    "profile/measure/slots.ts",
    "profile/probe/suite/fresh.ts",
    "request/anthropic.ts",
  ]);
  let before = await rulesDigest("toy", src);
  expect(before).toMatch(/^sha256:[0-9a-f]{64}$/);
  expect(await rulesDigest("toy", elsewhere)).toBe(before);
  for (const [what, files, moves] of TOY_EDITS) {
    layUnder(src, files);
    const after = await rulesDigest("toy", src);
    expect(after !== before, `${what} ${moves ? "moves" : "does not move"} the digest`).toBe(moves);
    before = after;
  }
  renameSync(join(src, "profile/probe/suite/fresh.ts"), join(src, "profile/probe/suite/first.ts"));
  expect(await rulesDigest("toy", src)).not.toBe(before);
  renameSync(
    join(src, "harnesses/toy/launch/launch.ts"),
    join(src, "harnesses/toy/launch/start.ts"),
  );
  await expect(rulesDigest("toy", src)).rejects.toThrow(
    "harnesses/toy/harness/harness.ts imports ../launch/launch.ts, which is no file",
  );
  expect(() => rulesEntries(src, "other")).toThrow("harnesses/other/harness/harness.ts");
});

test("the derive closure follows the import forms bun's transpiler keeps and passes over the type-only ones it erases", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-rules-"));
  const src = join(scratch.path, "src");
  const edgeOf = (index: number): string => `harnesses/toy/request/forms/edge-${index}.ts`;
  const forms = Object.fromEntries(
    IMPORT_FORMS.flatMap(([form], index) => [
      [
        `harnesses/toy/request/forms/form-${index}.ts`,
        `${form.replaceAll("EDGE", `./edge-${index}.ts`)}\n`,
      ],
      [
        edgeOf(index),
        "export const a = 1;\nexport const b = 2;\nexport type A = number;\nexport type B = string;\n",
      ],
    ]),
  );
  layUnder(src, {
    ...TOY_SOURCES,
    ...forms,
    "harnesses/toy/request/derive.ts": `${IMPORT_FORMS.map((_, index) => `import "./forms/form-${index}.ts";\n`).join("")}export const derive = 1;\n`,
  });

  const closure = await rulesClosure(src, rulesEntries(src, "toy"));
  const followed = IMPORT_FORMS.map(([form], index) => [form, closure.includes(edgeOf(index))]);
  expect(followed).toEqual(IMPORT_FORMS.map(([form, loads]) => [form, loads]));
});

// The named gaps of the folder rule: each a module a derive imports from outside request/, session/ and store/.
test("the derive closure of each shipped plug-in reaches its harness records, the slot filling and its dialect's renderer, codex's its resumed modules, claude-code's its shell slot, and none the CLI", async () => {
  const closures = new Map<string, string[]>();
  for (const plugin of HARNESSES) {
    closures.set(plugin.name, await rulesClosure(SRC, rulesEntries(SRC, plugin.name)));
  }

  for (const plugin of HARNESSES) {
    const files = closures.get(plugin.name) ?? [];
    expect(files, plugin.name).toContain(`harnesses/${plugin.name}/harness/records.ts`);
    expect(files, plugin.name).toContain("profile/measure/slots.ts");
    expect(files, plugin.name).toContain(`request/${plugin.dialect(PROBE_MODEL)}.ts`);
    expect(
      files.some((file) => file.startsWith("cli/")),
      plugin.name,
    ).toBe(false);
  }
  expect(closures.get("codex")).toEqual(
    expect.arrayContaining([
      "harnesses/codex/resumed/updates.ts",
      "harnesses/codex/resumed/catalog.ts",
      "harnesses/codex/harness/end-state.ts",
      "request/openai-responses.ts",
    ]),
  );
  expect(closures.get("claude-code")).toContain("harnesses/claude-code/launch/shell.ts");
  expect(closures.get("claude-code")).toContain("request/anthropic.ts");
});

// The claude-code harness prints its environment, git and the shell among it, in the turn's body alone, so the
// check that every printed slot got its marker reads the draft once the live bodies are marked; read before them,
// as a build once did, it refused every claude-code build. The specimen is the image without git: the live body
// spells false where this host's git says true. The example declares neither slot, so its build proves nothing here.
test("a draft is held to the printed slots once its live bodies are marked: the claude-code fixture's git and shell are found in the turn, a body disagreeing with the host's git is refused, a host without git is refused", () => {
  const render = rendererOf(claudeCode);
  const rules = rulesOf(claudeCode);
  const stored = fixtureProfile(claudeCode);
  const values: SlotValues = {
    cwd: "/home/user/project",
    home: "/home/user/.claude",
    model: PROBE_MODEL,
    date: "2026-01-02",
    os: "linux",
    shell: "zsh",
    git: "true",
  };
  const markingOf = (slots: SlotValues) => ({
    prompt: slots,
    turn: slots,
    compact: slots,
    members: {},
    process: slots,
  });
  const marking = markingOf(values);
  // The draft as the build holds it before the live bodies are marked: the live texts, an empty request.
  const unmarked = (live: Profile): Profile => ({
    ...live,
    request: {
      turn: { query: "", headers: {}, body: {} },
      compact: null,
      members: {},
      process: null,
    },
  });
  const live = fillProfile(stored, values, render);
  const marked = markedDraft("claude-code", unmarked(live), live.request, marking, render, rules);
  const disagreeing = fillProfile(stored, { ...values, git: "false" }, render);
  const withoutGit = omit(values, ["git"]);

  // The control, the check where a build once ran it: after the prompt's side is marked and before the live
  // bodies are, git and the shell have no marker.
  expect(
    unmarkedPrintedSlots(markMeasured(unmarked(live), values, render), values, render),
  ).toEqual(["git", "shell"]);
  expect(profileSlots(marked)).toEqual(expect.arrayContaining(["git", "shell"]));
  expect(marked.prompt.text).toBe(stored.prompt.text);
  expect(() =>
    markedDraft("claude-code", unmarked(disagreeing), disagreeing.request, marking, render, rules),
  ).toThrow("claude-code printed none of git true where it prints the slot");
  // The remedy is each unvalued slot's own rule's: claude-code's git rule carries none, so the refusal ends at the
  // freeze (its shell rule neither, and that slot never lacks a value); under the shared rules, whose shell rule
  // carries one, the clause renders.
  const withoutShell = omit(values, ["shell"]);
  expect(() =>
    markedDraft("claude-code", unmarked(live), live.request, markingOf(withoutGit), render, rules),
  ).toThrow(
    /^claude-code prints the git slot, which has no value on this host \(.*\): a profile built now would freeze the harness's own spelling in its place$/,
  );
  expect(() =>
    markedDraft(
      "claude-code",
      unmarked(live),
      live.request,
      markingOf(withoutShell),
      render,
      SLOT_RULES,
    ),
  ).toThrow(`in its place; ${SLOT_RULES.shell.remedy} and build again`);
});
