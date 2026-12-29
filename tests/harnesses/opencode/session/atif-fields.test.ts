// GAPS `atif-fields` under opencode lists, per shape, what the ATIF schema offers and the store's rows do not carry.
// A census (ATIF_FIELDS) puts every field the schema offers in exactly one class: carried, refused in its shape's
// bullet, the store's own on read back, or derived by the file; a leaf under a holder refused, own, or derived
// whole takes the holder's class (censusOf), and every leaf under a carried holder is classified here. The page
// is held to the census both ways, the walk's tables (KNOWN) to it too, and a carried field must stand on a
// document the differential edits. The fallback bullet names the carried fields the store fills where the
// document names none, and only those.
import { expect, test } from "bun:test";
import type { AtifTrajectory, Step } from "../../../../src/atif/document/records.ts";
import { KNOWN } from "../../../../src/harnesses/opencode/session/unsupported.ts";
import { atifFieldsBullets, ownNameOf } from "../../../helpers/repo/gaps_rows.ts";
import {
  ATIF_SHAPES,
  atifFields,
  censusOf,
  placementFaults as countFaults,
} from "../../contract/atif-schema.ts";
import { foreignDocument } from "../harness/foreign.ts";
import { fixtureDocument, withReasoningRow } from "../harness/store.ts";

type AtifClass = "carried" | "refused" | "own" | "derived";

/**
 * Every field the ATIF schema offers the shapes the family edits, and the one class each falls in here: the
 * required keys, the editable paths, and every leaf under a holder the store carries in part (a part, an output
 * part, an error, an environment); a leaf under a holder refused, own, or derived whole is left to inherit.
 */
