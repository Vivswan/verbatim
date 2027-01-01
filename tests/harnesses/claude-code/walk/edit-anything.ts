// The edit-anything cases of the claude-code store, apart from the tests that run them: for each trajectory of the
// fixture session and each of its steps, each present field is changed alone and deleted alone, and each structural
// change is made alone; whole steps and prefixes of steps are removed; every field the ATIF schema offers and the
// store has no place for is added alone, as is an extension under another namespace on each record kind. The field
// list comes from the read step itself, so a field the reader starts exposing is covered the day it appears, and
// the refused list from the schema, so a field ATIF gains is classified the day it appears. edit-anything.test.ts
// writes each case and reads it back; atif-fields.test.ts holds the GAPS census to them.
import { isDeepStrictEqual } from "node:util";
import { deleteInUnsafe, getInUnsafe, setInUnsafe, updateIn, updateInUnsafe } from "@thi.ng/paths";
import { omit } from "es-toolkit";
import { sha256Urn } from "../../../../src/atif/document/blobs.ts";
import { appendedMarkers, markedContent, markedStep } from "../../../../src/atif/document/model.ts";
import type {
  Action,
  AtifTrajectory,
  ContentPart,
  ExtensionRecord,
  Step,
  TrajectoryWithSteps,
} from "../../../../src/atif/document/records.ts";
import { VERBATIM_EXTENSION_NAMESPACE } from "../../../../src/atif/document/records.ts";
import type { StoreRow } from "../../../../src/harnesses/claude-code/harness/records.ts";
import { composeMessages } from "../../../../src/harnesses/claude-code/request/wire.ts";
import { readSession } from "../../../../src/harnesses/claude-code/session/read.ts";
import type { SessionDocument } from "../../../../src/harnesses/contract/records/records.ts";
import { withoutFields } from "../../../../src/harnesses/contract/walk/paths.ts";
import { foldEmptied } from "../../../../src/harnesses/contract/walk/walk.ts";
import type { JsonValue } from "../../../../src/shared/json.ts";
import {
  derivedOf,
  derivedSessionOf,
  givenSessionIndex,
  sessionFieldPaths,
  sessionMismatches,
} from "../../../helpers/contract/derived.ts";
import { type AtifShape, atifPaths, shaped } from "../../census/atif-schema.ts";
import { withoutNamespace } from "../../census/record-contract.ts";
import {
  admittedMain,
  chained,
  FULL_SESSION,
  FULL_SIDECHAIN,
  fullHomeWith,
  rowsOf,
  withScratch,
} from "../harness/fixtures.ts";

type Json = Record<string, unknown>;
type Path = readonly (string | number)[];

// What is structure, not a value: a part's or step's kind, a call's id, a blob's identity.
const STRUCTURE = new Set(["type", "source", "action_id", "digest", "size_bytes"]);

// A time as ATIF writes it, so a change moves it by a second rather than appending text.
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T/;

// Another call of the main trajectory, for the sidechain's link to move to.
const OTHER_CALL = "toolu_001";

// The second call of the sidechain's two-call response, whose answer the derived layouts move or take away.
const SECOND_CALL = "toolu_202";

// A uuid no fixture row holds, for a row a derived layout adds.
const ADDED_ROW_UUID = "00000000-0000-4000-8000-000000000109";

// The step fields whose deletion the store answers by rule: a null stop reason, a time taken from the row before.
const TIMED = new Set(["stop_reason", "start_time", "end_time"]);

// The step fields a response row alone holds, refused whole by their key on a person's or the harness's step.
const RESPONSE_KEYS = new Set(["model", "stop_reason", "metrics", "actions", "end_time"]);

// The PNG signature alone, eight bytes, a case adds by digest as an image, with or without its blob.
const PIXEL = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

// The header fields the reader derives from rows of the store's own (the api-request-shape row, the environment
// attachment): an edit that takes those rows away leaves the header contradicting what the rows will say, and
// the writer refuses exactly these; any other typed refusal a mutation did not call for is a defect.
export const DERIVED_HEADER =
  /^(?:trajectories\[\d+\]\.)?(?:agent\.(?:system_instructions|tools)|environments\[0\]\.(?:os|os_version|shell))$/;

// An extension under a namespace verbatim does not write, refused on every record kind.
const OTHER_NAMESPACE = "com.example.other";

export type AtifClass = "carried" | "refused" | "own" | "derived";

/**
 * Every field the ATIF schema offers a step, an action, the trajectory, and the agent, with the leaves under each
 * object and list, classified: carried (written from the document and read back), refused (the writer names it by
 * path, GAPS `atif-fields` lists it), derived by the file, or the store's own (read back as the store has it: an
 * identity, a lineage index the ATIF layer derives, a header field a row of the store's own answers for). A leaf
 * under a holder the store has no place for takes the holder's class. Held to the schema both ways in
 * atif-fields.test.ts.
 */
