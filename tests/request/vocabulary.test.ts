// A request rendered in another provider's shape carries that provider's words alone. Before this, `--as` wrote the
// harness's own dialect's extras into the other body (a Responses item's type, id and status in an Anthropic
// message; an Anthropic cache_control in a chat part), so a reader got a body no provider takes. The pins: per
// ordered pair, a hand-authored source body, the exact target body and the dropped paths; a census of every rendered
// body's keys against the dialect's own table, same-dialect over its fixtures and across every pair, the target's
// parse taking the body back; and an invented key at every site kept same-dialect and listed once across.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { deepStrictEqual } from "node:assert/strict";
import { fieldPath } from "../../src/harnesses/contract/walk/paths.ts";
import { DIALECTS } from "../../src/request/dialects.ts";
import type { DialectName } from "../../src/request/records.ts";
import { translate } from "../../src/request/translate.ts";
import { type JsonObject, losslessJson } from "../../src/shared/json.ts";
import { covered } from "../harnesses/census/record-census.ts";
import { STORE_CAP } from "../helpers/host/constants.ts";
import {
  fixtures,
  HARNESS,
  HEAD,
  invented,
  NAMES,
  PAIRS,
  pairFixture,
  REFUSED,
} from "./fixtures.ts";
import { extraKeysOf, outside, SAME_DIALECT_ONLY } from "./vocabulary.ts";

setDefaultTimeout(STORE_CAP);

// A minimal body per dialect, and the same body carrying every key the same-dialect exemption names.
const CONTROLS: { readonly [N in DialectName]: readonly [JsonObject, JsonObject] } = {
  anthropic: [
    { model: "m", max_tokens: 1, messages: [] },
    { model: "m", max_tokens: 1, messages: [], temperature: 1, top_k: 1, top_p: 1 },
  ],
  "openai-responses": [
    { model: "m", input: [] },
    { model: "m", input: [] },
  ],
  "openai-chat": [
    { model: "m", messages: [] },
    {
      model: "m",
      messages: [
        {
          role: "user",
          content: [{ type: "text", text: "hi", cache_control: { type: "ephemeral" } }],
        },
      ],
    },
  ],
};

// The eleven sites, less the ones a dialect's own render spells as a scalar, which its parse never fills with
// extras: the Responses instructions string holds no system block's, and chat's reasoning_effort holds none of the
// reasoning params'; chat spells no reasoning part at all.
const INVENTED_SITES: { readonly [N in DialectName]: number } = {
  anthropic: 11,
  "openai-responses": 10,
  "openai-chat": 9,
};

describe.each(PAIRS)("%s to %s", (from, to) => {
  const { source, target, dropped } = pairFixture(from, to);

  test("the hand-authored source body renders as the exact target body, the dropped paths as written, and the target parses it back", () => {
    const parsed = DIALECTS[from].parse(source, HARNESS, HEAD);
    const translated = translate(parsed, to);
    const body = DIALECTS[to].render(translated.request);

    expect(translated.request.dialect).toBe(to);
    // The body as the live boundary reads its bytes, so a number render spells in digits meets the target's literal;
    // node's deepStrictEqual tells a literal from a plain object spelled like one, which bun's toEqual does not.
    deepStrictEqual(losslessJson(JSON.stringify(body)), target);
    expect(translated.dropped.map((entry) => entry.path)).toEqual(
      dropped.map((entry) => entry.path),
    );
    expect(() => DIALECTS[to].parse(body, HARNESS, HEAD)).not.toThrow();
    expect(outside(body, to)).toEqual([]);
  });
});

test.each(NAMES)(
  "the %s census control: a planted foreign key, a literal key spelled like a nested path, and the same-dialect-only keys are outside the table until exempted",
  (name) => {
    const [minimal, planted] = CONTROLS[name];
    const exempt = SAME_DIALECT_ONLY[name];

    expect(outside(minimal, name)).toEqual([]);
    expect(outside({ ...minimal, x_foreign: 1 }, name)).toEqual(["x_foreign"]);
    expect(outside({ ...minimal, "messages[].content": 1 }, name)).toEqual([
      '["messages[].content"]',
    ]);
    expect(outside(planted, name)).toEqual([...exempt].sort());
    expect(outside(planted, name, exempt)).toEqual([]);
  },
);

describe.each(NAMES)("%s census", (name) => {
  test("its own fixtures render within its table, the planted foreign key and its legacy keys aside", () => {
    for (const [file, wire] of fixtures(name)) {
      const body = DIALECTS[name].render(DIALECTS[name].parse(wire, HARNESS, HEAD));

      expect([file, outside(body, name, SAME_DIALECT_ONLY[name])]).toEqual([file, []]);
    }
  });

  test.each(NAMES.filter((to) => to !== name))(
    "every fixture translated to %s renders within that table, and that dialect parses the body",
    (to) => {
      for (const [file, wire] of fixtures(name)) {
        const parsed = DIALECTS[name].parse(wire, HARNESS, HEAD);
        const refusal = REFUSED[`${name}->${to}`]?.[file];
        if (refusal !== undefined) {
          expect(() => translate(parsed, to)).toThrow(refusal);
          continue;
        }

        const body = DIALECTS[to].render(translate(parsed, to).request);

        expect([file, outside(body, to)]).toEqual([file, []]);
        expect(() => DIALECTS[to].parse(body, HARNESS, HEAD)).not.toThrow();
      }
    },
  );
});

test.each(NAMES)(
  "%s: an invented key at every site rides a same-dialect render, and is listed once each across",
  (name) => {
    const request = invented(name);
    const own = JSON.stringify(DIALECTS[name].render(request));
    const sites = own.split('"x_invented":1').length - 1;

    expect(sites).toBe(INVENTED_SITES[name]);

    for (const to of NAMES.filter((other) => other !== name)) {
      const { request: translated, dropped } = translate(request, to);
      const listed = dropped.map((entry) => entry.path);
      const unlisted = extraKeysOf(request).filter((keys) => !covered(listed, keys, undefined));

      expect(JSON.stringify(DIALECTS[to].render(translated))).not.toContain("x_invented");
      expect(unlisted.map((keys) => fieldPath(...keys))).toEqual([]);
      expect(new Set(listed).size).toBe(listed.length);
    }
  },
);

test.each(PAIRS)("a %s request renders through %s only after translate", (from, to) => {
  const request = invented(from);

  expect(() => DIALECTS[to].render(request)).toThrow("only after translate");
  expect(() => DIALECTS[to].render(translate(request, to).request)).not.toThrow();
});
