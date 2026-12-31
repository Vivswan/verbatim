// What the CLI prints, read back for the release tier: a call's refusal, the profile a `profile build` made exist, the neutral
// request `verbatim request` prints with no `--as` (src/request/records.ts `Request`), and the verdict on
// `--check --drop-unsupported` over a suite member as given. `to` and `request` write the session by one rule, so the
// check must list the paths `to` listed for the same member; what else each reading asks for is its function's own.
import { isDeepStrictEqual } from "node:util";
import { parseCommandString } from "execa";
import { EXIT_DRIFT, EXIT_OK } from "../../../src/cli/app/records.ts";
import { printHarnessRef } from "../../../src/harnesses/contract/records/records.ts";
import {
  cacheRoot,
  type Fence,
  type Profile,
  type ProfileKey,
  printProfileKey,
} from "../../../src/profile/store/records.ts";
import {
  readProfile,
  storedProfile,
  UnreadableProfileError,
} from "../../../src/profile/store/store.ts";
import type { Collected } from "../../../src/sandbox/process/util.ts";
import { messageOf } from "../../../src/shared/error.ts";
import { isJsonObject, type JsonObject, parsedObject } from "../../../src/shared/json.ts";
import { verbatimWith } from "../../cli/app/run.ts";
import { droppedPaths } from "../../helpers/atif/dropped.ts";
import { type Verdict, verdict } from "../../helpers/repo/verdict.ts";

const UNDROPPED =
  "request --drop-unsupported: to dropped nothing of any member, so no member exercises the drop on the way in";

/** The commands the tier runs; `request` is one step per mode flag in the timing table. */
export type Command = "profile build" | "to" | "from" | "request";

/** `verbatim <command> <flags>` in a harness's environment. */
export type Run = (command: Command, ...flags: string[]) => Promise<Collected>;

/** `verbatim` in `env`: a command's words (`profile build` is two of them), then its flags. */
export function verbatimIn(env: Readonly<Record<string, string>>): Run {
  return (command, ...flags) => verbatimWith(env, ...parseCommandString(command), ...flags);
}

/** What a build came to: the profile it made exist, or why there is none. */
export type Built =
  | { readonly profile: Profile; readonly failure?: never }
  | { readonly profile?: never; readonly failure: string };

/** The refusal a `verbatim <command>` call's exit is, with its stderr, or nothing when it exited 0. */
export function refusal(command: Command, outcome: Collected): string | undefined {
  if (outcome.code === EXIT_OK) return undefined;

  return `verbatim ${command} exited ${outcome.code}:\n${outcome.stderr}`;
}

/**
 * The printed neutral request `text` holds (JSON, one object, the harness's name and version, the model, the
 * params), or nothing when it is no such request.
 */
export function neutralRequest(text: string): JsonObject | undefined {
  const value = parsedObject(text);
  const neutral =
    value !== undefined &&
    isJsonObject(value.harness) &&
    typeof value.harness.name === "string" &&
    typeof value.harness.version === "string" &&
    typeof value.model === "string" &&
    isJsonObject(value.params);

  return neutral ? value : undefined;
}

/** The flags of the `profile build` that makes `key`'s profile exist inside `fence`, under the key's provider where it names one, built again when `rebuild`: the one command the gate and its helper tests build with. */
export function buildFlags(key: ProfileKey, fence: Fence, rebuild: boolean): string[] {
  return [
    printHarnessRef(key.harness),
    "--model",
    key.model,
    ...(key.provider === undefined ? [] : ["--provider", key.provider]),
    ...(rebuild ? ["--rebuild"] : []),
    "--fence",
    fence,
  ];
}

/**
 * The profile `verbatim profile build` makes exist under `key` through `run` inside the fence `fence` names and
 * under the key's provider where it names one, read back from `cache`.
 *
 * A stored profile built in another fence is built again (the gate's cache is keyed by the fence, so that is a local
 * cache's case); one under the current digest and fence the build itself keeps.
 *
 * A stored file the current build does not read as a profile is stale and left to the build, which replaces it.
 *
 * The failure: a cache that cannot be read, the build's own refusal, a build that left no profile to read, or a
 * build that ran with no fence, since the harness could then reach the network.
 */