export const ATIF_FIELDS: Readonly<Record<string, AtifClass>> = {
  "step.source": "carried",
  "action.action_id": "carried",
  "action.name": "carried",
  "agent.name": "own",
  "step.event_ids": "refused",
  "step.original_trajectory_id": "refused",
  "step.original_trajectory_reason": "refused",
  "step.agent_name": "refused",
  "step.start_time": "carried",
  "step.end_time": "carried",
  "step.content": "carried",
  "step.content.type": "carried",
  "step.content.text": "carried",
  "step.content.reasoning.text": "carried",
  "step.content.reasoning.summarized": "refused",
  "step.content.reasoning.signature": "carried",
  "step.content.data": "carried",
  "step.content.source.digest": "carried",
  "step.content.source.uri": "refused",
  "step.content.source.media_type": "carried",
  "step.content.source.size_bytes": "carried",
  "step.content.source.filename": "refused",
  "step.content.source.duration_sec": "refused",
  "step.content.action_id": "carried",
  "step.content.modified_fields": "refused",
  "step.content.extensions": "refused",
  "step.actions": "carried",
  "step.citations": "refused",
  "step.citations.uri": "refused",
  "step.citations.title": "refused",
  "step.citations.cited_text": "refused",
  "step.citations.extensions": "refused",
  "step.error": "refused",
  "step.error.code": "refused",
  "step.error.message": "refused",
  "step.error.extensions": "refused",
  "step.stop_reason": "carried",
  "step.modified_fields": "refused",
  "step.extensions": "refused",
  "action.event_ids": "refused",
  "action.type": "refused",
  "action.parent_action_id": "refused",
  "action.executor": "refused",
  "action.environment_name": "refused",
  "action.task_id": "refused",
  "action.task_detached": "refused",
  "action.errored": "carried",
  "action.error": "refused",
  "action.error.code": "refused",
  "action.error.message": "refused",
  "action.error.extensions": "refused",
  "action.uri": "refused",
  "action.arguments": "carried",
  "action.approval": "refused",
  "action.approval.decision": "refused",
  "action.approval.authority": "refused",
  "action.approval.reason": "refused",
  "action.approval.reviewer": "refused",
  "action.approval.decision_time": "refused",
  "action.approval.extensions": "refused",
  "action.output": "carried",
  "action.output.type": "carried",
  "action.output.text": "carried",
  "action.output.reasoning.text": "carried",
  "action.output.reasoning.summarized": "refused",
  "action.output.reasoning.signature": "carried",
  "action.output.data": "carried",
  "action.output.source.digest": "carried",
  "action.output.source.uri": "refused",
  "action.output.source.media_type": "carried",
  "action.output.source.size_bytes": "carried",
  "action.output.source.filename": "refused",
  "action.output.source.duration_sec": "refused",
  "action.output.modified_fields": "refused",
  "action.output.extensions": "refused",
  "action.canonical": "refused",
  "action.model": "refused",
  "action.model.name": "refused",
  "action.model.provider": "refused",
  "action.model.version": "refused",
  "action.model.reasoning_effort": "refused",
  "action.model.reasoning_budget": "refused",
  "action.model.context_window_tokens": "refused",
  "action.model.supported_modalities": "refused",
  "action.model.parameters": "refused",
  "action.model.identifier": "refused",
  "action.model.extensions": "refused",
  "action.metrics": "refused",
  "action.metrics.input_tokens": "refused",
  "action.metrics.output_tokens": "refused",
  "action.metrics.cache_read_tokens": "refused",
  "action.metrics.cache_write_tokens": "refused",
  "action.metrics.reasoning_tokens": "refused",
  "action.metrics.cost_usd": "refused",
  "action.metrics.cost_source": "refused",
  "action.metrics.retry_count": "refused",
  "action.metrics.time_to_first_token_ms": "refused",
  "action.metrics.duration_ms": "refused",
  "action.metrics.response_id": "refused",
  "action.metrics.prompt_token_ids": "refused",
  "action.metrics.completion_token_ids": "refused",
  "action.metrics.logprobs": "refused",
  "action.metrics.granular.model_name": "refused",
  "action.metrics.granular.modality": "refused",
  "action.metrics.granular.input_tokens": "refused",
  "action.metrics.granular.output_tokens": "refused",
  "action.metrics.granular.cache_read_tokens": "refused",
  "action.metrics.granular.cache_write_tokens": "refused",
  "action.metrics.granular.reasoning_tokens": "refused",
  "action.metrics.granular.cost_usd": "refused",
  "action.metrics.extensions": "refused",
  "action.start_time": "refused",
  "action.end_time": "carried",
  "action.modified_fields": "refused",
  "action.extensions": "refused",
  "trajectory.parent_trajectory_id": "refused",
  "trajectory.parent_reason": "refused",
  "trajectory.parent_event_id": "refused",
  "trajectory.parent_action_id": "refused",
  "trajectory.parent_step_id": "refused",
  "trajectory.parent_steps_excluded": "refused",
  "trajectory.ancestor_trajectory_ids": "own",
  "trajectory.child_trajectory_ids": "own",
  "trajectory.trajectory_depth": "own",
  "trajectory.version": "refused",
  "trajectory.title": "refused",
  "trajectory.principal": "refused",
  "trajectory.principal.identifier": "refused",
  "trajectory.principal.extensions": "refused",
  "trajectory.status": "derived",
  "trajectory.error": "refused",
  "trajectory.error.code": "refused",
  "trajectory.error.message": "refused",
  "trajectory.error.extensions": "refused",
  "trajectory.start_time": "carried",
  "trajectory.end_time": "own",
  "trajectory.environments": "own",
  "trajectory.environments.name": "own",
  "trajectory.environments.os": "own",
  "trajectory.environments.os_version": "own",
  "trajectory.environments.arch": "own",
  "trajectory.environments.cwd": "own",
  "trajectory.environments.shell": "own",
  "trajectory.environments.identifier": "own",
  "trajectory.environments.sandbox.type": "own",
  "trajectory.environments.sandbox.image": "own",
  "trajectory.environments.sandbox.network_restricted": "own",
  "trajectory.environments.sandbox.filesystem_restricted": "own",
  "trajectory.environments.sandbox.writable_roots": "own",
  "trajectory.environments.sandbox.approval_mode": "own",
  "trajectory.environments.sandbox.extensions": "own",
  "trajectory.environments.vcs.system": "own",
  "trajectory.environments.vcs.repo_uri": "own",
  "trajectory.environments.vcs.root_dir": "own",
  "trajectory.environments.vcs.branch": "own",
  "trajectory.environments.vcs.commit": "own",
  "trajectory.environments.vcs.dirty": "own",
  "trajectory.environments.vcs.diff.digest": "own",
  "trajectory.environments.vcs.diff.uri": "own",
  "trajectory.environments.vcs.diff.media_type": "own",
  "trajectory.environments.vcs.diff.size_bytes": "own",
  "trajectory.environments.vcs.diff.filename": "own",
  "trajectory.environments.vcs.extensions": "own",
  "trajectory.environments.extensions": "own",
  "trajectory.first_step_id": "own",
  "trajectory.final_metrics": "derived",
  "trajectory.final_metrics.total_input_tokens": "derived",
  "trajectory.final_metrics.total_output_tokens": "derived",
  "trajectory.final_metrics.total_cache_read_tokens": "derived",
  "trajectory.final_metrics.total_cache_write_tokens": "derived",
  "trajectory.final_metrics.total_reasoning_tokens": "derived",
  "trajectory.final_metrics.total_cost_usd": "derived",
  "trajectory.final_metrics.cost_source": "derived",
  "trajectory.final_metrics.total_steps": "derived",
  "trajectory.final_metrics.total_llm_calls": "derived",
  "trajectory.final_metrics.total_duration_ms": "derived",
  "trajectory.final_metrics.granular.model_name": "derived",
  "trajectory.final_metrics.granular.modality": "derived",
  "trajectory.final_metrics.granular.input_tokens": "derived",
  "trajectory.final_metrics.granular.output_tokens": "derived",
  "trajectory.final_metrics.granular.cache_read_tokens": "derived",
  "trajectory.final_metrics.granular.cache_write_tokens": "derived",
  "trajectory.final_metrics.granular.reasoning_tokens": "derived",
  "trajectory.final_metrics.granular.cost_usd": "derived",
  "trajectory.final_metrics.extensions": "derived",
  "trajectory.tags": "refused",
  "trajectory.notes": "refused",
  "trajectory.modified_fields": "refused",
  "trajectory.extensions": "refused",
  "agent.version": "own",
  "agent.role": "refused",
  "agent.identifier": "refused",
  "agent.system_instructions": "own",
  "agent.skills": "refused",
  "agent.skills.name": "refused",
  "agent.skills.description": "refused",
  "agent.skills.version": "refused",
  "agent.skills.uri": "refused",
  "agent.skills.identifier": "refused",
  "agent.skills.type": "refused",
  "agent.skills.source.digest": "refused",
  "agent.skills.source.uri": "refused",
  "agent.skills.source.media_type": "refused",
  "agent.skills.source.size_bytes": "refused",
  "agent.skills.source.filename": "refused",
  "agent.skills.extensions": "refused",
  "agent.mcp_servers": "refused",
  "agent.mcp_servers.name": "refused",
  "agent.mcp_servers.transport": "refused",
  "agent.mcp_servers.uri": "refused",
  "agent.mcp_servers.command": "refused",
  "agent.mcp_servers.args": "refused",
  "agent.mcp_servers.version": "refused",
  "agent.mcp_servers.identifier": "refused",
  "agent.mcp_servers.tools": "refused",
  "agent.mcp_servers.extensions": "refused",
  "agent.subagents": "refused",
  "agent.subagents.name": "refused",
  "agent.subagents.description": "refused",
  "agent.subagents.model_name": "refused",
  "agent.subagents.system_instructions": "refused",
  "agent.subagents.allowed_tools": "refused",
  "agent.subagents.identifier": "refused",
  "agent.subagents.modified_fields": "refused",
  "agent.subagents.extensions": "refused",
  "agent.tools": "own",
  "agent.tools.name": "own",
  "agent.tools.title": "own",
  "agent.tools.description": "own",
  "agent.tools.input_schema": "own",
  "agent.tools.output_schema": "own",
  "agent.tools.annotations": "own",
  "agent.tools.executor": "own",
  "agent.tools.mcp_server": "own",
  "agent.tools.identifier": "own",
  "agent.tools.extensions": "own",
  "agent.modified_fields": "refused",
  "agent.extensions": "refused",
  "step.metrics.input_tokens": "carried",
  "step.metrics.output_tokens": "carried",
  "step.metrics.cache_read_tokens": "carried",
  "step.metrics.cache_write_tokens": "carried",
  "step.metrics.reasoning_tokens": "carried",
  "step.metrics.cost_usd": "refused",
  "step.metrics.cost_source": "refused",
  "step.metrics.retry_count": "refused",
  "step.metrics.time_to_first_token_ms": "refused",
  "step.metrics.duration_ms": "refused",
  "step.metrics.response_id": "carried",
  "step.metrics.prompt_token_ids": "refused",
  "step.metrics.completion_token_ids": "refused",
  "step.metrics.logprobs": "refused",
  "step.metrics.granular": "refused",
  "step.metrics.granular.model_name": "refused",
  "step.metrics.granular.modality": "refused",
  "step.metrics.granular.input_tokens": "refused",
  "step.metrics.granular.output_tokens": "refused",
  "step.metrics.granular.cache_read_tokens": "refused",
  "step.metrics.granular.cache_write_tokens": "refused",
  "step.metrics.granular.reasoning_tokens": "refused",
  "step.metrics.granular.cost_usd": "refused",
  "step.metrics.extensions": "refused",
  "step.model.name": "carried",
  "step.model.provider": "refused",
  "step.model.version": "refused",
  "step.model.reasoning_effort": "refused",
  "step.model.reasoning_budget": "refused",
  "step.model.context_window_tokens": "refused",
  "step.model.supported_modalities": "refused",
  "step.model.parameters": "refused",
  "step.model.identifier": "refused",
  "step.model.extensions": "refused",
  "step.compaction.trigger": "carried",
  "step.compaction.boundary": "refused",
  "step.compaction.event_id_start": "refused",
  "step.compaction.event_id_end": "refused",
  "step.compaction.step_id_start": "refused",
  "step.compaction.step_id_end": "refused",
  "step.compaction.summary": "carried",
  "step.compaction.tokens_before": "carried",
  "step.compaction.tokens_after": "carried",
  "step.compaction.compaction_trajectory_id": "refused",
  "step.compaction.extensions": "refused",
  "agent.model.name": "carried",
  "agent.model.provider": "refused",
  "agent.model.version": "refused",
  "agent.model.reasoning_effort": "refused",
  "agent.model.reasoning_budget": "refused",
  "agent.model.context_window_tokens": "refused",
  "agent.model.supported_modalities": "refused",
  "agent.model.parameters": "refused",
  "agent.model.identifier": "refused",
  "agent.model.extensions": "refused",
};

/** One change to one document, named for the failure message, with what the read-back must then equal. */
export interface Mutation {
  readonly name: string;
  readonly apply: (document: SessionDocument) => SessionDocument;
  /** The step list the read-back must show for each trajectory; by default the mutated document's own. */
  readonly expected?: (mutated: SessionDocument, original: SessionDocument) => SessionDocument;
  /** The refusal the write must give instead, where the change leaves a reference nothing can satisfy. */
  readonly refusal?: RegExp;
  /** The paths the write must refuse at once, after which, dropped, the document is written. */
  readonly unsupported?: readonly string[];
}

/** The record a step or an action carries: the rows it was read from, each at its file line. */
type RecordLike = {
  entries: {
    line: number;
    row: Json & { apiBlockIndex?: number; message?: { content?: unknown } };
  }[];
};

/** The fields of a sidechain row a derived layout reads or sets. */
interface SideRow {
  readonly type: string;
  readonly uuid?: string;
  readonly parentUuid?: string | null;
  readonly timestamp?: string;
  readonly apiBlockIndex?: number;
  readonly toolInputStreamMs?: number;
  readonly message?: { readonly id?: string; readonly content?: unknown };
}

/** The fixture sidechain's two-call response: its call rows, their result rows, and the rows around them. */
interface TwoCallResponse {
  readonly before: readonly SideRow[];
  readonly calls: readonly [SideRow, SideRow];
  readonly results: readonly [SideRow, SideRow];
  readonly after: readonly SideRow[];
}

/** One mutation on the document it applies to. */
interface Case {
  readonly name: string;
  readonly mutation: Mutation;
  readonly base: SessionDocument;
}

/** A document and the mutations run on it, each case named under the family's label. */
interface Family {
  readonly label: string;
  readonly base: SessionDocument;
  readonly mutations: readonly Mutation[];
}

// A scalar changed in its own kind: text grows, a number steps, a time moves a second, a boolean flips.
function changed(value: unknown): unknown {
  if (typeof value === "number") return value + 1;
  if (typeof value === "boolean") return !value;
  if (typeof value !== "string") return value;
  if (ISO_TIME.test(value)) return new Date(Date.parse(value) + 1000).toISOString();

  return `${value} edited`;
}

// Every scalar the step carries, by path, except structure.
function scalarPaths(value: unknown, path: Path = []): Path[] {
  if (Array.isArray(value))
    return value.flatMap((item, index) => scalarPaths(item, [...path, index]));
  if (typeof value === "object" && value !== null) {
    return Object.entries(value as Json)
      .filter(([key]) => key !== "extensions")
      .flatMap(([key, item]) => scalarPaths(item, [...path, key]));
  }

  return STRUCTURE.has(String(path.at(-1))) ? [] : [path];
}

function withStep(
  document: SessionDocument,
  at: number,
  index: number,
  edit: (step: Step) => Step,
): SessionDocument {
  return updateIn(document, ["trajectory", "trajectories", at, "steps", index], edit);
}

function withSteps(
  document: SessionDocument,
  at: number,
  edit: (steps: readonly Step[]) => Step[],
): SessionDocument {
  return updateIn(document, ["trajectory", "trajectories", at, "steps"], edit);
}

