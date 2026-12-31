// `profile show` is the one window into a stored profile: a section left out, a slot list or gap list not shown,
// or a reference resolved to the wrong version would each hide what a conversion is about to use.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renderProfile } from "../../../src/cli/commands/profile-show.ts";
import { HARNESSES } from "../../../src/harnesses/contract/registry.ts";
import { EXAMPLE_HEAD } from "../../../src/harnesses/example/harness/records.ts";
import { cacheRoot } from "../../../src/profile/store/records.ts";
import { writeProfile } from "../../../src/profile/store/store.ts";
import { scaled } from "../../helpers/host/constants.ts";
import { EXAMPLE_FIELDS, exampleProfile } from "../../helpers/profile/example.ts";
import { verbatimWith } from "../app/run.ts";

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

let cache: string;

beforeEach(async () => {
  cache = await mkdtemp(join(tmpdir(), "verbatim-show-"));
});

afterEach(async () => {
  await rm(cache, { recursive: true, force: true });
});

test("every section carries its data: header, prompt with slots, the two leaf lists, tools, wrapping, request, exemplars, gaps", () => {
  const settled = { kind: "atif-fields", note: "writer fresh: steps[1].stop_reason" };
  const row = { kind: "uuid", where: "prompt", span: { start: 8, end: 44 }, excerpt: "an id" };
  const leaves = {
    unstable_leaves: ["body.metadata.user_id", "body.input[*].id"],
    owned_leaves: ["body.metadata.user_id"],
  };
  // A turn request with a query, two headers, and a body of four keys: the line counts the body's keys apart from
  // the head.
  const turn = {
    query: "beta=true",
    headers: EXAMPLE_HEAD.headers,
    body: { ...EXAMPLE_FIELDS.request.turn.body, max_tokens: 1024 },
  };
  const request = { turn, compact: null };
  const text = renderProfile(exampleProfile({ ...leaves, request }, ["system"], [settled], [row]));
  const section = (name: string): string => text.split(`\n${name}`)[1]?.split("\n\n")[0] ?? "";

  expect(text).toStartWith("example@1.0.0\n");
  expect(text).toMatch(/derived_exact\s+false/);
  expect(section("prompt")).toContain("slots: cwd, model");
  expect(section("prompt")).toContain("You are example, working in {cwd}.\nModel: {model}.");
  expect(section("unstable_leaves")).toBe(" (2)\n  body.metadata.user_id\n  body.input[*].id");
  expect(section("owned_leaves")).toBe(" (1)\n  body.metadata.user_id");
  expect(section("tools")).toMatch(/read_file\s+Read a file\./);
  expect(section("wrapping")).toContain('"Summarize the conversation so far."');
  expect(section("request")).toMatch(/turn\s+4 body keys, 2 headers, query beta=true/);
  expect(section("request")).toMatch(/compact\s+none/);
  expect(section("exemplars")).toMatch(/kinds\s+user/);
  expect(section("gaps")).toMatch(/open\s+system: system differs/);
  expect(section("gaps")).toMatch(/unstable\s+uuid: prompt\[8:44\] "an id"/);
  expect(section("gaps")).toMatch(/settled\s+atif-fields: writer fresh: steps\[1\]\.stop_reason/);
});

test.each(REFUSALS)("%s is refused with exit 2", async (_name, args, stderr) => {
  const outcome = await verbatimWith({ XDG_CACHE_HOME: cache }, "profile", "show", ...args);

  expect(outcome.code).toBe(2);
  expect(outcome.stdout).toBe("");
  expect(outcome.stderr).toMatch(stderr);
});

test.each(HARNESSES.map((plugin) => plugin.name))(
  "%s@<version> prints the stored profile, and a version with none names the prefetch command",
  async (name) => {
    const root = cacheRoot({ XDG_CACHE_HOME: cache });
    await writeProfile(root, exampleProfile({ harness: { name, version: "9.9.9" } }));
    await writeProfile(
      root,
      exampleProfile({ harness: { name, version: "9.9.9" }, model: "a-model" }),
    );

    const shown = await verbatimWith({ XDG_CACHE_HOME: cache }, "profile", "show", `${name}@9.9.9`);
    const named = await verbatimWith(
      { XDG_CACHE_HOME: cache },
      "profile",
      "show",
      `${name}@9.9.9`,
      "--model",
      "a-model",
    );
    const missing = await verbatimWith(
      { XDG_CACHE_HOME: cache },
      "profile",
      "show",
      `${name}@9.9.7`,
    );

    expect(shown.code).toBe(0);
    // The label column is as wide as the longest wrapping label, `first_turn.blocks_before`.
    expect(shown.stdout).toStartWith(`${name}@9.9.9\n  model                     probe-model\n`);
    expect(named.code).toBe(0);
    expect(named.stdout).toStartWith(`${name}@9.9.9\n  model                     a-model\n`);
    expect(missing.code).toBe(2);
    expect(missing.stderr).toMatch(
      new RegExp(
        `^verbatim profile show: no profile for ${name}@9\\.9\\.7 under the model probe-model at .*; run \`verbatim prefetch ${name}@9\\.9\\.7 --model probe-model\`\n$`,
      ),
    );
  },
  scaled(20_000),
);
