// What every command shares: the one place a command's failure becomes a stderr line and an exit code, and the
// settling of a harness reference against the plug-ins and the installed binary.
import { type Binary, type Harness as Plugin, parseHarnessRef } from "../harnesses/records.ts";
import { HARNESSES } from "../harnesses/registry.ts";
import type { HarnessId } from "../request/records.ts";
import { EXIT_USAGE } from "./records.ts";

/** A reference settled: the plug-in, the version it means, and the installed binary when it is of that version. */
export interface ResolvedHarness {
  readonly plugin: Plugin;
  readonly harness: HarnessId;
  readonly binary?: Binary;
}

/**
 * Run a command's body; any error it throws is the command's refusal, printed as `verbatim <name>: <message>`.
 *
 * @returns the body's exit code, or 2 after a refusal
 */
export async function runCommand(name: string, body: () => Promise<number>): Promise<number> {
  try {
    return await body();
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    process.stderr.write(`verbatim ${name}: ${error.message}\n`);
    return EXIT_USAGE;
  }
}

/**
 * The plug-in a harness name means.
 *
 * @throws {Error} no plug-in has the name
 */
export function pluginNamed(name: string): Plugin {
  const plugin = HARNESSES.find((candidate) => candidate.name === name);
  if (plugin === undefined) {
    throw new Error(`unknown harness ${JSON.stringify(name)}; \`verbatim harnesses\` lists them`);
  }

  return plugin;
}

/**
 * Settle a reference in the CLI grammar: no version means the installed binary's.
 *
 * @throws {Error} the reference is malformed, names no plug-in, names no version with no binary installed, or
 * names `latest`, which only `prefetch` settles
 */
export async function resolveHarness(text: string): Promise<ResolvedHarness> {
  const ref = parseHarnessRef(text);
  const plugin = pluginNamed(ref.name);
  const installed = await plugin.launch.binary();

  if (ref.version === undefined) {
    if (installed === undefined) {
      throw new Error(`no installed ${ref.name} binary; name a version as ${ref.name}@<version>`);
    }

    return { plugin, harness: { name: ref.name, version: installed.version }, binary: installed };
  }

  if (ref.version === "latest") {
    throw new Error(
      `@latest is settled by prefetch; run \`verbatim prefetch ${ref.name}@latest\`, then name the version it prints`,
    );
  }

  const harness = { name: ref.name, version: ref.version };

  return installed?.version === ref.version
    ? { plugin, harness, binary: installed }
    : { plugin, harness };
}
