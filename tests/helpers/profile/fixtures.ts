// Each shipped plug-in's hand-authored profile by the plug-in's name, each stamped with the current probe digest by
// its own loader, so a test that plants one in a cache reads it back as current: the one table the contract's census
// and the CLI tests pick from.
import type { Profile } from "../../../src/profile/store/records.ts";
import { profileFixture as antigravityProfile } from "../../harnesses/antigravity/harness/shared.ts";
import { profile as claudeCodeProfile } from "../../harnesses/claude-code/harness/fixtures.ts";
import { PROFILE as CODEX_PROFILE } from "../../harnesses/codex/harness/fixtures.ts";
import { exampleProfile } from "../../harnesses/example/harness/fixtures.ts";
import { PROFILE as OPENCODE_PROFILE } from "../../harnesses/opencode/harness/store.ts";

const FIXTURE_PROFILES: Readonly<Record<string, () => Profile | Promise<Profile>>> = {
  example: () => exampleProfile(),
  codex: () => CODEX_PROFILE,
  "claude-code": () => claudeCodeProfile(),
  antigravity: () => antigravityProfile(),
  opencode: () => OPENCODE_PROFILE,
};

/**
 * The loader of a shipped plug-in's fixture profile, by the plug-in's name.
 *
 * @throws {Error} no fixture profile is authored for the name
 */
export function fixtureProfile(name: string): () => Profile | Promise<Profile> {
  const load = FIXTURE_PROFILES[name];
  if (load === undefined) throw new Error(`no fixture profile for ${name}`);

  return load;
}
