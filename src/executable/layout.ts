// The single executable is Node 24 with the package inside it: dist/ and package.json ride in it as assets and are
// laid out once under the cache, as npm lays the package, and every run imports the cli from that copy, so the
// bundles run as they do under npm (src/cli/app/version.ts reads the manifest above them, src/sandbox/process/util.ts
// resolves the shipped scripts beside them). The executable is also their interpreter: started with an absolute
// path to an existing script as its first argument, it runs that file as node would, which is how a fence runs a
// shipped script and a harness its fetched launcher, both through process.execPath. main.ts is the executable's
// CommonJS main, in which a library's `import.meta` cannot stand: this module imports node's builtins,
// src/shared/fs.ts and the store's cache root alone, and scripts/build_executable.ts refuses a main that holds one.

import { chmodSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";
import { cacheRoot } from "../profile/store/records.ts";
import { EXECUTABLE_MODE, isFileSync, isPresent } from "../shared/fs.ts";
import { PROGRAM_ASSETS, PROGRAMS_DIGEST } from "./stamp.ts";

/** The folder under the cache root holding one laid-out copy per programs digest. */
export const LAYOUT_DIR = "executable";

/** The asset holding the package manifest, above the programs as npm lays it. */
export const MANIFEST_ASSET = "package.json";

/** The asset holding the notices of the packages the programs inline, beside the manifest as npm ships it. */
export const NOTICES_ASSET = "THIRD_PARTY_NOTICES.md";

/** The folder the programs lay under, each laid executable as `bun run build` writes it. */
export const PROGRAMS_DIR = "dist";

/** The cli's asset, what every run of the executable imports from the laid-out copy. */
export const CLI_ASSET = `${PROGRAMS_DIR}/cli.js`;

/** The executable's assets by their path under the laid-out root: the manifest, the notices, and each program's bytes. */
export type Assets = ReadonlyMap<string, Uint8Array>;

// The extensions node runs a file of as a script, the shipped programs' (.js) and a fetched launcher's (.mjs).
const SCRIPT_EXTENSIONS = [".js", ".mjs", ".cjs"];

// The builtin is read by name, never imported: bun has no node:sea, and only the executable reaches this line. The
// keys are the build's stamp, so no asset listing is asked of the runtime.
function seaAssets(): Assets {
  const sea = process.getBuiltinModule("node:sea");

  return new Map(PROGRAM_ASSETS.map((key) => [key, new Uint8Array(sea.getAsset(key))]));
}

/**
 * The root the assets are laid out at, written beside it first and renamed into place whole, so a root that
 * stands is a complete one; a later call reads nothing.
 *
 * @param assets - read only when the root does not stand yet
 * @throws {Error} the staging or the rename failed
 */
export function layOut(root: string, assets: () => Assets): string {
  if (isPresent(root)) return root;

  const staging = `${root}.${process.pid}`;
  rmSync(staging, { recursive: true, force: true });
  for (const [key, bytes] of assets()) {
    const path = join(staging, key);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, bytes);
    if (key.startsWith(`${PROGRAMS_DIR}/`)) chmodSync(path, EXECUTABLE_MODE);
  }
  renameSync(staging, root);

  return root;
}

/**
 * The executable's copy of the package, `executable/<digest>` under the store's cache root, laid out on the first
 * run that has none.
 *
 * @throws {Error} no cache root (the store's refusal, naming the variables this platform reads), or the lay-out failed
 */
export function laidOutPackage(): string {
  return layOut(join(cacheRoot(process.env), LAYOUT_DIR, PROGRAMS_DIGEST), seaAssets);
}

/**
 * The file URL of the program the executable runs in node's place: `first`, its first argument, when that is an
 * absolute path to an existing .js, .mjs or .cjs file; nothing on any other line, which the cli parses.
 */
export function programOf(first: string | undefined): string | undefined {
  if (first === undefined || !isAbsolute(first)) return undefined;
  if (!SCRIPT_EXTENSIONS.some((extension) => first.endsWith(extension))) return undefined;
  if (!isFileSync(first)) return undefined;

  return pathToFileURL(first).href;
}
