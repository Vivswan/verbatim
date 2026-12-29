// The npm registry as the plug-ins read it: one root, npm's own unless a variable names a mirror or a test's
// server, the version a tag names for a package, and a tarball extracted as its response streams in, so no archive
// is staged on disk.

import { mkdir } from "node:fs/promises";
import { extract } from "tar";
import { isJsonObject } from "./json.ts";

const REGISTRY = "https://registry.npmjs.org";
const LATEST_TAG = "latest";
const SCOPE_SEPARATOR = "/";
const ENCODED_SCOPE_SEPARATOR = "%2F";

/** The variable naming another registry root, for a mirror or a test; unset or empty, the root is npm's own. */
export const NPM_REGISTRY_VARIABLE = "VERBATIM_NPM_REGISTRY";

/** The registry root every fetch reads from, with no trailing slash. */
export function npmRegistry(): string {
  return (process.env[NPM_REGISTRY_VARIABLE] || REGISTRY).replace(/\/+$/, "");
}

/**
 * The version the `latest` tag names for the package `name`, read at the registry's package route with a scoped
 * name's separator percent-encoded, as the registry serves scoped names there.
 *
 * @throws {Error} the registry answered other than OK, or its answer names no version
 */
export async function latestVersion(name: string): Promise<string> {
  const route = name.replace(SCOPE_SEPARATOR, ENCODED_SCOPE_SEPARATOR);
  const url = `${npmRegistry()}/${route}/${LATEST_TAG}`;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);

  const manifest: unknown = await response.json();
  const version = isJsonObject(manifest) ? manifest.version : undefined;
  if (typeof version !== "string" || version === "") throw new Error(`${url} names no version`);

  return version;
}

/**
 * Extracts the whole tarball at `url` under `into`, made if it is not there, as the response streams in. Strict:
 * an entry the file system refuses (no space, a permission) fails the extraction instead of leaving a hole.
 *
 * @throws {Error} the registry answered other than OK, or with no body, or tar refused an entry
 */
export async function extractTarball(url: string, into: string): Promise<void> {
  const response = await fetch(url);
  if (!response.ok || response.body === null) {
    throw new Error(`${url} answered ${response.status}`);
  }

  await mkdir(into, { recursive: true });
  await extract({ input: response.body, cwd: into, strict: true });
}
