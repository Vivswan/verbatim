// An unstable span is named by the token the store's grammar owns around it on both sides, with the kind of its
// GAPS.md row: the word diff hands the build a fragment (the seconds of a clock, the tail of a uuid), a kind with no
// row fails the release tier's GAPS check, and a place no grammar holds fails the build naming both runs' slices.
// The launcher-owned declaration is the other grammar the comparison reads: a terminal session's `cli` entrypoint,
// which a headless resume rewrites to `sdk-cli` at both sites (measured on 2.1.353), would otherwise fail every
// check of such a session.
import { expect, test } from "bun:test";
import { deleteInUnsafe, setInUnsafe } from "@thi.ng/paths";
import { harness } from "../../../../src/harnesses/claude-code/harness/harness.ts";
import type { Row } from "../../../../src/harnesses/claude-code/harness/records.ts";
import { unstableSpan } from "../../../../src/harnesses/claude-code/harness/unstable.ts";
import { env } from "../../../../src/harnesses/claude-code/launch/launch.ts";
import { deriveRequest } from "../../../../src/harnesses/claude-code/request/derive.ts";
import { readSession } from "../../../../src/harnesses/claude-code/session/read.ts";
import { firstChainRow } from "../../../../src/harnesses/claude-code/store/rows.ts";
import { writeSession } from "../../../../src/harnesses/contract/harness/harness.ts";
import type { SessionDocument } from "../../../../src/harnesses/contract/records/records.ts";
import { compareRequests } from "../../../../src/profile/measure/compare.ts";
import { DIALECTS } from "../../../../src/request/dialects.ts";
import type { Request } from "../../../../src/request/records.ts";
import type { JsonObject } from "../../../../src/shared/json.ts";
import { recorderEndpointOf } from "../../../helpers/launch/endpoints.ts";
import { underProfile } from "../../../helpers/profile/fixtures.ts";
import { vary } from "../../../helpers/profile/variation.ts";
import { gapRows } from "../../../helpers/repo/gaps_rows.ts";
import {
  FULL_SESSION,
  fixtureValues,
  foreignDocument,
  profile,
  rowsOf,
  WORKSPACE,
  withScratch,
} from "./fixtures.ts";

const ANTHROPIC = DIALECTS.anthropic;
const RECORDER = recorderEndpointOf(harness, "probe-model");
// The compare's own alignment is not under test, so the prompt is empty and no block is aligned.
const NO_PROMPT = { text: "", unstable: [] };
const UNPLACED = { system: [], messages: [], parts: [] };

// The live body a headless resume of `derived` would send, as the fence showed one: the entrypoint `sdk-cli` at
// both sites, and `edit` applied to the user_id member besides.
function headless(
  derived: Request,
  edit: (member: Record<string, string>) => Record<string, string> = (member) => member,
): { request: Request; body: string } {
  const rendered = ANTHROPIC.render(derived) as JsonObject;
  const [header, ...rest] = rendered.system as JsonObject[];
  const member = JSON.parse(String((rendered.metadata as JsonObject).user_id)) as Record<
    string,
    string
  >;
  const wire = {
    ...rendered,
    system: [
      {
        ...header,
        text: String(header?.text).replace("cc_entrypoint=cli;", "cc_entrypoint=sdk-cli;"),
      },
      ...rest,
    ],
    metadata: { user_id: JSON.stringify(edit({ ...member, cc_entrypoint: "sdk-cli" })) },
  };

  return { request: ANTHROPIC.parse(wire, derived.harness, derived), body: JSON.stringify(wire) };
}

// The entrypoint at a request's two sites: the billing header's clause and the user_id member.
function sites(request: Request): [string | undefined, string] {
  const rendered = ANTHROPIC.render(request) as JsonObject;
  const header = String((rendered.system as JsonObject[])[0]?.text);
  const member = JSON.parse(String((rendered.metadata as JsonObject).user_id)) as JsonObject;

  return [/cc_entrypoint=([^;]*);/.exec(header)?.[1], String(member.cc_entrypoint)];
}

