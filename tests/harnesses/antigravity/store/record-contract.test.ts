// The retained-record contract of this plug-in over the hand-authored conversation: the leaves the writer restamps
// on read back, a step's record riding whole while the step is unchanged since read and giving way to the exemplar's
// once it changed.
import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { setInUnsafe } from "@thi.ng/paths";
import { rootTrajectory } from "../../../../src/atif/document/model.ts";
import type { Step } from "../../../../src/atif/document/records.ts";
import { VERBATIM_EXTENSION_NAMESPACE } from "../../../../src/atif/document/records.ts";
import { harness } from "../../../../src/harnesses/antigravity/harness/harness.ts";
import { deriveRequest } from "../../../../src/harnesses/antigravity/request/derive.ts";
import { readTrajectory } from "../../../../src/harnesses/antigravity/session/read.ts";
import { writeTrajectory } from "../../../../src/harnesses/antigravity/session/write.ts";
import { unsupportedFields } from "../../../../src/harnesses/antigravity/walk/walk.ts";
import type { SessionDocument } from "../../../../src/harnesses/contract/records/records.ts";
import { variedLeaves } from "../../../../src/profile/build/variation.ts";
import { alignRequest, compareRequests } from "../../../../src/profile/measure/compare.ts";
import { spanNamer } from "../../../../src/profile/measure/unstable.ts";
import type { LiveRequest, Profile } from "../../../../src/profile/store/records.ts";
import { DIALECTS } from "../../../../src/request/dialects.ts";
import type { Request } from "../../../../src/request/records.ts";
import type { FieldKey } from "../../../../src/shared/json.ts";
import { placedAt } from "../../../helpers/contract/placement.ts";
import { ownProfile } from "../../../helpers/contract/profile-reads.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { unpinned } from "../../../helpers/profile/census.ts";
import {
  at,
  edited,
  expectOwned,
  type Keys,
  keysTo,
  type Owned,
  planted,
} from "../../census/record-contract.ts";
import { filledFor, fixtureDb, profileFixture, withScratch } from "../harness/shared.ts";

// Every test builds the conversation database and writes it, so the file runs under the store cap.
setDefaultTimeout(STORE_CAP);

const NS = VERBATIM_EXTENSION_NAMESPACE;

const WORKSPACE = "/home/user/project";

const OTHER_UUID = "00000000-0000-4000-8000-00000000ffff";

const RECORD: Keys = ["extensions", NS, "record"];

const { header: headerKeys, step: stepKeys, action: actionKeys } = keysTo(RECORD);

// The first model step of the fixture conversation, with its answered call.
const PLANNER = 1;

// The clock agy stamps into a turn's text, named by the `timestamp` rule of the unstable grammar.
const LOCAL_TIME = /The current local time is: (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:)(\d{2})/;

// A leaf the writer restamps on read back: a valid value planted there conflicts with what the writer derives,
// passes the walk unnamed, and comes back as the fixture's own. A step's column index also names the generator
// row the reader takes its model name from; off its row the step reads by the one name the rows give its
// placeholder (`model-name`), the same name, so it stays as read. `infoKeys` is a function declaration below,
// hoisted.
const OWNED: readonly Owned[] = [
  { label: "a step's column index", keys: stepKeys(PLANNER, "columns", "idx"), plant: 99 },
  { label: "a step's stamped index", keys: infoKeys(PLANNER, "step_index"), plant: 99 },
  {
    label: "a step's stamped trajectory id",
    keys: infoKeys(PLANNER, "trajectory_id"),
    plant: OTHER_UUID,
  },
  {
    label: "a step's stamped cascade id",
    keys: infoKeys(PLANNER, "cascade_id"),
    plant: OTHER_UUID,
  },
  { label: "a result's column index", keys: actionKeys(PLANNER, 0, "columns", "idx"), plant: 99 },
  {
    label: "the header row's trajectory id",
    keys: headerKeys("trajectory", "trajectory_id"),
    plant: OTHER_UUID,
  },
  {
    label: "the header row's cascade id",
    keys: headerKeys("trajectory", "cascade_id"),
    plant: OTHER_UUID,
  },
  {
    label: "the header's root conversation id",
    keys: headerKeys("metadata", "root_conversation_id"),
    plant: OTHER_UUID,
  },
];

function infoKeys(step: number, ...rest: FieldKey[]): Keys {
  return stepKeys(step, "payload", "metadata", "source_trajectory_step_info", ...rest);
}

function walkPaths(document: SessionDocument): string[] {
  return unsupportedFields(document.trajectory).map((field) => field.path);
}

// The document written under `dir` and read back.
async function roundTrip(
  document: SessionDocument,
  profile: Profile,
  dir: string,
): Promise<SessionDocument> {
  const written = await writeTrajectory(document, profile, placedAt(dir, WORKSPACE));

  return readTrajectory(written.paths[0] as string);
}

test.each(OWNED)(
  "$label: a valid conflicting value passes the walk unnamed and comes back as the writer's own",
  async (owned) => {
    const profile = profileFixture();
    await withScratch(async (dir) =>
      expectOwned(await readTrajectory(fixtureDb(dir)), owned, walkPaths, (document) =>
        roundTrip(document, profile, dir),
      ),
    );
  },
);

