// The vendor's page shapes and the binary's report grammar are external facts nothing in the repository enforces:
// a renamed index heading, a type word read off the wrong node, a variable row taken from outside its section, a
// report line read under the wrong heading, or a report turn that kept the output pair or dropped the run's stderr
// would each change what the build measures with no test naming it. Every page and report here is hand-authored
// in the vendor's shape, its keys and variables invented.
import { expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { turnArgs } from "../../../../src/harnesses/claude-code/launch/launch.ts";
import { settings } from "../../../../src/harnesses/claude-code/launch/settings.ts";
import type { PageCandidate } from "../../../../src/profile/settings/measure/schema.ts";
import { pointerOf } from "../../../../src/profile/settings/read/records.ts";
import { CHILD_CAP } from "../../../helpers/host/constants.ts";
import { withScratch } from "../harness/fixtures.ts";

// The report turn runs a stub binary as a child.
setDefaultTimeout(CHILD_CAP);

const SCHEMA_URL = "https://www.schemastore.org/claude-code-settings.json";
const REFERENCE_URL = "https://code.claude.com/docs/en/settings-reference.md";
const VARIABLES_URL = "https://code.claude.com/docs/en/env-vars.md";
const SESSION_ID = "44444444-4444-4444-8444-444444444444";
const FILE = "/home/user/.claude/settings.json";

// A settings schema of an invented harness: one `$ref` into its definitions.
const SCHEMA = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  type: "object",
  properties: {
    replyLength: { $ref: "#/$defs/length" },
    verbose: { type: "boolean" },
  },
  $defs: { length: { type: "string", enum: ["short", "long"] } },
};
const SCHEMA_TEXT = JSON.stringify(SCHEMA);

// The reference page in the vendor's shape: an index table, then a section per key with its labelled items; one
// index key has no section, one section has no index row, one row names no key.
const REFERENCE = [
  "# Settings reference",
  "",
  "Every key the files take.",
  "",
  "## Settings index",
  "",
  "| Setting | Scope | Description |",
  "| --- | --- | --- |",
  "| [`effortCap`](#effortcap) | user | The effort cap. |",
  "| [`model`](#model) | user | The model. |",
  "| [`review.mode`](#reviewmode) | project | How a review runs. |",
  "| [`review.scope`](#reviewscope) | project | What a review covers. |",
  "| `historyDays` | user | Days of history kept. |",
  "| Managed settings | - | A row naming no key. |",
  "",
  "## Details",
  "",
  "### `effortCap`",
  "",
  "The cap on effort.",
  "",
  '- **Type**: string, one of `"low"`, `"medium"`, or `"high"`. A `"high"` value sets no cap',
  '- **Default**: `"high"`',
  "- **Scope**: user, project",
  "",
  "### `model`",
  "",
  '- **Type**: string, one of the aliases `"fable"`, `"opus"`, or `"sonnet"`, which resolve to the current default, or a full model ID such as `"claude-opus-5-5"`',
  "",
  "### `review.mode`",
  "",
  "- **Type:** Boolean",
  "- **Default:** `false`",
  "",
  "### `review.scope`",
  "",
  "- **Type**: string, one of:",
  '  - `"repo"`: the whole repository',
  '  - `"diff"`: the changed files alone, as `git diff` lists them',
  '- **Default**: `"repo"`',
  "",
  "### `review.extra`",
  "",
  "- **Type**: integer",
  "- **Default**: none",
  "",
].join("\n");

// The variables page in the vendor's shape: tables under the variables heading grouped by a deeper heading, one
// row naming no variable, and a table under another section; a description's code spans are the values it names.
const VARIABLES = [
  "# Environment variables",
  "",
  "## Variables",
  "",
  "### Switches",
  "",
  "| Variable | Purpose |",
  "| --- | --- |",
  "| `EXAMPLE_QUIET` | Set to `1` to silence the run, `0` to keep it talking (`1` wins over the file). |",
  "| `EXAMPLE_EDITOR` | The editor the run opens, like `example-editor`. |",
  "| `EXAMPLE_RETRIES` | How often a failed post is tried again on `529` errors; set to `0` to disable. Defaults to `3`. |",
  "| `EXAMPLE_PROBE` | Set to `1` to skip the probe a `400` or `422` answer leads to. |",
  "| `EXAMPLE_MEMORY_LIMIT` | Caps the memory a tool command may use, in plain digits. Set `0` or `off` to turn the cap off. |",
  "| `EXAMPLE_CACHE_TTL_MS` | How long a fetched page stays cached, in milliseconds. The default is `900000`, which is 15 minutes. |",
  "| See also | The [settings page](settings-reference.md). |",
  "",
  "## Precedence",
  "",
  "| Variable | Purpose |",
  "| --- | --- |",
  "| `EXAMPLE_OUTSIDE` | A row outside the variables section. |",
  "",
].join("\n");

