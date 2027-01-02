// ATIF v2 into the conversation store: the steps as render.ts holds them (a step unchanged since read from its
// retained records, a changed one from the ATIF with the profile's exemplar of its kind), under the trajectory row,
// metadata, and side tables the header retained (the generator rows' step indices moved to the written rows) or
// the exemplar supplies, and the whole text of every `run_command` result the store keeps as a preview in the
// brain's file beside it. Before anything is built, every key the
// store has no home for, every value a field cannot hold, and every field the reader would not give back is
// refused by path, all at once (walk.ts); the read-back of the whole conversation before the write is the
// writer's own last assertion, which the walk's pass leaves nothing for.

import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { Schema } from "effect";
import { outputFileSync } from "fs-extra/esm";
import type { TrajectoryWithSteps } from "../../../atif/document/records.ts";
import type { Profile } from "../../../profile/store/records.ts";
import { type FieldKey, fieldPath } from "../../../shared/json.ts";
import type {
  Placement,
  SessionDocument,
  SessionFiles,
  SessionTarget,
} from "../../contract/records/records.ts";
import { admit as admitWalk } from "../../contract/walk/walk.ts";
import type {
  Conversation,
  ProtoTimestamp,
  TrajectoryMetadata,
  TrajectoryRow,
} from "../harness/records.ts";
import {
  CONVERSATION_ID_GRAMMAR,
  EXEMPLAR,
  HARNESS_NAME,
  NO_TABLES,
  TRAJECTORY_META,
} from "../harness/records.ts";
import { firstDifference } from "../store/difference.ts";
import { writeConversation } from "../store/store.ts";
import { admission } from "../walk/walk.ts";
import type { AdmittedTrajectory } from "./admitted.ts";
import { locate, outputPath } from "./locate.ts";
import { agentModelOf, generationsOf, stepNamesOf, stepsOf, trajectoryHeader } from "./read.ts";
import {
  comparedSteps,
  type Identity,
  type StoredSteps,
  storedStepsOf,
  throughWire,
  wholeOutputsOf,
} from "./render.ts";
import { contentOf, exemplarRecord } from "./retained.ts";
import { isoToTimestamp } from "./util.ts";

/** The project agy files a CLI conversation under when the metadata names none. */
const DEFAULT_PROJECT = "default-cli-project";

/** A whole string of a UUID's shape, hex in either case, the grammar of agy's own trajectory ids, the one kind the writer keeps as given. */
const isUuid = Schema.is(Schema.String.check(Schema.isGUID()));

/** Decoded protobuf fields under construction. */
type Fields = Record<string, unknown>;

// The read-back names the first differing field by its keys; the refusal spells them in the one grammar every
// writer uses.
function refuse(keys: readonly FieldKey[], detail: string): never {
  throw new Error(`${fieldPath(...keys)}: ${detail}`);
}

// What the reader makes of the whole conversation, back from the wire, is the trajectory as given: the header's
// content, the agent's model where the document names one (the last model step's), and every step (the agent's
// model on each model step naming none), under the names the written generator rows give the written rows,
// extensions aside and times by instant, each under the grammar's root so a tool's JSON is known by its position,
// a preview's whole text from the file about to be written. The first field that is not is refused by its path,
// so a loss shows whichever conversion makes it and whichever step boundary it crosses.
function verified(
  admitted: AdmittedTrajectory,
  conversation: Conversation,
  stored: StoredSteps,
): void {
  const wired = throughWire(conversation);
  const header = contentOf(trajectoryHeader(wired, "trajectory"));
  const names = stepNamesOf(generationsOf(wired.tables.gen_metadata));
  const model = admitted.root.trajectory.agent.model;
  const produced = stepsOf(wired.steps, names, wholeOutputsOf(stored));
  const given = comparedSteps(admitted.steps, model?.name, admitted.kept.names);
  const difference =
    firstDifference(contentOf(admitted.root.trajectory), header, []) ??
    (model === undefined
      ? undefined
      : firstDifference(model, agentModelOf(produced), ["agent", "model"])) ??
    firstDifference(given, produced, ["steps"]);
  if (difference !== undefined) {
    refuse(
      difference,
      "does not come back from agy's store as given; the wire drops or reshapes it",
    );
  }
}

/**
 * The conversation id a document's session goes by, as the writer names it: its session id, else its trajectory id,
 * whichever is one plain path segment, the grammar agy 1.6.5 resumes whether or not it is a UUID; none when neither
 * is, and the writer mints one.
 */
export function conversationIdOf(trajectory: TrajectoryWithSteps): string | undefined {
  const session = trajectory.session_id ?? "";
  if (CONVERSATION_ID_GRAMMAR.test(session)) return session;

  return CONVERSATION_ID_GRAMMAR.test(trajectory.trajectory_id)
    ? trajectory.trajectory_id
    : undefined;
}

// The writer mints the ids the document lacks before any record is spelled, so a preview's file path names the
// conversation the store is written under.
function identityOf(trajectory: TrajectoryWithSteps, home: string): Identity {
  return {
    conversationId: conversationIdOf(trajectory) ?? crypto.randomUUID(),
    trajectoryId: isUuid(trajectory.trajectory_id) ? trajectory.trajectory_id : crypto.randomUUID(),
    home,
  };
}

// The whole text of each result the store keeps as a preview goes into the brain's file the preview names, as agy
// writes it beside its own conversation (GAPS `output-cut`); the paths, in row order, for the session's file list.
function writeOutputFiles(identity: Identity, stored: StoredSteps): string[] {
  return stored.files.map((file) => {
    const path = outputPath(identity.home, identity.conversationId, file.row);
    outputFileSync(path, file.text);

    return path;
  });
}

