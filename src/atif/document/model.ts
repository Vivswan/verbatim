// Which trajectory a document is about, which model it names, what a step is numbered, where a call no part
// names sits, and what of a document a hand wrote, by one rule for every reader: the root is the first trajectory
// whose parent is absent or not in the document, the model is the one its agent names, else the one its last step
// that names a model does, a step's id is the trajectory's first step id plus the step's index, a call no part of
// its step's content names has its marker after the content, in the calls' order, and the authored document is the
// one less what a store put in.
import { differenceBy } from "es-toolkit";
import {
  type Action,
  type ActionPart,
  type AtifTrajectory,
  type ContentPart,
  type Extensible,
  type Step,
  type StreamedTrajectory,
  type Trajectory,
  type TrajectoryWithSteps,
  VERBATIM_EXTENSION_NAMESPACE,
  verbatimExtension,
} from "./records.ts";

/** What numbers a trajectory's steps: its header's `first_step_id`, where it declares one. */
export interface StepNumbering {
  readonly trajectory: { readonly first_step_id?: number };
}

/**
 * A document no drop would make writable, or gives no request for: no trajectory, a root without steps or with an
 * id a store cannot key, no model to name, a part a derivation does not render. A writer raises it before creating
 * anything, a derive before building a request; the CLI exits as for a refusal, since the input is at fault, not
 * the invocation.
 *
 * The harness, the path and the reason are fields, so a boundary that renumbered the document spells it again on
 * the caller's; `original` marks a path spelled on the document as the caller gave it, settled before any drop,
 * which such a boundary leaves as is.
 */
export class UnwritableDocumentError extends Error {
  readonly harness: string | undefined;
  readonly path: string | undefined;
  readonly original: boolean;
  readonly why: string;

  constructor(
    why: string,
    at: { readonly harness?: string; readonly path?: string; readonly original?: boolean } = {},
  ) {
    super(`${at.harness ?? "verbatim"} cannot write ${at.path ?? "the document"}: ${why}`);
    this.name = "UnwritableDocumentError";
    this.harness = at.harness;
    this.path = at.path;
    this.original = at.original ?? false;
    this.why = why;
  }
}

/**
 * The document's root trajectory: the first whose parent is absent or names no trajectory of the document (a
 * continuation whose parent sits elsewhere is the root, its subagents not), else the first, since every parent
 * present is a cycle no reader produces.
 *
 * @throws {UnwritableDocumentError} the document holds no trajectory
 */
export function rootTrajectory(document: AtifTrajectory): TrajectoryWithSteps {
  const [first] = document.trajectories;
  if (first === undefined) throw new UnwritableDocumentError("the document holds no trajectory");

  if (first.trajectory.parent_trajectory_id === undefined) return first;

  const ids = new Set(document.trajectories.map((entry) => entry.trajectory_id));
  const root = document.trajectories.find((entry) => {
    const parent = entry.trajectory.parent_trajectory_id;

    return parent === undefined || !ids.has(parent);
  });

  return root ?? first;
}

/** The provider a trajectory's root runs under, the path of the model record naming it (`holder`), and the path it is named at. */
export interface RootProvider {
  readonly provider: string;
  readonly holder: string;
  readonly path: string;
}

/** The provider a trajectory's root runs under: its agent model's, else its newest agent step's; nothing where neither names one. */
export function rootModelProvider(trajectory: AtifTrajectory): RootProvider | undefined {
  const root = rootTrajectory(trajectory);
  const agent = root.trajectory.agent.model?.provider;
  if (agent !== undefined) {
    return { provider: agent, holder: "agent.model", path: "agent.model.provider" };
  }

  const at = root.steps.findLastIndex(
    (step) => step.source === "agent" && step.model?.provider !== undefined,
  );
  const provider = root.steps[at]?.model?.provider;
  if (provider === undefined) return undefined;

  const holder = `steps[${at}].model`;

  return { provider, holder, path: `${holder}.provider` };
}

/** The name a model record names, none for an absent name or the empty one the schema admits: the one reading of a name the request settles from, the provider resolves for, and a store's walk refuses a nameless record by. */
export function modelNamed(name: string | undefined): string | undefined {
  return name === "" ? undefined : name;
}

/** The model name a trajectory's root names, the path of the model record naming it (`holder`), and the path it is named at. */
export interface RootModel {
  readonly name: string;
  readonly holder: string;
  readonly path: string;
}

/**
 * The model the root trajectory names, with the record naming it: its agent's, else that of the last step that
 * names one; an empty name, which the schema admits, names none.
 *
 * @returns undefined when neither names a model
 */