const TEXTS: Readonly<Record<string, string>> = {
  [SCHEMA_URL]: SCHEMA_TEXT,
  [REFERENCE_URL]: REFERENCE,
  [VARIABLES_URL]: VARIABLES,
};

// The candidates the two pages give, in page order.
const PAGES: PageCandidate[] = [
  {
    pointer: pointerOf("/effortCap"),
    schema: { type: "string", enum: ["low", "medium", "high"], default: "high" },
  },
  {
    pointer: pointerOf("/model"),
    schema: { type: "string", examples: ["fable", "opus", "sonnet", "claude-opus-5-5"] },
  },
  { pointer: pointerOf("/review/mode"), schema: { type: "boolean", default: false } },
  {
    pointer: pointerOf("/review/scope"),
    schema: { type: "string", enum: ["repo", "diff"], default: "repo" },
  },
  { pointer: pointerOf("/historyDays"), schema: {} },
  { pointer: pointerOf("/env/EXAMPLE_QUIET"), schema: { type: "string", examples: ["1", "0"] } },
  { pointer: pointerOf("/env/EXAMPLE_EDITOR"), schema: { type: "string" } },
  // A number the page says is set is a value; a status code in prose is not.
  { pointer: pointerOf("/env/EXAMPLE_RETRIES"), schema: { type: "string", examples: ["0", "3"] } },
  { pointer: pointerOf("/env/EXAMPLE_PROBE"), schema: { type: "string", examples: ["1"] } },
  // A value the page says is set, and a default it states, are values too.
  {
    pointer: pointerOf("/env/EXAMPLE_MEMORY_LIMIT"),
    schema: { type: "string", examples: ["0", "off"] },
  },
  {
    pointer: pointerOf("/env/EXAMPLE_CACHE_TTL_MS"),
    schema: { type: "string", examples: ["900000"] },
  },
];

// A two-block report around other lines, a whole-file entry among the keyed ones, and an indented line after a
// blank one, which closed the block.
const STDERR = [
  "Loading settings...",
  "These settings did not load:",
  `  ${FILE} (historyDays): must be a number`,
  `  ${FILE} (review.mode): must be a boolean`,
  `  ${FILE}: not a JSON object`,
  "Resuming the session.",
  "These settings entries were skipped:",
  `  ${FILE} (review.deny): unknown value`,
  "",
  "  an indented line after the blank, outside every block",
  "Done.",
].join("\n");

// A stub in the binary's place: its settings report on stderr, its reply on stdout, exit 0.
const STUB = [
  "#!/bin/sh",
  `printf 'These settings did not load:\\n  %s (historyDays): must be a number\\n' "${FILE}" >&2`,
  'echo "the reply"',
  "",
].join("\n");

// A stub that exits on the file, its words on stderr and nothing on stdout.
const EXIT_WORDS = 'historyDays must be a positive integer; got "x"';
const EXITING_STUB = ["#!/bin/sh", `echo '${EXIT_WORDS}' >&2`, "exit 1", ""].join("\n");

function digest(text: string): string {
  return `sha256:${createHash("sha256").update(text).digest("hex")}`;
}

// A fetch serving the three texts by URL, `over` replacing a text; the URLs asked go to `asked` in order.
function serving(asked: string[], over: Readonly<Record<string, string>> = {}) {
  return async (url: string): Promise<string> => {
    asked.push(url);
    const text = over[url] ?? TEXTS[url];
    if (text === undefined) throw new Error(`no text at ${url}`);

    return text;
  };
}

test(
  "published fetches the schema and the two pages in order and digests each as fetched, resolves the schema's " +
    "$ref, and reads the index keys, linked or bare, with their sections' type (in the page's case), enum (the " +
    "lead's own sentence, or the nested list's first spans; an open lead's words as examples) and default, then the " +
    "variables with their descriptions' values as examples, in page " +
    "order: a key without a " +
    "section is bare, and a section without an index row, a row naming no key, and a table outside the variables " +
    "section give none",
  async () => {
    const asked: string[] = [];
    const before = Date.now();
    const result = await settings.published(serving(asked));
    const after = Date.now();

    expect(asked).toEqual([SCHEMA_URL, REFERENCE_URL, VARIABLES_URL]);
    expect(result).toEqual({
      sources: [
        {
          kind: "schema",
          url: SCHEMA_URL,
          digest: digest(SCHEMA_TEXT),
          fetched_at: expect.any(String),
        },
        {
          kind: "page",
          url: REFERENCE_URL,
          digest: digest(REFERENCE),
          fetched_at: expect.any(String),
        },
        {
          kind: "page",
          url: VARIABLES_URL,
          digest: digest(VARIABLES),
          fetched_at: expect.any(String),
        },
      ],
      schema: {
        $schema: SCHEMA.$schema,
        type: "object",
        properties: {
          replyLength: { type: "string", enum: ["short", "long"] },
          verbose: { type: "boolean" },
        },
        $defs: { length: { type: "string", enum: ["short", "long"] } },
      },
      pages: PAGES,
    });
    for (const { fetched_at } of result.sources) {
      const at = Date.parse(fetched_at);
      expect(new Date(at).toISOString()).toBe(fetched_at);
      expect(at).toBeGreaterThanOrEqual(before);
      expect(at).toBeLessThanOrEqual(after);
    }
  },
);

