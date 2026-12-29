// The retained-record contract of this plug-in over the hand-authored store: the leaves the writer owns on read
// back, two keys bound to a state (carried while the call or the steps' usage stands as read, replaced or moved
// otherwise), and the open GAPS rows the contract leaves, each with the test that would close it.
import { expect, test } from "bun:test";
import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Step } from "../../../../src/atif/document/records.ts";
import { VERBATIM_EXTENSION_NAMESPACE } from "../../../../src/atif/document/records.ts";
import type { SessionDocument } from "../../../../src/harnesses/contract/records.ts";
import { locate } from "../../../../src/harnesses/opencode/session/locate.ts";
import { read } from "../../../../src/harnesses/opencode/session/read.ts";
import { unsupportedFields } from "../../../../src/harnesses/opencode/session/unsupported.ts";
import { write } from "../../../../src/harnesses/opencode/session/write.ts";
import type { Profile } from "../../../../src/profile/store/records.ts";
import type { JsonObject } from "../../../../src/shared/json.ts";
import { covered } from "../../census/record-census.ts";
import {
  at,
  edited,
  expectOwned,
  type Keys,
  type Owned,
  pathsUnder,
  planted,
  residueOf,
} from "../../census/record-contract.ts";
import { WORKSPACE } from "../harness/foreign.ts";
import { fixture, fixtureDocument, type RowsFixture } from "../harness/store.ts";

const NS = VERBATIM_EXTENSION_NAMESPACE;

const PROFILE = fixture<Profile>("profile.json");

// The profile with its tool exemplar marked executed, which the fixture's rows are not, so an edited call's flag
// shows where it came from.
const PROFILE_EXECUTED: Profile = {
  ...PROFILE,
  exemplars: {
    ...PROFILE.exemplars,
    "part.tool": { ...(PROFILE.exemplars["part.tool"] as JsonObject), executed: true },
  },
};

const CHILD2 = "msg_example00000000000000child2";

const RECORD: Keys = ["extensions", NS, "record"];

const {
  header: headerKeys,
  step: stepKeys,
  part: partKeys,
  action: actionKeys,
} = pathsUnder(RECORD);

// The steps of the fixture's root session the cases read: the first response (a text part and a call), the
// second prompt, and the completed compaction.
const RESPONSE = 1;
const SECOND_PROMPT = 4;
const COMPLETED = 8;

// A leaf the writer owns on read back: a valid value planted there conflicts with what the writer derives, passes
// the walk unnamed, and comes back as the writer's own (the fixture's value, or `back`).
const OWNED: readonly Owned[] = [
  { label: "the session's project id", keys: headerKeys("project_id"), plant: "other-project" },
  {
    label: "a response row's creation",
    keys: stepKeys(RESPONSE, "time", "created"),
    plant: 1736935202999,
  },
  {
    label: "a response row's model id",
    keys: stepKeys(RESPONSE, "model", "id"),
    plant: "other-model",
  },
  { label: "a response row's finish", keys: stepKeys(RESPONSE, "finish"), plant: "length" },
  { label: "a response row's agent", keys: stepKeys(RESPONSE, "agent"), plant: "other" },
  { label: "a response row's part count", keys: stepKeys(RESPONSE, "parts"), plant: 9 },
  // The order is a floor: a sequence behind the idle row before it (28) comes back right after that row.
  {
    label: "a prompt row's sequence behind the row before it",
    keys: stepKeys(SECOND_PROMPT, "seq"),
    plant: 1,
    back: 29,
  },
  { label: "a compaction row's reason", keys: stepKeys(COMPLETED, "reason"), plant: "manual" },
  {
    label: "a compaction row's summary",
    keys: stepKeys(COMPLETED, "summary"),
    plant: "Other summary.",
  },
  { label: "a text part's ordinal", keys: partKeys(RESPONSE, 0, "ordinal"), plant: 5 },
  { label: "a call's id", keys: actionKeys(RESPONSE, 0, "id"), plant: "call_other" },
  { label: "a call's name", keys: actionKeys(RESPONSE, 0, "name"), plant: "other" },
  {
    label: "a call's run instant",
    keys: actionKeys(RESPONSE, 0, "time", "ran"),
    plant: 1736935202999,
  },
  {
    label: "a call's completion instant",
    keys: actionKeys(RESPONSE, 0, "time", "completed"),
    plant: 1736935202999,
  },
];

