// `profile build`: the profiles of each reference made to exist, or of every installed harness when none is named,
// under each model string given, or the probe name alone.
import { Command, type CommandUnknownOpts } from "commander";
import {
  gapKinds,
  type HarnessRef,
  harnesses,
  type InexactProfile,
  type ProfileBuildOutcome,
  parseHarnessRef,
  printProfileKey,
  profileBuild,
  verifiedClauseFor,
} from "../../api/entry/index.ts";
import { EXIT_OK } from "../app/records.ts";
import {
  action,
  concurrencyOption,
  type FlagsOf,
  fenceOption,
  notice,
  probeFailures,
} from "../app/util.ts";

function line() {
  return new Command("build")
    .summary("build the profiles of a harness version ahead of their first use")
    .description(
      "Make the profiles of a harness version exist ahead of their first `to` or `request`: the binary is the installed one or is fetched once into the cache's binaries folder, where every later build and live run finds it, " +
        "and one profile is built from two runs in the fence per model string named (and one process fed every turn where the plug-in drives one). " +
        "With no reference, every installed harness; with no --model, the probe name alone, which serves a request for that name and no other.",
    )
    .argument(
      "[harness...]",
      "each as <name>[@<version>]; the installed version when none is named, @latest the newest release (default: every installed harness)",
    )
    .option(
      "--model <id>",
      "a model string to build a profile under, as a trajectory names it; repeatable (default: the probe name)",
      (value: string, previous: string[]) => [...previous, value],
      [] as string[],
    )
    .option(
      "--provider <id>",
      "the harness's provider identity to build under, one the plug-in declares (default: the launcher's own)",
    )
    .option(
      "--keep",
      "keep the probe's evidence of each build that runs under the cache's kept folder; a fetched binary stays in the cache's binaries folder either way, and a profile that stands builds nothing (--rebuild builds again)",
    )
    .option("--rebuild", "build again when a profile is stored")
    .addOption(fenceOption("the profile build"))
    .addOption(concurrencyOption("a profile build"));
}

// A probe that failed is refused before anything is built, since that harness may well be installed.
async function installedRefs(): Promise<HarnessRef[]> {
  const statuses = await harnesses();
  const failed = probeFailures(statuses);
  if (failed.length > 0) throw new Error(failed.join("; "));

  return statuses.flatMap((status) =>
    status.binary.state === "installed" ? [{ name: status.name }] : [],
  );
}

// The open rows' kinds, named under their history where every row keeps one history off and the other is derivable
// (a process body stands, so the plug-in derives both); rows of both histories, or a profile with no process body
// (the plug-in derives the resumed history alone), name none.
function offWords(profile: InexactProfile): string {
  const { open } = profile.gaps;
  const [{ history }, ...rest] = open;
  const one = history !== "both" && rest.every((gap) => gap.history === history);
  const named = profile.request.process !== null && one;

  return `derived off${named ? ` under ${history}` : ""}: open gaps ${gapKinds(open).join(", ")}`;
}

// Whether the profile serves the derived request, as README's harness table says it: served, or off with the open
// kinds under the one history they keep off (offWords); then, where the profile's version is not the verified one,
// the verified version, so the caller learns the version the derive is measured at from this line and no page.
function derivedWords(outcome: ProfileBuildOutcome): string {
  const { name, version } = outcome.key.harness;
  const { profile } = outcome;
  const derived = profile.derived_exact ? "derived served" : offWords(profile);
  const verified = verifiedClauseFor({ name, verifiedVersion: outcome.verified }, version);

  return verified === undefined ? derived : `${derived}; ${verified}`;
}

// What a build ran from and left behind: the cache folder a fetched binary went into, and the kept evidence; with
// --keep on a profile that stands, that nothing ran, so nothing was kept.
function builtWords(outcome: ProfileBuildOutcome, keep: boolean): string {
  if (!outcome.built)
    return keep ? "; nothing kept, since no build ran (--rebuild builds again)" : "";

  const fetched =
    outcome.fetched === undefined ? "" : `; from the fetched binary under ${outcome.fetched}`;
  const kept = outcome.kept === undefined ? "" : `; evidence kept under ${outcome.kept}`;

  return `${fetched}${kept}`;
}

// One line per model; a line for the probe name says whose profile it is, since nothing named the model.
function describe(outcome: ProfileBuildOutcome, named: boolean, keep: boolean): string {
  const ref = printProfileKey(outcome.key);
  const what = outcome.built
    ? `profile built at ${outcome.path}`
    : `profile present at ${outcome.path}`;
  const scope = named ? "" : "; for the probe name alone (name a model string with --model)";

  return `${ref}: ${what}; ${derivedWords(outcome)}${builtWords(outcome, keep)}${scope}\n`;
}

// Every reference's grammar is checked before the probe a plain profile build runs.
async function runProfileBuild(texts: string[], flags: FlagsOf<typeof line>): Promise<number> {
  const named = texts.map(parseHarnessRef);
  const refs = named.length === 0 ? await installedRefs() : named;
  if (refs.length === 0) {
    notice("no harness is installed; name one as <name>@<version>");
    return EXIT_OK;
  }

  const explicit = flags.model.some((model) => model !== "");
  for (const harness of refs) {
    await profileBuild({
      harness,
      models: flags.model,
      ...(flags.provider === undefined ? {} : { provider: flags.provider }),
      keep: flags.keep === true,
      rebuild: flags.rebuild === true,
      fence: flags.fence,
      concurrency: flags.concurrency,
      notice,
      each: (outcome) => process.stdout.write(describe(outcome, explicit, flags.keep === true)),
    });
  }

  return EXIT_OK;
}

/** The `profile build` command: build the profiles of each reference under each model string, the binary fetched into the cache when it is not installed. */
export function profileBuildCommand(): CommandUnknownOpts {
  const command = line();

  return command.action(action(command, runProfileBuild));
}
