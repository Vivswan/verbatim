// The one JSON equality over values the lossless reader made, and the one reading of an image URL into a source.
// Two readings of one literal are distinct objects, so identity would call equal texts different, and a literal
// beside the double JSON.parse rounds it to is a difference.
// The equality libraries the repository holds read the pairs of sameJson's written case as one value and walk on
// the engine's stack; a release that changes either shows here, so the case beside sameJson is re-read.
import { expect, setDefaultTimeout, test } from "bun:test";
import { isEqual, isEqualWith } from "es-toolkit";
import { equal } from "neotraverse/safe";
import type { ImageSource } from "../../src/request/records.ts";
import { imageSourceFromUrl, sameJson } from "../../src/request/util.ts";
import { isNumberLiteral, type JsonValue, losslessJson } from "../../src/shared/json.ts";
import { STORE_CAP } from "../helpers/host/constants.ts";

setDefaultTimeout(STORE_CAP);

const TEXT = '{"n": 9007199254740993}';
const LIBRARY_EQUAL: readonly (readonly [JsonValue, JsonValue])[] = [
  [{ n: 0 }, { n: -0 }],
  [losslessJson(TEXT), JSON.parse('{"n": {"rawJSON": "9007199254740993"}}')],
];
const PNG: ImageSource = { kind: "base64", media_type: "image/png", data: "YQ==" };
const IMAGE_URLS: readonly (readonly [url: string, source: ImageSource])[] = [
  ["data:image/png;base64,YQ==", PNG],
  ["data:image/png;name=a;base64,YQ==", PNG],
  ["DATA:image/png;BASE64,YQ==", PNG],
  ["data:image/png;base64,YQ%3D%3D", PNG],
  ["data:image/png;base64,YQ", { kind: "base64", media_type: "image/png", data: "YQ" }],
  ["data:;base64,YQ==", { kind: "url", url: "data:;base64,YQ==" }],
  ["data:image/png,YQ==", { kind: "url", url: "data:image/png,YQ==" }],
  ["https://example.com/a.png", { kind: "url", url: "https://example.com/a.png" }],
];

// A customizer for es-toolkit's isEqualWith: a number by Object.is, a kept literal by its text, the rest its own.
function customized(a: unknown, b: unknown): boolean | undefined {
  if (typeof a === "number" && typeof b === "number") return Object.is(a, b);

  if (isNumberLiteral(a) || isNumberLiteral(b)) {
    return isNumberLiteral(a) && isNumberLiteral(b) && a.rawJSON === b.rawJSON;
  }

  return undefined;
}

// A chain of `depth` objects, each holding the next under one key, ending in a zero.
function nested(depth: number): JsonValue {
  let value: JsonValue = 0;
  for (let i = 0; i < depth; i++) value = { n: value };

  return value;
}

test("sameJson reads two kept literals by their text, and a literal against JSON.parse's rounded double as different", () => {
  expect(sameJson(losslessJson(TEXT), losslessJson(TEXT))).toBe(true);
  expect(sameJson(losslessJson(TEXT), JSON.parse(TEXT))).toBe(false);
  expect(sameJson(losslessJson(TEXT), losslessJson('{"n": 9007199254740994}'))).toBe(false);
});

test("sameJson tells a zero from a negative zero and a kept literal from a plain object spelled like one: the pairs neotraverse's equal and es-toolkit's isEqual read as one value, and isEqualWith tells apart through a customizer", () => {
  for (const [a, b] of LIBRARY_EQUAL) {
    expect(sameJson(a, b)).toBe(false);
    expect([equal(a, b), isEqual(a, b), isEqualWith(a, b, customized)]).toEqual([
      true,
      true,
      false,
    ]);
  }
});

test("sameJson answers a nesting past the engine's stack, where neotraverse's equal and es-toolkit's isEqual and isEqualWith throw", () => {
  const [a, b] = [nested(100_000), nested(100_000)];

  expect(sameJson(a, b)).toBe(true);
  for (const walk of [
    () => equal(a, b),
    () => isEqual(a, b),
    () => isEqualWith(a, b, () => undefined),
  ]) {
    expect(walk).toThrow(RangeError);
  }
});

test.each(IMAGE_URLS)(
  "imageSourceFromUrl(%s) reads a base64 data URL per RFC 2397, its payload as spelled",
  (url, source) => {
    expect(imageSourceFromUrl(url)).toEqual(source);
  },
);
