// Resuming with no id continues the newest session, as a harness does when told nothing: an older file winning, a
// directory with the suffix winning, or an empty home answered with a path, would resume the wrong session or
// none without a word; a path read back as a home it does not sit under would note a bogus home in a fresh session;
// and an id that is not one path segment would write outside the sessions folder.
import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempDisposableSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { locate, placedAs, sessionsDir } from "../../../../src/harnesses/example/session/locate.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";

setDefaultTimeout(STORE_CAP);

test("without an id the newest session file wins, whatever its name sorts as, over any directory and any name that is not an id", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-locate-test-"));
  const dir = sessionsDir(scratch.path);
  mkdirSync(dir, { recursive: true });
  const older = join(dir, "z-older.json");
  const newer = join(dir, "a-newer.json");
  writeFileSync(older, "{}");
  writeFileSync(newer, "{}");
  mkdirSync(join(dir, "archive.json"));
  writeFileSync(join(dir, ".hidden.json"), "{}");
  utimesSync(older, new Date("2026-01-01T00:00:00Z"), new Date("2026-01-01T00:00:00Z"));
  utimesSync(newer, new Date("2026-01-02T00:00:00Z"), new Date("2026-01-02T00:00:00Z"));

  expect(locate(scratch.path)).toBe(newer);
});

test("a home with no session is refused rather than answered with a path", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-locate-test-"));

  expect(() => locate(scratch.path)).toThrow("no example session under");
});

test("placedAs reads the home and the id back from a located path, and refuses a path under no home", () => {
  expect(placedAs(locate("/some/home", "sess-1"))).toEqual({ home: "/some/home", id: "sess-1" });
  expect(() => placedAs("/tmp/foo.json")).toThrow("is not a session path under a home");
  expect(() => placedAs(join(sessionsDir("/some/home"), ".hidden.json"))).toThrow(
    "is not a session path under a home",
  );
});

test.each([["../../../other"], ["a/b"], [".."], [""], [".hidden"]])(
  "a session id of %j is refused: an id is one path segment and cannot climb out of the home or nest under it",
  (id) => {
    expect(() => locate("/some/home", id)).toThrow("is not one path segment");
  },
);
