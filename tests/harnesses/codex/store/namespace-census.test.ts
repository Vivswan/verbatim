// The census of verbatim's namespace over every holder the ATIF schema gives an extensions map: a payload there
// is a record the reader wrote or it goes by its path on the first pass, whatever it is (a key the reader never
// wrote, an empty record, no record at all), named at the namespace's path folded, at the key the record schema
// names, or by an ancestor the walk refuses whole; the reduced document writes and reads back. Nothing under the
// namespace is dropped in silence.
import { expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";
import { updateInUnsafe } from "@thi.ng/paths";
import {
  type AtifTrajectory,
  type Step,
  VERBATIM_EXTENSION_NAMESPACE,
} from "../../../../src/atif/document/records.ts";
import { unsupportedFields } from "../../../../src/harnesses/codex/walk/walk.ts";
import type { SessionDocument } from "../../../../src/harnesses/contract/records/records.ts";
import {
  type FieldKey,
  fieldKeys,
  fieldPath,
} from "../../../../src/harnesses/contract/walk/paths.ts";
import { foldEmptied } from "../../../../src/harnesses/contract/walk/walk.ts";
import type { JsonValue } from "../../../../src/shared/json.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { type AtifShape, atifFields } from "../../census/atif-schema.ts";
import {
  expectCoveredByPosition,
  extensionHolders,
  NAMESPACE_PAYLOADS,
  namespacePath,
  plantedKey,
} from "../../census/namespace-census.ts";
import { placed } from "../../census/placed.ts";
import { covered } from "../../census/record-census.ts";
import { readFixtureDocument, replacing, stepsOf, withHome } from "../harness/fixtures.ts";
import { runCase } from "../walk/differential.ts";

setDefaultTimeout(STORE_CAP);

// Where each shape's holder sits on the fixtures: a step with metrics and a model, the compaction step for a
// compaction, the step with a call for an action, the root for the trajectory and the agent.
function siteOf(
  documents: Readonly<Record<string, SessionDocument>>,
  shape: AtifShape,
  keys: readonly FieldKey[],
): { readonly document: SessionDocument; readonly at: number } {
  const compaction = documents.compaction as SessionDocument;
  const toolCalls = documents.toolCalls as SessionDocument;
  if (shape === "action") {
    return {
      document: toolCalls,
      at: stepsOf(toolCalls).findIndex((step) => (step.actions ?? []).length > 0),
    };
  }
  if (keys[0] === "compaction") {
    return {
      document: compaction,
      at: stepsOf(compaction).findIndex((step) => step.compaction !== undefined),
    };
  }

  return {
    document: toolCalls,
    at: stepsOf(toolCalls).findIndex((step) => step.source === "agent"),
  };
}

// The document with `payload` under verbatim's namespace at the holder the field names.
function withPayload(
  site: { readonly document: SessionDocument; readonly at: number },
  shape: AtifShape,
  keys: readonly FieldKey[],
  payload: JsonValue,
): SessionDocument {
  const leaf = { [VERBATIM_EXTENSION_NAMESPACE]: payload };
  const { document, at } = site;
  if (shape === "step") {
    return replacing(document, at, (step) => placed(step, keys, leaf) as unknown as Step);
  }
  if (shape === "action") {
    return replacing(document, at, (step) =>
      updateInUnsafe(step, ["actions", 0], (action: unknown) => placed(action, keys, leaf)),
    );
  }

  const [root, ...rest] = document.trajectory.trajectories;
  if (root === undefined) throw new Error("no trajectory");
  const header =
    shape === "agent"
      ? { ...root.trajectory, agent: placed(root.trajectory.agent, keys, leaf) }
      : placed(root.trajectory, keys, leaf);

  return {
    ...document,
    trajectory: {
      ...document.trajectory,
      trajectories: [{ ...root, trajectory: header as unknown as typeof root.trajectory }, ...rest],
    },
  };
}

// The path of the holder's extensions map on the document, as the refusal spells it.
function extensionsPath(shape: AtifShape, at: number, keys: readonly FieldKey[]): string {
  if (shape === "trajectory") return fieldPath(...keys);
  if (shape === "agent") return fieldPath("agent", ...keys);
  if (shape === "action") return fieldPath("steps", at, "actions", 0, ...keys);

  return fieldPath("steps", at, ...keys);
}

test("a payload under verbatim's namespace at any holder the schema gives extensions is named on the first pass: a key the reader never wrote, an empty record, no record", async () => {
  const documents = {
    toolCalls: await readFixtureDocument("tool-calls.jsonl"),
    compaction: await readFixtureDocument("compaction.jsonl"),
  };
  const holders = extensionHolders();
  const fields = atifFields().filter((field) => holders.includes(field.path));
  await withHome(async (home) => {
    for (const field of fields) {
      const site = siteOf(documents, field.shape, field.keys);
      for (const [kind, payload] of NAMESPACE_PAYLOADS) {
        const name = `${field.path} ${kind}`;
        const edited = withPayload(site, field.shape, field.keys, payload);
        const target = namespacePath(extensionsPath(field.shape, site.at, field.keys));
        const named = [
          ...new Set(
            foldEmptied(edited.trajectory, unsupportedFields(edited.trajectory, edited.blobs)).map(
              (own) => own.path,
            ),
          ),
        ];
        expect([name, covered(named, fieldKeys(target), plantedKey(payload))]).toEqual([
          name,
          true,
        ]);
        try {
          await runCase(join(home, name.replaceAll(/[^a-z0-9]+/g, "-")), edited);
        } catch (error) {
          throw new Error(`${name}: ${(error as Error).message}`, { cause: error });
        }
      }
    }
  });
});

test("an empty extensions map under a modified_fields entry named arguments is covered on pass one", async () => {
  const document = await readFixtureDocument("tool-calls.jsonl");
  const walk = (reduced: AtifTrajectory) => unsupportedFields(reduced, document.blobs);
  expectCoveredByPosition(walk, document.trajectory);
});
