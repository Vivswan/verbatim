// `prefetch`: warm the caches for each reference, or for every installed harness when none is named.
import { parseArgs } from "node:util";
import { type HarnessRef, parseHarnessRef, printHarnessRef } from "../harnesses/records.ts";
import { HARNESSES } from "../harnesses/registry.ts";
import { type PrefetchOutcome, prefetch } from "../profile/prefetch.ts";
import { cacheRoot } from "../profile/records.ts";
import { EXIT_OK } from "./records.ts";
import { fenceChoice, ISOLATE_OPTION, notice, pluginNamed, runCommand } from "./util.ts";

const OPTIONS = {
  keep: { type: "boolean" },
  rebuild: { type: "boolean" },
  ...ISOLATE_OPTION,
} as const;

async function installedRefs(): Promise<HarnessRef[]> {
  const refs: HarnessRef[] = [];
  for (const plugin of HARNESSES) {
    if ((await plugin.launch.binary()) !== undefined) refs.push({ name: plugin.name });
  }

  return refs;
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
    const refs =
      positionals.length === 0 ? await installedRefs() : positionals.map(parseHarnessRef);
    if (refs.length === 0) {
      notice("no harness is installed; name one as <name>@<version>");
      return EXIT_OK;
    }

    for (const ref of refs) {
      const outcome = await prefetch(pluginNamed(ref.name), ref, {
        root: cacheRoot(process.env),
        keep: values.keep === true,
        rebuild: values.rebuild === true,
        fence: fenceChoice(values.isolate),
        notice,
        env: process.env,
      });
      process.stdout.write(describe(outcome));
    }

    return EXIT_OK;
  });
}
