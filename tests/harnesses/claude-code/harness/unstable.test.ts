// An unstable span is named by the token the store's grammar owns around it on both sides, with the kind of its
// GAPS.md row: the word diff hands the build a fragment (the seconds of a clock, the tail of a uuid), a kind with no
// row fails the release tier's GAPS check, and a place no grammar holds fails the build naming both runs' slices.
// The launcher-owned declaration is the other grammar the comparison reads: a terminal session's `cli` entrypoint,
// which a headless resume rewrites to `sdk-cli` at all three sites (the body's two measured on 2.1.353, the
// user-agent's on 2.1.358), would otherwise fail every check of such a session.
import { expect, setDefaultTimeout, test } from "bun:test";
import { deleteInUnsafe, setInUnsafe, updateIn } from "@thi.ng/paths";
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
import type { Profile } from "../../../../src/profile/store/records.ts";
import { DIALECTS } from "../../../../src/request/dialects.ts";
import type { Message, Request } from "../../../../src/request/records.ts";
import type { JsonObject } from "../../../../src/shared/json.ts";
import { fenceStart, placedAt } from "../../../helpers/contract/placement.ts";
import { ownProfile, underProfile } from "../../../helpers/contract/profile-reads.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { recorderEndpointOf } from "../../../helpers/launch/endpoints.ts";
import { vary } from "../../../helpers/profile/variation.ts";
import { gapRows } from "../../../helpers/repo/gaps_rows.ts";
import {
  FULL_SESSION,
  fixtureValues,
  foreignDocument,
  profile,
  rowsOf,
  unplaced,
  WORKSPACE,
  withScratch,
} from "./fixtures.ts";

setDefaultTimeout(STORE_CAP);

const ANTHROPIC = DIALECTS.anthropic;
const RECORDER = recorderEndpointOf(harness, "probe-model");
// The compare's own alignment is not under test, so the prompt is empty and no block is aligned.
const NO_PROMPT = { text: "", unstable: [] };
const UNPLACED = { system: [], messages: [], parts: [] };

// The live request a headless resume of `derived` would send, as the fence showed one: the entrypoint `sdk-cli` at
// all three sites, `edit` applied to the user_id member and `agent` to the user-agent besides.
function headless(
  derived: Request,
  edit: (member: Record<string, string>) => Record<string, string> = (member) => member,
  agent: (header: string) => string = (header) => header,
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
  const head = {
    ...derived,
    headers: {
      ...derived.headers,
      "user-agent": agent(
        String(derived.headers["user-agent"]).replace("(external, cli)", "(external, sdk-cli)"),
      ),
    },
  };

  return { request: ANTHROPIC.parse(wire, derived.harness, head), body: JSON.stringify(wire) };
}

// The entrypoint at a request's three sites: the billing header's clause, the user_id member, and the user-agent
// header's clause.
function sites(request: Request): [string | undefined, string, string | undefined] {
  const rendered = ANTHROPIC.render(request) as JsonObject;
  const header = String((rendered.system as JsonObject[])[0]?.text);
  const member = JSON.parse(String((rendered.metadata as JsonObject).user_id)) as JsonObject;

  return [
    /cc_entrypoint=([^;]*);/.exec(header)?.[1],
    String(member.cc_entrypoint),
    /\(external, ([^)]*)\)/.exec(request.headers["user-agent"] ?? "")?.[1],
  ];
}

// The fixture profile with its user-agent edited: a clause after the parenthetical, which the derive leaves as it
// stands, or a one-field parenthetical ahead of the entrypoint clause.
function profileWithAgent(edit: (agent: string) => string): Profile {
  return updateIn(profile(), ["request", "turn", "headers", "user-agent"], edit);
}

