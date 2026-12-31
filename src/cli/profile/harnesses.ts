// `harnesses`: one line per plug-in with the version it is verified at, the version installed, the versions a
// profile exists for with the model strings it is stored under, the same for the builds `profile build --keep` left, and
// the versions a fetched binary is cached for. A binary that fails its probe is that line's state, every line still
// prints, and the command then refuses naming the failure.
import { Command, type CommandUnknownOpts } from "commander";
import {
  type BinaryState,
  type HarnessId,
  type HarnessStatus,
  harnesses,
  type Inventory,
  inventory,
  type ProfileKey,
  printKeyModel,
} from "../../api/entry/index.ts";
import { EXIT_OK } from "../app/records.ts";
import { action, probeFailures } from "../app/util.ts";

function listed(label: string, versions: readonly string[], none: string): string {
  return versions.length === 0 ? none : `${label} ${versions.join(" ")}`;
}

// Each version once, its keys in parentheses in the listing's order, the model JSON-spelled and a provider after it,
// `2.1.353 ("probe-model", "claude-sonnet-4-5", "gpt-6" under openai)`, so one with a comma or a space reads as one entry.
function versionsOf(entries: readonly ProfileKey[], name: string): string[] {
  const own = entries.filter((entry) => entry.harness.name === name);
  const byVersion = Map.groupBy(own, (entry) => entry.harness.version);

  return [...byVersion].map(
    ([version, keys]) => `${version} (${keys.map(printKeyModel).join(", ")})`,
  );
}

// The versions a fetched binary is cached for, in the listing's order.
function fetchedOf(entries: readonly HarnessId[], name: string): string[] {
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
    `verified ${status.verified}`,
    installed(status.binary),
    listed("profile", versionsOf(cache.profiles, status.name), "no profile"),
    listed("kept", versionsOf(cache.kept, status.name), ""),
    listed("fetched", fetchedOf(cache.binaries, status.name), ""),
  ];

  return `${columns.filter((column) => column !== "").join("  ")}\n`;
}

async function runHarnesses(): Promise<number> {
  const statuses = await harnesses();
  const cache = await inventory();
  const width = Math.max(...statuses.map((status) => status.name.length), 0);

  for (const status of statuses) process.stdout.write(describe(status, cache, width));

  const failed = probeFailures(statuses);
  if (failed.length > 0) throw new Error(failed.join("; "));

  return EXIT_OK;
}

/** The `harnesses` command: print the plug-in table; takes no arguments. */
export function harnessesCommand(): CommandUnknownOpts {
  const command = new Command("harnesses")
    .summary(
      "every plug-in: the verified version, the version installed, the profiles stored, the builds kept, the binaries fetched",
    )
    .description(
      "One line per plug-in: the version its record is verified at, the version installed on this machine, the versions a profile is stored for with the model strings, and the providers, it is stored under, " +
        "the same for the builds `profile build --keep` kept, and the versions a fetched binary is cached for. " +
        "A binary whose probe fails is that line's state, and the command exits 2 after the table naming it.",
    );

  return command.action(action(command, runHarnesses));
}
