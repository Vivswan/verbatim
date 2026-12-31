// Each shipped plug-in's fixture profile, stamped with the current digests so a test that plants one in a cache
// reads it back as current: the hand-authored tests/fixtures/sessions/<name>/profile.json (or another authored file
// of that folder, named by its stem), or the example's, built from its live requests since the template ships no
// authored file. An authored profile names the version the plug-in is verified at, which the registry census holds
// and the pins bump moves, so a cache planted from one serves `<name>@<verified>`.
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type {
  Harness,
  ProfilesUnder,
  RequestProfiles,
} from "../../../src/harnesses/contract/harness/harness.ts";
import { rulesDigest } from "../../../src/harnesses/contract/harness/rules.ts";
import { harness as example } from "../../../src/harnesses/example/harness/harness.ts";
import { probeDigest } from "../../../src/profile/build/build.ts";
import type { Profile } from "../../../src/profile/store/records.ts";
import { isMissing } from "../../../src/shared/fs.ts";
import { exampleProfile } from "../../harnesses/example/harness/fixtures.ts";

/** The fixture folders, one per shipped plug-in, from the repository root. */
export const FIXTURES_PATH = "tests/fixtures/sessions";

// The authored profiles of a folder: profile.json, and a stem beside it as `profile-<stem>.json`.
const AUTHORED_PROFILES = new Bun.Glob("profile*.json");

const FIXTURES = resolve(import.meta.dir, "../../..", FIXTURES_PATH);

/** The authored profiles of a plug-in's fixture folder under `root`, by path in name order; none for a plug-in with no folder. */
export function authoredProfilePaths(root: string, name: string): string[] {
  const folder = join(root, FIXTURES_PATH, name);
  let names: string[];
  try {
    names = [...AUTHORED_PROFILES.scanSync({ cwd: folder, onlyFiles: true })];
  } catch (error) {
    if (isMissing(error)) return [];
    throw error;
  }

  return names.sort((a, b) => a.localeCompare(b)).map((entry) => join(folder, entry));
}

/** The read answering `profile` under every model string a writer asks for: what a single-string session's writer composes its whole index under. */
export function underProfile(profile: Profile): ProfilesUnder {
  return async (models) => new Map(models.map((model) => [model, profile]));
}

/** The profiles of a request derived under `profile` alone: the own one and no named one, what a plug-in composing under the asked string reads. */
export function ownProfile(profile: Profile): RequestProfiles {
  return { own: profile, named: new Map() };
}

/** The plug-in's fixture profile under the current digests: the example's built, every other's authored file. */
export function fixtureProfile(harness: Harness, stem = "profile"): Profile {
  if (harness === example) return exampleProfile();

  const authored = JSON.parse(
    readFileSync(join(FIXTURES, harness.name, `${stem}.json`), "utf8"),
  ) as Profile;

  return {
    ...authored,
    probe_digest: probeDigest(harness, authored.model),
    rules_digest: rulesDigest(harness.name),
  };
}
