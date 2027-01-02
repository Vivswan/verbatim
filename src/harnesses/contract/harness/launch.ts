// One launch for a harness whose binary npm publishes as a platform package: `binary` finds it on PATH and reads
// the version it prints, `latest` is the version npm's tag names for the package, and `fetch` unpacks the package
// the registry serves, puts the binary at the folder's top, and holds it to the version fetched. The plug-in says
// only what differs between harnesses, in `NpmLaunchSpec`. Beside it, what every plug-in's env shares: the
// endpoint's extra headers in the one-line-per-name form each harness's header knob takes, and the key of an
// endpoint for a plug-in that spells the bearer token form alone.

import { realpathSync } from "node:fs";
import { chmod, glob, rename, rm, symlink } from "node:fs/promises";
import { userInfo } from "node:os";
import { basename, join, relative, resolve, sep } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { isNonGlibcLinuxSync } from "detect-libc";
import { trimEnd } from "es-toolkit";
import { execaSync } from "execa";
import which from "which";
import { type Collected, runCollected } from "../../../sandbox/process/util.ts";
import { EXECUTABLE_MODE, isFile } from "../../../shared/fs.ts";
import { errorCode, within } from "../../../shared/paths.ts";
import { tempRoot, tempVariables } from "../../../shared/temp.ts";
import type { Binary, Endpoint, Placement, Rebind } from "../records/records.ts";
import { fencedView, type Halt, isStanding, resolvePath } from "../view/resolve.ts";
import type { Launch } from "./harness.ts";
import { extractTarball, latestVersion, npmRegistry } from "./npm.ts";

const PACKAGE_DIR = "package";
const VERSION_FLAG = "--version";
const VERSION_TEMP_PREFIX = "verbatim-version-";
const MUSL_SUFFIX = "-musl";
const SYSCTL = "/usr/sbin/sysctl";
const ROSETTA_KEY = "sysctl.proc_translated";
const SYSTEM_ERROR = "ERR_SYSTEM_ERROR";
const NO_RECORD = "ENOENT";
const UNRECORDED_ACCOUNT = "unknown";

/** The variable a harness reads the caller's account from: USER, or USERNAME on Windows. */
export const USER_VARIABLE = process.platform === "win32" ? "USERNAME" : "USER";

/** The npm package serving this platform, and where the binary sits in its tarball. */
export interface PlatformPackage {
  /** The package's npm name, scoped or not. */
  readonly name: string;

  /** The version part of the tarball's file name, `<bare name>-<this>.tgz`; the version itself when absent. */
  readonly tarballVersion?: (version: string) => string;

  /** The binary's path under the tarball's `package/`; absent, the binary is found by its name anywhere under it. */
  readonly entry?: string;
}

/** What a plug-in says about its npm-published binary. */
export interface NpmLaunchSpec {
  /** The binary's file name: what `binary` looks for on PATH, and what `fetch` names at the folder's top. */
  readonly binary: string;

  /** The version in the line `--version` prints, as its first group. */
  readonly versionLine: RegExp;

  /** The package for this platform; throws for a platform the harness has no package for. */
  readonly platform: () => PlatformPackage;

  /** True for a binary that reads files beside itself: the package stays whole, behind a link at the folder's top. */
  readonly keepPackage?: boolean;

  /** Variables the version run needs over this process's, given the folder a fetched binary sits in, or nothing for an installed one. */
  readonly versionEnv?: (into: string | undefined) => Readonly<Record<string, string>>;

  /** The directory the binary at `path`, real, reads its own files from, for a layout the plug-in alone knows; nothing for the layouts the fence infers. */
  readonly installRoot?: (path: string) => string | undefined;
}

/** The launch methods an npm-published binary shares; its version pins the tarball, so it declares no fetch digest. */
export type NpmLaunch = Pick<Launch, "binary" | "latest" | "fetch" | "fetchDigest">;

// The errno of a failed account lookup: Node wraps it as a system error with the errno under `info.code`; Bun
// raises the errno itself.
function lookupErrno(error: unknown): string | undefined {
  if (errorCode(error) !== SYSTEM_ERROR) return errorCode(error);

  const info = error instanceof Error && "info" in error ? error.info : undefined;

  return typeof info === "object" &&
    info !== null &&
    "code" in info &&
    typeof info.code === "string"
    ? info.code
    : undefined;
}

// The operating system's name for this process's account, read from `account` (`userInfo`); none where the account
// has no passwd record (a numeric UID in a container). Node raises the lookup's errno wrapped: ENOENT for the
// missing record, another for another failure, which is the caller's to see, never a blank. Bun 1.5 raises nothing
// for the record, whatever the lookup's failure: it names the account by USER, which the caller found unset, else
// "unknown"; it raises ENOENT bare from the home lookup alone, where HOME is unset too. An account really named
// "unknown" reads as none here, the cost of Bun's spelling.
function accountName(account: () => { readonly username: string }): string | undefined {
  try {
    const { username } = account();

    return username === UNRECORDED_ACCOUNT ? undefined : username || undefined;
  } catch (error) {
    if (lookupErrno(error) === NO_RECORD) return undefined;

    throw error;
  }
}

