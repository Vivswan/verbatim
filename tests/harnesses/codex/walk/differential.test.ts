// The differential: every edit the ATIF step shape allows, applied alone to every fixture at every place it
// applies, and after each: the file holds the invariants, from(to(x)) is x as edited within what the store holds,
// and the next-turn request derives the same from the edited document and from the file read back (or both refuse
// by the same documented name). The edits are the vocabulary below, by family; a family is held to yield cases
// for every fixture that has the shape it edits.
// Apart from write.test.ts, which holds the rollout shape, so that each file stays readable at its size.
import { expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";
import { deleteInUnsafe, getInUnsafe, setInUnsafe, updateInUnsafe } from "@thi.ng/paths";
import { omit } from "es-toolkit";
import { sha256Urn } from "../../../../src/atif/document/blobs.ts";
import {
  type Action,
  type ContentPart,
  type ExtensionRecord,
  type MediaSource,
  type Step,
  type TrajectoryWithSteps,
  VERBATIM_EXTENSION_NAMESPACE,
} from "../../../../src/atif/document/records.ts";
import { definition, RECORD_SCHEMA } from "../../../../src/atif/schema/position.ts";
import type {
  ActionExtension,
  CompactionExtension,
  PartExtension,
  StepExtension,
} from "../../../../src/harnesses/codex/harness/records.ts";
import { extensionOf, spelledId } from "../../../../src/harnesses/codex/store/util.ts";
import type { SessionDocument } from "../../../../src/harnesses/contract/records/records.ts";
import type { JsonObject, JsonValue } from "../../../../src/shared/json.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { ATIF_SHAPES, type AtifShape, atifPaths, shaped } from "../../census/atif-schema.ts";
import { planted, without as withoutPath } from "../../census/record-contract.ts";
import {
  AGENTS_CHECKLIST,
  AGENTS_DIRECTORY_HEADING,
  AGENTS_REMOVAL,
  basePart,
  baseStep,
  type Edit,
  foreign,
  held,
  heldTrajectory,
  INSTRUCTIONS_TAG,
  inserting,
  MIRROR_PATH,
  REVERTED,
  ROLLOUTS,
  readFixtureDocument,
  replacing,
  stepsOf,
  WORKSPACE,
  withHome,
  withRoot,
  withSteps,
} from "../harness/fixtures.ts";
import { itemId, profileFor, runCase } from "./differential.ts";
import { ATIF_FIELDS } from "./expected.ts";

// The cases write a rollout per edit and read it back, hundreds per fixture, so the file, its two in-memory tests
// included, runs under the store cap.
setDefaultTimeout(STORE_CAP);

const EDITED_PIXEL = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]);
const DOT_PNG = new Uint8Array(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
    "base64",
  ),
);
const DOT_PNG_URL = `data:image/png;base64,${Buffer.from(DOT_PNG).toString("base64")}`;
const METRIC_COUNTS = [
  "input_tokens",
  "output_tokens",
  "cache_read_tokens",
  "cache_write_tokens",
  "reasoning_tokens",
] as const;

interface Case {
  readonly name: string;
  readonly document: SessionDocument;
  /** The paths the writer must refuse, stated outright; the compound cases say theirs, the rest ask the model. */
  readonly refused?: readonly string[];
}

/** The document with one more blob, for a part whose source the edit points at it. */
function withPixel(document: SessionDocument): {
  readonly document: SessionDocument;
  readonly source: MediaSource;
} {
  const digest = sha256Urn(EDITED_PIXEL);
  const blobs = new Map(document.blobs);
  blobs.set(digest, EDITED_PIXEL);

  return {
    document: { ...document, blobs },
    source: { digest, media_type: "image/png", size_bytes: EDITED_PIXEL.byteLength },
  };
}

function replacedPart<P extends ContentPart>(
  document: SessionDocument,
  part: P,
): { readonly part: P; readonly document: SessionDocument } | undefined {
  if (part.type === "text") return { part: { ...part, text: "Edited text." }, document };
  if (part.type === "reasoning") {
    return {
      part: { ...part, reasoning: { ...part.reasoning, text: "Edited reasoning." } },
      document,
    };
  }

  if (part.type !== "image") return undefined;

  const pixel = withPixel(document);

  return { part: { ...part, source: pixel.source }, document: pixel.document };
}

/** An image part with its media type alone changed, the bytes as they were. */
function retypedPart(part: ContentPart): ContentPart | undefined {
  if (part.type !== "image") return undefined;

  return { ...part, source: { ...part.source, media_type: "image/jpeg" } };
}

/** A base-instructions part edited: the step is the source, so the mirror on the agent goes with it. */
function withoutMirror(document: SessionDocument, part: ContentPart): SessionDocument {
  if (extensionOf<PartExtension>(part)?.injected?.kind !== "base_instructions") return document;

  return withoutPath(document, MIRROR_PATH);
}

// The sources a step can be flipped to alone: a person's and the harness's step to the other; an agent step
// without actions to the person's (its calls have no place in a user message).
function sourceFlips(step: Step): Step["source"][] {
  if (step.source !== "agent") return [step.source === "user" ? "system" : "user"];

  return (step.actions ?? []).length === 0 ? ["user"] : [];
}

function scalarCases(document: SessionDocument, at: number, step: Step): Case[] {
  const set = (name: string, edit: Edit): Case => ({
    name: `step ${at}: set ${name}`,
    document: replacing(document, at, edit),
  });
  const drop = (key: Exclude<keyof Step, "source">): Case[] =>
    step[key] === undefined
      ? []
      : [
          {
            name: `step ${at}: delete ${key}`,
            document: replacing(document, at, (s) => omit(s, [key])),
          },
        ];

  const sources = sourceFlips(step);

  return [
    ...sources.map((source) => set(`source to ${source}`, (s) => ({ ...s, source }))),
    set("start_time", (s) => ({ ...s, start_time: "2026-03-05T01:00:00.000Z" })),
    ...drop("start_time"),
    set("end_time", (s) => ({ ...s, end_time: "2026-03-05T01:00:09.000Z" })),
    ...drop("end_time"),
    set("model", (s) => ({ ...s, model: { name: "other-model" } })),
    ...drop("model"),
    set("stop_reason", (s) => ({ ...s, stop_reason: "end_turn" })),
    ...drop("stop_reason"),
    set("error", (s) => ({ ...s, error: { message: "it broke" } })),
    ...drop("error"),
  ];
}

function metricsCases(document: SessionDocument, at: number, step: Step): Case[] {
  const metrics = step.metrics;
  if (metrics === undefined) {
    return [
      {
        name: `step ${at}: set metrics`,
        document: replacing(document, at, (s) => ({
          ...s,
          metrics: { input_tokens: 5, output_tokens: 2 },
        })),
      },
    ];
  }

  const field = (key: keyof typeof metrics, value: number | string): Case[] => [
    {
      name: `step ${at}: set metrics.${key}`,
      document: replacing(document, at, (s) => ({ ...s, metrics: { ...s.metrics, [key]: value } })),
    },
    ...(metrics[key] === undefined
      ? []
      : [
          {
            name: `step ${at}: delete metrics.${key}`,
            document: replacing(document, at, (s) => {
              const rest = s.metrics === undefined ? {} : omit(s.metrics, [key]);

              return { ...s, metrics: rest };
            }),
          },
        ]),
  ];

  return [
    ...METRIC_COUNTS.flatMap((key) => field(key, 77)),
    ...field("response_id", "resp_edited"),
    {
      name: `step ${at}: delete metrics`,
      document: replacing(document, at, (s) => omit(s, ["metrics"])),
    },
  ];
}

