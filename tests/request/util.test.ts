// The one JSON equality over values the lossless reader made, and the one reading of an image URL into a source.
// Two readings of one literal are distinct objects, so identity would call equal texts different, and a literal
// beside the double JSON.parse rounds it to is a difference.
import { expect, setDefaultTimeout, test } from "bun:test";
import type { ImageSource } from "../../src/request/records.ts";
import { imageSourceFromUrl, sameJson } from "../../src/request/util.ts";
import { losslessJson } from "../../src/shared/json.ts";
import { STORE_CAP } from "../helpers/host/constants.ts";

setDefaultTimeout(STORE_CAP);

const TEXT = '{"n": 9007199254740993}';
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

test("sameJson reads two kept literals by their text, and a literal against JSON.parse's rounded double as different", () => {
  expect(sameJson(losslessJson(TEXT), losslessJson(TEXT))).toBe(true);
  expect(sameJson(losslessJson(TEXT), JSON.parse(TEXT))).toBe(false);
  expect(sameJson(losslessJson(TEXT), losslessJson('{"n": 9007199254740994}'))).toBe(false);
  expect(sameJson(losslessJson(TEXT), JSON.parse('{"n": {"rawJSON": "9007199254740993"}}'))).toBe(
    false,
  );
});

test.each(IMAGE_URLS)(
  "imageSourceFromUrl(%s) reads a base64 data URL per RFC 2397, its payload as spelled",
  (url, source) => {
    expect(imageSourceFromUrl(url)).toEqual(source);
  },
);