/**
 * The caller's account name as a harness reads it for a repository's `{user}` (the order gaps/antigravity.md records):
 * `env`'s USER (USERNAME on Windows), an empty one read as unset, else the operating system's account name; none
 * where neither names one, which leaves a harness its own reading. Resolved on the host alone: once per run for the
 * fence, which gets the value in its input file and resolves none of its own, and once per `{user}` the derive fills.
 *
 * username 7.0.0 is not this reading: it tries SUDO_USER and LOGNAME before USER, against the recorded order. It
 * reads process.env once, memoized, so an injected `env` never reaches it.
 */
export function callerUser(
  env: Readonly<Record<string, string | undefined>> = process.env,
  account: () => { readonly username: string } = userInfo,
): string | undefined {
  return env[USER_VARIABLE] || accountName(account);
}

/**
 * The endpoint's extra headers as one line per name, as a harness's header table takes them: the names lowercase in
 * the order `Headers` lists them, a repeated name's values joined with a comma (set-cookie, a response header
 * `Headers` lists once per value, keeps its last).
 */
export function headerLines(endpoint: Endpoint): Record<string, string> {
  return Object.fromEntries(new Headers(endpoint.headers.map(([name, value]) => [name, value])));
}

/** The endpoint's header lines as one JSON object, the form a harness's JSON header knob takes. */
export function headerJson(endpoint: Endpoint): string {
  return JSON.stringify(headerLines(endpoint));
}

/**
 * The key of `endpoint` for the plug-in of `name`, which spells the bearer token form alone.
 *
 * @throws {Error} the endpoint asks for another header, named
 */
export function bearerKey(name: string, endpoint: Endpoint): string {
  if (endpoint.keyHeader !== "authorization") {
    throw new Error(
      `the ${name} plug-in sends its key as authorization alone; it spells no ${endpoint.keyHeader} form`,
    );
  }

  return endpoint.key;
}

/** One environment variable, `name`, carrying the endpoint's extra headers as `spell` writes them; no variable at all when the endpoint has none. */
export function headerVariable(
  endpoint: Endpoint,
  name: string,
  spell: (endpoint: Endpoint) => string,
): Record<string, string> {
  if (endpoint.headers.length === 0) return {};

  return { [name]: spell(endpoint) };
}

// An x64 node under Rosetta 2 runs on arm64 hardware, which the arm64 build is for. sysctl is asked by its own
// path, since the caller's PATH may lack /usr/sbin; on an Intel Mac the key is unknown, which reads as x64.
function cpu(): string {
  if (process.platform !== "darwin" || process.arch !== "x64") return process.arch;

  const translated = execaSync(SYSCTL, ["-n", ROSETTA_KEY], { reject: false });

  return translated.stdout === "1" ? "arm64" : process.arch;
}

/** This machine as npm's platform packages name it: `<os>-<arch>`, `-musl` added on a Linux without glibc. */
export function hostPlatform(): string {
  return `${process.platform}-${cpu()}${isNonGlibcLinuxSync() ? MUSL_SUFFIX : ""}`;
}

/**
 * `argv --version` run from `cwd`, with `env` over this process's and the temp variables at a temp root of its own,
 * gone when the run ends: a binary lays scratch at start (an extracted module, a log directory), and a run on the
 * host, outside any sandbox, is still no reason for it to outlive the probe in the caller's temp directory.
 *
 * @throws {Error} the command could not be spawned
 */
export async function versionRun(
  argv: readonly string[],
  cwd: string,
  env: Readonly<Record<string, string>> = {},
): Promise<Collected> {
  await using scratch = tempRoot(VERSION_TEMP_PREFIX);

  return await runCollected([...argv, VERSION_FLAG], {
    cwd,
    env: { ...process.env, ...tempVariables(scratch.path), ...env },
  });
}

// The version the binary prints, read without the colour a harness adds under FORCE_COLOR, piped or not. A binary
// that is there but answers badly is named, never mistaken for none.
async function versionOf(
  spec: NpmLaunchSpec,
  path: string,
  into: string | undefined,
): Promise<string> {
  const { code, stdout, stderr } = await versionRun([path], process.cwd(), spec.versionEnv?.(into));
  if (code !== 0) throw new Error(`${path} ${VERSION_FLAG} exited ${code}: ${stderr.trim()}`);

  const line = stripVTControlCharacters(stdout).trim();
  const version = spec.versionLine.exec(line)?.[1];
  if (version === undefined) {
    throw new Error(`${path} ${VERSION_FLAG} printed ${JSON.stringify(line)}, not a version`);
  }

  return version;
}