function partCases(document: SessionDocument, at: number, step: Step): Case[] {
  const parts = step.content ?? [];
  if (step.compaction !== undefined) return [];

  const replaced = parts.flatMap((part, j) => {
    const edit = replacedPart(document, part);
    if (edit === undefined) return [];

    return [
      {
        name: `step ${at}: replace part ${j}'s ${part.type === "image" ? "source" : "text"}`,
        document: replacing(withoutMirror(edit.document, part), at, (s) =>
          setInUnsafe(s, ["content", j], edit.part),
        ),
      },
    ];
  });
  const retyped = parts.flatMap((part, j) => {
    const edit = retypedPart(part);

    return edit === undefined
      ? []
      : [
          {
            name: `step ${at}: replace part ${j}'s media type`,
            document: replacing(document, at, (s) => setInUnsafe(s, ["content", j], edit)),
          },
        ];
  });
  const [first] = parts;
  const freshContent =
    parts.length === 0
      ? []
      : [
          {
            name: `step ${at}: replace the content with a fresh part`,
            document: replacing(withoutMirror(document, first as ContentPart), at, (s) => ({
              ...s,
              content: [{ type: "text", text: "Fresh content." }],
            })),
          },
        ];

  return [
    ...replaced,
    ...retyped,
    ...freshContent,
    ...(parts.length < 2
      ? []
      : [
          {
            name: `step ${at}: reverse the parts`,
            document: replacing(document, at, (s) => ({
              ...s,
              content: [...(s.content ?? [])].reverse(),
            })),
          },
        ]),
    ...(first === undefined
      ? []
      : [
          {
            name: `step ${at}: remove the first part`,
            document: replacing(withoutMirror(document, first), at, (s) => ({
              ...s,
              content: (s.content ?? []).slice(1),
            })),
          },
        ]),
    {
      name: `step ${at}: append a part`,
      document: replacing(document, at, (s) => ({
        ...s,
        content: [...(s.content ?? []), { type: "text", text: "Appended." }],
      })),
    },
  ];
}

function actionCases(document: SessionDocument, at: number, step: Step): Case[] {
  const actions = step.compaction === undefined ? (step.actions ?? []) : [];
  const action = (
    k: number,
    name: string,
    edit: (own: Action) => Action,
    doc = document,
  ): Case => ({
    name: `step ${at}: action ${k}: ${name}`,
    document: replacing(doc, at, (s) => updateInUnsafe(s, ["actions", k], edit)),
  });

  const renamed = (k: number): Case => ({
    name: `step ${at}: action ${k}: rename the action`,
    document: replacing(document, at, (s) => {
      const id = s.actions?.[k]?.action_id;

      return {
        ...setInUnsafe(s, ["actions", k, "action_id"], `${id}-renamed`),
        content: (s.content ?? []).map((part) =>
          part.type === "action" && part.action_id === id
            ? { ...part, action_id: `${id}-renamed` }
            : part,
        ),
      };
    }),
  });

  return actions.flatMap((own, k) => [
    renamed(k),
    action(k, "rename the tool", (a) => ({ ...a, name: `${a.name}_renamed` })),
    ...(own.output === undefined
      ? []
      : [action(k, "remove the output", (a) => omit(a, ["output"]))]),
    action(k, "edit the arguments", (a): Action => {
      const input = a.arguments?.input;

      return typeof input === "string"
        ? { ...a, arguments: { input: `${input}\nedited` } }
        : { ...a, arguments: { ...a.arguments, edited: true } };
    }),
    ...(own.output ?? []).flatMap((part, m) => {
      const edit = replacedPart(document, part);
      if (edit === undefined) return [];

      return [
        action(
          k,
          `replace output part ${m}`,
          (a) => setInUnsafe(a, ["output", m], edit.part),
          edit.document,
        ),
      ];
    }),
  ]);
}

function listCases(document: SessionDocument, count: number): Case[] {
  const inserted: readonly (readonly [string, Step])[] = [
    [
      "a user step",
      {
        source: "user",
        content: [{ type: "text", text: "Inserted." }],
        start_time: "2026-03-04T23:00:00.000Z",
        end_time: "2026-03-04T23:00:00.000Z",
      },
    ],
    [
      "an agent step with metrics",
      {
        source: "agent",
        content: [{ type: "text", text: "Answered." }],
        metrics: { input_tokens: 11, output_tokens: 3 },
        start_time: "2026-03-04T23:00:01.000Z",
        end_time: "2026-03-04T23:00:01.000Z",
      },
    ],
    [
      "an agent step without metrics",
      {
        source: "agent",
        content: [{ type: "text", text: "Uncounted." }],
        start_time: "2026-03-04T23:00:01.000Z",
        end_time: "2026-03-04T23:00:01.000Z",
      },
    ],
    [
      "a compaction",
      {
        source: "system",
        compaction: { summary: "Inserted summary." },
        start_time: "2026-03-04T23:00:02.000Z",
        end_time: "2026-03-04T23:00:02.000Z",
      },
    ],
    [
      "a system step carrying the AGENTS.md removal notice, a block whose heading names no directory",
      {
        source: "system",
        content: [{ type: "text", text: AGENTS_REMOVAL }],
        start_time: "2026-03-04T23:00:03.000Z",
        end_time: "2026-03-04T23:00:03.000Z",
      },
    ],
    [
      "a system step carrying an AGENTS.md block whose heading names the directory",
      {
        source: "system",
        content: [
          {
            type: "text",
            text: `${AGENTS_DIRECTORY_HEADING}/home/example/project${INSTRUCTIONS_TAG}# Project\n\nBe brief.\n</INSTRUCTIONS>`,
          },
        ],
        start_time: "2026-03-04T23:00:04.000Z",
        end_time: "2026-03-04T23:00:04.000Z",
      },
    ],
    // A heading that goes on past Codex's two forms is a person's text, whichever side it comes from.
    [
      "a user step whose text opens with the AGENTS.md heading and goes on",
      {
        source: "user",
        content: [{ type: "text", text: AGENTS_CHECKLIST }],
        start_time: "2026-03-04T23:00:05.000Z",
        end_time: "2026-03-04T23:00:05.000Z",
      },
    ],
    [
      "a system step whose text opens with the AGENTS.md heading and goes on",
      {
        source: "system",
        content: [{ type: "text", text: AGENTS_CHECKLIST }],
        start_time: "2026-03-04T23:00:06.000Z",
        end_time: "2026-03-04T23:00:06.000Z",
      },
    ],
  ];

  return [
    ...Array.from({ length: count }, (_value, at) => ({
      name: `remove step ${at}`,
      document: withSteps(document, (steps) => steps.filter((_step, index) => index !== at)),
    })),
    ...Array.from({ length: Math.max(0, count - 1) }, (_value, at) => ({
      name: `remove steps ${at} and ${at + 1}`,
      document: withSteps(document, (steps) =>
        steps.filter((_step, index) => index !== at && index !== at + 1),
      ),
    })),
    ...Array.from({ length: Math.max(0, count - 1) }, (_value, at) => ({
      name: `swap steps ${at} and ${at + 1}`,
      document: withSteps(document, (steps) =>
        steps.map((step, index) => {
          if (index === at) return steps[at + 1] ?? step;

          return index === at + 1 ? (steps[at] ?? step) : step;
        }),
      ),
    })),
    ...Array.from({ length: count + 1 }, (_value, at) =>
      inserted.map(([what, step]) => ({
        name: `insert ${what} before ${at}`,
        document: inserting(document, at, step),
      })),
    ).flat(),
  ];
}