// Every present scalar changed alone, and deleted alone where the store answers a deletion: a count or a
// compaction field the store always writes refuses the step whole, the response id comes back from the record, and
// every other deletion reads back deleted.
function fieldMutations(step: Step, at: number, index: number): Mutation[] {
  const where = `trajectory ${at + 1} step ${index + 1}`;
  const paths = scalarPaths(step);
  const omit = (path: Path): Mutation => ({
    name: `${where}: omit ${path.join(".")}`,
    apply: (document) =>
      withStep(document, at, index, (target) => deleteInUnsafe(target, path) as Step),
  });
  const own = at === 0 ? `steps[${index}]` : `trajectories[${at}].steps[${index}]`;

  return [
    // A flag set to false says what the row cannot: is_error is written only when the call errored.
    ...paths.map(
      (path): Mutation => ({
        name: `${where}: set ${path.join(".")}`,
        apply: (document) =>
          withStep(
            document,
            at,
            index,
            (target) => setInUnsafe(target, path, changed(getInUnsafe(target, path))) as Step,
          ),
        ...(path.at(-1) === "errored" && getInUnsafe(step, path) === true
          ? { unsupported: [`${own}.${path.join(".").replace(/\.(\d+)/g, "[$1]")}`] }
          : {}),
      }),
    ),
    ...paths
      .filter((path) => path[0] === "metrics")
      .map((path): Mutation => {
        const count = String(path[1]);

        return count === "input_tokens" || count === "output_tokens"
          ? { ...omit(path), unsupported: [own] }
          : omit(path);
      }),
    // The boundary row writes the trigger and both token counts, so a compaction short of one has no row, whole;
    // one without its summary writes no summary row, so a retained summary entry goes by its path.
    ...paths
      .filter((path) => path[0] === "compaction")
      .map((path): Mutation => {
        if (path[1] !== "summary") return { ...omit(path), unsupported: [own] };

        const summaryEntry = (recordBehind(step)?.entries.length ?? 0) > 1;

        return summaryEntry
          ? {
              ...omit(path),
              unsupported: [
                `${own}.extensions["${VERBATIM_EXTENSION_NAMESPACE}"].record.entries[1]`,
              ],
            }
          : omit(path);
      }),
    ...paths.filter((path) => path[0] === "actions" && path[2] === "errored").map(omit),
    ...paths.filter((path) => path.length === 1 && TIMED.has(String(path[0]))).map(omit),
    ...paths.filter((path) => path[0] === "actions" && path[2] === "end_time").map(omit),
  ];
}

// A text part appended to a step. A rendered attachment's record keeps its fragments' layout, which a part past it
// does not fill: the content goes whole and the layout with it, the row writing unrendered. A notice's text is its
// row's one string, so a second part has no place: the content goes whole and the row keeps its own string, which
// reads back as the step's one text as before the edit.
function appendedText(step: Step, at: number, index: number): Mutation {
  const own = at === 0 ? `steps[${index}]` : `trajectories[${at}].steps[${index}]`;
  const recordAt = `${own}.extensions["${VERBATIM_EXTENSION_NAMESPACE}"].record`;
  const row = recordBehind(step)?.entries[0]?.row as
    | { type?: unknown; rendered?: unknown; subtype?: unknown }
    | undefined;
  const laidOut =
    step.source === "system" && row?.type === "attachment" && Array.isArray(row.rendered);
  const notice =
    step.source === "system" && row?.type === "system" && row.subtype !== "compact_boundary";
  const refused = laidOut ? [`${own}.content`, `${recordAt}.entries[0].row.rendered`] : [];

  return {
    name: `trajectory ${at + 1} step ${index + 1}: append a text part`,
    apply: (document) =>
      withStep(document, at, index, (target) => ({
        ...target,
        content: [...(target.content ?? []), { type: "text", text: "Appended." }],
      })),
    ...(laidOut ? { unsupported: refused } : {}),
    ...(notice
      ? {
          unsupported: [`${own}.content`],
          expected: (mutated, original) =>
            withStep(mutated, at, index, (target) => ({
              ...target,
              content: original.trajectory.trajectories[at]?.steps[index]?.content,
            })),
        }
      : {}),
  };
}

function structuralMutations(step: Step, at: number, index: number): Mutation[] {
  const where = `trajectory ${at + 1} step ${index + 1}`;
  const content = step.content ?? [];
  const mutations: Mutation[] = [];
  const edit = (name: string, change: (target: Step) => Step): void => {
    mutations.push({
      name: `${where}: ${name}`,
      apply: (document) => withStep(document, at, index, change),
    });
  };
  const own = at === 0 ? `steps[${index}]` : `trajectories[${at}].steps[${index}]`;
  const recordAt = `${own}.extensions["${VERBATIM_EXTENSION_NAMESPACE}"].record`;
  if (step.compaction === undefined && (step.source !== "system" || content.length > 0)) {
    mutations.push(appendedText(step, at, index));
  }

  if (content.length > 1) {
    edit("remove the first part", (target) => ({
      ...target,
      content: (target.content ?? []).slice(1),
    }));
    edit("reorder the parts", (target) => ({
      ...target,
      content: [...(target.content ?? [])].reverse(),
    }));
  }

  if (step.compaction === undefined && content.length > 0 && step.source !== "agent") {
    // A flipped step maps to a row of another kind (a user row, or the harness's meta row), which its retained
    // record does not hold, so the record goes whole and the step writes fresh.
    mutations.push({
      name: `${where}: flip the source`,
      apply: (document) =>
        withStep(document, at, index, (target) => ({
          ...target,
          source: target.source === "user" ? "system" : "user",
        })),
      ...(recordBehind(step) === undefined ? {} : { unsupported: [recordAt] }),
    });
  }

  if (step.source === "agent" && content.some((part) => part.type === "text")) {
    // The new call is listed where its marker stands, since the reader gives the calls back in block order.
    edit("swap a text for a tool use at equal count", (target) => {
      const first = (target.content ?? []).findIndex((part) => part.type === "text");
      const swapped: readonly ContentPart[] = setInUnsafe(target.content ?? [], [first], {
        type: "action" as const,
        action_id: "toolu_swapped",
      });
      const added = { action_id: "toolu_swapped", name: "Bash", arguments: { command: "true" } };
      const byMarker = swapped.flatMap((part) =>
        part.type === "action"
          ? [
              part.action_id === added.action_id
                ? added
                : (target.actions ?? []).find((action) => action.action_id === part.action_id),
            ]
          : [],
      );

      return {
        ...target,
        content: swapped,
        actions: byMarker.filter((a) => a !== undefined),
        // A response with calls stopped to call tools (the end-state table), so its word follows the swap.
        ...(target.stop_reason === "completed" ? { stop_reason: "tools" } : {}),
      };
    });
  }

  return mutations;
}

// The sidechain's link to the call that spawned it: dropped, the parent step the reader derives from it goes too
// and the sidechain is written with no meta file; moved to another call, the parent step the document still
// names is another's; moved to a call the session does not make, both links go (headerRefusals says which).
function linkMutations(document: SessionDocument): Mutation[] {
  return document.trajectory.trajectories.flatMap((trajectory, at): Mutation[] => {
    if (trajectory.trajectory.parent_action_id === undefined) return [];

    const withLink = (
      target: SessionDocument,
      link: (fields: TrajectoryWithSteps["trajectory"]) => TrajectoryWithSteps["trajectory"],
    ): SessionDocument => updateIn(target, ["trajectory", "trajectories", at, "trajectory"], link);
    return [
      {
        name: `trajectory ${at + 1}: omit parent_action_id`,
        apply: (target) => withLink(target, (link) => omit(link, ["parent_action_id"])),
      },
      {
        name: `trajectory ${at + 1}: set parent_action_id to ${OTHER_CALL}`,
        apply: (target) =>
          withLink(target, (fields) => ({ ...fields, parent_action_id: OTHER_CALL })),
      },
      {
        name: `trajectory ${at + 1}: set parent_action_id to a call the session does not make`,
        apply: (target) =>
          withLink(target, (fields) => ({ ...fields, parent_action_id: "toolu_nobody" })),
      },
      {
        name: `trajectory ${at + 1}: set parent_reason to another reason`,
        apply: (target) => withLink(target, (fields) => ({ ...fields, parent_reason: "other" })),
        unsupported: [`trajectories[${at}].parent_reason`],
      },
      {
        name: `trajectory ${at + 1}: omit parent_reason`,
        apply: (target) => withLink(target, (link) => omit(link, ["parent_reason"])),
      },
    ];
  });
}

// Each trajectory's links as exposed: the parent action and the parent step; a reading gives the step where the
// given names none, derived from the step holding the call (GAPS "the store's own where the document names none").
export function linksOf(document: SessionDocument): (string | number | undefined)[][] {
  return document.trajectory.trajectories.map(({ trajectory }) => [
    trajectory.parent_action_id,
    trajectory.parent_step_id,
  ]);
}

export function linksWithOwn(
  given: (string | number | undefined)[][],
  back: (string | number | undefined)[][],
): (string | number | undefined)[][] {
  return given.map((link, k) => [link[0], link[1] ?? back[k]?.[1]]);
}

// The header fields the rows carry as given, in the order HEADER_FIELDS in atif-fields.test.ts keys them: the
// trajectory's start (its first step's) and the agent's model name (the last response's), each read back from the
// rows where the given names none.
export function carriedHeaderOf(document: SessionDocument): (string | undefined)[][] {
  return document.trajectory.trajectories.map(({ trajectory }) => [
    trajectory.start_time,
    trajectory.agent.model?.name,
  ]);
}

export function carriedHeaderWithOwn(
  given: (string | undefined)[][],
  back: (string | undefined)[][],
): (string | undefined)[][] {
  return given.map((header, k) => header.map((value, index) => value ?? back[k]?.[index]));
}

function drop(step: Step, key: "start_time" | "end_time"): Step {
  return omit(step, [key]);
}

// The step's start moved while the next step's is dropped, and both dropped: the next step reads back from the
// time the row before it was given.
function pairMutations(at: number, index: number): Mutation[] {
  const where = `trajectory ${at + 1} step ${index + 1}`;

  return [
    {
      name: `${where}: set start_time and omit the next step's start_time`,
      apply: (document) =>
        withSteps(document, at, (steps) =>
          steps.map((item, i) => {
            if (i === index) return { ...item, start_time: changed(item.start_time) as string };

            return i === index + 1 ? drop(item, "start_time") : item;
          }),
        ),
    },
    {
      name: `${where}: omit start_time on this step and the next`,
      apply: (document) =>
        withSteps(document, at, (steps) =>
          steps.map((item, i) =>
            i === index || i === index + 1 ? drop(item, "start_time") : item,
          ),
        ),
    },
  ];
}

