// One example turn through the built inner program, the in-fence driver, under the node on PATH: the build job's
// proof that the built driver runs. The input is a value typed InsideInput, so a field added to the record fails
// the typecheck here; the job's hand-written JSON once omitted callsBefore, the recorder numbered its call null,
// and the step passed on the exit code alone. The verdict reads the exit, the result file, and the recorder's log.
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { callerUser } from "../src/harnesses/contract/harness/launch.ts";
import { harness as example } from "../src/harnesses/example/harness/harness.ts";
import { EXAMPLE_SCRIPT, EXAMPLE_VERSION } from "../src/harnesses/example/harness/records.ts";
import { processZone } from "../src/profile/measure/slots.ts";
import { readLog } from "../src/recorder/log.ts";
import { makeHome } from "../src/sandbox/process/home.ts";
import {
  type InsideInput,
  type InsideResult,
  insideInputFile,
  type SandboxPaths,
} from "../src/sandbox/process/records.ts";
import { insideResultOf } from "../src/sandbox/process/run.ts";
import { SANDBOX_SCRIPTS } from "../src/sandbox/process/util.ts";
import { messageOf } from "../src/shared/error.ts";
import { isPresent } from "../src/shared/fs.ts";
import { isMissing } from "../src/shared/paths.ts";
import { textTurn } from "../tests/harnesses/example/harness/fixtures.ts";

const USAGE = "usage: bun run driver <dist directory>";
const MODEL = "example-model";
const SESSION_ID = "ci-turn";
const INPUT_FILE = "input.json";
const RESULT_FILE = "result.json";
const LOG_DIR = "recorder";

function fail(message: string): never {
  process.stderr.write(`run_driver: ${message}\n`);
  process.exit(1);
}

// The driver's entry guard compares argv[1] to its own real path, so a dist reached through a link is named real.
function distAt(path: string): string {
  const named = resolve(path);

  return isPresent(named) ? realpathSync(named) : named;
}

function inputFor(paths: SandboxPaths, dist: string): InsideInput {
  return {
    harness: example.name,
    binary: { path: join(dist, `${EXAMPLE_SCRIPT}.js`), version: EXAMPLE_VERSION },
    model: MODEL,
    fence: "none",
    paths,
    logDirectory: join(paths.root, LOG_DIR),
    run: {
      turn: { type: "user", text: "Say hello." },
      sessionId: SESSION_ID,
      turns: [textTurn("Hello.")],
    },
    callsBefore: 0,
    zone: processZone(),
    user: callerUser(),
  };
}

/** Why the run is no proof, read from its exit, its result file, and the recorder's log, or nothing when it is. */
async function failureOf(
  input: InsideInput,
  resultPath: string,
  exitCode: number | null,
): Promise<string | undefined> {
  let result: InsideResult;
  try {
    result = insideResultOf(readFileSync(resultPath, "utf8"), input.fence);
  } catch (error) {
    if (isMissing(error)) return `the driver wrote no result (exit ${exitCode})`;

    return `${resultPath}: ${messageOf(error)}`;
  }
  if (result.outcome !== "ran") return `the turn ${result.outcome}: ${result.failure}`;
  if (exitCode !== 0) return `the driver exited ${exitCode} after a turn it called ran`;

  const serials = (await readLog(result.recorder.log)).map((call) => call.serial);
  const expected = input.callsBefore + 1;
  if (serials.length !== 1 || serials[0] !== expected) {
    return `the recorder numbered the calls ${JSON.stringify(serials)}; one call at ${expected} was expected`;
  }

  return undefined;
}

/** Run the turn in a sandbox tree of its own, removed however the run ends; why it is no proof, or nothing. */
async function turn(dist: string): Promise<string | undefined> {
  await using home = await makeHome("default", example.launch.homeUnder, {
    kind: "laid",
    files: () => [],
  });
  const input = inputFor(home.paths, dist);
  const inputPath = join(home.paths.root, INPUT_FILE);
  const resultPath = join(home.paths.root, RESULT_FILE);
  writeFileSync(inputPath, insideInputFile.write(input));

  const driver = join(dist, `${SANDBOX_SCRIPTS.inside}.js`);
  const run = Bun.spawnSync(["node", driver, inputPath, resultPath], {
    cwd: home.paths.workspace,
    stdio: ["ignore", "inherit", "inherit"],
  });

  // Awaited here: the home goes when this scope ends, and the log is read from under it.
  return await failureOf(input, resultPath, run.exitCode);
}

if (import.meta.main) {
  const [dist, ...extra] = process.argv.slice(2);
  if (dist === undefined || extra.length > 0) fail(USAGE);

  const failure = await turn(distAt(dist));
  if (failure !== undefined) fail(failure);
}
