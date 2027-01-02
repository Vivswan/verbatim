// The plug-in contract's shared rules, each as case tables. A token count before a compaction is one number a
// plug-in states beside its limit. The one drop under --drop-unsupported runs under the store's write and its
// admission through one rule, and a failure after the drop carries the dropped fields. The version notice `from`
// prints is built from what the store said.
import { expect, type Mock, mock, setDefaultTimeout, test } from "bun:test";
import { UnwritableDocumentError } from "../../../../src/atif/document/model.ts";
import { lineOf } from "../../../../src/harnesses/contract/harness/behavior.ts";
import {
  droppedBefore,
  type Harness,
  pastLimit,
  reduceSession,
  underLimit,
  unlimited,
  versionNotice,
  WriteAfterDropError,
  withDropped,
  writeLessRefused,
} from "../../../../src/harnesses/contract/harness/harness.ts";
import type { SessionDocument } from "../../../../src/harnesses/contract/records/records.ts";
import { UnsupportedFieldsError } from "../../../../src/harnesses/contract/walk/walk.ts";
import { harness as example } from "../../../../src/harnesses/example/harness/harness.ts";
import { FRESH } from "../../../../src/profile/probe/suite/fresh.ts";
import { placedAt } from "../../../helpers/contract/placement.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { exampleProfile } from "../../../helpers/profile/example.ts";

setDefaultTimeout(STORE_CAP);

// The reply before a compact step is one number a plug-in states beside the limit its env configures; a usage at
// or past the window for a harness compacted through its own command makes the harness compact inside the turn
// (two unscripted calls), and one under the limit for a harness compacted on overflow draws no compaction at all.
// Each case: the constructor call as written, and the number it gives or the words of its refusal.
const TOKEN_CASES: readonly [call: string, make: () => number, outcome: number | string][] = [
  ["underLimit(19_500, 20_000)", () => underLimit(19_500, 20_000), 19_500],
  ["underLimit(20_000, 20_000)", () => underLimit(20_000, 20_000), "needs it under the limit"],
  ["underLimit(95_000, 20_000)", () => underLimit(95_000, 20_000), "needs it under the limit"],
  ["pastLimit(95_000, 20_000)", () => pastLimit(95_000, 20_000), 95_000],
  ["pastLimit(20_000, 20_000)", () => pastLimit(20_000, 20_000), "needs it past the limit"],
  ["pastLimit(19_500, 20_000)", () => pastLimit(19_500, 20_000), "needs it past the limit"],
  ["unlimited(1200)", () => unlimited(1200), 1200],
  ["unlimited(0)", () => unlimited(0), "positive whole number"],
  ["unlimited(1.5)", () => unlimited(1.5), "positive whole number"],
];

test.each(TOKEN_CASES)("tokens before a compaction: %s", (_call, make, outcome) => {
  if (typeof outcome === "number") {
    expect(make()).toBe(outcome);
  } else {
    expect(make).toThrow(outcome);
  }
});

// The one drop runs under two attempts, the store's write (`writeLessRefused`) and its admission (`reduceSession`),
// through one rule. A writer that refuses a path the document does not hold has a defect, named before any drop or
// second attempt; otherwise a false drop would be listed and the document written, or derived on, unchanged.
const TARGET = placedAt("/home/user/h", "/home/user/w");

const WHOLE = { trajectory: FRESH.trajectory, blobs: new Map() };

/** The attempt a drop runs under: the store member that answers it, and the shared function that drives it. */
type Attempt = readonly [
  name: string,
  member: "write" | "admit",
  run: (stub: Pick<Harness, "name" | "session">, document: SessionDocument) => Promise<unknown>,
];

const ATTEMPTS: readonly Attempt[] = [
  [
    "writeLessRefused",
    "write",
    (stub, document) =>
      writeLessRefused(stub, document, exampleProfile(), TARGET, async () => new Map()),
  ],
  [
    "reduceSession",
    "admit",
    (stub, document) => reduceSession(stub, document, exampleProfile(), TARGET, true),
  ],
];

/** A stub store whose `member` fails each attempt with the next of `failures`; the mock counts the attempts. */
function failing(
  member: Attempt[1],
  failures: readonly Error[],
): { stub: Pick<Harness, "name" | "session">; attempts: Mock<(...args: never[]) => unknown> } {
  if (member === "write") {
    const write = mock<typeof example.session.write>();
    for (const failure of failures) write.mockRejectedValueOnce(failure);

    return { stub: { name: "stub", session: { ...example.session, write } }, attempts: write };
  }

  const admit = mock<typeof example.session.admit>();
  for (const failure of failures) admit.mockThrowOnce(failure);

  return { stub: { name: "stub", session: { ...example.session, admit } }, attempts: admit };
}