// A response's start moved with its end, an action's end, and the next step's start dropped: the result sits at
// the moved start, the response ends there, and the next step follows from the row that reads back last.
function specimenMutation(at: number, index: number, answered: number): Mutation {
  return {
    name: `trajectory ${at + 1} step ${index + 1}: set start_time, omit end_time, an action's end_time, and the next step's start_time`,
    apply: (document) =>
      withSteps(document, at, (steps) =>
        steps.map((item, i) => {
          if (i === index + 1) return drop(item, "start_time");
          if (i !== index) return item;

          return {
            ...drop(item, "end_time"),
            start_time: changed(item.start_time) as string,
            actions: updateInUnsafe(item.actions ?? [], [answered], (action: Action) =>
              omit(action, ["end_time"]),
            ),
          };
        }),
      ),
  };
}

// A response's start dropped with its parts reordered; its start and end dropped; the specimen where its start
// moves while its end, an action's end, and the next start drop.
function responseMutations(step: Step, at: number, index: number, chainable: boolean): Mutation[] {
  const where = `trajectory ${at + 1} step ${index + 1}`;
  const mutations: Mutation[] = [];
  if ((step.content ?? []).length > 1 && step.start_time !== undefined) {
    mutations.push({
      name: `${where}: omit start_time and reorder the parts`,
      apply: (document) =>
        withStep(document, at, index, (target) => ({
          ...drop(target, "start_time"),
          content: [...(target.content ?? [])].reverse(),
        })),
    });
  }

  const answered = (step.actions ?? []).findIndex((action) => action.output !== undefined);
  if (answered !== -1 && chainable) mutations.push(specimenMutation(at, index, answered));
  if (step.start_time !== undefined && step.end_time !== undefined) {
    mutations.push({
      name: `${where}: omit start_time and end_time`,
      apply: (document) =>
        withStep(document, at, index, (target) => drop(drop(target, "start_time"), "end_time")),
    });
  }

  return mutations;
}

// Two edits at once, where the second reads the first's effect: a start moved on one step and dropped on the
// next; two consecutive starts dropped; and, on a response, a start dropped with the parts reordered, both times
// dropped, or the start moved while the end, an action's end, and the next start drop.
function combinedMutations(trajectory: TrajectoryWithSteps, at: number): Mutation[] {
  return trajectory.steps.flatMap((step, index) => {
    const next = trajectory.steps[index + 1];
    const chainable = step.start_time !== undefined && next?.start_time !== undefined;

    return [
      ...(chainable ? pairMutations(at, index) : []),
      ...(step.source === "agent" ? responseMutations(step, at, index, chainable) : []),
    ];
  });
}

// Removing a step: one that spawned the sidechain leaves the sidechain naming a call the session no longer has,
// one before it moves the step the sidechain hangs on (headerRefusals says which), and the first moves the
// trajectory's start.
function removalMutations(trajectory: TrajectoryWithSteps, at: number): Mutation[] {
  const mutations: Mutation[] = [];
  trajectory.steps.forEach((_step, index) => {
    mutations.push({
      name: `trajectory ${at + 1}: remove step ${index + 1}`,
      apply: (document) => withSteps(document, at, (steps) => steps.filter((_s, i) => i !== index)),
    });
    if (index === 0) return;

    mutations.push({
      name: `trajectory ${at + 1}: remove the first ${index} steps`,
      apply: (document) => withSteps(document, at, (steps) => steps.slice(index)),
    });
  });

  return mutations;
}

// A recorded response row stands for a block by identity: a call by its id, another block by its kind and rank.
// A row whose block is gone is a new row to the writer, so a boundary that preserved it no longer does; the
// expected conversation applies the same rule to the mutated document's records before composing it.
function identityOf(block: { type?: unknown; id?: unknown }, ranks: Map<string, number>): string {
  const type = String(block.type);
  if (type === "tool_use" && typeof block.id === "string") return `call:${block.id}`;

  const rank = ranks.get(type) ?? 0;
  ranks.set(type, rank + 1);

  return `${type}#${rank}`;
}

function recordBehind(item: Step | Action): RecordLike | undefined {
  return item.extensions?.[VERBATIM_EXTENSION_NAMESPACE]?.record as RecordLike | undefined;
}

// The identities of a step's blocks as the writer sees them: its parts in order, a tool_use for every call no part
// names after them (markedContent).
function liveIdentities(step: Step): string[] {
  const blocks = markedContent(step).map((part) =>
    part.type === "action"
      ? { type: "tool_use", id: part.action_id }
      : { type: part.type === "reasoning" ? "thinking" : part.type },
  );
  const ranks = new Map<string, number>();

  return blocks.map((block) => identityOf(block, ranks));
}

// The identities of the recorded rows' blocks, in block order.
function recordedIdentities(record: RecordLike): string[] {
  const ranks = new Map<string, number>();

  return [...record.entries]
    .sort((a, b) => (a.row.apiBlockIndex ?? 0) - (b.row.apiBlockIndex ?? 0))
    .map((entry) => {
      const [block] = Array.isArray(entry.row.message?.content)
        ? (entry.row.message.content as Json[])
        : [];

      return block === undefined ? "" : identityOf(block, ranks);
    });
}

function restoredAsRecorded(step: Step, record: RecordLike): boolean {
  const live = liveIdentities(step);
  const recorded = recordedIdentities(record);

  return live.length === recorded.length && live.every((identity, at) => identity === recorded[at]);
}

// Where a result's row sits in the file: its recorded line, or, where the writer adds it, the last line the step's
// rows and recorded results reach (after a recorded result at that line only by call order), past everything
// where the step has no recorded row at all.
function resultLine(step: Step, action: Action): number {
  const own = recordBehind(action)?.entries.map((entry) => entry.line) ?? [];
  if (own.length > 0) return Math.max(...own);

  const lines = [
    ...(recordBehind(step)?.entries.map((entry) => entry.line) ?? []),
    ...(step.actions ?? []).flatMap(
      (other) => recordBehind(other)?.entries.map((entry) => entry.line) ?? [],
    ),
  ];

  return lines.length === 0 ? Infinity : Math.max(...lines);
}

// Whether a response row of the step's own stands last in the file and carries the step's end: with no result,
// when the response has more than one block (a call no part names is one, markedContent); with results, when the
// record restores in place and its last row sits past every result's.
function endCarried(step: Step): boolean {
  const answered = (step.actions ?? []).filter((action) => action.output !== undefined);
  if (answered.length === 0) return markedContent(step).length > 1;

  const record = recordBehind(step);
  if (record === undefined || !restoredAsRecorded(step, record)) return false;

  return (
    Math.max(...record.entries.map((entry) => entry.line)) >
    Math.max(...answered.map((action) => resultLine(step, action)))
  );
}

// The end the reader gives a response whose rows carry none of their own: its start, or the time of the result
// standing last in the file, each result without an end taking the one before it, or the start.
function readBackEnd(step: Step): string | undefined {
  const answered = (step.actions ?? []).filter((action) => action.output !== undefined);
  if (answered.length === 0) return step.start_time;

  let last = step.start_time;
  const timed = answered.map((action, sequence) => {
    last = action.end_time ?? last;

    return { line: resultLine(step, action), sequence, time: last };
  });

  return timed.toSorted((a, b) => a.line - b.line || a.sequence - b.sequence).at(-1)?.time;
}

// The paths the walk refuses on a response by what its rows would give back: the calls listed in another order
// than their markers, a call no part names standing after the content (the calls with their markers, or the step
// whole when nothing else is left); a false error flag on an answered call; an end no row of its own carries,
// where it differs from the end the rows give.
function responseRefusals(step: Step, own: string): string[] {
  const parts = step.content ?? [];
  const actions = step.actions ?? [];
  const markers = parts.flatMap((part, index) =>
    part.type === "action" && actions.some((action) => action.action_id === part.action_id)
      ? [{ index, id: part.action_id }]
      : [],
  );
  if (
    !isDeepStrictEqual(
      actions.map((action) => action.action_id),
      [
        ...markers.map((marker) => marker.id),
        ...appendedMarkers(step).map((part) => part.action_id),
      ],
    )
  ) {
    const left = parts.filter((part) => part.type !== "action").length;

    return left === 0
      ? [own]
      : [`${own}.actions`, ...markers.map((marker) => `${own}.content[${marker.index}]`)];
  }

  const flags = actions.flatMap((action, k) =>
    action.output !== undefined && action.errored === false ? [`${own}.actions[${k}].errored`] : [],
  );
  const end =
    step.end_time !== undefined && !endCarried(step) && readBackEnd(step) !== step.end_time
      ? [`${own}.end_time`]
      : [];

  return [...flags, ...end];
}

export function isUnderAny(path: string, roots: readonly string[]): boolean {
  return roots.some(
    (root) => path === root || path.startsWith(`${root}.`) || path.startsWith(`${root}[`),
  );
}

// The retained record of a call that writes no result row: no output, or an output `refused` names whole or every
// part of; an output given empty is a row of its own.
function unwrittenRecords(step: Step, own: string, refused: readonly string[]): string[] {
  return (step.actions ?? []).flatMap((action, k) => {
    const call = `${own}.actions[${k}]`;
    const { output } = action;
    const gone =
      output === undefined ||
      isUnderAny(`${call}.output`, refused) ||
      (output.length > 0 &&
        output.every((_part, i) => isUnderAny(`${call}.output[${i}]`, refused)));

    return recordBehind(action) !== undefined && gone
      ? [`${call}.extensions["${VERBATIM_EXTENSION_NAMESPACE}"].record`]
      : [];
  });
}

// The mark a text part carries, where its payload is in the reader's shape.
function markOf(part: ContentPart): string | undefined {
  const payload = part.extensions?.[VERBATIM_EXTENSION_NAMESPACE] as
    | { injected?: { kind?: unknown } }
    | undefined;

  return typeof payload?.injected?.kind === "string" ? payload.injected.kind : undefined;
}

// The mark a step's row gives its texts back: a person's or the model's none; the harness's its attachment's kind
// where its record restores an attachment row, its summary's where a text is marked so, else meta. A text marked
// otherwise loses the mark by its path, as does every marked text in a tool output.
function markRefusals(step: Step, own: string, refused: readonly string[]): string[] {
  const recordAt = `${own}.extensions["${VERBATIM_EXTENSION_NAMESPACE}"].record`;
  const record = isUnderAny(recordAt, refused) ? undefined : recordBehind(step);
  const row = record?.entries[0]?.row as
    | { type?: unknown; attachment?: { type?: unknown } }
    | undefined;
  const parts = step.content ?? [];
  const first = parts.flatMap((part) => (part.type === "text" ? [markOf(part)] : [])).find(Boolean);
  const rowKind = first === "compact_summary" ? "compact_summary" : "meta";
  // An attachment row is restored unless the first mark says the step is a summary or the harness's own text.
  const attached = row?.type === "attachment" && first !== "compact_summary" && first !== "meta";
  const systemKind = attached ? String(row?.attachment?.type) : rowKind;
  const carried = step.source === "system" ? systemKind : undefined;
  const marks = (list: readonly ContentPart[], at: string, kind: string | undefined) =>
    list.flatMap((part, index) => {
      const mark = part.type === "text" ? markOf(part) : undefined;

      return mark !== undefined && mark !== kind
        ? [`${at}[${index}].extensions["${VERBATIM_EXTENSION_NAMESPACE}"].injected`]
        : [];
    });

  return [
    ...marks(parts, `${own}.content`, carried),
    ...(step.actions ?? []).flatMap((action, k) =>
      marks(action.output ?? [], `${own}.actions[${k}].output`, undefined),
    ),
  ];
}