function tarballUrl(platform: PlatformPackage, version: string): string {
  const bare = basename(platform.name);
  const named = platform.tarballVersion?.(version) ?? version;

  return `${npmRegistry()}/${platform.name}/-/${bare}-${named}.tgz`;
}

// Where the binary sits in the unpacked package, a regular file: at the entry the plug-in names, else wherever its
// name is found.
async function locate(
  spec: NpmLaunchSpec,
  platform: PlatformPackage,
  unpacked: string,
  label: string,
): Promise<string> {
  if (platform.entry !== undefined) {
    const path = join(unpacked, platform.entry);
    if (!(await isFile(path))) throw new Error(`${label} holds no ${platform.entry}`);

    return path;
  }

  for await (const match of glob(`**/{${spec.binary},${spec.binary}.exe}`, { cwd: unpacked })) {
    const path = join(unpacked, match);
    if (await isFile(path)) return path;
  }

  throw new Error(`${label} holds no ${spec.binary}`);
}

// The binary at the folder's top, under its own file name: moved out of the unpacked package, or left in it
// behind a relative link when the binary reads files beside itself.
async function placed(
  spec: NpmLaunchSpec,
  platform: PlatformPackage,
  unpacked: string,
  into: string,
  label: string,
): Promise<string> {
  const found = await locate(spec, platform, unpacked, label);
  const top = join(into, basename(found));
  if (spec.keepPackage) {
    await rm(top, { force: true });
    await symlink(relative(into, found), top);
  } else {
    await rename(found, top);
  }

  return top;
}

// The binary with the root its plug-in recognizes around its real path, when it does, so a fence mounts that whole.
function rooted(spec: NpmLaunchSpec, path: string, version: string): Binary {
  const root = spec.installRoot?.(realpathSync(path));

  return root === undefined ? { path, version } : { path, version, root };
}

// Nothing of a fetch that failed stays under the caller's folder: not the package, not the binary or link at the
// top, known from the moment it is placed, each removal tried whatever the other does; the folder itself is the
// caller's.
async function fetchBinary(spec: NpmLaunchSpec, version: string, into: string): Promise<Binary> {
  const platform = spec.platform();
  const unpacked = join(into, PACKAGE_DIR);
  let path: string | undefined;
  try {
    await extractTarball(tarballUrl(platform, version), version, into);
    path = await placed(spec, platform, unpacked, into, `${platform.name}@${version}`);
    if (!spec.keepPackage) await rm(unpacked, { recursive: true, force: true });
    await chmod(path, EXECUTABLE_MODE);
    const reported = await versionOf(spec, path, into);
    if (reported !== version) {
      throw new Error(`${path} reports ${reported}, not the ${version} that was fetched`);
    }

    return rooted(spec, path, version);
  } catch (error) {
    await Promise.all([
      rm(unpacked, { recursive: true, force: true }),
      path === undefined ? undefined : rm(path, { force: true }),
    ]);
    throw error;
  }
}

/**
 * A path the launch's configuration names, as the fence shows it: at its spelling normalized (a `..` collapsed
 * before any link is followed), from the host path backing what its fenced lookup reaches (`fencedView`) when that
 * is one of the `kinds`: a host path as it stands, the laid tree's copy where the lookup enters the workspace. A
 * directory the fence makes fresh above the claim has no host place: its own spelling stands as the source, which
 * the plan drops where a bound tree carries the link and refuses where none does. Nothing under the workspace (as
 * a trajectory claims it), which is the laid tree's and is never looked up on this host; nothing where the lookup
 * reaches none of the kinds. `halt` is the caller's stop for the walk, the path under it refused by the harness
 * without a lookup.
 */
export function configuredRebind(
  placement: Placement,
  spelled: string,
  kinds: readonly ("directory" | "file")[] = ["directory", "file"],
  halt: Halt = () => false,
): Rebind | undefined {
  const at = resolve(spelled);
  if (within(trimEnd(placement.workspace, sep) || sep, at)) return undefined;

  const placed = resolvePath(at, fencedView(placement.workspace, placement.tree), halt);
  if (!isStanding(placed) || !kinds.includes(placed.kind)) return undefined;

  return { from: placed.hostPath ?? placed.path, at };
}

/** The `binary`, `latest`, and `fetch` of a harness npm publishes, from what `spec` says about it. */
export function npmLaunch(spec: NpmLaunchSpec): NpmLaunch {
  return {
    async binary(): Promise<Binary | undefined> {
      const path = await which(spec.binary, { nothrow: true });
      if (path === null) return undefined;

      return rooted(spec, path, await versionOf(spec, path, undefined));
    },

    async latest(): Promise<string> {
      return latestVersion(spec.platform().name);
    },

    fetch(version: string, into: string): Promise<Binary> {
      return fetchBinary(spec, version, into);
    },

    fetchDigest: undefined,
  };
}
