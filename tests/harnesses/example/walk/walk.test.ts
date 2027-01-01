// The template's walk, apart from the writer's round trips: the example's file holds the document whole, so the
// walk names nothing of a session record, a namespace or a fixture every store must take, and the one count it
// cannot keep is named in one pass.
import { expect, setDefaultTimeout, test } from "bun:test";
import { harness as example } from "../../../../src/harnesses/example/harness/harness.ts";
import { unsupportedFields } from "../../../../src/harnesses/example/walk/walk.ts";
import { AFTER_COMPACTION } from "../../../../src/profile/probe/suite/after-compaction.ts";
import { fixtureDocument } from "../../../helpers/atif/text.ts";
import { expectOnePass } from "../../../helpers/contract/one-pass.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { COUNT_PATH, HELLO_STEPS, withSessionRecords } from "../harness/fixtures.ts";

setDefaultTimeout(STORE_CAP);

/** The placement a walk is given where nothing is written: the example's walk reads neither root. */
const WORKSPACE = "/home/example/project";
const PLACEMENT = {
  home: "/home/example/.harness",
  userHome: "/home/example/.harness",
  workspace: WORKSPACE,
  tree: WORKSPACE,
};

test("a session record carrying every field, and a second record, are no field the walk names", () => {
  expect(unsupportedFields(withSessionRecords(HELLO_STEPS))).toEqual([]);
});

// The nightly provider step feeds say-hello to `request --live` on the premise that every store writes it whole;
// text-turn, the fixture it replaced, carries the v1 migration namespace every harness's store refuses and this file
// keeps. The registered walk slot is read beside the function, so a slot wired to another walk fails here.
test("the provider step's fixture and the one it replaced walk clean, the v1 namespace kept, through the slot too", () => {
  const textTurn = fixtureDocument("text-turn");

  expect(unsupportedFields(fixtureDocument("say-hello"))).toEqual([]);
  expect(unsupportedFields(textTurn)).toEqual([]);
  expect(example.session.walk({ trajectory: textTurn, blobs: new Map() }, PLACEMENT)).toEqual([]);
});

test("a compaction's count is the one field the file has no place for, named in one pass", () => {
  expect(expectOnePass(unsupportedFields, AFTER_COMPACTION.trajectory, "example").paths).toEqual([
    COUNT_PATH,
  ]);
});
