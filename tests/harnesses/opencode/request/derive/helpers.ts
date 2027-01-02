// What the request tests share: the scratch placement and its document, the derive as the CLI runs it, the stored and
// reduced inputs, the response and call builders, and the oracle over @opencode/core's own builders.

import { expect } from "bun:test";
import { mkdirSync, mkdtempDisposableSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { estimatePart } from "@opencode/core/session/compaction";
import { update as applyEvent } from "@opencode/core/session/message-updater";
import {
  boundMedia as coreBoundMedia,
  unsupportedParts,
} from "@opencode/core/session/model-request";
import { toLLMMessages } from "@opencode/core/session/runner/to-llm-message";
import { Effect } from "effect";
import { omit } from "es-toolkit";
import { type Blobs, sha256Urn } from "../../../../../src/atif/document/blobs.ts";
import { modelOf } from "../../../../../src/atif/document/model.ts";
import {
  type Action,
  type ContentPart,
  type Step,
  VERBATIM_EXTENSION_NAMESPACE,
  verbatimExtension,
} from "../../../../../src/atif/document/records.ts";
import { reduceSession } from "../../../../../src/harnesses/contract/harness/harness.ts";
import type {
  Placement,
  SessionDocument,
} from "../../../../../src/harnesses/contract/records/records.ts";
import { harness } from "../../../../../src/harnesses/opencode/harness/harness.ts";
import {
  OWN_PROVIDER,
  providerEntryOf,
} from "../../../../../src/harnesses/opencode/harness/provider.ts";
import { unfinishedAs } from "../../../../../src/harnesses/opencode/harness/records.ts";
import { deriveRequest } from "../../../../../src/harnesses/opencode/request/derive/derive.ts";
import { renderHistory } from "../../../../../src/harnesses/opencode/request/history/history.ts";
import { prepared } from "../../../../../src/harnesses/opencode/request/history/render.ts";
import { languageModelOf } from "../../../../../src/harnesses/opencode/request/wire/wire.ts";
import type { StoreSite } from "../../../../../src/harnesses/opencode/session/output.ts";
import { admitted, write } from "../../../../../src/harnesses/opencode/session/write.ts";
import { unsupportedFields } from "../../../../../src/harnesses/opencode/walk/walk.ts";
import { localDate, slotValues } from "../../../../../src/profile/measure/slots.ts";
import type { Profile, SlotValues } from "../../../../../src/profile/store/records.ts";
import { anthropic } from "../../../../../src/request/anthropic.ts";
import { DIALECTS } from "../../../../../src/request/dialects.ts";
import { isJsonObject, type JsonObject } from "../../../../../src/shared/json.ts";
import { tempRoot } from "../../../../../src/shared/temp.ts";
import { placedAt } from "../../../../helpers/contract/placement.ts";
import { ownProfile } from "../../../../helpers/contract/profile-reads.ts";
import {
  buildStore,
  CHAT_PROFILE,
  fixture,
  PROFILE,
  RESPONSES_PROFILE,
  type RowsFixture,
  readStore,
  type SchemaFixture,
  tableRows,
} from "../../harness/store.ts";

export const MEMORY = "# Example memory\n\nKeep answers short.\n";

export const PLACEMENT = "# Example placement\n\nRun the tests first.\n";

const SKILL =
  "---\nname: Example Skill\ndescription: Marks the example session\n---\n\nSay example.\n";

interface Scratch {
  readonly home: string;
  readonly userHome: string;
  readonly workspace: string;
  /** The temp directory the slot takes, under the scratch as the kernel spells it and not made, so a case may make it. */
  readonly temp: string;
  readonly document: SessionDocument;
  [Symbol.dispose](): void;
}

export async function scratch(): Promise<Scratch> {
  const root = tempRoot("verbatim-opencode-request-");
  const dispose = (): void => root[Symbol.dispose]();
  try {
    const home = join(root.path, "home");
    const userHome = join(root.path, "user-home");
    const workspace = join(root.path, "workspace");
    mkdirSync(home, { recursive: true });
    mkdirSync(join(userHome, ".config", "opencode"), { recursive: true });
    mkdirSync(join(workspace, ".opencode", "skill", "example-skill"), { recursive: true });
    writeFileSync(join(userHome, ".config", "opencode", "AGENTS.md"), MEMORY);
    writeFileSync(join(workspace, "AGENTS.md"), PLACEMENT);
    writeFileSync(join(workspace, ".opencode", "skill", "example-skill", "SKILL.md"), SKILL);
    const store = join(root.path, "store");
    buildStore(store, fixture<SchemaFixture>("schema.json"), fixture<RowsFixture>("session.json"));
    const document = await readStore(store);

    return {
      home,
      userHome,
      workspace,
      temp: join(realpathSync.native(root.path), "temp"),
      document,
      [Symbol.dispose]: dispose,
    };
  } catch (error) {
    dispose();
    throw error;
  }
}

/** The roots a derivation is placed in, and the temp directory its slot takes. */
export type Roots = Pick<Scratch, "home" | "userHome" | "workspace" | "temp"> & {
  readonly tree?: string;
  readonly mounts?: Placement["mounts"];
  /** The harness home copy whose store the derive reads the session's epoch from (a build's pre-turn copy). */
  readonly store?: string;
};

/** How a derivation departs from the CLI's default: `asWritten` keeps the document's providers as they stand (an entry the placement's configuration defines); `history` names the other history than the resumed one. */
interface DeriveOptions {
  readonly asWritten?: boolean;
  readonly history?: Parameters<typeof deriveRequest>[5];
}

/** The derivation as the CLI runs it: the slot values from the rules under the caller's, the profile as built beside them, departing from the CLI's defaults as `options` say. */
export function derive(
  document: SessionDocument,
  turn: Parameters<typeof deriveRequest>[2],
  place: Roots,
  slots: SlotValues = {},
  profile: Profile = PROFILE,
  options: DeriveOptions = {},
): ReturnType<typeof deriveRequest> {
  const placement: Placement = {
    home: place.home,
    userHome: place.userHome,
    workspace: place.workspace,
    tree: place.tree ?? place.workspace,
    ...(place.mounts === undefined ? {} : { mounts: place.mounts }),
    ...(place.store === undefined ? {} : { store: place.store }),
  };
  const model = slots.model ?? modelOf(document.trajectory) ?? "";
  const values: SlotValues = {
    ...slotValues({
      ...placement,
      temp: place.temp,
      model,
      date: slots.date ?? localDate(),
      env: process.env,
    }),
    ...slots,
  };
  return deriveRequest(
    options.asWritten === true ? document : underProvider(document, profile, model),
    ownProfile(profile),
    turn,
    placement,
    values,
    options.history ?? "resumed",
  );
}

/**
 * The document with its root agent on the request's model under the profile's provider entry: the inverse of the
 * CLI's profile pick, so a case written under one entry derives under that entry's profile, its session on the
 * model the run pins (a compaction resolves the stored model as it stands).
 */
function underProvider(document: SessionDocument, profile: Profile, name: string): SessionDocument {
  const provider = profile.provider ?? OWN_PROVIDER;
  const [root, ...rest] = document.trajectory.trajectories;
  if (root === undefined || root.trajectory.agent.model?.provider === provider) return document;

  const model = { ...root.trajectory.agent.model, name, provider };

  return {
    ...document,
    trajectory: {
      ...document.trajectory,
      trajectories: [
        { ...root, trajectory: { ...root.trajectory, agent: { ...root.trajectory.agent, model } } },
        ...rest,
      ],
    },
  };
}

export function wire(
  document: SessionDocument,
  turn: Parameters<typeof deriveRequest>[2],
  place: Roots,
  slots: SlotValues = {},
): JsonObject {
  return anthropic.render(derive(document, turn, place, slots));
}

export function blocks(messages: JsonObject[], index: number): JsonObject[] {
  const message = messages[index];
  if (message === undefined) throw new Error(`no message ${index}`);

  return message.content as JsonObject[];
}

/** The fixture document with the root trajectory's steps replaced, and other blobs where a case needs them. */
export function withSteps(
  document: SessionDocument,
  steps: readonly Step[],
  blobs: Blobs = document.blobs,
): SessionDocument {
  const [root] = document.trajectory.trajectories;
  if (root === undefined) throw new Error("the fixture has no trajectory");

  return { blobs, trajectory: { ...document.trajectory, trajectories: [{ ...root, steps }] } };
}

export function shapes(messages: readonly JsonObject[]): string[] {
  return messages.map(
    (message) =>
      `${message.role}:${(message.content as JsonObject[]).map((block) => block.type).join("+")}`,
  );
}

// What 2.7.0 replays under Responses follows runner/to-llm-message.ts and protocols/open-responses.ts at the tag:
// a part's native item id and encrypted reasoning only from the model that produced them, on the parts still as
// read, never on the last part of a cut response; consecutive texts grouped by item id and phase; an image at
// detail auto. Chat (protocols/openai-chat.ts) joins texts into one string: a user's and the model's with
// nothing between, a result's with a newline. Each test here is one of those rules, on records the store holds
// (the walk names nothing on them), so each case is one the writer writes as is.
export const RESPONSES_MODEL = { name: "example-responses-model", provider: "openai" };

export const CHAT_MODEL = { name: "gemini-4-neon", provider: "github-copilot" };

export const ROW_TIME = 1_736_935_300_000;

export function recorded(record: JsonObject): Step["extensions"] {
  return { [VERBATIM_EXTENSION_NAMESPACE]: { record } };
}

export function iso(at: number): string {
  return new Date(at).toISOString();
}

/** One item of a response as the store holds it: a text, a reasoning row, or a completed call with its result; `edited` is the document's value where it differs from the record's. */
export type Item =
  | { readonly text: string; readonly native?: JsonObject; readonly edited?: string }
  | { readonly reasoning: string; readonly native?: JsonObject }
  | {
      readonly call: string;
      readonly path: string;
      readonly name?: string;
      readonly native?: JsonObject;
      readonly output?: readonly string[];
      readonly executed?: boolean;
      readonly edited?: JsonObject;
      readonly error?: { readonly code: string; readonly message: string };
    };

function rowIdentity(ordinal: number): JsonObject {
  return { ordinal, time_created: ROW_TIME + ordinal, time_updated: ROW_TIME + ordinal };
}

function callItem(
  item: Extract<Item, { call: string }>,
  ordinal: number,
): { readonly part: ContentPart; readonly action: Action } {
  const at = ROW_TIME + ordinal;
  const output = (item.output ?? [`1: ${item.path}`]).map((text) => ({
    type: "text" as const,
    text,
  }));
  const state: JsonObject =
    item.error === undefined
      ? { status: "completed", input: { path: item.path }, content: output }
      : {
          status: "error",
          input: { path: item.path },
          error: { type: item.error.code, message: item.error.message },
        };
  const name = item.name ?? "read";
  const record: JsonObject = {
    ...rowIdentity(ordinal),
    type: "tool",
    id: item.call,
    name,
    ...(item.executed === undefined ? {} : { executed: item.executed }),
    ...(item.native === undefined ? {} : { native: item.native }),
    state,
    time: { created: at, ran: at + 1, completed: at + 2 },
  };

  return {
    part: { type: "action", action_id: item.call },
    action: {
      action_id: item.call,
      name,
      arguments: item.edited ?? { path: item.path },
      ...(item.error === undefined ? { output } : { errored: true, error: item.error }),
      start_time: iso(at + 1),
      end_time: iso(at + 2),
      extensions: recorded(record),
    },
  };
}

/** A response of the store's own rows: each item a part row as the reader keeps it, the calls completed with their results, the finish word the store's, complete unless `more` takes its end time. */
export function response(stepId: number, items: readonly Item[], more: Partial<Step> = {}): Step {
  const content: ContentPart[] = [];
  const actions: Action[] = [];
  items.forEach((item, ordinal) => {
    if ("text" in item) {
      const record: JsonObject = {
        ...rowIdentity(ordinal),
        type: "text",
        text: item.text,
        ...(item.native === undefined ? {} : { native: item.native }),
      };
      content.push({ type: "text", text: item.edited ?? item.text, extensions: recorded(record) });
    } else if ("reasoning" in item) {
      const at = ROW_TIME + ordinal;
      const data: JsonObject = {
        type: "reasoning",
        text: item.reasoning,
        ...(item.native === undefined ? {} : { native: item.native }),
        time: { created: at, completed: at + 1 },
      };
      content.push({
        type: "data",
        data,
        extensions: recorded({ ...rowIdentity(ordinal), ...data }),
      });
    } else {
      const made = callItem(item, ordinal);
      content.push(made.part);
      actions.push(made.action);
    }
  });

  return {
    source: "agent",
    start_time: iso(ROW_TIME - 100 + stepId),
    end_time: iso(ROW_TIME - 50 + stepId),
    model: RESPONSES_MODEL,
    stop_reason: actions.length === 0 ? "completed" : "tools",
    metrics: { input_tokens: 100, output_tokens: 10 },
    content,
    ...(actions.length === 0 ? {} : { actions }),
    ...more,
  };
}

/** A step's named calls left unfinished: each loses its output and times, keeps its arguments unless streaming, and carries the given stored state, its ran time set where it ran. */
export function unfinished(
  step: Step,
  states: Record<string, { readonly state: JsonObject; readonly ran: boolean }>,
): Step {
  return {
    ...step,
    actions: (step.actions ?? []).map((action) => {
      const unfinishedState = states[action.action_id];
      if (unfinishedState === undefined) return action;
      const record = verbatimExtension("action", action)?.record as JsonObject;
      const created = Number((record.time as JsonObject).created);
      const rest = omit(action, ["output", "arguments", "start_time", "end_time"]);

      return {
        ...rest,
        ...(unfinishedState.state.status === "streaming" ? {} : { arguments: action.arguments }),
        ...(unfinishedState.ran ? { start_time: iso(created + 1) } : {}),
        extensions: recorded({
          ...record,
          state: unfinishedState.state,
          time: { created, ...(unfinishedState.ran ? { ran: created + 1 } : {}) },
        }),
      };
    }),
  };
}

export const USER_STEP: Step = {
  source: "user",
  start_time: iso(ROW_TIME - 10_000),
  content: [{ type: "text", text: "Read it." }],
};

/** The document as the store holds it: the walk names nothing on it. */
export function stored(document: SessionDocument): SessionDocument {
  expect(unsupportedFields(document.trajectory, document.blobs)).toEqual([]);

  return document;
}

export function responsesInput(
  document: SessionDocument,
  place: Roots,
  model = "example-responses-model",
): JsonObject[] {
  const request = derive(
    stored(document),
    { type: "user", text: "More." },
    place,
    { model },
    RESPONSES_PROFILE,
  );

  return DIALECTS["openai-responses"].render(request).input as JsonObject[];
}

/**
 * The Responses input the derive gives a document the walk names a field of, less what the store refuses: the one
 * drop `request --drop-unsupported` takes and the build's turn derive shares (reduceSession), then the derive,
 * which admits the reduced document itself.
 */
export async function reducedInput(
  document: SessionDocument,
  place: Roots,
  model = "example-responses-model",
): Promise<JsonObject[]> {
  const placement = {
    home: place.home,
    userHome: place.userHome,
    workspace: place.workspace,
    tree: place.tree ?? place.workspace,
  };
  const { document: reduced } = await reduceSession(
    harness,
    document,
    RESPONSES_PROFILE,
    placement,
    true,
  );

  return responsesInput(reduced, place, model);
}

export function chatMessages(
  document: SessionDocument,
  place: Roots,
  model = "gemini-4-neon",
): JsonObject[] {
  const request = derive(
    stored(document),
    { type: "user", text: "More." },
    place,
    { model },
    CHAT_PROFILE,
  );

  return DIALECTS["openai-chat"].render(request).messages as JsonObject[];
}

export function itemIds(input: readonly JsonObject[]): string[] {
  return input.flatMap((item) => (typeof item.id === "string" ? [item.id] : []));
}

export function fixtureImage(document: SessionDocument): ContentPart {
  const [root] = document.trajectory.trajectories;
  const image = root?.steps.flatMap((step) =>
    (step.content ?? []).filter((part) => part.type === "image"),
  )[0];
  if (image === undefined) throw new Error("the fixture has no image part");

  return image;
}

// The oracle: @opencode/core 2.7.0's own builders (session/runner/to-llm-message.ts, session/model-request.ts
// unsupportedParts and boundMedia, session/compaction.ts estimatePart) over the rows the writer writes, which the
// derive, running the same builders over each step's row, must equal message for message.
const ORACLE_KEYS: Readonly<Record<string, string>> = {
  anthropic: "anthropic",
  "openai-responses": "openai",
  "openai-chat": "openai-compatible",
};

export interface OracleCase {
  readonly name: string;
  readonly document: SessionDocument;
  readonly model: string;
}

// The messages as JSON, without the canonical message id core sets from the row (ours carry none).
function normalized(messages: readonly { readonly id?: string }[]): unknown {
  return JSON.parse(JSON.stringify(messages.map((message) => omit(message, ["id"]))));
}

// The runner's tool failure for an unfinished part (runner/llm.ts settleStaleToolCalls): the abort naming the tool,
// a subagent's its child where a running state's metadata names one, the metadata kept where it holds any.
function toolFailure(row: JsonObject, part: JsonObject, state: JsonObject): JsonObject {
  const metadata = state.status === "running" && isJsonObject(state.metadata) ? state.metadata : {};
  const child =
    part.name === "subagent" && typeof metadata.sessionID === "string" && metadata.sessionID !== ""
      ? ` (sessionID: ${metadata.sessionID})`
      : "";

  return {
    type: "session.tool.failed",
    data: {
      assistantMessageID: String(row.id),
      id: String(part.id),
      error: {
        type: "aborted",
        message: `Tool execution interrupted: ${String(part.name)}${child}`,
      },
      ...(Object.keys(metadata).length > 0 ? { metadata } : {}),
      executed: part.executed === true,
    },
  };
}

// The runner's two events for an incomplete assistant row on resume (runner/llm.ts drain: settleStaleToolCalls, then
// settleAssistant), applied through the package's own reducer (session/message-updater.ts) over an adapter holding
// that row and its parts, so the oracle builds over the rows the harness replays and not the rows as written.
async function settled(
  row: JsonObject,
  parts: readonly JsonObject[],
): Promise<{ readonly row: JsonObject; readonly parts: JsonObject[] }> {
  const time = isJsonObject(row.time) ? row.time : {};
  if (time.completed !== undefined) return { row, parts: [...parts] };

  // A row holding its parts inline carries them into part rows before the failure lands (session/projector.ts).
  const inline =
    parts.length === 0 && Array.isArray(row.content) ? (row.content as JsonObject[]) : [];
  let assistant = structuredClone(row);
  const own = structuredClone([...parts, ...inline]);
  const adapter = {
    getAssistant: () => Effect.succeed(assistant),
    updateAssistant: (next: JsonObject) =>
      Effect.sync(() => {
        assistant = next;
      }),
    updateAssistantPart: (
      _message: string,
      ref: { readonly callID: string },
      recipe: (part: JsonObject) => void,
    ) =>
      Effect.sync(() => {
        const part = own.find(
          (candidate) => candidate.type === "tool" && candidate.id === ref.callID,
        );
        if (part !== undefined) recipe(part);
      }),
  };
  const apply = (event: JsonObject) =>
    Effect.runPromise(applyEvent(adapter as never, { created: ROW_TIME, ...event } as never));
  for (const part of own) {
    const state = part.state;
    if (part.type === "tool" && isJsonObject(state) && unfinishedAs(state) !== undefined) {
      await apply(toolFailure(row, part, state));
    }
  }
  await apply({
    type: "session.step.failed",
    data: {
      assistantMessageID: String(row.id),
      error: { type: "aborted", message: "Step interrupted" },
    },
  });

  return { row: assistant, parts: own };
}

async function oracleRows(
  document: SessionDocument,
  workspace: string,
): Promise<{
  readonly rows: JsonObject[];
  readonly back: SessionDocument;
  readonly site: StoreSite;
}> {
  using home = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-oracle-"));

  const files = await write(document, PROFILE, placedAt(home.path, workspace));
  const database = files.paths[0] ?? "";
  const messages = tableRows(database, "session_message", "seq");
  const parts = tableRows(database, "session_part", "message_id, ordinal");
  // The store the rows were written into, where a cut result's note names its file.
  const [project] = tableRows(database, "project", "id");
  const site: StoreSite = {
    dataDir: dirname(database),
    sessionId: files.sessionId,
    projectId: String(project?.id),
  };
  // The history the harness hands its builders drops an instructions notice whose sequence precedes the session's
  // instruction epoch, every one where the store holds no epoch (session/history.ts messageEntries); a written
  // store holds none, so the rows go in as the harness would read them on its resume.
  const epochs = new Map(
    tableRows(database, "instruction_state", "session_id").map((row) => [
      String(row.session_id),
      Number(row.epoch_start),
    ]),
  );
  const replays = (row: Record<string, unknown>): boolean => {
    const data = JSON.parse(String(row.data)) as JsonObject;
    const metadata = data.metadata;
    const notice =
      row.type === "system" &&
      typeof metadata === "object" &&
      metadata !== null &&
      !Array.isArray(metadata) &&
      (metadata as JsonObject).notice === "instructions";

    return !(
      notice && Number(row.seq) < (epochs.get(String(row.session_id)) ?? Number.POSITIVE_INFINITY)
    );
  };
  // The settlement reaches the rows at or after the latest completed compaction (history.ts incompleteAssistants).
  const settledFrom = messages.findLastIndex(
    (row) =>
      row.type === "compaction" &&
      (JSON.parse(String(row.data)) as JsonObject).status === "completed",
  );
  const rows: JsonObject[] = [];
  for (const [index, row] of messages.entries()) {
    const written: JsonObject = {
      ...(JSON.parse(String(row.data)) as JsonObject),
      id: String(row.id),
    };
    if (row.type === "compaction" || !replays(row)) continue;
    const ownParts = parts
      .filter((part) => part.message_id === row.id)
      .map((part) => JSON.parse(String(part.data)) as JsonObject);
    const { row: data, parts: content } =
      row.type === "assistant" && index >= settledFrom
        ? await settled(written, ownParts)
        : { row: written, parts: ownParts };
    const inline = Array.isArray(data.content) ? (data.content as JsonObject[]) : [];
    rows.push({
      ...data,
      type: String(row.type),
      ...(row.type === "assistant" ? { content: content.length > 0 ? content : inline } : {}),
    });
  }
  const back = await readStore(home.path, files.sessionId);

  return { rows, back, site };
}

/** A document of `count` user steps, each with a 5 MiB png (four take the base64 past the image bound), the fixture's first step as the template. */
export function bigImages(
  document: SessionDocument,
  template: Step,
  count: number,
): SessionDocument {
  const steps: Step[] = [];
  const blobs = new Map(document.blobs);
  for (let index = 0; index < count; index += 1) {
    const bytes = new Uint8Array(5 * 1024 * 1024);
    bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    bytes[8] = index;
    const digest = sha256Urn(bytes);
    blobs.set(digest, bytes);
    const rest = omit(template, ["extensions"]);
    steps.push({
      ...rest,
      start_time: iso(ROW_TIME - 20_000 + index),
      content: [
        { type: "text", text: `image ${index}` },
        {
          type: "image",
          source: { media_type: "image/png", digest, filename: `big-${index}.png` },
        },
      ],
    });
  }

  return withSteps(document, steps, blobs);
}

// The profile a case's model string names: the fixture built under that string, else the probe's.
function profileOf(model: string): Profile {
  return [RESPONSES_PROFILE, CHAT_PROFILE].find((profile) => profile.model === model) ?? PROFILE;
}

// The case's messages as the derive builds them equal @opencode/core's over the written rows, counted as core
// counts them, for the document as given and as written and read back.
export async function expectOracle(entry: OracleCase, workspace: string): Promise<void> {
  const provider = profileOf(entry.model).provider ?? OWN_PROVIDER;
  const dialect = harness.dialect(entry.model, provider);
  const resolved = providerEntryOf(provider, entry.model);
  const languageModel = languageModelOf(resolved);
  const takes = {
    input: resolved.input,
    provider: languageModel.provider,
    api: languageModel.api.name,
  };
  const key = ORACLE_KEYS[dialect] ?? dialect;
  const { rows, back, site } = await oracleRows(stored(entry.document), workspace);
  // Ours is the production history over the document as the walk admitted it (renderHistory), prepared as every
  // request's is; theirs the package's own over the written rows, so an ordering fault in the derive cannot stay green.
  const built = (document: SessionDocument) => {
    const { rendered } = renderHistory({
      root: admitted(document).root,
      model: entry.model,
      key,
      defaults: { agent: undefined, pinned: provider },
      profile: PROFILE,
      moved: undefined,
      epochStart: undefined,
      site,
    });

    return prepared(
      rendered.map((made) => made.built),
      takes,
    );
  };
  const theirs = coreBoundMedia(
    unsupportedParts(
      toLLMMessages(rows as never, { providerID: provider, id: entry.model } as never, key),
      {
        tools: true,
        input: [...takes.input],
        output: ["text"],
      } as never,
      provider,
      takes.api,
    ),
  );
  const counts = theirs.map((message) =>
    message.content.reduce((sum: number, part) => sum + estimatePart(part as never), 0),
  );

  // The document as given and as the writer wrote and the reader read it back build the same messages.
  for (const [label, document] of [
    ["given", entry.document],
    ["written", back],
  ] as const) {
    const ours = built(document);
    expect(normalized(ours.map((made) => made.message)), `${entry.name} (${label})`).toEqual(
      normalized(theirs as never),
    );
    expect(
      ours.map((made) => made.estimate),
      `${entry.name} (${label})`,
    ).toEqual(counts);
  }
}

// The document with its root agent named as the request's model: a case under a model the fixture does not name
// sits on the model the run pins, as a session the harness compacts must (the compact route resolves the stored
// model as it stands).
function onModel(document: SessionDocument, name: string): SessionDocument {
  const [root, ...rest] = document.trajectory.trajectories;
  if (root === undefined) return document;

  const agent = { ...root.trajectory.agent, model: { ...root.trajectory.agent.model, name } };

  return {
    ...document,
    trajectory: {
      ...document.trajectory,
      trajectories: [{ ...root, trajectory: { ...root.trajectory, agent } }, ...rest],
    },
  };
}

// The derive runs the case under its dialect for a user turn and a compaction, so the layout's shape check holds
// against the compiler on it.
export function expectLaidOut(entry: OracleCase, place: Roots): void {
  const profile = profileOf(entry.model);
  const document = onModel(entry.document, entry.model);
  for (const turn of [{ type: "user", text: "More." }, { type: "compact" }] as const) {
    const request = derive(document, turn, place, { model: entry.model }, profile);
    expect(request.messages?.length, `${entry.name} (${turn.type})`).toBeGreaterThan(0);
  }
}