// agy records its workspace as a canonical file URL, with no trailing separator however the placement spells it.
function workspaceUri(target: SessionTarget): string {
  return pathToFileURL(resolve(target.workspace)).href;
}

// The trajectory row and metadata written. The identity is the writer's: trajectory_id, cascade_id, and
// root_conversation_id. The placement is the writer's: the first workspace URI, and the first workspace entry's
// folder URI. The start is derived: created_at from the ATIF start, or none. Every other field is the retained
// header's while the header is unchanged since read (trajectory_type, source, project_id, source_metadata,
// interaction_mode, further workspace URIs and entries, whatever else agy keeps), else the exemplar's, under
// agy's CLI trajectory type and source, with the default project where the exemplar names none.
function rowOf(retained: TrajectoryRow | undefined, identity: Identity): TrajectoryRow {
  return {
    ...(retained ?? TRAJECTORY_META),
    trajectory_id: identity.trajectoryId,
    cascade_id: identity.conversationId,
  };
}

function metadataOf(
  base: TrajectoryMetadata,
  identity: Identity,
  target: SessionTarget,
  start: ProtoTimestamp | undefined,
): TrajectoryMetadata {
  const workspace = workspaceUri(target);
  const { created_at: _retained, ...own } = base;
  const metadata: Fields = {
    ...own,
    root_conversation_id: identity.conversationId,
    workspace_uris: [workspace, ...(base.workspace_uris ?? []).slice(1)],
  };
  if (base.workspaces !== undefined) {
    const [first, ...more] = base.workspaces;
    metadata.workspaces = [{ ...first, workspace_folder_absolute_uri: workspace }, ...more];
  }
  if (start !== undefined) metadata.created_at = start;

  return metadata as TrajectoryMetadata;
}

/**
 * Start a conversation under `id` with no steps yet, so that agy's resume of that id is its first turn; agy itself
 * refuses a resume of an id it never saw.
 *
 * @returns the database path
 * @throws {Error} the conversation already exists
 */
export function startConversation(id: string, target: SessionTarget): string {
  const path = locate(target.home, id);
  mkdirSync(dirname(path), { recursive: true });
  writeConversation(path, {
    trajectory: { trajectory_id: crypto.randomUUID(), cascade_id: id, ...TRAJECTORY_META },
    metadata: {
      created_at: isoToTimestamp(new Date().toISOString()),
      root_conversation_id: id,
      workspace_uris: [workspaceUri(target)],
      project_id: DEFAULT_PROJECT,
    },
    tables: NO_TABLES,
    steps: [],
  });

  return path;
}

/**
 * The document as the walk admits it, nothing created: the store's refusal, whole, else the root trajectory as
 * the last pass admitted it (admitted.ts; the contract's admit runs the passes to the fixed point), the one way to
 * the renderer for `writeTrajectory` and the derivation.
 *
 * @throws {UnsupportedFieldsError} the document carries a field the store has no home for or a value a field
 *   cannot hold, every one named, or a trajectory record past the root
 * @throws {UnwritableDocumentError} the document holds no trajectory
 */
export function admitted(document: SessionDocument): AdmittedTrajectory {
  return admitWalk(HARNESS_NAME, document.trajectory, admission);
}

/**
 * Admit the document for `writeTrajectory`, nothing created: the store's refusal, whole.
 *
 * @throws as `admitted`
 */
export function admit(document: SessionDocument, _profile: Profile, _target: SessionTarget): void {
  admitted(document);
}

/**
 * Write one ATIF trajectory as a new conversation under the target home, named by `conversationIdOf`, keeping its
 * trajectory id where it is a UUID and its metadata and side tables where its header is unchanged since they were
 * read, and the whole text of each `run_command` result past agy's limit in the brain's file its preview names.
 *
 * @returns the conversation id agy resumes by, the database path, and the output files written beside it
 * @throws as `admit`, before anything is created
 * @throws {Error} the conversation read back would not be the document as given, or the conversation already exists
 */
export async function writeTrajectory(
  document: SessionDocument,
  profile: Profile,
  target: Placement,
): Promise<SessionFiles> {
  const walked = admitted(document);
  const { root, kept } = walked;
  const header = root.trajectory;
  const identity = identityOf(root, target.home);
  const base: TrajectoryMetadata = kept.retained?.metadata ?? {
    project_id: DEFAULT_PROJECT,
    ...(profile.exemplars[EXEMPLAR.trajectoryMetadata] as TrajectoryMetadata | undefined),
  };
  const stored = storedStepsOf(
    walked.steps,
    (kind) => exemplarRecord(profile, kind),
    identity,
    kept,
    header.agent.model?.name,
  );
  const conversation: Conversation = {
    trajectory: rowOf(kept.retained?.trajectory, identity),
    metadata: metadataOf(base, identity, target, walked.start),
    tables: stored.tables,
    steps: stored.steps,
  };
  verified(walked, conversation, stored);

  const path = locate(target.home, identity.conversationId);
  mkdirSync(dirname(path), { recursive: true });
  writeConversation(path, conversation);
  const outputs = writeOutputFiles(identity, stored);

  return { sessionId: identity.conversationId, paths: [path, ...outputs] };
}

/** A new conversation id: a UUID, the grammar the store's cascade and trajectory ids carry. */
export function mint(): string {
  return randomUUID();
}