const ATIF_FIELDS: Readonly<Record<string, AtifClass>> = {
  "step.source": "carried",
  "action.action_id": "carried",
  "action.name": "carried",
  "agent.name": "own",
  "step.content.type": "carried",
  "step.content.text": "carried",
  "step.content.reasoning.text": "refused",
  "step.content.reasoning.summarized": "refused",
  "step.content.reasoning.signature": "refused",
  "step.content.data": "carried",
  "step.content.source.digest": "carried",
  "step.content.source.uri": "refused",
  "step.content.source.media_type": "carried",
  "step.content.source.size_bytes": "carried",
  "step.content.source.filename": "carried",
  "step.content.source.duration_sec": "refused",
  "step.content.action_id": "carried",
  "step.content.modified_fields": "refused",
  "step.content.extensions": "refused",
  "action.output.type": "carried",
  "action.output.text": "carried",
  "action.output.reasoning.text": "refused",
  "action.output.reasoning.summarized": "refused",
  "action.output.reasoning.signature": "refused",
  "action.output.data": "refused",
  "action.output.source.digest": "refused",
  "action.output.source.uri": "refused",
  "action.output.source.media_type": "refused",
  "action.output.source.size_bytes": "refused",
  "action.output.source.filename": "refused",
  "action.output.source.duration_sec": "refused",
  "action.output.modified_fields": "refused",
  "action.output.extensions": "refused",
  "step.error.code": "carried",
  "step.error.message": "carried",
  "step.error.extensions": "refused",
  "action.error.code": "carried",
  "action.error.message": "carried",
  "action.error.extensions": "refused",
  "trajectory.environments.name": "refused",
  "trajectory.environments.os": "refused",
  "trajectory.environments.os_version": "refused",
  "trajectory.environments.arch": "refused",
  "trajectory.environments.shell": "refused",
  "trajectory.environments.identifier": "refused",
  "trajectory.environments.sandbox.type": "refused",
  "trajectory.environments.sandbox.image": "refused",
  "trajectory.environments.sandbox.network_restricted": "refused",
  "trajectory.environments.sandbox.filesystem_restricted": "refused",
  "trajectory.environments.sandbox.writable_roots": "refused",
  "trajectory.environments.sandbox.approval_mode": "refused",
  "trajectory.environments.sandbox.extensions": "refused",
  "trajectory.environments.vcs.system": "refused",
  "trajectory.environments.vcs.repo_uri": "refused",
  "trajectory.environments.vcs.root_dir": "refused",
  "trajectory.environments.vcs.branch": "refused",
  "trajectory.environments.vcs.commit": "refused",
  "trajectory.environments.vcs.dirty": "refused",
  "trajectory.environments.vcs.diff.digest": "refused",
  "trajectory.environments.vcs.diff.uri": "refused",
  "trajectory.environments.vcs.diff.media_type": "refused",
  "trajectory.environments.vcs.diff.size_bytes": "refused",
  "trajectory.environments.vcs.diff.filename": "refused",
  "trajectory.environments.vcs.extensions": "refused",
  "trajectory.environments.extensions": "refused",
  "step.event_ids": "refused",
  "step.original_trajectory_id": "refused",
  "step.original_trajectory_reason": "refused",
  "step.agent_name": "carried",
  "step.start_time": "carried",
  "step.end_time": "carried",
  "step.content": "carried",
  "step.actions": "carried",
  "step.citations": "refused",
  "step.error": "carried",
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
  "action.error": "carried",
  "action.uri": "refused",
  "action.arguments": "carried",
  "action.approval": "refused",
  "action.output": "carried",
  "action.canonical": "refused",
  "action.model": "refused",
  "action.metrics": "refused",
  "action.start_time": "carried",
  "action.end_time": "carried",
  "action.modified_fields": "refused",
  "action.extensions": "refused",
  "trajectory.parent_trajectory_id": "carried",
  "trajectory.parent_reason": "refused",
  "trajectory.parent_event_id": "refused",
  "trajectory.parent_action_id": "refused",
  "trajectory.parent_step_id": "refused",
  "trajectory.parent_steps_excluded": "refused",
  "trajectory.ancestor_trajectory_ids": "own",
  "trajectory.child_trajectory_ids": "own",
  "trajectory.trajectory_depth": "own",
  "trajectory.version": "refused",
  "trajectory.title": "carried",
  "trajectory.principal": "refused",
  "trajectory.status": "derived",
  "trajectory.error": "refused",
  "trajectory.start_time": "carried",
  "trajectory.end_time": "own",
  "trajectory.environments": "own",
  "trajectory.first_step_id": "own",
  "trajectory.final_metrics": "derived",
  "trajectory.tags": "refused",
  "trajectory.notes": "refused",
  "trajectory.modified_fields": "refused",
  "trajectory.extensions": "refused",
  "agent.version": "own",
  "agent.role": "refused",
  "agent.identifier": "refused",
  "agent.system_instructions": "refused",
  "agent.skills": "refused",
  "agent.mcp_servers": "refused",
  "agent.subagents": "refused",
  "agent.tools": "refused",
  "agent.modified_fields": "refused",
  "agent.extensions": "refused",
  "step.metrics.input_tokens": "carried",
  "step.metrics.output_tokens": "carried",
  "step.metrics.cache_read_tokens": "carried",
  "step.metrics.cache_write_tokens": "carried",
  "step.metrics.reasoning_tokens": "carried",
  "step.metrics.cost_usd": "carried",
  "step.metrics.cost_source": "refused",
  "step.metrics.retry_count": "refused",
  "step.metrics.time_to_first_token_ms": "refused",
  "step.metrics.duration_ms": "refused",
  "step.metrics.response_id": "refused",
  "step.metrics.prompt_token_ids": "refused",
  "step.metrics.completion_token_ids": "refused",
  "step.metrics.logprobs": "refused",
  "step.metrics.granular": "refused",
  "step.metrics.extensions": "refused",
  "step.model.name": "carried",
  "step.model.provider": "carried",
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
  "step.compaction.tokens_before": "refused",
  "step.compaction.tokens_after": "refused",
  "step.compaction.compaction_trajectory_id": "refused",
  "step.compaction.extensions": "refused",
  "agent.model.name": "carried",
  "agent.model.provider": "carried",
  "agent.model.version": "refused",
  "agent.model.reasoning_effort": "refused",
  "agent.model.reasoning_budget": "refused",
  "agent.model.context_window_tokens": "refused",
  "agent.model.supported_modalities": "refused",
  "agent.model.parameters": "refused",
  "agent.model.identifier": "refused",
  "agent.model.extensions": "refused",
};

