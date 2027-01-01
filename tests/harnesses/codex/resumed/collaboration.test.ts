// The collaboration mode section at a resumed turn (resumed/collaboration.ts): the readings under which Codex
// sends nothing and the derive derives, and those under which Codex renders the mode's text, refused by name,
// each as `collaboration_mode.rs`, `step_settings.rs` and session/mod.rs decide them.

import { expect, setDefaultTimeout, test } from "bun:test";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { planted, without } from "../../census/record-contract.ts";
import { PROFILE, RECORDED, readFixtureDocument, withSteps } from "../harness/fixtures.ts";
import {
  inputOf,
  keptRollout,
  legacyOf,
  PLACEMENT,
  requestFor,
  settingsEvent,
  texts,
  withPlacement,
  worldStatePath,
} from "../request/helpers.ts";

setDefaultTimeout(STORE_CAP);

const USER_X = { type: "user", text: "x" } as const;
const COMPACTION_STEP = { source: "system", compaction: { summary: "Summary." } } as const;
const THREAD = "00000000-0000-4000-8000-000000000001";
const RETAINED_TEXT = "<collaboration_mode>\nPlan first.\n</collaboration_mode>";
// The empty mode's hash: sha1 over the salt `codex-world-state-fragment-v1\0`, then the length-prefixed role
// `developer` and the length-prefixed text `<collaboration_mode></collaboration_mode>`, the empty fragment as
// `render` writes it (`WorldStateHash::from_fragment`).
const EMPTY_MODE = "dfd53114f5f6f9f5fd7816370d0bf2847806246d";

/** Whether the request announces a model switch, the sign that the derive ran past the section. */
function announces(request: Awaited<ReturnType<typeof requestFor>>): boolean {
  return inputOf(request)
    .flatMap(texts)
    .some((text) => text.includes("The user was previously using a different model."));
}

// The kept text-turn rollout under another model, so a derive that passes the section announces the switch; and
// the same with a retained collaboration text appended.
async function fixtures() {
  const document = await readFixtureDocument("text-turn.jsonl");
  const slot = { ...RECORDED, model: "slot-model" };
  const retained = withSteps(document, (steps) => [
    ...steps,
    { source: "system", content: [{ type: "text", text: RETAINED_TEXT }] },
  ]);
  const derive = (target: typeof document, slots = slot, placement = PLACEMENT) =>
    requestFor(target, PROFILE, USER_X, placement, slots);

  return { document, retained, derive, slot };
}

// Behind a reference and beside a retained text, the stored snapshot counts: an exec resume carries no mode
// instructions, so only the empty mode's hash stands unchanged (`render_diff`), whatever the snapshot's mode or
// model; other instructions, a plain string or no snapshot re-emit. Without the text the section reads as
// absent, a window opened anew reads nothing stored, and the section switched off is never added: each derives.
test("beside a retained collaboration text a stored snapshot derives only on the empty mode's hash; other instructions, a plain string or no snapshot refuse by name; no text, a window opened anew or the section off derives", async () => {
  const { document, retained, derive, slot } = await fixtures();
  const collaboration = [...worldStatePath(document, true), "collaboration_mode"];

  for (const slots of [slot, RECORDED]) {
    await expect(derive(retained, slots)).rejects.toThrow(
      "the stored world's collaboration mode snapshot hashes instructions other than the empty mode's (0000000000000000000000000000000000000001), beside a retained <collaboration_mode> text",
    );
  }
  const emptied = planted(
    planted(retained, [...collaboration, "instructions"], EMPTY_MODE),
    [...collaboration, "mode"],
    "plan",
  );
  expect(announces(await derive(emptied))).toBe(true);
  await expect(derive(emptied, RECORDED)).resolves.toBeDefined();
  await expect(derive(planted(retained, collaboration, "plan"), RECORDED)).rejects.toThrow(
    "the stored world's collaboration mode snapshot is the plain mode plan, an older rollout's",
  );
  await expect(derive(without(retained, collaboration))).rejects.toThrow(
    "the stored world's collaboration mode snapshot is none, so the retained text alone stands for it",
  );
  expect(announces(await derive(document))).toBe(true);
  expect(announces(await derive(withSteps(retained, (steps) => [...steps, COMPACTION_STEP])))).toBe(
    true,
  );
  await withPlacement(
    { "home/config.toml": "include_collaboration_mode_instructions = false\n" },
    async (laid) => {
      expect(announces(await derive(retained, slot, { ...PLACEMENT, home: laid.home }))).toBe(true);
    },
  );
});

