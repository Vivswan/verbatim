// The claude-code platform package as the loopback registry serves it: the routes npm's layout gives the package for
// this host, and a stand-in package whose `claude` prints the version asked for, so a settle or a fetch at that
// version runs against the registry helper and never against npm.
import { hostPlatform } from "../../../../src/harnesses/contract/harness/launch.ts";
import { platformPackage, type Stub } from "../../../helpers/host/npm.ts";

const PLATFORM = hostPlatform();
const PACKAGE = `@anthropic-ai/claude-code-${PLATFORM}`;

/** The binary's name at the top of a fetched folder, and on PATH. */
export const CLAUDE_BINARY = "claude";

/** The registry route of the package's `latest` tag, the scope separator percent-encoded as the registry serves it. */
export const LATEST_PATH = `/${PACKAGE.replace("/", "%2F")}/latest`;

/** The registry route of the package's tarball at `version`. */
export function tarballPath(version: string): string {
  return `/${PACKAGE}/-/claude-code-${PLATFORM}-${version}.tgz`;
}

/** The stand-in `claude` whose `--version` line names `version`, in the binary's own spelling. */
export function claudeStub(version: string): Stub {
  return { at: CLAUDE_BINARY, script: `echo "${version} (Claude Code)"` };
}

/** The registry routes serving the stand-in package at `version`, built under `dir`: the tarball route, and the tag route naming that version. */
export async function publishedClaude(
  dir: string,
  version: string,
): Promise<Record<string, Blob | string>> {
  const tarball = await platformPackage(dir, claudeStub(version));

  return { [LATEST_PATH]: JSON.stringify({ version }), [tarballPath(version)]: tarball };
}