// The bullet each shape's refused fields are listed under, by the prefix its paths open with; a step's and an
// action's errors share one bullet, having one shape.
const SHAPE_BULLETS: readonly (readonly [opening: string, prefix: string])[] = [
  ["on a step:", "step."],
  ["on an action:", "action."],
  ["on metrics:", "step.metrics."],
  ["on a compaction:", "step.compaction."],
  ["on a trajectory:", "trajectory."],
  ["on the agent:", "agent."],
  ["on a step's model:", "step.model."],
  ["on the agent's model:", "agent.model."],
  ["on a part:", "step.content."],
  ["on an output part:", "action.output."],
  ["on an error:", "step.error."],
  ["on an error:", "action.error."],
  ["on an environment:", "trajectory.environments."],
];
const OWN_BULLET = "the store's own on read back:";
const DERIVED_BULLET = "derived by the file:";
const FALLBACK_BULLET = "the store's own where the document names none:";
// The walk's table for each shape: the keys the store has a home for, which the walk admits (KNOWN); a step key
// kept on any of the three row kinds is kept, the kind rules being listed in words.
const STEP = [...new Set([...KNOWN.userStep, ...KNOWN.agentStep, ...KNOWN.compactionStep])];
const PART = [
  ...KNOWN.text,
  ...KNOWN.marker,
  ...KNOWN.attachment,
  ...KNOWN.data,
  ...KNOWN.attachmentSource.map((key) => `source.${key}`),
];
const TABLES: Readonly<Record<string, readonly string[]>> = {
  "step.": STEP,
  "action.": KNOWN.action,
  "step.metrics.": KNOWN.metrics,
  "step.compaction.": KNOWN.compaction,
  "trajectory.": KNOWN.trajectory,
  "agent.": KNOWN.agent,
  "step.model.": KNOWN.model,
  "agent.model.": KNOWN.model,
  "step.content.": PART,
  "action.output.": KNOWN.outputText,
  "step.error.": KNOWN.error,
  "action.error.": KNOWN.error,
  "trajectory.environments.": KNOWN.environment,
};

// The shape a path belongs to: the longest prefix it opens with, and its leaf under it.
function shapeOf(path: string): [prefix: string, leaf: string] {
  const [prefix] = SHAPE_BULLETS.map(([, candidate]) => candidate)
    .filter((candidate) => path.startsWith(candidate))
    .toSorted((a, b) => b.length - a.length);
  if (prefix === undefined) throw new Error(`no shape holds ${path}`);

  return [prefix, path.slice(prefix.length)];
}

// The lists one field is placed in by the page, against the one its class calls for: a refused field under its
// shape's bullet, an own or derived one under that bullet, a carried one under none; the fallback bullet names
// carried fields alone. A field in no list, or in two, is one fault naming both.
function placementFaults(
  fields: Readonly<Record<string, AtifClass>>,
  bullets: Map<string, string[]>,
): string[] {
  const namesIn = (opening: string): readonly string[] => bullets.get(opening) ?? [];

  return Object.entries(fields).flatMap(([path, kind]) => {
    const [prefix, leaf] = shapeOf(path);
    const opening = SHAPE_BULLETS.find(([, own]) => own === prefix)?.[0] ?? "";
    const name = ownNameOf(path);
    const placed = [
      ...(namesIn(opening).includes(leaf) ? ["refused"] : []),
      ...(namesIn(OWN_BULLET).includes(name) ? ["own"] : []),
      ...(namesIn(DERIVED_BULLET).includes(name) ? ["derived"] : []),
    ];
    const expected = kind === "carried" ? [] : [kind];
    const faults =
      placed.join() === expected.join()
        ? []
        : [`${path} is ${kind}; GAPS lists it as ${placed.join(" and ") || "nothing"}`];
    if (kind !== "carried" && namesIn(FALLBACK_BULLET).includes(name)) {
      faults.push(
        `${path} is ${kind} and under the fallback bullet, which names carried fields alone`,
      );
    }

    return faults;
  });
}

