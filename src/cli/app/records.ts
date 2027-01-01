// The CLI's shared records: the exit codes every command ends in.

/** The command did what was asked. */
export const EXIT_OK = 0;

/**
 * A check found a remainder or a drift, or a verify row failed, the report on stdout; the harness's store refused
 * fields by path under `to` or `request`, the paths on stderr, no session written and no request built; the shape
 * asked for refused fields of the request, the paths on stderr and no request printed; or any command raised
 * UnwritableDocumentError, the reason on stderr: the input is at fault, not the invocation.
 */
export const EXIT_DRIFT = 1;

/** A usage error or any other refusal; the reason went to stderr. */
export const EXIT_USAGE = 2;
