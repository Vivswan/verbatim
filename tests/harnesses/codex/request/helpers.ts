// What the codex request tests share: the fixture roots, the recorded placement, the openai profile, and the
// readers of a derived request (its input items, their texts, the turn metadata, a passthrough) beside a fresh
// thread, a laid placement, and the kept rollout's place in a document, with the skills intro the fixtures
// share.
import { mkdirSync, mkdtempDisposableSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setInUnsafe } from "@thi.ng/paths";
import { pick } from "es-toolkit";
import { validate, version } from "uuid";
import { modelOf } from "../../../../src/atif/document/model.ts";
import { ATIF_SCHEMA_VERSION } from "../../../../src/atif/document/records.ts";
import { harness } from "../../../../src/harnesses/codex/harness/harness.ts";
import { deriveRequest } from "../../../../src/harnesses/codex/request/derive.ts";
import {
  type RequestProfiles,
  reduceSession,
} from "../../../../src/harnesses/contract/harness/harness.ts";
import type {
  Placement,
  SessionDocument,
  Turn,
} from "../../../../src/harnesses/contract/records/records.ts";
import type { Profile, SlotValues } from "../../../../src/profile/store/records.ts";
import { openaiResponses } from "../../../../src/request/openai-responses.ts";
import type { Request } from "../../../../src/request/records.ts";
import { isJsonObject, type JsonObject } from "../../../../src/shared/json.ts";
import { ownProfile } from "../../../helpers/contract/profile-reads.ts";
import { layUnder } from "../../../helpers/host/fs.ts";
import { fixtureProfile } from "../../../helpers/profile/fixtures.ts";
import { withRoot, withSteps } from "../harness/fixtures.ts";

export const FIXTURES = resolve(import.meta.dir, "../../../fixtures/sessions/codex");

// The same build under the built-in `openai` provider: every message of the live body carries its passthrough, the
// fresh ones the turn's id and creation time too, and the turn's reasoning effort closes the input.
export const PROFILE_OPENAI = fixtureProfile(harness, "profile-openai");

// The launcher's own provider under a catalog model of the Responses Lite route: an effort and a verbosity in the
// body, no summary, no passthrough.
export const PROFILE_LITE = fixtureProfile(harness, "profile-lite");

// The lite build on probe threads of the v2 multi-agent runtime: the usage hint and the mode fragment in the live
// body's first context, their fingerprints in the world exemplar, the turn context's `multi_agent_version` at v2.
export const PROFILE_V2 = fixtureProfile(harness, "profile-v2");

export const PASSTHROUGH = "internal_chat_message_metadata_passthrough";

export const PLACEMENT = {
  home: "/home/example/.codex",
  userHome: "/home/example",
  workspace: "/home/example/project",
  tree: "/home/example/project",
};

export const RECORDED = { date: "2026-03-04" };

export const SKILLS_INTRO =
  "A skill is a set of local instructions to follow that is stored in a `SKILL.md` file. Below is the list of skills that can be used. Each entry includes a name and a short path that can be expanded into an absolute path using the skill roots table.";

/** The kept rollout record of a document: the path to it under the trajectory, and its context lines. */
export function keptRollout(document: SessionDocument): {
  readonly path: (string | number)[];
  readonly lines: { type: string; payload: JsonObject }[];
} {
  const index = document.trajectory.extensions.findIndex(
    (record) => record.extension.data.rollout !== undefined,
  );
  const rollout = document.trajectory.extensions[index]?.extension.data.rollout as
    | { lines: { type: string; payload: JsonObject }[] }
    | undefined;
  if (rollout === undefined) throw new Error("the document keeps no rollout");

  return { path: ["extensions", index, "extension", "data", "rollout"], lines: rollout.lines };
}

/** The document with its kept rollout under a legacy header: the reader's places stay on the lines (it gives a legacy line the place after the one before it), which the writer numbers under a paginated header alone. */
export function legacyOf(document: SessionDocument): SessionDocument {
  const { path } = keptRollout(document);

  return setInUnsafe(
    document,
    ["trajectory", ...path, "meta", "payload", "history_mode"],
    "legacy",
  ) as SessionDocument;
}

/** The path to the state of the document's first full world_state line, or of its first partial one. */
export function worldStatePath(document: SessionDocument, full: boolean): (string | number)[] {
  const { path, lines } = keptRollout(document);
  const index = lines.findIndex(
    (line) => line.type === "world_state" && line.payload.full === full,
  );
  if (index < 0)
    throw new Error(`the document keeps no ${full ? "full" : "partial"} world_state line`);

  return [...path, "lines", index, "payload", "state"];
}

export const FRESH_THREAD = "00000000-0000-4000-8000-00000000aa01";

/** Whether `id` is `prefix` followed by a UUID the library accepts, of the given version. */
export function isUuid(id: unknown, expected: number, prefix = ""): boolean {
  const text = String(id);
  const uuid = text.slice(prefix.length);

  return text.startsWith(prefix) && validate(uuid) && version(uuid) === expected;
}

