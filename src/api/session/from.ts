// `from`: a session in a harness home in, the ATIF document out as a stream. The session store is the harness's,
// not a version's, so the plug-in alone reads it: no binary is needed, and a version in the reference is not
// consulted.
import type { StreamedTrajectory } from "../../atif/document/records.ts";
import { versionNotice } from "../../harnesses/contract/harness/harness.ts";
import { harnessNamed } from "../../harnesses/contract/harness/registry.ts";
import type {
  HarnessRef,
  SessionStream,
  SessionTail,
} from "../../harnesses/contract/records/records.ts";
import { resolvedDirectory } from "../../shared/fs.ts";
import { isMissing } from "../../shared/paths.ts";
import { type Notice, SILENT } from "../profile/harnesses.ts";

/**
 * What `from` reads: the harness whose store the home holds, and the session id. Absent, the harness's own rule
 * picks what it resumes when told nothing, and the operation refuses when that rule cannot pick one among several.
 * `notice` gets the one line naming the session's versions outside the plug-in's line, above the verified one or
 * below the floor where no behavior refused them; a version inside the line, a prerelease included, draws none. The
 * line comes once the stream's tail says which versions wrote the session.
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

// The trajectories as given, `noticed` called with the tail's versions once the last ends.
async function* noticed(
  trajectories: AsyncGenerator<StreamedTrajectory, SessionTail>,
  notice: (writtenBy: readonly string[] | undefined) => void,
): AsyncGenerator<StreamedTrajectory, SessionTail> {
  const tail = yield* trajectories;
  notice(tail.writtenBy);

  return tail;
}

/**
 * Read a session as a stream of its trajectories, with the blobs its media parts name in the tail; the whole
 * document is `await sessionDocumentOf(await from(options))`.
 *
 * @throws {Error} no plug-in has the name; the home is not there, holds no session of that id or none its rule can
 * pick, or resolves to a name outside UTF-8; the kernel refused to resolve the home for another reason (a parent
 * that is a file, a permission, a loop of links, a name too long), raised as the kernel's own error; or the store
 * cannot be read, at the call or as the stream is drawn
 */
export async function from(options: FromOptions): Promise<SessionStream> {
  const plugin = harnessNamed(options.harness.name);
  const home = homeOf(options.home);
  if (home === undefined) throw missingSession(plugin.name, options.id, options.home);

  const id = options.id ?? plugin.session.pick(home);
  const stream = await plugin.session.read(home, id);
  if (stream === undefined) throw missingSession(plugin.name, id, options.home);

  return {
    sessions: stream.sessions,
    trajectories: noticed(stream.trajectories, (writtenBy) => {
      const line = versionNotice(plugin, writtenBy);
      if (line !== undefined) (options.notice ?? SILENT)(line);
    }),
  };
}
