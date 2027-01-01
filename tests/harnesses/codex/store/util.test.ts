// The White_Space trims are Rust's `str::trim` family, which Codex trims every marked fragment and config text
// with: Unicode's White_Space property, where JavaScript's own trim also takes U+FEFF (no White_Space) and leaves
// U+0085 (NEXT LINE, White_Space). The control is JavaScript's trim on the same text.
import { expect, setDefaultTimeout, test } from "bun:test";
import {
  trimLeadingWhiteSpace,
  trimTrailingWhiteSpace,
  trimWhiteSpace,
} from "../../../../src/harnesses/codex/store/util.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";

setDefaultTimeout(STORE_CAP);

test("the White_Space trims take U+0085 and leave U+FEFF, the opposite of JavaScript's trim", () => {
  const text = "\u0085 \u3000x\u2028\uFEFF";

  expect(trimWhiteSpace(text)).toBe("x\u2028\uFEFF");
  expect(trimLeadingWhiteSpace(text)).toBe("x\u2028\uFEFF");
  expect(trimTrailingWhiteSpace("x\u2028\u0085")).toBe("x");
  expect(trimTrailingWhiteSpace("x\uFEFF")).toBe("x\uFEFF");
  expect(text.trim()).toBe("\u0085 \u3000x");
});
