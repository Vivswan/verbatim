// RFC 2397 is an external contract the decoder answers for: the payload is percent-encoded before it is base64
// (section 3), the scheme and the flag are case-insensitive, the media type is `type/subtype` or absent, and a
// fragment (RFC 3986 section 3.5) is no part of the payload.
// Each case: the URL as written, and what the decoder gives for it.
import { expect, setDefaultTimeout, test } from "bun:test";
import { type DataUrl, dataUrlOf, isMediaType } from "../../../src/atif/document/data-url.ts";
import { STORE_CAP } from "../../helpers/host/constants.ts";

setDefaultTimeout(STORE_CAP);

const A = [0x61];
const CASES: readonly [
  url: string,
  media: string | undefined,
  base64: boolean,
  payload: string,
  bytes: number[] | undefined,
][] = [
  ["data:image/png;base64,YQ==", "image/png", true, "YQ==", A],
  ["data:image/png;base64,YQ%3D%3D", "image/png", true, "YQ==", A],
  ["data:image/png;base64,%59%51==", "image/png", true, "YQ==", A],
  ["data:image/%70ng;base64,YQ==", "image/png", true, "YQ==", A],
  ["data:image/png;name=a%3Bb;base64,YQ==", "image/png", true, "YQ==", A],
  ["data:image/%3Bpng;base64,YQ==", undefined, true, "YQ==", A],
  ["data:image/%C3%A9;base64,YQ==", undefined, true, "YQ==", A],
  ["data:image/\u00e9;base64,YQ==", undefined, true, "YQ==", A],
  ["data:image/png;base64,%C3%A9AA", "image/png", true, "\u00c3\u00a9AA", undefined],
  ["data:image/png;base64,YR==", "image/png", true, "YR==", undefined],
  ["data:image/png;base64,YQ==#fragment", "image/png", true, "YQ==", A],
  ["data:image/png;base64,AAAA#abcd", "image/png", true, "AAAA", [0, 0, 0]],
  ["DATA:image/png;BASE64,YQ==", "image/png", true, "YQ==", A],
  ["data:image/svg+xml;charset=utf-8;base64,YQ==", "image/svg+xml", true, "YQ==", A],
  ["data:;base64,YQ==", undefined, true, "YQ==", A],
  ["data:charset=utf-8;base64,YQ==", undefined, true, "YQ==", A],
  ["data:x=a/b;base64,YQ==", undefined, true, "YQ==", A],
  ["data: image/png ;base64,YQ==", undefined, true, "YQ==", A],
  ["data:image/a/b;base64,YQ==", undefined, true, "YQ==", A],
  ["data:text/plain,hello%20there", "text/plain", false, "hello there", undefined],
  ["data:image/png;base64,YQ", "image/png", true, "YQ", undefined],
  ["data:image/png;base64,Y*==", "image/png", true, "Y*==", undefined],
];

// The decoding with its bytes as a plain list, for one whole-object comparison.
function plain(decoded: DataUrl | undefined): object | undefined {
  if (decoded === undefined) return undefined;

  return { ...decoded, bytes: decoded.bytes === undefined ? undefined : [...decoded.bytes] };
}

test.each(CASES)("%s decodes per RFC 2397", (url, media, base64, payload, bytes) => {
  expect(plain(dataUrlOf(url))).toEqual({ media, base64, payload, bytes });
});

test.each([
  "https://example.com/a.png",
  "data:image/png;base64",
  "image/png;base64,YQ==",
  "data:image/png;charset;base64,YQ==",
  "data:image/png;base64;x=1,YQ==",
  "data:image/png;bad name=x;base64,YQ==",
  "data:image/png;name=;base64,YQ==",
  "data:image/png;x=a=b;base64,YQ==",
  'data:image/png;name="a;b";base64,YQ==',
  "data:image/png;name=%22a%22;base64,YQ==",
  "data:image/png;name=YQ==;base64,YQ==",
  "data:image/png;name=%22a;base64,YQ==",
  "data:image/png;name;base64,YQ==",
])("%s is no data URL", (url) => {
  expect(dataUrlOf(url)).toBeUndefined();
});

test.each([
  ["image/png", true],
  ["image/svg+xml", true],
  ["image/png,jpeg", false],
  ["image/", false],
  ["image/a/b", false],
  [" image/png", false],
  ["x=a/b", false],
])("isMediaType(%j) is %p", (text, media) => {
  expect(isMediaType(text)).toBe(media);
});