// The trajectory's own fields and the agent's, each optional one deleted alone, the base instructions deleted
// as a whole (the part and the mirror; the step and the mirror), and the kept rollout extension dropped.
function trajectoryCases(document: SessionDocument): Case[] {
  const [root] = document.trajectory.trajectories;
  if (root === undefined) return [];

  const { trajectory } = root;
  const baseAt = root.steps.findIndex((step) =>
    (step.content ?? []).some(
      (part) => extensionOf<PartExtension>(part)?.injected?.kind === "base_instructions",
    ),
  );
  const withoutMirrorOf = (doc: SessionDocument) => withoutPath(doc, MIRROR_PATH);
  const fields = Object.keys(trajectory).filter((key) => key !== "agent" && key !== "extensions");
  const agentFields = Object.keys(trajectory.agent);
  const withRecord = (record: ExtensionRecord): SessionDocument => ({
    ...document,
    trajectory: {
      ...document.trajectory,
      extensions: [...document.trajectory.extensions, record],
    },
  });

  return [
    ...fields.map((key) => ({
      name: `trajectory: delete ${key}`,
      document: withRoot(document, (own) => {
        const rest = omit(own.trajectory as unknown as Record<string, unknown>, [key]);

        return { ...own, trajectory: rest as unknown as TrajectoryWithSteps["trajectory"] };
      }),
    })),
    {
      name: "trajectory: set trajectory_id",
      document: ((renamed: SessionDocument) => ({
        ...renamed,
        trajectory: {
          ...renamed.trajectory,
          extensions: renamed.trajectory.extensions.map((entry) =>
            entry.trajectory_id === root.trajectory_id
              ? { ...entry, trajectory_id: "00000000-0000-4000-8000-00000000ffff" }
              : entry,
          ),
        },
      }))(
        withRoot(document, (own) => ({
          ...own,
          trajectory_id: "00000000-0000-4000-8000-00000000ffff",
        })),
      ),
    },
    // The thread's one environment is the workspace the fixture is written for: another cwd (its one key, so the
    // shared fold names the environment whole), a field no header has, a second environment and an empty list go
    // by their paths, and the file reads its own back.
    {
      name: "trajectory: an environment cwd other than the workspace written for",
      document: withRoot(document, (own) => ({
        ...own,
        trajectory: { ...own.trajectory, environments: [{ cwd: "/home/example/elsewhere" }] },
      })),
      refused: ["environments"],
    },
    {
      name: "trajectory: an environment cwd spelled otherwise than it reads back",
      document: withRoot(document, (own) => ({
        ...own,
        trajectory: { ...own.trajectory, environments: [{ cwd: `${WORKSPACE}/` }] },
      })),
      refused: ["environments"],
    },
    {
      name: "trajectory: an environment shell, which the stored world state names and no header lays",
      document: withRoot(document, (own) => ({
        ...own,
        trajectory: { ...own.trajectory, environments: [{ cwd: WORKSPACE, shell: "bash" }] },
      })),
      refused: ["environments[0].shell"],
    },
    {
      name: "trajectory: a second environment",
      document: withRoot(document, (own) => ({
        ...own,
        trajectory: {
          ...own.trajectory,
          environments: [
            { name: "here", cwd: WORKSPACE },
            { name: "there", cwd: WORKSPACE },
          ],
        },
      })),
      refused: ["environments[0].name", "environments[1]"],
    },
    {
      name: "trajectory: an empty list of environments",
      document: withRoot(document, (own) => ({
        ...own,
        trajectory: { ...own.trajectory, environments: [] },
      })),
      refused: ["environments"],
    },
    ...agentFields.map((key) => ({
      name: `agent: delete ${key}`,
      document: withRoot(document, (own) => {
        const agent = omit(own.trajectory.agent as unknown as Record<string, unknown>, [key]);

        return {
          ...own,
          trajectory: {
            ...own.trajectory,
            agent: agent as unknown as TrajectoryWithSteps["trajectory"]["agent"],
          },
        };
      }),
    })),
    {
      name: "agent: set model",
      document: withRoot(document, (own) => ({
        ...own,
        trajectory: {
          ...own.trajectory,
          agent: { ...own.trajectory.agent, model: { name: "other-model" } },
        },
      })),
    },
    // With a base step, the mirror goes; without one, the text is the base instructions.
    {
      name: "agent: set system_instructions",
      document: planted(document, MIRROR_PATH, "Other instructions."),
      ...(baseAt === -1 ? {} : { refused: ["agent.system_instructions"] }),
    },
    ...(baseAt === -1
      ? []
      : [
          {
            name: "trajectory: delete the base instructions (the part and the mirror)",
            document: withoutMirrorOf(replacing(document, baseAt, (s) => ({ ...s, content: [] }))),
          },
          {
            name: "trajectory: delete the base instructions (the step and the mirror)",
            document: withoutMirrorOf(
              withSteps(document, (steps) => steps.filter((_step, index) => index !== baseAt)),
            ),
          },
        ]),
    {
      name: "trajectory: drop the kept rollout extension",
      document: { ...document, trajectory: { ...document.trajectory, extensions: [] } },
    },
    {
      name: "document: add an extension on the header",
      document: {
        ...document,
        trajectory: {
          ...document.trajectory,
          meta: { ...document.trajectory.meta, extensions: { "com.example.other": { x: 1 } } },
        },
      },
    },
    {
      name: "document: add an extension record under another namespace",
      document: withRecord({
        type: "extension",
        trajectory_id: root.trajectory_id,
        extension: { namespace: "com.example.other", data: { x: 1 } },
      }),
    },
    {
      name: "document: add verbatim's record for a trajectory the document does not hold",
      document: withRecord({
        type: "extension",
        trajectory_id: "elsewhere",
        extension: { namespace: VERBATIM_EXTENSION_NAMESPACE, data: { rollout: {} } },
      }),
    },
    {
      name: "document: add a second rollout record for the root, which the writer does not read",
      document: withRecord({
        type: "extension",
        trajectory_id: root.trajectory_id,
        extension: { namespace: VERBATIM_EXTENSION_NAMESPACE, data: { rollout: {} } },
      }),
      refused: [`extensions[${document.trajectory.extensions.length}]`],
    },
  ];
}

// The ATIF schema drives a family of its own: every optional property of a step, an action, the trajectory,
// and the agent, and every leaf of the objects the store holds in part (metrics, model, compaction), set to a
// schema-shaped value and deleted alone, whether or not a fixture carries it. ATIF_FIELDS classifies each as
// carried (the projection compares it), refused (the writer names it by path, GAPS `atif-fields` lists it), or
// the store's own (read back as the store has it, whatever the document said: an identity, a lineage index, a
// flag the output derives); the test below holds the table to the projection, census.test.ts to the schema and
// GAPS both ways.

/** The record with the value at `keys` set, or the key deleted when `value` is undefined. */
function setAt(
  record: JsonObject,
  keys: readonly string[],
  value: JsonValue | undefined,
): JsonObject {
  return value === undefined
    ? deleteInUnsafe(record, [...keys])
    : setInUnsafe(record, [...keys], value);
}

/** A document edited at one path of one shape: the step at `at`, its first action, the trajectory, or the agent. */
function editedAt(
  document: SessionDocument,
  shape: AtifShape,
  at: number,
  keys: readonly string[],
  value: JsonValue | undefined,
): SessionDocument {
  if (shape === "trajectory") {
    return withRoot(document, (own) => ({
      ...own,
      trajectory: setAt(
        own.trajectory as unknown as JsonObject,
        keys,
        value,
      ) as unknown as typeof own.trajectory,
    }));
  }

  if (shape === "agent") {
    return withRoot(document, (own) => ({
      ...own,
      trajectory: {
        ...own.trajectory,
        agent: setAt(
          own.trajectory.agent as unknown as JsonObject,
          keys,
          value,
        ) as unknown as typeof own.trajectory.agent,
      },
    }));
  }

  if (shape === "action") {
    return replacing(document, at, (step) =>
      updateInUnsafe(step, ["actions", 0], (action: JsonObject) => setAt(action, keys, value)),
    );
  }

  return replacing(
    document,
    at,
    (step) => setAt(step as unknown as JsonObject, keys, value) as unknown as Step,
  );
}

/** Where a shape's paths are edited in a fixture, and which of those sites take a set (a step's two positions). */
interface AtifSites {
  readonly all: readonly number[];
  readonly set: readonly number[];
}

// A step path is set on the last agent step and the first user step and deleted on every step that has it; an
// action path on the first action of the first step with one; the trajectory's and the agent's once.
function atifSites(steps: readonly Step[], shape: AtifShape, keys: readonly string[]): AtifSites {
  if (shape === "trajectory" || shape === "agent") return { all: [0], set: [0] };
  if (shape === "action") {
    const acting = steps.findIndex((step) => (step.actions?.length ?? 0) > 0);

    return acting === -1 ? { all: [], set: [] } : { all: [acting], set: [acting] };
  }

  const positions = [
    steps.findLastIndex((step) => step.source === "agent"),
    steps.findIndex((step) => step.source === "user"),
  ].filter((index) => index !== -1);
  const holding = steps.flatMap((step, at) =>
    getInUnsafe(step, [...keys]) === undefined ? [] : [at],
  );

  return { all: [...new Set([...positions, ...holding])], set: positions };
}

