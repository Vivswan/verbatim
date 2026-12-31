// A store's session read whole, for the tests that compare what a store wrote with what it reads back: the stream
// the contract's read gives, folded into the document, and a store holding no such session named as a failure.
import type { SessionStore } from "../../../src/harnesses/contract/harness/harness.ts";
import type { SessionDocument } from "../../../src/harnesses/contract/records/records.ts";
import { sessionDocumentOf } from "../../../src/harnesses/contract/records/stream.ts";

/** The session under `home` with `id` as `store` reads it, folded into its document. */
export async function documentRead(
  store: SessionStore,
  home: string,
  id: string,
): Promise<SessionDocument> {
  const stream = await store.read(home, id);
  if (stream === undefined) throw new Error(`the store reads no session ${id} under ${home}`);

  return sessionDocumentOf(stream);
}
