// The gate once took any JSON object on stdout for a printed request, `{}` included; the reader now asks for the
// neutral shape's required fields, and these are its controls: the shape comes back as the object, and what is
// not it comes back as nothing.
//
// The check's verdict is proved on the example, since no real harness runs here: after-compaction is the one member
// whose field the example's store refuses, fresh the control with nothing refused, and a prompt planted into a copy
// of the stored profile the mismatch control, which the exact and the inexact reading must judge apart.
import { expect, test } from "bun:test";
import { join } from "node:path";
import { printHarnessRef, profileShow, resolveHarness, to } from "../../../src/api/index.ts";
import { cacheRoot } from "../../../src/profile/store/records.ts";
import { writeProfile } from "../../../src/profile/store/store.ts";
import { verbatimWith } from "../../cli/app/run.ts";
import { BUILD_CAP } from "../../helpers/profile/constants.ts";
import { builtExample } from "../../helpers/profile/example.ts";
import { checkVerdict, neutralRequest, undroppedSuite } from "./request.ts";

// The one field of the after-compaction member the example's store has no place for.
const COMPACTION_COUNT = "steps[7].compaction.tokens_before";

// A printed request in the neutral shape, its required fields alone.
const NEUTRAL = {
  harness: { name: "example", version: "1.0.0" },
  model: "example-model",
  params: { max_tokens: 1024 },
};

test.each([
  ["the neutral shape", JSON.stringify(NEUTRAL), true],
  [
    "the neutral shape with its lists",
    JSON.stringify({ ...NEUTRAL, system: [], messages: [] }),
    true,
  ],
  ["an empty object", "{}", false],
  [
    "a wire body, which names no harness and no params",
    '{"model":"m","max_tokens":1,"messages":[]}',
    false,
  ],
  [
    "a request whose harness names no version",
    JSON.stringify({ ...NEUTRAL, harness: { name: "example" } }),
    false,
  ],
  [
    "a request whose harness names no name",
    JSON.stringify({ ...NEUTRAL, harness: { version: "1.0.0" } }),
    false,
  ],
  ["a request without a model", JSON.stringify({ ...NEUTRAL, model: undefined }), false],
  ["a request without params", JSON.stringify({ ...NEUTRAL, params: undefined }), false],
  ["a request whose model is no string", JSON.stringify({ ...NEUTRAL, model: null }), false],
  ["a request whose params are a list", JSON.stringify({ ...NEUTRAL, params: [] }), false],
  ["a list", "[]", false],
  ["text that is no JSON", "verbatim request: refused", false],
])("%s: %p", (_name, text, printed) => {
  expect(neutralRequest(text)).toEqual(printed ? JSON.parse(text) : undefined);
});

test(
  "on the example: --check on after-compaction as given lists the count to dropped, no remainder; fresh drops nothing, a suite of such members gets the one line; a listing to did not make, or a planted prompt under an exact profile, fails",
  async () => {
    await using fx = await builtExample();
    const harness = await resolveHarness({ harness: { name: "example" } });
    const ref = printHarnessRef(harness);
    const droppedBy = async (name: string) => {
      const written = await to({
        harness,
        atif: fx.atif(name),
        home: join(fx.work, "home", name),
        dropUnsupported: true,
      });

      return written.dropped.map((field) => field.path);
    };
    const check = (name: string, env: Readonly<Record<string, string>> = {}) =>
      verbatimWith(
        env,
        "request",
        ref,
        "--atif",
        fx.atif(name),
        "--turn",
        "Next.",
        "--drop-unsupported",
        "--check",
      );

    const compaction = await droppedBy("after-compaction");
    const fresh = await droppedBy("fresh");
    const checked = await check("after-compaction");
    expect(checkVerdict("after-compaction --turn", compaction, checked, true)).toEqual({
      label: "request --check after-compaction --turn, dropping the 1 fields to named",
      ok: true,
      detail: COMPACTION_COUNT,
    });
    expect(checkVerdict("fresh --turn", fresh, await check("fresh"), true)).toEqual({
      label: "request --check fresh --turn",
      ok: true,
    });
    expect(undroppedSuite([fresh])).toEqual([
      {
        label:
          "request --drop-unsupported: to dropped nothing of any member, so no member exercises the drop on the way in",
        ok: true,
      },
    ]);
    expect(undroppedSuite([fresh, compaction])).toEqual([]);

    expect(checkVerdict("after-compaction --turn", [], checked, true)).toEqual({
      label: "request --check after-compaction --turn",
      ok: false,
      detail: `request dropped ${COMPACTION_COUNT}; to dropped nothing`,
    });

    const cache = join(fx.work, "cache");
    const stored = await profileShow({ harness });
    await writeProfile(cacheRoot({ XDG_CACHE_HOME: cache }), {
      ...stored,
      prompt: { ...stored.prompt, text: `${stored.prompt.text} Be brief.` },
    });
    const planted = await check("after-compaction", { XDG_CACHE_HOME: cache });
    const exact = checkVerdict("after-compaction --turn", compaction, planted, true);
    const inexact = checkVerdict("after-compaction --turn", compaction, planted, false);

    expect(exact).toMatchObject({
      label: "request --check after-compaction --turn, dropping the 1 fields to named",
      ok: false,
    });
    expect(exact.detail).toStartWith("the profile is exact, yet derived and live differ:\n");
    expect(exact.detail).toContain("Be brief.");
    expect(inexact).toMatchObject({
      label:
        "request --check after-compaction --turn, dropping the 1 fields to named: a remainder, the profile being inexact",
      ok: true,
    });
    expect(inexact.detail).toStartWith(`${COMPACTION_COUNT}\n\n`);
    expect(inexact.detail).toContain("Be brief.");
  },
  BUILD_CAP,
);
