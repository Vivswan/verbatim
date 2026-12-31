// The profiles a test starts from: one hand-authored profile with one-field overrides, so a test shows only the
// field it is about; and the example's own, built once into the launcher's cache (the launcher removes that
// cache) by the caller's build, beside the suite's trajectories written as ATIF files under a work directory of
// the fixture's own, which goes with the fixture, or with a build that failed.
import { mkdirSync } from "node:fs";
import { mkdtempDisposable } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setInUnsafe } from "@thi.ng/paths";
import { omit } from "es-toolkit";
import { outputFileSync } from "fs-extra/esm";
import { profileBuild } from "../../../src/api/entry/index.ts";
import type { ToolDefinition } from "../../../src/atif/document/records.ts";
import { readAtifFile } from "../../../src/atif/v2/read.ts";
import { writeAtifFile } from "../../../src/atif/v2/write.ts";
import type { Harness } from "../../../src/harnesses/contract/harness/harness.ts";
import type { Binary } from "../../../src/harnesses/contract/records/records.ts";
import { harness as example } from "../../../src/harnesses/example/harness/harness.ts";
import { EXAMPLE_HEAD } from "../../../src/harnesses/example/harness/records.ts";
import type { BuildInput } from "../../../src/profile/build/capture.ts";
import type { SuiteTrajectory } from "../../../src/profile/probe/suite/records.ts";
import { SUITE_TRAJECTORIES } from "../../../src/profile/probe/suite/trajectories.ts";
import { underModel } from "../../../src/profile/probe/suite/util.ts";
import { probeDigest } from "../../../src/profile/store/digest.ts";
import type {
  Gap,
  Profile,
  ProfileFields,
  UnstableRow,
} from "../../../src/profile/store/records.ts";
import {
  type CacheRoot,
  cacheRoot,
  PROBE_MODEL,
  type ProfileKey,
  profileKeyOf,
  profileOf,
  profilePath,
} from "../../../src/profile/store/records.ts";
import { readProfile } from "../../../src/profile/store/store.ts";
import { EXAMPLE_RULES_DIGEST } from "../../harnesses/example/harness/fixtures.ts";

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

/** The example's script printing `Today: <day>` under its prompt, the dated example of the build's day test. */
const DAY_SCRIPT = resolve(import.meta.dir, "../../harnesses/example/launch/day_example.ts");

/** The fields of a hand-authored profile for `example@1.0.0`: its prompt marks the cwd and the model, which the example's own build never prints there, so a prompt with two slots is filled; a fill-only shape, not the example's measured one. */
export const EXAMPLE_FIELDS: ProfileFields = {
  harness: { name: "example", version: "1.0.0" },
  model: "probe-model",
  binary: "/opt/example/bin/example",
  os: "linux",
  built_at: "2026-01-02T10:00:00.000Z",
  probe_digest: probeDigest(example, PROBE_MODEL),
  rules_digest: EXAMPLE_RULES_DIGEST,
  fence: "none",
  prompt: {
    text: "You are example, working in {cwd}.\nModel: {model}.",
    slots: ["cwd", "model"],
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
    first_turn: {
      blocks_before: [{ type: "text", text: "<context>workspace</context>" }],
      text: { prefix: "", suffix: "" },
      blocks_after: [],
    },
    tool_result: { prefix: "", suffix: "" },
    compaction_prompt: "Summarize the conversation so far.",
  },
  request: {
    turn: {
      ...EXAMPLE_HEAD,
      body: {
        model: "{model}",
        system: "You are example, working in {cwd}.",
        messages: [],
      },
    },
    compact: null,
    members: {},
    process: null,
  },
  exemplars: { user: { type: "user", id: "", text: "" } },
  side_calls: [],
  model_labels: [],
  unstable_leaves: [],
  owned_leaves: [],
  settings: null,
  sessions: { turn: "session-example", compact: null, members: {}, process: null },
};

