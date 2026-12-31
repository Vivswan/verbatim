// `from`: a session in a harness home in, the ATIF document out. The session store is the harness's, not a
// version's, so the plug-in alone reads it: no binary is needed, and a version in the reference is not consulted.

import { versionNotice } from "../../harnesses/contract/harness.ts";
import type { HarnessRef, SessionDocument } from "../../harnesses/contract/records.ts";
import { harnessNamed } from "../../harnesses/contract/registry.ts";
import { isMissing, resolvedDirectory } from "../../shared/fs.ts";
import { type Notice, SILENT } from "../profile/harnesses.ts";

/**
 * What `from` reads: the harness whose store the home holds, and the session id. Absent, the harness's own rule
 * picks what it resumes when told nothing, and the operation refuses when that rule cannot pick one among several.
 * `notice` gets the one line naming the session's versions outside the plug-in's line, above the verified one or
 * below the floor where no behavior refused them; a version inside the line, a prerelease included, draws none.
 */
export interface FromOptions {
  readonly harness: HarnessRef;
  readonly home: string;
  readonly id?: string;
  readonly notice?: Notice;
}

// The home as the kernel resolves it, so the store's paths under it reach the directory the caller named by any
// spelling (a linked directory then `..` included): the identity a kept session was written under. A home the
// kernel finds nothing at is nothing: handed on as spelled, `<root>/missing/..` would collapse under the store's join
// onto `<root>` and read that home's session.
function homeOf(given: string): string | undefined {
  try {
    return resolvedDirectory(given, "name a home whose resolved path is UTF-8");
  } catch (error) {
    if (isMissing(error)) return undefined;

    throw error;
  }
}

// The refusal for a session the home does not hold, by id where one names it, the home as the caller spelled it.
function missingSession(harness: string, id: string | undefined, home: string): Error {
  return new Error(`no ${harness} session${id === undefined ? "" : ` ${id}`} under ${home}`);
}

/**
 * Read a session as an ATIF document with the blobs its media parts name.
 *
 * @throws {Error} no plug-in has the name; the home is not there, holds no session of that id or none its rule can
 * pick, or resolves to a name outside UTF-8; the kernel refused to resolve the home for another reason (a parent
 * that is a file, a permission, a loop of links, a name too long), raised as the kernel's own error; or the store
 * cannot be read
 */
export async function from(options: FromOptions): Promise<SessionDocument> {
  const plugin = harnessNamed(options.harness.name);
  const home = homeOf(options.home);
  if (home === undefined) throw missingSession(plugin.name, options.id, options.home);

  const id = options.id ?? plugin.session.pick(home);
  const document = await plugin.session.read(home, id);
  if (document === undefined) throw missingSession(plugin.name, id, options.home);

  const line = versionNotice(plugin, document);
  if (line !== undefined) (options.notice ?? SILENT)(line);

  return document;
}
