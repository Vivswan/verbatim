// What Codex reads under the placement's homes, which the sandbox lays and the views tell their identities by.

import { userGitPaths } from "../../../git/config.ts";
import { repositoryAt } from "../../../git/repository.ts";
import { viewOf } from "../../contract/placement/view.ts";
import type { HomePath, Placement, ReadPaths } from "../../contract/records/records.ts";
import { type HomeConfig, homeConfig } from "../config/file.ts";
import { configuredHomePaths, configuredPromptPath } from "../config/settings.ts";
import { HOME_PATHS, WORKSPACE_PATHS } from "../request/customizations.ts";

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
      (path) => ({ root: "userHome", path, kind: "config file" }) as const,
    ),
    ...configuredHomePaths(config),
  ];
}

/**
 * What Codex reads for a request, the home's config.toml read once: the homes' entries (`placementPaths`) and,
 * beyond them, the workspace's own (`WORKSPACE_PATHS`) and the compaction prompt file config.toml names by an
 * absolute path, read where it stands.
 *
 * @throws as `placementPaths` and `configuredPromptPath`
 */
export function readPaths(placement: Placement): ReadPaths {
  const config = homeConfig(viewOf(placement), placement);
  const prompt = configuredPromptPath(config);

  return {
    laid: placementPaths(placement, config),
    unlaid: [
      ...WORKSPACE_PATHS,
      ...(prompt === undefined ? [] : [{ path: prompt, kind: "config file" } as const]),
    ],
  };
}