// The step rules over every step of the document, none under a path `refused` already names, nor under one the
// response rules name.
function stepRefusals(document: SessionDocument, refused: readonly string[]): string[] {
  return document.trajectory.trajectories.flatMap((entry, k) =>
    entry.steps.flatMap((step, index) => {
      const own = k === 0 ? `steps[${index}]` : `trajectories[${k}].steps[${index}]`;
      const response =
        step.source === "agent"
          ? responseRefusals(step, own).filter((path) => !isUnderAny(path, refused))
          : [];
      const named = [...refused, ...response];
      const records = unwrittenRecords(step, own, named).filter((path) => !isUnderAny(path, named));
      const marks = markRefusals(step, own, refused).filter((path) => !isUnderAny(path, named));

      return [...response, ...records, ...marks];
    }),
  );
}

// The header fields the reader derives, judged on the document the drops leave: a trajectory's start against its
// first step's, its agent's model against the last response's (its own, else the trajectory's, else the
// session's), a sidechain's parent action against the calls the session makes and its parent step against the
// step holding that call; each refused by its path where the document says otherwise.
function headerRefusals(document: SessionDocument): string[] {
  const [main] = document.trajectory.trajectories;
  const holders = new Map<string, number>();
  for (const [index, step] of (main?.steps ?? []).entries()) {
    for (const action of step.actions ?? []) holders.set(action.action_id, index + 1);
  }
  const session = main?.trajectory.agent.model?.name;

  return document.trajectory.trajectories.flatMap((entry, k) => {
    const at = k === 0 ? "" : `trajectories[${k}].`;
    const header = entry.trajectory;
    const first = entry.steps[0]?.start_time;
    const start =
      header.start_time !== undefined && first !== undefined && first !== header.start_time
        ? [`${at}start_time`]
        : [];
    const last = entry.steps.findLast((step) => step.source === "agent");
    const back =
      last === undefined ? undefined : (last.model?.name ?? header.agent.model?.name ?? session);
    const model =
      header.agent.model?.name !== undefined && header.agent.model.name !== back
        ? [`${at}agent.model`]
        : [];

    return [...start, ...model, ...(k === 0 ? [] : linkRefusals(header, at, holders))];
  });
}

// A sidechain's links against the calls the session makes: a parent action no step holds, and a parent step
// other than the one holding the call.
function linkRefusals(
  header: TrajectoryWithSteps["trajectory"],
  at: string,
  holders: ReadonlyMap<string, number>,
): string[] {
  const call = header.parent_action_id;
  const held = call === undefined ? undefined : holders.get(call);
  const record = header.extensions?.[VERBATIM_EXTENSION_NAMESPACE]?.record as
    | { meta?: { toolUseId?: unknown } }
    | undefined;
  const metaCall = record?.meta?.toolUseId;

  const meta = `${at}extensions["${VERBATIM_EXTENSION_NAMESPACE}"].record.meta`;

  return [
    ...(call !== undefined && held === undefined ? [`${at}parent_action_id`] : []),
    ...(header.parent_step_id !== undefined && held !== header.parent_step_id
      ? [`${at}parent_step_id`]
      : []),
    // With no call standing the sidechain writes no meta file, so a retained meta naming a call goes, while an
    // unlinked one (naming none) stands; with a call standing, a meta naming another call, or none, goes whole.
    ...(held === undefined && metaCall !== undefined ? [meta] : []),
    ...(held !== undefined && metaCall !== call ? [meta] : []),
  ];
}

// The paths the walk's rules refuse on a mutated document beside the paths the mutation states: the response
// rules and the session records on the document as given, then the derived header rules on what those drops
// leave, and last the session record's derived fields on what every drop leaves.
export function ruleRefusals(document: SessionDocument, stated: readonly string[]): string[] {
  const steps = stepRefusals(document, stated);
  const sessions = sessionFieldPaths(document.trajectory);
  const reduced = {
    ...document,
    trajectory: withoutFields(document.trajectory, [...stated, ...steps, ...sessions]),
  };
  const headers = headerRefusals(reduced);
  const left = withoutFields(reduced.trajectory, headers);
  const derived = left.sessions.flatMap((record, index) =>
    sessionMismatches(
      record,
      derivedSessionOf(left, index),
      givenSessionIndex(document.trajectory, record),
    ),
  );

  return [...new Set([...stated, ...steps, ...sessions, ...headers, ...derived])];
}

// The paths as the shared fold lifts them: a record every child of which is named goes whole in their place.
export function foldedPaths(trajectory: AtifTrajectory, paths: readonly string[]): string[] {
  const fields = paths.map((path) => ({ path, why: "" }));

  return [...new Set(foldEmptied(trajectory, fields).map((field) => field.path))];
}

/** What the reader exposed, as it is, the store's records set aside. */
export function exposedOf(document: SessionDocument): Step[][] {
  return document.trajectory.trajectories.map((trajectory) =>
    withoutNamespace([...trajectory.steps], ["steps"]),
  );
}

// The store's own additions a reading makes where the given names none, by the record they sit in (GAPS "the
// store's own where the document names none"): a step's start, end, model, and metrics, a usage's response id, an
// answered call's end, and a marker after the content for each call no part names (markedStep, the rule).
// The expectation is the given with those taken from the reading, and nothing else.
export function withOwn(given: Step, back: Step | undefined): Step {
  if (back === undefined) return given;

  const filled = Object.fromEntries(
    (["start_time", "end_time", "model", "metrics"] as const).flatMap((key) =>
      given[key] === undefined && back[key] !== undefined ? [[key, back[key]]] : [],
    ),
  );
  const metrics =
    given.metrics !== undefined &&
    given.metrics.response_id === undefined &&
    back.metrics?.response_id !== undefined
      ? { metrics: { ...given.metrics, response_id: back.metrics.response_id } }
      : {};
  const actions = given.actions?.map((action) => {
    const read = back.actions?.find((candidate) => candidate.action_id === action.action_id);

    return action.output !== undefined &&
      action.end_time === undefined &&
      read?.end_time !== undefined
      ? { ...action, end_time: read.end_time }
      : action;
  });

  return {
    ...markedStep(given),
    ...filled,
    ...metrics,
    ...(actions === undefined ? {} : { actions }),
  } as Step;
}

function withLiveRecords(step: Step): Step {
  const record = recordBehind(step);
  if (step.source !== "agent" || record === undefined) return step;

  const live = new Set(liveIdentities(step));
  const recordedRanks = new Map<string, number>();
  const entries = [...record.entries]
    .sort((a, b) => (a.row.apiBlockIndex ?? 0) - (b.row.apiBlockIndex ?? 0))
    .map((entry) => {
      const [block] = Array.isArray(entry.row.message?.content)
        ? (entry.row.message.content as Json[])
        : [];
      const identity = block === undefined ? "" : identityOf(block, recordedRanks);

      return live.has(identity)
        ? entry
        : { ...entry, row: { ...entry.row, uuid: `gone-${String(entry.row.uuid)}` } };
    });

  return {
    ...step,
    extensions: {
      [VERBATIM_EXTENSION_NAMESPACE]: { record: { ...record, entries } as unknown as Json },
    },
  } as Step;
}

export function conversationOf(document: SessionDocument, live = false): unknown {
  const [main] = document.trajectory.trajectories;
  if (main === undefined) throw new Error("no main trajectory");

  const steps = live ? main.steps.map(withLiveRecords) : main.steps;
  const [, ...others] = document.trajectory.trajectories;
  const edited: SessionDocument = {
    ...document,
    trajectory: { ...document.trajectory, trajectories: [{ ...main, steps }, ...others] },
  };

  return composeMessages(admittedMain(edited), "system-turns", "all").messages;
}

// The positions of the trajectories `document` differs from `base` in.
function changedTrajectories(document: SessionDocument, base: SessionDocument): number[] {
  return document.trajectory.trajectories.flatMap((trajectory, at) =>
    isDeepStrictEqual(trajectory, base.trajectory.trajectories[at]) ? [] : [at],
  );
}

// A sidechain derived from the fixture's, with the two-call response's rows laid out by `layout`; the derived home
// is read into memory and removed at once.
async function derivedDocument(
  layout: (response: TwoCallResponse) => readonly SideRow[],
): Promise<SessionDocument> {
  const rows = await rowsOf<SideRow>(FULL_SIDECHAIN);
  const at = rows.findIndex((row) => row.message?.id === "msg_102");
  const [first, second, firstResult, secondResult] = rows.slice(at, at + 4);
  if (
    first === undefined ||
    second === undefined ||
    firstResult === undefined ||
    secondResult === undefined
  ) {
    throw new Error("no two-call response with its results");
  }

  const file = chained(
    layout({
      before: rows.slice(0, at),
      calls: [first, second],
      results: [firstResult, secondResult],
      after: rows.slice(at + 4),
    }),
  );
  return withScratch(async (home) =>
    readSession(await fullHomeWith(home, "sidechain", file as unknown as StoreRow[])),
  );
}

// A text row of the response built from a call row, under the call's uuid unless another is given; the measured
// input stream time is a call's alone.
function textRow(
  call: SideRow,
  apiBlockIndex: number,
  timestamp: string,
  uuid = call.uuid,
): SideRow {
  const row = omit(call, ["toolInputStreamMs"]);

  return {
    ...row,
    uuid,
    message: { ...call.message, content: [{ type: "text", text: "Counting." }] },
    apiBlockIndex,
    timestamp,
  };
}

