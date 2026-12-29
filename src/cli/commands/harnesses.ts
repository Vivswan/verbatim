// `harnesses`: one line per plug-in with the version installed, the versions a profile exists for, and the
// versions `prefetch --keep` left a binary for. A binary that fails its probe is that line's state, every line still
// prints, and the command then refuses naming the failure.
import { parseArgs } from "node:util";
import {
  type BinaryState,
  type HarnessId,
  type HarnessStatus,
  harnesses,
  type Inventory,
  inventory,
} from "../../api/index.ts";
import { EXIT_OK } from "../app/records.ts";
import { probeFailures, runCommand } from "../app/util.ts";

function listed(label: string, versions: readonly string[], none: string): string {
  return versions.length === 0 ? none : `${label} ${versions.join(" ")}`;
}

function versionsOf(entries: readonly HarnessId[], name: string): string[] {
  return entries.filter((entry) => entry.name === name).map((entry) => entry.version);
}

function installed(binary: BinaryState): string {
  if (binary.state === "installed") return `installed ${binary.version}`;
  if (binary.state === "absent") return "not installed";

  return "probe failed";
}

function describe(status: HarnessStatus, cache: Inventory, width: number): string {
  const columns = [
    status.name.padEnd(width),
    installed(status.binary),
    listed("profile", versionsOf(cache.profiles, status.name), "no profile"),
    listed("kept", versionsOf(cache.kept, status.name), ""),
  ];

  return `${columns.filter((column) => column !== "").join("  ")}\n`;
}

/** Print the plug-in table; takes no arguments. */
export async function runHarnesses(args: readonly string[]): Promise<number> {
  return runCommand("harnesses", async () => {
    parseArgs({ args: [...args], options: {}, strict: true, allowPositionals: false });
    const statuses = await harnesses();
    const cache = await inventory();
    const width = Math.max(...statuses.map((status) => status.name.length), 0);

    for (const status of statuses) process.stdout.write(describe(status, cache, width));

    const failed = probeFailures(statuses);
    if (failed.length > 0) throw new Error(failed.join("; "));

    return EXIT_OK;
  });
}
