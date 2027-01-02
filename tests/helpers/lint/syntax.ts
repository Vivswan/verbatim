// A module's syntax as rolldown's parser reads it, in this process: the tree, the comments with their spans, and
// the source they index. The census tests read the repository's own files this way and a planted file under a
// scratch tree the same way; nothing here outlives the call, where the installed typescript's parser is a server
// over stdio pipes that a lost reply leaves waiting.
import { readFileSync } from "node:fs";
import { type ESTree, parseSync } from "rolldown/utils";

type Comment = ReturnType<typeof parseSync>["comments"][number];

/** A module as the parser read it. */
export interface Syntax {
  /** The text every span indexes, in UTF-16 code units. */
  readonly source: string;

  /** The tree: ESTree, with the TypeScript nodes. */
  readonly program: ESTree.Program;

  /** Every comment over its delimiters, in source order; a JSDoc block is one. */
  readonly comments: readonly Comment[];
}

/**
 * The module at `path`, read under the grammar its extension names.
 *
 * @throws {Error} the parser reported an error, by the path and the messages
 */
export function syntaxOf(path: string): Syntax {
  const source = readFileSync(path, "utf8");
  const { program, comments, errors } = parseSync(path, source);
  if (errors.length > 0) {
    throw new Error(`${path} does not parse: ${errors.map((error) => error.message).join("; ")}`);
  }

  return { source, program, comments };
}