test("a step's record rides whole while the step is unchanged since read, its format column and a metadata field the reader never reads included, and gives way to the exemplar's once a part changed", async () => {
  // The fixture profile has no planner exemplar; one with a format and an execution id of its own tells the
  // exemplar's values from the renderer's bare fallback.
  const fixture = profileFixture();
  const profile: Profile = {
    ...fixture,
    exemplars: {
      ...fixture.exemplars,
      planner_response: {
        columns: { idx: 0, step_format: 2, has_subtrajectory: 0 },
        payload: {
          type: "CORTEX_STEP_TYPE_PLANNER_RESPONSE",
          status: "CORTEX_STEP_STATUS_DONE",
          metadata: { source: "CORTEX_STEP_SOURCE_MODEL", execution_id: "exemplar-exec" },
          planner_response: {},
        },
      },
    },
  };
  const format = stepKeys(PLANNER, "columns", "step_format");
  const execution = stepKeys(PLANNER, "payload", "metadata", "execution_id");
  await withScratch(async (dir) => {
    const pristine = await readTrajectory(fixtureDb(dir));
    const document = planted(planted(pristine, format, 1), execution, "exec-1");
    expect(walkPaths(document)).toEqual([]);

    const same = await roundTrip(document, profile, join(dir, "same"));
    expect([at(same, format), at(same, execution)]).toEqual([1, "exec-1"]);

    const changed = await roundTrip(
      edited<Step>(document, ["trajectories", 0, "steps", PLANNER], (step) => ({
        ...step,
        content: (step.content ?? []).map((part) =>
          part.type === "text" ? { ...part, text: "Reading it now." } : part,
        ),
      })),
      profile,
      join(dir, "changed"),
    );
    expect([at(changed, format), at(changed, execution)]).toEqual([2, "exemplar-exec"]);
    const text = changed.trajectory.trajectories[0]?.steps[PLANNER]?.content?.find(
      (part) => part.type === "text",
    );
    expect(text?.type === "text" ? text.text : undefined).toBe("Reading it now.");
  });
});

// The check compares one live run with the derived request and passes no message spans, so the clock agy stamps
// into a turn is held there by the leaf the plug-in declares alone; the spans the build names between two runs
// settle the same pair. The closure is the check's wiring, which the release tier measures; the mechanism it reuses
// is held here, with a namer of no grammar as the control that the pair differs.
test("a live turn that differs from the derived one inside its clock stamp alone compares clean under the check's empty spans by the declared leaf, and under the spans the plug-in's grammar names for the pair", async () => {
  const fixture = profileFixture();
  const dialect = DIALECTS["openai-chat"];
  await withScratch(async (dir) => {
    const home = join(dir, "home");
    const workspace = join(dir, "workspace");
    mkdirSync(home, { recursive: true });
    mkdirSync(workspace, { recursive: true });
    const placement = placedAt(home, workspace);
    const document = await readTrajectory(fixtureDb(dir));
    const { profile, values } = filledFor(fixture, document, placement);
    const derived = deriveRequest(
      document,
      ownProfile(profile),
      { type: "user", text: "Say hello." },
      placement,
      values,
    );
    // The clock is stamped into the first turn's wrapping and the resume notices too; the new turn's is the last.
    const stamped = (derived.messages ?? []).flatMap((message, m) =>
      message.parts.flatMap((part, p) =>
        part.type === "text" && LOCAL_TIME.test(part.text) ? [{ m, p, text: part.text }] : [],
      ),
    );
    const [last] = stamped.slice(-1);
    if (last === undefined) throw new Error("the derived request stamps no clock");
    const later = last.text.replace(
      LOCAL_TIME,
      (_, head: string, seconds: string) =>
        `The current local time is: ${head}${seconds === "59" ? "58" : "59"}`,
    );
    expect(later).not.toBe(last.text);
    const live = setInUnsafe(
      derived,
      ["messages", last.m, "parts", last.p, "text"],
      later,
    ) as Request;
    const captured = { request: live, body: JSON.stringify(dialect.render(live)) };

    const alignment = alignRequest(derived, rootTrajectory(document.trajectory));
    const silent = {
      unstable: { paths: [], namer: { unstableSpan: spanNamer([]) } },
      owned: harness.owned,
      history: "resumed" as const,
    };
    const standing = compareRequests(derived, captured, profile.prompt, dialect, silent, alignment);
    expect(standing.entries.length).toBeGreaterThan(0);
    const none = { ...silent, unstable: { paths: [], namer: harness } };
    const declared = compareRequests(derived, captured, profile.prompt, dialect, none, alignment);
    expect(declared.entries).toEqual([]);

    const liveOf = (request: Request): LiveRequest => ({
      query: request.query,
      headers: request.headers,
      body: dialect.render(request),
    });
    const leaves = variedLeaves(
      harness,
      { live: liveOf(derived), values: unpinned(values), sessionId: "" },
      { live: liveOf(live), values: unpinned(values), sessionId: "" },
    );
    expect(leaves.map((leaf) => leaf.named.map((span) => span.kind))).toEqual([["timestamp"]]);
    const known = {
      ...silent,
      unstable: { paths: leaves.map((leaf) => leaf.path), namer: harness },
    };
    const named = compareRequests(derived, captured, profile.prompt, dialect, known, alignment);
    expect(named.entries).toEqual([]);
  });
});

// The writer restamps a record's source_trajectory_step_info with the three stamp keys alone, so any other key
// agy stored there is lost on every write; a kept step would carry it back.
test("a metadata_index under a kept step's stamp rides through a write", async () => {
  const profile = profileFixture();
  const keys = infoKeys(PLANNER, "metadata_index");
  await withScratch(async (dir) => {
    const document = planted(await readTrajectory(fixtureDb(dir)), keys, 3);
    expect(walkPaths(document)).toEqual([]);

    const back = await roundTrip(document, profile, dir);
    expect(at(back, keys)).toBe(3);
  });
});
