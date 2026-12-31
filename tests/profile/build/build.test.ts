// The build is where a profile's every field comes from: a prompt or tool list captured from the wrong call, a
// derive that disagrees with the live request still marked exact, a dialect mismatch passed over, or a live
// request body stored without its slot markers would each hand every conversion a wrong profile with nothing
// else to notice, a writer's or a derive's refusal of one turn would abort the build instead of standing as that
// member's gap, and a writer's typed refusal by path would open the member instead of settling the paths dropped
// from it.
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { countBy, omit, sortBy, takeWhile } from "es-toolkit";
import { validate, version } from "uuid";
import { UnwritableDocumentError } from "../../../src/atif/document/model.ts";
import { harness as claudeCode } from "../../../src/harnesses/claude-code/harness/harness.ts";
import type { Harness } from "../../../src/harnesses/contract/harness/harness.ts";
import { rulesDigest } from "../../../src/harnesses/contract/harness/rules.ts";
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
  READ_FILE_TOOL,
  SEARCH_FILE_TOOL,
  TURNS_MODE,
} from "../../../src/harnesses/example/harness/records.ts";
import { SETTINGS_SCHEMA_TEXT } from "../../../src/harnesses/example/launch/settings.ts";
import { buildProfile, markedDraft, measureProfile } from "../../../src/profile/build/build.ts";
import type { BuildInput } from "../../../src/profile/build/capture.ts";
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
import { SENTINEL_VALUES } from "../../../src/profile/settings/measure/schema.ts";
import {
  pointerOf,
  type SettingEntry,
  type ValueCase,
} from "../../../src/profile/settings/read/records.ts";
import { probeDigest } from "../../../src/profile/store/digest.ts";
import {
  memberNameOf,
  type OpenGap,
  openUnder,
  PROBE_MODEL,
  type Profile,
  UNDECLARED_SITE_KIND,
} from "../../../src/profile/store/records.ts";
import type { History } from "../../../src/request/records.ts";
import { EXECUTABLE_MODE } from "../../../src/shared/fs.ts";
import type { JsonObject } from "../../../src/shared/json.ts";
import { sessionWith, writeSettingsFile } from "../../harnesses/example/harness/fixtures.ts";
import {
  ANNOUNCED_KIND,
  ANNOUNCED_TEXT,
  ANNOUNCING_SCRIPT,
  announcingExample,
} from "../../harnesses/example/launch/announcing.ts";
import {
  MINTED_KIND,
  MINTED_LEAF,
  MINTING_SCRIPT,
  mintingExample,
  STAMPED_LEAF,
  UNDECLARED_NAMER,
} from "../../harnesses/example/launch/minting.ts";
import { STORE_CAP } from "../../helpers/host/constants.ts";
import { withVariable } from "../../helpers/host/env.ts";
import { markingOf } from "../../helpers/profile/census.ts";
import { BUILD_CAP } from "../../helpers/profile/constants.ts";
import { buildInput, exampleBinary } from "../../helpers/profile/example.ts";
import { fixtureProfile } from "../../helpers/profile/fixtures.ts";
import { settledFieldVerdicts } from "../../helpers/repo/gaps.ts";
import { gapRows, gapsPage, refusedBullets } from "../../helpers/repo/gaps_rows.ts";

setDefaultTimeout(STORE_CAP);

// The members by their root id: the document a writer gets after a drop is a copy, so identity names nothing.
const SUITE_NAMES = new Map(
  SUITE_TRAJECTORIES.map((entry) => [entry.trajectory.trajectories[0]?.trajectory_id, entry.name]),
);

const REFUSAL = "trajectory.status is not a field this store carries";

const DERIVE_REFUSAL = "a compaction that keeps nothing is unmeasured";

// The compaction row's note under a provider route that compacts remotely, the same for every suite passed over.
const REMOTE_COMPACTION =
  "the compact step is passed over under a provider that compacts remotely, which the recorder cannot answer";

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
// The build is this file's: the runner keeps the module for the whole process, so the memo is let go once the
// file's cases are done.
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

// A session before its first step: the document the probe's first turn starts from.
function stepless(document: SessionDocument): boolean {
  return document.trajectory.trajectories[0]?.steps.length === 0;
}

