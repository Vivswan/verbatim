// Each case of edit-anything.ts written, read back, and compared step for step and as the conversation the harness
// would send, and verbatim's namespace held at every holder kind the schema gives extensions. A writer that
// restored a field from its record instead of the step, left a reference on a row that is gone, dropped a field in
// silence, or refused twice would show here.
import { expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";
import { setInUnsafe } from "@thi.ng/paths";
import type { AtifTrajectory, TrajectoryWithSteps } from "../../../../src/atif/document/records.ts";
import { VERBATIM_EXTENSION_NAMESPACE } from "../../../../src/atif/document/records.ts";
import { readSession } from "../../../../src/harnesses/claude-code/session/read.ts";
import { unsupportedFields } from "../../../../src/harnesses/claude-code/walk/walk.ts";
import type { SessionDocument } from "../../../../src/harnesses/contract/records/records.ts";
import {
  type FieldKey,
  fieldKeys,
  fieldPath,
} from "../../../../src/harnesses/contract/walk/paths.ts";
import { UnsupportedFieldsError } from "../../../../src/harnesses/contract/walk/walk.ts";
import { expectOnePass } from "../../../helpers/contract/one-pass.ts";
import { placedAt } from "../../../helpers/contract/placement.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { type AtifField, type AtifShape, atifFields, shaped } from "../../census/atif-schema.ts";
import {
  expectCoveredByPosition,
  extensionHolders,
  NAMESPACE_PAYLOADS,
  namespacePath,
  plantedKey,
} from "../../census/namespace-census.ts";
import { covered } from "../../census/record-census.ts";
import { profile, WORKSPACE, withScratch, writeChecked } from "../harness/fixtures.ts";
import {
  carriedHeaderOf,
  carriedHeaderWithOwn,
  cases,
  conversationOf,
  DERIVED_HEADER,
  exposedOf,
  foldedPaths,
  linksOf,
  linksWithOwn,
  type Mutation,
  read,
  ruleRefusals,
  withAdded,
  withAt,
  withOwn,
} from "./edit-anything.ts";

setDefaultTimeout(STORE_CAP);

/** What one write did: the files, the typed refusal, or the error. */
type Outcome =
  | { readonly kind: "written"; readonly paths: readonly string[] }
  | { readonly kind: "unsupported"; readonly error: UnsupportedFieldsError }
  | { readonly kind: "error"; readonly error: Error };

async function attempt(document: SessionDocument, home: string): Promise<Outcome> {
  try {
    return {
      kind: "written",
      paths: (await writeChecked(document, profile(), placedAt(home, WORKSPACE))).paths,
    };
  } catch (error) {
    if (error instanceof UnsupportedFieldsError) return { kind: "unsupported", error };
    if (error instanceof Error) return { kind: "error", error };
    throw error;
  }
}

// A typed refusal names exactly what the mutation called for and what the walk's rules refuse beside it, else
// only header fields the mutation left no row to answer for; the document without those paths is then written,
// and a second typed refusal is a defect.
async function stripped(
  document: SessionDocument,
  outcome: Outcome,
  mutation: Mutation,
  home: string,
): Promise<{ readonly document: SessionDocument; readonly outcome: Outcome }> {
  const due = foldedPaths(document.trajectory, ruleRefusals(document, mutation.unsupported ?? []));
  if (outcome.kind !== "unsupported") {
    expect(due, "written, though the store has no place for a field of it").toEqual([]);
    return { document, outcome };
  }

  const paths = outcome.error.paths;
  // A header field a row answers for may go beside the due paths, when the row it was read from goes.
  const beside = paths.filter((path) => DERIVED_HEADER.test(path) && !due.includes(path));
  expect(paths.filter((path) => !beside.includes(path)).toSorted(), outcome.error.message).toEqual(
    due.toSorted(),
  );

  // The one-pass contract: the refusal is the walk's own first pass, nothing in it under another path, and what
  // it named, dropped, leaves nothing it refuses and a document the writer writes.
  const walk = (reduced: AtifTrajectory) => unsupportedFields(reduced, WORKSPACE, document.blobs);
  const { paths: own, reduced } = expectOnePass(walk, document.trajectory, outcome.error.message);
  expect(own, "the walk named a path twice").toEqual([...new Set(own)]);
  expect(own.toSorted()).toEqual([...paths].toSorted());
  const dropped = { ...document, trajectory: reduced };
  const again = await attempt(dropped, join(home, "again"));
  expect(
    again.kind,
    `not written after dropping what it named: ${String((again as { error?: Error }).error?.message)}`,
  ).toBe("written");

  return { document: dropped, outcome: again };
}

test.each(cases.map((item) => [item.name, item] as const))(
  "%s: written from the ATIF and read back equal",
  async (_name, { mutation, base }) => {
    await withScratch(async (home) => {
      const first = mutation.apply(base);
      const { document, outcome } = await stripped(
        first,
        await attempt(first, home),
        mutation,
        home,
      );
      const expected = mutation.expected?.(document, base) ?? document;
      if (mutation.refusal !== undefined) {
        expect(outcome.kind === "error" ? outcome.error.message : outcome.kind).toMatch(
          mutation.refusal,
        );
        return;
      }

      if (outcome.kind === "error") throw outcome.error;

      const back = await readSession(outcome.kind === "written" ? (outcome.paths[0] ?? "") : "");
      const read = exposedOf(back);
      const given = exposedOf(expected);
      expect(read).toEqual(
        given.map((steps, at) => steps.map((step, index) => withOwn(step, read[at]?.[index]))),
      );
      expect(linksOf(back)).toEqual(linksWithOwn(linksOf(expected), linksOf(back)));
      expect(carriedHeaderOf(back)).toEqual(
        carriedHeaderWithOwn(carriedHeaderOf(expected), carriedHeaderOf(back)),
      );
      expect(conversationOf(back)).toEqual(conversationOf(expected, true));
    });
  },
);

/** A payload set under verbatim's namespace at one holder kind the schema gives extensions. */
interface NamespaceSite {
  readonly field: AtifField;
  readonly holder: AtifField | undefined;
  readonly index: number;
}

// Where a holder kind sits in the fixture: the last response, the compaction step, the acting step's first call,
// the trajectory, or its agent.
function namespaceSites(main: TrajectoryWithSteps): NamespaceSite[] {
  const agent = main.steps.findLastIndex((step) => step.source === "agent");
  const acting = main.steps.findIndex((step) => (step.actions?.length ?? 0) > 0);
  const compacting = main.steps.findIndex((step) => step.compaction !== undefined);
  const fields = atifFields();
  const byPath = new Map(fields.map((field) => [field.path, field]));

  return extensionHolders().flatMap((path) => {
    const field = byPath.get(path);
    if (field === undefined) return [];

    const onCompaction = field.shape === "step" && field.keys[0] === "compaction";
    const stepIndex = onCompaction ? compacting : agent;

    return [
      {
        field,
        holder: field.holder === undefined ? undefined : byPath.get(field.holder),
        index: field.shape === "action" ? acting : stepIndex,
      },
    ];
  });
}

// The fixture with `payload` under verbatim's namespace at the site: on the record itself where the extensions
// are the record's own, else on a holder built to the schema's shape and placed whole.
function withNamespacePayload(site: NamespaceSite, payload: unknown): SessionDocument {
  const { field, holder, index } = site;
  const namespace = { [VERBATIM_EXTENSION_NAMESPACE]: payload };
  if (holder === undefined)
    return withAdded(read, field.shape, index, field.keys as string[], namespace);

  const built = shaped(holder.node, holder.from) as object;

  return withAt(
    read,
    field.shape,
    index,
    holder.keys as string[],
    setInUnsafe(built, field.keys.slice(holder.keys.length), namespace),
  );
}

// The extensions map's path at the site, as the walk spells it on the fixture.
function extensionsPathOf(site: NamespaceSite): string {
  const { field, index } = site;
  const bases: Record<AtifShape, FieldKey[]> = {
    step: ["steps", index],
    action: ["steps", index, "actions", 0],
    trajectory: [],
    agent: ["agent"],
  };

  return fieldPath(...bases[field.shape], ...field.keys);
}

// Verbatim's namespace is the reader's own: at every holder kind the schema gives extensions, each payload no
// reader gives back as given is covered on pass one (the shared census asks the one question), nothing in silence.
test("a payload under verbatim's namespace is named at every holder kind the schema gives extensions", () => {
  const [main] = read.trajectory.trajectories;
  if (main === undefined) throw new Error("no main trajectory");

  const silent = namespaceSites(main).flatMap((site) =>
    NAMESPACE_PAYLOADS.flatMap(([label, payload]) => {
      const document = withNamespacePayload(site, payload);
      const target = namespacePath(extensionsPathOf(site));
      const walk = (reduced: AtifTrajectory) =>
        unsupportedFields(reduced, WORKSPACE, document.blobs);
      const { paths } = expectOnePass(walk, document.trajectory, `${site.field.path}: ${label}`);

      return covered(paths, fieldKeys(target), plantedKey(payload))
        ? []
        : [`${site.field.path}: ${label}`];
    }),
  );

  expect(silent).toEqual([]);
});

test("an empty extensions map under a modified_fields entry named arguments is covered on pass one", () => {
  const walk = (reduced: AtifTrajectory) => unsupportedFields(reduced, WORKSPACE, read.blobs);
  expectCoveredByPosition(walk, read.trajectory);
});
