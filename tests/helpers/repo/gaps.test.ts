// GAPS.md's row grammar as the tier reads it, which nothing else enforces: a kind counts only under its harness's `##`
// heading and in its `###` list, at the top level of its list; a heading of several words or above the harness level
// closes the section before it, a heading below the list level ends the list, a fenced or quoted example and a nested
// bullet are no rows, and a settled row documents no open or unverified kind. A row's nested bullets come back with
// it, each by its text, its opening, and the names its code spans spell in the field grammar, and nothing deeper
// does. A settled atif-fields note is held to the row's refused bullets path by path, as the build spells it: the
// member, then each path once.
import { expect, setDefaultTimeout, test } from "bun:test";
import { type Gap, type Profile, profileOf } from "../../../src/profile/store/records.ts";
import { STORE_CAP } from "../host/constants.ts";
import { EXAMPLE_FIELDS } from "../profile/example.ts";
import { bulletsName, gapKindVerdicts, settledFieldVerdicts } from "./gaps.ts";
import { rowKindsUnder, rowsUnder, SPAN_MARK } from "./gaps_rows.ts";

setDefaultTimeout(STORE_CAP);

const PAGE = [
  "# Gaps",
  "",
  "Every row below starts with its kind in backticks, as in `- \\`kind\\` what the probe saw`.",
  "",
  "## alpha",
  "",
  "### slots",
  "",
  "- `cwd` the working directory the session claims",
  "- `model` the model id",
  "",
  "### unverified",
  "",
  "- `probe` the probe suite has not run",
  "  - `nested` a bullet under a row, never a row of its own",
  "",
  "```text",
  "- `fenced` an example inside a fence, never a row",
  "```",
  "",
  "> - `quoted` an example inside a quote, never a row",
  "",
  "#### Aside",
  "",
  "- `aside` a row under a heading below the list level, in no list",
  "",
  "### settled",
  "",
  "- `compaction` the compact route works",
  "- `atif-fields` the store has no field for these:",
  "  - on a step: `citations`; a stop reason on a person's step",
  "",
  "## Other notes",
  "",
  "### open",
  "",
  "- `stray` a row in a list under a heading of two words",
  "",
  "## beta",
  "",
  "### open",
  "",
  "- `system` derived differs from live",
  "- `atif-fields` the store refuses:",
  "  - the store's own on read back: `step.model.name`, `trajectory.title`",
  '  - on a step: `citations`, `extensions["com.example"]`, and `step.content.text`',
  "  - a bullet with no colon, naming `trajectory.notes`",
  "    - `deeper` a bullet two levels down, which is nothing",
  "  - a backtick the page spells as text, \\`not.a.name\\`, beside `step.title`",
  "",
  "# Appendix",
  "",
  "### open",
  "",
  "- `appendix` a row after a heading above the harness level, in no section",
  "",
].join("\n");

// A bullet's text as the parser hands it over: each code span between the span marks.
function spanned(text: string): string {
  return text.replaceAll("`", SPAN_MARK);
}

// The bullets under an atif-fields row, written as the page writes them and read through the parser, so a code
// span and a backtick the page spells as text are told apart as on the page.
function refusedOf(lines: readonly string[]): string[] {
  const page = [
    "## x",
    "",
    "### settled",
    "",
    "- `atif-fields` the row:",
    ...lines.map((line) => `  - ${line}`),
  ].join("\n");

  return (
    rowsUnder(page, "x")
      ?.get("settled")?.[0]
      ?.bullets.map((bullet) => bullet.text) ?? []
  );
}

// The bullets of a row that say what a store refuses, as the release tier hands them over: keys in code spans,
// a scoped key, refusals said in prose, a possessive opening that is no record's, records dropped whole, a step's
// possessive beside "whole", a bullet about the model's step that names an action's field, clauses saying what is
// carried, an output part's bullet beside the part's, bullets about no record in particular, and a key between
// backticks the page spells as text.
const REFUSED = refusedOf([
  "on a step: `event_ids`, `citations`; a stop reason, an end time, or an error on a person's step; calls off the model's step",
  "on a person's step: `end_time`, `metrics`",
  "on an error: `extensions`; the code and message are carried, and an error lacking either goes whole",
  "on a part: `source.uri`; an audio part goes whole; a digest no blob has, in any step's content, whole; its type and size are carried",
  "on an output part: `source.size_bytes`",
  "on a trajectory: `parent_reason`; every trajectory record but the root, whole",
  "on a step's model: `version`; the agent's `canonical` name",
  "on the agent's model: `provider`",
  "on a step, a `stop_reason` that is not one of the store's finishes (stop, length), and on a compaction, a `trigger` that is not one of its reasons (auto, manual): either would read back changed",
  "whole: a metrics record with no key",
  "`agent_name` goes by its path",
  "on a step `foo` is refused because a compaction has no place for it",
  "on a step: `on a compaction`, `bar`",
  "under verbatim's own namespace: the entry whole on a record the reader never marks (metrics, a model, an error, a compaction, the agent, an environment, any part but the harness's text); " +
    "a key past the reader's own (`record` on a step or an action, `harness` and `record` on the header, `injected` on the harness's text), and a mark given another value, by path",
  "on a step: \\`escaped\\`, a key between backticks the page spells as text",
]);

