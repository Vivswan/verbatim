// The retained-record contract of this plug-in over the hand-authored conversation: the leaves the writer restamps
// on read back, a step's record riding whole while the step is unchanged since read and giving way to the exemplar's
// once it changed, and the open GAPS rows the contract leaves, each with the test that would close it.
import { expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { setInUnsafe } from "@thi.ng/paths";
import { rootTrajectory } from "../../../../src/atif/document/model.ts";
import type { Step } from "../../../../src/atif/document/records.ts";
import { VERBATIM_EXTENSION_NAMESPACE } from "../../../../src/atif/document/records.ts";
import { harness } from "../../../../src/harnesses/antigravity/harness/harness.ts";
import type { StoredToolCall } from "../../../../src/harnesses/antigravity/harness/records.ts";
import { deriveRequest } from "../../../../src/harnesses/antigravity/request/request.ts";
import { readTrajectory } from "../../../../src/harnesses/antigravity/session/read.ts";
import { unsupportedFields } from "../../../../src/harnesses/antigravity/session/unsupported.ts";
import { writeTrajectory } from "../../../../src/harnesses/antigravity/session/write.ts";
import { writeConversation } from "../../../../src/harnesses/antigravity/store/store.ts";
import type { FieldKey, SessionDocument } from "../../../../src/harnesses/contract/records.ts";
import { variedParts } from "../../../../src/profile/build/build.ts";
import { alignRequest, compareRequests } from "../../../../src/profile/measure/compare.ts";
import type { Profile } from "../../../../src/profile/store/records.ts";
import { DIALECTS } from "../../../../src/request/dialects.ts";
import type { Request } from "../../../../src/request/records.ts";
import { readFixture } from "../../../fixtures/sessions/antigravity/build.ts";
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
import {
  CONVERSATION,
  filledFor,
  fixtureDb,
  profileFixture,
  withScratch,
} from "../harness/shared.ts";

const NS = VERBATIM_EXTENSION_NAMESPACE;

const WORKSPACE = "/home/user/project";

const OTHER_UUID = "00000000-0000-4000-8000-00000000ffff";

const RECORD: Keys = ["extensions", NS, "record"];

const { header: headerKeys, step: stepKeys, action: actionKeys } = pathsUnder(RECORD);

// The first model step of the fixture conversation, with its answered call.
const PLANNER = 1;

// The clock agy stamps into a turn's text, named by the `timestamp` rule of the unstable grammar.
const LOCAL_TIME = /The current local time is: (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:)(\d{2})/;

// A leaf the writer restamps on read back: a valid value planted there conflicts with what the writer derives,
// passes the walk unnamed, and comes back as the fixture's own. `infoKeys` is a function declaration
// below, hoisted.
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
  const written = await writeTrajectory(document, profile, { home: dir, workspace: WORKSPACE });

  return readTrajectory(written.paths[0] as string);
}

test.each(OWNED)(
  "$label: a valid conflicting value passes the walk unnamed and comes back as the writer's own",
  async (owned) => {
    const profile = await profileFixture();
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
  const fixture = await profileFixture();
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

residueOf("antigravity", (residue) => {
  // Two calls under one id in a planner step read by position to a document ATIF rejects, so the refusal lands
  // after the read; the reader would refuse the step by name at the boundary. Closing supersedes the positive case
  // in session/read.test.ts (the same doubled call, two actions by position), which then needs distinct ids.
  residue.failing(
    "duplicate-call-ids",
    "a planner step making two calls under one id is refused by the reader, naming the id",
    async () => {
      await withScratch(async (dir) => {
        const conversation = structuredClone(readFixture(CONVERSATION));
        const response = conversation.steps[PLANNER]?.payload.planner_response as
          | { tool_calls: StoredToolCall[] }
          | undefined;
        const [call] = response?.tool_calls ?? [];
        if (response === undefined || call === undefined) {
          throw new Error("the fixture's planner step makes no call");
        }
        response.tool_calls = [
          call,
          { ...call, arguments_json: '{"Path":"/home/user/project/other.txt"}' },
        ];
        const path = join(dir, "doubled.db");
        writeConversation(path, conversation);

        await expect(readTrajectory(path)).rejects.toThrow(call.id);
      });
    },
  );

  // The check compares one live run with the derived request and passes no message spans, so the clock agy stamps
  // into a turn is a remainder there; the spans the build names between two runs settle the same pair. The closure
  // is the check's wiring, which the end-to-end tier measures; the mechanism it reuses is held here.
  residue.test(
    "messages",
    "a live turn that differs from the derived one inside its clock stamp alone remains under the check's empty spans, and compares clean under the spans the plug-in's grammar names for the pair",
    async () => {
      const fixture = await profileFixture();
      const dialect = DIALECTS["openai-chat"];
      await withScratch(async (dir) => {
        const home = join(dir, "home");
        const workspace = join(dir, "workspace");
        mkdirSync(home, { recursive: true });
        mkdirSync(workspace, { recursive: true });
        const placement = { home, osHome: home, workspace };
        const document = await readTrajectory(fixtureDb(dir));
        const { profile, values } = filledFor(fixture, document, placement);
        const derived = deriveRequest(
          document,
          profile,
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
        const unnamed = compareRequests(derived, captured, profile.prompt, dialect, [], alignment);
        expect(unnamed.entries.length).toBeGreaterThan(0);

        const parts = variedParts(harness, { request: derived, values }, { request: live, values });
        expect(parts.map((part) => part.named.map((span) => span.kind))).toEqual([["timestamp"]]);
        const named = compareRequests(derived, captured, profile.prompt, dialect, parts, alignment);
        expect(named.entries).toEqual([]);
      });
    },
  );

  // The writer restamps a record's source_trajectory_step_info with the three stamp keys alone, so any other key
  // agy stored there is lost on every write; a kept step would carry it back.
  residue.failing(
    "metadata-index",
    "a metadata_index under a kept step's stamp rides through a write",
    async () => {
      const profile = await profileFixture();
      const keys = infoKeys(PLANNER, "metadata_index");
      await withScratch(async (dir) => {
        const document = planted(await readTrajectory(fixtureDb(dir)), keys, 3);
        expect(walkPaths(document)).toEqual([]);

        const back = await roundTrip(document, profile, dir);
        expect(at(back, keys)).toBe(3);
      });
    },
  );
});
