// The slot sites and values in this harness's spelling: where each slot's value stands in the prompt and the
// head (slotSite), the shell line's prefix per platform, and the values a derivation fills under a placement.

import { lstatSync, realpathSync, type Stats, statSync } from "node:fs";
import { platform } from "node:os";
import { basename, dirname, join } from "node:path";
import type { SlotName, SlotSites, SlotValues } from "../../../../profile/store/records.ts";
import { isMissing, isUnderFile } from "../../../../shared/paths.ts";
import type { ProjectRoot } from "../../discovery/discovery.ts";
import { DATE_NOW_PREFIX, dateText, type InstructionEpoch } from "./epoch.ts";

export const DATE_PREFIX = "Today's date: ";

export const WORKSPACE_ROOT_PREFIX = "Workspace root folder: ";

const GIT_PREFIX = "Is directory a git repo: ";

const OS_PREFIX = "Platform: ";

// The platform's word in the shell tool's description, as @opencode/core 2.7.0's shell tool spells it.
const PLATFORM_WORDS: ReadonlyMap<string, string> = new Map([
  ["darwin", "macOS"],
  ["win32", "Windows"],
  ["linux", "Linux"],
]);

export const MODEL_NAME_PREFIX = "- Name: ";

const MODEL_ID_PREFIX = "- Model ID: ";

// The model block's provider line (plugin/identity.ts at 2.7.0), which names the entry the run goes under: the
// profile's prompt carries the identity it was built under, and a configured entry's name goes in its place.
export const PROVIDER_ID_PREFIX = "- Provider ID: ";

// The system prompt names the harness's own temp directory once, in `Prefer <temp>/opencode over generic system
// temporary ...`: the `opencode` child of the OS temp directory as path.join spells it (a `..` collapsed), made and
// then resolved whole through the kernel (packages/util/src/global-roots.ts), so a link anywhere in it reads as its
// target.
const TEMP_PREFIX = "Prefer ";

const TEMP_CHILD = "opencode";

const GIT_TEXT: ReadonlyMap<string, string> = new Map([
  ["true", "yes"],
  ["false", "no"],
]);

// The entry at `path`, a link itself and not its target; nothing where no entry is there or a directory on the way is
// not one.
function entryAt(path: string): Stats | undefined {
  try {
    return lstatSync(path);
  } catch (error) {
    if (isMissing(error) || isUnderFile(error)) return undefined;

    throw error;
  }
}

// A path as the kernel would spell it once the harness makes it the way it makes its temp directory (a recursive
// mkdir, then a realpath of the whole): its longest existing prefix resolved through the kernel, the rest appended as
// given. The kernel's own realpath, since node's follows a link whose target holds another link and a `..` wrong. An
// entry at the prefix that is no directory, a file or a link to nothing, fails that mkdir, so it refuses by name here.
function resolvedWhenMade(path: string): string {
  const missing: string[] = [];
  let existing = path;
  while (entryAt(existing) === undefined && dirname(existing) !== existing) {
    missing.unshift(basename(existing));
    existing = dirname(existing);
  }
  const reached = statSync(existing, { throwIfNoEntry: false });
  if (reached === undefined || !reached.isDirectory()) {
    const kind = reached === undefined ? "a link to nothing" : "not a directory";
    throw new Error(`the harness makes its temp directory at ${path}, and ${existing} is ${kind}`);
  }

  return join(realpathSync.native(existing), ...missing);
}

// The harness's temp directory as it renders it: its `opencode` child under the temp directory given, resolved whole
// as the harness resolves the directory it made.
function tempChildOf(temp: string): string {
  return resolvedWhenMade(join(temp, TEMP_CHILD));
}

/** The text before the shell's name in the shell tool's description on `os`, node's platform name, as the harness spells it. */
export function shellPrefix(os: string): string {
  return `Commands run on ${PLATFORM_WORDS.get(os) ?? os} using `;
}

/**
 * Where and how the harness prints a slot, as the probe measured it: the model in the body's `model` and on the
 * model block's `Name:` and `Model ID:` lines, the date in `Date.toDateString()` form on the `Today's date:` line
 * and in the `Today's date is now:` notice of a turn on a later day than its epoch's (dateNotice), the git state
 * as `yes` or `no` on the `Is directory a git repo:` line, the platform on the `Platform:` line, the
 * shell's name after `Commands run on <Platform> using` in the shell tool's description, the temp directory's
 * `opencode` child after `Prefer `, spelled as the kernel will once the harness makes it, and a path as it is
 * wherever the harness refers to it.
 *
 * @throws {Error} the date value is not `YYYY-MM-DD`, the git value is not `true` or `false`, or the temp directory's
 *   `opencode` entry is there as a file or a link to nothing
 */
export function slotSite(name: SlotName, value: string): SlotSites {
  if (name === "model") {
    return [
      { at: "body.model", before: "", text: value },
      { before: MODEL_NAME_PREFIX, text: value },
      { before: MODEL_ID_PREFIX, text: value },
    ];
  }
  if (name === "date") {
    const text = dateText(value);

    return [
      { before: DATE_PREFIX, text },
      { before: DATE_NOW_PREFIX, text },
    ];
  }
  if (name === "os") return [{ before: OS_PREFIX, text: value }];
  if (name === "shell") return [{ before: shellPrefix(platform()), text: value }];
  if (name === "temp") return [{ before: TEMP_PREFIX, text: tempChildOf(value) }];
  if (name !== "git") return [{ before: "", text: value }];

  const git = GIT_TEXT.get(value);
  if (git === undefined) {
    throw new Error(`the git slot takes true or false, not ${JSON.stringify(value)}`);
  }

  return [{ before: GIT_PREFIX, text: git }];
}

// Every slot value for the request: the caller's, the trajectory's model, the git line where the caller gave one,
// and the date line the epoch's day where the placement's store copy holds one (instruction-state.ts initial).
// The git line follows the project the harness resolves (builtins.ts, location.vcs), not the slot's own git call:
// a workspace under an `.hg` inside a git work tree reads `no`. A host without git keeps the slot's absence, so
// the fill refuses rather than the project decision guessing.
export function valuesOf(
  slots: SlotValues,
  model: string,
  project: ProjectRoot,
  epoch: InstructionEpoch,
): SlotValues {
  return {
    ...slots,
    model,
    ...(slots.git === undefined ? {} : { git: String(project.vcs === "git") }),
    ...(epoch.initial === undefined ? {} : { date: epoch.initial }),
  };
}
