// `prefetch`: warm the caches for each reference, or for every installed harness when none is named, under each
// model string given, or the probe name alone.
import { Command, type CommandUnknownOpts } from "commander";
import {
  gapKinds,
  type HarnessRef,
  harnesses,
  type PrefetchOutcome,
  parseHarnessRef,
  prefetch,
  printProfileKey,
  verifiedClauseFor,
} from "../../api/index.ts";
import { EXIT_OK } from "../app/records.ts";
import {
  action,
  concurrencyOption,
  type FlagsOf,
  isolateOption,
  notice,
  probeFailures,
} from "../app/util.ts";

function line() {
  return new Command("prefetch")
    .summary("build the profiles of a harness version ahead of their first use")
    .description(
      "Make the profiles of a harness version exist ahead of their first `to` or `request`: the binary is the installed one or is fetched once into the cache's binaries folder, where every later build and live run finds it, " +
        "and one profile is built from two runs in the fence per model string named. With no reference, every installed harness; with no --model, the probe name alone, which serves a request for that name and no other.",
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
      "build even when a profile is present, and keep the probe's evidence under the cache's kept folder, a copy of a fetched binary beside it",
    )
    .option("--rebuild", "build a profile again when one is stored")
    .addOption(isolateOption("the profile build"))
    .addOption(concurrencyOption("a profile build"));
}

// A probe that failed is refused before anything is prefetched, since that harness may well be installed.
async function installedRefs(): Promise<HarnessRef[]> {
  const statuses = await harnesses();
  const failed = probeFailures(statuses);
  if (failed.length > 0) throw new Error(failed.join("; "));

  return statuses.flatMap((status) =>
    status.binary.state === "installed" ? [{ name: status.name }] : [],
  );
}

// Whether the profile serves the derived request, as README's harness table says it: served, or off with the open
// kinds; then, where the profile's version is not the verified one, the verified version, so the caller learns the
// version the derive is measured at from this line and no page.
function derivedWords(outcome: PrefetchOutcome): string {
  const { name, version } = outcome.key.harness;
  const derived = outcome.profile.derived_exact
    ? "derived served"
    : `derived off: open gaps ${gapKinds(outcome.profile.gaps.open).join(", ")}`;
  const verified = verifiedClauseFor({ name, verifiedVersion: outcome.verified }, version);

  return verified === undefined ? derived : `${derived}; ${verified}`;
}

// What a build ran from and left behind: the cache folder a fetched binary went into, and the kept folder.
function builtWords(outcome: PrefetchOutcome): string {
  if (!outcome.built) return "";

  const fetched =
    outcome.fetched === undefined ? "" : `; from the fetched binary under ${outcome.fetched}`;
  const installed =
    outcome.fetched === undefined ? " (the installed binary stays where it is)" : "";
  const kept = outcome.kept === undefined ? "" : `; kept under ${outcome.kept}${installed}`;

  return `${fetched}${kept}`;
}

// One line per model; a line for the probe name says whose profile it is, since nothing named the model.
function describe(outcome: PrefetchOutcome, named: boolean): string {
  const ref = printProfileKey(outcome.key);
  const what = outcome.built
    ? `profile built at ${outcome.path}`
    : `profile present at ${outcome.path}`;
  const scope = named ? "" : "; for the probe name alone (name a model string with --model)";

  return `${ref}: ${what}; ${derivedWords(outcome)}${builtWords(outcome)}${scope}\n`;
}

// Every reference's grammar is checked before the probe a plain prefetch runs.
async function runPrefetch(texts: string[], flags: FlagsOf<typeof line>): Promise<number> {
  const named = texts.map(parseHarnessRef);
  const refs = named.length === 0 ? await installedRefs() : named;
  if (refs.length === 0) {
    notice("no harness is installed; name one as <name>@<version>");
    return EXIT_OK;
  }

  const explicit = flags.model.some((model) => model !== "");
  for (const harness of refs) {
    await prefetch({
      harness,
      models: flags.model,
      ...(flags.provider === undefined ? {} : { provider: flags.provider }),
      keep: flags.keep === true,
      rebuild: flags.rebuild === true,
      isolate: flags.isolate,
      concurrency: flags.concurrency,
      notice,
      each: (outcome) => process.stdout.write(describe(outcome, explicit)),
    });
  }

  return EXIT_OK;
}

/** The `prefetch` command: build the profiles of each reference under each model string, the binary fetched into the cache when it is not installed. */
export function prefetchCommand(): CommandUnknownOpts {
  const command = line();

  return command.action(action(command, runPrefetch));
}
