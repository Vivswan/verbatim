// What the request tests share: the scratch placement and its document, the derive as the CLI runs it, the stored and
// reduced inputs, the response and call builders, and the oracle over @opencode/core's own builders.

import { expect } from "bun:test";
import { mkdirSync, mkdtempDisposableSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { estimatePart } from "@opencode/core/session/compaction";
import {
  boundMedia as coreBoundMedia,
  unsupportedParts,
} from "@opencode/core/session/model-request";
import { toLLMMessages } from "@opencode/core/session/runner/to-llm-message";
import { omit } from "es-toolkit";
import { type Blobs, sha256Urn } from "../../../../src/atif/document/blobs.ts";
import { modelOf } from "../../../../src/atif/document/model.ts";
import {
  type Action,
  type ContentPart,
  type Step,
  VERBATIM_EXTENSION_NAMESPACE,
} from "../../../../src/atif/document/records.ts";
import { reduceSession } from "../../../../src/harnesses/contract/harness/harness.ts";
import type {
  Placement,
  SessionDocument,
} from "../../../../src/harnesses/contract/records/records.ts";
import { harness } from "../../../../src/harnesses/opencode/harness/harness.ts";
import {
  OWN_PROVIDER,
  providerEntryOf,
} from "../../../../src/harnesses/opencode/harness/provider.ts";
import { deriveRequest } from "../../../../src/harnesses/opencode/request/derive.ts";
import {
  agentBuilt,
  prepared,
  replayOf,
  userBuilt,
} from "../../../../src/harnesses/opencode/request/render.ts";
import { languageModelOf } from "../../../../src/harnesses/opencode/request/wire.ts";
import { admitted, exemplarOf, write } from "../../../../src/harnesses/opencode/session/write.ts";
import { unsupportedFields } from "../../../../src/harnesses/opencode/walk/walk.ts";
import { localDate, slotValues } from "../../../../src/profile/measure/slots.ts";
import type { Profile, SlotValues } from "../../../../src/profile/store/records.ts";
import { anthropic } from "../../../../src/request/anthropic.ts";
import { DIALECTS } from "../../../../src/request/dialects.ts";
import type { JsonObject } from "../../../../src/shared/json.ts";
import { tempRoot } from "../../../../src/shared/temp.ts";
import { placedAt } from "../../../helpers/contract/placement.ts";
import { ownProfile } from "../../../helpers/contract/profile-reads.ts";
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
} from "../harness/store.ts";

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
};

/** The derivation as the CLI runs it: the slot values from the rules under the caller's, the profile as built beside them. */
export function derive(
  document: SessionDocument,
  turn: Parameters<typeof deriveRequest>[2],
  place: Roots,
  slots: SlotValues = {},
  profile: Profile = PROFILE,
): ReturnType<typeof deriveRequest> {
  const placement: Placement = {
    home: place.home,
    userHome: place.userHome,
    workspace: place.workspace,
    tree: place.tree ?? place.workspace,
    ...(place.mounts === undefined ? {} : { mounts: place.mounts }),
  };
  const values: SlotValues = {
    ...slotValues({
      ...placement,
      temp: place.temp,
      model: slots.model ?? modelOf(document.trajectory) ?? "",
      date: slots.date ?? localDate(),
      env: process.env,
    }),
    ...slots,
  };
  return deriveRequest(
    underProvider(document, profile),
    ownProfile(profile),
    turn,
    placement,
    values,
  );
}

/** The document with its root agent under the profile's provider entry: the inverse of the CLI's profile pick, so a case written under one entry derives under that entry's profile. */
function underProvider(document: SessionDocument, profile: Profile): SessionDocument {
  const provider = profile.provider ?? OWN_PROVIDER;
  const [root, ...rest] = document.trajectory.trajectories;
  if (root === undefined || root.trajectory.agent.model?.provider === provider) return document;

  const model = { ...(root.trajectory.agent.model ?? { name: "example-model" }), provider };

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

/** A response of the store's own rows: each item a part row as the reader keeps it, the calls completed with their results, the finish word the store's. */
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
    model: RESPONSES_MODEL,
    stop_reason: actions.length === 0 ? "completed" : "tools",
    metrics: { input_tokens: 100, output_tokens: 10 },
    content,
    ...(actions.length === 0 ? {} : { actions }),
    ...more,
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
  const target = { home: place.home, userHome: place.userHome, workspace: place.workspace };
  const { document: reduced } = await reduceSession(
    harness,
    document,
    RESPONSES_PROFILE,
    target,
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

// The oracle for the ported rules: @opencode/core 2.7.0's own builders (session/runner/to-llm-message.ts,
// session/model-request.ts unsupportedParts, session/compaction.ts estimatePart) over the rows the writer writes,
// which the derive must equal message for message. The package runs under bun alone (its closure carries Bun-only
// code), so it serves the tests and not src.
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

async function oracleRows(
  document: SessionDocument,
  workspace: string,
): Promise<{ readonly rows: JsonObject[]; readonly back: SessionDocument }> {
  using home = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-oracle-"));

  const files = await write(document, PROFILE, placedAt(home.path, workspace));
  const database = files.paths[0] ?? "";
  const messages = tableRows(database, "session_message", "seq");
  const parts = tableRows(database, "session_part", "message_id, ordinal");
  const rows = messages.flatMap((row): JsonObject[] => {
    const data = JSON.parse(String(row.data)) as JsonObject;
    if (row.type === "compaction") return [];
    const content = parts
      .filter((part) => part.message_id === row.id)
      .map((part) => JSON.parse(String(part.data)) as JsonObject);
    const inline = Array.isArray(data.content) ? (data.content as JsonObject[]) : [];

    return [
      {
        ...data,
        id: String(row.id),
        type: String(row.type),
        ...(row.type === "assistant" ? { content: content.length > 0 ? content : inline } : {}),
      },
    ];
  });
  const back = await readStore(home.path, files.sessionId);

  return { rows, back };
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
  const takes = { input: resolved.input, api: languageModelOf(resolved).api.name };
  const key = ORACLE_KEYS[dialect] ?? dialect;
  const { rows, back } = await oracleRows(stored(entry.document), workspace);
  const exemplar = exemplarOf(PROFILE, "part.tool");
  // The steps as the walk admitted them, the one shape the derive builds from; a compaction row is none of
  // core's history either.
  const built = (document: SessionDocument) =>
    prepared(
      admitted(document).root.steps.flatMap((step, index) => {
        switch (step.kind) {
          case "user": {
            const made = userBuilt(step, index + 1);

            return made === undefined ? [] : [made];
          }
          case "agent": {
            const replay = replayOf(step, entry.model, { agent: undefined, pinned: provider });
            const { assistant, results } = agentBuilt(step, index + 1, replay, key, exemplar);

            return [...(assistant === undefined ? [] : [assistant]), ...results];
          }
          case "compaction":
            return [];
          default:
            return step satisfies never;
        }
      }),
      takes,
    );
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

// The derive runs the case under its dialect for a user turn and a compaction, so the layout's shape check holds
// against the compiler on it.
export function expectLaidOut(entry: OracleCase, place: Roots): void {
  const profile = profileOf(entry.model);
  for (const turn of [{ type: "user", text: "More." }, { type: "compact" }] as const) {
    const request = derive(entry.document, turn, place, { model: entry.model }, profile);
    expect(request.messages?.length, `${entry.name} (${turn.type})`).toBeGreaterThan(0);
  }
}