// Measured in the fence (the body's two sites on 2.1.353, the user-agent's on 2.1.358): the three sites always agree,
// the binary carrying its entrypoint variable into each, so the derive prints the rows' value at all three and the
// comparison owns that word alone; a document from elsewhere has no rows, and the profile's own, the headless
// launcher's, stands.
test("cli prints at all three sites with the user-agent's tail kept; a headless sdk-cli is the launcher's own alone; a moved device id or user type, an added or changed later clause, or an entrypoint clause after a one-field clause is drift", async () => {
  await withScratch(async (scratch) => {
    const placement = placedAt(scratch, WORKSPACE);
    const turn = { type: "user", text: "And now?" } as const;
    const session = await readSession(FULL_SESSION);
    const derived = deriveRequest(
      session,
      ownProfile(profile()),
      turn,
      placement,
      fixtureValues(placement),
    );
    const suffixed = deriveRequest(
      session,
      ownProfile(profileWithAgent((agent) => `${agent} example-sdk/1.0.0`)),
      turn,
      placement,
      fixtureValues(placement),
    );
    const own = placedAt(scratch, scratch);
    const foreign = deriveRequest(
      unplaced(foreignDocument()),
      ownProfile(profile()),
      turn,
      own,
      fixtureValues(own),
    );
    const setAside = {
      unstable: { paths: [], namer: harness },
      owned: harness.owned,
      history: "resumed" as const,
    };
    expect(sites(derived)).toEqual(["cli", "cli", "cli"]);
    expect(suffixed.headers["user-agent"]).toBe(
      "example-cli/2.1.353 (external, cli) example-sdk/1.0.0",
    );
    expect(sites(foreign)).toEqual(["sdk-cli", "sdk-cli", "sdk-cli"]);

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
      { kind: "entrypoint", path: "headers.user-agent" },
    ]);
    expect(owned.report).toBe(
      "launcher-owned: entrypoint at body.metadata.user_id, body.system[0].text, headers.user-agent\n",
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
    expect(moved.launcherOwned).toEqual([
      { kind: "entrypoint", path: "body.system[0].text" },
      { kind: "entrypoint", path: "headers.user-agent" },
    ]);

    const retyped = compareRequests(
      derived,
      headless(derived, undefined, (header) => header.replace("(external,", "(internal,")),
      NO_PROMPT,
      ANTHROPIC,
      setAside,
      UNPLACED,
    );
    expect(retyped.entries.map((entry) => entry.path)).toEqual(["headers.user-agent"]);
    expect(retyped.launcherOwned).toEqual([
      { kind: "entrypoint", path: "body.metadata.user_id" },
      { kind: "entrypoint", path: "body.system[0].text" },
    ]);

    const appended = compareRequests(
      foreign,
      headless(foreign, undefined, (header) => header.replace(")", ", extra)")),
      NO_PROMPT,
      ANTHROPIC,
      setAside,
      UNPLACED,
    );
    expect(appended.entries.map((entry) => entry.path)).toEqual(["headers.user-agent"]);
    expect(appended.launcherOwned).toEqual([]);

    const clauses = deriveRequest(
      session,
      ownProfile(profileWithAgent((agent) => `${agent} example-sdk/1.0.0 (linux, x64)`)),
      turn,
      placement,
      fixtureValues(placement),
    );
    const behind = compareRequests(
      clauses,
      headless(clauses),
      NO_PROMPT,
      ANTHROPIC,
      setAside,
      UNPLACED,
    );
    expect(behind.entries).toEqual([]);
    expect(behind.launcherOwned.map((leaf) => leaf.path)).toEqual([
      "body.metadata.user_id",
      "body.system[0].text",
      "headers.user-agent",
    ]);

    const rebuilt = compareRequests(
      clauses,
      headless(clauses, undefined, (header) => header.replace("x64", "arm64")),
      NO_PROMPT,
      ANTHROPIC,
      setAside,
      UNPLACED,
    );
    expect(rebuilt.entries.map((entry) => entry.path)).toEqual(["headers.user-agent"]);
    expect(rebuilt.launcherOwned).toEqual([
      { kind: "entrypoint", path: "body.metadata.user_id" },
      { kind: "entrypoint", path: "body.system[0].text" },
    ]);

    // A one-field first clause: the fill leaves the header as measured, and an entrypoint word changed in a later
    // clause is drift.
    const shifted = deriveRequest(
      session,
      ownProfile(profileWithAgent((agent) => agent.replace(" (", " (linux) example-sdk/1.0.0 ("))),
      turn,
      placement,
      fixtureValues(placement),
    );
    const unowned = compareRequests(
      shifted,
      headless(shifted, undefined, (header) => header.replace("sdk-cli", "cli")),
      NO_PROMPT,
      ANTHROPIC,
      setAside,
      UNPLACED,
    );
    expect(shifted.headers["user-agent"]).toBe(
      "example-cli/2.1.353 (linux) example-sdk/1.0.0 (external, sdk-cli)",
    );
    expect(unowned.entries.map((entry) => entry.path)).toEqual(["headers.user-agent"]);
    expect(unowned.launcherOwned).toEqual([
      { kind: "entrypoint", path: "body.metadata.user_id" },
      { kind: "entrypoint", path: "body.system[0].text" },
    ]);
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
  {
    first: "Full output saved to: /h/.claude/projects/-w/s/tool-results/b0exampl1.txt\n",
    second: "Full output saved to: /h/.claude/projects/-w/s/tool-results/b0exampl2.txt\n",
    named: { start: 47, end: 73, kind: "persisted-name" },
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
  {
    first: "saved to: /s/tool-results/x0exampl1.txt",
    second: "saved to: /s/tool-results/x0exampl2.txt",
  },
])("$first against $second names nothing, the control for the naming", ({ first, second }) => {
  expect(unstableSpan(vary(first, second))).toBeUndefined();
});

// The first chain row the writer emits decides what the launcher hands the binary, and the derive prints the same
// value at all three sites through the writer's own row plan, on the document as `to` writes it: the retained row's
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
  "$case: the derive's three sites, the written file's first chain row, and the variable env hands the binary all carry $entrypoint",
  async ({ edit, entrypoint }) => {
    await withScratch(async (scratch) => {
      const placement = placedAt(scratch, WORKSPACE);
      const given = edit(await readSession(FULL_SESSION));
      const turn = { type: "user", text: "And now?" } as const;

      const fixture = profile();
      const { written, document } = await writeSession(
        harness,
        given,
        fixture,
        placement,
        underProfile(fixture),
        { drop: true },
      );
      const derived = deriveRequest(
        document,
        ownProfile(fixture),
        turn,
        placement,
        fixtureValues(placement),
      );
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
        environment: fenceStart(scratch, "/tmp/example-temp"),
      });

      expect(sites(derived)).toEqual([entrypoint, entrypoint, entrypoint]);
      expect(first?.entrypoint).toBe(entrypoint);
      expect(variables).toMatchObject({ CLAUDE_CODE_ENTRYPOINT: entrypoint });
    });
  },
);