test.each(ATTEMPTS)(
  "%s refuses a refusal naming a path the document does not hold, by writer and path, and asks the store once",
  async (_name, member, run) => {
    const { stub, attempts } = failing(member, [
      new UnsupportedFieldsError("stub", [{ path: "steps[99].a", why: "a field no member has" }]),
    ]);

    await expect(run(stub, WHOLE)).rejects.toThrow(
      "the stub writer refused steps[99].a, which the document does not hold, a defect of that writer",
    );
    expect(attempts).toHaveBeenCalledTimes(1);
  },
);

// A failure after the drop carries the dropped fields, so a caller lists the drop before the error as `to` does: the
// failure is the cause, kept whole, and the message its own, or for a writer that refuses again (its own defect) the
// defect spelled out; the second refusal names another path, so the fields reported are the first drop's.
const REFUSED = [{ path: "agent.model", why: "planted" }];

const AGAIN = new UnsupportedFieldsError("stub", [{ path: "agent.version", why: "planted again" }]);

const FULL = new Error("the home is full");

const FAILURES: readonly (readonly [name: string, failure: Error, message: string])[] = [
  [
    "a second refusal",
    AGAIN,
    "the stub writer refused again after dropping what it named, which is a defect of that writer: agent.version",
  ],
  ["a failure that is no refusal", FULL, "the home is full"],
];

test.each(
  ATTEMPTS.flatMap(([name, member, run]) =>
    FAILURES.map(
      ([failing, failure, message]) => [name, failing, member, run, failure, message] as const,
    ),
  ),
)(
  "%s wraps %s after the drop in WriteAfterDropError with the dropped fields, the failure its cause",
  async (_name, _failing, member, run, failure, message) => {
    const { stub } = failing(member, [new UnsupportedFieldsError("stub", REFUSED), failure]);

    const thrown = run(stub, WHOLE);
    await expect(thrown).rejects.toBeInstanceOf(WriteAfterDropError);
    await expect(thrown).rejects.toMatchObject({ dropped: REFUSED, cause: failure, message });
  },
);

// A document no drop makes writable is the refusal after the drop as before it, never the writer's defect: the
// attempt's UnwritableDocumentError surfaces as itself, the dropped fields on it so a caller lists the drop first.
// The conformance suite met one: a member whose only model rode on a field the store dropped.
test.each(ATTEMPTS)(
  "%s surfaces an unwritable document after the drop as that refusal itself, the dropped fields on it",
  async (_name, member, run) => {
    const unwritable = new UnwritableDocumentError("no model is left", {
      harness: "stub",
      path: "agent.model",
    });
    const { stub } = failing(member, [new UnsupportedFieldsError("stub", REFUSED), unwritable]);

    const thrown = run(stub, WHOLE);
    await expect(thrown).rejects.toBe(unwritable);
    await expect(thrown).rejects.toMatchObject({ dropped: REFUSED });
  },
);

// The drop before a later failure rides on the error itself, as WriteAfterDropError carries its own: an error
// carrying one comes back as that very object, never a copy with its list. `droppedBefore` reads none off an empty
// list as off no list, so the empty drop is pinned on the object: the same error, nothing on it.
test("withDropped puts the dropped fields on an error once and leaves one carrying its own, a non-error, or an empty drop as given", () => {
  const dropped = [{ path: "agent.model", why: "planted" }];
  const again = [{ path: "agent.version", why: "again" }];
  const plain = new Error("the turn failed");
  const after = new WriteAfterDropError(dropped, plain, "failed");
  const none = new Error("none");

  expect(withDropped(plain, dropped)).toBe(plain);
  expect(withDropped(plain, again)).toBe(plain);
  expect(droppedBefore(plain)).toEqual(dropped);
  expect(withDropped(after, again)).toBe(after);
  expect(droppedBefore(after)).toEqual(dropped);
  expect(withDropped("text", dropped)).toBe("text");
  expect(withDropped(none, [])).toBe(none);
  expect(Object.hasOwn(none, "dropped")).toBe(false);
  expect(droppedBefore(none)).toEqual([]);
  expect(droppedBefore("text")).toEqual([]);
});

// The line `from` prints is built here from what the store said against the plug-in's line: a version inside the
// line takes its own rule and needs no word (a prerelease as its release), one above the current or below the
// floor is named in the store's own order (never sorted), as is one that is no version, and nothing is printed
// when every version is inside or the store stamps none.
test("versionNotice names each version outside the line in the store's order, and is silent when every one is inside", () => {
  const plugin = { ...example, lines: lineOf("1.2.0", "1.3.0") };

  expect(versionNotice(plugin, ["1.4.0", "1.2.5", "1.1.0", "1.3.0", "0"])).toBe(
    "example session written by 1.4.0, 1.1.0, 0; this plug-in is verified at 1.3.0",
  );
  expect(versionNotice(plugin, ["1.2.0", "1.3.0-rc.1"])).toBeUndefined();
  expect(versionNotice(plugin, undefined)).toBeUndefined();
});