/** The key of the example's profile: the fixture's version under the probe name, which the built one shares. */
export const EXAMPLE_KEY: ProfileKey = profileKeyOf(EXAMPLE_FIELDS);

/** A profile from the example fields, exact unless an open gap is given, with the settled gaps and unstable rows given. */
export function exampleProfile(
  overrides: Partial<ProfileFields> = {},
  open: string[] = [],
  settled: Gap[] = [],
  unstable: UnstableRow[] = [],
): Profile {
  const fields = { ...EXAMPLE_FIELDS, ...overrides };
  // The probe digest carries the provider the profile is built under, so a profile stood up under one stands; a
  // digest given without a provider is the caller's own (a stale one, or the base's copied over).
  const digest =
    overrides.provider === undefined && overrides.probe_digest !== undefined
      ? overrides.probe_digest
      : probeDigest(example, fields.model, fields.provider);

  return profileOf(
    { ...fields, probe_digest: digest },
    {
      slots: [{ kind: "cwd", note: "found" }],
      unstable,
      open: open.map((kind) => ({ kind, note: `${kind} differs`, history: "both" as const })),
      unverified: [],
      settled,
    },
  );
}

/**
 * A profile file of an older build's shape, the example's under `overrides` less its rules digest, planted under
 * `root` at its own path: what a cache written before the rules digest holds, which the current build reads as no
 * profile and the keep rule as stale.
 *
 * @returns the file's path
 */
export function olderProfileFile(root: CacheRoot, overrides: Partial<ProfileFields> = {}): string {
  const older = omit(exampleProfile(overrides), ["rules_digest"]);
  const path = profilePath(root, profileKeyOf(older));
  outputFileSync(path, JSON.stringify(older));

  return path;
}

/**
 * The example's binary: the script shipped in the package, which its launch finds in the package tree.
 *
 * @throws {Error} the binary is not installed
 */
export async function exampleBinary(): Promise<Binary> {
  const found = await example.launch.binary();
  if (found === undefined) throw new Error("the example binary is not installed");

  return found;
}

/** The dated example as a binary: its script at the installed example's version, the one request shape of the tests whose day is a leaf. */
export async function datedBinary(): Promise<Binary> {
  return { path: DAY_SCRIPT, version: (await exampleBinary()).version };
}

/** A build of `plugin` from `binary` under the automatic fence, silent, in this process's environment: what a build test runs. */
export function buildInput(plugin: Harness, binary: Binary): BuildInput {
  return { plugin, binary, model: PROBE_MODEL, fence: "auto", notice: () => {}, rule: "run" };
}

/** The suite's trajectories as ATIF files under `dir`, made as needed. */
export async function suiteFiles(dir: string, provider?: string): Promise<SuiteFile[]> {
  mkdirSync(dir, { recursive: true });
  const files: SuiteFile[] = [];
  for (const entry of SUITE_TRAJECTORIES) {
    const path = join(dir, `${entry.name}.atif.jsonl`);
    await writeAtifFile(
      path,
      provider === undefined
        ? entry.trajectory
        : underModel(entry.trajectory, PROBE_MODEL, provider),
    );
    files.push({ entry, path });
  }

  return files;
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
  const files = await suiteFiles(join(work.path, "atif"));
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
    await profileBuild({ harness: { name: "example" } });
  });
}

/** The example's profile as the run's cache holds it, once `builtExample` or the command built it. */
export function builtProfile(): Promise<Profile> {
  return readProfile(cacheRoot(process.env), EXAMPLE_KEY);
}

/** The fresh member with `tools` declared on its agent as given, written under the fixture's work directory as `<name>.atif.jsonl`. */
export async function declaringTools(
  fx: SuiteFixture,
  name: string,
  tools: readonly ToolDefinition[],
): Promise<string> {
  const path = join(fx.work, `${name}.atif.jsonl`);
  const given = (await readAtifFile(fx.atif("fresh"))).document;
  await writeAtifFile(
    path,
    setInUnsafe(given, ["trajectories", 0, "trajectory", "agent", "tools"], tools),
  );

  return path;
}