// Measured on 2.1.353 in the fence: the two sites always agree, the binary carrying its entrypoint variable into
// both, so the derive prints the rows' value at both; a document from elsewhere has no rows, and the profile's own,
// the headless launcher's, stands.
test("the full fixture's cli is printed at both sites, a document from elsewhere gets the profile's sdk-cli; a headless resume's sdk-cli reads as the launcher's own and nothing else, a device id moved beside it still drift", async () => {
  await withScratch(async (scratch) => {
    const placement = { home: scratch, userHome: scratch, workspace: WORKSPACE, tree: WORKSPACE };
    const turn = { type: "user", text: "And now?" } as const;
    const derived = deriveRequest(
      await readSession(FULL_SESSION),
      profile(),
      turn,
      placement,
      fixtureValues(placement),
    );
    const own = { home: scratch, userHome: scratch, workspace: scratch, tree: scratch };
    const foreign = deriveRequest(foreignDocument(), profile(), turn, own, fixtureValues(own));
    const setAside = { unstable: { paths: [], namer: harness }, owned: harness.owned };
    expect(sites(derived)).toEqual(["cli", "cli"]);
    expect(sites(foreign)).toEqual(["sdk-cli", "sdk-cli"]);

    const owned = compareRequests(
      derived,
      headless(derived),
      NO_PROMPT,
      ANTHROPIC,
      setAside,
      UNPLACED,
    );
    expect(owned.entries).toEqual([]);
    expect(owned.launcherOwned).toEqual([
      { kind: "entrypoint", path: "body.metadata.user_id" },
      { kind: "entrypoint", path: "body.system[0].text" },
    ]);
    expect(owned.report).toBe(
      "launcher-owned: entrypoint at body.metadata.user_id, body.system[0].text\n",
    );

    const moved = compareRequests(
      derived,
      headless(derived, (member) => ({ ...member, device_id: "another-device" })),
      NO_PROMPT,
      ANTHROPIC,
      setAside,
      UNPLACED,
    );
    expect(moved.entries.map((entry) => entry.path)).toEqual(["body.metadata.user_id"]);
    expect(moved.launcherOwned).toEqual([{ kind: "entrypoint", path: "body.system[0].text" }]);
  });
});

test.each([
  {
    first: "session 11111111-1111-4111-8111-111111111111 began",
    second: "session 11111111-1111-4111-8111-222222222222 began",
    named: { start: 8, end: 44, kind: "uuid" },
  },
  {
    first: "at 2026-03-04T09:00:07.000Z the run",
    second: "at 2026-03-04T09:00:12.000Z the run",
    named: { start: 3, end: 27, kind: "timestamp" },
  },
  {
    first:
      '<system-reminder>\nNote: the file "/w/notes.txt" was read or changed before this conversation was summarized. Its contents',
    second:
      '<system-reminder>\nNote: the file "/w/hello.sh" was read or changed before this conversation was summarized. Its contents',
    named: { start: 18, end: 107, kind: "file-reference" },
  },
])(
  "$first against $second is the token $named.start..$named.end, a $named.kind",
  ({ first, second, named }) => {
    expect(unstableSpan(vary(first, second))).toEqual(named);
    expect(gapRows("claude-code", "unstable").has(named.kind)).toBe(true);
  },
);

test.each([
  { first: "on Sat Dec 27 2026 the run", second: "on Sat Dec 28 2026 the run" },
  {
    first: "key ff11111111-1111-4111-8111-111111111111 here",
    second: "key ff11111111-1111-4111-8111-222222222222 here",
  },
])("$first against $second names nothing, the control for the naming", ({ first, second }) => {
  expect(unstableSpan(vary(first, second))).toBeUndefined();
});

// The first chain row the writer emits decides what the launcher hands the binary, and the derive prints the same
// value at both sites through the writer's own row plan, on the document as `to` writes it: the retained row's
// `cli` for the fixture as it is; the exemplar's `sdk-cli`, the launcher's own, where the first step brought no
// row, or where its source no longer maps to its retained row's kind, which the walk drops and the writer renders
// afresh, whatever the later rows carry.
const FIRST_STEP = ["trajectory", "trajectories", 0, "steps", 0] as const;
test.each([
  { case: "the fixture as it is", edit: (stored: SessionDocument) => stored, entrypoint: "cli" },
  {
    case: "the first step without a row of its own",
    edit: (stored: SessionDocument) =>
      deleteInUnsafe(stored, [...FIRST_STEP, "extensions"]) as SessionDocument,
    entrypoint: "sdk-cli",
  },
  {
    case: "the first step's source edited past its retained row's kind",
    edit: (stored: SessionDocument) =>
      setInUnsafe(stored, [...FIRST_STEP, "source"], "system") as SessionDocument,
    entrypoint: "sdk-cli",
  },
])(
  "$case: the derive's two sites, the written file's first chain row, and the variable env hands the binary all carry $entrypoint",
  async ({ edit, entrypoint }) => {
    await withScratch(async (scratch) => {
      const placement = { home: scratch, userHome: scratch, workspace: WORKSPACE, tree: WORKSPACE };
      const given = edit(await readSession(FULL_SESSION));
      const turn = { type: "user", text: "And now?" } as const;

      const fixture = profile();
      const { written, document } = await writeSession(
        harness,
        given,
        fixture,
        placement,
        underProfile(fixture),
        true,
      );
      const derived = deriveRequest(document, fixture, turn, placement, fixtureValues(placement));
      const first = firstChainRow(await rowsOf<Row>(written.paths[0] ?? ""));
      const variables = await env({
        endpoint: RECORDER,
        window: undefined,
        home: scratch,
        userHome: scratch,
        workspace: WORKSPACE,
        model: "probe-model",
        sessionId: written.sessionId,
        tempDir: "/tmp/example-temp",
        runtimeDir: "/tmp/example-runtime",
      });

      expect(sites(derived)).toEqual([entrypoint, entrypoint]);
      expect(first?.entrypoint).toBe(entrypoint);
      expect(variables).toMatchObject({ CLAUDE_CODE_ENTRYPOINT: entrypoint });
    });
  },
);