function atifHolder(document: SessionDocument, shape: AtifShape, at: number): unknown {
  const [root] = document.trajectory.trajectories;
  if (shape === "trajectory") return root?.trajectory;
  if (shape === "agent") return root?.trajectory.agent;

  const step = stepsOf(document)[at];

  return shape === "action" ? step?.actions?.[0] : step;
}

function atifCases(document: SessionDocument): Case[] {
  const steps = stepsOf(document);
  const cases: Case[] = [];
  for (const { path, shape, keys, node, from } of atifPaths()) {
    const sites = atifSites(steps, shape, keys);
    for (const at of sites.all) {
      const where = shape === "trajectory" || shape === "agent" ? path : `step ${at}: ${path}`;
      if (sites.set.includes(at)) {
        const value = shaped(node, from);
        cases.push({ name: `set ${where}`, document: editedAt(document, shape, at, keys, value) });
      }

      if (getInUnsafe(atifHolder(document, shape, at), [...keys]) !== undefined) {
        cases.push({
          name: `delete ${where}`,
          document: editedAt(document, shape, at, keys, undefined),
        });
      }
    }
  }

  return cases;
}

// The projection compares exactly the carried paths: its keys, mapped to the table's paths, are the carried set.
const HELD_TO_PATH: Readonly<Record<string, string>> = {
  content: "step.content",
  actions: "step.actions",
  compaction: "step.compaction.summary",
  "metrics.input_tokens": "step.metrics.input_tokens",
  "metrics.output_tokens": "step.metrics.output_tokens",
  "metrics.cache_read_tokens": "step.metrics.cache_read_tokens",
  "metrics.cache_write_tokens": "step.metrics.cache_write_tokens",
  "metrics.reasoning_tokens": "step.metrics.reasoning_tokens",
  "metrics.response_id": "step.metrics.response_id",
  "metrics.model": "step.model.name",
  start_time: "step.start_time",
  end_time: "step.end_time",
  stop_reason: "step.stop_reason",
  "actions.arguments": "action.arguments",
  "actions.output": "action.output",
  "actions.errored": "action.errored",
  "actions.start_time": "action.start_time",
  "actions.end_time": "action.end_time",
  "trajectory.start_time": "trajectory.start_time",
  "trajectory.error": "trajectory.error",
  "trajectory.model": "agent.model.name",
  "trajectory.provider": "agent.model.provider",
  "trajectory.system_instructions": "agent.system_instructions",
};

// The header's derived paths (`status`, `final_metrics`) are compared by the derivation, the action's flag (derived
// from its output) by the projection, since the read-back shows it.
test("the projection compares every carried path, the action's derived flag, and no other", () => {
  const { node: stepNode, from: stepFrom } = definition(ATIF_SHAPES.step.ref, RECORD_SCHEMA);
  const full = {
    ...(shaped(stepNode, stepFrom) as JsonObject),
    source: "agent",
  } as unknown as Step;
  const response = omit(full, ["compaction"]);
  const projected = held("expected", response, response, { model: undefined, blobs: new Map() });
  const metrics = Object.keys(projected.metrics as JsonObject).map((key) => `metrics.${key}`);
  const actions = Object.keys((projected.actions as JsonObject[])[0] ?? {})
    .filter((key) => key !== "action_id" && key !== "name")
    .map((key) => `actions.${key}`);
  const top = Object.keys(projected).filter((key) => key !== "source" && key !== "metrics");
  const bare = {
    trajectory_id: "",
    trajectory: { agent: { name: "x" } },
    steps: [],
  } as unknown as TrajectoryWithSteps;
  // The identity and the environment are the store's own on read back (the thread id, the workspace written for),
  // compared as such; they map to no carried field.
  const trajectory = Object.keys(heldTrajectory("expected", bare, bare, undefined, undefined))
    .filter((key) => key !== "trajectory_id" && key !== "environments")
    .map((key) => `trajectory.${key}`);
  // The extensions keys compare that nothing under a namespace the walk refuses survives a write, and that the
  // reader's own record stands where it writes one; they map to no carried field.
  const compared = [...top, ...metrics, ...actions, ...trajectory]
    .filter((key) => !key.endsWith("extensions"))
    .map((key) => {
      const path = HELD_TO_PATH[key];
      if (path === undefined)
        throw new Error(`the projection compares ${key}, which maps to no ATIF path`);

      return path;
    });
  // The projection compares the editable paths; a carried leaf under one (a part's text) rides in its holder.
  const editable = new Set(atifPaths().map((entry) => entry.path));
  const carried = Object.entries(ATIF_FIELDS)
    .filter(
      ([path, kind]) => editable.has(path) && (kind === "carried" || path === "action.errored"),
    )
    .map(([path]) => path);

  expect(compared.toSorted()).toEqual(carried.toSorted());
});

