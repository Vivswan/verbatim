// `from`: a session in a harness home in, the ATIF document out. The session store is the harness's, not a
// version's, so the plug-in alone reads it: no binary is needed, and a version in the reference is not consulted.
import {
  type HarnessRef,
  type SessionDocument,
  versionNotice,
} from "../harnesses/contract/records.ts";
import { harnessNamed } from "../harnesses/contract/registry.ts";
import { type Notice, SILENT } from "./harnesses.ts";

/**
 * What `from` reads: the harness whose store the home holds, and the session id. Absent, the harness's own rule
 * picks what it resumes when told nothing, and the operation refuses when that rule cannot pick one among several.
 * `notice` gets the one line naming the session's version against the plug-in's verified one, when they differ.
 */
export interface FromOptions {
  readonly harness: HarnessRef;
  readonly home: string;
  readonly id?: string;
  readonly notice?: Notice;
}

/**
 * Read a session as an ATIF document with the blobs its media parts name.
 *
 * @throws {Error} no plug-in has the name, the home holds no session of that id or none its rule can pick, or the
 * store cannot be read
 */
export async function from(options: FromOptions): Promise<SessionDocument> {
  const plugin = harnessNamed(options.harness.name);
  const id = options.id ?? plugin.session.pick(options.home);
  const document = await plugin.session.read(options.home, id);
  if (document === undefined) {
    throw new Error(`no ${plugin.name} session ${id} under ${options.home}`);
  }

  const line = versionNotice(plugin, document);
  if (line !== undefined) (options.notice ?? SILENT)(line);

  return document;
}
