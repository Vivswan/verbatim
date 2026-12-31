// The namespace census every plug-in runs: each holder the ATIF schema gives an `extensions` map, three payloads
// under verbatim's own namespace that no reader gives back as given, and the one question of a walk's first pass,
// whether a payload is named by the namespace's path, by a holder the walk refuses whole above it, or by a key the
// reader's record check names beneath it. One table, and record-census.ts's one predicate (covered), so the four
// censuses ask the same thing.
//
// One control beside them: a walk reads an extensions map by its position, under a modified_fields entry named
// after a free field.
import { expect } from "bun:test";
import { rootTrajectory } from "../../../src/atif/document/model.ts";
import {
  type AtifTrajectory,
  VERBATIM_EXTENSION_NAMESPACE,
} from "../../../src/atif/document/records.ts";
import { type FieldKey, fieldPath } from "../../../src/harnesses/contract/walk/paths.ts";
import type { Walk } from "../../../src/harnesses/contract/walk/walk.ts";
import type { JsonValue } from "../../../src/shared/json.ts";
import { expectOnePass } from "../../helpers/contract/one-pass.ts";
import { atifFields } from "./atif-schema.ts";
import { placed } from "./placed.ts";
import { covered } from "./record-census.ts";

/** The one key the unknown-key payload plants; the other two payloads replace the record and plant none. */
const PLANTED_KEY = "extra";

/** The payloads under verbatim's namespace a census tries at every holder: an unknown key, an empty map, no record. */
export const NAMESPACE_PAYLOADS: readonly (readonly [name: string, payload: JsonValue])[] = [
  ["an unknown key", { [PLANTED_KEY]: 1 }],
  ["an empty payload", {}],
  ["a non-record payload", "bad"],
];

/** The key a census payload planted under the namespace, none for the two that replace the record. */
export function plantedKey(payload: JsonValue): FieldKey | undefined {
  return typeof payload === "object" && payload !== null && PLANTED_KEY in payload
    ? PLANTED_KEY
    : undefined;
}

/** Every census path whose field is an `extensions` map: the holders a namespace payload can sit under. */
export function extensionHolders(): string[] {
  return atifFields()
    .map((field) => field.path)
    .filter((path) => path.endsWith(".extensions") || path === "extensions");
}

/** The namespace entry's path under a holder's extensions map, in the grammar. */
export function namespacePath(holderExtensions: string): string {
  return `${holderExtensions}[${JSON.stringify(VERBATIM_EXTENSION_NAMESPACE)}]`;
}

/**
 * The control every plug-in runs: an empty extensions map under a modified_fields entry named `arguments`, on the
 * first call of the root trajectory's first step with one, is covered on the walk's first pass, with nothing left
 * for a second. Every plug-in refuses modified_fields whole today, so the cover is the holder's; the reading by
 * position is pinned on the shared walk in tests/harnesses/contract/walk/walk.test.ts.
 */
export function expectCoveredByPosition(walk: Walk, trajectory: AtifTrajectory): void {
  const root = rootTrajectory(trajectory);
  const step = root.steps.findIndex((candidate) => (candidate.actions?.length ?? 0) > 0);
  if (step < 0) throw new Error("the root trajectory has no step with a call");

  const under: FieldKey[] = ["steps", step, "actions", 0, "modified_fields", "arguments"];
  const map = [...under, "truncation", "extensions"];
  const index = trajectory.trajectories.indexOf(root);
  const path = fieldPath(...map);
  const document = placed(trajectory, ["trajectories", index, ...map], {}) as AtifTrajectory;
  const { paths } = expectOnePass(walk, document, path);
  expect([path, covered(paths, map, undefined)]).toEqual([path, true]);
}
