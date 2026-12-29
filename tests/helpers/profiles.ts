// The profiles a test starts from: one hand-authored profile with one-field overrides, so a test shows only the
// field it is about; and the example's own, built once into the launcher's cache (the launcher removes that
// cache) by the caller's build, beside the suite's trajectories written as ATIF files under a work directory of
// the fixture's own, which goes with the fixture, or with a build that failed.
import { mkdirSync } from "node:fs";
import { mkdtempDisposable } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { prefetch } from "../../src/api/index.ts";
import { writeAtifFile } from "../../src/atif/v2/write.ts";
import type { SuiteTrajectory } from "../../src/profile/probe/suite/records.ts";
import { SUITE_TRAJECTORIES } from "../../src/profile/probe/suite/trajectories.ts";
import type { Gap, Profile, ProfileFields } from "../../src/profile/store/records.ts";
import { profileOf } from "../../src/profile/store/records.ts";

/** One suite trajectory written as an ATIF file. */
export interface SuiteFile {
  readonly entry: SuiteTrajectory;
  readonly path: string;
}

/** A work directory with the suite's ATIF files under `atif/<name>.atif.jsonl`, and the example's profile built. */
export interface SuiteFixture extends AsyncDisposable {
  readonly work: string;
  atif(name: string): string;
}

/** The fields of a profile for `example@1.0.0` whose probe found the cwd, model, and date slots. */
export const EXAMPLE_FIELDS: ProfileFields = {
  harness: { name: "example", version: "1.0.0" },
  binary: "/opt/example/bin/example",
  os: "linux",
  built_at: "2026-01-02T10:00:00.000Z",
  probe_digest: "sha256:0000000000000000000000000000000000000000000000000000000000000000",
  fence: "none",
  prompt: {
    text: "You are example, working in {cwd} on {date}.\nModel: {model}.",
    slots: ["cwd", "model", "date"],
    unstable: [],
  },
  tools: [
    {
      type: "function",
      name: "read_file",
      description: "Read a file.",
      parameters: { type: "object", properties: { path: { type: "string" } } },
    },
  ],
  wrapping: {
    first_turn_prefix: [{ type: "text", text: "<context>workspace</context>" }],
    first_turn_suffix: [],
    tool_result: { prefix: "", suffix: "" },
    compaction_prompt: "Summarize the conversation so far.",
  },
  request: {
    turn: {
      model: "{model}",
      system: "You are example, working in {cwd} on {date}.",
      messages: [],
    },
    compact: null,
  },
  exemplars: { user: { type: "user", id: "", text: "" } },
  side_calls: [],
  unstable_leaves: [],
};

/** A profile from the example fields, exact unless an open gap is given, with the settled gaps given. */
export function exampleProfile(
  overrides: Partial<ProfileFields> = {},
  open: string[] = [],
  settled: Gap[] = [],
): Profile {
  return profileOf(
    { ...EXAMPLE_FIELDS, ...overrides },
    {
      slots: [{ kind: "cwd", note: "found" }],
      unstable: [],
      open: open.map((kind) => ({ kind, note: `${kind} differs` })),
      unverified: [],
      settled,
    },
  );
}

/** The suite's trajectories as ATIF files under `dir`, made as needed. */
export function suiteFiles(dir: string): SuiteFile[] {
  mkdirSync(dir, { recursive: true });

  return SUITE_TRAJECTORIES.map((entry) => {
    const path = join(dir, `${entry.name}.atif.jsonl`);
    writeAtifFile(path, entry.trajectory);

    return { entry, path };
  });
}

/**
 * The suite's trajectories as ATIF files under a work directory of the fixture's own, and the example's profile
 * built by `build`: through the library for the library tests, through the command for the CLI tests.
 *
 * @throws the build's failure; the work directory goes with the stack first
 */
export async function suiteFixture(
  prefix: string,
  build: () => Promise<void>,
): Promise<SuiteFixture> {
  await using stack = new AsyncDisposableStack();
  const work = stack.use(await mkdtempDisposable(join(tmpdir(), prefix)));
  const files = suiteFiles(join(work.path, "atif"));
  await build();

  const kept = stack.move();

  return {
    work: work.path,
    atif: (name) => {
      const file = files.find((entry) => entry.entry.name === name);
      if (file === undefined) throw new Error(`the suite has no member named ${name}`);

      return file.path;
    },
    [Symbol.asyncDispose]: () => kept.disposeAsync(),
  };
}

/** The suite fixture with the example's profile built through the library, a no-op once an earlier file built it. */
export function builtExample(): Promise<SuiteFixture> {
  return suiteFixture("verbatim-api-", async () => {
    await prefetch({ harness: { name: "example" } });
  });
}
