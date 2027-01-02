// The environment a run of this harness starts from: the variables that confine it to the placement's homes, the
// launch's own over the fence's base, and the start a fenced run composes from them, which every reader of a
// configuration under the placement (the derive, the writer, the launch's walk) substitutes tokens under. Apart from
// the launcher so the request modules read it without the launcher's process code.

import { join, resolve } from "node:path";
import { processZone } from "../../../profile/measure/slots.ts";
import { harnessEnvironment, RECORDER_KEY } from "../../../sandbox/process/environment.ts";
import { runtimeParent } from "../../../sandbox/process/home.ts";
import { osTempDir } from "../../../shared/temp.ts";
import type { RunStart } from "../../contract/harness/harness.ts";
import { callerUser } from "../../contract/harness/launch.ts";
import type { Roots } from "../../contract/records/records.ts";
import { CONFIG_PATH, PIN } from "../harness/provider.ts";

// The variable the shell's process daemon reads its socket directory from, which the launch points at the
// sandbox's runtime directory (launch.ts socketDir).
const SOCKET_DIR_VARIABLE = "OPENCODE_PTY_SOCKET_DIR";

/** The variables that confine the harness to the placement's homes; `OPENCODE_CONFIG` is where `env` writes the config. */
export interface HomeEnv extends Record<string, string> {
  readonly OPENCODE_CONFIG: string;
}

/** The homes' variables: the store is the data directory under the harness home; the config, the cache, and the state are the user home's. */
export function homeEnv(placement: Roots): HomeEnv {
  return {
    HOME: placement.userHome,
    XDG_CONFIG_HOME: join(placement.userHome, ".config"),
    XDG_DATA_HOME: join(placement.home, ".local", "share"),
    XDG_CACHE_HOME: join(placement.userHome, ".cache"),
    XDG_STATE_HOME: join(placement.userHome, ".local", "state"),
    OPENCODE_CONFIG: join(placement.userHome, CONFIG_PATH),
  };
}

/**
 * The variables the launch hands the harness beside the fence's base, what `env` returns once the pin is written:
 * the homes' (homeEnv), the key under the pin's variable, and the shell daemon's socket directory, the runtime
 * directory itself; a value alone, judged by `env` before it spawns (launch.ts socketDir), never by a derive that
 * spawns nothing.
 */
export function launchVariables(
  input: Roots & { readonly runtimeDir: string; readonly key: string },
): HomeEnv & Record<string, string> {
  return {
    ...homeEnv(input),
    [PIN.keyVariable]: input.key,
    [SOCKET_DIR_VARIABLE]: input.runtimeDir,
  };
}

/**
 * The environment a fenced run's harness starts from, as the fence's program lays the launcher's variables `own`
 * over the run's start (sandbox/process/inside.ts): what a configuration read inside the fence is read under, the
 * account and zone the run was given among it.
 */
export function startEnvironment(
  run: RunStart,
  own: Readonly<Record<string, string>>,
): Readonly<Record<string, string>> {
  return { ...run.environment, ...own };
}

/**
 * The environment a fenced run of this harness starts from over `roots`, composed as the fence's program composes
 * it (sandbox/process/inside.ts): the fence's base over this machine, then `env`'s variables over it, the two
 * builders the live run goes through, so a derive reading a project file's `{env:}` tokens reads what the harness
 * there reads, a variable the launch sets present and one it does not set absent by construction. `temp` is the
 * run's temp directory (the temp slot's); `runtimeDir` the sandbox's runtime directory, by default the parent the
 * sandbox makes its own under, so a derive's default differs from a fenced run's in OPENCODE_PTY_SOCKET_DIR alone
 * (the run's own directory is made per run); the key the recorder's, which every fenced run launches under; the
 * zone and the account this process's, as the fence takes them.
 */
export function runEnvironmentOf(
  roots: Roots,
  temp: string,
  runtimeDir: string = runtimeParent() ?? osTempDir(),
): Readonly<Record<string, string>> {
  const userHome = resolve(roots.userHome);

  return harnessEnvironment(
    process.env,
    { userHome, configDir: join(userHome, ".config"), tempDir: temp },
    launchVariables({ ...roots, userHome, runtimeDir, key: RECORDER_KEY }),
    processZone(),
    callerUser(),
  );
}