/** The wire body of a derived request, as the Responses dialect renders it. */
export function bodyOf(request: ReturnType<typeof deriveRequest>): JsonObject {
  return openaiResponses.render(request) as JsonObject;
}

export function inputOf(request: ReturnType<typeof deriveRequest>): JsonObject[] {
  const input = openaiResponses.render(request).input;

  return Array.isArray(input) ? (input as JsonObject[]) : [];
}

export function texts(item: JsonObject | undefined): string[] {
  const parts = (item?.content as { text?: string }[] | undefined) ?? [];

  return parts.map((part) => part.text ?? "");
}

export function firstText(item: JsonObject | undefined): string | undefined {
  return texts(item)[0];
}

/** The `<model_instructions>` text a request carries (resumed/switch.ts), or none. */
export function instructionsItemOf(request: Request): string | undefined {
  return inputOf(request)
    .flatMap(texts)
    .find((text) => text.startsWith("<model_instructions>"));
}

/** The incremental window's item for a moved name, a moved text, or both (`model_instructions.rs`). */
export function instructionsTextOf(model: string | undefined, text: string | undefined): string {
  const named = model === undefined ? "" : `The current model is ${model}.\n`;
  const replaced =
    text === undefined
      ? ""
      : `The following instructions replace the previous base instructions:\n\n${text}\n`;

  return `<model_instructions>\n${named}${replaced}</model_instructions>`;
}

export function metadataOf(request: ReturnType<typeof deriveRequest>): JsonObject {
  const extras = request.params.extras as JsonObject;

  return extras.client_metadata as JsonObject;
}

// The document less what the store refuses under the profile (the one drop `request --drop-unsupported` takes,
// reduceSession), and the slots under the document's model where they name none, as the CLI fills them.
async function reducedFor(
  document: SessionDocument,
  profile: Profile,
  placement: Placement,
  slots: SlotValues,
): Promise<{ readonly reduced: SessionDocument; readonly filled: SlotValues }> {
  const model = modelOf(document.trajectory);
  const filled = model === undefined ? slots : { model, ...slots };
  const target = {
    home: placement.home,
    userHome: placement.userHome,
    workspace: placement.workspace,
  };
  const { document: reduced } = await reduceSession(harness, document, profile, target, true);

  return { reduced, filled };
}

/**
 * The request the CLI derives for `document` under `profiles` (the own one and the named ones the caller read):
 * the document less what the store refuses under the own profile, after which the admission takes it and the
 * derivation reaches the item builder, under the document's model where the slots name none.
 */
export async function requestUnder(
  document: SessionDocument,
  profiles: RequestProfiles,
  turn: Turn,
  placement: Placement,
  slots: SlotValues,
): Promise<Request> {
  const { reduced, filled } = await reducedFor(document, profiles.own, placement, slots);

  return deriveRequest(reduced, profiles, turn, placement, filled);
}

/** `requestUnder` with the own profile alone, what a derive composing under the asked string reads. */
export function requestFor(
  document: SessionDocument,
  profile: Profile,
  turn: Turn,
  placement: Placement,
  slots: SlotValues,
): Promise<Request> {
  return requestUnder(document, ownProfile(profile), turn, placement, slots);
}

/** The model strings the plug-in names for `document` beside the asked one, as the API asks before the derive, on the document as reduced. */
export async function namedFor(
  document: SessionDocument,
  profile: Profile,
  turn: Turn,
  placement: Placement,
  slots: SlotValues,
): Promise<readonly string[]> {
  const { reduced, filled } = await reducedFor(document, profile, placement, slots);

  return harness.namedModels(reduced, profile, turn, placement, filled);
}

/** A trajectory no Codex session wrote: no steps, no kept rollout. */
export function fresh(id = FRESH_THREAD): SessionDocument {
  return {
    trajectory: {
      meta: { schema_version: ATIF_SCHEMA_VERSION, document_type: "trajectories" },
      sessions: [],
      trajectories: [
        {
          type: "trajectory",
          trajectory_id: id,
          trajectory: { agent: { name: "codex", model: { name: "m" } } },
          steps: [],
        },
      ],
      extensions: [],
    },
    blobs: new Map(),
  };
}

/** A placement laid under a temp root from `home/...`, `user-home/...`, and `workspace/...` paths, removed on every exit. */
export async function withPlacement<T>(
  files: Readonly<Record<string, string>>,
  run: (placement: Placement) => T | Promise<T>,
): Promise<T> {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-codex-request-"));
  const root = scratch.path;
  layUnder(root, files);
  mkdirSync(join(root, "home"), { recursive: true });
  mkdirSync(join(root, "user-home"), { recursive: true });
  mkdirSync(join(root, "workspace"), { recursive: true });

  return await run({
    home: realpathSync(join(root, "home")),
    userHome: realpathSync(join(root, "user-home")),
    workspace: realpathSync(join(root, "workspace")),
    tree: realpathSync(join(root, "workspace")),
  });
}

/** An item's passthrough, read off a derived request's wire. */
export function passthroughOf(item: JsonObject | undefined): JsonObject | undefined {
  const value = item?.[PASSTHROUGH];

  return isJsonObject(value) ? value : undefined;
}

