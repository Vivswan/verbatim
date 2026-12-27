// `harnesses`: one line per plug-in with the version installed, the versions a profile exists for, and the
// versions `prefetch --keep` left a binary for.
import { parseArgs } from "node:util";
import type { Harness } from "../harnesses/records.ts";
import { HARNESSES } from "../harnesses/registry.ts";
import { type CacheRoot, cacheRoot } from "../profile/records.ts";
import { keptVersions, storedVersions } from "../profile/store.ts";
import { EXIT_OK } from "./records.ts";
import { runCommand } from "./util.ts";

function listed(label: string, versions: readonly string[], none: string): string {
  return versions.length === 0 ? none : `${label} ${versions.join(" ")}`;
}

async function describe(plugin: Harness, root: CacheRoot, width: number): Promise<string> {
  const installed = await plugin.launch.binary();
  const columns = [
    plugin.name.padEnd(width),
    installed === undefined ? "not installed" : `installed ${installed.version}`,
    listed("profile", await storedVersions(root, plugin.name), "no profile"),
    listed("kept", await keptVersions(root, plugin.name), ""),
  ];

  return `${columns.filter((column) => column !== "").join("  ")}\n`;
}

/** Print the plug-in table; takes no arguments. */
export async function runHarnesses(args: readonly string[]): Promise<number> {
  return runCommand("harnesses", async () => {
    parseArgs({ args: [...args], options: {}, strict: true, allowPositionals: false });
    const root = cacheRoot(process.env);
    const width = Math.max(...HARNESSES.map((plugin) => plugin.name.length), 0);

    for (const plugin of HARNESSES) {
      process.stdout.write(await describe(plugin, root, width));
    }

    return EXIT_OK;
  });
}