// Shapes where two rules meet on one step, or a rule meets a part, each inserted at the top of the history, so the
// one-pass contract is pinned on compound documents: a compaction on a person's step that also counts tokens; a
// failed one-text output behind a part the output has no form for, the flag said both ways; a person's step with
// actions and a marker naming none of them; a reasoning part on a person's step; a zero cache count; an image by
// URL with a type and a size; a custom call's arguments past its input, on the fixture that retains one.
function kindCases(document: SessionDocument): Case[] {
  const exited = { type: "text", text: "Process exited with code 1" } as const;
  const data = { type: "data", data: { ok: false } } as const;
  const failing = (errored: boolean): Step => ({
    source: "agent",
    content: [{ type: "action", action_id: "call-k" }],
    actions: [
      {
        action_id: "call-k",
        name: "shell",
        arguments: { command: "x" },
        errored,
        output: [exited, data],
      },
    ],
    metrics: { input_tokens: 3, output_tokens: 1 },
  });
  const custom = stepsOf(document).findIndex((step) =>
    (step.actions ?? []).some((action) => {
      const index = extensionOf<ActionExtension>(action)?.item;
      const kept =
        index === undefined ? undefined : extensionOf<StepExtension>(step)?.items?.[index];

      return kept?.item.type === "custom_tool_call";
    }),
  );
  // A step inserted at the top of the history, before the first kept step (the stored base item is none).
  const at = (name: string, step: Step, refused?: string[], from = document): Case => ({
    name,
    document: inserting(from, 0, step),
    ...(refused === undefined ? {} : { refused }),
  });
  const pixel = withPixel(document);
  // A text beside the image keeps the step a survivor, so each case names the image's own path.
  const image = (source: MediaSource): Step => ({
    source: "user",
    content: [
      { type: "image", source },
      { type: "text", text: "Shown." },
    ],
  });
  const customMarker =
    custom === -1
      ? -1
      : (stepsOf(document)[custom]?.content ?? []).findIndex(
          (part) =>
            part.type === "action" &&
            part.action_id === stepsOf(document)[custom]?.actions?.[0]?.action_id,
        );
  const typedUrl = {
    type: "image",
    source: { uri: "https://example.com/dot.png", media_type: "image/png" },
  } as const;
  const marked = basePart;
  const baseAt = stepsOf(document).findIndex((step) =>
    (step.content ?? []).some(
      (part) => extensionOf<PartExtension>(part)?.injected?.kind === "base_instructions",
    ),
  );
  // A reasoning part rendering a kept reasoning item, for the fixture that retains one.
  const reasoned = stepsOf(document).findIndex((step) =>
    (step.content ?? []).some((part) => {
      const index = extensionOf<PartExtension>(part)?.item;

      return (
        part.type === "reasoning" &&
        index !== undefined &&
        extensionOf<StepExtension>(step)?.items?.[index]?.item.type === "reasoning"
      );
    }),
  );
  const reasonedPart = (stepsOf(document)[reasoned]?.content ?? []).find(
    (part) => part.type === "reasoning",
  ) as ContentPart;
  const T = ["2026-03-04T13:00:00.000Z", "2026-03-04T13:00:01.000Z", "2026-03-04T13:00:02.000Z"];
  const shell = (action: Partial<Action>): Action => ({
    action_id: "call-t",
    name: "shell",
    arguments: { command: "x" },
    ...action,
  });
  // The step a case inserted at the top of the history is followed by the document's first.
  const next = stepsOf(document)[0];
  const exitedThenImage = (errored: boolean): Step => ({
    source: "agent",
    content: [{ type: "action", action_id: "call-k" }],
    actions: [
      {
        action_id: "call-k",
        name: "shell",
        arguments: { command: "x" },
        errored,
        output: [exited, typedUrl],
      },
    ],
    metrics: { input_tokens: 3, output_tokens: 1 },
  });

  return [
    // The compound shapes the one-pass rule is proved on, each with the paths it must name, stated outright.
    // The times a line cannot carry (GAPS `line-times`): a one-line step's end past its start, a start the first
    // line's call names otherwise, an end the last line's call names otherwise.
    at(
      "insert a person's step whose end is past its start",
      {
        source: "user",
        content: [{ type: "text", text: "Hi." }],
        start_time: T[0],
        end_time: T[1],
      },
      ["steps[0].end_time"],
    ),
    at(
      "insert a response opening on a call whose own start differs from the step's",
      {
        source: "agent",
        content: [{ type: "action", action_id: "call-t" }],
        actions: [
          shell({ start_time: T[1], end_time: T[2], output: [{ type: "text", text: "ok" }] }),
        ],
        start_time: T[0],
        end_time: T[2],
        metrics: { input_tokens: 3, output_tokens: 1 },
      },
      ["steps[0].start_time"],
    ),
    at(
      "insert a response closing on a call whose own start differs from the step's end",
      {
        source: "agent",
        content: [
          { type: "text", text: "Running." },
          { type: "action", action_id: "call-t" },
        ],
        actions: [shell({ start_time: T[1] })],
        start_time: T[0],
        end_time: T[2],
      },
      next?.source === "agent" ? ["steps[0]"] : ["steps[0].end_time"],
    ),
    // A response with nothing between it and the next response, once the summaryless compaction between them
    // goes, is told from it by nothing: adjacency is judged on the steps the drops leave.
    {
      name: "insert a response, a compaction without a summary, and a response",
      document: withSteps(document, (steps) => [
        ...steps.slice(0, 1),
        { source: "agent", content: [{ type: "text", text: "First." }] },
        { source: "system", compaction: {} },
        {
          source: "agent",
          content: [{ type: "text", text: "Second." }],
          metrics: { input_tokens: 3, output_tokens: 1 },
        },
        ...steps.slice(1),
      ]),
      refused: ["steps[1]", "steps[2]"],
    },
    at(
      "insert a response whose call is unfailed and flagged false",
      {
        source: "agent",
        content: [{ type: "action", action_id: "call-t" }],
        actions: [shell({ errored: false, output: [{ type: "text", text: "ok" }] })],
        metrics: { input_tokens: 3, output_tokens: 1 },
      },
      ["steps[0].actions[0].errored"],
    ),
    at(
      "insert a response with a reasoning part naming no text",
      {
        source: "agent",
        content: [
          { type: "reasoning", reasoning: { summarized: true } },
          { type: "text", text: "Said." },
        ],
        metrics: { input_tokens: 3, output_tokens: 1 },
      },
      ["steps[0].content[0]"],
    ),
    at(
      "insert a response whose call takes a negative zero as its one argument",
      {
        source: "agent",
        content: [{ type: "action", action_id: "call-t" }],
        actions: [shell({ arguments: { n: -0 }, output: [{ type: "text", text: "ok" }] })],
        metrics: { input_tokens: 3, output_tokens: 1 },
      },
      ["steps[0].actions[0].arguments"],
    ),
    at(
      "insert a response whose call carries a lone surrogate in an argument key",
      {
        source: "agent",
        content: [{ type: "action", action_id: "call-t" }],
        actions: [
          shell({ arguments: { "a\uD800": 1, ok: 2 }, output: [{ type: "text", text: "ok" }] }),
        ],
        metrics: { input_tokens: 3, output_tokens: 1 },
      },
      ['steps[0].actions[0].arguments["a\\ud800"]'],
    ),
    at(
      "insert a person's step with a lone surrogate in one of two texts",
      {
        source: "user",
        content: [
          { type: "text", text: "a\uD800b" },
          { type: "text", text: "Fine." },
        ],
      },
      ["steps[0].content[0]"],
    ),
    at(
      "insert a response with a negative zero cache count",
      {
        source: "agent",
        content: [{ type: "text", text: "Said." }],
        metrics: { input_tokens: 3, output_tokens: 1, cache_read_tokens: -0 },
      },
      ["steps[0].metrics.cache_read_tokens"],
    ),
    ...(reasoned === -1
      ? []
      : [
          {
            name: "name one kept reasoning item from two reasoning parts",
            document: replacing(document, reasoned, (step) => ({
              ...step,
              content: [...(step.content ?? []), reasonedPart],
            })),
            refused: [
              `steps[${reasoned}].content[${stepsOf(document)[reasoned]?.content?.length}]`,
            ],
          },
        ]),
    at(
      "insert a response whose metrics all go, so its model has no usage record to sit on",
      {
        source: "agent",
        content: [{ type: "text", text: "Said." }],
        model: { name: "example-model" },
        metrics: { cost_usd: 1 },
      },
      ["steps[0].model", "steps[0].metrics"],
    ),
    at(
      "insert a response whose metrics are zero counts alone, so the record and its model go",
      {
        source: "agent",
        content: [{ type: "text", text: "Said." }],
        model: { name: "example-model" },
        metrics: { cache_read_tokens: 0, reasoning_tokens: 0 },
      },
      ["steps[0].model", "steps[0].metrics"],
    ),
    at(
      "insert a response with an empty metrics record",
      { source: "agent", content: [{ type: "text", text: "Said." }], metrics: {} },
      ["steps[0].metrics"],
    ),
    {
      name: "insert a response with no metrics and no output before a response",
      document: inserting(
        inserting(document, 1, {
          source: "agent",
          content: [{ type: "text", text: "Second." }],
          metrics: { input_tokens: 3, output_tokens: 1 },
        }),
        1,
        { source: "agent", content: [{ type: "text", text: "First." }] },
      ),
      refused: ["steps[1]"],
    },
    {
      name: "insert a response with a call answered by an output before a response",
      document: inserting(
        inserting(document, 1, {
          source: "agent",
          content: [{ type: "text", text: "Second." }],
          metrics: { input_tokens: 3, output_tokens: 1 },
        }),
        1,
        {
          source: "agent",
          content: [{ type: "action", action_id: "call-a" }],
          actions: [
            { action_id: "call-a", name: "shell", arguments: { command: "x" }, output: [exited] },
          ],
        },
      ),
      refused: [],
    },
    // A usage record always writes an input and an output count, so a record lacking one, counting only verbatim's
    // namespace, or counting a negative zero (which JSON spells as 0) goes whole, and the model with it.
    at(
      "insert a response whose metrics lack the output count",
      {
        source: "agent",
        content: [{ type: "text", text: "Said." }],
        model: { name: "example-model" },
        metrics: { input_tokens: 3 },
      },
      ["steps[0].model", "steps[0].metrics"],
    ),
    at(
      "insert a response whose metrics carry verbatim's namespace alone",
      {
        source: "agent",
        content: [{ type: "text", text: "Said." }],
        metrics: { extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { x: 1 } } },
      },
      ["steps[0].metrics"],
    ),
    at(
      "insert a response whose input count is a negative zero",
      {
        source: "agent",
        content: [{ type: "text", text: "Said." }],
        metrics: { input_tokens: -0, output_tokens: 1 },
      },
      ["steps[0].metrics"],
    ),
    // An empty list reads back as none, and so does an empty arguments object; each goes by its path.
    at(
      "insert a response with an empty content list",
      { source: "agent", content: [], metrics: { input_tokens: 3, output_tokens: 1 } },
      ["steps[0].content"],
    ),
    at(
      "insert a response with an empty actions list",
      {
        source: "agent",
        content: [{ type: "text", text: "Said." }],
        actions: [],
        metrics: { input_tokens: 3, output_tokens: 1 },
      },
      ["steps[0].actions"],
    ),
    at("insert a user step with an empty content list", { source: "user", content: [] }, [
      "steps[0].content",
    ]),
    at(
      "insert a call with an empty arguments object",
      {
        source: "agent",
        content: [{ type: "action", action_id: "call-e" }],
        actions: [{ action_id: "call-e", name: "shell", arguments: {}, output: [exited] }],
        metrics: { input_tokens: 3, output_tokens: 1 },
      },
      ["steps[0].actions[0].arguments"],
    ),
    // A call's end rides on its output line; a call whose marker sits before an earlier call's goes whole with
    // its markers, since the reader places every call by its marker; a call no marker names stands after the content.
    at(
      "insert a call with an end and no output",
      {
        source: "agent",
        content: [{ type: "action", action_id: "call-t" }],
        actions: [
          {
            action_id: "call-t",
            name: "shell",
            arguments: { command: "pwd" },
            start_time: "2026-03-04T23:00:01.000Z",
            end_time: "2026-03-04T23:00:02.000Z",
          },
        ],
        metrics: { input_tokens: 3, output_tokens: 1 },
      },
      ["steps[0].actions[0].end_time"],
    ),
    // A call no part names stands after the content, where the reader gives its marker back.
    at(
      "insert a response whose only call no marker names",
      {
        source: "agent",
        content: [{ type: "text", text: "Checking." }],
        actions: [
          { action_id: "call-n", name: "shell", arguments: { command: "pwd" }, output: [exited] },
        ],
        metrics: { input_tokens: 3, output_tokens: 1 },
      },
      [],
    ),
    at(
      "insert a response with a call no marker names listed after a marked one",
      {
        source: "agent",
        content: [
          { type: "text", text: "Checking." },
          { type: "action", action_id: "call-m" },
        ],
        actions: [
          { action_id: "call-m", name: "shell", arguments: { command: "pwd" }, output: [exited] },
          { action_id: "call-n", name: "shell", arguments: { command: "ls" }, output: [exited] },
        ],
        metrics: { input_tokens: 3, output_tokens: 1 },
      },
      [],
    ),
    at(
      "insert a response with a call no marker names listed before a marked one",
      {
        source: "agent",
        content: [
          { type: "text", text: "Checking." },
          { type: "action", action_id: "call-m" },
        ],
        actions: [
          { action_id: "call-n", name: "shell", arguments: { command: "ls" }, output: [exited] },
          { action_id: "call-m", name: "shell", arguments: { command: "pwd" }, output: [exited] },
        ],
        metrics: { input_tokens: 3, output_tokens: 1 },
      },
      ["steps[0].actions[0]"],
    ),
    at(
      "insert a response whose markers sit out of the calls' order",
      {
        source: "agent",
        content: [
          { type: "action", action_id: "call-b" },
          { type: "action", action_id: "call-a" },
        ],
        actions: [
          { action_id: "call-a", name: "shell", arguments: { command: "a" }, output: [exited] },
          { action_id: "call-b", name: "shell", arguments: { command: "b" }, output: [exited] },
        ],
        metrics: { input_tokens: 3, output_tokens: 1 },
      },
      ["steps[0].content[1]", "steps[0].actions[0]"],
    ),
    // A compacted line holds its summary; a compaction naming none goes whole, an empty one standing in else.
    at("insert a compaction with no summary", { source: "system", compaction: {} }, ["steps[0]"]),
    // The rollout tells the harness's message from a person's by the role and the text's opening: a person's
    // step made of block texts alone, and the harness's user-role block beside a plain text, read back as the
    // other's, so each goes whole; a person's text that opens with the AGENTS.md heading and goes on stands.
    at(
      "insert a user step whose only text opens a harness block",
      {
        source: "user",
        content: [{ type: "text", text: "<environment_context>\n  <cwd>/x</cwd>" }],
      },
      ["steps[0]"],
    ),
    at(
      "insert a system step with a user-role block beside a plain text",
      {
        source: "system",
        content: [
          { type: "text", text: "<environment_context>\n  <cwd>/x</cwd>" },
          { type: "text", text: "And a note." },
        ],
      },
      ["steps[0]"],
    ),
    at(
      "insert a user step whose text opens with the AGENTS.md heading and goes on, beside a block",
      {
        source: "user",
        content: [
          { type: "text", text: AGENTS_CHECKLIST },
          { type: "text", text: "<environment_context>\n  <cwd>/x</cwd>" },
        ],
      },
      [],
    ),
    // JSON spells a negative zero as 0, so one anywhere the file is written goes by its path.
    at(
      "insert a call whose arguments hold a negative zero",
      {
        source: "agent",
        content: [{ type: "action", action_id: "call-z" }],
        actions: [
          { action_id: "call-z", name: "shell", arguments: { x: -0, y: 0 }, output: [exited] },
        ],
        metrics: { input_tokens: 3, output_tokens: 1 },
      },
      ["steps[0].actions[0].arguments.x"],
    ),
    // The rollout indexes usage records by response id: a second step naming one goes by its path and takes a
    // minted id.
    {
      name: "insert two responses naming one response id",
      document: inserting(
        inserting(document, 1, {
          source: "agent",
          content: [{ type: "text", text: "Second." }],
          metrics: { input_tokens: 3, output_tokens: 1, response_id: "resp_twice" },
        }),
        1,
        {
          source: "agent",
          content: [{ type: "text", text: "First." }],
          metrics: { input_tokens: 2, output_tokens: 1, response_id: "resp_twice" },
        },
      ),
      refused: ["steps[2].metrics.response_id"],
    },
    at(
      "insert a user step with an image by digest and a URL beside it",
      image({ ...pixel.source, uri: "https://example.com/dot.png" }),
      ["steps[0].content[0].source.uri"],
      pixel.document,
    ),
    at(
      "insert a user step with an image by digest sized otherwise",
      image({ ...pixel.source, size_bytes: 1 }),
      ["steps[0].content[0].source.size_bytes"],
      pixel.document,
    ),
    at(
      "insert a user step with an image by a digest the document holds no bytes for",
      image(pixel.source),
      ["steps[0].content[0]"],
    ),
    at(
      "insert a user step with an image by data URL typed otherwise",
      image({ uri: DOT_PNG_URL, media_type: "image/jpeg" }),
      ["steps[0].content[0]"],
    ),
    at(
      "insert a user step with an image by base64 data URL sized otherwise",
      image({ uri: DOT_PNG_URL, media_type: "image/png", size_bytes: 1 }),
      ["steps[0].content[0].source.size_bytes"],
    ),
    at(
      "insert a user step with an image by a data URL that is not base64, sized",
      image({ uri: "data:image/svg+xml,<svg/>", media_type: "image/svg+xml", size_bytes: 5 }),
      ["steps[0].content[0].source.size_bytes"],
    ),
    at(
      "insert a user step with an image by base64 data URL, typed and sized as its bytes",
      image({ uri: DOT_PNG_URL, media_type: "image/png", size_bytes: DOT_PNG.byteLength }),
      [],
    ),
    at(
      "insert a call whose exit line is followed by a typed URL image, errored false",
      exitedThenImage(false),
      ["steps[0].actions[0].output[1]", "steps[0].actions[0].errored"],
    ),
    at(
      "insert a call whose exit line is followed by a typed URL image, errored true",
      exitedThenImage(true),
      ["steps[0].actions[0].output[1]"],
    ),
    at(
      "insert a user step carrying a compaction and metrics",
      {
        source: "user",
        content: [{ type: "text", text: "Summed up." }],
        compaction: { summary: "s" },
        metrics: { input_tokens: 1, output_tokens: 1 },
      },
      ["steps[0].compaction", "steps[0].metrics"],
    ),
    at(
      "insert a failed call with a data part behind its exit line, errored false",
      failing(false),
      ["steps[0].actions[0].output[1]", "steps[0].actions[0].errored"],
    ),
    at("insert a failed call with a data part behind its exit line, errored true", failing(true), [
      "steps[0].actions[0].output[1]",
    ]),
    // The call's own error is under a record refused whole, so it is not named.
    at(
      "insert a user step with actions and a marker naming none of them",
      {
        source: "user",
        content: [
          { type: "action", action_id: "call-none" },
          { type: "text", text: "Do it." },
        ],
        actions: [
          {
            action_id: "call-u",
            name: "shell",
            arguments: { command: "x" },
            error: { message: "it broke" },
          },
        ],
      },
      ["steps[0].actions", "steps[0].content[0]"],
    ),
    at(
      "insert a user step with a reasoning part",
      {
        source: "user",
        content: [
          { type: "reasoning", reasoning: { text: "hm" } },
          { type: "text", text: "Hi." },
        ],
      },
      ["steps[0].content[0]"],
    ),
    at(
      "insert a response with a zero cache count",
      {
        source: "agent",
        content: [{ type: "text", text: "Counted." }],
        metrics: { input_tokens: 2, output_tokens: 1, cache_read_tokens: 0 },
      },
      ["steps[0].metrics.cache_read_tokens"],
    ),
    at(
      "insert a user step with an image by URL, typed and sized",
      image({ uri: "https://example.com/dot.png", media_type: "image/png", size_bytes: 68 }),
      ["steps[0].content[0]"],
    ),
    at(
      "insert a user step with an image by URL of the unknown type, sized",
      image({ uri: "https://example.com/dot.png", media_type: "image/*", size_bytes: 68 }),
      ["steps[0].content[0].source.size_bytes"],
    ),
    at(
      "insert a user step with an image by digest whose media type carries parameters",
      image({ ...pixel.source, media_type: "image/png;charset=binary" }),
      ["steps[0].content[0]"],
      pixel.document,
    ),
    // The blob's data URL is read back by the one decoder: a comma ends the head, a slash past the first or a
    // bare type is no media type, and a fragment mark (a token character) ends the URL, so none of these comes
    // back as given.
    at(
      "insert a user step with an image by digest whose media type carries a comma",
      image({ ...pixel.source, media_type: "image/png,extra" }),
      ["steps[0].content[0]"],
      pixel.document,
    ),
    at(
      "insert a user step with an image by digest whose media type has a second slash",
      image({ ...pixel.source, media_type: "image/a/b" }),
      ["steps[0].content[0]"],
      pixel.document,
    ),
    at(
      "insert a user step with an image by digest whose media type names no subtype",
      image({ ...pixel.source, media_type: "image/" }),
      ["steps[0].content[0]"],
      pixel.document,
    ),
    at(
      "insert a user step with an image by digest whose media type carries a fragment mark",
      image({ ...pixel.source, media_type: "image/a#b" }),
      ["steps[0].content[0]"],
      pixel.document,
    ),
    at(
      "insert a response with a marker naming no call, under another namespace's extension",
      {
        source: "agent",
        content: [
          { type: "text", text: "Ran." },
          { type: "action", action_id: "call-none", extensions: { "com.example": { k: 1 } } },
        ],
        metrics: { input_tokens: 3, output_tokens: 1 },
      },
      ["steps[0].content[1]"],
    ),
    at(
      "insert a user step carrying an extension under a namespace an identifier spells",
      {
        source: "user",
        content: [{ type: "text", text: "Hi." }],
        extensions: { example: { k: 1 } },
      },
      ["steps[0].extensions"],
    ),
    at(
      "insert a response with two markers naming one call",
      {
        source: "agent",
        content: [
          { type: "action", action_id: "call-r" },
          { type: "text", text: "Ran." },
          { type: "action", action_id: "call-r" },
        ],
        actions: [
          { action_id: "call-r", name: "shell", arguments: { command: "x" }, output: [exited] },
        ],
        metrics: { input_tokens: 3, output_tokens: 1 },
      },
      ["steps[0].content[2]"],
    ),
    // The base step is the source of the base instructions on the document the drops leave: a marked base text
    // on a compaction goes with the compaction's content, so the mirror is judged against the base step alone.
    {
      name: "insert a compaction carrying two marked base texts first",
      document: inserting(document, 0, {
        source: "system",
        compaction: { summary: "s" },
        content: [marked("Other instructions."), marked("More instructions.")],
      }),
      refused: ["steps[0].content"],
    },
    {
      name: "insert a compaction carrying one marked base text first",
      document: inserting(document, 0, {
        source: "system",
        compaction: { summary: "s" },
        content: [marked("Other instructions.")],
      }),
      refused: ["steps[0].content"],
    },
    // The compaction's marked text goes with its content; a mirror that matches it still contradicts the base
    // step that survives, so the mirror goes with the content wherever the fixture has a base step.
    {
      name: "insert a compaction carrying the mirror's text as a marked base text first",
      document: planted(
        inserting(document, 0, {
          source: "system",
          compaction: { summary: "s" },
          content: [marked("Other instructions.")],
        }),
        MIRROR_PATH,
        "Other instructions.",
      ),
      refused: ["steps[0].content", ...(baseAt === -1 ? [] : ["agent.system_instructions"])],
    },
    {
      name: "insert a response carrying the mirror's text as a marked base part, with no metrics, first",
      document: planted(
        inserting(
          inserting(document, 0, {
            source: "agent",
            content: [{ type: "text", text: "Second." }],
            metrics: { input_tokens: 3, output_tokens: 1 },
          }),
          0,
          { source: "agent", content: [marked("Other instructions.")] },
        ),
        MIRROR_PATH,
        "Other instructions.",
      ),
      refused: ["steps[0]", ...(baseAt === -1 ? [] : ["agent.system_instructions"])],
    },
    ...(custom === -1
      ? []
      : [
          {
            name: "give the retained custom call an argument past its input",
            document: replacing(document, custom, (step) => ({
              ...step,
              actions: (step.actions ?? []).map((action) => ({
                ...action,
                arguments: { ...action.arguments, extra: true },
              })),
            })),
            refused: [`steps[${custom}].actions[0].arguments.extra`],
          },
          {
            name: "give the retained custom call an argument under an empty key",
            document: replacing(document, custom, (step) => ({
              ...step,
              actions: (step.actions ?? []).map((action) => ({
                ...action,
                arguments: { ...action.arguments, "": true },
              })),
            })),
            refused: [`steps[${custom}].actions[0].arguments[""]`],
          },
          {
            name: "give the retained custom call an argument under a key with a dot",
            document: replacing(document, custom, (step) => ({
              ...step,
              actions: (step.actions ?? []).map((action) => ({
                ...action,
                arguments: { ...action.arguments, "x.y": 1 },
              })),
            })),
            refused: [`steps[${custom}].actions[0].arguments["x.y"]`],
          },
          {
            name: "give the retained custom call an input that is no string",
            document: replacing(document, custom, (step) => ({
              ...step,
              actions: (step.actions ?? []).map((action) => ({
                ...action,
                arguments: { input: { x: 1 } },
              })),
            })),
            // The call gone, the reasoning item is the last the step writes, and it carries no status for `tools`.
            refused: [
              `steps[${custom}].actions`,
              `steps[${custom}].content[${customMarker}]`,
              `steps[${custom}].extensions["${VERBATIM_EXTENSION_NAMESPACE}"].items[1]`,
              `steps[${custom}].stop_reason`,
            ],
          },
          {
            name: "delete the retained custom call's arguments",
            document: replacing(document, custom, (step) => ({
              ...step,
              actions: (step.actions ?? []).map((action) => omit(action, ["arguments"])),
            })),
            refused: [
              `steps[${custom}].actions`,
              `steps[${custom}].content[${customMarker}]`,
              `steps[${custom}].extensions["${VERBATIM_EXTENSION_NAMESPACE}"].items[1]`,
              `steps[${custom}].stop_reason`,
            ],
          },
          {
            name: "mark the retained custom call twice and take its input away",
            document: replacing(document, custom, (step) => ({
              ...step,
              content: [
                ...(step.content ?? []),
                { type: "action", action_id: step.actions?.[0]?.action_id ?? "" },
              ],
              actions: (step.actions ?? []).map((action) => omit(action, ["arguments"])),
            })),
            refused: [
              `steps[${custom}].actions`,
              `steps[${custom}].content[${customMarker}]`,
              `steps[${custom}].content[${stepsOf(document)[custom]?.content?.length}]`,
              `steps[${custom}].extensions["${VERBATIM_EXTENSION_NAMESPACE}"].items[1]`,
              `steps[${custom}].stop_reason`,
            ],
          },
        ]),
  ];
}