function settledGap(note: string): Gap {
  return { kind: "atif-fields", note };
}

function alpha(settled: readonly Gap[]): Profile {
  return profileOf(
    { ...EXAMPLE_FIELDS, harness: { name: "alpha", version: "1" } },
    {
      slots: [{ kind: "cwd", note: "the workspace path" }],
      unstable: [],
      open: [{ kind: "model", note: "derived differs from live at model", history: "both" }],
      unverified: [{ kind: "compaction", note: "the compact step produced no model call" }],
      settled,
    },
  );
}

const ALPHA = alpha([
  settledGap("writer fresh: steps[1].stop_reason"),
  { kind: "retained-shape", note: "writer long: a record off the schema" },
]);

test("rows are read per harness and per list; a fence, a quote, a nested bullet, a heading below the list or above the harness, a two-word heading, and a missing section count for nothing", () => {
  expect(rowKindsUnder(PAGE, "alpha")).toEqual(
    new Map([
      ["slots", new Set(["cwd", "model"])],
      ["unverified", new Set(["probe"])],
      ["settled", new Set(["compaction", "atif-fields"])],
    ]),
  );
  expect(rowKindsUnder(PAGE, "beta")).toEqual(
    new Map([["open", new Set(["system", "atif-fields"])]]),
  );
  expect(rowKindsUnder(PAGE, "gamma")).toBeUndefined();
});

test("a row's nested bullets come back with their marked text, their opening up to the colon, and their code-span names in the field grammar; a span outside it, a backtick spelled as text, and a bullet two levels down count for nothing", () => {
  expect(rowsUnder(PAGE, "beta")).toEqual(
    new Map([
      [
        "open",
        [
          { kind: "system", spans: [], bullets: [] },
          {
            kind: "atif-fields",
            spans: [],
            bullets: [
              {
                text: spanned(
                  "the store's own on read back: `step.model.name`, `trajectory.title`",
                ),
                opening: "the store's own on read back:",
                names: ["step.model.name", "trajectory.title"],
              },
              {
                text: spanned(
                  'on a step: `citations`, `extensions["com.example"]`, and `step.content.text`',
                ),
                opening: "on a step:",
                names: ["citations", "step.content.text"],
              },
              {
                text: spanned("a bullet with no colon, naming `trajectory.notes`"),
                opening: "a bullet with no colon, naming `trajectory.notes`",
                names: ["trajectory.notes"],
              },
              {
                text: `a backtick the page spells as text, \`not.a.name\`, beside ${spanned("`step.title`")}`,
                opening: "a backtick the page spells as text, `not.a.name`, beside `step.title`",
                names: ["step.title"],
              },
            ],
          },
        ],
      ],
    ]),
  );
  expect(rowsUnder(PAGE, "gamma")).toBeUndefined();
});

test("a kind passes only with a row in its own list: a slots row covers no open kind, a settled row no unverified one, a settled kind needs its settled row, and a missing section fails outright", () => {
  const verdicts = gapKindVerdicts(ALPHA, PAGE).map((entry) => [entry.label, entry.ok]);
  const missing = gapKindVerdicts({ ...ALPHA, harness: { name: "gamma", version: "1" } }, PAGE).map(
    (entry) => [entry.label, entry.ok],
  );

  expect(verdicts).toEqual([
    ["gaps/alpha.md slots: a row for `cwd`", true],
    ["gaps/alpha.md open: a row for `model`", false],
    ["gaps/alpha.md unverified: a row for `compaction`", false],
    ["gaps/alpha.md settled: a row for `atif-fields`", true],
    ["gaps/alpha.md settled: a row for `retained-shape`", false],
  ]);
  expect(missing).toEqual([["gaps/gamma.md has a ## gamma section", false]]);
});

