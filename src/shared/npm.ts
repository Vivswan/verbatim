// The npm registry's tag route, for the plug-ins whose binaries come from npm: the version the `latest` tag names
// for a package, read at the registry's package route (`/<name>/latest`) with a scoped name's separator
// percent-encoded, as the registry serves scoped names there.
import { isJsonObject } from "./json.ts";

const LATEST_TAG = "latest";
const SCOPE_SEPARATOR = "/";
const ENCODED_SCOPE_SEPARATOR = "%2F";

/**
 * The version the `latest` tag names for the package `name` at `registry`, a root with no trailing slash.
 *
 * @throws {Error} the registry did not answer, or its answer names no version
 */
export async function latestVersion(registry: string, name: string): Promise<string> {
  const url = `${registry}/${name.replace(SCOPE_SEPARATOR, ENCODED_SCOPE_SEPARATOR)}/${LATEST_TAG}`;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);

  const manifest: unknown = await response.json();
  const version = isJsonObject(manifest) ? manifest.version : undefined;
  if (typeof version !== "string" || version === "") throw new Error(`${url} names no version`);

  return version;
}