/** Every case the vocabulary yields for one fixture, by family. */
// A kept compaction claims its response id and its kept summary's id together (checkStepIds): a summary id a
// kept item carries takes the compaction whole, and a compaction so refused claims neither, so a later response
// carrying its response id stands. The fixture's compaction names the response of the usage record before it,
// its summary reply's, as Codex records the pair (GAPS `compaction-usage`): one response, which every case of
// the vocabulary carries through. The controls: the compaction given an earlier response's id is a duplicate
// that takes it whole, and a later response given the pair's id is the duplicate itself.
function compactionCases(document: SessionDocument, steps: readonly Step[]): Case[] {
  return steps.flatMap((step, at): Case[] => {
    const kept = extensionOf<CompactionExtension>(step)?.compacted;
    if (kept === undefined) return [];

    const history = kept.payload.replacement_history;
    const summaryAt = history.length - 1;
    const retained = history.map(itemId).find((id, index) => index !== summaryAt && spelledId(id));
    const laterAt = steps.findIndex((s, i) => i > at && s.metrics?.response_id !== undefined);
    const later = steps[laterAt]?.metrics?.response_id;
    const pair = kept.payload.compaction_response_id;
    const earlier = steps
      .slice(0, at)
      .map((s) => s.metrics?.response_id)
      .findLast((id) => id !== undefined && id !== pair);
    if (retained === undefined || later === undefined) return [];

    const payload = [
      "trajectories",
      0,
      "steps",
      at,
      "extensions",
      VERBATIM_EXTENSION_NAMESPACE,
      "compacted",
      "payload",
    ];
    const collided = planted(
      document,
      [...payload, "replacement_history", summaryAt, "id"],
      retained,
    );
    const earlierCase: Case[] =
      earlier === undefined
        ? []
        : [
            {
              name: `step ${at}: set the compaction's response id to an earlier response's`,
              document: planted(document, [...payload, "compaction_response_id"], earlier),
              refused: [`steps[${at}].extensions`],
            },
          ];

    return [
      {
        name: `step ${at}: set the kept summary's id to a kept item's`,
        document: collided,
        refused: [`steps[${at}].extensions`],
      },
      {
        name: `step ${at}: set the kept summary's id to a kept item's and the response id to a later response's`,
        document: planted(collided, [...payload, "compaction_response_id"], later),
        refused: [`steps[${at}].extensions`],
      },
      ...earlierCase,
      {
        name: `step ${laterAt}: set a later response's id to the compaction's, its summary reply's`,
        document: replacing(document, laterAt, (s) => ({
          ...s,
          metrics: { ...s.metrics, response_id: pair },
        })),
        refused: [`steps[${laterAt}].metrics.response_id`],
      },
    ];
  });
}

