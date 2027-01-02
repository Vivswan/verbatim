// The shell Claude Code names in its environment piece, as the harness picks it: CLAUDE_CODE_SHELL where it names
// bash or zsh and is an executable there, else SHELL where its basename is bash or zsh, its existence unchecked,
// else zsh where /bin/zsh stands, else bash. A settings file's env block sets either variable over the process's,
// a later file over an earlier one. Where SHELL is set and its basename is not the shell picked, the line adds the
// login shell after it. Each step is a fenced check (GAPS `shell`).
//   SHELL=/usr/bin/fish, /bin/zsh standing                 -> zsh (login shell: fish)
//   SHELL=/usr/bin/fish, no /bin/zsh                       -> bash (login shell: fish)
//   SHELL=/bin/zsh CLAUDE_CODE_SHELL=/bin/bash             -> bash (login shell: zsh)
//   SHELL=/bin/bash CLAUDE_CODE_SHELL=<a zsh without +x>   -> bash
//   SHELL=/bin/bash CLAUDE_CODE_SHELL=../bin/zsh           -> bash (a relative or ~ path is passed over)
//   SHELL unset, CLAUDE_CODE_SHELL=/usr/bin/fish, /bin/zsh -> zsh
//   SHELL unset, no /bin/zsh                               -> bash

import { basename, delimiter, isAbsolute, resolve } from "node:path";
import which from "which";
import { viewOf } from "../../contract/placement/view.ts";
import type { SlotInputs, SlotValueRule } from "../../contract/records/records.ts";
import { requestSettings, SHELL_VARIABLE } from "../request/settings.ts";

const LOGIN_VARIABLE = "SHELL";
const PATH_VARIABLE = "PATH";
const KNOWN_SHELLS: ReadonlySet<string> = new Set(["bash", "zsh"]);
const DEFAULT_SHELL = "zsh";
const FALLBACK_SHELL = "bash";

// Where the harness looks for its default shell, the one literal zsh path its text carries.
const DEFAULT_ZSH = "/bin/zsh";

// A path rather than a bare name, by either separator, as which itself tells the two apart.
const SEPARATOR = /[\\/]/;

// A variable's shell name: the basename of its value, which may be a bare program name; none for an unset or empty one.
function nameOf(value: string | undefined): string | undefined {
  return value === undefined || value === "" ? undefined : basename(value);
}

function knownShell(name: string | undefined): string | undefined {
  return name !== undefined && KNOWN_SHELLS.has(name) ? name : undefined;
}

// Whether the override names an executable that is there: an absolute path to one, or a bare name found on `path`
// with its relative entries read from the tree where the harness runs (fenced checks, GAPS `shell`).
function executable(value: string, path: string | undefined, tree: string): boolean {
  if (isAbsolute(value)) return which.sync(value, { nothrow: true }) !== null;
  if (SEPARATOR.test(value) || path === undefined) return false;

  const entries = path
    .split(delimiter)
    .filter((entry) => entry !== "")
    .map((entry) => resolve(tree, entry));
  if (entries.length === 0) return false;

  return which.sync(value, { path: entries.join(delimiter), nothrow: true }) !== null;
}

// The shell the harness falls back on with no variable naming one: zsh where its one zsh path is an executable
// there, else bash (the image without zsh drew bash).
function defaultShell(zshAt: string): string {
  return which.sync(zshAt, { nothrow: true }) === null ? FALLBACK_SHELL : DEFAULT_SHELL;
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

/** The text of the environment piece's Shell line for a request made from `inputs`, as the harness composes it; `zshAt` is where the default zsh is looked for. */
export function shellLine(inputs: SlotInputs, zshAt = DEFAULT_ZSH): string {
  const settings = requestSettings(viewOf(inputs), inputs).environment;
  const variable = (name: string): string | undefined => settings[name] ?? inputs.env[name];
  const login = nameOf(variable(LOGIN_VARIABLE));
  const picked =
    overrideShell(variable(SHELL_VARIABLE), variable(PATH_VARIABLE), inputs.tree) ??
    knownShell(login) ??
    defaultShell(zshAt);

  return login === undefined || login === picked ? picked : `${picked} (login shell: ${login})`;
}

/** The shell slot's rule for this harness: the Shell line's text, which `slotSite` places after its label. */
export const shellRule: SlotValueRule = {
  note: "the shell the harness picks, bash or zsh from CLAUDE_CODE_SHELL where it is an executable there, else from SHELL, else zsh where /bin/zsh stands, else bash, the login shell noted after it where it differs",
  value: shellLine,
};
