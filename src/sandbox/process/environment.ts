// What every program inside the fence hands the harness: the environment it starts from, and the endpoint the
// recorder stands at for a harness of one dialect. Shared by the inner program, the command program and the
// catalog script, and no entry of its own, so a bundle that inlines it runs no main.

import { pickBy } from "es-toolkit";
import type { Endpoint } from "../../harnesses/contract/records/records.ts";
import { DIALECTS } from "../../request/dialects.ts";
import type { DialectName, KeyHeader } from "../../request/records.ts";
import { tempVariables } from "../../shared/temp.ts";
import type { SandboxPaths } from "./records.ts";

// The harness starts from the sandbox's environment, never the caller's, so a profile reads the same whoever built it:
// a variable of the caller's once reached a request's billing header. PATH and SHELL alone are the machine's; the
// temp directory is the sandbox's own, since under the caller's the harness's scratch directories outlived the
// sandbox on the host, and the temp slot names what a harness prints of it.
const LOCALE = "C.UTF-8";
const TERMINAL = "dumb";
// SHELL stays, so the harness reads the shell the caller's own run would, and the shell slot marks what it prints; a
// harness that finds none names its own default, which a build would freeze.
const MACHINE_VARIABLES: readonly string[] = ["SHELL"];
// The key the harness sends the recorder, which reads none of it: a value, so every harness's own knob is filled,
// as a bearer token, the one form every harness has a knob for and the one the profiles were built under.
const RECORDER_KEY = "verbatim";
const RECORDER_KEY_HEADER: KeyHeader = "authorization";

/** The environment the harness process starts from: the machine's PATH and SHELL, the sandbox's paths and temp directory with a fixed locale and terminal and the zone the outer process resolved, then the plug-in's own variables over them. */
export function harnessEnvironment(
  machine: Readonly<Record<string, string | undefined>>,
  paths: SandboxPaths,
  own: Readonly<Record<string, string>>,
  zone: string,
): Record<string, string> {
  const kept = pickBy(
    machine,
    (value, key) => MACHINE_VARIABLES.includes(key) && value !== undefined,
  );

  return {
    PATH: machine.PATH ?? "",
    ...kept,
    HOME: paths.userHome,
    XDG_CONFIG_HOME: paths.configDir,
    ...tempVariables(paths.tempDir),
    LANG: LOCALE,
    TERM: TERMINAL,
    TZ: zone,
    ...own,
  };
}

/** The recorder at `origin` as a harness of `dialect` is pointed at it: the base URL in the dialect's convention, the one key as a bearer token, no headers. */
export function recorderEndpoint(origin: string, dialect: DialectName): Endpoint {
  return {
    url: `${origin}${DIALECTS[dialect].base}`,
    key: RECORDER_KEY,
    keyHeader: RECORDER_KEY_HEADER,
    headers: [],
  };
}
