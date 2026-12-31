// A repository whose origin an user home's git configuration rewrites: the control for a placement that must carry
// that configuration into the fence, since git reads the origin under HOME on both sides. Every value is an
// example, hand-authored.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** The rewrite as a user-level configuration file holds it: `example:` becomes `https://example.com/`. */
export const REWRITE_CONFIGURATION = '[url "https://example.com/"]\n\tinsteadOf = example:\n';
/** The origin the repository names, as spelled. */
export const SPELLED_ORIGIN = "example:octocat/Example.git";
/** The origin as git reads it under the rewrite. */
export const REWRITTEN_ORIGIN = "https://example.com/octocat/Example.git";
/** The rewritten origin's host and path as opencode's project id normalizes them (GAPS `project-id`): the host lowercased, the path without its `.git`. */
export const NORMALIZED_ORIGIN = "example.com/octocat/Example";

/** The environment git runs under for `userHome`: the caller's PATH, that home, and the system configuration kept out. */
export function gitEnv(userHome: string): Record<string, string> {
  return { PATH: process.env.PATH ?? "", HOME: userHome, GIT_CONFIG_NOSYSTEM: "1" };
}

/**
 * Write the rewrite into `userHome` at `file` (`.gitconfig`, or another of git's user-level files) and make
 * `workspace` a repository naming the spelled origin; with `commit`, its files go in as one commit under an example
 * identity.
 */
export function rewrittenRepository(
  userHome: string,
  workspace: string,
  options: { readonly file?: string; readonly commit?: boolean } = {},
): void {
  const configuration = join(userHome, options.file ?? ".gitconfig");
  mkdirSync(dirname(configuration), { recursive: true });
  mkdirSync(workspace, { recursive: true });
  writeFileSync(configuration, REWRITE_CONFIGURATION);
  const env = gitEnv(userHome);
  const git = (...args: string[]): void => {
    execFileSync("git", args, { cwd: workspace, env, stdio: "ignore" });
  };
  git("init", "-q");
  git("remote", "add", "origin", SPELLED_ORIGIN);
  if (options.commit !== true) return;

  git("add", ".");
  git(
    "-c",
    "user.name=octocat",
    "-c",
    "user.email=octocat@example.com",
    "commit",
    "-q",
    "-m",
    "notes",
  );
}

/** The origin git reads at `tree` under `userHome`: through the rewrite where that home carries it, as spelled where it does not. */
export function originUnder(userHome: string, tree: string): string {
  return execFileSync("git", ["remote", "get-url", "origin"], { cwd: tree, env: gitEnv(userHome) })
    .toString()
    .trim();
}
