// `from`: a session in a harness home in, the ATIF document out. The session store is the harness's, not a
// version's, so the plug-in alone reads it: no binary is needed, and a version in the reference is not consulted.
import type { HarnessRef, SessionDocument } from "../harnesses/contract/records.ts";
import { harnessNamed } from "../harnesses/contract/registry.ts";

/**
 * What `from` reads: the harness whose store the home holds, and the session id. Absent, the harness's own rule
 * picks what it resumes when told nothing, and the operation refuses when that rule cannot pick one among several.
 */
export interface FromOptions {
  readonly harness: HarnessRef;
  readonly home: string;
  readonly id?: string;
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

  return document;
}
