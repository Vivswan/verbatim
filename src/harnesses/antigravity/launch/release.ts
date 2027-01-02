// The vendor's release of agy, fetched into the directory given: the manifest for this platform names one version,
// its download's digest is checked, then its archive unpacked from memory and the binary alone moved out, made
// executable. The installer takes no version pin, so `latest` is the version the manifest names and `fetch` serves
// only that one, refusing any other by name. The one module of the launch folder that writes this host by path: the
// binary it places is the launch's own, under the caller's folder, which the reading modules' import ban names out.
import { createHash } from "node:crypto";
import { chmod, mkdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Schema } from "effect";
import { extract } from "tar";
import { UnservedVersionError } from "../../../shared/error.ts";
import { EXECUTABLE_MODE } from "../../../shared/fs.ts";
import { tempRootUnder } from "../../../shared/temp.ts";
import type { Binary } from "../../contract/records/records.ts";

/** The binary's name on PATH and under the folder a fetch writes. */
export const BINARY_NAME = "agy";

const ARCHIVE_BINARY_NAME = "antigravity";
const MANIFEST_BASE_URL =
  "https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests";
const OS_NAMES: Readonly<Record<string, string>> = { linux: "linux", darwin: "darwin" };
const ARCH_NAMES: Readonly<Record<string, string>> = { x64: "amd64", arm64: "arm64" };

interface Manifest {
  readonly version: string;
  readonly url: string;
  readonly sha512: string;
}

function platform(): string {
  const os = OS_NAMES[process.platform];
  const arch = ARCH_NAMES[process.arch];
  if (os === undefined || arch === undefined) {
    throw new Error(`agy has no build for ${process.platform} ${process.arch}`);
  }

  return `${os}_${arch}`;
}

async function fetchJson(url: string): Promise<unknown> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);

  return response.json();
}

async function fetchBytes(url: string, sha512: string): Promise<Buffer> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);

  const bytes = Buffer.from(await response.arrayBuffer());
  const digest = createHash("sha512").update(bytes).digest("hex");
  if (digest !== sha512)
    throw new Error(`${url}: sha512 ${digest} is not the manifest's ${sha512}`);

  return bytes;
}

// An empty field is a malformed manifest, never a version offered: no url or sha512 to fetch by, no version to pin.
const ManifestSchema = Schema.Struct({
  version: Schema.NonEmptyString,
  url: Schema.NonEmptyString,
  sha512: Schema.NonEmptyString,
}) satisfies Schema.Schema<Manifest>;
const isManifest: (value: unknown) => value is Manifest = Schema.is(ManifestSchema);

// The archive unpacks from memory in a folder of its own under `into`, removed on every path, and only the binary
// moves out; a bare download is the binary itself.
async function unpack(bytes: Buffer, url: string, into: string): Promise<string> {
  const path = join(into, BINARY_NAME);
  if (!url.endsWith(".tar.gz")) {
    await writeFile(path, bytes);
    await chmod(path, EXECUTABLE_MODE);

    return path;
  }

  await using staging = tempRootUnder(into, "unpack-");
  await extract({ input: bytes, cwd: staging.path, strict: true });
  await rename(join(staging.path, ARCHIVE_BINARY_NAME), path);
  await chmod(path, EXECUTABLE_MODE);

  return path;
}

async function readManifest(manifestUrl: string): Promise<Manifest> {
  const manifest = await fetchJson(manifestUrl);
  if (!isManifest(manifest)) throw new Error(`${manifestUrl}: no version, url, and sha512`);

  return manifest;
}

/**
 * The version the manifest at `manifestUrl` names, the one release it serves. `launch.latest` is this at the
 * vendor's manifest; the URL is a parameter so a test can serve a manifest of its own.
 *
 * @throws {Error} the manifest is unreachable or malformed
 */
export async function latestRelease(manifestUrl: string): Promise<string> {
  return (await readManifest(manifestUrl)).version;
}

/**
 * The agy binary the manifest at `manifestUrl` names, written under `into`; the manifest names one version, so any
 * other is refused by name. `launch.fetch` is this at the vendor's manifest; the URL is a parameter so a test can
 * serve a manifest of its own.
 *
 * @throws {UnservedVersionError} the manifest names another version than `version`
 * @throws {Error} the manifest is unreachable or malformed, or the download's sha512 differs from the manifest's
 */
export async function fetchRelease(
  manifestUrl: string,
  version: string,
  into: string,
): Promise<Binary> {
  const manifest = await readManifest(manifestUrl);
  if (manifest.version !== version) {
    throw new UnservedVersionError(
      `agy ${version} cannot be fetched: the installer pins no version and offers only ${manifest.version}`,
      version,
      manifest.version,
    );
  }

  await mkdir(into, { recursive: true });
  const path = await unpack(await fetchBytes(manifest.url, manifest.sha512), manifest.url, into);

  return { path, version };
}

function manifestUrl(): string {
  return `${MANIFEST_BASE_URL}/${platform()}.json`;
}

/** The version the vendor's manifest names for this platform: what the reference `latest` means. */
export async function latest(): Promise<string> {
  return latestRelease(manifestUrl());
}

/** The agy binary at `version` from the vendor's manifest for this platform, written under `into`. */
export async function fetchBinary(version: string, into: string): Promise<Binary> {
  return fetchRelease(manifestUrl(), version, into);
}
