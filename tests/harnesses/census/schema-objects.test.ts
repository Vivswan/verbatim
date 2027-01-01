// The schema census's helper pinned on a schema small enough to name every node by hand, then taken over the
// repository's own retained-record schemas with the records their census fixtures hold: a construct a schema
// gains that the walk does not follow, a union it resolves wrongly, or a record root mapped wrongly would
// otherwise surface only as a plug-in census that passes with a gap.
import { expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";
import type { AtifTrajectory, ContentPart, Step } from "../../../src/atif/document/records.ts";
import { VERBATIM_EXTENSION_NAMESPACE } from "../../../src/atif/document/records.ts";
import { readSession } from "../../../src/harnesses/claude-code/session/read.ts";
import claudeCode from "../../../src/harnesses/claude-code/store/record.schema.json" with {
  type: "json",
};
import { read } from "../../../src/harnesses/codex/session/read.ts";
import extension from "../../../src/harnesses/codex/store/extension.schema.json" with {
  type: "json",
};
import rollout from "../../../src/harnesses/codex/store/rollout.schema.json" with { type: "json" };
import { isKeptRecord } from "../../../src/harnesses/codex/store/util.ts";
import { RECORD_SCHEMA } from "../../../src/harnesses/opencode/store/record-schema.ts";
import { isJsonObject, type JsonObject, type JsonValue } from "../../../src/shared/json.ts";
import { STORE_CAP } from "../../helpers/host/constants.ts";
import { FULL_SESSION } from "../claude-code/harness/fixtures.ts";
import { FIXTURES } from "../codex/harness/fixtures.ts";
import { fixtureDocument } from "../opencode/harness/store.ts";
import { type RecordSchemas, schemaObjects, uncoveredObjects } from "./schema-objects.ts";

setDefaultTimeout(STORE_CAP);

const NS = VERBATIM_EXTENSION_NAMESPACE;
// The `then` keyword by a computed key: biome refuses a literal `then` member as a thenable's.
const THEN = "then";
// A JSON module's type gives an array of unlike objects optional `undefined` members, which no JSON value has,
// so each schema is taken as the JSON it is, as the opencode loader takes its own.
const ROLLOUT = rollout as unknown as JsonObject;
const EXTENSION = extension as unknown as JsonObject;
const CLAUDE_CODE_SCHEMA = claudeCode as unknown as JsonObject;

// A record of animals, each a discriminated union through $ref with a map of tags, a pair that is a tuple head and
// a tail, an allOf beside the properties, and a note whose if selects then or else.
const ZOO: JsonObject = {
  $defs: {
    record: {
      type: "object",
      required: ["animals", "pair"],
      properties: {
        animals: { type: "array", items: { $ref: "#/$defs/animal" } },
        pair: {
          type: "array",
          prefixItems: [{ $ref: "#/$defs/home" }],
          items: { $ref: "#/$defs/tag" },
        },
        note: {
          if: { type: "object", required: ["kind"], properties: { kind: { const: "loud" } } },
          [THEN]: {
            type: "object",
            properties: { kind: { const: "loud" }, decibels: { type: "number" } },
          },
          else: { type: "object", properties: { kind: { const: "quiet" } } },
        },
      },
      allOf: [
        {
          type: "object",
          properties: {
            note: { type: "object", required: ["kind"], properties: { kind: { type: "string" } } },
          },
        },
      ],
      additionalProperties: false,
    },
    animal: {
      type: "object",
      required: ["kind"],
      properties: {
        kind: { type: "string" },
        tags: { type: "object", additionalProperties: { $ref: "#/$defs/tag" } },
      },
      discriminator: { propertyName: "kind" },
      oneOf: [{ $ref: "#/$defs/cat" }, { $ref: "#/$defs/dog" }],
    },
    cat: {
      type: "object",
      properties: { kind: { const: "cat" }, home: { $ref: "#/$defs/home" } },
    },
    dog: { type: "object", properties: { kind: { const: "dog" } } },
    home: {
      type: "object",
      required: ["street"],
      properties: { street: { type: "string" } },
      additionalProperties: false,
    },
    tag: { type: "object", properties: { text: { type: "string" } }, additionalProperties: false },
  },
};
const ZOO_ROOT = "zoo#/$defs/record";
const ZOO_SCHEMAS: RecordSchemas = { documents: { zoo: ZOO }, roots: [ZOO_ROOT] };
const QUIET: JsonValue = {
  animals: [{ kind: "cat", home: { street: "Elm" }, tags: { pet: { text: "soft" } } }],
  pair: [{ street: "Oak" }],
  note: { kind: "quiet" },
};
const LOUD: JsonValue = {
  animals: [{ kind: "dog" }],
  pair: [{ street: "Oak" }, { text: "tail" }],
  note: { kind: "loud", decibels: 90 },
};
const CLAUDE_CODE = claudeCode.$id;
const OPENCODE = RECORD_SCHEMA.$id;
const CODEX_ROOTS: Readonly<Partial<Record<SiteKind, string>>> = {
  step: "extension#/$defs/step",
  part: "extension#/$defs/part",
  action: "extension#/$defs/action",
};
const CLAUDE_CODE_ROOTS: Readonly<Partial<Record<SiteKind, string>>> = {
  header: "trajectoryRecord",
  part: "partRecord",
  output: "partRecord",
  action: "resultRecord",
};

type SiteKind = "header" | "step" | "part" | "action" | "output";

/** A holder of verbatim's namespace in a document, with the step and the part it sits on where it does. */
interface Site {
  readonly kind: SiteKind;
  readonly owner: { readonly extensions?: Readonly<Record<string, unknown>> };
  readonly step: Step | undefined;
  readonly part: ContentPart | undefined;
}

/** A root the records are held to, and what the census must find of it. */
interface Census {
  readonly name: string;
  readonly schemas: RecordSchemas;

  /** Nodes a reader of the schema expects declared; among them the one the ruling found no fixture reached. */
  readonly declares: readonly string[];

  /** Nodes the roots never reach (the reader's own row rule, a union holder with no properties, an `if`). */
  readonly omits: readonly string[];

  /** Nodes the census fixtures reach today and always will: the record roots. */
  readonly reaches: readonly string[];

  readonly records: () => Promise<(readonly [string, JsonValue])[]>;
}

function* stepSites(step: Step): Generator<Site> {
  yield { kind: "step", owner: step, step, part: undefined };
  for (const part of step.content ?? []) yield { kind: "part", owner: part, step, part };
  for (const action of step.actions ?? []) {
    yield { kind: "action", owner: action, step, part: undefined };
    for (const part of action.output ?? []) yield { kind: "output", owner: part, step, part };
  }
}

function* sitesOf(document: AtifTrajectory): Generator<Site> {
  for (const entry of document.trajectories) {
    yield { kind: "header", owner: entry.trajectory, step: undefined, part: undefined };
    for (const step of entry.steps) yield* stepSites(step);
  }
}

// The records of a document's holders: each payload under verbatim's namespace with the root `held` gives it, none
// for a holder the reader keeps no record on.
function recordsOf(
  document: AtifTrajectory,
  held: (site: Site, payload: JsonObject) => readonly [string, JsonValue] | undefined,
): (readonly [string, JsonValue])[] {
  const records: (readonly [string, JsonValue])[] = [];
  for (const site of sitesOf(document)) {
    const payload = site.owner.extensions?.[NS];
    if (!isJsonObject(payload)) continue;

    const record = held(site, payload);
    if (record !== undefined) records.push(record);
  }

  return records;
}

// The rollout record, kept as a document extension record, and the step, part, and call records of the four
// rollouts the codex census walks.
async function codexRecords(): Promise<(readonly [string, JsonValue])[]> {
  const records: (readonly [string, JsonValue])[] = [];
  const rollouts = ["text-turn", "tool-calls", "reasoning-and-custom-tool", "compaction"];
  for (const name of rollouts) {
    const document = await read(join(FIXTURES, `${name}.jsonl`));
    const id = document.trajectory.trajectories[0]?.trajectory_id ?? "";
    const kept = document.trajectory.extensions.find((record) => isKeptRecord(record, id));
    if (kept !== undefined) records.push(["extension#/$defs/trajectory", kept.extension.data]);
    records.push(
      ...recordsOf(document.trajectory, (site, payload) => {
        const root = CODEX_ROOTS[site.kind];

        return root === undefined ? undefined : [root, payload];
      }),
    );
  }

  return records;
}

// The record kind the claude-code reader hangs on a step, as its walk judges it (recordKindOf).
function claudeCodeStepRoot(step: Step): string {
  if (step.source === "agent") return "responseRecord";
  if (step.source === "user" || step.compaction === undefined) return "personRecord";

  return "compactionRecord";
}

// The claude-code full fixture's records: a part's whole payload, every other holder's `record`.
async function claudeCodeRecords(): Promise<(readonly [string, JsonValue])[]> {
  return recordsOf((await readSession(FULL_SESSION)).trajectory, (site, payload) => {
    const definition =
      site.kind === "step" && site.step !== undefined
        ? claudeCodeStepRoot(site.step)
        : CLAUDE_CODE_ROOTS[site.kind];
    const value = definition === "partRecord" ? payload : payload.record;
    if (definition === undefined || value === undefined) return undefined;

    return [`${CLAUDE_CODE}#/$defs/${definition}`, value];
  });
}

// The record kind the opencode reader hangs on a holder, as its walk judges it (stepRecordKind, partRecordKind,
// and the tool and session kinds): none on a system step with no compaction, or a part off an agent step.
function opencodeRoot(site: Site): string | undefined {
  const { kind, step, part } = site;
  if (kind === "header") return "session";
  if (kind === "action") return "tool";
  if (step === undefined || kind === "output") return undefined;
  if (kind === "step") {
    if (step.source === "system") return step.compaction === undefined ? undefined : "compaction";

    return step.source === "user" ? "user" : "assistant";
  }
  if (step.source !== "agent") return undefined;
  if (part?.type === "text") return "text";

  return part?.type === "data" ? "reasoning" : undefined;
}

async function opencodeRecords(): Promise<(readonly [string, JsonValue])[]> {
  const document = await fixtureDocument();

  return recordsOf(document.trajectory, (site, payload) => {
    const kind = opencodeRoot(site);
    const record = payload.record;
    if (kind === undefined || record === undefined) return undefined;

    return [`${OPENCODE}#/$defs/${kind}`, record];
  });
}

const CENSUSES: readonly Census[] = [
  {
    name: "codex",
    schemas: {
      documents: { rollout: ROLLOUT, extension: EXTENSION },
      roots: ["step", "action", "part", "trajectory"].map((kind) => `extension#/$defs/${kind}`),
      // The `line` union lists a response item line and a compacted line, which the context lines' `type` enum
      // keeps out of a trajectory record; their payloads are reached through a kept item and a kept compaction.
      except: ["rollout#/$defs/responseItemLine", "rollout#/$defs/compactedLine"],
    },
    declares: [
      "rollout#/$defs/reasoningTextPart",
      "rollout#/$defs/messagePart/oneOf/2",
      "rollout#/$defs/compactedLine/properties/payload",
      "extension#/$defs/step/oneOf/1",
    ],
    omits: [
      "rollout#/$defs/responseItemLine",
      "rollout#/$defs/compactedLine",
      "rollout#/$defs/eventMsgLine/properties/payload/if",
    ],
    reaches: [
      "extension#/$defs/trajectory",
      "extension#/$defs/step/oneOf/0",
      "extension#/$defs/part",
      "extension#/$defs/action",
      "rollout#/$defs/line",
    ],
    records: codexRecords,
  },
  {
    name: "claude-code",
    schemas: {
      documents: { [CLAUDE_CODE]: CLAUDE_CODE_SCHEMA },
      roots: [
        "responseRecord",
        "compactionRecord",
        "personRecord",
        "resultRecord",
        "trajectoryRecord",
        "partRecord",
      ].map((definition) => `${CLAUDE_CODE}#/$defs/${definition}`),
    },
    declares: [
      `${CLAUDE_CODE}#/$defs/identityBlock/else`,
      `${CLAUDE_CODE}#/$defs/apiRequestBlobRow`,
      `${CLAUDE_CODE}#/$defs/compactionRecord/properties/entries/prefixItems/0/allOf/1`,
    ],
    omits: [`${CLAUDE_CODE}#/$defs/sideRow/allOf/1/if`],
    reaches: [
      `${CLAUDE_CODE}#/$defs/responseRecord`,
      `${CLAUDE_CODE}#/$defs/compactionRecord`,
      `${CLAUDE_CODE}#/$defs/personRecord`,
      `${CLAUDE_CODE}#/$defs/resultRecord`,
      `${CLAUDE_CODE}#/$defs/trajectoryRecord`,
      `${CLAUDE_CODE}#/$defs/partRecord`,
    ],
    records: claudeCodeRecords,
  },
  {
    name: "opencode",
    schemas: {
      documents: { [OPENCODE]: RECORD_SCHEMA as unknown as JsonObject },
      roots: ["session", "user", "assistant", "compaction", "text", "reasoning", "tool"].map(
        (kind) => `${OPENCODE}#/$defs/${kind}`,
      ),
    },
    declares: [
      `${OPENCODE}#/$defs/compaction/oneOf/0`,
      `${OPENCODE}#/$defs/ToolState/oneOf/2`,
      `${OPENCODE}#/$defs/UserFile`,
    ],
    omits: [`${OPENCODE}#/$defs/FileSource`, `${OPENCODE}#/$defs/text/oneOf/0`],
    reaches: [
      `${OPENCODE}#/$defs/session`,
      `${OPENCODE}#/$defs/user`,
      `${OPENCODE}#/$defs/assistant`,
      `${OPENCODE}#/$defs/text`,
      `${OPENCODE}#/$defs/tool`,
      `${OPENCODE}#/$defs/MessageModel`,
    ],
    records: opencodeRecords,
  },
];

test("the declared set is every node with properties the root reaches, by pointer, an if left out", () => {
  expect([...schemaObjects(ZOO_SCHEMAS).declared].sort()).toEqual([
    "zoo#/$defs/animal",
    "zoo#/$defs/cat",
    "zoo#/$defs/dog",
    "zoo#/$defs/home",
    "zoo#/$defs/record",
    "zoo#/$defs/record/allOf/0",
    "zoo#/$defs/record/allOf/0/properties/note",
    "zoo#/$defs/record/properties/note/else",
    "zoo#/$defs/record/properties/note/then",
    "zoo#/$defs/tag",
  ]);
});

test("a record reaches the branch it fits and the $ref behind it, a map's values, a tuple's head and tail, the allOf, and the branch its if selects", () => {
  const zoo = schemaObjects(ZOO_SCHEMAS);
  expect([...zoo.reached(ZOO_ROOT, QUIET)].sort()).toEqual([
    "zoo#/$defs/animal",
    "zoo#/$defs/cat",
    "zoo#/$defs/home",
    "zoo#/$defs/record",
    "zoo#/$defs/record/allOf/0",
    "zoo#/$defs/record/allOf/0/properties/note",
    "zoo#/$defs/record/properties/note/else",
    "zoo#/$defs/tag",
  ]);
  expect(uncoveredObjects(zoo, [[ZOO_ROOT, QUIET]])).toEqual([
    "zoo#/$defs/dog",
    "zoo#/$defs/record/properties/note/then",
  ]);
  expect(
    uncoveredObjects(zoo, [
      [ZOO_ROOT, QUIET],
      [ZOO_ROOT, LOUD],
    ]),
  ).toEqual([]);
});

test("a value that does not fit its root is refused, not walked", () => {
  const zoo = schemaObjects(ZOO_SCHEMAS);
  expect(() => zoo.reached(ZOO_ROOT, { animals: [{ kind: "cow" }], pair: [] })).toThrow(
    "does not fit zoo#/$defs/record",
  );
});

test("an exception leaves the declared set, and one naming no declared node is refused", () => {
  const less = schemaObjects({ ...ZOO_SCHEMAS, except: ["zoo#/$defs/dog"] });
  expect(less.declared.has("zoo#/$defs/dog")).toBe(false);
  expect(uncoveredObjects(less, [[ZOO_ROOT, QUIET]])).toEqual([
    "zoo#/$defs/record/properties/note/then",
  ]);
  expect(() => schemaObjects({ ...ZOO_SCHEMAS, except: ["zoo#/$defs/cow"] })).toThrow(
    "zoo#/$defs/cow is no declared object node",
  );
});

test("a construct the walk does not follow is refused by its pointer", () => {
  const bad: JsonObject = {
    $defs: { root: { type: "object", patternProperties: { "^x": { type: "object" } } } },
  };
  expect(() => schemaObjects({ documents: { bad }, roots: ["bad#/$defs/root"] })).toThrow(
    "bad#/$defs/root: patternProperties",
  );
});

test.each(CENSUSES)(
  "$name: the helper takes the schema whole, and the census fixtures' records fit their roots and reach declared nodes alone",
  async ({ schemas, declares, omits, reaches, records }) => {
    const objects = schemaObjects(schemas);
    expect(declares.filter((ref) => !objects.declared.has(ref))).toEqual([]);
    expect(omits.filter((ref) => objects.declared.has(ref))).toEqual([]);

    const reached = new Set<string>();
    for (const [root, value] of await records()) {
      for (const ref of objects.reached(root, value)) reached.add(ref);
    }

    expect([...reached].filter((ref) => !objects.declared.has(ref))).toEqual([]);
    expect(reaches.filter((ref) => !reached.has(ref))).toEqual([]);
  },
);