export async function builtProfile(
  run: Run,
  key: ProfileKey,
  cache: string,
  fence: Exclude<Fence, "none">,
): Promise<Built> {
  const root = cacheRoot({ XDG_CACHE_HOME: cache });
  let stored: Profile | undefined;
  try {
    stored = await storedProfile(root, key);
  } catch (error) {
    if (!(error instanceof UnreadableProfileError)) {
      return {
        failure: `the cache of ${printProfileKey(key)} cannot be read:\n${messageOf(error)}`,
      };
    }
  }

  const rebuild = stored !== undefined && stored.fence !== fence;
  const outcome = await run("profile build", ...buildFlags(key, fence, rebuild));
  const failure = refusal("profile build", outcome);
  if (failure !== undefined) return { failure };

  let profile: Profile;
  try {
    profile = await readProfile(root, key);
  } catch (error) {
    return { failure: `the build exited 0 and left no profile to read:\n${messageOf(error)}` };
  }

  if (profile.fence === "none") {
    return {
      failure: `the build ran with no fence, so the harness could reach the network:\n${outcome.stderr}`,
    };
  }

  return { profile };
}

/** The arguments every `request` mode shares: the document, the turn, and the drop on the way in of what the store refuses, as `to` did. */
export function requestArgs(ref: string, atif: string, turn: readonly string[]): string[] {
  return [ref, "--atif", atif, ...turn, "--drop-unsupported"];
}

/** `request --check` on a document for a turn, inside `fence`. */
export function requestCheck(
  cli: Run,
  ref: string,
  atif: string,
  turn: readonly string[],
  fence: Fence,
): Promise<Collected> {
  return cli("request", ...requestArgs(ref, atif, turn), "--fence", fence, "--check");
}

function listed(paths: readonly string[]): string {
  return paths.length === 0 ? "nothing" : paths.join(", ");
}

/**
 * The verdict on `check`, a `request --check --drop-unsupported` run over the suite member `name` as given, which
 * must list `dropped`, the paths `to --drop-unsupported` dropped of that member, whatever the profile; a remainder
 * between derived and live fails under an `exact` profile and passes under an inexact one. A passing verdict shows
 * the dropped paths, then the remainder where there is one.
 */
export function checkVerdict(
  name: string,
  dropped: readonly string[],
  check: Collected,
  exact: boolean,
): Verdict {
  const dropping = dropped.length === 0 ? "" : `, dropping the ${dropped.length} fields to named`;
  const label = `request --check ${name}${dropping}`;

  if (check.code !== EXIT_OK && (check.code !== EXIT_DRIFT || check.stdout === "")) {
    return verdict(label, refusal("request", check));
  }

  const paths = droppedPaths(check.stderr);
  if (!isDeepStrictEqual(paths, dropped)) {
    return verdict(label, `request dropped ${listed(paths)}; to dropped ${listed(dropped)}`);
  }

  if (check.code === EXIT_DRIFT && exact) {
    return verdict(label, `the profile is exact, yet derived and live differ:\n${check.stdout}`);
  }

  const remainder = check.code === EXIT_DRIFT ? ": a remainder, the profile being inexact" : "";
  const detail = [dropped.join("\n"), check.stdout].filter((text) => text !== "").join("\n\n");

  return detail === "" ? verdict(label) : { label: `${label}${remainder}`, ok: true, detail };
}

/**
 * The one verdict a suite gets when `dropped`, each member's paths `to` dropped, is empty throughout, so the summary
 * says no member exercised the drop on the way in instead of passing in silence; nothing otherwise.
 */
export function undroppedSuite(dropped: readonly (readonly string[])[]): Verdict[] {
  return dropped.some((paths) => paths.length > 0) ? [] : [verdict(UNDROPPED)];
}
