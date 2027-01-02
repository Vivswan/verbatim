// What a request prepares of a placement before the derive composes and before the launch declares: the
// environment the fenced run starts from, the user home's configuration read under the placement's views (its
// `{file:}` tokens by where the fenced run resolves them), and the home entries the placement lays. The derive, the
// launch, the writer and the provider resolution before a request read the configuration through this one rule, so
// a token's file is the same file on every side.

import { dirname, join, resolve } from "node:path";
import { ancestorDirectories, within } from "../../../shared/paths.ts";
import { osTempDir } from "../../../shared/temp.ts";
import { homeViewOf, type View, viewOf } from "../../contract/placement/view.ts";
import type {
  HomePath,
  Placement,
  ReadPath,
  ReadPaths,
  Roots,
} from "../../contract/records/records.ts";
import {
  fencedHomes,
  HOME_PATHS,
  INSTRUCTION_FILES,
  projectConfigurationsOf,
  walkedPaths,
} from "../discovery/discovery.ts";
import {
  CONFIG_PATH,
  type Configuration,
  configurationOf,
  configurationReferences,
  type FencedStart,
  fileStands,
  type Reference,
  tokenViews,
} from "../harness/provider.ts";
import { GIT_CONFIGURATION_PATHS } from "../session/project.ts";
import { runEnvironmentOf } from "./environment.ts";

/**
 * A placement prepared at a stage of an operation (the provider's resolution, the admission, the writer's walk, the
 * derive, the launch's declaration), each reading the one placement the api resolved: the placement itself, the environment the
 * fenced run starts from, the configuration's `{file:}` tokens, and the views
 * its files are read through, the placement's (the tree bound at the claim, this host above it) and the home view
 * (the home's files as the fence lays them). The one value the configuration is read from (`configurationUnder`), so
 * a target or a spelled workspace reaches no reader.
 */
export interface PreparedPlacement {
  readonly placement: Placement;
  readonly environment: Readonly<Record<string, string>>;
  readonly references: readonly Reference[];
  readonly view: View;
  readonly homes: View;
}

/**
 * Where a fenced run of `roots` reads its user home's configuration: the homes the sandbox lays (discovery.ts
 * fencedHomes) and the environment a run under them starts from (`runEnvironmentOf` over those homes, its temp
 * directory the sandbox's), under which the package resolves a `{file:}` token as the fenced launch resolves it
 * (provider.ts configurationReferences): one against the home (`~`, a relative name, `{env:HOME}`, a home-rooted
 * XDG variable, the harness home's among them) moves with the homes, at the depth the run inside finds them, and
 * one it resolves as spelled stays.
 */
export function fencedStart(roots: Roots): FencedStart {
  const homes = fencedHomes(roots);

  return {
    userHome: homes.userHome,
    home: homes.home,
    environment: runEnvironmentOf(
      { ...roots, userHome: homes.userHome, home: homes.home },
      homes.tempDir,
    ),
  };
}

// A `{file:}` token the fenced run resolves under no home the fence lays is refused by name where a regular file
// stands at its host path (through the home view `homes`); an absent one substitutes the empty string on both sides.
function refuseUnlaid(placement: Placement, references: readonly Reference[], homes: View): void {
  for (const reference of references) {
    if (reference.kind !== "unlaid" || !fileStands(homes, reference.host)) continue;
    const file = join(resolve(placement.userHome), CONFIG_PATH);
    throw new Error(
      `${file} reads ${reference.host} through a {file:} token that resolves against the home, to ${reference.fenced} inside the fence, under no home the fence lays; put the file under the user home or name it by its absolute path`,
    );
  }
}

/**
 * What OpenCode reads under the homes for a request: the user home's global instruction files, its skill roots, its
 * configuration with the files it reads through `{file:}` tokens that the fenced run resolves under a laid home
 * (the references the placement prepares, `preparedPlacement`: each laid at its path under that home from the
 * host's file, once where a laid home path already holds it, a link there staying a link; a token the fenced run
 * reads as spelled is the launch's to bind), and the git configuration the project id runs git under. A token
 * naming no regular file (a missing one, or the directory an empty name resolves to) lays nothing and refuses
 * nothing, both sides reading the empty string for it.
 *
 * @throws {Error} as `refuseUnlaid`
 */