test("a settled atif-fields note is judged path by path against the refused bullets; the member's verdict names every path they do not, with the words the row would say it in; another settled kind draws none", () => {
  const judged = alpha([
    settledGap(
      "writer fresh: steps[0].end_time, steps[1].stop_reason, steps[1].content[0].source.uri",
    ),
    settledGap(
      'writer long: steps[4].actions[0].error.extensions, trajectories[1], steps[1].content[1], steps[7], steps[1].actions, extensions["com.example, x"]',
    ),
    { kind: "retained-shape", note: "writer long: a record off the schema" },
  ]);

  expect(settledFieldVerdicts(judged, REFUSED)).toEqual([
    { label: "gaps/alpha.md atif-fields: the row lists what settled for fresh", ok: true },
    {
      label: "gaps/alpha.md atif-fields: the row lists what settled for long",
      ok: false,
      detail:
        'the profile settled steps[7], steps[1].actions, extensions["com.example, x"] for long; no refused bullet of the atif-fields row under ## alpha names a step whole, actions, extensions',
    },
  ]);
  expect(() => settledFieldVerdicts(alpha([settledGap("fresh")]), REFUSED)).toThrow(
    'a settled atif-fields note is not the build\'s: "fresh"',
  );
  expect(() => settledFieldVerdicts(alpha([settledGap("writer fresh: ")]), REFUSED)).toThrow(
    'a settled atif-fields note is not the build\'s: "writer fresh: "',
  );
});

test('an opening that says whole covers the record kinds its body names, so "whole: a step ..." lists a step dropped whole', () => {
  expect(
    bulletsName(["whole: a step none of whose parts survive; a model with no name"], "steps[7]"),
  ).toBe(true);
  expect(bulletsName(["whole: a model with no name"], "steps[7]")).toBe(false);
});

test.each([
  ["steps[0].citations", true, "the key in backticks, in the bullet about its record"],
  [
    "steps[1].metrics",
    true,
    "the key in backticks, in a bullet about a person's step, which is a step",
  ],
  ["steps[1].end_time", true, "the same bullet's other key"],
  ["steps[0].error", false, "a key said in prose alone"],
  ["steps[0].agent_name", false, "a key in backticks in a bullet about no record"],
  [
    "steps[1].content[0].source.uri",
    true,
    "the last segment of a scoped key, the record being the part",
  ],
  ["steps[1].content[0].source", false, "a scoped key's parent, named only inside the backticks"],
  ["steps[0].citation", false, "a prefix of a key"],
  ["steps[4].actions[0].error.extensions", true, "a field of an error, in the bullet about errors"],
  ["steps[4].actions[0].error.code", false, "a field the error bullet says is carried"],
  [
    "steps[0].content[0].source.size_bytes",
    false,
    "a part's size, carried; the output part's bullet is not about content",
  ],
  [
    "steps[1].actions[0].output[0].source.size_bytes",
    true,
    "an output part's size, in the bullet about output parts",
  ],
  [
    "steps[1].actions[0].canonical",
    false,
    "a field of an action named only in a bullet about another record",
  ],
  [
    "steps[1].actions[0].error",
    false,
    "a field of an action that the step bullet's error does not cover",
  ],
  ["agent.model", false, "a field of the agent said in prose in a bullet about steps"],
  ["steps[1].model.version", true, "a field of a step's model, in the bullet about it"],
  [
    "agent.model.version",
    false,
    "a field of the agent's model, which the step's model bullet is not about",
  ],
  ["agent.model.provider", true, "a field of the agent's model, in the bullet about it"],
  [
    "steps[1].model.provider",
    false,
    "a field of a step's model, which the agent's model bullet is not about",
  ],
  [
    "steps[1].stop_reason",
    true,
    "the step's clause of a bullet opening two records, which alone names the key",
  ],
  ["steps[7].compaction.trigger", true, "the compaction's clause of a bullet opening two records"],
  ["steps[1].trigger", false, "a key the compaction's clause names, asked of a step"],
  [
    "steps[7].compaction.stop_reason",
    false,
    "a key the step's clause names, asked of a compaction",
  ],
  ["trajectories[1]", true, "a record dropped whole, its kind and whole in one clause"],
  ["steps[1].content[1]", true, "a part dropped whole, said so"],
  [
    "steps[7]",
    false,
    "a step: its field bullets, a step's possessive beside whole, and a whole clause of another kind cover none of it",
  ],
  ["steps[1].actions", false, "a list dropped whole, by its own key alone"],
  ['extensions["com.example"]', false, "a quoted key's holder, by its own key alone"],
  [
    "steps[0].foo",
    true,
    "a key in a clause whose head names the step, the prose after it naming another record",
  ],
  [
    "steps[0].compaction.foo",
    false,
    "the same key, asked of the compaction the prose names after the key",
  ],
  [
    "steps[0].bar",
    true,
    "a key after a backticked phrase that spells an opening, which opens nothing",
  ],
  [
    "steps[0].harness",
    false,
    "a key in a clause whose head, before its first code span, names no step",
  ],
  ["meta.injected", false, "the same clause, asked of the header it names only after the key"],
  ["steps[0].escaped", false, "a key between backticks the page spells as text, which is no span"],
])("%s is named: %p (%s)", (path, named) => {
  expect(bulletsName(REFUSED, path)).toBe(named);
});
