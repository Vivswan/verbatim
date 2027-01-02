// What Codex reads under the placement's homes, which the sandbox lays and the views tell their identities by.

import { userGitPaths } from "../../../git/config.ts";
import { repositoryAt } from "../../../git/repository.ts";
import { viewOf } from "../../contract/placement/view.ts";
import type { HomePath, Placement } from "../../contract/records/records.ts";
import { type HomeConfig, homeConfig } from "../config/file.ts";
import { configuredHomePaths } from "../config/settings.ts";
import { HOME_PATHS } from "../request/customizations.ts";

/**
 * What Codex reads under the homes for a request: its own skills (the system root under them), its AGENTS.md, its
 * installation id, and its config.toml under the harness home, the `.agents/skills` host root under the user home,
 * git's user-level files under the user home, which its git reads for the workspaces object (`userGitPaths`), and
 * the files that config.toml names under either home (`configuredHomePaths`), `config` being that file as read
 * (`homeConfig`), read here where the caller has not read it. The home's hooks.json, which the hooks page places
 * beside config.toml, is laid too.
 *
 * @throws {Error} the home's config.toml is not TOML, or names a relative path that walks out of its home or a
 *   directory; a user-level git configuration names a path outside the user home
 */
export function placementPaths(
  placement: Placement,
  config: HomeConfig = homeConfig(viewOf(placement), placement),
): readonly HomePath[] {
  return [
    ...HOME_PATHS,
    ...userGitPaths(placement.userHome, repositoryAt(placement.tree)).map(
      (path) => ({ root: "userHome", path }) as const,
    ),
    ...configuredHomePaths(config),
  ];
}