// The skills listing announced again on a later turn of one process, where a rescan lands before the request goes
// out, is the one message the plug-in declares the harness adds on its own timing: the comparison lifts it off a
// live request in both shapes the harness sends it, its own system message after the user's text with the turn's
// cache mark moved onto it, or its text joined to the budget turn's, bare or inside a system-reminder, beyond the
// opening's listing the derive renders, and its kind has its row; the same text under the user's role, sent by the
// derive alone, half-wrapped, or under the resumed history is drift.
test("the re-announced skills listing is lifted off the live request as its own system message or joined to the budget turn, wrapped or bare, under its GAPS kind; under the user's role, from the derive alone, half-wrapped, or resumed it is drift", () => {
  const listing =
    "The following skills are available for use with the Skill tool:\n\n- greet: Say hello in style\n- notes: Keep the notes";
  const wrapped = `<system-reminder>\n${listing}\n</system-reminder>`;
  const budget = "<total_tokens>15000000 tokens left</total_tokens>";
  const mark = { cache_control: { type: "ephemeral" } };
  const setAside = {
    unstable: { paths: [], namer: harness },
    owned: harness.owned,
    history: "continuous" as const,
  };
  // The opening's listing as the derive renders it and as the harness sends it, bare.
  const opening: Message = {
    role: "user",
    parts: [{ type: "text", text: listing }],
    extras: { role: "system" },
  };
  const openingWire: JsonObject = { role: "system", content: listing };
  const asSystem = (text: string): Message => ({
    role: "user",
    parts: [{ type: "text", text, extras: mark }],
    extras: { role: "system" },
  });
  const base: Request = {
    harness: { name: "claude-code", version: "2.1.358" },
    dialect: "anthropic",
    query: "",
    headers: {},
    model: "claude-sonnet-5-6",
    system: [{ text: "You are a coding agent." }],
    messages: [
      opening,
      { role: "user", parts: [{ type: "text", text: "greet me", extras: mark }] },
    ],
    params: { max_tokens: 1024 },
  };
  const budgeted: Request = {
    ...base,
    messages: [
      opening,
      { role: "user", parts: [{ type: "text", text: "greet me" }] },
      asSystem(budget),
    ],
  };
  const liveOf = (derived: Request, messages: JsonObject[]): { request: Request; body: string } => {
    const wire = { ...(ANTHROPIC.render(derived) as JsonObject), messages };
    return { request: ANTHROPIC.parse(wire, derived.harness, derived), body: JSON.stringify(wire) };
  };
  const remainder = (derived: Request, messages: JsonObject[]) =>
    compareRequests(derived, liveOf(derived, messages), NO_PROMPT, ANTHROPIC, setAside, UNPLACED);
  const own = (text: string, role = "system"): JsonObject[] => [
    openingWire,
    { role: "user", content: "greet me" },
    { role, content: [{ type: "text", text, ...mark }] },
  ];

  expect(harness.unstableSpan.kinds).toContain("skill-listing");
  expect(gapRows("claude-code", "unstable").has("skill-listing")).toBe(true);
  for (const text of [listing, wrapped]) {
    const lifted = remainder(base, own(text));
    expect(lifted.gaps).toEqual([]);
    expect(lifted.lifted).toEqual([
      {
        kind: "skill-listing",
        path: "body.messages[2]",
        text,
        span: { start: 0, end: text.length },
      },
    ]);
    expect(lifted.report).toBe("unstable: skill-listing at body.messages[2]\n");
    const after = `${budget}\n\n${text}`;
    const cut = remainder(budgeted, own(after));
    expect(cut.gaps).toEqual([]);
    expect(cut.lifted).toEqual([
      {
        kind: "skill-listing",
        path: "body.messages[2].content[0].text",
        text: after,
        span: { start: budget.length + 2, end: after.length },
      },
    ]);
  }
  expect(remainder(base, own(listing, "user")).gaps.map((gap) => gap.kind)).toEqual(["messages"]);
  const announcing: Request = {
    ...base,
    messages: [
      opening,
      { role: "user", parts: [{ type: "text", text: "greet me" }] },
      asSystem(listing),
    ],
  };
  expect(
    remainder(announcing, [
      openingWire,
      { role: "user", content: [{ type: "text", text: "greet me", ...mark }] },
    ]).gaps.map((gap) => gap.kind),
  ).toEqual(["messages"]);
  // One tag without the other is no listing the harness sends; a resume reads the harness's row, so under the
  // resumed history the same live is the derive's difference.
  for (const half of [`<system-reminder>\n${listing}`, `${listing}\n</system-reminder>`]) {
    expect(remainder(base, own(half)).gaps.map((gap) => gap.kind)).toEqual(["messages"]);
  }
  expect(
    compareRequests(
      base,
      liveOf(base, own(listing)),
      NO_PROMPT,
      ANTHROPIC,
      { ...setAside, history: "resumed" },
      UNPLACED,
    ).gaps.map((gap) => gap.kind),
  ).toEqual(["messages"]);
});
