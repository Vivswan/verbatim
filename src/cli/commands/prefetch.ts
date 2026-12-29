// `prefetch`: warm the caches for each reference, or for every installed harness when none is named.
import { parseArgs } from "node:util";
import {
  type HarnessRef,
  harnesses,
  type PrefetchOutcome,
  parseHarnessRef,
  prefetch,
  printHarnessRef,
} from "../../api/index.ts";
import { EXIT_OK } from "../app/records.ts";
import { fenceChoice, ISOLATE_OPTION, notice, probeFailures, runCommand } from "../app/util.ts";

const OPTIONS = {
  keep: { type: "boolean" },
  rebuild: { type: "boolean" },
  ...ISOLATE_OPTION,
} as const;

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

/** Build the profile of each reference, fetching the binary when it is not installed. */
export async function runPrefetch(args: readonly string[]): Promise<number> {
  return runCommand("prefetch", async () => {
    const { values, positionals } = parseArgs({
      args: [...args],
      options: OPTIONS,
      strict: true,
      allowPositionals: true,
    });
    // Every reference's grammar, then the fence's, before the probe a plain prefetch runs.
    const named = positionals.map(parseHarnessRef);
    const isolate = fenceChoice(values.isolate);
    const refs = named.length === 0 ? await installedRefs() : named;
    if (refs.length === 0) {
      notice("no harness is installed; name one as <name>@<version>");
      return EXIT_OK;
    }

    for (const harness of refs) {
      const outcome = await prefetch({
        harness,
        keep: values.keep === true,
        rebuild: values.rebuild === true,
        isolate,
        notice,
      });
      process.stdout.write(describe(outcome));
    }

    return EXIT_OK;
  });
}