/**
 * A main repository under `root/main` and a linked worktree of it at `worktree`, laid as git lays them: the
 * worktree's `.git` file names its gitdir under the main repository's `.git/worktrees`, which names the worktree
 * back and the common directory. Returns the main repository's path.
 */
export function layRepositories(root: string, worktree: string): string {
  const main = join(root, "main");
  const gitDir = join(main, ".git", "worktrees", "wt");
  mkdirSync(gitDir, { recursive: true });
  mkdirSync(worktree, { recursive: true });
  writeFileSync(join(main, ".git", "HEAD"), "ref: refs/heads/main\n");
  writeFileSync(join(gitDir, "gitdir"), `${join(worktree, ".git")}\n`);
  writeFileSync(join(gitDir, "commondir"), "../..\n");
  writeFileSync(join(worktree, ".git"), `gitdir: ${gitDir}\n`);

  return main;
}

/** The settings event as Codex writes it (`ThreadSettingsSnapshot`), hand-written whole under the lite fixture's names; `thread` null writes no thread_id; `settings` overrides any key. */
export function settingsEvent(
  thread: string | null,
  ordinal: number,
  settings: JsonObject,
): { type: string; payload: JsonObject; timestamp: string; ordinal: number } {
  return {
    timestamp: `2026-03-04T17:00:0${ordinal - 13}.000Z`,
    ordinal,
    type: "event_msg",
    payload: {
      type: "thread_settings_applied",
      ...(thread === null ? {} : { thread_id: thread }),
      thread_settings: {
        model: "example-lite-model",
        model_provider_id: "openai",
        approval_policy: "never",
        approvals_reviewer: "user",
        permission_profile: { type: "disabled" },
        cwd: "/home/example/project",
        collaboration_mode: {
          mode: "default",
          settings: {
            model: "example-lite-model",
            reasoning_effort: null,
            developer_instructions: null,
          },
        },
        disabled_plugin_ids: [],
        ...settings,
      },
    },
  };
}

export const GO_ON: Turn = { type: "user", text: "Go on." };

// The placement tests start from a stepless document the walk admits whole, no model name on it since a stepless
// document writes no turn context to carry one (NO_TURN_LINE), and name the model through the slot, as the CLI's
// request does after its one drop (`requestFor`).
export const stepless = () =>
  withRoot(fresh(), (root) => ({
    ...root,
    trajectory: { ...root.trajectory, agent: { name: "codex" } },
  }));
export const NAMED = { ...RECORDED, model: "m" };

// The texts of the blocks the derivation injected at this turn under `kind`: the items it minted, whose origin is
// the injection itself, the history's recorded blocks (a step's) aside.
export function injectedTexts(request: ReturnType<typeof deriveRequest>, kind: string): string[] {
  return (request.messages ?? [])
    .filter((message) => message.origin?.from === "injected")
    .flatMap((message) =>
      message.parts.flatMap((part) =>
        part.type === "text" && part.origin?.from === "injected" && part.origin.kind === kind
          ? [part.text]
          : [],
      ),
    );
}

/** The keys of a body the thread's settings shape, read off a derived request. */
export function settingsOf(request: ReturnType<typeof deriveRequest>): JsonObject {
  return pick(bodyOf(request), ["reasoning", "text", "service_tier", "stream_options", "include"]);
}

// The home's config.toml of the project-layer tests, the four request settings at values a layer can beat.
const HOME =
  'model_reasoning_effort = "low"\nmodel_reasoning_summary = "concise"\nmodel_verbosity = "low"\nservice_tier = "default"\n';

// The home's config.toml written to trust `directory` at `level`: `top` (HOME unless given), then `lines`, then
// the projects table.
export function trusting(
  laid: Placement,
  directory: string,
  level: string,
  lines = "",
  top = HOME,
): void {
  writeFileSync(
    join(laid.home, "config.toml"),
    `${top}${lines}[projects.${JSON.stringify(directory)}]\ntrust_level = "${level}"\n`,
  );
}

// A read document claims the cwd `request` places it at (its recorded one, which the walk holds to the placement's
// workspace); these derive it at the laid tree, so the document claims that workspace.
export function claiming(document: SessionDocument, placement: Placement): SessionDocument {
  return withRoot(document, (own) => ({
    ...own,
    trajectory: { ...own.trajectory, environments: [{ cwd: placement.workspace }] },
  }));
}

/** The items a derive injects between the history and the turn: each role with its texts' openings. */
export function injectedOf(request: ReturnType<typeof deriveRequest>): string[][] {
  return inputOf(request)
    .slice(5, -1)
    .map((item) => [String(item.role), ...texts(item).map((text) => text.slice(0, 21))]);
}

/** A fresh thread's one exchange: a greeting and a reply whose usage counts `input` prompt tokens and forty output tokens. */
export function exchangeOf(input: number): SessionDocument {
  return withSteps(fresh(), () => [
    { source: "user", content: [{ type: "text", text: "Hi." }] },
    {
      source: "agent",
      content: [{ type: "text", text: "Hello." }],
      metrics: { input_tokens: input, output_tokens: 40 },
    },
  ]);
}
