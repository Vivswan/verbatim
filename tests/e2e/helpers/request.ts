// What the CLI prints, read back for the gate: a call's refusal, the neutral request `verbatim request` prints with
// no `--as` (src/request/records.ts `Request`), and the verdict on `--check --drop-unsupported` over a suite member
// as given. `to` and `request` write the session by one rule, so the check must list the paths `to` listed for the
// same member; what else each reading asks for is its function's own.
import { isDeepStrictEqual } from "node:util";
import { EXIT_DRIFT, EXIT_OK } from "../../../src/cli/app/records.ts";
import type { Collected } from "../../../src/sandbox/process/util.ts";
import { isJsonObject, type JsonObject, parsedObject } from "../../../src/shared/json.ts";
import { droppedPaths } from "../../helpers/atif/dropped.ts";
import { type Verdict, verdict } from "../../helpers/repo/verdict.ts";

const UNDROPPED =
  "request --drop-unsupported: to dropped nothing of any member, so no member exercises the drop on the way in";

/** The commands the tier runs; `request` is one step per mode flag in the timing table. */
export type Command = "prefetch" | "to" | "from" | "request";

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
