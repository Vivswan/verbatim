// The build is where a profile's every field comes from: a prompt or tool list captured from the wrong call, a
// derive that disagrees with the live request still marked exact, a dialect mismatch passed over, or a live
// request body stored without its slot markers would each hand every conversion a wrong profile with nothing
// else to notice.
import { beforeAll, expect, test } from "bun:test";
import { harness as example } from "../../src/harnesses/example/harness.ts";
import {
  EXAMPLE_COMPACTION_PROMPT,
  EXAMPLE_PROMPT,
  EXAMPLE_TOOLS,
} from "../../src/harnesses/example/records.ts";
import type { Binary, Harness } from "../../src/harnesses/records.ts";
import { type BuildInput, buildProfile } from "../../src/profile/build.ts";

let binary: Binary;

function input(plugin: Harness): BuildInput {
  return { plugin, binary, fence: "auto", notice: () => {}, env: process.env };
}

beforeAll(async () => {
  const found = await example.launch.binary();
  if (found === undefined) throw new Error("the example binary is not installed");
  binary = found;
});

test("the example builds exact: the live prompt, tools, compaction prompt, and marked request bodies", async () => {
  const profile = await buildProfile(input(example));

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
}, 30_000);

test("a derive that disagrees with the live request turns derived off, naming the wire key", async () => {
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
}, 30_000);

test("an exemplar kind named like an Object.prototype member is kept", async () => {
  const kinds = JSON.parse(
    '{"__proto__": {"a": 1}, "toString": {"b": 2}, "user": {"c": 3}}',
  ) as Record<string, Record<string, number>>;
  const spelled: Harness = {
    ...example,
    session: { ...example.session, exemplars: async () => kinds },
  };

  const profile = await buildProfile(input(spelled));

  expect(Object.keys(profile.exemplars).sort()).toEqual(["__proto__", "toString", "user"]);
}, 30_000);

test("a plug-in whose declared dialect is not the one the recorder saw is refused by name", async () => {
  const mislabeled: Harness = { ...example, dialect: "openai-chat" };

  await expect(buildProfile(input(mislabeled))).rejects.toThrow(
    "the recorder saw anthropic calls from example, whose plug-in declares openai-chat",
  );
}, 30_000);
