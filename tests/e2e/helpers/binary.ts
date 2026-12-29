// The binary a harness is tested with: the one `launch.binary` already finds at the pinned version, else the one
// `launch.fetch` puts in the folder, which `launch.binary` must then find there, the version being what that
// executable reports. The pin `latest` is settled through `launch.latest` into a version first. The folder sits first
// on PATH while the plug-in looks, and the test keeps it there for every command it runs.
//
// A settle or a fetch that fails is one outcome with its cause: the network failed, the vendor does not serve the
// version, or the plug-in refused; what the plug-in's discovery or the file system throws is thrown. One rule judges
// the outcome for the gate's subject and its sources alike, and one function registers the test a subject gets.
import { test } from "bun:test";
import { mkdirSync, rmSync } from "node:fs";
import { delimiter } from "node:path";
import type { Binary, Harness } from "../../../src/harnesses/contract/records.ts";
import { messageOf, UnservedVersionError } from "../../../src/shared/error.ts";
import { within } from "../../../src/shared/fs.ts";
import { withVariable } from "../../shared/env.ts";
import { publishSummary } from "./report.ts";

/** The pin that names the release a harness's distribution calls its latest, settled through the plug-in and never by an installed binary. */
export const LATEST = "latest";

// How a failed fetch is read. bun 1.5's fetch puts the network's code on the error it throws. EBADRESP is bun's name
// for the resolver's EAI_FAIL. bun's own timeout is a DOMException, whose code is a number. A TLS or certificate code
// is thrown, never a skip. node-tar puts its TAR_* code on `code` only when no file system or codec code underlies
// the failure, so a Z_* decompression failure throws as a runner failure.

// The codes bun's fetch fails with when the network is the reason: unresolvable, unreachable, refused, reset, timed out.
const NETWORK_CODES: ReadonlySet<string> = new Set([
  "ENOTFOUND",
  "EAI_AGAIN",
  "EBADRESP",
  "ECONNREFUSED",
  "ECONNRESET",
  "ECONNABORTED",
  "ETIMEDOUT",
  "ENETUNREACH",
  "ENETDOWN",
  "EHOSTUNREACH",
  "EPIPE",
]);

// tar's own code, an archive it cannot read or refuses to extract: the vendor's doing, never the runner's.
const ARCHIVE_CODE_PREFIX = "TAR_";

// The line each cause opens a skip or a failure with, the failure's own words after it.
const CAUSE_LINES: Readonly<Record<Cause, string>> = {
  offline: "the network failed",
  unserved: "the vendor does not serve this version",
  refused: "the plug-in refused",
};

/** Why a binary could not be had: the network failed, the vendor does not serve the version, or the plug-in refused. */
export type Cause = "offline" | "unserved" | "refused";

/** A binary the tier could not have: the cause, and the reason as the failure spelled it. */
export interface Unfetched {
  readonly cause: Cause;
  readonly reason: string;
}

/** The binary at the pin, or why there is none. */
export type Resolution = { readonly binary: Binary } | Unfetched;

/** What the tier does with a binary it could not have: skip the harness under a line, or fail it with one. */
export type Disposition = { readonly skipped: string } | { readonly failed: string };

/** PATH with `dir` first. */
export function pathWith(dir: string): string {
  return [dir, process.env.PATH ?? ""].filter((entry) => entry !== "").join(delimiter);
}

// The string code the runtime put on the error, or nothing: a plug-in's own refusal carries none.
function codeOf(error: unknown): string | undefined {
  const code = error instanceof Error ? (error as { readonly code?: unknown }).code : undefined;

  return typeof code === "string" ? code : undefined;
}

/** `look` with `path` as the PATH, the launcher's restored after, whatever `look` does. */
export function onPath<T>(path: string, look: () => Promise<T>): Promise<T> {
  return withVariable("PATH", path, look);
}

// A settle or a fetch that failed, as the caller's one outcome. A code that is neither tar's nor the network's is the
// runner's own failure, which no outcome may hide, so it is thrown.
function unfetched(error: unknown): Unfetched {
  const reason = messageOf(error);
  const code = codeOf(error);
  if (code?.startsWith(ARCHIVE_CODE_PREFIX)) return { cause: "refused", reason };
  if (code !== undefined && !NETWORK_CODES.has(code)) throw error;
  if (code !== undefined || error instanceof DOMException) return { cause: "offline", reason };
  if (error instanceof UnservedVersionError) return { cause: "unserved", reason };

  return { cause: "refused", reason };
}

/**
 * The tier's rule on a binary it could not have, for a subject or for a source under a subject at the pin `under`.
 * A refusal fails: the pin or the plug-in is wrong. A network failure fails on a hosted runner (`ci`), where a skip
 * would read green, and skips locally. An unserved version fails, except for a source under a subject at `latest`:
 * that pair is skipped, so a green latest job of the source can move its pin.
 */
export function disposition(unfetched: Unfetched, ci: boolean, under?: string): Disposition {
  const line = `${CAUSE_LINES[unfetched.cause]}: ${unfetched.reason}`;
  if (unfetched.cause === "offline" && !ci) return { skipped: line };
  if (unfetched.cause === "unserved" && under === LATEST) return { skipped: line };

  return { failed: line };
}

/**
 * The test a harness whose binary the tier could not have gets, under `name`, its summary line under `heading`. A
 * failing one publishes its own line when it runs, so a name filter that leaves it out leaves the summary alone. A
 * skipped one never runs, so its line is published here and written to the log.
 */
export function unfetchedTest(name: string, heading: string, judged: Disposition): void {
  if ("failed" in judged) {
    test(`${name}: ${judged.failed}`, () => {
      publishSummary(`## ${heading}\n\n- FAILED: ${judged.failed}\n`);
      throw new Error(judged.failed);
    });

    return;
  }

  process.stderr.write(`${name}: skipped, ${judged.skipped}\n`);
  publishSummary(`## ${heading}\n\n- skipped: ${judged.skipped}\n`);
  test.skip(`${name}: skipped, ${judged.skipped}`, () => {});
}

/**
 * The binary at `pin`, `latest` settled through the plug-in into a version first: the installed one when
 * `launch.binary` reports that version with `dir` on PATH, else the one fetched into `dir`, emptied first, as
 * `launch.binary` then finds it there; the version is the one that executable must report.
 *
 * @throws {Error} the plug-in's discovery failed, the file system failed during the fetch, the folder could not be
 *   made, the plug-in's discovery does not find the fetched binary in the folder, or the fetched binary reports
 *   another version than the one asked for
 */
export async function resolveBinary(
  plugin: Harness,
  pin: string,
  dir: string,
): Promise<Resolution> {
  let version: string;
  try {
    version = pin === LATEST ? await plugin.launch.latest() : pin;
  } catch (error) {
    return unfetched(error);
  }

  const installed = await onPath(pathWith(dir), () => plugin.launch.binary());
  if (installed !== undefined && installed.version === version) return { binary: installed };

  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  try {
    await plugin.launch.fetch(version, dir);
  } catch (error) {
    return unfetched(error);
  }

  const found = await onPath(pathWith(dir), () => plugin.launch.binary());
  if (found === undefined || !within(dir, found.path)) {
    throw new Error(
      `${plugin.name}@${pin}: the binary fetched into ${dir} is not the one the plug-in finds`,
    );
  }
  if (found.version !== version) {
    throw new Error(
      `${plugin.name}@${pin}: the binary fetched for ${version} reports ${found.version}`,
    );
  }

  return { binary: found };
}