// A mode is active where the restored turn context names one or the thread's own record selects plan
// (`active_collaboration_mode`); its instructions are the asked model's catalog text, which no profile carries,
// so each refuses by name whatever the snapshot or the retained text, and behind a compaction under a legacy
// header; under the fixture's paginated header Codex loads the checkpoint and the lines after it alone
// (`loadedOnResume`), so the context or record before it is out of its sight and the turn derives. The selection reads
// the record naming this thread alone (`resumed_thread_settings`), so an unattributed record selecting plan
// falls back to Default and derives; saved developer instructions on the thread's own record refuse by name,
// since Codex sends them where the asked model's catalog overrides none.
test("a turn context naming a collaboration mode, or the thread's own record selecting plan, refuses by name whatever else stands; an unattributed plan record derives; saved developer instructions refuse by name", async () => {
  const { document, retained, derive } = await fixtures();
  const { path, lines } = keptRollout(document);
  const contextAt = lines.findIndex((line) => line.type === "turn_context");
  const active = "the thread's turn contexts name the collaboration mode";
  const moded = (target: typeof document) =>
    planted(target, [...path, "lines", contextAt, "payload", "collaboration_mode"], {
      mode: "default",
      settings: { model: "example-model" },
    });

  await expect(derive(moded(document))).rejects.toThrow(active);
  await expect(derive(moded(retained), RECORDED)).rejects.toThrow(active);
  const behind = withSteps(moded(document), (steps) => [...steps, COMPACTION_STEP]);
  expect(announces(await derive(behind))).toBe(true);
  await expect(derive(legacyOf(behind))).rejects.toThrow(active);
  // One settings record at `ordinal`, this thread's unless `thread` names another or none, its collaboration
  // mode over the default one and any other thread setting over the record's.
  const event = (
    ordinal: number,
    mode: Record<string, unknown>,
    thread: string | null = THREAD,
    rest: Record<string, unknown> = {},
  ) =>
    settingsEvent(thread, ordinal, {
      model: "example-model",
      model_provider_id: "verbatim",
      collaboration_mode: { mode: "default", settings: { model: "example-model" }, ...mode },
      ...rest,
    });
  const recorded = (thread: string | null, mode: Record<string, unknown>) =>
    planted(document, [...path, "lines"], [...lines, event(14, mode, thread)]);
  const selectsPlan =
    "the thread's own settings record (thread_settings_applied) selects the collaboration mode plan";
  await expect(derive(recorded(THREAD, { mode: "plan" }))).rejects.toThrow(selectsPlan);
  expect(announces(await derive(recorded(null, { mode: "plan" })))).toBe(true);
  const planBehind = withSteps(recorded(THREAD, { mode: "plan" }), (steps) => [
    ...steps,
    COMPACTION_STEP,
  ]);
  expect(announces(await derive(planBehind))).toBe(true);
  await expect(derive(legacyOf(planBehind))).rejects.toThrow(selectsPlan);
  // The selection follows the lines as the writer lays them (by ordinal, whatever the kept array's order) through
  // the reader's own decoding: a later owned record naming a personality outside Codex's three fails its
  // deserialize and is skipped, so the plan record before it stands; two owned records listed newest first
  // select the later ordinal's mode.
  const shadowed = planted(
    document,
    [...path, "lines"],
    [...lines, event(14, { mode: "plan" }), event(15, {}, THREAD, { personality: "bogus" })],
  );
  await expect(derive(shadowed)).rejects.toThrow(selectsPlan);
  const reordered = planted(
    document,
    [...path, "lines"],
    [...lines, event(16, { mode: "plan" }), event(15, {})],
  );
  await expect(derive(reordered)).rejects.toThrow(selectsPlan);
  await expect(
    derive(
      recorded(THREAD, {
        settings: { model: "example-model", developer_instructions: "Answer briefly." },
      }),
    ),
  ).rejects.toThrow(
    "the thread's own settings record (thread_settings_applied) saves collaboration mode developer instructions",
  );
  expect(announces(await derive(recorded(THREAD, {})))).toBe(true);
});
