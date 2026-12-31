// The paths a command prints, one `<path>: <why>` line each (the refusal's indented lines, the `verbatim <command>:
// dropped` lines of a drop by `to` or `request`), read back in the path grammar: the path is the shortest prefix
// before a ": " that the grammar accepts, since a key in quotes may spell ": " itself and no token of the grammar
// opens with a colon.
import { fieldKeys } from "../../../src/harnesses/contract/walk/paths.ts";

const DROPPED = /^verbatim [a-z]+: dropped (?<rest>.*)$/s;
const REFUSED = /^ {2}(?<rest>.*)$/s;
const LINE_BREAK = /\r?\n/;
const SEPARATOR = ": ";

/** Whether the text is a path in the field-path grammar. */
export function isPath(text: string): boolean {
  try {
    fieldKeys(text);

    return true;
  } catch {
    return false;
  }
}

// The path a line's remainder opens with.
function pathOf(rest: string): string {
  for (let at = rest.indexOf(SEPARATOR); at !== -1; at = rest.indexOf(SEPARATOR, at + 1)) {
    const prefix = rest.slice(0, at);
    if (isPath(prefix)) return prefix;
  }

  throw new Error(`no path in the grammar opens the dropped line ${JSON.stringify(rest)}`);
}

// The lines are the CLI's, split on its newlines alone: a quoted key may hold a separator a regex would call a line.
function pathsOf(text: string, line: RegExp): string[] {
  return text.split(LINE_BREAK).flatMap((candidate) => {
    const rest = line.exec(candidate)?.groups?.rest;

    return rest === undefined ? [] : [pathOf(rest)];
  });
}

/** The paths the stderr text lists as dropped, in its order. */
export function droppedPaths(stderr: string): string[] {
  return pathsOf(stderr, DROPPED);
}

/** The paths a typed refusal's message lists, one indented `<path>: <why>` line each, in its order. */
export function refusedPaths(message: string): string[] {
  return pathsOf(message, REFUSED);
}
