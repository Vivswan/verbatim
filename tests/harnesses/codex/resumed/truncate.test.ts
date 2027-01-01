// The port of Codex's token-budget cut of a tool output on replay (utils/string/src/truncate.rs and
// utils/output-truncation/src/lib.rs at rust-v0.180.0), pinned on the grammar the pinned source spells: a token is
// four UTF-8 bytes rounded up, a cut text keeps its head and tail at half the budget each on character boundaries
// around the removed-tokens notice, and a list body is charged element by element with one omission notice at the
// end. What would drift silently: a byte count read as a character count, or a cut landing inside a multi-byte
// character, which the pinned binary never writes.

import { expect, setDefaultTimeout, test } from "bun:test";
import {
  truncatedOutputItems,
  truncatedToTokens,
} from "../../../../src/harnesses/codex/resumed/truncate.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";

setDefaultTimeout(STORE_CAP);

const E = "\u00e9";

const NOTICE = (tokens: number): string => `\u2026${tokens} tokens truncated\u2026`;

test("a text over its token budget keeps a head and a tail of half the budget's bytes on character boundaries around the removed-tokens notice, and one within it stands whole", () => {
  const cases: readonly [string, number, string][] = [
    ["abcd", 1, "abcd"],
    ["abcdefghij", 1, `ab${NOTICE(2)}ij`],
    ["abcdefghij", 2, `abcd${NOTICE(1)}ghij`],
    // The head's end moves down off a continuation byte, the tail's start up off one.
    [`a${E}${E}${E}`, 1, `a${NOTICE(1)}${E}`],
    [`${E}${E}${E}a`, 1, `${E}${NOTICE(1)}a`],
    [E.repeat(5), 1, `${E}${NOTICE(2)}${E}`],
    ["abcdefghij", 0, `${NOTICE(3)}`],
  ];
  for (const [text, tokens, cut] of cases) {
    expect(truncatedToTokens(text, tokens), `${JSON.stringify(text)} at ${tokens}`).toBe(cut);
  }
});

test("a list body is charged text by text: empty texts go, the first text over what remains is cut and closes the budget, later texts are counted into one notice, other elements stand uncharged", () => {
  const text = (value: string): { type: string; text: string } => ({
    type: "input_text",
    text: value,
  });
  const image = { type: "input_image", image_url: "data:image/png;base64,AA==" };
  const omitted = (count: number): { type: string; text: string } =>
    text(`[omitted ${count} text items ...]`);

  expect(truncatedOutputItems([text("a"), text(""), text("b")], 1)).toEqual([
    text("a"),
    omitted(1),
  ]);
  expect(truncatedOutputItems([image, text("abcdefghij"), text("x"), text("y")], 1)).toEqual([
    image,
    text(`ab${NOTICE(2)}ij`),
    omitted(2),
  ]);
  expect(truncatedOutputItems([text("a"), text("b")], 2)).toEqual([text("a"), text("b")]);
  // A token is four UTF-8 bytes rounded up: four ASCII bytes cost one, a fifth byte or three two-byte characters
  // cost two, so the second text finds nothing left.
  expect(truncatedOutputItems([text("abcd"), text("e")], 1)).toEqual([text("abcd"), omitted(1)]);
  expect(truncatedOutputItems([text("abcde"), text("f")], 2)).toEqual([text("abcde"), omitted(1)]);
  expect(truncatedOutputItems([text(E.repeat(3)), text("f")], 2)).toEqual([
    text(E.repeat(3)),
    omitted(1),
  ]);
  expect(truncatedOutputItems([text("a")], 0)).toEqual([omitted(1)]);
  expect(truncatedOutputItems([text(""), image], 0)).toEqual([image]);
});
