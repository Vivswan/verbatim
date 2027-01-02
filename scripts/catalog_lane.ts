// The catalog's lane in post-green.yml and whether the run takes it, the pins job's two step outputs. A
// release-please merge (a head commit subject starting "chore(main): release") keeps a lane of its own, by the
// commit, and runs whatever the tip; any other commit takes the branch's lane and runs only while git ls-remote
// names it as the ref's tip. A missing ref: ls-remote's exit 2, nothing on stdout.
import { runCollected } from "../src/sandbox/process/util.ts";

const USAGE = "usage: bun scripts/catalog_lane.ts <sha> <ref> <message>";
const RELEASE_PREFIX = "chore(main): release";
const REMOTE = "origin";

/** The step's two outputs: the concurrency group the catalog takes, and whether it runs at all. */
interface Lane {
  readonly group: string;
  readonly run: boolean;
}

// The line, then `words` whole (git's stderr as it came), so neither runs onto the other.
function fail(message: string, code: number, words = ""): never {
  process.stderr.write(`catalog_lane: ${message}\n${words}`);
  process.exit(code);
}

// The sha the origin names as `ref`'s tip, the first field of ls-remote's one line; a ref the origin has no entry
// for, or an origin that cannot be read, ends the run with git's exit and its words.
async function remoteTip(ref: string): Promise<string> {
  const args = ["ls-remote", "--exit-code", REMOTE, ref];
  const read = await runCollected(["git", ...args], { cwd: process.cwd(), env: process.env });
  if (read.code !== 0) fail(`git ${args.join(" ")} exited ${read.code}`, read.code, read.stderr);

  const [tip = ""] = read.stdout.split("\t", 1);

  return tip;
}

async function lane(sha: string, ref: string, message: string): Promise<Lane> {
  if (message.startsWith(RELEASE_PREFIX)) return { group: sha, run: true };

  return { group: ref, run: (await remoteTip(ref)) === sha };
}

const [sha = "", ref = "", message, ...extra] = process.argv.slice(2);
if (sha === "" || ref === "" || message === undefined || extra.length > 0) fail(USAGE, 1);

const { group, run } = await lane(sha, ref, message);
process.stdout.write(`group=${group}\nrun=${run}\n`);