// A record edited at `keys` under the step, the first action of the step, the trajectory's header, or its agent.
export function withAt(
  document: SessionDocument,
  shape: AtifShape,
  index: number,
  keys: readonly string[],
  value: unknown,
): SessionDocument {
  if (shape === "step") {
    return withStep(document, 0, index, (step) => setInUnsafe(step, keys, value) as Step);
  }

  if (shape === "action") {
    return withStep(
      document,
      0,
      index,
      (step) => setInUnsafe(step, ["actions", 0, ...keys], value) as Step,
    );
  }

  const [main, ...rest] = document.trajectory.trajectories;
  if (main === undefined) throw new Error("no main trajectory");

  const header =
    shape === "agent"
      ? { ...main.trajectory, agent: setInUnsafe(main.trajectory.agent, keys, value) }
      : setInUnsafe(main.trajectory, keys, value);

  return {
    ...document,
    trajectory: {
      ...document.trajectory,
      trajectories: [{ ...main, trajectory: header as TrajectoryWithSteps["trajectory"] }, ...rest],
    },
  };
}

// The record at `shape` and `index` of the document's main trajectory, as `withAt` edits it.
function recordAt(document: SessionDocument, shape: AtifShape, index: number): unknown {
  const [main] = document.trajectory.trajectories;
  if (main === undefined) throw new Error("no main trajectory");

  if (shape === "step") return main.steps[index];
  if (shape === "action") return main.steps[index]?.actions?.[0];

  return shape === "agent" ? main.trajectory.agent : main.trajectory;
}

// A field added alone at `keys`: an extensions map merges with the record's own, so the record keeps verbatim's
// namespace and what it was read from.
export function withAdded(
  document: SessionDocument,
  shape: AtifShape,
  index: number,
  keys: readonly string[],
  value: unknown,
): SessionDocument {
  if (keys.at(-1) !== "extensions") return withAt(document, shape, index, keys, value);

  const holder = getInUnsafe(recordAt(document, shape, index), keys) as
    | Record<string, unknown>
    | undefined;

  return withAt(document, shape, index, keys, { ...holder, ...(value as Record<string, unknown>) });
}

// The paths an added environment is refused at: every key no row carries, and every snapshot field whose
// value is not the one the fixture's environment attachment reads as.
function environmentRefusals(
  given: Record<string, unknown>,
  read: Record<string, unknown>,
): string[] {
  const derived = ["os", "os_version", "shell"];

  return Object.keys(given).flatMap((key) => {
    if (key === "cwd") return [];
    if (!derived.includes(key)) return [`environments[0].${key}`];

    return given[key] === read[key] ? [] : [`environments[0].${key}`];
  });
}

// A derived header field is refused only with a value other than the file derives from the steps.
function derivedRefusal(
  document: SessionDocument,
  keys: readonly string[],
  value: unknown,
  leaf: string,
): string[] {
  const [main] = document.trajectory.trajectories;
  const derived = derivedOf(document.trajectory, main?.trajectory_id ?? "") as unknown as Record<
    string,
    unknown
  >;

  return isDeepStrictEqual(value, derived[String(keys.at(-1))]) ? [] : [leaf];
}

/** One schema path added at `leaf` with `value`: the paths the writer must refuse, by the path's class. */
function schemaRefusals(
  document: SessionDocument,
  path: string,
  keys: readonly string[],
  value: JsonValue,
  leaf: string,
): string[] {
  const kind = ATIF_FIELDS[path];
  if (kind === "derived") return derivedRefusal(document, keys, value, leaf);
  if (kind === "refused" && keys.at(-1) === "extensions") {
    return Object.keys(value as object).map((namespace) => `${leaf}[${JSON.stringify(namespace)}]`);
  }
  if (kind === "refused") return [leaf];
  if (path === "trajectory.environments") {
    const [main] = document.trajectory.trajectories;
    const readEnvironment = (main?.trajectory.environments?.[0] ?? {}) as Record<string, unknown>;

    return environmentRefusals(
      ((value as unknown[])[0] ?? {}) as Record<string, unknown>,
      readEnvironment,
    );
  }

  return path === "agent.system_instructions" || path === "agent.tools" ? [leaf] : [];
}

// The harness's step whose row is a user row marked meta: a person's row in all but its source.
function metaStepOf(main: TrajectoryWithSteps): number {
  return main.steps.findIndex(
    (step) =>
      step.source === "system" &&
      step.compaction === undefined &&
      recordBehind(step)?.entries[0]?.row.type === "user",
  );
}

// On a person's or the harness's step, a response row's fields go whole by their key, a compaction goes whole on a
// person's step, and the harness's step becomes a boundary short of its counts, so the step goes whole; every
// other path refuses as it does on a response.
function turnStepRefusals(
  document: SessionDocument,
  step: Step,
  path: string,
  keys: readonly string[],
  value: JsonValue,
  where: string,
): string[] {
  const key = String(keys[0]);
  if (RESPONSE_KEYS.has(key)) return [`${where}.${key}`];
  if (key === "compaction") return step.source === "user" ? [`${where}.compaction`] : [where];

  return schemaRefusals(document, path, keys, value, [where, ...keys].join("."));
}

// Every refused path of the schema added alone, with a value of its shape, where the store would carry a field
// of its kind: on the last agent step, its first action, the main trajectory, and its agent; every own path
// added alone survives; the three header fields a row of the store answers for refuse when they say otherwise.
// Each step path goes on a user step and on the harness's meta step too, where a response's fields have no row.
function schemaMutations(document: SessionDocument): Mutation[] {
  const [main] = document.trajectory.trajectories;
  if (main === undefined) throw new Error("no main trajectory");

  const agent = main.steps.findLastIndex((step) => step.source === "agent");
  const acting = main.steps.findIndex((step) => (step.actions?.length ?? 0) > 0);
  const compacting = main.steps.findIndex((step) => step.compaction !== undefined);
  const turns = [main.steps.findIndex((step) => step.source === "user"), metaStepOf(main)];
  if (turns.includes(-1)) throw new Error("the fixture has no user step or no meta step");

  return atifPaths().flatMap(({ path, shape, keys, node, from }) => {
    const kind = ATIF_FIELDS[path];
    const value = shaped(node, from) as JsonValue;
    const onCompaction = shape === "step" && keys[0] === "compaction";
    const stepIndex = onCompaction ? compacting : agent;
    const index = shape === "action" ? acting : stepIndex;
    const where = shape === "step" || shape === "action" ? `steps[${index}]` : "";
    const sites: Record<AtifShape, string> = {
      step: where,
      action: `${where}.actions[0]`,
      trajectory: "",
      agent: "agent",
    };
    const leaf = [sites[shape], ...keys].filter((part) => part !== "").join(".");
    const paths = schemaRefusals(document, path, keys, value, leaf);
    const onResponse: Mutation[] =
      kind === "carried"
        ? []
        : [
            {
              name: `add ${path} alone`,
              apply: (target) => withAdded(target, shape, index, keys, value),
              ...(paths.length === 0 ? {} : { unsupported: paths }),
            },
          ];
    const onTurns =
      shape === "step"
        ? turns.flatMap((turn) => turnSiteMutation(document, main, turn, path, keys, value))
        : [];

    return [...onResponse, ...onTurns];
  });
}

// The step path added alone on a person's or the harness's step: a field carried on a response is the
// differential's own ground there too, unless the row refuses it.
function turnSiteMutation(
  document: SessionDocument,
  main: TrajectoryWithSteps,
  turn: number,
  path: string,
  keys: readonly string[],
  value: JsonValue,
): Mutation[] {
  const step = main.steps[turn] as Step;
  const refused = turnStepRefusals(document, step, path, keys, value, `steps[${turn}]`);
  if (ATIF_FIELDS[path] === "carried" && refused.length === 0) return [];

  return [
    {
      name: `add ${path} alone on step ${turn + 1}, a ${step.source} step`,
      apply: (target) => withAdded(target, "step", turn, keys, value),
      ...(refused.length === 0 ? {} : { unsupported: refused }),
    },
  ];
}

// A field a response row alone holds (a model, a stop reason, usage, calls, an end: its one row carries the
// start), added to a user step and to a system step; a compaction added to a user step and to an agent step; each
// refused by its own path.
function kindMutations(document: SessionDocument): Mutation[] {
  const [main] = document.trajectory.trajectories;
  if (main === undefined) throw new Error("no main trajectory");

  const user = main.steps.findIndex((step) => step.source === "user");
  const system = main.steps.findIndex(
    (step) => step.source === "system" && step.compaction === undefined,
  );
  const agent = main.steps.findIndex((step) => step.source === "agent");
  const added = (index: number, key: string, value: unknown): Mutation => ({
    name: `add ${key} to step ${index + 1}, a ${main.steps[index]?.source} step`,
    apply: (target) => withAt(target, "step", index, [key], value),
    unsupported: [`steps[${index}].${key}`],
  });

  const [root] = document.trajectory.trajectories;
  const derived = derivedOf(document.trajectory, root?.trajectory_id ?? "");

  return [
    // A person's calls go with their markers; a marker naming no action goes alone.
    {
      name: `add actions and their marker to step ${user + 1}, a user step`,
      apply: (target) =>
        withAt(
          withAt(
            target,
            "step",
            user,
            ["actions"],
            [{ action_id: "toolu_added", name: "Bash", arguments: {} }],
          ),
          "step",
          user,
          ["content"],
          [...(main.steps[user]?.content ?? []), { type: "action", action_id: "toolu_added" }],
        ),
      unsupported: [
        `steps[${user}].actions`,
        `steps[${user}].content[${main.steps[user]?.content?.length ?? 0}]`,
      ],
    },
    {
      name: `add a marker naming no action to step ${agent + 1}`,
      apply: (target) =>
        withAt(
          target,
          "step",
          agent,
          ["content"],
          [...(main.steps[agent]?.content ?? []), { type: "action", action_id: "toolu_absent" }],
        ),
      unsupported: [`steps[${agent}].content[${main.steps[agent]?.content?.length ?? 0}]`],
    },
    // A response that would keep no block goes whole: a URL image alone, with no actions.
    {
      name: `leave step ${agent + 1} with a URL image alone`,
      apply: (target) =>
        withAt(
          withAt(
            target,
            "step",
            agent,
            ["content"],
            [
              {
                type: "image",
                source: { uri: "https://example.com/dot.png", media_type: "image/png" },
              },
            ],
          ),
          "step",
          agent,
          ["actions"],
          [],
        ),
      unsupported: [`steps[${agent}]`],
    },
    // A recorded response row writes its usage: metrics with nothing carried refuse the step whole; a zero cache
    // count is refused by path.
    {
      name: `give step ${agent + 1} metrics the row has no field for`,
      apply: (target) => withAt(target, "step", agent, ["metrics"], { cost_usd: 0.5 }),
      unsupported: [`steps[${agent}]`],
    },
    {
      name: `give step ${agent + 1} a zero cache read count`,
      apply: (target) =>
        withAt(target, "step", agent, ["metrics"], {
          ...main.steps[agent]?.metrics,
          cache_read_tokens: 0,
        }),
      unsupported: [`steps[${agent}].metrics.cache_read_tokens`],
    },
    // An agent model with nothing carried goes whole.
    {
      name: "give the agent a model with no name",
      apply: (target) => withAt(target, "agent", 0, ["model"], { provider: "example" }),
      unsupported: ["agent.model"],
    },
    // The file's derivation: equal passes, another value is refused.
    {
      name: "declare the status the file derives",
      apply: (target) => withAt(target, "trajectory", 0, ["status"], derived.status),
    },
    {
      name: "declare a status the file does not derive",
      apply: (target) =>
        withAt(
          target,
          "trajectory",
          0,
          ["status"],
          derived.status === "cancelled" ? "running" : "cancelled",
        ),
      unsupported: ["status"],
    },
    ...[user, system].flatMap((index) => [
      added(index, "model", { name: "example-model" }),
      added(index, "stop_reason", "completed"),
      added(index, "metrics", { input_tokens: 1, output_tokens: 1 }),
      added(index, "actions", [{ action_id: "toolu_added", name: "Bash", arguments: {} }]),
      added(index, "end_time", "2026-03-04T09:59:59.000Z"),
    ]),
    // A compaction refused whole has nothing named beneath it, keys and namespaces alike.
    ...[user, agent].map((index) =>
      added(index, "compaction", {
        trigger: "manual",
        tokens_before: 1,
        tokens_after: 1,
        boundary: "b",
        extensions: { [OTHER_NAMESPACE]: { x: 1 } },
      }),
    ),
    ...turnContentMutations(main, user),
    ...usageMutations(main),
  ];
}

