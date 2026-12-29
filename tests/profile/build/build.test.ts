// The build is where a profile's every field comes from: a prompt or tool list captured from the wrong call, a
// derive that disagrees with the live request still marked exact, a dialect mismatch passed over, or a live
// request body stored without its slot markers would each hand every conversion a wrong profile with nothing
// else to notice, a writer's or a derive's refusal of one turn would abort the build instead of standing as that
// member's gap, and an unstable span named by a kind of the build's own instead of the plug-in's would have no row
// in GAPS.md to match.
import { beforeAll, expect, test } from "bun:test";
import type { Binary, Harness } from "../../../src/harnesses/contract/records.ts";
import { harness as example } from "../../../src/harnesses/example/harness/harness.ts";
import {
  EXAMPLE_COMPACTION_PROMPT,
  EXAMPLE_PROMPT,
  EXAMPLE_TOOLS,
} from "../../../src/harnesses/example/harness/records.ts";
import {
  type BuildInput,
  buildProfile,
  namedSpans,
  variedParts,
} from "../../../src/profile/build/build.ts";
import type { SlotValues } from "../../../src/profile/measure/slots.ts";
import { spanNamer } from "../../../src/profile/measure/unstable.ts";
import { LONG } from "../../../src/profile/probe/suite/long.ts";
import type { SuiteTrajectory } from "../../../src/profile/probe/suite/records.ts";
import { SUITE_TRAJECTORIES } from "../../../src/profile/probe/suite/trajectories.ts";
import type { NamedSpan, Profile, Variation } from "../../../src/profile/store/records.ts";
import type { Request } from "../../../src/request/records.ts";
import { BUILD_CAP } from "../../helpers/constants.ts";

const SUITE_NAMES = new Map(SUITE_TRAJECTORIES.map((entry) => [entry.trajectory, entry.name]));
const REFUSAL = "trajectory.status is not a field this store carries";
const DERIVE_REFUSAL = "a compaction that keeps nothing is unmeasured";
// A plug-in whose one grammar is a clock, built from the production classifier.
const CLOCK = /\d{2}:\d{2}:\d{2}/g;
const clockNaming = { unstableSpan: spanNamer([{ pattern: CLOCK, kind: "stamp" }]) };
// Every compact turn the build derives, in build order: each probe suite's, by its place among the suite's turns,
// then the writer's suite's, one per member.
const COMPACT_TURNS = [
  ...example.probe.map((suite) => {
    const turns = suite.steps.filter((step) => step.type !== "model");
    const at = turns.findIndex((turn) => turn.type === "compact");

    return `${suite.name} compact turn ${at + 1}`;
  }),
  ...SUITE_TRAJECTORIES.map((entry) => `writer ${entry.name} compact turn`),
];

let binary: Binary;
let exactBuilt: Promise<Profile> | undefined;

function input(plugin: Harness): BuildInput {
  return { plugin, binary, fence: "auto", notice: () => {}, env: process.env };
}

// The one build of the unmodified example, started by the first test that reads it and shared with the rest: the
// exact profile itself, and the control beside a refused derive and a failed fill.
function exactBuild(): Promise<Profile> {
  exactBuilt ??= buildProfile(input(example));

  return exactBuilt;
}

// The example's writer with the members it was asked for logged by name, refusing the one given the way a
// plug-in refuses by path what its store cannot carry.
function loggedWriter(refused?: SuiteTrajectory): {
  plugin: Harness;
  asked: (string | undefined)[];
} {
  const asked: (string | undefined)[] = [];
  const plugin: Harness = {
    ...example,
    session: {
      ...example.session,
      write: async (document, profile, target) => {
        asked.push(SUITE_NAMES.get(document.trajectory));
        if (document.trajectory === refused?.trajectory) throw new Error(REFUSAL);

        return example.session.write(document, profile, target);
      },
    },
  };

  return { plugin, asked };
}

// The example's derive refusing every compaction by name, the way a plug-in refuses a turn its rules cannot derive.
function refusingDerive(): Harness {
  return {
    ...example,
    deriveRequest: (document, profile, turn, placement, slots) => {
      if (turn.type === "compact") throw new Error(DERIVE_REFUSAL);

      return example.deriveRequest(document, profile, turn, placement, slots);
    },
  };
}

