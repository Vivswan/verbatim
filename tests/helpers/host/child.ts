// The runtime the package ships for, and a child process a test drives under it: a reader on a FIFO, as one waiting
// on `--out`, and a write of a path ended by SIGTERM while in flight, both halves of its handshake here.
import { readdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import type { Subprocess } from "bun";

/** The runtime the package ships for, package.json's one engine: the `node` on PATH, which CI pins to the engines floor. */
export const SHIPPED_RUNTIME = "node";

const FIFO_READER = `
  import { createReadStream } from "node:fs";
  createReadStream(process.argv[1]).pipe(process.stdout);
`;

/** The child's half of interruptedWrite's handshake, spliced into its script where the write is in flight. */
export const READY_THEN_HOLD = `
  process.stdout.write("ready\\n");
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300);
`;

/** What a write ended by SIGTERM left: read when the child reported ready, and again once it had ended. */
export interface InterruptedWrite {
  /** The child's first line on stdout, "ready" once its write is in flight. */
  readonly ready: string;

  /** The destination's directory at ready: the destination and, staged, the sibling beside it. */
  readonly besideAtReady: readonly string[];

  /** How the child ended: its signal, and what it wrote on stderr. */
  readonly ended: readonly [signal: Subprocess["signalCode"], stderr: string];

  /** The destination's directory once the child ended. */
  readonly beside: readonly string[];

  /** The destination's content once the child ended. */
  readonly content: string;
}

// The child's ready line, read to its newline: a chunk may carry part of it.
async function readyLine(stdout: ReadableStream<Uint8Array>): Promise<string> {
  const reader = stdout.getReader();
  const decoder = new TextDecoder();
  let text = "";
  while (!text.includes("\n")) {
    const { value, done } = await reader.read();
    if (done) return text;

    text += decoder.decode(value, { stream: true });
  }

  return text;
}

/** A FIFO made at `path` and a node child reading it to its stdout until the writer closes it. */
export function fifoReader(path: string): Subprocess<"ignore", "pipe", "pipe"> {
  const made = Bun.spawnSync(["mkfifo", path]);
  if (made.exitCode !== 0) throw new Error(made.stderr.toString());

  return Bun.spawn([SHIPPED_RUNTIME, "--input-type=module", "-e", FIFO_READER, path], {
    stdout: "pipe",
    stderr: "pipe",
  });
}

/**
 * Runs `script` under node with `path` as its argument, a write of `path` that reports ready on stdout once the
 * write is in flight and then pauses, and ends it by SIGTERM in that pause.
 */
export async function interruptedWrite(script: string, path: string): Promise<InterruptedWrite> {
  await using child = Bun.spawn([SHIPPED_RUNTIME, "--input-type=module", "-e", script, path], {
    stdout: "pipe",
    stderr: "pipe",
  });
  const ready = await readyLine(child.stdout);
  const besideAtReady = readdirSync(dirname(path));

  child.kill("SIGTERM");
  await child.exited;

  return {
    ready,
    besideAtReady,
    ended: [child.signalCode, await new Response(child.stderr).text()],
    beside: readdirSync(dirname(path)),
    content: readFileSync(path, "utf8"),
  };
}