// The names a bullet carries that the schema offers no field for: a shape bullet's leaf under a prefix the bullet
// serves, or an own, derived, or fallback name that is no offered path, no required key the shapes leave out of
// their edits, and no object the walker enumerates leaf by leaf (a step's model, filled whole).
function staleNames(bullets: Map<string, string[]>, offered: readonly string[]): string[] {
  const namesIn = (opening: string): readonly string[] => bullets.get(opening) ?? [];
  const served = (opening: string): string[] =>
    SHAPE_BULLETS.flatMap(([own, prefix]) => (own === opening ? [prefix] : []));
  const shapes = [...new Set(SHAPE_BULLETS.map(([opening]) => opening))].flatMap((opening) =>
    namesIn(opening)
      .filter((leaf) => !served(opening).some((prefix) => offered.includes(`${prefix}${leaf}`)))
      .map((leaf) => `${opening} names ${leaf}, which the schema has not`),
  );
  const skipped = Object.entries(ATIF_SHAPES).flatMap(([shape, { skip }]) =>
    skip.map((leaf) => `${shape}.${leaf}`),
  );
  const objects = offered.map((path) => path.slice(0, path.lastIndexOf(".")));
  const known = new Set([...offered, ...skipped, ...objects].map(ownNameOf));
  const others = [OWN_BULLET, DERIVED_BULLET, FALLBACK_BULLET].flatMap((opening) =>
    namesIn(opening)
      .filter((name) => !known.has(name))
      .map((name) => `${opening} names ${name}, which the schema has not`),
  );

  return [...shapes, ...others];
}

// The walk's tables against the census: a field the walk admits (in its shape's table) is carried, own, or
// derived, and a refused one is no table's, `extensions` apart, which every table keeps for verbatim's namespace
// alone while the page lists it among the refused.
function tableFaults(fields: Readonly<Record<string, AtifClass>>): string[] {
  return Object.entries(fields).flatMap(([path, kind]) => {
    const [prefix, leaf] = shapeOf(path);
    const admitted = (TABLES[prefix] ?? []).includes(leaf);
    if (leaf === "extensions") return admitted && kind === "refused" ? [] : [`${path}: extensions`];

    return admitted === (kind !== "refused")
      ? []
      : [`${path} is ${kind}, and the walk ${admitted ? "admits" : "refuses"} it`];
  });
}

// Every classification key a document's records carry: the header's, the agent's and its model's, each step's
// and its metrics', model's, compaction's, error's, and parts' (a part's source beneath), and each action's with
// its error and output parts.
function carriedKeys(document: AtifTrajectory): Set<string> {
  const keys = new Set<string>();
  const add = (prefix: string, record: object | undefined): void => {
    for (const key of Object.keys(record ?? {})) keys.add(`${prefix}.${key}`);
  };
  const addParts = (prefix: string, parts: Step["content"]): void => {
    for (const part of parts ?? []) {
      add(prefix, part);
      if ("source" in part) add(`${prefix}.source`, part.source);
    }
  };
  for (const { trajectory, steps } of document.trajectories) {
    add("trajectory", trajectory);
    add("agent", trajectory.agent);
    add("agent.model", trajectory.agent.model);
    for (const step of steps) {
      add("step", step);
      add("step.metrics", step.metrics);
      add("step.model", step.model);
      add("step.compaction", step.compaction);
      add("step.error", step.error);
      addParts("step.content", step.content);
      for (const action of step.actions ?? []) {
        add("action", action);
        add("action.error", action.error);
        addParts("action.output", action.output);
      }
    }
  }

  return keys;
}

