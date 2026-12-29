// The binary a harness is tested with: the one `launch.binary` already finds at the pinned version (the shipped
// example script, or a folder a cache filled), else the one `launch.fetch` puts in that folder, which `launch.binary`
// must then find there, since the version is what that executable itself reports. The folder sits first on PATH while
// the plug-in looks, and the test keeps it there for every command it runs. A fetch the plug-in refuses or the network
// fails is the one outcome of its own, which the caller turns into a skip or a failure; what the plug-in's discovery
// or the file system throws is thrown.
import { mkdirSync, rmSync } from "node:fs";
import { delimiter } from "node:path";
import type { Binary, Harness } from "../../../src/harnesses/contract/records.ts";
import { within } from "../../../src/sandbox/process/util.ts";

/** The pin that names a harness's newest release, settled by the fetch and never by an installed binary. */
export const LATEST = "latest";

// The codes a download fails with when the network is the reason, as bun 1.5's fetch spells them on the error it
// throws: the registry unresolvable or unreachable, the connection refused, reset, or timed out. A fetch that fails
// with any other string code failed on the runner itself, a TLS or certificate code included, since the trust store
// is the runner's; bun's own timeout throws a DOMException whose code is a number, a plain failure, hence unavailable.
const NETWORK_CODES: ReadonlySet<string> = new Set([
  "ENOTFOUND",
  "EAI_AGAIN",
  "ECONNREFUSED",
  "ECONNRESET",
  "ECONNABORTED",
  "ETIMEDOUT",
  "ENETUNREACH",
  "ENETDOWN",
  "EHOSTUNREACH",
  "EPIPE",
]);

/** The binary at the pin, or the fetch's failure. */
export type Resolution = { readonly binary: Binary } | { readonly unavailable: string };

/** PATH with `dir` first. */
export function pathWith(dir: string): string {
  return [dir, process.env.PATH ?? ""].filter((entry) => entry !== "").join(delimiter);
}

// A plug-in's own refusal (no build for this platform, a 404, an archive without the binary) is a plain Error, and a
// network failure carries one of the codes above; a code outside them is the file system's, which no skip may hide.
function isRunnerFailure(error: unknown): boolean {
  const code = error instanceof Error ? (error as { readonly code?: unknown }).code : undefined;

  return typeof code === "string" && !NETWORK_CODES.has(code);
}

/** `look` with `path` as the PATH, the launcher's restored after, whatever `look` does. */
export async function onPath<T>(path: string, look: () => Promise<T>): Promise<T> {
  const previous = process.env.PATH;
  process.env.PATH = path;
  try {
    return await look();
  } finally {
    if (previous === undefined) delete process.env.PATH;
    else process.env.PATH = previous;
  }
}

/**
 * The binary at `pin`: the installed one when `launch.binary` reports that version with `dir` on PATH, else the one
 * fetched into `dir`, emptied first, as `launch.binary` then finds it there. A concrete pin is the version that
 * executable must report; `latest` is whatever it reports.
 *
 * @throws {Error} the plug-in's discovery failed, the file system failed during the fetch, the folder could not be
 *   made, the plug-in's discovery does not find the fetched binary in the folder, or the binary fetched for a
 *   concrete pin reports another version
 */
export async function resolveBinary(
  plugin: Harness,
  pin: string,
  dir: string,
): Promise<Resolution> {
  const installed = await onPath(pathWith(dir), () => plugin.launch.binary());
  if (installed !== undefined && installed.version === pin) return { binary: installed };

  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  try {
    await plugin.launch.fetch(pin, dir);
  } catch (error) {
    if (isRunnerFailure(error)) throw error;
    return { unavailable: error instanceof Error ? error.message : String(error) };
  }

  const found = await onPath(pathWith(dir), () => plugin.launch.binary());
  if (found === undefined || !within(dir, found.path)) {
    throw new Error(
      `${plugin.name}@${pin}: the binary fetched into ${dir} is not the one the plug-in finds`,
    );
  }
  if (pin !== LATEST && found.version !== pin) {
    throw new Error(
      `${plugin.name}@${pin}: the binary fetched for the pin reports ${found.version}`,
    );
  }

  return { binary: found };
}