function casesOf(document: SessionDocument): Record<string, Case[]> {
  const steps = stepsOf(document);

  return {
    compaction: compactionCases(document, steps),
    scalars: steps.flatMap((step, at) => scalarCases(document, at, step)),
    metrics: steps.flatMap((step, at) => metricsCases(document, at, step)),
    parts: steps.flatMap((step, at) => partCases(document, at, step)),
    actions: steps.flatMap((step, at) => actionCases(document, at, step)),
    list: listCases(document, steps.length),
    trajectory: trajectoryCases(document),
    atif: atifCases(document),
    kinds: kindCases(document),
  };
}

const DOCUMENTS = new Map(
  await Promise.all(ROLLOUTS.map(async (name) => [name, await readFixtureDocument(name)] as const)),
);
// Codex 0.180.0 stores no base developer item on its ordinary route, so no fixture carries a base step;
// one document carries a fresh one, so the families keyed on a marked base part (its deletion, its mirror) keep
// their cases.
const TEXT_TURN_DOCUMENT = DOCUMENTS.get("text-turn.jsonl");
if (TEXT_TURN_DOCUMENT === undefined) throw new Error("no text-turn document");
DOCUMENTS.set(
  "text-turn.jsonl with a base step",
  inserting(TEXT_TURN_DOCUMENT, 0, baseStep("You are an example coding agent.")),
);
// A reverted thread's lineage: every edit crosses or lands beside the cut between its two files.
DOCUMENTS.set("reverted pair", await readFixtureDocument(join("reverted", REVERTED.child)));
const VOCABULARY = [...DOCUMENTS].map(([name, document]) => [name, casesOf(document)] as const);

