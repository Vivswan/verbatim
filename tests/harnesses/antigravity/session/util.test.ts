// The store keeps instants as protobuf timestamps while ATIF carries RFC 3339 text in any offset or separator; a
// conversion that read only one spelling, or lost the fraction, would shift a step's time silently on the way in.
// The preview agy keeps of a long command output is pinned to its measured form the same way: a drift in the
// notice, the halves, or the counts would pass every other test and show only as a live diff.
import { expect, setDefaultTimeout, test } from "bun:test";
import {
  cutOf,
  cutOutput,
  isoToTimestamp,
  OUTPUT_LIMIT,
  timestampToIso,
} from "../../../../src/harnesses/antigravity/session/util.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";

setDefaultTimeout(STORE_CAP);

test.each([
  ["2026-01-01T00:00:01.500000000Z", { seconds: "1767225601", nanos: 500000000 }],
  ["2026-01-01T01:00:00+01:00", { seconds: "1767225600" }],
  ["2026-01-01t00:00:00.000000007z", { seconds: "1767225600", nanos: 7 }],
  ["2026-01-01 00:00:00-00:30", { seconds: "1767227400" }],
  ["1969-12-31T23:59:59.750Z", { seconds: "-1", nanos: 750000000 }],
  ["2026-01-01T00:00:00.999999999Z", { seconds: "1767225600", nanos: 999999999 }],
])("%s is the protobuf timestamp %j", (text, expected) => {
  expect(isoToTimestamp(text)).toEqual(expected);
});

test("a timestamp survives the trip to RFC 3339 text and back to the nanosecond", () => {
  const timestamp = { seconds: "1767225601", nanos: 123456789 };

  expect(timestampToIso(timestamp)).toBe("2026-01-01T00:00:01.123456789Z");
  expect(isoToTimestamp(timestampToIso(timestamp))).toEqual(timestamp);
});

test("text that is not an RFC 3339 date-time refuses, naming it", () => {
  expect(() => isoToTimestamp("2026-13-01T00:00:00Z")).toThrow('"2026-13-01T00:00:00Z"');
  expect(() => isoToTimestamp("yesterday")).toThrow("not an RFC 3339 date-time");
});

test("a timestamp outside the years RFC 3339 spells, or with nanos outside one second, refuses by name", () => {
  expect(() => timestampToIso({ seconds: "253402300800" })).toThrow("seconds");
  expect(() => timestampToIso({ seconds: "-62167219201" })).toThrow("seconds");
  expect(() => timestampToIso({ seconds: "0", nanos: -5 })).toThrow("nanos");
  expect(() => timestampToIso({ seconds: "0", nanos: 1000000000 })).toThrow("nanos");
});

/** A result text as agy's command tool spells one, `count` bytes long: its two lines, then the output. */
function commandResult(count: number, filler = "a"): string {
  const lines = "Command exited with code 0.\n\nCommand output:\n";

  return `${lines}${filler.repeat(count - Buffer.byteLength(lines))}`;
}

// The file URI agy spelled in the fence, under an example home: 97 bytes of notice before it, 62 after it, so the
// notice runs to 280 bytes under this 121-byte URI.
const OUTPUT_URI =
  "file:///home/user/.gemini/antigravity-cli/brain/00000000-0000-4000-8000-000000000000/.system_generated/steps/2/output.txt";
const NOTICE = `The tool's output was truncated due to being too long. You can find the full output in a file at ${OUTPUT_URI}.\n\nHere is a preview with the middle of the output truncated:\n`;

// Measured on 1.6.7 (GAPS `output-cut`): a text of 10,240 bytes is stored whole and one of 10,241 as the preview;
// the head and the tail are the halves of what the 10,240 leave after the notice and the middle line spelled with
// the total in both counts (the 280-byte notice and a 64-byte line leave 9,896: 4,948 each), the line then counting
// what the halves left out; a longer total's longer line takes a byte off each half (66 bytes: 4,947).
test("agy's preview of a run_command result past 10,240 bytes: the notice naming the file, the halves of the limit's remainder, and the middle line's counts", () => {
  expect(cutOutput(commandResult(OUTPUT_LIMIT), OUTPUT_URI)).toBeUndefined();

  const text = commandResult(OUTPUT_LIMIT + 1);
  const cut = cutOutput(text, OUTPUT_URI);
  expect(cut).toBe(
    `${NOTICE}${text.slice(0, 4948)}\n<truncated 345 of 10241 bytes from the middle of the output>\n${text.slice(-4948)}`,
  );
  expect(Buffer.byteLength(cut ?? "")).toBe(10238);
  expect(cutOf(cut ?? "")).toEqual({ uri: OUTPUT_URI, total: 10241 });

  const longer = commandResult(100_045);
  expect(cutOutput(longer, OUTPUT_URI)).toBe(
    `${NOTICE}${longer.slice(0, 4947)}\n<truncated 90151 of 100045 bytes from the middle of the output>\n${longer.slice(-4947)}`,
  );
});

// Measured on 1.6.7 with three-byte characters across both cuts: a half that would split a character shrinks to the
// boundary on either side (4,948 bytes: a head of "xx" and 1,648 whole characters, a tail of 1,649), the middle line
// counting the bytes between them.
test("a half that would split a character shrinks to the character boundary on either side, the counts in bytes", () => {
  const text = `xx${"\u20ac".repeat(4000)}`;
  const cut = cutOutput(text, OUTPUT_URI) ?? "";
  const preview = cut.slice(NOTICE.length);
  const [head, tail] = preview.split(
    "\n<truncated 2109 of 12002 bytes from the middle of the output>\n",
  );

  expect(head).toBe(`xx${"\u20ac".repeat(1648)}`);
  expect(tail).toBe("\u20ac".repeat(1649));
  expect(Buffer.byteLength(head ?? "")).toBe(4946);
  expect(Buffer.byteLength(tail ?? "")).toBe(4947);
});

test("a text that is not the preview, or a notice with no middle line after it, names no file", () => {
  expect(cutOf("Command exited with code 0.\n\nCommand output:\nok")).toBeUndefined();
  expect(cutOf(`${NOTICE}no line counting the middle`)).toBeUndefined();
});

// A command's output may itself hold a line spelled like agy's notices (its rule-file notice `<truncated N bytes>`, or
// a preview it printed), which the head then carries; the middle line is the one whose counts the head and the tail
// add up to, so the preview still names its file and total.
test("a head carrying lines spelled like the notices still reads as the preview of its whole text", () => {
  const decoys = "<truncated 500 bytes>\n<truncated 1 of 2 bytes from the middle of the output>\n";
  const text = `${decoys}${"z".repeat(OUTPUT_LIMIT)}`;
  const cut = cutOutput(text, OUTPUT_URI) ?? "";

  expect(cut.slice(NOTICE.length).startsWith(decoys)).toBe(true);
  expect(cutOf(cut)).toEqual({ uri: OUTPUT_URI, total: Buffer.byteLength(text) });
});
