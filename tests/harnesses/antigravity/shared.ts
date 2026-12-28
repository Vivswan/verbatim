// Shared by the antigravity tests: the fixture paths, a scratch directory removed on every path, the fixture
// database built into it, and the record extensions stripped from a document so the ATIF fields can be compared
// on their own.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AtifTrajectory, Extensible } from "../../../src/atif/records.ts";
import { VERBATIM_EXTENSION_NAMESPACE } from "../../../src/atif/records.ts";
import type { JsonObject } from "../../../src/json.ts";
import type { Profile } from "../../../src/profile/records.ts";
import { buildFixture } from "../../fixtures/sessions/antigravity/build.ts";

export const FIXTURES = join(import.meta.dir, "../../fixtures/sessions/antigravity");
export const CONVERSATION = join(FIXTURES, "conversation.json");
export const TRANSCRIPT = join(FIXTURES, "transcript_full.jsonl");
export const EXPECTED_ATIF = join(FIXTURES, "expected.atif.json");
export const PROFILE = join(FIXTURES, "profile.json");

/** Run `body` with a scratch directory, removed afterwards whatever happens. */
export async function withScratch<T>(body: (dir: string) => Promise<T> | T): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), "verbatim-antigravity-"));
  try {
    return await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The fixture conversation built as a database under `dir`, and its path. */
export function fixtureDb(dir: string): string {
  const path = join(dir, "conversation.db");
  buildFixture(CONVERSATION, path);

  return path;
}

/** The hand-authored profile fixture, its prompt, tools, and compaction instruction text written by hand. */
export async function profileFixture(): Promise<Profile> {
  return (await Bun.file(PROFILE).json()) as Profile;
}

function withoutRecord<T extends Extensible>(owner: T): T {
  const payload = owner.extensions?.[VERBATIM_EXTENSION_NAMESPACE];
  if (payload === undefined || !("record" in payload)) return owner;

  const { record: _record, ...kept } = payload;
  const extensions: Record<string, JsonObject> = { ...owner.extensions };
  if (Object.keys(kept).length === 0) delete extensions[VERBATIM_EXTENSION_NAMESPACE];
  else extensions[VERBATIM_EXTENSION_NAMESPACE] = kept;
  const { extensions: _dropped, ...rest } = owner;

  return (Object.keys(extensions).length === 0 ? rest : { ...rest, extensions }) as T;
}

/** The document with every `record` payload removed from verbatim's namespace, on the trajectory, steps, and actions. */
export function withoutRecords(document: AtifTrajectory): AtifTrajectory {
  return {
    ...document,
    trajectories: document.trajectories.map((trajectory) => ({
      ...trajectory,
      trajectory: withoutRecord(trajectory.trajectory),
      steps: trajectory.steps.map((step) => {
        const stripped = withoutRecord(step);
        if (stripped.actions === undefined) return stripped;

        return { ...stripped, actions: stripped.actions.map(withoutRecord) };
      }),
    })),
  };
}
