// What the derived request would get wrong silently on an incremental window whose stored tool catalog moved:
// the hint, the declaration update, the namespace instructions, and the removal notice Codex sends (each
// measured in the fence on codex 0.179.0 with the probe's own rollout edited), their order among the other
// blocks, which of them is an item of its own and which joins a run (`merge_world_state_updates`), the hash a
// declaration is recorded under (`WorldStateHash::from_json`), the deferred namespaces listing a later turn
// carries, and the shapes no probe measured, each refused by name.
import { expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";
import { getInUnsafe, setInUnsafe } from "@thi.ng/paths";
import { omit } from "es-toolkit";
import { jsonl } from "js-jsonl";
import { apply as applyMergePatch } from "json-merge-patch";
import {
  catalogUpdates,
  declaredHashes,
  namespacesListing,
} from "../../../../src/harnesses/codex/resumed/catalog.ts";
import { read } from "../../../../src/harnesses/codex/session/read.ts";
import type {
  Placement,
  SessionDocument,
} from "../../../../src/harnesses/contract/records/records.ts";
import { freshDocument } from "../../../../src/profile/probe/runner/run.ts";
import type { JsonObject, JsonValue } from "../../../../src/shared/json.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { layUnder } from "../../../helpers/host/fs.ts";
import { planted, without } from "../../census/record-contract.ts";
import {
  FIXTURES,
  type Line,
  linesOf,
  ordinalOf,
  PROFILE,
  REVERTED,
  readFixtureDocument,
  withHome,
} from "../harness/fixtures.ts";
import {
  FRESH_THREAD,
  fresh,
  inputOf,
  isUuid,
  keptRollout,
  PLACEMENT,
  PROFILE_LITE,
  PROFILE_OPENAI,
  RECORDED,
  requestFor,
  settingsEvent,
  texts,
  withPlacement,
  worldStatePath,
} from "../request/helpers.ts";

setDefaultTimeout(STORE_CAP);

const HASH = (letter: string): string => letter.repeat(40);

// The wording measured on the wire for the granular exec mode's fragments (`incremental_tools.rs`).
const EXEC_UPDATE_HINT =
  "Use these definitions and namespace instructions with `functions.exec`. Each replaces its earlier version in full. Unlisted tools keep their latest definitions and `tools` methods.";
const EXEC_REMOVED_HEADER =
  "Listed `Tool:` entries are unavailable until redefined or rediscovered. `Namespace instructions:` removes guidance only. Unlisted entries are unchanged.";
const WRITE_STDIN = "Tool: tools.write_stdin";
const SLEEP = "Tool: tools.clock__sleep";
const CLOCK = "Namespace instructions: clock";
const GONE = "Tool: tools.gone_tool";
const EXEC_STATE = ["exemplars", "world_state", "payload", "state", "top_level_tools"];

// The wording measured on the wire, as `prompts/src/model_messages/incremental_tools.rs` bundles it.
const HINT =
  "This is an incremental tools update. Previously declared tools remain available for direct calls unless explicitly marked unavailable. If a tool is redefined here, its latest definition replaces the earlier one.";
const REMOVED =
  "The following namespaces are no longer available. Do not call tools in them unless those tools are declared in a later update:\n- extra\n\nThe following tools are no longer available. Do not call them:\n- functions.gone";
const CLOCK_INSTRUCTIONS =
  "Updated instructions for the clock namespace:\nTools for waiting on time.";
const ADDED_LISTING =
  "<tools>\nAdded deferred tool namespaces:\n- message_user: Ask the user questions.\n</tools>";

// A stored catalog, in the fixture's names: a namespace and a member the resumed world lacks, a member of a kept
// namespace it lacks, a kept member whose declaration changed.
const CHANGED_CATALOG = {
  extra: HASH("e"),
  "extra.lookup": HASH("d"),
  "functions.gone": HASH("c"),
  "functions.exec": HASH("f"),
};

function declarationOf(profile: typeof PROFILE_LITE): JsonObject[] {
  const input = profile.request.turn.body.input as JsonObject[];

  return input[0]?.tools as JsonObject[];
}

/** The lite profile's own `WithExec` snapshot. */
function recordedExec(): {
  tools: Record<string, string>;
  exec: Record<string, string>;
  exec_helpers: string;
} {
  return structuredClone(getInUnsafe(PROFILE_LITE, EXEC_STATE)) as ReturnType<typeof recordedExec>;
}

/** The exec catalog entry opening on `heading` in the lite profile's exec declaration, to the blank line before the next heading. */
function entryOf(heading: string): string {
  const [functions] = declarationOf(PROFILE_LITE) as [JsonObject];
  const [exec] = functions.tools as [JsonObject];
  const description = exec.description as string;
  const start = description.indexOf(heading);
  const end = description.indexOf("\n\n##", start + 1);

  return description.slice(start, end < 0 ? undefined : end);
}

const execUpdate = (...entries: string[]): unknown[] => [
  "developer",
  "msg_v7",
  `${EXEC_UPDATE_HINT}\n\n## Namespace: functions\n${entries.join("\n\n")}`,
];
const execRemoved = (...keys: string[]): unknown[] => [
  "developer",
  "msg_v7",
  `${EXEC_REMOVED_HEADER}\n- ${keys.join("\n- ")}`,
];

/** The document's stored catalog with `edits` merge-patched over it, a null removing a key. */
function withCatalog(
  document: SessionDocument,
  edits: Readonly<Record<string, string | null>>,
): SessionDocument {
  const path = [...worldStatePath(document, true), "top_level_tools"];
  const catalog = structuredClone(getInUnsafe(document.trajectory, path) as Record<string, string>);

  return planted(document, path, applyMergePatch(catalog, edits));
}

function derive(document: SessionDocument, placement: Placement = PLACEMENT) {
  return requestFor(document, PROFILE_LITE, { type: "user", text: "x" }, placement, RECORDED);
}

/** The items behind the last history item, each as its type, role, id prefix, and texts or declared tools. */
async function tail(
  document: SessionDocument,
  placement: Placement = PLACEMENT,
): Promise<unknown[]> {
  const request = await derive(document, placement);
  const input = inputOf(request);
  const history = input.findLastIndex((item) => item.role === "assistant");

  return input.slice(history + 1).map((item) => {
    const id = String(item.id);
    const prefix = `${id.split("_")[0]}_v${isUuid(id, 7, `${id.split("_")[0]}_`) ? 7 : "?"}`;
    if (item.type === "additional_tools") {
      const tools = item.tools as JsonObject[];

      return ["additional_tools", prefix, tools];
    }

    return [item.role, prefix, ...texts(item)];
  });
}

async function origins(document: SessionDocument): Promise<unknown[]> {
  const request = await derive(document);
  const history = (request.messages ?? []).findLastIndex(
    (message) => message.origin?.from !== "injected" && message.origin?.from !== "turn",
  );

  return (request.messages ?? []).slice(history + 1).map((message) => message.origin);
}

test("a declaration's hashes are Codex's: sha1 over the sorted-key compact JSON of each member and of the namespace header without its members, named as the fixture's stored world names them", async () => {
  const document = await readFixtureDocument("lite.jsonl");
  const stored = getInUnsafe(document.trajectory, [
    ...worldStatePath(document, true),
    "top_level_tools",
  ]);

  expect(Object.fromEntries(declaredHashes(declarationOf(PROFILE_LITE)))).toEqual(stored);
});

// The changed member is exec, which the granular exec mode (on by default since 0.180.0) declares last, after the
// removal notice, the hint before it (`append_exec_updates`, measured at 0.180.0).
test("a stored catalog with a gone namespace, a gone member and a changed exec draws the removal notice, the hint, the changed exec's declaration, then the added deferred namespace listing, each an item of its own before the turn", async () => {
  const document = await readFixtureDocument("lite.jsonl");
  const state = worldStatePath(document, true);
  const changed = planted(withCatalog(document, CHANGED_CATALOG), [...state, "tools"], {
    goals: "Tools in the goals namespace.",
  });
  const [functions] = declarationOf(PROFILE_LITE) as [JsonObject];
  const exec = (functions.tools as JsonObject[])[0];

  expect(await tail(changed)).toEqual([
    ["developer", "msg_v7", REMOVED],
    ["developer", "msg_v7", HINT],
    ["additional_tools", "at_v7", [{ ...functions, tools: [exec] }]],
    ["developer", "msg_v7", ADDED_LISTING],
    ["user", "msg_v7", "x"],
  ]);
  expect(await origins(changed)).toEqual([
    { from: "injected", kind: "tools_removed" },
    { from: "injected", kind: "tools_update_hint" },
    { from: "injected", kind: "additional_tools" },
    { from: "injected", kind: "tools" },
    { from: "turn" },
  ]);
});

// The granular exec mode's rules (`incremental_exec_tools`, on by default since 0.180.0; `append_exec_updates` in
// `top_level_tools.rs`), each measured at 0.180.0 on the probe's rollout with its stored world edited: the
// fragments' wording is the bundled one (`incremental_tools.rs`), an entry's text the exec declaration's own block,
// the entries in catalog order, the gone keys in byte order, each fragment a message of its own after the notice;
// the exec declaration is frozen while its entries update; a flat stored snapshot whose exec hash moved draws the
// exec item after the notice and after a moved member's declaration; a profile recording the flat map while
// declaring exec predates the pin.
test("under the granular exec mode a matching catalog draws nothing, a moved or added entry the exec update in catalog order, moved helpers the exec item, a gone entry the removal fragment last, a flat snapshot's moved exec the item last", async () => {
  const document = await readFixtureDocument("lite.jsonl");
  const state = worldStatePath(document, true);
  const [functions] = declarationOf(PROFILE_LITE) as [JsonObject];
  const [exec, wait] = functions.tools as [JsonObject, JsonObject];
  const recorded = recordedExec();
  const stored = (snapshot: JsonValue): SessionDocument =>
    planted(document, [...state, "top_level_tools"], snapshot);
  const withExec = (
    entries: Record<string, string>,
    helpers: string | null = recorded.exec_helpers,
  ): SessionDocument => stored({ ...recorded, exec: entries, exec_helpers: helpers });
  const execItem = ["additional_tools", "at_v7", [{ ...functions, tools: [exec] }]];
  const hint = ["developer", "msg_v7", HINT];
  const turn = ["user", "msg_v7", "x"];
  const moved = { ...recorded.exec, [WRITE_STDIN]: HASH("9") };

  expect(await tail(stored(recorded))).toEqual([turn]);
  expect(await tail(withExec(moved))).toEqual([execUpdate(entryOf("### `write_stdin`")), turn]);
  const before = omit(recorded.exec, [SLEEP]);
  expect(await tail(withExec(before))).toEqual([execUpdate(entryOf("### `clock__sleep`")), turn]);
  expect(
    await tail(
      withExec({ ...recorded.exec, [CLOCK]: HASH("9"), "Tool: tools.exec_command": HASH("8") }),
    ),
  ).toEqual([execUpdate(entryOf("### `exec_command`"), entryOf("## clock")), turn]);
  expect(await tail(withExec(recorded.exec, HASH("9")))).toEqual([hint, execItem, turn]);
  expect(await tail(withExec(moved, null))).toEqual([hint, execItem, turn]);
  expect(
    await tail(withExec({ ...recorded.exec, [GONE]: HASH("a"), "Tool: tools.a_gone": HASH("a") })),
  ).toEqual([execRemoved("Tool: tools.a_gone", GONE), turn]);
  expect(await tail(withExec({ ...moved, [GONE]: HASH("a") }))).toEqual([
    execUpdate(entryOf("### `write_stdin`")),
    execRemoved(GONE),
    turn,
  ]);
  expect(await tail(withExec({ ...recorded.exec, [GONE]: HASH("a") }, HASH("9")))).toEqual([
    hint,
    execItem,
    execRemoved(GONE),
    turn,
  ]);
  const frozen = { ...recorded.tools, "functions.exec": HASH("f") };
  expect(await tail(stored({ ...recorded, tools: frozen }))).toEqual([turn]);
  expect(
    await tail(stored({ ...recorded, tools: { ...frozen, "functions.gone": HASH("c") } })),
  ).toEqual([
    [
      "developer",
      "msg_v7",
      "The following tools are no longer available. Do not call them:\n- functions.gone",
    ],
    turn,
  ]);
  expect(
    await tail(withCatalog(document, { "functions.exec": HASH("f"), "functions.gone": HASH("c") })),
  ).toEqual([
    [
      "developer",
      "msg_v7",
      "The following tools are no longer available. Do not call them:\n- functions.gone",
    ],
    hint,
    execItem,
    turn,
  ]);
  expect(
    await tail(withCatalog(document, { "functions.exec": HASH("f"), "functions.wait": HASH("w") })),
  ).toEqual([
    hint,
    ["additional_tools", "at_v7", [{ ...functions, tools: [wait] }]],
    execItem,
    turn,
  ]);
  // A profile whose exec entries do not hash to the split of its own declaration cannot compose an update: the
  // moved entry would need a text the port cannot prove, so the derive stops by name.
  const unproven = setInUnsafe(
    PROFILE_LITE,
    [...EXEC_STATE, "exec", WRITE_STDIN],
    HASH("2"),
  ) as typeof PROFILE_LITE;
  await expect(
    requestFor(withExec(moved), unproven, { type: "user", text: "x" }, PLACEMENT, RECORDED),
  ).rejects.toThrow("split of the profile's exec declaration into catalog entries does not hash");
  const flat = setInUnsafe(PROFILE_LITE, EXEC_STATE, recorded.tools) as typeof PROFILE_LITE;
  await expect(
    requestFor(document, flat, { type: "user", text: "x" }, PLACEMENT, RECORDED),
  ).rejects.toThrow("the profile predates the pinned version");
  // The profile's shape is checked whatever the stored world holds: an unreadable snapshot bypasses nothing.
  await expect(
    requestFor(
      planted(document, [...state, "top_level_tools"], "invalid"),
      flat,
      { type: "user", text: "x" },
      PLACEMENT,
      RECORDED,
    ),
  ).rejects.toThrow("the profile predates the pinned version");
});

// With the switch off Codex keeps no exec catalog (`exec_definitions` none): the exec member compares like any
// other, so its moved hash draws the hint and the declaration update first, and a moved or gone entry draws
// nothing (measured at 0.180.0 under `[features] incremental_exec_tools = false`).
test("with incremental_exec_tools off a moved exec entry or helper hash draws nothing and a moved exec hash the hint and the declaration update before the notice", async () => {
  const document = await readFixtureDocument("lite.jsonl");
  const state = worldStatePath(document, true);
  const [functions] = declarationOf(PROFILE_LITE) as [JsonObject];
  const [exec] = functions.tools as [JsonObject];
  const recorded = recordedExec();
  const stored = (snapshot: JsonValue): SessionDocument =>
    planted(document, [...state, "top_level_tools"], snapshot);
  await withPlacement(
    { "home/config.toml": "[features]\nincremental_exec_tools = false\n" },
    async (placement) => {
      const turn = ["user", "msg_v7", "x"];
      // The laid home moves the skills root, so the turn re-sends the skills block, which is not the catalog's.
      const catalog = async (snapshot: JsonValue): Promise<unknown[]> =>
        (await tail(stored(snapshot), placement)).filter(
          (item) => !String((item as unknown[])[2]).startsWith("<skills_instructions>"),
        );

      expect(await catalog(recorded)).toEqual([turn]);
      expect(
        await catalog({
          ...recorded,
          exec: { ...recorded.exec, [WRITE_STDIN]: HASH("9"), [GONE]: HASH("a") },
          exec_helpers: HASH("9"),
        }),
      ).toEqual([turn]);
      expect(
        await catalog({
          ...recorded,
          tools: { ...recorded.tools, "functions.exec": HASH("f"), "functions.gone": HASH("c") },
        }),
      ).toEqual([
        ["developer", "msg_v7", HINT],
        ["additional_tools", "at_v7", [{ ...functions, tools: [exec] }]],
        [
          "developer",
          "msg_v7",
          "The following tools are no longer available. Do not call them:\n- functions.gone",
        ],
        turn,
      ]);
    },
  );
});

// The exec-update fixture lays a second turn as Codex writes one whose exec catalog gained an entry and lost
// another (measured): the exec update and the removal fragment as developer messages of their own before the
// turn's user text, then the snapshot's merge patch (the added key's hash, the gone key null). The reader takes the messages as the harness's steps, and the derive
// composes from the first snapshot the texts the rows carry, so the fixture and the rule hold each other.
test("the exec-update fixture: its two fragments read as the harness's steps, its next turn derives with the catalog quiet and the fragments in the history, and the derive composes from its first snapshot the texts its rows carry", async () => {
  const document = await readFixtureDocument("exec-update.jsonl");
  const fragments = linesOf(join(FIXTURES, "exec-update.jsonl")).flatMap((line) => {
    const kinds = (
      line.payload.internal_chat_message_metadata_passthrough as JsonObject | undefined
    )?.content_item_kinds;
    const fragment =
      Array.isArray(kinds) &&
      kinds.some(
        (kind) => kind === "tools.incremental_update" || kind === "tools.removed_definition",
      );

    return line.type === "response_item" && fragment ? texts(line.payload as JsonObject) : [];
  });
  const [update, removed] = fragments;
  if (update === undefined || removed === undefined)
    throw new Error("the fixture lays no fragments");
  expect(fragments).toEqual([
    `${EXEC_UPDATE_HINT}\n\n## Namespace: functions\n${entryOf("### `write_stdin`")}`,
    `${EXEC_REMOVED_HEADER}\n- ${GONE}`,
  ]);
  const steps = document.trajectory.trajectories[0]?.steps ?? [];
  const read = steps.flatMap((step) =>
    (step.content ?? []).flatMap((part) =>
      part.type === "text" && fragments.includes(part.text) ? [[step.source, part.text]] : [],
    ),
  );
  expect(read).toEqual(fragments.map((text) => ["system", text]));

  const input = inputOf(await derive(document));
  const first = input.findIndex((item) => item.role === "assistant");
  const next = input.findIndex((item, index) => index > first && item.role === "user");
  expect(input.slice(first + 1, next).map((item) => [item.role, ...texts(item)])).toEqual(
    fragments.map((text) => ["developer", text]),
  );
  expect(await tail(document)).toEqual([["user", "msg_v7", "x"]]);

  const full = getInUnsafe(document.trajectory, [
    ...worldStatePath(document, true),
    "top_level_tools",
  ]) as JsonValue;
  const [declaration] = PROFILE_LITE.request.turn.body.input as [JsonObject];
  const composed = catalogUpdates(
    declaration,
    getInUnsafe(PROFILE_LITE, EXEC_STATE) as JsonValue,
    full,
    new Set(["goals", "message_user"]),
    true,
  );
  expect(composed.map((entry) => [entry.kind, "text" in entry ? entry.text : ""])).toEqual([
    ["exec_update", update],
    ["exec_removed", removed],
  ]);
});

test("each catalog move alone draws what Codex measured: a changed member, a gone namespace, extra stored keys, a changed header, and no readable catalog", async () => {
  const document = await readFixtureDocument("lite.jsonl");
  const state = worldStatePath(document, true);
  const [functions, clock] = declarationOf(PROFILE_LITE) as [JsonObject, JsonObject];
  const exec = (functions.tools as JsonObject[])[0];
  const turn = ["user", "msg_v7", "x"];

  expect(await tail(withCatalog(document, { "functions.exec": HASH("f") }))).toEqual([
    ["developer", "msg_v7", HINT],
    ["additional_tools", "at_v7", [{ ...functions, tools: [exec] }]],
    turn,
  ]);
  expect(await tail(withCatalog(document, { clock: null, "clock.sleep": null }))).toEqual([
    ["developer", "msg_v7", HINT],
    ["additional_tools", "at_v7", [clock]],
    turn,
  ]);
  expect(
    await tail(
      withCatalog(document, {
        extra: HASH("e"),
        "extra.lookup": HASH("d"),
        "functions.gone": HASH("c"),
      }),
    ),
  ).toEqual([["developer", "msg_v7", REMOVED], turn]);
  // Gone namespaces in byte order as a BTreeSet keeps them: `a` before `a-b`, whatever order their members' keys
  // put them in; the gone tools likewise.
  expect(
    await tail(
      withCatalog(document, {
        "a-b": HASH("1"),
        "a-b.x": HASH("2"),
        a: HASH("3"),
        "a.y": HASH("4"),
        "zz.q": HASH("5"),
      }),
    ),
  ).toEqual([
    [
      "developer",
      "msg_v7",
      "The following namespaces are no longer available. Do not call tools in them unless those tools are declared in a later update:\n- a\n- a-b\n\nThe following tools are no longer available. Do not call them:\n- zz.q",
    ],
    turn,
  ]);
  expect(await tail(withCatalog(document, { clock: HASH("a") }))).toEqual([
    ["developer", "msg_v7", CLOCK_INSTRUCTIONS],
    turn,
  ]);
  for (const unreadable of [
    without(document, [...state, "top_level_tools"]),
    planted(document, [...state, "top_level_tools"], "invalid"),
  ]) {
    expect(await tail(unreadable)).toEqual([
      ["additional_tools", "at_v7", declarationOf(PROFILE_LITE)],
      turn,
    ]);
  }
});

// The merge Codex applies to a turn's updates (`merge_world_state_updates` in `context_manager/updates.rs`): an
// item of its own closes the run before it, a standalone message stands alone, and mergeable blocks under one
// role share one item until the role changes or an item parts them.
test("the namespace instructions join the developer run while nothing parts them, and stand alone before a removal notice", async () => {
  const document = await readFixtureDocument("lite.jsonl");
  const state = worldStatePath(document, true);
  const header = withCatalog(document, { clock: HASH("a") });
  const turn = ["user", "msg_v7", "x"];

  const withSkills = await tail(planted(header, [...state, "host_skills", "body"], "other"));
  expect(withSkills).toHaveLength(2);
  expect(withSkills[0]).toEqual([
    "developer",
    "msg_v7",
    CLOCK_INSTRUCTIONS,
    expect.stringContaining("<skills_instructions>"),
  ]);
  expect(withSkills[1]).toEqual(turn);

  expect(await tail(withCatalog(header, { extra: HASH("e"), "extra.lookup": HASH("d") }))).toEqual([
    ["developer", "msg_v7", CLOCK_INSTRUCTIONS],
    [
      "developer",
      "msg_v7",
      "The following namespaces are no longer available. Do not call tools in them unless those tools are declared in a later update:\n- extra",
    ],
    turn,
  ]);
});

// A home's config.toml setting one of the launcher's own keys away from the fence's value names a request no
// fenced run measured, so the derive refuses by name; the forwarded keys are settings.ts's, the rest inert.
test("a home away from the launcher's own keys refuses on every window; a retained command_sessions fragment renders anew before the catalog's items; restored dynamic tools stop the turn", async () => {
  const document = await readFixtureDocument("lite.jsonl");
  const state = worldStatePath(document, true);
  const gone = withCatalog(document, { "functions.gone": HASH("c") });
  const moved = planted(document, [...state, "tools"], { goals: "Tools in the goals namespace." });
  const under = async (config: string, run: (placement: Placement) => void): Promise<void> => {
    await withPlacement({ "home/config.toml": config }, run);
  };
  const derived = (edited: SessionDocument, placement: Placement) =>
    requestFor(edited, PROFILE_LITE, { type: "user", text: "x" }, placement, RECORDED);

  // One of the launcher's own keys away from the fence's value refuses by name on every window; a forwarded key at
  // any value, a laid key at its laid value, and a key that reaches no request derive.
  for (const [config, named] of [
    ['web_search = "live"\n', "web_search"],
    ["[analytics]\nenabled = true\n", "analytics"],
    ['[model_providers.verbatim]\nname = "verbatim"\nwire_api = "chat"\n', "model_providers"],
  ] as const) {
    await under(config, async (placement) => {
      await expect(derived(gone, placement)).rejects.toThrow(
        `sets ${named} away from the launcher's fenced configuration`,
      );
      await expect(derived(moved, placement)).rejects.toThrow(
        `sets ${named} away from the launcher's fenced configuration`,
      );
    });
  }
  // The home's provider follows the record (measured in the fence): the fixture's rollout records one, so another
  // provider in the home derives on either window; a thread recording none resumes under the home's provider.
  await under('model_provider = "other"\n', async (placement) => {
    await expect(derived(gone, placement)).resolves.toBeDefined();
    await expect(derived(moved, placement)).resolves.toBeDefined();
    await expect(derived(fresh(), placement)).rejects.toThrow(
      'sets model_provider = "other" and the thread records no provider; Codex then resumes under it',
    );
  });
  for (const config of [
    "[features]\nreasoning_effort_override = true\n",
    "model_context_window = 258400\n",
    "model_auto_compact_token_limit = 20000\n",
    "hide_agent_reasoning = true\n",
    'web_search = "disabled"\n',
  ]) {
    await under(config, async (placement) => {
      expect(texts(inputOf(await derived(gone, placement)).at(-3))).toEqual([
        "The following tools are no longer available. Do not call them:\n- functions.gone",
      ]);
    });
  }
  // A window reopened without a turn reference compares no catalog; the home rule holds there too.
  const kept = keptRollout(document);
  const reopened = planted(
    document,
    [...kept.path, "lines"],
    kept.lines.filter((line) => line.type !== "turn_context"),
  );
  await under('web_search = "live"\n', async (placement) => {
    await expect(derived(reopened, placement)).rejects.toThrow(
      "sets web_search away from the launcher's fenced configuration",
    );
  });
  // A retained <command_sessions> developer fragment: Codex invalidates the section on resume and renders the
  // current state anew, no session, as the first developer block, before the catalog's items and alone where a
  // user item or a standalone notice follows (measured in the fence).
  const blocks = ["trajectories", 0, "steps", 2, "content"];
  const parts = getInUnsafe(document.trajectory, blocks) as JsonObject[];
  const sessions = planted(document, blocks, [
    ...parts,
    { type: "text", text: "<command_sessions>running 1</command_sessions>" },
  ]);
  const SESSIONS = "<command_sessions>none</command_sessions>";
  expect(
    await tail(withCatalog(sessions, { extra: HASH("e"), "extra.lookup": HASH("d") })),
  ).toEqual([
    ["developer", "msg_v7", SESSIONS],
    [
      "developer",
      "msg_v7",
      "The following namespaces are no longer available. Do not call tools in them unless those tools are declared in a later update:\n- extra",
    ],
    ["user", "msg_v7", "x"],
  ]);
  expect(await tail(sessions)).toEqual([
    ["developer", "msg_v7", SESSIONS],
    ["user", "msg_v7", "x"],
  ]);
  expect((await origins(sessions))[0]).toEqual({ from: "injected", kind: "command_sessions" });
  // The block comes through the history diff alone: with no retained fragment nothing of the name renders.
  expect(inputOf(await derive(document)).flatMap((item) => texts(item))).not.toContain(SESSIONS);
  // A catalog exposing write_stdin neither by name nor through exec: Codex would note it unavailable in the block,
  // unmeasured, so the turn stops by name; the hashes follow the renamed declaration on both sides.
  const [functions, clock] = declarationOf(PROFILE_LITE) as [JsonObject, JsonObject];
  const renamed = [
    {
      ...functions,
      tools: (functions.tools as JsonObject[]).map((tool) =>
        tool.name === "exec" ? { ...tool, name: "run" } : tool,
      ),
    },
    clock,
  ];
  const hashes = Object.fromEntries(declaredHashes(renamed));
  const noExec = setInUnsafe(
    setInUnsafe(
      structuredClone(PROFILE_LITE),
      ["request", "turn", "body", "input", 0, "tools"],
      renamed,
    ),
    ["exemplars", "world_state", "payload", "state", "top_level_tools"],
    hashes,
  ) as typeof PROFILE_LITE;
  await expect(
    requestFor(
      planted(sessions, [...state, "top_level_tools"], hashes),
      noExec,
      { type: "user", text: "x" },
      PLACEMENT,
      RECORDED,
    ),
  ).rejects.toThrow("declares neither exec nor write_stdin");
  const { path } = kept;
  const spec = {
    type: "function",
    name: "x",
    description: "d",
    inputSchema: {},
    deferLoading: true,
  };
  const restoring = planted(document, [...path, "meta", "payload", "dynamic_tools"], [spec]);
  await expect(derive(restoring)).rejects.toThrow(
    "restores 1 dynamic tool(s) from session_meta.dynamic_tools",
  );
  // Both stop a compaction turn too, which compares no world but resumes the same home and thread.
  await under(
    'model_auto_compact_token_limit = 20000\nweb_search = "live"\n',
    async (placement) => {
      await expect(
        requestFor(gone, PROFILE_LITE, { type: "compact" }, placement, RECORDED),
      ).rejects.toThrow("sets web_search away from the launcher's fenced configuration");
    },
  );
  await under("model_auto_compact_token_limit = 20000\n", async (placement) => {
    await expect(
      requestFor(restoring, PROFILE_LITE, { type: "compact" }, placement, RECORDED),
    ).rejects.toThrow("restores 1 dynamic tool(s) from session_meta.dynamic_tools");
  });
});

// The home is compared under the provider the thread resumes under: the trajectory's agent provider, which the
// writer puts where Codex reads it (`providerOf`: the newest file's last decodable settings event, any thread's,
// else the header), else the launcher's name (`launchedProvider`); a kept header saying otherwise is not read.
test("the laid provider is the trajectory's agent provider, else the launcher's, whatever the kept header records; a built-in the launcher refuses stops the turn", async () => {
  const lite = await readFixtureDocument("lite.jsonl");
  const openai = await readFixtureDocument("openai.jsonl");
  const agentProvider = ["trajectories", 0, "trajectory", "agent", "model", "provider"];
  const OPENAI_HOME = 'openai_base_url = "http://127.0.0.1:43121/v1"\n';
  const OPENAI_OTHER = 'openai_base_url = "https://api.example.com/v1"\n';
  const VERBATIM_HOME =
    '[model_providers.verbatim]\nname = "verbatim"\nbase_url = "http://127.0.0.1:43121/v1"\nenv_key = "OPENAI_API_KEY"\nwire_api = "responses"\n';
  const VERBATIM_OTHER = VERBATIM_HOME.replace("http://127.0.0.1:43121", "https://api.example.com");
  const under = async (
    document: SessionDocument,
    profile: typeof PROFILE_LITE,
    config: string,
    named: string | undefined,
  ): Promise<void> => {
    await withPlacement({ "home/config.toml": config }, async (placement) => {
      const run = () =>
        requestFor(document, profile, { type: "user", text: "x" }, placement, RECORDED);
      if (named === undefined) await expect(run()).resolves.toBeDefined();
      else
        await expect(run()).rejects.toThrow(
          `sets ${named} away from the launcher's fenced configuration`,
        );
    });
  };
  // A fresh openai trajectory (no kept rollout) resumes under openai: its home is held to `openai_base_url`, and
  // a custom provider table the resume never reads is no difference.
  const freshOpenai = planted(fresh(), agentProvider, "openai");
  await under(freshOpenai, PROFILE, OPENAI_HOME, undefined);
  await under(freshOpenai, PROFILE, OPENAI_OTHER, "openai_base_url");
  await under(freshOpenai, PROFILE, VERBATIM_OTHER, undefined);
  // A verbatim rollout whose agent provider reads openai is written under openai.
  const liteOpenai = planted(lite, agentProvider, "openai");
  await under(liteOpenai, PROFILE_LITE, OPENAI_HOME, undefined);
  await under(liteOpenai, PROFILE_LITE, OPENAI_OTHER, "openai_base_url");
  // The reverse: an openai header under a trajectory naming no provider is written under the launcher's name, so
  // its home is held to the launcher's provider table and `openai_base_url` goes unread.
  const unnamed = without(openai, agentProvider);
  await under(unnamed, PROFILE_OPENAI, VERBATIM_HOME, undefined);
  await under(unnamed, PROFILE_OPENAI, VERBATIM_OTHER, "model_providers");
  await under(unnamed, PROFILE_OPENAI, OPENAI_OTHER, undefined);
  await expect(
    requestFor(
      planted(lite, agentProvider, "ollama"),
      PROFILE_LITE,
      { type: "user", text: "x" },
      PLACEMENT,
      RECORDED,
    ),
  ).rejects.toThrow("a Codex built-in the launcher does not point at its endpoint");
});

// The reverted pair laid under `directory` with one settings event added, naming the launcher's provider as the
// writer fills it, `fields` whole or bare of the two the writer supplies (cwd and the provider): first in the base's
// retained prefix (every later ordinal and the cut moved up one) or last in the child; the base and the child under
// separate day directories, which the base lookup spans (it finds a rollout by id anywhere under the home's
// sessions tree). The child's path.
function layPairWithSettings(
  directory: string,
  segment: "base" | "child",
  fields: "whole" | "bare",
): string {
  const shift = segment === "base" ? 1 : 0;
  const renumbered = (line: Line): Line => ({ ...line, ordinal: ordinalOf(line) + shift });
  const event = (ordinal: number, timestamp: string): Line => {
    const whole = settingsEvent(REVERTED.thread, ordinal, {
      model: "example-model",
      model_provider_id: "verbatim",
    });
    const settings = whole.payload.thread_settings as JsonObject;
    const thread_settings =
      fields === "whole" ? settings : omit(settings, ["model_provider_id", "cwd"]);

    return { ...whole, timestamp, payload: { ...whole.payload, thread_settings } };
  };
  const [baseHeader, ...baseRest] = linesOf(join(REVERTED.dir, REVERTED.base)) as [Line, ...Line[]];
  const base =
    segment === "base"
      ? [baseHeader, event(1, "2026-03-04T12:00:00.050Z"), ...baseRest.map(renumbered)]
      : [baseHeader, ...baseRest];
  const cut = REVERTED.cut + shift;
  const retained = base.filter((line, k) => k === 0 || ordinalOf(line) < cut);
  const [childHeader, ...childRest] = linesOf(join(REVERTED.dir, REVERTED.child)).map(
    renumbered,
  ) as [Line, ...Line[]];
  const last = childRest.at(-1) as Line;
  const child: Line[] = [
    {
      ...childHeader,
      payload: {
        ...childHeader.payload,
        history_base: {
          thread_id: REVERTED.thread,
          end_ordinal_exclusive: cut,
          end_byte_offset: Buffer.byteLength(`${jsonl.stringify(retained)}\n`),
        },
      },
    },
    ...childRest,
    ...(segment === "child" ? [event(ordinalOf(last) + 1, "2026-03-04T12:10:01.200Z")] : []),
  ];
  const basePath = join("sessions", "2026", "03", "03", REVERTED.base);
  const childPath = join("sessions", "2026", "03", "04", REVERTED.child);
  layUnder(directory, {
    [basePath]: `${jsonl.stringify(base)}\n`,
    [childPath]: `${jsonl.stringify(child)}\n`,
  });

  return join(directory, childPath);
}

// Codex's startup backfill reads a thread's provider from its newest file alone (measured on 0.179.0, GAPS
// `model-provider`), and the writer drops a kept header's provider where the trajectory names none: a reverted
// thread whose only settings event sits in its retained base records no provider once written, so a home naming
// another provider is the one Codex follows, refused by name; the same event in the leaf records one and the home's
// key is inert, with or without the cwd and provider the writer supplies on every event it writes. A derive that
// read the whole lineage let the home's key pass on the base's event; one that decoded the kept event as read
// refused on the bare one.
test("a providerless trajectory over a reverted pair: a settings event in the retained base alone records no provider, one in the leaf records it, bare of the writer's fields too", async () => {
  const agentProvider = ["trajectories", 0, "trajectory", "agent", "model", "provider"];
  await withHome(async (home) => {
    for (const [name, segment, fields, refused] of [
      ["base", "base", "whole", true],
      ["child", "child", "whole", false],
      ["child-bare", "child", "bare", false],
    ] as const) {
      const laid = await read(layPairWithSettings(join(home, name), segment, fields));
      const document = without(laid, agentProvider);
      await withPlacement(
        { "home/config.toml": 'model_provider = "other"\n' },
        async (placement) => {
          const run = requestFor(
            document,
            PROFILE,
            { type: "user", text: "x" },
            placement,
            RECORDED,
          );
          if (refused) {
            await expect(run).rejects.toThrow(
              'sets model_provider = "other" and the thread records no provider',
            );
          } else {
            await expect(run).resolves.toBeDefined();
          }
        },
      );
    }
  });
});

// The probe runner's document before a build's first turn names the build's provider, as the session Codex writes
// after that turn does (`session_meta.model_provider`), so the home laid for the provider passes the check above;
// one naming none records no provider, so the home's is the one Codex would follow, refused by name.
test("the probe runner's fresh document names the build's provider, so an openai build's first turn passes its laid home; one naming none is held to the launcher's", async () => {
  const LAID_OPENAI = 'model_provider = "openai"\nopenai_base_url = "http://127.0.0.1:43121/v1"\n';
  await withPlacement({ "home/config.toml": LAID_OPENAI }, async (placement) => {
    const under = (provider: string | undefined) =>
      requestFor(
        freshDocument(FRESH_THREAD, "codex", PROFILE.model, provider),
        PROFILE,
        { type: "user", text: "x" },
        placement,
        RECORDED,
      );
    await expect(under("openai")).resolves.toBeDefined();
    await expect(under(undefined)).rejects.toThrow(
      'sets model_provider = "openai" and the thread records no provider; Codex then resumes under it',
    );
  });
});

// `exposes_tool` in Codex's router reads the default `functions` namespace (its Code Mode tool names, which the
// custom exec carries, or a member of the name) and the live body's own tools; a member of another namespace is
// not exposed, so the block would carry `write_stdin unavailable`, unmeasured.
test("write_stdin is exposed by the default namespace's exec or write_stdin member or a top-level tool alone; under another namespace the sessions block refuses by name", async () => {
  const document = await readFixtureDocument("lite.jsonl");
  const state = worldStatePath(document, true);
  const blocks = ["trajectories", 0, "steps", 2, "content"];
  const parts = getInUnsafe(document.trajectory, blocks) as JsonObject[];
  const sessions = planted(document, blocks, [
    ...parts,
    { type: "text", text: "<command_sessions>running 1</command_sessions>" },
  ]);
  const [functions, clock] = declarationOf(PROFILE_LITE) as [JsonObject, JsonObject];
  const members = functions.tools as JsonObject[];
  const exec = members.find((tool) => tool.name === "exec") as JsonObject;
  const withoutExec = members.map((tool) =>
    tool.name === "exec" ? { ...tool, name: "run" } : tool,
  );
  const stdin = { ...exec, name: "write_stdin" };
  const under = (declaration: JsonObject[]) => {
    const hashes = Object.fromEntries(declaredHashes(declaration));
    const profile = setInUnsafe(
      setInUnsafe(
        structuredClone(PROFILE_LITE),
        ["request", "turn", "body", "input", 0, "tools"],
        declaration,
      ),
      ["exemplars", "world_state", "payload", "state", "top_level_tools"],
      hashes,
    ) as typeof PROFILE_LITE;

    return () =>
      requestFor(
        planted(sessions, [...state, "top_level_tools"], hashes),
        profile,
        { type: "user", text: "x" },
        PLACEMENT,
        RECORDED,
      );
  };
  const SESSIONS = "<command_sessions>none</command_sessions>";
  const clockMembers = clock.tools as JsonObject[];
  for (const foreign of [exec, stdin]) {
    expect(
      await under([
        { ...functions, tools: withoutExec },
        { ...clock, tools: [...clockMembers, foreign] },
      ]),
    ).toThrow("declares neither exec nor write_stdin");
  }
  // A namespace sharing the name is no visible spec of it.
  expect(
    await under([{ ...functions, tools: withoutExec }, clock, { ...clock, name: "write_stdin" }]),
  ).toThrow("declares neither exec nor write_stdin");
  expect(
    texts(inputOf(await under([{ ...functions, tools: [...withoutExec, stdin] }, clock])()).at(-2)),
  ).toEqual([SESSIONS]);
  const plain = {
    type: "function",
    name: "write_stdin",
    description: "Writes to a session.",
    parameters: { type: "object", properties: {} },
  };
  expect(
    texts(inputOf(await under([{ ...functions, tools: withoutExec }, clock, plain])()).at(-2)),
  ).toEqual([SESSIONS]);
});

test("the shapes no probe measured are refused by name: a routed withdrawal, a changed built-in, a profile the port hashes otherwise, a names-only listing, a listing past the cap", async () => {
  const document = await readFixtureDocument("lite.jsonl");
  const state = worldStatePath(document, true);
  const [functions] = declarationOf(PROFILE_LITE) as [JsonObject, JsonObject];

  // serde reads neither variant from these, so Codex takes the Unknown path: the whole declaration, no hint.
  for (const malformed of [
    { tools: { broken: 1 }, exec: {} },
    { tools: {}, exec: {}, exec_helpers: false },
  ]) {
    expect(await tail(planted(document, [...state, "top_level_tools"], malformed))).toEqual([
      ["additional_tools", "at_v7", declarationOf(PROFILE_LITE)],
      ["user", "msg_v7", "x"],
    ]);
  }
  await expect(derive(withCatalog(document, { "goals.set": HASH("b") }))).rejects.toThrow(
    "declares goals.set under a deferred namespace, which Codex's tool router may send",
  );
  await expect(
    derive(withCatalog(document, { goals: HASH("b"), "goals.set": HASH("b") })),
  ).rejects.toThrow(
    "declares goals, goals.set under a deferred namespace, which Codex's tool router may send",
  );

  const search: JsonObject = { type: "tool_search", description: "Search." };
  const declared = [functions, search];
  const item = { type: "additional_tools", id: "at_x", role: "developer", tools: declared };
  const hashes = Object.fromEntries(declaredHashes(declared));
  const recorded = { tools: hashes, exec: {}, exec_helpers: null };
  const deferred = new Set<string>();
  expect(() =>
    catalogUpdates(item, recorded, { ...hashes, tool_search: HASH("9") }, deferred, true),
  ).toThrow("tool_search built-in");
  expect(
    catalogUpdates(item, recorded, { ...hashes, "clock.sleep": HASH("9") }, deferred, true),
  ).toEqual([
    {
      kind: "tools_removed",
      text: "The following tools are no longer available. Do not call them:\n- clock.sleep",
    },
  ]);

  const edited = {
    ...PROFILE_LITE,
    request: {
      ...PROFILE_LITE.request,
      turn: {
        ...PROFILE_LITE.request.turn,
        body: {
          ...PROFILE_LITE.request.turn.body,
          input: [
            { ...(PROFILE_LITE.request.turn.body.input as JsonObject[])[0], tools: [functions] },
            ...(PROFILE_LITE.request.turn.body.input as JsonObject[]).slice(1),
          ],
        },
      },
    },
  };
  await expect(
    requestFor(document, edited, { type: "user", text: "x" }, PLACEMENT, RECORDED),
  ).rejects.toThrow("hashes of the profile's tools declaration differ");

  await expect(
    derive(planted(document, [...state, "tools", "goals"], " (listed by name)")),
  ).rejects.toThrow("names-only listing marker");
  const marked = structuredClone(PROFILE_LITE) as typeof PROFILE_LITE;
  const markedState = (marked.exemplars.world_state as JsonObject).payload as JsonObject;
  ((markedState.state as JsonObject).tools as Record<string, JsonValue>).goals =
    " (listed by name)";
  for (const edited of [
    planted(document, [...state, "tools", "goals"], "Tools in the goals namespace."),
    without(document, [...state, "tools"]),
  ]) {
    await expect(
      requestFor(edited, marked, { type: "user", text: "x" }, PLACEMENT, RECORDED),
    ).rejects.toThrow("names-only listing marker");
  }
  // Twelve namespaces of 200 three-byte characters each: 7200 bytes of descriptions under 2400 code units, so a
  // cap counted in code units would pass what Codex cuts.
  const wide = structuredClone(PROFILE_LITE) as typeof PROFILE_LITE;
  const payload = (wide.exemplars.world_state as JsonObject).payload as JsonObject;
  const namespaces = (payload.state as JsonObject).tools as Record<string, JsonValue>;
  for (let index = 0; index < 12; index += 1) {
    namespaces[`wide_${index}`] = "\u4e2d".repeat(200);
  }
  await expect(
    requestFor(
      planted(document, [...state, "tools"], { goals: "Tools in the goals namespace." }),
      wide,
      { type: "user", text: "x" },
      PLACEMENT,
      RECORDED,
    ),
  ).rejects.toThrow("against Codex's cap of 4096");
});

// The listing's groups and lines (`render_namespace_groups`): added before removed, each `- name: description`,
// a name without a description bare; a steady set draws nothing, and a stored empty set lists every namespace as
// added (Codex persists an empty catalog as a known baseline).
test("the deferred namespaces listing adds then removes, in byte order, and a stored empty set lists every namespace as added", () => {
  const current = { b: "Second.", a: "First.", c: "" };

  expect(namespacesListing(current, current)).toBeUndefined();
  expect(namespacesListing({ a: "First.", z: "Gone." }, current)).toBe(
    "<tools>\nAdded deferred tool namespaces:\n- b: Second.\n- c\nRemoved deferred tool namespaces:\n- z: Gone.\n</tools>",
  );
  expect(namespacesListing({}, current)).toBe(
    "<tools>\nAdded deferred tool namespaces:\n- a: First.\n- b: Second.\n- c\n</tools>",
  );
  expect(() => namespacesListing({ a: "First." }, {})).toThrow("lists none");
  // A stored namespace named like an inherited property is read as the record's own key.
  expect(namespacesListing({ ...current, toString: "Gone." }, current)).toBe(
    "<tools>\nRemoved deferred tool namespaces:\n- toString: Gone.\n</tools>",
  );
  expect(() => namespacesListing(current, { ...current, d: " (listed by name)" })).toThrow(
    "names-only listing marker",
  );
});
