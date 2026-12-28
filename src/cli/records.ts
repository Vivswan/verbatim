// The CLI's shared records: the exit codes every command returns, and the shape of a command.

/** The command did what was asked. */
export const EXIT_OK = 0;

/** A check found a remainder or a drift; the report went to stdout. */
export const EXIT_DRIFT = 1;

/** A usage error or a refusal; the reason went to stderr. */
export const EXIT_USAGE = 2;

/** One command: its own arguments after the command path, writing to the process streams. */
export type Command = (args: readonly string[]) => Promise<number>;