// The documents in one order, since the members' turns run at once: by their content.
function inOneOrder(documents: readonly SessionDocument[]): SessionDocument[] {
  return sortBy([...documents], [(document) => JSON.stringify(document.trajectory)]);
}

// claude-code's walk takes no session without a step (requireModels), and the probe's first turn starts from one:
// the build's drop cannot reduce such a session, so the first turn derives the document as given and the build
// stays exact. The example's own admission takes an empty session; this one refuses it the way claude-code does,
// keeping each document it refused, and its derive keeps every stepless document it is handed.
function refusingEmptySession(): {
  plugin: Harness;
  refused: SessionDocument[];
  derived: SessionDocument[];
} {
  const refused: SessionDocument[] = [];
  const derived: SessionDocument[] = [];
  const plugin: Harness = {
    ...example,
    session: {
      ...example.session,
      admit: (document, profile, target) => {
        if (stepless(document)) {
          refused.push(document);
          throw new UnwritableDocumentError("a session with no step", { harness: example.name });
        }

        return example.session.admit(document, profile, target);
      },
    },
    deriveRequest: (document, ...rest) => {
      if (stepless(document)) derived.push(document);

      return example.deriveRequest(document, ...rest);
    },
  };

  return { plugin, refused, derived };
}

// A store whose walk refuses a field of the fresh document the probe's first turn starts from (antigravity's and
// codex's refuse the agent's model on a trajectory with no model step or turn context), its derive admitting the
// document as its writer does: the build's drop takes the field first, so the first turn derives from the document
// the store would write and the build stays exact. The example's own walk takes the fresh document; this one
// refuses its model the way those stores do, counting the refusals at each site and the stepless documents the
// derive then takes.
function refusingFreshModel(): {
  plugin: Harness;
  counts: { refusedAtStore: number; refusedAtDerive: number; derivedStepless: number };
} {
  const counts = { refusedAtStore: 0, refusedAtDerive: 0, derivedStepless: 0 };
  const refuse = (document: SessionDocument, site: "refusedAtStore" | "refusedAtDerive") => {
    const root = document.trajectory.trajectories[0];
    if (stepless(document) && root?.trajectory.agent.model !== undefined) {
      counts[site] += 1;
      throw new UnsupportedFieldsError(example.name, [
        { path: "agent.model", why: "no model step carries the agent's model" },
      ]);
    }
  };
  const plugin: Harness = {
    ...example,
    session: {
      ...example.session,
      admit: (document, profile, target) => {
        refuse(document, "refusedAtStore");

        return example.session.admit(document, profile, target);
      },
    },
    deriveRequest: (document, ...rest) => {
      refuse(document, "refusedAtDerive");
      if (stepless(document)) counts.derivedStepless += 1;

      return example.deriveRequest(document, ...rest);
    },
  };

  return { plugin, counts };
}

beforeAll(async () => {
  binary = await exampleBinary();
});

afterAll(() => {
  exactBuilt = undefined;
});

test.concurrent(
  "a store whose walk refuses a field of the fresh document still derives the first turn: the build's drop takes it first",
  async () => {
    const { plugin, counts } = refusingFreshModel();

    const profile = await buildProfile(input(plugin));

    // The walk refused the fresh document at the store and never at the derive, which took it less the field: the
    // drop ran first, and the first turn was derived.
    expect(counts.refusedAtStore).toBeGreaterThan(0);
    expect(counts.refusedAtDerive).toBe(0);
    expect(counts.derivedStepless).toBeGreaterThan(0);
    // `request` refuses under any open gap of the resumed history (refuseInexact), so that list is held empty.
    expect(profile.gaps.open.filter((gap) => gap.history === "resumed")).toEqual([]);
    expect(profile.derived_exact).toBe(true);
  },
  BUILD_CAP,
);