// A person's step holds blocks like a response: a part the Messages API has no block for, an image named by a URL
// alone, a marker naming no action, and a part's modified fields are refused on it by their paths; a result's
// content holds no call, so a marker in it goes whole; an attachment given actions and a URL image refuses both
// at once, its rendered text untouched.
function turnContentMutations(main: TrajectoryWithSteps, user: number): Mutation[] {
  const acting = main.steps.findIndex((step) => (step.actions?.length ?? 0) > 0);
  const attachmentRow = (step: Step) => {
    const row = recordBehind(step)?.entries[0]?.row as
      | { type?: unknown; rendered?: unknown }
      | undefined;

    return step.source === "system" && row?.type === "attachment" ? row : undefined;
  };
  const attachment = main.steps.findIndex(
    (step) => (step.content?.length ?? 0) > 0 && attachmentRow(step) !== undefined,
  );
  const unrendered = main.steps.findIndex((step) => {
    const row = attachmentRow(step);

    return row !== undefined && !Array.isArray(row.rendered);
  });
  if (acting === -1 || attachment === -1 || unrendered === -1) {
    throw new Error("the fixture changed shape");
  }
  const addedCall = { action_id: "toolu_added", name: "Bash", arguments: {} };

  const content = main.steps[user]?.content ?? [];
  const next = `steps[${user}].content[${content.length}]`;
  const appended = (name: string, part: unknown): Mutation => ({
    name: `${name} to step ${user + 1}, a user step`,
    apply: (target) => withAt(target, "step", user, ["content"], [...content, part]),
    unsupported: [next],
  });
  const url = { uri: "https://example.com/dot.png", media_type: "image/png" };
  const call = main.steps[acting]?.actions?.[0];
  const output = call?.output ?? [];

  return [
    appended("add an audio part", {
      type: "audio",
      source: { uri: "https://example.com/a.wav", media_type: "audio/wav" },
    }),
    appended("add a URL image", { type: "image", source: url }),
    appended("add a marker naming no action", { type: "action", action_id: "toolu_absent" }),
    {
      name: `give the first part of step ${user + 1}, a user step, modified fields`,
      apply: (target) =>
        withAt(
          target,
          "step",
          user,
          ["content"],
          [{ ...content[0], modified_fields: { text: { redactions: [] } } }, ...content.slice(1)],
        ),
      unsupported: [`steps[${user}].content[0].modified_fields`],
    },
    {
      name: `put a marker in the result of step ${acting + 1}`,
      apply: (target) =>
        withAt(
          target,
          "action",
          acting,
          ["output"],
          [...output, { type: "action", action_id: call?.action_id }],
        ),
      unsupported: [`steps[${acting}].actions[0].output[${output.length}]`],
    },
    // An attachment's content refused whole, or part by part, says all there is about the markers in it: a person's
    // calls go by their own path, and the markers are not named again under a content that went.
    {
      name: `give step ${unrendered + 1}, an unrendered attachment, actions and their marker`,
      apply: (target) =>
        withAt(
          withAt(target, "step", unrendered, ["actions"], [addedCall]),
          "step",
          unrendered,
          ["content"],
          [{ type: "action", action_id: addedCall.action_id }],
        ),
      unsupported: [`steps[${unrendered}].actions`, `steps[${unrendered}].content`],
    },
    {
      name: `give step ${attachment + 1}, a rendered attachment, actions and their marker after its text`,
      apply: (target) =>
        withAt(
          withAt(target, "step", attachment, ["actions"], [addedCall]),
          "step",
          attachment,
          ["content"],
          [
            ...(main.steps[attachment]?.content ?? []),
            { type: "action", action_id: addedCall.action_id },
          ],
        ),
      unsupported: [
        `steps[${attachment}].actions`,
        `steps[${attachment}].content[${main.steps[attachment]?.content?.length ?? 0}]`,
      ],
    },
    {
      name: `give step ${attachment + 1}, an attachment, actions and a URL image`,
      apply: (target) =>
        withAt(
          withAt(
            target,
            "step",
            attachment,
            ["actions"],
            [{ action_id: "toolu_added", name: "Bash", arguments: {} }],
          ),
          "step",
          attachment,
          ["content"],
          [...(main.steps[attachment]?.content ?? []), { type: "image", source: url }],
        ),
      unsupported: [
        `steps[${attachment}].actions`,
        `steps[${attachment}].content[${main.steps[attachment]?.content?.length ?? 0}]`,
      ],
    },
  ];
}

// A usage the row cannot hold: cache counts the input does not cover go by their paths, the input standing; an
// empty metrics record on a recorded response leaves the row no counts, so the step goes whole; an empty model
// record goes whole.
function usageMutations(main: TrajectoryWithSteps): Mutation[] {
  const cached = main.steps.findIndex(
    (step) =>
      step.metrics?.cache_read_tokens !== undefined &&
      step.metrics.cache_write_tokens !== undefined,
  );
  const plain = main.steps.findIndex(
    (step) => step.source === "agent" && step.metrics?.cache_read_tokens === undefined,
  );
  if (cached === -1 || plain === -1) throw new Error("the fixture changed shape");

  const metrics =
    (index: number, value: unknown): Mutation["apply"] =>
    (target) =>
      withAt(target, "step", index, ["metrics"], value);

  return [
    {
      name: `lower input_tokens of step ${cached + 1} below its cache counts`,
      apply: metrics(cached, { ...main.steps[cached]?.metrics, input_tokens: 50 }),
      unsupported: [
        `steps[${cached}].metrics.cache_read_tokens`,
        `steps[${cached}].metrics.cache_write_tokens`,
      ],
    },
    {
      name: `give step ${plain + 1} a cache read count above its input`,
      apply: metrics(plain, {
        ...main.steps[plain]?.metrics,
        cache_read_tokens: (main.steps[plain]?.metrics?.input_tokens ?? 0) + 1,
      }),
      unsupported: [`steps[${plain}].metrics.cache_read_tokens`],
    },
    {
      name: `give step ${plain + 1} empty metrics`,
      apply: metrics(plain, {}),
      unsupported: [`steps[${plain}]`],
    },
    {
      name: `give step ${plain + 1} an empty model`,
      apply: (target) => withAt(target, "step", plain, ["model"], {}),
      unsupported: [`steps[${plain}].model`],
    },
    // A model names itself by its name: one carrying verbatim's namespace alone names none, and goes whole.
    {
      name: `give step ${plain + 1} a model with verbatim's namespace alone`,
      apply: (target) =>
        withAt(target, "step", plain, ["model"], {
          extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { kept: true } },
        }),
      unsupported: [`steps[${plain}].model`],
    },
  ];
}

// The part kinds the fixture has nowhere: a data part is the block it holds, written verbatim into a response or a
// result; a thinking block in a result's content reads back as a reasoning part, signature and all.
function partMutations(document: SessionDocument): Mutation[] {
  const [main] = document.trajectory.trajectories;
  if (main === undefined) throw new Error("no main trajectory");

  const agent = main.steps.findLastIndex((step) => step.source === "agent");
  const acting = main.steps.findIndex((step) => (step.actions?.length ?? 0) > 0);
  const data = {
    type: "data",
    data: { type: "server_tool_use", id: "srvtoolu_01", name: "web_search", input: { q: "notes" } },
  };
  const reasoning = { type: "reasoning", reasoning: { text: "Counted.", signature: "c2ln" } };
  const content = main.steps[agent]?.content ?? [];
  const output = main.steps[acting]?.actions?.[0]?.output ?? [];

  return [
    {
      name: `append a data part to the content of step ${agent + 1}`,
      apply: (target) => withAt(target, "step", agent, ["content"], [...content, data]),
    },
    {
      name: `append a reasoning part and a data part to the output of step ${acting + 1}`,
      apply: (target) => withAt(target, "action", acting, ["output"], [...output, reasoning, data]),
    },
  ];
}

// A media block carries its bytes from the document's blob, so an image named by a URL alone, or by a digest no
// blob of the document has, is refused whole, in a result or a person's content; one named by its digest, with
// the blob beside it, is carried.
function mediaMutations(document: SessionDocument): Mutation[] {
  const [main] = document.trajectory.trajectories;
  if (main === undefined) throw new Error("no main trajectory");

  const acting = main.steps.findIndex((step) => (step.actions?.length ?? 0) > 0);
  const user = main.steps.findIndex((step) => step.source === "user");
  const digest = sha256Urn(PIXEL);
  const byDigest = { digest, media_type: "image/png", size_bytes: PIXEL.byteLength };
  const media = (source: Record<string, unknown>): unknown => [{ type: "image", source }];
  const withBlob = (target: SessionDocument): SessionDocument => ({
    ...target,
    blobs: new Map([...target.blobs, [digest, PIXEL]]),
  });
  const content = main.steps[user]?.content ?? [];
  const inContent = (target: SessionDocument): SessionDocument =>
    withAt(target, "step", user, ["content"], [...content, { type: "image", source: byDigest }]);
  // An output whose one part goes is folded whole, leaving a call without an output, whose flag and end then
  // have no row.
  const call = main.steps[acting]?.actions?.[0];
  const outputGone = [
    `steps[${acting}].actions[0].output[0]`,
    ...(["errored", "end_time"] as const)
      .filter((key) => call?.[key] !== undefined)
      .map((key) => `steps[${acting}].actions[0].${key}`),
  ];

  return [
    {
      name: `image result by URL on step ${acting + 1}`,
      apply: (target) =>
        withAt(
          target,
          "action",
          acting,
          ["output"],
          media({ uri: "https://example.com/dot.png", media_type: "image/png" }),
        ),
      unsupported: outputGone,
    },
    {
      name: `image result by digest on step ${acting + 1}`,
      apply: (target) => withBlob(withAt(target, "action", acting, ["output"], media(byDigest))),
    },
    {
      name: `image result by a digest without its blob on step ${acting + 1}`,
      apply: (target) => withAt(target, "action", acting, ["output"], media(byDigest)),
      unsupported: outputGone,
    },
    {
      name: `image by digest in the content of step ${user + 1}, a user step`,
      apply: (target) => withBlob(inContent(target)),
    },
    {
      name: `image by a digest without its blob in the content of step ${user + 1}, a user step`,
      apply: inContent,
      unsupported: [`steps[${user}].content[${content.length}]`],
    },
  ];
}

