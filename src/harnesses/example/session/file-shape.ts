// How a session file spells a session past its version stamp: the home note, the ATIF text, and the blobs as base64
// by digest, the one shape every line has written. A line that spelled it otherwise is a second rule here, named by
// its shape, its range closing this one's; the reader asks by the file's stamp and refuses below the floor.

import Ajv2020, { type SchemaObject } from "ajv/dist/2020.js";
import { behavior } from "../../contract/harness/behavior.ts";
import { line } from "../harness/lines.ts";

/** What a stored blob's key opens with; the rest is the hex digest its bytes must hash to. */
export const DIGEST_PREFIX = "urn:sha256:";

/** The parts of a session file past its stamp: the home note, the ATIF document's NDJSON text, and its blobs as base64 by digest. */
export interface FileParts {
  readonly home: string;
  readonly atif: string;
  readonly blobs: Readonly<Record<string, string>>;
}

/**
 * A rule of the file's shape: the parts of a parsed file.
 *
 * @throws {Error} the object is no session file of this shape, named by path
 */
export type FileShape = (value: unknown, path: string) => FileParts;

// The shape as the file spells it; the stamp beside these three is the reader's envelope, read before the shape is
// asked, and anything else in the file is left where it is.
const HOME_ATIF_BLOBS: SchemaObject = {
  type: "object",
  required: ["home", "atif", "blobs"],
  properties: {
    home: { type: "string" },
    atif: { type: "string" },
    blobs: {
      type: "object",
      propertyNames: { type: "string", pattern: `^${DIGEST_PREFIX}` },
      additionalProperties: { type: "string" },
    },
  },
};

const isHomeAtifBlobs = new Ajv2020({ strict: true }).compile<FileParts>(HOME_ATIF_BLOBS);

const homeAtifBlobs: FileShape = (value, path) => {
  if (!isHomeAtifBlobs(value)) throw new Error(`${path} is not an example session file`);

  return { home: value.home, atif: value.atif, blobs: value.blobs };
};

/** The file's shape by the version of the example that wrote it. */
export const fileShape = behavior(line, "file-shape", [
  { name: "home-atif-blobs", range: ">=1.0.0", rule: homeAtifBlobs },
]);
