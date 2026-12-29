// The CLI's shared records: the exit codes every command ends in.

/** The command did what was asked. */
export const EXIT_OK = 0;

/**
 * A check found a remainder or a drift, the report on stdout; `to` met fields the harness's store cannot carry,
 * the paths on stderr and nothing written; or any command raised UnwritableDocumentError, the reason on stderr:
 * the document is at fault, not the invocation.
 */
export const EXIT_DRIFT = 1;

/** A usage error or a refusal; the reason went to stderr. */
export const EXIT_USAGE = 2;