// The census over every field the schema offers: this file's class, or the holder's where a leaf has none.
function census(fields: Readonly<Record<string, AtifClass>>) {
  return censusOf(atifFields(), (path) => (path in fields ? [fields[path] as AtifClass] : []));
}

test("every ATIF field is in the census once, and GAPS atif-fields and the walk's tables agree with it", () => {
  const offered = atifFields().map(({ path }) => path);
  expect(Object.keys(ATIF_FIELDS).filter((path) => !offered.includes(path))).toEqual([]);
  expect(countFaults(census(ATIF_FIELDS))).toEqual([]);

  const bullets = atifFieldsBullets("opencode");
  expect([...placementFaults(ATIF_FIELDS, bullets), ...staleNames(bullets, offered)]).toEqual([]);
  expect(tableFaults(ATIF_FIELDS)).toEqual([]);
});

// The negative control: a field in no list and one in two go red through the shared count, and a page that lists
// a refused field nowhere or a carried one under two bullets through the bullet check, each fault naming the field.
test("a field in no list and a field in two lists each fail the census and the placement check", () => {
  const { "step.citations": _unlisted, ...less } = ATIF_FIELDS;
  const classify = (path: string): readonly string[] => {
    if (path === "action.arguments") return ["carried", "own"];

    return path in less ? [less[path] as AtifClass] : [];
  };
  const doubled = censusOf(atifFields(), classify);
  // A holder in no list is one fault, at the holder; its leaves take the placeholder and none of their own.
  expect(countFaults(doubled)).toEqual([
    "step.citations: in no list",
    "action.arguments: in 2 lists (carried, own)",
  ]);
  // A leaf classified carried under a holder refused whole is the overlap it is.
  const overlapping = census({ ...ATIF_FIELDS, "step.citations.uri": "carried" });
  expect(countFaults(overlapping)).toEqual(["step.citations.uri: in 2 lists (refused, carried)"]);

  const bullets = atifFieldsBullets("opencode");
  const doctored = new Map(bullets);
  doctored.set(
    "on a step:",
    (bullets.get("on a step:") ?? []).filter((leaf) => leaf !== "citations"),
  );
  doctored.set(OWN_BULLET, [...(bullets.get(OWN_BULLET) ?? []), "step.action.arguments"]);
  doctored.set(DERIVED_BULLET, [...(bullets.get(DERIVED_BULLET) ?? []), "step.action.arguments"]);
  expect(placementFaults(ATIF_FIELDS, doctored)).toEqual([
    "step.citations is refused; GAPS lists it as nothing",
    "action.arguments is carried; GAPS lists it as own and derived",
  ]);
  expect(placementFaults({ ...ATIF_FIELDS, "action.arguments": "own" }, bullets)).toEqual([
    "action.arguments is own; GAPS lists it as nothing",
  ]);
  expect(tableFaults({ ...ATIF_FIELDS, "step.citations": "carried" })).toEqual([
    "step.citations is carried, and the walk refuses it",
  ]);
});

// A carried field stands on the fixture's document (a reasoning row added for the one data part the store
// carries), or the foreign one, so the differential (edit-anything.test.ts) has a value of it to edit; this is
// presence on a document, not an edit per field, which the differential's own case lists establish.
test("every carried field stands on a document the differential edits", async () => {
  const present = new Set([
    ...carriedKeys((await fixtureDocument(withReasoningRow())).trajectory),
    ...carriedKeys(foreignDocument().trajectory),
  ]);
  const carried = Object.entries(ATIF_FIELDS).flatMap(([path, kind]) =>
    kind === "carried" ? [path] : [],
  );
  expect(carried.filter((path) => !present.has(path))).toEqual([]);
  expect(carried.length).toBeGreaterThan(20);
});
