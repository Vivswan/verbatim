// `prefetch`: warm the caches for each reference, or for every installed harness when none is named.
import { Command, type CommandUnknownOpts } from "commander";
import {
  type HarnessRef,
  harnesses,
  type PrefetchOutcome,
  parseHarnessRef,
  prefetch,
  printHarnessRef,
} from "../../api/index.ts";
import { EXIT_OK } from "../app/records.ts";
import { action, type FlagsOf, isolateOption, notice, probeFailures } from "../app/util.ts";

function line() {
  return new Command("prefetch")
    .summary("build the profile of a harness version ahead of its first use")
    .description(
      "Make the profile of a harness version exist ahead of its first `to` or `request`: the binary is the installed one or is fetched, the profile is built from two runs in the fence, " +
        "and a fetched binary is removed once the profile exists. With no reference, every installed harness.",
    )
    .argument(
      "[harness...]",
      "each as <name>[@<version>]; the installed version when none is named, @latest the newest release (default: every installed harness)",
    )
    .option(
      "--keep",
      "build even when the profile is present, and keep the probe's evidence under the cache, a fetched binary beside it",
    )
    .option("--rebuild", "build the profile again when one is stored")
    .addOption(isolateOption("the profile build"));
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

function describe(outcome: PrefetchOutcome): string {
  const ref = printHarnessRef(outcome.harness);
  const what = outcome.built
    ? `profile built at ${outcome.path}`
    : `profile present at ${outcome.path}`;
  const kept =
    outcome.kept === undefined
      ? ""
      : `; kept under ${outcome.kept}${outcome.fetched ? "" : " (the installed binary stays where it is)"}`;
  const fetched =
    outcome.fetched && outcome.kept === undefined ? "; the fetched binary was removed" : "";

  return `${ref}: ${what}${kept}${fetched}\n`;
}

// Every reference's grammar is checked before the probe a plain prefetch runs.
async function runPrefetch(texts: string[], flags: FlagsOf<typeof line>): Promise<number> {
  const named = texts.map(parseHarnessRef);
  const refs = named.length === 0 ? await installedRefs() : named;
  if (refs.length === 0) {
    notice("no harness is installed; name one as <name>@<version>");
    return EXIT_OK;
  }

  for (const harness of refs) {
    const outcome = await prefetch({
      harness,
      keep: flags.keep === true,
      rebuild: flags.rebuild === true,
      isolate: flags.isolate,
      notice,
    });
    process.stdout.write(describe(outcome));
  }

  return EXIT_OK;
}

/** The `prefetch` command: build the profile of each reference, fetching the binary when it is not installed. */
export function prefetchCommand(): CommandUnknownOpts {
  const command = line();

  return command.action(action(command, runPrefetch));
}
