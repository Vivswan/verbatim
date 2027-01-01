// The one JSON equality over values the lossless reader made: two readings of one literal are distinct objects, so
// identity would call equal texts different, and a literal beside the double JSON.parse rounds it to is a difference.
import { expect, setDefaultTimeout, test } from "bun:test";
import { sameJson } from "../../src/request/util.ts";
import { losslessJson } from "../../src/shared/json.ts";
import { STORE_CAP } from "../helpers/host/constants.ts";

setDefaultTimeout(STORE_CAP);

const TEXT = '{"n": 9007199254740993}';

test("sameJson reads two kept literals by their text, and a literal against JSON.parse's rounded double as different", () => {
  expect(sameJson(losslessJson(TEXT), losslessJson(TEXT))).toBe(true);
  expect(sameJson(losslessJson(TEXT), JSON.parse(TEXT))).toBe(false);
  expect(sameJson(losslessJson(TEXT), losslessJson('{"n": 9007199254740994}'))).toBe(false);
  expect(sameJson(losslessJson(TEXT), JSON.parse('{"n": {"rawJSON": "9007199254740993"}}'))).toBe(
    false,
  );
});
