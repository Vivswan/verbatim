// V8 refuses a string past 0x1fffffe8 characters (node's buffer.constants.MAX_STRING_LENGTH), and a real
// claude-code session file ran past it: a reader that read the file as one string stopped there ("Cannot create a
// string longer than 0x1fffffe8 characters") while every line of it fit. The shipped program runs under node, the
// one runtime whose limit is the field's, so the built CLI reads such a file here: streamed into scratch (a 100 MB
// blank line written six times after one row, never the whole file in one string; the reader skips a blank line,
// so the document stays small and the measure is the read alone), and node's whole-file read of it is the control.
import { expect, test } from "bun:test";
import { createWriteStream, mkdirSync, mkdtempDisposableSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { projectSlug } from "../../src/harnesses/claude-code/session/locate.ts";
import { buildPackage, PACKAGE_BUILD_CAP } from "./fixtures.ts";

const V8_MAX_STRING_LENGTH = 0x1fffffe8;
const SESSION_ID = "33333333-3333-4333-8333-333333333333";
const WORKSPACE = "/home/example/project";
const PAD_BYTES = 100 * 1024 * 1024;
const PAD_LINES = 6;
const WHOLE_READ = "require('node:fs').readFileSync(process.argv[1], 'utf8')";
// The cap holds the package build and the 629 MB write and read.
const CAP = PACKAGE_BUILD_CAP + 120_000;

const ROW = JSON.stringify({
  parentUuid: null,
  isSidechain: false,
  type: "user",
  message: { role: "user", content: "hello" },
  uuid: "00000000-0000-4000-8000-000000000001",
  timestamp: "2026-03-04T09:00:00.000Z",
  userType: "external",
  entrypoint: "cli",
  cwd: WORKSPACE,
  sessionId: SESSION_ID,
  version: "2.1.353",
  gitBranch: "main",
});

// The session file under `home`, one row then the blank pad lines, streamed so no string holds the file.
async function plantSession(home: string): Promise<string> {
  const dir = join(home, "projects", projectSlug(WORKSPACE));
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${SESSION_ID}.jsonl`);
  const out = createWriteStream(path);
  const write = (text: string) =>
    new Promise<void>((resolve, reject) => {
      out.write(text, (error) => (error ? reject(error) : resolve()));
    });
  const pad = " ".repeat(PAD_BYTES);
  await write(`${ROW}\n`);
  for (let index = 0; index < PAD_LINES; index += 1) await write(`${pad}\n`);
  await new Promise<void>((resolve) => out.end(resolve));

  return path;
}

function node(
  args: readonly string[],
  cwd: string,
): { code: number; stdout: string; stderr: string } {
  const child = Bun.spawnSync(["node", ...args], { cwd, stdout: "pipe", stderr: "pipe" });

  return {
    code: child.exitCode ?? -1,
    stdout: child.stdout.toString(),
    stderr: child.stderr.toString(),
  };
}

test(
  "the built CLI under node reads a session file past the engine's maximum string length, which node's whole-file read refuses",
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-large-session-"));
    const dist = buildPackage(scratch.path, "0.0.0-built");
    const home = join(scratch.path, "home");
    const path = await plantSession(home);
    expect(statSync(path).size).toBeGreaterThan(V8_MAX_STRING_LENGTH);

    const whole = node(["-e", WHOLE_READ, path], dist);
    expect([whole.code, whole.stderr]).toEqual([
      1,
      expect.stringContaining("Cannot create a string longer than 0x1fffffe8 characters"),
    ]);

    const read = node(
      [join(dist, "cli.js"), "from", "claude-code", "--home", home, "--id", SESSION_ID],
      dist,
    );
    expect(read.stderr).toBe("");
    expect(read.code).toBe(0);
    const records = read.stdout
      .trimEnd()
      .split("\n")
      .map((line) => JSON.parse(line) as { type: string });
    expect(records.filter((record) => record.type === "step")).toHaveLength(1);
  },
  CAP,
);