export function placementPaths(
  placement: Placement,
  prepared: PreparedPlacement = preparedPlacement(placement, osTempDir()),
): readonly HomePath[] {
  const { references, homes } = prepared;
  const named: readonly HomePath[] = [
    ...HOME_PATHS.map((entry): HomePath => ({ root: "userHome", ...entry })),
    { root: "userHome", path: CONFIG_PATH, kind: "config file" },
  ];
  const known: readonly HomePath[] = [...named, ...GIT_CONFIGURATION_PATHS];
  const laid: HomePath[] = [];
  for (const reference of references) {
    if (reference.kind !== "laid" || !fileStands(homes, reference.host)) continue;
    const covered = [...known, ...laid].some(
      (held) => held.root === reference.root && within(held.path, reference.path),
    );
    if (!covered) laid.push({ root: reference.root, path: reference.path, kind: "config file" });
  }

  return [...named, ...laid, ...GIT_CONFIGURATION_PATHS];
}

/**
 * `placement` prepared under the run's temp directory `temp` (the temp slot's; this host's for a stage that runs no
 * turn): the views, built once for the stage (`viewOf`, `homeViewOf`; this plug-in tells a home read by the view it
 * runs through alone, so the home view is told no laid entry), the environment the fenced run starts from
 * (`runEnvironmentOf`), and the configuration's `{file:}` tokens under it (`configurationReferences`), a token the
 * fence lays nowhere refused here (`refuseUnlaid`) as the lay refuses it. A pure reading of the one placement value
 * the api resolves per operation, made anew at each stage, so a file written between two operations over one
 * placement (the launcher's pin before each run) is read as it stands.
 *
 * @throws as `refuseUnlaid`
 */
export function preparedPlacement(placement: Placement, temp: string): PreparedPlacement {
  const view = viewOf(placement);
  const homes = homeViewOf(view, placement);
  const environment = runEnvironmentOf(placement, temp);
  const references = configurationReferences(
    placement.userHome,
    environment,
    fencedStart(placement),
  );
  refuseUnlaid(placement, references, homes);

  return { placement, environment, references, view, homes };
}

/**
 * The user home's configuration as every stage of an operation reads it (`configurationOf` under the prepared
 * placement's views): each `{file:}` token's file through the view of its family (`tokenViews`), the placement's
 * view showing the tree bound at the claim and the home view the home's files, so the provider's resolution, the
 * admission, the writer's walk and the derive read one configuration. A run's own configuration inside the fence's
 * program (the fenced launcher's, the dialect's) reads through the host view instead, its files standing where the
 * run reads them.
 *
 * @throws as `configurationOf`
 */
export function configurationUnder(prepared: PreparedPlacement): Configuration | undefined {
  const { placement, environment, references, view, homes } = prepared;

  return configurationOf(placement.userHome, environment, tokenViews(references, view, homes));
}

/**
 * What OpenCode reads for a request, the placement prepared once for both lists: the homes' entries
 * (`placementPaths`) and, beyond them, as its discovery walks them (discovery.ts), the instruction files of the
 * workspace and, where the workspace sits under the user home or is it, of each directory up to it; the
 * configuration files, compatibility roots and project folder of the workspace and of every directory above it to
 * the root (`walkedPaths`); the file each `{file:}` token of the user home's configuration names, at its host path,
 * probed whether or not it stands (a laid one is among the homes' entries too, where the fence lays it from); and
 * the files the project configuration files read through theirs, each as the package resolved it.
 *
 * @throws as `refuseUnlaid` and `projectConfigurationsOf`
 */
export function readPaths(placement: Placement): ReadPaths {
  const prepared = preparedPlacement(placement, osTempDir());
  const { claim, userHome } = prepared.view;
  const instructed = within(userHome, claim) ? ancestorDirectories(claim, userHome) : [claim];
  const instructions = instructed.flatMap((directory) =>
    INSTRUCTION_FILES.map((entry) => ({ ...entry, path: join(directory, entry.path) })),
  );
  const walked = [claim, ...ancestorDirectories(dirname(claim))].flatMap((directory) =>
    walkedPaths(prepared.view, directory),
  );
  const referenced = prepared.references.map((reference) => reference.host);
  const project = projectConfigurationsOf(placement, prepared.environment).flatMap(
    (configuration) => configuration.references,
  );

  return {
    laid: placementPaths(placement, prepared),
    unlaid: [
      ...instructions,
      ...walked,
      ...[...referenced, ...project].map((path): ReadPath => ({ path, kind: "config file" })),
    ],
  };
}
