// The project id 2.7.0 resolves for a directory (packages/core/src/project.ts resolve, gitDiscover and hgDiscover, git.ts):
// the session row's project_id and the request's x-opencode-project header carry it, so the writer and the derive spell
// it by one rule over the project the discovery resolved. The remote's id and the cached id are the harness's own
// exports (remoteID, cachedID); git and hg run as the harness runs them, without the network, pinned to the
// repository the view shows (`HostCommand`).
import { join } from "node:path";
import { remoteID } from "@opencode/core/project";
import { Hash } from "@opencode/util/hash";
import { compact } from "es-toolkit";
import { min } from "es-toolkit/compat";
import type { HomePath } from "../../contract/records/records.ts";
import {
  commandResult,
  type HgRepository,
  type HostCommand,
  type ProjectRoot,
} from "../discovery/discovery.ts";

// How Mercurial names the root changeset, as the harness asks it (project.ts hgRoot).
const HG_ROOT_ARGS = ["log", "-r", "roots(all())", "-T", "{node}\n"];

/** The files git reads its user-level configuration from under the user home, `.gitconfig` and `.config/git/config`; a live placement lays them, so the fenced harness's git reads what the derive's did. */
export const GIT_CONFIGURATION_PATHS: readonly HomePath[] = [
  { root: "userHome", path: ".gitconfig", kind: "config file" },
  { root: "userHome", path: join(".config", "git", "config"), kind: "config file" },
];

// The id the harness mints for a root: its own `Hash.fast` over the kind-prefixed value (project.ts in the vendor's core).
function digest(kind: string, value: string): string {
  return Hash.fast(`${kind}:${value}`);
}

/** What a command prints run as `command`, or nothing where it cannot run (not on PATH) or exits non-zero, which the harness's readings fall back on. */
export function printed(argv: readonly string[], command: HostCommand): string | undefined {
  const result = commandResult(argv, command);

  return result?.code === 0 ? result.stdout : undefined;
}

// The smallest of the nodes a command prints one per line, as the harness picks a root commit or an hg root
// (git.ts history.rootCommits, project.ts hgRoot): trimmed, blanks dropped, the least as strings compare.
function smallestOf(printed: string): string | undefined {
  return min(compact(printed.split("\n").map((line) => line.trim())));
}

// The origin's id as the harness mints it (remoteID over the URL the discovery read as git reads it); none where
// no origin is named, or the URL is one the harness reads no remote from (a local path, a `file:` URL).
function remoteId(origin: string | undefined): string | undefined {
  return origin === undefined ? undefined : remoteID(origin);
}

// The smallest root commit (git.ts history.rootCommits sorts them); none on an unborn HEAD, or where git fails.
function rootCommit(command: HostCommand): string | undefined {
  const text = printed(["git", "rev-list", "--max-parents=0", "HEAD"], command);

  return text === undefined ? undefined : smallestOf(text);
}

// Mercurial's root changeset, as the harness reads it (project.ts hgRoot, HGPLAIN set); none where no command runs,
// hg is not on PATH, fails, or prints nothing.
function hgRoot(repository: HgRepository): string | undefined {
  if (repository.command === undefined) return undefined;
  const { cwd, env } = repository.command;
  const text = printed(["hg", ...HG_ROOT_ARGS], { cwd, env: { ...env, HGPLAIN: "1" } });

  return text === undefined ? undefined : smallestOf(text);
}

/**
 * The project id the harness resolves for `project`, the discovery's over the view (project.ts resolve): under a
 * git work tree, the origin's id (the URL as git reads it, minted as the harness mints it: sha1 over `git-remote:`
 * and the URL normalized), else the id cached under the repository's common directory, else the smallest root
 * commit, else sha1 over `directory:` and the main work tree as the view spells it; under `.hg`, the id cached in
 * it, else the root changeset, else the root's directory digest; under no repository, sha1 over `directory:` and
 * the resolved claim. The commands run pinned to the repository's host places.
 */
export function projectIdOf(project: ProjectRoot): string {
  if (project.vcs === "hg") {
    return project.hg.cached ?? hgRoot(project.hg) ?? digest("directory", project.root);
  }
  if (project.vcs === undefined) return digest("directory", project.root);
  const { git } = project;

  return (
    remoteId(git.origin) ?? git.cached ?? rootCommit(git.commands) ?? digest("directory", git.main)
  );
}
