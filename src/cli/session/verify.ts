// `verify`: a session file the harness itself wrote, laid into a scratch home and taken through from, to, the
// derived request, and the fenced check, one verdict table per file, counts and classes only. A step that fails is
// a row naming the error's class, never a crash, so a file the reader refuses by shape reads as that class and the
// files after it still run; exit 1 when any row of any file failed.
import { basename, format } from "node:path";
import { Command, type CommandUnknownOpts } from "commander";
import {
  DEFAULT_TURN,
  parseHarnessRef,
  printHarnessRef,
  printSetAside,
  resolveHarness,
  type UnsupportedField,
  VERIFY_STEPS,
  type Verdict,
  type VerifyResult,
  type VerifySteps,
  verify,
} from "../../api/entry/index.ts";
import { labelOf } from "../app/help.ts";
import { EXIT_DRIFT, EXIT_OK } from "../app/records.ts";
import {
  action,
  dropUnsupportedOption,
  type FlagsOf,
  fenceOption,
  harnessArgument,
  notice,
  report,
} from "../app/util.ts";

const STEP_WIDTH = 8;
const OUTCOME_WIDTH = 8;

/** One row of a verdict table: the step's name, its outcome word, and the cell after them. */
export interface VerdictRow {
  readonly step: string;
  readonly outcome: string;
  readonly cell: string;
}

/** A verdict a table prints: one of the five steps' own, or the field script's two real steps. */
export type RowVerdict = VerifySteps[keyof VerifySteps] | Verdict<"resume" | "shape">;

/**
 * The argument and the options `verify` and the field script share, in their help groups, so the two lines read
 * alike; `--out-dir` is the command's own, since the script keeps a run under its own temp root.
 */
export function verifyOptions(command: Command) {
  return command
    .addArgument(harnessArgument())
    .argument(
      "<file...>",
      "session files the harness itself wrote; one holding several sessions takes --id",
    )
    .optionsGroup("Input:")
    .option(
      "--id <session-id>",
      "the session a file holding several means, so one file (default: the one the harness resumes when told nothing)",
    )
    .option("--turn <text>", "the next user turn the request is derived for", DEFAULT_TURN)
    .addOption(dropUnsupportedOption("the store, or the shape asked for"))
    .optionsGroup("Placement:")
    .option(
      "--home <dir>",
      "a copy of the harness's own home the request runs with: the derive reads its files and the live side lays them (default: a scratch home)",
    )
    .option(
      "--user-home <dir>",
      "HOME as the harness reads it, whose configuration the write, the derive and the check resolve the session's provider under (default: a scratch home)",
    )
    .option(
      "--workspace <dir>",
      "the directory the workspace's files come from (default: a new temp directory); the written session claims it as its cwd, else the trajectory's recorded one, else the process's; the derive and the check claim the recorded one, else this directory",
    )
    .optionsGroup("Slots:")
    .option("--model <id>", "the model string the request is for (default: the trajectory's)")
    .optionsGroup("Output:")
    .option(
      "--json",
      "the results as JSON, one record per file with each failed step's reason, instead of the tables",
    )
    .optionsGroup("Run:")
    .addOption(fenceOption("the check and the profile built on first use"));
}

function line() {
  return verifyOptions(
    new Command("verify")
      .summary("a harness's own session file through lay, from, to, derived, and check")
      .description(
        "Lay a session file the harness itself wrote into a scratch home, read it back as ATIF, write it into a second scratch home, derive the next request, and check the derivation against the real binary in the fence: " +
          "one verdict table per file, counts and classes only, never the session's content. A step that fails is a row naming the error's class, its reason in the JSON; exit 1 when any row failed.",
      )
      .usage("<harness> <file...> [options]"),
  )
    .optionsGroup("Placement:")
    .option(
      "--out-dir <dir>",
      "keep the laid home, the ATIF file, and the written home under this directory, one empty folder per file name (default: a temp directory, removed)",
    );
}

/**
 * A verdict as a row: an ok step shows its count line, a failed one its class, with the classes the check set aside
 * after it where it set some, a skipped one the step it waited on. The reason stays in the JSON, since a reader's
 * message may quote the line it refused.
 */