export function rootModelName(document: AtifTrajectory): RootModel | undefined {
  const root = rootTrajectory(document);
  const fromAgent = modelNamed(root.trajectory.agent.model?.name);
  if (fromAgent !== undefined) {
    return { name: fromAgent, holder: "agent.model", path: "agent.model.name" };
  }

  const at = root.steps.findLastIndex((step) => modelNamed(step.model?.name) !== undefined);
  const name = modelNamed(root.steps[at]?.model?.name);
  if (name === undefined) return undefined;

  const holder = `steps[${at}].model`;

  return { name, holder, path: `${holder}.name` };
}

/** The model the root trajectory names (rootModelName), the name alone. */
export function modelOf(document: AtifTrajectory): string | undefined {
  return rootModelName(document)?.name;
}

/** The wire step id of the step at `index` of `entry`: its header's `first_step_id`, 1 where none is declared, plus the index. */
export function stepIdAt(entry: StepNumbering, index: number): number {
  return (entry.trajectory.first_step_id ?? 1) + index;
}

/**
 * A streamed trajectory's header numbers its steps as the stream declared before them, or the steps a writer
 * spelled under the declaration would stand apart from the header's record; the fold and the staged writer refuse
 * alike.
 *
 * @throws {Error} the header's first_step_id differs from the one the steps were streamed under
 */
export function numberedAlike(entry: StreamedTrajectory, trajectory: Trajectory): void {
  if ((entry.first_step_id ?? 1) === (trajectory.first_step_id ?? 1)) return;

  throw new Error(
    `trajectory "${entry.trajectory_id}" streamed its steps from ${entry.first_step_id ?? 1} and its header from ${trajectory.first_step_id ?? 1}`,
  );
}

/**
 * The markers ATIF appends to a step's content for the calls no part of it names, one per such call in the calls'
 * order (the v2.0 spec's rule for a standalone action declaration: its marker is appended to `Step.content`). Every
 * writer lays such a call out there, and every reader gives its marker back there.
 */
export function appendedMarkers(step: Step): ActionPart[] {
  return unmarkedActions(step).map((action) => ({
    type: "action" as const,
    action_id: action.action_id,
  }));
}

/** The calls no part of the step's content names, in the calls' order: those whose markers ATIF appends. */
export function unmarkedActions<A extends Action>(step: {
  readonly content?: readonly ContentPart[];
  readonly actions?: readonly A[];
}): A[] {
  const markers = (step.content ?? []).filter((part) => part.type === "action");

  return differenceBy(step.actions ?? [], markers, (item) => item.action_id);
}

/** A step's content with every call named: the parts as given, then the markers ATIF appends (appendedMarkers). */
export function markedContent(step: Step): ContentPart[] {
  return [...(step.content ?? []), ...appendedMarkers(step)];
}

/** The step as a reader gives it back: its content with every call named (markedContent); the step itself when every call is. */
export function markedStep(step: Step): Step {
  const appended = appendedMarkers(step);

  return appended.length === 0
    ? step
    : { ...step, content: [...(step.content ?? []), ...appended] };
}

// A record less verbatim's namespace, its extensions map gone with it when nothing else is under it.
function withoutNamespace<T extends Extensible>(record: T): T {
  const { extensions, ...rest } = record;
  if (extensions === undefined || !(VERBATIM_EXTENSION_NAMESPACE in extensions)) return record;

  const { [VERBATIM_EXTENSION_NAMESPACE]: _own, ...others } = extensions;

  return (Object.keys(others).length === 0 ? rest : { ...rest, extensions: others }) as T;
}

// A step as a hand would have written it: the parts a reader marked injected gone, the namespace off the rest and
// off its actions; nothing where no part, action, or compaction is left.
function authoredStep(step: Step): Step | undefined {
  const content = (step.content ?? [])
    .filter((part) => verbatimExtension("part", part)?.injected === undefined)
    .map(withoutNamespace);
  const actions = (step.actions ?? []).map((action) => {
    const bare = withoutNamespace(action);

    return bare.output === undefined
      ? bare
      : { ...bare, output: bare.output.map(withoutNamespace) };
  });
  if (content.length === 0 && actions.length === 0 && step.compaction === undefined)
    return undefined;

  const { content: _parts, actions: _calls, ...rest } = withoutNamespace(step);

  return {
    ...rest,
    ...(content.length === 0 ? {} : { content }),
    ...(actions.length === 0 ? {} : { actions }),
  };
}

/**
 * The document as a hand would have written it: every part a reader marked as the harness's own gone, a step left
 * with no part, no action and no compaction gone with it, and verbatim's namespace off every header, step, part,
 * action, and output part. What a store read back, less what the store put in and what the reader kept of it.
 */
export function authored(document: AtifTrajectory): AtifTrajectory {
  return {
    ...document,
    trajectories: document.trajectories.map((entry) => ({
      ...entry,
      trajectory: withoutNamespace(entry.trajectory),
      steps: entry.steps.flatMap((step) => {
        const bare = authoredStep(step);

        return bare === undefined ? [] : [bare];
      }),
    })),
  };
}