// The example with a renderer that stops answering once a derive has run, so the next turn's fill of the profile
// (whose request body marks `{model}`) fails before the derive is asked. The exact build is its control: until the
// flip this renderer answers as the example's default one does, and the derive forwards unchanged.
function failingFill(): Harness {
  let derived = false;

  return {
    ...example,
    slotSite: (_name, value) => (derived ? undefined : { before: "", text: value }),
    deriveRequest: (document, profile, turn, placement, slots) => {
      derived = true;

      return example.deriveRequest(document, profile, turn, placement, slots);
    },
  };
}

beforeAll(async () => {
  const found = await example.launch.binary();
  if (found === undefined) throw new Error("the example binary is not installed");
  binary = found;
});

test.concurrent(
  "the example builds exact: the live prompt, tools, compaction prompt, and marked request bodies",
  async () => {
    const profile = await exactBuild();

    expect(profile.derived_exact).toBe(true);
    expect(profile.harness).toEqual({ name: "example", version: binary.version });
    expect(profile.prompt).toEqual({ text: EXAMPLE_PROMPT, slots: [], unstable: [] });
    expect(profile.tools).toEqual(EXAMPLE_TOOLS);
    expect(profile.wrapping.compaction_prompt).toBe(EXAMPLE_COMPACTION_PROMPT);
    expect(profile.request.turn).toMatchObject({ model: "{model}", system: EXAMPLE_PROMPT });
    expect(profile.request.compact).toMatchObject({ model: "{model}" });
    expect(["bwrap", "unshare", "container", "none"]).toContain(profile.fence);
    expect(profile.probe_digest).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(profile.gaps.open).toEqual([]);
    expect(profile.gaps.unstable).toEqual([]);
  },
  BUILD_CAP,
);