// A compaction on the step that carries the environment attachment: its attachment record is no shape a
// compaction restores and goes, the writer emits boundary rows for it and no attachment, so the header's snapshot
// fields can no longer be answered and the step's text has no row; content on the compaction step itself has
// none either.
function boundaryMutations(document: SessionDocument): Mutation[] {
  const [main] = document.trajectory.trajectories;
  if (main === undefined) throw new Error("no main trajectory");

  const environment = main.steps.findIndex((step) =>
    (recordBehind(step)?.entries ?? []).some((entry) => {
      const attachment = (entry.row as { attachment?: { type?: string } }).attachment;

      return attachment?.type === "environment";
    }),
  );
  const compaction = main.steps.findIndex((step) => step.compaction !== undefined);
  if (environment === -1 || compaction === -1) throw new Error("the fixture changed shape");

  const snapshot = ["os", "os_version", "shell"].filter(
    (key) =>
      (main.trajectory.environments?.[0] as Record<string, unknown> | undefined)?.[key] !==
      undefined,
  );

  return [
    {
      name: `make step ${environment + 1}, the environment attachment, a compaction`,
      apply: (target) =>
        withStep(target, 0, environment, (step) => ({
          ...step,
          compaction: { trigger: "manual", tokens_before: 1, tokens_after: 1 },
        })),
      unsupported: [
        `steps[${environment}].extensions["${VERBATIM_EXTENSION_NAMESPACE}"].record`,
        `steps[${environment}].content`,
        ...snapshot.map((key) => `environments[0].${key}`),
      ],
    },
    {
      name: `give step ${compaction + 1}, the compaction, content`,
      apply: (target) =>
        withStep(target, 0, compaction, (step) => ({
          ...step,
          content: [{ type: "text", text: "Boundary note." }],
        })),
      unsupported: [`steps[${compaction}].content`],
    },
  ];
}

// An extension under another namespace on a step and a part of each source, an action, the trajectory, and its agent.
function namespaceMutations(document: SessionDocument): Mutation[] {
  const [main] = document.trajectory.trajectories;
  if (main === undefined) throw new Error("no main trajectory");

  const agent = main.steps.findIndex((step) => step.source === "agent");
  const user = main.steps.findIndex((step) => step.source === "user");
  const meta = metaStepOf(main);
  const acting = main.steps.findIndex((step) => (step.actions?.length ?? 0) > 0);
  const payload = { [OTHER_NAMESPACE]: { x: 1 } };
  const spelled = `extensions[${JSON.stringify(OTHER_NAMESPACE)}]`;
  const sites: readonly (readonly [AtifShape, number, readonly string[], string])[] = [
    ...[agent, user, meta].flatMap((index): (readonly [AtifShape, number, string[], string])[] => [
      ["step", index, ["extensions"], `steps[${index}].${spelled}`],
      ["step", index, ["content", "0", "extensions"], `steps[${index}].content[0].${spelled}`],
    ]),
    ["action", acting, ["extensions"], `steps[${acting}].actions[0].${spelled}`],
    ["trajectory", 0, ["extensions"], spelled],
    ["agent", 0, ["extensions"], `agent.${spelled}`],
  ];

  return sites.map(([shape, index, keys, path]) => ({
    name: `add ${path} alone, a ${main.steps[index]?.source ?? shape} record`,
    apply: (target) => withAdded(target, shape, index, keys, payload),
    unsupported: [path],
  }));
}

// The document's own records: no row holds an extension on the header, and the reader writes no extension record,
// so each is refused by its own root, whatever its namespace.
function documentMutations(document: SessionDocument): Mutation[] {
  const spelled = `meta.extensions[${JSON.stringify(OTHER_NAMESPACE)}]`;
  const next = `extensions[${document.trajectory.extensions.length}]`;
  const withRecord = (target: SessionDocument, namespace: string): SessionDocument => {
    const record: ExtensionRecord = { type: "extension", extension: { namespace, data: { x: 1 } } };

    return {
      ...target,
      trajectory: { ...target.trajectory, extensions: [...target.trajectory.extensions, record] },
    };
  };

  return [
    {
      name: `add ${spelled} alone`,
      apply: (target) => ({
        ...target,
        trajectory: {
          ...target.trajectory,
          meta: { ...target.trajectory.meta, extensions: { [OTHER_NAMESPACE]: { x: 1 } } },
        },
      }),
      unsupported: [spelled],
    },
    {
      name: `add ${next} under another namespace`,
      apply: (target) => withRecord(target, OTHER_NAMESPACE),
      unsupported: [next],
    },
    {
      name: `add ${next} under verbatim's namespace`,
      apply: (target) => withRecord(target, VERBATIM_EXTENSION_NAMESPACE),
      unsupported: [next],
    },
  ];
}

function withActions(document: SessionDocument, edit: (action: Action) => Action): SessionDocument {
  return updateIn(document, ["trajectory", "trajectories"], (trajectories) =>
    trajectories.map((trajectory) => ({
      ...trajectory,
      steps: trajectory.steps.map((step) =>
        step.actions === undefined ? step : { ...step, actions: step.actions.map(edit) },
      ),
    })),
  );
}

// The second call answered, ending after every recorded row.
function answeredSecond(action: Action): Action {
  if (action.action_id !== SECOND_CALL) return action;

  return { ...action, output: [{ type: "text", text: "2" }], end_time: "2026-03-04T09:00:09.700Z" };
}

// The second call with its result gone, and the time the result gave it with it.
function clearedSecond(action: Action): Action {
  if (action.action_id !== SECOND_CALL) return action;

  const rest = omit(action, ["output", "end_time"]);

  return rest;
}

// The fixture documents and the case table follow their builders, so the dependencies read top to bottom.
export const read = await readSession(FULL_SESSION);

// The second call turned into a text row after the first result, the second result gone: the response's last row
// follows a result in the file.
const interleaved = await derivedDocument(
  ({ before, calls: [first, second], results: [firstResult], after }) => [
    ...before,
    first,
    firstResult,
    textRow(second, 1, "2026-03-04T09:00:09.500Z"),
    ...after,
  ],
);

// The interleaved document changes the sidechain alone, so the combined family runs again on that trajectory only;
// the main trajectory's cases are the ones the fixture document runs.
const interleavedChanges = changedTrajectories(interleaved, read);
const interleavedMutations = interleaved.trajectory.trajectories.flatMap((trajectory, at) =>
  interleavedChanges.includes(at) ? combinedMutations(trajectory, at) : [],
);

// The sidechain cut after its two calls: two actions no result row answers.
const pending = await derivedDocument(({ before, calls }) => [...before, ...calls]);

// A text row between the two results, as the response's third block: a recorded result on each side of the
// response's last row.
const straddled = await derivedDocument(
  ({ before, calls, results: [firstResult, secondResult], after }) => [
    ...before,
    ...calls,
    firstResult,
    textRow(calls[1], 2, "2026-03-04T09:00:09.100Z", ADDED_ROW_UUID),
    secondResult,
    ...after,
  ],
);

// The header fields the rows carry, each set together with the rows it is read back from: the start with the
// first step's, the agent's model name with the last response's.
function headerMutations(document: SessionDocument): Mutation[] {
  const [main] = document.trajectory.trajectories;
  if (main === undefined) throw new Error("no main trajectory");

  const last = main.steps.findLastIndex((step) => step.source === "agent");
  const start = changed(main.steps[0]?.start_time) as string;

  return [
    {
      name: "set the trajectory's start_time and its first step's alike",
      apply: (target) =>
        withAt(
          withAt(target, "trajectory", 0, ["start_time"], start),
          "step",
          0,
          ["start_time"],
          start,
        ),
    },
    {
      name: "set agent.model.name and the last response's model alike",
      apply: (target) =>
        withAt(
          withAt(target, "agent", 0, ["model", "name"], "model-set"),
          "step",
          last,
          ["model", "name"],
          "model-set",
        ),
    },
  ];
}

const families: Family[] = [
  {
    label: "",
    base: read,
    mutations: [
      ...read.trajectory.trajectories.flatMap((trajectory, at) => [
        ...trajectory.steps.flatMap((step, index) => [
          ...fieldMutations(step, at, index),
          ...structuralMutations(step, at, index),
        ]),
        ...combinedMutations(trajectory, at),
        ...removalMutations(trajectory, at),
      ]),
      ...linkMutations(read),
      ...headerMutations(read),
      ...schemaMutations(read),
      ...kindMutations(read),
      ...namespaceMutations(read),
      ...boundaryMutations(read),
      ...documentMutations(read),
      ...mediaMutations(read),
      ...partMutations(read),
    ],
  },
  { label: "interleaved: ", base: interleaved, mutations: interleavedMutations },
  // An action answered where the store holds no result row for it: the writer adds the row after every recorded
  // one, so the step ends on it.
  {
    label: "pending: ",
    base: pending,
    mutations: [
      { name: `answer ${SECOND_CALL}`, apply: (document) => withActions(document, answeredSecond) },
    ],
  },
  // A recorded result whose action no longer carries an output: the writer writes no row for it, so the step ends
  // on the text row before it.
  {
    label: "straddled: ",
    base: straddled,
    mutations: [
      {
        name: `clear the result of ${SECOND_CALL}`,
        apply: (document) => withActions(document, clearedSecond),
      },
    ],
  },
];
export const cases: Case[] = families.flatMap(({ label, base, mutations }) =>
  mutations.map((mutation) => ({ name: `${label}${mutation.name}`, mutation, base })),
);