test.each([
  [
    "the schema text is no JSON object",
    { [SCHEMA_URL]: "[]" },
    `the text at ${SCHEMA_URL} is no JSON object`,
  ],
  [
    "the reference page lost its index heading",
    { [REFERENCE_URL]: REFERENCE.replace("## Settings index", "## Index") },
    `the page at ${REFERENCE_URL} has no ## Settings index section`,
  ],
  [
    "the index section holds no table",
    { [REFERENCE_URL]: "## Settings index\n\nA paragraph in the table's place.\n\n## Details\n" },
    `the page at ${REFERENCE_URL} has no table under ## Settings index`,
  ],
  [
    "the variables page lost its heading",
    { [VARIABLES_URL]: VARIABLES.replace("## Variables", "## Settings") },
    `the page at ${VARIABLES_URL} has no ## Variables section`,
  ],
  [
    "the index table names no key in a code span",
    {
      [REFERENCE_URL]:
        "## Settings index\n\n| Key | Type |\n| --- | --- |\n| plain | x |\n\n## Details\n",
    },
    `the page at ${REFERENCE_URL} has a ## Settings index table no row of which opens with a key in a code span`,
  ],
  [
    "the variables tables name no variable in a code span",
    { [VARIABLES_URL]: "## Variables\n\n| Variable | Purpose |\n| --- | --- |\n| plain | x |\n" },
    `the page at ${VARIABLES_URL} has ## Variables tables no row of which opens with a variable in a code span`,
  ],
])(
  "published refuses by URL when %s: a vendor source off its shape would otherwise name no key with no word",
  async (_case, over, message) => {
    await expect(settings.published(serving([], over))).rejects.toThrow(message);
  },
);

test("rejections reads one entry per indented line under each heading, the file's own line among them, a blank or unindented line closing the block; an empty stderr or one with no heading reads none", () => {
  expect(settings.rejections(STDERR)).toEqual([
    {
      kind: "rejected",
      report: `${FILE} (historyDays): must be a number`,
    },
    {
      kind: "rejected",
      report: `${FILE} (review.mode): must be a boolean`,
    },
    { kind: "rejected", report: `${FILE}: not a JSON object` },
    { kind: "skipped", report: `${FILE} (review.deny): unknown value` },
  ]);
  expect(settings.rejections("")).toEqual([]);
  expect(settings.rejections("Loading settings...\n  indented, under no heading\n")).toEqual([]);
});

test("a report turn is the resume turn without the output pair, so the binary prints text and its settings report reaches stderr, and report writes the run's stderr on, which the collected spawn would otherwise keep", async () => {
  await withScratch(async (dir) => {
    const workspace = join(dir, "work");
    mkdirSync(workspace);
    const turn = { home: join(dir, "home"), workspace, sessionId: SESSION_ID, text: "hello" };
    const json = await turnArgs(turn, {}, "json");
    const text = await turnArgs(turn, {}, "text");
    const pair = json.indexOf("--output-format");
    expect(json.slice(pair, pair + 2)).toEqual(["--output-format", "json"]);
    expect(text).toEqual([...json.slice(0, pair), ...json.slice(pair + 2)]);

    const stub = join(dir, "stub-harness");
    writeFileSync(stub, STUB);
    chmodSync(stub, 0o755);
    const chunks: string[] = [];
    const write = spyOn(process.stderr, "write").mockImplementation((chunk) => {
      chunks.push(String(chunk));
      return true;
    });
    try {
      await settings.report({
        ...turn,
        userHome: join(dir, "user-home"),
        binary: { path: stub, version: "0.0.0" },
      });
    } finally {
      write.mockRestore();
    }

    const written = chunks.join("");
    expect(written).toBe(
      `These settings did not load:\n  ${FILE} (historyDays): must be a number\n`,
    );
    expect(settings.rejections(written)).toEqual([
      {
        kind: "rejected",
        report: `${FILE} (historyDays): must be a number`,
      },
    ]);

    // A binary that exits on the file: the report rejects with the binary's words alone, no session id among them.
    const exiting = join(dir, "exiting-harness");
    writeFileSync(exiting, EXITING_STUB);
    chmodSync(exiting, 0o755);
    const failure = await settings
      .report({
        ...turn,
        userHome: join(dir, "user-home"),
        binary: { path: exiting, version: "0.0.0" },
      })
      .then(
        () => undefined,
        (error: unknown) => error,
      );
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toBe(EXIT_WORDS);
  });
});