test.concurrent(
  "a store that cannot write an empty session still derives the first turn: the build's drop leaves the fresh document as given",
  async () => {
    const { plugin, refused, derived } = refusingEmptySession();

    const profile = await buildProfile(input(plugin));

    // The store refused each fresh document, and the derive got each one as given.
    expect(refused.length).toBeGreaterThan(0);
    expect(inOneOrder(derived)).toEqual(inOneOrder(refused));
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

// The settings stage's whole pipeline against a harness whose every effect is known by construction: the published
// schema's candidates filtered by the script's bytes, the sentinel words probed at a string with no given value, an
// element key probed per name, a quiet key, and the script's own report read off stderr through the report drive,
// each held in the three scopes' own sandboxes; then the derive replaying the surface for a user's values and
// refusing what it does not cover. A stage reading one of these wrong would put that entry in every profile built,
// with nothing else to notice.
test.concurrent(
  "the example's settings member: one source digested from its schema text, the opening turn in three scopes, " +
    "every key as the script makes it (a templated set, a remove by name, quiet, the script's refusal by value, " +
    "a directory made under the workspace with the next key quiet all the same, absent), and the derive " +
    "replaying a user's values and refusing a key outside the surface or a value the script refused",
  async () => {
    const profile = await exactBuild();
    const scopes = ["user", "project", "local"] as const;
    const measured = (
      unit: "value" | "element",
      schema: JsonObject,
      reading: Extract<SettingEntry, { kind: "measured" }>["reading"],
    ): SettingEntry => ({ kind: "measured", unit, schema, scopes: [...scopes], reading });
    const input = { kind: "input", at: pointerOf("") } as const;
    const scratchAt = (value: string): ValueCase => ({
      value,
      kind: "effect",
      ops: [
        {
          kind: "set",
          at: pointerOf("/body/metadata/scratch_directory"),
          value: { kind: "literal", value: `{cwd}/${value}` },
        },
      ],
    });

    expect(profile.settings).toEqual({
      sources: [
        {
          kind: "schema",
          url: "example://settings.schema.json",
          digest: `sha256:${createHash("sha256").update(SETTINGS_SCHEMA_TEXT, "utf8").digest("hex")}`,
          fetched_at: "1970-01-01T00:00:00.000Z",
        },
      ],
      coverage: { situations: ["opening"], scopes: [...scopes], placement: [] },
      entries: {
        "/greeting": measured(
          "value",
          { type: "string" },
          {
            kind: "parametric",
            ops: [{ kind: "set", at: pointerOf("/body/metadata/greeting"), value: input }],
            verified: [...SENTINEL_VALUES],
            except: [],
          },
        ),
        "/hide_tools": measured(
          "element",
          { type: "array", items: { type: "string" } },
          {
            kind: "parametric",
            ops: [
              {
                kind: "remove_item",
                site: {
                  list: pointerOf("/body/tools"),
                  item: { kind: "field", key: "name", equals: input },
                },
              },
            ],
            verified: [READ_FILE_TOOL.name, SEARCH_FILE_TOOL.name],
            // The sentinel words are probed beside the schema's two example names; no tool carries them, so
            // each reads quiet and stands as its own case.
            except: SENTINEL_VALUES.map((value) => ({ value, kind: "quiet" as const })),
          },
        ),
        "/retries": measured(
          "value",
          { type: "integer", default: 3 },
          {
            kind: "by_value",
            cases: [
              { value: 3, kind: "quiet" },
              {
                value: 0,
                kind: "rejected",
                report: "{home}/.example/settings.json (retries): must be at least 1",
              },
              { value: 5, kind: "quiet" },
            ],
          },
        ),
        // The request names the directory by its absolute path, which the stage stores by the workspace's slot,
        // so two builds store one text and a derive fills its own workspace in; the directory itself is made after
        // the prompt named the workspace's directories, so the run's own prompt is the control's.
        "/scratch_directory": measured(
          "value",
          { type: "string" },
          {
            kind: "by_value",
            cases: [scratchAt(SENTINEL_VALUES[0]), scratchAt(SENTINEL_VALUES[1])],
          },
        ),
        "/unknown_to_binary": { kind: "absent" },
        // The key after the one that made a directory under the workspace reads quiet all the same: every run
        // starts from the laid state, so the directory is no later candidate's effect (the regression the red
        // control reproduces with the restore off).
        "/verbose": measured(
          "value",
          { type: "boolean" },
          { kind: "quiet", probed: [true, false] },
        ),
      },
    });
    // The census: no laid path of the build's own stands in the stored member, the sandbox's root included.
    expect(JSON.stringify(profile.settings)).not.toMatch(/verbatim-sandbox-|verbatim-laid-/);

    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-settings-derive-"));
    const home = join(scratch.path, "home");
    const workspace = join(scratch.path, "workspace");
    mkdirSync(workspace, { recursive: true });
    const placement = { home, userHome: home, workspace, tree: workspace };
    const turn = { type: "user", text: "Say hello." } as const;
    // The member marks the workspace's slot (the scratch directory's path), which a derive fills when a file
    // applies that op: the value is the placement's.
    const derive = () =>
      example.deriveRequest(
        sessionWith([]),
        { own: profile, named: new Map() },
        turn,
        placement,
        { model: PROBE_MODEL, cwd: workspace },
        "resumed",
      );
    const laid = (settings: JsonObject): string =>
      writeSettingsFile(home, "user", JSON.stringify(settings));

    laid({ greeting: "hi", hide_tools: [SEARCH_FILE_TOOL.name], verbose: false, retries: 5 });
    const derived = derive();
    expect(derived.params.extras).toEqual({ metadata: { greeting: "hi" } });

    // The stored path is the slot; the derived one is this workspace's.
    laid({ scratch_directory: SENTINEL_VALUES[0] });
    expect(derive().params.extras).toEqual({
      metadata: { scratch_directory: join(workspace, SENTINEL_VALUES[0]) },
    });
    expect(derived.tools?.flatMap((tool) => (tool.type === "function" ? [tool.name] : []))).toEqual(
      [READ_FILE_TOOL.name],
    );

    const uncovered = laid({ color: "blue" });
    expect(derive).toThrow(
      `${uncovered} sets /color, which the profile's settings surface does not cover (GAPS settings-files); run with --live`,
    );

    const refused = laid({ retries: 0 });
    expect(derive).toThrow(`${refused} sets /retries, which the binary refused: `);
    expect(derive).toThrow(
      / \(retries\): must be at least 1 \(GAPS settings-files\); run with --live$/,
    );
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
  "a derive off under the continuous history alone opens rows naming that history only and the wire key, one per turn of the continuous run, and leaves the resumed history's rows empty",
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
    expect(profile.gaps.open.map((gap) => gap.kind)).toEqual(
      profile.gaps.open.map(() => "max_tokens"),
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

// The mirror: a difference under the resumed history alone opens rows naming that history and the wire key, one per
// resumed turn (each probe turn, then the writer suite's two per member), and leaves the continuous derive, proven
// by the one process, served.
test.concurrent(
  "a derive off under the resumed history alone opens rows naming that history only and the wire key, one per resumed turn, and leaves the continuous history's rows empty",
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
    expect(profile.gaps.open.map((gap) => gap.kind)).toEqual(
      profile.gaps.open.map(() => "max_tokens"),
    );
    expect(profile.gaps.open.map((gap) => gap.note)).toEqual(
      [...PROBE_TURNS, ...WRITER_TURNS].map(
        (label) => `${label}: derived differs from live at body.max_tokens`,
      ),
    );
    expect(openUnder(profile, "continuous")).toEqual([]);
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

// A message the harness adds on its own timing (a listing announced again once a rescan lands before the request
// goes out) is its variation, never the derive's drift: the announcing example's script appends one to every later
// turn of one process, its plug-in declares it, and the build lists it under unstable at the message's path and
// opens nothing; the probe suites' and the writer's turns, each a resume, draw none.
test.concurrent(
  "a declared message the harness adds on a later turn of one process is an unstable row of its kind at that message's path and never an open gap",
  async () => {
    const profile = await buildProfile(
      buildInput(announcingExample(), { path: ANNOUNCING_SCRIPT, version: binary.version }),
    );
    // Every process turn after a suite's first, labelled as the build labels it.
    const later = example.probe(PROBE_MODEL).flatMap((suite) => {
      const turns = suite.steps.filter((step) => step.type !== "model");
      const typed = takeWhile(turns, (turn) => turn.type === "user");

      return typed
        .slice(1)
        .map((_turn, index) => `${suite.name} user turn ${index + 2} as one process`);
    });

    expect(later.length).toBeGreaterThan(0);
    expect(profile.derived_exact).toBe(true);
    expect(profile.gaps.open).toEqual([]);
    expect(
      profile.gaps.unstable.map((row) => row.where.replace(/: body\.messages\[\d+\]$/, "")),
    ).toEqual(later);
    expect(
      profile.gaps.unstable.map(({ kind, span, excerpt }) => ({ kind, span, excerpt })),
    ).toEqual(
      later.map(() => ({
        kind: ANNOUNCED_KIND,
        span: { start: 0, end: ANNOUNCED_TEXT.length },
        excerpt: `${ANNOUNCED_TEXT.slice(0, 40)}...`,
      })),
    );
    expect(profile.gaps.unstable.every((row) => /: body\.messages\[\d+\]$/.test(row.where))).toBe(
      true,
    );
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

// The settings stage runs after the draft is marked and held to the slots (build.ts's header): a slot refusal is
// cheap and the stage is the build's longest by hours, so a build the mark refuses never starts it. The variant
// declares the shared shell slot, which has no value with SHELL empty, and counts the stage's first read.
test(
  "a build the mark refuses, a printed slot with no value on this host, never starts the settings stage",
  async () => {
    const spec = example.settings;
    if (spec === undefined) throw new Error("the example declares no settings surface");
    let published = 0;
    const plugin: Harness = {
      ...example,
      slots: [...example.slots, "shell"],
      // A word slot is declared after a label, as a real harness prints it; the example prints no such line, and
      // the mark refuses on the missing value before it would look for one.
      slotSite: (name, value) =>
        name === "shell" ? [{ before: "Shell: ", text: value }] : example.slotSite(name, value),
      settings: {
        ...spec,
        published: async (...args: Parameters<typeof spec.published>) => {
          published += 1;
          return await spec.published(...args);
        },
      },
    };

    await expect(withVariable("SHELL", "", () => buildProfile(input(plugin)))).rejects.toThrow(
      "example prints the shell slot, which has no value on this host",
    );
    expect(published).toBe(0);
  },
  BUILD_CAP,
);

// A profile under a declared provider is the same build under that identity: the written suite names it on every
// trajectory so the harness resumes under it (the launcher's environment hears it inside the fence, which the
// codex launcher test pins), the profile carries it as its key's other half, and a provider that compacts remotely
// leaves no compaction body. The probe's compact steps and the writer's compact turns are passed over under one
// reading, each suite named unverified once, so the profile is exact on what the recorder answered: a compact
// turn derived there would refuse (no compaction request to clone) and open one row per member.
test(
  "a build under a declared provider names it on every written trajectory and in the profile, and passes the remote compaction over in both suites, each named once",
  async () => {
    const model = "other-model";
    const written: (string | undefined)[][] = [];
    const members: (string | undefined)[] = [];
    const plugin: Harness = {
      ...example,
      providers: [{ id: "remote", compaction: "remote" }],
      session: {
        ...example.session,
        write: async (document, profile, target) => {
          members.push(memberOf(document));
          written.push(
            document.trajectory.trajectories.map(
              (entry) => entry.trajectory.agent?.model?.provider,
            ),
          );

          return example.session.write(document, profile, target, async () => new Map());
        },
      },
    };

    const profile = await buildProfile({ ...input(plugin, model), provider: "remote" });

    expect(profile.provider).toBe("remote");
    expect(profile.model).toBe(model);
    expect(profile.request.compact).toBeNull();
    expect(profile.gaps.open).toEqual([]);
    expect(profile.derived_exact).toBe(true);
    expect(
      profile.gaps.unverified.filter((gap) => gap.kind === "compaction").map((gap) => gap.note),
    ).toEqual([
      ...example.probe(model).map((suite) => `${suite.name}: ${REMOTE_COMPACTION}`),
      `writer suite: ${REMOTE_COMPACTION}`,
    ]);
    // Every member reached the writer under the provider, the compacting one twice: whole, refused at its planted
    // field, then less it, the refusal settled; the subagent member carries its two trajectories.
    expect(profile.gaps.settled).toContainEqual(SETTLED);
    expect(countBy(members, String)).toEqual({ ...ASKED });
    expect(written.flat()).toEqual(written.flat().map(() => "remote"));
    expect(written.some((names) => names.length > 1)).toBe(true);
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