export function rowOf(verdict: RowVerdict): VerdictRow {
  const { step, outcome } = verdict;
  if (verdict.outcome === "ok") return { step, outcome, cell: verdict.note };
  if (verdict.outcome === "skipped") return { step, outcome, cell: `after ${verdict.after}` };

  const setAside = verdict.step === "check" ? printSetAside(verdict) : "";

  return { step, outcome, cell: setAside === "" ? verdict.class : `${verdict.class}; ${setAside}` };
}

/** The five rows of a result, in the steps' order. */
export function rowsOf(result: VerifyResult): VerdictRow[] {
  return VERIFY_STEPS.map((step) => rowOf(result.steps[step]));
}

/** Whether every step of a result is ok. */
function allOk(result: VerifyResult): boolean {
  return VERIFY_STEPS.every((step) => result.steps[step].outcome === "ok");
}

/**
 * One table: the heading line, then each row as `  <step> <outcome> <cell>` in two fixed columns. Two padEnd calls
 * and no table library: the padded columns hold the step word (lay, from, to, derived, check, resume, shape) and
 * the outcome word (ok, failed, skipped), both closed ASCII sets whose length is their width, the file path is the
 * heading line, and the last column is unpadded, so no input reaches a width a library would measure otherwise.
 */
export function renderTable(heading: string, rows: readonly VerdictRow[]): string {
  const lines = rows.map((row) =>
    `  ${row.step.padEnd(STEP_WIDTH)} ${row.outcome.padEnd(OUTCOME_WIDTH)} ${row.cell}`.trimEnd(),
  );

  return `${heading}\n${lines.join("\n")}\n`;
}

/** The heading of a file's table: the file, then the version the run settled on. */
export function headingOf(result: VerifyResult): string {
  return `${result.file} (${printHarnessRef(result.harness)})`;
}

type Flags = FlagsOf<typeof line>;

/**
 * The rule the files break, or nothing: an id names one session, so one file; a kept folder per file name, so no
 * two files may share one. The command and the field script raise it as their usage error.
 */
export function fileRuleBroken(
  files: readonly string[],
  flags: { readonly id?: string; readonly outDir?: string },
): string | undefined {
  if (flags.id !== undefined && files.length > 1) {
    return "--id names one session, so it takes one file";
  }

  const names = new Set(files.map((file) => basename(file)));
  if (flags.outDir !== undefined && names.size !== files.length) {
    return "--out-dir keeps one folder per file name; two of the files share one";
  }

  return undefined;
}

/** The fields every step's row says a write dropped: the `to` row's written ones, and any failed row's. */
export function droppedOf(result: VerifyResult): UnsupportedField[] {
  const { to } = result.steps;
  const written = to.outcome === "ok" ? to.written.dropped : [];
  const failed = VERIFY_STEPS.flatMap((step) => {
    const verdict = result.steps[step];

    return verdict.outcome === "failed" ? verdict.dropped : [];
  });

  return [...written, ...failed];
}

// Every file runs, whatever the one before it found; a table prints as its file ends, the JSON once at the end;
// the paths a write dropped are listed as `to` lists them.
async function runVerify(
  text: string,
  files: string[],
  flags: Flags,
  command: CommandUnknownOpts,
): Promise<number> {
  const broken = fileRuleBroken(files, flags);
  if (broken !== undefined) command.error(broken);

  const harness = await resolveHarness({ harness: parseHarnessRef(text) });
  const results: VerifyResult[] = [];
  for (const file of files) {
    const result = await verify({
      harness,
      file,
      id: flags.id,
      turn: flags.turn,
      model: flags.model,
      home: flags.home,
      userHome: flags.userHome,
      workspace: flags.workspace,
      dropUnsupported: flags.dropUnsupported === true,
      // The file's folder under --out-dir as spelled (format, not join), so a `..` after a linked directory is the
      // kernel's to walk where join would collapse it into another directory.
      outDir:
        flags.outDir === undefined
          ? undefined
          : format({ dir: flags.outDir, base: basename(file) }),
      fence: flags.fence,
      notice,
    });
    results.push(result);
    report(labelOf(command), "dropped", droppedOf(result));
    if (flags.json !== true) process.stdout.write(renderTable(headingOf(result), rowsOf(result)));
  }

  if (flags.json === true) process.stdout.write(`${JSON.stringify(results, null, 2)}\n`);

  return results.every(allOk) ? EXIT_OK : EXIT_DRIFT;
}

/** The `verify` command: each session file through the five steps, one table per file. */
export function verifyCommand(): CommandUnknownOpts {
  const command = line();

  return command.action(action(command, runVerify));
}
