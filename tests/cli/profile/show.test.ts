// `profile show` is the one window into a stored profile: a section left out, a slot list or gap list not shown,
// or a reference resolved to the wrong version would each hide what a conversion is about to use.
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renderProfile } from "../../../src/cli/profile/show.ts";
import { EXAMPLE_HEAD } from "../../../src/harnesses/example/harness/records.ts";
import { cacheRoot } from "../../../src/profile/store/records.ts";
import { writeProfile } from "../../../src/profile/store/store.ts";
import { CLI_CAP, scaled } from "../../helpers/host/constants.ts";
import { EXAMPLE_FIELDS, exampleProfile } from "../../helpers/profile/example.ts";
import { verbatimWith } from "../app/run.ts";

setDefaultTimeout(CLI_CAP);

const REFUSALS: readonly [name: string, args: string[], stderr: RegExp][] = [
  ["no reference", [], /^verbatim profile show: missing required argument 'harness'$/m],
  [
    "two references",
    ["a", "b"],
    /^verbatim profile show: too many arguments for 'show'\. Expected 1 argument but got 2: a, b\.$/m,
  ],
  ["a malformed reference", ["Example@1"], /^verbatim profile show: malformed harness reference/m],
  [
    "an unknown harness",
    ["nope@1.0.0"],
    /^verbatim profile show: unknown harness "nope"; `verbatim harnesses` lists them$/m,
  ],
];

let cache: ReturnType<typeof mkdtempDisposableSync>;

beforeEach(() => {
  cache = mkdtempDisposableSync(join(tmpdir(), "verbatim-show-"));
});

afterEach(() => {
  cache[Symbol.dispose]();
});

test("every section carries its data: header, prompt with slots, the two leaf lists, tools, wrapping, request, exemplars, gaps", () => {
  const settled = { kind: "atif-fields", note: "writer fresh: steps[1].stop_reason" };
  const row = { kind: "uuid", where: "prompt", span: { start: 8, end: 44 }, excerpt: "an id" };
  const leaves = {
    unstable_leaves: ["body.metadata.user_id", "body.input[*].id"],
    owned_leaves: ["body.metadata.user_id"],
    settings: null,
  };
  // A turn request with a query, two headers, and a body of four keys: the line counts the body's keys apart from
  // the head.
  const turn = {
    query: "beta=true",
    headers: EXAMPLE_HEAD.headers,
    body: { ...EXAMPLE_FIELDS.request.turn.body, max_tokens: 1024 },
  };
  // A plug-in member's request renders under its name, the line the turn's is; no process body renders as none.
  const request = { turn, compact: null, members: { echo: turn }, process: null };
  const text = renderProfile(exampleProfile({ ...leaves, request }, ["system"], [settled], [row]));
  const section = (name: string): string => text.split(`\n${name}`)[1]?.split("\n\n")[0] ?? "";

  expect(text).toStartWith("example@1.0.0\n");
  expect(text).toMatch(/probe_digest\s+sha256:[0-9a-f]{64}\n/);
  expect(text).toMatch(/rules_digest\s+sha256:[0-9a-f]{64}\n/);
  expect(text).toMatch(/derived_exact\s+false/);
  expect(section("prompt")).toContain("slots: cwd, model");
  expect(section("prompt")).toContain("You are example, working in {cwd}.\nModel: {model}.");
  expect(section("unstable_leaves")).toBe(" (2)\n  body.metadata.user_id\n  body.input[*].id");
  expect(section("owned_leaves")).toBe(" (1)\n  body.metadata.user_id");
  expect(section("settings")).toMatch(/entries\s+none/);
  expect(section("tools")).toMatch(/read_file\s+Read a file\./);
  expect(section("wrapping")).toContain('"Summarize the conversation so far."');
  expect(section("wrapping")).toContain("\n  first_turn.blocks_before  1 block(s), 28 chars\n");
  expect(section("wrapping")).toContain("\n  first_turn.blocks_after   0 block(s), 0 chars\n");
  expect(section("request")).toMatch(/turn\s+4 body keys, 2 headers, query beta=true/);
  expect(section("request")).toMatch(/compact\s+none/);
  expect(section("request")).toMatch(/members\.echo\s+4 body keys, 2 headers, query beta=true/);
  expect(section("request")).toMatch(/process\s+none/);
  expect(section("exemplars")).toMatch(/kinds\s+user/);
  expect(section("gaps")).toMatch(/open\s+system \(both\): system differs/);
  expect(section("gaps")).toMatch(/unstable\s+uuid: prompt\[8:44\] "an id"/);
  expect(section("gaps")).toMatch(/settled\s+atif-fields: writer fresh: steps\[1\]\.stop_reason/);
});

test.each(REFUSALS)("%s is refused with exit 2", async (_name, args, stderr) => {
  const outcome = await verbatimWith({ XDG_CACHE_HOME: cache.path }, "profile", "show", ...args);

  expect(outcome.code).toBe(2);
  expect(outcome.stdout).toBe("");
  expect(outcome.stderr).toMatch(stderr);
});

// One plug-in's reference, the example's: the command resolves every plug-in's reference the same way.
test(
  "<name>@<version> prints the stored profile, and a version with none names the build command",
  async () => {
    const root = cacheRoot({ XDG_CACHE_HOME: cache.path });
    await writeProfile(root, exampleProfile({ harness: { name: "example", version: "9.9.9" } }));
    await writeProfile(
      root,
      exampleProfile({ harness: { name: "example", version: "9.9.9" }, model: "a-model" }),
    );

    const shown = await verbatimWith(
      { XDG_CACHE_HOME: cache.path },
      "profile",
      "show",
      "example@9.9.9",
    );
    const named = await verbatimWith(
      { XDG_CACHE_HOME: cache.path },
      "profile",
      "show",
      "example@9.9.9",
      "--model",
      "a-model",
    );
    const missing = await verbatimWith(
      { XDG_CACHE_HOME: cache.path },
      "profile",
      "show",
      "example@9.9.7",
    );

    expect(shown.code).toBe(0);
    // The label column is as wide as the longest wrapping label, `first_turn.blocks_before`.
    expect(shown.stdout).toStartWith("example@9.9.9\n  model                     probe-model\n");
    expect(named.code).toBe(0);
    expect(named.stdout).toStartWith("example@9.9.9\n  model                     a-model\n");
    expect(missing.code).toBe(2);
    expect(missing.stderr).toMatch(
      /^verbatim profile show: no profile for example@9\.9\.7 under the model probe-model at .*; run `verbatim profile build example@9\.9\.7 --model probe-model`\n$/,
    );
  },
  scaled(20_000),
);