test("every family yields cases for every fixture that has the shape it edits", () => {
  for (const [name, families] of VOCABULARY) {
    const document = DOCUMENTS.get(name);
    if (document === undefined) throw new Error(`no document for ${name}`);

    const steps = stepsOf(document);
    const has = {
      // A kept compaction followed by a response: the collision cases need both.
      compaction: steps.some(
        (step, at) =>
          extensionOf<CompactionExtension>(step)?.compacted !== undefined &&
          steps.slice(at + 1).some((later) => later.metrics?.response_id !== undefined),
      ),
      scalars: steps.length > 0,
      metrics: steps.some((step) => step.source === "agent"),
      parts: steps.some((step) => (step.content?.length ?? 0) > 0),
      actions: steps.some((step) => (step.actions?.length ?? 0) > 0),
      list: true,
      trajectory: true,
      atif: true,
      kinds: true,
    };
    for (const [family, cases] of Object.entries(families)) {
      expect([name, family, cases.length > 0]).toEqual([
        name,
        family,
        has[family as keyof typeof has],
      ]);
    }
  }
});

for (const [name, families] of VOCABULARY) {
  const fixture = DOCUMENTS.get(name);
  if (fixture === undefined) throw new Error(`no document for ${name}`);
  const profile = profileFor(fixture);
  for (const [family, cases] of Object.entries(families)) {
    test(`${name}: every ${family} edit alone writes a file that holds the invariants, reads back as edited, and derives the same request`, async () => {
      await withHome(async (home) => {
        for (const [index, { name: caseName, document, refused }] of cases.entries()) {
          try {
            await runCase(join(home, String(index)), document, refused, undefined, profile);
          } catch (error) {
            throw new Error(`${caseName}: ${(error as Error).message}`, { cause: error });
          }
        }
      });
    });
  }
}

// A document of the harness's steps alone writes no turn context, so the name goes by its path and a record of
// the name alone folds whole; an empty provider beside it goes by its path, the record emptied of both folding
// whole. The session record's end and rollup, derived from the steps gone, go by their paths. One edit of the
// foreign fixture, so each model runs once.
test("the harness's steps alone, the agent naming a model with and without an empty provider: the record folds whole", async () => {
  const alone = withSteps(foreign("text-turn.atif.jsonl"), () => [
    { source: "system", content: [{ type: "text", text: "You are terse." }] },
  ]);
  const models = [{ name: "example-model" }, { name: "example-model", provider: "" }];
  await withHome(async (home) => {
    for (const [index, model] of models.entries()) {
      await runCase(
        join(home, String(index)),
        planted(alone, ["trajectories", 0, "trajectory", "agent", "model"], model),
        ["agent.model", "sessions[0].session.end_time", "sessions[0].session.final_metrics"],
      );
    }
  });
});
