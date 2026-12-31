// The shell Claude Code names in its environment piece, as 2.1.353 picks it: CLAUDE_CODE_SHELL where it names bash
// or zsh and is an executable there (an absolute path to one, or a program name found on PATH, a settings file's
// env.PATH first), else SHELL where its basename is bash or zsh, its existence unchecked, else zsh; a settings file's
// env block sets either variable over the process's, a later file over an earlier one (GAPS `shell`). Where SHELL
// is set and its basename is not the shell picked, the line adds the login shell after it.
//   SHELL=/usr/bin/fish                                    -> zsh (login shell: fish)
//   SHELL=/bin/zsh CLAUDE_CODE_SHELL=/bin/bash             -> bash (login shell: zsh)
//   SHELL=/bin/bash CLAUDE_CODE_SHELL=<a zsh without +x>   -> bash
//   SHELL=/bin/bash CLAUDE_CODE_SHELL=../bin/zsh           -> bash (a relative or ~ path is passed over)
//   SHELL unset, CLAUDE_CODE_SHELL=/usr/bin/fish           -> zsh

import { basename, delimiter, isAbsolute, resolve } from "node:path";
import which from "which";
import type { SlotInputs, SlotValueRule } from "../../contract/records/records.ts";
import { requestSettings, SHELL_VARIABLE } from "../request/settings.ts";

const LOGIN_VARIABLE = "SHELL";
const PATH_VARIABLE = "PATH";
const KNOWN_SHELLS: ReadonlySet<string> = new Set(["bash", "zsh"]);
const DEFAULT_SHELL = "zsh";
// A path rather than a bare name, by either separator, as which itself tells the two apart.
const SEPARATOR = /[\\/]/;

// A variable's shell name: the basename of its value, which may be a bare program name; none for an unset or empty one.
function nameOf(value: string | undefined): string | undefined {
  return value === undefined || value === "" ? undefined : basename(value);
}

function knownShell(name: string | undefined): string | undefined {
  return name !== undefined && KNOWN_SHELLS.has(name) ? name : undefined;
}

// Whether the override names an executable that is there: an absolute path to one, or a bare name which finds on
// `path` (measured: a file without the executable bit and a directory are passed over, as are a relative path and
// a `~`, which the harness does not expand). A relative PATH entry is read from the workspace tree, where the
// harness runs, so the reading is the same wherever verbatim stands; the harness's own reading of one is unmeasured.
function executable(value: string, path: string | undefined, tree: string): boolean {
  if (isAbsolute(value)) return which.sync(value, { nothrow: true }) !== null;
  if (SEPARATOR.test(value) || path === undefined || path === "") return false;

  const entries = path.split(delimiter).map((entry) => resolve(tree, entry));

  return which.sync(value, { path: entries.join(delimiter), nothrow: true }) !== null;
}

function overrideShell(
  value: string | undefined,
  path: string | undefined,
  tree: string,
): string | undefined {
  const name = knownShell(nameOf(value));
  if (value === undefined || name === undefined) return undefined;

  return executable(value, path, tree) ? name : undefined;
}

/** The text of the environment piece's Shell line for a request made from `inputs`, as the harness composes it. */
export function shellLine(inputs: SlotInputs): string {
  const settings = requestSettings(inputs).environment;
  const variable = (name: string): string | undefined => settings[name] ?? inputs.env[name];
  const login = nameOf(variable(LOGIN_VARIABLE));
  const picked =
    overrideShell(variable(SHELL_VARIABLE), variable(PATH_VARIABLE), inputs.tree) ??
    knownShell(login) ??
    DEFAULT_SHELL;

  return login === undefined || login === picked ? picked : `${picked} (login shell: ${login})`;
}

/** The shell slot's rule for this harness: the Shell line's text, which `slotSite` places after its label. */
export const shellRule: SlotValueRule = {
  note: "the shell the harness picks, bash or zsh from CLAUDE_CODE_SHELL where it is an executable there, else from SHELL, else zsh, the login shell noted after it where it differs",
  value: shellLine,
};