test.concurrent(
  "a derive that disagrees with the live request turns derived off, naming the wire key",
  async () => {
    const wrong: Harness = {
      ...example,
      deriveRequest: (document, profile, turn, placement, slots) => ({
        ...example.deriveRequest(document, profile, turn, placement, slots),
        params: { max_tokens: 1 },
      }),
    };

    const profile = await buildProfile(input(wrong));

    expect(profile.derived_exact).toBe(false);
    expect([...new Set(profile.gaps.open.map((gap) => gap.kind))]).toEqual(["max_tokens"]);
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

test.concurrent(
  "a plug-in whose declared dialect is not the one the recorder saw is refused by name",
  async () => {
    const mislabeled: Harness = { ...example, dialect: "openai-chat" };

    await expect(buildProfile(input(mislabeled))).rejects.toThrow(
      "the recorder saw anthropic calls from example, whose plug-in declares openai-chat",
    );
  },
  BUILD_CAP,
);

test.concurrent.each([
  {
    case: "a writer that refuses one suite member by path is that member's one open gap, naming the path, and the members after it still run",
    refused: LONG,
    exact: false,
    open: [{ kind: "writer", note: `writer long: ${REFUSAL}` }],
  },
  {
    case: "the same logged writer with no refusal builds exact and is asked for every member: the control for the refusal",
    refused: undefined,
    exact: true,
    open: [],
  },
])(
  "$case",
  async ({ refused, exact, open }) => {
    const { plugin, asked } = loggedWriter(refused);

    const profile = await buildProfile(input(plugin));

    expect(profile.derived_exact).toBe(exact);
    expect(profile.gaps.open).toEqual(open);
    expect(asked).toEqual(SUITE_TRAJECTORIES.map((entry) => entry.name));
  },
  BUILD_CAP,
);

test.concurrent(
  "a profile that cannot be filled fails the build with the fill's own error, never as a derive gap; the exact build, whose renderer answers, is the control",
  async () => {
    await expect(buildProfile(input(failingFill()))).rejects.toThrow(
      "the prompt marks the model slot, which this harness never prints",
    );

    const profile = await exactBuild();

    expect(profile.derived_exact).toBe(true);
  },
  BUILD_CAP,
);

test.concurrent.each([
  {
    case: "a derive that refuses a turn by name is that turn's open gap, one per compact turn derived, and the build runs on",
    build: () => buildProfile(input(refusingDerive())),
    exact: false,
    open: COMPACT_TURNS.map((label) => ({ kind: "derive", note: `${label}: ${DERIVE_REFUSAL}` })),
  },
  {
    case: "the example's own derive builds exact with no gap: the control for the refusal, read off the exact build",
    build: exactBuild,
    exact: true,
    open: [],
  },
])(
  "$case",
  async ({ build, exact, open }) => {
    const profile = await build();

    expect(profile.derived_exact).toBe(exact);
    expect([...profile.gaps.open]).toEqual([...open]);
  },
  BUILD_CAP,
);

// A plug-in whose one grammar is a clock: the token around a span is the run of digits and colons holding it.
test("the places two texts disagree come back as the tokens the plug-in owns, one token once; the example owns none and refuses quoting both runs", () => {
  const first = "at 10:00:07 the run began at 10:00:07";
  const second = "at 10:00:12 the run began at 10:00:59";
  const pairs = [
    { first: { start: 9, end: 11 }, second: { start: 9, end: 11 } },
    { first: { start: 6, end: 11 }, second: { start: 6, end: 11 } },
    { first: { start: 35, end: 37 }, second: { start: 35, end: 37 } },
  ];

  expect(namedSpans(clockNaming, first, second, pairs)).toEqual([
    { start: 3, end: 11, kind: "stamp" },
    { start: 29, end: 37, kind: "stamp" },
  ]);
  expect(() => namedSpans(example, first, second, pairs)).toThrow(
    'the text varied between two runs: "07" became "12", which no rule names',
  );
});

test("two runs' message parts carry the token the plug-in owns around what varied, in the first live text's offsets; a path and a brace word are no variation, two slots at one place open to the whole value; equal and non-text parts carry none", () => {
  const request = (text: string): Request => ({
    harness: { name: "example", version: "1.0.0" },
    model: "probe-model",
    messages: [
      { role: "user", parts: [{ type: "text", text: "Say hello." }] },
      {
        role: "user",
        parts: [
          { type: "tool_result", call_id: "call_1", parts: [{ type: "text", text }] },
          { type: "text", text },
        ],
      },
    ],
    params: {},
  });

  const run = (text: string, workspace: string): { request: Request; values: SlotValues } => ({
    request: request(text),
    values: { cwd: workspace },
  });
  const one = "/tmp/verbatim-sandbox-a1/workspace";
  const two = "/tmp/verbatim-sandbox-b22/workspace";
  const first = `Working in ${one}. The current local time is 10:00:07.`;
  const clock = { start: first.indexOf("10:00:07"), end: first.indexOf("10:00:07") + 8 };

  expect(
    variedParts(
      clockNaming,
      run(first, one),
      run(`Working in ${two}. The current local time is 10:00:12.`, two),
    ),
  ).toEqual([{ message: 1, part: 1, unstable: [clock], named: [{ ...clock, kind: "stamp" }] }]);
  expect(
    variedParts(clockNaming, run(`Working in ${one}.`, one), run(`Working in ${two}.`, two)),
  ).toEqual([]);
  expect(variedParts(clockNaming, run("same", one), run("same", two))).toEqual([]);

  const asIs = {
    unstableSpan: ({ first, second }: Variation): NamedSpan => ({
      ...first.span,
      kind: `second at ${second.span.start}-${second.span.end}`,
    }),
  };

  expect(
    variedParts(asIs, run("id-abc /tmp/run1 end", "/tmp/run1"), {
      request: request("id-abc /tmp/run22 end"),
      values: { home: "/tmp/run22" },
    }),
  ).toEqual([
    {
      message: 1,
      part: 1,
      unstable: [{ start: 7, end: 16 }],
      named: [{ start: 7, end: 16, kind: "second at 7-17" }],
    },
  ]);

  const spelled = "Fill {cwd} yourself. The current local time is 10:00:07.";
  const at = spelled.indexOf("10:00:07");

  expect(
    variedParts(
      clockNaming,
      run(spelled, one),
      run("Fill {cwd} yourself. The current local time is 10:00:12.", two),
    ),
  ).toEqual([
    {
      message: 1,
      part: 1,
      unstable: [{ start: at, end: at + 8 }],
      named: [{ start: at, end: at + 8, kind: "stamp" }],
    },
  ]);
});
