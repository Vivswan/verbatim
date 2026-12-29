// What every command shares: the one place a command's failure becomes a stderr line and an exit code, the notice
// line an operation reports while it runs, the lines a command lists what its write dropped by, the parse of the
// `--isolate` flag, and the spelling of a failed probe.
import {
  type FenceChoice,
  type HarnessStatus,
  type UnsupportedField,
  UnwritableDocumentError,
  WriteAfterDropError,
} from "../../api/index.ts";
import { EXIT_DRIFT, EXIT_USAGE } from "./records.ts";

const FENCES: readonly FenceChoice[] = ["auto", "bwrap", "unshare", "container", "none"];
const NOTICES_GIVEN = new Set<string>();

/** The option every runner takes. */
export const ISOLATE_OPTION = { isolate: { type: "string" } } as const;

/** Each field a command's write dropped, one `verbatim <command>: dropped <path>: <why>` line on stderr. */
export function reportDropped(command: string, fields: readonly UnsupportedField[]): void {
  for (const field of fields) {
    process.stderr.write(`verbatim ${command}: dropped ${field.path}: ${field.why}\n`);
  }
}

/**
 * Run a command's body; any error it throws is printed as `verbatim <name>: <message>`, after the fields a write
 * dropped before it failed: a document no drop makes writable exits as a refusal does, since the input is at fault,
 * and any other error as a usage refusal.
 *
 * @returns the body's exit code, 1 after an unwritable document, or 2 after a refusal
 */
export async function runCommand(name: string, body: () => Promise<number>): Promise<number> {
  try {
    return await body();
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    if (error instanceof WriteAfterDropError) reportDropped(name, error.dropped);
    process.stderr.write(`verbatim ${name}: ${error.message}\n`);
    return error instanceof UnwritableDocumentError ? EXIT_DRIFT : EXIT_USAGE;
  }
}

/** A notice line on stderr, prefixed as the tool's; a line already given in this process is not repeated. */
export function notice(line: string): void {
  if (NOTICES_GIVEN.has(line)) return;
  NOTICES_GIVEN.add(line);
  process.stderr.write(`verbatim: ${line}\n`);
}

/** Every probe that failed, as `<harness>: <message>`, the spelling the listing and `prefetch` refuse with. */
export function probeFailures(statuses: readonly HarnessStatus[]): string[] {
  return statuses.flatMap((status) =>
    status.binary.state === "failed" ? [`${status.name}: ${status.binary.message}`] : [],
  );
}

/**
 * The fence `--isolate` names; `auto` when absent.
 *
 * @throws {Error} the value is not a fence name
 */
export function fenceChoice(value: string | undefined): FenceChoice {
  if (value === undefined) return "auto";
  const found = FENCES.find((fence) => fence === value);
  if (found === undefined)
    throw new Error(`--isolate takes one of ${FENCES.join(", ")}, not ${value}`);

  return found;
}
