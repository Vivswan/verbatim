// What the Codex writer would lose silently: a rollout read and written back that is not the same bytes (a key
// out of place, a one-part output list turned into a text, arguments the model wrote rewritten, a line out of
// order, a cwd rewritten where it was not asked to be), a foreign trajectory whose steps do not survive the
// round trip, an edit to a read trajectory ignored (an appended part, an edited reasoning text, an edited
// compaction summary, a step inserted between kept ones), a fresh file whose usage records carry blank
// identities or per-response totals as cumulative, a fresh compaction restarting the window chain, or a profile
// exemplar missing without a name in the refusal.
import { expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { setInUnsafe } from "@thi.ng/paths";
import { attempt, omit } from "es-toolkit";
import { jsonl } from "js-jsonl";
import { validate, version } from "uuid";
import {
  markedStep,
  rootTrajectory,
  UnwritableDocumentError,
} from "../../../../src/atif/document/model.ts";
import {
  type Action,
  type ContentPart,
  type FinalMetrics,
  type Step,
  VERBATIM_EXTENSION_NAMESPACE,
} from "../../../../src/atif/document/records.ts";
import { hydrate } from "../../../../src/atif/v2/hydrate.ts";
import { harness } from "../../../../src/harnesses/codex/harness/harness.ts";
import type {
  ActionExtension,
  StepExtension,
  TrajectoryExtension,
} from "../../../../src/harnesses/codex/harness/records.ts";
import { deriveRequest } from "../../../../src/harnesses/codex/request/derive.ts";
import { exemplars } from "../../../../src/harnesses/codex/session/exemplars.ts";
import { read } from "../../../../src/harnesses/codex/session/read.ts";
import { write } from "../../../../src/harnesses/codex/session/write.ts";
import { extensionOf, threadIdOf } from "../../../../src/harnesses/codex/store/util.ts";
import { NO_CUSTOM_INPUT, NOTHING_LEFT } from "../../../../src/harnesses/codex/walk/reasons.ts";
import { unsupportedFields } from "../../../../src/harnesses/codex/walk/walk.ts";
import type { SessionDocument } from "../../../../src/harnesses/contract/records/records.ts";
import { withoutFields } from "../../../../src/harnesses/contract/walk/paths.ts";
import {
  UNSPELLED_ID,
  UnsupportedFieldsError,
} from "../../../../src/harnesses/contract/walk/walk.ts";
import type { Profile } from "../../../../src/profile/store/records.ts";
import { compact } from "../../../../src/request/util.ts";
import { documentRead } from "../../../helpers/atif/stream.ts";
import { placedAt } from "../../../helpers/contract/placement.ts";
import { ownProfile } from "../../../helpers/contract/profile-reads.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { planted } from "../../census/record-contract.ts";
import {
  expectReadsBackAs,
  FIXTURES,
  firstText,
  foreign,
  inserting,
  items,
  keptRecordIndex,
  type Line,
  linesOf,
  NEXT_TURN,
  ordinalOf,
  PLACEMENT,
  PROFILE,
  RECORDED,
  REVERTED,
  ROLLOUTS,
  readFixtureDocument,
  refusalOf,
  replacing,
  stepsOf,
  UUID,
  WORKSPACE,
  withHome,
  withModel,
  withRoot,
  withSteps,
  withThreadId,
  writeInto,
  writeRollout,
} from "../harness/fixtures.ts";
import { runCase } from "../walk/differential.ts";

setDefaultTimeout(STORE_CAP);

test.each(ROLLOUTS)(
  "to(from(%s)) is the same bytes when the target workspace is the recorded cwd",
  async (name) => {
    const document = await readFixtureDocument(name);
    await withHome(async (home) => {
      const written = await writeInto(home, document);

      expect(readFileSync(written.path, "utf8")).toBe(readFileSync(join(FIXTURES, name), "utf8"));
      expect(written.sessionId).toBe(document.trajectory.trajectories[0]?.trajectory_id ?? "");
    });
  },
);

// Codex resumes a legacy-mode thread writing no ordinal (`RolloutOrdinalState::Legacy`, ordinal.rs), so a step
// appended to one lands in its file order with none, kept lines and fresh alike.
test("a step appended to a legacy-mode rollout writes every line without an ordinal, the fresh lines in their place", async () => {
  const document = withSteps(await readFixtureDocument("legacy.jsonl"), (steps) => [
    ...steps,
    { source: "user", content: [{ type: "text", text: "Again." }] },
  ]);
  await withHome(async (home) => {
    const written = await writeInto(home, document);

    expect(written.lines.some((row) => "ordinal" in row)).toBe(false);
    expect(written.lines.map((row) => row.type)).toEqual([
      "session_meta",
      "event_msg",
      "turn_context",
      "response_item",
      "response_item",
      "token_usage_record",
      "event_msg",
      "event_msg",
      "turn_context",
      "response_item",
    ]);
  });
});

test("a rollout read back goes under sessions/YYYY/MM/DD by its start time, named by its stamp and id", async () => {
  const document = await readFixtureDocument("text-turn.jsonl");
  await withHome(async (home) => {
    const written = await writeInto(home, document);

    expect(relative(home, written.path)).toBe(
      "sessions/2026/03/04/rollout-2026-03-04T09-00-00-00000000-0000-4000-8000-000000000001.jsonl",
    );
  });
});

// The document with `start` as its root's start and its session record's alike: the record's start is the file's
// derivation from the root's, so a test of the root's start moves both, and the record's rollup, whose duration
// counts from the start, goes for the file to derive anew.
function withStart(document: SessionDocument, start: string): SessionDocument {
  const rooted = withRoot(document, (root) => ({
    ...root,
    trajectory: { ...root.trajectory, start_time: start },
  }));
  const sessions = rooted.trajectory.sessions.map((record) => {
    const session = omit(record.session, ["final_metrics"]);

    return { ...record, session: { ...session, start_time: start } };
  });

  return { ...rooted, trajectory: { ...rooted.trajectory, sessions } };
}

// RFC 3339 allows a leap second, which ECMAScript's Date has no instant for and Codex's name parser takes no 60th
// of: the file name takes the UTC day and clock of the instant, the offset taken off and the second as the 59th,
// while the rollout keeps the start as written.
test("a start time on a leap second names a fresh file by its UTC day and clock, the second as the 59th Codex parses, and keeps the leap second in the rollout", async () => {
  const given = withStart(foreign("text-turn.atif.jsonl"), "2016-12-31T21:59:60-02:00");
  await withHome(async (home) => {
    const written = await writeInto(home, given);

    expect(relative(home, written.path)).toMatch(
      /^sessions\/2016\/12\/31\/rollout-2016-12-31T23-59-59-[0-9a-f-]{36}\.jsonl$/,
    );
    expect(written.lines[0]?.timestamp).toBe("2016-12-31T21:59:60-02:00");
  });
});

// The name's parts come from the Date's own UTC reading, so an offset that crosses the day names the UTC day,
// and a year the name's four digits cannot spell is refused by its path before anything is written.
test("a start with an offset across midnight names the file by its UTC day and clock, and a start whose UTC year leaves four digits is refused by its path", async () => {
  const started = (start: string) => withStart(foreign("text-turn.atif.jsonl"), start);
  // A start the name cannot spell goes by its path, and the session record's start with it: with the root's gone,
  // the file derives the session's from the first step, which the record's unspellable one is not.
  const unnameable = ["start_time", "sessions[0].session.start_time"];
  await withHome(async (home) => {
    const written = await writeInto(join(home, "across"), started("2016-01-01T01:30:00+03:00"));

    expect(relative(join(home, "across"), written.path)).toMatch(
      /^sessions\/2015\/12\/31\/rollout-2015-12-31T22-30-00-[0-9a-f-]{36}\.jsonl$/,
    );
    await runCase(join(home, "past"), started("9999-12-31T23:59:59-02:00"), unnameable);
    await runCase(join(home, "text"), started("not-a-timestamp"), unnameable);
    // Codex reads the start back in milliseconds and takes a count before 2020 as seconds, so one millisecond
    // before 1969-09-26T12:49:58.772Z leaves its calendar on resume (measured on the binary); the edge resumes.
    const edge = await writeInto(join(home, "edge"), started("1969-09-26T12:49:58.772Z"));

    expect(relative(join(home, "edge"), edge.path)).toMatch(/^sessions\/1969\/09\/26\//);
    await runCase(join(home, "early"), started("1969-09-26T12:49:58.771Z"), unnameable);
    // A leap second before the edge is as early: Date.parse read a 60th second as no instant and let it pass.
    await runCase(join(home, "leap"), started("1960-06-30T23:59:60Z"), unnameable);
  });
});

// With no start on the trajectory, the first step's names the file: the first step on the document the drops
// leave, so a response refused whole (apart from the one that follows it) is passed over, and its own start is
// never named beside it.
test("a start the name cannot spell on the first step is judged on the first step the drops leave", async () => {
  const far = "9999-12-31T23:59:59-02:00";
  const response = (start: string, counted: boolean): Step => ({
    source: "agent",
    start_time: start,
    content: [{ type: "text", text: `at ${start}` }],
    ...(counted ? { metrics: { input_tokens: 1, output_tokens: 1 } } : {}),
  });
  const withSteps = (steps: readonly Step[]) =>
    withRoot(foreign("text-turn.atif.jsonl"), (root) => {
      const header = omit(root.trajectory, ["start_time"]);

      return { ...root, trajectory: header, steps: [...steps] };
    });
  // The steps rewritten, the session record's start, end, and rollup no longer derive from them, so each goes by
  // its path beside the start the name cannot spell.
  const session = [
    "sessions[0].session.start_time",
    "sessions[0].session.end_time",
    "sessions[0].session.final_metrics",
  ];
  await withHome(async (home) => {
    await runCase(join(home, "both-far"), withSteps([response(far, false), response(far, true)]), [
      "steps[0]",
      "steps[1].start_time",
      ...session,
    ]);
    await runCase(
      join(home, "second-far"),
      withSteps([response("2026-03-04T09:00:00Z", false), response(far, true)]),
      ["steps[0]", "steps[1].start_time", ...session],
    );
    await runCase(join(home, "first-far"), withSteps([response(far, true), response(far, true)]), [
      "steps[0].start_time",
      ...session,
    ]);
  });
});

// The recorded rollout `name` as a write for `workspace` lays it: the header's cwd and each root that was the
// recorded cwd moved there, every turn context's cwd too, nothing else.
function claimedAt(name: string, workspace: string): Line[] {
  return linesOf(join(FIXTURES, name)).map((line) => {
    if (line.type === "session_meta") {
      const roots = line.payload.runtime_workspace_roots as string[];

      return {
        ...line,
        payload: {
          ...line.payload,
          cwd: workspace,
          runtime_workspace_roots: roots.map((root) => (root === WORKSPACE ? workspace : root)),
        },
      };
    }
    if (line.type === "turn_context") {
      return { ...line, payload: { ...line.payload, cwd: workspace } };
    }

    return line;
  });
}

// `to` claims the cwd the trajectory's environment records (src/api/session/to.ts), so a document moved to another
// workspace claims it there too; the file then says the claim everywhere and reads it back as the environment. The
// file is compared whole with the recorded one moved (the identity case above holds the unmoved bytes), so anything
// else moving fails it.
test("a rollout written for another workspace, which its environment claims, changes the cwd of session_meta, the root that was it, and every turn_context, nothing else, and reads the claim back", async () => {
  const elsewhere = "/home/example/elsewhere";
  const document = withRoot(await readFixtureDocument("second-turn.jsonl"), (own) => ({
    ...own,
    trajectory: { ...own.trajectory, environments: [{ cwd: elsewhere }] },
  }));
  await withHome(async (home) => {
    const { lines, path } = await writeInto(home, document, elsewhere);

    expect(lines).toEqual(claimedAt("second-turn.jsonl", elsewhere));
    expect((await read(path)).trajectory.trajectories[0]?.trajectory.environments).toEqual([
      { cwd: elsewhere },
    ]);
  });
});

// The rollout carries the workspace as the deserialize absolutizes it, so a claim spelled with a trailing slash on
// both the environment and the placement is refused by the cwd's path naming the spelling it reads back as, and a
// document without the field written there reads the absolutized one back.
test("an environment and a placement both spelling the workspace with a trailing slash meet the read-back refusal, and the file claims the absolutized spelling", async () => {
  const document = await readFixtureDocument("text-turn.jsonl");
  const slashed = `${WORKSPACE}/`;

  expect(unsupportedFields(document.trajectory, slashed, document.blobs)).toEqual([]);
  const claiming = withRoot(document, (own) => ({
    ...own,
    trajectory: { ...own.trajectory, environments: [{ cwd: slashed }] },
  }));
  expect(unsupportedFields(claiming.trajectory, slashed, claiming.blobs)).toMatchObject([
    { path: "environments[0].cwd", readsBackAs: WORKSPACE },
  ]);
  const unclaimed = withRoot(document, (own) => ({
    ...own,
    trajectory: omit(own.trajectory, ["environments"]),
  }));
  await withHome(async (home) => {
    const { path } = await writeInto(home, unclaimed, slashed);

    expect((await read(path)).trajectory.trajectories[0]?.trajectory.environments).toEqual([
      { cwd: WORKSPACE },
    ]);
  });
});

// A caller placing the write at a workspace the environment does not claim meets the cwd by its path, nothing
// else; the refusal names the one-key environment whole, as the shared fold names every container a drop would
// empty, and the drop leaves the file claiming the placement's, which reads back as the environment.
test("a document whose environment claims a cwd other than the workspace written for is refused by that path alone, folded to the environment; written with it dropped, the file claims the placement's", async () => {
  const document = await readFixtureDocument("text-turn.jsonl");
  const elsewhere = "/home/example/elsewhere";
  const conflicting = unsupportedFields(document.trajectory, elsewhere, document.blobs).map(
    (field) => field.path,
  );

  expect(conflicting).toEqual(["environments[0].cwd"]);
  await withHome(async (home) => {
    await expect(write(document, PROFILE, placedAt(home, elsewhere))).rejects.toMatchObject({
      paths: ["environments"],
    });
    const reduced = { ...document, trajectory: withoutFields(document.trajectory, conflicting) };
    const { lines, path } = await writeInto(home, reduced, elsewhere);

    expect(lines).toEqual(claimedAt("text-turn.jsonl", elsewhere));
    expect((await read(path)).trajectory.trajectories[0]?.trajectory.environments).toEqual([
      { cwd: elsewhere },
    ]);
  });
});

// Codex reads a kept item's `internal_chat_message_metadata_passthrough` back (its turn id and create time among
// the fields, measured under the built-in `openai` provider), so the writer carries it whole, as the reader kept it.
test("a kept item's passthrough metadata goes back as read, its turn id and create time included", async () => {
  const document = await readFixtureDocument("lite.jsonl");
  const profile = JSON.parse(readFileSync(join(FIXTURES, "profile-lite.json"), "utf8")) as Profile;
  const base = extensionOf<StepExtension>(document.trajectory.trajectories[0]?.steps[1] as Step)
    ?.items[0]?.item as Record<string, unknown> | undefined;
  if (base === undefined) throw new Error("the fixture keeps no base item");
  const passthrough = {
    ...(base.internal_chat_message_metadata_passthrough as object),
    turn_id: "00000000-0000-7000-8000-0000000000ff",
    create_time: 1700000000.5,
  };
  base.internal_chat_message_metadata_passthrough = passthrough;

  await withHome(async (home) => {
    const { lines } = await writeInto(home, document, "/home/example/project", profile);
    const written = lines.find(
      (line) => line.type === "response_item" && line.payload.id === "msg_base_1",
    );

    expect(written?.payload.internal_chat_message_metadata_passthrough).toEqual(passthrough);
  });
});

// Codex resumes in the cwd of the newest settings event the thread owns and its decoder takes, the header's without
// one (read.test.ts holds the skipped and other-thread events; another thread's later event still displaces the
// provider, the next test), so a kept own event moves with the session.
test("a kept thread_settings_applied event moves its cwd and the root that was it to the other workspace, and names the trajectory's provider", async () => {
  // The document claims the other workspace, as `to` places one there (the environment is the claim).
  const document = withRoot(await readFixtureDocument("second-turn.jsonl"), (own) => ({
    ...own,
    trajectory: { ...own.trajectory, environments: [{ cwd: "/home/example/elsewhere" }] },
  }));
  const [record] = document.trajectory.extensions;
  if (record === undefined) throw new Error("the fixture keeps no record");

  const rollout = (record.extension.data as unknown as { rollout: { lines: Line[] } }).rollout;
  const context = rollout.lines.find((line) => line.type === "turn_context");
  if (context === undefined) throw new Error("the fixture keeps no turn context");

  rollout.lines.push({
    ...context,
    type: "event_msg",
    payload: {
      type: "thread_settings_applied",
      thread_id: "00000000-0000-4000-8000-000000000004",
      thread_settings: {
        model: "example-model-2",
        model_provider_id: "earlier-provider",
        approval_policy: "never",
        approvals_reviewer: "user",
        requested_approvals_reviewer: "user",
        permission_profile: { type: "disabled" },
        cwd: "/home/example/project",
        runtime_workspace_roots: ["/home/example/project", "/home/example/shared"],
        collaboration_mode: {
          mode: "default",
          settings: {
            model: "example-model-2",
            reasoning_effort: null,
            developer_instructions: null,
          },
        },
        disabled_plugin_ids: [],
        guardian_retention: { assistant_record_bytes: 3600, user_record_bytes: 3600 },
      },
    },
  } as Line);
  // The model edited, the provider kept: withModel would drop the provider the kept header then has no match for.
  const edited = structuredClone(document);
  const model = edited.trajectory.trajectories[0]?.trajectory.agent.model as
    | { name: string }
    | undefined;
  if (model === undefined) throw new Error("the fixture names no model");
  model.name = "edited-model";
  await withHome(async (home) => {
    const { lines } = await writeInto(home, edited, "/home/example/elsewhere");
    const settings = lines.find(
      (line) => line.type === "event_msg" && line.payload.type === "thread_settings_applied",
    );

    // The snapshot requires a provider (`ThreadSettingsSnapshot`): the trajectory's replaces the one it carried,
    // and the model, the one the trajectory was read with, follows the edit as the turn contexts do.
    expect(settings?.payload.thread_settings).toEqual({
      model: "edited-model",
      model_provider_id: "verbatim",
      approval_policy: "never",
      approvals_reviewer: "user",
      requested_approvals_reviewer: "user",
      permission_profile: { type: "disabled" },
      cwd: "/home/example/elsewhere",
      runtime_workspace_roots: ["/home/example/elsewhere", "/home/example/shared"],
      collaboration_mode: {
        mode: "default",
        settings: {
          model: "example-model-2",
          reasoning_effort: null,
          developer_instructions: null,
        },
      },
      disabled_plugin_ids: [],
      guardian_retention: { assistant_record_bytes: 3600, user_record_bytes: 3600 },
    });
  });
  // A trajectory naming no provider leaves the launcher's own on the event, whose snapshot requires one, the
  // provider the launcher then configures; the fill is the writer's, not the trajectory's, so under the header it
  // leaves without one the file reads back naming none.
  await withHome(async (home) => {
    const named = withoutFields(document.trajectory, ["agent.model.provider"]);
    const unnamed = {
      ...document,
      trajectory: withoutFields(
        named,
        unsupportedFields(named, "/home/example/elsewhere", document.blobs).map(
          (field) => field.path,
        ),
      ),
    };
    const { path, lines } = await writeInto(home, unnamed, "/home/example/elsewhere");
    const settings = lines.find(
      (line) => line.type === "event_msg" && line.payload.type === "thread_settings_applied",
    );

    expect(lines[0]?.payload).not.toHaveProperty("model_provider");
    expect(settings?.payload.thread_settings).toMatchObject({ model_provider_id: "verbatim" });
    const back = await read(path);
    expect(back.trajectory.trajectories[0]?.trajectory.agent.model?.provider).toBeUndefined();
  });
});

// Codex resumes a thread under the provider its newest file records: the header's, displaced by each later settings
// event's, whatever thread the event names, an event whose snapshot does not decode skipped (measured on 0.179.0
// for another thread's later event, GAPS `model-provider`; the skip from `decode_rollout_line`). A reader taking the
// thread's own newest event gave a provider the resume does not use. One reading differs: the launcher's own name
// under a header naming none is the writer's fill for a trajectory naming no provider (the snapshot requires one,
// the header does not), read as none; another name there is a provider the thread was moved under.
test("a thread's provider is its newest file's last decodable settings event's, any thread's, else the header's; the launcher's name under a header naming none reads as none; a write puts the trajectory's on the header and every event", async () => {
  const lines = jsonl.parse<Line>(
    readFileSync(join(FIXTURES, "second-turn.jsonl"), "utf8"),
  ) as Line[];
  const [meta] = lines;
  if (meta === undefined) throw new Error("the fixture has a session_meta line");
  const thread = String(meta.payload.id);
  const last = lines.at(-1);
  if (last === undefined) throw new Error("the fixture has lines");
  const settingsLine = (
    ordinal: number,
    threadId: string,
    provider: string,
    approval: "never" | null | "absent" = "never",
  ): Line =>
    ({
      timestamp: last.timestamp,
      ordinal,
      type: "event_msg",
      payload: {
        type: "thread_settings_applied",
        thread_id: threadId,
        thread_settings: {
          model: "example-model",
          model_provider_id: provider,
          ...(approval === "absent" ? {} : { approval_policy: approval }),
          approvals_reviewer: "user",
          requested_approvals_reviewer: "user",
          permission_profile: { type: "disabled" },
          cwd: "/home/example/project",
          runtime_workspace_roots: ["/home/example/project"],
          collaboration_mode: {
            mode: "default",
            settings: {
              model: "example-model",
              reasoning_effort: null,
              developer_instructions: null,
            },
          },
          disabled_plugin_ids: [],
          guardian_retention: { assistant_record_bytes: 3600, user_record_bytes: 3600 },
        },
      },
    }) as Line;
  const header = {
    ...meta,
    payload: { ...meta.payload, model_provider: "example-provider" },
  } as Line;
  const owned = settingsLine(ordinalOf(last) + 1, thread, "later-provider");
  const other = settingsLine(
    ordinalOf(last) + 2,
    "00000000-0000-4000-8000-00000000eeee",
    "other-thread-provider",
  );
  const undecodable = settingsLine(ordinalOf(last) + 3, thread, "skipped-provider", "absent");
  const nulled = settingsLine(ordinalOf(last) + 3, thread, "skipped-provider", null);
  const unnamedThread = settingsLine(ordinalOf(last) + 3, "not-a-uuid", "skipped-provider");
  const emptied = settingsLine(ordinalOf(last) + 3, thread, "");
  const unprovided = { ...meta, payload: { ...meta.payload, model_provider: "" } } as Line;
  // The header as the writer leaves it for a trajectory naming no provider, and the event it then fills.
  const unheaded = { ...meta, payload: omit(meta.payload, ["model_provider"]) } as Line;
  const filled = settingsLine(ordinalOf(last) + 1, thread, "verbatim");
  const providerOfLaid = async (
    home: string,
    laid: readonly Line[],
  ): Promise<string | undefined> => {
    const document = await read(writeRollout(home, laid));

    return document.trajectory.trajectories[0]?.trajectory.agent.model?.provider;
  };
  await withHome(async (home) => {
    expect(await providerOfLaid(join(home, "owned"), [header, ...lines.slice(1), owned])).toBe(
      "later-provider",
    );
    expect(
      await providerOfLaid(join(home, "other"), [header, ...lines.slice(1), owned, other]),
    ).toBe("other-thread-provider");
    // A snapshot serde would refuse is one Codex skips, the record before it standing: a required field absent or
    // null, or a thread_id present and no UUID; an empty provider is one the backfill replaces with the default.
    for (const [name, line] of [
      ["skipped", undecodable],
      ["nulled", nulled],
      ["unnamed-thread", unnamedThread],
    ] as const) {
      expect(await providerOfLaid(join(home, name), [header, ...lines.slice(1), owned, line])).toBe(
        "later-provider",
      );
    }
    expect(
      await providerOfLaid(join(home, "emptied"), [header, ...lines.slice(1), owned, emptied]),
    ).toBeUndefined();
    expect(
      await providerOfLaid(join(home, "unprovided"), [unprovided, ...lines.slice(1)]),
    ).toBeUndefined();
    // The writer's fill reads as none under a header naming none; the same event under a header naming the
    // launcher's own (the probe's threads, which the launcher writes under its name in both places) reads it, and
    // another name under a header naming none is the provider the thread was moved under.
    expect(
      await providerOfLaid(join(home, "filled"), [unheaded, ...lines.slice(1), filled]),
    ).toBeUndefined();
    expect(await providerOfLaid(join(home, "probe"), [meta, ...lines.slice(1), filled])).toBe(
      "verbatim",
    );
    expect(await providerOfLaid(join(home, "moved"), [unheaded, ...lines.slice(1), owned])).toBe(
      "later-provider",
    );

    // The trajectory's provider, the newest event's once read, goes on the header and on every event, so the
    // written thread resumes under it (`writtenProvider`).
    const document = await read(
      writeRollout(join(home, "source"), [header, ...lines.slice(1), owned]),
    );
    const target = join(home, "target");
    const written = await write(document, PROFILE, placedAt(target, WORKSPACE));
    const back = linesOf(written.paths[0] ?? "");
    const settings = back.find(
      (line) => line.type === "event_msg" && line.payload.type === "thread_settings_applied",
    );

    expect(back[0]?.payload.model_provider).toBe("later-provider");
    expect(settings?.payload.thread_settings).toMatchObject({
      model_provider_id: "later-provider",
    });
    const again = await documentRead(harness.session, target, thread);
    expect(again.trajectory.trajectories[0]?.trajectory.agent.model?.provider).toBe(
      "later-provider",
    );
  });
});

test.each(["text-turn.atif.jsonl", "tool-action.atif.jsonl", "compaction-step.atif.jsonl"])(
  "from(to(%s)) keeps every step of a trajectory from elsewhere, built from the profile's exemplars",
  async (name) => {
    const document = withModel(foreign(name), "example-model");
    await withHome(async (home) => {
      const written = await writeInto(home, document);
      const back = await read(written.path);

      expectReadsBackAs(back, document);
      expect(back.trajectory.trajectories[0]?.trajectory_id).toBe(written.sessionId);
      expect(written.sessionId).toMatch(UUID);
      expect(basename(written.path)).toContain(written.sessionId);
    });
  },
);

test("a fresh file has the lines resume reads, in the order the harness writes them, usage identified and summed", async () => {
  await withHome(async (home) => {
    const given = withModel(foreign("tool-action.atif.jsonl"), "example-model");
    const { lines, sessionId } = await writeInto(home, given);
    const kinds = lines.map((line) =>
      [line.type, line.payload.type ?? "", line.payload.role ?? ""]
        .filter((part) => part !== "")
        .join("."),
    );
    const [turn] = lines.filter((line) => line.type === "turn_context");
    const usage = lines
      .filter((line) => line.type === "token_usage_record")
      .map((line) => line.payload);

    expect(kinds).toEqual([
      "session_meta",
      "turn_context",
      "response_item.message.user",
      "response_item.message.assistant",
      "response_item.function_call",
      "token_usage_record",
      "event_msg.token_count",
      "response_item.function_call_output",
      "response_item.message.assistant",
      "token_usage_record",
      "event_msg.token_count",
    ]);
    expect(lines.map((line) => line.ordinal)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(lines[0]?.payload).toMatchObject({
      id: sessionId,
      session_id: sessionId,
      cwd: WORKSPACE,
      cli_version: PROFILE.harness.version,
      timestamp: "2026-01-02T11:00:00Z",
    });
    expect(lines[0]?.payload.base_instructions).toBeUndefined();
    expect(turn?.payload).toMatchObject({ cwd: WORKSPACE, model: "example-model" });
    expect(String(turn?.payload.turn_id)).toMatch(UUID);
    expect(lines[4]?.payload).toMatchObject({
      name: "shell",
      arguments: '{"command":"ls"}',
      call_id: "call-1",
    });
    expect(lines[6]?.payload).toMatchObject({
      type: "token_count",
      info: { last_token_usage: { total_tokens: 49 }, total_token_usage: { total_tokens: 49 } },
    });
    expect(lines[7]?.payload).toMatchObject({ call_id: "call-1", output: "README.md\n" });
    expect(lines[10]?.payload).toMatchObject({
      info: { last_token_usage: { total_tokens: 68 }, total_token_usage: { total_tokens: 117 } },
    });
    expect(usage[0]).toMatchObject({
      thread_id: sessionId,
      session_id: sessionId,
      turn_id: turn?.payload.turn_id,
      root_turn_id: turn?.payload.turn_id,
      usage: { input_tokens: 40, output_tokens: 9, total_tokens: 49 },
      turn_token_usage: { total_tokens: 49 },
      thread_token_usage: { total_tokens: 49 },
    });
    expect(usage[1]).toMatchObject({
      usage: { input_tokens: 60, output_tokens: 8, total_tokens: 68 },
      turn_token_usage: { input_tokens: 100, output_tokens: 17, total_tokens: 117 },
      thread_token_usage: { input_tokens: 100, output_tokens: 17, total_tokens: 117 },
    });
    expect(String(usage[0]?.response_id)).toMatch(/^resp_/);
    expect(
      lines.filter((line) => line.type === "response_item").map((line) => line.metadata),
    ).toEqual([
      { history_sequence: 1, sampled_through_sequence: 0, client_authored: false },
      { history_sequence: 2, sampled_through_sequence: 1, client_authored: false },
      { history_sequence: 3, sampled_through_sequence: 1, client_authored: false },
      { history_sequence: 4, sampled_through_sequence: 1, client_authored: false },
      { history_sequence: 5, sampled_through_sequence: 4, client_authored: false },
    ]);
  });
});

test("a step inserted between kept steps lands between them: order, sampling, and the usage sums of its turn", async () => {
  const document = await readFixtureDocument("text-turn.jsonl");
  const inserted: Step[] = [
    { source: "user", content: [{ type: "text", text: "Wait, one thing." }] },
    {
      source: "agent",
      content: [{ type: "text", text: "Yes?" }],
      metrics: { input_tokens: 10, output_tokens: 2 },
    },
  ];
  await withHome(async (home) => {
    const { lines } = await writeInto(
      home,
      withSteps(document, (steps) => steps.toSpliced(3, 0, ...inserted)),
    );

    expect(items(lines).map(firstText).slice(2)).toEqual([
      "Say hello.",
      "Wait, one thing.",
      "Yes?",
      "Hello from the model.",
    ]);
    expect(lines.map((line) => line.ordinal)).toEqual(lines.map((_line, index) => index));

    const metadata = lines
      .filter((line) => line.type === "response_item")
      .map(
        (line) => line.metadata as { history_sequence: number; sampled_through_sequence: number },
      );
    expect(metadata.map((entry) => entry.history_sequence)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(metadata.map((entry) => entry.sampled_through_sequence)).toEqual([0, 0, 0, 0, 4, 3]);

    const [fresh, kept] = lines
      .filter((line) => line.type === "token_usage_record")
      .map((line) => line.payload);
    expect(fresh).toMatchObject({
      turn_token_usage: { input_tokens: 10, output_tokens: 2 },
      thread_token_usage: { input_tokens: 10, output_tokens: 2 },
    });
    expect(kept).toMatchObject({
      response_id: "resp_0001",
      turn_id: fresh?.turn_id,
      usage: { input_tokens: 120, output_tokens: 8 },
      turn_token_usage: { input_tokens: 130, output_tokens: 10 },
      thread_token_usage: { input_tokens: 130, output_tokens: 10 },
    });
    expect(fresh?.turn_id).not.toBe("00000000-0000-4000-8000-0000000000b1");
    expect(String(fresh?.turn_id)).toMatch(UUID);
  });
});

test("a part appended to a read message changes that message: its identity stays, the kept part keeps its bytes, the new one renders plain", async () => {
  const document = await readFixtureDocument("text-turn.jsonl");
  const appended = replacing(document, 3, (step) => ({
    ...step,
    content: [...(step.content ?? []), { type: "text", text: "And more." }],
  }));
  await withHome(async (home) => {
    const { lines } = await writeInto(home, appended);
    const last = items(lines).at(-1);

    expect(last).toMatchObject({
      id: "msg_asst_1",
      role: "assistant",
      content: [
        { type: "output_text", text: "Hello from the model.", annotations: [] },
        { type: "output_text", text: "And more." },
      ],
    });
    const content = last?.content as unknown[] | undefined;
    expect(content?.[1]).toEqual({ type: "output_text", text: "And more." });
  });
});

// An unchanged reasoning item goes back as read, which the byte comparison over the reasoning fixtures above pins.
test("an edited reasoning text renders from the text, the kept encrypted content beside it", async () => {
  const document = await readFixtureDocument("reasoning-and-custom-tool.jsonl");
  const edited = replacing(document, 3, (step) => ({
    ...step,
    content: (step.content ?? []).map((part) =>
      part.type === "reasoning"
        ? { ...part, reasoning: { ...part.reasoning, text: "Edited thought." } }
        : part,
    ),
  }));
  await withHome(async (home) => {
    const { lines } = await writeInto(home, edited);
    const reasoning = items(lines).find((item) => item.type === "reasoning");

    expect(reasoning).toMatchObject({
      summary: [{ type: "summary_text", text: "Edited thought." }],
      encrypted_content: "ZXhhbXBsZS1zaWduYXR1cmU=",
    });
    expect(reasoning?.content).toBeUndefined();
  });
});

// A spawned agent's turn context names its own turn and the root of its spawn tree (`root_turn_id`, apart from
// its parent's id, spawn.rs and turn_context.rs at rust-v0.180.0), and Codex stamps both onto the usage records of
// that turn, the compaction's own included (state/session.rs); the writer carries both from the turn context it
// settles a record under.
test("to(from(a thread whose second turn is a spawned agent's)) keeps the root turn on every usage record of that turn, the compaction's included", async () => {
  const lines = linesOf(join(FIXTURES, "compaction.jsonl"));
  const [first, second] = lines.filter((line) => line.type === "turn_context");
  if (first === undefined || second === undefined) throw new Error("two turn contexts expected");

  const root = first.payload.turn_id;
  second.payload.root_turn_id = root;
  for (const line of lines) {
    if (line.type === "token_usage_record" && line.payload.turn_id === second.payload.turn_id) {
      line.payload.root_turn_id = root;
    }
    if (line.type === "compacted") {
      (line.payload.latest_token_usage_record as Record<string, unknown>).root_turn_id = root;
    }
  }
  await withHome(async (home) => {
    const document = await read(writeRollout(join(home, "rollout"), lines));
    const { lines: written } = await writeInto(join(home, "written"), document);

    expect(written).toEqual(lines);
    expect(
      written
        .filter((line) => line.type === "token_usage_record")
        .map((line) => [line.payload.turn_id, line.payload.root_turn_id]),
    ).toEqual([
      [root, root],
      [second.payload.turn_id, root],
      [second.payload.turn_id, root],
    ]);
  });
});

test("an edited compaction summary rebuilds the replacement history; a fresh compaction after a kept one continues the window chain", async () => {
  const document = await readFixtureDocument("compaction.jsonl");
  const edited = withSteps(document, (steps) => [
    ...setInUnsafe(steps, [5, "compaction"], { summary: "New summary." }),
    { source: "system", compaction: { summary: "Second summary." } },
  ]);
  await withHome(async (home) => {
    const { lines } = await writeInto(home, edited);
    const [first, second] = lines
      .filter((line) => line.type === "compacted")
      .map((line) => line.payload);
    const history = (first?.replacement_history ?? []) as Record<string, unknown>[];

    expect(first?.message).toBe("New summary.");
    expect(history.map((item) => firstText(item)?.slice(0, 16))).toEqual([
      "<skills_instruct",
      "# AGENTS.md inst",
      "First question.",
      "New summary.",
    ]);
    expect(first?.replacement_history_metadata).toHaveLength(4);
    expect(second).toMatchObject({
      message: "Second summary.",
      window_number: 2,
      previous_window_id: "00000000-0000-4000-8000-0000000000a6",
    });
    expect(
      ((second?.replacement_history ?? []) as Record<string, unknown>[]).map((item) =>
        firstText(item)?.slice(0, 16),
      ),
    ).toEqual([
      "<skills_instruct",
      "# AGENTS.md inst",
      "First question.",
      "New summary.",
      "Second question.",
      "Second summary.",
    ]);
  });
});

test("fresh steps appended to a read rollout land after its trailing context lines, so its last step keeps its usage", async () => {
  const document = await readFixtureDocument("text-turn.jsonl");
  const appended = withSteps(document, (steps) => [
    ...steps,
    { source: "user", content: [{ type: "text", text: "One more." }] },
    {
      source: "agent",
      content: [{ type: "text", text: "Sure." }],
      metrics: { input_tokens: 5, output_tokens: 1 },
    },
  ]);
  await withHome(async (home) => {
    const { lines, path } = await writeInto(home, appended);
    const tail = lines
      .slice(-6)
      .map((line) => `${line.type}${line.payload.type ? `.${String(line.payload.type)}` : ""}`);
    const back = await read(path);

    expect(tail).toEqual([
      "event_msg.task_complete",
      "turn_context",
      "response_item.message",
      "response_item.message",
      "token_usage_record",
      "event_msg.token_count",
    ]);
    expect(back.trajectory.trajectories[0]?.steps[3]?.metrics?.response_id).toBe("resp_0001");
    expect(back.trajectory.trajectories[0]?.steps[5]?.metrics?.input_tokens).toBe(5);
  });
});

test("a fresh step prepended before the first kept step lands first, right after session_meta", async () => {
  const document = await readFixtureDocument("text-turn.jsonl");
  const prepended = withSteps(document, (steps) => [
    { source: "user", content: [{ type: "text", text: "Before anything." }] },
    ...steps,
  ]);
  await withHome(async (home) => {
    const { lines } = await writeInto(home, prepended);

    expect(lines.slice(0, 3).map((line) => line.type)).toEqual([
      "session_meta",
      "turn_context",
      "response_item",
    ]);
    expect(firstText(lines[2]?.payload)).toBe("Before anything.");
    expect(lines.map((line) => line.ordinal)).toEqual(lines.map((_line, index) => index));
  });
});

test("a fresh turn context and usage record name the trajectory's model, as the derivation does", async () => {
  const document = foreign("text-turn.atif.jsonl");
  const model = document.trajectory.trajectories[0]?.trajectory.agent.model?.name;
  await withHome(async (home) => {
    const { lines } = await writeInto(home, document);

    expect(model).toBeDefined();
    expect(lines.find((line) => line.type === "turn_context")?.payload.model).toBe(model);
    expect(lines.find((line) => line.type === "token_usage_record")?.payload.model).toBe(model);
  });
});

// A caller writing ATIF from the spec alone may name no call's place: ATIF appends such a call's marker to the
// content, the writer lays its item there, and the reader gives the marker back there (GAPS atif-fields, the filled
// bullet); a call listed before one a marker names would come back reordered, so it goes with its marker.
test("a call no part names is laid after the content and reads back with its marker there; listed before a call a marker names, it goes", async () => {
  const base = foreign("text-turn.atif.jsonl");
  const call = (id: string): Action => ({
    action_id: id,
    name: "shell",
    arguments: { command: "pwd" },
    output: [{ type: "text", text: "/tmp\n" }],
  });
  const appended = (content: ContentPart[], actions: Action[]): SessionDocument =>
    withSteps(base, (steps) => [
      ...steps,
      {
        source: "agent",
        content,
        actions,
        metrics: { input_tokens: 3, output_tokens: 1 },
      },
    ]);
  const text: ContentPart = { type: "text", text: "Checking." };
  const marker = (id: string): ContentPart => ({ type: "action", action_id: id });
  const calls = [call("call-8"), call("call-9")];
  const last = stepsOf(appended([text], calls)).length - 1;
  // The appended response, timeless, takes the write's instant on its lines, so the session record's end and
  // rollup the fixture declares would read back moved, and go.
  const moved = ["sessions[0].session.end_time", "sessions[0].session.final_metrics"];
  await withHome(async (home) => {
    for (const content of [[text], [text, marker("call-8")]]) {
      const document = appended(content, calls);
      const error = await refusalOf(document, home);
      expect((error as UnsupportedFieldsError).paths).toEqual(moved);

      const reduced = { ...document, trajectory: withoutFields(document.trajectory, moved) };
      const written = await writeInto(home, reduced);
      const items_ = items(written.lines).filter((item) => item.type === "function_call");
      expect(items_.map((item) => item.call_id)).toEqual(["call-8", "call-9"]);
      expectReadsBackAs(
        await read(written.path),
        withSteps(reduced, (steps) => steps.map(markedStep)),
      );
    }

    const reversed = appended([text, marker("call-9")], calls);
    const error = await refusalOf(reversed, home);
    expect((error as UnsupportedFieldsError).paths).toContain(`steps[${last}].actions[0]`);
  });
});

test("a fresh compaction carries the thread's first window and its last usage record, not the exemplar's blanks", async () => {
  const document = await readFixtureDocument("compaction.jsonl");
  const extended = withSteps(document, (steps) => [
    ...steps,
    { source: "system", compaction: { summary: "Second summary." } },
  ]);
  await withHome(async (home) => {
    const { lines } = await writeInto(home, extended);
    const fresh = lines.filter((line) => line.type === "compacted").at(-1)?.payload;

    expect(fresh).toMatchObject({
      first_window_id: "00000000-0000-4000-8000-0000000000a5",
      latest_token_usage_record: { response_id: "resp_0003" },
    });
    // Codex replays a compaction only with resume metadata it can read: the thread's id in its typed field, no
    // running turn when nothing follows, the model of the turn before; and no retained context of the probe's.
    expect(fresh).toMatchObject({
      resume_metadata: {
        dynamic_tools: { thread_id: "00000000-0000-4000-8000-000000000005", tools: [] },
        last_started_turn_id: null,
        turn_attribution: null,
        previous_turn_settings: { model: "example-model" },
      },
      retained_context: null,
    });
  });
  // With a turn after it, the turn that was running is the one the turn context after the line opens.
  const continued = withSteps(extended, (steps) => [
    ...steps,
    { source: "user", content: [{ type: "text", text: "Go on." }] },
  ]);
  await withHome(async (home) => {
    const { lines } = await writeInto(home, continued);
    const at = lines.findLastIndex((line) => line.type === "compacted");
    const turn = lines.slice(at + 1).find((line) => line.type === "turn_context")?.payload.turn_id;

    expect(typeof turn).toBe("string");
    expect(lines[at]?.payload.resume_metadata).toMatchObject({
      last_started_turn_id: turn,
      turn_attribution: { turn_id: turn, root_turn_id: turn, turn_trigger: "exec" },
    });
  });
});

// Codex seeds its token info on resume from the last token_count event and compacts past its count, so each fresh
// response's usage record is followed by one carrying that usage as the last and the thread total so far.
test("a fresh response's usage record is followed by a token_count event with its usage, the thread total, and the exemplar's window", async () => {
  const document = withModel(foreign("compaction-step.atif.jsonl"), "example-model");
  await withHome(async (home) => {
    const { lines } = await writeInto(home, document);
    const pairs = lines.flatMap((line, index) =>
      line.type === "token_usage_record" ? [[line, lines[index + 1]] as const] : [],
    );

    expect(pairs.length).toBeGreaterThan(0);
    for (const [record, next] of pairs) {
      expect(next?.type).toBe("event_msg");
      expect(next?.payload).toMatchObject({
        type: "token_count",
        info: {
          last_token_usage: record.payload.usage,
          total_token_usage: record.payload.thread_token_usage,
          model_context_window: 258400,
        },
      });
    }
  });
});

test("a profile whose exemplars came from exemplars() over hand-authored rollouts writes a foreign trajectory that reads back", async () => {
  const profile = {
    ...PROFILE,
    exemplars: await exemplars(
      { sessionId: "", paths: ROLLOUTS.map((name) => join(FIXTURES, name)) },
      FIXTURES,
    ),
  };
  const document = withModel(foreign("tool-action.atif.jsonl"), "example-model");
  await withHome(async (home) => {
    const written = await writeInto(home, document, WORKSPACE, profile);

    expectReadsBackAs(await read(written.path), document);
  });
});

// Every turn context and usage record names a model, and neither the exemplar's nor a kept context's stands in
// for the document's: a read rollout whose agent and steps all lost their model is refused too, before anything
// is written, since its kept turn contexts would otherwise keep the model as read.
test("a trajectory naming no model anywhere is refused before anything is written, kept turn contexts included, and the exemplar's model never stands in", async () => {
  const document = foreign("tool-action.atif.jsonl");
  const read = await readFixtureDocument("second-turn.jsonl");
  // The provider stays: without it the kept rollout's provider line has no home and the walk's refusal comes first.
  const modelless = withSteps(
    { ...read, trajectory: withoutFields(read.trajectory, ["agent.model.name"]) },
    (steps) => steps.map((step) => omit(step, ["model"])),
  );
  await withHome(async (home) => {
    // No drop makes such a document writable, so the writer raises the shared unwritable error, not a refusal.
    for (const unwritable of [document, modelless]) {
      const error = await write(unwritable, PROFILE, placedAt(home, WORKSPACE)).then(
        () => undefined,
        (thrown: unknown) => thrown,
      );
      expect(error).toBeInstanceOf(UnwritableDocumentError);
      expect((error as UnwritableDocumentError).path).toBe("agent.model");
    }
    expect(readdirSync(home)).toEqual([]);

    const { lines } = await writeInto(home, withModel(document, "given-model"));
    const models = lines
      .filter((line) => line.type === "turn_context" || line.type === "token_usage_record")
      .map((line) => line.payload.model);
    expect(models.length).toBeGreaterThan(1);
    expect(new Set(models)).toEqual(new Set(["given-model"]));
  });
});

// The walk's refusal comes before the model is read: a model carried by a refused field is none of the document
// the writer builds from, so the refusal names that field, never the model its drop leaves missing.
test("a document whose only model sits on a system text step is refused by that step's model path, not by the model its drop leaves missing", async () => {
  const read = await readFixtureDocument("second-turn.jsonl");
  const first = read.trajectory.trajectories[0]?.steps.find((step) => step.source === "user");
  if (first === undefined) throw new Error("the fixture has no user step");

  const document = withSteps(
    { ...read, trajectory: withoutFields(read.trajectory, ["agent.model"]) },
    () => [
      omit(first, ["model"]),
      {
        source: "system",
        start_time: first.start_time,
        content: [{ type: "text", text: "A note." }],
        model: { name: "gpt-5" },
      },
    ],
  );
  await withHome(async (home) => {
    const error = await refusalOf(document, home);

    expect(error).toBeInstanceOf(UnsupportedFieldsError);
    // The step-level paths whole; the kept rollout's own lines read back moved beside them.
    const paths = (error as UnsupportedFieldsError).paths;
    expect(paths.filter((path) => path.startsWith("steps"))).toEqual(["steps[1].model"]);
  });
});

test("an action output part the store has no form for is refused by its path, not dropped; the only part, the output list goes whole with it folded under", async () => {
  const document = withSteps(foreign("text-turn.atif.jsonl"), (steps) => [
    ...steps,
    {
      source: "agent",
      content: [{ type: "action", action_id: "call-7" }],
      actions: [
        {
          action_id: "call-7",
          name: "shell",
          arguments: { command: "x" },
          output: [{ type: "data", data: { ok: true } }],
        },
      ],
    },
  ]);
  await withHome(async (home) => {
    const error = await refusalOf(document, home);

    expect(error).toBeInstanceOf(UnsupportedFieldsError);
    // The appended step, timeless, takes the write's instant on its lines, so the session record's end and
    // rollup the fixture declares would read back moved.
    expect((error as UnsupportedFieldsError).paths).toEqual([
      "steps[2].actions[0].output",
      "sessions[0].session.end_time",
      "sessions[0].session.final_metrics",
    ]);
  });
});

// The derivation admits the document before it builds an item, so a retained custom call whose input is no
// string is refused by the walk (its call goes whole, NO_CUSTOM_INPUT) and no empty input is ever written in its
// place; the builder takes the admitted steps alone, which type the input as one string.
test("a retained custom call whose input is no string is refused by the walk before the derivation builds an item", async () => {
  const document = await readFixtureDocument("reasoning-and-custom-tool.jsonl");
  const edited = withSteps(document, (steps) =>
    steps.map((step) => ({
      ...step,
      actions: step.actions?.map((action) =>
        extensionOf<ActionExtension>(action)?.item === undefined
          ? action
          : { ...action, arguments: { input: { x: 1 } } },
      ),
    })),
  );

  const derive = () => deriveRequest(edited, ownProfile(PROFILE), NEXT_TURN, PLACEMENT, RECORDED);
  expect(derive).toThrow(UnsupportedFieldsError);
  expect(derive).toThrow(`steps[3].actions: ${NOTHING_LEFT} (actions[0]: ${NO_CUSTOM_INPUT})`);
});

test("a fresh user inserted before a kept response renumbers the kept compaction's history after it, with no number twice", async () => {
  const document = await readFixtureDocument("compaction.jsonl");
  const inserted = inserting(document, 3, {
    source: "user",
    content: [{ type: "text", text: "Inserted." }],
  });
  await withHome(async (home) => {
    const { lines } = await writeInto(home, inserted);
    const numbers = lines
      .filter((line) => line.type === "response_item")
      .map((line) => (line.metadata as { history_sequence: number }).history_sequence);
    const compacted = lines.find((line) => line.type === "compacted")?.payload;
    const history = (compacted?.replacement_history_metadata ?? []) as {
      history_sequence: number;
    }[];

    expect(numbers).toEqual([1, 2, 3, 4, 5, 6, 8, 9]);
    expect(history.map((entry) => entry.history_sequence)).toEqual([1, 2, 3, 4, 7]);
  });
});

test("a fresh turn prepended to a kept rollout lands whole before the first kept line, its usage under its own turn", async () => {
  const document = await readFixtureDocument("text-turn.jsonl");
  const prepended = withSteps(document, (steps) => [
    { source: "user", content: [{ type: "text", text: "Before anything." }] },
    {
      source: "agent",
      content: [{ type: "text", text: "Early." }],
      metrics: { input_tokens: 3, output_tokens: 1 },
    },
    ...steps,
  ]);
  await withHome(async (home) => {
    const { lines } = await writeInto(home, prepended);
    const head = lines.slice(0, 6);
    const turnId = head[1]?.payload.turn_id;

    expect(head.map((line) => line.type)).toEqual([
      "session_meta",
      "turn_context",
      "response_item",
      "response_item",
      "token_usage_record",
      "event_msg",
    ]);
    expect(head[4]?.payload).toMatchObject({ turn_id: turnId, root_turn_id: turnId });
    expect(lines[6]?.payload.type).toBe("task_started");
  });
});

test("a fresh agent step inside a kept turn takes that turn's id on its usage record, not the last turn's", async () => {
  const document = await readFixtureDocument("second-turn.jsonl");
  const inserted = inserting(document, 4, {
    source: "agent",
    content: [{ type: "text", text: "More on the first." }],
    metrics: { input_tokens: 7, output_tokens: 1 },
  });
  await withHome(async (home) => {
    const { lines } = await writeInto(home, inserted);
    const fresh = lines
      .filter((line) => line.type === "token_usage_record")
      .map((line) => line.payload)[1];

    expect(fresh).toMatchObject({
      usage: { input_tokens: 7 },
      turn_id: "00000000-0000-4000-8000-0000000000b4",
      root_turn_id: "00000000-0000-4000-8000-0000000000b4",
      turn_token_usage: { input_tokens: 57, output_tokens: 4 },
      thread_token_usage: { input_tokens: 57, output_tokens: 4 },
    });
  });
});

test("a fresh compaction inserted before a kept one takes the chain's first place, and the kept one follows it", async () => {
  const document = await readFixtureDocument("compaction.jsonl");
  const inserted = inserting(document, 4, {
    source: "system",
    compaction: { summary: "Early summary." },
  });
  await withHome(async (home) => {
    const { lines } = await writeInto(home, inserted);
    const [early, kept] = lines
      .filter((line) => line.type === "compacted")
      .map((line) => line.payload);

    expect(early).toMatchObject({
      window_number: 1,
      first_window_id: "00000000-0000-4000-8000-0000000000a5",
      previous_window_id: "00000000-0000-4000-8000-0000000000a5",
    });
    expect(kept).toMatchObject({
      window_number: 2,
      first_window_id: "00000000-0000-4000-8000-0000000000a5",
      previous_window_id: early?.window_id,
      window_id: "00000000-0000-4000-8000-0000000000a6",
    });
  });
});

// A line keeps its timestamp as the text written, so a fraction finer than a millisecond reads back as given; a
// writer that passed it through Date would truncate it in silence and pass every other test here. The step is a
// person's before the last, so the thread's start and the file's end stand; its one line carries its end too.
test("a time finer than a millisecond reads back as the text written", async () => {
  const document = await readFixtureDocument("text-turn.jsonl");
  const steps = stepsOf(document);
  const index = steps.findIndex(
    (step, at) => step.source === "user" && at > 0 && at < steps.length - 1,
  );
  const start = steps[index]?.start_time ?? "";
  if (!/\.\d{3}Z$/.test(start)) throw new Error(`the fixture's step ${index} start is ${start}`);

  const given = `${start.slice(0, -1)}4567Z`;
  const edited = replacing(document, index, (step) => ({
    ...step,
    start_time: given,
    ...(step.end_time === undefined ? {} : { end_time: given }),
  }));
  await withHome(async (home) => {
    const { path } = await writeInto(home, edited);
    expect(stepsOf(await read(path))[index]?.start_time).toBe(given);
  });
});

// A reverted thread is two files, the child's header naming the base's retained prefix by ordinal and byte: `to`
// writes the lineage back as it was, the base as its retained prefix (the reverted tail is not the thread's), the
// child byte for byte, so Codex resumes the child and reads the same history; one file would lose the lineage, and
// a child written alone would name a base the home does not hold.
test("to(from(a reverted pair)) keeps the lineage: the child byte for byte under its two-id name, the base as its retained prefix, both listed as the session's files", async () => {
  const document = await read(join(REVERTED.dir, REVERTED.child));
  await withHome(async (home) => {
    const files = await write(document, PROFILE, placedAt(home, WORKSPACE));
    const [base = "", child = ""] = files.paths;

    expect(files.sessionId).toBe(REVERTED.thread);
    expect(files.paths.map((path) => relative(home, path))).toEqual([
      `sessions/2026/03/04/${REVERTED.base}`,
      `sessions/2026/03/04/${REVERTED.child}`,
    ]);
    expect(readFileSync(child, "utf8")).toBe(
      readFileSync(join(REVERTED.dir, REVERTED.child), "utf8"),
    );
    expect(readFileSync(base)).toEqual(
      readFileSync(join(REVERTED.dir, REVERTED.base)).subarray(0, REVERTED.offset),
    );
    expect(harness.session.files(home, REVERTED.thread)).toEqual([base, child]);

    const back = await documentRead(harness.session, home, REVERTED.thread);
    expectReadsBackAs(back, document);
  });
});

// A step appended to the thread lands in the child, after the leaf's header, so the base comes back as read and the
// child's history base still names the same prefix; the thread's identity reaches both files and the base's name.
test("a step appended to a reverted pair lands in the child and leaves the base's prefix as read; a changed trajectory id renames both files and the history base", async () => {
  const document = await read(join(REVERTED.dir, REVERTED.child));
  const appended = withSteps(document, (steps) => [
    ...steps,
    { source: "user", content: [{ type: "text", text: "Fourth question." }] },
  ]);
  await withHome(async (home) => {
    const files = await write(appended, PROFILE, placedAt(home, WORKSPACE));
    const [base, child] = files.paths;

    expect(readFileSync(base ?? "")).toEqual(
      readFileSync(join(REVERTED.dir, REVERTED.base)).subarray(0, REVERTED.offset),
    );
    const lines = linesOf(child ?? "");
    expect(lines.map((line) => line.ordinal)).toEqual([9, 10, 11, 12, 13, 14, 15]);
    expect(lines[0]?.payload.history_base).toEqual({
      thread_id: REVERTED.thread,
      end_ordinal_exclusive: REVERTED.cut,
      end_byte_offset: REVERTED.offset,
    });
    expect(firstText(items(lines).at(-1))).toBe("Fourth question.");
  });

  const other = "00000000-0000-4000-8000-000000000077";
  const renamed = withThreadId(document, other);
  await withHome(async (home) => {
    const files = await write(renamed, PROFILE, placedAt(home, WORKSPACE));
    const [base, child] = files.paths;

    // The copy's successor takes a rollout id of its own under the new thread, the thread's id plus its position
    // in the lineage, so the two threads' files never share a rollout id in one home and a same-second lineage
    // keeps its filename order (GAPS `lineage`).
    expect(files.paths.map((path) => basename(path))).toEqual([
      REVERTED.base.replace(REVERTED.thread, other),
      `rollout-2026-03-04T12-10-00-${other}_00000000-0000-4000-8000-000000000078.jsonl`,
    ]);
    expect(linesOf(child ?? "")[0]?.payload.history_base).toEqual({
      thread_id: other,
      end_ordinal_exclusive: REVERTED.cut,
      end_byte_offset: statSync(base ?? "").size,
    });
    expect(linesOf(base ?? "")[0]?.payload.id).toBe(other);
  });
});

// The end-state table both ways through a real write: an edited stop reason renders on the step's last item and
// reads back as itself, a step naming none reads back the item's own status, the kept end event keeps the
// trajectory's status, and a word no item status spells, or one the kept event contradicts, is refused by its path.
test("the end state round-trips: a mapped stop reason spells on the last item, a missing one takes the item's own, the kept end event keeps the status, and an unspelled word is refused by path", async () => {
  const document = await readFixtureDocument("text-turn.jsonl");
  const answer = stepsOf(document).findIndex((step) => step.source === "agent");
  const edited = replacing(document, answer, (step) => ({ ...step, stop_reason: "max_tokens" }));
  await withHome(async (home) => {
    const { path, lines } = await writeInto(home, edited);
    const item = lines.filter((line) => line.type === "response_item").at(-1)?.payload;

    expect(item).toMatchObject({
      role: "assistant",
      status: "incomplete",
      incomplete_details: { reason: "max_output_tokens" },
    });
    const back = await read(path);
    expect(stepsOf(back)[answer]?.stop_reason).toBe("max_tokens");
    expect(back.trajectory.trajectories[0]?.trajectory.status).toBe("completed");
  });
  const nameless = replacing(document, answer, (step) => omit(step, ["stop_reason"]));
  await withHome(async (home) => {
    const { path } = await writeInto(home, nameless);

    expect(stepsOf(await read(path))[answer]?.stop_reason).toBe("completed");
  });

  const fields = (edit: Parameters<typeof replacing>[2]) =>
    unsupportedFields(replacing(document, answer, edit).trajectory, WORKSPACE, document.blobs).map(
      (field) => [field.path, field.why, field.readsBackAs],
    );
  expect(fields((step) => ({ ...step, stop_reason: "errored" }))).toEqual([
    [`steps[${answer}].stop_reason`, expect.stringMatching(/^no item status spells it/), undefined],
  ]);
  // The word the row would read back is the field's own; the sentence is not read for it.
  expect(fields((step) => ({ ...step, stop_reason: "tools" }))).toEqual([
    [`steps[${answer}].stop_reason`, expect.any(String), "completed"],
  ]);
  // The kept task_complete settles the status, so another word goes by its path with the derivation's reason.
  const cancelled = withRoot(document, (root) => ({
    ...root,
    trajectory: { ...root.trajectory, status: "cancelled" },
  }));
  expect(
    unsupportedFields(cancelled.trajectory, WORKSPACE, document.blobs).map((field) => field.path),
  ).toEqual(["status"]);
});

test("a stop reason on a call-ending response spells completed on the call item and reads back as tools; completed there is refused naming tools", async () => {
  const document = await readFixtureDocument("tool-calls.jsonl");
  const steps = stepsOf(document);
  const call = steps.findIndex((step) => (step.actions ?? []).length > 0);
  const completed = replacing(document, call, (step) => ({ ...step, stop_reason: "completed" }));

  expect(steps[call]?.stop_reason).toBe("tools");
  expect(
    unsupportedFields(completed.trajectory, WORKSPACE, document.blobs).map((field) => [
      field.path,
      field.readsBackAs,
    ]),
  ).toEqual([[`steps[${call}].stop_reason`, "tools"]]);
  await withHome(async (home) => {
    const { path, lines } = await writeInto(home, document);
    const calls = lines.filter((line) => line.payload.type === "function_call");

    expect(calls.map((line) => line.payload.status)).toEqual([
      "completed",
      "completed",
      "completed",
      "completed",
    ]);
    expect(stepsOf(await read(path)).map((step) => step.stop_reason)).toEqual(
      steps.map((step) => step.stop_reason),
    );
  });
});

// An item whose status reads as the step's word stands as read, its own reason with it: an incomplete item under a
// reason the table does not map keeps that reason through a write, where a respelling would have dropped it.
test("an unchanged incomplete item keeps the reason the table does not map, and the writer orders the end events by ordinal before reading the status", async () => {
  const document = await readFixtureDocument("text-turn.jsonl");
  const answer = stepsOf(document).findIndex((step) => step.source === "agent");
  const steered = replacing(document, answer, (step) => {
    const record = extensionOf<StepExtension>(step);
    const [item] = record?.items ?? [];
    if (record === undefined || item === undefined) throw new Error("the answer keeps no item");

    const items = [
      {
        ...item,
        item: {
          ...item.item,
          status: "incomplete",
          incomplete_details: { reason: "max_messages" },
        },
      },
    ];

    return {
      ...step,
      stop_reason: "incomplete",
      extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { ...record, items } },
    } as unknown as Step;
  });
  await withHome(async (home) => {
    const { path, lines } = await writeInto(home, steered);
    const item = lines.filter((line) => line.type === "response_item").at(-1)?.payload;

    expect(item).toMatchObject({
      status: "incomplete",
      incomplete_details: { reason: "max_messages" },
    });
    expect(stepsOf(await read(path))[answer]?.stop_reason).toBe("incomplete");
  });

  // The kept record lists a turn_aborted after the task_complete by ordinal, placed before it in the array: the
  // written file sorts the lines, so the run ends aborted, and a declared completed status goes by its path.
  const aborted = withRoot(document, (root) => ({
    ...root,
    trajectory: { ...root.trajectory, status: "completed" },
  }));
  const index = keptRecordIndex(aborted.trajectory);
  const data = aborted.trajectory.extensions[index]?.extension
    .data as unknown as TrajectoryExtension;
  const last = data.rollout.lines.at(-1);
  if (last === undefined) throw new Error("the fixture keeps no context line");
  const abort = {
    timestamp: last.timestamp,
    ordinal: last.ordinal + 1,
    type: "event_msg" as const,
    payload: { type: "turn_aborted", turn_id: "t1", reason: "interrupted" },
  };
  const disordered = planted(
    aborted,
    ["extensions", index, "extension", "data", "rollout", "lines"],
    [abort, ...data.rollout.lines],
  );
  expect(
    unsupportedFields(disordered.trajectory, WORKSPACE, document.blobs).map((field) => field.path),
  ).toEqual(["status"]);
});

// A step the file fills a stop reason for on read back counts as an inference the given document did not count,
// so the rollups derive from the steps as they read back: a declared rollup counting the given steps goes by its
// path on the trajectory and the session alike, and the reread headers agree with each other. The control names
// `tools` itself and keeps its count.
test("the rollups are held to the steps as they read back: an action-only step without a stop reason counts once written, on the trajectory and the session alike", async () => {
  const document = await readFixtureDocument("text-turn.jsonl");
  const call = (stop: string | undefined): Step => ({
    source: "agent",
    start_time: "2026-03-04T09:00:02.000Z",
    end_time: "2026-03-04T09:00:02.500Z",
    content: [{ type: "action", action_id: "call-rollup" }],
    actions: [
      {
        action_id: "call-rollup",
        name: "shell",
        arguments: { command: "ls" },
        output: [{ type: "text", text: "ok" }],
        start_time: "2026-03-04T09:00:02.000Z",
        end_time: "2026-03-04T09:00:02.500Z",
      },
    ],
    ...(stop === undefined ? {} : { stop_reason: stop }),
  });
  const declaring = (stop: string | undefined): SessionDocument => {
    const appended = withSteps(document, (steps) => [...steps, call(stop)]);

    return { ...appended, trajectory: hydrate(appended.trajectory) };
  };
  const totals = (trajectory: ReturnType<typeof hydrate>) => [
    trajectory.trajectories[0]?.trajectory.final_metrics?.total_llm_calls,
    trajectory.sessions[0]?.session.final_metrics?.total_llm_calls,
  ];

  const uncounted = declaring(undefined);
  expect(totals(uncounted.trajectory)).toEqual([1, 1]);
  const refused = unsupportedFields(uncounted.trajectory, WORKSPACE, uncounted.blobs).map(
    (field) => field.path,
  );
  expect(refused).toEqual(["final_metrics", "sessions[0].session.final_metrics"]);
  await withHome(async (home) => {
    const reduced = { ...uncounted, trajectory: withoutFields(uncounted.trajectory, refused) };
    const { path } = await writeInto(home, reduced);

    expect(totals(hydrate((await read(path)).trajectory))).toEqual([2, 2]);
  });

  const counted = declaring("tools");
  expect(totals(counted.trajectory)).toEqual([2, 2]);
  expect(unsupportedFields(counted.trajectory, WORKSPACE, counted.blobs)).toEqual([]);
});

// A response whose end the document leaves out reads back ending at its last line, the usage record's, so a rollup
// and a session end counting the given steps go by their paths on both headers; the admission derives them from the
// writer's own projection of each step, never from the given fields alone. The control keeps the end the line
// carries and names nothing.
test("the rollups and the session's end are held to the times the lines give back: a response without its end reads back ending at its usage line", async () => {
  const document = await readFixtureDocument("text-turn.jsonl");
  const answer = stepsOf(document).findIndex((step) => step.source === "agent");
  const endless = replacing(document, answer, (step) => omit(step, ["end_time", "stop_reason"]));
  const declared = { ...endless, trajectory: hydrate(endless.trajectory) };
  const ends = (trajectory: ReturnType<typeof hydrate>) => [
    trajectory.trajectories[0]?.trajectory.final_metrics?.total_duration_ms,
    trajectory.sessions[0]?.session.final_metrics?.total_duration_ms,
    trajectory.sessions[0]?.session.end_time,
  ];

  expect(ends(declared.trajectory)).toEqual([1000, 1000, "2026-03-04T09:00:01.000Z"]);
  const refused = unsupportedFields(declared.trajectory, WORKSPACE, declared.blobs).map(
    (field) => field.path,
  );
  expect(refused.toSorted()).toEqual([
    "final_metrics",
    "sessions[0].session.end_time",
    "sessions[0].session.final_metrics",
  ]);
  await withHome(async (home) => {
    const reduced = { ...declared, trajectory: withoutFields(declared.trajectory, refused) };
    const { path } = await writeInto(home, reduced);

    expect(ends(hydrate((await read(path)).trajectory))).toEqual([
      1100,
      1100,
      "2026-03-04T09:00:01.100Z",
    ]);
  });

  const kept = replacing(document, answer, (step) => omit(step, ["stop_reason"]));
  const control = { ...kept, trajectory: hydrate(kept.trajectory) };
  expect(ends(control.trajectory)).toEqual([1100, 1100, "2026-03-04T09:00:01.100Z"]);
  expect(unsupportedFields(control.trajectory, WORKSPACE, control.blobs)).toEqual([]);
});

// Every time the writer chooses comes from the one projection the admission reads: a kept compaction's line keeps
// its own timestamp when the step names none, and the thread's start the writer puts in session_meta is the
// projected first step's where the trajectory names none. A declared rollup or session start that the file gives
// back unchanged passes; the controls name the times outright.
test("a kept compaction without its step's times keeps its line's time in the rollups, and a declared session start stands when the first step carries only an end", async () => {
  const document = await readFixtureDocument("compaction.jsonl");
  const compaction = stepsOf(document).findIndex((step) => step.compaction !== undefined);
  const timeless = replacing(document, compaction, (step) =>
    omit(step, ["start_time", "end_time"]),
  );
  const declared = { ...timeless, trajectory: hydrate(timeless.trajectory) };
  const ends = (trajectory: ReturnType<typeof hydrate>) => [
    trajectory.trajectories[0]?.trajectory.final_metrics?.total_duration_ms,
    trajectory.sessions[0]?.session.final_metrics?.total_duration_ms,
    trajectory.sessions[0]?.session.end_time,
  ];
  const control = { ...document, trajectory: hydrate(document.trajectory) };

  expect(ends(declared.trajectory)).toEqual(ends(control.trajectory));
  expect(unsupportedFields(declared.trajectory, WORKSPACE, declared.blobs)).toEqual([]);
  expect(unsupportedFields(control.trajectory, WORKSPACE, control.blobs)).toEqual([]);
  await withHome(async (home) => {
    const { path } = await writeInto(home, declared);

    expect(ends(hydrate((await read(path)).trajectory))).toEqual(ends(declared.trajectory));
  });

  const started = "2026-03-04T10:00:00.000Z";
  const endOnly = (step: Step): SessionDocument => ({
    blobs: new Map(),
    trajectory: {
      meta: { schema_version: "ATIF-v2.0", document_type: "trajectories" },
      sessions: [{ type: "session", session_id: "s", session: { start_time: started } }],
      trajectories: [
        {
          type: "trajectory",
          trajectory_id: "00000000-0000-4000-8000-00000000000e",
          session_id: "s",
          trajectory: {
            agent: { name: "codex", model: { name: "example-model", provider: "verbatim" } },
          },
          steps: [step],
        },
      ],
      extensions: [],
    },
  });
  const text = { source: "user" as const, content: [{ type: "text" as const, text: "Hi." }] };
  for (const given of [
    endOnly({ ...text, end_time: started }),
    endOnly({ ...text, start_time: started }),
  ]) {
    expect(unsupportedFields(given.trajectory, WORKSPACE, given.blobs)).toEqual([]);
    await withHome(async (home) => {
      const { path } = await writeInto(home, given);
      const back = hydrate((await read(path)).trajectory);

      expect(back.trajectories[0]?.trajectory.start_time).toBe(started);
      expect(back.sessions[0]?.session.start_time).toBe(started);
    });
  }
});

// A first step carrying only an end names the file by that end, the writer promoting it to the step's one line:
// the projected start is judged as a declared one is, by the field it came from, before the writer names the file.
test("a first step carrying only an end names the file by that end, and one the name cannot spell is refused by its path", async () => {
  const endOnly = (end: string): SessionDocument =>
    withRoot(foreign("text-turn.atif.jsonl"), (root) => {
      const header = omit(root.trajectory, ["start_time"]);
      const [first, ...rest] = root.steps;
      if (first === undefined) throw new Error("the fixture has no step");
      const step = omit(first, ["start_time"]);

      return { ...root, trajectory: header, steps: [{ ...step, end_time: end }, ...rest] };
    });
  await withHome(async (home) => {
    const control = endOnly("2026-01-02T10:00:00Z");
    expect(unsupportedFields(control.trajectory, WORKSPACE, control.blobs)).toEqual([]);
    const written = await writeInto(join(home, "end-only"), control);

    expect(relative(join(home, "end-only"), written.path)).toMatch(
      /^sessions\/2026\/01\/02\/rollout-2026-01-02T10-00-00-[0-9a-f-]{36}\.jsonl$/,
    );
    expect(written.lines[0]?.timestamp).toBe("2026-01-02T10:00:00Z");
    // With the end gone, the first line takes the instant of the write, so the session record's start, end, and
    // rollup no longer derive from the steps as given and go beside it.
    await runCase(join(home, "far"), endOnly("9999-12-31T23:59:59-02:00"), [
      "steps[0].end_time",
      "sessions[0].session.start_time",
      "sessions[0].session.end_time",
      "sessions[0].session.final_metrics",
    ]);
  });
});

// One instant serves the admission and the rendering: a timeless document's rollup, held by the walk to the
// admission's projection, reads back from the file as the same number, a zero duration included.
test("a timeless document's zero duration passes the walk and reads back zero", async () => {
  const zero = (metrics: FinalMetrics | undefined): FinalMetrics | undefined =>
    metrics === undefined ? undefined : { ...metrics, total_duration_ms: 0 };
  const timeless = withRoot(foreign("text-turn.atif.jsonl"), (root) => {
    const header = omit(root.trajectory, ["start_time", "end_time"]);

    return {
      ...root,
      trajectory: { ...header, final_metrics: zero(header.final_metrics) },
      steps: root.steps.map((step) => omit(step, ["start_time", "end_time"])),
    };
  });
  const document: SessionDocument = {
    ...timeless,
    trajectory: {
      ...timeless.trajectory,
      sessions: timeless.trajectory.sessions.map((record) => ({
        ...record,
        session: compact({ final_metrics: zero(record.session.final_metrics) }),
      })),
    },
  };

  expect(unsupportedFields(document.trajectory, WORKSPACE, document.blobs)).toEqual([]);
  await withHome(async (home) => {
    const { path } = await writeInto(home, document);
    const back = hydrate((await read(path)).trajectory);

    expect(back.trajectories[0]?.trajectory.final_metrics?.total_duration_ms).toBe(0);
    expect(back.sessions[0]?.session.final_metrics?.total_duration_ms).toBe(0);
  });
});

// The thread id is the trajectory id when that is a UUID, else its v5 UUID, and uuid v5 throws a URIError on a
// lone surrogate: the walk admitted such a root and the writer let the error escape before any file, and with a
// kept rollout record naming its file the walk itself threw while checking the name. A paired surrogate hashes,
// so an emoji id is written under its v5 thread id.
test("a lone surrogate in the trajectory id is refused before anything is written, with or without a kept rollout record, and a paired one is written under its v5 thread id", async () => {
  const document = await readFixtureDocument("text-turn.jsonl");
  const renamed = (suffix: string): SessionDocument => {
    const id = `${rootTrajectory(document.trajectory).trajectory_id}${suffix}`;

    return {
      ...document,
      trajectory: {
        ...document.trajectory,
        trajectories: document.trajectory.trajectories.map((entry) => ({
          ...entry,
          trajectory_id: id,
        })),
        extensions: document.trajectory.extensions.map((record) => ({
          ...record,
          trajectory_id: id,
        })),
      },
    };
  };
  const lone = renamed("\ud800");
  const unkept = { ...lone, trajectory: { ...lone.trajectory, extensions: [] } };
  for (const given of [lone, unkept]) {
    const [refusal] = attempt(() => unsupportedFields(given.trajectory, WORKSPACE, given.blobs));
    expect(refusal).toBeInstanceOf(UnwritableDocumentError);
    expect(refusal).toMatchObject({ path: "trajectory_id", why: UNSPELLED_ID });
  }
  await withHome(async (home) => {
    const thrown = await refusalOf(lone, home);
    expect(thrown).toBeInstanceOf(UnwritableDocumentError);
    expect(readdirSync(home)).toEqual([]);

    const paired = renamed("\u{1F600}");
    const written = await writeInto(home, paired);
    expect(written.sessionId).toBe(threadIdOf(rootTrajectory(paired.trajectory).trajectory_id));
    expect([validate(written.sessionId), version(written.sessionId)]).toEqual([true, 5]);
    expect(written.sessionId).not.toBe(rootTrajectory(document.trajectory).trajectory_id);
  });
});