function walkPaths(document: SessionDocument): string[] {
  return unsupportedFields(document.trajectory, document.blobs).map((field) => field.path);
}

function editedStep(
  document: SessionDocument,
  step: number,
  edit: (step: Step) => Step,
): SessionDocument {
  return edited(document, ["trajectories", 0, "steps", step], edit);
}

// The document written under a scratch home and read back through the store, the home removed either way.
async function roundTrip(document: SessionDocument, profile = PROFILE): Promise<SessionDocument> {
  using home = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-contract-"));
  const files = await write(document, profile, { home: home.path, workspace: WORKSPACE });

  return await read(locate(home.path, files.sessionId));
}

// The fixture rows with the child's response holding `items` inline and its part rows gone.
function withInlineChild(items: readonly JsonObject[]): RowsFixture {
  const rows = fixture<RowsFixture>("session.json");

  return {
    ...rows,
    session_message: (rows.session_message ?? []).map((row) =>
      row.id === CHILD2 ? { ...row, data: { ...(row.data as JsonObject), content: items } } : row,
    ),
    session_part: (rows.session_part ?? []).filter((row) => row.message_id !== CHILD2),
  };
}

test.each(OWNED)(
  "$label: a valid conflicting value passes the walk unnamed and comes back as the writer's own",
  async (owned) =>
    expectOwned(await fixtureDocument(), owned, walkPaths, (document) => roundTrip(document)),
);

test("a call's executed flag rides while the call stands and takes the exemplar's with edited arguments", async () => {
  const pristine = await fixtureDocument();
  const executed = actionKeys(RESPONSE, 0, "executed");
  expect(at(pristine, executed)).toBe(false);

  expect(at(await roundTrip(pristine, PROFILE_EXECUTED), executed)).toBe(false);
  const changed = await roundTrip(
    editedStep(pristine, RESPONSE, (step) => ({
      ...step,
      actions: (step.actions ?? []).map((action) => ({
        ...action,
        arguments: { path: "/home/example/other.txt" },
      })),
    })),
    PROFILE_EXECUTED,
  );
  expect(at(changed, executed)).toBe(true);
});

test("a session usage column rides as read while the steps' usage is as read, a value no step sums to included, and moves by the edited step's difference otherwise", async () => {
  const pristine = await fixtureDocument();
  const column = headerKeys("tokens_output");
  const claimed = planted(pristine, column, 999);

  expect(at(await roundTrip(claimed), column)).toBe(999);
  const counted = await roundTrip(
    editedStep(claimed, RESPONSE, (step) => ({
      ...step,
      metrics: { ...step.metrics, output_tokens: 25 },
    })),
  );
  expect(at(counted, column)).toBe(1004);
});

residueOf("opencode", (residue) => {
  // The reader takes an inline item by its type with no check of the 2.6.7 union, so a tool item lacking its
  // state is a plain error and an item of another type reads as a data part; the reader would refuse each by the
  // message that holds it.
  residue.failing(
    "reader-inline",
    "an inline tool item without its state, and an inline item of a type outside the union, are refused naming their message",
    async () => {
      const outcomes = await Promise.allSettled([
        fixtureDocument(
          withInlineChild([
            { type: "tool", id: "call_x", name: "read", time: { created: 1736935212600 } },
          ]),
        ),
        fixtureDocument(
          withInlineChild([
            { type: "file", mime: "image/png", url: "file:///home/example/dot.png" },
          ]),
        ),
      ]);

      expect(
        outcomes.map(
          (outcome) =>
            outcome.status === "rejected" &&
            String((outcome.reason as Error).message).includes(CHILD2),
        ),
      ).toEqual([true, true]);
    },
  );

  // Two part records of one message naming the same ordinal pass the walk and come back renumbered; the walk
  // would name the repeat by its path.
  residue.failing(
    "part-ordinals",
    "a call's record naming the text part's ordinal is named on the first pass",
    async () => {
      const pristine = await fixtureDocument();
      const keys = actionKeys(RESPONSE, 0, "ordinal");
      expect(at(pristine, partKeys(RESPONSE, 0, "ordinal"))).toBe(0);
      const document = planted(pristine, keys, 0);

      expect(covered(walkPaths(document), keys.slice(2), undefined)).toBe(true);
    },
  );
});
